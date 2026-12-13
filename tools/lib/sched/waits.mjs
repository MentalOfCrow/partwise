// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Wait records: every wait carries an owner, a deadline and a fallback, so a waiting part,
// planner or report is never waiting without bound. The record lives on the waiting object (a part's status.json, or a
// task's planner or summary record) under `wait`:
//   { kind, owner, since, deadline, fallback, text, freeSeats? }
// kind is one of KINDS or EXTRA_KINDS; owner is who resolves it; since and deadline are ISO; fallback names
// the rule for the deadline (data: the lite self-check, sched/selfcheck.mjs, only reports a wait past its deadline and
// applies none); text is the plain-words reason (the part's `waiting` line); freeSeats (only when the writer gave it) the
// free slot count when it was noted (the key name stays for the records already written).
// Only kinds whose writers are in this build are listed. The kind id seat stands for a wait on one named run place or
// on any free one (holds.mjs FITTING reads it).
//   KINDS, EXTRA_KINDS, ALL_KINDS, HELD_KINDS, OWNERS, DEADLINES (minutes per kind), FALLBACKS, OWNER_OF   the tables
//   kindOf(text)                    the kind a waiting text names (below), default seat
//   kindNow(rec), rekind(obj)       the kind a stored record waits as now (a held kind kindOf reads from its stored text,
//                                   else its own), and that record re-kinded in place
//   recordFor(text, { now, kind, owner, fallback, deadline, freeSeats })   a record from a waiting reason: the kind read
//                                   from the words (or given), the deadline from the table, the fallback from FALLBACKS
//   setWait(obj, rec, { now, freeSeats })   validate and store rec on obj.wait (keeps since when the same kind and text
//                                   repeat). A record without a deadline (or with a bad kind) throws when NODE_ENV or HQ test
//                                   mode is set and in production is refused with a warn event and not stored. Returns the
//                                   record stored, or null when refused.
//   noteWait(obj, text, opts)       recordFor plus setWait, never throwing into the dispatcher
//   clearWait(obj)                  removes obj.wait; true when there was one
//   dueWaits(parts, now)            [{ part, wait }] for every object whose wait deadline is at or before now, oldest first
//   endedAt(part), dependencyDeadline(deps)   a dependency wait's deadline counts from the latest end of the parts waited for
//   sameText(a, b), invalidReason(rec), isTestMode()
// Pure over its inputs except the warn event; no file writes (the caller saves the part).
import { emitEvent } from '../events.mjs';

export const KINDS = Object.freeze(['seat', 'slot', 'memory', 'hold', 'dependency', 'reset', 'drain', 'handoff', 'help', 'confirm', 'landing']);
// the extra kinds. disk: the disk gate (slots.mjs, under the disk floor or unreadable); never a memory wait.
// fix: a part whose critic still wants changes after its last round, or one behind a revise dead end (the limit
// on review rounds), waits for its fix item or main's item; pause: a part the guard paused, or one parked on paused parts,
// waits for main or the user to lift the pause. held: a start a start rule refuses on every slot (owner main).
export const EXTRA_KINDS = Object.freeze(['disk', 'fix', 'pause', 'held']);
export const ALL_KINDS = Object.freeze([...KINDS, ...EXTRA_KINDS]);
// the held kinds: a start no free slot can take now
export const HELD_KINDS = Object.freeze(['held']);
export const OWNERS = Object.freeze(['scheduler', 'drain', 'lander', 'triage', 'user', 'main']);

