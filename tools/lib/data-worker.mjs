// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The server's dashboard build off the event loop.
// The synchronous part of buildData (readTasks over every task folder, scanUsage over every transcript record) would
// freeze the server for seconds at a time while a dashboard is open. Here it runs in one worker_thread, so the main
// thread only posts the inputs and parses the JSON that comes back.
//   createDataWorker({ log })  main thread: { build(inputs) -> Promise of { data, js, phases, heapMB, usage },
//                              stop, stats }. One worker, started on the first build and kept (its usage cache
//                              stays warm); unref, so it never keeps a process alive. A worker that dies, errors or
//                              does not answer in BUILD_TIMEOUT_MS is replaced on the next build and that build
//                              rejects; one whose heap passed RECYCLE_MB after a build is replaced before the next.
//   inputs: { procs (the process snapshot Map the main thread read, or null; left out, the build has none: this
//             build takes no snapshot of its own), running (seat names the dispatcher holds a live child for), pidCheck,
//             maxAgeMs, server (serverInfo), repos (the server's git snapshot repos, never null), gitWarming, liveRuns
//             (a copy of the dispatcher's dispatch.liveRuns rows {id, kind, n, seat}, or null; buildData hands it to
//             mapBusyState as on the main thread) }. The worker never runs git: repos come from the main thread.
//   Not in this build: the transcript usage scan and the per-seat 14-day usage (one sign-in per person), so the worker
//   answers no usage14d and scanGrown reads no transcript; the process snapshot and the pid check come from
//   empty-state.mjs (claudeAliveIn: nothing alive).
//   execFileOff(file, args, opts) a program started from a helper thread (below), for the server's periodic PowerShell
//   The worker side (this file run as a worker): imports hq.mjs, runs buildDataAsync with those inputs, writes
//   <HQ_ENV>\dashboard\data.js (temp file plus rename) and answers { json, phases, heapMB, usage }.
//   dataWorkerOn(env)          false when HQ_DATA_WORKER=0 (the server then builds on its own thread)
//   compactUsageCache(cache)   the usage cache's memory: each record's project, model and session strings are
//                              interned, so the cache takes far less memory than a copy of each string per
//                              record would. Entries already compacted are skipped.
// Memory bounds: a build in an isolate with no heap limit could grow the server's memory without end. Bounds:
//   scanGrown(opts)            the transcript usage scan is not in this build: it reads no file and answers
//                              { files: [], changed: 0, grown: 0, grownBytes: 0 } for any root, so hq.mjs scanUsageFiles
//                              (same arguments, same answer shape) finds no usage records.
//   WORKER_LIMITS              the data worker runs with resourceLimits { maxOldGenerationSizeMb: 1024,
//                              maxYoungGenerationSizeMb: 32 } (the exec helper with HELPER_LIMITS, 64 and 8); a build
//                              past them ends the worker (ERR_WORKER_OUT_OF_MEMORY: counted, one log line, that build
//                              rejects, the worker replaced on the next build) instead of growing the server.
//                              Every worker gets the same limits, because resourceLimits are fixed when a Worker is made
//                              and each fresh worker's first build loads the whole usage cache cold, which a big cache
//                              can push to hundreds of MB of old generation; a lower limit would fail every build after
//                              a recycle and the first build after each server start (hq.mjs then builds that one on
//                              its own thread)
//   HARD_LIMIT_MB              1024: no data worker's old generation passes it, whatever limits are asked for and however
//                              many out-of-memory ends come in a row (oldGenerationMb(limits) caps the ask)
//   RECYCLE_MB                 512: a worker whose resting heap is over it after a build is
//                              replaced before the next. A worker's resting heap is mostly the cache itself: a fresh worker reloads the same cache cold, so a recycle frees
//                              nothing unless something else grew
//   createDataWorker(opts)     also takes limits (old generation capped at HARD_LIMIT_MB), WorkerCtor and now (tests:
//                              the clock); stats adds limits, hardLimitMb, recycleMb, ooms, failed (builds failed since
//                              the start), failedInARow and failingSince
//   ALERT_AFTER_FAILS          5: that many failed builds in a row write one log line with the heap numbers, once per
//                              episode; the next good build ends the episode. A build stop cuts short is not a failed
//                              build.
// The worker carries the usage cache and a build's garbage on top, and V8 keeps the heap it grew to:
//   fullCollector            the worker's own collector (gc({ type: 'major', flavor: 'last-resort' }) through the
//                              --expose-gc flag and a fresh context; null when it cannot be had). serveBuilds runs it
//                              after each build, before it answers, so the heap goes back to what the worker keeps, off
//                              the server's loop, and heapMB (RECYCLE_MB's test) is that resting heap, garbage left out.
//                              HQ_WORKER_GC=0 leaves it out.
//   writeUsageCache(file, cache)  the usage cache saved in slices of one reused buffer (below), never one 48 MB string
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { claudeAliveIn } from './empty-state.mjs';   // serveBuilds: nothing alive (no session tracking in this build)

