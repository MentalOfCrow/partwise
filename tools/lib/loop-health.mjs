// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Event-loop and process health of the HQ server.
// One per process; the server starts it (hq.mjs serve, startLoopHealth). Nothing here spawns or reads files (the
// site file below is written only when a test asks for it).
//   startLoopHealth          the event-loop delay histogram (perf_hooks.monitorEventLoopDelay), a 5 s sampler
//                              (unref) and the spawn counter; a second call is a no-op. Returns the monitor.
//   loopSnapshot             { eventLoopLagMs: {p50, p99, max}, rssMB, phasesMs, spawnsPerMin, lagOk, loopBlocks };
//                              every lag field null before startLoopHealth
//   createLoopMonitor(opts)    PURE seams for tests: { now, histogram, rss } injected; sample, tick, noteBlock
//                              and read
//   recordPhase(name, ms)      the last duration of one buildData phase: git, scanUsage, rest (phasesMs)
//   timePhase(name, fn)        runs fn (sync or async), records its duration, returns its result
//   countSpawn(file)           one child process started; installSpawnCounter calls it for every spawn
//   installSpawnCounter(cp)    wraps spawn, spawnSync, execFile, execFileSync, exec, execSync and fork of
//                              node:child_process to count (never to refuse), keeps util.promisify working,
//                              and syncs the ESM named exports; idempotent
//   spawnStats               { perMin, total, byFile: { git: n, ... } } (byFile: lower-case base name, no .exe)
// Lag: p50, p99 and max in ms of the current 60 s window (the previous window while the current one is under
// 10 s old), for display only. One 6 s freeze among about 3,000 histogram samples does not move p99, so the ok
// rule counts blocks instead. A timer every BLOCK_TICK_MS (100 ms, unref) measures how late it fires; a tick late by
// BLOCK_MIN_MS (50 ms) or more is one block of that many ms. loopBlocks over the last BLOCK_WINDOW_MS (2 min):
// { longBlocks (blocks over BLOCK_LONG_MS, 3 s), blockedPct (blocked ms inside the window / the window, in %),
// worstMs }. lagOk is false while longBlocks >= BLOCK_LONG_COUNT (2) or blockedPct > BLOCKED_PCT_BAD (20), and true
// again once the blocks have aged out of the 2-minute window.
// each block over BLOCK_ATTR_MS (200 ms) also records which route or timer kept the loop busy during it
// (tools/lib/req-profile.mjs attribute, the server's profiler; null before it runs). loopBlocks adds slowBlocks (blocks
// over 200 ms in the window) and by: [{ by, kind, n, ms, worstMs }], those blocks grouped by what ran, the most blocked
// ms first (BY_TOP of them; "(unknown)" when nothing labelled ran).
// The site log. Every block (BLOCK_MIN_MS, 50 ms, or more) is also kept,
// named by what ran during it (opts.siteAttribute; the server's monitor uses the profiler's attribute), in a log beside
// loopBlocks, whose keys and 200 ms rule stay as they are: so the dispatcher's tick, a part end's tick and the scheduler
// pass can be measured down to 50 ms. siteBlocks [{ at, ms, by, kind, ownMs, spawnMs, spanMs }]: the last SITE_LOG_MAX
// blocks, oldest first (ownMs, spawnMs and spanMs: below). HQ_LOOP_SITES_FILE=<file> (tests/core/dispatch-state.mjs; never set on
// the live server) also writes { at, pid, n, ownNowMs, blocks } there every LAG_SAMPLE_MS, the only file this module
// writes. loopWatched (this process's monitor runs: the server) and timersLateMs (how many ms past its due time the
// block timer is now, 0 when it is not due): dispatch-state.mjs lets a heavy turn wait one loop iteration while the loop's
// timers are late, so they and the waiting I/O run first.
// Own time: a measure beside a block's ms; nothing here decides
// on it. A block's ms is wall time, so it also holds the time the server's thread was not on the CPU: waiting in a
// synchronous file call behind Defender's or the disk's queue, or preempted: a turn can hold the loop
// for hundreds of ms on a few ms of CPU. So each site log block also gets its ownMs: the server's own time in the stretch that held the
// block timer, from the loop's last free moment before the block (the last note at or before the timer's due time: a
// stamp every OWN_STAMP_MS, or the block timer's own last tick) to the block's end. Own time is the main thread's CPU
// time, user and kernel (the code, JSON, and the reads and writes the file system serves from memory;
// process.threadCpuUsage, in steps of 15.6 ms on Windows), plus the wall time inside the process starts it makes (spawn,
// execFileSync and the rest of installSpawnCounter's calls), so a git or PowerShell call in a turn counts in full; a
// start's own CPU counts in both, which errs toward counting more. So a block of 100 ms or
// more is the code's only when 100 ms or more of it was ownMs, and the rest is waits (wall time
// measures the machine, not the code). The stamps, ownMs and the timing of
// process starts run only with HQ_LOOP_SITES_FILE (opts.own and timeSpawns in tests); everywhere else (the live
// server, and every other process that installs the spawn counter) ownMs is null, no stamp timer runs and a process
// start is counted, never timed. The file's n counts its writes (one every sample, changed or not) and ownNowMs is the own clock then, so a
// reader can wait for writes after a moment of its own without comparing two processes' clocks.
//   ownClock             the own clock in ms: main-thread CPU plus the ms inside its timed process starts
//   spawnWaits           { ms, n }: the ms inside this thread's timed process starts and how many
//   timeSpawns(on)         times the process starts from here on (true) or no longer (false); off until startLoopHealth
//                          runs with HQ_LOOP_SITES_FILE, and off again at stopLoopHealth
import fs from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import path from 'node:path';
import { attribute as profileAttribute } from './req-profile.mjs';

