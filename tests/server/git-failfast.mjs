#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The server's fail-fast git (tools/lib/git-failfast.mjs) and its hook-in in tools/hq.mjs. Without it a server's git
// fetch can wait on a hidden Git Credential Manager window until it is killed; seat runs have fail-fast git
// (seat-env.mjs GIT_SET), and the server gets the same rule.
//   1. The env rule (pure): failFastEnv sets both GIT_SET variables (GIT_TERMINAL_PROMPT=0, GCM_INTERACTIVE=never, the
//      values seat-env.mjs gives seat runs) over any value and any spelling; GIT_ASKPASS and SSH_ASKPASS are gone (any
//      case); GIT_SSH_COMMAND becomes 'ssh -o BatchMode=yes' when unset or empty, and one already set is kept (any
//      spelling, never a second copy); everything else stays (SSH_AUTH_SOCK, the GIT_CONFIG_* entries: no credential.helper
//      reset) and nothing else is added; the input is unchanged (a frozen one too); applyFailFast does the same in place,
//      returns its target and is idempotent; the defaults read and write process.env; a target that is not an object comes
//      back as it is; the module imports only seat-env.mjs, and no em or en dash is in it or in this test.
//   2. The hook-in: tools/hq.mjs imports applyFailFast once and calls it once, the first line of code after its imports,
//      under the same run-as-HQ test as main(); every import in that top block is one whole line, and each relative one
//      names a file that exists; `node tools/hq.mjs` (its usage, on a scratch HQ_ENV) ends with the rule in its env, while
//      a process that only imports hq.mjs keeps its env as it was (a test that imports hq.mjs through runner.mjs after it
//      puts placeholder askpass variables in process.env relies on that).
//   3. Live, no network: a local HTTP server on a port of the HQ_PORTS lease answers every request with 401 and
//      WWW-Authenticate: Basic; git -c credential.helper= -c core.askPass= ls-remote http://127.0.0.1:<port>/r.git, spawned
//      with failFastEnv (of an env with no GIT_TERMINAL_PROMPT or GCM_INTERACTIVE) and a 15 s spawn timeout, exits non-zero
//      by itself well inside that limit (under half of it), with git's "terminal prompts disabled" in stderr, after the
//      server saw its request. The empty credential.helper clears every helper, so the machine's own is never asked.
// Scratch folder %TEMP%\hq-git-failfast-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. Port: --port,
// HQ_TEST_PORT, the HQ_PORTS lease, else a free pool port (tests/lib/ports.mjs); never the default server port.
//
//   node tests/server/git-failfast.mjs [--port <p>] [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';
import { testPort, portNote, NEVER } from '../lib/ports.mjs';   // NEVER: the default server port

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOD = path.join(ROOT, 'tools', 'lib', 'git-failfast.mjs');
const HQ_MJS = path.join(ROOT, 'tools', 'hq.mjs');
const LIMIT_MS = 15000;                  // the brief's spawn timeout for the live git
const CHILD_MS = 60000;

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const snap = (o) => JSON.stringify(Object.entries(o));   // keys in their order, with their values
const keysI = (env, name) => Object.keys(env).filter((k) => k.toUpperCase() === name);
const getI = (env, name) => { const k = keysI(env, name)[0]; return k === undefined ? undefined : env[k]; };
const hasI = (env, name) => keysI(env, name).length > 0;
setTimeout(() => { console.log('FAIL  watchdog: the suite ran over 3 minutes'); process.exit(99); }, 3 * 60000).unref();

const SCRATCH = scratchDir('git-failfast');
const PORT = await testPort();
const ORIG = { ...process.env };   // the env this suite was started with, before anything below changes it
process.env.HQ_ENV = SCRATCH;      // seat-env.mjs (imported by the module) loads config.mjs: never on the live HQ folder
const FF = await import(pathToFileURL(MOD).href);
const SE = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'seat-env.mjs')).href);

