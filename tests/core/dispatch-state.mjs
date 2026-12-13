#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tools/lib/dispatch-state.mjs and its helpers, in this process on a scratch state folder, no server and no port:
// 1. Files: readJson gives a fresh object each call (a change nobody saves never reaches the next read), dflt when missing
//    or broken; a write by another process (a new size, or the same size with a newer mtime) and by a plain fs write in
//    this process show at the next read; a file written under RACY_MS ago is read again, an older one comes from memory.
// 2. Write-through: the file holds the text when writeFile returns (no temp file left), writes of one file land in
//    order and the last one wins, reads in between see each one; nothing is ever pending: a process that writes and
//    exits at once leaves its last write on disk (the flush on stop); a folder removed meanwhile is made again.
// 3. partNumbers: the numbered folders in order, a new one seen at once, other entries ignored, a missing folder [].
// 4. git: gitMemo runs the caller's call once, then answers from memory and refreshes off the loop once GIT_TTL_MS old
//    (the old answer serving meanwhile); endTurn runs its handler in a later turn after its git commands ran off the
//    loop, and gitOnce answers from them inside it only; an entry's codes keep the output of those exit codes (a
//    merge-tree conflict's 1), any other end answers null.
// 4b. gitWarm (task 20260101-0900-c3d4 part 2): gitMemo's first answer read off the loop ahead of its first call, so
//    that call answers from memory; null kept when git itself ends non-zero; a key already in memory left as it is; a
//    folder outside the scratch state folder (no helper thread for it) keeps nothing, so its first call runs in place.
// 5. Starts: startTurn in order, one per turn of the loop, its result or its throw; a start waits for the next loop
//    iteration while a tick ran in this one; later() hands a runWorker handle at once (pid 0, onPid after its turn),
//    kill() before its turn ends it as killed with no process, after it passes to the run.
// 6. mergedTick: two calls in one synchronous run never merge; a tick queued before another of the same loop iteration
//    began merges when nothing changed, not after a write, a new sig or a clock jump, nor when queued later.
// 6b. Heavy turns, one per loop iteration: a run's end behind a tick, and a start behind a run's end, wait a turn; outside
//    the server (no loop monitor) a tick never waits; in the server (loop-health.mjs's monitor started here with a fake
//    clock) a tick behind a heavy turn waits one turn and runs again(), and while the loop's timers stay late a start and
//    a tick wait at most MAX_WAITS turns, then run; two run ends that waited out late timers together still run in two
//    loop iterations, the second one more turn behind the first (task 20260101-0900-a1b2).
// 9. loop-health.mjs's site log: every block of 50 ms or more with what ran (siteAttribute), loopBlocks' 200 ms rule
//    unchanged, none without the seam, the last SITE_LOG_MAX kept; HQ_LOOP_SITES_FILE writes it every sample.
// 9b. Own time (task 20260101-0900-c3d4), a diagnosis beside a block's ms: a block's ownMs is the own clock from the
//    last stamp (or block tick) at or before its due time to its end; null with no own clock or one that throws; the
//    spawn counter alone counts a process start and never times it, and with timeSpawns on its wall ms counts in full
//    (spawnWaits, ownClock); with HQ_LOOP_SITES_FILE the real clock gives a 150 ms CPU-bound stretch 100 ms or more and a
//    150 ms wait under 50, process starts are timed, the file carries n and ownNowMs and is written every sample;
//    stopLoopHealth stops the stamps and the timing; without the file (the live server) ownMs stays null and no process
//    start is timed.
// Node 24, no packages, nothing paid, never the live HQ folder.
//
//   node tests/core/dispatch-state.mjs [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIVE_ENV = path.resolve(process.env.HQ_ENV || ROOT);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const ENV = scratchDir('dispatch-state');
if (same(ENV, LIVE_ENV) || same(ENV, ROOT)) { console.log('refusing: scratch HQ_ENV resolved to a real HQ folder'); process.exit(2); }
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
for (const d of ['runtime', 'tasks', 'comms', 'projects']) fs.mkdirSync(path.join(ENV, d), { recursive: true });
if (fs.existsSync(path.join(ROOT, 'workers.txt'))) fs.copyFileSync(path.join(ROOT, 'workers.txt'), path.join(ENV, 'workers.txt'));   // the worker list, when the tree has one
const DS = await import('../../tools/lib/dispatch-state.mjs');
const DW = await import('../../tools/lib/data-worker.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { if (ok) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}${detail ? `: ${detail}` : ''}`); } return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const turn = () => new Promise((r) => setImmediate(r));
const show = (o) => JSON.stringify(o);
const at = (...p) => path.join(ENV, ...p);
const delta = (f) => { const a = DS.stats(); f(); const b = DS.stats(); return Object.fromEntries(Object.keys(b).filter((k) => typeof b[k] === 'number').map((k) => [k, b[k] - (a[k] || 0)])); };
const other = (code) => execFileSync(process.execPath, ['-e', code], { windowsHide: true, timeout: 30000 });
console.log(`dispatch-state tests: code ${ROOT}, scratch ${ENV}`);

// =====================================================================
await section('1. files: fresh objects, other writers seen at the next read, the racy rule', async () => {
  const f = at('tasks', '20261020-0600-aaaa', 'task.json');
  check('a missing file reads dflt (and null as text)', DS.readJson(f, { none: 1 }).none === 1 && DS.readText(f) === null);
  DS.writeFile(f, JSON.stringify({ id: 'a', status: 'running', messages: [] }, null, 2));
  const a = DS.readJson(f);
  a.status = 'cancelled'; a.messages.push('unsaved');
  const b = DS.readJson(f);
  check('readJson gives a fresh object each call: a change nobody saved never reaches the next read', b.status === 'running' && b.messages.length === 0 && a !== b, show(b));
  fs.writeFileSync(at('runtime', 'broken.json'), '{ not json');
  check('a broken file reads dflt', DS.readJson(at('runtime', 'broken.json'), 'dflt') === 'dflt');
  await sleep(DS.RACY_MS + 50);
  DS.readJson(f);   // the settling read (the file's mtime is now over RACY_MS old)
  const hit = delta(() => DS.readJson(f));
  check('an unchanged file over RACY_MS old comes from memory (a stat, no read)', hit.hits === 1 && hit.reads === 0, show(hit));
  other(`require('fs').writeFileSync(${JSON.stringify(f)}, JSON.stringify({ id: 'a', status: 'done', by: 'another process' }, null, 2))`);
  check('another process writes it (a new size): the next read shows it', DS.readJson(f)?.by === 'another process' && DS.readJson(f).status === 'done');
  await sleep(DS.RACY_MS + 50); DS.readJson(f); DS.readJson(f);
  const text = fs.readFileSync(f, 'utf8').replace('"done"', '"fail"');   // the same length
  other(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(f)}, ${JSON.stringify(text)});const t=new Date(Date.now()+5000);fs.utimesSync(${JSON.stringify(f)},t,t)`);
  check('the same size with a newer mtime: the next read shows it', DS.readJson(f)?.status === 'fail', DS.readText(f));
  fs.writeFileSync(f, JSON.stringify({ id: 'a', status: 'queued', by: 'a plain fs write here' }));
  check('a plain fs write in this process (the merge queue, an API route): the next read shows it', DS.readJson(f)?.by === 'a plain fs write here');
  const g = at('tasks', '20261020-0600-aaaa', 'parts', '1', 'status.json');
  DS.writeFile(g, JSON.stringify({ n: 1, status: 'running' }));
  const racy = delta(() => { DS.readJson(g); DS.readJson(g); });
  check('a file written under RACY_MS ago is read again on each call (its mtime step could hide a second writer)', racy.reads === 2 && racy.hits === 0, show(racy));
  await sleep(DS.RACY_MS + 50);
  const settle = delta(() => { DS.readJson(g); DS.readJson(g); DS.readJson(g); });
  check('then one read settles it and the next come from memory', settle.reads === 1 && settle.hits === 2, show(settle));
  fs.rmSync(g);
  check('a deleted file reads dflt at once', DS.readJson(g, 'gone') === 'gone');
});

// =====================================================================
await section('2. write-through: on disk when it returns, in order, nothing pending at exit', async () => {
  const f = at('tasks', '20261020-0601-bbbb', 'parts', '2', 'status.json');
  const seen = [];
  for (let i = 1; i <= 25; i++) { DS.writeFile(f, JSON.stringify({ n: 2, round: i })); seen.push(JSON.parse(fs.readFileSync(f, 'utf8')).round === i && DS.readJson(f).round === i); }
  check('each write is on disk and read back when writeFile returns (read-your-writes), in order', seen.every(Boolean), show(seen));
  check('the last write wins; no temp file is left', DS.readJson(f).round === 25 && !fs.readdirSync(path.dirname(f)).some((x) => x.endsWith('.tmp')), fs.readdirSync(path.dirname(f)).join(','));
  // the flush on stop: a process writes 40 versions and exits at once; its last write is what another process reads
  const g = at('runtime', 'exit-at-once.json');
  const code = `const DS = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'dispatch-state.mjs')).href)}); for (let i = 1; i <= 40; i++) DS.writeFile(${JSON.stringify(g)}, JSON.stringify({ v: i })); process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HQ_ENV: ENV }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  check('a process that writes and exits at once leaves its last write on disk (nothing pending to flush)', r.status === 0 && JSON.parse(fs.readFileSync(g, 'utf8')).v === 40, `${r.status} ${r.stderr}`);
  // a folder removed meanwhile (the task archived or deleted by hand) is made again, as the old writeFile's mkdir did
  const h = at('tasks', '20261020-0602-cccc', 'task.json');
  DS.writeFile(h, '{"v":1}');
  fs.rmSync(path.dirname(h), { recursive: true, force: true });
  DS.writeFile(h, '{"v":2}');
  check('a folder removed after a write is made again on the next write', DS.readJson(h)?.v === 2);
});

