// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Server health, run inside the HQ server.
//   every server, every 60 s: runtime/health.json {time, pid, port, commit, diskCommit, workers, staleCode, disk}
//     (written only by the default-port server or a scratch HQ_ENV's server: writesLiveState); on the real HQ folder also the
//     loop fields and the caps {maxWorkers, maxBrowserParts, mode} (resources.mjs limits, the caps in force),
//     a `stale-code` event once per new disk HEAD that changes server code (no code reader in this build, so every new
//     disk HEAD counts as a change); at start one `hq-up` event (bootSelfCheck; none for a spare port on the real HQ folder)
//   every server, every 60 s (started by startHeartbeat): one row in runtime/health-history.jsonl
//     {time, availGB, commitPct, workers, claude, node, browsers, freeDiskGB}, rotated at 5 MB; a
//     `disk-low` warn event once per episode of C: under 15 GB free, `disk-ok` when it recovers
//   the GPU reader (startHealth): started once per process on the live server
//   GET and POST /api/v2/health/trip, the Health page's optional "Before a long run" group (tripView, tripRecheck,
//     handleTripApi at the end of this file), off unless the user config key longRunChecks is true: the cached lines
//     only, Recheck in the background
//   every time here (lines and log lines) is the user's local time: tools/lib/local-time.mjs (the
//     config key timeZone, else the machine's own zone), shown with the zone's short name or 'local'
//   (not in this build: the rights reader, the launcher's flags, the code reader and the long-run checks; the
//     stand-ins under the imports say what answers instead)
//   at start the server asks for its own rights once (readElevation, a stand-in here that answers unknown);
//     `elevated` in the heartbeat when known (the real HQ folder, or HQ_ELEVATED_FIELD=1 on a scratch HQ_ENV: elevatedFieldOn),
//     and elevationFlags from bootSelfCheck: elevated raises one high flag ELEVATED_TITLE (deduped while one is open), the
//     Health page's line comes from the heartbeat field (dashboard/lib/vm/health.js); a start with normal rights resolves
//     that flag and any open launcher flag (FALLBACK_FLAG_TITLE, TASK_FAILED_FLAG_TITLE; null in this build). One open flag
//     for HQ running elevated, not two: elevated, it folds an open launcher flag into its own
// Events are lines in runtime/events.jsonl (the shared contract, written by hqEvent in hq.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hqEvent, raiseFlag, resolveFlag } from '../hq.mjs';
import { ENV, IS_SCRATCH, REAL_ENV, PATHS, USER_CONFIG } from './config.mjs';   // USER_CONFIG: longRunChecks, read on every call
import { localStamp, zoneLabel } from './local-time.mjs';   // the user's local time
import { limits } from './resources.mjs';   // the caps in force for the heartbeat's caps
import { HQ_SERVER_PORT } from './ports.mjs';

// ---------- not in this build ----------
// The rights reader, the launcher's flags, the code reader and the long-run checks are not in this build. Each
// stand-in below answers the empty state, under the name the code here calls, so a later build swaps a stand-in back
// for its import line:
//   rights          unknown: no `elevated` heartbeat field, and no rights flag is raised, folded or resolved
//   launcher flags  none open (a test that injects an elevated reading gets one new flag per start, never a fold)
//   code reader     none: every new disk commit counts as a code change (a stale-code event once per disk HEAD)
//   long-run checks none cached: the "Before a long run" group answers no lines, even when it is on (see the end of
//                   this file)
const readElevation = () => ({ elevated: null, error: 'this build does not read them' });   // the boot line: "rights: unknown (this build does not read them); nothing flagged"
const ELEVATED_TITLE = 'Partwise runs with admin rights';   // this server's own flag (no launcher in this build shares it)
const ELEVATED_TITLE_OLD = null, FALLBACK_FLAG_TITLE = null, TASK_FAILED_FLAG_TITLE = null;   // no launcher flags
const openFlagTitled = () => null;
const openElevatedFlag = () => null;
const fallbackWhy = () => null;
const codeChanged = () => null;

const rt = (f) => path.join(ENV, 'runtime', f);
export const HEARTBEAT_MS = 60 * 1000;
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
// Windows refuses a rename onto a file a reader has open for a moment: retry briefly
function renameRetry(from, to) {
  for (let n = 0; ; n++) {
    try { fs.renameSync(from, to); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleepSync(5); }
  }
}
// a whole file at once: written to a tmp file, then renamed over the old one
function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  try { renameRetry(tmp, p); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}
const short = (sha) => (sha ? String(sha).slice(0, 7) : 'unknown');
// a time in a line: 'YYYY-MM-DD HH:MM' in the user's local time, then the zone's short name or 'local'
const localWords = (at = Date.now()) => `${localStamp(at)} ${zoneLabel(at)}`;

