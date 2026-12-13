#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Health page's optional long-run group and the dashboard time helpers carry no fixed zone.
// Pure but for its own children: no port, no server, no browser, nothing paid. It reads the dashboard's source files
// and imports dashboard/lib/time.js and dashboard/lib/vm/health.js.
// Covers:
//   group   tripOf (dashboard/lib/vm/health.js) reads the route's enabled: missing, false or anything but true is false,
//           true is true, and the rest of the answer reads the same either way; TRIP_TITLE is 'Before a long run' with
//           no trip word; the group's own copy (title, lead, Fix it panel) names no product; pages/Health.tsx renders
//           TripGroup only when trip.enabled is true
//   zones   time.js localClock, localTime, localDay, timeText and localZone under made-up zones: this file runs itself
//           again as a child once per zone in ZONES (TZ set to a whole-hour Etc id built at run time), and each child
//           prints its own clock for one instant; the parent checks each against that zone's wall time
//   names   time.js exports the local names and no zone-named helper; every file under dashboard/ that imports time.js
//           imports only names it exports; the files this group touched hold no zone-named helper and none of the zone
//           shapes tests/hygiene/no-fixed-zone.mjs checks (a named zone id, a zone short name after a clock time, a
//           fixed offset), each shape first found in a made-up line built at run time
//   node tests/ui/long-run-group.mjs
// Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const T = await import(pathToFileURL(path.join(ROOT, 'dashboard', 'lib', 'time.js')).href);

// one instant for every zone: 2027-01-16 20:30 UTC, a Saturday; now is 7 hours later
const INSTANT = Date.UTC(2027, 0, 16, 20, 30);
const LATER = INSTANT + 7 * 3600 * 1000;

// ---------- the child: print this zone's clock for INSTANT, as one JSON line ----------
if (process.argv.includes('--zone-child')) {
  const out = {
    tz: process.env.TZ || '',
    offsetMin: new Date(INSTANT).getTimezoneOffset(),
    clock: T.localClock(INSTANT),
    time: T.localTime(INSTANT),
    day: T.localDay(new Date(INSTANT).toISOString()),
    textNow: T.timeText(INSTANT, INSTANT),
    textLater: T.timeText(INSTANT, LATER),
    zone: T.localZone(INSTANT),
    zoneUS: T.localZone(INSTANT, 'en-US'),
  };
  console.log(`clock ${out.clock}`);
  console.log(`ZONE-RESULT ${JSON.stringify(out)}`);
  process.exit(0);
}

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const json = (v) => JSON.stringify(v);
const read = (rel) => fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');

