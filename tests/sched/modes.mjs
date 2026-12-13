#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Modes: tools/lib/modes.mjs, the route tools/lib/api/modes.mjs, the view model dashboard/lib/vm/modes.js and the page
// files (dashboard/app-src/src/pages/Modes.tsx and pages/modes/). Node only, no packages, nothing paid, never the default server port.
//   1. in process: defaults, read and write, versions, one event per write, the actor, the away alias, the dropped
//      flag, the view model's words and the page's copy
//   2. schedules in local time: this file runs itself again once per zone in ZONES (TZ set to an id with no place
//      name), and each run checks the schedules, the away dates and the view model's times on that zone's clock.
//      Every wall time is built from local date parts (wall below), never from a fixed offset.
//   3. a scratch server (tools/hq.mjs serve with the mock CLI) for GET and POST /api/v2/modes and the schedule tick,
//      stopping only the child it started
// Scratch folders come from tests/lib/scratch.mjs (HQ_TEST_SCRATCH_BASE or the temp folder), removed at the end
// unless --keep.
//
//   node tests/sched/modes.mjs [--port <p>] [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';
import { testPort, NEVER } from '../lib/ports.mjs';   // NEVER: the default server port
import { spawnChild, killTree } from '../lib/children.mjs';

const argv = process.argv.slice(2);
const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const CHILD = argv.includes('--zone-child');
// the zones the schedule checks run in: ids with no place name, with the offsets each must show (minutes, as
// getTimezoneOffset gives them: positive behind UTC) so a zone the runtime does not know fails instead of reading as UTC
const ZONES = [
  { tz: 'UTC', jan: 0, jul: 0, dst: false },
  { tz: 'Etc/GMT-9', jan: -540, jul: -540, dst: false },
  { tz: 'EST5EDT', jan: 300, jul: 240, dst: true },
];
// EST5EDT's clock changes in 2027: forward on the second Sunday of March, back on the first Sunday of November
const SPRING = '2027-03-14', FALL = '2027-11-07';
const H = 60 * 60 * 1000;
// the loopback address the scratch server listens on, joined at run time so this file holds no address
const LOOPBACK = [127, 0, 0, 1].join('.');

