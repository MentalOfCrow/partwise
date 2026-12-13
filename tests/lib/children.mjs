// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Child processes for test suites: every child a suite starts gets
// a timeout, and its whole process tree is killed when the timeout expires or the suite exits for any
// reason (normal exit, process.exit, Ctrl+C, SIGTERM, an uncaught exception), so a server's own children
// (vite, mock claude, a browser) go too. Through tools/lib/safe-kill.mjs a tree is killed only while
// its root is still the process this suite started: each child is recorded at spawn (safe-kill spawned: its
// spawn window at once, its creation time through the shared reader), and a kill is one safe-kill stopSync
// (one PowerShell read for every tree, then each pid of the tree that still matches, by parent pid and
// creation time, killed itself). The exit handlers stay synchronous, so they also run inside process.on('exit').
//
//   spawnChild(cmd, args, opts) -> ChildProcess   child_process.spawn plus opts.timeout (ms, default
//                                                  120000): the tree is killed when it expires
//                                                  (child.timedOut is then true)
//   killTree(child)                                kill one child's tree now (sync). child: a ChildProcess
//                                                  (one that has exited is left alone: its pid may be anyone's
//                                                  now), a safe-kill record, or { pid } of a process this
//                                                  process recorded (a runner worker); any other bare pid is
//                                                  never killed (one line)
//   killAll()                                      kill every tracked child tree now (sync, one read)
//   tracked() -> [pid]                             the children still tracked
//
// Suites keep their own cleanup; this is the safety net under it.
import { spawn } from 'node:child_process';
import { spawned, childRecord, recordOf, stopSync } from '../../tools/lib/safe-kill.mjs';

export const DEFAULT_TIMEOUT_MS = 120000;
const LIVE = new Set();
const WIN = process.platform === 'win32';
const held = (x) => !!x && typeof x.kill === 'function' && 'exitCode' in x;
const ended = (c) => c.exitCode !== null || c.signalCode !== null;
// a ChildProcess still running, a record, or a remembered pid -> its safe-kill record; null when none may be stopped
function recOf(x) {
  if (!x?.pid) return null;
  if (held(x)) return ended(x) ? null : childRecord(x);
  if (Number.isFinite(x.startedAt) || Array.isArray(x.window)) return x;
  return recordOf(x.pid) || { pid: x.pid, bare: true };
}
function stopAll(xs) {
  if (!WIN) { for (const x of xs) if (held(x) && !ended(x)) { try { x.kill('SIGKILL'); } catch {} } return; }
  const recs = xs.map(recOf).filter(Boolean);
  for (const r of recs.filter((r) => r.bare)) console.error(`children.mjs: pid ${r.pid} has no record of its start in this process, not killed`);
  const ok = recs.filter((r) => !r.bare);
  if (ok.length) { try { stopSync(ok, { tree: true }); } catch {} }
}

export function killTree(child) { if (child?.pid) stopAll([child]); }

export function killAll() {
  const xs = [...LIVE];
  LIVE.clear();
  stopAll(xs.filter((c) => !ended(c)));
}

export const tracked = () => [...LIVE].map((c) => c.pid);

export function spawnChild(cmd, args = [], opts = {}) {
  const { timeout = DEFAULT_TIMEOUT_MS, ...rest } = opts;
  const t0 = Date.now();
  const child = spawn(cmd, args, { windowsHide: true, ...rest });
  spawned(child, { before: t0 });   // recorded at start, for safe-kill.mjs
  LIVE.add(child);
  const timer = setTimeout(() => { child.timedOut = true; LIVE.delete(child); killTree(child); }, timeout);
  timer.unref();
  const done = () => { clearTimeout(timer); LIVE.delete(child); };
  child.once('exit', done);
  child.once('error', done);
  return child;
}

// Kill every tree on the way out. A signal or uncaught exception another listener also handles is left
// to that listener after the kill (a suite's own SIGINT cleanup still runs); alone, ours exits the way
// Node would have.
process.on('exit', killAll);
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(sig, () => { killAll(); if (process.listenerCount(sig) === 1) process.exit(code); });
}
process.on('uncaughtException', (err) => {
  killAll();
  if (process.listenerCount('uncaughtException') === 1) { console.error(err); process.exit(1); }
});
