#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Boot smoke test (plan part 6, First boot 2): start tools/hq.mjs serve on a new, empty state folder with the mock
// Claude CLI, ask GET /api/v2/overview until it answers or the deadline passes, then stop only what this test started.
//
//   node tests/smoke/boot.mjs [--port N] [--base <folder>] [--keep]
//     --port N         the port to serve on; refused when it is one of tests/lib/free-port.mjs NEVER_PORTS (the live
//                      server's and the protected ones). Default: a free port the OS assigns on 127.0.0.1
//     --base <folder>  where the run folder is made (default: the OS temp folder); refused when the run folder, its
//                      state folder or its home folder would be inside this repo
//     --keep           keep the run folder (state folder, home folder, server.log) afterwards
//
// The server runs as `node tools/hq.mjs serve <port> --quiet` with the repo root as its cwd, a timeout, and an env
// made from this process's: HQ, every HQ_* variable and CLAUDE_CONFIG_DIR dropped, then HQ_ENV set to the new state
// folder, HQ_REAL_ENV to the repo root, HQ_CLAUDE_EXE to tools/lib/mock-claude.mjs (a stand-in that spends nothing),
// USERPROFILE and HOME to the run's own home folder. Its output goes to server.log in the run folder; on a failure
// the last lines of that log are printed.
//
// Checks, each printed PASS or FAIL, then "<n> passed, <m> failed"; the exit code is 0 only with no FAIL:
//   run folder   a new run folder with an empty state folder and a separate home folder, all outside the repo
//   port         nothing listens on the port before the start
//   start        the server process starts and stays up until it answers
//   overview     GET /api/v2/overview answers 200 with a JSON object body (the token the server writes for its own
//                port, the per-port server token file in the state folder, goes in X-HQ-Token; it is never printed)
//   shape        the body's top-level keys are the documented eight, in order (OVERVIEW_KEYS in the header of
//                tools/lib/api/overview.mjs; the same list tests/server/overview.mjs pins), and needsYou.count is 0: an
//                empty state folder holds no question, guard hold or land approval, so nothing can need the user
//   stop         the server's process tree is killed (tests/lib/children.mjs killTree) and the server has exited
//   port free    nothing listens on the port afterwards (tests/lib/free-port.mjs freePort, scratch = the run folder;
//                it stops nothing that is not this test's)
//   git status   git status --porcelain of the repo is the same before and after (an INFO line outside a git checkout)
//   cleanup      the run folder is removed (skipped with --keep)
// Imports: Node built-ins, tests/lib/children.mjs and tests/lib/free-port.mjs only; neither reads an HQ folder, and
// nothing here imports tools/lib/config.mjs, so this process never resolves the HQ folder named in its own env.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnChild, killTree } from '../lib/children.mjs';
import { freePort, NEVER_PORTS } from '../lib/free-port.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HQ_MJS = path.join(REPO, 'tools', 'hq.mjs');
const MOCK = path.join(REPO, 'tools', 'lib', 'mock-claude.mjs');
const DEADLINE_MS = 90000;     // the overview's deadline from the start (at least 60 s, as the plan asks)
const POLL_MS = 500;
const ASK_MS = 10000;          // one request's own timeout
const EXIT_WAIT_MS = 15000;    // how long the stop waits for the server's exit
const LOG_TAIL = 40;
const OVERVIEW_KEYS = ['needsYou', 'runs', 'slots', 'limit', 'mode', 'tasks', 'health', 'time'];

