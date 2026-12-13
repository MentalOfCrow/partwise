#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/local-time.mjs: local time for every server time (tools/lib/local-time.mjs). The zone is read at run
// time: the user config's timeZone key when Intl accepts it, else the process zone, which follows a TZ variable.
//
// It loads tools/lib/local-time.mjs (and tools/lib/config.mjs for USER_CONFIG and loadConfig) only, after it drops the
// Claude Code and partwise variables from its env (CLAUDE_*, HQ, HQ_*, MOCK_*) and points HQ_ENV at its own scratch
// state folder, so config.mjs never reads the user's config file. To run under a zone it re-runs itself as a child
// process (--child) with a TZ variable; the child inherits the scratch HQ_ENV and prints one JSON line of facts. The
// only file written is one made-up config file in the scratch folder. Every zone is a made-up whole-hour Etc zone built
// from pieces at run time; no real place's zone is named anywhere in this file.
//   A. two made-up zones, one instant: each child run prints its own zone's local stamp, day, clock, offset and parts,
//      matching hand-written values and Date's own local getters; the two runs differ; the { zone } option gives the
//      same in this process; at = now follows the process zone
//   B. the timeZone config key wins over TZ: the loader keeps it from a config file, a child under one TZ with the key
//      set prints the key's zone, read on every call (the key removed: TZ again; a value Intl rejects: TZ); the
//      { zone } option wins over the key
//   C. taskIdStamp follows the zone: its digits are the local stamp's, in every whole-hour zone
//   D. an old task id parses through taskIdWindow, and its window holds the instant it was made under any zone, the
//      zones furthest ahead and behind landing on its two edges; anything not of the id shape gives null
//   E. zoneLabel gives 2 to 5 capital letters or 'local'
//   F. localToMs, nextLocalMs and dayStartMs round-trip with localParts, across midnight and the year end too
//   G. the contract: exactly the export names and arities, '' and NaN for an invalid at, and no literal zone in the
//      module
// Not here: the daylight-saving gap and repeated-hour picks of localToMs and nextLocalMs. Whole-hour Etc zones have no
// daylight saving, and they are the only zones a test here may name.
//
// Run: node tests/core/local-time.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "local-time: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const CHILD = process.argv[2] === '--child';
const KEEP = process.argv.includes('--keep');
let SCRATCH = '';
if (!CHILD) {
  const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
  SCRATCH = scratchDir('local-time', { keep: () => KEEP });
  const ENV = path.join(SCRATCH, 'state');
  const inside = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
  if (inside(ENV, ROOT)) { console.log('FAIL  the scratch state folder is inside the repo'); process.exit(1); }
  fs.mkdirSync(ENV, { recursive: true });
  for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
  process.env.HQ_ENV = ENV;
  process.env.HQ_REAL_ENV = ROOT;
}
const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const LT = await mod('tools/lib/local-time.mjs');
const CFG = await mod('tools/lib/config.mjs');

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const json = (v) => JSON.stringify(v);
// A made-up whole-hour zone `ahead` hours ahead of offset zero. The Etc names count the other way round, so the sign
// flips. Built from pieces, so this file holds no zone id.
const ETC = ['Et', 'c/'].join('');
const ZERO_WORD = ['G', 'MT'].join('');
const zoneAt = (ahead) => `${ETC}${ZERO_WORD}${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
const ALL_AHEAD = Array.from({ length: 27 }, (_, i) => i - 12);   // -12 .. +14: every whole-hour Etc zone
const REJECTED = 'not-a-zone';
const pad = (n, w = 2) => String(n).padStart(w, '0');
// Date's own reading of the process zone: an oracle independent of the module
const dateStamp = (t) => { const d = new Date(t); return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateParts = (t) => { const d = new Date(t); return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds(), wd: d.getDay() }; };

// ---------- child mode: node local-time.mjs --child <at ms> [--cfg <zone>] ----------
if (CHILD) {
  const at = Number(process.argv[3]);
  const cfgAt = process.argv.indexOf('--cfg');
  const facts = () => ({
    zone: LT.zoneOf(), stamp: LT.localStamp(at), day: LT.localDay(at), clock: LT.localClock(at), offset: LT.offsetMs(at),
    label: LT.zoneLabel(at), id: LT.taskIdStamp(at), parts: LT.localParts(at),
  });
  const out = { intl: Intl.DateTimeFormat().resolvedOptions().timeZone, dateStamp: dateStamp(at), dateOffset: -new Date(at).getTimezoneOffset() * MIN, dateParts: dateParts(at) };
  const before = Date.now();
  const nowStamp = LT.localStamp(), nowId = LT.taskIdStamp(), nowLabel = LT.zoneLabel();
  const after = Date.now();
  out.now = { stamp: nowStamp, id: nowId, label: nowLabel, oracle: [dateStamp(before), dateStamp(after)] };
  if (cfgAt > 0) {
    CFG.USER_CONFIG[LT.ZONE_KEY] = process.argv[cfgAt + 1];
    out.withKey = facts();
    delete CFG.USER_CONFIG[LT.ZONE_KEY];
    out.keyRemoved = facts();
    CFG.USER_CONFIG[LT.ZONE_KEY] = REJECTED;
    out.keyRejected = facts();
    delete CFG.USER_CONFIG[LT.ZONE_KEY];
  } else out.plain = facts();
  console.log(`CHILD ${json(out)}`);
  process.exit(0);
}

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
// one child run under a TZ variable; its JSON facts, or { error }
function runUnder(tz, at, cfgZone) {
  const args = [SELF, '--child', String(at), ...(cfgZone ? ['--cfg', cfgZone] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('CHILD '));
  if (r.status !== 0 || !line) return { error: `exit ${r.status}: ${String(r.stderr || r.error?.message || '').slice(0, 400)}` };
  return JSON.parse(line.slice(6));
}

// The fixed instant: 2026-03-14 21:45:30 at offset zero, a Saturday. Zone A is 5 hours behind zero, zone B 9 ahead.
const T = Date.parse('2026-03-14T21:45:30Z');
const ZA = zoneAt(-5), ZB = zoneAt(9);
const WANT = {
  [ZA]: { stamp: '2026-03-14 16:45', day: '2026-03-14', clock: '16:45', offset: -5 * HOUR, id: '20260314-1645', parts: { y: 2026, mo: 3, d: 14, h: 16, mi: 45, s: 30, wd: 6 } },
  [ZB]: { stamp: '2026-03-15 06:45', day: '2026-03-15', clock: '06:45', offset: 9 * HOUR, id: '20260315-0645', parts: { y: 2026, mo: 3, d: 15, h: 6, mi: 45, s: 30, wd: 0 } },
};
const same = (f, w) => f && f.stamp === w.stamp && f.day === w.day && f.clock === w.clock && f.offset === w.offset && f.id === w.id && json(f.parts) === json(w.parts);
const RUN = {};

// =====================================================================
await section('A. two made-up zones, one instant: each run prints its own local times', async () => {
  RUN[ZA] = runUnder(ZA, T);
  RUN[ZB] = runUnder(ZB, T);
  for (const [z, label] of [[ZA, 'zone A (5 h behind)'], [ZB, 'zone B (9 h ahead)']]) {
    const r = RUN[z];
    check(`${label}: the child ran, its process zone is the TZ given and zoneOf() returns it`, !r.error && r.intl === z && r.plain?.zone === z, json(r.error || { intl: r.intl, zone: r.plain?.zone }));
    check(`${label}: localStamp, localDay, localClock and offsetMs are that zone's own`, same(r.plain, WANT[z]), json(r.plain));
    check(`${label}: they match Date's own local reading and its zone offset in that process`, r.plain?.stamp === r.dateStamp && r.plain?.offset === r.dateOffset && json(r.plain?.parts) === json(r.dateParts), json([r.dateStamp, r.dateOffset, r.dateParts]));
    check(`${label}: at = now follows the process zone (localStamp() is Date's local time then)`, r.now && r.now.oracle.includes(r.now.stamp) && r.now.oracle.map((s) => s.replace(/[-: ]/g, '').replace(/^(\d{8})/, '$1-')).includes(r.now.id), json(r.now));
  }
  const a = RUN[ZA].plain || {}, b = RUN[ZB].plain || {};
  check('the two runs print different stamps, days, clocks, offsets and ids for one instant', a.stamp && b.stamp && a.stamp !== b.stamp && a.day !== b.day && a.clock !== b.clock && a.offset !== b.offset && a.id !== b.id, json([a, b]));
  for (const z of [ZA, ZB]) {
    const here = { stamp: LT.localStamp(T, { zone: z }), day: LT.localDay(T, { zone: z }), clock: LT.localClock(T, { zone: z }), offset: LT.offsetMs(T, { zone: z }), id: LT.taskIdStamp(T, { zone: z }), parts: LT.localParts(T, { zone: z }) };
    check(`in this process the { zone } option gives the same as the run under ${z === ZA ? 'zone A' : 'zone B'}`, same(here, WANT[z]), json(here));
  }
  const forms = [T, new Date(T), new Date(T).toISOString()].map((at) => LT.localStamp(at, { zone: ZB }));
  check('at as ms, a Date or an ISO string gives the same stamp', forms.every((s) => s === WANT[ZB].stamp), json(forms));
});