// =====================================================================
await section('3. partNumbers', async () => {
  const dir = at('tasks', '20261020-0603-dddd', 'parts');
  check('a missing parts folder lists none', DS.partNumbers(dir).length === 0);
  for (const n of [3, 1, 10]) fs.mkdirSync(path.join(dir, String(n)), { recursive: true });
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  fs.mkdirSync(path.join(dir, 'tmp'));
  check('the numbered folders in number order, other entries ignored', show(DS.partNumbers(dir)) === '[1,3,10]', show(DS.partNumbers(dir)));
  fs.mkdirSync(path.join(dir, '2'));
  check('a new part folder shows at once', show(DS.partNumbers(dir)) === '[1,2,3,10]', show(DS.partNumbers(dir)));
  await sleep(DS.RACY_MS + 50); DS.partNumbers(dir);
  const d = delta(() => DS.partNumbers(dir));
  check('an unchanged folder over RACY_MS old is not listed again', d.listHits === 1 && d.lists === 0, show(d));
  const copy = DS.partNumbers(dir); copy.push(99);
  check('the answer is a copy', !DS.partNumbers(dir).includes(99));
});

// =====================================================================
const repo = at('projects', 'repo');
const g = (...a) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=Fixture', '-c', 'user.email=test3@example.com', '-C', repo, ...a], { encoding: 'utf8', windowsHide: true, timeout: 60000 }).trim();
await section('4. git: gitMemo off the loop after GIT_TTL_MS; endTurn and gitOnce', async () => {
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  g('init', '-q', '-b', 'main'); g('add', 'a.txt'); g('commit', '-q', '-m', 'one');
  const head1 = g('rev-parse', 'HEAD');
  let runs = 0;
  const run = () => { runs++; return g('rev-parse', 'HEAD'); };
  const v1 = DS.gitMemo(repo, ['rev-parse', 'HEAD'], run);
  const v2 = DS.gitMemo(repo, ['rev-parse', 'HEAD'], run);
  check('gitMemo: the caller\'s call the first time, memory the next', v1 === head1 && v2 === head1 && runs === 1, `${runs}`);
  check('no folder: the caller\'s call each time (as before)', DS.gitMemo(undefined, ['x'], () => 'a') === 'a' && DS.gitMemo('', ['x'], () => 'b') === 'b');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n'); g('commit', '-q', '-am', 'two');
  const head2 = g('rev-parse', 'HEAD');
  const realNow = Date.now;
  Date.now = () => realNow() + DS.GIT_TTL_MS + 1000;
  let v3;
  const off0 = DS.stats().gitOff;
  try { v3 = DS.gitMemo(repo, ['rev-parse', 'HEAD'], run); } finally { Date.now = realNow; }
  check('past GIT_TTL_MS: the old answer at once, a refresh off the loop, the caller\'s call not run', v3 === head1 && runs === 1 && DS.stats().gitOff === off0 + 1, `${v3} ${runs}`);
  let v4 = null;
  for (let i = 0; i < 100 && v4 !== head2; i++) { await sleep(50); v4 = DS.gitMemo(repo, ['rev-parse', 'HEAD'], run); }
  check('the refreshed answer lands from the helper thread (the same command)', v4 === head2 && runs === 1, `${v4} vs ${head2}`);
  // endTurn: the handler in a later turn, after its git commands ran off the loop
  let inside = null, outsideRuns = 0, ranSync = false, handled = false;
  DS.endTurn(() => { handled = true; inside = DS.gitOnce(repo, ['rev-parse', 'HEAD'], () => { outsideRuns++; return 'run in place'; }); }, [[repo, ['rev-parse', 'HEAD']]]);
  ranSync = handled;
  for (let i = 0; i < 100 && !handled; i++) await sleep(20);
  check('endTurn: the handler runs later, never in the caller\'s turn', !ranSync && handled);
  check('inside the handler gitOnce answers from the git read off the loop (the caller\'s call not run)', inside === head2 && outsideRuns === 0, `${inside} ${outsideRuns}`);
  check('after the handler gitOnce runs the caller\'s call again', DS.gitOnce(repo, ['rev-parse', 'HEAD'], () => 'in place') === 'in place');
  let plain = false;
  DS.endTurn(() => { plain = true; });
  check('endTurn without git: not in the caller\'s turn', plain === false);
  await turn(); await turn();
  check('  and in a turn soon after', plain === true);
  // an entry's codes, the exit codes whose output answers (critic-class.mjs gateGit: git
  // merge-tree ends 1 on a conflict and names the files); without them an exit 1 answers null, as before
  g('checkout', '-q', '-b', 'side', head1); fs.writeFileSync(path.join(repo, 'a.txt'), 'side\n'); g('commit', '-q', '-am', 'side'); g('checkout', '-q', 'main');
  const MT = ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'main', 'side'];
  const endOf = (entry) => new Promise((resolve) => DS.endTurn(() => resolve(DS.gitOnce(repo, MT, () => 'run in place')), [entry]));
  const kept = await endOf([repo, MT, [0, 1]]);
  check('endTurn with codes [0, 1]: a merge-tree conflict (exit 1) answers its output, the tree id then the file', /^[0-9a-f]{40}\na\.txt$/.test(String(kept)), show(kept));
  check('  without codes the same exit 1 answers null (as before), never the caller\'s call', await endOf([repo, MT]) === null);
  check('  a clean merge (exit 0) answers its tree id alone', /^[0-9a-f]{40}$/.test(String(await new Promise((resolve) => DS.endTurn(() => resolve(DS.gitOnce(repo, ['merge-tree', '--write-tree', '--name-only', 'main', 'main'], () => 'x')), [[repo, ['merge-tree', '--write-tree', '--name-only', 'main', 'main'], [0, 1]]])))));
});