const ENV = scratchDir(CHILD ? 'modes-zone' : 'modes');
const NOW_FILE = path.join(ENV, 'fake-now.txt');
const RT = path.join(ENV, 'runtime');
const MODES = path.join(RT, 'modes.json');
const EVENTS = path.join(RT, 'events.jsonl');
process.env.HQ_ENV = ENV;
process.env.HQ_FAKE_NOW_FILE = NOW_FILE;
const M = await import('../../tools/lib/modes.mjs');
const V = await import('../../dashboard/lib/vm/modes.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}: ${e.message}`); }
}
function eq(got, want, what = '') { const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) throw new Error(`${what}${what ? ': ' : ''}got ${g}, want ${w}`); }
function ok(cond, what) { if (!cond) throw new Error(what); }
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof s === 'string' ? s : JSON.stringify(s, null, 2)); };
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const read = (rel) => fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
// a local wall time to epoch ms, from its local date parts: wall('2027-01-12T23:45')
const wall = (s) => { const [d, hm = '00:00'] = s.split('T'); const [y, mo, day] = d.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(y, mo - 1, day, h, mi).getTime(); };
const isoOf = (ms) => new Date(ms).toISOString();
const setNow = (s) => { const ms = wall(s); fs.writeFileSync(NOW_FILE, isoOf(ms)); return ms; };
// a zone suffix for an ISO date-time, made at run time: zoneSuffix(2) is plus two hours, zoneSuffix(-3) minus three
const zoneSuffix = (h) => `${h < 0 ? '-' : '+'}${String(Math.abs(h)).padStart(2, '0')}:00`;
const allEvents = () => (fs.existsSync(EVENTS) ? fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// the events one write appended, every line of them
function oneWrite(fn) { const n = allEvents().length; const r = fn(); return { r, ev: allEvents().slice(n) }; }
const modeEvents = () => allEvents().filter((e) => e.type === 'mode-changed');
const reset = () => { for (const f of [MODES, EVENTS]) fs.rmSync(f, { force: true }); };
const NIGHT = { start: '23:30', end: '07:30' };   // the night times these tests pick: the default has none
const sched = (night, away) => { const m = M.defaultModes(); Object.assign(m.modes.night.schedule, NIGHT, night); Object.assign(m.modes.vacation.schedule, away); return m; };
const card = (v, id) => v.modes.find((m) => m.id === id).nowText;

// =====================================================================
// 2. the schedule checks, run in a child per zone
async function zoneChecks() {
  const z = ZONES.find((x) => x.tz === process.env.TZ);
  console.log(`# schedules on the ${process.env.TZ} clock (in process, fake clock)`);
  await t('the zone took: its January and July offsets are the ones ZONES names', () => {
    ok(z, `TZ ${process.env.TZ} is not one of ZONES`);
    eq([new Date(2027, 0, 15).getTimezoneOffset(), new Date(2027, 6, 15).getTimezoneOffset()], [z.jan, z.jul], 'offsets');
  });
  if (!z) return;
  await t('night 23:30 to 07:30 covers both sides of local midnight; a same-day window works too; disabled is day', () => {
    const m = sched({ enabled: true });
    for (const [at, want] of [['2027-01-12T23:29', 'day'], ['2027-01-12T23:30', 'night'], ['2027-01-12T23:59', 'night'], ['2027-01-13T00:00', 'night'], ['2027-01-13T03:00', 'night'], ['2027-01-13T07:29', 'night'], ['2027-01-13T07:30', 'day'], ['2027-01-13T12:00', 'day']]) eq(M.scheduledMode(m, wall(at)), want, at);
    const d = sched({ enabled: true, start: '01:00', end: '05:00' });
    for (const [at, want] of [['2027-01-13T00:59', 'day'], ['2027-01-13T01:00', 'night'], ['2027-01-13T04:59', 'night'], ['2027-01-13T05:00', 'day']]) eq(M.scheduledMode(d, wall(at)), want, `01:00 to 05:00 at ${at}`);
    eq([M.scheduledMode(sched({ enabled: false }), wall('2027-01-13T01:00')), M.inNightWindow(m, wall('2027-01-13T01:00')), M.inNightWindow(m, wall('2027-01-13T12:00'))], ['day', true, false]);
  });
  await t('a night start equal to its end is an empty window: always day, no boundary, a reason to show', () => {
    const m = sched({ enabled: true, start: '23:30', end: '23:30' });
    for (const at of ['2027-01-12T23:29', '2027-01-12T23:30', '2027-01-13T00:00', '2027-01-13T07:29', '2027-01-13T12:00']) eq(M.scheduledMode(m, wall(at)), 'day', at);
    eq(M.lastBoundary(m, wall('2027-01-13T12:00')), null, 'no boundary');
    const why = M.nightScheduleProblem(m);
    ok(typeof why === 'string' && why.includes('both 23:30') && why.includes('empty window'), `reason ${why}`);
    eq([M.nightScheduleProblem(sched({ enabled: true })), M.nightScheduleProblem(sched({ enabled: false, start: '01:00', end: '01:00' })) !== null], [null, true], 'a normal window has none; a disabled empty one still shows it');
  });
  await t('evaluateSchedule switches at the local night start and end with the fake clock, one event each, by the schedule', () => {
    reset();
    M.writeModes({ modes: { night: { schedule: { enabled: true, ...NIGHT } } } }, { now: wall('2027-01-12T12:00') });
    setNow('2027-01-12T23:29'); eq(M.evaluateSchedule().switched, false, '23:29');
    setNow('2027-01-12T23:45'); const s = oneWrite(() => M.evaluateSchedule()); let r = s.r;
    eq([s.r.switched, s.ev.length, s.ev[0]?.text], [true, 1, 'Mode day -> night by schedule (version 3)'], 'the schedule: every line the switch appended');
    eq([r.switched, r.from, r.active, r.boundary], [true, 'day', 'night', wall('2027-01-12T23:30')], '23:45');
    eq([readJson(MODES).by, readJson(MODES).since], ['schedule', isoOf(wall('2027-01-12T23:45'))]);
    setNow('2027-01-13T02:00'); eq(M.evaluateSchedule().switched, false, 'after midnight');
    setNow('2027-01-13T07:31'); r = M.evaluateSchedule();
    eq([r.switched, r.active, r.boundary], [true, 'day', wall('2027-01-13T07:30')], '07:31');
    setNow('2027-01-13T07:32'); eq(M.evaluateSchedule().switched, false, '07:32');
    const ev = modeEvents();
    eq(ev.map((e) => e.text), ['Mode day -> night by schedule (version 3)', 'Mode night -> day by schedule (version 4)']);
    eq(ev.map((e) => e.time), [isoOf(wall('2027-01-12T23:45')), isoOf(wall('2027-01-13T07:31'))], 'event times follow the fake clock');
  });
  await t('a manual switch holds until the next schedule boundary', () => {
    // from the check above: night schedule on, day since 07:31 on the 13th
    M.writeModes({ active: 'night' }, { by: 'user', now: setNow('2027-01-13T15:00') });
    setNow('2027-01-13T16:00'); eq([M.evaluateSchedule().switched, M.readModes().active], [false, 'night'], 'a manual night holds in the day');
    setNow('2027-01-13T23:35'); eq([M.evaluateSchedule().switched, M.readModes().active], [false, 'night'], 'night start: already night');
    setNow('2027-01-14T07:35'); eq([M.evaluateSchedule().switched, M.readModes().active], [true, 'day'], 'the night end ends the hold');
    setNow('2027-01-14T23:40'); eq(M.evaluateSchedule().active, 'night', 'the next night');
    M.writeModes({ active: 'day' }, { by: 'main', now: setNow('2027-01-15T01:00') });
    setNow('2027-01-15T01:30'); eq([M.evaluateSchedule().switched, M.readModes().active], [false, 'day'], 'a manual day holds at night');
    setNow('2027-01-15T07:35'); eq([M.evaluateSchedule().switched, M.readModes().active], [false, 'day'], 'night end: already day');
    setNow('2027-01-15T23:31'); eq([M.evaluateSchedule().switched, M.readModes().active], [true, 'night'], 'the next night start switches');
    eq(modeEvents().slice(2).map((e) => e.text.match(/ by (\w+) /)[1]), ['user', 'schedule', 'schedule', 'main', 'schedule'], 'one event per switch, by hand or by the schedule');
  });
  await t('away wins over night; a date-only from is its local midnight and a date-only to covers that whole local day', () => {
    reset();
    M.writeModes({ modes: { night: { schedule: { enabled: true, ...NIGHT } }, vacation: { schedule: { enabled: true, from: '2027-01-20', to: '2027-01-22' } } } }, { now: wall('2027-01-19T12:00') });
    eq([M.vacationBound('2027-01-20'), M.vacationBound('2027-01-22', true)], [wall('2027-01-20T00:00'), wall('2027-01-23T00:00')], 'the bounds');
    const m = M.readModes();
    for (const [at, want] of [['2027-01-19T23:45', 'night'], ['2027-01-20T00:00', 'vacation'], ['2027-01-20T23:45', 'vacation'], ['2027-01-22T23:59', 'vacation'], ['2027-01-23T00:00', 'night'], ['2027-01-23T12:00', 'day']]) eq(M.scheduledMode(m, wall(at)), want, at);
    const steps = [['2027-01-19T23:45', true, 'night'], ['2027-01-20T00:10', true, 'vacation'], ['2027-01-21T23:50', false, 'vacation'], ['2027-01-22T23:50', false, 'vacation'], ['2027-01-23T00:30', true, 'night'], ['2027-01-23T08:00', true, 'day']];
    for (const [at, sw, want] of steps) { setNow(at); const r = M.evaluateSchedule(); eq([r.switched, r.active], [sw, want], at); }
    eq(modeEvents().map((e) => e.text.replace(/ \(version \d+\)/, '')), ['Mode day -> night by schedule', 'Mode night -> away by schedule', 'Mode away -> night by schedule', 'Mode night -> day by schedule'], 'events name the mode away');
  });
  await t('an ISO bound with no zone is local wall time; one with a zone (Z or +hh:mm) is that instant; bad ones are null', () => {
    eq([M.vacationBound('2027-01-25T09:00'), M.vacationBound('2027-01-25T09:00:30'), M.vacationBound('2027-01-25T09:00:30.250')], [wall('2027-01-25T09:00'), wall('2027-01-25T09:00') + 30000, wall('2027-01-25T09:00') + 30250], 'no zone');
    eq([M.vacationBound('2027-01-25T09:00Z'), M.vacationBound(`2027-01-25T09:00:00${zoneSuffix(2)}`), M.vacationBound(`2027-01-25T09:00${zoneSuffix(-3)}`)], [Date.UTC(2027, 0, 25, 9), Date.UTC(2027, 0, 25, 7), Date.UTC(2027, 0, 25, 12)], 'with a zone');
    const iso = sched({ enabled: false }, { enabled: true, from: '2027-01-25T09:00', to: '2027-01-25T18:00' });
    for (const [at, want] of [['2027-01-25T08:59', 'day'], ['2027-01-25T09:00', 'vacation'], ['2027-01-25T17:59', 'vacation'], ['2027-01-25T18:00', 'day']]) eq(M.scheduledMode(iso, wall(at)), want, `local date-times ${at}`);
    for (const s of ['2027-02-30', '2027-13-01', '2028-02-30', '20-10-2027', 'tomorrow', '2027-01-20T25:00', '2027-01-20T23:60', '2027-01-20T09:00:61', `2027-01-20T09:00${zoneSuffix(24)}`, '', ' 2027-01-20']) eq(M.vacationBound(s), null, JSON.stringify(s));
    eq([M.vacationBound('2028-02-29') === wall('2028-02-29T00:00'), M.vacationBound(null), M.vacationBound(20270120)], [true, null, null], 'a leap day, and no string');
  });
  await t('daylight saving: a whole away day runs local midnight to local midnight (23 h on the jump forward, 25 h on the fall back, else 24 h)', () => {
    const len = (day) => M.vacationBound(day, true) - M.vacationBound(day);
    eq([len(SPRING), len(FALL), len('2027-01-12')].map((ms) => ms / H), z.dst ? [23, 25, 24] : [24, 24, 24]);
  });
  await t('daylight saving: the night 23:30 to 07:30 over a clock change keeps its local boundaries (7 h over the jump, 9 h over the fall back)', () => {
    const m = sched({ enabled: true });
    for (const [eve, morn, hours] of [['2027-03-13', SPRING, z.dst ? 7 : 8], ['2027-11-06', FALL, z.dst ? 9 : 8]]) {
      const start = wall(`${eve}T23:30`), end = wall(`${morn}T07:30`);
      eq((end - start) / H, hours, `the night of ${eve}`);
      eq([M.lastBoundary(m, start + 60000), M.lastBoundary(m, end + 60000)], [start, end], `boundaries of ${eve}`);
      eq([M.scheduledMode(m, end - 60000), M.scheduledMode(m, end), M.scheduledMode(m, start - 60000), M.scheduledMode(m, start)], ['night', 'day', 'day', 'night'], `the edges of ${eve}`);
    }
  });
  await t('daylight saving: a night start the jump skips (02:30) starts at the jump itself, 03:00 on the local clock', () => {
    const want = z.dst ? wall(`${SPRING}T03:00`) : wall(`${SPRING}T02:30`);
    const m = sched({ enabled: true, start: '02:30', end: '05:00' });
    eq(M.lastBoundary(m, wall(`${SPRING}T03:10`)), want, 'the boundary');
    eq([M.scheduledMode(m, want - 1), M.scheduledMode(m, want)], ['day', 'night'], 'either side of it');
    reset();
    M.writeModes({ modes: { night: { schedule: { enabled: true, start: '02:30', end: '05:00' } } } }, { now: wall(`${SPRING}T01:00`) });
    setNow(`${SPRING}T03:05`);
    const r = M.evaluateSchedule();
    eq([r.switched, r.active, r.boundary], [true, 'night', want], 'the switch');
  });
  await t('the view model reads the local clock: the day line, the next start, the away end and the chip', () => {
    const m = M.defaultModes(); Object.assign(m.modes.night.schedule, { enabled: true, ...NIGHT });
    const v = V.build({ modes: m }, wall('2027-01-12T12:00'));
    eq([card(v, 'day'), v.nextText, v.next?.at], ['On now. Ends 23:30 by schedule, in 11 h 30 min.', 'Night starts 23:30 by schedule.', isoOf(wall('2027-01-12T23:30'))]);
    eq(card(v, 'night'), 'Off. Starts 23:30 by schedule, in 11 h 30 min.');
    const a = M.defaultModes();
    Object.assign(a, { active: 'vacation', since: isoOf(wall('2027-02-01T00:00')), by: 'schedule' });
    a.modes.vacation.schedule = { enabled: true, from: '2027-02-01', to: '2027-02-07' };
    const at = wall('2027-02-03T09:00');
    const w = V.build({ modes: a }, at);
    eq([card(w, 'vacation'), w.nextText, card(w, 'night')], ['On since Mon 00:00, turned on by the schedule. Runs through Sun 7 Feb.', 'Away runs through Sun 7 Feb.', 'Off. Away is on.']);
    eq([w.next?.mode, w.next?.verb, w.next?.at], ['vacation', 'ends', isoOf(M.vacationBound('2027-02-07', true))], 'the end is the server\'s own: the next local midnight');
    eq(w.modes.find((x) => x.id === 'vacation').window, 'Mon 1 Feb to Sun 7 Feb', 'the window');
    a.modes.vacation.schedule.to = '2027-02-07T18:00';
    const dt = V.build({ modes: a }, at);
    eq([dt.nextText, card(dt, 'vacation')], ['Away runs until Sun 7 Feb 18:00.', 'On since Mon 00:00, turned on by the schedule. Runs until Sun 7 Feb 18:00.'], 'a date-time end, the header and the card');
    eq([dt.next?.verb, dt.next?.at], ['ends', isoOf(wall('2027-02-07T18:00'))], 'a date-time end is that local time');
    const chip = V.modeChipOf(a, at);
    eq([chip.mode, chip.label, chip.next], ['vacation', 'Away', 'Day Sun 18:00'], 'the chip');
  });
  await t('the view model names no away end with Auto off, on by hand after the dates, or at the local midnight that ends them', () => {
    const away = (schedule, extra = {}) => {
      const a = M.defaultModes();
      Object.assign(a, { active: 'vacation', since: isoOf(wall('2027-02-01T00:00')), by: 'schedule' }, extra);
      a.modes.vacation.schedule = schedule;
      return a;
    };
    const manual = V.build({ modes: away({ enabled: false, from: '2027-02-01', to: '2027-02-07' }, { by: 'user' }) }, wall('2027-02-03T09:00'));
    eq([manual.nextText, card(manual, 'vacation'), manual.next], ['', 'On since Mon 00:00, turned on by you.', null], 'Auto off: the schedule ends nothing');
    const passed = V.build({ modes: away({ enabled: true, from: '2027-02-01', to: '2027-02-07' }, { by: 'user', since: isoOf(wall('2027-02-08T09:00')) }) }, wall('2027-02-08T09:30'));
    eq([passed.nextText, card(passed, 'vacation'), passed.next], ['', 'On since 09:00, turned on by you.', null], 'on by hand after the dates');
    const edge = V.build({ modes: away({ enabled: true, from: '2027-02-01', to: '2027-02-07' }) }, M.vacationBound('2027-02-07', true));
    eq([edge.nextText, card(edge, 'vacation'), edge.next], ['', 'On since Mon 1 Feb 00:00, turned on by the schedule.', null], 'at the end itself');
    ok(![manual, passed, edge].some((v) => /Runs|runs/.test(`${v.nextText} ${card(v, 'vacation')}`)), 'no Runs line');
    eq([V.modeChipOf(away({ enabled: false, from: '2027-02-01', to: '2027-02-07' }), wall('2027-02-03T09:00')).next], [''], 'the chip names no next change either');
  });
}

if (CHILD) {
  await zoneChecks();
  await sleep(100);
  console.log(`zone ${process.env.TZ}: ${pass} pass, ${fail} fail`);
  process.exit(fail);
}

// =====================================================================
// the parent: 1, 2 and 3
const PORT = await testPort();   // --port, HQ_TEST_PORT, the HQ_PORTS lease, else a free pool port; never the default server port
if (PORT === NEVER) { console.log(`FAIL  never ${NEVER}`); process.exit(1); }
const HQ = path.join(ROOT, 'tools', 'hq.mjs');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
console.log(`modes tests: scratch ${ENV}, port ${PORT}`);
const probe = (p) => new Promise((r) => { const q = http.get({ host: LOOPBACK, port: p, path: '/health', timeout: 600 }, (res) => { res.resume(); r(true); }); q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); }); });
if (await probe(PORT)) { console.log(`FAIL  port ${PORT} in use; pick another with --port`); process.exit(1); }

