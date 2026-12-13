// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One shared system reading for the server's timers: the memory brake every 10 s (resources.mjs), the health history
// every 60 s (health.mjs), the process trees every 30 s (proctree.mjs refreshOwn) and the 60 s data build (hq.mjs
// buildOnce, through claudeProcs). ONE reading answers all of them, at most once per MIN_GAP_MS (60 s) whatever the
// callers ask, from one long-lived PowerShell (below).
//   reading({ maxAgeMs = 60000, listening = false })  -> Promise of the last reading when it is younger than maxAgeMs,
//                 else a new one; callers at the same time share one PowerShell. While the last PowerShell started
//                 under MIN_GAP_MS ago the last reading stands in (null when there is none), however young the caller
//                 wanted it. A PowerShell that fails or times out (15 s) answers null and keeps the last reading.
//                 listening: the caller wants netstat's listening rows (no caller in this build asks); they are
//                 read in the next PowerShell once the last ones are LISTEN_MS (5 min) old, and every reading carries
//                 the newest rows read (listeningAt says when).
//   peek        -> the last reading or null; never starts anything (the 10 s brake tick, admission, triage)
//   invalidate  the next reading after the gap is a new one whatever its maxAgeMs (proctree after a kill)
//   claim       true, and the gap starts now, only with no reading, none on its way and the gap over: a caller's own
//                 one-off read that counts against the gap (resources.mjs readMemory in a process with no reading yet)
//   ageMs       the last reading's age in ms (Infinity with none)
//   claudeProcs(r = peek)  -> the claude.exe and cmd.exe rows of a reading, a Map
//                 pid -> { pid, ppid, name (lower case), cmd, created }, or null with no reading: the 60 s data build
//                 hands it to the data worker (hq.mjs buildOnce), which then starts no PowerShell of its own
//   A reading: { at (ISO, when PowerShell read it), atMs (when it started, the age of the reading), mem: { commitPct,
//                totalVirtualKB, freeVirtualKB }, headroom: { headroomGB }, freeDiskGB: { <drive>: GB }, pool: { pagedMB,
//                nonpagedMB }, cim (CIM_COMMAND's output, empty-state.mjs), os, perf, procs:
//                [{ pid, ppid, name, commandLine, created, session, ws, priv }], listening, listeningAt, unreadable }
//                (os, perf, procs, listening and unreadable as parseReading builds them).
// Never admin rights; nothing is killed or changed. Off Windows reading answers null and starts nothing.
// The reading starts no powershell.exe of its own. Its script runs in ps-reader.mjs's one long-lived PowerShell
// (started hidden, reused across ticks, restarted once on the next reading after a timeout or exit), so a reading is a
// request, not a process: one PowerShell per server start (plus a restart after a failure and a renewal after 1000
// scripts). The 60 s gap between readings and the 15 s timeout hold for it: a run that fails or times out answers null
// and keeps the last reading. Node gives two numbers itself: the script runs no second Win32_OperatingSystem query,
// and a reading's os block is os.totalmem / 1024
// (TotalVisibleMemorySize, the same KB) and os.freemem / 1024 (FreePhysicalMemory, the
// same counter, read when the answer is parsed) beside CIM_COMMAND's own Win32_OperatingSystem line (TotalVirtualMemorySize,
// FreeVirtualMemory). netstat's listening rows come from Get-NetTCPConnection in the same rows (ps-reader.mjs listenRows,
// IPv4 as `netstat -ano -p TCP`); unreadable names 'Get-NetTCPConnection' when it lists none.
//   spawnsPerHour, spawnSites  ps-reader.mjs's timer spawn counter, re-exported: the reader's starts and restarts and
//                 every other noted timer spawn of the hour
// The GPU's temperature, load and memory,
// from ps-reader.mjs's long-lived nvidia-smi (one process per server start, its own 60 s loop, never one per reading):
//   startGpu    the GPU reader starts (the live server's health.mjs startHealth; HQ_GPU=1 on another); again changes
//                 nothing. Until it ran in this process every GPU read below answers null and starts nothing
//   gpu({ maxAgeMs, now })  the hottest GPU's newest row at most maxAgeMs (GPU_FRESH_MS, 3 min) old, or null: { at,
//                 index, name, tempC, loadPct, memUsedMB, memTotalMB }. An nvidia-smi that exited is started again here,
//                 at most every 10 min (ps-reader.mjs GPU_RETRY_MS)
//   gpuRows     every GPU's newest rows, { <index>: rows oldest first } (the ops lane's gpu-hot check reads two in a row;
//                 it restarts an nvidia-smi that exited as gpu does, so the alert never waits for a page load)
//   gpuView({ now })  GET /api/v2/health's gpu: null until startGpu ran, else { ok: true, at, name, tempC, loadPct,
//                 memUsedMB, memTotalMB, hot } or { ok: false, why } (no nvidia-smi, no fresh line)
//   gpuWords(g), gpuBits(g, { temp }), gpuLine(view)  the words: 'GPU 60 °C, load 30%, memory 4.0 of 8.0 GB' (gpuBits:
//                 the same without 'GPU', and with temp false without the temperature); the digests' one line, 'GPU: 60
//                 °C, load 30%, memory 4.0 of 8.0 GB', or 'GPU: no reading (<why>)' (GB are MiB / 1024)
//   GPU_HOT_C (85), GPU_HOT_RUN (2)  the ops lane's gpu-hot rule: over 85 °C in 2 readings in a row
// Test seams (_internals): setRunner(fn(file, args, opts) -> Promise of { error, stdout }, a stand-in for one run of the
// script as `powershell.exe -EncodedCommand`: tests see the arguments a one-off run would get), setClock(fn),
// setNodeMem({ totalKB, freeKB }) (the os block's two Node numbers), reset, stats -> { spawns (processes started for
// the shared reading: claims plus the reader's starts, or plus one per stand-in run, as a stand-in plays a one-off
// powershell.exe), reads, lastSpawnMs (an older name, kept: when the 60 s gap started, the last read or claim) and
// lastReadMs (the same), inflight, reader (ps-reader stats; null with a stand-in) }.
import os from 'node:os';
import path from 'node:path';
// the commit headroom reader is not in this build: its empty-state stand-ins answer (an empty CIM_COMMAND, so each
// reading lists CIM_COMMAND as unreadable, with no headroom, no commit percent and no C: free space)
import { CIM_COMMAND, parseCim, computeHeadroom } from './empty-state.mjs';
import { shared as psReader, noteSpawn, listenRows, spawnsPerHour, spawnSites, sharedGpu } from './ps-reader.mjs';   // the long-lived reader and the GPU one
export { spawnsPerHour, spawnSites };