// default deadlines in minutes (every kind has one)
export const DEADLINES = Object.freeze({
  seat: 15,          // one named run place, or any free one
  slot: 15,          // a free run slot (the pool's work, critic or short-run cap)
  memory: 15,        // the memory gate
  hold: 20,          // 20 min absolute expiry of a file hold
  dependency: 120,   // 2 hours after any other end
  reset: 15,         // the limit gate: the reset the CLI reported
  drain: 25,         // the 20-minute cap plus 5 minutes handoff grace
  handoff: 10,       // an end request
  help: 15,          // the safe default plus a NEEDS YOU: line
  confirm: 120,      // an answer from the user: a re-ping every 2 hours
  landing: 120,      // a queue item waiting on a fix unit
  disk: 60,          // the disk floor; an item for main after
  fix: 120,          // the fix item's run and its critic; an item for main after
  pause: 30,         // a part waiting on a paused part is parked with one Needs you line after
  held: 1440,        // a start a rule refuses on every slot; main's item is raised at once
});

// The rule name per kind for the deadline (data: the lite self-check applies none of them).
export const FALLBACKS = Object.freeze({
  seat: 'any-seat', slot: 'any-seat', memory: 'brake-stop', hold: 'hold-expired',
  dependency: 'go-ahead', reset: 'start-now', drain: 'checkpoint-stop', handoff: 'checkpoint-stop',
  help: 'safe-default', confirm: 're-ping', landing: 'failed', disk: 'for-main', fix: 'for-main', pause: 'needs-you',
  held: 'for-main',
});
export const OWNER_OF = Object.freeze({
  seat: 'scheduler', slot: 'scheduler', memory: 'scheduler', hold: 'scheduler',
  dependency: 'scheduler', reset: 'scheduler', drain: 'drain', handoff: 'scheduler', help: 'triage',
  confirm: 'user', landing: 'lander', disk: 'scheduler', fix: 'scheduler', pause: 'user', held: 'main',
});

const MIN_MS = 60000;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isoOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
// The same wait, re-stated: minute counts and clock times are not a change, and neither is dispatch's starved suffix
// ("<why>; waited 12 min, ..."), which the same wait grows over time.
const normText = (s) => oneLine(s).replace(/;\s*waited \d+ min\b[^;]*/g, '').replace(/\b\d+ min\b/g, 'N min').replace(/\b\d{2}:\d{2}\b/g, 'HH:MM');
export const sameText = (a, b) => normText(a) === normText(b);

export const isTestMode = () => !!(process.env.NODE_ENV || process.env.HQ_TEST_MODE || process.env.HQ_TEST);

// The wait kind a waiting reason names. A run place's own name (slot-3, worker-2) is no kind word: "waiting for its owner
// slot-3 (busy with another part)" waits on one run place (seat). Read first, from the words they start or end with,
// because a guard reason or a fix line carries free words after them: "critic still wants changes after the last round ..." and "... still wants changes after its last round" are
// fix; "paused (<rule>): ...; only you can re-queue it" and "Part 4 of <task> waits on 3 paused parts: ..." are pause;
// "waiting for the user", "parked for the user: ..." and "un-parked: answering" wait for the user's answer (confirm);
// "waiting on parked part 2" waits on a part it depends on (dependency). The gates' own words (slots.mjs): "waiting for
// the limit reset: ..." is reset, "waiting for memory: ..." memory, "waiting for disk space: ..." disk (read before the
// memory words, as it says "GB free" too) and "waiting for a free ... slot" slot.
const PLACE_NAME_RE = /\b(?:slot|worker)-\d+\b/g;
export function kindOf(text) {
  const s = oneLine(text).toLowerCase().replace(PLACE_NAME_RE, 'x');
  if (!s) return 'seat';
  if (/^critic still wants changes\b|\bstill wants changes after its last round\b/.test(s)) return 'fix';
  if (/^paused\b[^:;]*:|\bwaits on \d+ paused parts?\b/.test(s)) return 'pause';
  if (/^(?:waiting for the user|parked for the user|un-parked: answering)\b/.test(s)) return 'confirm';
  if (/^waiting on parked parts?\b/.test(s)) return 'dependency';
  if (/^waiting for part\b/.test(s) || /a part it depends on/.test(s)) return 'dependency';
  if (/\bfile .* is held by\b/.test(s) || /\bhold\b/.test(s)) return 'hold';
  if (/\bwaiting for disk\b/.test(s)) return 'disk';
  if (/\bmemory\b|\bfree ram\b|\bgb free\b|\bcommit\b.*%|\bram\b/.test(s)) return 'memory';
  if (/\bslot\b/.test(s)) return 'slot';
  if (/\bdrain\b/.test(s)) return 'drain';
  if (/\bhandoff\b|\bend request\b/.test(s)) return 'handoff';
  if (/\bwait(?:s|ing)? for help\b|\bhelp (?:request|item|answer)\b/.test(s)) return 'help';
  if (/\bconfirm\b|\bgo-live\b/.test(s)) return 'confirm';
  if (/\blanding\b|\bmerge queue\b/.test(s)) return 'landing';
  if (/\breset\b|\brests? until\b|\bresting\b/.test(s)) return 'reset';
  return 'seat';
}

