// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Start retry: a slow git worktree add that passes the 60 s git limit must not fail the
// part for good and cancel its steward. Hooked into tools/lib/dispatch.mjs:
//   ensureWorktree  await addWorktree({root, wt, branch, base, part}): git worktree add with the first limit (60 s, or
//                   HQ_WORKTREE_ADD_MS); past it, what the killed add left behind goes through git itself (git worktree
//                   remove --force --force, git worktree prune, git branch -D of the branch it made, still on its base)
//                   and the add runs once more with RETRY_FACTOR times the limit. When the retry fails too, the error
//                   carries startTimeout {limits, retry}.
//   runJob catch    onStartError(e, {task, part, seat, save, emitEvent, flag, now}): a startTimeout error puts the part
//                   back in the queue (status queued, a waiting reason naming the timeout, a part-start-timeout event, a
//                   medium flag, which is warn level) at most START_REQUEUES times. After that, or on any other start
//                   error (a scratch refusal, a git error), it returns false and the part fails, marked
//                   startFailed, with startFailedAt (ISO, from now: the dispatcher's clock).
//   collectJobs     keepsWaiting(part, byN): a steward or merge part whose failed or cancelled dependencies all go back
//                   to a start failure is not cancelled; it keeps waiting on its dependsOn.
// A synchronous git in the HQ server stops the heartbeat while it runs, so the add, its cleanups and its retry run in
// async git children (gitAsync, cleanupAsync) with the same
// limits, so the event loop, the heartbeat and the API go on while git runs; one add per repo at a time (git locks).
//   runJob          claimStart({jobs, key, part, seat, held, holds, save}) before the start path first awaits: a
//                   starting job under the part's work key in dispatch's JOBS (its seat busy, a worker slot used, the part
//                   not collected again) and its files pushed to this tick's holds; once an add runs,
//                   the part is saved running with a "starting:" reason, so its files stay held on later ticks. The
//                   starting job's kill (pause, cancel, pausePart, stopSeatRuns, preemption, the memory brake) stops the
//                   add; onStartError releases the claim on every error and re-queues a stopped start only when the
//                   killer gave a reason (job.paused); the others already saved the part.
//   startWork       stoppedStart(part) after its last await (the seat trailer, the port lease) and before the session,
//                   the prompt and the run: a kill that came after the add finished, when nothing races the claim any
//                   more, gives the same startAborted error, which the start throws to onStartError as a stop mid-add.
//                   Without it such a stop would be lost: the run would spawn anyway and track would replace the
//                   stopped starting job, so a run the brake event named stopped would go on running.
// So the memory brake and the stop path see a starting run's worktree before the async add resolves:
//   ensureWorktree  planWorktree(part, {worktree, branch, base, repoRoot, workdir}) before it awaits the add: the plan
//                   goes on the part (saved with the "starting:" reason) and on the claim's starting job, and the
//                   worktree folder is made empty first (git worktree add takes an empty folder), so a part that
//                   counts as running always names a folder that exists. When the add does not finish (timeout,
//                   other error, stopped), onStartError puts back the part's earlier fields and the empty folder goes
//                   (rmEmpty: a plain rmdir, which removes empty folders only), so the next start plans it again;
//                   once the add has finished, the part keeps its worktree whatever fails later, and a later start
//                   reuses it.
//   ensureWorktree  worktreeReady(part) for its early return: the plan is saved with
//                   worktreePending true, and only a finished add clears it. A worktree counts as ready only when
//                   that mark is gone and the folder holds the .git file a finished add writes. So after HQ was
//                   killed or crashed mid-add (recover re-queues the part with the plan still on disk), the next
//                   start does not run the worker in an empty folder or a half-made checkout: it plans again, and the
//                   add first cleans what the cut-short start left through git (cleanupAsync on the old plan's
//                   worktree and branch; the branch only while it still points at its base).
// A re-queued part must not fail on "branch already exists":
//   addFlow         addArgs before each add: when the part's branch is already there with no worktree (a re-queued or
//                   moved part, a round an HQ restart or a stop cut short), a branch with commits past its base is
//                   added as it is (git worktree add <wt> <branch>, no -b, no commit lost); one with no commits past its
//                   base is deleted first and made again from the base with -b. A branch checked out in
//                   another worktree is never deleted: the add without -b fails with git's own reason.
//   cleanup the worktree goes only through tools/worktree-clean.mjs's removeWorktree export (links unlinked
//                   first, never a delete through a junction; refused outside the worktree roots), after a git worktree
//                   unlock (a killed add can leave it locked "initializing"); cleanupAsync runs that export in a node
//                   child with the CLEAN_MS limit, so the event loop goes on.
// The worktree pool (worktree-pool.mjs):
//   addFlow         with addWorktree's pool ({ on, cap, wtRoot } from dispatch.mjs ensureWorktree, worktree-pool.mjs
//                   poolConfig) a free pooled worktree of the repo is taken first (worktree-pool.mjs takeIdle: moved to the
//                   part's path, reset, the branch checked out), inside the same one-per-repo turn, limits and stop; git
//                   worktree add runs only when the pool has none, and a fresh add joins the pool while the repo has
//                   fewer members than the cap. A reuse that fails is cleaned like a killed add and the add runs.
//   addFlow         part.worktreeStart { at, ms, how: 'pool' | 'add' | 'add-retry', slot? }: when the start's worktree
//                   step began and how long it took.
//   joinPool        counts only the repo's members under its current root (pool.wtRoot) that are not locked
//                   (worktree-pool.mjs poolMembers).
// A part's branch can be checked out in a run's own scratch worktree (one its earlier run cut after HQ had removed the
// part's worktree, and left), so git worktree add refuses the branch ("already used by worktree") and the part fails for
// good. A worktree cut detached at the branch's head would start, but the run's new commits there would sit on a
// detached HEAD that nothing lands (the lander lands part.branch and the critic records that branch's tip), so HQ
// frees the branch instead:
//   addFlow         freeScratchBranch first (before the pool and the add): when the part's branch is checked out in a
//                   seat's scratch worktree (seatScratchOf: inside a temp root, below a folder named as a part's scratch
//                   folder, hq-<task4>-<part> or hq-<task4>-p<part>, also behind hq-night- or with -critic; never the
//                   lander's hq-land-* or hq-lander-*, never inside HQ's worktree roots), HQ detaches that worktree
//                   at its own commit (git switch --detach: its files, uncommitted changes and commits stay; only its HEAD
//                   stops naming the branch), so the pool or the add takes the branch and the part's commits
//                   land on it. Nothing else of that worktree is touched, and no worktree or branch goes. The record goes on
//                   the part (part.scratchDetached { worktree, branch, head, at }) and to addWorktree's onFreed (dispatch.mjs
//                   logs a warn event part-branch-freed and one thread line, and workerSystem tells the seat). HQ leaves the
//                   scratch worktree as it is, and the start fails with a reason that names it, while the
//                   claim's JOBS hold a live run of the task and part its folder names (scratchUser; no claim: unknown,
//                   so left too), when it is locked, or when the detach does not free the branch (a merge or rebase in
//                   progress there). Any other holder (an HQ worktree, the main checkout) is never touched: git refuses
//                   the add with its own reason.
// A part starts on exactly one seat, enforced at the claim itself. The scheduler skips a claimed part and each caller
// skips a key the run map holds (collectJobs, the reset give-back), but a second start of one key would replace the live
// entry: the first run would go on untracked (its seat looking free, no stop reaching it) while a second one started,
// and the first run's end would delete the second run's entry. So:
//   claimStart      refuses when its key already holds a live job: a start claim's starting job or a tracked run,
//                   stopping or not (a run leaves the map only when its end handler runs). It returns null and leaves that
//                   job, the map, this tick's holds and the part as they are; runJob then starts nothing. refuseStart
//                   writes the one plain line, a warn event start-refused ("Part 1 is already starting on worker-11; a
//                   second start on worker-17 was refused."), once per live job however many starts it refuses.
//   runJob          refuseLive(jobs, key) first, for a work job: the same test before its seat pick, so a refused start
//                   writes nothing but that line (a wait or a saved field would come first) and the line names no
//                   second seat; the claim stays the check every start passes.
//   track           (dispatch.mjs) liveOther(jobs, key, part): a run goes in the map only over nothing or over the starting
//                   job of its part's own claim. Over any other live job (no live path reaches that: the critic, planner and
//                   report starts are synchronous from their collectJobs check to track) it keeps that job, kills the new
//                   run's handle before its start turn (DS.later: it never spawns) and writes the same line. Its end
//                   handler deletes only its own entry.
// Never removes a folder by hand: only git and worktree-clean remove worktrees, only git removes branches, and only the
// ones the add itself made or a branch with no commits past its base (besides the still empty folder planWorktree
// made).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { IS_SCRATCH } from './config.mjs';
import { removeWorktree } from '../worktree-clean.mjs';
import { worktreeRoots } from '../worktree-clean.mjs';   // HQ's own roots are never a seat's scratch
import { takeIdle, poolMembers, markMember } from './worktree-pool.mjs';   // poolMembers

