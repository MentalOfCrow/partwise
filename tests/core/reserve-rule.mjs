#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/reserve-rule.mjs: the weekly reserve rule, dashboard/lib/reserve-rule.js, the one copy the server, the CLI
// and the dashboard share.
//
// It loads that module only (plain ESM with no import of its own): no state folder, no file read or written, no process
// started. Times come from this process's own local wall time (new Date(y, m, d, h, mi)) and then move in whole
// 24-hour steps only, so no zone is named or fixed here. The reset is Monday 18 January 2027 at 07:30 local time.
//   A. the worked check: floors 3:20, 2:5, 1:0 and that reset give floor 20 on Thursday and earlier, 20 from Friday
//      07:30 up to Saturday 07:30, 5 from Saturday 07:30 up to Sunday 07:30 and 0 from Sunday 07:30 up to the reset:
//      every hour from Thursday 07:30 to the reset and one second either side of each boundary (floor, days left and
//      the next floor change), then the hold line's 'until' in each stretch
//   B. daysLeft, floorFor beyond every row and with no rows, nextFloorChange's nulls
//   C. checkReserve: a good setting, its defaults and sorting, and every bad field with its own words; reserveSettings
//      gives null for each and never throws
//   D. gateOpen at the margin; reserveState for off, no rows, missing, old, past-reset and fresh readings
//   E. the three boxes, the shrink note, the line words and the chip words
//   F. the module stays plain: the export list, no import, no Node or browser global, no clock, ASCII only
//
// Run: node tests/core/reserve-rule.mjs
// Prints PASS or FAIL per check, then "reserve-rule: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULE_FILE = path.join(ROOT, 'dashboard', 'lib', 'reserve-rule.js');
const R = await import(pathToFileURL(RULE_FILE).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const same = (a, b) => json(a) === json(b);

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
const dayClock = (ms) => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const FLOORS = [{ daysBeforeReset: 3, keepLeftPct: 20 }, { daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 1, keepLeftPct: 0 }];
const SETTINGS = { enabled: true, floors: FLOORS, startMarginPct: 3, staleMinutes: 60 };
const RESET = new Date(2027, 0, 18, 7, 30).getTime();   // a Monday, 07:30 local
const FRI = RESET - 3 * DAY, SAT = RESET - 2 * DAY, SUN = RESET - 1 * DAY, THU = RESET - 4 * DAY;
// the brief's stretches, written as plain intervals (not through the ceil rule they check)
const expectFloor = (t) => (t < SAT ? 20 : t < SUN ? 5 : t < RESET ? 0 : null);
const expectNext = (t) => (t < SAT ? { atMs: SAT, floorPct: 5 } : t < SUN ? { atMs: SUN, floorPct: 0 } : null);
const fresh = (now, usedPct, extra = {}) => ({ usedPct, resetMs: RESET, readingMs: now - 5 * MIN, ...extra });

await section('A. the worked check: floors 3:20, 2:5, 1:0, a reset on a Monday 07:30', () => {
  check('the reset is a Monday at 07:30 local time', dayClock(RESET) === 'Mon 07:30', dayClock(RESET));
  // the weekday names of the 24-hour steps hold when no clock change falls in this week in this zone
  if (new Date(THU).getHours() === 7 && new Date(THU).getMinutes() === 30) {
    check('24-hour steps back from the reset land on Sun, Sat, Fri and Thu 07:30', [SUN, SAT, FRI, THU].map(dayClock).join(',') === 'Sun 07:30,Sat 07:30,Fri 07:30,Thu 07:30', [SUN, SAT, FRI, THU].map(dayClock).join(','));
  } else console.log('note  a clock change falls in this week in this zone: the weekday names are not checked');

  for (const t of [RESET - 10 * DAY, RESET - 7 * DAY, RESET - 5 * DAY, THU - SEC]) {
    check(`${Math.round((RESET - t) / HOUR)} h before the reset (Thursday or earlier): floor 20`, R.floorFor(FLOORS, R.daysLeft(RESET, t)) === 20);
  }
  // every hour from Thursday 07:30 to the reset
  for (let k = 0; k < 96; k++) {
    const t = THU + k * HOUR, exp = expectFloor(t);
    const got = R.floorFor(FLOORS, R.daysLeft(RESET, t));
    const st = R.reserveState({ settings: SETTINGS, reading: fresh(t, 10), nowMs: t });
    const nx = R.nextFloorChange(FLOORS, RESET, t);
    check(`${dayClock(t)}, ${96 - k} h before the reset: floor ${exp}, next change ${nx ? `${dayClock(nx.atMs)} to ${nx.floorPct}` : 'none'}`,
      got === exp && st.floorPct === exp && same(nx, expectNext(t)) && st.daysLeft === Math.ceil((96 - k) / 24),
      `floor ${got}, state ${st.floorPct}, next ${json(nx)}, days ${st.daysLeft}`);
  }
  // one second either side of each boundary
  const edges = [
    ['Friday 07:30', FRI, { before: [20, 4], at: [20, 3], after: [20, 3] }],
    ['Saturday 07:30', SAT, { before: [20, 3], at: [5, 2], after: [5, 2] }],
    ['Sunday 07:30', SUN, { before: [5, 2], at: [0, 1], after: [0, 1] }],
  ];
  for (const [label, b, e] of edges) {
    for (const [side, t] of [['before', b - SEC], ['at', b], ['after', b + SEC]]) {
      const [floor, days] = e[side];
      const d = R.daysLeft(RESET, t);
      check(`${label}, ${side === 'at' ? 'exactly at it' : `one second ${side}`}: ${days} day${days === 1 ? '' : 's'} left, floor ${floor}`,d === days && R.floorFor(FLOORS, d) === floor && same(R.nextFloorChange(FLOORS, RESET, t), expectNext(t)), `days ${d}, floor ${R.floorFor(FLOORS, d)}`);
    }
  }
  check('one second before the reset: day 1, floor 0, no next change', R.daysLeft(RESET, RESET - SEC) === 1 && R.floorFor(FLOORS, 1) === 0 && R.nextFloorChange(FLOORS, RESET, RESET - SEC) === null);
  const at = R.reserveState({ settings: SETTINGS, reading: fresh(RESET, 10), nowMs: RESET });
  check('at the reset: the reading is from before it, so stale, held and no floor until a fresh one', at.stale && at.held && at.floorPct === null && at.resetMs === null, json(at));

  // the hold line's 'until' in each stretch: the next floor change, else the reset
  const lineAt = (t, used) => { const st = R.reserveState({ settings: SETTINGS, reading: fresh(t, used), nowMs: t }); return st.held ? R.holdLine({ leftPct: st.leftPct, floorPct: st.floorPct, marginPct: 3, until: dayClock(st.untilMs) }) : ''; };
  check('Thursday 12:00 at 94% used: the brief\'s line, keeps 20% until Sat 07:30', lineAt(THU + 4.5 * HOUR, 94) === 'holds its weekly reserve: 6% left, keeps 20% until Sat 07:30', lineAt(THU + 4.5 * HOUR, 94));
  check('Friday 09:30 at 78% used: 22% left is under 20% plus the margin, held until Sat 07:30', lineAt(FRI + 2 * HOUR, 78) === 'holds its weekly reserve: 22% left, keeps 20% plus a 3% start margin until Sat 07:30', lineAt(FRI + 2 * HOUR, 78));
  check('Friday 09:30 at 77% used: 23% left is 20% plus the margin, open', lineAt(FRI + 2 * HOUR, 77) === '');
  check('Saturday 20:00 at 93% used: keeps 5% until Sun 07:30', lineAt(SAT + 12.5 * HOUR, 93) === 'holds its weekly reserve: 7% left, keeps 5% plus a 3% start margin until Sun 07:30', lineAt(SAT + 12.5 * HOUR, 93));
  check('Saturday 20:00 at 92% used: 8% left is 5% plus the margin, open', lineAt(SAT + 12.5 * HOUR, 92) === '');
  check('Sunday 10:00 at 98% used: keeps 0% until the reset, Mon 07:30', lineAt(SUN + 2.5 * HOUR, 98) === 'holds its weekly reserve: 2% left, keeps 0% plus a 3% start margin until Mon 07:30', lineAt(SUN + 2.5 * HOUR, 98));
  check('Sunday 10:00 at 97% used: open on the last day', lineAt(SUN + 2.5 * HOUR, 97) === '');
});

await section('B. days left, floors beyond every row, next change nulls', () => {
  check('daysLeft: exactly 24 h is day 1, a millisecond more is day 2', R.daysLeft(RESET, RESET - DAY) === 1 && R.daysLeft(RESET, RESET - DAY - 1) === 2);
  check('daysLeft: past the reset is 0 or less', R.daysLeft(RESET, RESET) === 0 && R.daysLeft(RESET, RESET + DAY + 1) < 0);
  check('daysLeft: a value that is not a number gives NaN', Number.isNaN(R.daysLeft(null, RESET)) && Number.isNaN(R.daysLeft(RESET, undefined)) && Number.isNaN(R.daysLeft('x', 1)));
  check('floorFor: beyond every row is the largest row\'s floor', R.floorFor(FLOORS, 9) === 20 && R.floorFor([{ daysBeforeReset: 2, keepLeftPct: 7 }, { daysBeforeReset: 5, keepLeftPct: 30 }], 6) === 30);
  check('floorFor: no day count known is beyond every row', R.floorFor(FLOORS, NaN) === 20 && R.floorFor(FLOORS, Infinity) === 20);
  check('floorFor: a gap between rows takes the next row up', R.floorFor([{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 4, keepLeftPct: 25 }], 2) === 25);
  check('floorFor: no rows, no floor', R.floorFor([], 2) === null && R.floorFor(null, 2) === null && R.floorFor('x', 2) === null);
  check('floorFor: a bad row is left out, never guessed', R.floorFor([{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 2, keepLeftPct: 'x' }], 2) === 0);
  check('nextFloorChange: equal floors are skipped (3:20, 2:20, 1:0 from Thursday changes on Sunday)', same(R.nextFloorChange([{ daysBeforeReset: 3, keepLeftPct: 20 }, { daysBeforeReset: 2, keepLeftPct: 20 }, { daysBeforeReset: 1, keepLeftPct: 0 }], RESET, THU + HOUR), { atMs: SUN, floorPct: 0 }));
  check('nextFloorChange: null with no rows, no reset, or past the reset', R.nextFloorChange([], RESET, THU) === null && R.nextFloorChange(FLOORS, null, THU) === null && R.nextFloorChange(FLOORS, RESET, RESET) === null);
  check('nextFloorChange: one row only never changes before the reset', R.nextFloorChange([{ daysBeforeReset: 2, keepLeftPct: 10 }], RESET, THU) === null);
});

await section('C. the setting: checkReserve and reserveSettings', () => {
  const good = R.checkReserve({ enabled: true, floors: [{ daysBeforeReset: 3, keepLeftPct: 20, note: 'x' }, { daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 2, keepLeftPct: 5 }], other: 1 });
  check('a good setting: floors sorted, defaults 3 and 60, unknown keys dropped', same(good, { settings: { enabled: true, floors: [{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 3, keepLeftPct: 20 }], startMarginPct: 3, staleMinutes: 60 } }), json(good));
  check('enabled false with no rows is a good setting', same(R.checkReserve({ enabled: false, floors: [] }), { settings: { enabled: false, floors: [], startMarginPct: 3, staleMinutes: 60 } }));
  check('null margin and stale take the defaults', same(R.checkReserve({ enabled: true, floors: [], startMarginPct: null, staleMinutes: null }).settings, { enabled: true, floors: [], startMarginPct: 3, staleMinutes: 60 }));
  check('the edges are allowed: margin 0, 20 and 2.5; stale 5 and 1440; days 1 and 7; keep 0 and 90; seven rows', [
    R.checkReserve({ enabled: true, floors: [], startMarginPct: 0 }), R.checkReserve({ enabled: true, floors: [], startMarginPct: 20 }), R.checkReserve({ enabled: true, floors: [], startMarginPct: 2.5 }),
    R.checkReserve({ enabled: true, floors: [], staleMinutes: 5 }), R.checkReserve({ enabled: true, floors: [], staleMinutes: 1440 }),
    R.checkReserve({ enabled: true, floors: [{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 7, keepLeftPct: 90 }] }),
    R.checkReserve({ enabled: true, floors: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ daysBeforeReset: d, keepLeftPct: d })) }),
  ].every((r) => r.settings && !r.error));
  check('RESERVE_LIMITS carries the limits and defaults', same(R.RESERVE_LIMITS, { daysMin: 1, daysMax: 7, keepMin: 0, keepMax: 90, marginMin: 0, marginMax: 20, marginDefault: 3, staleMin: 5, staleMax: 1440, staleDefault: 60, maxRows: 7 }) && Object.isFrozen(R.RESERVE_LIMITS));

  const row = (d, k) => ({ daysBeforeReset: d, keepLeftPct: k });
  const OBJ = 'reserve must be an object with enabled, floors, startMarginPct and staleMinutes';
  const EN = 'reserve.enabled must be true or false';
  const FL = 'reserve.floors must be a list of rows, each with daysBeforeReset and keepLeftPct';
  const days1 = 'reserve.floors row 1: daysBeforeReset must be a whole number from 1 to 7';
  const keep1 = 'reserve.floors row 1: keepLeftPct must be a whole number from 0 to 90';
  const MARGIN = 'reserve.startMarginPct must be a number from 0 to 20';
  const STALE = 'reserve.staleMinutes must be a whole number from 5 to 1440';
  const bad = [
    ['null', null, OBJ], ['a list', [], OBJ], ['a string', 'on', OBJ], ['a number', 3, OBJ],
    ['no enabled', { floors: [] }, EN], ['enabled "yes"', { enabled: 'yes', floors: [] }, EN], ['enabled 1', { enabled: 1, floors: [] }, EN],
    ['no floors', { enabled: true }, FL], ['floors an object', { enabled: true, floors: {} }, FL], ['floors a string', { enabled: true, floors: '3:20' }, FL],
    ['eight rows', { enabled: true, floors: [1, 2, 3, 4, 5, 6, 7, 7].map((d) => row(d, 1)) }, 'reserve.floors has 8 rows; at most 7'],
    ['a row that is a number', { enabled: true, floors: [5] }, 'reserve.floors row 1: must have daysBeforeReset and keepLeftPct'],
    ['a row that is null', { enabled: true, floors: [row(3, 20), null] }, 'reserve.floors row 2: must have daysBeforeReset and keepLeftPct'],
    ['days 0', { enabled: true, floors: [row(0, 5)] }, days1], ['days 8', { enabled: true, floors: [row(8, 5)] }, days1],
    ['days 2.5', { enabled: true, floors: [row(2.5, 5)] }, days1], ['days "3"', { enabled: true, floors: [row('3', 5)] }, days1],
    ['days missing', { enabled: true, floors: [{ keepLeftPct: 5 }] }, days1],
    ['keep -1', { enabled: true, floors: [row(3, -1)] }, keep1], ['keep 91', { enabled: true, floors: [row(3, 91)] }, keep1],
    ['keep 20.5', { enabled: true, floors: [row(3, 20.5)] }, keep1], ['keep "20"', { enabled: true, floors: [row(3, '20')] }, keep1],
    ['keep missing', { enabled: true, floors: [{ daysBeforeReset: 3 }] }, keep1],
    ['a bad second row names row 2', { enabled: true, floors: [row(3, 20), row(2, 95)] }, 'reserve.floors row 2: keepLeftPct must be a whole number from 0 to 90'],
    ['the same day twice', { enabled: true, floors: [row(3, 20), row(3, 5)] }, 'reserve.floors row 2: daysBeforeReset 3 is already in another row'],
    ['margin -1', { enabled: true, floors: [], startMarginPct: -1 }, MARGIN], ['margin 21', { enabled: true, floors: [], startMarginPct: 21 }, MARGIN],
    ['margin "3"', { enabled: true, floors: [], startMarginPct: '3' }, MARGIN], ['margin NaN', { enabled: true, floors: [], startMarginPct: NaN }, MARGIN],
    ['stale 4', { enabled: true, floors: [], staleMinutes: 4 }, STALE], ['stale 1441', { enabled: true, floors: [], staleMinutes: 1441 }, STALE],
    ['stale 60.5', { enabled: true, floors: [], staleMinutes: 60.5 }, STALE], ['stale "60"', { enabled: true, floors: [], staleMinutes: '60' }, STALE],
  ];
  for (const [name, raw, words] of bad) {
    const r = R.checkReserve(raw);
    check(`refused, ${name}: "${words}"; reserveSettings gives null`, r.error === words && !('settings' in r) && R.reserveSettings(raw) === null, json(r));
  }
  const trap = { get enabled() { throw new Error('a getter that throws'); }, floors: [] };
  let threw = false, got;
  try { got = R.reserveSettings(trap); } catch { threw = true; }
  check('reserveSettings never throws (a getter that throws reads as no setting)', !threw && got === null);
});