// ---------- heartbeat and boot self-check (every server, scratch ones included) ----------
// Free space on the drive that holds `dir` (the state folder): {freePct, freeBytes, totalBytes}, freePct
// rounded down (9.9% reads 9), or null when the OS does not answer.
export function diskFree(dir = ENV) {
  try {
    const s = fs.statfsSync(dir);
    const totalBytes = Number(s.blocks) * Number(s.bsize), freeBytes = Number(s.bavail) * Number(s.bsize);
    if (!(totalBytes > 0) || !Number.isFinite(freeBytes) || freeBytes < 0) return null;
    return { freePct: Math.floor((freeBytes / totalBytes) * 100), freeBytes, totalBytes };
  } catch { return null; }
}
// Scratch HQ_ENVs only (the demo): when the HQ_RESOURCES_FAKE file holds freeDiskPct (0 to 100) and freeDiskGB, the
// heartbeat's disk reading is that made-up pair, in diskFree's shape, instead of the drive the server runs on; null
// otherwise (no fake file, not scratch, or no usable freeDiskPct), so the real reading is taken as before.
export function fakeDiskFree(env = process.env, scratch = IS_SCRATCH) {
  const fake = fakeResources(env, scratch);
  const pct = fake ? num(fake.freeDiskPct) : null, gb = fake ? num(fake.freeDiskGB) : null;
  if (pct === null || pct <= 0 || pct > 100 || gb === null || gb < 0) return null;
  const freeBytes = Math.round(gb * 2 ** 30);
  return { freePct: Math.floor(pct), freeBytes, totalBytes: Math.round(freeBytes / (pct / 100)) };
}
// Live state (a spare-port server from the live folder must never overwrite it): runtime/health.json
// and the shared server token file in the state folder belong to the live server on the default port, or to a scratch HQ_ENV's
// own server (any port). Any other server (a spare port started from the live folder or a worktree) writes neither;
// it keeps the per-port server token file in the state folder, which the partwise task command (cli.mjs) reads. Used
// by startHeartbeat below and by placeToken in hq.mjs serve.
export const LIVE_PORT = HQ_SERVER_PORT;   // tools/lib/ports.mjs, the default server port
export function writesLiveState({ port, scratch = IS_SCRATCH } = {}) {
  return !!scratch || Number(port) === LIVE_PORT;
}
// the caps in force, {maxWorkers, maxBrowserParts, mode} from resources.mjs limits (the night or
// vacation cap while a mode is on), for the HQ server card's "Workers: 4 (vacation cap)" line; null if it cannot be read.
// In health.json on the real HQ folder; a scratch HQ_ENV only with HQ_CAPS_FIELD=1, so a test of the heartbeat's exact
// keys there sees only the base keys (as with HQ_LOOP_FIELDS).
export const capsFieldOn = (scratch = IS_SCRATCH) => !scratch || process.env.HQ_CAPS_FIELD === '1';
export function capsInForce() {
  try { const l = limits(); return { maxWorkers: l.maxWorkers, maxBrowserParts: l.maxBrowserParts, mode: l.mode }; } catch { return null; }
}
// the heartbeat's `elevated` and the boot flags, on the real HQ folder; a scratch HQ_ENV only with HQ_ELEVATED_FIELD=1
// (the same suites assert the heartbeat's exact keys, and a test runner may itself be elevated)
export const elevatedFieldOn = (scratch = IS_SCRATCH) => !scratch || process.env.HQ_ELEVATED_FIELD === '1';
// This server's flag title. ELEVATED_TITLE_OLD (null in this build) is an older title of the same flag: a flag still open
// with it dedupes an elevated start, and a start with normal rights resolves it
export { ELEVATED_TITLE };