export const MIN_GAP_MS = 60 * 1000;
export const DEFAULT_MAX_AGE_MS = 60 * 1000;
export const LISTEN_MS = 5 * 60 * 1000;
export const TIMEOUT_MS = 15 * 1000;
const GB = 2 ** 30, MB = 2 ** 20, KB = 1024;
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PERF = 'AvailableBytes,CommittedBytes,CommitLimit,PoolPagedBytes,PoolPagedResidentBytes,PoolNonpagedBytes,ModifiedPageListBytes,StandbyCacheCoreBytes,StandbyCacheNormalPriorityBytes,StandbyCacheReserveBytes,FreeAndZeroPageListBytes,CacheBytes,SystemCacheResidentBytes';
// The process, memory counter and listening queries plus CIM_COMMAND (run as it is, its lines kept as one string), with
// no second Win32_OperatingSystem query (Node and CIM_COMMAND's first line give its four numbers) and netstat as
// Get-NetTCPConnection rows
export const script = (listening) => [
  "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $u=@()",
  '$cim=@(& { ' + CIM_COMMAND + ' }) -join "`n"',
  "if (-not $cim) { $u+='CIM_COMMAND' }",
  "$p=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate,SessionId,WorkingSetSize,PrivatePageCount | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name; commandLine=$_.CommandLine; created=if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }; session=$_.SessionId; ws=[int64]$_.WorkingSetSize; priv=[int64]$_.PrivatePageCount } })",
  "if (-not $p.Count) { $u+='Win32_Process' }",
  `$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory | Select-Object ${PERF}`,
  "if (-not $m) { $u+='Win32_PerfFormattedData_PerfOS_Memory' }",
  listening ? `$l=@(${listenRows({ ipv4: true })}); if (-not $l.Count) { $u+='Get-NetTCPConnection' }` : '$l=$null',
  "[pscustomobject]@{ at=(Get-Date).ToUniversalTime().ToString('o'); cim=$cim; procs=$p; perf=$m; listening=$l; unreadable=$u } | ConvertTo-Json -Compress -Depth 4",
].join('; ');
const argsOf = (sc) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(sc, 'utf16le').toString('base64')];
const OPTS = { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 64 << 20 };

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const toMB = (b) => (num(b) === null ? null : Math.round(num(b) / MB));
let runner = null;    // tests: a stand-in for one run of the script
let clock = () => Date.now();
let nodeMem = () => ({ totalKB: Math.round(os.totalmem() / KB), freeKB: Math.floor(os.freemem() / KB) });
let LAST = null, INFLIGHT = null, lastReadMs = -Infinity, STALE = false, WANT_LISTEN = false, claims = 0, reads = 0, standIns = 0;
let LISTEN = { rows: null, atMs: null };