// =====================================================================
await section('4b. gitWarm: gitMemo\'s first answer read off the loop ahead of its first call (task 20260101-0900-c3d4 part 2)', async () => {
  const ROOT_ARGS = ['rev-parse', '--show-toplevel'];
  const inPlace = (cwd) => { try { return execFileSync('git', ['-c', `safe.directory=${cwd.replace(/\\/g, '/')}`, '-C', cwd, ...ROOT_ARGS], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60000 }).trim(); } catch { return null; } };   // dispatch.mjs gitq's call
  let runs = 0;
  const run = (cwd) => () => { runs++; return inPlace(cwd); };
  const sub = path.join(repo, 'sub'); fs.mkdirSync(sub, { recursive: true });
  const off0 = DS.stats().gitOff, w0 = DS.stats().warmed;
  const kept = await DS.gitWarm(sub, ROOT_ARGS);
  const v = DS.gitMemo(sub, ROOT_ARGS, run(sub));
  check('a repo folder: kept from the helper thread, and the first gitMemo answers it from memory (the caller\'s call not run)', kept === true && runs === 0 && v === inPlace(sub) && !!v && DS.stats().gitOff === off0 + 1 && DS.stats().warmed === w0 + 1, show({ kept, runs, v, want: inPlace(sub) }));
  const gone = at('projects', 'no-such-folder');
  const keptGone = await DS.gitWarm(gone, ROOT_ARGS);
  const vGone = DS.gitMemo(gone, ROOT_ARGS, run(gone));
  check('git itself ends non-zero (a folder that is not there, exit 128): null is kept, as the caller\'s call gives, and that call is not run', keptGone === true && vGone === null && inPlace(gone) === null && runs === 0, show({ keptGone, vGone, runs }));
  const other = at('projects', 'memo-first'); fs.mkdirSync(other, { recursive: true });
  DS.gitMemo(other, ROOT_ARGS, () => 'from the first call');
  const keptOther = await DS.gitWarm(other, ROOT_ARGS);
  check('a key already in memory is left as it is', keptOther === false && DS.gitMemo(other, ROOT_ARGS, () => 'run again') === 'from the first call');
  const outside = path.resolve(ROOT);   // outside the scratch state folder: no helper thread for it (offOk), as gitMemo's refresh
  const keptOut = await DS.gitWarm(outside, ['rev-parse', '--is-inside-work-tree', '--warm-test']);
  let outRuns = 0;
  const vOut = DS.gitMemo(outside, ['rev-parse', '--is-inside-work-tree', '--warm-test'], () => { outRuns++; return 'in place'; });
  check('a folder outside the scratch state folder keeps nothing: the first gitMemo runs the caller\'s call, as before', keptOut === false && vOut === 'in place' && outRuns === 1, show({ keptOut, vOut, outRuns }));
  check('no folder: nothing read, nothing kept', await DS.gitWarm('', ROOT_ARGS) === false && await DS.gitWarm(undefined, ROOT_ARGS) === false);
});

