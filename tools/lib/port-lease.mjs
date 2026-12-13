// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The HQ_PORTS lease. tools/lib/ports.mjs keeps the port constants only (it stays minimal: no logic, no I/O);
// everything that reads, picks or writes ports lives here. The lease functions read and write runtime\port-leases.json under the HQ folder
// (tools/lib/config.mjs ENV, loaded lazily, or opts.env). SCRATCH_RANGE, HQ_SERVER_PORT and PROTECTED_PORTS are
// re-exported from ports.mjs, so a caller needs one import.
//   LEASE_POOL         the ports leases come from: 7340 to 7399 (the top of SCRATCH_RANGE) less POOL_EXCLUDED
//   POOL_EXCLUDED      PROTECTED_PORTS, so a lease never hands out one of them
//   poolPorts        the pool as an ordered array
//   LEASE_SIZE         4: the ports one part gets
//   parseLease(str)    'a-b' -> { from, to }; null for anything else (a single 'a' is { from: a, to: a })
//   leaseFromEnv(env)  parseLease(env.HQ_PORTS), null when unset
//   leasePorts(key, n = LEASE_SIZE, opts)  async -> 'a-b': n consecutive pool ports, free (portFree: a bind on 127.0.0.1
//                      held and released, no server answering there) and not leased to any other live key, recorded
//                      under key in port-leases.json
//                      (atomic: temp file plus rename). A key that already holds a lease gets the same one back.
//                      Rows whose pid is gone are dropped first. Throws when the pool has no such run. leasePorts and
//                      releaseLease run one at a time in this process (dispatch starts parts without awaiting each
//                      start), and the file is read again right before
//                      the write, so a run another process took meanwhile is never handed out or overwritten.
//   releaseLease(key, opts)                async -> true when a row went
//   readLeases(opts)                       async -> [{ key, from, to, pid, at }]
//   liveEnv(env = process.env)             the live HQ folder (config.mjs REAL_ENV: HQ_REAL_ENV, else this code's root),
//                      worked out here without importing config.mjs: a suite that reads the live leases before it
//                      sets its scratch HQ_ENV (tests/lib/ports.mjs testPort) must not pin config.mjs ENV
//   withLeaseEnv(lease, fn)                runs fn with process.env.HQ_PORTS = lease (restored after); the worker's
//                      env is copied from process.env at spawn (runner.mjs workerEnv), so this
//                      is how dispatch.mjs startWork hands a part its lease without a runner change
//   portFree(port, host = '127.0.0.1')     async -> true when a listen on host:port succeeds (closed again at once)
//                      and nothing accepts a connection on 127.0.0.1:port (the suites' own port check, see below)
//   freeRun(n, opts)                       async -> the first run of n consecutive free pool ports as { from, to },
//                      null when none; opts.skip: ports to leave out (other leases); opts.pool: another port list
// opts.env names another HQ folder (tests); default config.mjs ENV.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCRATCH_RANGE, HQ_SERVER_PORT, PROTECTED_PORTS } from './ports.mjs';   // the port constants

export { SCRATCH_RANGE, HQ_SERVER_PORT, PROTECTED_PORTS };
export const LEASE_POOL = Object.freeze({ from: 7340, to: 7399 });
export const LEASE_SIZE = 4;
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const POOL_EXCLUDED = Object.freeze([...PROTECTED_PORTS]);
export function poolPorts({ pool = LEASE_POOL, excluded = POOL_EXCLUDED } = {}) {
  return span(pool.from, pool.to).filter((p) => !excluded.includes(p));
}

export function parseLease(str) {
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5}))?\s*$/.exec(String(str ?? ''));
  if (!m) return null;
  const from = Number(m[1]), to = m[2] === undefined ? from : Number(m[2]);
  if (from < 1 || to > 65535 || from > to) return null;
  return { from, to };
}
export const leaseFromEnv = (env = process.env) => parseLease(env.HQ_PORTS);
export const leaseText = (l) => (l ? `${l.from}-${l.to}` : '');

