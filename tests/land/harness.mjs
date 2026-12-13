#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/harness.mjs: the shared harness of the landing tests in tests/land/ (tools/lib/land.mjs, land after
// approval). The test files beside it import it; run alone (node tests/land/harness.mjs) it does nothing and exits 0.
// The same file is also the child driver those tests start for each land.mjs action (--drive, at the end).
//
// The code root is two folders above this file (import.meta.url): no argument, status file or variable names it.
// A test file calls startRun(name) once, then kase(name, fn) for each case, then finish().
//   startRun(name)   one run folder, fs.mkdtempSync(<os.tmpdir()>/partwise-land-), refused when the temp folder sits
//                    inside the code root. In it: land.log (the details), a git config file of the run's own
//                    (GIT_CONFIG_GLOBAL with GIT_CONFIG_NOSYSTEM, so no hook, include, signing, maintenance or
//                    fsmonitor setting of this machine applies; hooks point at an empty folder and every transport is
//                    off), npm's cache and config files, and tmp/, the TEMP and TMP of every child. Every child gets
//                    this process's env without its GIT_, HQ_, npm_, CLAUDE_, MOCK_ and PARTWISE_ variables, HQ and
//                    NODE_OPTIONS, plus the made-up author and the settings above.
//   makeCase(slug)   <run>/<nn>-<slug>/ with a scratch state folder state/ and a made-up repo at
//                    state/projects/project-a, where the default config's first project resolves in scratch mode:
//                    branch main, a made-up author, no remote, and a package.json whose test script fails while
//                    fail.flag is there and, while slow.flag is there, starts a child of its own and runs on past any
//                    time limit (both write their pids and a heartbeat to the probe folder PARTWISE_LAND_PROBE names).
//   setup(slug, files, { yes, testScript })   a case whose part 1 of task T1 has its branch one commit past main, a
//                    critic PASS pinned to that head and, unless yes is false, the user's yes for it.
//   drive(c, args, { land, env })   one land.mjs action in a child node process: this file with --drive, its cwd and
//                    HQ_ENV at the case's state folder; land: the land settings for that call.
//   guardClean(expect, c)   the check every driven case makes: each child ran with the scratch guard on, and the
//                    guard wrote no refusal (runtime/scratch-guard.log).
//   fates(list, since)   for the time-out case: whether each probed process (its pid and its heartbeat file) is gone
//                    after the hold or outlived it (alive is a signal 0 probe; nothing here stops a process).
//   finish()         the totals line. When every check passed the run folder is removed, only after a check that it
//                    sits directly in os.tmpdir() with the partwise-land- prefix; else it is kept and its path printed.
//                    Exit 0 only when no check failed.
// The driver (--drive <action> ...) runs only when HQ_ENV is the state/ folder of a case inside a partwise-land- run
// folder and config.mjs takes it as a scratch folder. It installs the scratch guard before land.mjs loads, so land.mjs
// can write, run git in, start or stop nothing outside that state folder, and its answer (one JSON line on stdout) says
// whether the guard was on. Actions: part <task> <n>, pass, peek, lane <task> <n>, approve <task> <n> <commit> <yes|no>,
// tick (two dispatch ticks, then the wait for the pass they started) and api (the drop-in names).
// Made-up values only: the author, an address joined at run time, task ids, titles, branches and the sample project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
export const CODE = path.resolve(path.dirname(HERE), '..', '..');
const LIB = path.join(CODE, 'tools', 'lib');
export const LAND = path.join(LIB, 'land.mjs');
export const PREFIX = 'partwise-land-';
const WIN = process.platform === 'win32';
const keyOf = (p) => (WIN ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));
const inside = (p, dir) => { const rel = path.relative(keyOf(dir), keyOf(p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// ---------- made-up values ----------
export const T1 = '20990101-0000-abcd';   // task ids in the shape land.mjs takes
export const T2 = '20990101-0001-abce';
export const BR = 'work/t-p1';
const WHO = 'Test Author';
const MAIL = ['tester', 'example.com'].join('@');
const DROP = /^(GIT_|HQ_|NPM_|CLAUDE_|MOCK_|PARTWISE_)|^(HQ|NODE_OPTIONS|TEMP|TMP|TMPDIR)$/i;

export const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the run folder ----------
let NAME = '', RUN = null, TMP_HOME = null, LOGFILE = null, ENV_BASE = null, caseNo = 0;
const results = [];
export const log = (s) => { if (LOGFILE) { try { fs.appendFileSync(LOGFILE, `${s}\n`); } catch {} } };

export function startRun(name) {
  if (RUN) return RUN;
  NAME = String(name);
  if (!fs.existsSync(LAND)) { console.log(`land/${NAME}: tools/lib/land.mjs is not in the code root above tests/land`); process.exit(1); }
  TMP_HOME = path.resolve(os.tmpdir());
  if (inside(TMP_HOME, CODE)) { console.log(`land/${NAME}: the temp folder is inside the code root; point TEMP and TMP elsewhere`); process.exit(1); }
  RUN = fs.mkdtempSync(path.join(TMP_HOME, PREFIX));
  LOGFILE = path.join(RUN, 'land.log');
  const gitconfig = path.join(RUN, 'gitconfig');
  const hooks = path.join(RUN, 'no-hooks');
  const tmp = path.join(RUN, 'tmp');
  const npm = path.join(RUN, 'npm');
  for (const d of [hooks, tmp, npm]) fs.mkdirSync(d, { recursive: true });
  for (const f of ['npmrc', 'npmrc-global']) fs.writeFileSync(path.join(npm, f), '');
  const fwd = (p) => p.replace(/\\/g, '/');
  fs.writeFileSync(gitconfig, [
    '[init]', '\tdefaultBranch = main',
    '[core]', '\tautocrlf = false', `\thooksPath = "${fwd(hooks)}"`, '\tfsmonitor = false', '\tlongpaths = true',
    '[commit]', '\tgpgsign = false',
    '[tag]', '\tgpgsign = false',
    '[gc]', '\tauto = 0',
    '[maintenance]', '\tauto = false',
    '[protocol]', '\tallow = never',
    '[advice]', '\tdetachedHead = false',
    '',
  ].join('\n'));
  const kept = {};
  for (const [k, v] of Object.entries(process.env)) if (!DROP.test(k)) kept[k] = v;
  ENV_BASE = {
    ...kept,
    GIT_AUTHOR_NAME: WHO, GIT_AUTHOR_EMAIL: MAIL, GIT_COMMITTER_NAME: WHO, GIT_COMMITTER_EMAIL: MAIL,
    GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: RUN, GIT_TERMINAL_PROMPT: '0',
    npm_config_cache: path.join(npm, 'cache'), npm_config_userconfig: path.join(npm, 'npmrc'), npm_config_globalconfig: path.join(npm, 'npmrc-global'),
    TEMP: tmp, TMP: tmp, TMPDIR: tmp,
  };
  log(`land/${NAME}: run ${path.basename(RUN)}, node ${process.version}`);
  return RUN;
}

// ---------- git and the made-up repo ----------
export function git(cwd, args, { ok = true } = {}) {
  const r = spawnSync('git', ['-C', cwd, ...args], { cwd: RUN, encoding: 'utf8', windowsHide: true, env: ENV_BASE, timeout: 60000 });
  if (ok && r.status !== 0) throw new Error(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').trim().slice(0, 300)}`);
  return { code: r.status, out: String(r.stdout || '').trim() };
}
export const sha = (repo, ref) => { const r = git(repo, ['rev-parse', '--verify', '--quiet', ref], { ok: false }); return r.code === 0 ? r.out : ''; };
export const parentsOf = (repo, commit) => git(repo, ['rev-list', '--parents', '-n', '1', commit]).out.split(/\s+/).slice(1);
export const put = (repo, rel, text) => { const f = path.join(repo, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
function commitAll(repo, msg) { git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', msg]); return sha(repo, 'HEAD'); }

// the made-up repo's test: fails while fail.flag is there; while slow.flag is there it starts child.js and runs on
const TEST_JS = [
  "// the made-up repo's test: it fails while fail.flag is there; while slow.flag is there it starts a child of its own",
  '// and runs on past any time limit, each writing its pid and a heartbeat to the probe folder its env names',
  "const fs = require('fs');",
  "const path = require('path');",
  "const { spawn } = require('child_process');",
  "const probe = process.env.PARTWISE_LAND_PROBE || '';",
  "if (fs.existsSync('fail.flag')) { console.log('fail.flag is present'); process.exitCode = 1; }",
  "else if (fs.existsSync('slow.flag')) {",
  '  if (probe) {',
  "    const child = spawn(process.execPath, [path.join(__dirname, 'child.js')], { detached: true, stdio: 'ignore', windowsHide: true });",
  "    fs.writeFileSync(path.join(probe, 'test.json'), JSON.stringify({ pid: process.pid, ppid: process.ppid, child: child.pid }));",
  "    const beat = path.join(probe, 'test.beat');",
  "    const tick = () => { try { fs.appendFileSync(beat, Date.now() + '\\n'); } catch {} };",
  '    tick();',
  '    setInterval(tick, 100);',
  '  }',
  '  setTimeout(() => process.exit(0), 120000);',
  "} else console.log('tests ok');",
  '',
].join('\n');
const CHILD_JS = [
  '// started by test.js while slow.flag is there: it writes its pid and a heartbeat until it is stopped (or for 120 s)',
  "const fs = require('fs');",
  "const path = require('path');",
  "const probe = process.env.PARTWISE_LAND_PROBE || '';",
  'if (probe) {',
  "  fs.writeFileSync(path.join(probe, 'child.json'), JSON.stringify({ pid: process.pid, ppid: process.ppid }));",
  "  const beat = path.join(probe, 'child.beat');",
  "  const tick = () => { try { fs.appendFileSync(beat, Date.now() + '\\n'); } catch {} };",
  '  tick();',
  '  setInterval(tick, 100);',
  '}',
  'setTimeout(() => process.exit(0), 120000);',
  '',
].join('\n');

export function makeCase(slug, { testScript = true } = {}) {
  const dir = path.join(RUN, `${String(++caseNo).padStart(2, '0')}-${slug}`);
  const state = path.join(dir, 'state');
  const repo = path.join(state, 'projects', 'project-a');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  put(repo, 'package.json', `${JSON.stringify({ name: 'project-a', version: '1.0.0', private: true, scripts: testScript ? { test: 'node test.js' } : {} }, null, 2)}\n`);
  put(repo, 'test.js', TEST_JS);
  put(repo, 'child.js', CHILD_JS);
  put(repo, 'README.md', 'A made-up repo for the landing tests.\n');
  commitAll(repo, 'base');
  return { slug, dir, state, repo, drives: 0, guarded: 0 };
}
export function branchFrom(repo, name, from, files) {
  git(repo, ['checkout', '-q', '-b', name, from]);
  for (const [f, t] of Object.entries(files)) put(repo, f, t);
  const head = commitAll(repo, `work on ${name}`);
  git(repo, ['checkout', '-q', 'main']);
  return head;
}
export function addTo(repo, name, files) {
  git(repo, ['checkout', '-q', name]);
  for (const [f, t] of Object.entries(files)) put(repo, f, t);
  const head = commitAll(repo, `more work on ${name}`);
  git(repo, ['checkout', '-q', 'main']);
  return head;
}

// ---------- made-up tasks and parts in the case's state folder ----------
export function task(c, id) {
  const dir = path.join(c.state, 'tasks', id);
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'task.json'), `${JSON.stringify({ id, title: 'a made-up task', status: 'running', cwd: c.repo, project: 'project-a' }, null, 2)}\n`);
}
export const partFile = (c, id, n) => path.join(c.state, 'tasks', id, 'parts', String(n), 'status.json');
export function part(c, id, n, fields) {
  const f = partFile(c, id, n);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const cur = readJson(f) || { n, title: `made-up part ${n}`, status: 'done' };
  fs.writeFileSync(f, `${JSON.stringify({ ...cur, ...fields }, null, 2)}\n`);
}
export const passAtHead = (head) => ({ round: 1, verdict: 'PASS', notes: 'a made-up pass', class: 'small', time: new Date().toISOString(), head });
export const landOf = (c, id, n) => readJson(partFile(c, id, n))?.land || null;
export const unchanged = (c, tip0) => sha(c.repo, 'refs/heads/main') === tip0;
// a branch one commit past main with a PASS at its head, and the yes unless asked not to
export function setup(slug, files, { yes = true, testScript = true } = {}) {
  const c = makeCase(slug, { testScript });
  const head = branchFrom(c.repo, BR, 'main', files);
  const tip0 = sha(c.repo, 'refs/heads/main');
  task(c, T1);
  part(c, T1, 1, { branch: BR, repoRoot: c.repo, critic: passAtHead(head), filesChanged: Object.keys(files) });
  if (yes) drive(c, ['approve', T1, 1, head, 'yes']);
  return { c, head, tip0 };
}

// ---------- one land.mjs action per child process ----------
export function drive(c, args, { land = null, env = {} } = {}) {
  const r = spawnSync(process.execPath, [HERE, '--drive', ...args.map(String)], {
    cwd: c.state, encoding: 'utf8', windowsHide: true, timeout: 300000,
    env: { ...ENV_BASE, HQ_ENV: c.state, ...(land ? { PARTWISE_LAND_SETTINGS: JSON.stringify(land) } : {}), ...env },
  });
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let j = null;
  try { j = JSON.parse(lines[lines.length - 1]); } catch {}
  c.drives += 1;
  if (j?.guarded === true) c.guarded += 1;
  log(`[${c.slug}] ${args[0]} -> exit ${r.status}: ${lines.slice(-1)[0] || '(no output)'}${r.stderr ? ` | stderr: ${String(r.stderr).trim().slice(0, 600)}` : ''}`);
  return j && j.out !== undefined ? j.out : { error: j?.error || `driver exit ${r.status}` };
}
export function guardClean(expect, c) {
  const refused = fs.existsSync(path.join(c.state, 'runtime', 'scratch-guard.log'));
  expect('every land.mjs child ran with the scratch guard on, and the guard refused nothing', c.drives > 0 && c.guarded === c.drives && !refused, `${c.guarded} of ${c.drives} guarded, refusals ${refused ? 'logged' : 'none'}`);
}

// ---------- probed processes (the slow test and its child) ----------
// a signal 0 probe only: it stops nothing
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
// the newest heartbeat a probed process appended (ms), 0 when none
export function lastBeat(file) {
  const lines = readText(file).split('\n').slice(0, -1);
  for (let i = lines.length - 1; i >= 0; i--) { const t = Number(lines[i]); if (Number.isFinite(t) && t > 0) return t; }
  return 0;
}
// list: [{ role, pid, beat (its heartbeat file) }]. Each one's fate after the hold at `since`: gone when it is seen not
// running within settleMs, or when its pid is still listed but it wrote no heartbeat since the hold (that pid names
// another process now: taken); outlived when it wrote a heartbeat after the hold, whatever happened next.
export async function fates(list, since, { settleMs = 10000 } = {}) {
  const out = {};
  for (const p of list) out[p.role] = { pid: p.pid, gone: false, outlived: false, taken: false, why: '' };
  const live = list.filter((p) => Number.isInteger(p.pid) && p.pid > 0);
  const t0 = Date.now();
  for (;;) {
    for (const p of live) if (!out[p.role].gone && !alive(p.pid)) Object.assign(out[p.role], { gone: true, why: 'not running' });
    if (live.every((p) => out[p.role].gone) || Date.now() - t0 >= settleMs) break;
    await sleep(100);
  }
  for (const p of list) {
    const o = out[p.role];
    if (!(Number.isInteger(p.pid) && p.pid > 0)) { o.why = 'it wrote no pid'; continue; }
    const last = lastBeat(p.beat);
    if (last > since) { Object.assign(o, { gone: false, outlived: true, why: `pid ${p.pid} wrote a heartbeat ${last - since} ms after the hold` }); continue; }
    if (!o.gone) Object.assign(o, { gone: true, taken: true, why: `pid ${p.pid} is listed but silent since the hold: another process has that pid now` });
  }
  return out;
}

// ---------- cases and the count ----------
export async function kase(name, fn) {
  const checks = [];
  let note = '';
  const expect = (label, cond, detail = '') => {
    checks.push({ label, ok: !!cond });
    log(`[${name}] ${cond ? 'ok' : 'FAILED'}: ${label}${!cond && detail ? ` | ${detail}` : ''}`);
    return !!cond;
  };
  expect.note = (s) => { note = String(s || ''); log(`[${name}] note: ${note}`); };
  try { await fn(expect); } catch (e) { checks.push({ label: 'the case ran without an error', ok: false }); log(`[${name}] ERROR: ${e?.stack || e}`); }
  if (!checks.length) checks.push({ label: 'the case made a check', ok: false });
  const failed = checks.filter((x) => !x.ok);
  results.push({ name, checks: checks.length, failed: failed.length });
  const tail = [note, failed.length ? `first failed: ${failed[0].label}` : ''].filter(Boolean).join('; ');
  console.log(`${failed.length ? 'FAIL' : 'ok  '} ${name} (${checks.length - failed.length}/${checks.length} checks${tail ? `; ${tail}` : ''})`);
}
// removes the run folder only when it sits directly in the temp folder this run started with, under the prefix
function removeRun() {
  const base = path.basename(RUN);
  if (keyOf(path.dirname(RUN)) !== keyOf(TMP_HOME) || !base.startsWith(PREFIX) || base.length <= PREFIX.length) return { ok: false, text: `run folder kept: ${RUN} (not a ${PREFIX} folder of the temp folder)` };
  try { fs.rmSync(RUN, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  catch (e) { return { ok: false, text: `run folder kept: ${RUN} (removal failed: ${e?.code || e?.message || e})` }; }
  return fs.existsSync(RUN) ? { ok: false, text: `run folder kept: ${RUN} (still there after the removal)` } : { ok: true, text: 'run folder removed' };
}
export function finish() {
  const cases = results.length, failedCases = results.filter((r) => r.failed).length;
  const checks = results.reduce((s, r) => s + r.checks, 0), failedChecks = results.reduce((s, r) => s + r.failed, 0);
  log(`total: ${cases} cases, ${failedCases} failed; ${checks} checks, ${failedChecks} failed`);
  const clean = !failedCases && cases > 0;
  const where = clean ? removeRun() : { ok: false, text: `run folder kept: ${RUN}` };
  const line = `land/${NAME}: ${cases} cases, ${cases - failedCases} passed, ${failedCases} failed; ${checks} checks, ${failedChecks} failed; ${where.text}`;
  process.stdout.write(`${line}\n`, () => process.exit(clean && where.ok ? 0 : 1));
}

// ---------- the driver: one land.mjs action, run by drive() in a child process ----------
async function driver(argv) {
  let guarded = false;
  const done = (o, code = 0) => process.stdout.write(`${JSON.stringify({ guarded, ...o })}\n`, () => process.exit(code));
  const state = process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : '';
  const run = state ? path.dirname(path.dirname(state)) : '';
  if (!state || path.basename(state) !== 'state' || !path.basename(run).startsWith(PREFIX)) return done({ error: 'HQ_ENV is not the state folder of a case in a partwise-land- run folder' }, 2);
  const lib = (f) => pathToFileURL(path.join(LIB, f)).href;
  const C = await import(lib('config.mjs'));
  if (!C.IS_SCRATCH || keyOf(C.ENV) !== keyOf(state) || !C.installScratchGuard() || !C.scratchGuardInstalled()) return done({ error: 'config.mjs did not take HQ_ENV as a scratch folder with its guard on' }, 2);
  guarded = true;
  const L = await import(lib('land.mjs'));
  const settings = process.env.PARTWISE_LAND_SETTINGS ? JSON.parse(process.env.PARTWISE_LAND_SETTINGS) : null;
  const opts = settings ? { config: { ...C.USER_CONFIG, land: settings } } : {};
  const [action, a, b, d, e] = argv;
  const answer = (out) => done({ out });
  try {
    if (action === 'part') return answer(await L.landPart(a, Number(b), opts));
    if (action === 'pass') return answer(await L.landPass(opts));
    if (action === 'peek') return answer(L.peekQueue());
    if (action === 'lane') {
      const p = JSON.parse(fs.readFileSync(path.join(C.ENV, 'tasks', a, 'parts', b, 'status.json'), 'utf8'));
      return answer({ lane: L.partLanding({ ...p, n: Number(b) }, null, { taskId: a }) });
    }
    if (action === 'approve') {
      const A = await import(lib('needs-you-answered.mjs'));
      return answer(A.writeLandApproval({ task: a, part: Number(b), commit: d, answer: e, verdict: 'PASS', by: 'tester', origin: 'test' }, { file: A.landApprovalsFile() }));
    }
    if (action === 'tick') {
      const lines = [];
      const ctx = { tasks: [], partsOf: () => [], active: new Map(), liveRuns: new Map(), stopRun: () => {}, savePart: () => {}, thread: (t, n, s) => lines.push(s), now: Date.now() };
      const first = L.dispatchTick(ctx, opts);
      const second = L.dispatchTick(ctx, opts);
      const lock = path.join(C.ENV, 'runtime', 'land.lock');
      const t0 = Date.now();
      while (fs.existsSync(lock) && Date.now() - t0 < 180000) await sleep(100);
      await sleep(200);
      return answer({ first, second, lines: lines.length, lockGone: !fs.existsSync(lock) });
    }
    if (action === 'api') {
      const said = [];
      const names = ['dispatchTick', 'peekQueue', 'productRepo', 'productHeadsOf', 'productHeadReads', 'unionAttrs', 'partLanding', 'landCommand'];
      let heads = null;
      try { heads = L.productHeadsOf(C.ENV, null, 'not-a-task', null); } catch { heads = 'threw'; }
      return answer({
        functions: names.filter((k) => typeof L[k] === 'function'),
        heads, reads: L.productHeadReads(C.ENV, {}), attrs: L.unionAttrs(C.ENV),
        repo: L.productRepo(a), elsewhere: L.productRepo(path.dirname(C.ENV)),
        other: await L.landCommand('status', []), list: await L.landCommand('land', ['list'], { out: (s) => said.push(s) }), listLines: said.length,
        settings: L.landSettings(),
      });
    }
    return done({ error: 'unknown action' }, 2);
  } catch (err) { return done({ error: String(err?.message || err).slice(0, 300) }, 1); }
}

if (process.argv[1] && keyOf(process.argv[1]) === keyOf(HERE)) {
  if (process.argv[2] === '--drive') await driver(process.argv.slice(3));
  else console.log('harness.mjs: the shared helpers of the tests in tests/land; nothing runs on its own');
}