const require = createRequire(import.meta.url);

export const LAG_WINDOW_MS = 60 * 1000;
export const LAG_MIN_WINDOW_MS = 10 * 1000;
export const LAG_SAMPLE_MS = 5 * 1000;
export const LAG_BAD_MS = 2000;
export const LAG_BAD_FOR_MS = 120 * 1000;
export const SPAWN_WINDOW_MS = 60 * 1000;
export const PHASES = ['git', 'scanUsage', 'rest'];
export const BLOCK_TICK_MS = 100;
export const BLOCK_MIN_MS = 50;
export const BLOCK_LONG_MS = 3000;
export const BLOCK_LONG_COUNT = 2;
export const BLOCK_WINDOW_MS = 120 * 1000;
export const BLOCKED_PCT_BAD = 20;
export const BLOCK_ATTR_MS = 200;
export const BY_TOP = 5;
export const SITE_LOG_MAX = 4096;
export const OWN_STAMP_MS = 10;
export const OWN_STAMPS_MAX = 4096;   // about 40 s of stamps at OWN_STAMP_MS

const nsToMs = (ns) => (Number.isFinite(ns) ? Math.round(ns / 1e5) / 10 : null);
const statsOf = (h) => (h && h.count > 0 ? { p50: nsToMs(h.percentile(50)), p99: nsToMs(h.percentile(99)), max: nsToMs(h.max) } : null);
const EMPTY_LAG = Object.freeze({ p50: null, p99: null, max: null });

