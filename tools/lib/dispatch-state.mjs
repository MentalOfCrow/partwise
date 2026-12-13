// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dispatcher's task and part state in memory, and its slow calls off the event loop.
// Without it the tick, the tick after a part ends and the scheduler pass would hold the HQ server's loop: every tick
// would read each open task.json and status.json again, each start would run its git commands and spawn claude in the
// turn of the tick that chose it, and a part's end would run its git commands in the turn that handled it. dispatch.mjs hooks in
// here (its disk helpers, git calls, starts and run ends); its decisions do not change.
//
// Files (task.json, status.json, plan.json, critic verdicts, the runtime JSON the dispatcher reads):
//   readText(file)        the file's text from memory while its mtime and size are those of the last look and that look
//                         came RACY_MS or more after its mtime (tools/lib/task-index.mjs's rule), else read again: a
//                         write by any other writer (the lander, an API route, the CLI, a
//                         test) shows at the next read; null when missing or unreadable. LRU, MAX_BYTES of text.
//   readJson(file, dflt)  a fresh object of that text each call (so a change nobody saves never reaches the next read);
//                         dflt when missing or broken
//   writeFile(file, text) write-through: the temp file plus rename at once (a rename refused for a moment is retried as
//                         before), so the file is current when it returns and nothing is ever pending: a drain, a
//                         shutdown or a lost lock has nothing to flush. Memory keeps a .json file's text (read once
//                         more after RACY_MS, since its mtime is now). Known folders are not made again (one mkdir after
//                         an ENOENT).
//   partNumbers(dir)      the numbered folders of a parts folder, listed again only when the folder's mtime changes
// git answers that rarely change (a folder's repo root, a repo's default branch):
//   gitMemo(cwd, args, run)  run (the caller's own git call) the first time; then the answer from memory, refreshed once
//                         it is GIT_TTL_MS old by the same command off the loop (data-worker.mjs execFileOff: the spawn is
//                         on a helper thread), the old answer serving until it lands
//   gitWarm(cwd, args)    that first answer read off the loop ahead of the first call (the dispatcher's start), kept only
//                         when git itself answered; a promise of true when it kept one
// Heavy turns, one per loop iteration: a tick, a run's end, a process start, a scheduler pass (sched/service.mjs). Each
// waits for the next loop iteration (waitTurn) while a tick or another heavy turn ran in this one (busyNow, at most
// MAX_BUSY_WAITS times in a row), and in the server also while the loop's timers are late (loop-health.mjs timersLateMs:
// they and the waiting I/O run first; at most MAX_WAITS times in a row), so two of them never add up to one long block
// of the loop.
//   noteHeavy           a heavy turn runs now (sched/service.mjs calls it for its passes)
// A run's end (dispatch.mjs track):
//   endTurn(fn, git)      fn (the run's done handler) in a heavy turn of its own; git ([[cwd, args], ...], the commands
//                         the handler asks) run first, off the loop: the run has ended, so they answer as in the handler.
//                         gitOnce(cwd, args, run) answers from them while fn runs, else run. An entry's third item,
//                         codes, lists the exit codes whose output answers (default 0 only; critic-class.mjs gateGit's
//                         git merge-tree ends 1 on a conflict): any other end answers null, as before
//   ownTurns            true in the server (the loop monitor runs): a settled task's finish leaves the tick that found
//                         it for an endTurn of its own (dispatch.mjs finishLater); false in
//                         tests and tools, where the tick finishes it in place
// Process starts, one per turn, in order (a spawn blocks the thread that makes it, for tens of ms and at times far
// more on Windows):
//   startTurn(fn)         fn (dispatch.mjs startWork, an hq say or flag) in the next start turn; a promise of its result
//   later(fn, { onPid, sessionId })  a runWorker handle at once whose run (fn) waits for its start turn, where it sees
//                         process.env as it was at the call (the spawn copies it, as it did at once before): pid is 0
//                         until then (onPid(pid) right after), kill before it starts ends it as killed with no process
//                         (done gives a killed run's result: no tokens, no text), kill after passes to the run
// Ticks:
//   mergedTick(sig, now, again)  the tick's first question: true (skip) for a tick queued before another tick of the
//                         same loop iteration began, when nothing changed after that one (below); in the server (the loop
//                         monitor runs) also true for a tick that waits a turn (again then, within waitTurn's limits):
//                         no direct call outside the server ever waits
// In a scratch HQ_ENV a git command off the loop runs only inside the scratch folder (config.mjs's guard refuses the rest
// on the main thread, where run goes instead).
//   stats, _reset     tests
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { IS_SCRATCH, insideScratch } from './config.mjs';
import { execFileOff } from './data-worker.mjs';
import { countSpawn, loopWatched, timersLateMs } from './loop-health.mjs';

