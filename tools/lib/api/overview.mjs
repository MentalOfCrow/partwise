// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// GET /api/v2/overview and GET /api/v2/health. Read only: a missing or broken file gives the empty shape, never an error,
// except a broken runtime/modes.json, which reads as pause state unknown and treated as paused (readMode).
//
// GET /api/v2/overview -> 200 { needsYou, runs, slots, limit, mode, tasks, health, time } (OVERVIEW_KEYS, in that order)
//   needsYou  { count, top }: the cached Needs you answer (needsYouState in tools/lib/api/needs-you.mjs, the one
//             GET /api/v2/needs-you serves at that moment): its count, and its first TOP_N items as
//             { kind, id, title, since, task, part }. count is null only while that answer cannot be built.
//   runs      the live runs, oldest first: [{ task, part, kind, slot, title, since }]
//   slots     { total, busy, free }: the run-slot pool
//   limit     { held, until, reason, unreadable, reading }: the CLI limit reading as the start gate reads it
//   mode      runtime/modes.json: { active, since, by, paused: { on, since, by } }; a file there that cannot be read:
//             paused { on: true, since: null, by: null, unknown: true, reason } (pause state unknown, treated as paused)
//   tasks     the open tasks among the newest TASKS_LISTED, newest first, with part counts and pct (tasksOf)
//   health    { heartbeatAgeSec, staleCode, commit, diskCommit, ok } from runtime/health.json
//   time      now
// runs, slots and limit come from runsView, the one builder; GET /api/v2/counts (tools/lib/api/counts.mjs) calls it too.
//
// runsView({ now, running, tasks }) -> { runs, slots, limit }
//   runs     from the part files: a part in running whose newest work attempt has not ended is a work run on the slot its
//            owner names; a part in reviewing whose newest critic attempt has not ended is a critic run on the slot its
//            criticSeat names. Only a pool slot id (slot-1 to slot-K) counts as a slot. Each run is { task, part,
//            kind: 'work' | 'critic', slot, title (the part's plain title), since (when that attempt started) }, oldest
//            first, one per slot (two part files that name one slot: the later start wins).
//   slots    { total, busy, free }: total is the pool size (slots.mjs poolSize), busy the distinct slot ids in use, free
//            max(0, total - busy).
//   limit    from the pool's snapshot (its hold and its last limit reading): held true or false, null while the reading
//            cannot be read (unreadable then says why; else ''); until the reset time while held, else null; reason one
//            plain line; reading a slim copy of the last reading, { session, week } with each { pct, resetsAt } or null,
//            or null while no reading was ever kept.
//   running  the dispatcher's busy slot ids (an array, a Set, or a function that gives one). A non-empty set has the last
//            word on which slots are busy: busy is its size (a task-level run such as a planner holds a slot too) and
//            runs keeps only the parts on those slots. Empty or not given (a server that does not dispatch, a test), the
//            part files alone decide.
//   tasks    task rows as readTasksCached gives them; not given, the open tasks of the disk index (openTaskRows).
//
// GET /api/v2/health -> 200 { ...runtime/health.json, heartbeatAgeSec, ok, history, checks, procSweep?, gpu? } (healthView below; ?history=all and ?profile=1 add to it).
//
// Times leave as ISO strings; the dashboard shows them in the viewer's own zone.
// Registered by the v2 glue in tools/hq.mjs (V2_MODULES 'overview'): handle(req, res, body, ctx) returns false for a path
// it does not own. It also hands GET /api/v2/needs-you and POST /api/v2/needs-you/ack to tools/lib/api/needs-you.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, IS_SCRATCH } from '../config.mjs';
import { readHistory, HISTORY_HOURS } from '../health.mjs';
import { TASKS_LISTED } from '../needs-you.mjs';
import { entryOf, readJsonCached, clearCache } from '../overview-cache.mjs';
import { diskIndex, waitsOnMain, REVISE_LIMIT, WAITING_ON_MAIN } from '../sources-cache.mjs';   // the task rows' one rule with GET /api/v2/counts
import { poolSize, snapshot } from '../slots.mjs';
import { loopFieldsOn, loopFields, loopSnapshot } from '../loop-health.mjs';
import { stats as profileStats } from '../req-profile.mjs';
import { gpuView } from '../sysread.mjs';   // the GPU reader's last line (a stopped nvidia-smi starts again at most every 10 min)

