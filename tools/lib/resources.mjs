// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Resource guard for the run-slot pool: the run-slot count K, memory admission, the disk reading and the
// pressure brake. tools/lib/slots.mjs is the one place a run start asks for room: it takes K from here, then asks the
// limit reader, the memory gate (admission) and the disk gate (diskGate), in that order, then for a free slot. Nothing
// here starts or picks a run; the brake alone stops one, under sustained memory pressure.
//
// The run-slot count
//   RUN_SLOTS_DEFAULT (5), RUN_SLOTS_MIN (1), RUN_SLOTS_MAX (16)
//   slotCount(cfg)          -> K: cfg.runSlots when it is a whole number from 1 to 16, else 5 (a bad value keeps the
//                              default). Pure; cfg defaults to the config (config.mjs USER_CONFIG).
//   slotOrigin(cfg)         -> who set K, in words: 'runSlots in the config', or 'the default' (with why when the config
//                              holds a bad value). Pure.
//   diskFloorOf(cfg)        -> the disk floor in GB: cfg.diskFloorGB when it is a number above 0 and at most 4096, else
//                              disk-floor.mjs FLOOR_GB (15). Pure.
//   limits({env})           -> {maxWorkers, minFreeGB, maxCommitPct, mode}. maxWorkers is K, from the config key runSlots
//                              (read once per process with the config; _internals.setConfig in tests). minFreeGB and
//                              maxCommitPct are read live from <state>/runtime/hq-config.json "resources" (defaults 6 and
//                              80). mode is runtime/modes.json "active" (day, night or vacation), shown only: no mode
//                              changes K. env: a state folder whose runtime/ to read instead of HQ_ENV's.
//   shortRunSlots({env})    -> the short-run slots, the room for critic and judge runs that have none of their own:
//                              hq-config resources.shortRunSlots, a whole number from 0 to SHORT_SLOTS_MAX (3), else
//                              SHORT_SLOTS (1). Read live, the same in every mode.
//   capOrigin({env})        -> {maxWorkers, mode, by, note}: K, the mode shown, who set K (slotOrigin) and note null, for
//                              the wait lines that name the cap. Never throws.
// Memory
//   readMemory({maxAgeMs})  -> {availGB, commitPct, headroomGB, at, unreadable}: availGB is os.freemem / 2**30 now;
//                              commitPct and headroomGB come from the shared reading (sysread.mjs peek), null while unknown
//                              (this build has no commit query of its own: empty-state.mjs CIM_COMMAND is ''). Cached 15 s.
//                              unreadable: '' or why no figure could be taken (availGB is then null); such a sample is
//                              never cached. A sample whose shared reading is 60 s old or more asks for a new one in the
//                              background (the 60 s gap holds).
//   refreshMemory()         a Promise of a sample whose shared reading is under 60 s old (one PowerShell at most)
//   invalidateMemory()      drops the cached sample and asks for a new shared reading (proctree.mjs calls it after a run
//                              end that killed processes): the next sample takes os.freemem after the kill.
//   admission({part, task, jobs, loadPart}) -> '' or why no run may start now, the memory gate, in this order:
//                              - the sample cannot be read: WAIT_MEMORY plus why (fail closed)
//                              - the brake hold: a part the brake stopped 3 times in this episode gets WAIT_BRAKE_HELD
//                              - low memory: exactly WAIT_MEMORY while availGB < minFreeGB, or the headroom is under its
//                                floor, or (the headroom unknown) commitPct > maxCommitPct. The first refusal opens a
//                                low-memory episode (one memory-wait event and one digest line). While it is open, starts
//                                need availGB over minFreeGB plus 1 GB and come at most one per 60 s, paced by the newest
//                                start of the runs seen in jobs (a short run that already ended still counts, a stopped
//                                run does not); it ends (memory-ok) once memory held over that line for 60 s since the
//                                newest start. Normal starts are unpaced.
//                              - the commit gate: commitWait below, with the headroom known
//                              An error inside answers WAIT_MEMORY plus 'the memory check failed' (fail closed); it never
//                              throws. task: the part's task id (its status.json has none).
//   commitWait(mem, lim)    -> '' or the commit gate's refusal: commitPct over maxCommitPct holds every new run, naming
//                              the gate and its reading. It opens no episode and writes no event; running runs finish.
// Disk
//   readDisk({dir})         -> {freeGB, unreadable}: free space on the volume that holds dir (default the state folder),
//                              by fs.statfsSync on dir or its nearest existing parent. unreadable: '' or why.
//   diskGate({floorGB, dir}) -> '' or why no run may start: free space under the floor (disk-floor.mjs diskWait decides,
//                              so the floor itself admits), or the free space cannot be read (fail closed).
// The pressure brake
//   startBrake({jobs, loadPart, log}), stopBrake, brakeTick(now), brakeState: every 10 s (unref timer; a tick starts no
//                              process: os.freemem now and the shared reading's commit figures, which only a sample under
//                              pressure asks to renew early) under 2 GB available (or under the headroom floor, or commit
//                              over 90% while the headroom is unknown) held for 60 s stops the most recently started run
//                              through dispatch's own stop path (job.paused, then kill); its done handler re-queues it with
//                              its session, worktree and outputs kept. One run per window. One reading back over the line
//                              does not restart the window: 20 s (two ticks) without pressure does. A stop still needs a
//                              reading under the line, and an unreadable sample counts as no pressure: it stops nothing.
//                              Stops are kept per run key task/part/kind (a resumed run is a new job with the same
//                              key). A key stopped in the last 15 min is not the first pick while another run can stop:
//                              the newest run neither backed off nor a steward or merge run, then the newest steward or
//                              merge run not backed off, then the backed-off runs (non-steward first, then the one stopped
//                              longest ago). A part (work run) stopped 3 times in one low-memory episode is held
//                              (WAIT_BRAKE_HELD) until memory-ok, which resets every count and hold. The brake never opens
//                              an episode itself; stops counted while none is open end, holds included, once memory holds
//                              over the floor plus 1 GB for the pace window.
// Events (runtime/events.jsonl): memory-wait (warn) once per low-memory episode, memory-ok (info) when it ends,
// memory-brake (high) per stopped run, with the run's slot as the extra key slot. comms/main-digest.jsonl gets {time,
// type, level, text, read: false} with strictly increasing times, one per memory-wait episode and one per brake stop.
// Scratch-only seams (ignored unless config IS_SCRATCH): HQ_RESOURCES_FAKE (a JSON file {availGB, commitPct, headroomGB,
// diskFreeGB} read on each sample instead of the counters; a file that cannot be read, or has no finite availGB, makes the
// sample unreadable; diskFreeGB, when the key is there, is readDisk's answer), HQ_RESOURCES_CACHE_MS (the 15 s cache),
// HQ_BRAKE_SUSTAIN_MS (the 60 s sustain), HQ_RESOURCES_PACE_MS (the 60 s pacing) and HQ_BRAKE_BACKOFF_MS (the brake's 15 min
// back-off). Tests in any state folder: _internals.setClock(fn), setReader(fn) (a memory reader => {availGB, commitPct,
// headroomGB}; null, a throw or no finite availGB is an unreadable sample), setFreeMem(fn) (a stand-in os.freemem),
// setDisk(fn) (=> free GB; anything else or a throw is an unreadable reading), setConfig(cfg) (a config object in place of
// the user config; null restores it), onBrakeTimer (one timer tick) and reset.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENV, IS_SCRATCH, PATHS, USER_CONFIG, appendEvent } from './config.mjs';
// commit headroom: not in this build, so the empty-state stand-ins answer (the headroom unknown, no floor)
import { headroomLow, minHeadroomGB, BRAKE_MIN_HEADROOM_GB } from './empty-state.mjs';
import { reading, peek, invalidate as invalidateReading, ageMs } from './sysread.mjs';   // the shared reading
import { diskWait, FLOOR_GB } from './disk-floor.mjs';   // the disk floor rule (pure)
import { SHORT_SLOTS, SHORT_SLOTS_MAX } from './critic-slots.mjs';   // the short-run slots' default and range (leaf module)

