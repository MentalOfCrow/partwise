#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The open-task index and the task archive.
// Before it, many timers and GET routes listed tasks\ and read a file per task on the server's thread, so each pass cost
// more as the task folders grew.
//
// The index (one per process and HQ folder, in memory; the server warms it before it listens):
//   openTasks({ env })            [{ id, task, parts, mtimeMs }] every open task (a task.json object whose status is not
//                                 done, failed or cancelled), oldest id first, parts in number order, mtimeMs its
//                                 task.json's. task and each part are the files' own objects (a part's n is its
//                                 folder's): read only, copy before a change
//   getOpen(id, { env })          one of those entries, or null (an ended, unreadable or unknown task)
//   knownTasks({ env })           Map(id -> { id, status, final, valid, mtimeMs, slim }) of every task folder in tasks\,
//                                 from memory (valid: task.json parsed to an object; slim: an ended task's few fields,
//                                 slimEnded, null while open)
//   endedTasks({ env, archive })  [{ id, dir, archived, task: slim }] every ended task of tasks\ and, with archive, every
//                                 task of tasks-archive\, id order (an archived task.json is read once: the archive is
//                                 append only; a folder the nightly pass moved keeps the slim the index had)
//   noteTaskWrite(id, { env })    the dispatcher wrote task.json or a status.json of id: the next read checks it
//   indexWarmed({ env })          true once warmIndex built it (a server), false for a synchronous build
//   warmIndex({ env })            the first build off the loop (fs.promises, a few files at a time): every task.json once,
//                                 the parts of the open tasks, the archived tasks' slims. Without it the first read
//                                 builds synchronously (CLIs, tests, the data worker's own copy).
//   indexStats, resetIndex    tests: { builds, refreshes, lists, taskReads, partReads, archiveReads, stats }
// Each read refreshes first, so it costs one stat of tasks\ plus, per open task, a stat of task.json, its parts folder
// and each part's status.json; a file is read only when its mtime or size changed, or it was written within RACY_MS of
// the last look (a second write in the same timestamp step changes nothing a stat sees; overview-cache.mjs allows 3 s
// for FAT, HQ folders are NTFS, so 200 ms here):
//   - tasks\ is listed again when its mtime changes, after a racy listing, or every LIST_MS: new folders are read, gone
//     ones leave the index;
//   - an ended task leaves the open set and keeps only its slim; one written in the last HOT_MS gets a stat of its
//     task.json on every read (a landing or a reply comes soon after the end; the HOT_MAX newest ids of them), the
//     others SWEEP_BATCH per read, round robin, so one that opens again later shows within about a minute. noteTaskWrite shows the dispatcher's own writes
//     at once.
//
// Both folders (for the readers of ended tasks):
//   allTaskDirs(env)              [{ id, dir, archived, month }] of tasks\<id> and tasks-archive\<yyyy-mm>\<id>, id order;
//                                 an id in both counts once, as its tasks\ folder. No task file is read.
//   findTaskDir(env, id)          tasks\<id>, else tasks-archive\<yyyy-mm of the id>\<id>, else null
//   archivedDirs({ env })         the archive half of allTaskDirs, cached by the month folders' mtimes
//
// The archive (nightly, and a dry-run-default CLI):
//   planArchive(env, nowMs)       { env, at, moves: [{ id, from, to, month, status, touchedAt }], kept: { <why>: n } }:
//                                 the tasks\ folders whose task is done, failed or cancelled, every part of it done, failed
//                                 or cancelled (never one running, reviewing, queued, waiting, asking, paused or parked),
//                                 no item of it in runtime/merge-queue.json that has not landed or been dropped,
//                                 and nothing touched for ARCHIVE_AGE_MS (7 days): the newest mtime among the task folder's
//                                 own entries (task.json, plan.json, report.md, its folders), every entry of each
//                                 parts\<n>\ (status.json and the part's files) and of critic\, planner\ and summary\.
//                                 month: the id's yyyy-mm (HQ ids are local dates).
//   applyArchive(plan)            renames each folder into tasks-archive\<month>\ (next to tasks\, the same volume) after
//                                 checking it again; a locked folder (EPERM, EBUSY, EACCES), a link, one touched or
//                                 reopened since the plan, or one already in the archive is skipped and logged:
//                                 { moved: [{ id, to }], skipped: [{ id, why }] }. With --apply the CLI appends one line
//                                 per run to runtime/task-archive.jsonl (the moved ids and where they went).
//   archiveGuard(env)             '' or why nothing may move: a git work tree that does not ignore tasks-archive\ (the
//                                 live HQ repo's .gitignore needs a /tasks-archive/ line); applyArchive, --apply (exit 3)
//                                 and so the nightly pass refuse while it says why, and a dry run prints it
//   startNightlyArchive({ env, log, active, at, zone })   hq.mjs serve: the pass every day at the local time the user
//                                 picked (at; default the HQ_TASK_ARCHIVE_AT variable of the server's environment, HH:MM
//                                 in the user's zone, local-time.mjs; zone overrides it, for tests), in a child process
//                                 (this file's CLI, so no folder walk runs on the server's thread), only while active
//                                 (the server holds the dispatcher lock). There is no preset time: with none set, no
//                                 nightly pass runs (the archive command still does).
//
//   node tools/lib/task-index.mjs archive [--apply] [--json] [--env <HQ folder>]   dry run unless --apply; default
//                                 folder HQ_ENV (tools/lib/config.mjs ENV)
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENV } from './config.mjs';
import { nextLocalMs, zoneLabel } from './local-time.mjs';