// =====================================================================
console.log('\n# clock and file (in process)');
await t('clockNow: the fake file is re-read on every call; no file or a bad one means Date.now()', () => {
  let at = setNow('2027-01-12T12:00');
  eq(M.clockNow(), at);
  at = setNow('2027-01-13T01:30');
  eq(M.clockNow(), at, 'after the file moved');
  fs.writeFileSync(NOW_FILE, 'not a time');
  ok(Math.abs(M.clockNow() - Date.now()) < 5000, 'bad content falls back to Date.now()');
  delete process.env.HQ_FAKE_NOW_FILE;
  try { setNow('2020-01-01T00:00'); ok(Math.abs(M.clockNow() - Date.now()) < 5000, 'an unset env falls back to Date.now()'); }
  finally { process.env.HQ_FAKE_NOW_FILE = NOW_FILE; }
});
await t('the names: three stored modes, away as the name and alias of vacation, two flags, the actors', () => {
  eq([M.MODE_NAMES, M.MODE_WORDS, M.MODE_ALIASES, M.FLAG_NAMES, M.BY_NAMES], [['day', 'night', 'vacation'], { day: 'day', night: 'night', vacation: 'away' }, { away: 'vacation' }, ['outsideProject', 'browser'], ['user', 'schedule', 'main', 'seat', 'unknown']]);
  eq(['day', 'night', 'vacation', 'away', 'Away', 'VACATION', 'evening', 'constructor', 'toString', '__proto__', '', null, 5].map(M.modeId), ['day', 'night', 'vacation', 'vacation', null, null, null, null, null, null, null, null, null]);
  eq(['day', 'night', 'vacation'].map(M.modeWord), ['day', 'night', 'away']);
});
await t('readModes: a missing file gives every default, both flags false, no leftover keys, and writes nothing', () => {
  reset();
  const m = M.readModes();
  eq(m, M.defaultModes());
  eq([m.version, m.active, m.since, m.by], [1, 'day', null, null]);
  eq(m.paused, { on: false, since: null, by: null });
  for (const k of M.MODE_NAMES) eq(m.modes[k].flags, { outsideProject: false, browser: false }, `${k} flags`);
  eq(m.modes.night.schedule, { enabled: false, start: null, end: null }, 'the night schedule has no preset times');
  eq(m.modes.vacation.schedule, { enabled: false, from: null, to: null });
  eq([m.modes.night.fableNightlyCapPct, m.modes.vacation.fableNightlyCapPct], [30, 30]);
  eq([Object.keys(m.modes.day), Object.keys(m.modes.vacation)], [['flags'], ['projects', 'flags', 'schedule', 'fableNightlyCapPct', 'maxWorkers', 'maxBrowserParts']], 'the keys of day and away');
  ok(!fs.existsSync(MODES), 'readModes created the file');
});
await t('a night schedule with no times reads as not set, never as empty values, and never switches', () => {
  const off = V.build({ modes: M.defaultModes() }, wall('2027-01-12T12:00'));
  const m = M.defaultModes(); m.modes.night.schedule.enabled = true;
  const on = V.build({ modes: m }, wall('2027-01-12T12:00'));
  const night = (v) => v.modes.find((x) => x.id === 'night');
  eq([night(off).schedule.text, night(off).window, night(on).schedule.text, night(on).window, card(on, 'night'), card(on, 'day'), on.nextText, on.modes.find((x) => x.id === 'day').auto],
    ['Off', 'No times set yet', 'Times not set', 'No times set yet', 'Off. No times set yet.', 'On now.', '', false]);
  eq([M.scheduledMode(m, wall('2027-01-12T23:45')), M.lastBoundary(m, wall('2027-01-13T12:00')), M.nightScheduleProblem(m)], ['day', null, null], 'the schedule asks for day, has no boundary and no problem');
});
await t('the module exports exactly its own names: no fixed offset constant and none of the old away helpers', () => {
  eq(Object.keys(M).sort(), ['BY_NAMES', 'FLAG_NAMES', 'LIMIT_DEFAULTS', 'LIMIT_RANGES', 'MODE_ALIASES', 'MODE_NAMES', 'MODE_WORDS', 'appendEvent', 'changesText', 'clockNow', 'defaultModes', 'diffModes', 'evaluateSchedule', 'eventsFile', 'inNightWindow', 'lastBoundary', 'modeId', 'modeWord', 'modesFile', 'nightScheduleProblem', 'normalize', 'readModes', 'requestActor', 'scheduledMode', 'vacationBound', 'validTime', 'writeModes']);
});
await t('readModes: a partial file keeps its values and defaults every missing key; unknown top-level keys are kept', () => {
  write(MODES, { version: 4, active: 'night', modes: { night: { flags: { browser: true } } }, extra: 'kept' });
  const m = M.readModes();
  eq([m.version, m.active, m.extra], [4, 'night', 'kept']);
  eq(m.modes.night.flags, { outsideProject: false, browser: true });
  eq(m.modes.night.projects, []);
  eq(m.modes.vacation, M.defaultModes().modes.vacation);
  eq(m.paused, { on: false, since: null, by: null });
  reset();
});
await t('readModes({ env }) reads another state folder\'s file, defaulted and checked the same way, and leaves this folder alone', () => {
  reset();
  const other = path.join(ENV, 'other-state');
  const away = { enabled: true, from: '2027-02-01', to: '2027-02-07' };
  write(path.join(other, 'runtime', 'modes.json'), { version: 9, active: 'vacation', modes: { night: { flags: { browser: true, nightProdDeploys: true }, maxWorkers: 'lots' }, vacation: { projects: ['project-b'], schedule: away } } });
  const m = M.readModes({ env: other });
  eq([m.version, m.active, m.modes.vacation.projects, m.modes.vacation.schedule], [9, 'vacation', ['project-b'], away], 'the other folder');
  eq([m.modes.night.flags, m.modes.night.maxWorkers, m.modes.night.projects], [{ outsideProject: false, browser: true }, 4, []], 'checked: the dropped flag gone, a bad limit and a missing list defaulted');
  eq([M.readModes().version, M.readModes().active], [1, 'day'], 'this folder still has no file');
  ok(!fs.existsSync(MODES), 'reading the other folder wrote this one');
  eq(M.readModes({ env: path.join(ENV, 'no-such-folder') }), M.defaultModes(), 'a folder with no file reads as the defaults');
});
await t('night and away default to maxWorkers 4 and maxBrowserParts 1, day has neither; a missing or bad key reads as the default', () => {
  reset();
  let m = M.readModes();
  for (const k of ['night', 'vacation']) eq([m.modes[k].maxWorkers, m.modes[k].maxBrowserParts], [4, 1], k);
  eq(M.LIMIT_DEFAULTS, { maxWorkers: 4, maxBrowserParts: 1 });
  write(MODES, { version: 3, active: 'night', modes: { night: { maxWorkers: 7 }, vacation: { maxWorkers: 'lots', maxBrowserParts: 0 } } });
  m = M.readModes();
  eq([m.modes.night.maxWorkers, m.modes.night.maxBrowserParts], [7, 1], 'night: kept 7, missing browser parts = 1');
  eq([m.modes.vacation.maxWorkers, m.modes.vacation.maxBrowserParts], [4, 0], 'away: a string reads as 4, 0 kept');
  reset();
});
await t('the dropped deploy flag: a file that still has it reads without error, the flag reads as gone, and the next write leaves it out', () => {
  reset();
  const old = { version: 6, active: 'night', modes: { day: { flags: { browser: true, nightProdDeploys: false } }, night: { flags: { outsideProject: true, nightProdDeploys: true } }, vacation: { flags: { nightProdDeploys: true }, poolReboot: { on: true }, keepBusy: { datedUntil: '2027-02-02' } } } };
  write(MODES, old);
  let m = null, threw = null;
  try { m = M.readModes(); } catch (e) { threw = e.message; }
  eq(threw, null, 'readModes threw');
  eq([m.modes.day.flags, m.modes.night.flags, m.modes.vacation.flags], [{ outsideProject: false, browser: true }, { outsideProject: true, browser: false }, { outsideProject: false, browser: false }]);
  eq(M.normalize(old).modes.night.flags, { outsideProject: true, browser: false }, 'normalize');
  M.writeModes({ modes: { night: { projects: ['project-a'] } } }, { by: 'main' });
  const disk = readJson(MODES);
  ok(!JSON.stringify(disk.modes).includes('nightProdDeploys'), `still on disk: ${JSON.stringify(disk.modes)}`);
  eq([disk.version, disk.modes.night.projects], [7, ['project-a']]);
  reset();
});
await t('writeModes: version bumps on every change and not on a no-op; since and by move only when active changes', () => {
  reset();
  setNow('2027-01-12T12:00');
  let m = M.writeModes({ modes: { night: { flags: { browser: true } } } });
  eq([m.version, m.since, m.by], [2, null, null], 'flag write');
  eq(readJson(MODES).version, 2, 'on disk');
  m = M.writeModes((x) => { x.modes.night.projects = ['project-a']; });
  eq(m.version, 3, 'a mutator write');
  m = M.writeModes({ modes: { night: { flags: { browser: true } } } });
  eq(m.version, 3, 'a no-op write');
  const at = wall('2027-01-12T15:00');
  m = M.writeModes({ active: 'night' }, { by: 'main', now: at });
  eq([m.version, m.active, m.since, m.by], [4, 'night', isoOf(at), 'main'], 'switch');
  m = M.writeModes({ modes: { day: { flags: { browser: true } } } }, { by: 'user' });
  eq([m.version, m.since, m.by], [5, isoOf(at), 'main'], 'a flag write leaves since and by');
  eq(readJson(MODES).modes.night.flags.browser, true, 'the earlier flag kept');
  ok(!fs.readdirSync(RT).some((f) => f.endsWith('.tmp')), 'a temp file was left behind');
  let threw = null; try { M.writeModes({ active: 'party' }); } catch (e) { threw = [e.status, e.message]; }
  eq(threw, [400, 'active must be one of day, night, away'], 'a bad active is refused');
  eq(readJson(MODES).version, 5, 'the refused write changed nothing');
  m = M.writeModes({ active: 'away' }, { by: 'main', now: at });
  eq([m.active, readJson(MODES).active, m.version], ['vacation', 'vacation', 6], 'the alias is stored as its id');
});
await t('writeModes: paused is kept exactly as found (lib/pause.mjs owns it)', () => {
  reset();
  const paused = { on: true, since: '2027-01-12T10:00:00.000Z', by: 'main', reason: 'kill switch' };
  write(MODES, { version: 7, active: 'day', since: null, by: null, paused });
  M.writeModes({ active: 'night', paused: { on: false } });
  eq(readJson(MODES).paused, paused, 'after a patch that names paused');
  M.writeModes((x) => { x.paused = null; x.modes.day.flags.browser = true; });
  eq(readJson(MODES).paused, paused, 'after a mutator that clears paused');
  eq(readJson(MODES).version, 9);
  reset();
  M.writeModes({ active: 'night' });
  eq(readJson(MODES).paused, { on: false, since: null, by: null }, 'a file without paused gets the default');
});