export const BUILD_TIMEOUT_MS = 5 * 60 * 1000;
// the memory bounds of the header
export const HARD_LIMIT_MB = 1024;
export const RECYCLE_MB = 512;
export const WORKER_LIMITS = Object.freeze({ maxOldGenerationSizeMb: HARD_LIMIT_MB, maxYoungGenerationSizeMb: 32 });
export const ALERT_AFTER_FAILS = 5;
export const HELPER_LIMITS = Object.freeze({ maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 });
const SELF = fileURLToPath(import.meta.url);
export const dataWorkerOn = (env = process.env) => env.HQ_DATA_WORKER !== '0';
export const workerGcOn = (env = process.env) => env.HQ_WORKER_GC !== '0';
// a function that runs a full, memory-reducing collection of this isolate, or null. The flag is the process's;
// only a context made after it carries gc, and nothing else in HQ asks for one.
export function fullCollector() {
  try {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    if (typeof gc !== 'function') return null;
    return () => { try { gc({ type: 'major', execution: 'sync', flavor: 'last-resort' }); return true; } catch { return false; } };
  } catch { return null; }
}

// ---------- the usage cache's memory ----------
const POOL = new Map();
const DONE = new WeakSet();
const intern = (s) => { if (typeof s !== 'string') return s; const v = POOL.get(s); if (v !== undefined) return v; POOL.set(s, s); return s; };
// records: [key, t, in, out, cacheWrite, cacheRead, project, model, sessionId] (a cache file an older build wrote)
export function compactUsageCache(cache) {
  let n = 0;
  for (const c of Object.values(cache || {})) {
    if (!c || !Array.isArray(c.r) || DONE.has(c.r)) continue;
    for (const r of c.r) if (Array.isArray(r)) { r[6] = intern(r[6]); r[7] = intern(r[7]); r[8] = intern(r[8]); n++; }
    DONE.add(c.r);
  }
  return n;
}
export const usageCacheCounts = (cache) => {
  let files = 0, records = 0;
  for (const c of Object.values(cache || {})) { files++; records += Array.isArray(c?.r) ? c.r.length : 0; }
  return { files, records, strings: POOL.size };
};
// the transcript usage scan is not in this build (one sign-in per person; limits come from the CLI's own outputs):
// no root is listed and no transcript is read, whatever the arguments. The answer keeps the old shape, so a caller's
// usage figures are empty instead of failing.
export async function scanGrown() {
  return { files: [], changed: 0, grown: 0, grownBytes: 0 };
}