export const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
export const ARCHIVE_DIR = 'tasks-archive';
export const FINAL = new Set(['done', 'failed', 'cancelled']);
export const ARCHIVE_AGE_MS = 7 * 24 * 3600 * 1000;
export const ARCHIVE_AT_VAR = 'HQ_TASK_ARCHIVE_AT';   // the nightly pass's local time, HH:MM; unset: no nightly pass
export const LIST_MS = 30000;
export const RACY_MS = 200;      // over the clock step NTFS timestamps take (up to about 16 ms): HQ folders are on NTFS
export const HOT_MS = 24 * 3600 * 1000;
export const HOT_MAX = 200;
export const SWEEP_BATCH = 64;
const MONTH_RE = /^\d{4}-\d{2}$/;
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const GONE_KEEP_MS = 24 * 3600 * 1000, GONE_MAX = 20000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const low = (p) => path.resolve(p).toLowerCase();

// ---------- counters (tests) ----------
const ZERO = () => ({ builds: 0, refreshes: 0, lists: 0, taskReads: 0, partReads: 0, archiveReads: 0, stats: 0 });
let STATS = ZERO();
export const indexStats = () => ({ ...STATS });
const STATES = new Map();   // <HQ folder> lowercased -> state
export function resetIndex() { STATES.clear(); STATS = ZERO(); }