export const RACY_MS = 200;
export const MAX_BYTES = 16 * 1024 * 1024;
export const GIT_TTL_MS = 60 * 1000;
const GIT_MEMO_MAX = 500;

const ZERO = () => ({ hits: 0, reads: 0, writes: 0, lists: 0, listHits: 0, gitSync: 0, gitOff: 0, warmed: 0, prefetched: 0, starts: 0, waited: 0, endWaited: 0, killedEarly: 0, merged: 0, deferred: 0 });
let STATS = ZERO();
export const stats = () => ({ ...STATS, files: MEM.size, bytes: BYTES, queued: STARTS.length });

// ---------- files ----------
const MEM = new Map();     // lower-cased path -> { key, settled, text }, least recently used first
const DIRS = new Map();    // lower-cased folder -> { key, settled, ns }
const MADE = new Set();    // folders this module wrote into
let BYTES = 0;
const low = (p) => path.resolve(p).toLowerCase();
const statOf = (p) => { try { return fs.statSync(p, { throwIfNoEntry: false }) || null; } catch { return null; } };
const keyOf = (st) => `${st.mtimeMs}:${st.size}`;
const settledAt = (st, wall) => wall - st.mtimeMs > RACY_MS;
function drop(k) { const e = MEM.get(k); if (e) { BYTES -= e.text.length; MEM.delete(k); } }
function keep(k, text, st, wall) {
  drop(k);
  MEM.set(k, { key: keyOf(st), settled: settledAt(st, wall), text });
  BYTES += text.length;
  for (const [old, e] of MEM) { if (BYTES <= MAX_BYTES) break; BYTES -= e.text.length; MEM.delete(old); }
}
export function readText(file) {
  const k = low(file), st = statOf(file);
  if (!st || !st.isFile()) { drop(k); return null; }
  const e = MEM.get(k);
  if (e && e.settled && e.key === keyOf(st)) { MEM.delete(k); MEM.set(k, e); STATS.hits++; return e.text; }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { drop(k); return null; }
  STATS.reads++;
  keep(k, text, st, Date.now());
  return text;
}
export function readJson(file, dflt = null) {
  const text = readText(file);
  if (text === null) return dflt;
  try { return JSON.parse(text); } catch { return dflt; }
}
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
export function writeFile(file, text) {
  const dir = path.dirname(file), dk = low(dir);
  if (!MADE.has(dk)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, text); }
  catch (e) { if (e.code !== 'ENOENT') throw e; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(tmp, text); }   // the folder went since: made again, as before
  MADE.add(dk);
  // Windows refuses a rename onto a file another process has open for a moment (a reader, antivirus): retry briefly
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, file); break; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} drop(low(file)); throw e; } sleepSync(5); }
  }
  STATS.writes++;
  const st = /\.json$/i.test(file) ? statOf(file) : null;   // prompts and reports are read rarely: not kept
  if (st) keep(low(file), String(text), st, Date.now()); else drop(low(file));
}
export function partNumbers(dir) {
  const k = low(dir), st = statOf(dir);
  if (!st || !st.isDirectory()) { DIRS.delete(k); return []; }
  const e = DIRS.get(k);
  if (e && e.settled && e.key === keyOf(st)) { STATS.listHits++; return [...e.ns]; }
  let ns;
  try { ns = fs.readdirSync(dir).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { DIRS.delete(k); return []; }
  STATS.lists++;
  DIRS.set(k, { key: keyOf(st), settled: settledAt(st, Date.now()), ns });
  return [...ns];
}

// ---------- git off the loop ----------
// the same command dispatch.mjs git runs, from data-worker.mjs's helper thread: its output trimmed, or null on any error
// (codes: more exit codes whose output answers, endTurn's third item; an exit 1 of git merge-tree is its conflict)
const offOk = (cwd) => typeof cwd === 'string' && !!cwd && (!IS_SCRATCH || insideScratch(cwd));
function gitOff(cwd, args, codes = null) {
  STATS.gitOff++;
  const ok = Array.isArray(codes) ? codes : [];
  return execFileOff('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', timeout: 60000, windowsHide: true }, { count: countSpawn })
    .then((r) => (r.error && !ok.includes(r.code) ? null : String(r.stdout).trim()));
}
const gitKey = (cwd, args) => `${low(cwd)}\0${args.join('\0')}`;
const MEMO = new Map();   // gitKey -> { at, value, refreshing }
export function gitMemo(cwd, args, run) {
  if (typeof cwd !== 'string' || !cwd) return run();   // no folder: the caller's call answers, as before
  const k = gitKey(cwd, args), e = MEMO.get(k), now = Date.now();
  if (!e) {
    STATS.gitSync++;
    const value = run();
    MEMO.set(k, { at: now, value, refreshing: false });
    if (MEMO.size > GIT_MEMO_MAX) MEMO.delete(MEMO.keys().next().value);
    return value;
  }
  if (now - e.at >= GIT_TTL_MS && !e.refreshing) {
    if (offOk(cwd)) { e.refreshing = true; gitOff(cwd, args).then((v) => { e.value = v; e.at = Date.now(); }, () => {}).finally(() => { e.refreshing = false; }); }
    else { STATS.gitSync++; e.value = run(); e.at = now; }   // no helper thread for this folder: as before, in place
  }
  return e.value;
}
// gitMemo's first answer for a key, read off the loop ahead of its first call (the
// dispatcher's start, dispatch.mjs warmGit), so that call answers from memory. Kept only when git itself answered: an exit
// code, its output trimmed for 0 and null for any other, as run gives. A helper or start failure, a time-out or a folder
// with no helper thread keeps nothing, and the first call runs in place as before (a kept null would read "no repo" for
// GIT_TTL_MS). A key already in memory is left as it is. -> a promise of true when it kept an answer; never rejects.
export function gitWarm(cwd, args) {
  if (typeof cwd !== 'string' || !cwd || !offOk(cwd) || MEMO.has(gitKey(cwd, args))) return Promise.resolve(false);
  STATS.gitOff++;
  return execFileOff('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', timeout: 60000, windowsHide: true }, { count: countSpawn })
    .then((r) => {
      const k = gitKey(cwd, args);
      if ((r.error && typeof r.code !== 'number') || MEMO.has(k)) return false;
      MEMO.set(k, { at: Date.now(), value: r.error ? null : String(r.stdout).trim(), refreshing: false });
      if (MEMO.size > GIT_MEMO_MAX) MEMO.delete(MEMO.keys().next().value);
      STATS.warmed++;
      return true;
    }, () => false);
}
const PRE = new Map();    // gitKey -> output, while the done handler that asked runs
export const gitOnce = (cwd, args, run) => { const k = typeof cwd === 'string' && cwd ? gitKey(cwd, args) : null; return k !== null && PRE.has(k) ? PRE.get(k) : run(); };