await section('D. the gate and the state', () => {
  check('gateOpen: 77% used, floor 20, margin 3 is open (23 - 20 = 3)', R.gateOpen({ usedPct: 77, floorPct: 20, marginPct: 3 }) === true);
  check('gateOpen: 77.1% used is held', R.gateOpen({ usedPct: 77.1, floorPct: 20, marginPct: 3 }) === false);
  check('gateOpen: 76.9% used is open', R.gateOpen({ usedPct: 76.9, floorPct: 20, marginPct: 3 }) === true);
  check('gateOpen: no margin given takes 3', R.gateOpen({ usedPct: 77, floorPct: 20 }) === true && R.gateOpen({ usedPct: 77.5, floorPct: 20 }) === false);
  check('gateOpen: margin 0 opens at the floor itself', R.gateOpen({ usedPct: 80, floorPct: 20, marginPct: 0 }) === true && R.gateOpen({ usedPct: 80.1, floorPct: 20, marginPct: 0 }) === false);
  check('gateOpen: floor 0 on the last day still wants the margin', R.gateOpen({ usedPct: 97, floorPct: 0, marginPct: 3 }) === true && R.gateOpen({ usedPct: 97.5, floorPct: 0, marginPct: 3 }) === false);
  check('gateOpen: no floor today is open, even at 100% used', R.gateOpen({ usedPct: 100, floorPct: null, marginPct: 3 }) === true);
  check('gateOpen: a used share that is not a number never opens a floor', [undefined, null, NaN, '50'].every((u) => R.gateOpen({ usedPct: u, floorPct: 20, marginPct: 3 }) === false));

  const now = FRI + 2 * HOUR;
  const off = R.reserveState({ settings: { ...SETTINGS, enabled: false }, reading: null, nowMs: now });
  check('off: never held, even with no reading', off.on === false && off.held === false && off.stale === true, json(off));
  const noSet = R.reserveState({ settings: null, reading: fresh(now, 99), nowMs: now });
  check('no setting (missing or bad): off, never held', noSet.on === false && noSet.held === false);
  const noRows = R.reserveState({ settings: { enabled: true, floors: [] }, reading: null, nowMs: now });
  check('on with no rows: no floor, never held', noRows.on === true && noRows.held === false && noRows.floorPct === null);
  const missing = R.reserveState({ settings: SETTINGS, reading: null, nowMs: now });
  check('on, no reading: stale and held, no floor, no until', missing.stale && missing.held && missing.floorPct === null && missing.untilMs === null && missing.usedPct === null && missing.leftPct === null, json(missing));
  const badReading = R.reserveState({ settings: SETTINGS, reading: { usedPct: 'x', resetMs: RESET, readingMs: now }, nowMs: now });
  check('on, a reading whose share is not a number: stale and held', badReading.stale && badReading.held);
  const edge = R.reserveState({ settings: SETTINGS, reading: fresh(now, 10, { readingMs: now - 60 * MIN }), nowMs: now });
  const old = R.reserveState({ settings: SETTINGS, reading: fresh(now, 10, { readingMs: now - 60 * MIN - 1 }), nowMs: now });
  check('a reading exactly staleMinutes old is fresh; a millisecond older is stale and held', !edge.stale && !edge.held && old.stale && old.held, `${json(edge)} ${json(old)}`);
  check('an old reading still knows today\'s floor from its reset time', old.floorPct === 20 && old.untilMs === null);
  const short = R.reserveState({ settings: { ...SETTINGS, staleMinutes: 5 }, reading: fresh(now, 10, { readingMs: now - 6 * MIN }), nowMs: now });
  check('staleMinutes 5: a 6-minute-old reading is stale', short.stale && short.held);
  const past = R.reserveState({ settings: SETTINGS, reading: fresh(now, 10, { resetMs: now - MIN }), nowMs: now });
  check('a reading whose reset has passed: stale and held, no floor, no reset shown', past.stale && past.held && past.floorPct === null && past.resetMs === null && past.daysLeft === null, json(past));
  const open = R.reserveState({ settings: SETTINGS, reading: fresh(now, 50), nowMs: now });
  check('fresh, 50% used on Friday: open, floor 20, 50% left, next change Sat 07:30 to 5%', !open.held && !open.stale && open.floorPct === 20 && open.leftPct === 50 && same(open.next, { atMs: SAT, floorPct: 5 }) && open.untilMs === null && open.resetMs === RESET, json(open));
  const heldNow = R.reserveState({ settings: SETTINGS, reading: fresh(now, 94.25), nowMs: now });
  check('fresh, 94.25% used on Friday: held until Sat 07:30, 5.8% left', heldNow.held && heldNow.untilMs === SAT && heldNow.leftPct === 5.8, json(heldNow));
  const noReset = R.reserveState({ settings: SETTINGS, reading: { usedPct: 78, resetMs: null, readingMs: now }, nowMs: now });
  check('fresh with no reset time: beyond every row (floor 20), held, no until', noReset.held && noReset.floorPct === 20 && noReset.daysLeft === null && noReset.untilMs === null && noReset.next === null, json(noReset));
  const over = R.reserveState({ settings: SETTINGS, reading: fresh(now, 104), nowMs: now });
  check('over 100% used: 0% left, held', over.held && over.leftPct === 0);
});