// ---------- small helpers ----------
const statOf = (f) => { STATS.stats++; try { return fs.statSync(f); } catch { return null; } };
const plainKey = (st) => (st ? `${st.mtimeMs}:${st.size}` : null);
// a file or folder changed within RACY_MS of the look gets a key no later stat matches: the next look reads it again
const keyAt = (st, wall) => (st ? (wall - st.mtimeMs <= RACY_MS ? `racy:${st.mtimeMs}` : plainKey(st)) : null);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; } };
const numbers = (dir) => { try { return fs.readdirSync(dir).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { return []; } };
const monthOf = (id) => `${String(id).slice(0, 4)}-${String(id).slice(4, 6)}`;
const withN = (p, n) => (isObj(p) ? (p.n === n ? p : { ...p, n }) : null);

// The few fields of an ended task its readers use.
export const slimEnded = (t) => (isObj(t) ? {
  id: t.id ?? null, status: t.status ?? null, title: typeof t.title === 'string' ? t.title : null, text: String(t.text || '').slice(0, 400),
  project: t.project ?? null, cwd: t.cwd ?? null, by: t.by ?? null, actor: t.actor ?? null, kind: t.kind ?? null, mode: t.mode ?? null,
  seat: t.seat ?? null, error: t.error ? String(t.error).slice(0, 300) : null, created: t.created ?? null, updated: t.updated ?? null,
  landed: t.landed ? { at: isObj(t.landed) ? t.landed.at ?? null : null } : null,
} : null);

// ---------- the index ----------
function stateOf(env = ENV) {
  const key = low(env);
  let S = STATES.get(key);
  if (!S) {
    S = { env: path.resolve(env), root: path.join(path.resolve(env), 'tasks'), built: false, warming: null, rootKey: null, racyRoot: false, listedAt: -Infinity,
      entries: new Map(), ids: [], dirty: new Set(), cursor: 0, version: 0, gone: new Map(), cache: {},
      archive: { key: null, racy: false, listedAt: -Infinity, months: new Map(), version: 0, cache: {} } };
    STATES.set(key, S);
  }
  return S;
}
const newEntry = (id) => ({ id, key: null, mtimeMs: 0, valid: false, status: null, final: false, task: null, slim: null, partsKey: null, parts: new Map(), view: null, known: null });
function setTask(S, e, t, st, wall) {
  e.key = keyAt(st, wall);
  e.mtimeMs = st ? st.mtimeMs : 0;
  e.view = null; e.known = null;
  S.version++;
  if (!st || !isObj(t)) { Object.assign(e, { valid: false, status: null, final: false, task: null, slim: null, partsKey: null }); e.parts.clear(); return; }
  e.valid = true; e.status = t.status ?? null; e.final = FINAL.has(t.status);
  if (e.final) { e.task = null; e.slim = slimEnded(t); e.partsKey = null; e.parts.clear(); }   // an ended task leaves the open set
  else { e.task = t; e.slim = null; }
}
function refreshParts(S, e, wall) {
  const pdir = path.join(S.root, e.id, 'parts');
  const pst = statOf(pdir), cur = plainKey(pst);
  if (cur === null || cur !== e.partsKey) {
    e.partsKey = keyAt(pst, wall);
    const ns = numbers(pdir);
    const next = new Map();
    for (const n of ns) next.set(n, e.parts.get(n) || { key: null, part: null });
    if (next.size !== e.parts.size || ns.some((n) => !e.parts.has(n))) { S.version++; e.view = null; }
    e.parts = next;
  }
  for (const [n, pe] of e.parts) {
    const f = path.join(pdir, String(n), 'status.json');
    const st = statOf(f), k = plainKey(st);
    if (k !== null && k === pe.key) continue;
    if (!st) { if (pe.part) { S.version++; e.view = null; } pe.key = null; pe.part = null; continue; }
    STATS.partReads++;
    pe.key = keyAt(st, wall);
    pe.part = withN(readJson(f), n);
    S.version++; e.view = null;
  }
}
function refreshEntry(S, e, wall) {
  const f = path.join(S.root, e.id, 'task.json');
  const st = statOf(f), k = plainKey(st);
  if (k === null || k !== e.key) {
    if (!st) { if (e.valid || e.key !== null) setTask(S, e, null, null, wall); }
    else { STATS.taskReads++; setTask(S, e, readJson(f), st, wall); }
  }
  if (e.task) refreshParts(S, e, wall);
}
function list(S, rst, wall) {
  STATS.lists++;
  let names = [];
  try { names = fs.readdirSync(S.root); } catch {}
  const ids = names.filter((d) => ID_RE.test(d)).sort();
  const keep = new Set(ids);
  for (const [id, e] of S.entries) {
    if (keep.has(id)) continue;
    if (e.final && e.slim) S.gone.set(id, { mtimeMs: e.mtimeMs, slim: e.slim, at: wall });   // moved to the archive, most likely (a rename keeps the mtime)
    S.entries.delete(id);
    S.version++;
  }
  for (const id of ids) if (!S.entries.has(id)) { const e = newEntry(id); S.entries.set(id, e); refreshEntry(S, e, wall); S.version++; }
  S.ids = ids;
  S.rootKey = plainKey(rst);
  S.racyRoot = !!rst && wall - rst.mtimeMs <= RACY_MS;
  S.listedAt = wall;
}
function buildSync(S) {
  const wall = Date.now();
  list(S, statOf(S.root), wall);
  S.built = true;
  STATS.builds++;
}
function sweep(S, wall) {
  // ended tasks written in the last HOT_MS, newest id first and at most HOT_MAX of them: every read; the others
  // SWEEP_BATCH per read, round robin
  const ids = S.ids, hot = new Set();
  for (let i = ids.length - 1; i >= 0 && hot.size < HOT_MAX; i--) { const e = S.entries.get(ids[i]); if (e?.final && wall - e.mtimeMs < HOT_MS) { hot.add(ids[i]); refreshEntry(S, e, wall); } }
  let n = 0;
  for (let seen = 0; n < SWEEP_BATCH && seen < ids.length; seen++) {
    if (S.cursor >= ids.length) S.cursor = 0;
    const id = ids[S.cursor++], e = S.entries.get(id);
    if (!e?.final || hot.has(id)) continue;
    n++;
    refreshEntry(S, e, wall);
  }
}
function refresh(S) {
  if (!S.built) buildSync(S);
  STATS.refreshes++;
  const wall = Date.now();
  const rst = statOf(S.root);
  if (plainKey(rst) !== S.rootKey || S.racyRoot || wall - S.listedAt >= LIST_MS || wall < S.listedAt) list(S, rst, wall);
  for (const id of S.ids) { const e = S.entries.get(id); if (e && (!e.final || e.key === null)) refreshEntry(S, e, wall); }
  for (const id of S.dirty) {
    let e = S.entries.get(id);
    if (!e && ID_RE.test(id) && fs.existsSync(path.join(S.root, id))) { e = newEntry(id); S.entries.set(id, e); S.ids = [...S.ids, id].sort(); S.version++; }
    if (e) refreshEntry(S, e, wall);
  }
  S.dirty.clear();
  sweep(S, wall);
  return S;
}
const memo = (S, name, version, build) => { const c = S.cache[name]; if (c && c.version === version) return c.value; const value = build(); S.cache[name] = { version, value }; return value; };

export function openTasks({ env = ENV } = {}) {
  const S = refresh(stateOf(env));
  return memo(S, 'open', S.version, () => {
    const out = [];
    for (const id of S.ids) {
      const e = S.entries.get(id);
      if (!e?.task) continue;
      e.view ||= { id, task: e.task, parts: [...e.parts.values()].map((pe) => pe.part).filter(Boolean), mtimeMs: e.mtimeMs };
      out.push(e.view);
    }
    return out;
  });
}
export function getOpen(id, { env = ENV } = {}) {
  if (!ID_RE.test(String(id || ''))) return null;
  return openTasks({ env }).find((t) => t.id === id) || null;
}
export function knownTasks({ env = ENV } = {}) {
  const S = refresh(stateOf(env));
  return memo(S, 'known', S.version, () => new Map(S.ids.map((id) => { const e = S.entries.get(id); return [id, e.known ||= { id, status: e.status, final: e.final, valid: e.valid, mtimeMs: e.mtimeMs, slim: e.slim }]; })));
}
// tasks\ and tasks-archive\ ids newest first, each with its folder and whether it ended (an archived task did): hq.mjs
// readTasks keeps the newest TASKS_LIMIT of them and every open one, and stats only the rows it keeps.
export function listNewest({ env = ENV } = {}) {
  const S = refresh(stateOf(env));
  const arch = archivedDirs({ env });
  return memo(S, 'newest', `${S.version}/${S.archive.version}`, () => {
    const here = new Set(S.ids);
    const out = S.ids.map((id) => ({ id, dir: path.join(S.root, id), final: S.entries.get(id).final }));
    for (const a of arch) if (!here.has(a.id)) out.push({ id: a.id, dir: a.dir, final: true });
    return out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  });
}
// true once warmIndex built this folder's index (a server): readers may then fill their own caches off the loop too
export const indexWarmed = ({ env = ENV } = {}) => !!STATES.get(low(env))?.warmed;
export function noteTaskWrite(id, { env = ENV } = {}) {
  const S = STATES.get(low(env));
  if (S && ID_RE.test(String(id || ''))) S.dirty.add(String(id));
}

// ---------- the archive's folders and slims ----------
function refreshArchive(S, { slims = false } = {}) {
  const A = S.archive, base = path.join(S.env, ARCHIVE_DIR), wall = Date.now();
  const bst = statOf(base);
  if (plainKey(bst) !== A.key || A.racy || wall - A.listedAt >= LIST_MS || wall < A.listedAt) {
    let names = [];
    try { names = fs.readdirSync(base).filter((d) => MONTH_RE.test(d)).sort(); } catch {}
    const keep = new Set(names);
    for (const m of A.months.keys()) if (!keep.has(m)) { A.months.delete(m); A.version++; }
    for (const m of names) if (!A.months.has(m)) A.months.set(m, { key: null, racy: false, listedAt: -Infinity, ids: new Map() });
    A.key = plainKey(bst); A.racy = !!bst && wall - bst.mtimeMs <= RACY_MS; A.listedAt = wall;
  }
  for (const [month, M] of A.months) {
    const dir = path.join(base, month), mst = statOf(dir);
    if (plainKey(mst) === M.key && !M.racy && wall - M.listedAt < LIST_MS && wall >= M.listedAt) continue;
    let ids = [];
    try { ids = fs.readdirSync(dir).filter((d) => ID_RE.test(d)).sort(); } catch {}
    const keep = new Set(ids);
    for (const id of M.ids.keys()) if (!keep.has(id)) { M.ids.delete(id); A.version++; }
    for (const id of ids) if (!M.ids.has(id)) { M.ids.set(id, { id, dir: path.join(dir, id), month, slim: undefined }); A.version++; }
    M.key = plainKey(mst); M.racy = !!mst && wall - mst.mtimeMs <= RACY_MS; M.listedAt = wall;
  }
  if (slims) {
    for (const M of A.months.values()) for (const a of M.ids.values()) {
      if (a.slim !== undefined) continue;
      const f = path.join(a.dir, 'task.json');
      const g = S.gone.get(a.id), st = g ? statOf(f) : null;
      if (g && st && st.mtimeMs === g.mtimeMs) a.slim = g.slim;   // the folder the nightly pass moved: same file, no read
      else { STATS.archiveReads++; const t = readJson(f); a.slim = isObj(t) ? slimEnded(t) : null; }
      S.gone.delete(a.id);
      A.version++;
    }
    for (const [id, g] of S.gone) if (wall - g.at > GONE_KEEP_MS || S.gone.size > GONE_MAX) S.gone.delete(id);
  }
  return A;
}
export function archivedDirs({ env = ENV } = {}) {
  const S = stateOf(env), A = refreshArchive(S);
  return memo(A, 'dirs', A.version, () => [...A.months.values()].flatMap((M) => [...M.ids.values()].map(({ id, dir, month }) => ({ id, dir, archived: true, month }))).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}
export function endedTasks({ env = ENV, archive = false } = {}) {
  const S = refresh(stateOf(env));
  const A = archive ? refreshArchive(S, { slims: true }) : null;
  return memo(S, archive ? 'ended+archive' : 'ended', `${S.version}/${A ? A.version : '-'}`, () => {
    const out = [];
    const here = new Set();
    for (const id of S.ids) { const e = S.entries.get(id); here.add(id); if (e?.final && e.slim) out.push({ id, dir: path.join(S.root, id), archived: false, task: e.slim }); }
    if (A) for (const M of A.months.values()) for (const a of M.ids.values()) if (!here.has(a.id) && a.slim) out.push({ id: a.id, dir: a.dir, archived: true, task: a.slim });
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  });
}
export function allTaskDirs(env = ENV) {
  const root = path.join(path.resolve(env), 'tasks');
  let ids = [];
  try { ids = fs.readdirSync(root).filter((d) => ID_RE.test(d)); } catch {}
  const here = new Set(ids);
  const out = ids.map((id) => ({ id, dir: path.join(root, id), archived: false, month: monthOf(id) }));
  for (const a of archivedDirs({ env })) if (!here.has(a.id)) out.push(a);
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
export function findTaskDir(env = ENV, id) {
  if (!ID_RE.test(String(id || ''))) return null;
  const here = path.join(path.resolve(env), 'tasks', id);
  if (fs.existsSync(here)) return here;
  const there = path.join(path.resolve(env), ARCHIVE_DIR, monthOf(id), id);
  return fs.existsSync(there) ? there : null;
}

// ---------- the first build, off the loop ----------
async function loadEntry(S, e) {
  const dir = path.join(S.root, e.id), f = path.join(dir, 'task.json');
  const st = await fsp.stat(f).catch(() => null);
  if (!st) return;
  let t;
  try { t = JSON.parse(await fsp.readFile(f, 'utf8')); } catch { t = undefined; }
  STATS.taskReads++;
  setTask(S, e, t, st, Date.now());
  if (!e.task) return;
  const pdir = path.join(dir, 'parts');
  const pst = await fsp.stat(pdir).catch(() => null);
  let ns = [];
  try { ns = (await fsp.readdir(pdir)).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch {}
  e.partsKey = keyAt(pst, Date.now());
  for (const n of ns) {
    const pf = path.join(pdir, String(n), 'status.json');
    const ps = await fsp.stat(pf).catch(() => null);
    let p = null;
    if (ps) { try { p = JSON.parse(await fsp.readFile(pf, 'utf8')); } catch {} STATS.partReads++; }
    e.parts.set(n, { key: keyAt(ps, Date.now()), part: withN(p, n) });
  }
}
async function loadArchive(S, concurrency) {
  const A = S.archive, base = path.join(S.env, ARCHIVE_DIR);
  const months = (await fsp.readdir(base).catch(() => [])).filter((d) => MONTH_RE.test(d)).sort();
  const jobs = [];
  for (const month of months) {
    const dir = path.join(base, month);
    const mst = await fsp.stat(dir).catch(() => null);
    const ids = (await fsp.readdir(dir).catch(() => [])).filter((d) => ID_RE.test(d)).sort();
    const M = { key: plainKey(mst), racy: !!mst && Date.now() - mst.mtimeMs <= RACY_MS, listedAt: Date.now(), ids: new Map() };
    for (const id of ids) { const a = { id, dir: path.join(dir, id), month, slim: undefined }; M.ids.set(id, a); jobs.push(a); }
    A.months.set(month, M);
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (next < jobs.length) {
      const a = jobs[next++];
      let t;
      try { t = JSON.parse(await fsp.readFile(path.join(a.dir, 'task.json'), 'utf8')); } catch { t = undefined; }
      STATS.archiveReads++;
      a.slim = isObj(t) ? slimEnded(t) : null;
    }
  }));
  const bst = await fsp.stat(base).catch(() => null);
  A.key = plainKey(bst); A.racy = !!bst && Date.now() - bst.mtimeMs <= RACY_MS; A.listedAt = Date.now(); A.version++;
}
export function warmIndex({ env = ENV, concurrency = 16, archive = true } = {}) {
  const S = stateOf(env);
  if (S.built) return Promise.resolve({ tasks: S.ids.length, open: openTasks({ env }).length, ms: 0 });
  if (S.warming) return S.warming;
  const t0 = Date.now();
  S.warming = (async () => {
    const rst = await fsp.stat(S.root).catch(() => null);
    const listedAt = Date.now();
    const ids = (await fsp.readdir(S.root).catch(() => [])).filter((d) => ID_RE.test(d)).sort();
    const entries = new Map(ids.map((id) => [id, newEntry(id)]));
    let next = 0;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, ids.length)) }, async () => {
      while (next < ids.length) await loadEntry(S, entries.get(ids[next++]));
    }));
    if (archive) await loadArchive(S, concurrency);
    if (!S.built) {   // a synchronous build in between wins; this one is dropped
      Object.assign(S, { entries, ids, rootKey: plainKey(rst), racyRoot: !!rst && listedAt - rst.mtimeMs <= RACY_MS, listedAt, built: true, warmed: true });
      S.version++;
      STATS.builds++;
    }
    return { tasks: S.ids.length, open: openTasks({ env }).length, archived: [...S.archive.months.values()].reduce((n, M) => n + M.ids.size, 0), ms: Date.now() - t0 };
  })().finally(() => { S.warming = null; });
  return S.warming;
}

