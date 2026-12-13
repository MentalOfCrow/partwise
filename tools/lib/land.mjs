// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Land after approval. A part's branch lands in its repo's target branch only when the part's critic said PASS on the
// exact commit about to land and the user said yes to that same commit (or the user turned auto-land on). Every landing
// is a trial first: a --no-ff merge in a lander worktree detached at the target's tip, then the repo's test command
// there. Only then does the target move, by compare-and-swap, to that very merge commit. Nothing leaves this machine:
// no network git command, no network call, no forced ref, and no user checkout is ever reset.
//
// The gate, for part <n> of task <t>, on the full sha its branch points at now (its head):
//   1. verdict-trust.mjs passAt(part, head) and critic-verdict.mjs criticGate({ taskId, parts, heads }) both hold.
//   2. A head that is not the one the critic passed is "head moved", and so is a yes that names another commit: nothing
//      lands until a new PASS and a new yes name the new head.
//   3. Never inside another part: the commits the branch brings (target..head) hold no unlanded commit of another part
//      of the same repo, in any task, unless that part is itself cleared to land at its own head (a PASS pinned there,
//      plus the user's yes or auto-land). A part cut from this one's head (or later), or one on this very branch, does
//      not count; a part on another branch at this same head does, and so does one that shares only older commits with
//      this branch (git cannot tell whose they were, so the safe side holds). The hold names that part by task id and
//      part number.
//   4. With land.authors set, every commit in target..head has an author and a committer on that list
//      (commit-identity.mjs); the default empty list turns that check off.
//   5. needs-you-answered.mjs landApprovalOf(t, n, { commit: head }) answers yes, or land.auto is true (default
//      false). A part that clears 1 to 4 with no yes gets the land wait that Needs you shows (kept while it holds):
//        part.land = { state: 'waiting', commit, verdict: 'PASS', since, branch, target }
// The trial and the landing (one part at a time per state folder, runtime/land.lock):
//   - lander-worktree.mjs takeLander gives the repo's lander worktree, detached at the target's tip; there
//     git merge --no-ff --no-edit <head> (with a one-line message naming the task id and part number). A conflict
//     aborts the merge and holds the part. The merge commit's parents must be the tip and the head, in that order.
//   - the test command runs in the lander under land.testTimeoutMin (default 20): the project's testCommand, else
//     land.testCommand, else npm test when the merged package.json has a test script, else the part is held (no test
//     command). A configured command is the only shell string; npm test runs from an argument list, and no task text,
//     title or branch name ever goes into a shell string. On a time out only the child it started (with what that
//     child started) is stopped: proctree.mjs killTree first, and when its process-table read fails or times out, on
//     Windows taskkill /PID <child pid> /T /F, then child.kill() (stopChild below). Its output tail goes to
//     runtime/land/<task>-p<n>.log, whose first line says how a timed-out run was stopped.
//   - the target moves to the trial's merge only while it still points at the tip the trial started from: git
//     update-ref with that old value, or, when the target branch is checked out in a worktree, a fast-forward only of
//     that checkout, and only while it has no uncommitted changes to tracked files (else the part is held and nothing
//     moves).
//   - a trial that failed is not run again until its head, the target's tip or the test settings change.
// The record, on parts/<n>/status.json, read fresh and written whole with needs-you-answered.mjs writeJsonAtomic (never
// from a part object a caller holds), only when it changes:
//   { state: 'landed', commit, merge, target, at } or { state: 'held', commit, reason, at }, beside the wait above.
//   Reasons are short plain English that name nothing beyond a task id and a part number. Any state but waiting drops
//   the Needs you card.
// Notify (notify.mjs): right after a record is written as landed, one 'part-landed' emit with the task id and the task
//   title (pause-wait.mjs taskTitle), never for a part already landed at that commit. It goes to notifySettings of the
//   caller's config (opts.config, default the user config), is never awaited and never throws, so a slow or dead
//   target never holds a landing; its result lines go to opts.log.
// Settings: the user config's land key (config.mjs keeps keys it does not know) over LAND_DEFAULTS: auto false,
// testTimeoutMin 20, authors [], testCommand '' and target 'main'. A project entry may carry its own target and
// testCommand. Every entry point takes opts { env, config, now, log }: env the state folder (default config.mjs ENV),
// config the user config (default USER_CONFIG; its projects resolve against config.mjs PROJECTS_ROOT), now a time in ms or a
// function giving one, log(line). opts.projects ([{ id, dir, target?, testCommand? }]) replaces the configured list.
//
//   landSettings(config)                 the land settings above, checked
//   productRepo(root, env, opts)         { entry: { id, name, dir, target, testCommand } } when root is a configured
//                                        project's folder or inside it (the deepest such project), else { error }
//   landPart(task, n, opts)              one part through the gate, the trial and the landing -> { task, n, state,
//                                        reason, commit, merge, target }; state landed, waiting, held or skipped
//   landPass(opts)                       every part with a critic PASS, a land wait or a hold, oldest task first ->
//                                        { ok, why, results: [landPart's answers] }; a PASS older than LOOK_DAYS (30)
//                                        on a part with no land record yet is left out (no sweep of old state)
// Drop-in names (the dispatcher and the CLI each swap one import to this file):
//   dispatchTick(ctx, opts)              ctx { tasks, partsOf, active, liveRuns, stopRun, savePart, thread, now } from the
//                                        dispatcher's tick. Starts one landing pass in the background when none runs
//                                        and one is due (PASS_EVERY_MS after the last, or at once when the approvals file
//                                        changed) and returns at once: { started, why }. thread(task, n, line) gets one
//                                        line per record change; now counts only as a function (a tick's time stamp is
//                                        stale by the time a pass records). tasks, partsOf, active, liveRuns, stopRun and
//                                        savePart are taken and not used: the pass reads every part from its file
//   peekQueue(env)                       { items: [{ id, task, part, repo, branch, state, files, commit, reason }] }, one
//                                        per part with a land record or a trial now: state waiting, landing (in a trial
//                                        now), landed, held, failed (a record state this file does not write) or dropped
//                                        (its part or task cancelled); files the part's changed files. Kept PEEK_MS
//   productRepo(root, env)               above
//   productHeadsOf(env, part, id, gitq)  [] (never throws): a part lands in its own repo only, whose head the
//                                        dispatcher reads itself; there are no other repos to read
//   productHeadReads(env, part)          [] for the same reason
//   unionAttrs(env)                      []: no union merge attributes
//   partLanding(part, peek, { taskId })  for the Tasks lanes: { state: 'landing', text } while it waits for the yes or
//                                        is in a trial, { state: 'held', text } when held, else null (landed, or no
//                                        record). peek is taken and not used: the record is on the part
//   landCommand(cmd, args, opts)         true when cmd is 'land' (else false, nothing done): `land` runs one pass,
//                                        `land <task id> <part>` one part, `land list` prints every record
// Test seam: STOP_SEAM.killTree, when it is a function, stands in for proctree.mjs killTree in stopChild, so a check can
// make the process-table read fail or time out and see the fallback stop the whole tree.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ENV, USER_CONFIG, PROJECTS_ROOT, PROJECTS, IS_SCRATCH, projectsOf, insideScratch } from './config.mjs';
import { passAt } from './verdict-trust.mjs';
import { criticGate, taskParts } from './critic-verdict.mjs';
import { landApprovalOf, writeJsonAtomic } from './needs-you-answered.mjs';
import { notePart } from './needs-you.mjs';
import { takeLander } from './lander-worktree.mjs';
import { rangeIdentity, identityWhy } from './commit-identity.mjs';
import { killTree, pidExists } from './proctree.mjs';
import { refFromFiles } from './git-refs.mjs';
import { emit as notifyEmit, notifySettings } from './notify.mjs';
import { taskTitle } from './pause-wait.mjs';

