// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The weekly reserve rule: one copy for the server (tools/lib/weekly-reserve.mjs, its API route and the CLI) and the
// dashboard (through the @lib alias). The owner may keep a share of the sign-in's all-models week for their own use:
// near the weekly reset Partwise starts nothing new while too little of the week is left. Plain ES module: no import,
// no Node or browser global and no clock. Every time is an epoch ms number the caller passes, and every clock text
// (the 'until Sat 07:30' of a line) comes formatted from the caller, so this file holds no zone.
//
// The setting (runtime/hq-config.json seats.<id>.reserve):
//   { enabled: true | false,
//     floors: [{ daysBeforeReset: 1 to 7, keepLeftPct: 0 to 90 }, ...]   at most 7 rows, each day once, whole numbers
//     startMarginPct: 0 to 20 (default 3),  staleMinutes: 5 to 1440 whole (default 60) }
// The rule:
//   daysLeft = ceil((reset - now) / 24 h), so the last 24 hours before the reset are day 1.
//   The floor today is the keepLeftPct of the row with the smallest daysBeforeReset that is still >= daysLeft; with
//   daysLeft beyond every row (or no reset time known), the largest row's floor. No rows: no floor, nothing held.
//   A reserve that is on takes no new part unless (100 - usedPct) - floor >= startMarginPct. A reading that is
//   missing, bad, older than staleMinutes or from before the reset counts as stale: the reserve holds until a fresh one.
//
//   RESERVE_LIMITS               the setting's limits and defaults: daysMin 1, daysMax 7, keepMin 0, keepMax 90,
//                                marginMin 0, marginMax 20, marginDefault 3, staleMin 5, staleMax 1440,
//                                staleDefault 60, maxRows 7
//   checkReserve(raw)            { settings } (floors sorted by daysBeforeReset, defaults filled, unknown keys
//                                dropped) or { error } in words that name the bad field ('reserve.floors row 2:
//                                keepLeftPct must be a whole number from 0 to 90')
//   reserveSettings(raw)         the settings, or null for a missing or bad setting. Never throws
//   daysLeft(resetMs, nowMs)     ceil((resetMs - nowMs) / 24 h); NaN when either is not a number
//   floorFor(floors, days)       the floor for that many days left, or null with no rows
//   nextFloorChange(floors, resetMs, nowMs)   { atMs, floorPct }: when today's floor next changes before the reset and
//                                to what, or null (no rows, no reset, or the floor holds to the reset)
//   gateOpen({ usedPct, floorPct, marginPct })   true when a new part may start: no floor today, or the share left
//                                above the floor is at least the margin (default 3). A used share that is not a number
//                                never opens a floor
//   reserveState({ settings, reading, nowMs })   the rule applied: { on, rows, stale, daysLeft, floorPct, next,
//                                usedPct, leftPct, resetMs, readingMs, held, untilMs }. reading is { usedPct, resetMs
//                                (null when unknown), readingMs } or null; held is true only for a reserve that is on,
//                                has rows and is stale or under its floor plus the margin; untilMs is when the floor
//                                next changes, else the reset
//   threeBoxes(floors)           { d3, d2, d1 } when the floors are exactly the rows for 3, 2 and 1 days, else null
//   floorsFromBoxes({ d3, d2, d1 })   those three rows, sorted (a box holding digits becomes a number; anything else
//                                stays as it is, so checkReserve names the row)
//   SHRINK_NOTE, shrinkNote(floors)   'floors should shrink toward the reset' when a row nearer the reset keeps more
//                                than a row further from it, else ''
//   pctWords(v)                  a percent for a line: one decimal at most ('5.5', '6')
//   LINE_HEAD, WAIT_WORDS, holdLine({ leftPct, floorPct, marginPct, until }), staleLine(why), isReserveLine(text)
//                                the plain line a held start waits with: 'holds its weekly reserve: 6% left, keeps 20%
//                                until Sat 07:30' ('plus a 3% start margin' when the share left is at or above the
//                                floor), 'holds its weekly reserve: waiting for a fresh usage reading', or 'holds its
//                                weekly reserve: no fresh usage reading (why)'. No line names a run slot, so a start it
//                                holds never takes a slot from another part
//   chipWords(state)             the short status of a row: 'out this week' (a fresh reading at 100% used), 'held,
//                                keeps 20%', 'held, waiting for a reading', 'open, keeps 5%', 'open' or 'reserve off'.
//                                state is { on, held, stale, floorPct, usedPct }, as reserveState or the API row gives

const MIN_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MIN_MS;