// ---------- heavy turns: one per loop iteration ----------
// The loop iteration a turn runs in, as the check phase sees it: gen moves on in the first check-phase turn after a heavy
// turn ran (bump), so everything up to then (the rest of that check phase, the next timers and poll phases) counts as the
// same iteration. A heavy turn behind another one of the same iteration waits for the next (waitTurn); in the server
// (loop-health.mjs's monitor runs) also while the loop's timers are late, so the timers and the I/O behind them go first.
export const MAX_WAITS = 3;
let gen = 0, bumping = false, heavyGen = -1, mark = null;
function bump() { if (!bumping) { bumping = true; setImmediate(() => { gen++; bumping = false; }); } }
// a tick ran in this loop iteration (its step to the next iteration is still queued)
export const tickedNow = () => !!mark && mark.gen === gen;
// a tick or another heavy turn ran in this loop iteration
export const busyNow = () => tickedNow() || heavyGen === gen;
export function noteHeavy() { heavyGen = gen; bump(); }
const timersLate = () => { try { return loopWatched() && timersLateMs() > 0; } catch { return false; } };
// a heavy turn that has waited `waits` turns waits one more: while another heavy turn ran in this loop iteration, at most
// MAX_BUSY_WAITS in a row; while the loop's timers are late, at most MAX_WAITS.: under load the
// timers stay late for turns on end, and every turn that waited out its MAX_WAITS then ran in one iteration (a run's end,
// the tick it queued, a start, a pass back to back); now those still run one per iteration
export const MAX_BUSY_WAITS = 12;
export const waitTurn = (waits = 0) => (waits < MAX_BUSY_WAITS && busyNow()) || (waits < MAX_WAITS && timersLate());
export const ownTurns = () => { try { return loopWatched(); } catch { return false; } };