const GB = 2 ** 30;
const READ_MS = 60000;   // a sample asks for a new shared reading once the last is this old
const CACHE_MS = 15000;
const SUSTAIN_MS = 60000;
const BRAKE_EVERY_MS = 10000;
const BRAKE_COMMIT_PCT = 90;
const BRAKE_MIN_GB = 2;
const BRAKE_CLEAR_MS = 2 * BRAKE_EVERY_MS;   // pressure gone this long restarts the sustain window
const REOPEN_GB = 1;                         // in an episode, starts need the floor (minFreeGB) plus this
const PACE_MS = 60000;                       // in an episode, at most one start per this
const BACKOFF_MS = 900000;                   // a run the brake stopped is not its first pick again for this long
const HOLD_STOPS = 3;                        // a part stopped this often in one episode waits for memory-ok
export const RUN_SLOTS_DEFAULT = 5;
export const RUN_SLOTS_MIN = 1;
export const RUN_SLOTS_MAX = 16;
const DISK_FLOOR_MAX_GB = 4096;
const DEFAULTS = { minFreeGB: 6, maxCommitPct: 80 };
export const WAIT_MEMORY = 'waiting for memory';
export const WAIT_BRAKE_HELD = `${WAIT_MEMORY}: stopped by the memory brake ${HOLD_STOPS} times, resumes after memory is back`;
export const WAIT_DISK = 'waiting for disk space';

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const seam = (name) => (IS_SCRATCH ? process.env[name] : undefined);
const msSeam = (name, dflt) => { const v = seam(name), n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : dflt; };
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const finOrNull = (v) => (Number.isFinite(v) ? v : null);
const gb = (n) => `${n.toFixed(1)} GB`;
const pct = (n) => `${n.toFixed(1)}%`;
// an error in one plain word (its code or name), never its message: a message can carry a path
const errWord = (e) => (e && typeof e === 'object' && (e.code || e.name)) || 'error';
const defaultLoadPart = (id, n) => readJson(path.join(PATHS.tasks, String(id), 'parts', String(n), 'status.json'));
let clock = () => Date.now();   // tests replay a night on a fake clock (_internals.setClock)
let READER = null;              // tests: => {availGB, commitPct, headroomGB} instead of the counters
let DISK = null;                // tests: => free GB instead of the volume
let CONFIG = null;              // tests: a config object instead of the user config