// ---------- the archive pass ----------
// The newest mtime of what a task's run and its seats write (lstat: a link counts as itself, never followed).
export function touchedAt(dir) {
  let newest = 0;
  const look = (d) => {
    let names = [];
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) { try { newest = Math.max(newest, fs.lstatSync(path.join(d, n)).mtimeMs); } catch {} }
  };
  look(dir);
  for (const n of numbers(path.join(dir, 'parts'))) look(path.join(dir, 'parts', String(n)));
  for (const sub of ['critic', 'planner', 'summary']) look(path.join(dir, sub));
  return newest;
}
// Why the task in dir stays in tasks\ (null when it may move): its status, its parts, its age.
function stayReason(dir, nowMs, ageMs) {
  const t = readJson(path.join(dir, 'task.json'));
  if (!isObj(t)) return { why: 'no readable task.json' };
  if (!FINAL.has(t.status)) return { why: `task ${t.status || 'without a status'}` };
  for (const n of numbers(path.join(dir, 'parts'))) {
    const p = readJson(path.join(dir, 'parts', String(n), 'status.json'));
    if (isObj(p) && !FINAL.has(p.status)) return { why: `a part ${p.status || 'without a status'}` };
  }
  const touched = touchedAt(dir);
  if (nowMs - touched < ageMs) return { why: `touched under ${Math.round(ageMs / 3600000)} h ago` };
  return { status: t.status, touched };
}
// Tasks with a merge queue item that has not landed or been dropped (runtime/merge-queue.json): the queue writes the
// landing into tasks\<id>\task.json when it lands, so such a task stays in tasks\ however old it is.
function queuedTasks(env) {
  const items = readJson(path.join(env, 'runtime', 'merge-queue.json'))?.items;
  return new Set((Array.isArray(items) ? items : []).filter((it) => isObj(it) && it.task && !['landed', 'dropped'].includes(it.state)).map((it) => String(it.task)));
}
export function planArchive(env = ENV, nowMs = Date.now(), { ageMs = ARCHIVE_AGE_MS } = {}) {
  const root = path.join(path.resolve(env), 'tasks'), base = path.join(path.resolve(env), ARCHIVE_DIR);
  const moves = [], kept = {};
  const queued = queuedTasks(path.resolve(env));
  let ids = [];
  try { ids = fs.readdirSync(root).filter((d) => ID_RE.test(d)).sort(); } catch {}
  for (const id of ids) {
    const from = path.join(root, id);
    let lst = null;
    try { lst = fs.lstatSync(from); } catch {}
    if (!lst?.isDirectory()) { kept['not a plain folder'] = (kept['not a plain folder'] || 0) + 1; continue; }
    if (queued.has(id)) { kept['in the merge queue'] = (kept['in the merge queue'] || 0) + 1; continue; }
    const r = stayReason(from, nowMs, ageMs);
    if (r.why) { const k = r.why.replace(/^task (?!without)\S+$/, 'task open'); kept[k] = (kept[k] || 0) + 1; continue; }
    const month = monthOf(id);
    moves.push({ id, from, to: path.join(base, month, id), month, status: r.status, touchedAt: new Date(r.touched).toISOString() });
  }
  return { env: path.resolve(env), at: new Date(nowMs).toISOString(), ageHours: ageMs / 3600000, tasks: ids.length, moves, kept };
}
// '' when git ignores tasks-archive\ in env, or env is in no git work tree (a scratch HQ_ENV); else why the pass may not
// move anything: in a state folder inside a git work tree, an archive git does not ignore would be every task folder one
// `git add -A` away from a commit. Asked of git itself (`git check-ignore -q
// tasks-archive/`: 0 ignored, 1 not ignored, 128 with "not a git repository" no repo), so any .gitignore form counts.
export function archiveGuard(env = ENV) {
  const dir = path.resolve(env);
  const r = spawnSync('git', ['-c', `safe.directory=${dir.replace(/\\/g, '/')}`, '-C', dir, 'check-ignore', '-q', `${ARCHIVE_DIR}/`], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status === 0) return '';
  if (r.status === 1) return `${ARCHIVE_DIR}\\ is not git-ignored in ${dir}: add a /${ARCHIVE_DIR}/ line to its .gitignore before any task is archived`;
  if (r.status === 128 && /not a git repository/i.test(r.stderr || '')) return '';
  return `cannot tell whether git ignores ${ARCHIVE_DIR}\\ in ${dir} (git check-ignore: ${r.error?.code || r.status}${r.stderr ? `, ${String(r.stderr).trim().split(/\r?\n/)[0].slice(0, 160)}` : ''}): nothing archived`;
}
export function applyArchive(plan, { log = () => {} } = {}) {
  const moved = [], skipped = [];
  const refused = archiveGuard(plan?.env || ENV);
  if (refused) { try { log(`task archive: refused: ${refused}`); } catch {} return { moved, skipped, refused }; }
  const nowMs = Date.parse(plan?.at) || Date.now(), ageMs = (Number(plan?.ageHours) || 48) * 3600000;
  const queued = plan?.env ? queuedTasks(plan.env) : new Set();
  for (const m of plan?.moves || []) {
    const skip = (why) => { skipped.push({ id: m.id, why }); try { log(`task archive: ${m.id} skipped: ${why}`); } catch {} };
    let lst = null;
    try { lst = fs.lstatSync(m.from); } catch {}
    if (!lst) { skip('gone from tasks\\'); continue; }
    if (!lst.isDirectory() || lst.isSymbolicLink()) { skip('not a plain folder'); continue; }
    if (queued.has(m.id)) { skip('in the merge queue'); continue; }
    // checked again: a task that opened again, a part that started, or a write since the plan keeps it here
    const r = stayReason(m.from, Math.max(nowMs, Date.now()), ageMs);
    if (r.why) { skip(r.why); continue; }
    if (new Date(r.touched).toISOString() !== m.touchedAt) { skip('touched since the plan'); continue; }
    if (fs.existsSync(m.to)) { skip(`already in ${ARCHIVE_DIR}\\${m.month}`); continue; }
    try { fs.mkdirSync(path.dirname(m.to), { recursive: true }); fs.renameSync(m.from, m.to); moved.push({ id: m.id, to: m.to }); }
    catch (e) { skip(LOCKED.has(e.code) ? `locked (${e.code})` : `move failed (${e.code || e.message})`); }
  }
  return { moved, skipped };
}