export const RESERVE_LIMITS = Object.freeze({
  daysMin: 1, daysMax: 7,
  keepMin: 0, keepMax: 90,
  marginMin: 0, marginMax: 20, marginDefault: 3,
  staleMin: 5, staleMax: 1440, staleDefault: 60,
  maxRows: 7,
});
const L = RESERVE_LIMITS;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const wholeIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const goodRow = (r) => isObj(r) && wholeIn(r.daysBeforeReset, L.daysMin, L.daysMax) && wholeIn(r.keepLeftPct, L.keepMin, L.keepMax);
// the good rows of a floors list, sorted by days before the reset (a bad row is left out, never guessed)
const rowsOf = (floors) => (Array.isArray(floors) ? floors : []).filter(goodRow)
  .map((r) => ({ daysBeforeReset: r.daysBeforeReset, keepLeftPct: r.keepLeftPct }))
  .sort((a, b) => a.daysBeforeReset - b.daysBeforeReset);

// ---------- the setting ----------
export function checkReserve(raw) {
  if (!isObj(raw)) return { error: 'reserve must be an object with enabled, floors, startMarginPct and staleMinutes' };
  if (typeof raw.enabled !== 'boolean') return { error: 'reserve.enabled must be true or false' };
  if (!Array.isArray(raw.floors)) return { error: 'reserve.floors must be a list of rows, each with daysBeforeReset and keepLeftPct' };
  if (raw.floors.length > L.maxRows) return { error: `reserve.floors has ${raw.floors.length} rows; at most ${L.maxRows}` };
  const floors = [], seen = new Set();
  for (let i = 0; i < raw.floors.length; i++) {
    const r = raw.floors[i], at = `reserve.floors row ${i + 1}`;
    if (!isObj(r)) return { error: `${at}: must have daysBeforeReset and keepLeftPct` };
    if (!wholeIn(r.daysBeforeReset, L.daysMin, L.daysMax)) return { error: `${at}: daysBeforeReset must be a whole number from ${L.daysMin} to ${L.daysMax}` };
    if (!wholeIn(r.keepLeftPct, L.keepMin, L.keepMax)) return { error: `${at}: keepLeftPct must be a whole number from ${L.keepMin} to ${L.keepMax}` };
    if (seen.has(r.daysBeforeReset)) return { error: `${at}: daysBeforeReset ${r.daysBeforeReset} is already in another row` };
    seen.add(r.daysBeforeReset);
    floors.push({ daysBeforeReset: r.daysBeforeReset, keepLeftPct: r.keepLeftPct });
  }
  const m = raw.startMarginPct === undefined || raw.startMarginPct === null ? L.marginDefault : raw.startMarginPct;
  if (!isNum(m) || m < L.marginMin || m > L.marginMax) return { error: `reserve.startMarginPct must be a number from ${L.marginMin} to ${L.marginMax}` };
  const s = raw.staleMinutes === undefined || raw.staleMinutes === null ? L.staleDefault : raw.staleMinutes;
  if (!wholeIn(s, L.staleMin, L.staleMax)) return { error: `reserve.staleMinutes must be a whole number from ${L.staleMin} to ${L.staleMax}` };
  floors.sort((a, b) => a.daysBeforeReset - b.daysBeforeReset);
  return { settings: { enabled: raw.enabled, floors, startMarginPct: m, staleMinutes: s } };
}
export function reserveSettings(raw) {
  try { return checkReserve(raw).settings || null; } catch { return null; }
}

// ---------- the rule ----------
export function daysLeft(resetMs, nowMs) {
  return isNum(resetMs) && isNum(nowMs) ? Math.ceil((resetMs - nowMs) / DAY_MS) : NaN;
}
export function floorFor(floors, days) {
  const rows = rowsOf(floors);
  if (!rows.length) return null;
  const d = isNum(days) ? days : Infinity;   // no day count known: beyond every row
  return (rows.find((r) => r.daysBeforeReset >= d) || rows[rows.length - 1]).keepLeftPct;
}
export function nextFloorChange(floors, resetMs, nowMs) {
  if (!isNum(resetMs) || !isNum(nowMs) || resetMs <= nowMs) return null;
  const d = daysLeft(resetMs, nowMs), now = floorFor(floors, d);
  if (now === null) return null;
  for (let k = d - 1; k >= 1; k--) {
    const f = floorFor(floors, k);
    if (f !== now) return { atMs: resetMs - k * DAY_MS, floorPct: f };
  }
  return null;
}
export function gateOpen({ usedPct, floorPct, marginPct } = {}) {
  if (!isNum(floorPct)) return true;
  if (!isNum(usedPct)) return false;
  const margin = isNum(marginPct) ? marginPct : L.marginDefault;
  return Math.round(((100 - usedPct) - floorPct) * 1000) / 1000 >= margin;   // rounded, so 100 - 77 - 20 is 3, not 2.99...
}