// ---------- the run-slot count ----------
const config = () => CONFIG || USER_CONFIG || {};
const wholeSlots = (v) => Number.isInteger(v) && v >= RUN_SLOTS_MIN && v <= RUN_SLOTS_MAX;
export const slotCount = (cfg = config()) => (wholeSlots(cfg?.runSlots) ? cfg.runSlots : RUN_SLOTS_DEFAULT);
export function slotOrigin(cfg = config()) {
  const v = cfg?.runSlots;
  if (wholeSlots(v)) return 'runSlots in the config';
  if (v === undefined || v === null) return 'the default';
  return `the default (runSlots in the config is not a whole number from ${RUN_SLOTS_MIN} to ${RUN_SLOTS_MAX})`;
}
export function diskFloorOf(cfg = config()) {
  const v = cfg?.diskFloorGB;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= DISK_FLOOR_MAX_GB ? v : FLOOR_GB;
}

// ---------- limits, read live ----------
// env: a state folder whose runtime/ to read; none: HQ_ENV's (PATHS.runtime)
const runtimeOf = (folder) => (folder ? path.join(path.resolve(folder), 'runtime') : PATHS.runtime);
function resourcesOf(rt) { const r = readJson(path.join(rt, 'hq-config.json'))?.resources; return r && typeof r === 'object' && !Array.isArray(r) ? r : {}; }
function modeOf(rt) { const m = readJson(path.join(rt, 'modes.json')); return ['day', 'night', 'vacation'].includes(m?.active) ? m.active : 'day'; }
export function limits({ env: folder = null } = {}) {
  const rt = runtimeOf(folder), res = resourcesOf(rt);
  return { maxWorkers: slotCount(config()), minFreeGB: num(res.minFreeGB, 0, 4096) ?? DEFAULTS.minFreeGB, maxCommitPct: num(res.maxCommitPct, 1, 100) ?? DEFAULTS.maxCommitPct, mode: modeOf(rt) };
}
// the short-run slots (critic-slots.mjs SHORT_SLOTS): hq-config resources.shortRunSlots, a whole number from 0 (none
// kept) to SHORT_SLOTS_MAX; missing or anything else reads as SHORT_SLOTS (1). The same in every mode. env: as limits
export function shortRunSlots({ env: folder = null } = {}) {
  const v = resourcesOf(runtimeOf(folder)).shortRunSlots;
  return Number.isInteger(v) && v >= 0 && v <= SHORT_SLOTS_MAX ? v : SHORT_SLOTS;
}
// the wait lines (dispatch.mjs taskView, dashboard/lib/vm/plain-summary.js capLine): K and who set it. Never throws.
export function capOrigin({ env: folder = null } = {}) {
  try {
    const lim = limits({ env: folder });
    return { maxWorkers: lim.maxWorkers, mode: lim.mode, by: slotOrigin(config()), note: null };
  } catch { return { maxWorkers: null, mode: 'day', by: null, note: null }; }
}