// A full record for a waiting reason. kind: override the word match; owner and fallback default from the tables.
// deadline: minutes from now (number) or an ISO time; default the table's minutes for the kind. freeSeats: the free
// slot count beside the wait, stored when it is a whole number.
const freeCount = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
export function recordFor(text, { now = Date.now(), kind = null, owner = null, fallback = null, deadline = null, freeSeats = null } = {}) {
  const k = kind && ALL_KINDS.includes(kind) ? kind : kindOf(text);
  const minutes = DEADLINES[k];
  const dl = typeof deadline === 'number' && Number.isFinite(deadline) ? new Date(now + deadline * MIN_MS).toISOString()
    : isoOf(deadline) || (typeof minutes === 'number' ? new Date(now + minutes * MIN_MS).toISOString() : null);
  const rec = { kind: k, owner: owner || OWNER_OF[k] || 'scheduler', since: new Date(now).toISOString(), deadline: dl, fallback: fallback || FALLBACKS[k] || 'any-seat', text: oneLine(text).slice(0, 400) };
  if (freeCount(freeSeats) !== null) rec.freeSeats = freeSeats;
  return rec;
}

// the kind a stored record waits as now: a held kind kindOf reads from its stored text is its kind; every other record
// keeps its own (null for no record)
export function kindNow(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const k = kindOf(rec.text);
  return HELD_KINDS.includes(k) ? k : rec.kind;
}
// The record on obj re-kinded in place when kindNow differs from its stored kind: owner, fallback and deadline from the
// tables for that kind, its since, text and freeSeats kept. true when it changed.
export function rekind(obj) {
  const w = obj?.wait;
  const k = kindNow(w);
  if (!k || k === w.kind) return false;
  const since = Date.parse(w.since || '');
  obj.wait = recordFor(w.text, { now: Number.isFinite(since) ? since : Date.now(), kind: k, freeSeats: w.freeSeats });
  return true;
}

// Why a record is not valid, or ''.
export function invalidReason(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'not a record';
  if (!ALL_KINDS.includes(rec.kind)) return `unknown wait kind ${JSON.stringify(rec.kind)}`;
  if (!rec.deadline || !Number.isFinite(Date.parse(rec.deadline))) return `wait of kind ${rec.kind} has no deadline (every wait is bounded)`;
  if (!rec.fallback || typeof rec.fallback !== 'string') return `wait of kind ${rec.kind} has no fallback`;
  if (!rec.owner || typeof rec.owner !== 'string') return `wait of kind ${rec.kind} has no owner`;
  return '';
}