export const LAND_DEFAULTS = Object.freeze({ auto: false, testTimeoutMin: 20, authors: Object.freeze([]), testCommand: '', target: 'main' });
export const PASS_EVERY_MS = 10000;
export const PEEK_MS = 2000;
export const LOOK_DAYS = 30;
const GIT_MS = 120000;
const LOG_KEEP = 16000;
const TASK_RE = /^\d{8}-\d{4}-[0-9a-z]{4}$/;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const ATTRS = Object.freeze([]);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s, max = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const statKey = (f) => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } };
const short = (sha) => String(sha || '').slice(0, 7);
const keyOf = (p) => (process.platform === 'win32' ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));
const within = (p, dir) => { const a = keyOf(p), d = keyOf(dir); return a === d || a.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };
// a plain branch name: no option shape, no "..", no lock or trailing marks
export const safeRef = (r) => typeof r === 'string' && REF_RE.test(r) && !r.includes('..') && !r.includes('//') && !/(?:\.lock|[/.])$/.test(r);
const partFile = (env, task, n) => path.join(env, 'tasks', task, 'parts', String(n), 'status.json');
const approvalsFile = (env) => path.join(env, 'runtime', 'land-approvals.json');
const flightKey = (env, task, n) => `${keyOf(env)}|${task}/${Number(n)}`;