await section('B. the timeZone config key wins over TZ', async () => {
  check('ZONE_KEY is timeZone', LT.ZONE_KEY === 'timeZone');
  const file = path.join(SCRATCH, 'partwise.local.json');
  fs.writeFileSync(file, json({ displayName: 'test', [LT.ZONE_KEY]: ZA }));
  const loaded = CFG.loadConfig({ file });
  check('the config loader keeps the timeZone key from a config file, and zoneOf({ cfg }) returns it', loaded[LT.ZONE_KEY] === ZA && LT.zoneOf({ cfg: loaded }) === ZA, json(loaded));
  const r = runUnder(ZB, T, ZA);
  check('a child under zone B with the config key set to zone A: zoneOf() is zone A, and every helper prints zone A\'s times', !r.error && r.intl === ZB && r.withKey?.zone === ZA && same(r.withKey, WANT[ZA]), json(r.error || r.withKey));
  check('the key is read on every call: removed again in the same process, the helpers print zone B\'s times', r.keyRemoved?.zone === ZB && same(r.keyRemoved, WANT[ZB]), json(r.keyRemoved));
  check('a key value Intl rejects is passed over for the process zone', r.keyRejected?.zone === ZB && same(r.keyRejected, WANT[ZB]), json(r.keyRejected));
  const proc = Intl.DateTimeFormat().resolvedOptions().timeZone;
  check('zoneOf in this process: the key as given, trimmed; a rejected value, an empty one, a non-string, no key or no cfg give the process zone', LT.zoneOf({ cfg: { timeZone: ZA } }) === ZA && LT.zoneOf({ cfg: { timeZone: `  ${ZA} ` } }) === ZA && [{ timeZone: REJECTED }, { timeZone: '' }, { timeZone: 7 }, {}, null].every((cfg) => LT.zoneOf({ cfg }) === proc) && LT.zoneOf() === proc, json(LT.zoneOf({ cfg: { timeZone: REJECTED } })));
  const had = Object.prototype.hasOwnProperty.call(CFG.USER_CONFIG, LT.ZONE_KEY);
  CFG.USER_CONFIG[LT.ZONE_KEY] = ZB;
  try {
    check('USER_CONFIG\'s key is the default cfg: with it set to zone B, zoneOf() and localStamp(at) follow zone B', LT.zoneOf() === ZB && LT.localStamp(T) === WANT[ZB].stamp, json([LT.zoneOf(), LT.localStamp(T)]));
    check('the { zone } option wins over the key for that one call, and the next call is back on the key', LT.localStamp(T, { zone: ZA }) === WANT[ZA].stamp && LT.localStamp(T) === WANT[ZB].stamp);
    check('a { zone } option Intl rejects is passed over for the key', LT.localStamp(T, { zone: REJECTED }) === WANT[ZB].stamp && LT.offsetMs(T, { zone: '' }) === WANT[ZB].offset);
  } finally { if (!had) delete CFG.USER_CONFIG[LT.ZONE_KEY]; }
});

