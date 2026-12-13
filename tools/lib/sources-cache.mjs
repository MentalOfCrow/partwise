// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Needs you sources, cached: what sourcesOf in
// tools/lib/api/needs-you.mjs adds to the overview's data object on each refresh, served without a task-folder scan.
//
//   waitingOf({ root, memory })   the waiting parts [{ task, part }] (needs_input or paused, of open tasks), oldest task
//                                 first: memory when it gives an array (the dispatcher's own memory, dispatch.mjs
//                                 waitingParts through tools/lib/needs-you.mjs waitingSource), else waitingFromDisk
//   waitingFromDisk({ root })     the same from the disk index below
//   diskIndex({ root, sweep })    { tasks: Map(id -> slim task), parts: Map('<id>/<n>' -> slim part), waitingOnMain:
//                                 Set(id) }: every open task, its waiting parts and the open tasks that wait on main
//                                 (waitsOnMain below), refreshed incrementally (sweep: true forces the full stat sweep)
//   waitsOnMain(parts)            true for a task whose only open parts sit in
//                                 revise-limit (tools/lib/revise-limit.mjs STATUS: the critic still says REVISE at its
//                                 last round). It runs nothing and waits on its fix item or on main, so GET /api/v2/counts
//                                 counts it in waitingOnMain, never in running, and GET /api/v2/overview's task row says
//                                 waiting_on_main. parts: slim parts or their statuses. A part is open unless it is done,
//                                 failed or cancelled (dispatch.mjs PART_DONE) or parked or blocked (parked.mjs settled:
//                                 those settle a task); an unreadable part counts as open.
//                                 A task whose last open part waits behind a dead end would count as running for
//                                 hours, so a queued or waiting part
//                                 that waits only behind such a part counts with it: it has an open dependency (any status
//                                 but done; a number no part has is left out, as dispatch.mjs collectJobs does) and every
//                                 open dependency sits in revise-limit or itself waits behind one (a chain, a diamond; a
//                                 cycle never does). A part queued for its own reasons (no open dependency), or behind a part
//                                 that runs or asks, keeps the task running. So a part needs its n and dependsOn for this; a
//                                 statuses-only list reads as before (a queued part keeps the task running).
//   memo(name, key, build)        build once per name and key, reused while the key holds, at most MEMO_MS
//   slimTask(t), slimPart(p)      the fields the lanes and rows read (the dispatcher's memory keeps the same shapes)
//   sourcesCacheStats           for tests: { refreshes, sweeps, rootLists, partLists, taskReads, partReads, stats,
//                                 memory, memoHits, memoBuilds }; resetSourcesCache forgets everything
//
// The disk index keeps its own entries, never overview-cache.mjs's: that cache holds one parse function per file, so
// two readers of one task.json with different parse functions re-read it on every call, for every task folder on each
// refresh.
// A refresh:
//   - stats the tasks root; a new mtime (a task folder added or removed) lists it again;
//   - for each open task, and each one whose task.json could not be read yet: stats task.json, its parts folder and each
//     part's status.json, and reads only a file whose mtime or size changed (a new part folder lists the parts again);
//   - every SWEEP_MS (wall clock, never a test's fake now), also lists the root and stats every task.json, so a final
//     task that opens again (a retry) shows within SWEEP_MS. A final task is never read again otherwise.
// So a warm refresh with nothing changed reads no file and stats about 1 + 2 x open tasks + their parts.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';