// the usage cache written in slices. saveUsageCacheAsync (hq.mjs) made the whole file one JSON.stringify string
// and writeFile one buffer of it: two copies of the whole cache's text, every 5 minutes in the data worker on top of
// the cache itself. Here each entry is stringified on its own into one reused
// buffer of SLICE_BYTES, written when full (an entry longer than it is written by itself), so a save holds one entry's
// text and the buffer; the file is the text JSON.stringify(cache) gives (same key order, an undefined value left out).
// An entry changed while an earlier slice is written goes in as it is then (each entry is whole). { slices, bytes }.
export const SLICE_BYTES = 1 << 20;
export async function writeUsageCache(file, cache, { sliceBytes = SLICE_BYTES, fsp = fs.promises } = {}) {
  const fh = await fsp.open(file, 'w');
  const buf = Buffer.allocUnsafe(sliceBytes);
  let n = 0, slices = 0, bytes = 0, first = true;
  const flush = async () => { if (n) { await fh.write(buf, 0, n); slices++; bytes += n; n = 0; } };
  const put = async (s) => {
    const len = Buffer.byteLength(s);
    if (n + len > sliceBytes) await flush();
    if (len > sliceBytes) { await fh.write(s); slices++; bytes += len; return; }
    n += buf.write(s, n);
  };
  try {
    await put('{');
    for (const k of Object.keys(cache || {})) {
      const s = JSON.stringify(cache[k]);
      if (s === undefined) continue;
      await put(`${first ? '' : ','}${JSON.stringify(k)}:${s}`);
      first = false;
    }
    await put('}');
    await flush();
  } finally { await fh.close(); }
  return { slices, bytes };
}