await section('C. taskIdStamp follows the zone', async () => {
  check('C1 under zone A and zone B the child runs stamp different ids, each its own local time', RUN[ZA].plain?.id === WANT[ZA].id && RUN[ZB].plain?.id === WANT[ZB].id, json([RUN[ZA].plain?.id, RUN[ZB].plain?.id]));
  const bad = ALL_AHEAD.filter((h) => { const z = zoneAt(h); const id = LT.taskIdStamp(T, { zone: z }); return !/^\d{8}-\d{4}$/.test(id) || id !== LT.localStamp(T, { zone: z }).replace(/-/g, '').replace(':', '').replace(' ', '-'); });
  check('in every whole-hour zone the id head is YYYYMMDD-HHMM with the local stamp\'s digits', bad.length === 0, json(bad));
  const ids = new Set(ALL_AHEAD.map((h) => LT.taskIdStamp(T, { zone: zoneAt(h) })));
  check('one instant gives as many ids as there are whole-hour offsets (27)', ids.size === ALL_AHEAD.length, json(ids.size));
  const fresh = `${LT.taskIdStamp(T, { zone: ZA })}-a1b2`, w = LT.taskIdWindow(fresh);
  check('a new id parses back: its wall time is zone A\'s clock digits, and its window holds the minute it was made', w && w.wall === Date.parse('2026-03-14T16:45:00Z') && w.earliest <= T - (T % MIN) && T - (T % MIN) <= w.latest, json(w));
});