export const FIRST_MS = 60000;
export const RETRY_FACTOR = 3;
export const START_REQUEUES = 2;
const CLEAN_MS = 60000;
const KILL_WAIT_MS = 5000;   // a git killed at its limit gets this long to exit before the add goes on
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export const firstLimitMs = () => { const n = Number(process.env.HQ_WORKTREE_ADD_MS); return Number.isFinite(n) && n > 0 ? n : FIRST_MS; };
export const secs = (ms) => `${Math.round(ms / 100) / 10} s`;

// test seam: HQ_GIT_BIN names the git to run, honoured only in a scratch HQ_ENV (a test's fake
// git); a .mjs or .js runs under this node, as HQ_CLAUDE_EXE does. Unset or live: plain git.
function gitBin() {
  const bin = IS_SCRATCH ? process.env.HQ_GIT_BIN || '' : '';
  if (!bin) return ['git', []];
  return /\.m?js$/i.test(bin) ? [process.execPath, [bin]] : [bin, []];
}
const gitArgs = (root, args) => ['-c', `safe.directory=${root.replace(/\\/g, '/')}`, '-C', root, ...args];

// git in the repo with a time limit; a run past it throws with timedOut true (execFileSync kills git at the limit)
function git(root, args, timeout) {
  const [cmd, pre] = gitBin();
  try { return execFileSync(cmd, [...pre, ...gitArgs(root, args)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, windowsHide: true }).trim(); }
  catch (e) { const err = new Error(oneLine(e.stderr || e.message).slice(0, 300)); err.git = true; err.timedOut = e.code === 'ETIMEDOUT'; throw err; }
}
const gitq = (root, args) => { try { return git(root, args, CLEAN_MS); } catch { return null; } };

