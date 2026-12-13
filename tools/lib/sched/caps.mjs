// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The start gates, lite: no start rules of their own; a start goes on unless the run-slot pool, the usage limit or
// the owner's weekly reserve refuses. It exports exactly the names dispatch.mjs uses, with lite answers; what dispatch reads from each:
//   startGate(part, task, { jobs, loadTask, now, thread, save }) -> null, or a gate { reason, gate, untilMs, until }.
//       A work start's gate. null: the part goes on to its slot pick. A gate: dispatch's gateWait asks heldWait first
//       and, with its null, writes gate.reason as the part's wait (setWaiting). It asks slots.mjs check for a work run,
//       with the live runs in jobs (dispatch's JOBS): the limit reader, the memory gate, the disk gate, the weekly reserve
//       (part's override lets it through) and a free work slot, in that order. Never throws: an error inside is a refusal (fail closed).
//   limitStart(kind, { now, part }) -> null, or a gate { reason, gate, untilMs, until }. The usage-limit gate of every start
//       that is not a work start: a critic, a planner and a report start (kind critic, planner, report or summary; any
//       other kind is named a run in the words, and is gated the same). dispatch's runJob asks it before the seat pick
//       of each of those starts and, on a gate, writes gate.reason as the wait of the part (critic), task.planner or
//       task.summary (setWaiting); the start waits for a later tick. It asks slots.mjs limitGate, the same limit reader
//       (and the same rule) a work start's check asks first, and never the slot, memory or disk verdicts, so the critic
//       allowance and the short-run slot stay as they are. reason is one plain line that says why and when it
//       clears, the reset in the user's own zone (local-time.mjs; the weekday only when it is not today):
//         waiting for the usage limit reset at 14:05; critic start held
//         waiting for the usage limit reset at Tue 08:00; planner start held
//         waiting for the usage limit reset: <the limit gate's own words>; report start held   (no reset time known:
//             a reading that cannot be read, or a limit that reported no reset)
//         waiting for the usage limit check: it failed (<error>), so the critic start is held until it works
//       gate is limit (the limit reader's refusal) or check (an error inside, or a gate that gave no answer: fail
//       closed); untilMs and until (ISO) the reset while it is known, else null. Never throws.
//       Once the limit gate lets it through, the weekly reserve answers too (slots.mjs reserveGate, the same gate a work
//       start's check asks): gate reserve, its own line, '<line>; critic start held'. part (a critic start's part) lets
//       the owner's override for that part through, as it does for the part's work starts.
//   reserveFirst(kind, { now, part }) -> null, or a gate { reason, gate, untilMs, until }: the weekly reserve alone, in
//       the words the start's own gate gives (a work start: the line; a critic, planner or report start: '<line>; <word>
//       start held'). dispatch's runJob asks it for every start right after memory admission and before any slot wait,
//       so a start the reserve holds never waits for a slot: priority.mjs counts only a slot wait toward its stop of a
//       running part, and a slot freed for a held start would start nothing. part lets the owner's override through.
//   heldWait(part, task, gate)    -> null: no start rule holds a part on every slot here
//   heldVerdict(task)             -> null: no task-wide refusal (dispatch then clears an old held record and goes on)
//   noteRefusal(part, task, verdict, ctx) -> false: nothing is noted (no thread line, no event)
// Reads only what slots.mjs reads, plus the user's zone for the clock words; writes nothing.
// Tests: _internals.setLimitGate(fn) swaps the limit gate limitStart asks (null restores slots.mjs limitGate);
// setReserveGate(fn) the reserve gate (null restores slots.mjs reserveGate).
import { check, limitGate, reserveGate, WAIT_LIMIT } from '../slots.mjs';
import { localClock, localDay, localParts } from '../local-time.mjs';

const errWord = (e) => (e && typeof e === 'object' && (e.code || e.name)) || 'error';
export function startGate(part, task, { jobs = null, loadTask = null, now = Date.now(), thread = null, save = null } = {}) {
  void loadTask; void thread; void save;
  try {
    const v = check({ kind: 'work', live: jobs ?? [], part, task, jobs, now });
    return v.ok ? null : { reason: v.reason, gate: v.gate, untilMs: v.untilMs, until: v.until };
  } catch (e) {
    return { reason: `waiting for the start check: it failed (${errWord(e)}), so no run starts until it works`, gate: 'check', untilMs: null, until: null };
  }
}