// histogram: => an object like perf_hooks' IntervalHistogram ({ enable, disable, reset, percentile, max, count }).
// LAG_BAD_MS and LAG_BAD_FOR_MS stay exported for older readers; the ok rule no longer uses them (above).
// attribute(startMs, endMs): who ran in that window of perfNow ms ({ by, kind } or null), asked for blocks over
// BLOCK_ATTR_MS; noteBlock(ms, at, who) takes it given (tests). siteAttribute: the same question for the site log,
// asked for every block of BLOCK_MIN_MS or more; null keeps no site log.
// own: => the own clock in ms (ownClock below; own time), or null: then every site log block has ownMs, spawnMs
// and spanMs null and stamp does nothing; ownSpawn: => the ms inside process starts so far (part of own; null: spawnMs
// null). stamp notes the clocks now (startLoopHealth calls it every OWN_STAMP_MS); the block timer's tick notes them too.
// A site log block's ownMs is the own clock at its end less the own clock at the last note at or before its due time (the
// loop's last free moment before the block), never below 0; spawnMs the same of ownSpawn (how much of ownMs was process
// starts); spanMs the wall ms from that note to the block's end (the stretch ownMs covers: its ms plus up to tickMs before).
export function createLoopMonitor({ now = Date.now, histogram = () => monitorEventLoopDelay({ resolution: 20 }), rss = () => process.memoryUsage.rss(), windowMs = LAG_WINDOW_MS, tickMs = BLOCK_TICK_MS, blockWindowMs = BLOCK_WINDOW_MS, attribute = null, perfNow = () => performance.now(), siteAttribute = null, own = null, ownSpawn = null } = {}) {
  const h = histogram();
  h.enable?.();
  let windowStart = now(), prev = null, lastTick = now(), lastPerf = perfNow();
  const blocks = [];   // { at: when it ended, ms, by, kind (blocks over BLOCK_ATTR_MS) }, oldest first
  const sites = [];    // { at, ms, by, kind, ownMs, spawnMs, spanMs } of every block, the last SITE_LOG_MAX, oldest first
  // own time: the notes of the clocks, [perfNow ms, own ms, spawn ms], the last OWN_STAMPS_MAX, oldest first
  const readNum = (fn) => { if (typeof fn !== 'function') return null; try { const v = fn(); return Number.isFinite(v) ? v : null; } catch { return null; } };
  const ownRead = () => readNum(own);
  const notes = [];
  const note = (p, o, sp) => { if (o === null) return; notes.push([p, o, sp]); if (notes.length > OWN_STAMPS_MAX) notes.splice(0, notes.length - OWN_STAMPS_MAX); };
  note(lastPerf, ownRead(), readNum(ownSpawn));
  const stamp = () => note(perfNow(), ownRead(), readNum(ownSpawn));
  // the last note at or before due (notes are in time order), null when none is that old
  const noteAt = (due) => { for (let i = notes.length - 1; i >= 0; i--) if (notes[i][0] <= due) return notes[i]; return null; };
  const ownOf = (n0, p, o, sp) => (!n0 || o === null ? { ownMs: null, spawnMs: null, spanMs: null } : { ownMs: Math.max(0, Math.round(o - n0[1])), spawnMs: sp === null || n0[2] === null ? null : Math.max(0, Math.round(sp - n0[2])), spanMs: Math.round(p - n0[0]) });
  const lag = () => {
    const cur = statsOf(h);
    if (!cur || (prev && now() - windowStart < LAG_MIN_WINDOW_MS)) return prev || cur || EMPTY_LAG;
    return cur;
  };
  const prune = (t) => { while (blocks.length && blocks[0].at <= t - blockWindowMs) blocks.shift(); };
  const noteBlock = (ms, at = now(), who = null) => {
    if (!Number.isFinite(ms) || ms < BLOCK_MIN_MS) return;
    const b = { at, ms: Math.round(ms) };
    if (b.ms >= BLOCK_ATTR_MS) Object.assign(b, { by: who?.by || '(unknown)', kind: who?.kind || null });
    blocks.push(b);
  };
  // the block timer: how much later than tickMs this tick came after the last one; a block over BLOCK_ATTR_MS asks
  // attribute who ran from the tick it should have been until now
  const tick = () => {
    const t = now(), p = perfNow(), o = ownRead(), sp = readNum(ownSpawn);
    const late = t - lastTick - tickMs;
    let who = null;
    if (Math.round(late) >= BLOCK_ATTR_MS && typeof attribute === 'function') { try { who = attribute(lastPerf + tickMs, p); } catch {} }
    if (Math.round(late) >= BLOCK_MIN_MS && typeof siteAttribute === 'function') {   // the site log
      let s = null; try { s = siteAttribute(lastPerf + tickMs, p); } catch {}
      // own time: from the loop's last free moment before the block
      sites.push({ at: t, ms: Math.round(late), by: s?.by || '(unknown)', kind: s?.kind || null, ...ownOf(o === null ? null : noteAt(lastPerf + tickMs), p, o, sp) });
      if (sites.length > SITE_LOG_MAX) sites.shift();
    }
    noteBlock(late, t, who);
    lastTick = t; lastPerf = p;
    note(p, o, sp);
    prune(t);
  };
  const blockStats = (t) => {
    prune(t);
    let long = 0, inWindow = 0, worst = 0, slow = 0;
    const by = new Map();
    for (const b of blocks) {
      if (b.ms > BLOCK_LONG_MS) long++;
      inWindow += Math.min(b.ms, b.at - (t - blockWindowMs));   // a block that began before the window counts from the window's start
      worst = Math.max(worst, b.ms);
      if (b.ms < BLOCK_ATTR_MS) continue;
      slow++;
      const g = by.get(b.by) || { by: b.by, kind: b.kind, n: 0, ms: 0, worstMs: 0 };
      g.n++; g.ms += b.ms; g.worstMs = Math.max(g.worstMs, b.ms);
      by.set(b.by, g);
    }
    return { longBlocks: long, blockedPct: Math.round((inWindow / blockWindowMs) * 1000) / 10, worstMs: worst, slowBlocks: slow, by: [...by.values()].sort((a, b) => b.ms - a.ms).slice(0, BY_TOP) };
  };
  const sample = () => {
    const t = now();
    const l = lag();
    if (t - windowStart >= windowMs) { prev = statsOf(h) || prev; h.reset(); windowStart = t; }
    const b = blockStats(t);
    return { lag: l, ok: b.longBlocks < BLOCK_LONG_COUNT && b.blockedPct <= BLOCKED_PCT_BAD, blocks: b };
  };
  const read = () => {
    const s = sample();
    let mb = null;
    try { mb = Math.round(rss() / 1048576); } catch {}
    return { eventLoopLagMs: { ...s.lag }, rssMB: mb, lagOk: s.ok, loopBlocks: s.blocks };
  };
  return { sample, read, tick, noteBlock, stamp, ownNow: ownRead, siteBlocks: () => sites.map((b) => ({ ...b })), lateMs: () => Math.max(0, perfNow() - lastPerf - tickMs), stop: () => h.disable?.() };
}

