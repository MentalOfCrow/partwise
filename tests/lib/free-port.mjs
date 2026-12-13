// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Frees a test suite's own port with the OS tools. The suites freed it through an npx package, which starts npm (and
// may reach the registry): seconds per call under load, enough for a suite to time out or a "scratch servers stopped"
// check to go red. This does the same
// with one `netstat -ano` (the pids LISTENING on exactly that local port, IPv4 and IPv6), one process listing, a
// tools/lib/safe-kill.mjs stop of each of those pids the test owns, then netstat again every 100 ms until nothing
// listens there or the timeout passes. Every step has a short timeout of its own (netstat 5 s, the process listing and
// the stop's reading 8 s; each cut to the time left, never under 1 s).
// Each pid to stop is recorded from the listing that ties it to this test (its
// creation time and image there), and the stop (safe-kill stop or stopSync, with its tree: a process below it by parent
// pid and creation time) kills it only while one fresh reading still shows that process; a pid taken by another process
// meanwhile is left alone ("pid reused, not killed" in the result). No kill by a bare pid number.
//
//   freePortSync(port, { scratch = [], timeoutMs = 15000 })  '' when nothing listens on port afterwards (or nothing
//                                        did), else one short line saying why: the ''/message shape the suites' own
//                                        killPort returned, so it drops in, also inside a synchronous exit handler
//   freePort(port, opts)                 async -> the same, without blocking the event loop (for a suite that runs
//                                        servers side by side in one process)
//   NEVER_PORTS                          refused before anything runs (no netstat, no stop, no socket): the default
//                                        server port and every port of PROTECTED_PORTS (tools/lib/ports.mjs)
//   listeners(netstatText, port)         PURE -> the pids that netstat -ano text shows LISTENING on exactly that port
//
// A listening pid is stopped only when it is the test's own, by one of these (scratch: the folders the suite passes,
// the HQ_ENV of its servers or the run's scratch folder that holds them):
//   1. a scratch-server row: tools/hq.mjs serve writes {pid, port, env, startedAt} to <its HQ_ENV>\runtime\
//      scratch-servers.json once it listens (tools/lib/scratch-servers.mjs). Read in <scratch>\runtime\ and
//      <scratch>\<folder>\runtime\; the row names this port and that HQ folder (its env), its pid listens on the port
//      now, and the listed process with that pid was created no later than 5 s after the row's startedAt (the
//      row is written once the server listens, so an older row is another process's). This is how a server that
//      restarted itself is known (a restart helper starts it, so it is no child of the suite).
//   2. it descends from this process: its parent chain in the process listing (PowerShell CIM Win32_Process) reaches
//      process.pid, every parent created no later than its child (a dead parent's pid that a newer process took ends
//      the chain)
//   3. its own command line names a scratch folder (the folder, then \, a quote, a space or the end)
// Never pid 0, 4 or process.pid. A listener none of these proves is left alone and the call returns at once, naming it:
// "pid <n> (<name>) listens on <port> and is not this test's ...".
// Assumptions: Windows only, as tools/lib/proctree.mjs (elsewhere: a line, nothing stopped; HQ runs on Windows); a
// listening row is one whose foreign address ends in :0, which holds in any display language (proctree.mjs
// listeningPorts reads it so too); a row's pid is trusted only while it listens on the row's own port and the listed
// process with it is no older than the row allows. No CLI on purpose: a command that stops processes by port would go
// around the guard's lease rule for stopping by port (tools/lib/guard-paths.mjs); suites only.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { HQ_SERVER_PORT, PROTECTED_PORTS } from '../../tools/lib/ports.mjs';   // constants only: no config.mjs, no ENV pinned
import { stop, stopSync, REUSED } from '../../tools/lib/safe-kill.mjs';     // no config.mjs either

export const NEVER_PORTS = Object.freeze([...new Set([HQ_SERVER_PORT, ...PROTECTED_PORTS])]);
const WIN = process.platform === 'win32';
const POLL_MS = 100;
const ROW_SLACK_MS = 5000;   // a scratch-server row is written after its process was created (else PID reuse)
const CAP_MS = Object.freeze({ netstat: 5000, stop: 8000, list: 8000 });
const NOT_OURS = new Set([0, 4]);   // the idle process and System (http.sys listens as pid 4)
const BIG = 64 << 20;
const PS = "$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
  + "@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; "
  + "created = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }; cmd = $_.CommandLine } }) | ConvertTo-Json -Compress";