// ---------- main thread ----------
// the old generation a data worker is made with: the limit asked for, never above HARD_LIMIT_MB (none
// given, or not a positive number: HARD_LIMIT_MB)
export function oldGenerationMb(limits) {
  const n = Number(limits?.maxOldGenerationSizeMb);
  return Number.isFinite(n) && n > 0 ? Math.min(n, HARD_LIMIT_MB) : HARD_LIMIT_MB;
}
export function createDataWorker({ log = () => {}, timeoutMs = BUILD_TIMEOUT_MS, recycleMb = RECYCLE_MB, limits = WORKER_LIMITS, WorkerCtor = Worker, now = Date.now } = {}) {
  // a bounded isolate: every worker is made with these same limits, its old generation capped at
  // HARD_LIMIT_MB (no doubling after an out-of-memory end): resourceLimits are fixed when a Worker is made, and
  // each fresh worker's first build loads the whole usage cache cold, so the limit must fit that load
  const lim = Object.freeze({ ...limits, maxOldGenerationSizeMb: oldGenerationMb(limits) });
  let w = null, seq = 0, builds = 0, restarts = 0, lastMs = null, lastHeapMB = null, lastGcMs = null, recycle = false, ooms = 0;
  // failed builds since the start and in a row; episode: the run of failures since the last good build
  // ({ since, logged, last }); oomsAtGood: ooms at the last good build (the episode's out-of-memory ends are the rest)
  let failed = 0, inARow = 0, episode = null, oomsAtGood = 0;
  const pending = new Map();
  // count false: stop (a build still waiting is rejected, but it did not fail)
  const failAll = (e, count = true) => { for (const p of pending.values()) { clearTimeout(p.timer); (count ? p.reject : p.abort)(e); } pending.clear(); };
  const drop = (why, count = true) => {
    const old = w; w = null;
    if (old) { restarts++; old.removeAllListeners(); old.terminate().catch(() => {}); }
    if (why) failAll(new Error(why), count);
  };
  // ALERT_AFTER_FAILS failed builds in a row write one log line for the episode, with the heap numbers; the next good
  // build ends the episode
  const isoNow = () => { const t = Number(now()); return new Date(Number.isFinite(t) ? t : Date.now()).toISOString(); };
  const failedBuild = (e) => {
    failed++; inARow++;
    episode ||= { since: isoNow(), logged: false, last: '' };
    episode.last = String(e?.message || e).slice(0, 200);
    if (inARow < ALERT_AFTER_FAILS || episode.logged) return;
    episode.logged = true;
    const heap = Number.isFinite(lastHeapMB) ? `${lastHeapMB} MB` : 'none yet';
    log(`data worker: ${inARow} builds failed in a row since ${episode.since} (${failed} since the server started; the last: ${episode.last}); resting heap after the last good build ${heap}, recycle line ${recycleMb} MB, old generation limit ${lim.maxOldGenerationSizeMb} MB (hard limit ${HARD_LIMIT_MB} MB), out-of-memory ends ${ooms - oomsAtGood} in this run and ${ooms} since the server started`);
  };
  const goodBuild = () => { inARow = 0; episode = null; oomsAtGood = ooms; };
  const start = () => {
    w = new WorkerCtor(SELF, { workerData: { hqDataWorker: true }, resourceLimits: { ...lim } });
    w.unref();
    const me = w;
    w.on('message', (m) => {
      const p = pending.get(m?.id);
      if (!p) return;
      pending.delete(m.id); clearTimeout(p.timer);
      if (!m.ok) return p.reject(new Error(m.error || 'data worker failed'));
      lastHeapMB = m.heapMB ?? null; lastGcMs = m.gcMs ?? null;
      if (Number.isFinite(lastHeapMB) && lastHeapMB > recycleMb) recycle = true;
      try { p.resolve({ data: JSON.parse(m.json), js: `window.HQ_DATA = ${m.json};\n`, phases: m.phases || {}, heapMB: lastHeapMB, usage: m.usage || null, usage14d: m.usage14d || null, spawned: m.spawned || [] }); }
      catch (e) { p.reject(e); }
    });
    w.on('error', (e) => {
      if (w !== me) return;
      const oom = e?.code === 'ERR_WORKER_OUT_OF_MEMORY';
      if (oom) ooms++;
      log(oom ? `data worker: out of memory at its ${lim.maxOldGenerationSizeMb} MB heap limit, replaced on the next build` : `data worker: ${e?.message || e}`);
      drop(`data worker: ${e?.message || e}`);
    });
    w.on('exit', (code) => { if (w === me) drop(`data worker exited (${code})`); });
  };
  const build = (inputs = {}) => new Promise((resolve, reject) => {
    const id = ++seq, t0 = Date.now();
    const p = {
      resolve: (r) => { builds++; lastMs = Date.now() - t0; goodBuild(); resolve(r); },
      reject: (e) => { try { failedBuild(e); } catch {} reject(e); },
      abort: reject,
      timer: null,
    };
    if (recycle && !pending.size) { recycle = false; log(`data worker: heap ${lastHeapMB} MB after the last build, starting a fresh one (recycle line ${recycleMb} MB)`); drop(null); }
    // a worker that cannot be made fails this build here (counted); nothing builds on this thread in its place
    try { if (!w) start(); } catch (e) { if (w) drop(null); return p.reject(e); }
    p.timer = setTimeout(() => { if (pending.has(id)) { log(`data worker: no answer in ${Math.round(timeoutMs / 1000)} s, replaced`); drop(`data worker: no answer in ${Math.round(timeoutMs / 1000)} s`); } }, timeoutMs);
    p.timer.unref?.();
    pending.set(id, p);
    try { w.postMessage({ id, inputs }); } catch (e) { pending.delete(id); clearTimeout(p.timer); p.reject(e); }
  });
  return {
    build,
    stop: () => drop('data worker stopped', false),
    stats: () => ({ running: !!w, builds, restarts, lastMs, heapMB: lastHeapMB, gcMs: lastGcMs, limits: { ...lim }, hardLimitMb: HARD_LIMIT_MB, recycleMb, ooms, failed, failedInARow: inARow, failingSince: episode?.since || null }),
  };
}

