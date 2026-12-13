// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Needs you: what only the user can answer, and nothing else. This file holds the item model (the contract below), the
// dispatcher's waiting parts in memory, the land waits, the hygiene that drops an item once it is answered, and `by`.
// The route is tools/lib/api/needs-you.mjs; the words tools/lib/needs-you-plain.mjs; who answered and the two answer
// writers tools/lib/needs-you-answered.mjs; the kinds tools/lib/needs-you-lane.mjs.
//
// ---------- the item model: the contract for land.mjs, notify, the Inbox and the core tests ----------
// Three kinds, in this order: 'question', 'guard-hold', 'land-approval' (KINDS). Nothing else is ever an item.
// Every item:
//   id        unique per opening: '<task>/<n>' for a question, 'hold:<task>/<n>', 'land:<task>/<n>@<first 12 of commit>'
//   kind      one of KINDS
//   task      the task id ('20260101-0900-a1b2'); part: the part number
//   title     the part's title in plain words (the work); line: the one plain line the Inbox shows (the ask)
//   since     ISO time the item opened (the question asked, the pause, the land wait), or null; at is the same
//   and for the Inbox: seat, project, actions, source 'dispatch', by and origin (who made the task),
//   details { taskId, partId, links, stuck: false, ...the kind's own }
// question       a part waiting on the user after its run asked with a NEEDS YOU: line.
//   source       parts/<n>/status.json with status 'needs_input' and needsInput { question, asked, options?, blocked?,
//                source? }, of an open task (the dispatcher's waiting memory, else the sources-cache disk index)
//   own fields   question (as asked, one line), options, blocked
//   answer       text, through the dispatcher's POST /api/tasks/<task>/reply { part, text, decision: 'answer' } (approve
//                and deny where the question takes them); it leaves once the reply is recorded
// guard-hold     a run the guard paused.
//   source       status 'paused' with part.paused { since, rule, reason } (dispatch.mjs markPaused), of an open task
//   own fields   rule, reason
//   answer       POST /api/v2/needs-you/ack { id, decision: 'resume' | 'stop' }. resume puts the part back in the queue
//                as dispatch.mjs requeuePart does; stop cancels the part. Both keep the pause in part.pauses with
//                requeued or stopped, and by
// land-approval  a part with a critic PASS at an exact commit, waiting for the user's yes before it lands (land.mjs;
//                auto-land is opt-in, so without it every PASS waits here).
//   source       part.land on parts/<n>/status.json, which land.mjs writes:
//                  { state: 'waiting', commit: '<full sha>', verdict: 'PASS', since: '<iso>', branch?, target? }
//                only state 'waiting' with a full 40 (or 64) hex commit and verdict PASS is a wait (landWaitOf). A
//                cancelled task or part has none; a finished task keeps its wait (landing comes after the work). The
//                newest LAND_SCAN_TASKS task folders are read
//   own fields   commit (the full sha), verdict, branch, target
//   answer       POST /api/v2/needs-you/ack { id, decision: 'yes' | 'no', commit: '<the full commit the card showed>',
//                text? }, recorded in runtime/land-approvals.json, one record per part (the newest answer wins):
//                  approvals['<task>/<n>'] = { task, part, answer: 'yes' | 'no', commit, verdict, by, origin, text, at }
//                refused (409) when the part's land.commit moved since or that commit was answered already. land.mjs
//                reads it with landApprovalOf(task, n, { commit }) and lands only on answer 'yes' for the commit it lands
// The user only: yes and resume need by absent or the user's. Over HTTP the request also needs an Origin header (hq.mjs
// refuses any other origin than this server's; a browser sends one, and so can any script, so it proves no page) and
// must not come from a process inside a recorded run tree (tools/lib/peer-proof.mjs, the peer-process proof; Windows
// only, as run trees are). Any other by, a request without an Origin or one from inside a run is 403 and nothing
// changes. no and stop take any by, recorded.
// Every item of a build passes through addItem in tools/lib/api/needs-you.mjs, the one door (notify adds its emit there,
// for a new item only).
//
// ---------- this file ----------
//   KINDS, LANES                          the kinds and their lists in the answer (tools/lib/needs-you-lane.mjs)
//   questionId, holdId, landId, refOf(item or id)   the ids above, and { kind, task, part, commit12 } back from one
//   landWaitOf(part)                      the part's land wait (above) or null
//   landWaitsNow({ root })                [{ task, part }] of every land wait (part: n, title, status, owner,
//                                         sessionSeat, land). The first call reads each part file of the newest
//                                         LAND_SCAN_TASKS task folders once. After that it serves that scan while
//                                         nothing changed; every RESEED_MS, or at once after notePart saw a part's land
//                                         record change, it walks the folders again by stat and reads only a file whose
//                                         stat moved. landScanStats() counts it for the tests
//   landApprovalOf(task, n, { commit })   the user's answer on a land wait (tools/lib/needs-you-answered.mjs)
//   dropReason(item, { tasksRoot })       why an item is no longer open, read from its files now, or null while it is:
//                                         task-<status>, part-<status>, answered, approved, denied (a question's reply;
//                                         a land answer), resumed, stopped (a guard hold), land-<state>, not-waiting,
//                                         commit-moved (a land wait)
//   hygiene(rows, { now, readUntil, tasksRoot })   rows [{ item, src }] or items -> { kept, dropped: [{ ...item, reason }] };
//                                         a row of any other kind is no Needs you item and is kept as it came
//   readDigestCursor()                    null: there is no digest cursor (nothing is marked read by one)
//   TASKS_LISTED, needsYouTasks(tasks)    the newest TASKS_LISTED tasks plus every older one with a question
//   needsYouData({ now, readTasks })      { tasks: { list }, waiting, lands, approvals }: what the list is built from
//   currentNeedsYou({ now })              every open item, with lane 'user'
//   needsYouNow({ now })                  { count, top, notices: 0, forMain: { count: 0, top: [] } }
//   USER_BY, BY_VALUES, normalizeBy(raw)  who acted
//   noteTask, notePart, registerWaiting, waitingSource, waitingNow, waitingVersion, landVersion, resetWaiting
//                                         the dispatcher's waiting parts in memory (below)
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';
import { ACTORS, actorText } from './actor.mjs';
import { diskIndex, slimTask, slimPart, waitingOf, WAITING_STATES } from './sources-cache.mjs';
import { KINDS, LANES } from './needs-you-lane.mjs';
import { replyAfter, lastPauseOf, landApprovalOf, readLandApprovals } from './needs-you-answered.mjs';
export { WAITING_STATES, KINDS, LANES, landApprovalOf };