// runtime/health.json now and every everyMs, written atomically, only when writesLiveState({ port, scratch });
// otherwise each tick still runs (stale-code event, history) but writes no health.json. staleCode: both SHAs
// known and different, and the commits between them change a file the server loads (changed(commit, disk); the default
// codeChanged is a stand-in that knows no files, so every new disk HEAD counts); a `stale-code` event (warn) once per new disk HEAD, not every
// minute. disk: diskFree.
// history: also start the health history sampler (startHistory below) with the same workers;
// on by default with real timers, off when a test injects its own.
// The previous server's last heartbeat, read once per file before this server's first write of it (bootSelfCheck,
// then startHeartbeat's first beat): { time, pid, port }, or null when there was none or the file already carries this
// process's own heartbeat. No module of this build reads the answer.
const PREV_BEAT = new Map();
export function previousHeartbeat({ file = rt('health.json') } = {}) {
  if (!PREV_BEAT.has(file)) {
    const p = readJson(file, null);
    PREV_BEAT.set(file, p && Number.isFinite(Date.parse(p.time)) && Number(p.pid) !== process.pid ? { time: p.time, pid: p.pid ?? null, port: p.port ?? null } : null);
  }
  return PREV_BEAT.get(file);
}
export function startHeartbeat({ port, commit = null, diskCommit = () => null, workers = () => 0, free = () => fakeDiskFree() ?? diskFree(ENV), log = () => {}, everyMs = HEARTBEAT_MS, timers = globalThis, history = timers === globalThis, scratch = IS_SCRATCH, changed = codeChanged, elevation = readElevation } = {}) {
  const live = writesLiveState({ port, scratch });
  previousHeartbeat();   // the previous server's heartbeat, kept before this one's first beat overwrites it
  if (!live) log(`heartbeat: port ${port} is not the default Partwise port ${LIVE_PORT} and ${ENV} is not a scratch HQ_ENV, so runtime/health.json is left alone`);
  const hist = history ? startHistory({ workers, log }) : null;
  const warned = new Set();
  // this server's own rights, read once (whoami /groups); the field only where it is on, and only when known
  let elevated = null;
  if (elevatedFieldOn(scratch)) { try { const e = elevation(); elevated = typeof e?.elevated === 'boolean' ? e.elevated : null; } catch { elevated = null; } }
  const beat = () => {
    let disk = null, n = 0, space = null;
    try { disk = diskCommit() || null; } catch {}
    try { n = Number(workers()) || 0; } catch {}
    try { space = free() || null; } catch {}
    let staleCode = false;
    if (commit && disk && disk !== commit) { try { staleCode = changed(commit, disk)?.changed !== false; } catch { staleCode = true; } }
    const h = { time: new Date().toISOString(), pid: process.pid, port, commit: commit || null, diskCommit: disk, workers: n, staleCode, disk: space };
    if (loopFieldsOn(scratch)) Object.assign(h, loopFields());   // eventLoopLagMs, rssMB, phasesMs, spawnsPerMin (loop-health.mjs)
    if (capsFieldOn(scratch)) { const caps = capsInForce(); if (caps) h.caps = caps; }   // the caps in force
    if (elevated !== null) h.elevated = elevated;   // true when this server runs with admin rights (the Health line reads it)
    if (live) try { writeJson(rt('health.json'), h); } catch (e) { log(`heartbeat not written: ${e.message}`); }
    if (staleCode && !warned.has(disk)) {
      warned.add(disk);
      hqEvent({ type: 'stale-code', level: 'warn', text: `Partwise runs ${short(commit)} but the code on disk is at ${short(disk)}; restart Partwise to run it`, commit, diskCommit: disk });
      log(`stale code: running ${short(commit)}, disk ${short(disk)}`);
    }
    return h;
  };
  beat();
  const timer = timers.setInterval(beat, everyMs);
  timer?.unref?.();
  return { beat, live, history: hist, stop: () => { timers.clearInterval(timer); hist?.stop(); } };
}

// ---------- health history and the disk warning ----------
// Every 60 s one row {time, availGB, commitPct, workers, claude, node, browsers, freeDiskGB} appended
// to runtime/health-history.jsonl. availGB is os.freemem; everything else comes from the shared reading
// (sysread.mjs: one PowerShell per 60 s at most for this file and resources.mjs; 15 s
// timeout; a tick takes a new one when the last is READING_MAX_AGE_MS, 55 s, old and the 60 s gap allows):
// commitPct from Win32_OperatingSystem, process counts from its Win32_Process rows, C: free space from
// Win32_LogicalDisk. A reading that fails is null. At 5 MB the file is renamed to
// health-history.1.jsonl (one old file kept, the one before it is dropped).
// Scratch HQ_ENVs only: HQ_RESOURCES_FAKE names a JSON file {availGB, commitPct, freeDiskGB} (also
// claude, node, browsers) re-read every tick and used instead of the real readings (no PowerShell);
// HQ_HEALTH_HISTORY_MS replaces the 60 s tick. Both are ignored for the real HQ folder.
// on the real HQ folder (loopFieldsOn) a row also carries LOOP_ROW_KEYS {lagP99, lagMax, rssMB, spawnsPerMin}.
import { loopFieldsOn, loopFields, loopRow, LOOP_ROW_KEYS } from './loop-health.mjs';
import { reading, TIMEOUT_MS as SYSREAD_TIMEOUT_MS, startGpu, gpuView } from './sysread.mjs';   // the shared reading and the GPU reader
export const HISTORY_MS = 60 * 1000;
export const READING_MAX_AGE_MS = 55 * 1000;
export const HISTORY_MAX_BYTES = 5 * 1024 * 1024;
export const HISTORY_HOURS = 24;
export const DISK_LOW_GB = 15;
export const HISTORY_KEYS = ['time', 'availGB', 'commitPct', 'workers', 'claude', 'node', 'browsers', 'freeDiskGB'];
export const CIM_TIMEOUT_MS = SYSREAD_TIMEOUT_MS;   // the shared reading's PowerShell timeout (15 s)
export const historyFile = (old = false) => rt(old ? 'health-history.1.jsonl' : 'health-history.jsonl');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, d) => (num(v) === null ? null : Math.round(v * 10 ** d) / 10 ** d);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

