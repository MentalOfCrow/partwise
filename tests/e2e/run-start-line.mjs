#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/e2e/run-start-line.mjs: a run's start line names the guard settings the CLI gets.
// The end-to-end check reads a part's out.jsonl to show the run carried Partwise's guard; the start line said only how
// the guard check went, so the --settings file the CLI got showed nowhere in the run's own log.
//   A. runWorker on the mock CLI (tools/lib/mock-claude.mjs, it spends nothing): the start line holds settings, the
//      rendered <state>/runtime/run-settings.json, and the CLI got exactly that file after --settings; the lines are
//      start, run-env, end, in that order, as before.
//   B. a prompt that starts with a slash command starts no CLI, as before: its start line holds no settings and a
//      prompt-refused line follows it.
//   C. a run the test limit stops (HQ_TEST_LIMIT_SEATS) starts no CLI, as before: no settings on its start line.
//
// The test drops the Claude Code and HQ variables from its env and points HQ_ENV at its own scratch state folder, so
// config.mjs never reads the user's config and nothing outside the scratch folder is written.
//   node tests/e2e/run-start-line.mjs [--keep]
// Prints PASS or FAIL per check, then "run-start-line: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('run-start-line', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
const WORK = path.join(SCRATCH, 'work');
const MOCK_LOG = path.join(SCRATCH, 'mock-log.jsonl');
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
Object.assign(env, { HQ_ENV: STATE, HQ_REAL_ENV: ROOT, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs'), MOCK_CLAUDE_LOG: MOCK_LOG, HQ_TEST_LIMIT_SEATS: 'limited-label' });

const R = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'runner.mjs')).href);

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } }); } catch { return []; } };
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
let n = 0;
async function run(label, prompt) {
  const outFile = path.join(SCRATCH, 'runs', `${++n}`, 'out.jsonl');
  const log0 = lines(MOCK_LOG).length;
  const h = R.runWorker({ seat: label, prompt, cwd: WORK, outFile, role: 'work', task: '20260101-0000-test', part: 1, worktree: WORK, gitSafeDir: WORK });
  const r = await h.done;
  const out = lines(outFile);
  return { r, out, hq: out.filter((l) => l.type === 'hq').map((l) => l.event), logs: lines(MOCK_LOG).slice(log0) };
}

try {
  // ---------- A. a run that starts the CLI ----------
  const a = await run('a-label', 'Do the task.');
  const start = a.out[0] || {};
  const want = path.join(STATE, 'runtime', 'run-settings.json');
  check('A1 the lines are start, run-env, end, and the run ended ok', json(a.hq) === json(['start', 'run-env', 'end']) && a.r.code === 0 && !a.r.isError, json({ hq: a.hq, code: a.r.code, stderr: a.r.stderr }));
  check('A2 the start line names the rendered run settings', start.event === 'start' && same(start.settings, want), json(start));
  const args = a.logs[0]?.args || [];
  const i = args.indexOf('--settings');
  check('A3 the CLI got --settings with exactly that file, once', a.logs.length === 1 && i >= 0 && args.lastIndexOf('--settings') === i && args[i + 1] === start.settings, json(args));
  check('A4 the start line still says how the guard check went', start.guardCheck === 'loaded' && start.permissionMode === 'auto', json(start));

  // ---------- B. a slash-command prompt ----------
  const b = await run('b-label', '/help me');
  check('B1 no CLI starts: start, prompt-refused, end; no settings on the start line', json(b.hq) === json(['start', 'prompt-refused', 'end']) && b.logs.length === 0 && !('settings' in (b.out[0] || {})), json({ hq: b.hq, start: b.out[0], logs: b.logs.length }));

  // ---------- C. a run the test limit stops ----------
  const c = await run('limited-label', 'Do the task.');
  check('C1 no CLI starts and no settings on the start line', c.logs.length === 0 && c.out[0]?.event === 'start' && !('settings' in (c.out[0] || {})) && c.r.limit !== null, json({ hq: c.hq, start: c.out[0], limit: c.r.limit }));
} catch (e) {
  check('no exception', false, e?.stack || e);
}

console.log(`run-start-line: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