export const TASKS_LISTED = 40;       // the data object's task list (the server lists the newest 40 tasks)
export const LAND_SCAN_TASKS = 300;   // the newest task folders read for land waits (as dispatch.mjs pausedParts)
export const TOP_N = 5;               // needsYouNow's top, as the overview's
const CLOSED = new Set(['done', 'cancelled']);
const ENDED = new Set(['done', 'failed', 'cancelled']);
const REPLY_REASON = { approve: 'approved', deny: 'denied' };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const isoOrNull = (v) => { const t = msOf(v); return t === null ? null : new Date(t).toISOString(); };
const strOrNull = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);
const statKey = (f) => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } };
const TASK_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const COMMIT_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// ids ----------
export const questionId = (task, n) => `${task}/${Number(n)}`;
export const holdId = (task, n) => `hold:${task}/${Number(n)}`;
export const landId = (task, n, commit) => `land:${task}/${Number(n)}@${String(commit || '').toLowerCase().slice(0, 12)}`;
const ID_RES = [
  ['question', /^(\d{8}-\d{4}-[a-z0-9]{4})\/(\d+)$/],
  ['guard-hold', /^hold:(\d{8}-\d{4}-[a-z0-9]{4})\/(\d+)$/],
  ['land-approval', /^land:(\d{8}-\d{4}-[a-z0-9]{4})\/(\d+)@([0-9a-f]{12})$/],
];
// { kind, task, part, commit12 } of an item (its task and part fields first) or an id; null for anything else
export function refOf(x) {
  const id = typeof x === 'string' ? x : String(x?.id ?? '');
  for (const [kind, re] of ID_RES) {
    const m = re.exec(id);
    if (!m || (isObj(x) && x.kind && x.kind !== kind)) continue;
    return { kind, task: m[1], part: Number(m[2]), commit12: m[3] || null };
  }
  return null;
}

