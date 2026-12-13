// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One long-lived PowerShell for HQ's timer readings: the shared reading (sysread.mjs, at most once a minute) and the
// orphan sweep's process listing (proctree.mjs, every 5 minutes and at run ends) would each start a powershell.exe
// (and netstat.exe) every time, many hidden console processes an hour. Here one powershell.exe, started hidden
// (windowsHide), takes each script on its stdin, runs it in a child scope and writes its output back on stdout between
// two markers; it stays for the next tick.
// Its command line is short: -EncodedCommand of one line (bootstrap) that reads the loop from tools/lib/ps-reader-loop.ps1
// (LOOP_FILE; LOOP is that file's text) and runs it. With the whole loop encoded on the command line, the first spawn
// of the reader in a process can hold the main thread inside the spawn call itself, whatever the text; safe-kill.mjs
// reads the process table through this reader right after a worker spawn, so that hold would freeze the dispatcher at
// the first part start after every HQ start. A one-line bootstrap keeps the spawn short.
//   createReader({ spawn, exe, timeoutMs, maxReads, site })  a reader:
//     run(script, { timeoutMs })  -> Promise of { error, stdout }, never rejecting, as data-worker.mjs execFileOff answers
//                  a one-off `powershell.exe -EncodedCommand`: stdout is the script's output, one line per object (joined
//                  with \n; callers trim and split on \r?\n), error null. A script that throws answers
//                  { error } and the reader stays for the next run. A run that passes timeoutMs (15 s), or whose reader
//                  exits, breaks the frame or writes over MAX_BYTES (64 MB), answers { error } (each caller keeps its
//                  fallback: sysread keeps the last reading, proctree's listing rejects) and that reader is
//                  stopped; the next run starts a new one, once (a run never starts more than one process). Runs wait
//                  their turn, one script at a time. After maxReads scripts the reader is renewed at the next run.
//     close      stdin ends (PowerShell leaves its loop) and the process is killed; waiting runs answer { error }
//     stats      { starts, restarts, reads, failures, timeouts, alive, pid, queued, busy }
//   shared       this process's reader (sysread.mjs reading, proctree.mjs listProcesses and listeningPorts)
//   noteSpawn(site, at)  the timer spawn counter: one child process a timer path started (every start of a reader is
//                  noted here with its site, 'ps-reader'; other sites note their own). spawnsPerHour(at): how many in the
//                  hour up to at; spawnSites(at): { site: n } over the same hour. A count per process.
// Wire format: a request is one ASCII line "<id> <base64 of the UTF-8 script>"; the answer is RS "HQ-BEGIN <id>" LF, the
// output, LF RS "HQ-END <id> ok|err" LF (RS is char 30: ConvertTo-Json escapes it and CIM lines never hold it). Bytes
// outside a frame are dropped, so a stray line or byte order mark can not shift an answer.
// Never admin rights; the reader runs the caller's read-only scripts and nothing else. Off Windows a run answers
// { error } (no powershell.exe); sysread and proctree never call it there.
// Test seams: createReader({ spawn }) takes a stand-in for child_process.spawn; _internals.setShared(reader), reset.
// The GPU's heat, load and memory come
// from a second long-lived reader beside the PowerShell one, nvidia-smi in its own loop mode: started hidden once with
// gpuArgs (--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total, csv with no header and no
// units, --loop=GPU_EVERY_S), it writes one line per GPU every 60 s through its pipe (each
// line arrives at once, for example "0, Example GPU, 60, 30, 4096, 8192") and stays for the server's life, so a
// GPU reading is a line it already wrote, never a process per tick. It is a direct child of the server, so Windows ends
// it with the server (Node's job object) as well as at a clean exit (LIVE). sysread.mjs gpu is how HQ reads it.
//   createGpuReader({ spawn, exe, everySec, clock, keep, retryMs, site })  a GPU reader:
//     start      nvidia-smi once (noted in the spawn counter, site 'gpu-reader'); after it exited (a driver update)
//                  again only GPU_RETRY_MS (10 min) after its last start, twice that after each run that wrote no GPU
//                  line (at most an hour); no exe on disk, or a failed spawn: never in this process. -> true while it runs
//     rows(index)  one GPU's newest GPU_KEEP (10) rows, oldest first; rows every GPU's, { <index>: rows }
//     state      { started, running, pid, starts, lines, bad, error, lastAt, exitedAt }
//     close      nvidia-smi is killed
//   parseGpuLine(line, at)  one row { at, index, name, tempC, loadPct, memUsedMB, memTotalMB } (MiB as nvidia-smi gives
//                  them; [N/A] reads null), or null for a line that is no GPU's (an error nvidia-smi printed)
//   gpuExe       nvidia-smi.exe in System32 (the driver puts it there), else under Program Files\NVIDIA Corporation\
//                  NVSMI, else null: a PC with no NVIDIA driver starts nothing
//   sharedGpu    this process's GPU reader (_internals.setSharedGpu for tests)
import { spawn as cpSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TIMEOUT_MS = 15 * 1000;
export const MAX_READS = 1000;
export const MAX_BYTES = 64 << 20;
export const HOUR_MS = 3600 * 1000;
export const SITE = 'ps-reader';
export const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const RS = '\x1e';
// The loop (tools/lib/ps-reader-loop.ps1, LOOP_FILE; LOOP is its text, line ends as \n): one request line in, one frame
// out. A script runs in a child scope (& { }), so its variables never carry over to the next one; its output objects
// become one string each, as the console printed them for a one-off run.
export const LOOP_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ps-reader-loop.ps1');
export const LOOP = fs.readFileSync(LOOP_FILE, 'utf8').replace(/\r\n/g, '\n');
// The bootstrap the reader starts with: one line that reads the loop file and runs it (the file's path in PowerShell
// single quotes, a quote in it doubled), so the command line stays about 0.4 KB whatever the loop's length (the header)
export const bootstrap = (file = LOOP_FILE) => `& ([ScriptBlock]::Create([IO.File]::ReadAllText('${String(file).replace(/'/g, "''")}')))`;
export const loopArgs = (file = LOOP_FILE) => ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', Buffer.from(bootstrap(file), 'utf16le').toString('base64')];
export const SPAWN_OPTS = Object.freeze({ windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
// netstat's listening TCP rows ("TCP    127.0.0.1:7310    0.0.0.0:0    LISTENING    1234", an IPv6 address in brackets as
// netstat prints it) from Get-NetTCPConnection, which runs inside the reader: no netstat.exe. ipv4: IPv4 rows only, as
// `netstat -ano -p TCP` lists them. Checked against netstat: every node.exe listener is the same row; the
// kernel's own listeners (System, pid 4, on 445 and 5357) and an HTTP.sys service port are not listed, and no HQ
// check reads those (proctree.mjs looks for HQ servers' ports).
export const listenRows = ({ ipv4 = false } = {}) => 'Get-NetTCPConnection -State Listen'
  + (ipv4 ? " | Where-Object { $_.LocalAddress -notlike '*:*' }" : '')
  + " | ForEach-Object { $a=$_.LocalAddress; $b=$_.RemoteAddress; if ($a -like '*:*') { $a='[' + $a + ']' }; if ($b -like '*:*') { $b='[' + $b + ']' }; 'TCP    {0}:{1}    {2}:{3}    LISTENING    {4}' -f $a, $_.LocalPort, $b, $_.RemotePort, $_.OwningProcess }";

// ---------- the timer spawn counter ----------
const SPAWNS = [];   // { at, site }, oldest first, the last hour (by the newest time noted)
const SPAWNS_MAX = 50000;
let newest = -Infinity;
function prune() {
  let i = 0;
  while (i < SPAWNS.length && SPAWNS[i].at <= newest - HOUR_MS) i++;
  if (SPAWNS.length - i > SPAWNS_MAX) i = SPAWNS.length - SPAWNS_MAX;
  if (i) SPAWNS.splice(0, i);
}
export function noteSpawn(site = 'unknown', at = Date.now()) {
  if (!Number.isFinite(at)) return;
  SPAWNS.push({ at, site: String(site) });
  if (at > newest) newest = at;
  if (SPAWNS.length > 1 && SPAWNS.at(-2).at > at) SPAWNS.sort((a, b) => a.at - b.at);   // a clock step back
  prune();
}
const inHour = (s, at) => s.at <= at && s.at > at - HOUR_MS;
export const spawnsPerHour = (at = Date.now()) => SPAWNS.filter((s) => inHour(s, at)).length;
export function spawnSites(at = Date.now()) {
  const o = {};
  for (const s of SPAWNS) if (inHour(s, at)) o[s.site] = (o[s.site] || 0) + 1;
  return o;
}

// ---------- the reader ----------
const LIVE = new Set();   // children of every reader in this process: killed at exit (stdin's end stops them too)
let exitHook = false;
function hookExit() {
  if (exitHook) return;
  exitHook = true;
  process.once('exit', () => { for (const c of LIVE) { try { c.kill(); } catch {} } });
}
export function createReader({ spawn = cpSpawn, exe = PS_EXE, timeoutMs = TIMEOUT_MS, maxReads = MAX_READS, site = SITE, clock = Date.now } = {}) {
  let child = null, served = 0, chunks = [], size = 0, tail = '', cur = null;
  const queue = [];
  const st = { starts: 0, restarts: 0, reads: 0, failures: 0, timeouts: 0 };
  function stop(c = child) {
    if (!c) return;
    if (c === child) { child = null; chunks = []; size = 0; tail = ''; }
    LIVE.delete(c);
    try { c.stdin?.end(); } catch {}
    try { c.kill(); } catch {}
  }
  function gone(c, why) {
    if (c !== child) return;   // a reader already stopped (a timeout, a renewal)
    stop(c);
    if (cur) finish(cur, { error: `the PowerShell reader ${why}`, stdout: '' });
  }
  function startChild() {
    const c = spawn(exe, loopArgs(), SPAWN_OPTS);
    if (st.starts) st.restarts++;
    st.starts++;
    noteSpawn(site, clock());
    child = c; served = 0; chunks = []; size = 0; tail = '';
    LIVE.add(c); hookExit();
    try { c.unref?.(); } catch {}
    for (const s of [c.stdin, c.stdout, c.stderr]) { try { s?.unref?.(); } catch {} }
    c.stdin?.on?.('error', () => gone(c, 'closed its input'));
    c.stderr?.on?.('data', () => {});   // drained, never read
    c.stdout?.setEncoding?.('utf8');
    c.stdout?.on?.('data', (d) => onData(c, d));
    c.on?.('error', (e) => gone(c, `failed: ${e?.message || e}`));
    c.on?.('exit', (code) => gone(c, `exited (code ${code})`));
    return c;
  }
  // The answer comes in chunks (a reading is 1 to 2 MB): only the new chunk and the end of the one before are searched
  // for the end marker, and the chunks are joined once it is there, so a reading costs no repeated scans of the loop.
  function onData(c, d) {
    if (c !== child) return;
    if (!cur) { chunks = []; size = 0; tail = ''; return; }   // nothing asked: stray bytes, dropped
    const s = String(d), req = cur, end = `${RS}HQ-END ${req.id} `;
    chunks.push(s); size += s.length;
    if (size > MAX_BYTES) { stop(c); finish(req, { error: `the PowerShell reader wrote over ${MAX_BYTES} bytes`, stdout: '' }); return; }
    const look = tail + s;
    tail = look.slice(-64);
    if (!req.endSeen && !look.includes(end)) return;
    req.endSeen = true;
    const buf = chunks.join(''), e = buf.indexOf(end), nl = e < 0 ? -1 : buf.indexOf('\n', e + end.length);
    if (nl < 0) { chunks = [buf]; return; }
    const ok = buf.slice(e + end.length, nl).trim() === 'ok';
    const begin = `${RS}HQ-BEGIN ${req.id}\n`, b = buf.lastIndexOf(begin, e);
    const text = b < 0 ? null : buf.slice(b + begin.length, Math.max(b + begin.length, e - 1));
    chunks = []; size = 0; tail = '';
    if (text === null) { stop(c); finish(req, { error: 'the PowerShell reader broke its frame', stdout: '' }); return; }
    if (++served >= maxReads) stop(c);   // renewed: the next run starts a new reader
    finish(req, ok ? { error: null, stdout: text } : { error: 'the script failed in the PowerShell reader', stdout: text });
  }
  function finish(req, result) {
    if (req.done) return;
    req.done = true;
    clearTimeout(req.timer);
    if (cur === req) cur = null;
    st.reads++;
    if (result.error) st.failures++;
    try { req.resolve(result); } catch {}
    pump();
  }
  function pump() {
    if (cur || !queue.length) return;
    const req = queue.shift();
    if (!child) {
      try { startChild(); }
      catch (e) { child = null; finish(req, { error: `the PowerShell reader did not start: ${e?.message || e}`, stdout: '' }); return; }
    }
    cur = req;
    const c = child;
    req.timer = setTimeout(() => { if (req.done) return; st.timeouts++; stop(c); finish(req, { error: `the PowerShell reader timed out after ${req.ms} ms`, stdout: '' }); }, req.ms);
    try { c.stdin.write(`${req.id} ${req.b64}\n`); }
    catch (e) { stop(c); finish(req, { error: `the PowerShell reader did not take the script: ${e?.message || e}`, stdout: '' }); }
  }
  function run(script, { timeoutMs: ms = timeoutMs } = {}) {
    return new Promise((resolve) => {
      queue.push({ id: crypto.randomBytes(6).toString('hex'), b64: Buffer.from(String(script), 'utf8').toString('base64'), ms: Number(ms) > 0 ? Number(ms) : timeoutMs, resolve, timer: null, done: false });
      pump();
    });
  }
  function close() {
    const waiting = queue.splice(0), req = cur;
    stop(child);
    if (req) finish(req, { error: 'the PowerShell reader was closed', stdout: '' });
    for (const q of waiting) finish(q, { error: 'the PowerShell reader was closed', stdout: '' });
  }
  const stats = () => ({ ...st, alive: !!child, pid: child?.pid ?? null, queued: queue.length, busy: !!cur });
  return { run, close, stats };
}

let SHARED = null;
export const shared = () => (SHARED ||= createReader());

// the GPU reader (the header has the contract) ----------
export const GPU_EVERY_S = 60;
export const GPU_KEEP = 10;
export const GPU_RETRY_MS = 10 * 60 * 1000;
export const GPU_SITE = 'gpu-reader';
export const GPU_FIELDS = 'index,name,temperature.gpu,utilization.gpu,memory.used,memory.total';
export const gpuArgs = (everySec = GPU_EVERY_S) => [`--query-gpu=${GPU_FIELDS}`, '--format=csv,noheader,nounits', `--loop=${everySec}`];
const GPU_SPAWN_OPTS = Object.freeze({ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
export function gpuExe(env = process.env, exists = fs.existsSync) {
  const at = [path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), path.join(env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')];
  return at.find((p) => { try { return exists(p); } catch { return false; } }) || null;
}
const numOf = (s) => { const t = String(s ?? '').trim(); return /^-?\d+(?:\.\d+)?$/.test(t) ? Number(t) : null; };
export function parseGpuLine(line, at = Date.now()) {
  const parts = String(line ?? '').split(',').map((s) => s.trim());
  if (parts.length < 6) return null;
  const index = numOf(parts[0]);
  const [tempC, loadPct, memUsedMB, memTotalMB] = parts.slice(-4).map(numOf);
  const name = parts.slice(1, -4).join(', ').trim();
  if (!Number.isInteger(index) || index < 0 || !name || (tempC === null && loadPct === null && memUsedMB === null)) return null;
  return { at, index, name, tempC, loadPct, memUsedMB, memTotalMB };
}
export function createGpuReader({ spawn = cpSpawn, exe, everySec = GPU_EVERY_S, clock = Date.now, keep = GPU_KEEP, retryMs = GPU_RETRY_MS, site = GPU_SITE } = {}) {
  const file = exe === undefined ? gpuExe() : exe;
  const hist = new Map();   // GPU index -> its newest rows, oldest first
  const st = { starts: 0, lines: 0, bad: 0, error: null, lastAt: null, exitedAt: null };
  let child = null, buf = '', lastStart = null, never = false, fails = 0, good = false;
  function onLine(l) {
    const s = l.trim();
    if (!s) return;
    st.lines++;
    const r = parseGpuLine(s, clock());
    if (!r) { st.bad++; st.error = `nvidia-smi said: ${s.slice(0, 120)}`; return; }
    st.lastAt = r.at; st.error = null; good = true; fails = 0;
    const rows = hist.get(r.index) || [];
    rows.push(r);
    if (rows.length > keep) rows.splice(0, rows.length - keep);
    hist.set(r.index, rows);
  }
  function gone(c, why) {
    if (c !== child) return;   // closed already
    child = null; buf = '';
    LIVE.delete(c);
    st.exitedAt = clock();
    st.error = why;
    if (!good) fails++;   // a run that wrote no GPU line: the next start waits twice as long (at most an hour)
  }
  function start() {
    if (child) return true;
    if (never) return false;
    if (!file) { never = true; st.error = 'no nvidia-smi on this PC'; return false; }
    const now = clock();
    if (lastStart !== null && now - lastStart < Math.min(retryMs * 2 ** fails, 60 * 60 * 1000)) return false;
    lastStart = now; good = false;
    let c;
    try { c = spawn(file, gpuArgs(everySec), GPU_SPAWN_OPTS); }
    catch (e) { never = true; st.error = `nvidia-smi did not start: ${e?.message || e}`; return false; }
    st.starts++;
    noteSpawn(site, now);
    child = c; buf = '';
    LIVE.add(c); hookExit();
    try { c.unref?.(); } catch {}
    for (const s of [c.stdout, c.stderr]) { try { s?.unref?.(); } catch {} }
    c.stderr?.on?.('data', () => {});   // drained, never read
    c.stdout?.setEncoding?.('utf8');
    c.stdout?.on?.('data', (d) => {
      if (c !== child) return;
      buf += String(d);
      if (buf.length > 65536) buf = buf.slice(-4096);
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); }
    });
    c.on?.('error', (e) => { if (e?.code === 'ENOENT') never = true; gone(c, `nvidia-smi failed: ${e?.message || e}`); });
    c.on?.('exit', (code) => gone(c, `nvidia-smi exited (code ${code})`));
    return true;
  }
  function close() {
    const c = child;
    child = null; buf = '';
    if (!c) return;
    LIVE.delete(c);
    try { c.kill(); } catch {}
  }
  const rows = (index) => (index === undefined ? Object.fromEntries([...hist].map(([k, v]) => [k, v.map((r) => ({ ...r }))])) : (hist.get(Number(index)) || []).map((r) => ({ ...r })));
  const state = () => ({ started: st.starts > 0, running: !!child, pid: child?.pid ?? null, ...st });
  return { start, close, rows, state };
}
let SHARED_GPU = null;
export const sharedGpu = () => (SHARED_GPU ||= createGpuReader());

export const _internals = {
  setShared: (r) => { SHARED = r || null; },
  setSharedGpu: (r) => { SHARED_GPU = r || null; },
  reset: () => { SHARED?.close?.(); SHARED = null; SHARED_GPU?.close?.(); SHARED_GPU = null; SPAWNS.length = 0; newest = -Infinity; },
  clearSpawns: () => { SPAWNS.length = 0; newest = -Infinity; },
  LOOP,
};