// ---------- memory readings ----------
const NO_FIGURES = { availGB: null, commitPct: null, headroomGB: null };
// A stand-in sample (setReader, or HQ_RESOURCES_FAKE in a scratch state folder): null when none is set (the counters
// answer), else a sample, unreadable when the stand-in gives no finite availGB.
function fakeSample() {
  const f = seam('HQ_RESOURCES_FAKE');
  if (!READER && !f) return null;
  let j = null, why = '';
  try { j = READER ? READER() : readJson(f); } catch (e) { why = `the stand-in memory reader failed (${errWord(e)})`; }
  if (j && typeof j === 'object' && Number.isFinite(j.availGB)) return { availGB: j.availGB, commitPct: finOrNull(j.commitPct), headroomGB: finOrNull(j.headroomGB), unreadable: '' };
  return { ...NO_FIGURES, unreadable: why || (READER ? 'the stand-in memory reader gave no free memory figure' : 'the HQ_RESOURCES_FAKE file cannot be read or has no availGB') };
}
let CACHE = null;          // { availGB, commitPct, headroomGB, atMs }
let freeMem = () => os.freemem();   // tests: _internals.setFreeMem
function store(s) {
  if (s.unreadable) { CACHE = null; return { ...NO_FIGURES, at: new Date(clock()).toISOString(), unreadable: s.unreadable }; }
  CACHE = { availGB: s.availGB, commitPct: s.commitPct ?? null, headroomGB: s.headroomGB ?? null, atMs: clock() };
  return view();
}
const view = () => ({ availGB: CACHE.availGB, commitPct: CACHE.commitPct, headroomGB: CACHE.headroomGB, at: new Date(CACHE.atMs).toISOString(), unreadable: '' });
// os.freemem now plus the shared reading's commit figures; no PowerShell on a timer. kick: 'stale' (readMemory: a
// background shared reading once the last is READ_MS old), 'pressure' (the brake timer: an early shared reading only
// while this sample is under pressure), false (nothing). The 60 s gap holds.
function sampleNow(kick = 'stale') {
  const fake = fakeSample();
  if (fake) return fake;
  let availGB;
  try { availGB = freeMem() / GB; } catch (e) { return { ...NO_FIGURES, unreadable: `free memory could not be read (${errWord(e)})` }; }
  if (!Number.isFinite(availGB) || availGB < 0) return { ...NO_FIGURES, unreadable: 'free memory gave no figure' };
  const r = peek();
  const s = { availGB, commitPct: finOrNull(r?.mem?.commitPct), headroomGB: finOrNull(r?.headroom?.headroomGB), unreadable: '' };
  if (kick === 'stale' ? ageMs() >= READ_MS : kick === 'pressure' && !!pressure(s)) reading({ maxAgeMs: kick === 'stale' ? READ_MS : BRAKE_EVERY_MS }).catch(() => {});
  return s;
}
export function readMemory({ maxAgeMs = msSeam('HQ_RESOURCES_CACHE_MS', CACHE_MS), kick = 'stale' } = {}) {
  const now = clock();
  if (CACHE && now - CACHE.atMs < maxAgeMs) return view();
  return store(sampleNow(kick));
}
// A sample with a shared reading under 60 s old, without blocking the event loop (one PowerShell at most, the gap holds).
export function refreshMemory() {
  const fake = fakeSample();
  if (fake) return Promise.resolve(store(fake));
  return reading({ maxAgeMs: READ_MS }).catch(() => null).then(() => store(sampleNow(false)));
}
// the next readMemory samples again; the next shared reading is a new one as soon as the gap allows
export function invalidateMemory() { CACHE = null; if (!fakeSample()) { invalidateReading(); reading({ maxAgeMs: 0 }).catch(() => {}); } }

// ---------- disk ----------
function nearestExisting(dir) {
  let at = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(at)) return at;
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
}
export function readDisk({ dir = ENV } = {}) {
  const bad = (why) => ({ freeGB: null, unreadable: why });
  try {
    if (DISK) { const v = DISK(); return Number.isFinite(v) && v >= 0 ? { freeGB: v, unreadable: '' } : bad('the stand-in disk reader gave no figure'); }
    const f = seam('HQ_RESOURCES_FAKE');
    if (f) {
      const j = readJson(f);
      if (!j || typeof j !== 'object') return bad('the HQ_RESOURCES_FAKE file cannot be read');
      if ('diskFreeGB' in j) return Number.isFinite(j.diskFreeGB) && j.diskFreeGB >= 0 ? { freeGB: j.diskFreeGB, unreadable: '' } : bad('the HQ_RESOURCES_FAKE file has no disk figure');
    }
    const at = nearestExisting(dir);
    if (!at) return bad('no folder on the state folder path exists');
    const s = fs.statfsSync(at);
    const free = (Number(s.bavail) * Number(s.bsize)) / GB;
    return Number.isFinite(free) && free >= 0 ? { freeGB: free, unreadable: '' } : bad('the volume gave no free space figure');
  } catch (e) { return bad(`the volume could not be read (${errWord(e)})`); }
}
export function diskGate({ floorGB = diskFloorOf(config()), dir = ENV } = {}) {
  const floor = typeof floorGB === 'number' && Number.isFinite(floorGB) && floorGB > 0 ? floorGB : FLOOR_GB;
  const d = readDisk({ dir });
  if (d.unreadable) return `${WAIT_DISK}: the free space on the volume that holds the state folder cannot be read (${d.unreadable}); no run starts until it can`;
  if (!diskWait(d.freeGB, floor)) return '';   // at or over the floor
  return `${WAIT_DISK}: ${gb(d.freeGB)} free on the volume that holds the state folder, under the ${floor} GB floor; new runs wait until space is freed, running runs finish`;
}