// ---------- phases ----------
const phases = Object.fromEntries(PHASES.map((p) => [p, null]));
export function recordPhase(name, ms) { if (Number.isFinite(ms)) phases[name] = Math.round(ms); }
export const phasesMs = () => ({ ...phases });
export function timePhase(name, fn) {
  const t0 = performance.now();
  const done = () => recordPhase(name, performance.now() - t0);
  let r;
  try { r = fn(); } catch (e) { done(); throw e; }
  if (r && typeof r.then === 'function') return r.finally(done);
  done();
  return r;
}

// ---------- spawns ----------
const spawnTimes = [];
let spawnTotal = 0;
const byFile = {};
const fileKey = (f) => path.basename(String(f || '?')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
export function countSpawn(file, at = Date.now()) {
  spawnTotal++;
  const k = fileKey(file);
  byFile[k] = (byFile[k] || 0) + 1;
  spawnTimes.push(at);
  if (spawnTimes.length > 4096 || spawnTimes[0] < at - SPAWN_WINDOW_MS) pruneSpawns(at);
}
function pruneSpawns(at) { let i = 0; while (i < spawnTimes.length && spawnTimes[i] < at - SPAWN_WINDOW_MS) i++; spawnTimes.splice(0, i); }
export function spawnStats(at = Date.now()) {
  pruneSpawns(at);
  return { perMin: spawnTimes.length, total: spawnTotal, byFile: { ...byFile } };
}
const fileOfExec = (cmd) => (String(cmd).match(/^\s*"?([^"\s]+)"?/) || [])[1];
// Own time: the wall ms this thread spent inside its process starts, each wrapped call until it returns (a spawn's
// process creation, an execFileSync's whole run), for ownClock; a wrapped call inside another (exec calls execFile
// through the module's exports) is in the outer one's time. Only while spawnTiming is on (timeSpawns: startLoopHealth
// with HQ_LOOP_SITES_FILE, or a test): the live server, and every other process that installs the counter, calls
// straight through, counted and never timed, as before this measure
const SPAWN = { ms: 0, n: 0 };
let spawnDepth = 0, spawnTiming = false;
export function timeSpawns(on = true) { spawnTiming = !!on; return spawnTiming; }
function timed(fn, self, a) {
  if (spawnDepth) return fn.apply(self, a);
  spawnDepth++;
  const t0 = performance.now();
  try { return fn.apply(self, a); } finally { spawnDepth--; SPAWN.ms += performance.now() - t0; SPAWN.n++; }
}
let countingInstalled = false;
export function installSpawnCounter(cp = require('node:child_process')) {
  if (countingInstalled) return false;
  countingInstalled = true;
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const o = cp[name];
    if (typeof o !== 'function') continue;
    const fileOf = name.startsWith('exec') && !name.startsWith('execFile') ? fileOfExec : name === 'fork' ? () => 'node' : (f) => f;
    const wrapped = function (...a) { countSpawn(fileOf(a[0])); return spawnTiming ? timed(o, this, a) : o.apply(this, a); };
    const custom = o[promisify.custom];
    if (typeof custom === 'function') Object.defineProperty(wrapped, promisify.custom, { value: function (...a) { countSpawn(fileOf(a[0])); return spawnTiming ? timed(custom, this, a) : custom.apply(this, a); } });
    cp[name] = wrapped;
  }
  syncBuiltinESMExports();
  return true;
}