await section('E. boxes, the shrink note, line and chip words', () => {
  check('threeBoxes: the rows for 3, 2 and 1 days, in any order', same(R.threeBoxes(FLOORS), { d3: 20, d2: 5, d1: 0 }) && same(R.threeBoxes([FLOORS[2], FLOORS[0], FLOORS[1]]), { d3: 20, d2: 5, d1: 0 }));
  check('threeBoxes: null for anything else', [[], null, 'x', FLOORS.slice(0, 2), [...FLOORS, { daysBeforeReset: 4, keepLeftPct: 30 }], [{ daysBeforeReset: 4, keepLeftPct: 20 }, FLOORS[1], FLOORS[2]], [FLOORS[0], FLOORS[1], { daysBeforeReset: 1, keepLeftPct: 'x' }]].every((f) => R.threeBoxes(f) === null));
  const fb = R.floorsFromBoxes({ d3: '20', d2: ' 5 ', d1: 0 });
  check('floorsFromBoxes: three sorted rows, digits become numbers', same(fb, [{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 3, keepLeftPct: 20 }]), json(fb));
  check('floorsFromBoxes and threeBoxes round trip', same(R.threeBoxes(R.floorsFromBoxes({ d3: 20, d2: 5, d1: 0 })), { d3: 20, d2: 5, d1: 0 }));
  check('floorsFromBoxes: a box that is not digits stays, so checkReserve names its row', R.checkReserve({ enabled: true, floors: R.floorsFromBoxes({ d3: '20', d2: 'x', d1: '0' }) }).error === 'reserve.floors row 2: keepLeftPct must be a whole number from 0 to 90' && R.checkReserve({ enabled: true, floors: R.floorsFromBoxes({ d3: '', d2: '5', d1: '0' }) }).error === 'reserve.floors row 3: keepLeftPct must be a whole number from 0 to 90');
  check('shrinkNote: 3:20, 2:5, 1:0 shrink toward the reset', R.shrinkNote(FLOORS) === '');
  check('shrinkNote: equal neighbours are fine; no rows is fine', R.shrinkNote([{ daysBeforeReset: 3, keepLeftPct: 10 }, { daysBeforeReset: 2, keepLeftPct: 10 }]) === '' && R.shrinkNote([]) === '' && R.shrinkNote(null) === '');
  check('shrinkNote: a nearer row that keeps more gets the note', R.shrinkNote([{ daysBeforeReset: 3, keepLeftPct: 5 }, { daysBeforeReset: 2, keepLeftPct: 20 }, { daysBeforeReset: 1, keepLeftPct: 0 }]) === 'floors should shrink toward the reset' && R.shrinkNote([{ daysBeforeReset: 1, keepLeftPct: 10 }, { daysBeforeReset: 4, keepLeftPct: 5 }]) === R.SHRINK_NOTE);
  check('pctWords: one decimal at most', R.pctWords(5.5) === '5.5' && R.pctWords(6) === '6' && R.pctWords(5.04) === '5' && R.pctWords(5.06) === '5.1' && R.pctWords(null) === '');
  check('holdLine: under the floor, no margin words', R.holdLine({ leftPct: 6, floorPct: 20, marginPct: 3, until: 'Sat 07:30' }) === 'holds its weekly reserve: 6% left, keeps 20% until Sat 07:30');
  check('holdLine: at or above the floor, the margin is named', R.holdLine({ leftPct: 21.5, floorPct: 20, marginPct: 3, until: 'Sat 07:30' }) === 'holds its weekly reserve: 21.5% left, keeps 20% plus a 3% start margin until Sat 07:30');
  check('holdLine: no until text, no until', R.holdLine({ leftPct: 10, floorPct: 20, marginPct: 3 }) === 'holds its weekly reserve: 10% left, keeps 20%');
  check('staleLine: waiting for a fresh reading, or why there is none', R.staleLine() === 'holds its weekly reserve: waiting for a fresh usage reading' && R.staleLine('the usage read failed') === 'holds its weekly reserve: no fresh usage reading (the usage read failed)');
  const lines = [R.holdLine({ leftPct: 6, floorPct: 20, marginPct: 3, until: 'Sat 07:30' }), R.staleLine(), R.staleLine('x')];
  check('isReserveLine: every reserve line, nothing else', lines.every(R.isReserveLine) && !R.isReserveLine('waiting for a free run slot') && !R.isReserveLine(null));
  check('no reserve line says "slot" (a held start never takes a run slot from another part)', lines.every((l) => !/slot/i.test(l)));
  const chips = [
    [{ on: true, held: true, stale: false, floorPct: 20, usedPct: 90 }, 'held, keeps 20%'],
    [{ on: true, held: false, stale: false, floorPct: 5, usedPct: 50 }, 'open, keeps 5%'],
    [{ on: true, held: false, stale: false, floorPct: null, usedPct: 50 }, 'open'],
    [{ on: false, held: false, stale: false, floorPct: null, usedPct: 50 }, 'reserve off'],
    [{ on: true, held: true, stale: true, floorPct: null, usedPct: null }, 'held, waiting for a reading'],
    [{ on: true, held: true, stale: false, floorPct: 0, usedPct: 100 }, 'out this week'],
    [{ on: false, held: false, stale: false, floorPct: null, usedPct: 100 }, 'out this week'],
    [{ on: true, held: true, stale: true, floorPct: null, usedPct: 100 }, 'held, waiting for a reading'],
    [null, 'reserve off'],
  ];
  for (const [st, words] of chips) check(`chipWords ${json(st)}: "${words}"`, R.chipWords(st) === words, R.chipWords(st));
});