// ---------- the nightly pass (hq.mjs serve) ----------
const SELF = fileURLToPath(import.meta.url);
const clockOf = (at) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(at ?? '').trim()); return m && +m[1] <= 23 && +m[2] <= 59 ? [+m[1], +m[2]] : null; };
// the nightly pass's time the user picked (ARCHIVE_AT_VAR in env), or null when none is set or it is not HH:MM in range
export const archiveAt = (env = process.env) => (clockOf(env[ARCHIVE_AT_VAR]) ? String(env[ARCHIVE_AT_VAR]).trim() : null);
// The next at in local time (the user's zone, local-time.mjs nextLocalMs) after now, epoch ms, or null for an at that
// is not HH:MM in range. { zone } overrides the zone (tests).
export function nextArchiveAt(now = Date.now(), at = archiveAt(), { zone } = {}) {
  const c = clockOf(at);
  return c ? nextLocalMs(now, c[0], c[1], { zone }) : null;
}
export function runArchiveChild({ env = ENV, apply = true, timeoutMs = 20 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [SELF, 'archive', ...(apply ? ['--apply'] : []), '--json', '--env', env], { windowsHide: true, env: process.env, cwd: env });
    let out = '', err = '';
    const timer = setTimeout(() => { try { c.kill(); } catch {} }, timeoutMs);
    timer.unref?.();
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { err += e.message; });
    c.on('close', (code) => {
      clearTimeout(timer);
      let j = null;
      try { j = JSON.parse(out.trim().split(/\r?\n/).pop()); } catch {}
      resolve(j || { ok: false, error: (err || out || `exit ${code}`).trim().split('\n').pop().slice(0, 300) });
    });
  });
}
let nightly = null;
export function startNightlyArchive({ env = ENV, log = () => {}, active = () => true, at = archiveAt(), now = () => Date.now(), zone } = {}) {
  nightly?.stop();
  if (!clockOf(at)) { log(`task archive: no nightly pass (no time set: ${ARCHIVE_AT_VAR}=HH:MM in the server's environment sets one)`); return null; }
  let timer = null, running = null;
  const run = () => {
    if (running) return running;
    if (!active()) { log('task archive: skipped tonight, this server does not hold the dispatcher lock'); return Promise.resolve(null); }
    running = runArchiveChild({ env }).then((r) => {
      if (!r?.ok) log(`task archive: ${r?.error || 'the pass failed'}`);
      else log(`task archive: moved ${r.moved.length} ended task folder(s) to ${ARCHIVE_DIR}\\, skipped ${r.skipped.length}, ${r.left} left in tasks\\`);
      return r;
    }).finally(() => { running = null; });
    return running;
  };
  const arm = () => {
    const wait = Math.max(1000, nextArchiveAt(now(), at, { zone }) - now());
    timer = setTimeout(() => { run(); arm(); }, Math.min(wait, 2 ** 31 - 1));
    timer.unref?.();
  };
  arm();
  log(`task archive: nightly pass at ${at} ${zoneLabel(Date.now(), { zone })} (next ${new Date(nextArchiveAt(now(), at, { zone })).toISOString()})`);
  const me = { run, stop: () => { clearTimeout(timer); if (nightly === me) nightly = null; }, nextAt: () => nextArchiveAt(now(), at, { zone }) };
  return (nightly = me);
}