await section('D. an old id parses, and its window holds the instant it was made under any zone', async () => {
  const OLD = '20261015-0930-a1b2';
  const w = LT.taskIdWindow(OLD);
  const wall = Date.parse('2026-10-15T09:30:00Z');
  check('an old id parses: wall is its digits at offset zero, earliest 14 h before, latest 12 h after', w && w.wall === wall && w.earliest === wall - 14 * HOUR && w.latest === wall + 12 * HOUR && json(Object.keys(w)) === json(['wall', 'earliest', 'latest']), json(w));
  check('the /n form, an upper-case tail and a leap day parse too', json(LT.taskIdWindow(`${OLD}/3`)) === json(w) && LT.taskIdWindow('20261015-0930-A1B2')?.wall === wall && LT.taskIdWindow('20280229-2359-ffff')?.wall === Date.parse('2028-02-29T23:59:00Z'));
  const outside = [];
  const made = [];
  for (const h of ALL_AHEAD) {
    const z = zoneAt(h);
    const t = LT.localToMs({ y: 2026, mo: 10, d: 15, h: 9, mi: 30 }, { zone: z });
    made.push(t);
    if (!(w.earliest <= t && t <= w.latest) || LT.taskIdStamp(t, { zone: z }) !== OLD.slice(0, 13)) outside.push([h, t]);
  }
  check('for every whole-hour zone, the instant the id was made there lies in the window, and that zone stamps that id then', outside.length === 0, json(outside));
  check('the zone furthest ahead (+14 h) lands on earliest and the one furthest behind (-12 h) on latest', made[ALL_AHEAD.indexOf(14)] === w.earliest && made[ALL_AHEAD.indexOf(-12)] === w.latest, json([made[ALL_AHEAD.indexOf(14)] - w.earliest, made[ALL_AHEAD.indexOf(-12)] - w.latest]));
  const minuteSpread = Array.from({ length: 40 }, (_, i) => Date.parse('2026-01-01T00:00:00Z') + i * 9 * DAY + i * 37 * MIN);
  const miss = [];
  for (const t of minuteSpread) for (const h of ALL_AHEAD) { const win = LT.taskIdWindow(`${LT.taskIdStamp(t, { zone: zoneAt(h) })}-0f0f`); if (!win || t < win.earliest || t > win.latest) miss.push([t, h]); }
  check('40 minute-aligned instants across a year, stamped in each of the 27 zones: every window holds its instant', miss.length === 0, json(miss.slice(0, 5)));
  const notIds = ['20261315-0930-a1b2', '20260230-0930-a1b2', '20270229-0930-a1b2', '20261015-2400-a1b2', '20261015-0960-a1b2', '20261000-0930-a1b2', '20261015-0930', '20261015-0930-a1b', '20261015-0930-a1b2-p1', '20261015-0930-a1b2/', '20261015-0930-a1b2/x', ` ${OLD}`, `${OLD} `, '2026-10-15-0930-a1b2', 'x', '', null, undefined, 20261015, {}];
  check('anything not of the id shape, or with a date or time that cannot be, gives null', notIds.every((id) => LT.taskIdWindow(id) === null), json(notIds.filter((id) => LT.taskIdWindow(id) !== null)));
});