// Free is the rule: the listen works and nothing
// accepts a connection on 127.0.0.1. The listen alone is not enough on Windows: it works beside a server on the IPv6
// wildcard (dual stack: `next start -p <port>`, a listen with no host), so a stray dev server there would keep a
// leased port taken.
const CONNECT_MS = 700;   // a refused connect on 127.0.0.1 comes back in a few ms; no answer by then counts as no server
function connects(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.setTimeout(CONNECT_MS);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(false));
  });
}
export async function portFree(port, host = '127.0.0.1') {
  const bound = await new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
  return bound && !(await connects(port));
}
// the first run of n consecutive free pool ports, leaving out skip
export async function freeRun(n = LEASE_SIZE, { skip = [], pool = poolPorts() } = {}) {
  const avoid = new Set(skip);
  const open = pool.filter((p) => !avoid.has(p));
  for (let i = 0; i + n <= open.length; i++) {
    if (open[i + n - 1] !== open[i] + n - 1) continue;   // not consecutive
    let ok = true;
    for (let k = 0; k < n && ok; k++) ok = await portFree(open[i] + k);
    if (ok) return { from: open[i], to: open[i] + n - 1 };
  }
  return null;
}

// ---------- the lease file ----------
export const liveEnv = (env = process.env) => path.resolve(env.HQ_REAL_ENV || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const envDir = async (env) => env || (await import('./config.mjs')).ENV;
const leaseFile = async (env) => path.join(await envDir(env), 'runtime', 'port-leases.json');
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readRows = (file) => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j?.leases) ? j.leases : []; } catch { return []; } };
function writeRows(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, leases: rows }, null, 2));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (i >= 20) { try { fs.unlinkSync(tmp); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
}
const live = (rows) => rows.filter((r) => r && Number.isInteger(r.from) && Number.isInteger(r.to) && (r.pid == null || pidAlive(r.pid)));
export async function readLeases({ env } = {}) { return live(readRows(await leaseFile(env))); }
// one lease change at a time in this process: each call waits for the one before it, whatever that one's outcome
let queue = Promise.resolve();
const serial = (fn) => { const run = queue.then(fn, fn); queue = run.then(() => {}, () => {}); return run; };
const LEASE_TRIES = 5;
export function leasePorts(key, n = LEASE_SIZE, { env, pool } = {}) {
  return serial(async () => {
    if (!key || typeof key !== 'string') throw new Error('leasePorts needs a key');
    if (!Number.isInteger(n) || n < 1) throw new Error('leasePorts needs a count of 1 or more');
    const file = await leaseFile(env);
    for (let i = 0; i < LEASE_TRIES; i++) {
      const rows = live(readRows(file));
      const mine = rows.find((r) => r.key === key);
      if (mine && mine.to - mine.from + 1 >= n) return leaseText(mine);
      const skip = rows.filter((r) => r.key !== key).flatMap((r) => span(r.from, r.to));
      const run = await freeRun(n, { skip, ...(pool ? { pool } : {}) });
      if (!run) throw new Error(`no run of ${n} free pool ports (${LEASE_POOL.from} to ${LEASE_POOL.to}) for ${key}`);
      // the binds took a while: read again, and take the run only if no other process leased any of it meanwhile
      const now = live(readRows(file));
      if (now.some((r) => r.key !== key && r.from <= run.to && r.to >= run.from)) continue;
      const row = { key, from: run.from, to: run.to, pid: process.pid, at: new Date().toISOString() };
      writeRows(file, [...now.filter((r) => r.key !== key), row]);
      return leaseText(row);
    }
    throw new Error(`no run of ${n} pool ports stayed free for ${key} over ${LEASE_TRIES} tries (other processes kept leasing)`);
  });
}
export function releaseLease(key, { env } = {}) {
  return serial(async () => {
    const file = await leaseFile(env);
    const rows = readRows(file);
    const left = rows.filter((r) => r && r.key !== key);
    if (left.length === rows.length) return false;
    writeRows(file, left);
    return true;
  });
}
export function withLeaseEnv(lease, fn, env = process.env) {
  const had = Object.prototype.hasOwnProperty.call(env, 'HQ_PORTS'), before = env.HQ_PORTS;
  if (lease) env.HQ_PORTS = String(lease); else delete env.HQ_PORTS;
  try { return fn(); }
  finally { if (had) env.HQ_PORTS = before; else delete env.HQ_PORTS; }
}