// =====================================================================
console.log('\n# every modes write names its actor and what changed, in one event (in process)');
const THREE = ['project-a', 'project-b', 'project-c'];
await t('a writer that names no actor is unknown; a name outside BY_NAMES is refused and writes nothing', () => {
  reset();
  const { r, ev } = oneWrite(() => M.writeModes({ active: 'night' }, { now: setNow('2027-01-14T21:05') }));
  eq([r.by, ev.length, ev[0]?.type, ev[0]?.text], ['unknown', 1, 'mode-changed', 'Mode day -> night by unknown (version 2)']);
  let threw = null; try { M.writeModes({ active: 'day' }, { by: 'someone' }); } catch (e) { threw = e.status; }
  eq([threw, M.readModes().version], [400, 2], 'by someone refused, nothing written');
});
await t('projects and the schedule change without a switch: one mode-updated event with the actor and each key old -> new', () => {
  const { ev } = oneWrite(() => M.writeModes({ modes: { night: { projects: THREE, schedule: { enabled: true } } } }, { by: 'main', now: setNow('2027-01-14T21:06') }));
  eq([ev.length, ev[0]?.type], [1, 'mode-updated'], 'events');
  eq(ev[0].text, `Modes version 3 by main, mode stays night: modes.night.projects [] -> ${JSON.stringify(THREE)}; modes.night.schedule.enabled false -> true`);
  eq(ev[0].time, isoOf(wall('2027-01-14T21:06')), 'the time follows the fake clock');
  const noop = oneWrite(() => M.writeModes({ modes: { night: { projects: THREE } } }, { by: 'main' }));
  eq([noop.r.version, noop.ev.length], [3, 0], 'a write that changes nothing writes nothing and logs nothing');
});
await t('a switch that changes other keys too: one mode-changed event naming them, the third mode as away', () => {
  const a = oneWrite(() => M.writeModes({ active: 'away', modes: { vacation: { fableNightlyCapPct: 25 } } }, { by: 'user', now: setNow('2027-01-14T22:00') }));
  eq(a.ev.map((e) => [e.type, e.text]), [['mode-changed', 'Mode night -> away by user (version 4); also modes.vacation.fableNightlyCapPct 30 -> 25']]);
  const b = oneWrite(() => M.writeModes({ modes: { vacation: { projects: ['project-b'] } } }, { by: 'seat', now: setNow('2027-01-14T22:01') }));
  eq(b.ev.map((e) => e.text), ['Modes version 5 by seat, mode stays away: modes.vacation.projects [] -> ["project-b"]'], 'a run naming itself');
  const d = M.diffModes(M.defaultModes(), M.readModes());
  ok(d.some((c) => c.key === 'active' && c.from === 'day' && c.to === 'vacation') && !d.some((c) => ['version', 'since', 'by'].includes(c.key) || c.key.startsWith('paused')), JSON.stringify(d));
});
await t('the pause path (lib/pause.mjs setPaused): one pause-on or pause-off event with the actor and paused.* old -> new', async () => {
  const PZ = await import('../../tools/lib/pause.mjs');
  const on = oneWrite(() => PZ.setPaused({ on: true, by: 'main' }));
  eq([on.ev.length, on.ev[0]?.type, on.ev[0]?.level], [1, 'pause-on', 'high'], 'pause on');
  ok(/^Kill switch on \(by main\): paused\.on false -> true; paused\.since null -> "[^"]+"; paused\.by null -> "main" \(version 6\)$/.test(on.ev[0].text), on.ev[0].text);
  const off = oneWrite(() => PZ.setPaused({ on: false }));
  eq([off.ev.length, off.ev[0]?.type, off.r.by], [1, 'pause-off', 'unknown'], 'pause off with no actor');
  ok(/^Kill switch off \(by unknown\): paused\.on true -> false; (paused\.since "[^"]+" -> "[^"]+"; )?paused\.by "main" -> "unknown" \(version 7\)$/.test(off.ev[0].text), off.ev[0].text);
  const w =oneWrite(() => PZ.writePaused({ on: true, by: 'user' }));
  eq([w.ev.length, w.r.changes.map((c) => c.key).filter((k) => k !== 'paused.since')], [0, ['paused.on', 'paused.by']], 'writePaused logs nothing: its caller writes the one event');
  PZ.setPaused({ on: false, by: 'main' });
  const src = read('tools/lib/api/pause.mjs');
  ok(src.includes('writePaused({ on: b.on, by })') && src.includes('; ${changed}`') && !/setPaused\(/.test(src), 'api/pause.mjs writes with writePaused and logs the changes in its one event');
});
await t('a script that calls writeModes in its own process names no actor: one event, by unknown', () => {
  const n = allEvents().length;
  const code = `import(${JSON.stringify(new URL('../../tools/lib/modes.mjs', import.meta.url).href)}).then((m) => m.writeModes({ modes: { night: { projects: ['project-c'] } } }))`;
  const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, HQ_ENV: ENV, HQ_FAKE_NOW_FILE: NOW_FILE }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  eq(r.status, 0, `child: ${r.stderr}`);
  const ev = allEvents().slice(n);
  eq(ev.map((e) => [e.type, e.text]), [['mode-updated', 'Modes version 10 by unknown, mode stays away: modes.night.projects ["project-a","project-b","project-c"] -> ["project-c"]']], 'every line the child appended');
  ok(!read('tools/lib/modes.mjs').includes("by = 'user'"), 'no writer defaults to the user');
});
await t('mode-changed and mode-updated events follow the shared event contract exactly', () => {
  const lines = allEvents().filter((e) => e.type.startsWith('mode-'));
  ok(lines.length >= 5 && lines.some((e) => e.type === 'mode-updated') && lines.some((e) => e.type === 'mode-changed'), `${lines.length} lines`);
  for (const e of lines) {
    eq(Object.keys(e), ['time', 'type', 'level', 'seat', 'task', 'part', 'text'], 'keys');
    eq([e.level, e.seat, e.task, e.part], ['info', null, null, null]);
    const re = e.type === 'mode-changed' ? /^Mode (day|night|away) -> (day|night|away) by (user|main|schedule|seat|unknown) \(version \d+\)(; also .+ -> .+)?$/ : /^Modes version \d+ by (user|main|schedule|seat|unknown), mode stays (day|night|away): .+ -> .+$/;
    ok(isoOf(Date.parse(e.time)) === e.time && re.test(e.text), JSON.stringify(e));
  }
});
await t('requestActor: a request with an Origin header is the user, anything else is unknown (another header alone too)', () => {
  eq([M.requestActor({ origin: 'http://localhost:1' }), M.requestActor({ origin: '' }), M.requestActor({}), M.requestActor({ 'x-made-up': 'value-1' }), M.requestActor(null), M.requestActor()], ['user', 'user', 'unknown', 'unknown', 'unknown', 'unknown']);
});
reset();