// ---------- digest (comms/main-digest.jsonl, strictly increasing times) ----------
let lastDigestMs = 0;
function lastDigestTime(f) {
  try {
    const fd = fs.openSync(f, 'r');
    try {
      const size = fs.fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, 4096));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return Date.parse(JSON.parse(buf.toString('utf8').trimEnd().split(/\r?\n/).pop()).time) || 0;
    } finally { fs.closeSync(fd); }
  } catch { return 0; }
}
function digest(type, level, text) {
  try {
    const f = path.join(PATHS.comms, 'main-digest.jsonl');
    const t = Math.max(Date.now(), lastDigestTime(f) + 1, lastDigestMs + 1);
    lastDigestMs = t;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ time: new Date(t).toISOString(), type, level, text: String(text).replace(/\s+/g, ' ').trim(), read: false }) + '\n');
  } catch {}
}

// ---------- admission (the memory gate) ----------
// One low-memory episode: opened by the first refused start (memory-wait event and digest line), closed by memory
// holding over the floor plus 1 GB for 60 s since the newest start (memory-ok event), from an admission check or the
// brake timer. While it is open, starts need over the floor plus 1 GB and come one per 60 s.
const EPISODE = { open: false, since: 0, clearSince: null };
const paceMs = () => msSeam('HQ_RESOURCES_PACE_MS', PACE_MS);
function lowWhy(mem, lim) {
  const why = [];
  if (mem.availGB < lim.minFreeGB) why.push(`${gb(mem.availGB)} available (minimum ${lim.minFreeGB} GB)`);
  const head = headroomLow(mem, minHeadroomGB()); if (head) why.push(`${head} (minimum ${minHeadroomGB()} GB)`);   // commit percent only while the headroom is unknown
  if (head === null && mem.commitPct !== null && mem.commitPct > lim.maxCommitPct) why.push(`commit ${pct(mem.commitPct)} (maximum ${lim.maxCommitPct}%)`);
  return why.join(', ');
}
// the commit gate with the headroom known (lowWhy above counts commit percent only while it is unknown)
export function commitWait(mem, lim) {
  if (!Number.isFinite(mem?.commitPct) || !(mem.commitPct > lim.maxCommitPct)) return '';
  const head = Number.isFinite(mem.headroomGB) ? ` (commit headroom ${gb(mem.headroomGB)})` : '';
  return `${WAIT_MEMORY}: commit ${pct(mem.commitPct)} is over resources.maxCommitPct ${lim.maxCommitPct}%${head}; new runs wait until it is back at ${lim.maxCommitPct}% or under, running runs finish`;
}
const valuesOf = (jobs) => (jobs ? [...(typeof jobs.values === 'function' ? jobs.values() : jobs)] : []);
// When a run in jobs started: a pool row's own start (slots.mjs books startedMs when the run takes its slot), else its
// open attempt's start (status.json) for a worker or critic, else when this module first saw it in jobs (a planner or
// report: dispatch adds a job the moment its run starts). A start seen is kept after its run ends, so a short run paces
// too, but not the start of a run that was stopped (job.paused), which gave its memory back.
const FIRST_SEEN = new WeakMap();
const STARTS = new Map();   // job -> its start (ms), for runs seen in jobs within the pacing window
// keep false (the brake's check outside an episode): read only, the pacing record stays as the episode left it
function startOf(job, loadPart, now, keep = true) {
  if (Number.isFinite(job.startedMs)) return job.startedMs;
  if (keep && !FIRST_SEEN.has(job)) FIRST_SEEN.set(job, now);
  if (job.kind === 'work' || job.kind === 'critic') {
    const a = [...(loadPart(job.id, job.n)?.attempts || [])].reverse().find((x) => x.kind === job.kind && !x.ended);
    const t = Date.parse(a?.started);
    if (Number.isFinite(t)) return t;
  }
  return FIRST_SEEN.get(job) ?? null;
}
function newestStart(jobs, loadPart, now, keep = true) {
  const starts = keep ? STARTS : new Map(STARTS);
  for (const j of valuesOf(jobs)) { const s = startOf(j, loadPart, now, keep); if (s !== null) starts.set(j, s); }
  let t = null;
  for (const [j, s] of starts) {
    if (now - s > paceMs()) { starts.delete(j); continue; }   // older than the window: it no longer paces anything
    if (!j.paused && (t === null || s > t)) t = s;
  }
  return t;
}
// Back over the floor is not enough (flapping around the floor): memory must hold over the floor plus 1 GB for the pace
// window since the newest start. st.clearSince: when it came back over. -> {held: why starts stay closed, or ''; done}
function recovery(mem, lim, low, st, last, now) {
  const reopenGB = lim.minFreeGB + REOPEN_GB;
  const held = low || (mem.availGB <= reopenGB ? `${gb(mem.availGB)} available (starts again over ${reopenGB} GB)` : '');
  if (held) { st.clearSince = null; return { held, done: false }; }
  if (st.clearSince === null) st.clearSince = now;
  return { held: '', done: now - Math.max(st.clearSince, last ?? -Infinity) >= paceMs() };
}
// '' when a run may start, else why not. open: false (the brake timer) only closes an episode.
function episode(mem, lim, { open = true, jobs = null, loadPart = defaultLoadPart } = {}) {
  const now = clock();
  const low = lowWhy(mem, lim);
  if (!EPISODE.open) {
    if (low && open) {
      Object.assign(EPISODE, { open: true, since: now, clearSince: null });
      const text = `Memory low: ${low}. Partwise starts no new run until it recovers; waiting parts show "${WAIT_MEMORY}".`;
      appendEvent({ type: 'memory-wait', level: 'warn', text });
      digest('memory-wait', 'warn', text);
    } else if (counted() && recovery(mem, lim, low, HOLD_CLEAR, newestStart(jobs, loadPart, now, false), now).done) endCounts();   // the brake never opens an episode
    return low;
  }
  const last = newestStart(jobs, loadPart, now);
  const { held, done } = recovery(mem, lim, low, EPISODE, last, now);
  if (held) return held;
  if (done) {
    const mins = Math.round((now - EPISODE.since) / 60000);
    Object.assign(EPISODE, { open: false, since: 0, clearSince: null });
    endCounts();
    appendEvent({ type: 'memory-ok', level: 'info', text: `Memory back: ${gb(mem.availGB)} available${mem.commitPct !== null ? `, commit ${pct(mem.commitPct)}` : ''} after ${mins} min, over ${lim.minFreeGB + REOPEN_GB} GB for ${Math.round(paceMs() / 1000)} s since the last start; Partwise starts runs again.` });
    return '';
  }
  return last !== null && now - last < paceMs() ? `memory recovering: one start per ${Math.round(paceMs() / 1000)} s` : '';
}
const taskIdOf = (task) => (task && typeof task === 'object' ? task.id ?? null : task);
// Called before every run starts (slots.mjs, after the limit reader). Never throws; fails closed.
export function admission({ part = null, task = null, jobs = null, loadPart = defaultLoadPart } = {}) {
  try {
    const lim = limits();
    const mem = readMemory();
    if (mem.unreadable) return `${WAIT_MEMORY}: the memory reading cannot be read (${mem.unreadable}); no run starts until it can`;
    const low = episode(mem, lim, { jobs, loadPart });   // first: its memory-ok ends the holds
    const id = taskIdOf(task);
    if (part && id !== null && id !== undefined && HELD.has(`${id}/${part.n}/work`)) return WAIT_BRAKE_HELD;
    if (low) return WAIT_MEMORY;
    return commitWait(mem, lim);   // both gates: commit over maxCommitPct holds with a good headroom too
  } catch (e) {
    return `${WAIT_MEMORY}: the memory check failed (${errWord(e)}); no run starts until it works`;
  }
}

