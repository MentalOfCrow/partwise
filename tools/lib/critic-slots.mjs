// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Critic slots: how many critic runs may go at once, and the small kept lane for short runs. A leaf module: Node
// built-ins only (it needs none), no file, clock or git reads, so the slot code can load it anywhere.
//   criticCap(maxWorkers)        max(1, floor(maxWorkers / 2)): one critic run per two worker slots, at least one
//   isCritic(r)                  a run whose kind (or role, for overview rows) is critic
//   liveWork(runs)               live runs of every kind but critic that sit in no lane: they count against maxWorkers
//   liveLane(runs, lane)         live runs in that lane: they count against the lane's own cap only
//   liveCritics(runs)            live critic runs outside any lane: they count against criticCap only, never maxWorkers
//   criticRoom({ maxWorkers, critics })   '' while a critic slot is free, else 'waiting for a free critic slot'
//   workRoom({ maxWorkers, reviewWaits })  the slots work, planner and report runs may use: maxWorkers, or one less
//                                while a review waits for a critic, never below 1
//   freedOrder(slots, freedAt)   the slots most recently freed first, then the ones with no record in the order given;
//                                freedAt is { slot: ms or ISO time } or a Map
//   SHORT_LANE                   'short-run': a run in a kept slot. liveWork and liveCritics both leave it out, so a
//                                critic there takes no place in the critic allowance
//   SHORT_SLOTS, SHORT_SLOTS_MAX  1 and 3: the kept slots when the resources.shortRunSlots setting is missing or not a
//                                whole number from 0 to 3; 0 keeps none
//   shortRoom({ slots, runs })   true while a kept slot is free: fewer than slots runs in SHORT_LANE
// runs: a Map of live runs ({ kind, lane }), an array of them, or overview rows ({ role }).

export const criticCap = (maxWorkers) => Math.max(1, Math.floor((Number(maxWorkers) || 0) / 2));
const list = (runs) => (runs instanceof Map ? [...runs.values()] : Array.isArray(runs) ? runs : runs ? [...runs] : []);
export const isCritic = (r) => (r?.kind ?? r?.role) === 'critic';
// a run in a lane of its own never counts against maxWorkers
export const liveWork = (runs) => list(runs).filter((r) => r && !isCritic(r) && !r.lane).length;
export const liveLane = (runs, lane) => list(runs).filter((r) => r?.lane === lane).length;
// a critic in a lane (the short-run slot) never counts against criticCap
export const liveCritics = (runs) => list(runs).filter((r) => isCritic(r) && !r.lane).length;
export const SHORT_LANE = 'short-run';
export const SHORT_SLOTS = 1;
export const SHORT_SLOTS_MAX = 3;
export const shortRoom = ({ slots = SHORT_SLOTS, runs = null } = {}) => liveLane(runs, SHORT_LANE) < Math.max(0, Math.floor(Number(slots) || 0));
export const criticRoom = ({ maxWorkers, critics = 0 } = {}) => ((Number(critics) || 0) < criticCap(maxWorkers) ? '' : 'waiting for a free critic slot');
export const workRoom = ({ maxWorkers, reviewWaits = false } = {}) => { const m = Math.floor(Number(maxWorkers) || 0); return Math.max(1, reviewWaits ? m - 1 : m); };
export function freedOrder(slots, freedAt) {
  const raw = (s) => (freedAt instanceof Map ? freedAt.get(s) : freedAt?.[s]);
  const at = (s) => { const v = raw(s), t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
  const rows = list(slots).map((slot, i) => ({ slot, i, t: at(slot) }));
  return rows.sort((a, b) => (a.t === null) - (b.t === null) || (b.t ?? 0) - (a.t ?? 0) || a.i - b.i).map((r) => r.slot);
}
