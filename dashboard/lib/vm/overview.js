// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Overview view model: the Runs tile, the runs card, the Needs you sheet's rows and the pause state, from
// the answers of GET /api/v2/overview (runs, slots, limit, needsYou, mode) and GET /api/v2/counts (working, freeSeats,
// running). PURE: no DOM, no fetch and no clock of its own (now comes in); any input may be missing or malformed, and
// nothing here throws.
// Times arrive as ISO strings and are shown in the viewer's own local time (dashboard/lib/time.js).
// Streamer mode swaps the answers before they get here: a slot id or a Needs you kind may then arrive as one of its
// labels ("Text 4"); it is shown as it came or read as an unknown kind, never guessed back.
//
//   slotLabel(slot)            'slot-2' -> 'Slot 2'; any other string as it came; '' for anything else
//   runKindWord(kind)          work 'Working', critic 'Reviewing', anything else ''
//   runRowOf(run, now)         one row of the runs card (RunRow below)
//   slotsLineOf(slots)         '2 of 5 slots busy', 'All 5 slots are free', or '' while the pool size is unknown
//   limitLineOf(limit, now)    null, or { tone, text } while a limit holds or the limit reading cannot be read
//   runsCardOf(answer, now)    the whole card: { state: 'loading' | 'empty' | 'runs', rows, slotsLine, limit, empty }
//   needKindWord(kind)         question 'Question', guard-hold 'Guard hold', land-approval 'Ready to land',
//                              anything else 'Waiting on you'
//   needChipsOf(top, count)    the Needs you tile's chips, one per kind in the top rows, then '+N more'
//   needRowOf(item, now)       one row of the Needs you sheet: { key, kindWord, title, since }
//   runsTileOf(counts, slots)  the Runs tile: { running, free, total, busy, tasksLive }
//   pauseOf(mode)              the pause state of the overview's mode: { state: off | on | unknown, paused, unknown,
//                              tone, text }, or null with no answer yet. unknown (a runtime/modes.json the API cannot
//                              read) reads paused, as Partwise treats it; it never reads not paused when it cannot tell
//   EMPTY_RUNS                 the card's empty copy (the voice rule: plain, a little dry, no invented number)
//   PAUSE_WORDS                the pause state's words: on, and unknown (what to do about the file)

import { duration, relative, timeText, toMs } from '../time.js';
import { hrefOf } from '../routes.js';

/**
 * @typedef {{ task?: unknown, part?: unknown, kind?: unknown, slot?: unknown, title?: unknown, since?: unknown }} RunIn
 * @typedef {{ key: string, task: string | null, part: number | null, href: string | null, title: string, slot: string,
 *   kind: 'work' | 'critic' | null, kindWord: string, glyph: 'working' | 'review', ranFor: string }} RunRow
 * @typedef {{ tone: 'warn' | 'bad', text: string }} LimitLine
 * @typedef {{ title: string, body: string }} EmptyCopy
 * @typedef {{ state: 'loading' | 'empty' | 'runs', rows: RunRow[], slotsLine: string, limit: LimitLine | null,
 *   empty: EmptyCopy | null }} RunsCard
 * @typedef {{ key: string, text: string }} NeedChip
 * @typedef {{ key: string, kindWord: string, title: string, since: string }} NeedRow
 * @typedef {{ running: number, free: number, total: number | null, busy: number | null, tasksLive: number }} RunsTile
 * @typedef {{ state: 'off' | 'on' | 'unknown', paused: boolean, unknown: boolean, tone: 'bad' | null, text: string }} PauseView
 */

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const TASK_ID = /^\d{8}-\d{4}-[0-9a-z]{4}$/;
const SLOT_ID = /^slot-(\d{1,3})$/;
const nowOf = (now) => (Number.isFinite(toMs(now)) ? toMs(now) : Date.now());

/** @type {{ idle: EmptyCopy, offstage: EmptyCopy }} */
export const EMPTY_RUNS = Object.freeze({
  // nothing runs and no slot is taken
  idle: Object.freeze({
    title: 'Nothing running. Suspiciously peaceful.',
    body: 'Runs pop up here while a part gets built or checked. Start a task and watch this fill up.',
  }),
  // a slot is taken by a run with no part to show (a task being planned or wrapped up, say)
  offstage: Object.freeze({
    title: 'Busy offstage.',
    body: 'Something holds a run slot without a part to show, like a task getting planned. Part runs land here once the building starts.',
  }),
});

/**
 * @param {unknown} slot
 * @returns {string}
 */
