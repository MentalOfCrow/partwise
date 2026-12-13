// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The preemption clock on disk. priority.mjs's 5-minute rule counts how long a
// first-priority task has waited for a free slot; the count lives on disk so an HQ restart does not start it over:
// one entry per task, in runtime/preempt.json under HQ_ENV:
//   {"<taskId>": {"since": ISO}}
// loaded from disk on the first use after a start (the dispatcher's first tick), written on every change, and the
// entry goes when the task has no job waiting for a slot any more: it started, it left first priority, or it finished
// or was cancelled. A missing or unreadable file is an empty clock.
//   load                        re-reads the file; the clock as a Map(taskId -> since ms)
//   since(id)                     ms or null
//   sync(waitingIds, {now, restart})  dispatch tick (through priority.preemptTick): tasks waiting now keep their since
//                                 (a new one starts at now; one in restart, a slot freed for it, starts over at now);
//                                 every other task is cleared. Written only when something changed.
//   restart(id, now)              the task's 5 minutes start over (after a stop)
//   snapshot                    the file's shape: {"<taskId>": {"since": ISO}}
// Zero tokens, never calls anything.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';

export const file = () => path.join(PATHS.runtime, 'preempt.json');
let CLOCK = null;     // taskId -> since (ms); null until loaded

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
  }
}

export function load() {
  CLOCK = new Map();
  const raw = readJson(file());
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, v] of Object.entries(raw)) { const ms = Date.parse(v?.since); if (id && Number.isFinite(ms)) CLOCK.set(id, ms); }
  }
  return CLOCK;
}
const clock = () => CLOCK || load();
export function snapshot() {
  const out = {};
  for (const [id, ms] of clock()) out[id] = { since: new Date(ms).toISOString() };
  return out;
}
function save() {
  try { writeAtomic(file(), JSON.stringify(snapshot(), null, 2) + '\n'); } catch (e) { console.error('Partwise priority: could not write runtime/preempt.json:', e.message); }
}
export const since = (id) => (clock().has(id) ? clock().get(id) : null);
export function sync(waitingIds = [], { now = Date.now(), restart = new Set() } = {}) {
  const c = clock(), keep = new Set(waitingIds);
  let changed = false;
  for (const id of [...c.keys()]) if (!keep.has(id)) { c.delete(id); changed = true; }
  for (const id of keep) if ((!c.has(id) || restart.has(id)) && c.get(id) !== now) { c.set(id, now); changed = true; }
  if (changed) save();
  return c;
}
export function restart(id, now = Date.now()) {
  if (clock().get(id) === now) return;
  clock().set(id, now);
  save();
}

// ---------- test seams ----------
export function _reset() { CLOCK = new Map(); try { fs.rmSync(file(), { force: true }); } catch {} }