// =====================================================================
await section('5. starts: one per turn, in order; waits after a tick; later() handles', async () => {
  const log = [];
  const p1 = DS.startTurn(() => { log.push('a'); setImmediate(() => log.push('between')); return 1; });
  const p2 = DS.startTurn(() => { log.push('b'); return 2; });
  const p3 = DS.startTurn(() => { throw new Error('boom'); });
  check('startTurn runs nothing in the caller\'s turn', log.length === 0);
  const r = await Promise.allSettled([p1, p2, p3]);
  check('in order, one per turn of the loop (a callback queued by the first runs before the second)', show(log) === show(['a', 'between', 'b']), show(log));
  check('each promise gives its start\'s result, or its throw', r[0].value === 1 && r[1].value === 2 && r[2].status === 'rejected' && /boom/.test(r[2].reason?.message), show(r.map((x) => x.status)));
  // a start waits for the next loop iteration while a tick ran in this one
  const w0 = DS.stats().waited;
  let ran = false;
  await new Promise((resolve) => {
    setImmediate(() => { DS.mergedTick(() => 'sig', Date.now()); });   // a tick in this check phase
    DS.startTurn(() => { ran = true; resolve(); });   // its turn comes in the same check phase, after the tick
  });
  check('a start queued behind a tick of the same loop iteration waits a turn, then runs', ran && DS.stats().waited === w0 + 1, `${DS.stats().waited - w0}`);
  // later(): a handle at once, the run in its own turn
  const pids = [];
  let made = 0, resolveReal;
  const real = () => { made++; return { pid: 4321, kill() { resolveReal({ killed: true, text: 'the real run was killed' }); }, done: new Promise((r) => { resolveReal = r; }) }; };
  const h = DS.later(real, { onPid: (p) => pids.push(p), sessionId: 'sess-1' });
  check('later(): a handle at once with pid 0, nothing started yet', h.pid === 0 && made === 0);
  await turn(); await turn();
  check('its turn: the run starts, pid known, onPid called with it', made === 1 && h.pid === 4321 && show(pids) === '[4321]', `${made} ${h.pid} ${show(pids)}`);
  h.kill();
  check('kill() after it started passes to the run, done gives the run\'s result', (await h.done).text === 'the real run was killed');
  let never = 0;
  const k0 = DS.stats().killedEarly;
  const h2 = DS.later(() => { never++; return real(); }, { sessionId: 'sess-2' });
  h2.kill();
  const r2 = await h2.done;
  await turn(); await turn();
  check('kill() before its turn: no process ever, done gives a killed run with nothing streamed', never === 0 && r2.killed === true && r2.isError === true && r2.tokens.work === 0 && r2.text === '' && r2.sessionId === 'sess-2' && DS.stats().killedEarly === k0 + 1, show(r2));
  const h3 = DS.later(() => { throw new Error('spawn failed'); });
  const r3 = await h3.done;
  check('a run that throws at its start ends as an error result (no process)', r3.killed === false && r3.isError === true && /spawn failed/.test(r3.stderr), show(r3));
  // the spawn copies process.env: in its turn it sees the environment of the call (a caller that set a variable for this
  // start and removed it once the part was saved running), and the process's own environment is back after it
  process.env.PERF1_LATER_SET = 'at the call';
  delete process.env.PERF1_LATER_GONE;
  let seen = null;
  const h4 = DS.later(() => { seen = { set: process.env.PERF1_LATER_SET, gone: process.env.PERF1_LATER_GONE }; return { pid: 7, kill() {}, done: Promise.resolve({ code: 0 }) }; });
  delete process.env.PERF1_LATER_SET;
  process.env.PERF1_LATER_GONE = 'added after the call';
  await h4.done;
  check('later(): the run sees process.env as it was at the call', seen?.set === 'at the call' && seen?.gone === undefined, show(seen));
  check('  and process.env is as it was before that turn once the run started', process.env.PERF1_LATER_SET === undefined && process.env.PERF1_LATER_GONE === 'added after the call');
  delete process.env.PERF1_LATER_GONE;
});