// git off the event loop. At the limit git is killed and the promise rejects once it exited (at most
// KILL_WAIT_MS later, never on 'close': a hook's child may hold the pipes) with {git: true, timedOut: true}; any other
// failure has timedOut false and git's stderr. onChild(child) on spawn and onChild(null) at the end (claimStart's kill).
const LIVE = new Set();   // git children still running, killed when HQ exits
let exitHooked = false;
export function gitAsync(root, args, timeout, { onChild = null } = {}) {
  if (!exitHooked) { exitHooked = true; process.once('exit', () => { for (const c of LIVE) { try { c.kill(); } catch {} } }); }
  return new Promise((resolve, reject) => {
    const [cmd, pre] = gitBin();
    let out = '', errOut = '', settled = false, timer = null, child = null;
    const fail = (msg, timedOut) => { const err = new Error(oneLine(msg).slice(0, 300)); err.git = true; err.timedOut = timedOut; return err; };
    const end = (err, value) => { if (settled) return; settled = true; clearTimeout(timer); LIVE.delete(child); onChild?.(null); err ? reject(err) : resolve(value); };
    try { child = spawn(cmd, [...pre, ...gitArgs(root, args)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { end(fail(e.message, false)); return; }
    LIVE.add(child);
    onChild?.(child);
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { errOut += d; });
    child.on('error', (e) => end(fail(errOut || e.message, false)));
    child.on('close', (code) => (code === 0 ? end(null, out.trim()) : end(fail(errOut || `git ${args[0]} ended with ${code ?? child.signalCode}`, false))));
    timer = setTimeout(() => {
      const err = fail(errOut || `git ${args[0]} passed its time limit (${secs(timeout)})`, true);
      if (child.exitCode !== null || child.signalCode !== null) { end(err); return; }
      try { child.kill(); } catch {}
      child.once('exit', () => end(err));
      timer = setTimeout(() => end(err), KILL_WAIT_MS);
    }, timeout);
  });
}
const gitqAsync = (root, args) => gitAsync(root, args, CLEAN_MS).catch(() => null);
// git worktree prune: a registration whose folder is gone goes (a failure is ignored like any cleanup step)
const pruneNow = (root) => gitq(root, ['worktree', 'prune']);
const pruneAsync = (root) => gitqAsync(root, ['worktree', 'prune']);

// What a killed add leaves: a registered worktree (maybe locked "initializing", maybe half checked out) and its new
// branch. The branch goes only while it still points at the base, so no commit is ever lost.
// the worktree itself goes through worktree-clean's removeWorktree (a refusal or failure is ignored like any
// cleanup step; the prune after it drops a registration whose folder is gone).
export function cleanup(root, wt, branch, base) {
  if (fs.existsSync(wt)) { gitq(root, ['worktree', 'unlock', wt]); try { removeWorktree(wt, { prune: false }); } catch {} }
  pruneNow(root);
  const tip = gitq(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (tip && tip === gitq(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])) gitq(root, ['branch', '-D', branch]);
}
// worktree-clean's removeWorktree export in a node child (it runs git synchronously), with
// the CLEAN_MS limit; true when it removed the worktree. The child inherits this env (HQ_WORKTREES in scratch tests).
const WT_CLEAN = new URL('../worktree-clean.mjs', import.meta.url).href;
const REMOVE_JS = `const { removeWorktree } = await import(${JSON.stringify(WT_CLEAN)}); removeWorktree(process.argv[1], { prune: false });`;
export function removeWorktreeAsync(wt) {
  return new Promise((resolve) => {
    let child = null, timer = null;
    const end = (ok) => { clearTimeout(timer); LIVE.delete(child); resolve(ok); };
    try { child = spawn(process.execPath, ['--input-type=module', '-e', REMOVE_JS, wt], { stdio: 'ignore', windowsHide: true }); }
    catch { resolve(false); return; }
    LIVE.add(child);
    timer = setTimeout(() => { try { child.kill(); } catch {} }, CLEAN_MS);
    child.on('error', () => end(false));
    child.on('exit', (code) => end(code === 0));
  });
}
// cleanup's steps through gitAsync (CLEAN_MS each, failures ignored), for the add's own timeout path
export async function cleanupAsync(root, wt, branch, base) {
  if (fs.existsSync(wt)) { await gitqAsync(root, ['worktree', 'unlock', wt]); await removeWorktreeAsync(wt); }
  await pruneAsync(root);
  const tip = await gitqAsync(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (tip && tip === await gitqAsync(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])) await gitqAsync(root, ['branch', '-D', branch]);
}

// one add (with its cleanups and retry) per repo at a time, as the sync add kept them; the limits
// count from each git call, not from the wait here.
const REPOS = new Map();   // repo root (lower case) -> the last add queued on it
function inRepo(root, fn) {
  const k = String(root).toLowerCase();
  const run = (REPOS.get(k) || Promise.resolve()).then(fn);
  const tail = run.catch(() => {});
  REPOS.set(k, tail);
  tail.then(() => { if (REPOS.get(k) === tail) REPOS.delete(k); });
  return run;
}

// The live job under key (see the header), or null
const liveAt = (jobs, key) => { const j = jobs?.get?.(key); return j && typeof j === 'object' ? j : null; };
// The plain line of a refused second start of key (<task>/<kind>/<n>) while live holds it; seat: where the second would go
export function refusedText(key, live, seat = null) {
  const [, kind, n] = String(key).split('/');
  const what = kind === 'critic' ? `The critic of part ${n}` : kind === 'planner' ? 'The planner' : kind === 'summary' ? 'The report run' : `Part ${n}`;
  const second = kind === 'critic' ? 'critic start' : kind === 'planner' ? 'planner start' : kind === 'summary' ? 'report start' : 'start';
  return `${what} is already ${live?.starting ? 'starting' : 'running'} on ${live?.seat || 'a seat'}; a second ${second}${seat ? ` on ${seat}` : ''} was refused.`;
}
const REFUSED = new WeakSet();   // the live jobs whose refusal line is written: one line per live job
export function refuseStart({ key, live, seat = null, emitEvent = null }) {
  if (!live || REFUSED.has(live)) return;
  REFUSED.add(live);
  const [id, kind, n] = String(key).split('/');
  try { emitEvent?.({ type: 'start-refused', level: 'warn', seat: live.seat || seat || null, task: id || null, part: kind === 'work' || kind === 'critic' ? Number(n) : null, text: refusedText(key, live, seat) }); } catch {}
}
// runJob's first step: true (refused, its one line written) while key holds a live job, so a second start makes no seat
// pick, thread line or save before its claim would refuse it; false: the start goes on to its claim
export function refuseLive({ jobs, key, emitEvent = null }) {
  const live = liveAt(jobs, key);
  if (live) refuseStart({ key, live, emitEvent });
  return !!live;
}
// track's test: the live job under key a new run must not replace (any but the starting job of part's own claim), or null
export function liveOther(jobs, key, part = null) {
  const live = liveAt(jobs, key);
  return live && !(part && CLAIMS.get(part)?.job === live) ? live : null;
}

// the start claim (see the header). part object -> claim; read by addWorktree and onStartError.
// null (refused, nothing changed) while the key holds a live job; emitEvent writes the refusal's one line
const CLAIMS = new WeakMap();
export function claimStart({ jobs, key, part, seat, held = null, holds = [], save = null, emitEvent = null }) {
  const live = liveAt(jobs, key);
  if (live) { refuseStart({ key, live, seat, emitEvent }); return null; }
  const c = { jobs, key, save, killed: false, child: null };
  c.aborted = new Promise((_, reject) => { c.abort = reject; });
  c.aborted.catch(() => {});   // nobody may be racing it when a kill comes
  c.onChild = (child) => { c.child = child; };
  c.job = { id: key.split('/')[0], kind: 'work', n: part.n, seat, starting: true, tail: [], files: new Set(), savedAt: 0, handle: { pid: 0, kill: () => stopStart(c) } };
  jobs.set(key, c.job);
  if (held) held.push(...holds);
  CLAIMS.set(part, c);
  return c.job;
}
function stopStart(c) {
  if (c.killed) return;
  c.killed = true;
  try { c.child?.kill(); } catch {}
  const why = c.job.paused || null;
  const err = new Error(`start stopped before its run began${why ? `: ${why}` : ''}`);
  err.startAborted = { why };
  c.error = err;
  c.abort(err);
}
// a kill after the add (see the header): the error the kill made, or null while the start may go on
export function stoppedStart(part) { const c = part ? CLAIMS.get(part) : null; return c?.killed ? c.error : null; }
// the planned worktree (see the header). Without a claim it only records the plan on the part.
const WHERE_KEYS = ['worktree', 'branch', 'base', 'repoRoot', 'workdir'];
const PLAN_KEYS = [...WHERE_KEYS, 'worktreePending'];
const rmEmpty = (dir) => { try { fs.rmdirSync(dir); } catch {} };   // not recursive: a folder with anything in it stays
// A worktree a finished add made (see the header): no unfinished plan on the part, and the .git file in the folder.
export const worktreeReady = (part) => !!part?.worktree && !part.worktreePending && fs.existsSync(path.join(part.worktree, '.git'));
export function planWorktree(part, plan) {
  const rec = { ...Object.fromEntries(WHERE_KEYS.map((k) => [k, plan[k]])), worktreePending: true };
  const c = CLAIMS.get(part) || null;
  // a plan a start cut short by an HQ crash or kill left on the part: the add cleans it through git first
  const left = part.worktreePending && part.worktree && part.branch ? { root: part.repoRoot || plan.repoRoot, wt: part.worktree, branch: part.branch, base: part.base } : null;
  if (c && !c.plan) c.plan = { prior: Object.fromEntries(PLAN_KEYS.map((k) => [k, part[k]])), dir: rec.worktree, made: false, added: false, left };
  Object.assign(part, rec);
  if (!c) return part;
  for (const k of WHERE_KEYS) c.job[k] = rec[k];
  if (!fs.existsSync(rec.worktree)) { try { fs.mkdirSync(rec.worktree); c.plan.made = true; } catch {} }   // one folder, never recursive
  return part;
}
// An add that did not finish: the part's earlier fields come back; the empty folder planWorktree made goes, unless a
// stopped add's own cleanup (halt) is still running on it.
function unplan(c, part, stopped) {
  const p = c.plan;
  if (!p || p.added) return;
  for (const k of PLAN_KEYS) { if (p.prior[k] === undefined) delete part[k]; else part[k] = p.prior[k]; }
  if (p.made && !stopped) rmEmpty(p.dir);
}
function release(part, stopped = false) {
  const c = part ? CLAIMS.get(part) : null;
  if (!c) return null;
  CLAIMS.delete(part);
  if (c.jobs.get(c.key) === c.job) c.jobs.delete(c.key);
  unplan(c, part, stopped);
  return c;
}
// A start the claim's kill stopped: cleans what the add made, then throws (the race in addWorktree already settled)
async function halt(c, made, { root, wt, branch, base }) {
  if (!c?.killed) return;
  if (made) await cleanupAsync(root, wt, branch, base);
  if (c.plan?.made) rmEmpty(wt);   // the empty folder planWorktree made, once git is done with it
  throw new Error('start stopped');
}

// The add's arguments for this round (see the header). A branch that is not there, or one with
// no commits past its base and no worktree (deleted here first), gets -b from the base; one with commits past its base,
// or one another worktree has checked out, is added as it is (git refuses the latter with its own reason).
export async function addArgs(root, wt, branch, base) {
  const fresh = ['worktree', 'add', wt, '-b', branch, base], existing = ['worktree', 'add', wt, branch];
  if (!await gitqAsync(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) return fresh;
  await pruneAsync(root);   // a registration whose folder is gone no longer holds the branch
  const list = await gitqAsync(root, ['worktree', 'list', '--porcelain']);
  if (list === null || list.split(/\r?\n/).includes(`branch refs/heads/${branch}`)) return existing;
  const ahead = await gitqAsync(root, ['rev-list', '--count', `${base}..refs/heads/${branch}`]);
  if (ahead === '0' && await gitqAsync(root, ['branch', '-D', branch]) !== null) return fresh;   // every commit is on the base
  return existing;
}

// (see the header): a seat's scratch worktree, the worktree that holds a branch, and freeing the branch
const SCRATCH_DIR_RE = /^hq-(?:night-)?(\d{8}-\d{4}-[0-9a-z]{4}|[0-9a-z]{4})-p?(\d+)(?:-critic)?$/i;   // a part's scratch folder name (guard-paths.mjs)
const LANDER_RE = /^hq-land(er)?-/i;   // a lander worktree (hq-lander-*, lander-worktree.mjs) or an hq-land-* one
const tempRoots = () => [...new Map([os.tmpdir(), process.env.TEMP, process.env.TMP].filter(Boolean).map((p) => [path.resolve(p).toLowerCase(), path.resolve(p)])).values()];
const within = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
// The scratch folder that makes wt a seat's scratch worktree -> { dir, task (its full id or 4-character suffix, lower
// case), part }, or null: wt inside a temp root, at or below a folder named as a part's scratch folder, in no lander tree
// and in none of HQ's worktree roots (worktree-clean's worktreeRoots: HQ_WORKTREES in a scratch run, which a seat's suite
// may keep below its own hq-<task4>-<part> folder)
export function seatScratchOf(wt) {
  if (!wt) return null;
  const abs = path.resolve(String(wt));
  if (worktreeRoots().some((r) => within(abs, r))) return null;
  for (const root of tempRoots()) {
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const segs = rel.split(/[\\/]+/);
    const i = LANDER_RE.test(segs[0]) ? -1 : segs.findIndex((s) => !LANDER_RE.test(s) && SCRATCH_DIR_RE.test(s));
    if (i < 0) continue;
    const m = SCRATCH_DIR_RE.exec(segs[i]);
    return { dir: path.join(root, ...segs.slice(0, i + 1)), task: m[1].toLowerCase(), part: Number(m[2]) };
  }
  return null;
}
// The worktree git lists with the branch checked out (git worktree list --porcelain: a block per worktree with its
// "worktree <path>", "HEAD <sha>", "branch refs/heads/<name>" or "detached" lines, maybe "locked [<reason>]") -> { wt,
// head, locked }, or null
export function holderOf(list, branch) {
  for (const block of String(list || '').split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(`branch refs/heads/${branch}`)) continue;
    const at = lines.find((l) => l.startsWith('worktree '));
    return at ? { wt: path.resolve(at.slice(9)), head: lines.find((l) => l.startsWith('HEAD '))?.slice(5) || null, locked: lines.some((l) => l === 'locked' || l.startsWith('locked ')) } : null;
  }
  return null;
}
// A live run that may use the scratch folder s: a job of the claim's JOBS, other than this start's own, of the task its
// name carries (the full id, or the id's 4-character suffix; a year such as 2026, which a brief misread gives, any task's)
// and of the part it names -> what it is, or null. With no claim the live runs are unknown, so one is assumed.
function scratchUser(c, s) {
  if (!c?.jobs) return 'a run Partwise cannot see without a start claim may use it';
  const year = /^20\d\d$/.test(s.task);   // a year: the name could belong to any task
  for (const [key, j] of c.jobs) {
    if (!j || j === c.job) continue;
    const id = String(j.id || String(key).split('/')[0]).toLowerCase();
    if ((year || (s.task.length > 4 ? id === s.task : id.slice(-4) === s.task)) && Number(j.n) === s.part) return `the live ${j.kind || 'run'} of task ${j.id || id} part ${s.part} may use it`;
  }
  return null;
}
// addFlow's first step (see the header): null when the branch is not there or no seat's scratch worktree holds it, the
// record when HQ detached the one that did; throws with the reason when HQ leaves that worktree as it is
async function freeScratchBranch({ root, branch, part, c, live, onFreed }) {
  if (!await gitqAsync(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) return null;
  await pruneAsync(root);   // a registration whose folder is gone no longer holds the branch
  const holder = holderOf(await gitqAsync(root, ['worktree', 'list', '--porcelain']), branch);
  const s = holder ? seatScratchOf(holder.wt) : null;
  if (!s) return null;   // free, or held by an HQ worktree or the main checkout: addArgs and git decide
  const held = (why) => Object.assign(new Error(`${branch} is checked out in the seat's scratch worktree ${holder.wt}; Partwise leaves that worktree as it is (${why})`), { git: true, scratchHeld: { worktree: holder.wt, branch } });
  const user = scratchUser(c, s);
  if (user) throw held(user);
  if (holder.locked) throw held('it is locked');
  let failed = '';
  try { await gitAsync(holder.wt, ['switch', '--detach', '--quiet'], CLEAN_MS, live); } catch (e) { failed = e.message || 'git failed'; }
  if (failed) {   // git also fails a switch whose post-checkout hook failed after the detach: the list says whether it is free
    const list = await gitqAsync(root, ['worktree', 'list', '--porcelain']);
    if (list === null || holderOf(list, branch)) throw held(`git switch --detach there failed: ${failed}`);
  }
  const rec = { worktree: holder.wt, branch, head: holder.head, at: new Date().toISOString() };
  if (part) part.scratchDetached = rec;
  try { onFreed?.(rec); } catch {}
  return rec;
}

// the worktree step's timing on the part (saved with its next save) and a fresh add's pool membership
function noteStart(part, how, t0, slot = null) { if (part) part.worktreeStart = { at: new Date(t0).toISOString(), ms: Date.now() - t0, how, ...(slot ? { slot } : {}) }; }
function joinPool(root, wt, pool) { if (!pool?.on) return; try { if (poolMembers(root, pool.wtRoot).length < pool.cap) markMember(wt); } catch {} }   // under its current root only
async function addFlow({ root, wt, branch, base, part, limitMs, c, pool = null, onFreed = null }) {
  const where = { root, wt, branch, base };
  const live = { onChild: c?.onChild || null };
  const add = async (ms) => gitAsync(root, await addArgs(root, wt, branch, base), ms, live);
  const attempt = async (ms) => { try { return { out: await add(ms) }; } catch (e) { return { e }; } finally { await halt(c, true, where); } };
  await halt(c, false, where);
  const left = c?.plan?.left;
  if (left) { await cleanupAsync(left.root || root, left.wt, left.branch, left.base); await halt(c, false, where); }   // what a start cut short by an HQ crash left
  if ((part?.startRetries || 0) > 0) { await cleanupAsync(root, wt, branch, base); await halt(c, false, where); }   // an earlier round timed out on this path
  await freeScratchBranch({ root, branch, part, c, live, onFreed });   // a branch a seat's scratch worktree held, freed for the pool and the add
  await halt(c, false, where);
  const t0 = Date.now();
  if (pool?.on && pool.wtRoot) {   // a free pooled worktree first; git worktree add only when there is none
    let taken = null;
    try { taken = await takeIdle({ root, wt, branch, base, wtRoot: pool.wtRoot, limitMs, git: (cwd, args, ms) => gitAsync(cwd, args, ms, live) }); }
    catch { await cleanupAsync(root, wt, branch, base); }   // a reuse that failed: cleaned like a killed add, then the add
    await halt(c, !!taken, where);
    if (taken) { noteStart(part, 'pool', t0, taken.slot); return `reused the pooled worktree ${taken.slot} as ${wt}`; }
  }
  const first = await attempt(limitMs);
  if (!first.e) { joinPool(root, wt, pool); noteStart(part, 'add', t0); return first.out; }
  if (!first.e.timedOut) throw first.e;
  await cleanupAsync(root, wt, branch, base);
  await halt(c, false, where);
  const longer = limitMs * RETRY_FACTOR;
  const second = await attempt(longer);
  if (!second.e) { joinPool(root, wt, pool); noteStart(part, 'add-retry', t0); return second.out; }
  await cleanupAsync(root, wt, branch, base);
  const e = second.e;
  const err = new Error(`git worktree add passed its time limit (${secs(limitMs)}); the retry with ${secs(longer)} ${e.timedOut ? 'passed its limit too' : `failed: ${e.message}`}`);
  err.git = true;
  err.startTimeout = { limits: [limitMs, longer], retry: e.timedOut ? 'timeout' : e.message };
  throw err;
}
// async; same steps, limits, message and startTimeout shape as the sync add had. With a claim the part
// is saved running with a "starting:" reason first, and the claim's kill rejects it at once with startAborted.
// pool ({ on, cap, wtRoot } or null) lets addFlow take a pooled worktree before any add
// onFreed(record) once HQ detached a seat's scratch worktree that held the branch (freeScratchBranch)
export async function addWorktree({ root, wt, branch, base, part = null, limitMs = firstLimitMs(), pool = null, onFreed = null }) {
  const c = part ? CLAIMS.get(part) || null : null;
  if (c?.save) { Object.assign(part, { status: 'running', waiting: `starting: git worktree add (limit ${secs(limitMs)}, then ${secs(limitMs * RETRY_FACTOR)} on the retry)` }); c.save(); }
  // a finished add clears the pending mark (saved with the part's next save, before its run starts)
  const run = inRepo(root, () => addFlow({ root, wt, branch, base, part, limitMs, c, pool, onFreed })).then((out) => { if (c?.plan) c.plan.added = true; if (part) delete part.worktreePending; return out; });
  return c ? Promise.race([run, c.aborted]) : run;
}

// true: the part is back in the queue (saved); false: it fails (startFailed set, the caller saves it)
// The claim goes first and a stopped start is re-queued; a failed start gets startFailedAt from now
export function onStartError(e, { task, part, seat, save, emitEvent, flag, now = Date.now() }) {
  release(part, !!e?.startAborted);   // the starting job leaves JOBS on every start error; an unfinished add's plan goes too
  if (e?.startAborted) {   // stopped mid-add; a pause, preemption or brake re-queues it with its reason, the rest saved it already
    if (e.startAborted.why) { Object.assign(part, { status: 'queued', waiting: e.startAborted.why, seatWaitSince: null }); save(); }
    return true;
  }
  const used = part.startRetries || 0;
  if (!e?.startTimeout || used >= START_REQUEUES) { Object.assign(part, { startFailed: true, startFailedAt: new Date(now).toISOString() }); return false; }
  part.startRetries = used + 1;
  const [first, longer] = e.startTimeout.limits;
  const why = `git worktree add passed its time limit (${secs(first)}, then ${secs(longer)} on the retry)`;
  const count = `start retry ${part.startRetries} of ${START_REQUEUES}`;
  Object.assign(part, { status: 'queued', waiting: `could not start: ${why}; re-queued (${count})`, seatWaitSince: null });
  save();
  emitEvent({ type: 'part-start-timeout', level: 'warn', seat, task: task.id, part: part.n, text: `Part ${part.n} could not start on ${seat}: ${why}; re-queued (${count})` });
  flag(seat, 'medium', `Partwise task ${task.id} part ${part.n} start timed out, re-queued`, `${why}; ${count}`);
  return true;
}

const ENDED = new Set(['failed', 'cancelled']);
const isSteward = (p) => p?.kind === 'merge' || /\bsteward\b/i.test(p?.title || '');
const endedDeps = (p, byN) => (p?.dependsOn || []).map((d) => byN[d]).filter((d) => d && ENDED.has(d.status));
// A failed or cancelled part whose end goes back to a start failure: it could not start, or it was cancelled because
// parts it depends on ended that way, through any number of such parts.
export function fromStartFailure(p, byN, seen = new Set()) {
  if (!p || seen.has(p.n)) return false;
  seen.add(p.n);
  if (p.status === 'failed') return !!p.startFailed;
  if (p.status !== 'cancelled') return false;
  const ended = endedDeps(p, byN);
  return ended.length > 0 && ended.every((d) => fromStartFailure(d, byN, seen));
}
// byN: the task's parts by number. A sibling's start failure never cancels a steward or merge part.
export function keepsWaiting(part, byN) {
  if (!isSteward(part)) return false;
  const ended = endedDeps(part, byN);
  return ended.length > 0 && ended.every((d) => fromStartFailure(d, byN));
}