export function historyEveryMs(env = process.env, scratch = IS_SCRATCH) {
  const n = Number(env.HQ_HEALTH_HISTORY_MS);
  return scratch && Number.isFinite(n) && n > 0 ? n : HISTORY_MS;
}
// The fake readings, or null when there are none (not scratch, or HQ_RESOURCES_FAKE unset). An
// unreadable file reads as {} (no fake values, still no PowerShell).
export function fakeResources(env = process.env, scratch = IS_SCRATCH) {
  if (!scratch || !env.HQ_RESOURCES_FAKE) return null;
  const j = readJson(env.HQ_RESOURCES_FAKE, null);
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}

// the process counts of the shared reading's Win32_Process rows (null without rows). Browsers:
// chrome-headless-shell, plus chrome and msedge started with --headless (test browsers, never the user's own windows).
export function countsOf(procs) {
  if (!Array.isArray(procs) || !procs.length) return { claude: null, node: null, browsers: null };
  let claude = 0, node = 0, browsers = 0;
  for (const p of procs) {
    const n = String(p?.name || '').toLowerCase();
    if (n === 'claude.exe') claude++;
    else if (n === 'node.exe') node++;
    if (n === 'chrome-headless-shell.exe' || ((n === 'chrome.exe' || n === 'msedge.exe') && /--headless/i.test(String(p?.commandLine || '')))) browsers++;
  }
  return { claude, node, browsers };
}
// The six readings of a history row (everything but time and workers).
export async function readResources({ env = process.env, scratch = IS_SCRATCH } = {}) {
  const fake = fakeResources(env, scratch);
  if (fake) return { availGB: num(fake.availGB) ?? round(os.freemem() / 2 ** 30, 2), commitPct: num(fake.commitPct), claude: num(fake.claude), node: num(fake.node), browsers: num(fake.browsers), freeDiskGB: num(fake.freeDiskGB) };
  const r = process.platform === 'win32' ? await reading({ maxAgeMs: READING_MAX_AGE_MS }).catch(() => null) : null;   // the shared reading
  const c = countsOf(r?.procs);
  return {
    availGB: round(os.freemem() / 2 ** 30, 2),
    commitPct: num(r?.mem?.commitPct) === null ? null : round(r.mem.commitPct, 1),
    claude: count(c.claude), node: count(c.node), browsers: count(c.browsers),
    freeDiskGB: num(r?.freeDiskGB?.C) === null ? null : round(r.freeDiskGB.C, 1),
  };
}

// Append one row; a file already at 5 MB becomes health-history.1.jsonl first.
export function appendHistory(row) {
  const f = historyFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let size = 0;
  try { size = fs.statSync(f).size; } catch {}
  if (size >= HISTORY_MAX_BYTES) renameRetry(f, historyFile(true));
  fs.appendFileSync(f, JSON.stringify(row) + '\n');
}
// Parsed rows per file, re-read only when its size or mtime changed (the dashboard polls the route).
const histCache = new Map();
function historyRows(f) {
  let st;
  try { st = fs.statSync(f); } catch { histCache.delete(f); return []; }
  const c = histCache.get(f);
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.rows;
  let text = '';
  try { text = fs.readFileSync(f, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (j && typeof j === 'object' && !Array.isArray(j) && Number.isFinite(Date.parse(j.time))) rows.push(Object.fromEntries([...HISTORY_KEYS, ...LOOP_ROW_KEYS.filter((k) => k in j)].map((k) => [k, j[k] ?? null])));
    } catch {}
  }
  histCache.set(f, { size: st.size, mtimeMs: st.mtimeMs, rows });
  return rows;
}
// Rows of the `hours` up to now across both files, oldest first; blank, bad and timeless lines skipped.
export function readHistory({ hours = HISTORY_HOURS, now = Date.now() } = {}) {
  const from = now - hours * 3600 * 1000;
  return [...historyRows(historyFile(true)), ...historyRows(historyFile())].filter((r) => { const t = Date.parse(r.time); return t >= from && t <= now; });
}
const lastRow = () => historyRows(historyFile()).at(-1) || historyRows(historyFile(true)).at(-1) || null;