// ---------- own time ----------
// The main thread's CPU ms, user and kernel (process.threadCpuUsage; a Node with none gives the whole process's, which only
// counts more), and the own clock: that plus the ms inside this thread's timed process starts (installSpawnCounter's calls
// while timeSpawns is on; a start's own CPU is in both, which errs toward counting more).
const cpuMs = typeof process.threadCpuUsage === 'function'
  ? () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; }
  : () => { const c = process.cpuUsage(); return (c.user + c.system) / 1000; };
export const ownClock = () => cpuMs() + SPAWN.ms;
export const spawnWaits = () => ({ ms: Math.round(SPAWN.ms * 10) / 10, n: SPAWN.n });

// ---------- the server's monitor ----------
// blockEveryMs: the block timer (BLOCK_TICK_MS; tests pass a huge value and call tick or noteBlock themselves).
// Blocks over BLOCK_ATTR_MS are attributed by the server's profiler (req-profile.mjs) unless opts.attribute says otherwise;
// the site log by the same profiler unless opts.siteAttribute says otherwise.
let monitor = null, timer = null, blockTimer = null, stampTimer = null;
export function startLoopHealth({ everyMs = LAG_SAMPLE_MS, blockEveryMs = BLOCK_TICK_MS, ...opts } = {}) {   // opts: createLoopMonitor seams (tests)
  if (monitor) return monitor;
  installSpawnCounter();
  const sitesFile = process.env.HQ_LOOP_SITES_FILE || null;
  // own time only where a test reads the site log (HQ_LOOP_SITES_FILE): the live server keeps no stamps and times
  // no process start (opts.own: tests)
  const own = Object.prototype.hasOwnProperty.call(opts, 'own') ? opts.own : (sitesFile ? ownClock : null);
  const ownSpawn = Object.prototype.hasOwnProperty.call(opts, 'ownSpawn') ? opts.ownSpawn : (own === ownClock ? () => SPAWN.ms : null);
  if (own === ownClock) timeSpawns(true);   // the own clock holds the ms inside process starts: timed from here to stopLoopHealth
  monitor = createLoopMonitor({ tickMs: blockEveryMs, attribute: profileAttribute, siteAttribute: profileAttribute, ...opts, own, ownSpawn });
  timer = setInterval(() => { monitor.sample(); if (sitesFile) writeSites(sitesFile); }, everyMs);
  timer.unref?.();
  blockTimer = setInterval(() => monitor.tick(), blockEveryMs);
  blockTimer.unref?.();
  if (typeof own === 'function') { stampTimer = setInterval(() => monitor?.stamp(), OWN_STAMP_MS); stampTimer.unref?.(); }
  return monitor;
}
export function stopLoopHealth() { if (timer) clearInterval(timer); if (blockTimer) clearInterval(blockTimer); if (stampTimer) clearInterval(stampTimer); monitor?.stop(); monitor = null; timer = null; blockTimer = null; stampTimer = null; timeSpawns(false); }
// the site log of this process's monitor ([] before startLoopHealth), and its file (HQ_LOOP_SITES_FILE, above)
export const siteBlocks = () => monitor?.siteBlocks?.() || [];
// For dispatch-state.mjs: the monitor runs in this process (the server), and the block timer's lateness now
export const loopWatched = () => !!monitor;
export const timersLateMs = () => (monitor ? monitor.lateMs() : 0);
// every sample, changed or not (own time): n counts the writes, so a reader that saw n waits for n + 2 to have a
// whole sample period after its own moment; ownNowMs is the own clock then (null without own time)
let sitesWrites = 0;
const ownNowRounded = () => { const o = monitor?.ownNow?.(); return Number.isFinite(o) ? Math.round(o) : null; };
function writeSites(file) {
  try { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, n: sitesWrites + 1, ownNowMs: ownNowRounded(), blocks: siteBlocks() })); fs.renameSync(tmp, file); sitesWrites++; } catch {}
}
const NO_BLOCKS = Object.freeze({ longBlocks: 0, blockedPct: 0, worstMs: 0, slowBlocks: 0 });
export function loopSnapshot() {
  const m = monitor ? monitor.read() : { eventLoopLagMs: { ...EMPTY_LAG }, rssMB: Math.round(process.memoryUsage.rss() / 1048576), lagOk: true, loopBlocks: { ...NO_BLOCKS, by: [] } };
  return { eventLoopLagMs: m.eventLoopLagMs, rssMB: m.rssMB, phasesMs: phasesMs(), spawnsPerMin: spawnStats().perMin, lagOk: m.lagOk, loopBlocks: m.loopBlocks };
}