// ---------- a run's end ----------
export function endTurn(fn, git = []) {
  const list = (Array.isArray(git) ? git : []).filter((g) => Array.isArray(g) && offOk(g[0]) && Array.isArray(g[1]));
  const run = (waits) => {
    if (waitTurn(waits)) { STATS.endWaited++; setImmediate(() => run(waits + 1)); return; }   // after the tick or start of this loop iteration
    noteHeavy();
    try { fn(); } finally { for (const [cwd, args] of list) PRE.delete(gitKey(cwd, args)); }
  };
  const go = () => setImmediate(() => run(0));
  if (!list.length) return go();
  Promise.all(list.map(([cwd, args, codes]) => gitOff(cwd, args, codes).then((v) => { PRE.set(gitKey(cwd, args), v); STATS.prefetched++; }))).then(go, go);
}

// ---------- process starts ----------
// One per heavy turn, in order: never in the loop iteration of a tick or another heavy turn (waitTurn above), so a spawn
// and a tick never add up in one turn of the loop.
const STARTS = [];
let pumping = false, waits = 0;
function pump() {
  if (pumping || !STARTS.length) return;
  pumping = true;
  setImmediate(startNext);
}
function startNext() {
  pumping = false;
  if (STARTS.length && waitTurn(waits)) { waits++; STATS.waited++; return pump(); }
  waits = 0;
  const job = STARTS.shift();
  if (job) { STATS.starts++; noteHeavy(); try { job(); } catch {} }
  pump();
}
export function startTurn(fn) {
  return new Promise((resolve, reject) => { STARTS.push(() => { try { resolve(fn()); } catch (e) { reject(e); } }); pump(); });
}
// a run that ended before its process began: runner.mjs's result shape (finish) with nothing streamed
const noRun = ({ sessionId = null, killed = false, stderr = '' } = {}) => ({ code: -1, sessionId, model: null, text: '', structured: null, tokens: { in: 0, out: 0, cacheWrite: 0, cacheRead: 0, work: 0 }, costUsd: 0, isError: true, limit: null, files: [], killed, stderr: String(stderr).slice(-800), subtype: null, terminalReason: null, denials: [] });
// The process environment as it was when the start was decided: a spawn copies process.env (runner.mjs workerEnv), and
// the spawn runs a turn after the decision
function withEnv(env, fn) {
  const now = { ...process.env };
  const put = (next) => { for (const k of Object.keys(process.env)) if (!Object.prototype.hasOwnProperty.call(next, k)) delete process.env[k]; Object.assign(process.env, next); };
  put(env);
  try { return fn(); } finally { put(now); }
}
export function later(fn, { onPid = null, sessionId = null } = {}) {
  let real = null, dead = false, settle;
  const done = new Promise((r) => { settle = r; });
  const env = { ...process.env };
  STARTS.push(() => {
    if (dead) return;
    try { real = withEnv(env, fn); } catch (e) { dead = true; settle(noRun({ sessionId, stderr: e?.message || e })); return; }
    Promise.resolve(real.done).then(settle, (e) => settle(noRun({ sessionId, stderr: e?.message || e })));
    if (real.pid && typeof onPid === 'function') { try { onPid(real.pid); } catch {} }
  });
  pump();
  return {
    get pid() { return real ? real.pid : 0; },
    kill() { if (real) return real.kill(); if (dead) return; dead = true; STATS.killedEarly++; settle(noRun({ sessionId, killed: true })); },
    done,
  };
}