// The sampler: one per process (a second start replaces the first). Each tick reads, decides the
// disk event, then appends the row; a tick still waiting on PowerShell makes the next one skip.
// The disk episode carries over a restart: it starts from the last row on disk.
let sampler = null;
export function startHistory({ workers = () => 0, log = () => {}, everyMs = historyEveryMs() } = {}) {
  sampler?.stop();
  const last = lastRow();
  let low = num(last?.freeDiskGB) !== null && last.freeDiskGB < DISK_LOW_GB;
  let busy = false;
  const tick = async () => {
    if (busy) return null;
    busy = true;
    try {
      const time = new Date().toISOString();
      const r = await readResources();
      let n = 0;
      try { n = Number(workers()) || 0; } catch {}
      const row = { time, availGB: r.availGB, commitPct: r.commitPct, workers: n, claude: r.claude, node: r.node, browsers: r.browsers, freeDiskGB: r.freeDiskGB };
      if (loopFieldsOn(IS_SCRATCH)) Object.assign(row, loopRow());
      if (row.freeDiskGB !== null) {
        const isLow = row.freeDiskGB < DISK_LOW_GB;
        if (isLow && !low) {
          hqEvent({ type: 'disk-low', level: 'warn', text: `C: has ${row.freeDiskGB} GB free, under ${DISK_LOW_GB} GB: the page file needs room, free up space on C:` });
          log(`disk low: C: ${row.freeDiskGB} GB free`);
        } else if (!isLow && low) {
          hqEvent({ type: 'disk-ok', level: 'info', text: `C: is back to ${row.freeDiskGB} GB free (${DISK_LOW_GB} GB or more)` });
          log(`disk ok: C: ${row.freeDiskGB} GB free`);
        }
        low = isLow;
      }
      appendHistory(row);
      return row;
    } catch (e) { log(`health history: ${e.message}`); return null; }
    finally { busy = false; }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  const me = { tick, everyMs, stop: () => { clearInterval(timer); if (sampler === me) sampler = null; } };
  sampler = me;
  return me;
}

// Parts on disk with status running (tasks/<id>/parts/<n>/status.json of unfinished tasks): the ones
// the dispatcher re-queues and resumes after a restart. Read before it does.
function runningParts() {
  const root = path.join(ENV, 'tasks');
  let n = 0;
  for (const id of (() => { try { return fs.readdirSync(root); } catch { return []; } })()) {
    if (['done', 'failed', 'cancelled'].includes(readJson(path.join(root, id, 'task.json'), null)?.status)) continue;
    for (const p of (() => { try { return fs.readdirSync(path.join(root, id, 'parts')); } catch { return []; } })()) {
      if (readJson(path.join(root, id, 'parts', p, 'status.json'), null)?.status === 'running') n++;
    }
  }
  return n;
}
// Call once the port is ours, before the first heartbeat and before the dispatcher starts: reads the
// previous runtime/health.json and the running parts now, then (next turn of the event loop, so the
// caller can start its dispatcher first) asks dispatching whether this server dispatches and appends
// one `hq-up` event { commit, downSec, resumed }. downSec: now minus the previous heartbeat, null when
// there is none; resumed: the running parts, 0 when this server does not dispatch. Resolves to the event.
// A spare port served from the real HQ folder (liveFolder) is not an HQ
// restart, so it appends no `hq-up` to the live log; it logs one line and resolves null. The live port, a
// scratch HQ_ENV and a helper worktree's own folder keep their `hq-up`.
// From bootSelfCheck (the live port, or a scratch HQ_ENV with HQ_ELEVATED_FIELD=1): the server's own rights
// once. Elevated: one high flag ELEVATED_TITLE (seat hq; deduped while one with that title, or ELEVATED_TITLE_OLD, is
// open, so a restart that stays elevated adds no second line) and one log line; the Health page shows the same words from
// the heartbeat's `elevated`. One open flag for HQ running elevated, not two: an open FALLBACK_FLAG_TITLE
// flag (a launcher's "HQ may be elevated"; this build has no launcher, so the title is null) is the same cause, so it
// is resolved into this server's flag (folded, by hq, with the time), and a flag raised now carries its first sentence
// (fallbackWhy, a stand-in here). A
// flag that could not be raised folds nothing: the launcher's then stays the open one. Normal rights: every open
// ELEVATED_TITLE, ELEVATED_TITLE_OLD, FALLBACK_FLAG_TITLE or TASK_FAILED_FLAG_TITLE flag is resolved (by hq, with the
// time), so a restart with normal rights clears the warning by itself. Unknown rights (the readElevation stand-in):
// one log line, nothing raised or resolved.
// -> { elevated, raised: id | null, deduped: id | null, resolved: [ids], folded: [ids], error }
export function elevationFlags({ port, elevation = readElevation, raise = raiseFlag, resolve = resolveFlag, log = () => {}, scratch = IS_SCRATCH, flagsFile = PATHS.flags, now = Date.now() } = {}) {
  const out = { elevated: null, raised: null, deduped: null, resolved: [], folded: [], error: null };
  if (!elevatedFieldOn(scratch)) return out;
  let e = null;
  try { e = elevation(); } catch (err) { out.error = err?.message || String(err); }
  out.elevated = typeof e?.elevated === 'boolean' ? e.elevated : null;
  if (out.elevated === null) { log(`rights: unknown (${e?.error || out.error || 'no reading'}); nothing flagged`); return out; }
  if (out.elevated) {
    const fallback = openFlagTitled(FALLBACK_FLAG_TITLE, flagsFile);
    const open = openElevatedFlag(flagsFile);
    if (open) { out.deduped = open.id; log(`rights: this server runs with admin rights (${e.sid || e.level}); the high flag ${open.id} is already open`); }
    else {
      const how = fallback ? fallbackWhy(fallback.detail) : null;
      const detail = `This Partwise server (pid ${process.pid}, port ${port}) runs at ${e.level === 'system' ? 'System' : 'High'} integrity (whoami /groups: ${e.sid || e.level}), so every seat run under it has admin rights, with only the guard between a seat and a system change. Stop it and start it again from a normal window (node bin/partwise.mjs start keeps that window's normal rights). Never start Partwise from a window opened with "Run as administrator".${how ? ` How it started (the launcher's flag ${fallback.id}, folded into this one): ${how}` : ''}`;
      try { out.raised = raise({ seat: 'hq', severity: 'high', title: ELEVATED_TITLE, detail }); log(`rights: this server runs with admin rights (${e.sid || e.level}); raised the high flag ${out.raised}: ${ELEVATED_TITLE}`); }
      catch (err) { out.error = err?.message || String(err); log(`rights: this server runs with admin rights, but the flag could not be raised: ${out.error}`); return out; }
    }
    const into = out.deduped || out.raised;
    if (!into) return out;
    for (let f = fallback, n = 0; f && n < 20 && !out.folded.includes(f.id); f = openFlagTitled(FALLBACK_FLAG_TITLE, flagsFile), n++) {
      try { const r = resolve(f.id, 'hq', `Partwise started with admin rights at ${localWords(now)} (whoami /groups: ${e.sid || e.level}): folded into ${into}, the server's own flag for the same cause, which stays open until a start with normal rights`); if (!r) break; out.folded.push(f.id); }
      catch (err) { out.error = err?.message || String(err); break; }
    }
    if (out.folded.length) log(`rights: one open flag for Partwise running elevated: folded ${out.folded.join(', ')} ("Partwise may be elevated") into ${into}`);
    return out;
  }
  for (const title of [ELEVATED_TITLE, ELEVATED_TITLE_OLD, FALLBACK_FLAG_TITLE, TASK_FAILED_FLAG_TITLE]) {   // HQ started, with normal rights: "may be elevated" and "could not start" are stale too
    for (let open = openFlagTitled(title, flagsFile), n = 0; open && n < 20; open = openFlagTitled(title, flagsFile), n++) {
      try { const r = resolve(open.id, 'hq', `Partwise started with normal rights at ${localWords(now)} (whoami /groups: ${e.sid || e.level})`); if (!r) break; out.resolved.push(open.id); }
      catch (err) { out.error = err?.message || String(err); break; }
    }
  }
  if (out.resolved.length) log(`rights: this server runs with normal rights (${e.sid || e.level}); resolved ${out.resolved.join(', ')}`);
  return out;
}
export function bootSelfCheck({ port, commit = null, dispatching = () => false, log = () => {}, liveFolder = path.resolve(ENV).toLowerCase() === path.resolve(REAL_ENV).toLowerCase(), elevation = readElevation, raise = raiseFlag, resolve = resolveFlag, scratch = IS_SCRATCH } = {}) {
  if (liveFolder && Number(port) !== LIVE_PORT) { log(`hq-up: port ${port} is a spare port on the real state folder ${ENV}, so no hq-up event`); return Promise.resolve(null); }
  previousHeartbeat();   // kept here, before the first heartbeat overwrites it
  const prev = readJson(rt('health.json'), null);
  const last = Date.parse(prev?.time);
  const downSec = Number.isFinite(last) ? Math.max(0, Math.round((Date.now() - last) / 1000)) : null;
  const running = runningParts();
  return new Promise((resolveEv) => setImmediate(async () => {
    let dispatches = false;
    try { dispatches = !!(await dispatching()); } catch {}
    const resumed = dispatches ? running : 0;
    const text = `Partwise up on port ${port} at ${short(commit)}: down ${downSec === null ? 'unknown (no earlier heartbeat)' : `${downSec} s`}, resumed ${resumed} part(s)`;
    const ev = hqEvent({ type: 'hq-up', level: 'info', text, commit, downSec, resumed });
    log(text);
    try { elevationFlags({ port, elevation, raise, resolve, log, scratch }); } catch (e) { log(`rights: the elevation check failed: ${e?.message || e}`); }   // the server's own rights, once
    resolveEv(ev);
  }));
}

// ---------- the GPU reader ----------
// Only the live server (the default port) starts it. A scratch HQ_ENV never does unless HQ_HEALTH=1 asks for it.
// On the real HQ folder (or with HQ_GPU=1) it starts the GPU reader (sysread.mjs startGpu: one long-lived
// nvidia-smi), which the overview route reads (api/overview.mjs gpuView); a scratch HQ_ENV with HQ_HEALTH=1 starts no
// nvidia-smi. Once per process: a second start returns the first one's answer.
let HEALTH = null;
export function startHealth({ log = () => {} } = {}) {
  if (IS_SCRATCH && process.env.HQ_HEALTH !== '1') { log('health checks off: scratch HQ_ENV'); return false; }
  if (HEALTH) return HEALTH;
  if (!IS_SCRATCH || process.env.HQ_GPU === '1') { try { log(startGpu() ? 'GPU reader: nvidia-smi started (one line a minute)' : `GPU reader not started: ${gpuView()?.why || 'unknown'}`); } catch (e) { log(`GPU reader: ${e.message}`); } }
  return (HEALTH = { started: true });
}

// ---------- Before a long run (optional, off by default; GET and POST /api/v2/health/trip) ----------
// The Health page's optional "Before a long run" group: read-only checks of the machine HQ runs on that a long
// unattended run depends on (for example, whether the machine may sleep or restart in the middle of a run), as the
// checks module last cached them (none in this build: see the stand-in below). Not every machine needs them, so the
// group is off unless the user config key longRunChecks (LONG_RUN_KEY) is true, read on every call (longRunOn); config.mjs
// reads the config file once, at start. hq.mjs hands TRIP_ROUTE here after its token and Origin checks.
//   longRunOn({ cfg })                true only when cfg.longRunChecks is true (cfg: the user config, USER_CONFIG)
//   tripView({ env, read, log, cfg }) the GET answer: { enabled, at, running, startedAt, lines: [{ key, label, ok, text,
//                                      fix, elevated }] }. enabled is longRunOn. Off: at null and lines [], no cache read
//                                      and no read started (running and startedAt still say whether one runs). On: from
//                                      cachedTripChecks only (one small file; no process, no read); at null and lines []
//                                      while nothing is cached, and then one read starts in the background, once per HQ
//                                      folder for this server, never on every load (a read that left no cache does not
//                                      start another; Recheck does). A cache of any age is shown as it is, with its at.
//   tripRecheck({ env, read, log, cfg })  Recheck: tripChecks({ force: true }) in the background, off the request; answers
//                                      at once { ok: true, action: 'recheck', started, running: true, startedAt }; started
//                                      false: a read was running already, and that read answers. Off: no read, and
//                                      { ok: false, action: 'recheck', started: false, running, startedAt, error }
//   handleTripApi(req, res, body, { send, log, env, read, cfg })   GET; POST {"action": "recheck"} only (400
//                                      otherwise), and while the group is off 409 { error: LONG_RUN_OFF }, which names
//                                      the key; 405 for any other method
// Nothing here runs a fix: a red line's fix is only a command, for the user to run.
// read: the read to start (tests pass doubles); by default tripChecks with its exec probe on the exec helper thread
// (data-worker.mjs execFileOff, as the shared reading does), so its programs start off the server's event loop
// and count in spawnsPerMin. A scratch HQ folder with HQ_TRIP_FAKE_EXEC (fakeExecFile) keeps the fake.
// The checks module is not in this build: the stand-in below has no lines and no cache, and its read finds nothing, so GET
// answers lines [] with at null, on or off, and Recheck (on) starts a read that ends at once with nothing cached.
const trip = { TRIP_LINES: [], cachedTripChecks: () => null, fakeExecFile: () => false, tripChecks: async () => null };
import { countSpawn } from './loop-health.mjs';
export const TRIP_ROUTE = '/api/v2/health/trip';
export const LONG_RUN_KEY = 'longRunChecks';
export const LONG_RUN_OFF = `The "Before a long run" checks are off: set "${LONG_RUN_KEY}": true in your user config (config/partwise.local.json) and restart Partwise to turn them on.`;
export const longRunOn = ({ cfg = USER_CONFIG } = {}) => cfg?.[LONG_RUN_KEY] === true;
export const TRIP_ELEVATED = ' (fix in an elevated PowerShell)';   // the words that end a red line whose fix needs elevation
const tripLabels = new Map(trip.TRIP_LINES);
const tripRuns = new Map();      // HQ folder -> the read this server started and has not finished { force, startedAt, promise }
const tripKicked = new Set();    // HQ folders whose one background read for an empty cache this server has started
const tripKey = (env) => path.resolve(env).toLowerCase();

// The checks' exec probe on the exec helper thread: { code, stdout, stderr, error }, error ENOENT for a missing
// program and ETIMEDOUT for one killed at the timeout
export async function tripExecOff(cmd, args, { timeout = 15000 } = {}) {
  const { execFileOff } = await import('./data-worker.mjs');
  const r = await execFileOff(cmd, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, { count: countSpawn });
  if (!r.error) return { code: 0, stdout: r.stdout, stderr: r.stderr, error: null };
  if (typeof r.code === 'number') return { code: r.code, stdout: r.stdout, stderr: r.stderr, error: null };
  return { code: 1, stdout: r.stdout, stderr: r.stderr, error: r.code === 'ENOENT' || /\bENOENT\b/.test(r.error) ? 'ENOENT' : r.code ? String(r.code) : 'ETIMEDOUT' };
}
const tripRead = ({ env, force }) => trip.tripChecks({ env, force, ...(trip.fakeExecFile(env) ? {} : { probes: { exec: tripExecOff } }) });

function startTripRead(env, { force = false, read = tripRead, log = () => {} } = {}) {
  const k = tripKey(env);
  const busy = tripRuns.get(k);
  if (busy) return { started: false, run: busy };
  const run = { force, startedAt: new Date().toISOString(), promise: null };
  tripRuns.set(k, run);
  run.promise = Promise.resolve()
    .then(() => read({ env, force }))
    .catch((e) => { log(`before a long run: the read failed: ${String(e?.message || e).slice(0, 200)}`); return null; })
    .finally(() => { if (tripRuns.get(k) === run) tripRuns.delete(k); });
  return { started: true, run };
}

export function tripView({ env = ENV, read = tripRead, log = () => {}, cfg = USER_CONFIG } = {}) {
  const k = tripKey(env);
  if (!longRunOn({ cfg })) { const run = tripRuns.get(k) || null; return { enabled: false, at: null, running: !!run, startedAt: run ? run.startedAt : null, lines: [] }; }
  const c = trip.cachedTripChecks({ env });
  if (!c && !tripKicked.has(k)) { tripKicked.add(k); startTripRead(env, { read, log }); }
  const run = tripRuns.get(k) || null;
  const lines = c ? c.lines.map((l) => ({ key: l.key, label: tripLabels.get(l.key) || l.key.replace(/^trip:/, ''), ok: l.ok, text: l.text, fix: l.ok ? null : l.fix, elevated: !l.ok && l.text.endsWith(TRIP_ELEVATED) })) : [];
  return { enabled: true, at: c ? c.at : null, running: !!run, startedAt: run ? run.startedAt : null, lines };
}

export function tripRecheck({ env = ENV, read = tripRead, log = () => {}, cfg = USER_CONFIG } = {}) {
  if (!longRunOn({ cfg })) { const run = tripRuns.get(tripKey(env)) || null; return { ok: false, action: 'recheck', started: false, running: !!run, startedAt: run ? run.startedAt : null, error: LONG_RUN_OFF }; }
  const { started, run } = startTripRead(env, { force: true, read, log });
  return { ok: true, action: 'recheck', started, running: true, startedAt: run.startedAt };
}

export function handleTripApi(req, res, body, { send, log = () => {}, env = ENV, read = tripRead, cfg = USER_CONFIG } = {}) {
  if (req.method === 'GET') return void send(res, 200, tripView({ env, read, log, cfg }));
  if (req.method !== 'POST') return void send(res, 405, { error: `${req.method} not allowed on ${TRIP_ROUTE}: use GET or POST` });
  const ok = !!body && typeof body === 'object' && !Array.isArray(body) && body.action === 'recheck' && Object.keys(body).length === 1;
  if (!ok) return void send(res, 400, { error: 'body must be {"action": "recheck"}: Recheck is the only action here' });
  const r = tripRecheck({ env, read, log, cfg });
  if (!r.ok) { log(`before a long run: Recheck refused, the group is off (${LONG_RUN_KEY})`); return void send(res, 409, { error: r.error }); }
  log(`before a long run: Recheck ${r.started ? 'started a read' : 'joined the read already running'}`);
  return void send(res, 200, r);
}
// Tests: forget the reads and the first-load starts of this process
export const tripInternals = { reset: () => { tripRuns.clear(); tripKicked.clear(); }, running: (env = ENV) => tripRuns.get(tripKey(env)) || null };