// ---------- payload fields (heartbeat, history rows, /api/v2/health) ----------
// The health suites (tests/server/health-history.mjs) assert the exact keys of runtime/health.json, the history rows
// and /api/v2/health. So the fields are added on the real HQ folder, or in a
// scratch HQ_ENV with HQ_LOOP_FIELDS=1, and on the live server only. The `ok` rule (two blocks over 3 s within 2 min, or over 20% of those 2 min blocked) applies everywhere: it
// changes a value, not the keys. loopBlocks (the rule's own counts) rides along after the four fields.
export const loopFieldsOn = (scratch) => !scratch || process.env.HQ_LOOP_FIELDS === '1';
export const LOOP_ROW_KEYS = ['lagP99', 'lagMax', 'rssMB', 'spawnsPerMin'];
export const loopFields = (s = loopSnapshot()) => ({ eventLoopLagMs: s.eventLoopLagMs, rssMB: s.rssMB, phasesMs: s.phasesMs, spawnsPerMin: s.spawnsPerMin, loopBlocks: s.loopBlocks });
export const loopRow = (s = loopSnapshot()) => ({ lagP99: s.eventLoopLagMs.p99, lagMax: s.eventLoopLagMs.max, rssMB: s.rssMB, spawnsPerMin: s.spawnsPerMin });