await section('E. zoneLabel gives capital letters or local', async () => {
  check('a made-up zone whose short name is no word gives local (zone A here and in its child run)', LT.zoneLabel(T, { zone: ZA }) === 'local' && RUN[ZA].plain?.label === 'local' && RUN[ZA].now?.label === 'local', json([LT.zoneLabel(T, { zone: ZA }), RUN[ZA].plain?.label]));
  check('the zero-offset whole-hour zone gives its short name in capital letters', LT.zoneLabel(T, { zone: zoneAt(0) }) === ZERO_WORD, json(LT.zoneLabel(T, { zone: zoneAt(0) })));
  const labels = ALL_AHEAD.map((h) => LT.zoneLabel(T, { zone: zoneAt(h) }));
  check('every whole-hour zone gives 2 to 5 capital letters or local', labels.every((l) => /^[A-Z]{2,5}$/.test(l) || l === 'local'), json(labels));
  check('at defaults to now; an invalid at gives an empty string', /^([A-Z]{2,5}|local)$/.test(LT.zoneLabel()) && LT.zoneLabel('not a time') === '' && LT.zoneLabel(NaN) === '');
});

await section('F. localToMs, nextLocalMs and dayStartMs round-trip', async () => {
  const instants = [Date.parse('2026-03-14T21:45:00Z'), Date.parse('2026-12-31T23:59:00Z'), Date.parse('2027-01-01T00:00:00Z'), Date.parse('2028-02-29T12:01:00Z'), Date.parse('2026-06-30T04:59:00Z')];
  const bad = [];
  for (const h of ALL_AHEAD) for (const t of instants) { const z = zoneAt(h); if (LT.localToMs(LT.localParts(t, { zone: z }), { zone: z }) !== t) bad.push([h, t]); }
  check('F1 localToMs(localParts(t)) is t again, for 5 minute-aligned instants (two at the year end) in all 27 zones', bad.length === 0, json(bad.slice(0, 5)));
  const walls = [{ y: 2026, mo: 1, d: 1, h: 0, mi: 0 }, { y: 2026, mo: 12, d: 31, h: 23, mi: 59 }, { y: 2028, mo: 2, d: 29, h: 12, mi: 30 }];
  const back = walls.map((w) => { const p = LT.localParts(LT.localToMs(w, { zone: ZB }), { zone: ZB }); return { y: p.y, mo: p.mo, d: p.d, h: p.h, mi: p.mi }; });
  check('F2 localParts(localToMs(wall)) is the wall time again (midnight, the last minute of a year, a leap day)', json(back) === json(walls), json(back));
  check('F3 h and mi default to 0: localToMs({ y, mo, d }) is that local day\'s midnight', LT.localToMs({ y: 2026, mo: 3, d: 15 }, { zone: ZB }) === Date.parse('2026-03-14T15:00:00Z'));
  check('F4 fields past their range roll over: d 32 is the next month\'s 1st, mo 13 next January, mi 60 the next hour', LT.localToMs({ y: 2026, mo: 1, d: 32 }, { zone: ZA }) === LT.localToMs({ y: 2026, mo: 2, d: 1 }, { zone: ZA }) && LT.localToMs({ y: 2026, mo: 13, d: 1 }, { zone: ZA }) === LT.localToMs({ y: 2027, mo: 1, d: 1 }, { zone: ZA }) && LT.localToMs({ y: 2026, mo: 12, d: 31, h: 23, mi: 60 }, { zone: ZA }) === LT.localToMs({ y: 2027, mo: 1, d: 1 }, { zone: ZA }));
  // zone A: 23:50 local on 2026-03-14 is 04:50 the next day at offset zero
  const late = LT.localToMs({ y: 2026, mo: 3, d: 14, h: 23, mi: 50 }, { zone: ZA });
  const n1 = LT.nextLocalMs(late, 0, 10, { zone: ZA });
  check('F5 across midnight: at 23:50 local, the next 00:10 is 20 minutes later, on the next local day', late === Date.parse('2026-03-15T04:50:00Z') && n1 === late + 20 * MIN && LT.localClock(n1, { zone: ZA }) === '00:10' && LT.localDay(n1, { zone: ZA }) === '2026-03-15', json([late, n1]));
  const early = LT.localToMs({ y: 2026, mo: 3, d: 15, h: 0, mi: 10 }, { zone: ZA });
  const n2 = LT.nextLocalMs(early, 23, 50, { zone: ZA }), n3 = LT.nextLocalMs(early, 0, 5, { zone: ZA }), n4 = LT.nextLocalMs(early, 0, 10, { zone: ZA });
  check('F6 a later time today stays today; an earlier time is tomorrow; the time now itself is tomorrow (strictly after now)', n2 === early + 23 * HOUR + 40 * MIN && LT.localDay(n2, { zone: ZA }) === '2026-03-15' && n3 === early + DAY - 5 * MIN && LT.localDay(n3, { zone: ZA }) === '2026-03-16' && n4 === early + DAY, json([n2 - early, n3 - early, n4 - early]));
  const hits = [];
  for (const h of ALL_AHEAD) { const z = zoneAt(h); for (const [hh, mm] of [[0, 0], [7, 30], [23, 59]]) { const n = LT.nextLocalMs(T, hh, mm, { zone: z }); if (!(n > T && n - T <= DAY && LT.localClock(n, { zone: z }) === `${pad(hh)}:${pad(mm)}`)) hits.push([h, hh, mm, n]); } }
  check('F7 in all 27 zones, nextLocalMs(now, h, mi) is after now, within a day, and its local clock reads h:mi', hits.length === 0, json(hits.slice(0, 5)));
  const starts = [];
  for (const h of ALL_AHEAD) { const z = zoneAt(h); for (const t of [T, late, early]) { const s = LT.dayStartMs(t, { zone: z }); if (!(s <= t && t < s + DAY && LT.localStamp(s, { zone: z }) === `${LT.localDay(t, { zone: z })} 00:00`)) starts.push([h, t, s]); } }
  check('F8 dayStartMs(t) is the local midnight that starts t\'s day: at or before t, under a day before it, stamped 00:00 that day', starts.length === 0, json(starts.slice(0, 5)));
  check('F9 dayStartMs for zone A: 23:50 local starts at 05:00 offset zero the same local day; 00:10 local at 05:00 the next', LT.dayStartMs(late, { zone: ZA }) === Date.parse('2026-03-14T05:00:00Z') && LT.dayStartMs(early, { zone: ZA }) === Date.parse('2026-03-15T05:00:00Z'));
  const nan = [LT.localToMs({ y: 2026, mo: 1, d: 1.5 }), LT.localToMs({ y: 2026, mo: 1 }), LT.localToMs({}), LT.localToMs({ y: '2026', mo: 1, d: 1 }), LT.nextLocalMs(T, 24, 0), LT.nextLocalMs(T, 0, 60), LT.nextLocalMs(T, -1, 0), LT.nextLocalMs(T, 1.5, 0), LT.nextLocalMs('not a time', 1, 0), LT.nextLocalMs(undefined, 1, 0), LT.dayStartMs('not a time'), LT.dayStartMs(undefined)];
  check('F10 bad input gives NaN: a part day, a missing day, a string year, an hour or minute out of range, an invalid now or at', nan.every(Number.isNaN), json(nan));
});

