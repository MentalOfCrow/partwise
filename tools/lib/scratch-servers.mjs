// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Scratch-server record. Every `hq.mjs serve <port>` other than the default
// port writes one row {pid, port, task, part, worktree, startedAt} to runtime\scratch-servers.json under its HQ
// folder when it listens (tools/hq.mjs serve, a small hook-in) and removes it on a clean exit; a server killed from
// outside leaves its row, and the sweep drops rows whose pid is gone. The task, part and worktree come from the
// run's env (HQ_TASK, HQ_PART, HQ_WORKTREE: runner.mjs workerEnv sets them on every seat run); a server started by
// hand, or by a suite that strips HQ_* from its child env, has none and is never stopped by the sweep.
// The sweep (tools/lib/proctree.mjs sweepOrphans) stops a recorded server once its part has ended (its status.json
// is gone or its status is one of ENDED) or its worktree folder is gone; never a port of PROTECTED_PORTS, never a
// process without a row. Windows CIM has no process cwd, so the row is the only link from a relative-path
// `tools/hq.mjs serve 7335` to the part that started it.
//   serversFile(env)                      the file (env: another HQ folder, tests; default config.mjs ENV)
//   readServers({ env })                  [{ pid, port, task, part, worktree, startedAt }]
//   recordServer(row, { env })            adds or replaces the row with row.pid (atomic: temp file plus rename)
//   removeServer(pid, { env })            true when a row went
//   pruneServers({ env, alive })          drops rows whose pid no process holds -> the rows kept
//   partEnded(row, { env })               true when the row names a task and part whose status.json is gone or ENDED
//   worktreeGone(row)                     true when the row names a worktree folder that no longer exists
//   staleServers({ env, rows, ended, gone })  the rows the sweep may stop: part ended or worktree gone, port not protected
// A scratch server that writes its row into its own HQ_ENV (a %TEMP% folder, a steward worktree) never reaches the live
// folder the sweep reads, and one started with HQ_TASK and HQ_PART stripped has no row to stop it by; the leftover proof
// rule in proctree.mjs stops row-less ones. A scratch server also ends itself:
//   exitWhy({ env, scratch, task, part, worktree, codeRoot, realEnv })  PURE but for file reads: why a server on a
//                       port other than the default one should exit now, else '': its scratch HQ_ENV folder is gone; its run's part
//                       (HQ_TASK, HQ_PART at start) has status.json done, failed, cancelled or dropped in the live HQ
//                       folder (a missing file is not ended: tests run servers with made-up ids); its run's worktree
//                       (HQ_WORKTREE) is gone; or the code it runs is gone (tools\hq.mjs under its code root)
//   startSelfCheck({ port, log, everyMs, exit })  every SELF_CHECK_MS (60 s, unref) exitWhy with this process's start
//                       values; a reason: one log line, then exit (process.exit(0): its exit hook drops its row)
//   recordServer rows also carry env (its HQ_ENV), codeRoot and cwd, for the findings and the sweep's evidence
import fs from 'node:fs';
import path from 'node:path';
import { ENV, REAL_ENV, IS_SCRATCH, CODE_ROOT } from './config.mjs';
import { PROTECTED_PORTS, HQ_SERVER_PORT } from './ports.mjs';