export function slotLabel(slot) {
  if (typeof slot !== 'string') return '';
  const m = SLOT_ID.exec(slot.trim());
  return m ? `Slot ${Number(m[1])}` : oneLine(slot);
}

/**
 * @param {unknown} kind
 * @returns {string}
 */
export function runKindWord(kind) {
  return kind === 'work' ? 'Working' : kind === 'critic' ? 'Reviewing' : '';
}

/**
 * @param {RunIn | unknown} run
 * @param {number | string} [now]
 * @returns {RunRow}
 */
export function runRowOf(run, now = Date.now()) {
  const r = isObj(run) ? /** @type {RunIn} */ (run) : {};
  const task = typeof r.task === 'string' && TASK_ID.test(r.task) ? r.task : null;
  const part = Number.isInteger(r.part) && /** @type {number} */ (r.part) > 0 ? /** @type {number} */ (r.part) : null;
  const kind = r.kind === 'work' || r.kind === 'critic' ? r.kind : null;
  const since = toMs(r.since);
  return {
    key: [slotLabel(r.slot), task || '', part ?? '', kind || ''].join('|'),
    task, part, href: task ? hrefOf('task', task) : null,
    title: oneLine(r.title) || (part ? `Part ${part}` : 'A run'),
    slot: slotLabel(r.slot), kind, kindWord: runKindWord(kind), glyph: kind === 'critic' ? 'review' : 'working',
    ranFor: Number.isFinite(since) ? duration(Math.max(0, nowOf(now) - since)) : '',
  };
}

/**
 * @param {unknown} slots  { total, busy, free }
 * @returns {string}
 */
export function slotsLineOf(slots) {
  const s = isObj(slots) ? /** @type {Record<string, unknown>} */ (slots) : {};
  const total = whole(s.total), busy = whole(s.busy);
  if (!total) return '';
  const word = total === 1 ? 'run slot' : 'run slots';
  if (busy === null) return `${total} ${word}`;
  if (busy === 0) return total === 1 ? 'The one run slot is free' : `All ${total} run slots are free`;
  return `${busy} of ${total} ${word} busy`;
}

/**
 * Only what the limit reading says: a limit holds until the time it reported, or the reading cannot be read (new runs
 * then wait, the start gate fails closed). Nothing while no limit holds.
 * @param {unknown} limit  { held, until, reason, unreadable }
 * @param {number | string} [now]
 * @returns {LimitLine | null}
 */
export function limitLineOf(limit, now = Date.now()) {
  if (!isObj(limit)) return null;
  const l = /** @type {Record<string, unknown>} */ (limit);
  if (l.held === true) {
    const at = timeText(l.until, nowOf(now));
    const noReset = /no reset/i.test(typeof l.reason === 'string' ? l.reason : '');
    if (!at) return { tone: 'warn', text: 'Limit reached. New runs wait for the reset.' };
    return { tone: 'warn', text: noReset ? `Limit reached, no reset time reported. New runs wait until ${at}.` : `Limit reached. New runs wait for the reset at ${at}.` };
  }
  if (l.held === null && typeof l.unreadable === 'string' && l.unreadable.trim()) {
    return { tone: 'bad', text: "Can't read the limit right now, so new runs wait until it can be read." };
  }
  return null;
}

/**
 * The runs card from the overview answer (or a counts answer: both carry runs, slots and limit). Loading while there
 * is no answer yet; an answer with no runs list reads as no runs.
 * @param {unknown} answer
 * @param {number | string} [now]
 * @returns {RunsCard}
 */
export function runsCardOf(answer, now = Date.now()) {
  if (!isObj(answer)) return { state: 'loading', rows: [], slotsLine: '', limit: null, empty: null };
  const a = /** @type {Record<string, unknown>} */ (answer);
  const rows = (Array.isArray(a.runs) ? a.runs : []).filter(isObj).map((r) => runRowOf(r, now));
  const busy = isObj(a.slots) ? whole(/** @type {Record<string, unknown>} */ (a.slots).busy) ?? 0 : 0;
  return {
    state: rows.length ? 'runs' : 'empty', rows, slotsLine: slotsLineOf(a.slots), limit: limitLineOf(a.limit, now),
    empty: rows.length ? null : busy > 0 ? EMPTY_RUNS.offstage : EMPTY_RUNS.idle,
  };
}

