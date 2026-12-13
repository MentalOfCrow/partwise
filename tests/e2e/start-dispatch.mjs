#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/e2e/start-dispatch.mjs: the server `partwise start` runs dispatches on the port it was given.
// The end-to-end check found it: on a fresh clone, `partwise start --port <n>` with any port but the default ran a
// server whose dispatcher never started, so `partwise task` got 503 ("this server (port <n>) does not dispatch").
//   A. tools/lib/cli.mjs serverEnv: on the user's own state folder it adds HQ_DISPATCH=1; an HQ_DISPATCH already set
//      (any case, 0 included) stays as it is; a scratch HQ_ENV gets the env unchanged; the env given is never changed.
//   B. start hands spawnServer the env serverEnv() makes (through the test seam: no server, no PowerShell, no port).
//   C. the dispatcher on a port that is not the default, in a child node process each, on a scratch state folder of
//      its own (nothing listens; the port is only the number the dispatcher is told): with the env serverEnv makes it
//      runs; with HQ_DISPATCH=0 kept it does not; with neither, the way start ran it before, it does not.
//
// The test drops the Claude Code and HQ variables from its env and points HQ_ENV at its own scratch state folder, so
// config.mjs never reads the user's config and nothing outside the scratch folder is written.
//   node tests/e2e/start-dispatch.mjs [--keep]
// Prints PASS or FAIL per check, then "start-dispatch: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('start-dispatch', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
env.HQ_ENV = STATE;
env.HQ_REAL_ENV = ROOT;

const CLI = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'cli.mjs')).href);
const PORT = 4790;   // a number the dispatcher is told; nothing binds it here

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
const dispatchOf = (e) => Object.entries(e).filter(([k]) => k.toUpperCase() === 'HQ_DISPATCH');

try {
  // ---------- A. serverEnv ----------
  const base = { PATH: 'x', SOME_VAR: 'y' };
  const own = CLI.serverEnv(base, { scratch: false });
  check('A1 own state folder: HQ_DISPATCH=1 added, the rest kept', own.HQ_DISPATCH === '1' && own.PATH === 'x' && own.SOME_VAR === 'y', json(own));
  check('A2 the env given is not changed', !('HQ_DISPATCH' in base) && Object.keys(base).length === 2, json(base));
  const off = CLI.serverEnv({ PATH: 'x', HQ_DISPATCH: '0' }, { scratch: false });
  check('A3 HQ_DISPATCH=0 stays 0 (dispatch stays off)', json(dispatchOf(off)) === json([['HQ_DISPATCH', '0']]), json(off));
  const offLower = CLI.serverEnv({ PATH: 'x', hq_dispatch: '0' }, { scratch: false });
  check('A4 hq_dispatch=0 in another case stays, and no second spelling is added', json(dispatchOf(offLower)) === json([['hq_dispatch', '0']]), json(offLower));
  const on = CLI.serverEnv({ HQ_DISPATCH: '1' }, { scratch: false });
  check('A5 HQ_DISPATCH=1 stays 1', json(dispatchOf(on)) === json([['HQ_DISPATCH', '1']]), json(on));
  const scr = CLI.serverEnv(base, { scratch: true });
  check('A6 a scratch HQ_ENV: the env unchanged, no HQ_DISPATCH', json(scr) === json(base), json(scr));

  // ---------- B. start passes it to spawnServer ----------
  let seen = null;
  CLI._internals.setSys({
    guardCheck: async () => ({ ok: true }),
    portAnswers: async () => false,
    health: async () => ({ up: false, status: null, partwise: false }),
    alive: async () => false,
    spawnServer: async (o) => { seen = o; return { why: 'test seam: no server started' }; },
  });
  const lines = [];
  const code = await CLI.start(['--port', String(PORT)], { out: (l) => lines.push(l), err: (l) => lines.push(l) });
  CLI._internals.resetSys();
  check('B1 start reached spawnServer on the port given, and failed as the seam said', code === 1 && seen?.port === PORT && lines.some((l) => /test seam: no server started/.test(l)), json({ code, port: seen?.port, lines }));
  check('B2 start handed spawnServer the env serverEnv() makes', !!seen?.env && json(seen.env) === json(CLI.serverEnv()), json(dispatchOf(seen?.env || {})));

  // ---------- C. the dispatcher on a port that is not the default ----------
  const probe = [
    'const D = await import(process.argv[1]);',
    `const s = await D.startDispatcher({ port: ${PORT}, log: () => {} });`,
    'process.stdout.write(JSON.stringify({ running: s.running, reason: s.reason }));',
    'process.exit(0);',
  ].join('\n');
  const dispatchUrl = pathToFileURL(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs')).href;
  function startIn(name, childEnv) {
    const state = path.join(SCRATCH, `state-${name}`);
    fs.mkdirSync(path.join(state, 'runtime'), { recursive: true });
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe, dispatchUrl], { cwd: ROOT, env: { ...childEnv, HQ_ENV: state, HQ_REAL_ENV: ROOT }, encoding: 'utf8', timeout: 90000, windowsHide: true });
    let out = null;
    try { out = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop()); } catch {}
    return { out, why: `exit ${r.status}${r.error ? ` ${r.error.code}` : ''}: ${String(r.stderr || '').trim().slice(-300)}` };
  }
  const clean = { ...env };
  delete clean.HQ_ENV; delete clean.HQ_REAL_ENV;
  const withFix = startIn('fix', CLI.serverEnv(clean, { scratch: false }));
  check(`C1 with the env serverEnv makes, the dispatcher runs on port ${PORT}`, withFix.out?.running === true, withFix.out ? json(withFix.out) : withFix.why);
  const kept0 = startIn('off', CLI.serverEnv({ ...clean, HQ_DISPATCH: '0' }, { scratch: false }));
  check('C2 with HQ_DISPATCH=0 kept, it does not run (HQ_DISPATCH=0)', kept0.out?.running === false && /HQ_DISPATCH=0/.test(kept0.out?.reason || ''), kept0.out ? json(kept0.out) : kept0.why);
  const before = startIn('before', clean);
  check(`C3 with neither (how start ran it before), it does not run on port ${PORT}`, before.out?.running === false && /does not dispatch/.test(before.out?.reason || ''), before.out ? json(before.out) : before.why);
} catch (e) {
  check('no exception', false, e?.stack || e);
}

console.log(`start-dispatch: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