export const OVERVIEW_KEYS = Object.freeze(['needsYou', 'runs', 'slots', 'limit', 'mode', 'tasks', 'health', 'time']);
export const TOP_N = 5;                  // Needs you items in the overview
export const HEARTBEAT_OK_SEC = 180;     // health.ok: the server wrote runtime/health.json this recently
// runtime/health-history.jsonl is read by tools/lib/health.mjs, which caches it by mtime and size.
// A run slot id as the pool names them (slots.mjs slotIds): anything else in an owner field is no slot.
export const SLOT_ID_RE = /^slot-\d{1,3}$/;
const FINAL = new Set(['done', 'failed', 'cancelled']);
const MODES = new Set(['day', 'night', 'vacation']);
const HEALTH_KEYS = ['time', 'pid', 'port', 'commit', 'diskCommit', 'workers', 'staleCode'];

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const isoOf = (v) => { const t = msOf(v); return t === null ? null : new Date(t).toISOString(); };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const readObj = (p) => { try { const j = JSON.parse(fs.readFileSync(p, 'utf8')); return isObj(j) ? j : null; } catch { return null; } };

// ---------- shared-contract files ----------
// runtime/modes.json, read by the rule tools/lib/pause.mjs reads it with (fail closed): a missing file means the
// defaults (day, not paused). A file that is there but cannot be read (empty, not JSON, not a JSON object, or any read
// error but a missing file, after the short retry pause.mjs gives a file a writer is renaming) is pause state unknown,
// treated as paused, as pause.mjs treats it: paused { on: true, since: null, by: null, unknown: true, reason:
// PAUSE_UNKNOWN }, with active, since and by the defaults. A file that reads gives the same answer as before, with no
// unknown key.
export const PAUSE_UNKNOWN = 'pause state unknown: runtime/modes.json cannot be read, so Partwise treats it as paused; fix or remove the file';
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
// pause.mjs readObject's rule: { state: 'missing' }, { state: 'ok', value } or { state: 'bad' }; a busy file or text that
// does not parse is read again a few times over about 100 ms first, so a write in progress does not read as bad
function readModesFile(file) {
  for (let n = 0; ; n++) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return isObj(j) ? { state: 'ok', value: j } : { state: 'bad' };
    } catch (e) {
      if (e?.code === 'ENOENT') return { state: 'missing' };
      if (n >= 20 || !(e instanceof SyntaxError || ['EBUSY', 'EPERM', 'EACCES'].includes(e?.code))) return { state: 'bad' };
      sleepSync(5);
    }
  }
}
export function readMode(file = path.join(PATHS.runtime, 'modes.json')) {
  const r = readModesFile(file);
  if (r.state === 'bad') return { active: 'day', since: null, by: null, paused: { on: true, since: null, by: null, unknown: true, reason: PAUSE_UNKNOWN } };
  const j = r.state === 'ok' ? r.value : {};
  const p = isObj(j.paused) ? j.paused : {};
  return { active: MODES.has(j.active) ? j.active : 'day', since: j.since || null, by: j.by || null, paused: { on: p.on === true, since: p.since || null, by: p.by || null } };
}
// runtime/health.json (written by the server every 60 s) with its age; every field null when missing.
export function readHealth({ now = Date.now(), file = path.join(PATHS.runtime, 'health.json') } = {}) {
  const j = readObj(file) || {};
  const out = { ...Object.fromEntries(HEALTH_KEYS.map((k) => [k, null])), ...j };
  const t = msOf(j.time);
  const heartbeatAgeSec = t === null ? null : Math.max(0, Math.round((now - t) / 1000));
  return { ...out, heartbeatAgeSec, ok: heartbeatAgeSec !== null && heartbeatAgeSec < HEARTBEAT_OK_SEC };
}
// ---------- task folders ----------
// The newest TASKS_READ task folders plus every older one that is not final, newest first; parts in number order. Read
// through the per-file cache (tools/lib/overview-cache.mjs): a warm call stats task.json and status.json instead of
// reading them. A part row is { n, title, raw, owner, criticSeat, attempts, work, critic, dependsOn }: work and critic
// are the newest attempt of that kind ({ started, ended }, or null), attempts whether the file keeps an attempts list.
export const TASKS_READ = 60;
const TASK_ID_RE = /^\d{8}-\d{4}-[0-9a-f]{4}$/;
// Slim copies keep the cache small: null for falsy JSON; obj marks a JSON object (the only kind taskQueueOf counts).
const slimTask = (j) => (j ? { obj: isObj(j), status: j.status, text: j.text } : null);
function lastAttemptOf(list, kind) {
  for (let i = list.length - 1; i >= 0; i--) {
    const a = list[i];
    if (isObj(a) && a.kind === kind) return { started: isoOf(a.started), ended: !!a.ended };
  }
  return null;
}
const slimPart = (j) => {
  if (!j) return null;
  const atts = Array.isArray(j.attempts) ? j.attempts : null;
  return { obj: isObj(j), status: j.status, title: j.title, owner: j.owner, criticSeat: j.criticSeat, attempts: !!atts,
    work: atts ? lastAttemptOf(atts, 'work') : null, critic: atts ? lastAttemptOf(atts, 'critic') : null,
    dependsOn: Array.isArray(j.dependsOn) ? j.dependsOn.filter(Number.isInteger) : [] };
};
const slimPartText = (text) => slimPart(JSON.parse(text));   // entryOf parses text
const idText = (v) => (typeof v === 'string' && v ? v : null);
function partRows(root, id) {
  let ns = [];
  try { ns = fs.readdirSync(path.join(root, id, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch {}
  return ns.map((n) => {
    const p = entryOf(path.join(root, id, 'parts', String(n), 'status.json'), slimPartText)?.value;
    if (!p) return null;
    return { n, title: oneLine(p.title).slice(0, 160), raw: p.status, owner: idText(p.owner), criticSeat: idText(p.criticSeat), attempts: p.attempts, work: p.work, critic: p.critic, dependsOn: p.dependsOn };
  }).filter(Boolean);
}
const taskRow = (root, id, t) => ({ id, title: oneLine(t.text).slice(0, 160), raw: t.status, parts: partRows(root, id) });
export function readTasksCached({ root = PATHS.tasks, limit = TASKS_READ } = {}) {
  let ids = [];
  try { ids = fs.readdirSync(root).filter((d) => TASK_ID_RE.test(d)).sort().reverse(); } catch {}
  const out = [];
  ids.forEach((id, i) => {
    const t = readJsonCached(path.join(root, id, 'task.json'), slimTask);
    if (!t || (i >= limit && FINAL.has(t.status))) return;
    out.push(taskRow(root, id, t));
  });
  return out;
}
// The rows of the open tasks alone, newest first: ids, else the open tasks of the disk index (tools/lib/sources-cache.mjs
// diskIndex, which stats the open tasks only), so a caller that runs every second (GET /api/v2/counts) never lists the
// whole tasks folder. Where the index fails, the open rows of readTasksCached.
export function openTaskRows({ root = PATHS.tasks, ids = null } = {}) {
  let list = ids;
  if (!list) {
    try { list = [...diskIndex({ root }).tasks.keys()]; }
    catch { return readTasksCached({ root }).filter((t) => !FINAL.has(t.raw)); }
  }
  const out = [];
  for (const id of [...list].filter((d) => TASK_ID_RE.test(d)).sort().reverse()) {
    const t = readJsonCached(path.join(root, id, 'task.json'), slimTask);
    if (t && !FINAL.has(t.status)) out.push(taskRow(root, id, t));
  }
  return out;
}
// The first read of every task folder after a start costs seconds on a big state folder: warmTasks reads the same files
// into the same cache entries in slices of WARM_SLICE_MS, yielding between slices, so the first overview only stats
// them (the server starts it once it listens). Returns the number of task folders read.
export const WARM_SLICE_MS = 8;
export async function warmTasks({ root = PATHS.tasks, sliceMs = WARM_SLICE_MS } = {}) {
  let ids = [];
  try { ids = fs.readdirSync(root).filter((d) => TASK_ID_RE.test(d)).sort().reverse(); } catch { return 0; }
  let t0 = performance.now(), n = 0;
  for (const id of ids) {
    readJsonCached(path.join(root, id, 'task.json'), slimTask);
    let ns = [];
    try { ns = fs.readdirSync(path.join(root, id, 'parts')).filter((d) => /^\d+$/.test(d)); } catch {}
    for (const p of ns) entryOf(path.join(root, id, 'parts', p, 'status.json'), slimPartText);
    n++;
    if (performance.now() - t0 >= sliceMs) { await new Promise((r) => setImmediate(r)); t0 = performance.now(); }
  }
  return n;
}
// Tests: a fresh start (no file cached).
export function resetOverviewCache() { clearCache(); parsedTails.clear(); }

// Tasks that are not final (planning, running, summarizing), in the order given, with part counts. A task whose only
// open parts sit in revise-limit, or wait behind such a part (waitsOnMain in tools/lib/sources-cache.mjs), says
// waiting_on_main instead of running, as GET /api/v2/counts counts it; a revise-limit part counts as waiting.
// data: task rows, or { tasks: { list } }.
export function tasksOf(data = {}) {
  const list = Array.isArray(data) ? data : data?.tasks?.list || [];
  return list.filter((t) => t && !FINAL.has(t.raw)).map((t) => {
    const parts = { total: 0, done: 0, running: 0, queued: 0, waiting: 0, failed: 0 };
    for (const p of t.parts || []) {
      parts.total++;
      if (p.raw === 'done') parts.done++;
      else if (p.raw === 'running' || p.raw === 'reviewing') parts.running++;
      else if (p.raw === 'waiting' || p.raw === 'needs_input' || p.raw === REVISE_LIMIT) parts.waiting++;
      else if (p.raw === 'failed') parts.failed++;
      else if (p.raw !== 'cancelled') parts.queued++;
    }
    const status = waitsOnMain((t.parts || []).map((p) => ({ n: p.n, status: p.raw, dependsOn: p.dependsOn }))) ? WAITING_ON_MAIN : t.raw || null;
    return { id: t.id, title: t.title || '', status, parts, pct: parts.total ? Math.round((parts.done / parts.total) * 100) : 0 };
  });
}

// ---------- runs, slots and the limit reading: the one builder ----------
const slotOf = (v) => (typeof v === 'string' && SLOT_ID_RE.test(v) ? v : null);
// A part file that keeps an attempts list is live only while the newest attempt of that kind has not ended (a critic
// slot stays named on the part after its run); a file without that list is taken at its status.
const liveAttempt = (p, kind) => (p.attempts ? !!p[kind] && !p[kind].ended : true);
function runOfPart(t, p) {
  if (!p) return null;
  const kind = p.raw === 'running' ? 'work' : p.raw === 'reviewing' ? 'critic' : null;
  const slot = kind === 'work' ? slotOf(p.owner) : kind === 'critic' ? slotOf(p.criticSeat) : null;
  if (!slot || !liveAttempt(p, kind)) return null;
  return { task: t.id, part: p.n, kind, slot, title: oneLine(p.title).slice(0, 160) || null, since: p[kind]?.started ?? null };
}
const byStart = (a, b) => (msOf(a.since) ?? Infinity) - (msOf(b.since) ?? Infinity)
  || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0) || a.part - b.part || (a.kind === b.kind ? 0 : a.kind === 'work' ? -1 : 1);
function busyOf(running) {
  let v = running;
  try { if (typeof v === 'function') v = v(); } catch { v = null; }
  const list = v instanceof Set || Array.isArray(v) ? [...v] : [];
  return new Set(list.map(slotOf).filter(Boolean));
}
// The last limit reading (usage.mjs readLimits), percentages and reset times only.
const meter = (w) => (isObj(w) ? { pct: Number.isFinite(w.pct) ? w.pct : null, resetsAt: isoOf(w.resetsAt ?? w.resetAt) } : null);
export function readingOf(l) {
  if (!isObj(l)) return null;
  const rings = isObj(l.rings) ? l.rings : {};
  return { session: meter(rings.five_hour || l.session), week: meter(rings.seven_day || l.week) };
}
const unreadableLine = (why) => `the limit reading cannot be read (${why}), so no run starts until it can`;
export function limitOf(snap) {
  const h = isObj(snap) && isObj(snap.hold) ? snap.hold : null;
  const reading = readingOf(snap?.limits);
  if (!h || h.unreadable) {
    const why = h ? oneLine(h.unreadable).slice(0, 200) : 'the run-slot pool gave no reading';
    return { held: null, until: null, reason: unreadableLine(why), unreadable: why, reading };
  }
  const held = h.held === true;
  // a hold whose reset has passed (the snapshot says held false but still carries its reset) is no hold
  const reason = held ? oneLine(h.reason) || 'a limit was reached; new runs wait for its reset'
    : (Number.isFinite(h.untilMs) && h.untilMs > 0 ? '' : oneLine(h.reason)) || 'no limit is in force';
  return { held, until: held ? isoOf(h.until ?? h.untilMs) : null, reason: reason.slice(0, 300), unreadable: '', reading };
}
export function runsView({ now = Date.now(), running = null, tasks = null } = {}) {
  const rows = Array.isArray(tasks) ? tasks : openTaskRows();
  const inUse = busyOf(running);
  const bySlot = new Map();
  for (const t of rows) {
    if (!t || FINAL.has(t.raw)) continue;
    for (const p of t.parts || []) {
      const r = runOfPart(t, p);
      if (!r || (inUse.size && !inUse.has(r.slot))) continue;
      const had = bySlot.get(r.slot);
      if (!had || (msOf(r.since) ?? -Infinity) > (msOf(had.since) ?? -Infinity)) bySlot.set(r.slot, r);
    }
  }
  let snap = null;
  try { snap = snapshot({ now }); } catch {}
  let total = Number.isInteger(snap?.k) ? snap.k : null;
  if (total === null) { try { total = poolSize(); } catch { total = 0; } }
  const busy = inUse.size || bySlot.size;
  return { runs: [...bySlot.values()].sort(byStart), slots: { total, busy, free: Math.max(0, total - busy) }, limit: limitOf(snap) };
}

// ---------- the overview ----------
let nyApi = null;
const needsYouApi = async () => (nyApi ||= await import('./needs-you.mjs'));
// The Needs you answer as the overview carries it: { count, top }, top its first `limit` items.
export function needsYouTop(state, limit = TOP_N) {
  if (!isObj(state)) return { count: null, top: [] };
  const items = Array.isArray(state.items) ? state.items.filter(isObj) : [];
  return {
    count: Number.isInteger(state.count) ? state.count : items.length,
    top: items.slice(0, limit).map((it) => ({ kind: String(it.kind || ''), id: String(it.id || ''), title: oneLine(it.title).slice(0, 200) || null, since: isoOf(it.since), task: idText(it.task), part: Number.isInteger(it.part) ? it.part : null })),
  };
}
export async function overviewView({ now = Date.now(), running = null, root = PATHS.tasks } = {}) {
  let state = null;
  try { state = await (await needsYouApi()).needsYouState({ now }); } catch {}
  const rows = readTasksCached({ root });
  const { runs, slots, limit } = runsView({ now, running, tasks: rows });
  const h = readHealth({ now });
  return {
    needsYou: needsYouTop(state), runs, slots, limit, mode: readMode(), tasks: tasksOf(rows.slice(0, TASKS_LISTED)),
    health: { heartbeatAgeSec: h.heartbeatAgeSec, staleCode: h.staleCode == null ? null : !!h.staleCode, commit: h.commit, diskCommit: h.diskCommit, ok: h.ok },
    time: new Date(now).toISOString(),
  };
}

// ---------- health checks ----------
const QUEUE = new Set(['queued', 'waiting']);   // ready for a slot, or waiting for a free one
// {waiting}: parts of unfinished tasks whose status.json says queued or waiting; null when the tasks folder cannot be
// read. Only JSON objects count. Through the per-file cache, with the entries the task reader uses.
export function taskQueueOf(root = PATHS.tasks) {
  let ids;
  try { ids = fs.readdirSync(root); } catch { return null; }
  let waiting = 0;
  for (const id of ids) {
    const task = readJsonCached(path.join(root, id, 'task.json'), slimTask);
    if (!task?.obj || FINAL.has(task.status)) continue;
    let parts = [];
    try { parts = fs.readdirSync(path.join(root, id, 'parts')); } catch {}
    for (const n of parts) { const p = entryOf(path.join(root, id, 'parts', n, 'status.json'), slimPartText)?.value; if (p?.obj && QUEUE.has(p.status)) waiting++; }
  }
  return { waiting };
}
// {freePct, freeBytes} from the heartbeat's disk field; null when the heartbeat has none.
export function diskOf(health = {}) {
  const d = health && typeof health.disk === 'object' ? health.disk : null;
  return d && Number.isFinite(d.freePct) && Number.isFinite(d.freeBytes) ? { freePct: d.freePct, freeBytes: d.freeBytes } : null;
}
// {at, killed, watchers, runEndKilled, leftovers, listOnly} from runtime/proc-sweep.json, the last orphan sweep; null
// before the first one. leftovers and listOnly are null when the sweep ran without the leak rules.
export function procSweepOf(file = path.join(PATHS.runtime, 'proc-sweep.json')) {
  const j = readObj(file);
  const at = isoOf(j?.at);
  if (!at) return null;
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const maybe = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  return { at, killed: count(j.killed), watchers: count(j.watchers), runEndKilled: count(j.runEndKilled), leftovers: maybe(j.leftovers), listOnly: maybe(j.listOnly) };
}
// history: the newest HISTORY_CAP rows of the last 24 h, every row with historyAll (?history=all).
export const HISTORY_CAP = 120;
// The heartbeat with the live loop fields where loopFieldsOn, and ok false while the loop monitor's lagOk is; history,
// checks { taskQueue, disk, guardTimeouts }, then procSweep and gpu once they have a reading.
export async function healthView({ now = Date.now(), tasksRoot = PATHS.tasks, historyAll = false } = {}) {
  const health = readHealth({ now });
  const loop = loopSnapshot();
  Object.assign(health, loopFieldsOn(IS_SCRATCH) ? loopFields(loop) : {}, { ok: health.ok && loop.lagOk !== false });
  const sweep = procSweepOf();
  const rows = readHistory({ hours: HISTORY_HOURS, now });
  let guardTimeouts = null;
  try { guardTimeouts = (await import('../guard-timeouts.mjs')).guardTimeoutsOf({ file: path.join(PATHS.runtime, 'guard-timeouts.jsonl'), now }); } catch {}
  let gpu = null;
  try { gpu = gpuView({ now }); } catch {}   // null until the GPU reader started in this process
  return {
    ...health, history: historyAll ? rows : rows.slice(-HISTORY_CAP),
    checks: { taskQueue: taskQueueOf(tasksRoot), disk: diskOf(health), guardTimeouts },
    ...(sweep ? { procSweep: sweep } : {}), ...(gpu ? { gpu } : {}),
  };
}

// ---------- route ----------
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}
export async function handle(req, res, body, ctx = {}) {
  const url = String(ctx.url ?? req.url ?? '').split('?')[0];
  // Needs you is served through this module's place in V2_MODULES. When that module cannot load, the route answers 404
  // and says so; the overview's own answer then carries a null count.
  if (url === '/api/v2/needs-you' || url === '/api/v2/needs-you/ack') {
    let ny;
    try { ny = await needsYouApi(); }
    catch { return (ctx.send || sendJson)(res, 404, { error: `${url}: Needs you is not in this build (a module it imports is missing)` }), true; }
    return ny.handle(req, res, body, ctx);
  }
  if (url !== '/api/v2/overview' && url !== '/api/v2/health') return false;
  const send = ctx.send || sendJson;
  if (req.method !== 'GET') return send(res, 405, { error: `${req.method} ${url}: read only, use GET` }), true;
  const query = new URLSearchParams(String(req.url || '').split('?')[1] || '');
  // ?profile=1 adds loopProfile, the server's per-route and per-timer busy time (tools/lib/req-profile.mjs stats)
  if (url === '/api/v2/health') return send(res, 200, { ...(await healthView({ historyAll: query.get('history') === 'all' })), ...(query.get('profile') === '1' ? { loopProfile: profileStats() } : {}) }), true;
  return send(res, 200, await overviewView({ running: ctx.running })), true;
}