// ---------- CLI ----------
async function main(argv) {
  const [cmd, ...rest] = argv;
  const has = (f) => rest.includes(f);
  const ei = rest.indexOf('--env');
  const env = ei >= 0 && rest[ei + 1] ? path.resolve(rest[ei + 1]) : ENV;
  const bad = rest.filter((a, i) => !['--apply', '--json', '--env'].includes(a) && !(i > 0 && rest[i - 1] === '--env'));
  if (cmd !== 'archive' || bad.length) { console.error('usage: node tools/lib/task-index.mjs archive [--apply] [--json] [--env <state folder>]   (dry run without --apply)'); return 2; }
  const plan = planArchive(env, Date.now());
  const apply = has('--apply');
  const guard = archiveGuard(env);   // --apply refuses while it says why; a dry run says so too
  if (apply && guard) {
    if (has('--json')) console.log(JSON.stringify({ ok: false, refused: true, error: guard, env, tasks: plan.tasks, planned: plan.moves.length, moved: [] }));
    else console.error(`task archive: refused, nothing moved: ${guard}`);
    return 3;
  }
  const res = apply ? applyArchive(plan, { log: (m) => { if (!has('--json')) console.log(m); } }) : { moved: [], skipped: [] };
  if (apply && (res.moved.length || res.skipped.length)) {
    try {
      fs.mkdirSync(path.join(env, 'runtime'), { recursive: true });
      fs.appendFileSync(path.join(env, 'runtime', 'task-archive.jsonl'), JSON.stringify({ time: new Date().toISOString(), moved: res.moved.map((x) => ({ id: x.id, to: path.relative(env, x.to) })), skipped: res.skipped }) + '\n');
    } catch (e) { console.error(`task archive: record not written: ${e.message}`); }
  }
  const left = plan.tasks - res.moved.length;
  if (has('--json')) {
    console.log(JSON.stringify({ ok: true, dry: !apply, env, at: plan.at, ageHours: plan.ageHours, tasks: plan.tasks, planned: plan.moves.length, moved: res.moved.map((x) => x.id), skipped: res.skipped, kept: plan.kept, left, applyRefused: guard || null, moves: apply ? undefined : plan.moves.map((m) => ({ id: m.id, month: m.month, status: m.status, touchedAt: m.touchedAt })) }));
    return 0;
  }
  if (guard) console.log(`note: --apply would refuse: ${guard}`);
  console.log(`${plan.tasks} task folder(s) in ${path.join(env, 'tasks')}; ${plan.moves.length} ended and untouched for ${plan.ageHours} h or more`);
  for (const m of plan.moves) console.log(`  ${apply ? (res.moved.some((x) => x.id === m.id) ? 'moved  ' : 'skipped') : 'would move'} ${m.id} (${m.status}, last touched ${m.touchedAt.slice(0, 16)}) -> ${ARCHIVE_DIR}\\${m.month}\\`);
  for (const [why, n] of Object.entries(plan.kept).sort((a, b) => b[1] - a[1])) console.log(`  stays: ${String(n).padStart(4)}  ${why}`);
  console.log(apply ? `moved ${res.moved.length}, skipped ${res.skipped.length}; ${left} left in tasks\\` : 'dry run: nothing moved. Run again with --apply to move them.');
  return 0;
}
if (process.argv[1] && low(process.argv[1]) === low(SELF)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`task archive: ${e.message}`); process.exitCode = 1; });