export function reserveState({ settings = null, reading = null, nowMs = NaN } = {}) {
  const s = reserveSettings(settings);
  const on = !!s && s.enabled === true;
  const rows = s ? s.floors : [];
  const r = isObj(reading) && isNum(reading.usedPct) && isNum(reading.readingMs) ? reading : null;
  const resetMs = r && isNum(r.resetMs) ? r.resetMs : null;
  const passed = resetMs !== null && isNum(nowMs) && resetMs <= nowMs;
  const old = !r || !isNum(nowMs) || nowMs - r.readingMs > (s ? s.staleMinutes : L.staleDefault) * MIN_MS;
  const stale = !r || passed || old;
  const dl = r && resetMs !== null && !passed ? daysLeft(resetMs, nowMs) : null;
  const floorPct = rows.length && r && !passed ? floorFor(rows, dl === null ? Infinity : dl) : null;
  const next = dl !== null ? nextFloorChange(rows, resetMs, nowMs) : null;
  const usedPct = r ? r.usedPct : null;
  const leftPct = r ? Math.max(0, Math.round((100 - r.usedPct) * 10) / 10) : null;
  const held = on && rows.length > 0 && (stale || !gateOpen({ usedPct, floorPct, marginPct: s.startMarginPct }));
  return {
    on, rows, stale, daysLeft: dl, floorPct, next, usedPct, leftPct,
    resetMs: passed ? null : resetMs, readingMs: r ? r.readingMs : null,
    held, untilMs: held && !stale ? (next ? next.atMs : resetMs) : null,
  };
}

// ---------- the three boxes and the shrink note ----------
export function threeBoxes(floors) {
  const rows = rowsOf(floors);
  if (!Array.isArray(floors) || floors.length !== 3 || rows.length !== 3) return null;
  if (rows[0].daysBeforeReset !== 1 || rows[1].daysBeforeReset !== 2 || rows[2].daysBeforeReset !== 3) return null;
  return { d3: rows[2].keepLeftPct, d2: rows[1].keepLeftPct, d1: rows[0].keepLeftPct };
}
const boxValue = (v) => (typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : v);
export function floorsFromBoxes({ d3, d2, d1 } = {}) {
  return [
    { daysBeforeReset: 1, keepLeftPct: boxValue(d1) },
    { daysBeforeReset: 2, keepLeftPct: boxValue(d2) },
    { daysBeforeReset: 3, keepLeftPct: boxValue(d3) },
  ];
}
export const SHRINK_NOTE = 'floors should shrink toward the reset';
export function shrinkNote(floors) {
  const rows = rowsOf(floors);
  for (let i = 1; i < rows.length; i++) if (rows[i - 1].keepLeftPct > rows[i].keepLeftPct) return SHRINK_NOTE;
  return '';
}

// ---------- the words ----------
export function pctWords(v) {
  if (!isNum(v)) return '';
  const r = Math.round(v * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
}
export const LINE_HEAD = 'holds its weekly reserve';
export const WAIT_WORDS = 'waiting for a fresh usage reading';
export function holdLine({ leftPct, floorPct, marginPct, until = '' } = {}) {
  const left = isNum(leftPct) ? Math.max(0, leftPct) : 0;
  const margin = isNum(marginPct) ? marginPct : L.marginDefault;
  const plus = isNum(floorPct) && left >= floorPct && margin > 0 ? ` plus a ${pctWords(margin)}% start margin` : '';
  const when = typeof until === 'string' && until.trim() ? ` until ${until.trim()}` : '';
  return `${LINE_HEAD}: ${pctWords(left)}% left, keeps ${pctWords(floorPct)}%${plus}${when}`;
}
export function staleLine(why = '') {
  const w = String(why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return w ? `${LINE_HEAD}: no fresh usage reading (${w})` : `${LINE_HEAD}: ${WAIT_WORDS}`;
}
const LINE_RE = /\bholds its weekly reserve:/i;
export const isReserveLine = (text) => typeof text === 'string' && LINE_RE.test(text);

export function chipWords(state) {
  const st = isObj(state) ? state : {};
  if (st.stale !== true && isNum(st.usedPct) && st.usedPct >= 100) return 'out this week';
  if (st.on !== true) return 'reserve off';
  if (st.held === true) return st.stale === true || !isNum(st.floorPct) ? 'held, waiting for a reading' : `held, keeps ${pctWords(st.floorPct)}%`;
  return isNum(st.floorPct) ? `open, keeps ${pctWords(st.floorPct)}%` : 'open';
}