// ---------- one tick per loop iteration for what it covers ----------
// When several runs end in one loop iteration, each done handler queues a tick, and those ticks ran back to back (tens of
// ms each: one block). mergedTick(sig, now) is the tick's first question: true (skip) for a
// tick that runs later in the same loop iteration as another tick (it was queued before that one began, so that one saw
// what asked for it) when nothing changed after that one's synchronous part: no write through this module, the same
// sig (dispatch.mjs: its live runs and open tasks), the clock within MERGE_MS. Such a tick would see what that one saw
// and change nothing; anything later queues its own tick (at the latest the 1.5 s one). A call in the same synchronous
// run as the last one (tick twice in a row) is never skipped.
// In the server (loop-health.mjs's monitor runs) a tick given again is a heavy turn too: while a tick or another heavy
// turn ran in this loop iteration, or the loop's timers are late, it is skipped now and again runs in the next turn
// (within waitTurn's limits). dispatch.mjs passes tick itself. A call outside the server (tests, tools) never waits.
export const MERGE_MS = 100;
let tickWaits = 0;   // the turns the tick running now has waited
export function mergedTick(sig, now, again = null) {
  const m = mark;
  if (m && m.gen === gen && m.ended && m.writes === STATS.writes && Math.abs(now - m.now) < MERGE_MS && m.sig === sig()) { STATS.merged++; return true; }
  if (typeof again === 'function' && loopWatched() && waitTurn(tickWaits)) {
    const n = tickWaits + 1;
    STATS.deferred++;
    setImmediate(() => { tickWaits = n; try { again(); } finally { tickWaits = 0; } });
    return true;
  }
  const next = mark = { gen, now, ended: false, writes: -1, sig: null };
  queueMicrotask(() => { next.ended = true; next.writes = STATS.writes; try { next.sig = sig(); } catch { next.ended = false; } });   // after this tick's synchronous part
  bump();   // ticks queued from here on are another iteration's
  return false;
}