// =====================================================================
await section('1. the env rule: failFastEnv and applyFailFast', async () => {
  check('1a. exports exactly failFastEnv, applyFailFast, FAILFAST_DROP (frozen GIT_ASKPASS, SSH_ASKPASS) and FAILFAST_SSH (ssh -o BatchMode=yes)',
    json(Object.keys(FF).sort()) === json(['FAILFAST_DROP', 'FAILFAST_SSH', 'applyFailFast', 'failFastEnv']) && json(FF.FAILFAST_DROP) === json(['GIT_ASKPASS', 'SSH_ASKPASS'])
    && Object.isFrozen(FF.FAILFAST_DROP) && FF.FAILFAST_SSH === 'ssh -o BatchMode=yes', json(Object.keys(FF)));
  const ASK = 'C:/placeholder/git-askpass.cmd', SSH_ASK = 'C:/placeholder/ssh-askpass.cmd', SOCK = 'C:/placeholder/agent.sock';
  const SRC = Object.freeze({
    PATH: 'C:/placeholder/bin', HOME: 'C:/placeholder/home', HQ_ENV: 'C:/placeholder/hq',
    GIT_ASKPASS: ASK, SSH_ASKPASS: SSH_ASK, SSH_AUTH_SOCK: SOCK,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*', GIT_CONFIG_PARAMETERS: "'core.autocrlf'='false'",
  });
  const before = snap(SRC);
  const out = FF.failFastEnv(SRC);
  check('1b. both GIT_SET variables are set: GIT_TERMINAL_PROMPT 0 and GCM_INTERACTIVE never, the values seat runs get (seat-env.mjs GIT_SET)',
    out.GIT_TERMINAL_PROMPT === '0' && out.GCM_INTERACTIVE === 'never' && json(Object.keys(SE.GIT_SET).sort()) === json(['GCM_INTERACTIVE', 'GIT_TERMINAL_PROMPT'])
    && Object.entries(SE.GIT_SET).every(([k, v]) => out[k] === v), json(out));
  check('1c. GIT_ASKPASS and SSH_ASKPASS are gone', !hasI(out, 'GIT_ASKPASS') && !hasI(out, 'SSH_ASKPASS'), json(out));
  check('1d. GIT_SSH_COMMAND, unset in the input, is ssh -o BatchMode=yes', out.GIT_SSH_COMMAND === 'ssh -o BatchMode=yes', out.GIT_SSH_COMMAND);
  const kept = Object.keys(SRC).filter((k) => !/ASKPASS$/.test(k));
  check('1e. everything else stays as it was (SSH_AUTH_SOCK, PATH, HOME, HQ_ENV, the GIT_CONFIG_* entries, so no credential.helper reset), and nothing else is added',
    kept.every((k) => out[k] === SRC[k]) && json(Object.keys(out).sort()) === json([...kept, 'GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_SSH_COMMAND'].sort())
    && !Object.values(out).some((v) => /credential\.helper/i.test(v)), json(out));
  const open = { ...SRC, GIT_TERMINAL_PROMPT: '1' }, openBefore = snap(open);
  const outOpen = FF.failFastEnv(open);
  check('1f. failFastEnv leaves its input unchanged (a frozen one: no write is even tried; an open one too) and returns a new object',
    snap(SRC) === before && Object.isFrozen(SRC) && out !== SRC && snap(open) === openBefore && outOpen !== open && outOpen.GIT_TERMINAL_PROMPT === '0', snap(open));
  const over = FF.failFastEnv({ GIT_TERMINAL_PROMPT: '1', GCM_INTERACTIVE: 'always' });
  check('1g. a value already there is replaced: GIT_TERMINAL_PROMPT 1 -> 0, GCM_INTERACTIVE always -> never', over.GIT_TERMINAL_PROMPT === '0' && over.GCM_INTERACTIVE === 'never', json(over));
  const mixed = Object.freeze({ Git_AskPass: ASK, ssh_askpass: SSH_ASK, gcm_interactive: 'always', Git_Terminal_Prompt: '1', Path: 'C:/placeholder/bin' });
  const m = FF.failFastEnv(mixed);
  check('1h. any spelling (Windows env names): Git_AskPass and ssh_askpass go; gcm_interactive and Git_Terminal_Prompt end as one GCM_INTERACTIVE never and one GIT_TERMINAL_PROMPT 0; Path stays',
    !hasI(m, 'GIT_ASKPASS') && !hasI(m, 'SSH_ASKPASS') && json(keysI(m, 'GCM_INTERACTIVE')) === json(['GCM_INTERACTIVE']) && m.GCM_INTERACTIVE === 'never'
    && json(keysI(m, 'GIT_TERMINAL_PROMPT')) === json(['GIT_TERMINAL_PROMPT']) && m.GIT_TERMINAL_PROMPT === '0' && m.Path === 'C:/placeholder/bin', json(m));
  const own = 'ssh -i C:/placeholder/deploy-key -o IdentitiesOnly=yes';
  const s1 = FF.failFastEnv({ GIT_SSH_COMMAND: own }), s2 = FF.failFastEnv({ git_ssh_command: 'plink -batch' });
  check('1i. a GIT_SSH_COMMAND already set is kept as it is, in any spelling, never with a second copy beside it',
    s1.GIT_SSH_COMMAND === own && json(keysI(s1, 'GIT_SSH_COMMAND')) === json(['GIT_SSH_COMMAND']) && json(keysI(s2, 'GIT_SSH_COMMAND')) === json(['git_ssh_command']) && s2.git_ssh_command === 'plink -batch', json({ s1, s2 }));
  const s3 = FF.failFastEnv({ Git_Ssh_Command: '' });
  check('1j. an empty GIT_SSH_COMMAND counts as unset: one GIT_SSH_COMMAND, ssh -o BatchMode=yes', json(keysI(s3, 'GIT_SSH_COMMAND')) === json(['GIT_SSH_COMMAND']) && s3.GIT_SSH_COMMAND === FF.FAILFAST_SSH, json(s3));
  const target = { ...SRC };
  const want = snap(FF.failFastEnv(target));
  const ret = FF.applyFailFast(target);
  check('1k. applyFailFast changes its target in place, returns that same object and gives what failFastEnv gives', ret === target && snap(target) === want, snap(target));
  const t1 = snap(target);
  FF.applyFailFast(target);
  const t2 = snap(target);
  FF.applyFailFast(target);
  const mt = { ...mixed };
  FF.applyFailFast(mt);
  const mt1 = snap(mt);
  FF.applyFailFast(mt);
  check('1l. applyFailFast is idempotent: a second and a third call change nothing (a mixed-case target too), and failFastEnv\'s output is a fixed point',
    t1 === t2 && t2 === snap(target) && snap(mt) === mt1 && snap(FF.failFastEnv(out)) === snap(out), json({ t1, t2, mt1, mt: snap(mt) }));
  // the defaults: process.env, saved and put back around the calls
  const NAMES = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'SSH_AUTH_SOCK'];
  const saved = Object.fromEntries(NAMES.map((n) => [n, getI(process.env, n)]));
  try {
    for (const n of NAMES) for (const k of keysI(process.env, n)) delete process.env[k];
    Object.assign(process.env, { GIT_ASKPASS: ASK, SSH_ASKPASS: SSH_ASK, SSH_AUTH_SOCK: SOCK, GCM_INTERACTIVE: 'auto' });
    const envBefore = snap(process.env);
    const viaDefault = FF.failFastEnv();
    const unchanged = snap(process.env) === envBefore;
    const r = FF.applyFailFast();
    check('1m. the defaults are process.env: failFastEnv() reads it and leaves it unchanged; applyFailFast() changes it in place and returns it',
      unchanged && viaDefault.GIT_TERMINAL_PROMPT === '0' && viaDefault.SSH_AUTH_SOCK === SOCK && !hasI(viaDefault, 'GIT_ASKPASS')
      && r === process.env && process.env.GIT_TERMINAL_PROMPT === '0' && process.env.GCM_INTERACTIVE === 'never' && process.env.GIT_SSH_COMMAND === FF.FAILFAST_SSH
      && !hasI(process.env, 'GIT_ASKPASS') && !hasI(process.env, 'SSH_ASKPASS') && process.env.SSH_AUTH_SOCK === SOCK, json(NAMES.map((n) => [n, getI(process.env, n)])));
  } finally {
    for (const n of NAMES) { for (const k of keysI(process.env, n)) delete process.env[k]; if (saved[n] !== undefined) process.env[n] = saved[n]; }
  }
  let threw = null, odd = null;
  try { odd = [FF.applyFailFast(null), FF.applyFailFast('x'), FF.applyFailFast(0), FF.failFastEnv(null)]; } catch (e) { threw = e; }
  check('1n. a target that is not an object comes back as it is, failFastEnv(null) gives the rule alone, never a throw',
    !threw && odd[0] === null && odd[1] === 'x' && odd[2] === 0 && json(odd[3]) === json({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: FF.FAILFAST_SSH }), threw?.stack || json(odd));
  const src = fs.readFileSync(MOD, 'utf8'), me = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  check('1o. the module imports only seat-env.mjs (GIT_SET): no file, process or network module', json(src.split(/\r?\n/).filter((l) => /^\s*import\b/.test(l))) === json(["import { GIT_SET } from './seat-env.mjs';"]));
  check('1p. no em or en dash in the module or this test', ![src, me].some((s) => /[\u2013\u2014]/.test(s)));
});