await section('F. the module stays plain', () => {
  const src = fs.readFileSync(RULE_FILE, 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, '')).join('\n');
  const names = Object.keys(R).sort();
  const want = ['LINE_HEAD', 'RESERVE_LIMITS', 'SHRINK_NOTE', 'WAIT_WORDS', 'checkReserve', 'chipWords', 'daysLeft', 'floorFor', 'floorsFromBoxes', 'gateOpen', 'holdLine', 'isReserveLine', 'nextFloorChange', 'pctWords', 'reserveSettings', 'reserveState', 'shrinkNote', 'staleLine', 'threeBoxes'];
  check('the export list is the one the server and the dashboard use', same(names, want), json(names));
  check('no import or require of any kind', !/^\s*import\b/m.test(code) && !/\bimport\s*\(/.test(code) && !/\brequire\s*\(/.test(code) && !/^\s*export\s+[^;]*\bfrom\b/m.test(code));
  check('no Node or browser global and no clock', !/\b(process|window|document|globalThis|self|navigator|localStorage|fetch|console|Buffer|setTimeout|setInterval|Date|performance|Intl)\b/.test(code), (code.match(/\b(process|window|document|globalThis|self|navigator|localStorage|fetch|console|Buffer|setTimeout|setInterval|Date|performance|Intl)\b/) || [])[0]);
  check('ASCII only (no dash look-alikes)', !/[^\x09\x0a\x0d\x20-\x7e]/.test(src));
});

console.log(`\nreserve-rule: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