// ---------- worker thread ----------
async function serveBuilds() {
  const hq = await import('../hq.mjs');
  const lh = await import('./loop-health.mjs');
  const { PATHS } = await import('./config.mjs');
  const writeDataJs = (json) => {
    const out = path.join(PATHS.dash, 'data.js'), tmp = `${out}.${process.pid}.w.tmp`;
    try { fs.mkdirSync(PATHS.dash, { recursive: true }); fs.writeFileSync(tmp, `window.HQ_DATA = ${json};\n`); fs.renameSync(tmp, out); }
    catch { try { fs.unlinkSync(tmp); } catch {} }
  };
  const collect = workerGcOn() ? fullCollector() : null;   // the worker's own collector
  let queue = Promise.resolve();
  parentPort.on('message', (m) => {
    queue = queue.then(async () => {
      try {
        const { procs: given, running = [], ...rest } = m?.inputs || {};
        // no procs given: this build has none (it takes no process snapshot of its own, so nothing is spawned here)
        const procs = given === undefined ? null : given;
        const data = await hq.buildDataAsync({ pidCheck: procs?.size ? 'snapshot' : 'pid', ...rest, alive: claudeAliveIn(procs), running: new Set(running) });
        const json = JSON.stringify(data);
        writeDataJs(json);
        const ph = lh.phasesMs();
        const answer = { id: m.id, ok: true, json, phases: { scanUsage: ph.scanUsage, rest: ph.rest }, usage: hq.usageCacheStats?.() || null, spawned: [] };
        // the build's garbage goes before the answer, so the heap given back and reported is what the worker keeps
        const gcAt = Date.now();
        if (collect?.()) answer.gcMs = Date.now() - gcAt;
        answer.heapMB = Math.round(v8.getHeapStatistics().used_heap_size / 1048576);
        parentPort.postMessage(answer);
      } catch (e) {
        parentPort.postMessage({ id: m?.id, ok: false, error: String(e?.stack || e?.message || e).slice(0, 2000) });
      }
    });
  });
}
if (!isMainThread && workerData?.hqDataWorker) serveBuilds().catch((e) => { throw e; });

// ---------- child processes from a helper thread ----------
// on Windows a spawn blocks the thread that starts it while the process is created, and a PowerShell start can take
// hundreds of ms of the server's event loop. execFileOff starts
// the program from one helper thread instead (started on first use, unref) and answers { error, code, stdout, stderr }
// (error: the message or null), never rejecting. opts: execFile's plain options (timeout, maxBuffer, windowsHide,
// env, cwd). The spawn is counted on this thread (loop-health countSpawn) when count is given. Without a helper
// thread (it failed to start or died) it runs execFile here, as before.
let helper = null, helperSeq = 0;
const helperPending = new Map();
function helperThread() {
  if (helper) return helper;
  try {
    const w = new Worker(SELF, { workerData: { hqExecHelper: true }, resourceLimits: { ...HELPER_LIMITS } });   // bounded
    w.unref();
    const fail = (why) => { if (helper === w) helper = null; for (const r of helperPending.values()) r({ error: why, code: null, stdout: '', stderr: '' }); helperPending.clear(); };
    // ref while a call waits (a one-shot CLI must not exit before the answer), unref when none does
    w.on('message', (m) => { const r = helperPending.get(m?.id); if (r) { helperPending.delete(m.id); if (!helperPending.size) w.unref(); r(m); } });
    w.on('error', (e) => fail(String(e?.message || e)));
    w.on('exit', () => fail('exec helper exited'));
    return (helper = w);
  } catch { return null; }
}
export function execFileOff(file, args = [], opts = {}, { count = null } = {}) {
  try { count?.(file); } catch {}
  const w = helperThread();
  if (!w) {
    return import('node:child_process').then((cp) => new Promise((resolve) => {
      const c = cp.execFile(file, args, opts, (err, stdout, stderr) => resolve({ error: err ? String(err.message || err) : null, code: err?.code ?? null, stdout: String(stdout || ''), stderr: String(stderr || '') }));
      c.stdin?.end();
    }));
  }
  return new Promise((resolve) => {
    const id = ++helperSeq;
    helperPending.set(id, resolve);
    w.ref();
    w.postMessage({ id, file, args, opts });
  });
}
async function serveExec() {
  const cp = await import('node:child_process');
  parentPort.on('message', ({ id, file, args, opts }) => {
    try {
      const c = cp.execFile(file, args, opts, (err, stdout, stderr) => parentPort.postMessage({ id, error: err ? String(err.message || err) : null, code: err?.code ?? null, stdout: String(stdout || ''), stderr: String(stderr || '') }));
      c.stdin?.end();
    } catch (e) { parentPort.postMessage({ id, error: String(e?.message || e), code: null, stdout: '', stderr: '' }); }
  });
}
if (!isMainThread && workerData?.hqExecHelper) serveExec().catch((e) => { throw e; });
