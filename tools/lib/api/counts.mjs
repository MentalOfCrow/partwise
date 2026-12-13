// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// GET /api/v2/counts: every number the dashboard chrome shows (badges, tiles, page totals), from one snapshot, stamped
// with a rev that rises on every change of any field. A v2 area of tools/hq.mjs (V2_AREAS 'counts'):
// handleApi(req, res, body, ctx) returns false for a path it does not own; the server checks the token before calling it.
//
//   GET /api/v2/counts -> 200 { rev, at, needsYou, ops, running, waitingOnMain, working, freeSeats, queued, runs, slots,
//                               limit, partial }   (FIELDS, in that order)
//
//   needsYou, ops    the cached Needs you answer (needsYouState in tools/lib/api/needs-you.mjs, the object
//                    GET /api/v2/needs-you serves at that moment): its count, and the length of its forMain list (always
//                    0: only the user answers). Never counted again here, so the badge and the list cannot disagree.
//   running          tasks in flight (not done, failed or cancelled), from the disk index (tools/lib/sources-cache.mjs),
//                    less the ones in waitingOnMain: the Tasks badge
//   waitingOnMain    the open tasks whose open parts only sit in revise-limit or wait behind such a part (waitsOnMain in
//                    sources-cache.mjs): they run nothing. The same index, so the two add up to the open tasks
//   working          the runs in flight: runs.length
//   freeSeats        the free run slots: slots.free, under the key the dashboard's tiles and live rules read
//   queued           0: nothing queues outside the tasks in this build
//   runs, slots, limit   runsView in tools/lib/api/overview.mjs, the builder GET /api/v2/overview uses, over the open
//                    tasks of the same disk index: [{ task, part, kind, slot, title, since }], { total, busy, free } and
//                    { held, until, reason, unreadable, reading } (that file's header has each field)
//   partial          the sources that failed, in field order ('needs-you', 'tasks', 'runs'); their fields read 0, [],
//                    an empty pool and a limit that cannot be read. A failed source is never an error.
//
// Speed: needsYouState is its own cache (2 s); the other fields are one snapshot rebuilt at most every REST_MS, one build
// at a time. rev: max(rev + 1, wall clock ms) whenever any field (partial included) differs from the last answer, so it
// only rises, also across a restart. Times leave as ISO strings.
import { PATHS } from '../config.mjs';

export const ROUTE = '/api/v2/counts';
export const REST_MS = 1000;
export const FIELDS = Object.freeze(['rev', 'at', 'needsYou', 'ops', 'running', 'waitingOnMain', 'working', 'freeSeats', 'queued', 'runs', 'slots', 'limit', 'partial']);

// Sources load late, one promise each, so a broken or missing module costs its fields, never the route.
const MODS = new Map();
const load = (spec) => { if (!MODS.has(spec)) MODS.set(spec, import(spec)); return MODS.get(spec); };
const noSlots = () => ({ total: 0, busy: 0, free: 0 });
const noLimit = (why) => ({ held: null, until: null, reason: `the limit reading cannot be read (${why}), so no run starts until it can`, unreadable: why, reading: null });

// ---------- the snapshot ----------
async function restOf({ running, now }) {
  const out = { running: 0, waitingOnMain: 0, working: 0, freeSeats: 0, queued: 0, runs: [], slots: noSlots(), limit: noLimit('the run reader failed') };
  const partial = [];
  let ids = null;
  try {
    const { tasks, waitingOnMain } = (await load('../sources-cache.mjs')).diskIndex({ root: PATHS.tasks });
    Object.assign(out, { running: tasks.size - waitingOnMain.size, waitingOnMain: waitingOnMain.size });
    ids = [...tasks.keys()];
  } catch { partial.push('tasks'); }
  try {
    const ov = await load('./overview.mjs');
    const v = ov.runsView({ now, running, tasks: ov.openTaskRows({ root: PATHS.tasks, ids }) });
    Object.assign(out, { runs: v.runs, slots: v.slots, limit: v.limit, working: v.runs.length, freeSeats: v.slots.free });
  } catch { partial.push('runs'); }
  return { ...out, partial };
}
const SNAP = { rest: null, restAt: -Infinity, building: null, sig: null, rev: 0 };
export function invalidate() { SNAP.restAt = -Infinity; }
export function resetCounts() { Object.assign(SNAP, { rest: null, restAt: -Infinity, building: null, sig: null, rev: 0 }); }
async function restState(o) {
  const wall = Date.now();
  if (SNAP.rest && wall - SNAP.restAt < REST_MS && wall >= SNAP.restAt) return SNAP.rest;
  if (SNAP.building) return SNAP.building;
  SNAP.building = restOf(o).then((r) => { SNAP.rest = r; SNAP.restAt = wall; return r; }).finally(() => { SNAP.building = null; });
  return SNAP.building;
}

// The answer, keys in FIELDS order. running: the dispatcher's busy slot ids (an array, or a function that gives one).
export async function countsOf({ running = null, now = Date.now() } = {}) {
  const partial = [];
  let needsYou = 0, ops = 0;
  try {
    const ny = await (await load('./needs-you.mjs')).needsYouState({ now });
    needsYou = ny.count;
    ops = ny.needsYou.forMain.length;
  } catch { partial.push('needs-you'); }
  const r = await restState({ running, now });
  const fields = {
    needsYou, ops, running: r.running, waitingOnMain: r.waitingOnMain, working: r.working, freeSeats: r.freeSeats, queued: r.queued,
    runs: r.runs.map((x) => ({ ...x })), slots: { ...r.slots }, limit: structuredClone(r.limit), partial: [...partial, ...r.partial],
  };
  const sig = JSON.stringify(fields);
  if (sig !== SNAP.sig) { SNAP.sig = sig; SNAP.rev = Math.max(SNAP.rev + 1, Date.now()); }
  return { rev: SNAP.rev, at: new Date(now).toISOString(), ...fields };
}

// ---------- route ----------
// The server's area hook, once the port is ours: load the sources now, so the first answer does not pay for the imports.
const SOURCES = ['./needs-you.mjs', './overview.mjs', '../sources-cache.mjs'];
export function start() {
  for (const s of SOURCES) load(s).catch(() => {});
}
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}
export async function handleApi(req, res, body, ctx = {}) {
  const url = String(req.url || '').split('?')[0].replace(/\/+$/, '');
  if (url !== ROUTE) return false;
  if (req.method !== 'GET') return sendJson(res, 405, { error: `${req.method} ${url}: read only, use GET` }), true;
  const running = typeof ctx.running === 'function' ? ctx.running : () => ctx.dispatch?.runningSeats?.() || [];
  return sendJson(res, 200, await countsOf({ running })), true;
}