// ---------- the usage-limit gate of the other starts ----------
let LIMIT_GATE = limitGate;
let RESERVE_GATE = reserveGate;
const START_WORDS = new Map([['critic', 'critic'], ['planner', 'planner'], ['report', 'report'], ['summary', 'report'], ['work', 'work']]);
const startWord = (kind) => START_WORDS.get(kind) || 'run';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// the reset in the user's zone: 'HH:MM' on today's date, else 'Ddd HH:MM'
function clearsAt(untilMs, now) {
  const at = localClock(untilMs);
  if (!at) return '';
  const today = Number.isFinite(now) && localDay(untilMs) === localDay(now);
  const wd = localParts(untilMs).wd;
  return today || !Number.isInteger(wd) ? at : `${DAYS[wd]} ${at}`;
}
const ownWords = (reason) => String(reason || '').replace(/\s+/g, ' ').trim().replace(new RegExp(`^${WAIT_LIMIT}:\\s*`), '') || 'a limit was reached';
export function limitStart(kind, { now = Date.now(), part = null } = {}) {
  const word = startWord(kind);
  try {
    const v = LIMIT_GATE(now);
    if (v === null) return reserveStart(word, part, now);   // the limit gate lets it through (slots.mjs limitGate gives null or a refusal)
    if (!v || typeof v !== 'object') throw new TypeError('the limit gate gave no answer');
    const untilMs = Number.isFinite(v.untilMs) ? v.untilMs : null;
    const at = untilMs !== null ? clearsAt(untilMs, now) : '';
    const reason = at ? `waiting for the usage limit reset at ${at}; ${word} start held`
      : `waiting for the usage limit reset: ${ownWords(v.reason)}; ${word} start held`;
    return { reason, gate: typeof v.gate === 'string' && v.gate ? v.gate : 'limit', untilMs, until: untilMs !== null ? new Date(untilMs).toISOString() : null };
  } catch (e) {
    return { reason: `waiting for the usage limit check: it failed (${errWord(e)}), so the ${word} start is held until it works`, gate: 'check', untilMs: null, until: null };
  }
}

// the weekly reserve after the limit gate: null, or its line and tail (default: the start's word; a work start's gate
// gives the line alone); an error holds (fail closed)
function reserveStart(word, part, now, tail = `; ${word} start held`) {
  try {
    const v = RESERVE_GATE({ part, now });
    if (v === null) return null;
    if (!v || typeof v !== 'object' || typeof v.reason !== 'string' || !v.reason) throw new TypeError('the reserve gate gave no answer');
    const untilMs = Number.isFinite(v.untilMs) ? v.untilMs : null;
    return { reason: `${v.reason}${tail}`, gate: 'reserve', untilMs, until: untilMs !== null ? new Date(untilMs).toISOString() : null };
  } catch (e) {
    return { reason: `holds its weekly reserve: its check failed (${errWord(e)}), so the ${word} start is held until it works`, gate: 'check', untilMs: null, until: null };
  }
}
// the weekly reserve on its own, before any slot wait (dispatch.mjs runJob), in the words of the start's own gate
export function reserveFirst(kind, { now = Date.now(), part = null } = {}) {
  return reserveStart(startWord(kind), part, now, kind === 'work' ? '' : undefined);
}

export function heldWait(part, task, gate) { void part; void task; void gate; return null; }
export function heldVerdict(task) { void task; return null; }
export function noteRefusal(part, task, verdict, ctx) { void part; void task; void verdict; void ctx; return false; }

export const _internals = {
  setLimitGate: (fn) => { LIMIT_GATE = typeof fn === 'function' ? fn : limitGate; },
  setReserveGate: (fn) => { RESERVE_GATE = typeof fn === 'function' ? fn : reserveGate; },
};