// =====================================================================
await section('6. mergedTick: one tick per loop iteration for what it covers', async () => {
  let sig = 'jobs|active';
  const s = () => sig;
  await turn();
  check('two calls in one synchronous run never merge (tick() twice in a row)', DS.mergedTick(s, Date.now()) === false && DS.mergedTick(s, Date.now()) === false);
  await turn(); await turn();
  const out = {};
  await new Promise((resolve) => {
    setImmediate(() => { out.a = DS.mergedTick(s, Date.now()); setImmediate(() => { out.c = DS.mergedTick(s, Date.now()); resolve(); }); });
    setImmediate(() => { out.b = DS.mergedTick(s, Date.now()); });
  });
  check('queued before the first began, nothing changed: merged; queued after it began: runs', out.a === false && out.b === true && out.c === false, show(out));
  await turn(); await turn();
  const out2 = {};
  await new Promise((resolve) => {
    setImmediate(() => { out2.a = DS.mergedTick(s, Date.now()); });
    setImmediate(() => { DS.writeFile(at('runtime', 'between.json'), '{}'); });
    setImmediate(() => { out2.b = DS.mergedTick(s, Date.now()); resolve(); });
  });
  check('a write through dispatch-state in between: the second runs', out2.a === false && out2.b === false, show(out2));
  await turn(); await turn();
  const out3 = {};
  await new Promise((resolve) => {
    setImmediate(() => { out3.a = DS.mergedTick(s, Date.now()); });
    setImmediate(() => { sig = 'jobs+1|active'; });
    setImmediate(() => { out3.b = DS.mergedTick(s, Date.now()); resolve(); });
  });
  check('a new sig in between (a run started or ended, a task opened): the second runs', out3.a === false && out3.b === false, show(out3));
  await turn(); await turn();
  const out4 = {};
  await new Promise((resolve) => {
    setImmediate(() => { out4.a = DS.mergedTick(s, Date.now()); });
    setImmediate(() => { out4.b = DS.mergedTick(s, Date.now() + DS.MERGE_MS + 5); resolve(); });
  });
  check('a clock MERGE_MS or more on (a fake clock moved): the second runs', out4.a === false && out4.b === false, show(out4));
});