// ---------- group ----------
console.log('# the long-run group (dashboard/lib/vm/health.js tripOf, TRIP_TITLE; pages/Health.tsx)');
const H = await import(pathToFileURL(path.join(ROOT, 'dashboard', 'lib', 'vm', 'health.js')).href);
const AT = new Date(INSTANT).toISOString();
const LINES = [
  { key: 'trip:sleep', label: 'Sleep', ok: false, text: 'The machine may sleep during a run', fix: 'example-fix --sleep off' },
  { key: 'trip:disk', label: 'Disk', ok: true, text: 'Room to spare', fix: null },
];
const base = { at: AT, running: false, startedAt: null, lines: LINES };
const missing = H.tripOf(base, INSTANT + 60000);
const off = H.tripOf({ ...base, enabled: false }, INSTANT + 60000);
const on = H.tripOf({ ...base, enabled: true }, INSTANT + 60000);
check('enabled missing reads false', missing.enabled === false, json(missing.enabled));
check('enabled false reads false', off.enabled === false, json(off.enabled));
check('enabled true reads true', on.enabled === true, json(on.enabled));
const odd = [{ ...base, enabled: 'true' }, { ...base, enabled: 1 }, { ...base, enabled: {} }, null, undefined, 'x', []].map((a) => H.tripOf(a, INSTANT).enabled);
check('anything but true is false: a string, a number, an object, null, undefined, a bare string, an array', odd.every((e) => e === false), json(odd));
const rest = (v) => { const { enabled, ...r } = v; return r; };
check('the rest of the answer reads the same with enabled missing, false or true', json(rest(missing)) === json(rest(off)) && json(rest(off)) === json(rest(on)), json([rest(missing), rest(on)]));
check('the rest still reads: 1 of 2 needs a fix, the red line first, the green one behind', on.lead === '1 of 2 needs a fix' && on.red === 1 && on.total === 2 && on.lines.length === 1 && on.lines[0].key === 'trip:sleep' && on.green.length === 1, json(on));
check("TRIP_TITLE is 'Before a long run'", H.TRIP_TITLE === 'Before a long run', H.TRIP_TITLE);
check('TRIP_TITLE has no trip word', !/trip/i.test(H.TRIP_TITLE), H.TRIP_TITLE);
const panelOn = H.fixPanelOf({ ...on.lines[0], elevated: true });
const panelOff = H.fixPanelOf({ ...on.lines[0], elevated: false });
const groupWords = [H.TRIP_TITLE, H.TRIP_NOT_CHECKED, on.lead, panelOn.where, panelOn.after, panelOff.where, panelOff.after];
// product names the old group named or implied: a VPN, a shell product, the OS; the founder's own product names are
// not written here, so the same check also rejects any capitalised word other than the ones the copy is allowed
const ALLOWED_CAPS = new Set(['Before', 'Not', 'Recheck', 'Run', 'HQ', 'Partwise', 'When']);
const caps = groupWords.flatMap((s) => (s.match(/\b[A-Z][A-Za-z]*\b/g) || [])).filter((w) => !ALLOWED_CAPS.has(w));
check('the group\'s own copy names no product (no VPN, shell or OS name, no other capitalised name)', !groupWords.some((s) => /\bVPN\b|PowerShell|Windows/i.test(s)) && caps.length === 0, json({ caps, groupWords }));
const PAGE = read('dashboard/app-src/src/pages/Health.tsx');
const uses = PAGE.match(/<TripGroup\b/g) || [];
check('pages/Health.tsx renders TripGroup once, only behind trip.enabled === true', uses.length === 1 && /\{tc\.trip\?\.enabled === true && <LoneSection[^>]*><TripGroup\b/.test(PAGE), json(uses.length));
const PARTS = read('dashboard/app-src/src/pages/health/parts.tsx');
check('parts.tsx: the group title is TRIP_TITLE and TripGroupVm carries enabled', /<HCard title=\{TRIP_TITLE\}/.test(PARTS) && /export interface TripGroupVm \{\s*enabled: boolean;/.test(PARTS));

// ---------- zones ----------
console.log('\n# time.js under made-up zones, one child per zone');
// a whole-hour Etc id, built at run time: Etc ids count west as plus, so etcId(3) is three hours behind UTC
const etcId = (n) => ['Etc', `GMT${n < 0 ? '-' : '+'}${Math.abs(n)}`].join('/');
const ZONES = [3, -9, 0].map((n) => ({ tz: etcId(n), eastH: -n }));
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
// that zone's wall clock at INSTANT, from its whole-hour distance from UTC
function wallOf(eastH, ms = INSTANT) {
  const w = new Date(ms + eastH * 3600 * 1000);
  const hm = `${two(w.getUTCHours())}:${two(w.getUTCMinutes())}`;
  return { day: DAYS[w.getUTCDay()], date: w.getUTCDate(), month: MONTHS[w.getUTCMonth()], hm, dayNo: Math.floor((ms + eastH * 3600 * 1000) / 86400000) };
}
const results = [];
for (const z of ZONES) {
  const r = spawnSync(process.execPath, [SELF, '--zone-child'], { env: { ...process.env, TZ: z.tz }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  for (const line of out.split(/\r?\n/).filter((l) => l && !l.startsWith('ZONE-RESULT '))) console.log(`  [${z.tz}] ${line}`);
  const m = /^ZONE-RESULT (.+)$/m.exec(out);
  let got = null;
  try { got = m ? JSON.parse(m[1]) : null; } catch { got = null; }
  if (!check(`the ${z.tz} child ran and printed its clock`, r.status === 0 && !!got && got.tz === z.tz, `exit ${r.status}${r.error ? `, ${r.error.message}` : ''}: ${out.slice(0, 300)}`)) continue;
  const w = wallOf(z.eastH), later = wallOf(z.eastH, LATER);
  check(`${z.tz}: the zone took (its offset is ${-z.eastH * 60} minutes, as getTimezoneOffset counts)`, got.offsetMin === -z.eastH * 60, json(got.offsetMin));
  check(`${z.tz}: localClock is that zone's own clock, '${w.day} ${w.hm}'`, got.clock === `${w.day} ${w.hm}`, got.clock);
  check(`${z.tz}: localTime '${w.hm}', localDay '${w.day} ${w.date} ${w.month} ${w.hm}'`, got.time === w.hm && got.day === `${w.day} ${w.date} ${w.month} ${w.hm}`, json([got.time, got.day]));
  const sameDay = w.dayNo === later.dayNo;
  check(`${z.tz}: timeText reads the zone's own day: the time alone today, the clock ${sameDay ? 'still today 7 h later' : 'once its midnight passed'}`, got.textNow === w.hm && got.textLater === (sameDay ? w.hm : `${w.day} ${w.hm}`), json([got.textNow, got.textLater]));
  const name = got.zoneUS;
  check(`${z.tz}: localZone is the short zone name when it is letters, else 'local' (en-US: '${name}')`, typeof got.zone === 'string' && got.zone.length > 0 && (/^[A-Za-z]+$/.test(got.zone) || got.zone === 'local') && (z.eastH === 0 ? /^[A-Za-z]+$/.test(name) && name !== 'local' : name === 'local'), json([got.zone, got.zoneUS]));
  results.push({ tz: z.tz, clock: got.clock, eastH: z.eastH });
}
const [a, b] = results;
check('two made-up zones print two different clocks for the same instant', !!a && !!b && a.clock !== b.clock, json(results));
check('and one of them is on another day: the weekday comes from the zone, not from UTC', results.length >= 2 && new Set(results.slice(0, 2).map((x) => x.clock.slice(0, 3))).size === 2, json(results));

// ---------- names ----------
console.log('\n# time.js names, its importers, and no fixed zone in the files this group touched');
const EXPORTS = Object.keys(T).sort();
check('time.js exports localClock, localTime, localDay and localZone', ['localClock', 'localTime', 'localDay', 'localZone'].every((n) => typeof T[n] === 'function'), json(EXPORTS));
// the zone shapes and zone names of the hygiene test (a zone-named helper: a name with a part the runtime's zone data
// reads as a zone of a place, the way the old helpers were named)
const Z = await import(pathToFileURL(path.join(ROOT, 'tests', 'hygiene', 'no-fixed-zone.mjs')).href);
const zoneNamed = Z.namedAfterZone;
check('time.js exports no zone-named helper', !EXPORTS.some(zoneNamed), json(EXPORTS));
const TIME_SRC = read('dashboard/lib/time.js');
check('time.js keeps its day-number helper private, as localDayNo', /\bconst localDayNo = /.test(TIME_SRC) && !('localDayNo' in T));
// every file under dashboard/ (but node_modules and the built app) that imports time.js imports only names it exports
const SKIP_DIRS = new Set(['node_modules', 'dist', 'app', '.vite']);
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (SKIP_DIRS.has(d.name) ? [] : walk(path.join(dir, d.name))) : /\.(?:js|mjs|ts|tsx)$/.test(d.name) ? [path.join(dir, d.name)] : []));
const importers = [];
for (const f of walk(path.join(ROOT, 'dashboard'))) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]*\btime\.js)['"]/g)) {
    const names = m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    importers.push({ file: path.relative(ROOT, f).split(path.sep).join('/'), names });
  }
}
const bad = importers.filter((i) => i.names.some((n) => !EXPORTS.includes(n) || zoneNamed(n)));
check(`every importer of time.js (${importers.length} found) imports only the names it exports, none zone-named`, importers.length >= 9 && bad.length === 0, json(bad));
// each kind in a made-up line built at run time, so a pass below is not a blind scan: a helper named after a short name
// the zone data knows, a short name from letters, a place zone from the zone data, and an offset that is not whole hours
// as text, minutes and hours, from numbers
const letters = [...Array(26)].map((_, i) => String.fromCharCode(97 + i));
const shortPart = letters.flatMap((a) => letters.map((b) => `${a}${b}t`)).find((p) => Z.zoneKind(p.toUpperCase()) === 'region');
const place = Intl.supportedValuesOf('timeZone').find((z) => z.includes('/') && Z.zoneKind(z) === 'region');
const madeWord = ['Q', 'Z', 'T'].join(''), OFF_H = 3, OFF_M = 30;
const SAMPLES = [
  ['a zone-named helper', `const at = ${shortPart}Clock(now);`, (s) => Z.zoneNames(s, 'x.js').length === 1],
  ['a zone short name', `const at = '10:00 ${madeWord}';`, (s) => Z.scanText(s, 'x.js').map((h) => h.rule).join() === 'zone-word'],
  ['a named zone id', `const z = '${place}';`, (s) => Z.scanText(s, 'x.js').map((h) => h.rule).join() === 'zone-id'],
  ['an offset as text', `const o = '2026-01-01T10:00:00+${two(OFF_H)}:${OFF_M}';`, (s) => Z.scanText(s, 'x.js').map((h) => h.rule).join() === 'fixed-offset'],
  ['an offset in minutes', `const tzOffset = ${OFF_H * 60 + OFF_M};`, (s) => Z.scanText(s, 'x.js').map((h) => h.rule).join() === 'fixed-offset'],
  ['an offset in hours', `// ${OFF_H + OFF_M / 60} hours ahead of UTC`, (s) => Z.scanText(s, 'x.js').map((h) => h.rule).join() === 'fixed-offset'],
];
const found = SAMPLES.map(([, s, hit]) => Boolean(shortPart && place) && hit(s));
check('the scan finds every kind in a made-up line (helper, short name, zone id, offset text, minutes, hours)', found.every(Boolean), json(found));
const TOUCHED = [
  'dashboard/lib/time.js', 'dashboard/lib/vm/console.js', 'dashboard/lib/vm/health.js', 'dashboard/lib/vm/tasks.js',
  'dashboard/app-src/src/pages/Health.tsx',
  'dashboard/app-src/src/pages/health/Graph.tsx', 'dashboard/app-src/src/pages/health/Graphs.tsx', 'dashboard/app-src/src/pages/health/parts.tsx',
  'dashboard/app-src/src/lib/health.ts',
];
for (const f of TOUCHED) {
  const src = read(f);
  const hits = [...Z.scanText(src, f).map((h) => `line ${h.line}: ${h.rule}`), ...Z.zoneNames(src, f).map((h) => `line ${h.line}: a zone name`)];
  check(`${f} holds no zone-named helper, named zone id, zone short name or fixed offset`, hits.length === 0, hits.join('; '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