// ---------- settings and options ----------
export function landSettings(config = USER_CONFIG) {
  const raw = isObj(config) && isObj(config.land) ? config.land : {};
  const min = typeof raw.testTimeoutMin === 'number' ? raw.testTimeoutMin : NaN;
  return {
    auto: raw.auto === true,
    testTimeoutMin: Number.isFinite(min) && min > 0 && min <= 1440 ? min : LAND_DEFAULTS.testTimeoutMin,
    authors: Array.isArray(raw.authors) ? [...new Set(raw.authors.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().toLowerCase()))] : [],
    testCommand: typeof raw.testCommand === 'string' ? raw.testCommand.trim().slice(0, 2000) : '',
    target: safeRef(raw.target) ? raw.target : LAND_DEFAULTS.target,
  };
}
function projectsFor(config, o) {
  if (Array.isArray(o.projects)) return o.projects.filter((p) => isObj(p) && typeof p.dir === 'string' && p.dir.trim());
  if (config === USER_CONFIG) return PROJECTS;
  const list = isObj(config) && Array.isArray(config.projects) ? config.projects.filter((p) => isObj(p) && typeof p.id === 'string' && typeof p.path === 'string' && p.path.trim()) : USER_CONFIG.projects;
  return projectsOf({ projects: list }, typeof o.projectsRoot === 'string' && o.projectsRoot ? path.resolve(o.projectsRoot) : PROJECTS_ROOT);
}
function optsOf(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const config = isObj(o.config) ? o.config : USER_CONFIG;
  const clock = typeof o.now === 'function' ? o.now : Number.isFinite(o.now) ? () => o.now : () => Date.now();
  return {
    env: path.resolve(String(o.env || ENV)),
    settings: landSettings(config),
    projects: projectsFor(config, o),
    clock,
    log: typeof o.log === 'function' ? o.log : () => {},
    thread: typeof o.thread === 'function' ? o.thread : null,
    notify: notifySettings(config),
  };
}
const isoNow = (o) => { const t = Number(o.clock()); return new Date(Number.isFinite(t) ? t : Date.now()).toISOString(); };

// ---------- the project of a repo ----------
function projectOf(o, root) {
  if (!root) return { error: 'no repo is recorded for it' };
  const r = path.resolve(String(root));
  const hits = o.projects.filter((p) => within(r, p.dir)).sort((a, b) => b.dir.length - a.dir.length);
  const p = hits[0];
  if (!p) return { error: 'its repo is not a configured project' };
  if (IS_SCRATCH && !insideScratch(r)) return { error: 'its repo is outside the scratch state folder' };
  const target = safeRef(p.target) ? p.target : o.settings.target;
  return { entry: { id: p.id, name: p.name ?? p.id, dir: p.dir, target, testCommand: typeof p.testCommand === 'string' ? p.testCommand.trim().slice(0, 2000) : '' } };
}
export function productRepo(root, env = ENV, opts = {}) {
  try { return projectOf(optsOf({ ...(isObj(opts) ? opts : {}), env }), root); } catch (e) { return { error: oneLine(e?.message, 200) || 'no project' }; }
}

// ---------- processes ----------
// A time out stops the child this file started, with its own tree, and nothing else. First proctree.mjs killTree:
// safe-kill's one process-table read, then each process of the tree by its own pid. When that read fails or times out
// under load (killTree throws, or its killed list lacks the child's pid), on Windows: taskkill /PID <child pid> /T /F,
// from an argument list with no shell, hidden, under TASKKILL_MS of its own. Its pid is still the child's, since Node
// holds the child's handle until it has seen the exit (checked right before). The scratch guard allows it: that pid is
// one the guard listed at spawn. child.kill() is the last resort, and the only stop off Windows.
// -> how it was stopped: 'tree', 'taskkill', 'kill', or '' when the child had already exited.
export const STOP_SEAM = { killTree: null };
const TASKKILL_MS = 10000;
const running = (child) => child.exitCode === null && child.signalCode === null;
function stopChild(child) {
  if (!child || !running(child)) return '';
  let r = null;
  try { r = (typeof STOP_SEAM.killTree === 'function' ? STOP_SEAM.killTree : killTree)(child.pid); } catch { r = null; }
  if (r?.killed?.includes?.(child.pid)) return 'tree';
  if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0 && running(child)) {
    let t = null;
    try { t = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore', timeout: TASKKILL_MS }); } catch { t = null; }
    if (t && !t.error && t.status === 0) return 'taskkill';
  }
  try { child.kill(); } catch {}
  return 'kill';
}
// async and never throws: { ok, code, late, cut, out, err (one line), errText, stop }; cut: out kept only its last keep
// characters; stop: how a timed-out child was stopped (stopChild), else ''.
function run(cmd, args, { cwd, timeout = GIT_MS, shell = false, keep = 8 << 20, env = null } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, late = false, cut = false, child = null, timer = null, stop = '';
    const end = (code, e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: code === 0 && !late, code, late, cut, out: out.trim(), err: oneLine(err || e?.message || '', 600), errText: err, stop });
    };
    try { child = spawn(cmd, args, { cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(env || {}) } }); }
    catch (e) { end(-1, e); return; }
    timer = setTimeout(() => { late = true; stop = stopChild(child); end(-1, new Error(`timed out after ${Math.round(timeout / 1000)} s`)); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > keep) { out = out.slice(-keep); cut = true; } });
    child.stderr.on('data', (d) => { err = (err + d).slice(-keep); });
    child.on('error', (e) => end(-1, e));
    child.on('close', (code) => end(code));
  });
}
const git = (cwd, args, opts = {}) => run('git', ['-C', cwd, ...args], opts);
// the full sha a ref names: from the repo's own files when they tell (no process), else one git read; '' when none
async function refSha(repo, ref) {
  let s;
  try { s = refFromFiles(repo, ref); } catch { s = undefined; }
  if (s === '') return '';
  if (typeof s === 'string' && SHA_RE.test(s)) return s;
  const r = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok && SHA_RE.test(r.out) ? r.out : '';
}
// the commits of tip..head, newest first, or null when git cannot read them; fixed shas give a fixed answer, so it is kept
const RANGES = new Map();
async function rangeOf(repo, tip, head) {
  const k = `${keyOf(repo)}|${tip}|${head}`;
  if (RANGES.has(k)) return RANGES.get(k);
  const r = await git(repo, ['rev-list', `${tip}..${head}`]);
  if (!r.ok || r.cut) return null;
  const list = r.out.split(/\r?\n/).filter((s) => SHA_RE.test(s));
  if (RANGES.size >= 2000) RANGES.clear();
  RANGES.set(k, list);
  return list;
}
// the worktree that has the target branch checked out: { dir } (null when none), or { error }
async function checkoutOf(repo, target) {
  const r = await git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return { error: 'the worktrees of its repo could not be read' };
  let cur = null;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = line.slice(9).trim();
    else if (cur && line.trim() === `branch refs/heads/${target}`) return { dir: cur };
  }
  return { dir: null };
}
async function dirtyWhy(dir) {
  const st = await git(dir, ['status', '--porcelain', '--untracked-files=no']);
  if (!st.ok) return 'its status could not be read';
  return st.out ? 'it has uncommitted changes' : '';
}