// =====================================================================
await section('6b. heavy turns: one per loop iteration', async () => {
  const LH = await import('../../tools/lib/loop-health.mjs');
  await turn(); await turn();
  // a run's end queued behind a tick of the same loop iteration
  const e0 = DS.stats().endWaited, order = [];
  await new Promise((resolve) => {
    setImmediate(() => { DS.mergedTick(() => 'sig-6b', Date.now()); order.push('tick'); });
    DS.endTurn(() => { order.push('end'); resolve(); });
  });
  check('a run\'s end behind a tick of the same loop iteration waits a turn, then runs', show(order) === show(['tick', 'end']) && DS.stats().endWaited === e0 + 1, `${show(order)} ${DS.stats().endWaited - e0}`);
  await turn(); await turn();
  // a start queued behind a run's end of the same loop iteration
  const w0 = DS.stats().waited, seq = [];
  await new Promise((resolve) => {
    DS.endTurn(() => { seq.push('end'); });
    DS.startTurn(() => { seq.push('start'); resolve(); });
  });
  check('a start behind a run\'s end of the same loop iteration waits a turn, then runs', show(seq) === show(['end', 'start']) && DS.stats().waited === w0 + 1, `${show(seq)} ${DS.stats().waited - w0}`);
  await turn(); await turn();
  // outside the server nothing makes a tick wait
  check('no loop monitor in this process: loopWatched() false, timersLateMs() 0', LH.loopWatched() === false && LH.timersLateMs() === 0);
  let again0 = 0;
  const r0 = {};
  await new Promise((resolve) => {
    setImmediate(() => { DS.noteHeavy(); });
    setImmediate(() => { r0.a = DS.mergedTick(() => 'sig-6b-0', Date.now(), () => { again0++; }); resolve(); });
  });
  await turn(); await turn();
  check('outside the server a tick never waits, even behind a heavy turn (again() never runs)', r0.a === false && again0 === 0, `${show(r0)} ${again0}`);
  // in the server: the monitor runs (a fake clock, its timers never fire here)
  let perf = 0;
  LH.startLoopHealth({ everyMs: 1e9, blockEveryMs: 1e9, tickMs: 100, perfNow: () => perf });
  try {
    check('a loop monitor in this process: loopWatched() true, timersLateMs() 0 before its block timer is due', LH.loopWatched() === true && LH.timersLateMs() === 0);
    await turn(); await turn();
    const r1 = {};
    let runs1 = 0;
    const d0 = DS.stats().deferred;
    const again1 = () => { runs1++; r1.again = DS.mergedTick(() => 'sig-6b-1', Date.now(), again1); };
    await new Promise((resolve) => {
      setImmediate(() => { DS.noteHeavy(); });
      setImmediate(() => { r1.first = DS.mergedTick(() => 'sig-6b-1', Date.now(), again1); });
      DS.endTurn(() => resolve());   // a heavy turn after them: it waits behind the one of that iteration too
    });
    for (let i = 0; i < 4; i++) await turn();
    check('in the server a tick behind a heavy turn of its loop iteration is skipped and again() runs it a turn later', r1.first === true && runs1 === 1 && r1.again === false && DS.stats().deferred === d0 + 1, `${show(r1)} ${runs1}`);
    check('a tick without again() never waits, in the server too', DS.mergedTick(() => 'sig-6b-1b', Date.now()) === false);
    await turn(); await turn();
    perf = 150;
    check('timersLateMs(): the ms past the block timer\'s due time', LH.timersLateMs() === 50, `${LH.timersLateMs()}`);
    const w1 = DS.stats().waited;
    let started = false;
    await DS.startTurn(() => { started = true; });
    check('while the loop\'s timers stay late a start waits MAX_WAITS turns, then runs', started && DS.stats().waited === w1 + DS.MAX_WAITS, `${DS.stats().waited - w1}`);
    await turn(); await turn();
    const results = [];
    const again2 = () => results.push(DS.mergedTick(() => 'sig-6b-2', Date.now(), again2));
    again2();
    for (let i = 0; i < 8; i++) await turn();
    check('and a tick waits at most MAX_WAITS turns, then runs', show(results) === show([true, true, true, false]), show(results));
    // task 20260101-0900-a1b2: under load the timers stay late for turns on end; two run ends queued together wait out
    // MAX_WAITS each, then the first runs and the second waits one more turn behind it (MAX_BUSY_WAITS), never both in one
    await turn(); await turn();
    const e2 = DS.stats().endWaited, order2 = [];
    await new Promise((resolve) => { DS.endTurn(() => order2.push(1)); DS.endTurn(() => { order2.push(2); resolve(); }); });
    check('two run ends that waited out late timers together run in two loop iterations: the second waits one more turn behind the first', show(order2) === show([1, 2]) && DS.stats().endWaited === e2 + 2 * DS.MAX_WAITS + 1 && DS.MAX_BUSY_WAITS > DS.MAX_WAITS, `${show(order2)} ${DS.stats().endWaited - e2}`);
  } finally { LH.stopLoopHealth(); }
  check('the monitor stopped: loopWatched() false again', LH.loopWatched() === false);
});

