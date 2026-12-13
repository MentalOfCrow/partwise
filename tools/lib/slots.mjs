// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The run-slot pool: K run slots under one sign-in, and the one place a run start asks for room.
// K is resources.mjs slotCount: the config key runSlots, a whole number from 1 to 16, else 5. The slots are slot-1 to
// slot-K; every live run holds one, and a start takes the lowest free one. Of the K slots, critic runs take at most
// criticCap(K), the short-run lane (critic and judge runs with no room of their own) at most shortRunSlots()
// (default SHORT_SLOTS), and work and planner runs at most workRoom(K) (K, or K minus 1 while a review waits).
//
// Before any start the gates answer in this order, and the first refusal is the answer:
//   1. limit   the CLI limit reader (usage.mjs startHold): a limit in force holds every new run until the reset it
//              reported, and not one second after. Its file there but unreadable refuses (fail closed); no file yet is no
//              reading, which holds nothing.
//   2. memory  resources.mjs admission (the floor, the low-memory episode and its pacing, the memory brake hold, the commit
//              gate); an unreadable reading refuses (fail closed). HQ_RESOURCES_FAKE gives tests a fixed reading.
//   3. disk    free space on the volume that holds the state folder against the config key diskFloorGB, else
//              disk-floor.mjs FLOOR_GB, through diskWait (the floor itself admits); an unreadable reading refuses.
//   4. reserve the owner's weekly reserve (weekly-reserve.mjs reserveGate): while it holds, nothing new starts on any
//              slot, except a part the owner lifted it for (part.reserveOverride). After memory and disk, so the fresh
//              reading it may ask for is never asked while they refuse. An error inside it refuses (fail closed).
//   5. slot    a free slot within the kind's cap, the slots whose sign-in is picked last (lastResort) after the others.
// A refusal is { ok: false, slot: null, gate, reason, untilMs, until }: gate is limit, memory, disk, reserve or slot (kind
// or run for a bad input), reason one short plain line, untilMs and until (ISO) its clear time when known, else null. A room is
// { ok: true, slot, gate: null, reason: '', untilMs: null, until: null }. The pool never stops a running run: a refusal
// only keeps a new one waiting, and a smaller K or a gate that closes leaves every booked run as it is.
//
//   KINDS, GATES             the run kinds (work, critic, planner, short) and the gate order
//   runKind(kind)            -> the pool's kind for a run kind, or null: report and summary read as planner
//   slotIds(k)               -> ['slot-1', ..., 'slot-k']
//   rowsOf(jobs)             -> the live runs as pool rows { kind, slot, lane } from dispatch's JOBS (a Map or a list of
//                               { kind, seat or slot, lane }): what the start gate counts while dispatch books no slot
//   decide({kind, live, readings, now}) PURE: the gates in order over given readings ->  a room or a refusal.
//                               readings: { k, shortSlots, reviewWaits, hold, memory, disk, floorGB, reserve }:
//                                 hold    startHold's answer { held, untilMs, until, reason } or { unreadable: why }
//                                 memory  admission's answer: '' or its refusal, or { unreadable: why }
//                                 disk    readDisk's answer { freeGB, unreadable }
//                                 reserve the reserve gate's answer: null, or { reason, untilMs }
//                               A reading left out cannot be read, so its gate refuses (fail closed); reserve aside: left
//                               out, it holds nothing (a reserve is off unless the owner set one).
//   check({kind, live, part, task, jobs, loadPart, now, reviewWaits}) the same gates on the live sources, each read only
//                               once the gates before it let the start through. live: pool rows (default the booked runs).
//   reserveGate({part, now})  -> null, or the reserve gate's refusal alone (sched/caps.mjs limitStart asks it for a
//                               critic, planner or report start)
//   slotOrder(k)             -> the slot ids in pick order: a slot whose sign-in is picked last after the others
//                               (routing.mjs picks in this order; one sign-in: slot-1 to slot-k as before)
//   acquire({runId, kind, part, task, jobs, loadPart, now, reviewWaits}) check, then book the slot for runId. The same
//                               runId again gets its own slot back (again: true) with no new booking: no double booking.
//   release(runId)           -> true when runId held a slot (it is free again), else false
//   poolSize(), freeCount(), liveRuns()  K, the slots free now, the booked runs { runId, slot, kind, since }
//   limitHold(now)           -> the limit reading as the gate reads it (startHold's shape, or { unreadable })
//   limitGate(now)           -> null, or the limit gate's refusal alone
//   lastLimits(now)          -> the last limit reading (readLimits), or null
//   snapshot({now})          -> for the overview: { k, free, runs, slots: [{ id, runId, kind }], hold, limits }
//   WAIT_LIMIT, WAIT_SLOT, LIMIT_FALLBACK_MS
// Config keys (config/partwise.local.json): runSlots (K) and diskFloorGB (the disk floor), both read by resources.mjs.
// Reads no seat list, seat folder or usage page, and no credential: only the state folder's limit file (through
// usage.mjs), the memory counters, the state folder's volume, and the sign-in's reserve and lastResort keys in
// runtime/hq-config.json (through weekly-reserve.mjs, which may also ask usage-read.mjs for one fresh reading).
// Imports from critic-slots.mjs only the names of its slot contract.
// Tests: _internals.setUsageLib(lib) (a limit reader with startHold and readLimits; null restores usage.mjs),
// setClock(fn), reset().
import fs from 'node:fs';
import path from 'node:path';
import * as limitReader from './usage.mjs';   // the limit reader: startHold, readLimits, limitsDir (the one import of it here)
import { criticCap, liveWork, liveLane, liveCritics, SHORT_LANE, SHORT_SLOTS, shortRoom, criticRoom, workRoom } from './critic-slots.mjs';
import { slotCount, shortRunSlots, admission, readDisk, diskFloorOf, WAIT_MEMORY, WAIT_DISK } from './resources.mjs';
import { diskWait, FLOOR_GB } from './disk-floor.mjs';
import { reserveGate as weeklyGate, orderLast } from './weekly-reserve.mjs';   // the weekly reserve's gate and the pick-last order