// =====================================================================
console.log('\n# schedules in local time, one child per zone');
for (const z of ZONES) {
  const r = spawnSync(process.execPath, [SELF, '--zone-child'], { env: { ...process.env, TZ: z.tz }, encoding: 'utf8', windowsHide: true, timeout: 180000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  for (const line of out.split(/\r?\n/).filter(Boolean)) console.log(`  [${z.tz}] ${line}`);
  const sum = /^zone \S+: (\d+) pass, (\d+) fail$/m.exec(out);
  if (sum && r.status === Number(sum[2])) { pass += Number(sum[1]); fail += Number(sum[2]); }
  else { fail++; console.log(`FAIL  the ${z.tz} child gave no result (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`); }
}

// =====================================================================
console.log('\n# the view model and the page: Away, no applied counts, no deploy flag, words for who (in process)');
const PAGE = ['dashboard/app-src/src/pages/Modes.tsx', 'dashboard/app-src/src/pages/modes/ConfirmSheet.tsx', 'dashboard/app-src/src/pages/modes/ModeCard.tsx', 'dashboard/app-src/src/pages/modes/Parts.tsx', 'dashboard/app-src/src/pages/modes/kit.tsx'];
const CODE = ['tools/lib/modes.mjs', 'tools/lib/api/modes.mjs', 'dashboard/lib/vm/modes.js', ...PAGE];
const SRC = Object.fromEntries(CODE.map((f) => [f, read(f)]));
const PARTS_TSX = SRC['dashboard/app-src/src/pages/modes/Parts.tsx'], CARD_TSX = SRC['dashboard/app-src/src/pages/modes/ModeCard.tsx'];
const fnBody = (src, name) => { const a = src.indexOf(`export function ${name}(`); if (a < 0) return ''; const b = src.indexOf('\nexport ', a + 1); return src.slice(a, b < 0 ? undefined : b); };
const pickedCount = (m) => m.projects.filter((p) => p.selected).length;
// every text field a person reads in a built view model
const shownTexts = (v) => [v.activeLabel, v.nextText, v.byText, v.pausedByText, ...v.modes.flatMap((m) => [m.label, m.nowText, m.window, m.schedule?.text || '', ...m.flags.map((f) => f.label)])];
await t('the view model names the third mode Away and never shows vacation, in every state', () => {
  eq([V.MODE_IDS, V.MODE_LABELS], [['day', 'night', 'vacation'], { day: 'Day', night: 'Night', vacation: 'Away' }]);
  const states = [];
  const base = M.defaultModes(); base.modes.night.schedule.enabled = true; base.modes.vacation.schedule = { enabled: true, from: '2027-02-01', to: '2027-02-07' };
  for (const active of ['day', 'night', 'vacation']) for (const now of [wall('2027-01-12T12:00'), wall('2027-02-03T09:00'), wall('2027-03-01T09:00')]) states.push(V.build({ modes: { ...base, active, since: isoOf(wall('2027-01-10T08:00')), by: 'user' } }, now));
  states.push(V.build({ modes: { ...M.defaultModes(), active: 'day' } }, wall('2027-01-12T12:00')));
  for (const v of states) { const bad = shownTexts(v).filter((s) => /vacation/i.test(s)); ok(!bad.length, `shown: ${JSON.stringify(bad)}`); }
  ok(states.some((v) => v.activeLabel === 'Away') && states.some((v) => /Away/.test(v.nextText)), 'Away shows');
});
await t('the page files call it Away: labels, the go button, the confirm sheet; no capital Vacation anywhere in them', () => {
  ok(/vacation: 'Away'/.test(SRC['dashboard/app-src/src/pages/modes/kit.tsx']), 'kit.tsx LABELS');
  ok(CARD_TSX.includes("vacation: 'Switch to Away now'"), 'ModeCard.tsx go words');
  ok(SRC['dashboard/app-src/src/pages/modes/ConfirmSheet.tsx'].includes("title: 'Switch to Away now?'"), 'ConfirmSheet.tsx title');
  for (const f of [...PAGE, 'dashboard/lib/vm/modes.js']) ok(!/Vacation/.test(SRC[f]), `${f} says Vacation`);
});
await t('the deploy flag is gone from the view model, the cards and the confirm sheet', () => {
  eq([V.FLAG_KEYS, Object.keys(V.FLAG_LABELS)], [['outsideProject', 'browser'], ['outsideProject', 'browser']]);
  const m = M.defaultModes(); m.modes.night.flags = { outsideProject: true, browser: false, nightProdDeploys: true };
  const v = V.build({ modes: m }, wall('2027-01-12T12:00'));
  for (const mode of v.modes) eq(mode.flags.map((f) => [f.key, f.on]), mode.id === 'night' ? [['outsideProject', true], ['browser', false]] : [['outsideProject', false], ['browser', false]], mode.id);
  for (const f of CODE) ok(!/nightProdDeploys|deploys at night/i.test(SRC[f]), `${f} still names the deploy flag`);
});
// the view model's fields and a mode card's, exactly: nothing counts which runs took a change
const VM_KEYS = ['status', 'error', 'loadedAt', 'pending', 'active', 'activeLabel', 'sinceAt', 'sinceText', 'sinceIn', 'by', 'byText', 'paused', 'pausedSinceAt', 'pausedSinceText', 'pausedSinceIn', 'pausedBy', 'pausedByText', 'version', 'next', 'nextText', 'modes'];
const CARD_KEYS = ['id', 'label', 'active', 'flags', 'schedule', 'projects', 'fableCapPct', 'nowText', 'window', 'auto'];
const importsOf = (src) => src.split('\n').filter((l) => /^import /.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '').trim());
await t('no applied counts: the view model has exactly its own fields, a flag is key, label and on, and nothing reads who took a change', () => {
  const v = V.build({ modes: { ...M.defaultModes(), seen: { a: { version: 1 } }, applied: { current: 1, total: 2 } } }, wall('2027-01-12T12:00'));
  eq(Object.keys(v).sort(), [...VM_KEYS].sort(), 'built');
  eq(Object.keys(V.get()).sort(), [...VM_KEYS].sort(), 'the empty view model');
  for (const m of v.modes) {
    eq(Object.keys(m).sort(), [...CARD_KEYS, ...(m.id === 'day' ? ['everyProject'] : [])].sort(), `the ${m.id} card`);
    for (const f of m.flags) eq(Object.keys(f), ['key', 'label', 'on'], `a ${m.id} flag`);
  }
  eq(importsOf(SRC['dashboard/lib/vm/modes.js']), ["import { relative } from '../time.js';", "import { statusOf } from '../api.js';"], 'the view model imports');
  ok(!/mode-seen/.test(SRC['tools/lib/api/modes.mjs'] + SRC['dashboard/lib/vm/modes.js']), 'the route or the view model still reads marker files');
  // the pages never name seats (seat is only the contract's actor id, in the route)
  const word = /\bseats?\b/i;
  for (const f of PAGE) ok(!word.test(SRC[f]), `${f} still talks about them`);
});
await t('no night-run linkage: the view model neither exports nor fetches it', async () => {
  ok(!('nightRunUnder' in V) && !/api\.night\b/.test(SRC['dashboard/lib/vm/modes.js']), 'nightRunUnder or api.night is still there');
  let asked = [];
  const api = { modes: async () => ({ ...M.defaultModes(), active: 'vacation' }), todos: async () => ({ projects: [] }), night: async () => { asked.push('night'); return {}; } };
  const v = await V.load(api);
  eq([v.status, card(v, 'night'), asked], ['ready', 'Off. Away is on.', []]);
});
await t('who did it, in words: the named actors read as themselves, any other by value reads as you', () => {
  eq(['user', 'main', 'schedule', 'seat', 'unknown', 'someone-else', 'x', '', null, undefined, 7].map(V.whoText), ['you', 'main', 'the schedule', 'a run', 'an unknown caller', 'you', 'you', '', '', '', '']);
  const m = { ...M.defaultModes(), active: 'night', since: isoOf(wall('2027-01-12T23:30')), by: 'someone-else', paused: { on: true, since: isoOf(wall('2027-01-13T01:00')), by: 'someone-else' } };
  const v = V.build({ modes: m }, wall('2027-01-13T02:00'));
  eq([v.byText, v.pausedByText, v.paused, v.pausedSinceText], ['you', 'you', true, '01:00']);
  eq(card(v, 'night'), 'On since Tue 23:30, turned on by you. Stays on until you switch.', 'the night line (since on the local day before)');
  eq(V.build({ modes: { ...m, by: 'main', paused: { on: true, since: null, by: 'main' } } }, wall('2027-01-13T02:00')).pausedByText, 'main');
  for (const f of ['dashboard/app-src/src/pages/Modes.tsx', 'dashboard/app-src/src/pages/modes/ConfirmSheet.tsx']) ok(!/\.by === '|by === '/.test(SRC[f]), `${f} compares by against an id`);
});
await t('the pause line talks about work', () => {
  const page = SRC['dashboard/app-src/src/pages/Modes.tsx'];
  ok(page.includes('You paused all work.') && page.includes('nothing new starts until you resume'), 'the pause copy');
});
await t('Night and Away with 0 picked show the line, Day never does; the line and the Projects block say what the list does', async () => {
  ok(/export const NO_PROJECTS_WARNING = 'No projects picked for this mode yet';/.test(PARTS_TSX), 'NO_PROJECTS_WARNING');
  ok(/const PROJECTS_NOTE = 'Saved with the mode\. Nothing acts on this list yet, so no pressure\.';/.test(PARTS_TSX) && /<p[^>]*>\{PROJECTS_NOTE\}<\/p>/.test(fnBody(PARTS_TSX, 'Projects')), 'PROJECTS_NOTE, shown under the list');
  // the code of a function, without its comment lines (the comment after DayProjects names the line it never shows)
  const codeOnly = (s) => s.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const proj = fnBody(PARTS_TSX, 'Projects'), day = codeOnly(fnBody(PARTS_TSX, 'DayProjects'));
  ok(/const n = items\.filter\(picked\)\.length;/.test(proj) && /\{n === 0 && <p role="status"[^>]*>\{NO_PROJECTS_WARNING\}<\/p>\}/.test(proj), 'the line under n === 0');
  ok(day.length > 0 && !/NO_PROJECTS_WARNING|No projects picked|PROJECTS_NOTE/.test(day), 'DayProjects has no line');
  ok(/const night = m\.id !== 'day';/.test(CARD_TSX) && /\{night \? <Projects m=\{m\} ctl=\{ctl\} \/> : <DayProjects m=\{m\} \/>\}/.test(CARD_TSX), 'ModeCard renders Projects for Night and Away, DayProjects for Day');
  const todos = { projects: [{ id: 'project-a', name: 'Project A' }, { id: 'project-b', name: 'Project B' }] };
  let v = V.build({ modes: M.defaultModes(), todos });
  const by = (id) => v.modes.find((m) => m.id === id);
  eq([pickedCount(by('night')), pickedCount(by('vacation')), by('day').everyProject.map((p) => p.selected)], [0, 0, [true, true]]);
  const m = M.defaultModes(); m.modes.night.projects = ['project-a'];
  v = V.build({ modes: m, todos });
  eq([pickedCount(by('night')), pickedCount(by('vacation'))], [1, 0], 'night picks project-a');
});
await t('the nightly cap control stays, and says plainly that nothing enforces it yet', () => {
  ok(/<FableCap m=\{m\} ctl=\{ctl\} \/>/.test(CARD_TSX) && /export function FableCap\(/.test(PARTS_TSX), 'FableCap on the card');
  ok(/const CAP_LABEL = 'Nightly cap';/.test(PARTS_TSX) && /Nothing enforces it yet/.test(PARTS_TSX), 'its label and its note');
});
// the zone shapes and zone names of tests/hygiene/no-fixed-zone.mjs, read through the runtime's own zone data
const ZH = await import('../hygiene/no-fixed-zone.mjs');
await t('no fixed offset or zone-named helper is left in the modes code', () => {
  const offsetString = new RegExp(`[+-]0\\d:[0-5]\\d['"\`]`);
  const banned = [[/OFFSET_MS/, 'an offset constant'], [offsetString, 'an offset string'], [/getUTC(?:Hours|Minutes|Day)\(/, 'a UTC wall clock reading'], [/\+\s*DAY(?:_MS)?\b/, '24 h added to a time']];
  for (const f of CODE) for (const [re, what] of banned) ok(!re.test(SRC[f]), `${f}: ${what}`);
  // a named zone id, a zone short name, a fixed offset, a zone-named helper or a zone short name as a word
  for (const f of CODE) {
    const hits = [...ZH.scanText(SRC[f], f).map((h) => `line ${h.line} ${h.rule}`), ...ZH.zoneNames(SRC[f], f).map((h) => `line ${h.line} zone name`)];
    ok(hits.length === 0, `${f}: ${hits.join(', ')}`);
  }
});

// =====================================================================
console.log('\n# server: the V2_AREAS hook and /api/v2/modes');
reset();
setNow('2027-01-12T12:00');
const childEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_KIND|HQ_TASK|HQ_DISPATCH|HQ_HEALTH|HQ_SCRATCH_ALLOW|MOCK_CLAUDE_LOG)$/i.test(k)) delete env[k];
  return { ...env, HQ_ENV: ENV, ...extra };
};
const LOG = path.join(ENV, `serve-${PORT}.log`);
const srvLog = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch { return ''; } };
// not --quiet: the log shows how often the area's start(ctx) ran
const logFd = fs.openSync(LOG, 'a');
const srv = spawnChild(process.execPath, [HQ, 'serve', String(PORT)], { env: childEnv({ HQ_CLAUDE_EXE: MOCK, MOCK_CLAUDE_LOG: path.join(ENV, 'mock.log'), HQ_FAKE_NOW_FILE: NOW_FILE, HQ_MODES_TICK_MS: '200' }), stdio: ['ignore', logFd, logFd], windowsHide: true, timeout: 300000 });
// origin: false sends a POST the way a script does (no Origin header); extra: more headers
function req(method, p, { token, body, origin = true, extra = {} } = {}) {
  const headers = { host: `${LOOPBACK}:${PORT}`, ...extra };
  if (token) headers['x-hq-token'] = token;
  const data = body === undefined ? null : JSON.stringify(body);
  if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, origin ? { origin: `http://localhost:${PORT}` } : {});
  return new Promise((resolve) => {
    const r = http.request({ host: LOOPBACK, port: PORT, method, path: p, headers, timeout: 30000 }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, text, json }); });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e) => resolve({ status: 0, text: e.message, json: null }));
    if (data) r.write(data);
    r.end();
  });
}
let up = false;
for (let i = 0; i < 120 && !up; i++) { up = (await req('GET', '/health')).status === 200; if (!up) await sleep(250); }
// the token: from the page the server serves (window.HQ_TOKEN in GET /), else this scratch server's own token file
let TOKEN = '';
if (up) { const page = await req('GET', '/'); TOKEN = (/window\.HQ_TOKEN\s*=\s*["']([^"']+)["']/.exec(page.text) || [])[1] || ''; }
if (!TOKEN || TOKEN === '__HQ_TOKEN__') { try { TOKEN = fs.readFileSync(path.join(RT, `token.${PORT}`), 'utf8').trim(); } catch { TOKEN = ''; } }
const refused = (s) => s === 401 || s === 403;
const get = () => req('GET', '/api/v2/modes', { token: TOKEN });
const post = (body) => req('POST', '/api/v2/modes', { token: TOKEN, body });
async function until(fn, ms = 5000) { for (let i = 0; i < ms / 100; i++) { if (await fn()) return true; await sleep(100); } return false; }