// =====================================================================
await section('9. loop-health.mjs: the site log beside loopBlocks, and its file (HQ_LOOP_SITES_FILE, tests only)', async () => {
  const L = await import('../../tools/lib/loop-health.mjs');
  const histogram = () => ({ count: 0, enable() {}, disable() {}, reset() {}, percentile: () => 0, max: 0 });
  check('SITE_LOG_MAX is 4096', L.SITE_LOG_MAX === 4096);
  let now = 1e12, perf = 5000;
  const asked = [];
  const siteAttribute = (a, b) => { asked.push([a, b]); return { by: 'timer lib/dispatch.mjs:880', kind: 'timer' }; };
  const m = L.createLoopMonitor({ now: () => now, perfNow: () => perf, histogram, rss: () => 0, tickMs: 100, siteAttribute });
  now += 100 + 30; perf += 100 + 30; m.tick();
  now += 100 + 120; perf += 100 + 120; m.tick();
  now += 100 + 60; perf += 100 + 60; m.tick();
  check('every block of 50 ms or more with what ran (the 120 and 60 ms ones, not the 30 ms one)', show(m.siteBlocks().map((b) => [b.ms, b.by, b.kind])) === show([[120, 'timer lib/dispatch.mjs:880', 'timer'], [60, 'timer lib/dispatch.mjs:880', 'timer']]), show(m.siteBlocks()));
  check('  asked for the window each block covers (due at the last tick plus 100 ms, until it ran)', show(asked) === show([[5230, 5350], [5450, 5510]]), show(asked));
  check('  loopBlocks keeps its 200 ms rule (no slow block, nobody named)', m.read().loopBlocks.slowBlocks === 0 && show(m.read().loopBlocks.by) === '[]');
  const plain = L.createLoopMonitor({ now: () => now, perfNow: () => perf, histogram, rss: () => 0, tickMs: 100 });
  now += 100 + 150; perf += 100 + 150; plain.tick();
  check('no siteAttribute: no site log', plain.siteBlocks().length === 0);
  for (let i = 0; i < L.SITE_LOG_MAX + 10; i++) { now += 160; perf += 160; m.tick(); }
  check('the last SITE_LOG_MAX blocks are kept', m.siteBlocks().length === L.SITE_LOG_MAX);
  const f = at('runtime', 'sites.json');
  process.env.HQ_LOOP_SITES_FILE = f;
  let clk = 1e12, p2 = 9000;
  const s = L.startLoopHealth({ everyMs: 40, blockEveryMs: 100, now: () => clk, perfNow: () => p2, histogram, rss: () => 0, siteAttribute: () => ({ by: 'timer lib/sched/service.mjs:708', kind: 'timer' }) });
  try {
    clk += 100 + 75; p2 += 100 + 75; s.tick();
    await sleep(200);
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    check('HQ_LOOP_SITES_FILE: the server monitor writes { at, pid, blocks } every sample', j.pid === process.pid && show(j.blocks.map((b) => [b.ms, b.by])) === show([[75, 'timer lib/sched/service.mjs:708']]), show(j));
    check('  siteBlocks() gives the server monitor\'s log', L.siteBlocks().length === 1);
  } finally { delete process.env.HQ_LOOP_SITES_FILE; L.stopLoopHealth(); }
  check('no monitor: siteBlocks() is []', L.siteBlocks().length === 0);
});