export const KINDS = Object.freeze(['work', 'critic', 'planner', 'short']);
export const GATES = Object.freeze(['limit', 'memory', 'disk', 'reserve', 'slot']);
export const WAIT_LIMIT = 'waiting for the limit reset';
export const WAIT_SLOT = 'waiting for a free run slot';
export const LIMIT_FALLBACK_MS = limitReader.LIMIT_FALLBACK_MS;

let USAGE = limitReader;
let clock = () => Date.now();
const RUNS = new Map();   // runId -> { runId, slot, kind, lane, startedMs }

const errWord = (e) => (e && typeof e === 'object' && (e.code || e.name)) || 'error';
const list = (v) => (v instanceof Map ? [...v.values()] : Array.isArray(v) ? v : v && typeof v[Symbol.iterator] === 'function' ? [...v] : []);
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
// a clear time in the machine's own zone: "Ddd HH:MM"
const clockText = (ms) => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function runKind(kind) {
  if (kind === 'work' || kind === 'critic' || kind === 'planner' || kind === 'short') return kind;
  if (kind === 'report' || kind === 'summary') return 'planner';
  return null;
}
export const slotIds = (k) => Array.from({ length: Math.max(0, Math.floor(Number(k)) || 0) }, (_, i) => `slot-${i + 1}`);
// dispatch's JOBS (or any list of runs) as pool rows: its seat field holds the slot id routing.mjs gave it
export function rowsOf(jobs) {
  return list(jobs).filter((j) => j && typeof j === 'object').map((j) => {
    const lane = typeof j.lane === 'string' && j.lane ? j.lane : null;
    const slot = typeof j.slot === 'string' && j.slot ? j.slot : typeof j.seat === 'string' && j.seat ? j.seat : null;
    return { kind: lane === SHORT_LANE ? 'short' : runKind(j.kind ?? j.role) || 'work', slot, lane };
  });
}