// ---------- the parts of the state folder ----------
// every part file, oldest task first, each read again only when its stat moved
const PARTS = new Map();   // file -> { key, part }
function readPart(file) {
  const k = statKey(file);
  const hit = PARTS.get(file);
  if (hit && hit.key === k) return hit.part;
  const part = k === '-' ? null : readJson(file);
  if (PARTS.size >= 20000) PARTS.clear();
  PARTS.set(file, { key: k, part: isObj(part) ? part : null });
  return isObj(part) ? part : null;
}
function scanParts(env) {
  const root = path.join(env, 'tasks');
  let ids = [];
  try { ids = fs.readdirSync(root).filter((d) => TASK_RE.test(d)).sort(); } catch { return []; }
  return ids.flatMap((id) => {
    let ns = [];
    try { ns = fs.readdirSync(path.join(root, id, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { return []; }
    const task = readJson(path.join(root, id, 'task.json'));
    return ns.map((n) => { const part = readPart(partFile(env, id, n)); return part ? { task: id, n, part, taskJson: isObj(task) ? task : null } : null; }).filter(Boolean);
  });
}
const repoOf = (row) => { const r = row.part.repoRoot || row.taskJson?.cwd; return typeof r === 'string' && r.trim() ? path.resolve(r) : null; };
const cancelledRow = (row) => row.part.status === 'cancelled' || row.taskJson?.status === 'cancelled';
// a part worth a look in a pass: a branch, not cancelled, and a PASS, a wait or a hold (a landed part only when a newer
// PASS names another head). A PASS older than LOOK_DAYS on a part with no land record yet is left alone, so a state
// folder from before this file is not swept into Needs you; land <task id> <part> still takes it
function wantsLook(row, now = Date.now()) {
  const p = row.part;
  if (!p.branch || cancelledRow(row)) return false;
  const l = isObj(p.land) ? p.land : null;
  const pass = isObj(p.critic) && p.critic.verdict === 'PASS';
  const passed = pass ? Date.parse(p.critic.time || '') : NaN;
  if (!l && Number.isFinite(passed) && now - passed > LOOK_DAYS * 86400000) return false;
  if (l?.state === 'landed') return pass && p.critic.head !== l.commit;
  return pass || l?.state === 'waiting' || l?.state === 'held';
}

// ---------- the record ----------
const FLIGHT = new Map();   // flightKey -> { since }: a trial runs now
const PEEK = new Map();     // env key -> { at, items }
const TRIALS = new Map();   // flightKey -> { key, why }: the last trial that failed, so it is not run again unchanged
const SAME_KEYS = ['state', 'commit', 'reason', 'merge', 'target', 'branch', 'verdict'];
const sameRecord = (a, b) => SAME_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));
// one 'part-landed' emit, not awaited and never thrown: a slow or dead target holds no landing
function notifyLanded(o, row, rec) {
  const text = `Part ${row.n} landed on ${rec.target || 'its target'}${rec.merge ? ` (merge ${short(rec.merge)})` : ', on its target already'}`;
  try { notifyEmit('part-landed', { taskId: row.task, title: taskTitle(row.taskJson) || '', text }, { settings: o.notify, log: o.log }).catch(() => {}); } catch {}
}
function record(o, row, rec, line) {
  const file = partFile(o.env, row.task, row.n);
  const cur = readJson(file);
  if (!isObj(cur)) return false;
  const was = isObj(cur.land) ? cur.land : null;
  if (was && sameRecord(was, rec)) return false;
  const next = { ...cur, land: rec };
  writeJsonAtomic(file, next);
  PEEK.clear();
  row.part = next;
  try { notePart(row.task, { ...next, n: row.n }); } catch {}
  if (rec.state === 'landed' && !(was?.state === 'landed' && was.commit === rec.commit)) notifyLanded(o, row, rec);
  if (line) {
    try { o.thread?.(row.task, row.n, line); } catch {}
    o.log(`task ${row.task} ${line}`);
  }
  return true;
}

// ---------- the gate's parts ----------
function cleared(o, row, head) {
  if (!passAt(row.part, head)) return false;
  const a = landApprovalOf(row.task, row.n, { commit: head, file: approvalsFile(o.env) });
  if (a?.answer === 'no') return false;
  return a?.answer === 'yes' || o.settings.auto;
}
// the first other part whose unlanded commits this branch would bring and that is not cleared: { task, n }, null, or
// { error }
async function carriedPart(o, rows, me, c) {
  for (const r of rows) {
    if (r === me || (r.task === me.task && r.n === me.n)) continue;
    const b = r.part.branch;
    if (!safeRef(b) || b === me.part.branch) continue;
    const head = await refSha(c.repo, `refs/heads/${b}`);
    if (!head) continue;
    const theirs = await rangeOf(c.repo, c.tip, head);
    if (theirs === null) return { error: 'the commits of another part could not be read' };
    if (!theirs.length) continue;                                 // all of it is on the target already
    if (head !== c.head && theirs.includes(c.head)) continue;    // cut from this part: what they share is this part's
    if (!theirs.some((x) => c.mine.has(x))) continue;            // nothing in common with this branch
    if (cleared(o, r, head)) continue;
    return { task: r.task, n: r.n };
  }
  return null;
}

// ---------- the trial ----------
function npmCli() {
  const dir = path.dirname(process.execPath);
  const own = process.env.npm_execpath;
  const list = [own && /npm-cli\.js$/i.test(own) ? own : null, path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return list.find((f) => f && fs.existsSync(f)) || null;
}
// npm stays offline and quiet in a trial: no update check, no audit, no fund line, no log file
const NPM_ENV = Object.freeze({ npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_offline: 'true', npm_config_logs_max: '0' });
function testCommandOf(c, wt, s) {
  const configured = c.testCommand || s.testCommand;
  if (configured) return { cmd: configured, args: [], shell: true, label: 'the configured test command' };
  const pkg = readJson(path.join(wt, 'package.json'));
  if (!isObj(pkg) || !isObj(pkg.scripts) || typeof pkg.scripts.test !== 'string' || !pkg.scripts.test.trim()) return { none: 'no test command: set testCommand on the project or land.testCommand' };
  const cli = npmCli();
  if (!cli) return { none: 'npm was not found beside node: set testCommand on the project or land.testCommand' };
  return { cmd: process.execPath, args: [cli, 'test'], shell: false, label: 'npm test', env: NPM_ENV };
}
function testLog(o, c, label, t) {
  try {
    const dir = path.join(o.env, 'runtime', 'land');
    fs.mkdirSync(dir, { recursive: true });
    // a timed-out run keeps the exact "(timed out)" marker the landing tests check, then says how it was stopped
    const head = `${isoNow(o)} task ${c.task} part ${c.n}: ${label}, exit ${t.code}${t.late ? ` (timed out), stopped by ${t.stop || 'nothing: it had exited'}` : ''}`;
    fs.writeFileSync(path.join(dir, `${c.task}-p${c.n}.log`), `${head}\n--- output ---\n${t.out}\n--- errors ---\n${String(t.errText || '').trim()}\n`);
  } catch {}
}
async function runTrial(o, c) {
  const lander = await takeLander(c.repo, { base: c.tip, keep: [], owner: `${c.task}/${c.n}`, log: (s) => o.log(s) });
  if (!lander.ok) { o.log(`task ${c.task} part ${c.n}: ${oneLine(lander.why, 300)}`); return { why: 'the trial worktree could not be made' }; }
  try {
    const wt = lander.wt;
    const m = await git(wt, ['merge', '--no-ff', '--no-edit', '-m', `Land part ${c.n} of task ${c.task}`, c.head]);
    if (!m.ok) {
      const conflict = /conflict/i.test(`${m.out} ${m.err}`);
      await git(wt, ['merge', '--abort']);
      return { why: conflict ? 'the trial merge conflicts with the target' : 'the trial merge failed' };
    }
    const merge = await refSha(wt, 'HEAD');
    const parents = merge ? await git(wt, ['rev-parse', `${merge}^1`, `${merge}^2`]) : { ok: false, out: '' };
    const [p1, p2] = parents.ok ? parents.out.split(/\r?\n/).map((s) => s.trim()) : [];
    if (!merge || p1 !== c.tip || p2 !== c.head) return { why: 'the trial merge is not a two-parent merge of the target and the head' };
    const test = testCommandOf(c, wt, o.settings);
    if (test.none) return { why: test.none };
    const t = await run(test.cmd, test.args, { cwd: wt, timeout: o.settings.testTimeoutMin * 60000, shell: test.shell, keep: LOG_KEEP, env: test.env || null });
    testLog(o, c, test.label, t);
    if (t.late) return { why: `the tests timed out after ${o.settings.testTimeoutMin} min` };
    if (!t.ok) return { why: `the tests failed on the trial merge (exit ${t.code})` };
    return { ok: true, merge };
  } finally { lander.release(); }
}
// compare-and-swap: the target moves to merge only while it still points at the trial's tip
async function moveTarget(c, merge) {
  const co = await checkoutOf(c.repo, c.target);
  if (co.error) return { why: co.error };
  if (co.dir) {
    const dirty = await dirtyWhy(co.dir);
    if (dirty) return { why: `the target branch is checked out and ${dirty}` };
    if (await refSha(c.repo, `refs/heads/${c.target}`) !== c.tip) return { why: 'the target moved during the trial', moved: true };
    const ff = await git(co.dir, ['merge', '--ff-only', '--quiet', merge]);
    if (!ff.ok) return { why: 'the fast-forward of the target checkout failed' };
  } else {
    const up = await git(c.repo, ['update-ref', '-m', `land part ${c.n} of task ${c.task}`, `refs/heads/${c.target}`, merge, c.tip]);
    if (!up.ok) return { why: 'the target moved during the trial', moved: true };
  }
  return (await refSha(c.repo, `refs/heads/${c.target}`)) === merge ? { ok: true } : { why: 'the target did not end at the trial merge' };
}

// ---------- one part ----------
async function landOne(o, row, rows) {
  const { task, n } = row;
  const part = row.part;
  const done = (x) => ({ task, n, state: 'skipped', reason: '', commit: null, merge: null, target: null, ...x });
  const hold = (commit, reason, target = null) => {
    record(o, row, { state: 'held', commit: commit || null, reason, at: isoNow(o) }, `part ${n} held: ${reason}`);
    return done({ state: 'held', commit: commit || null, reason, target });
  };
  const pass = isObj(part.critic) && part.critic.verdict === 'PASS';
  if (cancelledRow(row)) return done({ reason: 'cancelled' });
  if (!pass && !isObj(part.land)) return done({ reason: 'no critic PASS yet' });
  if (!safeRef(part.branch)) return hold(null, 'its branch name is not a plain branch name');
  const repo = repoOf(row);
  const proj = projectOf(o, repo);
  if (proj.error) return hold(null, proj.error);
  const target = proj.entry.target;
  const head = await refSha(repo, `refs/heads/${part.branch}`);
  if (!head) return hold(null, 'its branch is gone', target);
  const l = isObj(part.land) ? part.land : null;
  if (l?.state === 'landed' && l.commit === head) return done({ state: 'landed', commit: head, merge: l.merge ?? null, target: l.target || target, reason: 'landed already' });
  const tip = await refSha(repo, `refs/heads/${target}`);
  if (!tip) return hold(head, 'its target branch does not exist', target);
  // 1 and 2: the critic's PASS pinned to this head, and every critic of the task
  if (!passAt(part, head)) {
    const pinned = pass && typeof part.critic.head === 'string' && SHA_RE.test(part.critic.head);
    return hold(head, pinned ? 'head moved: the critic passed another commit; a new PASS and a new yes must name the new head' : pass ? 'its critic PASS names no commit' : 'no critic PASS at its head', target);
  }
  const gate = criticGate({ taskId: task, parts: taskParts(o.env, task), heads: [{ n, branch: part.branch, head }] });
  if (!gate.ok) return hold(head, 'a critic of its task has not passed this head', target);
  const file = approvalsFile(o.env);
  const answer = landApprovalOf(task, n, { commit: head, file });
  if (answer?.answer === 'no') return hold(head, 'you said no to landing this commit', target);
  // what it brings; nothing at all means it is on the target already
  const mine = await rangeOf(repo, tip, head);
  if (mine === null) return hold(head, 'the commits it brings could not be read', target);
  if (!mine.length) {
    const merge = l?.state === 'landed' && l.commit === head ? l.merge ?? null : null;
    record(o, row, { state: 'landed', commit: head, merge, target, at: isoNow(o) }, `part ${n} is on its target already`);
    return done({ state: 'landed', commit: head, merge, target, reason: 'on the target already' });
  }
  // 3: never inside another part
  const inside = await carriedPart(o, rows, row, { repo, tip, head, mine: new Set(mine) });
  if (inside?.error) return hold(head, inside.error, target);
  if (inside) return hold(head, `it carries a commit of task ${inside.task} part ${inside.n}, which is not cleared to land`, target);
  // 4: commit identity, when land.authors lists addresses
  if (o.settings.authors.length) {
    const id = rangeIdentity(repo, tip, head, { authors: o.settings.authors });
    if (!id.ok) { o.log(`task ${task} part ${n}: ${identityWhy(id)}`); return hold(head, id.error ? 'its commit authors could not be read' : 'a commit has an author or committer outside land.authors', target); }
  }
  // 5: the user's yes for this very head, or auto-land
  if (answer?.answer !== 'yes' && !o.settings.auto) {
    const any = landApprovalOf(task, n, { file });
    const since = l?.state === 'waiting' && l.commit === head && l.since ? l.since : isoNow(o);
    record(o, row, { state: 'waiting', commit: head, verdict: 'PASS', since, branch: part.branch, target }, `part ${n} passed review and waits for your yes before it lands`);
    return done({ state: 'waiting', commit: head, target, reason: any && any.commit !== head ? 'head moved: your yes names another commit; it waits for a yes on this head' : 'waits for your yes' });
  }
  // the trial, then the landing
  const co = await checkoutOf(repo, target);
  if (co.error) return hold(head, co.error, target);
  if (co.dir) { const d = await dirtyWhy(co.dir); if (d) return hold(head, `the target branch is checked out and ${d}`, target); }
  const fk = flightKey(o.env, task, n);
  const trialKey = `${head}|${tip}|${proj.entry.testCommand || o.settings.testCommand || 'npm test'}|${o.settings.testTimeoutMin}`;
  const last = TRIALS.get(fk);
  if (last?.key === trialKey) return hold(head, last.why, target);
  const c = { task, n, repo, head, tip, target, testCommand: proj.entry.testCommand };
  FLIGHT.set(fk, { since: isoNow(o) });
  PEEK.clear();
  let t, mv = null;
  try {
    t = await runTrial(o, c);
    if (t.ok) mv = await moveTarget(c, t.merge);
  } finally { FLIGHT.delete(fk); PEEK.clear(); }
  if (!t.ok) { TRIALS.set(fk, { key: trialKey, why: t.why }); return hold(head, t.why, target); }
  if (!mv.ok) return hold(head, mv.why, target);
  TRIALS.delete(fk);
  record(o, row, { state: 'landed', commit: head, merge: t.merge, target, at: isoNow(o) }, `part ${n} landed (merge ${short(t.merge)})`);
  return done({ state: 'landed', commit: head, merge: t.merge, target, reason: 'landed' });
}

// ---------- one landing pass at a time per state folder ----------
// runtime/land.lock { pid, at }: taken with wx; stale when its process is gone, or when at is older than one part's
// longest trial (testTimeoutMin + 15 min). A pass beats it (a new at) before each part, so a long pass never looks stale.
function takeLock(o) {
  const file = path.join(o.env, 'runtime', 'land.lock');
  const staleMs = (o.settings.testTimeoutMin + 15) * 60000;
  const body = () => `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
  for (let k = 0; k < 2; k++) {
    try {
      fs.writeFileSync(file, body(), { flag: 'wx' });
      const mine = () => readJson(file)?.pid === process.pid;
      return {
        beat: () => { try { if (mine()) fs.writeFileSync(file, body()); } catch {} },
        release: () => { try { if (mine()) fs.rmSync(file, { force: true }); } catch {} },
      };
    } catch (e) {
      if (e?.code !== 'EEXIST') return null;
      const cur = readJson(file);
      let since = Date.parse(cur?.at || '');
      if (!Number.isFinite(since)) { try { since = fs.statSync(file).mtimeMs; } catch { since = 0; } }
      const fresh = Date.now() - since < staleMs;
      if (fresh && (cur === null || cur.pid === process.pid || (Number.isInteger(cur.pid) && pidExists(cur.pid)))) return null;
      try { fs.rmSync(file, { force: true }); } catch {}
    }
  }
  return null;
}
export async function landPart(task, n, opts = {}) {
  const o = optsOf(opts);
  const k = Number(n);
  const none = (reason) => ({ task, n: k, state: 'skipped', reason, commit: null, merge: null, target: null });
  if (!TASK_RE.test(String(task || '')) || !Number.isInteger(k) || k < 1) return none('no such part');
  const lock = takeLock(o);
  if (!lock) return none('another landing pass runs now');
  try {
    const rows = scanParts(o.env);
    const row = rows.find((r) => r.task === task && r.n === k);
    return row ? await landOne(o, row, rows) : none('no such part');
  } finally { lock.release(); }
}
export async function landPass(opts = {}) {
  const o = optsOf(opts);
  const lock = takeLock(o);
  if (!lock) return { ok: false, why: 'another landing pass runs now', results: [] };
  try {
    const rows = scanParts(o.env);
    const now = Number(o.clock());
    let results = [];
    for (const row of rows.filter((r) => wantsLook(r, now))) {
      let r;
      lock.beat();
      try { r = await landOne(o, row, rows); }
      catch (e) { r = { task: row.task, n: row.n, state: 'skipped', reason: `error: ${oneLine(e?.message, 160)}`, commit: null, merge: null, target: null }; o.log(`task ${row.task} part ${row.n}: ${r.reason}`); }
      results = [...results, r];
    }
    return { ok: true, why: '', results };
  } finally { lock.release(); }
}

// ---------- drop-in names ----------
const TICK = new Map();   // env key -> { running, last, key }
export function dispatchTick(ctx = {}, opts = {}) {
  const c = isObj(ctx) ? ctx : {};
  const o = { ...(isObj(opts) ? opts : {}) };
  if (typeof c.thread === 'function') o.thread = c.thread;
  if (typeof c.now === 'function' && o.now === undefined) o.now = c.now;   // a number is the tick's time: a pass outlives it
  const env = path.resolve(String(o.env || ENV));
  const st = TICK.get(keyOf(env)) || { running: null, last: 0, key: null };
  TICK.set(keyOf(env), st);
  if (st.running) return { started: false, why: 'a landing pass runs' };
  const key = statKey(approvalsFile(env));
  if (Date.now() - st.last < PASS_EVERY_MS && key === st.key) return { started: false, why: 'not due' };
  st.key = key;
  st.running = landPass({ ...o, env })
    .catch((e) => ({ ok: false, why: oneLine(e?.message, 200), results: [] }))
    .finally(() => { st.running = null; st.last = Date.now(); });
  return { started: true, why: '' };
}
function itemOf(env, row) {
  const l = isObj(row.part.land) ? row.part.land : {};
  const state = FLIGHT.has(flightKey(env, row.task, row.n)) ? 'landing' : cancelledRow(row) ? 'dropped' : ['waiting', 'landed', 'held'].includes(l.state) ? l.state : 'failed';
  const files = Array.isArray(row.part.filesChanged) ? row.part.filesChanged.filter((f) => typeof f === 'string') : [];
  return { id: `${row.task}/${row.n}`, task: row.task, part: row.n, repo: repoOf(row), branch: typeof row.part.branch === 'string' ? row.part.branch : null, state, files, commit: typeof l.commit === 'string' ? l.commit : null, reason: typeof l.reason === 'string' ? l.reason : '' };
}
export function peekQueue(env = ENV) {
  const e = path.resolve(String(env || ENV));
  const hit = PEEK.get(keyOf(e));
  let items = hit && Date.now() - hit.at < PEEK_MS ? hit.items : null;
  if (!items) {
    items = scanParts(e).filter((r) => isObj(r.part.land) || FLIGHT.has(flightKey(e, r.task, r.n))).map((r) => itemOf(e, r));
    PEEK.set(keyOf(e), { at: Date.now(), items });
  }
  return { items: items.map((it) => ({ ...it, files: [...it.files] })) };
}
export function productHeadsOf(env, part, id, gitq) { void env; void part; void id; void gitq; return []; }
export function productHeadReads(env, part) { void env; void part; return []; }
export function unionAttrs(env = ENV) { void env; return ATTRS; }
export function partLanding(part, peek = null, { taskId = null, env = ENV } = {}) {
  void peek;
  if (!isObj(part)) return null;
  if (taskId && FLIGHT.has(flightKey(env, taskId, part.n))) return { state: 'landing', text: 'Landing now: trial merge, then its tests' };
  const l = isObj(part.land) ? part.land : null;
  if (l?.state === 'waiting') return { state: 'landing', text: 'Passed review; it lands after your yes' };
  if (l?.state === 'held') return { state: 'held', text: `Held: ${oneLine(l.reason, 200) || 'see its land record'}` };
  return null;
}
const lineOf = (r) => `${r.task} part ${r.n}: ${r.state}${r.reason ? ` (${r.reason})` : ''}${r.merge ? `, merge ${short(r.merge)}` : ''}`;
export async function landCommand(cmd, args = [], opts = {}) {
  if (cmd !== 'land') return false;
  const o = isObj(opts) ? opts : {};
  const say = typeof o.out === 'function' ? o.out : (s) => console.log(s);
  const a = (Array.isArray(args) ? args : []).map(String);
  if (a[0] === 'list') {
    const items = peekQueue(o.env || ENV).items;
    if (!items.length) say('land: no land records yet');
    for (const it of items) say(`${it.task} part ${it.part}: ${it.state}${it.reason ? ` (${it.reason})` : ''}`);
    return true;
  }
  if (!a.length) {
    const r = await landPass(o);
    if (!r.ok) { say(`land: ${r.why}`); process.exitCode = 1; return true; }
    if (!r.results.length) say('land: nothing to land');
    for (const x of r.results) say(lineOf(x));
    return true;
  }
  if (a.length === 2 && TASK_RE.test(a[0]) && /^\d+$/.test(a[1])) {
    const r = await landPart(a[0], Number(a[1]), o);
    say(lineOf(r));
    if (r.state === 'held' || r.state === 'skipped') process.exitCode = 1;
    return true;
  }
  say('usage: land | land <task id> <part number> | land list');
  process.exitCode = 1;
  return true;
}
