// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// File claims that never hold across tasks, the hold release, and the stalls HQ could not resolve.
// dispatch.mjs calls in here at plan acceptance and
// at tick time and passes what it needs; this module never imports dispatch.mjs.
//   claimReason(cwd, f)       why a claim never holds across tasks, '' when it holds: tools/, dashboard/,
//                             docs/ or tests/ (relative to the part's cwd), a folder of more than 15
//                             git-tracked files (files on disk when cwd is no git repo), a shared core file,
//                             a released hold
//   isReleasedClaim(f), liveClaims(files)   a claim a release by hand renamed released-hold:<file>
// (api/holds.mjs drops it) holds nothing, in its task or across
//                             tasks, and waits on nothing; dispatch.mjs partKeys matches only liveClaims
//   normalizePlan(parts, cwd) at plan acceptance: part.nonHolding and one plan fix line per such part
//   holdsAcrossTasks(part): whether a part that holds files (dispatch.mjs holdsFiles) holds
//                             them against other tasks too: not while it is re-queued between runs
//   checkHold(...)            a part held by another task's claim for 5 minutes while a worker is idle
//                             gets that hold released (once per part: hold-released event, thread line);
//                             still held 3 minutes after that (or after HQ could not release it): stall item,
//                             kept current (holder, file, text) while the part waits
//   withinEstimate(hp, now)   the holder's work run is live and inside its estimate: such a hold stall says so,
//                             carries withinEstimate and stays out of Needs you (api/overview.mjs needsYouOf)
//   checkSeatWait(...)        a part waiting for a seat past moveAfterMinutes plus 3 while a seat is idle: stall item
//                             (only for a wait a free seat can end: seat, slot or reset)
//   idleSeats(...)            enabled, signed-in workers that are not running, not paused, not resting and not
//                             limit-blocked
//   limitBlocked(seat, {model}): why the dispatcher would refuse the seat now, '' when it can take work; this build
//                             has no router, so the stand-in below names that as the reason
// Holds v2, flag holds.v2 in runtime/hq-config.json (default true); off, every entry point below runs the v1 path
// (checkHoldV1, holdsAcrossTasks, the v1 claimReason and released), kept in this module:
//   holdsV2, expiryMs, appendOnlyList   the flag and the keys holds.expiryMin (20) and holds.appendOnly
//   claimReason                'append-only' for holds.appendOnly paths and claims marked "(append-only ...)"; normalizePlan
//                              also for files the part's brief lists as append-only
//   released(part, h)          part.holdRelease.files is the per-file list; its top-level fields stay the latest release
//   liveness(part, {task, now}), holderLive(...)   whether a holder still holds across tasks, and why not
//   checkHoldV2                per-file 5-minute release, one hold-released line when a holder stops being live, one
//                              hold-expired event plus a thread line in both tasks past holds.expiryMin; the stall item as in v1
// holds v2 only:
//   one-step release           the 5-minute release frees every other-task hold of the part whose holder's current changes
//                              do not touch the file (checkHoldV2's touched(holder, file); default holderChanges and
//                              changesTouch: filesChanged plus git in its worktree, false when unknown) with one hold-released
//                              event and one thread line; a touched file keeps its hold
//   longest-waiter order       runtime/hold-waiters.json (readWaiters): per claim key the parts waiting for it, oldest first;
//                              a part with nothing of another task in its way gets a hold naming an earlier waiter ready to
//                              start on one of its files (queueHold), so a part that came later never takes a freed file first;
//                              every hold-released line names the waiter that got each file
// Stall items (contract S): runtime/stalls.json {version, items: {"<key>": {kind, task, part, seat, since,
// rule, text}}}. This module writes only the kinds hold (hold:<task>/<part>) and persona-wait
// (persona-wait:<task>/<part>), with one stall-open event (level high) per added item, and deletes them
// once the part starts, ends or is cancelled (dropStalls, sweepStalls), a persona-wait item also once its part waits
// for something a free seat cannot end (sweepStalls).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ENV } from './config.mjs';
import { emitEvent } from './events.mjs';
// Stand-ins for the empty state: runtime/drain.json is only read here (no module of this build writes it), and this
// build has no seat facts (routing.mjs answers run slots, not seats), so no seat is idle and limitBlocked names the
// missing router as its reason.
const drainFile = () => path.join(ENV, 'runtime', 'drain.json');
const seatFacts = () => ({});
const seatPolicy = () => ({ enabled: false });
const restingUntil = () => null;
const unavailable = () => 'no router in this build';
import { couplingScore } from './strategy/coupling.mjs';   // the append-only list and its matchers ride on couplingScore (pure)
import { kindOf } from './sched/waits.mjs';   // the wait kind a no-seat reason names, as dispatch's noSeat records it

export const BROAD_FOLDERS = ['tools', 'dashboard', 'docs', 'tests'];
export const MAX_CLAIM_FILES = 15;
export const CORE_FILES = ['tools/hq.mjs', 'tools/lib/dispatch.mjs', 'tools/lib/routing.mjs', 'tools/lib/runner.mjs', 'tools/lib/mock-claude.mjs', 'dashboard/lib/api.js'];
export const RELEASE_AFTER_MS = 5 * 60000;
export const STALL_AFTER_MS = 3 * 60000;
const COUNT_TTL_MS = 10 * 60000;
const DISK_COUNT_MAX = 5000;
const BROAD = new Set(BROAD_FOLDERS);
const CORE = new Set(CORE_FILES);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };

// ---------- holds v2 flag and keys ----------
export const EXPIRY_MIN = 20;                    // holds.expiryMin when the key is unset
const { APPEND_ONLY, isAppendOnly, appendOnlyNote } = couplingScore;
export { APPEND_ONLY };
// runtime/hq-config.json, re-read when its size or time changes; missing or unreadable: {}.
const CONFIG = { stamp: null, value: {} };
function hqConfig() {
  const f = path.join(ENV, 'runtime', 'hq-config.json');
  let stamp = '';
  try { const st = fs.statSync(f); stamp = `${st.mtimeMs}:${st.size}`; } catch {}
  if (stamp !== CONFIG.stamp) {
    let v = {};
    if (stamp) { try { v = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {} }
    CONFIG.value = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    CONFIG.stamp = stamp;
  }
  return CONFIG.value;
}
const holdsKeys = () => { const h = hqConfig().holds; return h && typeof h === 'object' ? h : {}; };
export const holdsV2 = () => holdsKeys().v2 !== false;
export function expiryMs() { const m = Number(holdsKeys().expiryMin); return (m > 0 ? m : EXPIRY_MIN) * 60000; }
// holds.appendOnly replaces the defaults when it is a list
export function appendOnlyList() { const l = holdsKeys().appendOnly; return Array.isArray(l) ? l.map(String) : [...APPEND_ONLY]; }
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the part's brief lists file f as append-only: the path (either separator), an optional backtick, then
// "(append-only" or "(... append-only" ("tools\lib\suite-map.mjs (append-only rows for ...)").
export function briefAppendOnly(prompt, f) {
  const name = trimClaim(f).replace(/\s*\([^)]*\)\s*$/, '').replace(/^\.[\\/]/, '');
  if (!name || !prompt) return false;
  const pat = name.split(/[\\/]+/).map(escRe).join('[\\\\/]');
  return new RegExp(`(^|[^\\w.\\\\/-])\`?${pat}\`?\\s*\\([^)]*?\\bappend-only\\b`, 'i').test(String(prompt));
}