// ---------- the gates, pure ----------
const room = (slot) => ({ ok: true, slot, gate: null, reason: '', untilMs: null, until: null });
const refusal = (gate, reason, untilMs = null) => ({ ok: false, slot: null, gate, reason, untilMs: Number.isFinite(untilMs) ? untilMs : null, until: isoOf(untilMs) });
function limitVerdict(hold, now) {
  if (!hold || typeof hold !== 'object') return refusal('limit', `${WAIT_LIMIT}: no limit reading was given, so no run starts until one is`);
  if (hold.unreadable) return refusal('limit', `${WAIT_LIMIT}: the limit reading cannot be read (${hold.unreadable}), so no run starts until it can`);
  if (!hold.held) return null;
  const until = Number.isFinite(hold.untilMs) ? hold.untilMs : null;
  if (until !== null && now >= until) return null;   // until its reset and not one second after
  const why = typeof hold.reason === 'string' && hold.reason ? hold.reason : 'a limit was reached';
  return refusal('limit', `${WAIT_LIMIT}: ${why}${until !== null ? `; clears at ${clockText(until)}` : ''}`, until);
}
function memoryVerdict(memory) {
  if (memory === '') return null;
  if (typeof memory === 'string') return refusal('memory', memory);
  if (memory && typeof memory === 'object' && memory.unreadable) return refusal('memory', `${WAIT_MEMORY}: the memory reading cannot be read (${memory.unreadable}), so no run starts until it can`);
  return refusal('memory', `${WAIT_MEMORY}: no memory reading was given, so no run starts until one is`);
}
function diskVerdict(disk, floorGB) {
  const floor = typeof floorGB === 'number' && Number.isFinite(floorGB) && floorGB > 0 ? floorGB : FLOOR_GB;
  if (!disk || typeof disk !== 'object') return refusal('disk', `${WAIT_DISK}: no disk reading was given, so no run starts until one is`);
  if (disk.unreadable || !Number.isFinite(disk.freeGB)) return refusal('disk', `${WAIT_DISK}: the free space on the volume that holds the state folder cannot be read (${disk.unreadable || 'no figure'}), so no run starts until it can`);
  if (!diskWait(disk.freeGB, floor)) return null;   // at or over the floor
  return refusal('disk', `${WAIT_DISK}: ${disk.freeGB.toFixed(1)} GB free on the volume that holds the state folder, under the ${floor} GB floor; new runs wait until space is freed, running runs finish`);
}
function reserveVerdict(hold) {
  if (hold === null || hold === undefined) return null;
  if (hold && typeof hold === 'object' && typeof hold.reason === 'string' && hold.reason) return refusal('reserve', hold.reason, hold.untilMs);
  return refusal('reserve', 'holds its weekly reserve: its check gave no answer, so nothing new starts until it does');
}
function reserveHold(part, now) {
  try { return weeklyGate({ part, now }); } catch (e) { return { reason: `holds its weekly reserve: its check failed (${errWord(e)}), so nothing new starts until it works`, untilMs: null }; }
}
export const reserveGate = ({ part = null, now = clock() } = {}) => reserveVerdict(reserveHold(part, now));
export const slotOrder = (k = slotCount()) => orderLast(slotIds(k));
function slotVerdict(kind, live, { k, shortSlots = SHORT_SLOTS, reviewWaits = false } = {}) {
  const K = Number.isInteger(k) && k >= 1 ? k : slotCount();
  const rows = list(live);
  if (kind === 'critic') {
    const n = liveCritics(rows), why = criticRoom({ maxWorkers: K, critics: n });
    if (why) return refusal('slot', `${why} (${n} of ${criticCap(K)} in use)`);
  } else if (kind === 'short') {
    const keep = Number.isInteger(shortSlots) && shortSlots >= 0 ? shortSlots : SHORT_SLOTS;
    if (!shortRoom({ slots: keep, runs: rows })) return refusal('slot', keep ? `waiting for a free short-run slot (${liveLane(rows, SHORT_LANE)} of ${keep} in use)` : 'waiting for a free short-run slot (none are kept: resources.shortRunSlots is 0)');
  } else {
    const cap = workRoom({ maxWorkers: K, reviewWaits: !!reviewWaits }), n = liveWork(rows);
    if (n >= cap) return refusal('slot', `${WAIT_SLOT} (${n} of ${cap} in use${cap < K ? ', one kept for a waiting review' : ''})`);
  }
  if (rows.length >= K) return refusal('slot', `${WAIT_SLOT} (all ${K} in use)`);
  const used = new Set(rows.map((r) => r?.slot).filter(Boolean));
  const free = slotOrder(K).find((id) => !used.has(id));   // a slot picked last only when no other is free
  return free ? room(free) : refusal('slot', `${WAIT_SLOT} (all ${K} in use)`);
}
const badKind = (kind) => refusal('kind', `not a run kind: ${JSON.stringify(String(kind)).slice(0, 40)} (work, critic, planner or short)`);
export function decide({ kind, live = [], readings = {}, now = clock() } = {}) {
  const kd = runKind(kind);
  if (!kd) return badKind(kind);
  const r = readings && typeof readings === 'object' ? readings : {};
  return limitVerdict(r.hold, now) || memoryVerdict(r.memory) || diskVerdict(r.disk, r.floorGB) || reserveVerdict(r.reserve)
    || slotVerdict(kd, live, { k: r.k, shortSlots: r.shortSlots, reviewWaits: r.reviewWaits });
}