export const SWEEP_MS = 30000;
export const MEMO_MS = 2000;
export const WAITING_STATES = new Set(['needs_input', 'paused']);
export const REVISE_LIMIT = 'revise-limit';           // revise-limit.mjs STATUS (that module loads the backlog: not here)
export const WAITING_ON_MAIN = 'waiting_on_main';     // the overview's task status for such a task
const TASK_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const FINAL = new Set(['done', 'failed', 'cancelled']);
const SETTLED = new Set([...FINAL, 'parked', 'blocked']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const BEHIND = new Set(['queued', 'waiting']);   // a part that has not started (dispatch.mjs collectJobs gives it its wait)
export function waitsOnMain(parts) {
  const list = Array.isArray(parts) ? parts : [];
  const byN = new Map();
  for (const p of list) if (isObj(p) && Number.isInteger(p.n)) byN.set(p.n, p);
  const memo = new Map();   // n -> behind a revise-limit part; false while it is walked, so a cycle reads false
  const behind = (p) => {
    if (memo.has(p.n)) return memo.get(p.n);
    memo.set(p.n, false);
    const open = (Array.isArray(p.dependsOn) ? p.dependsOn : []).map((d) => byN.get(d)).filter((d) => d && d.status !== 'done');
    const r = open.length > 0 && open.every((d) => d.status === REVISE_LIMIT || (BEHIND.has(d.status) && behind(d)));
    memo.set(p.n, r);
    return r;
  };
  let limit = false;
  for (const p of list) {
    const s = typeof p === 'string' ? p : p?.status;
    if (s === REVISE_LIMIT) limit = true;
    else if (SETTLED.has(s)) continue;
    else if (!(BEHIND.has(s) && isObj(p) && Number.isInteger(p.n) && behind(p))) return false;
  }
  return limit;
}

export const slimTask = (t) => (isObj(t) ? { id: t.id, text: String(t.text || '').slice(0, 2000), project: t.project ?? null, cwd: t.cwd ?? null, status: t.status ?? null, mode: t.mode ?? null, by: t.by ?? null, actor: t.actor ?? null, origin: t.origin ?? null, chat: t.chat ?? null, item: t.item ?? null } : null);
export const slimPart = (p) => (isObj(p) ? { n: p.n, title: p.title ?? null, status: p.status ?? null, owner: p.owner ?? null, sessionSeat: p.sessionSeat ?? null, needsInput: isObj(p.needsInput) ? p.needsInput : null, paused: isObj(p.paused) ? p.paused : null, replies: Array.isArray(p.replies) ? p.replies.slice(-3) : [] } : null);

const ZERO = () => ({ refreshes: 0, sweeps: 0, rootLists: 0, partLists: 0, taskReads: 0, partReads: 0, stats: 0, memory: 0, memoHits: 0, memoBuilds: 0 });
let STATS = ZERO();
const IDX = new Map();    // root -> { rootKey, sweptAt, tasks: Map(id -> { key, task, final, partsKey, parts: Map(n -> { key, part }) }) }
const MEMO = new Map();   // name -> { key, at, value }
export const sourcesCacheStats = () => ({ ...STATS });
export function resetSourcesCache() { IDX.clear(); MEMO.clear(); STATS = ZERO(); }

const statOf = (f) => { STATS.stats++; try { return fs.statSync(f); } catch { return null; } };
const keyOf = (st) => (st ? `${st.mtimeMs}:${st.size}` : '-');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const numbers = (dir) => { try { return fs.readdirSync(dir).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { return []; } };

function refreshTask(root, id, e) {
  const dir = path.join(root, id);
  const st = statOf(path.join(dir, 'task.json'));
  const k = keyOf(st);
  if (k !== e.key) {
    e.key = k;
    let t = null;
    if (st) { STATS.taskReads++; t = readJson(path.join(dir, 'task.json')); }
    e.task = isObj(t) ? slimTask({ ...t, id }) : null;
    e.final = !!e.task && FINAL.has(e.task.status);
  }
  if (!e.task || e.final) { if (e.parts.size) e.parts.clear(); e.partsKey = null; return; }
  const pk = keyOf(statOf(path.join(dir, 'parts')));
  if (pk !== e.partsKey) {
    e.partsKey = pk;
    STATS.partLists++;
    const ns = new Set(numbers(path.join(dir, 'parts')));
    for (const n of e.parts.keys()) if (!ns.has(n)) e.parts.delete(n);
    for (const n of ns) if (!e.parts.has(n)) e.parts.set(n, { key: null, part: null, dep: null });
  }
  for (const [n, pe] of e.parts) {
    const f = path.join(dir, 'parts', String(n), 'status.json');
    const pst = statOf(f);
    const pkey = keyOf(pst);
    if (pkey === pe.key) continue;
    pe.key = pkey;
    let p = null;
    if (pst) { STATS.partReads++; p = readJson(f); }
    pe.part = isObj(p) ? slimPart({ ...p, n }) : null;
    pe.dep = isObj(p) ? { n, status: p.status ?? null, dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.filter(Number.isInteger) : [] } : null;   // waitsOnMain's fields
  }
}

export function diskIndex({ root = PATHS.tasks, sweep = false } = {}) {
  const wall = Date.now();
  let s = IDX.get(root);
  if (!s) IDX.set(root, s = { rootKey: null, sweptAt: -Infinity, tasks: new Map() });
  const full = sweep || wall - s.sweptAt >= SWEEP_MS || wall < s.sweptAt;
  const rk = keyOf(statOf(root));
  if (full || rk !== s.rootKey) {
    s.rootKey = rk;
    STATS.rootLists++;
    let ids = [];
    try { ids = fs.readdirSync(root).filter((d) => TASK_RE.test(d)).sort(); } catch {}
    const keep = new Set(ids);
    for (const id of s.tasks.keys()) if (!keep.has(id)) s.tasks.delete(id);
    for (const id of ids) if (!s.tasks.has(id)) s.tasks.set(id, { key: null, task: null, final: false, partsKey: null, parts: new Map() });
  }
  for (const [id, e] of s.tasks) if (full || !e.final) refreshTask(root, id, e);
  if (full) { s.sweptAt = wall; STATS.sweeps++; }
  STATS.refreshes++;
  const tasks = new Map(), parts = new Map(), waitingOnMain = new Set();
  for (const [id, e] of s.tasks) {
    if (!e.task || e.final) continue;
    tasks.set(id, e.task);
    const all = [];
    for (const [n, pe] of e.parts) {
      all.push(pe.dep);   // n, status and dependsOn (an unreadable part is null: open)
      if (pe.part && WAITING_STATES.has(pe.part.status)) parts.set(`${id}/${n}`, pe.part);
    }
    if (waitsOnMain(all)) waitingOnMain.add(id);
  }
  return { tasks, parts, waitingOnMain };
}

// [{ task, part }] in task id order, parts in number order; copies, so a caller may change its rows.
export function waitingFromDisk({ root = PATHS.tasks } = {}) {
  const { tasks, parts } = diskIndex({ root });
  const out = [];
  for (const [key, part] of parts) out.push({ task: { ...tasks.get(key.slice(0, key.indexOf('/'))) }, part: { ...part } });
  return out;
}
export function waitingOf({ root = PATHS.tasks, memory = null } = {}) {
  let mem = null;
  try { mem = typeof memory === 'function' ? memory() : null; } catch { mem = null; }
  if (Array.isArray(mem)) { STATS.memory++; return mem; }
  return waitingFromDisk({ root });
}

// Any other source: one build per key and MEMO_MS window.
export function memo(name, key, build) {
  const wall = Date.now(), m = MEMO.get(name);
  if (m && m.key === key && wall - m.at < MEMO_MS && wall >= m.at) { STATS.memoHits++; return m.value; }
  const value = build();
  MEMO.set(name, { key, at: wall, value });
  STATS.memoBuilds++;
  return value;
}