await section('G. the contract', async () => {
  const NAMES = ['ZONE_KEY', 'dayStartMs', 'localClock', 'localDay', 'localParts', 'localStamp', 'localToMs', 'nextLocalMs', 'offsetMs', 'taskIdStamp', 'taskIdWindow', 'zoneLabel', 'zoneOf'];
  check('exactly the contract names are exported', json(Object.keys(LT).sort()) === json(NAMES), json(Object.keys(LT).sort()));
  const arity = { zoneOf: 0, zoneLabel: 0, offsetMs: 1, localParts: 1, localStamp: 0, localDay: 1, localClock: 1, localToMs: 0, nextLocalMs: 3, dayStartMs: 1, taskIdStamp: 0, taskIdWindow: 1 };
  check('the arities: at defaults to now in zoneLabel, localStamp and taskIdStamp only; nextLocalMs takes now, h and mi', Object.entries(arity).every(([n, k]) => typeof LT[n] === 'function' && LT[n].length === k), json(Object.fromEntries(Object.keys(arity).map((n) => [n, LT[n]?.length]))));
  const bads = ['not a time', NaN, Infinity, undefined, null, new Date('x'), {}, '', 9e15];
  const strs = [LT.localStamp, LT.localDay, LT.localClock, LT.taskIdStamp, LT.zoneLabel].flatMap((f) => bads.filter((b) => b !== undefined || ![LT.localStamp, LT.taskIdStamp, LT.zoneLabel].includes(f)).map((b) => f(b, { zone: ZA })));
  check('an invalid at gives an empty string from the string helpers (undefined where at has no default)', strs.every((s) => s === ''), json(strs));
  const nums = [LT.offsetMs, LT.dayStartMs].flatMap((f) => bads.map((b) => f(b, { zone: ZA })));
  const parts = LT.localParts('not a time');
  check('an invalid at gives NaN from the number helpers, and NaN in every field of localParts', nums.every(Number.isNaN) && json(Object.keys(parts)) === json(['y', 'mo', 'd', 'h', 'mi', 's', 'wd']) && Object.values(parts).every(Number.isNaN), json([nums, parts]));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'local-time.mjs'), 'utf8');
  const imports = src.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
  check('the module imports USER_CONFIG from ./config.mjs and nothing else, and has no dynamic import', json(imports) === json(["import { USER_CONFIG } from './config.mjs';"]) && !/\bimport\(/.test(src), json(imports));
  const zoneIdLiteral = /['"`][A-Za-z]+\/[A-Za-z0-9_+-]+['"`]/;
  const zoneWord = new RegExp(`\\b(${ZERO_WORD}|${['U', 'TC'].join('')})\\b`);
  const offsetText = /[+-]\d{1,2}:\d{2}\b|\btimeZone\s*:\s*['"`]/;
  check('the module holds no literal zone id, no zone word and no fixed offset text, and every timeZone option is a variable', !zoneIdLiteral.test(src) && !zoneWord.test(src) && !offsetText.test(src), json([src.match(zoneIdLiteral)?.[0], src.match(zoneWord)?.[0], src.match(offsetText)?.[0]]));
  check('this suite names no zone id either: every zone here is built from pieces at run time', !zoneIdLiteral.test(fs.readFileSync(SELF, 'utf8')));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
  check('no em or en dash in the module or this suite', !dashes.test(src) && !dashes.test(fs.readFileSync(SELF, 'utf8')));
});

console.log(`\nlocal-time: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