// ---------- the pressure brake ----------
// since: the sustain window's start; clearSince: the first reading back over the line while it is open; hot: the
// last reading was under pressure.
const BRAKE = { timer: null, everyMs: 0, jobs: null, loadPart: defaultLoadPart, log: () => {}, since: null, clearSince: null, hot: false, busy: false, stops: [] };
const sustainMs = () => msSeam('HQ_BRAKE_SUSTAIN_MS', SUSTAIN_MS);
function pressure(mem) {
  const why = [];
  const head = headroomLow(mem, BRAKE_MIN_HEADROOM_GB); if (head) why.push(`${head}, under ${BRAKE_MIN_HEADROOM_GB} GB`);   // commit percent only while the headroom is unknown
  if (head === null && mem.commitPct !== null && mem.commitPct > BRAKE_COMMIT_PCT) why.push(`commit ${pct(mem.commitPct)}, over ${BRAKE_COMMIT_PCT}%`);
  if (mem.availGB < BRAKE_MIN_GB) why.push(`${gb(mem.availGB)} available, under ${BRAKE_MIN_GB} GB`);
  return why.join('; ');
}
const isSteward = (part) => !!part && (part.kind === 'merge' || /\bsteward\b/i.test(part.title || ''));
const backoffMs = () => msSeam('HQ_BRAKE_BACKOFF_MS', BACKOFF_MS);
const keyOf = (job) => `${job.id}/${job.n}/${job.kind}`;
const slotOf = (job) => (typeof job.slot === 'string' && job.slot ? job.slot : typeof job.seat === 'string' && job.seat ? job.seat : null);
const runName = (job) => (job.kind === 'work' ? `task ${job.id} part ${job.n}` : job.kind === 'critic' ? `the critic of task ${job.id} part ${job.n}` : `the ${job.kind === 'summary' ? 'report' : job.kind} of task ${job.id}`);
const span = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);
// Brake stops per run key: their times within the back-off window and their count this episode. HELD: work keys
// stopped HOLD_STOPS times this episode, refused by admission until memory-ok; HOLD_CLEAR: the episode-end check for
// counts kept while no episode is open.
const STOPPED = new Map();   // key -> { at: [ms], count }
const HELD = new Set();
const HOLD_CLEAR = { clearSince: null };
const counted = () => [...STOPPED.values()].some((s) => s.count);
function recordStop(job, now) {
  const win = backoffMs(), key = keyOf(job);
  for (const [k, s] of STOPPED) if (!s.count && now - s.at.at(-1) >= win) STOPPED.delete(k);   // nothing left to back off or count
  const s = STOPPED.get(key) || { at: [], count: 0 };
  s.at = [...s.at.filter((t) => now - t < win), now];
  s.count++;
  STOPPED.set(key, s);
  if (s.count >= HOLD_STOPS && job.kind === 'work') HELD.add(key);
  return HELD.has(key) ? s.count : 0;   // its stops this episode once it is held
}
// memory-ok (or, with no episode open, the same check): stop counts start again from 0 and no part is held
function endCounts() {
  if (HELD.size) BRAKE.log(`memory brake: memory is back, ${[...HELD].join(', ')} may start again`);
  for (const s of STOPPED.values()) s.count = 0;
  HELD.clear();
  HOLD_CLEAR.clearSince = null;
}
// The run to stop and why. Runs already stopping are skipped. Newest first (a Map keeps insertion order and dispatch
// adds a job when its run starts). The order as in the header.
function victim(now) {
  const win = backoffMs(), recent = `stopped in the last ${span(win)}`;
  const live = valuesOf(BRAKE.jobs).filter((j) => !j.paused).reverse().map((job) => {
    const at = STOPPED.get(keyOf(job))?.at.at(-1);
    return { job, steward: job.kind === 'work' && isSteward(BRAKE.loadPart(job.id, job.n)), ago: at !== undefined && now - at < win ? now - at : null };
  });
  const free = live.filter((r) => r.ago === null), off = live.filter((r) => r.ago !== null);
  const pick = free.find((r) => !r.steward) || free[0];
  if (!pick) {
    const r = off.sort((a, b) => a.steward - b.steward || b.ago - a.ago)[0];
    return r ? { job: r.job, why: `the run stopped longest ago (${span(r.ago)}), only runs ${recent} are left` } : null;
  }
  const skipped = off.filter((r) => live.indexOf(r) < live.indexOf(pick)).map((r) => `${runName(r.job)} stopped ${span(r.ago)} ago`);
  const why = pick.steward ? (off.some((r) => !r.steward) ? `the newest steward or merge run, every run that is not one was ${recent}` : 'the newest run, only steward or merge runs are left')
    : skipped.length ? `the newest run not ${recent}, skipped ${skipped.join(', ')}`
    : pick === live[0] ? 'the newest run' : 'the newest run that is not a steward or merge run';
  return { job: pick.job, why };
}
// One brake decision. now: the clock for the sustain window (tests pass their own).
export function brakeTick(now = clock()) {
  try {
    const mem = readMemory({ kick: false });   // a brake decision never asks for a reading itself
    if (!mem.unreadable) episode(mem, limits(), { open: false, jobs: BRAKE.jobs, loadPart: BRAKE.loadPart });
    const hot = mem.unreadable ? '' : pressure(mem);   // an unreadable sample is no pressure: it stops nothing
    BRAKE.hot = !!hot;
    // the window restarts only once the pressure has been gone for BRAKE_CLEAR_MS, not on one reading
    if (BRAKE.clearSince !== null && now - BRAKE.clearSince >= BRAKE_CLEAR_MS) BRAKE.since = BRAKE.clearSince = null;
    if (!hot) { if (BRAKE.since !== null && BRAKE.clearSince === null) BRAKE.clearSince = now; return null; }
    BRAKE.clearSince = null;
    if (BRAKE.since === null) BRAKE.since = now;
    const held = now - BRAKE.since;
    if (held < sustainMs()) return null;
    BRAKE.since = now;   // the next stop needs another full window under pressure
    const pick = victim(now);
    if (!pick) return null;
    const { job, why } = pick;
    job.paused = `stopped by the memory brake (${hot}); re-queued, it resumes when memory is back`;
    try { job.handle.kill(); } catch {}
    const slot = slotOf(job);
    const stops = recordStop(job, now), hold = stops ? ` Stopped ${stops} times in this low-memory episode, it waits for memory to be back before it resumes.` : '';
    const text = `Memory brake: ${hot} for ${Math.round(held / 1000)} s; stopped ${runName(job)}${slot ? ` (${slot})` : ''}, picked as ${why}. It re-queues and resumes later with its worktree and results kept.${hold}`;
    appendEvent({ type: 'memory-brake', level: 'high', task: job.id || null, part: job.kind === 'work' || job.kind === 'critic' ? job.n : null, text, slot });
    digest('memory-brake', 'high', text);
    const stop = { time: new Date(now).toISOString(), id: job.id, kind: job.kind, n: job.n, slot, why };
    BRAKE.stops.push(stop);
    if (BRAKE.stops.length > 50) BRAKE.stops.shift();
    BRAKE.log(text);
    return stop;
  } catch (e) {
    BRAKE.log(`memory brake: check failed: ${errWord(e)}`);
    return null;
  }
}
// no PowerShell from the tick: os.freemem now and the last shared reading; under pressure an early shared reading (the
// 60 s gap holds), so a stop still comes 60 s after the first tick that saw the pressure.
function onBrakeTimer() {
  if (BRAKE.busy) return;
  BRAKE.busy = true;
  try { store(sampleNow('pressure')); brakeTick(); } catch {} finally { BRAKE.busy = false; }
}
// jobs: dispatch's JOBS map; loadPart(id, n): a part's status.json; log: the server log.
export function startBrake({ jobs, loadPart = defaultLoadPart, log = () => {}, everyMs = BRAKE_EVERY_MS } = {}) {
  stopBrake();
  Object.assign(BRAKE, { jobs, loadPart, log, since: null, everyMs });
  BRAKE.timer = setInterval(onBrakeTimer, everyMs);
  BRAKE.timer.unref();
  refreshMemory().catch(() => {});
}
export function stopBrake() { clearInterval(BRAKE.timer); Object.assign(BRAKE, { timer: null, since: null, clearSince: null, hot: false }); }
// pressureSince: shown while the last reading was under pressure (the window itself outlives one reading over the line)
export const brakeState = () => ({ armed: !!BRAKE.timer, everyMs: BRAKE.everyMs, sustainMs: sustainMs(), backoffMs: backoffMs(), pressureSince: BRAKE.hot && BRAKE.since !== null ? new Date(BRAKE.since).toISOString() : null, stops: BRAKE.stops.slice(), held: [...HELD], episode: EPISODE.open ? { since: new Date(EPISODE.since).toISOString() } : null });

// Test seams: a fake clock, memory reader, os.freemem, disk reader and config for replays, and a clean state between cases.
export const _internals = {
  setClock: (fn) => { clock = typeof fn === 'function' ? fn : () => Date.now(); },
  setReader: (fn) => { READER = typeof fn === 'function' ? fn : null; },
  setFreeMem: (fn) => { freeMem = typeof fn === 'function' ? fn : () => os.freemem(); },
  setDisk: (fn) => { DISK = typeof fn === 'function' ? fn : null; },
  setConfig: (cfg) => { CONFIG = cfg && typeof cfg === 'object' ? cfg : null; },
  onBrakeTimer,   // one timer tick (sample, then brakeTick) without the 10 s interval
  reset: () => { stopBrake(); Object.assign(EPISODE, { open: false, since: 0, clearSince: null }); BRAKE.stops.length = 0; CACHE = null; STARTS.clear(); STOPPED.clear(); HELD.clear(); HOLD_CLEAR.clearSince = null; },
};