try {
  await t('the server starts on the scratch folder with the mock CLI, and its page carries a token', () => ok(up && TOKEN, `the server did not start: ${srvLog().slice(-400)}`));
  await t('without the token or with a bad one, GET and POST are refused (401 or 403) and nothing is written', async () => {
    const bad = 'x'.repeat(64);
    const got = [(await req('GET', '/api/v2/modes')).status, (await req('POST', '/api/v2/modes', { body: { active: 'night' } })).status, (await req('GET', '/api/v2/modes', { token: bad })).status, (await req('POST', '/api/v2/modes', { token: bad, body: { active: 'night' } })).status, (await req('POST', '/api/v2/modes', { token: bad, body: { active: 'night' }, origin: false })).status];
    ok(got.every(refused), `statuses ${got}`);
    ok(!fs.existsSync(MODES), 'a refused POST wrote the file');
  });
  await t('GET on a missing file: the defaults plus scheduleProblems, nothing else, and no file written', async () => {
    const r = await get();
    eq(r.status, 200);
    const { scheduleProblems, ...file } = r.json;
    eq(file, M.defaultModes());
    eq(scheduleProblems, {}, 'no schedule problems');
    ok(!('seen' in r.json) && !('applied' in r.json), `keys ${Object.keys(r.json)}`);
    ok(!fs.existsSync(MODES), 'GET created the file');
  });
  await t('the hook ran the modes start(ctx) exactly once after listening', async () => {
    ok(await until(() => /modes: start/.test(srvLog()), 3000), `no start line: ${srvLog().slice(-300)}`);
    await sleep(600);
    eq((srvLog().match(/modes: start/g) || []).length, 1, 'start lines');
  });
  let v = 1;
  await t('POST { active } switches, bumps the version, sets since and by, and logs one event; the dashboard is the user', async () => {
    let r = await post({ active: 'night' });
    eq([r.status, r.json.active, r.json.version, r.json.by, r.json.since], [200, 'night', 2, 'user', isoOf(wall('2027-01-12T12:00'))]);
    r = await post({ active: 'day', by: 'main' });
    eq([r.status, r.json.active, r.json.version, r.json.by], [200, 'day', 3, 'main']);
    eq(modeEvents().map((e) => e.text), ['Mode day -> night by user (version 2)', 'Mode night -> day by main (version 3)']);
    r = await post({ active: 'day' });
    eq([r.status, r.json.version, modeEvents().length], [200, 3, 2], 'the same mode: no bump, no event');
    v = 3;
  });
  await t('POST takes away as an alias for vacation in active and mode; the answer and the file keep the id vacation', async () => {
    let r = await post({ active: 'away' });
    eq([r.status, r.json.active, r.json.version, readJson(MODES).active], [200, 'vacation', ++v, 'vacation']);
    eq(modeEvents().at(-1).text, `Mode day -> away by user (version ${v})`);
    r = await post({ mode: 'away', fableNightlyCapPct: 35 });
    eq([r.status, r.json.version, r.json.modes.vacation.fableNightlyCapPct], [200, ++v, 35], 'mode away');
    r = await post({ active: 'vacation', mode: 'vacation', fableNightlyCapPct: 30 });
    eq([r.status, r.json.version, r.json.active, r.json.modes.vacation.fableNightlyCapPct], [200, ++v, 'vacation', 30], 'the id still works');
    r = await post({ active: 'day', by: 'main' });
    eq([r.status, r.json.active], [200, 'day']); v++;
  });
  await t('POST { mode, flags } merges the named flags only; the deploy flag is unknown (400) and writes nothing', async () => {
    let r = await post({ mode: 'day', flags: { browser: true } });
    eq([r.status, r.json.version, r.json.modes.day.flags], [200, ++v, { outsideProject: false, browser: true }]);
    r = await post({ mode: 'night', flags: { outsideProject: true } });
    eq([r.json.version, r.json.modes.night.flags, r.json.modes.day.flags.browser], [++v, { outsideProject: true, browser: false }, true]);
    const before = fs.readFileSync(MODES, 'utf8');
    for (const body of [{ mode: 'night', flags: { nightProdDeploys: true } }, { mode: 'day', flags: { browser: false, nightProdDeploys: false } }]) {
      r = await post(body);
      eq([r.status, r.json?.error], [400, 'unknown flag(s): nightProdDeploys (known: outsideProject, browser)'], JSON.stringify(body));
    }
    eq(fs.readFileSync(MODES, 'utf8'), before, 'the 400s wrote nothing');
  });
  await t('a file on disk that still has the deploy flag: GET answers 200 without it, and the next POST leaves it out', async () => {
    const hand = readJson(MODES);
    hand.modes.night.flags.nightProdDeploys = true;
    write(MODES, hand);
    let r = await get();
    eq([r.status, r.json.modes.night.flags], [200, { outsideProject: true, browser: false }]);
    r = await post({ mode: 'night', fableNightlyCapPct: 33 });
    eq([r.status, r.json.version], [200, ++v]);
    ok(!fs.readFileSync(MODES, 'utf8').includes('nightProdDeploys'), 'the flag is still on disk');
  });
  await t('POST { mode, projects }: any ids without context/projects.json, only known ids with it', async () => {
    let r = await post({ mode: 'night', projects: ['anything'] });
    eq([r.status, r.json.modes.night.projects], [200, ['anything']]); v++;
    write(path.join(ENV, 'context', 'projects.json'), [{ id: 'project-a', name: 'Project A' }, { id: 'project-b', name: 'Project B' }]);
    r = await post({ mode: 'night', projects: ['project-a', 'project-b'] });
    eq([r.status, r.json.version, r.json.modes.night.projects], [200, ++v, ['project-a', 'project-b']]);
    r = await post({ mode: 'away', projects: ['project-a', 'nope'] });
    eq(r.status, 400); ok(/unknown project id\(s\): nope/.test(r.json.error), r.json.error);
    write(path.join(ENV, 'context', 'projects.json'), { projects: [{ id: 'project-a' }, { id: 'project-c' }] });
    r = await post({ mode: 'away', projects: ['project-c'] });
    eq([r.status, r.json.modes.vacation.projects], [200, ['project-c']], 'the {projects: [...]} form'); v++;
    r = await post({ mode: 'away', projects: [] });
    eq([r.status, r.json.modes.vacation.projects], [200, []], 'an empty list'); v++;
  });
  await t('POST { mode, fableNightlyCapPct } takes 0 to 100', async () => {
    let r = await post({ mode: 'night', fableNightlyCapPct: 45 });
    eq([r.status, r.json.version, r.json.modes.night.fableNightlyCapPct], [200, ++v, 45]);
    r = await post({ mode: 'away', fableNightlyCapPct: 0 });
    eq([r.status, r.json.modes.vacation.fableNightlyCapPct], [200, 0]); v++;
    r = await post({ mode: 'away', fableNightlyCapPct: 100 });
    eq([r.status, r.json.modes.vacation.fableNightlyCapPct], [200, 100]); v++;
  });
  await t('POST { mode, maxWorkers, maxBrowserParts } for night and away, one version bump each, on disk at once', async () => {
    let r = await get();
    for (const k of ['night', 'vacation']) eq([r.json.modes[k].maxWorkers, r.json.modes[k].maxBrowserParts], [4, 1], k);
    ok(!('maxWorkers' in r.json.modes.day) && !('maxBrowserParts' in r.json.modes.day), 'day has no limits');
    r = await post({ mode: 'night', maxWorkers: 6 });
    eq([r.status, r.json.version, r.json.modes.night.maxWorkers, r.json.modes.night.maxBrowserParts, r.json.modes.vacation.maxWorkers], [200, ++v, 6, 1, 4]);
    eq(readJson(MODES).modes.night.maxWorkers, 6, 'in runtime/modes.json');
    r = await post({ mode: 'away', maxWorkers: 20, maxBrowserParts: 0 });
    eq([r.status, r.json.version, r.json.modes.vacation.maxWorkers, r.json.modes.vacation.maxBrowserParts], [200, ++v, 20, 0], 'both keys, one bump');
    r = await post({ mode: 'night', maxWorkers: 1, maxBrowserParts: 5 });
    eq([r.status, r.json.version, r.json.modes.night.maxWorkers, r.json.modes.night.maxBrowserParts], [200, ++v, 1, 5], 'the range ends');
    r = await post({ mode: 'night', maxWorkers: 1 });
    eq([r.status, r.json.version], [200, v], 'the same value: no bump');
    r = await post({ mode: 'night', maxWorkers: 4, maxBrowserParts: 1 });
    eq([r.status, r.json.version, r.json.modes.night.maxWorkers, r.json.modes.night.maxBrowserParts], [200, ++v, 4, 1], 'back to the defaults');
    eq(readJson(MODES).modes.vacation, { ...M.defaultModes().modes.vacation, fableNightlyCapPct: 100, maxWorkers: 20, maxBrowserParts: 0 }, 'away on disk');
  });
  await t('maxWorkers and maxBrowserParts are refused for day, out of range or not whole numbers, and write nothing', async () => {
    const before = fs.readFileSync(MODES, 'utf8');
    const cases = [
      [{ mode: 'day', maxWorkers: 4 }, /^maxWorkers applies to the night and away modes only, not day$/],
      [{ mode: 'day', maxBrowserParts: 1 }, /^maxBrowserParts applies to the night and away modes only, not day$/],
      [{ mode: 'day', flags: { browser: true }, maxWorkers: 2, maxBrowserParts: 0 }, /^maxWorkers, maxBrowserParts apply to the night and away modes only, not day$/],
      [{ maxWorkers: 4 }, /need a mode \(day, night, away\)/],
      [{ mode: 'night', maxWorkers: 0 }, /maxWorkers must be a whole number from 1 to 20, got 0/],
      [{ mode: 'night', maxWorkers: 21 }, /maxWorkers must be a whole number from 1 to 20/],
      [{ mode: 'away', maxWorkers: -1 }, /maxWorkers must be a whole number from 1 to 20/],
      [{ mode: 'night', maxWorkers: 2.5 }, /maxWorkers must be a whole number from 1 to 20/],
      [{ mode: 'night', maxWorkers: '4' }, /maxWorkers must be a whole number from 1 to 20, got "4"/],
      [{ mode: 'night', maxWorkers: null }, /maxWorkers must be a whole number from 1 to 20/],
      [{ mode: 'night', maxBrowserParts: -1 }, /maxBrowserParts must be a whole number from 0 to 5/],
      [{ mode: 'away', maxBrowserParts: 6 }, /maxBrowserParts must be a whole number from 0 to 5/],
      [{ mode: 'night', maxBrowserParts: 1.5 }, /maxBrowserParts must be a whole number from 0 to 5/],
      [{ mode: 'night', maxBrowserParts: true }, /maxBrowserParts must be a whole number from 0 to 5/],
      [{ mode: 'night', maxWorkers: 5, maxBrowserParts: 9 }, /maxBrowserParts must be a whole number/],
    ];
    for (const [body, re] of cases) {
      const r = await post(body);
      eq(r.status, 400, JSON.stringify(body));
      ok(typeof r.json?.error === 'string' && re.test(r.json.error), `${JSON.stringify(body)}: ${r.json?.error}`);
    }
    eq(fs.readFileSync(MODES, 'utf8'), before, 'the file after the 400s');
    eq((await get()).json.version, v, 'version unchanged');
  });
  await t('POST { mode, schedule } for night and away; partial edits merge', async () => {
    let r = await post({ mode: 'night', schedule: { enabled: true, start: '22:00', end: '06:00' } });
    eq([r.status, r.json.version, r.json.modes.night.schedule], [200, ++v, { enabled: true, start: '22:00', end: '06:00' }]);
    r = await post({ mode: 'night', schedule: { start: '23:30', end: '07:30' } });
    eq([r.status, r.json.modes.night.schedule], [200, { enabled: true, start: '23:30', end: '07:30' }]); v++;
    r = await post({ mode: 'away', schedule: { enabled: true, from: '2027-01-20', to: '2027-01-22' } });
    eq([r.status, r.json.modes.vacation.schedule], [200, { enabled: true, from: '2027-01-20', to: '2027-01-22' }]); v++;
    r = await post({ mode: 'away', schedule: { enabled: false } });
    eq([r.status, r.json.modes.vacation.schedule.from], [200, '2027-01-20']); v++;
  });
  await t('POST with several shapes at once is one write and one version bump; by main is recorded', async () => {
    const r = await post({ active: 'night', mode: 'night', flags: { browser: true }, fableNightlyCapPct: 20, by: 'main' });
    eq([r.status, r.json.version, r.json.active, r.json.by, r.json.modes.night.flags.browser, r.json.modes.night.fableNightlyCapPct], [200, ++v, 'night', 'main', true, 20]);
  });
  await t('POST answers with the same body as GET', async () => {
    const p = await post({ active: 'day' }); v++;
    const g = await get();
    eq(p.json, g.json);
    ok('scheduleProblems' in p.json && !('seen' in p.json), 'the POST answer');
  });
  await t('every POST that writes logs one event naming its actor: by, else the dashboard (Origin) as user, else unknown', async () => {
    const cap0 = (await get()).json.modes.vacation.fableNightlyCapPct;
    const step = async (body, opts = {}) => { const n = allEvents().length; const r = await req('POST', '/api/v2/modes', { token: TOKEN, body, ...opts }); return { r, ev: allEvents().slice(n) }; };
    const one = (s, by, to) => s.r.status === 200 && s.ev.length === 1 && s.ev[0].type === 'mode-updated' && new RegExp(`^Modes version \\d+ by ${by}, mode stays \\w+: modes\\.vacation\\.fableNightlyCapPct \\d+ -> ${to}$`).test(s.ev[0].text);
    let s = await step({ mode: 'away', fableNightlyCapPct: 41 });
    ok(one(s, 'user', 41), `from the dashboard (its Origin), no by: user: ${JSON.stringify(s.ev)}`);
    s = await step({ mode: 'away', fableNightlyCapPct: 42 }, { origin: false });
    ok(one(s, 'unknown', 42), `a script (no Origin), no by: unknown, never a silent user: ${JSON.stringify(s.ev)}`);
    s = await step({ mode: 'away', fableNightlyCapPct: 43, by: 'seat' }, { origin: false });
    ok(one(s, 'seat', 43), `by seat: ${JSON.stringify(s.ev)}`);
    s = await step({ mode: 'away', fableNightlyCapPct: 44 }, { origin: false, extra: { 'x-made-up': 'value-1' } });
    ok(one(s, 'unknown', 44), `another header and no Origin is unknown: ${JSON.stringify(s.ev)}`);
    s = await step({ mode: 'away', fableNightlyCapPct: 44, by: 'main' });
    eq([s.r.status, s.ev.length], [200, 0], 'a POST that changes nothing logs nothing');
    s = await step({ mode: 'away', fableNightlyCapPct: cap0, by: 'user' });
    ok(one(s, 'user', cap0), `back as it was, by user: ${JSON.stringify(s.ev)}`);
  });
  await t('every bad POST answers 400 with a message and writes nothing', async () => {
    const before = fs.readFileSync(MODES, 'utf8');
    const cases = [
      [{}, /nothing to change/],
      [[{ active: 'night' }], /JSON object/],
      [{ active: 'night', paused: { on: true } }, /unknown key\(s\): paused/],
      [{ active: 'night', colour: 'blue' }, /unknown key\(s\): colour/],
      [{ mode: 'away', poolReboot: { on: true } }, /^unknown key\(s\): poolReboot /],
      [{ mode: 'away', keepBusy: { datedUntil: '2027-01-30' } }, /^unknown key\(s\): keepBusy /],
      [{ mode: 'away', dailyReview: { maxFollowupsPerDay: 1 } }, /^unknown key\(s\): dailyReview /],
      [{ active: 'evening' }, /^active must be one of day, night, away$/],
      [{ active: 'Away' }, /^active must be one of day, night, away$/],
      [{ active: 'night', by: 'schedule' }, /^by must be user, main, seat$/],
      [{ active: 'night', by: 'someone' }, /^by must be user, main, seat$/],
      [{ active: 'night', by: 'unknown' }, /^by must be user, main, seat$/],
      [{ flags: { browser: true } }, /need a mode/],
      [{ mode: 'night' }, /nothing to change/],
      [{ mode: 'away' }, /^mode away has nothing to change/],
      [{ mode: 'noon', flags: { browser: true } }, /^mode must be one of day, night, away$/],
      [{ mode: 'day', schedule: { enabled: true } }, /day mode has only flags/],
      [{ mode: 'day', projects: [] }, /day mode has only flags/],
      [{ mode: 'day', fableNightlyCapPct: 10 }, /day mode has only flags/],
      [{ mode: 'night', schedule: { start: '24:00' } }, /^night schedule start must be HH:MM in 24-hour local time/],
      [{ mode: 'night', schedule: { end: '7:30' } }, /^night schedule end must be HH:MM in 24-hour local time/],
      [{ mode: 'night', schedule: { start: '23:60' } }, /start must be HH:MM/],
      [{ mode: 'night', schedule: { start: '07:30' } }, /^night schedule start must differ from end \(both 07:30\)$/],
      [{ mode: 'night', schedule: { start: '05:00', end: '05:00' } }, /^night schedule start and end must differ \(both 05:00\)$/],
      [{ mode: 'night', schedule: { enabled: 'yes' } }, /^night schedule enabled must be true or false$/],
      [{ mode: 'night', schedule: { from: '2027-01-20' } }, /^unknown night schedule key\(s\): from/],
      [{ mode: 'night', schedule: {} }, /schedule is empty/],
      [{ mode: 'night', schedule: 'tonight' }, /schedule must be an object/],
      [{ mode: 'away', schedule: { start: '23:00' } }, /^unknown away schedule key\(s\): start/],
      [{ mode: 'away', schedule: { enabled: 'yes' } }, /^away schedule enabled must be true or false$/],
      [{ mode: 'vacation', schedule: { from: '2027-13-01' } }, /^away schedule from must be YYYY-MM-DD/],
      [{ mode: 'away', schedule: { to: 'next week' } }, /^away schedule to must be YYYY-MM-DD/],
      [{ mode: 'away', schedule: { from: '2027-01-23' } }, /^away schedule to must be after from$/],
      [{ mode: 'away', schedule: { enabled: true, to: null } }, /^an enabled away schedule needs both from and to$/],
      [{ mode: 'night', flags: { wifi: true } }, /unknown flag\(s\): wifi/],
      [{ mode: 'night', flags: { browser: 'on' } }, /flag browser must be true or false/],
      [{ mode: 'night', flags: {} }, /flags must be an object/],
      [{ mode: 'night', flags: ['browser'] }, /flags must be an object/],
      [{ mode: 'night', projects: 'project-a' }, /projects must be an array/],
      [{ mode: 'night', projects: ['project-a', 7] }, /projects must be an array/],
      [{ mode: 'night', projects: ['project-a', 'project-a'] }, /duplicate project id\(s\): project-a/],
      [{ mode: 'night', projects: ['ghost'] }, /unknown project id\(s\): ghost/],
      [{ mode: 'night', fableNightlyCapPct: -1 }, /from 0 to 100/],
      [{ mode: 'night', fableNightlyCapPct: 101 }, /from 0 to 100/],
      [{ mode: 'night', fableNightlyCapPct: '50' }, /from 0 to 100/],
    ];
    for (const [body, re] of cases) {
      const r = await post(body);
      eq(r.status, 400, JSON.stringify(body));
      ok(typeof r.json?.error === 'string' && re.test(r.json.error), `${JSON.stringify(body)}: ${r.json?.error}`);
    }
    eq(fs.readFileSync(MODES, 'utf8'), before, 'the file after the 400s');
    const raw = await new Promise((resolve) => {
      const r = http.request({ host: LOOPBACK, port: PORT, method: 'POST', path: '/api/v2/modes', headers: { host: `${LOOPBACK}:${PORT}`, 'x-hq-token': TOKEN, 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
      r.on('error', () => resolve(0)); r.end('{not json');
    });
    eq(raw, 400, 'a body that is not JSON');
  });
  await t('GET reads no marker files: files under runtime/mode-seen change nothing in the answer', async () => {
    const g0 = (await get()).json;
    for (const id of ['worker-1', 'worker-2']) write(path.join(RT, 'mode-seen', `${id}.json`), { version: g0.version, time: isoOf(wall('2027-01-12T11:00')) });
    const g1 = (await get()).json;
    eq(g1, g0);
    ok(!('seen' in g1) && !('applied' in g1), 'no seen or applied');
  });
  await t('a hand-edited night start equal to its end no longer breaks POST; only a POST that sets it answers 400, naming the field', async () => {
    const hand = readJson(MODES);
    eq(hand.modes.night.schedule, { enabled: true, start: '23:30', end: '07:30' }, 'precondition');
    hand.modes.night.schedule.end = '23:30';   // a hand edit of the file
    write(MODES, hand);
    const v0 = hand.version, browser0 = hand.modes.night.flags.browser;
    let r = await get();
    eq(r.status, 200, 'GET');
    ok(/^night schedule start and end are both 23:30: an empty window/.test(r.json.scheduleProblems?.night || ''), `GET scheduleProblems ${JSON.stringify(r.json.scheduleProblems)}`);
    // other fields and other modes go through, one bump each, the hand edit kept
    r = await post({ mode: 'night', flags: { browser: !browser0 } });
    eq([r.status, r.json.version, r.json.modes.night.flags.browser, r.json.modes.night.schedule.end], [200, v0 + 1, !browser0, '23:30'], `night flags (${r.json?.error})`);
    r = await post({ mode: 'away', fableNightlyCapPct: 50 });
    eq([r.status, r.json.version, r.json.modes.vacation.fableNightlyCapPct], [200, v0 + 2, 50], `away cap (${r.json?.error})`);
    r = await post({ mode: 'night', projects: ['project-a'], fableNightlyCapPct: 25 });
    eq([r.status, r.json.version, r.json.modes.night.fableNightlyCapPct], [200, v0 + 3, 25], `night cap (${r.json?.error})`);
    ok(r.json.scheduleProblems?.night, 'the POST answer shows the reason too');
    // the dashboard sends the whole schedule back with enabled changed: start and end unchanged, so fine
    r = await post({ mode: 'night', schedule: { enabled: false, start: '23:30', end: '23:30' } });
    eq([r.status, r.json.version, r.json.modes.night.schedule], [200, v0 + 4, { enabled: false, start: '23:30', end: '23:30' }], `schedule echo (${r.json?.error})`);
    const before = fs.readFileSync(MODES, 'utf8');
    r = await post({ mode: 'night', schedule: { start: '07:30', end: '07:30' } });
    eq([r.status, r.json?.error], [400, 'night schedule start and end must differ (both 07:30)'], 'set equal');
    eq(fs.readFileSync(MODES, 'utf8'), before, 'nothing written');
    r = await post({ mode: 'night', schedule: { enabled: true, start: '23:30', end: '23:30' }, flags: { browser: browser0 } });
    eq(r.status, 200, `the same start and end sent back (${r.json?.error})`);
    // the server's schedule check on the empty window: no switch, no failure
    await sleep(600);
    eq((await get()).json.active, 'day', 'no switch');
    ok(!/schedule check failed/.test(srvLog()), `schedule check failed: ${srvLog().slice(-300)}`);
    // fix it: a different end clears the reason; then setting it equal again answers 400 for that field only
    r = await post({ mode: 'night', schedule: { end: '07:30' } });
    eq([r.status, r.json.modes.night.schedule, r.json.scheduleProblems], [200, { enabled: true, start: '23:30', end: '07:30' }, {}], `fixed (${r.json?.error})`);
    const fixed = fs.readFileSync(MODES, 'utf8');
    r = await post({ mode: 'night', schedule: { end: '23:30' } });
    eq([r.status, r.json?.error], [400, 'night schedule end must differ from start (both 23:30)'], 'end set equal');
    r = await post({ mode: 'night', schedule: { start: '07:30' } });
    eq([r.status, r.json?.error], [400, 'night schedule start must differ from end (both 07:30)'], 'start set equal');
    eq(fs.readFileSync(MODES, 'utf8'), fixed, 'the 400s wrote nothing');
    eq(readJson(MODES).modes.night.flags.browser, browser0, 'the flag back as it was');
  });
  await t('the server switches on the schedule as the fake clock crosses the local 23:30 and 07:30', async () => {
    eq((await get()).json.active, 'day', 'day before the window');
    const n0 = modeEvents().length;
    setNow('2027-01-12T23:45');
    ok(await until(async () => (await get()).json.active === 'night'), 'no switch to night');
    eq((await get()).json.by, 'schedule');
    setNow('2027-01-13T02:00');
    await sleep(600);
    eq((await get()).json.active, 'night', 'after midnight');
    setNow('2027-01-13T07:35');
    ok(await until(async () => (await get()).json.active === 'day'), 'no switch to day');
    eq(modeEvents().slice(n0).map((e) => e.text.replace(/ \(version \d+\)/, '')), ['Mode day -> night by schedule', 'Mode night -> day by schedule']);
    ok(/modes: schedule switched day -> night/.test(srvLog()) && /modes: schedule switched night -> day/.test(srvLog()), 'the server log names both switches');
  });
  await t('paths the modes module does not own answer 404, the old keep-busy path included', async () => {
    for (const [m, p] of [['GET', '/api/v2/modes/x'], ['POST', '/api/v2/modes/x'], ['DELETE', '/api/v2/modes'], ['GET', '/api/v2/modesx'], ['GET', '/api/v2/other'], ['GET', '/api/v2/modes/vacation-busy'], ['POST', '/api/v2/modes/vacation-busy']]) {
      const r = await req(m, p, { token: TOKEN, body: m === 'POST' ? { active: 'night' } : undefined });
      eq(r.status, 404, `${m} ${p}`);
    }
  });
} finally {
  killTree(srv);   // only the child this suite started, by its own record
  try { fs.closeSync(logFd); } catch {}
}

await sleep(800);
console.log(`\nmodes: ${pass} pass, ${fail} fail`);
process.exit(fail);