// obj: the part (or task.planner / task.summary) the record goes on. ctx.task and ctx.part name it in the warn event.
// freeSeats: stored when given here or on rec; a re-stated wait without one keeps the count it had.
export function setWait(obj, rec, { now = Date.now(), task = null, part = null, freeSeats = null } = {}) {
  if (!obj || typeof obj !== 'object') throw new Error('setWait: no object to put the wait on');
  const why = invalidReason(rec);
  if (why) {
    if (isTestMode()) throw new Error(`setWait: ${why}`);
    emitEvent({ type: 'wait-refused', level: 'warn', seat: obj.owner || null, task, part: part ?? obj.n ?? null, text: `wait record refused: ${why}; text: ${oneLine(rec?.text).slice(0, 200)}` });
    return null;
  }
  const prev = obj.wait;
  // the same wait re-stated on a later tick keeps its first since and deadline (a repeated decision is not a new wait)
  const same = prev && typeof prev === 'object' && prev.kind === rec.kind && sameText(prev.text, rec.text);
  const stored = {
    kind: rec.kind, owner: rec.owner, since: same ? prev.since : isoOf(rec.since) || new Date(now).toISOString(),
    deadline: same ? prev.deadline : new Date(Date.parse(rec.deadline)).toISOString(), fallback: rec.fallback, text: oneLine(rec.text).slice(0, 400),
  };
  const free = freeCount(freeSeats) ?? freeCount(rec.freeSeats) ?? (same ? freeCount(prev.freeSeats) : null);
  if (free !== null) stored.freeSeats = free;
  obj.wait = stored;
  return stored;
}

// dispatch.mjs setWaiting and noSeat: the record for a waiting reason, on the object that waits. Never throws into the
// dispatcher: a refused record is a warn event (production) or, in test mode, a console error (setWait itself throws for
// callers that build records by hand). freeSeats, kind, owner and fallback: as recordFor.
export function noteWait(obj, text, { now = Date.now(), freeSeats = null, kind = null, owner = null, fallback = null } = {}) {
  try { return setWait(obj, recordFor(text, { now, freeSeats, kind, owner, fallback }), { now, part: obj?.n ?? null }); }
  catch (e) { console.error('Partwise waits: wait record not written:', e.message); return null; }
}

export function clearWait(obj) {
  if (!obj || typeof obj !== 'object' || !('wait' in obj)) return false;
  const had = !!obj.wait;
  delete obj.wait;
  return had;
}

// A dependency wait's deadline counts from the dependency's end ("2 hours after any other end"), not from the wait's
// start. endedAt(part): the end of the part's last run (epoch ms) once it is not queued, waiting, running or paused and
// no run of it is open; null while it is live.
const LIVE = new Set(['queued', 'waiting', 'running', 'paused']);
export function endedAt(part) {
  if (!part || typeof part !== 'object' || LIVE.has(part.status)) return null;
  const runs = (Array.isArray(part.attempts) ? part.attempts : []).filter((a) => a && typeof a === 'object');
  if (runs.some((a) => a.started && !a.ended)) return null;
  const ends = runs.map((a) => Date.parse(a.ended || '')).filter(Number.isFinite);
  return ends.length ? Math.max(...ends) : null;
}
// deps: the parts waited for. -> the ISO deadline DEADLINES.dependency minutes after the latest end among them, or null
// while one of them has not ended.
export function dependencyDeadline(deps, { minutes = DEADLINES.dependency } = {}) {
  const list = (Array.isArray(deps) ? deps : []).filter((d) => d && typeof d === 'object');
  if (!list.length) return null;
  const ends = list.map(endedAt);
  if (ends.some((t) => t === null)) return null;
  return new Date(Math.max(...ends) + minutes * MIN_MS).toISOString();
}

// parts: [{ ...part, wait }] (any object carrying a wait record). Oldest deadline first.
export function dueWaits(parts, now = Date.now()) {
  const out = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    const w = part?.wait;
    if (!w || typeof w !== 'object') continue;
    const dl = Date.parse(w.deadline || '');
    if (Number.isFinite(dl) && dl <= now) out.push({ part, wait: w });
  }
  return out.sort((a, b) => Date.parse(a.wait.deadline) - Date.parse(b.wait.deadline));
}