// PURE apart from the os block's two Node numbers (mem: setNodeMem in tests): the PowerShell's JSON -> a reading (null
// when it is not one). An answer that carries its own os block (a fixture) keeps it.
export function parseReading(stdout, { atMs = Date.now(), ramGB = os.totalmem() / GB, mem = nodeMem() } = {}) {
  let j; try { j = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const procs = [].concat(j.procs || []).filter((p) => p && Number.isInteger(p.pid)).map((p) => ({ pid: p.pid, ppid: Number(p.ppid) || 0, name: String(p.name || ''), commandLine: String(p.commandLine || ''), created: p.created || null, session: num(p.session), ws: num(p.ws), priv: num(p.priv) }));
  const cim = typeof j.cim === 'string' ? j.cim : '';
  const input = parseCim(cim, ramGB);
  const [total, free] = (cim.split(/\r?\n/)[0] || '').trim().split(/\s+/).map(Number);
  const commitPct = total > 0 && free >= 0 && free <= total ? (100 * (total - free)) / total : null;
  const perf = j.perf && typeof j.perf === 'object' ? j.perf : null;
  const listening = Array.isArray(j.listening) ? j.listening.map(String) : typeof j.listening === 'string' ? [j.listening] : null;
  const unreadable = [].concat(j.unreadable || []).map(String);
  let osBlock = j.os && typeof j.os === 'object' ? j.os : null;
  if (!('os' in j)) {   // Win32_OperatingSystem's four numbers without its second query
    const virt = total > 0 && free >= 0 && free <= total;
    osBlock = { TotalVisibleMemorySize: num(mem?.totalKB), FreePhysicalMemory: num(mem?.freeKB), TotalVirtualMemorySize: virt ? total : null, FreeVirtualMemory: virt ? free : null };
    if (!virt && !unreadable.includes('Win32_OperatingSystem')) unreadable.push('Win32_OperatingSystem');
  }
  return {
    at: typeof j.at === 'string' && Number.isFinite(Date.parse(j.at)) ? j.at : new Date(atMs).toISOString(), atMs,
    mem: { commitPct, totalVirtualKB: total > 0 ? total : null, freeVirtualKB: total > 0 && free >= 0 ? free : null },
    headroom: { headroomGB: input ? computeHeadroom(input).headroomGB : null },
    freeDiskGB: input ? { ...input.freeDiskGB } : {},
    pool: { pagedMB: toMB(perf?.PoolPagedBytes), nonpagedMB: toMB(perf?.PoolNonpagedBytes) },
    cim, os: osBlock, perf, procs, listening, listeningAt: null,
    unreadable,
  };
}

function start(now) {
  lastReadMs = now; STALE = false; reads++;
  const listen = WANT_LISTEN && (LISTEN.atMs === null || now - LISTEN.atMs >= LISTEN_MS);
  if (listen) WANT_LISTEN = false;
  const sc = script(listen);
  if (runner) standIns++;
  const p = Promise.resolve()
    .then(() => (runner ? runner(PS_EXE, argsOf(sc), OPTS) : psReader().run(sc, { timeoutMs: TIMEOUT_MS })))
    .then((r) => {
      if (r?.error) return null;
      const got = parseReading(r?.stdout, { atMs: now });
      if (!got) return null;
      if (listen && got.listening) LISTEN = { rows: got.listening, atMs: now };
      got.listening = LISTEN.rows; got.listeningAt = LISTEN.atMs === null ? null : new Date(LISTEN.atMs).toISOString();
      if (!LAST || got.atMs >= LAST.atMs) LAST = got;
      return got;
    })
    .catch(() => null)
    .finally(() => { if (INFLIGHT === p) INFLIGHT = null; });
  INFLIGHT = p;
  return p;
}
export function reading({ maxAgeMs = DEFAULT_MAX_AGE_MS, listening = false } = {}) {
  if (listening) WANT_LISTEN = true;
  const now = clock();
  if (LAST && !STALE && now - LAST.atMs < maxAgeMs) return Promise.resolve(LAST);
  if (INFLIGHT) return INFLIGHT;
  if (now - lastReadMs < MIN_GAP_MS) return Promise.resolve(LAST);
  if (!runner && process.platform !== 'win32') return Promise.resolve(null);
  return start(now);
}
export const peek = () => LAST;
export function invalidate() { STALE = true; }
// A caller's own one-off read counts against the gap: true (and the gap starts now) only with no reading, none on its
// way and the gap over. resources.mjs readMemory in a process that has no reading yet (a CLI, a suite's child); its
// powershell.exe is noted in the spawn counter (site 'resources-cold').
export function claim() {
  const now = clock();
  if (LAST || INFLIGHT || now - lastReadMs < MIN_GAP_MS) return false;
  lastReadMs = now; claims++;
  noteSpawn('resources-cold', Date.now());
  return true;
}
export function claudeProcs(r = LAST) {
  if (!r || !Array.isArray(r.procs) || !r.procs.length) return null;
  const out = new Map();
  for (const p of r.procs) {
    const name = String(p.name || '').toLowerCase();
    if (name === 'claude.exe' || name === 'cmd.exe') out.set(p.pid, { pid: p.pid, ppid: p.ppid, name, cmd: p.commandLine || '', created: p.created || null });
  }
  return out;
}
// the age of the last reading in ms (Infinity with none)
export const ageMs = (now = clock()) => (LAST ? now - LAST.atMs : Infinity);

// the GPU (the header has the contract) ----------
export const GPU_FRESH_MS = 3 * 60 * 1000;
export const GPU_HOT_C = 85;
export const GPU_HOT_RUN = 2;
let GPU_ON = false;
export function startGpu() { GPU_ON = true; return sharedGpu().start(); }
// the GPU reader for a read: an nvidia-smi that exited is started again (at most every 10 min: ps-reader.mjs's rule)
function gpuReader() {
  const r = sharedGpu();
  if (!r.state().running) r.start();
  return r;
}
export function gpuRows() { return GPU_ON ? gpuReader().rows() : {}; }
export function gpu({ maxAgeMs = GPU_FRESH_MS, now = clock() } = {}) {
  if (!GPU_ON) return null;
  const r = gpuReader();
  let best = null;
  for (const rows of Object.values(r.rows())) {
    const x = rows.at(-1);
    if (!x || !Number.isFinite(x.tempC) || now - x.at > maxAgeMs || x.at > now + 60000) continue;
    if (!best || x.tempC > best.tempC) best = x;
  }
  return best ? { ...best } : null;
}
export function gpuView({ now = clock() } = {}) {
  if (!GPU_ON) return null;
  const g = gpu({ now });
  if (g) return { ok: true, at: new Date(g.at).toISOString(), name: g.name, tempC: g.tempC, loadPct: g.loadPct, memUsedMB: g.memUsedMB, memTotalMB: g.memTotalMB, hot: g.tempC > GPU_HOT_C };
  const s = sharedGpu().state();
  return { ok: false, why: s.error || (s.running ? 'no reading yet' : 'nvidia-smi is not running') };
}
const gbOf = (mb) => (Number.isFinite(mb) ? (mb / 1024).toFixed(1) : '?');
// '60 °C, load 30%, memory 4.0 of 8.0 GB' (temp false: 'load 30%, memory 4.0 of 8.0 GB')
export const gpuBits = (g, { temp = true } = {}) => [temp ? (Number.isFinite(g.tempC) ? `${Math.round(g.tempC)} °C` : 'temperature unknown') : '', Number.isFinite(g.loadPct) ? `load ${Math.round(g.loadPct)}%` : '',
  Number.isFinite(g.memUsedMB) ? `memory ${gbOf(g.memUsedMB)} of ${gbOf(g.memTotalMB)} GB` : ''].filter(Boolean).join(', ');
export const gpuWords = (g) => (g ? `GPU ${gpuBits(g)}` : null);
export const gpuLine = (view) => (view?.ok ? `GPU: ${gpuBits(view)}` : `GPU: no reading (${view?.why || 'not read on this server'})`);

const defaultNodeMem = nodeMem;
export const _internals = {
  setRunner: (fn) => { runner = typeof fn === 'function' ? fn : null; },
  setClock: (fn) => { clock = typeof fn === 'function' ? fn : () => Date.now(); },
  setNodeMem: (m) => { nodeMem = m && typeof m === 'object' ? () => ({ ...m }) : defaultNodeMem; },
  setGpuOn: (on) => { GPU_ON = !!on; },
  reset: () => { LAST = null; INFLIGHT = null; lastReadMs = -Infinity; STALE = false; WANT_LISTEN = false; claims = 0; reads = 0; standIns = 0; LISTEN = { rows: null, atMs: null }; GPU_ON = false; },
  stats: () => { const r = runner ? null : psReader().stats(); return { spawns: claims + (runner ? standIns : r?.starts || 0), reads, lastSpawnMs: lastReadMs, lastReadMs, inflight: !!INFLIGHT, reader: r }; },
  script,
};
