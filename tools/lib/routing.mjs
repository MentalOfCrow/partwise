// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Routing in slot terms: a thin layer that keeps every name dispatch.mjs imports from this file, with the
// same call shapes, answered by the run-slot pool (slots.mjs): one sign-in, K run slots (slot-1 to slot-K), nothing to
// route between. Every export carries a one-line removal note: this file goes once dispatch.mjs asks slots.mjs itself
// It reads nothing slots.mjs does not read.
//
// The first export keeps the name dispatch.mjs imports; it routes nothing, it answers a free slot id.
//
//   pickSeat(opts)    -> { seat, slot, reason }: seat and slot are the lowest free slot id in pick order (slots.mjs
//                       slotOrder: a slot whose sign-in is picked last, lastResort, comes after the others and is never
//                       left out), or null with reason when none is free. opts as dispatch passes them: busy (the slot
//                       ids in use, a Set or a list), exclude
//                       and avoid (left out), prefer (taken first when it is free). Any other option changes
//                       nothing (one sign-in). It asks no gate: the start gate
//                       (sched/caps.mjs startGate, which asks slots.mjs check) and admission answer those.
//   pickCritic({authors, busy, avoid}) -> the same answer for a critic run; authors change nothing (any slot may review)
//   markResting(seat, resetAt, reason, {type, model}) -> when new runs may start again (ms): the later of the limit
//                       reader's clear time and resetAt, else now plus LIMIT_FALLBACK_MS. Writes nothing: the
//                       limit reader records what the CLI reports.
//   restingUntil(seat, model) -> the limit reader's clear time (ms) while a limit is in force, else 0 (one sign-in: the
//                       same for every slot and model)
//   seatFacts()       -> { 'slot-1': { slot: 'slot-1', enabled: true }, ... } for the K slots
//   seatPolicy()      -> {} (an empty policy: nothing is set per slot)
//   unavailable(seat, {busy}) -> '' or why that slot takes no run now: 'not a run slot', 'busy with another part'
//                       (dispatch matches these words, and the older ones that named the product before 'part',
//                       which a part queued before the rename may still carry) or the limit gate's reason
//   PERSONAS          -> generic roles for the plan schema: engineer, tester, researcher, writer, operator
//   limitsOf(seat)    -> the last limit reading (readLimits), or null
//   _setUsageLib(lib) -> test seam: slots.mjs reads limits through lib; null restores the default reader
import * as slots from './slots.mjs';

const ids = () => slots.slotIds(slots.poolSize());
const setOf = (v) => new Set(v instanceof Set ? v : Array.isArray(v) ? v : typeof v === 'string' ? [v] : v && typeof v[Symbol.iterator] === 'function' ? [...v] : []);
function firstFree({ busy = null, exclude = null, avoid = null, prefer = null } = {}) {
  const out = new Set([...setOf(busy), ...setOf(exclude), ...setOf(avoid)]);
  const all = slots.slotOrder(slots.poolSize());   // pick order: a slot whose sign-in is picked last after the others
  if (typeof prefer === 'string' && all.includes(prefer) && !out.has(prefer)) return prefer;
  return all.find((id) => !out.has(id)) || null;
}
const answer = (slot, k) => (slot ? { seat: slot, slot, reason: '' } : { seat: null, slot: null, reason: `${slots.WAIT_SLOT} (none of the ${k} is free for this run)` });
const msOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v) : Date.parse(typeof v === 'string' ? v : ''));

// remove with this file: dispatch.mjs asks slots.mjs check and acquire for a slot itself
export function pickSeat(opts = {}) { return answer(firstFree(opts || {}), slots.poolSize()); }
// remove with this file: dispatch.mjs asks slots.mjs acquire with kind critic itself
export function pickCritic({ authors = null, busy = null, avoid = null } = {}) { void authors; return answer(firstFree({ busy, avoid }), slots.poolSize()); }
// remove with this file: dispatch.mjs reads the limit gate's clear time from slots.mjs limitGate
export function markResting(seat, resetAt, reason, opts = {}) {
  void seat; void reason; void opts;
  const now = Date.now(), h = slots.limitHold(now), at = msOf(resetAt);
  const until = Math.max(h && !h.unreadable && h.held && Number.isFinite(h.untilMs) ? h.untilMs : 0, Number.isFinite(at) ? at : 0);
  return until > now ? until : now + slots.LIMIT_FALLBACK_MS;
}
// remove with this file: dispatch.mjs reads slots.mjs limitGate
export function restingUntil(seat, model = null) {
  void seat; void model;
  const now = Date.now(), h = slots.limitHold(now);
  return h && !h.unreadable && h.held && Number.isFinite(h.untilMs) && h.untilMs > now ? h.untilMs : 0;
}
// remove with this file: dispatch.mjs lists slots.mjs snapshot().slots
export const seatFacts = () => Object.fromEntries(ids().map((id) => [id, { slot: id, enabled: true }]));
// remove with this file: nothing is set per slot
export const seatPolicy = () => ({});
// remove with this file: dispatch.mjs asks slots.mjs check, whose refusal says why
export function unavailable(seat, { busy = null } = {}) {
  if (typeof seat !== 'string' || !ids().includes(seat)) return 'not a run slot';
  if (setOf(busy).has(seat)) return 'busy with another part';
  return slots.limitGate()?.reason || '';
}
// remove with this file: the plan schema's roles move to dispatch.mjs
export const PERSONAS = Object.freeze(['engineer', 'tester', 'researcher', 'writer', 'operator']);
// remove with this file: dispatch.mjs reads slots.mjs lastLimits
export const limitsOf = (seat) => { void seat; return slots.lastLimits(); };
// remove with this file: tests set the limit reader through slots.mjs _internals.setUsageLib
export const _setUsageLib = (lib) => slots._internals.setUsageLib(lib);