// ---------- the live sources ----------
function limitFileThere(lib) {
  try { return typeof lib.limitsDir === 'function' && typeof lib.LIMITS_FILE === 'string' && fs.existsSync(path.join(lib.limitsDir(), lib.LIMITS_FILE)); } catch { return false; }
}
// the limit reading as the gate reads it: readLimits' hold (the object startHold gives, from one read); its file there
// but unreadable is { unreadable }; no file yet is no reading (not held)
export function limitHold(now = clock()) {
  const lib = USAGE;
  try {
    if (typeof lib?.readLimits === 'function') {
      const r = lib.readLimits(null, now);
      if (r && typeof r === 'object') return r.hold && typeof r.hold === 'object' ? r.hold : { held: false, untilMs: 0, until: null, reason: 'the limit reading names no limit in force' };
      if (limitFileThere(lib)) return { unreadable: 'the limit file is there but cannot be read' };
    }
    if (typeof lib?.startHold !== 'function') return { unreadable: 'no limit reader is loaded' };
    const h = lib.startHold(now);
    return h && typeof h === 'object' ? h : { unreadable: 'the limit reader gave no answer' };
  } catch (e) { return { unreadable: `the limit reader failed (${errWord(e)})` }; }
}
// the limit gate alone: null, or its refusal (routing.mjs unavailable gives its reason)
export const limitGate = (now = clock()) => limitVerdict(limitHold(now), now);
export function lastLimits(now = clock()) {
  try { return typeof USAGE?.readLimits === 'function' ? USAGE.readLimits(null, now) ?? null : null; } catch { return null; }
}
function memoryReading(args) {
  try { return admission(args); } catch (e) { return { unreadable: `the memory check failed (${errWord(e)})` }; }
}
export function check({ kind, live = null, part = null, task = null, jobs = null, loadPart, now = clock(), reviewWaits = false } = {}) {
  const kd = runKind(kind);
  if (!kd) return badKind(kind);
  const a = limitVerdict(limitHold(now), now);
  if (a) return a;
  const rows = live === null ? liveRows() : rowsOf(live);
  const b = memoryVerdict(memoryReading({ part, task, jobs: jobs ?? [...RUNS.values()], ...(loadPart ? { loadPart } : {}) }));
  if (b) return b;
  const c = diskVerdict(readDisk(), diskFloorOf());
  if (c) return c;
  const d = reserveVerdict(reserveHold(part, now));
  if (d) return d;
  let shortSlots = SHORT_SLOTS;
  try { shortSlots = shortRunSlots(); } catch {}
  return slotVerdict(kd, rows, { k: slotCount(), shortSlots, reviewWaits });
}

// ---------- the booked runs ----------
const runIdOf = (v) => (typeof v === 'string' && v.trim() ? v.trim() : Number.isFinite(v) ? String(v) : null);
const liveRows = () => [...RUNS.values()].map((r) => ({ kind: r.kind, slot: r.slot, lane: r.lane }));
export function acquire({ runId, kind, part = null, task = null, jobs = null, loadPart, now = clock(), reviewWaits = false } = {}) {
  const id = runIdOf(runId);
  if (!id) return refusal('run', 'no run id was given');
  const have = RUNS.get(id);
  if (have) return { ...room(have.slot), again: true };   // the same run asks again: its own slot, no second booking
  const kd = runKind(kind);
  if (!kd) return badKind(kind);
  const v = check({ kind: kd, part, task, jobs, loadPart, now, reviewWaits });
  if (!v.ok) return v;
  // pool rows are jobs to the memory gate's pacing too: startedMs is when the run took its slot
  RUNS.set(id, { runId: id, slot: v.slot, kind: kd, lane: kd === 'short' ? SHORT_LANE : null, startedMs: now });
  return v;
}
export function release(runId) { const id = runIdOf(runId); return id !== null && RUNS.delete(id); }
export const poolSize = () => slotCount();
export const freeCount = () => Math.max(0, poolSize() - RUNS.size);
export const liveRuns = () => [...RUNS.values()].map((r) => ({ runId: r.runId, slot: r.slot, kind: r.kind, since: isoOf(r.startedMs) }));
export function snapshot({ now = clock() } = {}) {
  const k = poolSize(), runs = liveRuns();
  const at = new Map(runs.map((r) => [r.slot, r]));
  const h = limitHold(now);
  const hold = h.unreadable ? { held: null, untilMs: null, until: null, reason: '', unreadable: h.unreadable }
    : { held: !!h.held && !(Number.isFinite(h.untilMs) && now >= h.untilMs), untilMs: Number.isFinite(h.untilMs) && h.untilMs ? h.untilMs : null, until: h.until ?? null, reason: h.reason || '', unreadable: '' };
  return { k, free: Math.max(0, k - runs.length), runs, slots: slotIds(k).map((id) => ({ id, runId: at.get(id)?.runId ?? null, kind: at.get(id)?.kind ?? null })), hold, limits: lastLimits(now) };
}

export const _internals = {
  setUsageLib: (lib) => { USAGE = lib && typeof lib === 'object' ? lib : limitReader; },
  setClock: (fn) => { clock = typeof fn === 'function' ? fn : () => Date.now(); },
  reset: () => { RUNS.clear(); },
};