// ---------- the dispatcher lock file ----------
// One server per state folder dispatches: it holds <env>/runtime/dispatcher.lock ({ pid, port, started }). The
// dispatcher (dispatch.mjs checkLock, the retry timer, the re-take and acquire) calls these; tests/core/dispatch-lock.mjs
// checks them with child processes of its own. A held lock is retried every LOCK_RETRY_MS; a lost one backs off from
// LOCK_RETRY_MS, doubling up to LOCK_RETRY_MAX_MS (nextLockDelay), reset once the lock is taken again.
export const LOCK_RETRY_MS = 15000;
export const LOCK_RETRY_MAX_MS = 5 * 60000;
export const lockPath = (env) => path.join(env, 'runtime', 'dispatcher.lock');
export const nextLockDelay = (ms) => Math.min(ms * 2, LOCK_RETRY_MAX_MS);
// whether pid is a live node process (on Windows by its image name, so a pid a non-node process has now is not a holder)
export function pidIsNode(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  if (process.platform !== 'win32') return true;
  const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  return /^"node\.exe"/im.test(r.stdout || '');
}
// Windows gives a freed pid to a new process, so a gone holder's pid can belong to another node process by the time the
// next server starts. A holder writes its lock after it was created, so the process that has the lock's pid now is the
// holder only when it was created before the lock's started (REUSE_SLACK_MS covers the kernel's clock tick many times
// over). createdAt(pid) is the caller's reading: the creation time in ms, or null when it cannot be read (off Windows, a
// reader error or time-out), and no reading keeps the old answer, so a live holder is never taken over.
// -> { pid, started, born } of the lock in file when its pid is now a process created over REUSE_SLACK_MS after the lock
// was written, else null (no lock, this process's, no started, a pid that is gone, no reading, or one created before)
export const REUSE_SLACK_MS = 1000;
export async function reusedLock(file, createdAt, { self = process.pid } = {}) {
  const cur = readJsonFresh(file);
  const at = Date.parse(cur?.started || '');
  if (!Number.isInteger(cur?.pid) || cur.pid <= 0 || cur.pid === self || !Number.isFinite(at)) return null;
  try { process.kill(cur.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }   // gone: takeLock takes it over without a reading
  let born = null;
  try { born = await createdAt(cur.pid); } catch {}
  return Number.isFinite(born) && born > at + REUSE_SLACK_MS ? { pid: cur.pid, started: cur.started, born } : null;
}
// Windows refuses a rename for a moment while another process (a reader, antivirus) has the file open: retried for up to
// 40 x 5 ms, as writeFile does. -> true once renamed, false on any other error (the file went: another server moved it)
// or after the retries
export function renameSoon(from, to) {
  for (let n = 0; ; n++) {
    try { fs.renameSync(from, to); return true; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return false; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
  }
}
// the lock file on disk now (never the memory copy: another server writes it)
function readJsonFresh(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
// Take the lock in file for this process. reused: reusedLock's answer, read just before; it counts only while the lock on
// disk is still that one (same pid and started), so a lock another server wrote in between is judged afresh. A stale lock
// (its pid gone, not a node process, or reused) is moved aside atomically; if what moved is not the stale lock read, it
// is put back. A take-over from a reused pid logs one line through log. -> '' when this process holds the lock, else why not
export function takeLock(file, { port = null, reused = null, log = () => {}, self = process.pid } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let stray = null;
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: self, port, started: new Date().toISOString() }));
      fs.closeSync(fd);
      if (stray) log(`dispatcher lock: pid ${stray.pid} was not its holder any more (a process created ${Math.round((stray.born - Date.parse(stray.started)) / 1000)} s after the lock was written: Windows gave the gone holder's pid to it), so this server took the lock over`);
      return '';
    } catch (e) { if (e.code !== 'EEXIST') return `cannot write ${file}: ${e.message}`; }
    const cur = readJsonFresh(file);
    if (cur?.pid === self) return '';
    const strayPid = !!reused && cur?.pid === reused.pid && cur.started === reused.started;   // the pid is a stranger's now
    if (cur && !strayPid && pidIsNode(cur.pid)) return `the dispatcher runs in pid ${cur.pid} (port ${cur.port || '?'})`;
    const aside = `${file}.stale.${self}`;
    if (!renameSoon(file, aside)) continue;
    const moved = readJsonFresh(aside);
    if (cur && moved?.pid !== cur.pid) { renameSoon(aside, file); return 'another server is taking the dispatcher lock'; }
    try { fs.unlinkSync(aside); } catch {}
    stray = strayPid ? reused : null;
  }
  return 'could not take the dispatcher lock';
}
// remove the lock in file only while it names this process
export function releaseLock(file, { self = process.pid } = {}) {
  try { if (readJsonFresh(file)?.pid === self) fs.unlinkSync(file); } catch {}
}

// ---------- tests ----------
export function _reset() { MEM.clear(); DIRS.clear(); MADE.clear(); MEMO.clear(); PRE.clear(); BYTES = 0; STATS = ZERO(); mark = null; heavyGen = -1; tickWaits = 0; }