const folder = (p) => path.resolve(String(p)).toLowerCase().replace(/[\\/]+$/, '');

export function listeners(text, port) {
  const pids = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);   // TCP  127.0.0.1:7331  0.0.0.0:0  LISTENING  1234   (IPv6: [::]:7331  [::]:0)
    if (f[0] !== 'TCP' || f.length < 5 || !/:0$/.test(f[2]) || !/^\d+$/.test(f[4])) continue;
    if (Number(f[1].slice(f[1].lastIndexOf(':') + 1)) === port) pids.add(Number(f[4]));
  }
  return [...pids];
}

// rule 1: pid -> { env, at }: the HQ folder whose scratch-server row names that pid on port, and the row's startedAt
function rowOwners(port, dirs) {
  const out = new Map();
  for (const dir of dirs) {
    let subs = [];
    try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch {}
    for (const env of [dir, ...subs]) {
      let rows;
      try { rows = JSON.parse(fs.readFileSync(path.join(env, 'runtime', 'scratch-servers.json'), 'utf8'))?.servers; } catch { continue; }
      for (const r of Array.isArray(rows) ? rows : []) {
        if (Number(r?.port) === port && Number.isInteger(r?.pid) && r.env && folder(r.env) === folder(env)) out.set(r.pid, { env, at: Date.parse(r.startedAt || '') });
      }
    }
  }
  return out;
}
// the row is this listed process's: written no earlier than 5 s before the process was created
const rowFits = (row, p) => Number.isFinite(row.at) && Number.isFinite(p?.created) && !(p.created > row.at + ROW_SLACK_MS);
function parseList(out) {
  let rows;
  try { rows = [].concat(JSON.parse(out || '[]') || []); } catch { return null; }
  const m = new Map();
  for (const r of rows) {
    if (r && Number.isInteger(r.pid)) m.set(r.pid, { pid: r.pid, ppid: Number(r.ppid) || 0, name: String(r.name || ''), created: Date.parse(r.created || ''), cmd: String(r.cmd || '').toLowerCase().replace(/\//g, '\\') });
  }
  return m.size ? m : null;
}
const names = (cmd, dir) => {
  for (let i = cmd.indexOf(dir); i >= 0; i = cmd.indexOf(dir, i + 1)) if (/^($|[\\"'\s])/.test(cmd.slice(i + dir.length))) return true;
  return false;
};
// rules 2 and 3 on the process listing: how pid is this test's, '' when it is not
function listedOwner(pid, procs, dirs) {
  const p = procs.get(pid);
  for (let c = p, n = 0; c && n < 64; n++) {
    const up = procs.get(c.ppid);
    if (!up || !(up.created <= c.created)) break;   // no creation time counts as a broken chain
    if (up.pid === process.pid) return `below this process (pid ${process.pid})`;
    c = up;
  }
  const d = dirs.find((x) => names(p.cmd, x));
  return d ? `its command line names ${d}` : '';
}

// The steps, as a generator: it yields { cmd, args, timeout } (a spawn: the driver sends back { status, out, err }),
// { stop, timeout } (safe-kill records: the driver sends back the stop's { killed, skipped, gone, failed, error }) or
// { wait } (ms), and returns the result line. freePortSync and freePort drive it, one synchronously, one async.
function* steps(port, { scratch = [], timeoutMs = 15000 } = {}) {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return `free-port ${port}: refused, not a port`;
  if (NEVER_PORTS.includes(p)) return `free-port ${p}: refused, never ${NEVER_PORTS.join(', ')}; nothing looked up or stopped`;
  if (!WIN) return `free-port ${p}: Windows only (netstat, the CIM process table); nothing stopped`;
  const dirs = [].concat(scratch || []).filter(Boolean).map(folder);
  const end = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  const cap = (ms) => Math.max(1000, Math.min(ms, end - Date.now()));
  const owner = new Map();   // pid -> how it is this test's, or '' when it is not
  const recs = new Map();    // pid -> its safe-kill record, from the listing that tied it to this test
  const tried = new Map();   // pid -> its stop's outcome
  let procs = null, last = 'netstat was not read';
  const who = (x) => `pid ${x} (${x === process.pid ? 'this process' : procs?.get(x)?.name || 'name not read'})`;
  for (;;) {
    const ns = yield { cmd: 'netstat', args: ['-ano'], timeout: cap(CAP_MS.netstat) };
    if (ns.status !== 0) last = `netstat -ano: ${ns.err || `exit ${ns.status}`}`;
    else {
      const pids = listeners(ns.out, p);
      if (!pids.length) return '';
      for (const x of pids) if (!owner.has(x) && (NOT_OURS.has(x) || x === process.pid)) owner.set(x, '');
      const open = pids.filter((x) => !owner.has(x));
      let listErr = '';
      if (open.length && (!procs || open.some((x) => !procs.has(x)))) {
        const ls = yield { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', PS], timeout: cap(CAP_MS.list) };
        const got = ls.status === 0 ? parseList(ls.out) : null;
        if (got) procs = got; else listErr = `the process listing failed: ${ls.err || `exit ${ls.status}`}`;
      }
      const rows = open.length ? rowOwners(p, dirs) : new Map();
      for (const x of open) {
        const q = procs?.get(x);
        if (!q) continue;
        const how = rows.has(x) && rowFits(rows.get(x), q) ? `its scratch-server row in ${rows.get(x).env}` : listedOwner(x, procs, dirs);
        owner.set(x, how);
        if (how) recs.set(x, { pid: x, startedAt: Number.isFinite(q.created) ? q.created : null, image: q.name.toLowerCase() });
      }
      const mine = pids.filter((x) => owner.get(x)), theirs = pids.filter((x) => owner.get(x) === '');
      const fresh = mine.filter((x) => !tried.has(x));
      if (fresh.length) {
        const k = yield { stop: fresh.map((x) => recs.get(x)), timeout: cap(CAP_MS.stop) };
        for (const x of fresh) tried.set(x, k.killed?.includes(x) ? 'stopped' : k.gone?.includes(x) ? 'gone before the stop' : k.error ? `the stop's reading failed: ${k.error}` : k.skipped?.includes(x) ? REUSED : 'not stopped');
      }
      if (theirs.length && !mine.length) {
        return `free-port ${p}: ${theirs.map(who).join(', ')} listens on ${p} and is not this test's (no scratch-server row for it, not below pid ${process.pid}, no scratch folder in its command line); left alone`;
      }
      last = pids.map((x) => (owner.get(x) ? `${who(x)} still listens (${owner.get(x)}; ${tried.get(x)})` : owner.has(x) ? `${who(x)} is not this test's` : `${who(x)} not looked up (${listErr || 'not in the process listing'})`)).join('; ');
    }
    if (Date.now() >= end) return `free-port ${p}: after ${timeoutMs} ms ${last}`;
    yield { wait: POLL_MS };
  }
}

function runSync({ cmd, args, timeout }) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: BIG });
  return { status: r.status, out: r.stdout || '', err: r.error ? (r.error.code === 'ETIMEDOUT' ? `timed out after ${timeout} ms` : r.error.message) : String(r.stderr || '').trim() };
}
function runAsync({ cmd, args, timeout }) {
  return new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: BIG }, (e, out, err) => resolve({
    status: e ? (Number.isInteger(e.code) ? e.code : null) : 0,
    out: out || '',
    err: e ? (e.killed ? `timed out after ${timeout} ms` : String(err || e.message).trim()) : '',
  })));
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a stop takes the listed process's tree too (below it by parent pid and creation time), as a server's own
// children (vite, mock claude) hold its port's sockets
const stopOpts = (s) => ({ tree: true, timeoutMs: s.timeout });
export function freePortSync(port, opts = {}) {
  const g = steps(port, opts);
  for (let s = g.next(); ; s = g.next(s.value.wait ? pause(s.value.wait) : s.value.stop ? stopSync(s.value.stop, stopOpts(s.value)) : runSync(s.value))) if (s.done) return s.value;
}
export async function freePort(port, opts = {}) {
  const g = steps(port, opts);
  for (let s = g.next(); ; s = g.next(s.value.wait ? await sleep(s.value.wait) : s.value.stop ? await stop(s.value.stop, stopOpts(s.value)) : await runAsync(s.value))) if (s.done) return s.value;
}