// ---------- claims ----------
export const RELEASED_TAG = 'released-hold:';
export const isReleasedClaim = (f) => String(f ?? '').trim().toLowerCase().startsWith(RELEASED_TAG);
export const liveClaims = (files) => (Array.isArray(files) ? files : []).filter((f) => !isReleasedClaim(f));
const trimClaim = (f) => String(f ?? '').trim().replace(/[\\/]+$/, '');
const relOf = (base, f) => path.relative(base, path.resolve(base, trimClaim(f) || '.')).replace(/\\/g, '/').toLowerCase();
function isFolder(base, f) {
  if (/[\\/]\s*$/.test(String(f ?? ''))) return true;
  try { return fs.statSync(path.resolve(base, trimClaim(f) || '.')).isDirectory(); } catch { return false; }
}
// Files on disk under abs, skipping node_modules and .git (counting stops at DISK_COUNT_MAX).
function diskCount(abs) {
  let n = 0;
  const stack = [abs];
  while (stack.length && n < DISK_COUNT_MAX) {
    const dir = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') stack.push(path.join(dir, e.name)); }
      else n++;
    }
  }
  return n;
}
// `git ls-files -- <folder>` in cwd, else files on disk; cached per folder for 10 minutes.
const COUNTS = new Map();
function folderCount(base, abs) {
  const k = abs.toLowerCase();
  const hit = COUNTS.get(k);
  if (hit && Date.now() - hit.at < COUNT_TTL_MS) return hit;
  let c;
  try {
    const rel = path.relative(base, abs).replace(/\\/g, '/') || '.';
    const out = execFileSync('git', ['-c', `safe.directory=${base.replace(/\\/g, '/')}`, '-C', base, 'ls-files', '--', rel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    c = { n: out.split('\n').filter(Boolean).length, what: 'tracked files' };
  } catch { c = { n: diskCount(abs), what: 'files on disk' }; }
  const v = { ...c, at: Date.now() };
  COUNTS.set(k, v);
  return v;
}
// Why claim f (a file or folder of a part whose cwd is cwd) never holds across tasks, or '' when it holds.
// Asked for every claim on every tick, so the answer is cached per claim for 10 minutes too.
const REASONS = new Map();
export function claimReason(cwd, f) {
  const base = path.resolve(cwd || '.');
  const list = holdsV2() ? appendOnlyList() : null;   // the flag and the list are part of the cache key
  const k = `${list ? JSON.stringify(list) : 'v1'}|${base.toLowerCase()}|${String(f ?? '')}`;
  const hit = REASONS.get(k);
  if (hit && Date.now() - hit.at < COUNT_TTL_MS) return hit.why;
  const why = reasonOf(base, f, list);
  REASONS.set(k, { why, at: Date.now() });
  return why;
}
function reasonOf(base, f, list = null) {
  if (isReleasedClaim(f)) return 'released hold';   // a release by hand renamed it
  const rel = relOf(base, f);
  if (list && (appendOnlyNote(f) || isAppendOnly(rel, list))) return 'append-only';   // never holds
  if (BROAD.has(rel)) return 'top-level folder';
  if (CORE.has(rel)) return 'shared core file';
  if (!isFolder(base, f)) return '';
  const c = folderCount(base, path.resolve(base, trimClaim(f) || '.'));
  return c.n > MAX_CLAIM_FILES ? `folder with ${c.n} ${c.what}` : '';
}
// At plan acceptance: each part's non-holding claims go to part.nonHolding, and one fix line per such part.
export function normalizePlan(parts, cwd) {
  const fixes = [];
  const v2 = holdsV2();
  for (const p of parts || []) {
    const why = (p.files || []).map((f) => [f, claimReason(p.cwd || cwd, f) || (v2 && briefAppendOnly(p.prompt, f) ? 'append-only' : '')]).filter(([, r]) => r);
    if (!why.length) continue;
    p.nonHolding = why.map(([f]) => f);
    fixes.push(`part ${p.n}: ${why.map(([f, r]) => `${f} (${r})`).join(', ')} ${why.length > 1 ? 'do' : 'does'} not hold files across tasks`);
  }
  return fixes;
}
// The hold of holder h ({id, n, f}) was released for this part. v1: one release per part, every claim of that
// holder. v2: part.holdRelease.files lists one entry per released claim ({task, part, seat, file, claim, at}),
// so releasing one file leaves the others; a v1 record without files counts as one entry.
const claimKey = (f) => trimClaim(f).replace(/\\/g, '/').toLowerCase();
const releasesOf = (part) => { const r = part?.holdRelease; return !r ? [] : Array.isArray(r.files) ? r.files : [r]; };
// while one release step looks at a part's holds, the ones it keeps (touched) count as released for
// that part only, so find reaches the holds behind them; cleared when the step ends.
let PROBE = null;
const holdId = (id, n, claim) => `${id}/${n}/${claimKey(claim)}`;
export function released(part, h) {
  if (!holdsV2()) return !!part.holdRelease && part.holdRelease.task === h.id && part.holdRelease.part === h.n;
  if (PROBE && PROBE.part === part && PROBE.keys.has(holdId(h.id, h.n, h.f))) return true;
  return releasesOf(part).some((e) => e && e.task === h.id && e.part === h.n && claimKey(e.claim ?? e.file) === claimKey(h.f));
}
// across tasks a part's claims hold while its run is live (running, in review, waiting for
// the user, paused), while it revises after critic notes (its last attempt is the critic's) and while it waits out
// a usage limit (the 5 minute release still frees a part held on it while a seat idles).
// Re-queued between runs after any other work attempt (a worker error, a stop, the guard, the user's reply) they
// hold only inside its own task: a part another task's claim held starts on the next tick, and a re-queued part that starts at once in that tick (an older task's part goes first) takes
// its claims back.
const BETWEEN_RUNS = new Set(['queued', 'waiting']);
export function holdsAcrossTasks(part) {
  if (!BETWEEN_RUNS.has(part?.status)) return true;
  const last = (part.attempts || []).at(-1);
  return last?.kind === 'critic' || (last?.kind === 'work' && last.outcome === 'usage limit');
}
// ---------- holder liveness and expiry ----------
const tasksDir = () => path.join(ENV, 'tasks');
const ENDED = { done: 'it is done', failed: 'it failed', cancelled: 'it was cancelled', parked: 'it is parked', blocked: 'it is blocked' };
const LIVE_RUN = new Set(['running', 'reviewing']);
const WAIT_MEMORY = 'waiting for memory';         // tools/lib/resources.mjs WAIT_MEMORY: the memory brake re-queued it
const drainPendingNow = () => { try { return JSON.parse(fs.readFileSync(drainFile(), 'utf8'))?.pending === true; } catch { return false; } };
// The holder's last activity (ms): its newest attempt start or end, and the last write to its work and critic
// out.jsonl (a tool call) when taskId is known (status.json carries no task id). null when none.
export function lastActivity(part, taskId = null) {
  let t = 0;
  for (const a of part?.attempts || []) for (const v of [a?.started, a?.ended]) { const x = Date.parse(v || ''); if (x > t) t = x; }
  if (taskId && part?.n != null) {
    for (const f of [path.join(tasksDir(), String(taskId), 'parts', String(part.n), 'out.jsonl'), path.join(tasksDir(), String(taskId), 'critic', `${part.n}.out.jsonl`)]) {
      try { const m = fs.statSync(f).mtimeMs; if (m > t) t = m; } catch {}
    }
  }
  return t || null;
}
// { live, why, expired? } for a part that holds files (dispatch.mjs holdsFiles). Expiry first: past holds.expiryMin
// from its last activity it holds nothing, whatever its state. Then: live while its run is running or reviewing,
// while it waits for the user or sits paused (its session resumes on the answer or the unpause), and while it is
// re-queued with a session to resume and a pending resume: the memory brake that stopped it is still pending (or
// runtime/drain.json says pending, which no module of this build writes), or (holdsAcrossTasks) it revises after
// critic notes or waits out a usage limit.
export function liveness(part, { task = null, now = Date.now() } = {}) {
  if (!part) return { live: false, why: 'it is gone' };
  if (ENDED[part.status]) return { live: false, why: ENDED[part.status] };
  const last = lastActivity(part, task), exp = expiryMs();
  if (last && now - last >= exp) return { live: false, expired: true, why: `no activity for ${Math.floor((now - last) / 60000)} min, past holds.expiryMin (${Math.round(exp / 60000)})` };
  if (LIVE_RUN.has(part.status)) return { live: true, why: `its run is ${part.status}` };
  if (!BETWEEN_RUNS.has(part.status)) return { live: true, why: `it is ${part.status} with its session kept` };
  if (!part.sessionId || !part.sessionSeat) return { live: false, why: 'it waits for a seat with no session to resume' };
  if (holdsAcrossTasks(part)) return { live: true, why: 'it resumes its session after critic notes or a usage limit' };
  if (drainPendingNow()) return { live: true, why: 'it resumes its session after the pending drain' };
  if (String(part.waiting || '').startsWith(WAIT_MEMORY)) return { live: true, why: 'it resumes its session after the memory brake' };
  return { live: false, why: 're-queued with no pending resume' };
}
// dispatch.mjs fileHolders: whether part's claims hold against other tasks. v1: holdsAcrossTasks. task: its task id.
export function holderLive(part, { task = null, now = Date.now() } = {}) {
  return holdsV2() ? liveness(part, { task, now }).live : holdsAcrossTasks(part);
}

// The holder part hp (its status.json) runs its work now and has worked less than its estimate: { worked, est }
// in minutes, else null. worked: every work attempt, the open one up to now (as the part-overdue tracker sums them).
export function withinEstimate(hp, now) {
  const est = Number(hp?.estMinutes);
  if (!hp || hp.status !== 'running' || !(est > 0)) return null;
  const work = (hp.attempts || []).filter((a) => a?.kind === 'work' && Date.parse(a.started) > 0);
  if (!work.some((a) => !a.ended)) return null;
  const ms = work.reduce((n, a) => n + Math.max(0, (a.ended ? Date.parse(a.ended) : now) - Date.parse(a.started)), 0);
  return ms < est * 60000 ? { worked: Math.floor(ms / 60000), est } : null;
}

// ---------- idle seats ----------
// The one rule for whether a
// seat that runs nothing can take work now: the reason the dispatcher would refuse it, or '' when it can take work. This
// build has no router: the stand-in names that as the reason, so no seat is idle. model is passed through unread.
export function limitBlocked(seat, { model = null } = {}) {
  return unavailable(seat, { busy: new Set(), ignoreInteractive: true, model });
}
// For tests: fn({ seats, left }) on every idleSeats call; left: the seats limitBlocked took out of the list
let IDLE_TRACE = null;
export const _traceIdle = (fn) => { IDLE_TRACE = typeof fn === 'function' ? fn : null; };
// busy: seats running any HQ job; paused: runtime/paused-seats.json seats; a seat resting for every model is not idle, and
// since neither is a seat limitBlocked names a reason for. Every reader of this list (dispatch.mjs
// idleSeatsNow: the self-check's idle counter, its log's freeSeats and its any-seat fallback, the hold release and the stall
// items) so speaks only of seats that can take work (a limit-blocked seat listed here would swell the
// idle counter for as long as its hold lasts). A rule that throws leaves the seat in.
export function idleSeats({ busy = new Set(), paused = [] } = {}) {
  const facts = seatFacts(), off = new Set(paused);
  const free = Object.keys(facts).filter((s) => s !== 'main' && facts[s].loggedIn
    && seatPolicy(s).enabled && !busy.has(s) && !off.has(s) && !restingUntil(s));
  const seats = free.filter((s) => { try { return !limitBlocked(s); } catch { return true; } });
  if (IDLE_TRACE) { try { IDLE_TRACE({ seats, left: free.filter((s) => !seats.includes(s)) }); } catch {} }
  return seats;
}
const lazy = (fn) => { let v; return () => (v ??= fn()); };

// ---------- hold release ----------
// find: the first claim of another part that this part's claims overlap, as { f, h } (h: a fileHolders
// entry {id, n, seat, f}), or null. now: the scheduler's clock (ms). idle: idleSeats now. save: saves
// the part. thread(text): one hq line in the part's task. load(id, n): a part on disk or null (the holder, for
// withinEstimate). Returns the hold still in the way, or null. holds.v2 on: checkHoldV2, else checkHoldV1.
export const checkHold = (args) => (holdsV2() ? checkHoldV2(args) : checkHoldV1(args));
export function checkHoldV1({ task, part, find, now, idle, save, thread, load = () => null }) {
  const idleNow = lazy(idle);
  let b = find();
  const cross = (x) => !!x && x.h.id !== task.id;
  if (!cross(b)) { if (part.holdSince) { part.holdSince = null; save(); } return b; }
  if (!part.holdSince) { part.holdSince = new Date(now).toISOString(); save(); }
  const since = Date.parse(part.holdSince) || now;
  if (!part.holdRelease && now - since >= RELEASE_AFTER_MS && idleNow().length) {
    const { f, h } = b;
    const at = new Date(now).toISOString();
    part.holdRelease = { task: h.id, part: h.n, seat: h.seat || null, file: f, claim: h.f, at };
    const text = `Partwise released the hold of task ${h.id} part ${h.n} (${h.seat || 'no seat'}) on file ${f} for part ${part.n}: it waited ${Math.round((now - since) / 60000)} min while ${idleNow().length} seat(s) sat idle; part ${part.n} may start now`;
    emitEvent({ type: 'hold-released', level: 'warn', seat: part.owner || null, task: task.id, part: part.n, text });
    try { thread(text); } catch {}
    save();
    b = find();
    if (!cross(b)) { part.holdSince = null; save(); return b; }
  }
  holdStall({ task, part, b, now, since, idleNow, load });
  return b;
}
// Still held by another task's claim: after HQ released a hold (or could not release one), 3 minutes on (v1 and v2).
function holdStall({ task, part, b, now, since, idleNow, load }) {
  const rel = part.holdRelease ? Date.parse(part.holdRelease.at) || 0 : 0;
  // the item names the holder in the way now (putStall keeps it current); while that holder runs
  // inside its estimate the text says so and withinEstimate keeps the item out of Needs you
  if (now >= Math.max(rel, since + RELEASE_AFTER_MS) + STALL_AFTER_MS && idleNow().length) {
    const { f, h } = b;
    const run = withinEstimate(load(h.id, h.n), now);
    putStall(`hold:${task.id}/${part.n}`, {
      kind: 'hold', task: task.id, part: part.n, seat: h.seat || null, since: part.holdSince, rule: null,
      text: `Task ${task.id} part ${part.n} is still held by task ${h.id} part ${h.n} (${h.seat || 'no seat'}) on file ${f} ${part.holdRelease ? `${Math.round((now - rel) / 60000)} min after Partwise released one hold` : `for ${Math.round((now - since) / 60000)} min`}, while ${idleNow().join(', ')} ${idleNow().length > 1 ? 'are' : 'is'} idle${run ? `; task ${h.id} part ${h.n} is still running within its estimate (${run.worked} min worked of ${run.est}), so this is a hold, not a wait on the user` : ''}${h.waiter ? `; task ${h.id} part ${h.n} has waited for that file since ${sinceText(h.waiter.since)} and goes first` : ''}`,
      ...(run ? { withinEstimate: { task: h.id, part: h.n, worked: run.worked, est: run.est } } : {}),
    });
  }
}

// ---------- holds v2 ----------
// part.holdOn: the cross-task hold in its way now, { task, part, seat, file, claim, since }; since starts that hold's
// own 5-minute clock, which fires the release step; since that step frees every untouched hold of
// the part at once (two holders on two files, both at 5 minutes, go in one step). The 3-minute stall item is v1's
// (holdSince, the latest release).
const sameHold = (o, b) => !!o && !!b && o.task === b.h.id && o.part === b.h.n && claimKey(o.claim) === claimKey(b.h.f);
// waiter true marks a hold naming an earlier waiter (queueHold), not a claim of a part that holds it
const holdOf = (b, since) => ({ task: b.h.id, part: b.h.n, seat: b.h.seat || null, file: b.f, claim: b.h.f, since, ...(b.h.waiter ? { waiter: true } : {}) });
// touched(holder, file): whether the current changes of the holder ({task, part, seat, claim}) touch the part's claim file;
// default defaultTouched (the holder's status.json through load).
export function checkHoldV2({ task, part, find, now, idle, save, thread, load = () => null, touched = null }) {
  const idleNow = lazy(idle);
  const cross = (x) => !!x && x.h.id !== task.id;
  const iso = new Date(now).toISOString();
  // with no claim of another task in its way, an earlier waiter ready to start on one of its
  // files (runtime/hold-waiters.json) is: it takes the file first
  const next = () => find() || queueHold({ task, part, load, now });
  let b = next();
  let ended = false;
  // the hold it waited on last pass is gone: its holder is no longer live, or the hold expired
  if (part.holdOn && !(cross(b) && sameHold(part.holdOn, b))) { holdEnded({ task, part, o: part.holdOn, b, now, load, thread }); part.holdOn = null; ended = true; save(); }
  if (!cross(b)) { if (part.holdSince) { part.holdSince = null; save(); } return settled(task, part, b); }
  if (!part.holdSince) { part.holdSince = iso; save(); }
  noteWaiter(task, part);   // it waits for its files from holdSince, in the queue of each
  const since = Date.parse(part.holdSince) || now;
  if (!sameHold(part.holdOn, b)) {
    // the first hold of a wait starts at holdSince (a part held before v2 keeps its minutes); a later one starts now
    const first = !part.holdOn && !ended && !releasesOf(part).length;
    part.holdOn = holdOf(b, first ? part.holdSince : iso);
    save();
  } else if (!!part.holdOn.waiter !== !!b.h.waiter) { part.holdOn = holdOf(b, part.holdOn.since); save(); }   // the waiter it waited behind runs and holds the file now: the same hold and clock
  const on = Date.parse(part.holdOn.since) || now;
  // 5 minutes into the hold in its way while a seat idles (a hold younger than
  // holds.expiryMin; an older one is released by liveness above), one step frees every untouched hold of the part
  if (now - on >= RELEASE_AFTER_MS && idleNow().length) {
    part.holdOn = null;
    b = releaseStep({ task, part, b, now, on, iso, idleNow, thread, touched, find, next, load });
    if (!cross(b)) { part.holdSince = null; save(); return settled(task, part, b); }
    part.holdOn = holdOf(b, iso);
    save();
  }
  holdStall({ task, part, b, now, since, idleNow, load });
  return settled(task, part, b);
}
// One release step: every claim of another task in the part's way, found one by one through
// find, is released for it (an entry in part.holdRelease.files) unless the holder's current changes
// touch the part's claims under it, which keep their holds; one hold-released event (warn) and one thread line list
// them, naming the waiter each file goes to. A hold naming an earlier waiter (h.waiter) goes alone: that waiter did not
// start in 5 minutes while seats idled. Returns the hold in the way after the step, or null.
function releaseStep({ task, part, b, now, on, iso, idleNow, thread, touched, find, next, load }) {
  const freed = [], kept = [];
  if (b.h.waiter) freed.push({ x: b, e: addRelease(part, b, iso) });
  else {
    const touch = touched || defaultTouched({ task, part, load });
    PROBE = { part, keys: new Set() };
    try {
      for (let x = b, i = 0; x && x.h.id !== task.id && i < 500; x = find(), i++) {
        const holder = { task: x.h.id, part: x.h.n, seat: x.h.seat || null, claim: x.h.f };
        if (claimsUnder(task, part, x).some((f) => { try { return !!touch(holder, f); } catch { return false; } })) { kept.push(x); PROBE.keys.add(holdId(x.h.id, x.h.n, x.h.f)); }
        else freed.push({ x, e: addRelease(part, x, iso) });
      }
    } finally { PROBE = null; }
  }
  const after = next();
  if (!freed.length) return after;   // every hold in its way is touched: they keep their holds, and its clock starts again
  const ctx = { task, part, load, now, iso };
  const waited = Math.round((now - on) / 60000), idleN = idleNow().length;
  // the line starts as a v1 release does ("HQ released the hold of HQ <x> part <k> (<seat>) on file <f> for part <n>:
  // it waited <m> min")
  const first = freed[0].x, head = `Partwise released the hold of task ${first.h.id} part ${first.h.n} (${first.h.seat || 'no seat'}) on file ${first.f} for part ${part.n}: it waited ${waited} min`;
  let text;
  if (b.h.waiter) {
    text = `${head} while ${idleN} seat(s) sat idle behind task ${first.h.id} part ${first.h.n}, first in line for that file since ${sinceText(first.h.waiter.since)}, which did not start; ${goesTo(ctx, [first.f], after, true).text}; ${tailOf(task, part, after)}`;
  } else {
    const groups = [];
    for (const { x } of freed.slice(1)) {
      let g = groups.find((y) => y.id === x.h.id && y.n === x.h.n);
      if (!g) groups.push((g = { id: x.h.id, n: x.h.n, seat: x.h.seat || null, files: [] }));
      g.files.push(x.f);
    }
    const more = freed.length < 2 ? '' : `; in the same step it released ${freed.length - 1} more ${freed.length > 2 ? 'holds' : 'hold'}: ${groups.map((g) => `task ${g.id} part ${g.n} (${g.seat || 'no seat'}) on ${filesWord(g.files)}`).join(' and ')}`;
    const keptText = !kept.length ? '' : `; ${kept.length > 1 ? `files ${kept.map((x) => x.f).join(', ')} keep their holds` : `file ${kept[0].f} keeps its hold`}: ${new Set(kept.map((x) => `${x.h.id}/${x.h.n}`)).size === 1 ? `the changes of task ${kept[0].h.id} part ${kept[0].h.n} touch ${kept.length > 1 ? 'them' : 'it'}` : 'their holders\' changes touch them'}`;
    text = `${head} while ${idleN} seat(s) sat idle${more}; ${goesTo(ctx, freed.map(({ x }) => x.f), after, true).text}${keptText}; ${tailOf(task, part, after)}`;
  }
  emitEvent({ type: 'hold-released', level: 'warn', seat: part.owner || null, task: task.id, part: part.n, text });
  try { thread(text); } catch {}
  return after;
}
// The hold x ({f, h}) released for the part: one entry in part.holdRelease.files ({task, part, seat, file, claim, at});
// the top level is the latest release, as v1 readers expect.
function addRelease(part, { f, h }, at) {
  const entry = { task: h.id, part: h.n, seat: h.seat || null, file: f, claim: h.f, at };
  const files = releasesOf(part).filter((e) => e && !(e.task === h.id && e.part === h.n && claimKey(e.claim ?? e.file) === claimKey(h.f)));
  part.holdRelease = { ...entry, files: [...files, entry] };
  return entry;
}
// The part's claims a release of hold x frees (every one under the holder's claim, a folder claim included), else [x.f].
function claimsUnder(task, part, x) {
  if (!x.h.key) return [x.f];
  const under = holdingClaims(task, part).filter((c) => keysOverlap(c.key, x.h.key)).map((c) => c.f);
  return under.length ? under : [x.f];
}
const filesWord = (files) => `${files.length > 1 ? 'files' : 'file'} ${files.join(', ')}`;
const sinceText = (iso) => { const t = Date.parse(iso || ''); return t > 0 ? `${new Date(t).toISOString().slice(0, 16)}Z` : 'now'; };
// How a line ends: what the part does after this pass (b: the hold in its way now, or null).
function tailOf(task, part, b) {
  if (!b) return `part ${part.n} may start now`;
  if (b.h.id === task.id) return `part ${part.n} still waits on file ${b.f} (part ${b.h.n} of its own task)`;
  if (b.h.waiter) return `part ${part.n} waits behind task ${b.h.id} part ${b.h.n} for file ${b.f}`;
  return `part ${part.n} still waits on file ${b.f} (task ${b.h.id} part ${b.h.n})`;
}
// Who gets the freed files (the part's claims) after this pass: { text: "file f goes to HQ <task> part <n>, waiting
// since <time>" (or "files a, b go to ..."; "they go to ..." when all of them go to this part), other: true when an
// earlier waiter gets one }. This part, when nothing is in its way or the files were released for it (own: the idle
// release); the earlier waiter it waits behind on that file, or the earliest one ready to start ahead of it; else, while
// the part still waits on another file, "the earliest waiter ready to start".
function goesTo({ task, part, load, now, iso }, files, b, own = false) {
  const cwd = cwdOf(task, part);
  const me = ownEntry(readWaiters(), task.id, part.n);
  const self = { task: task.id, part: part.n, since: me?.since || part.holdSince || iso };
  const groups = [];
  for (const f of files) {
    const key = waitKey(cwd, f);
    let r = null;
    if (!b) r = self;
    else if (b.h.waiter && keysOverlap(waitKey(cwd, b.f), key)) r = { task: b.h.id, part: b.h.n, since: b.h.waiter.since };
    else { const q = queueHead({ task, part, key, load, now, me }); r = q ? { task: q.e.task, part: q.e.part, since: q.e.since } : own ? self : null; }
    const k = r ? `${r.task}/${r.part}` : '';
    let g = groups.find((y) => y.k === k);
    if (!g) groups.push((g = { k, r, files: [] }));
    g.files.push(f);
  }
  const text = groups.map((g) => {
    const what = groups.length === 1 && files.length > 1 ? 'they go' : g.files.length > 1 ? `files ${g.files.join(', ')} go` : `file ${g.files[0]} goes`;
    return g.r ? `${what} to task ${g.r.task} part ${g.r.part}, waiting since ${sinceText(g.r.since)}` : `${what} to the earliest waiter ready to start`;
  }).join('; ');
  return { text, other: groups.some((g) => g.r && g.k !== `${task.id}/${part.n}`) };
}
// The hold o ended without HQ releasing it: one hold-released line naming why or, past holds.expiryMin, one
// hold-expired event and a thread line in both tasks; each names the waiter that gets the file.
// A holder still live that is no longer in the way (its claims changed, or a release by hand, which logs
// itself) gets no event; when the file goes to an earlier waiter, the part's thread says so. A hold naming an earlier
// waiter that ended (it started, or is no longer ready) gets no line.
function holdEnded({ task, part, o, b, now, load, thread }) {
  if (o.waiter) return;
  if (releasesOf(part).some((e) => e && e.task === o.task && e.part === o.part && claimKey(e.claim ?? e.file) === claimKey(o.claim))) return;
  let hp = null;
  try { hp = load(o.task, o.part); } catch {}
  const lv = liveness(hp, { task: o.task, now });
  const who = `Task ${o.task} part ${o.part} (${o.seat || 'no seat'})`;
  const gets = goesTo({ task, part, load, now, iso: new Date(now).toISOString() }, [o.file], b);
  if (lv.live) {
    if (gets.other) try { thread(`The hold of ${who} on file ${o.file} ended (its claim changed or was released by hand); ${gets.text}; ${tailOf(task, part, b)}`); } catch {}
    return;
  }
  if (lv.expired) {
    const text = `Partwise expired the hold of ${who} on file ${o.file} for task ${task.id} part ${part.n}: ${lv.why}; ${gets.text}; ${tailOf(task, part, b)}, and the holder's later commit still lands through the queue`;
    emitEvent({ type: 'hold-expired', level: 'warn', seat: part.owner || null, task: task.id, part: part.n, text });
    try { thread(text); } catch {}
    taskLine(o.task, o.part, text);
    return;
  }
  const text = `Partwise released the hold of ${who} on file ${o.file} for part ${part.n}: its holder is not live (${lv.why}); ${gets.text}; ${tailOf(task, part, b)}`;
  emitEvent({ type: 'hold-released', level: 'info', seat: part.owner || null, task: task.id, part: part.n, text });
  try { thread(text); } catch {}
}

// ---------- the longest-waiter order ----------
// runtime/hold-waiters.json {version, files: {"<key>": [{task, part, file, since, ready, by}]}}: per claim key (the claim
// resolved against the part's cwd, lower case, as dispatch.mjs fileKey makes it) the parts that wait for it because
// another task's part held it, oldest first. since: the part's holdSince when it began to wait, kept while it stays
// queued or waiting (a part whose holds went and that now waits for a seat keeps its place); ready: its last pass found
// nothing in its way; by: the other task's claim in its way then ({task, part, claim}), or null. Written when a part
// begins to wait and when its ready or by changes; a part's entries go once it is no longer queued or waiting or its
// task ended (sweepStalls, every tick). Only the dispatcher writes it (checkHoldV2, sweepStalls).
const WAITERS = { stamp: null, value: null };
export const waitersFile = () => path.join(ENV, 'runtime', 'hold-waiters.json');
const stampOf = (f) => { try { const st = fs.statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return ''; } };
// Missing or unreadable: no waiters. Read-only for callers (updateWaiters copies it).
export function readWaiters() {
  const f = waitersFile(), stamp = stampOf(f);
  if (WAITERS.value && stamp === WAITERS.stamp) return WAITERS.value;
  let v = { version: 0, files: {} };
  if (stamp) {
    try {
      const o = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (o && typeof o === 'object' && o.files && typeof o.files === 'object' && !Array.isArray(o.files)) v = { ...o, version: Number(o.version) || 0 };
    } catch {}
  }
  WAITERS.stamp = stamp;
  WAITERS.value = v;
  return v;
}
// fn(files) changes a copy and returns true when it did: version bumped, written as stalls.json is (writeAtomic).
function updateWaiters(fn) {
  const cur = readWaiters();
  const files = JSON.parse(JSON.stringify(cur.files || {}));
  if (!fn(files)) return false;
  for (const k of Object.keys(files)) if (!Array.isArray(files[k]) || !files[k].length) delete files[k];
  const next = { version: (Number(cur.version) || 0) + 1, files };
  const f = waitersFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  writeAtomic(f, JSON.stringify(next, null, 2));
  WAITERS.stamp = stampOf(f);
  WAITERS.value = next;
  return true;
}
const cwdOf = (task, part) => part?.cwd || task?.cwd || '.';
const waitKey = (cwd, f) => path.resolve(cwd || '.', trimClaim(f) || '.').toLowerCase();
const keysOverlap = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
const byQueue = (a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0) || String(a.task).localeCompare(String(b.task)) || (a.part || 0) - (b.part || 0);
const ownOf = (id, n) => (e) => e && e.task === id && e.part === n;
// The claims of the part that hold across tasks (as dispatch.mjs claimHolds counts them), with their keys.
function holdingClaims(task, part) {
  const cwd = cwdOf(task, part);
  return liveClaims(part?.files).filter((f) => !(part.nonHolding || []).includes(f) && !claimReason(cwd, f)).map((f) => ({ f, key: waitKey(cwd, f) }));
}
// The part's place in the queues: its earliest entry ({task, part, since}), or null when it never waited.
function ownEntry(w, id, n) {
  const own = Object.values(w.files).flat().filter(ownOf(id, n)).sort(byQueue);
  return own.length ? { task: id, part: n, since: own[0].since } : null;
}
// The part is held by another task (a claim or an earlier waiter): every claim of it that holds is in that claim's queue,
// all since the part began to wait (its earliest entry, else holdSince); entries of claims it dropped go.
function noteWaiter(task, part) {
  const mine = holdingClaims(task, part);
  const own = ownOf(task.id, part.n);
  const w = readWaiters();
  const keys = new Set(mine.map((m) => m.key));
  const missing = mine.filter((m) => !(w.files[m.key] || []).some(own));
  const stale = Object.entries(w.files).some(([k, list]) => !keys.has(k) && list.some(own));
  if (!missing.length && !stale) return;
  const since = ownEntry(w, task.id, part.n)?.since || part.holdSince;
  try {
    updateWaiters((files) => {
      for (const k of Object.keys(files)) if (!keys.has(k)) files[k] = files[k].filter((e) => !own(e));
      for (const { f, key } of missing) files[key] = [...(files[key] || []), { task: task.id, part: part.n, file: f, since, ready: false, by: null }].sort(byQueue);
      return true;
    });
  } catch (e) { console.error('Partwise holds: writing runtime/hold-waiters.json failed:', e.message); }
}
// The end of a pass: a part in the queues records whether it was ready to start (nothing in its way) and the other
// task's claim in its way. Returns b.
function settled(task, part, b) {
  const w = readWaiters();
  if (!Object.keys(w.files).length) return b;
  const own = ownOf(task.id, part.n);
  const ready = !b;
  const by = b && b.h.id !== task.id && !b.h.waiter ? { task: b.h.id, part: b.h.n, claim: b.h.f } : null;
  const same = (e) => e.ready === ready && JSON.stringify(e.by ?? null) === JSON.stringify(by);
  const mine = Object.values(w.files).flat().filter(own);
  if (!mine.length || mine.every(same)) return b;
  try { updateWaiters((files) => { for (const list of Object.values(files)) for (const e of list) if (own(e)) { e.ready = ready; e.by = by; } return true; }); }
  catch (e) { console.error('Partwise holds: writing runtime/hold-waiters.json failed:', e.message); }
  return b;
}
// Whether waiter entry e can take its file now: its part is queued or waiting and still claims it, and its last pass found
// nothing in its way, or the claim in its way then is gone (its holder ended, is not live, or dropped the claim; its own
// pass later in this tick says what else may hold it). Its part, or null.
function waiterReady(e, load, now) {
  let wp = null;
  try { wp = load(e.task, e.part); } catch {}
  if (!wp || !WAITING.has(wp.status) || !liveClaims(wp.files).some((f) => claimKey(f) === claimKey(e.file))) return null;
  if (e.ready) return wp;
  if (!e.by) return null;
  let hp = null;
  try { hp = load(e.by.task, e.by.part); } catch {}
  const gone = !hp || !liveness(hp, { task: e.by.task, now }).live || !liveClaims(hp.files).some((f) => claimKey(f) === claimKey(e.by.claim));
  return gone ? wp : null;
}
// The earliest waiter of another task on claim key (or one inside it, or a folder around it) that is ahead of this part
// (me: its own place; null: it never waited, so behind every waiter) and ready to start: { e, wp, k }, or null. A waiter
// the part's own 5-minute release let it go ahead of (part.holdRelease) is not ahead.
function queueHead({ task, part, key, load, now, me }) {
  let best = null;
  for (const [k, list] of Object.entries(readWaiters().files)) {
    if (!keysOverlap(k, key)) continue;
    for (const e of list) {
      if (!e || e.task === task.id || (me && byQueue(e, me) >= 0) || (best && byQueue(e, best.e) >= 0)) continue;
      if (released(part, { id: e.task, n: e.part, f: e.file })) continue;
      const wp = waiterReady(e, load, now);
      if (wp) best = { e, wp, k };
    }
  }
  return best;
}
// A hold naming the earlier waiter on the first claim of the part where one is ready to start: { f, h: {id, n, seat, f:
// the waiter's claim, key, waiter: {since}} } (dispatch.mjs then waits: "file <f> is held by HQ <id> part <n>"), or null.
// A part that ran and never waited held its claims before any waiter came (a re-queued holder): not behind them, so
// the tick order decides (one that can start again at once takes its claims back).
function queueHold({ task, part, load, now }) {
  const w = readWaiters();
  if (!Object.keys(w.files).length) return null;
  const me = ownEntry(w, task.id, part.n);
  if (!me && (part.attempts || []).some((a) => a?.kind === 'work')) return null;
  for (const { f, key } of holdingClaims(task, part)) {
    const q = queueHead({ task, part, key, load, now, me });
    if (q) return { f, h: { id: q.e.task, n: q.e.part, seat: q.wp.owner || null, f: q.e.file, key: q.k, waiter: { since: q.e.since } } };
  }
  return null;
}
// Every tick: entries of parts no longer queued or waiting (started, ended, cancelled, gone) or of an ended task go.
const TASK_ENDED = new Set(['done', 'failed', 'cancelled']);
const taskEnded = (id) => { try { return TASK_ENDED.has(JSON.parse(fs.readFileSync(path.join(tasksDir(), String(id), 'task.json'), 'utf8'))?.status); } catch { return false; } };
function sweepWaiters(loadPart) {
  const ids = new Map();
  for (const list of Object.values(readWaiters().files)) for (const e of list) if (e) ids.set(`${e.task}/${e.part}`, e);
  if (!ids.size) return;
  const gone = new Set([...ids].filter(([, e]) => { let p = null; try { p = loadPart(e.task, e.part); } catch {} return !WAITING.has(p?.status) || taskEnded(e.task); }).map(([k]) => k));
  if (gone.size) updateWaiters((files) => { for (const k of Object.keys(files)) files[k] = files[k].filter((e) => !gone.has(`${e?.task}/${e?.part}`)); return true; });
}

// ---------- the holder's current changes (touched) ----------
const normRel = (f) => String(f ?? '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
const insideRel = (root, a) => { const r = path.relative(root, a); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : null; };
function gitList(cwd, args) {
  try { return execFileSync('git', ['-c', `safe.directory=${cwd.replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).split('\0').filter(Boolean); }
  catch { return []; }
}
// The changes of holder part hp now: { rel: repo-relative paths (lower case, forward slashes), abs: absolute paths (lower
// case; a worktree path also as the same path in its repo's main checkout) }. From its filesChanged (dispatch.mjs: the
// files its runs' tool calls wrote, and their end-of-run git reads), and in its worktree `git diff --name-only
// <base>...HEAD` (its commits past its base) and `git status --porcelain` (uncommitted and new files). Empty when unknown.
export function holderChanges(hp) {
  const rel = new Set(), abs = new Set();
  if (!hp) return { rel, abs };
  const wt = hp.worktree ? path.resolve(hp.worktree) : null;
  const repo = hp.repoRoot ? path.resolve(hp.repoRoot) : null;
  const root = wt || (hp.workdir ? path.resolve(hp.workdir) : null) || (hp.cwd ? path.resolve(hp.cwd) : null);
  const add = (f) => {
    const s = String(f ?? '').trim();
    if (!s) return;
    if (path.isAbsolute(s)) {
      const a = path.resolve(s);
      abs.add(a.toLowerCase());
      const r = root && insideRel(root, a);
      if (r) rel.add(normRel(r));
      const w = wt && repo && insideRel(wt, a);
      if (w) abs.add(path.resolve(repo, w).toLowerCase());
    } else {
      rel.add(normRel(s));
      if (wt && repo) abs.add(path.resolve(repo, s).toLowerCase());
    }
  };
  for (const f of Array.isArray(hp.filesChanged) ? hp.filesChanged : []) add(f);
  if (wt) {
    if (hp.base) for (const f of gitList(wt, ['diff', '--name-only', '-z', `${hp.base}...HEAD`])) add(f);
    const st = gitList(wt, ['status', '--porcelain', '-z', '--untracked-files=all']);
    for (let i = 0; i < st.length; i++) {
      if (st[i].length > 3) add(st[i].slice(3));
      if (/^[RC]/.test(st[i])) add(st[++i]);   // a rename or a copy: its source path follows
    }
  }
  return { rel, abs };
}
// Whether changes (holderChanges) touch claim file of a part whose cwd is cwd: a changed path that is the file, inside it
// (a folder claim) or a folder around it, compared repo-relative (the claim as written) and absolute (the claim resolved
// against cwd). false when nothing is known.
export function changesTouch(changes, file, cwd = null) {
  if (!changes || (!changes.rel.size && !changes.abs.size)) return false;
  const near = (a, b, sep) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
  const region = normRel(trimClaim(file));
  if (region && region !== '.' && [...changes.rel].some((f) => near(f, region, '/'))) return true;
  if (cwd) { const k = waitKey(cwd, file); if ([...changes.abs].some((f) => near(f, k, path.sep))) return true; }
  return false;
}
// checkHoldV2's default touched(holder, file): the holder's status.json through load, its changes read once per step.
function defaultTouched({ task, part, load }) {
  const memo = new Map();
  return (holder, file) => {
    const k = `${holder.task}/${holder.part}`;
    if (!memo.has(k)) { let hp = null; try { hp = load(holder.task, holder.part); } catch {} memo.set(k, holderChanges(hp)); }
    return changesTouch(memo.get(k), file, cwdOf(task, part));
  };
}
// One hq line in another task's thread (the holder's), as dispatch.mjs hqLine writes it.
function taskLine(id, n, text) {
  const f = path.join(tasksDir(), String(id), 'task.json');
  try {
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!t || !Array.isArray(t.messages)) return;
    t.messages.push({ from: 'hq', part: n, text: oneLine(text).slice(0, 400), time: new Date().toISOString() });
    t.updated = new Date().toISOString();
    writeAtomic(f, JSON.stringify(t, null, 2));
  } catch (e) { console.error('Partwise holds: writing a thread line failed:', e.message); }
}

// ---------- persona waits ----------
// A part that has waited for a seat (seatWaitSince) longer than moveAfterMs plus 3 minutes while a seat
// is idle: stall item persona-wait:<task>/<part>. seat: the seat it waits for, if one; why: its waiting reason.
// Only a wait a free seat can end is a seat wait (FITTING below): a reason whose
// words name another kind (kindOf, the kind noSeat records for it) writes no item, so sweepStalls never drops one
// that the next pass would open again.
export function checkSeatWait({ task, part, now, moveAfterMs, idle, seat = null, why = '', lane = null }) {
  if (lane) return;   // a wait the scheduler lanes chose is no stall (its card says the lane and the split)
  if (!FITTING.has(kindOf(why))) return;
  const since = Date.parse(part.seatWaitSince || '');
  if (!(since > 0) || now - since <= moveAfterMs + STALL_AFTER_MS) return;
  const key = `persona-wait:${task.id}/${part.n}`;
  if (readStalls().items[key]) return;
  const free = idle();
  if (!free.length) return;
  addStall(key, {
    kind: 'persona-wait', task: task.id, part: part.n, seat: seat || null, since: part.seatWaitSince, rule: null,
    text: `Task ${task.id} part ${part.n} has waited ${Math.round((now - since) / 60000)} min for a seat while ${free.join(', ')} ${free.length > 1 ? 'are' : 'is'} idle: ${oneLine(why).slice(0, 300)}`,
  });
}

// ---------- runtime/stalls.json (contract S) ----------
const MY_KINDS = new Set(['hold', 'persona-wait']);
const WAITING = new Set(['queued', 'waiting']);
const FITTING = new Set(['seat', 'slot', 'reset']);   // sched/selfcheck.mjs FITTING: the wait kinds a free seat can end
const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const stallsFile = () => path.join(ENV, 'runtime', 'stalls.json');
// Missing or unreadable: no items.
export function readStalls() {
  try {
    const o = JSON.parse(fs.readFileSync(stallsFile(), 'utf8'));
    if (o && typeof o === 'object' && o.items && typeof o.items === 'object' && !Array.isArray(o.items)) return { ...o, version: Number(o.version) || 0 };
  } catch {}
  return { version: 0, items: {} };
}
// One synchronous cycle: read; fn(items) changes them and returns true when it did; bump version; write
// <file>.<pid>.tmp; rename it over the file (retried on EPERM, EBUSY, EACCES up to 40 times, 5 ms apart).
function updateStalls(fn) {
  const s = readStalls();
  if (!fn(s.items)) return false;
  s.version = (Number(s.version) || 0) + 1;
  const f = stallsFile(), tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ ...s, version: s.version, items: s.items }, null, 2));
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, f); return true; }
    catch (e) { if (n >= 40 || !RETRY.has(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
// <file>.<pid>.tmp, renamed over the file (retried as in updateStalls).
function writeAtomic(f, text) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, f); return; }
    catch (e) { if (n >= 40 || !RETRY.has(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
// Adds the item when it is not there yet, with one stall-open event (level high). True when added.
export function addStall(key, item) {
  try {
    if (!updateStalls((items) => { if (items[key]) return false; items[key] = item; return true; })) return false;
    emitEvent({ type: 'stall-open', level: 'high', seat: item.seat, task: item.task, part: item.part, text: item.text });
    return true;
  } catch (e) { console.error('Partwise holds: writing runtime/stalls.json failed:', e.message); return false; }
}
// Adds the item (one stall-open event, as addStall), or rewrites the open one in place with no second event when
// its seat, its withinEstimate mark or its text apart from the minute counts changed. True when written.
const shapeOf = (it) => JSON.stringify([it?.seat ?? null, !!it?.withinEstimate, String(it?.text ?? '').replace(/\d+ min\b/g, 'N min')]);
export function putStall(key, item) {
  let added = false;
  try {
    const wrote = updateStalls((items) => {
      const cur = items[key];
      if (cur && shapeOf(cur) === shapeOf(item)) return false;
      added = !cur;
      items[key] = item;
      return true;
    });
    if (added) emitEvent({ type: 'stall-open', level: 'high', seat: item.seat, task: item.task, part: item.part, text: item.text });
    return wrote;
  } catch (e) { console.error('Partwise holds: writing runtime/stalls.json failed:', e.message); return false; }
}
// The part started, ended or was cancelled: its hold and persona-wait items go.
export function dropStalls(taskId, n) {
  const keys = [`hold:${taskId}/${n}`, `persona-wait:${taskId}/${n}`];
  try { if (keys.some((k) => readStalls().items[k])) updateStalls((items) => { let ch = false; for (const k of keys) if (items[k]) { delete items[k]; ch = true; } return ch; }); }
  catch (e) { console.error('Partwise holds: writing runtime/stalls.json failed:', e.message); }
}
// Whether stall item it is over, its part p (on disk, or null) read as sweepStalls says below.
function stallEnded(it, p) {
  if (!WAITING.has(p?.status)) return true;
  const kind = p.wait?.kind;
  return it.kind === 'persona-wait' && typeof kind === 'string' && !!kind && !FITTING.has(kind);
}
// Every tick: items of this module's kinds whose part is no longer queued or waiting (it started, ended,
// was cancelled, or is gone) are deleted, and so are such parts' entries in runtime/hold-waiters.json.
// A persona-wait item also goes while its part's wait kind is set and is not one a
// free seat can end (FITTING), as when a part that waited for a seat now waits for a dependency or a fix; a hold item
// keeps the status rule, and the part's seatWaitSince stays as it is.
// loadPart(taskId, n): the part on disk or null.
export function sweepStalls(loadPart) {
  try {
    const { items } = readStalls();
    const gone = Object.entries(items).filter(([, it]) => MY_KINDS.has(it?.kind) && stallEnded(it, loadPart(it.task, it.part))).map(([k]) => k);
    if (gone.length) updateStalls((cur) => { let ch = false; for (const k of gone) if (cur[k] && MY_KINDS.has(cur[k].kind)) { delete cur[k]; ch = true; } return ch; });
  } catch (e) { console.error('Partwise holds: sweeping runtime/stalls.json failed:', e.message); }
  try { sweepWaiters(loadPart); } catch (e) { console.error('Partwise holds: sweeping runtime/hold-waiters.json failed:', e.message); }
}
// For tests: forget the cached folder counts and claim answers.
export const _clearCounts = () => { COUNTS.clear(); REASONS.clear(); };