// =====================================================================
await section('9b. loop-health.mjs own time: each site log block\'s ownMs, the server\'s own time in its stretch (task 20260101-0900-c3d4)', async () => {
  const L = await import('../../tools/lib/loop-health.mjs');
  const histogram = () => ({ count: 0, enable() {}, disable() {}, reset() {}, percentile: () => 0, max: 0 });
  const named = () => ({ by: 'timer lib/dispatch.mjs:1185', kind: 'timer' });
  check('OWN_STAMP_MS is 10', L.OWN_STAMP_MS === 10);
  let now = 1e12, perf = 1000, own = 500;
  const step = (ms, ownMs = 0) => { now += ms; perf += ms; own += ownMs; };
  const m = L.createLoopMonitor({ now: () => now, perfNow: () => perf, histogram, rss: () => 0, tickMs: 100, siteAttribute: named, own: () => own });
  // the loop free, a stamp every 10 ms, until 5 ms before the block timer is due; then one stretch of 160 ms
  const stretch = (ownMs) => { for (let i = 0; i < 9; i++) { step(10, 1); m.stamp(); } step(5, 0); step(160, ownMs); m.tick(); };
  stretch(20);    // 20 ms of it the server's own, the rest waiting on another process's I/O or preempted
  stretch(160);   // all of it the server's own
  step(250, 120); m.tick();   // no stamp since the block timer's last tick: own time from that tick
  for (let i = 0; i < 15; i++) { step(10, 3); m.stamp(); }   // stamps past the due time (never in a real block): the base is the one at the due time
  step(110, 0); m.tick();
  check('ownMs: the own clock from the last note at or before the block\'s due time to its end', show(m.siteBlocks().map((b) => [b.ms, b.ownMs])) === show([[155, 20], [155, 160], [150, 120], [160, 15]]), show(m.siteBlocks().map((b) => [b.ms, b.ownMs])));
  check('  the wall ms and the names are as before', m.siteBlocks().every((b) => b.by === 'timer lib/dispatch.mjs:1185' && b.kind === 'timer'));
  const plain = L.createLoopMonitor({ now: () => now, perfNow: () => perf, histogram, rss: () => 0, tickMs: 100, siteAttribute: named });
  const broken = L.createLoopMonitor({ now: () => now, perfNow: () => perf, histogram, rss: () => 0, tickMs: 100, siteAttribute: named, own: () => { throw new Error('no clock'); } });
  step(250, 0); plain.stamp(); plain.tick(); broken.stamp(); broken.tick();
  check('no own clock, or one that throws: ownMs null, the block as before', show([...plain.siteBlocks(), ...broken.siteBlocks()].map((b) => [b.ms, b.ownMs, b.by])) === show([[150, null, 'timer lib/dispatch.mjs:1185'], [150, null, 'timer lib/dispatch.mjs:1185']]));
  // the real own clock: a process start's wall time counts in full, CPU counts, a wait does not. The starts are timed
  // only while timeSpawns is on: the spawn counter alone (the live server and its helper processes) counts and calls
  // straight through
  L.installSpawnCounter();
  const start = () => {   // one process start of about 250 ms: what the counter, spawnWaits() and ownClock() gained over it
    const c0 = L.spawnStats().total, w0 = L.spawnWaits(), o0 = L.ownClock(), t0 = performance.now();
    execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 250)'], { windowsHide: true, timeout: 30000 });
    const wall = performance.now() - t0, w1 = L.spawnWaits();
    return { wall, counted: L.spawnStats().total - c0, n: w1.n - w0.n, ms: w1.ms - w0.ms, own: L.ownClock() - o0 };
  };
  const said = (r) => `wall ${Math.round(r.wall)}, counted +${r.counted}, spawnWaits +${Math.round(r.ms)} (n +${r.n}), ownClock +${Math.round(r.own)}`;
  const plainStart = start();
  check('the spawn counter alone (the live server): a process start is counted and not timed, spawnWaits() gains nothing', plainStart.counted === 1 && plainStart.n === 0 && plainStart.ms === 0, said(plainStart));
  check('timeSpawns(true) says on', L.timeSpawns(true) === true);
  const timedStart = start();
  check('timeSpawns(false) says off', L.timeSpawns(false) === false);
  check('timeSpawns on: a process start is counted as before, spawnWaits() gains its wall ms, once, and ownClock() with it', timedStart.counted === 1 && timedStart.n === 1 && Math.abs(timedStart.ms - timedStart.wall) < 5 && timedStart.own >= timedStart.wall - 1, said(timedStart));
  const offAgain = start();
  check('timeSpawns off again: the next process start is not timed', offAgain.counted === 1 && offAgain.n === 0 && offAgain.ms === 0, said(offAgain));
  const f = at('runtime', 'sites-own.json');
  process.env.HQ_LOOP_SITES_FILE = f;
  let clk = 1e12, p3 = 7000;
  const s = L.startLoopHealth({ everyMs: 40, blockEveryMs: 1e6, now: () => clk, perfNow: () => p3, histogram, rss: () => 0, siteAttribute: named });
  try {
    await sleep(60);   // stamps of the real own clock
    // the main thread on the CPU for 150 ms of its own CPU time (not of the wall clock, so a busy PC cannot shorten it)
    const cpuNow = () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };
    const spin = (ms) => { const e = cpuNow() + ms; while (cpuNow() < e) { /* spin */ } };
    spin(150); clk += 1e6 + 150; p3 += 1e6 + 150; s.tick();
    await sleep(60);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); clk += 1e6 + 150; p3 += 1e6 + 150; s.tick();   // the thread waiting, not on the CPU
    const [cpu, wait] = L.siteBlocks();
    check('HQ_LOOP_SITES_FILE turns own time on: a CPU-bound stretch of 150 ms has 100 ms or more of it, a 150 ms wait under 50', cpu?.ownMs >= 100 && wait?.ownMs < 50, show(L.siteBlocks()));
    await sleep(200);
    const j1 = JSON.parse(fs.readFileSync(f, 'utf8'));
    await sleep(120);
    const j2 = JSON.parse(fs.readFileSync(f, 'utf8'));
    check('the file carries n and ownNowMs, and is written every sample with no new block (n moves on)', j2.n > j1.n && j1.n >= 1 && Number.isFinite(j2.ownNowMs) && j2.ownNowMs >= j1.ownNowMs && show(j2.blocks.map((b) => b.ms)) === show([150, 150]), `${j1.n} -> ${j2.n}, ownNowMs ${j1.ownNowMs} -> ${j2.ownNowMs}`);
    const withFile = start();
    check('HQ_LOOP_SITES_FILE also times the process starts (the own clock holds them)', withFile.counted === 1 && withFile.n === 1 && Math.abs(withFile.ms - withFile.wall) < 5, said(withFile));
  } finally { delete process.env.HQ_LOOP_SITES_FILE; L.stopLoopHealth(); }
  await sleep(40);
  check('stopLoopHealth stops the stamps too (no monitor, nothing thrown since)', L.siteBlocks().length === 0);
  const stopped = start();
  check('stopLoopHealth stops the timing of process starts too', stopped.counted === 1 && stopped.n === 0 && stopped.ms === 0, said(stopped));
  const live = L.startLoopHealth({ everyMs: 1e6, blockEveryMs: 1e6, now: () => clk, perfNow: () => p3, histogram, rss: () => 0, siteAttribute: named });
  try {
    clk += 1e6 + 120; p3 += 1e6 + 120; live.tick(); check('no HQ_LOOP_SITES_FILE (the live server): no own time, ownMs null', L.siteBlocks()[0]?.ownMs === null, show(L.siteBlocks()));
    const liveStart = start();
    check('no HQ_LOOP_SITES_FILE (the live server): its monitor times no process start, the counter counts it as before', liveStart.counted === 1 && liveStart.n === 0 && liveStart.ms === 0, said(liveStart));
  } finally { L.stopLoopHealth(); }
});

console.log(`\ndispatch-state: ${pass} passed, ${fail} failed`);
process.exit(fail);