export const FILE = 'scratch-servers.json';
export const ENDED = Object.freeze(['done', 'failed', 'cancelled', 'dropped']);
export const serversFile = (env = ENV) => path.join(env, 'runtime', FILE);
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function readServers({ env } = {}) {
  try { const j = JSON.parse(fs.readFileSync(serversFile(env), 'utf8')); return Array.isArray(j?.servers) ? j.servers.filter((r) => r && Number.isInteger(r.pid)) : []; } catch { return []; }
}
function writeServers(rows, env) {
  const file = serversFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, servers: rows }, null, 2));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (i >= 20) { try { fs.unlinkSync(tmp); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
}
export function recordServer({ pid = process.pid, port, task = null, part = null, worktree = null, startedAt = new Date().toISOString(), codeRoot = CODE_ROOT, cwd = process.cwd() } = {}, { env } = {}) {
  if (!Number.isInteger(pid) || !Number.isInteger(Number(port))) throw new Error('recordServer needs a pid and a port');
  const n = part === null || part === undefined || part === '' ? null : Number(part);
  const row = { pid, port: Number(port), task: task || null, part: Number.isInteger(n) ? n : null, worktree: worktree || null, startedAt, env: path.resolve(env || ENV), codeRoot: codeRoot || null, cwd: cwd || null };
  writeServers([...readServers({ env }).filter((r) => r.pid !== pid), row], env);
  return row;
}
export function removeServer(pid, { env } = {}) {
  const rows = readServers({ env });
  const left = rows.filter((r) => r.pid !== pid);
  if (left.length === rows.length) return false;
  writeServers(left, env);
  return true;
}
export function pruneServers({ env, alive = pidAlive } = {}) {
  const rows = readServers({ env });
  const kept = rows.filter((r) => alive(r.pid));
  if (kept.length !== rows.length) writeServers(kept, env);
  return kept;
}
export function partEnded(row, { env = ENV } = {}) {
  if (!row?.task || !Number.isInteger(row.part)) return false;
  const file = path.join(env, 'tasks', String(row.task), 'parts', String(row.part), 'status.json');
  let status;
  try { status = JSON.parse(fs.readFileSync(file, 'utf8'))?.status; } catch (e) { return e.code === 'ENOENT'; }
  return ENDED.includes(String(status || ''));
}
export const worktreeGone = (row) => !!row?.worktree && !fs.existsSync(row.worktree);
export function staleServers({ env, rows = readServers({ env }), ended = (r) => partEnded(r, { env }), gone = worktreeGone } = {}) {
  return rows.filter((r) => !PROTECTED_PORTS.includes(Number(r.port)) && (ended(r) || gone(r)));
}

// a scratch server ends itself ----------
export const SELF_CHECK_MS = 60 * 1000;
export function exitWhy({ env = ENV, scratch = IS_SCRATCH, task = null, part = null, worktree = null, codeRoot = CODE_ROOT, realEnv = REAL_ENV } = {}) {
  if (scratch && env && !fs.existsSync(env)) return `its scratch state folder ${env} is gone`;
  const n = part === null || part === undefined || part === '' ? NaN : Number(part);
  if (task && Number.isInteger(n)) {
    let status = null;
    try { status = JSON.parse(fs.readFileSync(path.join(realEnv, 'tasks', String(task), 'parts', String(n), 'status.json'), 'utf8'))?.status; } catch {}
    if (ENDED.includes(String(status))) return `its run's part ${task}/${n} is ${status}`;
  }
  if (worktree && !fs.existsSync(worktree)) return `its run's worktree ${worktree} is gone`;
  if (codeRoot && !fs.existsSync(path.join(codeRoot, 'tools', 'hq.mjs'))) return `the code it runs (${codeRoot}) is gone`;
  return '';
}
let selfTimer = null;
export function startSelfCheck({ port, log = () => {}, everyMs = SELF_CHECK_MS, exit = (code) => process.exit(code), at = { env: ENV, scratch: IS_SCRATCH, task: process.env.HQ_TASK || null, part: process.env.HQ_PART || null, worktree: process.env.HQ_WORKTREE || null, codeRoot: CODE_ROOT, realEnv: REAL_ENV } } = {}) {
  if (selfTimer || Number(port) === HQ_SERVER_PORT) return null;
  selfTimer = setInterval(() => {
    let why = '';
    try { why = exitWhy(at); } catch {}
    if (!why) return;
    clearInterval(selfTimer); selfTimer = null;
    log(`scratch server on ${port}: ${why}; exiting (a scratch server ends with its run)`);
    exit(0);
  }, everyMs);
  selfTimer.unref?.();
  return selfTimer;
}
export function stopSelfCheck() { if (selfTimer) clearInterval(selfTimer); selfTimer = null; }