// who acted ----------
// normalizeBy(raw) -> { by, origin }: by is the user, main, a seat or hq; origin is the raw name when it differs. No name
// is the user (what the dashboard sends; the user-only rule above decides whether it counts). USER_BY is the user's
// value as tools/lib/actor.mjs and the dispatcher record it.
export const USER_BY = ACTORS.find((a) => actorText(a) === 'the user') || ACTORS[0];
export const BY_VALUES = Object.freeze([USER_BY, 'main', 'seat', 'hq']);
const SEAT_RE = /^(?:slot|worker)-\d+$/;   // a run label: a run slot (slot-1 to slot-K) or a worker number
export function normalizeBy(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const low = s.toLowerCase();
  if (!s) return { by: USER_BY, origin: null };
  if (BY_VALUES.includes(low)) return { by: low, origin: low === s ? null : s };
  const by = low === 'hq' || low.startsWith('hq:') ? 'hq' : SEAT_RE.test(low) ? 'seat' : 'main';
  return { by, origin: s.slice(0, 60) };
}

// land waits ----------
export function landWaitOf(part) {
  const l = isObj(part) && isObj(part.land) ? part.land : null;
  if (!l || l.state !== 'waiting' || String(l.verdict || '').toUpperCase() !== 'PASS') return null;
  const commit = String(l.commit || '').toLowerCase();
  if (!COMMIT_RE.test(commit)) return null;
  return { state: 'waiting', commit, verdict: 'PASS', since: isoOrNull(l.since), branch: strOrNull(l.branch), target: strOrNull(l.target) };
}
const LAND = { version: 0, seen: new Map() };   // seen: '<task>/<n>' -> its land record as notePart last saw it
const LANDS = { root: null, version: -1, at: -Infinity, rows: [], parts: new Map(), tasks: new Map() };
const LAND_ZERO = () => ({ scans: 0, dirLists: 0, stats: 0, partReads: 0, taskReads: 0 });
let LAND_STATS = LAND_ZERO();
const landPartOf = (p, n) => { const land = landWaitOf(p); return land ? { n, title: p.title ?? null, status: p.status ?? null, owner: p.owner ?? null, sessionSeat: p.sessionSeat ?? null, land } : null; };
// a cold scan is one read per part file (a read costs far more than a stat); after it, a file is read again only when
// its stat moved
const landStat = (f) => { LAND_STATS.stats++; return statKey(f); };
const landRead = (f, kind) => { LAND_STATS[kind]++; return readJson(f); };
function scanLands(root, wall) {
  if (LANDS.root !== root) { LANDS.parts = new Map(); LANDS.tasks = new Map(); }
  LAND_STATS.scans++;
  let ids = [];
  try { LAND_STATS.dirLists++; ids = fs.readdirSync(root).filter((d) => TASK_RE.test(d)).sort().slice(-LAND_SCAN_TASKS); } catch {}
  const rows = [], seenParts = new Set(), seenTasks = new Set();
  for (const id of ids) {
    let ns = [];
    try { LAND_STATS.dirLists++; ns = fs.readdirSync(path.join(root, id, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { continue; }
    for (const n of ns) {
      const f = path.join(root, id, 'parts', String(n), 'status.json');
      seenParts.add(f);
      const k = landStat(f);
      let e = LANDS.parts.get(f);
      if (!e || e.key !== k) { const p = k === '-' ? null : landRead(f, 'partReads'); e = { key: k, part: isObj(p) ? landPartOf(p, n) : null }; LANDS.parts.set(f, e); }
      if (!e.part || e.part.status === 'cancelled') continue;
      const tf = path.join(root, id, 'task.json');
      seenTasks.add(tf);
      const tk = landStat(tf);
      let te = LANDS.tasks.get(tf);
      if (!te || te.key !== tk) { const t = tk === '-' ? null : landRead(tf, 'taskReads'); te = { key: tk, task: isObj(t) ? slimTask({ ...t, id }) : null }; LANDS.tasks.set(tf, te); }
      if (te.task && te.task.status !== 'cancelled') rows.push({ task: te.task, part: e.part });
    }
  }
  for (const f of [...LANDS.parts.keys()]) if (!seenParts.has(f)) LANDS.parts.delete(f);
  for (const f of [...LANDS.tasks.keys()]) if (!seenTasks.has(f)) LANDS.tasks.delete(f);
  Object.assign(LANDS, { root, version: LAND.version, at: wall, rows });
}
// for tests: { scans, dirLists, stats, partReads, taskReads } of the land scan since the last resetWaiting
export const landScanStats = () => ({ ...LAND_STATS });
export function landWaitsNow({ root = PATHS.tasks } = {}) {
  const wall = Date.now();   // wall clock, never a test's fake now
  if (LANDS.root !== root || LANDS.version !== LAND.version || wall - LANDS.at >= RESEED_MS || wall < LANDS.at) scanLands(root, wall);
  return LANDS.rows.map((r) => ({ task: { ...r.task }, part: { ...r.part, land: { ...r.part.land } } }));
}
export const landVersion = () => LAND.version;
function noteLand(key, p) {
  const s = isObj(p.land) ? JSON.stringify(p.land) : null;
  if (s === (LAND.seen.get(key) ?? null)) return;
  if (s === null) LAND.seen.delete(key); else LAND.seen.set(key, s);
  LAND.version++;
}

// hygiene ----------
function filesOf(ref, tasksRoot) {
  const task = readJson(path.join(tasksRoot, ref.task, 'task.json'));
  const part = readJson(path.join(tasksRoot, ref.task, 'parts', String(ref.part), 'status.json'));
  return isObj(task) && isObj(part) ? { task, part } : null;
}
export function dropReason(item, { tasksRoot = PATHS.tasks } = {}) {
  const ref = isObj(item) ? refOf(item) : null;
  if (!ref) return null;
  const st = filesOf(ref, tasksRoot);
  if (!st) return null;   // a task or part that cannot be read keeps its item
  const { task, part } = st;
  if (ref.kind === 'question') {
    if (CLOSED.has(task.status)) return `task-${task.status}`;
    if (CLOSED.has(part.status)) return `part-${part.status}`;
    const ni = part.status === 'needs_input' && isObj(part.needsInput) ? part.needsInput : null;
    const reply = replyAfter(part, msOf(ni?.asked) ?? msOf(item.since));
    if (reply) return REPLY_REASON[reply.decision] || 'answered';
    return ni ? null : 'answered';
  }
  if (ref.kind === 'guard-hold') {
    if (part.status === 'paused' && isObj(part.paused)) return ENDED.has(task.status) ? `task-${task.status}` : null;
    if (lastPauseOf(part)?.stopped || part.status === 'cancelled') return 'stopped';
    if (ENDED.has(task.status)) return `task-${task.status}`;
    return CLOSED.has(part.status) ? `part-${part.status}` : 'resumed';
  }
  if (task.status === 'cancelled') return 'task-cancelled';
  if (part.status === 'cancelled') return 'part-cancelled';
  const wait = landWaitOf(part);
  if (!wait) { const s = isObj(part.land) ? String(part.land.state || '') : ''; return /^[a-z][a-z-]{0,20}$/.test(s) && s !== 'waiting' ? `land-${s}` : 'not-waiting'; }
  if (!wait.commit.startsWith(String(ref.commit12 || '')) || (item.commit && item.commit !== wait.commit)) return 'commit-moved';
  const a = landApprovalOf(ref.task, ref.part, { commit: wait.commit });
  return a ? (a.answer === 'yes' ? 'approved' : 'denied') : null;
}
// rows: [{ item, src }] (or items alone); order is kept. readUntil is taken and not used (no digest cursor).
export function hygiene(rows, { now = Date.now(), readUntil = null, tasksRoot = PATHS.tasks } = {}) {
  void now; void readUntil;
  const kept = [], dropped = [];
  for (const r of rows || []) {
    const item = isObj(r?.item) ? r.item : r;
    const reason = isObj(item) && KINDS.includes(item.kind) ? dropReason(item, { tasksRoot }) : null;
    if (reason) dropped.push({ ...item, reason }); else kept.push(item);
  }
  return { kept, dropped };
}
// honest empty: there is no digest cursor; nothing is ever marked read by one
export const readDigestCursor = () => null;

// the open list for readers without the route ----------
// The tasks a list scans: the newest TASKS_LISTED, then every older task that can still need the user (a part in
// needs_input), so a question on an old task is not lost past the newest 40. tasks: readTasks order, newest first.
export function needsYouTasks(tasks = []) {
  const list = Array.isArray(tasks) ? tasks : [];
  return list.slice(0, TASKS_LISTED).concat(list.slice(TASKS_LISTED).filter((t) => (t?.parts || []).some((p) => p?.raw === 'needs_input')));
}
// readTasks (optional): the task reader; the default is tools/hq.mjs readTasks, loaded late (the server has it loaded)
export async function needsYouData({ now = Date.now(), readTasks = null } = {}) {
  let list = [];
  try { list = typeof readTasks === 'function' ? readTasks() : (await import('../hq.mjs')).readTasks(); } catch { list = []; }
  const waiting = waitingOf({ memory: () => waitingSource({ now }) });
  return { tasks: { list: needsYouTasks(list) }, waiting, lands: landWaitsNow(), approvals: { ...readLandApprovals() } };
}
export async function currentNeedsYou({ now = Date.now() } = {}) {
  const api = await import('./api/needs-you.mjs');
  return (await api.needsYouState({ now, force: true })).items.map((it) => ({ ...it, lane: 'user' }));
}
// the overview's needsYou block shape: forMain stays empty (there is no main's lane) and nothing is a notice
export async function needsYouNow({ now = Date.now() } = {}) {
  const items = await currentNeedsYou({ now });
  return { count: items.length, top: items.slice(0, TOP_N), notices: 0, forMain: { count: 0, top: [] } };
}

// the dispatcher's waiting parts in memory ----------
// dispatch.mjs keeps every part in needs_input or paused here as it saves it (notePart, noteTask) and registers its
// getter (registerWaiting: waitingParts, null while that process does not run the dispatcher). The first read seeds the
// map from the disk index of tools/lib/sources-cache.mjs and again every RESEED_MS, so a file another process wrote
// shows within that time; the dispatcher's own saves show at once. notePart also watches each part's land record
// (landVersion), so a land wait the dispatcher's process saves shows at once too. waitingVersion moves only when the
// waiting set or a task's status changes (the route's cache key).
export const RESEED_MS = 15000;
const MEM = { on: false, seededAt: 0, tasks: new Map(), parts: new Map(), version: 0, getter: null };
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function noteTask(t) {
  if (!MEM.on || !isObj(t) || !TASK_RE.test(String(t.id || ''))) return;
  const s = slimTask(t), prev = MEM.tasks.get(t.id);
  if (prev && sameJson(prev, s)) return;
  MEM.tasks.set(t.id, s);
  if (ENDED.has(s.status)) for (const k of [...MEM.parts.keys()]) if (k.startsWith(`${t.id}/`)) MEM.parts.delete(k);
  if (!prev || prev.status !== s.status) MEM.version++;
}
export function notePart(taskId, p) {
  if (!isObj(p) || !TASK_RE.test(String(taskId || ''))) return;
  const key = `${taskId}/${p.n}`;
  noteLand(key, p);
  if (!MEM.on) return;
  const had = MEM.parts.get(key);
  if (!WAITING_STATES.has(p.status)) { if (had) { MEM.parts.delete(key); MEM.version++; } return; }
  const s = slimPart(p);
  if (had && sameJson(had, s)) return;
  MEM.parts.set(key, s);
  MEM.version++;
}
function seedWaiting(root = PATHS.tasks, now = Date.now()) {
  const idx = diskIndex({ root });   // open tasks and their waiting parts; own copies, the memory changes them
  const tasks = new Map([...idx.tasks].map(([id, t]) => [id, { ...t }])), parts = new Map([...idx.parts].map(([k, p]) => [k, { ...p }]));
  if (!sameJson([...parts.entries()], [...MEM.parts.entries()]) || !sameJson([...tasks.keys()], [...MEM.tasks.keys()])) MEM.version++;
  Object.assign(MEM, { on: true, seededAt: now, tasks, parts });
}
// The dispatcher's getter (dispatch.mjs waitingParts); the route asks waitingSource and never imports dispatch.mjs.
export function registerWaiting(getter) { MEM.getter = typeof getter === 'function' ? getter : null; }
export const waitingSource = (opts) => { try { return MEM.getter ? MEM.getter(opts) : null; } catch { return null; } };
// [{ task, part }] of every waiting part of an open task; seeds or re-seeds from disk first when due.
export function waitingNow({ now = Date.now(), root = PATHS.tasks } = {}) {
  if (!MEM.on || now - MEM.seededAt >= RESEED_MS || now < MEM.seededAt) seedWaiting(root, now);
  const out = [];
  for (const [key, part] of MEM.parts) {
    const task = MEM.tasks.get(key.slice(0, key.indexOf('/')));
    if (task && !ENDED.has(task.status)) out.push({ task, part });
  }
  return out;
}
export const waitingVersion = () => MEM.version;
// Tests: forget the memory and the land scan (a fresh dispatcher process).
export function resetWaiting() {
  Object.assign(MEM, { on: false, seededAt: 0, tasks: new Map(), parts: new Map(), version: MEM.version + 1 });
  LAND.seen.clear();
  LAND.version++;
  Object.assign(LANDS, { root: null, version: -1, at: -Infinity, rows: [], parts: new Map(), tasks: new Map() });
  LAND_STATS = LAND_ZERO();
}