// ---------- Needs you ----------
const NEED_WORDS = Object.freeze({ question: 'Question', 'guard-hold': 'Guard hold', 'land-approval': 'Ready to land' });
const isNeedKind = (k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(NEED_WORDS, k);

/**
 * @param {unknown} kind
 * @returns {string}
 */
export function needKindWord(kind) {
  return isNeedKind(kind) ? NEED_WORDS[/** @type {keyof typeof NEED_WORDS} */ (kind)] : 'Waiting on you';
}

const chipText = (k, n) => (k === 'question' ? `${n} ${n === 1 ? 'question' : 'questions'}`
  : k === 'guard-hold' ? `${n} guard ${n === 1 ? 'hold' : 'holds'}`
    : k === 'land-approval' ? `${n} ready to land` : `${n} waiting on you`);

/**
 * @param {unknown} top    needsYou.top
 * @param {unknown} count  the one count (GET /api/v2/counts needsYou)
 * @returns {NeedChip[]}
 */
export function needChipsOf(top, count) {
  const items = Array.isArray(top) ? top.filter(isObj) : [];
  /** @type {Map<string, number>} */
  const by = new Map();
  for (const it of items) { const k = isNeedKind(it.kind) ? it.kind : 'other'; by.set(k, (by.get(k) || 0) + 1); }
  const chips = [...by].map(([k, n]) => ({ key: k, text: chipText(k, n) }));
  const n = whole(count);
  if (n !== null && n > items.length) chips.push({ key: 'more', text: `+${n - items.length} more` });
  return chips;
}

/**
 * @param {unknown} item  one needsYou.top row { kind, id, title, since, task, part }
 * @param {number | string} [now]
 * @returns {NeedRow}
 */
export function needRowOf(item, now = Date.now()) {
  const it = isObj(item) ? /** @type {Record<string, unknown>} */ (item) : {};
  const id = typeof it.id === 'string' ? it.id : '';
  return {
    key: `${typeof it.kind === 'string' ? it.kind : ''}|${id}`,
    kindWord: needKindWord(it.kind),
    title: oneLine(it.title) || 'Something needs your call',
    since: Number.isFinite(toMs(it.since)) ? relative(it.since, nowOf(now)) : '',
  };
}

// ---------- the Runs tile ----------
/**
 * running is counts.working (the runs in flight); free is counts.freeSeats (the free run slots), else the overview's
 * slots.free; total and busy come from the overview's slots, null until it answers.
 * @param {unknown} counts
 * @param {unknown} slots
 * @returns {RunsTile}
 */
export function runsTileOf(counts, slots) {
  const c = isObj(counts) ? /** @type {Record<string, unknown>} */ (counts) : {};
  const s = isObj(slots) ? /** @type {Record<string, unknown>} */ (slots) : {};
  const total = whole(s.total);
  const free = whole(c.freeSeats) ?? whole(s.free) ?? 0;
  const busy = whole(s.busy) ?? (total !== null ? Math.max(0, total - free) : null);
  return { running: whole(c.working) ?? 0, free, total, busy, tasksLive: whole(c.running) ?? 0 };
}

// ---------- the pause state ----------
/** @type {{ on: string, unknown: string }} */
export const PAUSE_WORDS = Object.freeze({
  on: 'Paused',
  unknown: "Pause state unknown: Partwise can't read runtime/modes.json, so it counts as paused. Fix or remove the file.",
});

/**
 * The pause state the overview answer's mode carries (GET /api/v2/overview mode.paused). The API answers on, off, or
 * unknown: a runtime/modes.json it cannot read comes as paused.unknown true with paused.on true, and Partwise treats
 * that as paused, so it reads paused here too, with words that say what to do. A mode whose paused record says neither
 * (no paused object, or an on that is not true or false) reads unknown and paused as well: never 'off' when the answer
 * cannot tell. null while there is no answer (no mode object at all).
 * @param {unknown} mode  the overview answer's mode { active, since, by, paused: { on, since, by, unknown?, reason? } }
 * @returns {PauseView | null}
 */
export function pauseOf(mode) {
  if (!isObj(mode)) return null;
  const m = /** @type {Record<string, unknown>} */ (mode);
  const p = isObj(m.paused) ? /** @type {Record<string, unknown>} */ (m.paused) : null;
  if (!p || p.unknown === true || typeof p.on !== 'boolean') return { state: 'unknown', paused: true, unknown: true, tone: 'bad', text: PAUSE_WORDS.unknown };
  if (p.on) return { state: 'on', paused: true, unknown: false, tone: 'bad', text: PAUSE_WORDS.on };
  return { state: 'off', paused: false, unknown: false, tone: null, text: '' };
}