const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return !!ok; };
const info = (text) => console.log(`INFO ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function inside(parent, p) {
  const rel = path.relative(parent, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const insideRepo = (p) => inside(real(REPO), real(p)) || inside(path.resolve(REPO), path.resolve(p));

function parseArgs(argv) {
  const out = { port: null, base: os.tmpdir(), keep: false, errors: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep') out.keep = true;
    else if (a === '--port') {
      const v = argv[++i];
      const n = /^\d+$/.test(String(v ?? '')) ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > 65535) out.errors.push(`--port needs a whole number from 1 to 65535 (got ${v ?? 'nothing'})`);
      else out.port = n;
    } else if (a === '--base') {
      const v = argv[++i];
      if (!v) out.errors.push('--base needs a folder');
      else out.base = path.resolve(v);
    } else out.errors.push(`unknown argument ${a}`);
  }
  if (out.port !== null && NEVER_PORTS.includes(out.port)) out.errors.push(`--port ${out.port} is refused: never ${NEVER_PORTS.join(', ')}`);
  return out;
}

// a free port the OS assigns on 127.0.0.1 (listen on 0, read it, close)
function osPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
// true when nothing listens on 127.0.0.1:port now (a listen there succeeds)
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

function gitStatus() {
  const r = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return r.status === 0 ? r.stdout : null;
}

function childEnv(state, home) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = k.toUpperCase();
    if (K === 'HQ' || K.startsWith('HQ_') || K === 'CLAUDE_CONFIG_DIR') continue;
    env[k] = v;
  }
  Object.assign(env, { HQ_ENV: state, HQ_REAL_ENV: REPO, HQ_CLAUDE_EXE: MOCK, USERPROFILE: home, HOME: home });
  return env;
}

function logTail(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return '(no server log)'; }
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  return lines.length ? lines.slice(-LOG_TAIL).map((l) => `  | ${l}`).join('\n') : '(the server log is empty)';
}

const exited = (child) => child.exitCode !== null || child.signalCode !== null;
function waitExit(child, ms) {
  if (exited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(exited(child)), ms);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}

// GET /api/v2/overview with the server's own token -> { status, body, text } or { error }
async function askOverview(port, token) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/v2/overview`, { headers: { 'X-HQ-Token': token }, signal: AbortSignal.timeout(ASK_MS) });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = undefined; }
    return { status: r.status, body, text };
  } catch (e) { return { error: String(e?.cause?.code || e?.name || e?.message || e) }; }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.errors.length) { for (const e of args.errors) console.log(`FAIL arguments: ${e}`); console.log('0 passed, 1 failed'); return 1; }

  // ---------- run folder ----------
  // refused before anything is made when the base folder is in the repo (the run, state and home folders sit below it)
  if (insideRepo(args.base) || insideRepo(path.join(args.base, 'boot-x', 'state')) || insideRepo(path.join(args.base, 'boot-x', 'home'))) {
    check('run folder', false, 'the base folder is inside the repo, so the state and home folders would be too; give --base a folder outside it');
    return finish(null, args);
  }
  let run = null, state = null, home = null, log = null;
  try {
    fs.mkdirSync(args.base, { recursive: true });
    run = fs.mkdtempSync(path.join(args.base, 'boot-'));
    state = path.join(run, 'state');
    home = path.join(run, 'home');
    log = path.join(run, 'server.log');
  } catch (e) { check('run folder', false, `could not make it under the base folder: ${e.message}`); return finish(null, args); }
  if (insideRepo(run) || insideRepo(state) || insideRepo(home)) {   // a junction or link under the base can still point in
    check('run folder', false, 'it resolves inside the repo; give --base a folder outside it');
    return finish(run, args, { removeRun: true });
  }
  fs.mkdirSync(state); fs.mkdirSync(home);
  const empty = fs.readdirSync(state).length === 0 && fs.readdirSync(home).length === 0;
  if (!check('run folder', empty, empty ? `${path.basename(run)} under the base folder, with an empty state folder and a separate home folder, outside the repo` : 'the new state or home folder is not empty')) return finish(run, args);

  // ---------- port ----------
  let port = args.port;
  if (port === null) { try { port = await osPort(); info(`port ${port} (assigned by the OS on 127.0.0.1)`); } catch (e) { check('port', false, `no free port from the OS: ${e.message}`); return finish(run, args); } }
  if (NEVER_PORTS.includes(port)) { check('port', false, `${port} is refused: never ${NEVER_PORTS.join(', ')}`); return finish(run, args); }
  if (!check('port', await portFree(port), `nothing listens on 127.0.0.1:${port} before the start`)) return finish(run, args);

  const gitBefore = gitStatus();
  if (gitBefore === null) info('git status: the repo is not a git checkout here (or git did not answer), so the before and after check is skipped');

  // ---------- start ----------
  const out = fs.openSync(log, 'a');
  let child;
  try {
    child = spawnChild(process.execPath, [HQ_MJS, 'serve', String(port), '--quiet'], { cwd: REPO, env: childEnv(state, home), stdio: ['ignore', out, out], timeout: DEADLINE_MS + 60000 });
  } catch (e) {
    fs.closeSync(out);
    check('start', false, `the server did not start: ${e.message}`);
    return finish(run, args, { gitBefore });
  }
  fs.closeSync(out);
  let spawnError = null;
  child.once('error', (e) => { spawnError = e; });
  const t0 = Date.now();

  // ---------- overview ----------
  const tokenFile = path.join(state, 'runtime', `token.${port}`);
  let token = '', last = null, answered = null;
  while (Date.now() - t0 < DEADLINE_MS) {
    if (spawnError || exited(child)) break;
    if (!token) { try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch {} }
    if (token) {
      last = await askOverview(port, token);
      if (last.status !== undefined) { answered = last; break; }
    }
    await sleep(POLL_MS);
  }
  const upMs = Date.now() - t0;
  const startedOk = !!child.pid && !spawnError && (answered !== null || !exited(child));
  check('start', startedOk, startedOk ? `pid ${child.pid}, up until it answered` : spawnError ? `spawn error: ${spawnError.message}` : `the server exited (code ${child.exitCode ?? child.signalCode}) after ${Math.round(upMs / 1000)} s`);
  let overviewOk = false;
  if (answered) {
    const isObject = answered.body !== null && typeof answered.body === 'object' && !Array.isArray(answered.body);
    overviewOk = check('overview', answered.status === 200 && isObject, `${answered.status}${isObject ? ', a JSON object' : answered.body === undefined ? ', not JSON' : ', JSON but not an object'} after ${Math.round(upMs / 100) / 10} s`);
    if (overviewOk) {
      const keys = Object.keys(answered.body);
      const keysOk = keys.length === OVERVIEW_KEYS.length && keys.every((k, i) => k === OVERVIEW_KEYS[i]);
      const count = answered.body.needsYou?.count;
      check('shape', keysOk && count === 0, `${keysOk ? 'the documented eight keys in order' : `keys ${keys.join(', ')}`}; needsYou.count ${count}`);
    } else info(`answer: ${String(answered.text || '').replace(/\s+/g, ' ').slice(0, 300)}`);
  } else {
    check('overview', false, !token ? `no token file for port ${port} within ${Math.round(upMs / 1000)} s` : `no answer within ${Math.round(upMs / 1000)} s (last try: ${last?.error || 'none'})`);
  }
  if (!overviewOk) console.log(`server log, last lines:\n${logTail(log)}`);

  // ---------- stop ----------
  killTree(child);
  const gone = await waitExit(child, EXIT_WAIT_MS);
  check('stop', gone, gone ? `the server's tree was killed and pid ${child.pid} has exited` : `pid ${child.pid} is still running ${EXIT_WAIT_MS / 1000} s after the kill`);
  const why = await freePort(port, { scratch: [run], timeoutMs: 15000 });
  check('port free', why === '', why === '' ? `nothing listens on ${port}` : why);

  return finish(run, args, { gitBefore });
}

function finish(run, args, { gitBefore = undefined, removeRun = false } = {}) {
  if (gitBefore !== undefined && gitBefore !== null) {
    const after = gitStatus();
    check('git status', after === gitBefore, after === gitBefore ? 'unchanged' : after === null ? 'git did not answer afterwards' : 'git status --porcelain changed while the server ran');
  }
  if (run && (!args.keep || removeRun)) {
    let err = null;
    try { fs.rmSync(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { err = e; }
    check('cleanup', !err && !fs.existsSync(run), err ? `the run folder could not be removed: ${err.message}` : 'the run folder is removed');
  } else if (run) info(`--keep: the run folder ${path.basename(run)} is kept under the base folder`);
  const passed = results.filter(Boolean).length, failed = results.length - passed;
  console.log(`${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.log(`FAIL boot test: ${e?.stack || e}`); console.log('0 passed, 1 failed'); process.exitCode = 1; });