// =====================================================================
await section('2. the hook-in: tools/hq.mjs applies the rule right after its imports when it runs as HQ', async () => {
  const lines = fs.readFileSync(HQ_MJS, 'utf8').split(/\r?\n/);
  const first = lines.findIndex((l) => /^import\s/.test(l));
  let i = first;
  while (i >= 0 && i < lines.length && (/^import\s/.test(lines[i]) || /^\s*\/\//.test(lines[i]) || !lines[i].trim())) i++;
  const imports = lines.filter((l) => /^import\s*\{\s*applyFailFast\s*\}\s*from\s*'\.\/lib\/git-failfast\.mjs';/.test(l));
  check('2a. tools/hq.mjs imports applyFailFast from ./lib/git-failfast.mjs once, in its top import block', first >= 0 && imports.length === 1 && lines.indexOf(imports[0]) > first && lines.indexOf(imports[0]) < i, json(imports));
  const calls = lines.filter((l) => /\bapplyFailFast\(/.test(l) && !/^\s*\/\//.test(l) && !/^import\s/.test(l));
  const guard = lines.find((l) => l === "if (path.resolve(process.argv[1] || '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {");
  // the top block's imports: each one whole line (bindings, from, the module, the semicolon), a relative module a file on disk
  const block = first >= 0 ? lines.slice(first, i).filter((l) => /^import\s/.test(l)) : [];
  const specOf = (l) => (l.match(/^import\s[^'"]*?\bfrom\s'([^']+)';(?:\s*\/\/.*)?$/) || l.match(/^import\s'([^']+)';(?:\s*\/\/.*)?$/) || [])[1] || null;
  const broken = block.filter((l) => { const s = specOf(l); return !s || (s.startsWith('.') && !fs.existsSync(path.resolve(path.dirname(HQ_MJS), s))); });
  check('2b. ...and calls it once, on the first line of code after that block, under the same run-as-HQ test as main(); every import in that block is one whole line, and each relative one names a file that exists',
    calls.length === 1 && lines[i] === calls[0] && !!guard && calls[0] === `${guard.slice(0, -2)} applyFailFast();` && block.length > 0 && !broken.length,
    json({ next: lines[i], calls, guard: !!guard, imports: block.length, broken }));
  // two children on the scratch state folder, each with placeholders the rule changes; a preload prints their env at exit
  const NAMES = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'SSH_AUTH_SOCK'];
  const reporter = path.join(SCRATCH, 'report-env.cjs'), importer = path.join(SCRATCH, 'import-hq.mjs');
  fs.writeFileSync(reporter, [
    "const fs = require('node:fs');",
    `const names = ${json(NAMES)};`,
    "process.on('exit', () => { const env = {}; for (const n of names) { const k = Object.keys(process.env).find((x) => x.toUpperCase() === n); env[n] = k === undefined ? null : process.env[k]; } fs.writeSync(1, `\\nFAILFAST-ENV ${JSON.stringify(env)}\\n`); });",
    '',
  ].join('\n'));
  fs.writeFileSync(importer, "await import(process.argv[2]);\nprocess.exit(0);\n");
  const placeholders = { GIT_ASKPASS: path.join(SCRATCH, 'placeholder-askpass.cmd'), SSH_ASKPASS: path.join(SCRATCH, 'placeholder-ssh-askpass.cmd'), SSH_AUTH_SOCK: path.join(SCRATCH, 'placeholder-agent.sock'), GCM_INTERACTIVE: 'auto' };
  const env = {};
  for (const [k, v] of Object.entries(ORIG)) if (!/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*|GIT_TERMINAL_PROMPT|GCM_INTERACTIVE|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|SSH_AUTH_SOCK)$/i.test(k)) env[k] = v;
  Object.assign(env, placeholders, { HQ_ENV: SCRATCH });
  const run = (args) => {
    const r = spawnSync(process.execPath, ['--require', reporter, ...args], { cwd: SCRATCH, env, encoding: 'utf8', windowsHide: true, timeout: CHILD_MS });
    const m = [...String(r.stdout || '').matchAll(/^FAILFAST-ENV (\{.*\})$/gm)].pop();
    let got = null;
    try { got = m ? JSON.parse(m[1]) : null; } catch {}
    return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || r.error?.message || ''), got };
  };
  const cli = run([HQ_MJS]);
  check('2c. node tools/hq.mjs (its usage, scratch HQ_ENV) ends with the rule in its env: GIT_TERMINAL_PROMPT 0, GCM_INTERACTIVE never, GIT_SSH_COMMAND ssh -o BatchMode=yes, no askpass, SSH_AUTH_SOCK kept',
    cli.code === 0 && cli.out.includes('HQ: the shared nervous system') && json(cli.got) === json({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: FF.FAILFAST_SSH, GIT_ASKPASS: null, SSH_ASKPASS: null, SSH_AUTH_SOCK: placeholders.SSH_AUTH_SOCK }),
    `${cli.code} ${json(cli.got)} ${cli.err.slice(-300)}`);
  const lib = run([importer, pathToFileURL(HQ_MJS).href]);
  check('2d. a process that only imports hq.mjs keeps its env as it was (no GIT_TERMINAL_PROMPT, GCM_INTERACTIVE auto, the placeholders, no GIT_SSH_COMMAND)',
    lib.code === 0 && json(lib.got) === json({ GIT_TERMINAL_PROMPT: null, GCM_INTERACTIVE: 'auto', GIT_SSH_COMMAND: null, GIT_ASKPASS: placeholders.GIT_ASKPASS, SSH_ASKPASS: placeholders.SSH_ASKPASS, SSH_AUTH_SOCK: placeholders.SSH_AUTH_SOCK }),
    `${lib.code} ${json(lib.got)} ${lib.err.slice(-300)}`);
});

// =====================================================================
await section('3. live, no network: a 401 from a local server makes git ls-remote fail at once under failFastEnv', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="hq-git-failfast"', 'Content-Type': 'text/plain', Connection: 'close' });
    res.end('401 Unauthorized\n');
  });
  // the port HQ tests never use (the default server port); the lease pool never hands it out
  const bindError = PORT === NEVER ? new Error(`port ${PORT} is one HQ tests never use`) : await new Promise((resolve) => { server.once('error', resolve); server.listen(PORT, '127.0.0.1', () => resolve(null)); });
  if (!check(`3a. the 401 server listens on 127.0.0.1:${PORT}${portNote(PORT)}, never ${NEVER}`, !bindError, bindError && `${bindError.code || 'refused'}: ${bindError.message}; another copy of this suite or another server holds it, pass --port`)) return;
  try {
    const base = {};
    for (const [k, v] of Object.entries(ORIG)) if (!/^(GIT_TERMINAL_PROMPT|GCM_INTERACTIVE|GIT_ASKPASS|SSH_ASKPASS)$/i.test(k)) base[k] = v;
    const env = FF.failFastEnv(base);
    check('3b. the base env has no GIT_TERMINAL_PROMPT and no GCM_INTERACTIVE, so the git below has them from failFastEnv alone', !hasI(base, 'GIT_TERMINAL_PROMPT') && !hasI(base, 'GCM_INTERACTIVE') && env.GIT_TERMINAL_PROMPT === '0' && env.GCM_INTERACTIVE === 'never');
    const url = `http://127.0.0.1:${PORT}/r.git`;
    const t0 = Date.now();
    const r = await new Promise((resolve) => {
      let stdout = '', stderr = '';
      let c;
      try { c = spawn('git', ['-c', 'credential.helper=', '-c', 'core.askPass=', 'ls-remote', url], { cwd: SCRATCH, env, windowsHide: true, timeout: LIMIT_MS, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: null, signal: null, error: e, stdout, stderr, ms: Date.now() - t0 }); return; }
      c.stdout.on('data', (d) => { stdout += d; });
      c.stderr.on('data', (d) => { stderr += d; });
      c.on('error', (e) => resolve({ code: null, signal: null, error: e, stdout, stderr, ms: Date.now() - t0 }));
      c.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - t0 }));
    });
    const detail = `code ${r.code}, signal ${r.signal}, ${r.ms} ms, ${r.error?.message || ''} ${r.stderr.trim().slice(-400)}`;
    check(`3c. git ls-remote exits by itself with a non-zero code inside the ${LIMIT_MS / 1000} s spawn timeout (${r.ms} ms)`, !r.error && r.signal === null && Number.isInteger(r.code) && r.code !== 0 && r.ms < LIMIT_MS, detail);
    check(`3d. ...well inside it: under ${LIMIT_MS / 2000} s`, r.ms < LIMIT_MS / 2, detail);
    check('3e. git\'s stderr says terminal prompts disabled (GIT_TERMINAL_PROMPT=0 ended the username prompt), and no ref was listed', /terminal prompts disabled/i.test(r.stderr) && !r.stdout.trim(), detail);
    check('3f. the server saw git\'s request (GET /r.git/info/refs) and answered it 401', seen.some((s) => s.startsWith('GET /r.git/info/refs')), json(seen));
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  }
});

console.log(`\ngit-failfast: ${pass} passed, ${fail} failed`);
process.exit(fail);
