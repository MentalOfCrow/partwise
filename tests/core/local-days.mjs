#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/local-days.mjs: the server modules that stamp days or schedule nightly work read the user's own zone at
// run time, through tools/lib/local-time.mjs: day-named files (runtime-bounds.mjs rotateIfBig and pruneRotated),
// todo.mjs localToday (and formatItem's added day), the time labels of report-run.mjs landingFacts, and the two
// nightly times: task-index.mjs nextArchiveAt (and its log line) and api/guard.mjs spendWindowStart.
//
// It drops the Claude Code and partwise variables from its env (CLAUDE_*, HQ, HQ_*, MOCK_*) and points HQ_ENV at its
// own scratch state folder, so config.mjs never reads the user's config file. To run under a zone it re-runs itself as
// a child process (--child) with a TZ variable; the child inherits the scratch HQ_ENV, works in its own scratch
// subfolder and prints one JSON line of facts. Every zone is a made-up whole-hour Etc zone built from pieces at run
// time; no real place's zone is named anywhere in this file.
//   A. two made-up zones, one fixed instant: each child run gives its own zone's day folders (the prune cut), today,
//      report time labels and both nightly times, matching hand-written values; the two runs differ
//   B. the same, in this process, through each module's { zone } option
//   C. the timeZone config key wins over TZ in every module (runtime-bounds loads local-time.mjs on first use, so a
//      rotated name follows the key too, not Date's own local fields)
//   D. at now: a rotated file's day and formatItem's added day are the zone's local day at the time of the call
//   E. the modules hold no fixed zone: no offset arithmetic, no zone id, and each imports local-time.mjs
// Not here: daylight-saving days. Whole-hour Etc zones have none, and they are the only zones a test here may name.
//
// Run: node tests/core/local-days.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "local-days: <n> passed, <m> failed"; exits 0 only when no check failed.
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
  SCRATCH = scratchDir('local-days', { keep: () => KEEP });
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
const RB = await mod('tools/lib/runtime-bounds.mjs');
const TODO = await mod('tools/lib/todo.mjs');
const RR = await mod('tools/lib/report-run.mjs');
const TI = await mod('tools/lib/task-index.mjs');
const GA = await mod('tools/lib/api/guard.mjs');

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const json = (v) => JSON.stringify(v);
const iso = (t) => new Date(t).toISOString();
// A made-up whole-hour zone `ahead` hours ahead of offset zero. The Etc names count the other way round, so the sign
// flips. Built from pieces, so this file holds no zone id.
const ETC = ['Et', 'c/'].join('');
const ZERO_WORD = ['G', 'MT'].join('');
const zoneAt = (ahead) => `${ETC}${ZERO_WORD}${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
// a day by offset arithmetic on a made-up zone's known whole-hour offset: an oracle independent of the modules
const dayAt = (t, ahead) => new Date(t + ahead * HOUR).toISOString().slice(0, 10);

// The fixed instant: 2026-03-14 21:45:30 at offset zero. Zone A is 5 hours behind zero (16:45 on the 14th there),
// zone B 9 ahead (06:45 on the 15th). T2 is three hours later (19:45 in A: its spend window opened today).
const T = Date.parse('2026-03-14T21:45:30Z');
const T2 = T + 3 * HOUR;
const AT = '04:45';   // a made-up local time the user picked for the nightly archive pass (it has no preset time)
const P1_AT = T - 30 * MIN, P2_AT = T - 2 * DAY - HOUR;        // two landings for the report labels
const ROTATED = ['events-2026-03-12.jsonl', 'events-2026-03-13.jsonl', 'events-2026-03-14.jsonl', 'events-2026-03-15.jsonl'];
const PARTS = [{ n: 1, branch: 'agents/slot-1/p1', landed: { at: iso(P1_AT) } }, { n: 2, branch: 'agents/slot-1/p2', landed: { at: iso(P2_AT) } }];

// every fact one zone gives, from the modules; zone undefined reads the process zone (or the config key)
function factsAt(dir, zone) {
  const o = zone ? { zone } : {};
  const runtimeDir = path.join(dir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  // day folders: the rotated siblings older than the local day one day before T go
  const live = path.join(runtimeDir, 'events.jsonl');
  fs.writeFileSync(live, '');
  for (const n of ROTATED) fs.writeFileSync(path.join(runtimeDir, n), '{}\n');
  const pruned = RB.pruneRotated(live, { days: 1, now: T, ...o }).map((p) => path.basename(p)).sort();
  const keptRotated = fs.readdirSync(runtimeDir).filter((n) => ROTATED.includes(n)).sort();
  // the archive's log line, from a nightly pass armed and stopped at once (never run)
  const lines = [];
  const nightly = TI.startNightlyArchive({ env: dir, log: (l) => lines.push(l), active: () => false, now: () => T, at: AT, ...o });
  const nightlyNext = nightly ? iso(nightly.nextAt()) : null;
  nightly?.stop();
  // with no time picked (this process has no HQ_* variable) no nightly pass is armed
  const unset = TI.startNightlyArchive({ env: dir, log: () => {}, active: () => false, now: () => T, ...o });
  unset?.stop();
  return {
    pruned, keptRotated,
    today: TODO.localToday(new Date(T), o),
    report: RR.landingFacts({ id: '20260314-2145-ld01' }, PARTS, { now: T, ...o }),
    label: LT.zoneLabel(T, o),
    archiveNext: iso(TI.nextArchiveAt(T, AT, o)), archiveLog: lines.find((l) => /nightly pass at/.test(l)) || null, nightlyNext, unsetArmed: !!unset,
    spendAt: GA.spendWindowStart(T, o).toISOString(), spendAt2: GA.spendWindowStart(T2, o).toISOString(),
  };
}
// the calls that read now: a rotated file's day and formatItem's added day, with the instants around them
function nowFacts(dir) {
  const runtimeDir = path.join(dir, 'runtime-now');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const live = path.join(runtimeDir, 'events.jsonl');
  fs.writeFileSync(live, `${json({ time: iso(Date.now()), type: 'filler', level: 'info', text: 'x' })}\n`);
  const before = Date.now();
  const rotated = RB.rotateIfBig(live, 1);
  const added = (/\| added (\d{4}-\d{2}-\d{2}) \|/.exec(TODO.formatItem({ title: 'a made-up item' })) || [])[1] || null;
  const after = Date.now();
  return { rotatedName: rotated ? path.basename(rotated) : null, added, before, after };
}

// ---------- child mode: node local-days.mjs --child <dir> [--cfg <zone>] ----------
if (CHILD) {
  const dir = process.argv[3];
  const cfgAt = process.argv.indexOf('--cfg');
  if (cfgAt > 0) CFG.USER_CONFIG[LT.ZONE_KEY] = process.argv[cfgAt + 1];
  const out = { intl: Intl.DateTimeFormat().resolvedOptions().timeZone, zone: LT.zoneOf(), facts: factsAt(path.join(dir, 'fixed')), now: nowFacts(dir) };
  console.log(`CHILD ${json(out)}`);
  process.exit(0);
}

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 900)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
let childNo = 0;
// one child run under a TZ variable (and the config key when cfgZone is given); its JSON facts, or { error }
function runUnder(tz, cfgZone) {
  const dir = path.join(SCRATCH, `child-${++childNo}`);
  fs.mkdirSync(dir, { recursive: true });
  const args = [SELF, '--child', dir, ...(cfgZone ? ['--cfg', cfgZone] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 120000, windowsHide: true });
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('CHILD '));
  if (r.status !== 0 || !line) return { error: `exit ${r.status}: ${String(r.stderr || r.error?.message || '').slice(0, 600)}` };
  return JSON.parse(line.slice(6));
}

const ZA = zoneAt(-5), ZB = zoneAt(9);
const AHEAD = { [ZA]: -5, [ZB]: 9 };
const report = (head, p1, p2, label) => [
  `What landed (Partwise read its merge queue at ${head} ${label}; this run has no git, so use these facts):`,
  `- Part 1 (branch agents/slot-1/p1): landed on main at ${p1} ${label}.`,
  `- Part 2 (branch agents/slot-1/p2): landed on main at ${p2} ${label}.`,
].join('\n');
// hand-written: what each zone's local time makes of T
const WANT = {
  [ZA]: {
    pruned: ['events-2026-03-12.jsonl'], keptRotated: ROTATED.slice(1),
    today: '2026-03-14',
    reportTimes: ['16:45', '16:15', '12 Mar 15:45'],
    archiveNext: '2026-03-15T09:45:00.000Z',   // 04:45 (AT) on the 15th there
    spendAt: '2026-03-14T05:00:00.000Z',        // midnight starting the 14th there (16:45)
    spendAt2: '2026-03-14T05:00:00.000Z',       // 19:45 on the 14th there: the same local day
  },
  [ZB]: {
    pruned: ['events-2026-03-12.jsonl', 'events-2026-03-13.jsonl'], keptRotated: ROTATED.slice(2),
    today: '2026-03-15',
    reportTimes: ['06:45', '06:15', '13 Mar 05:45'],
    archiveNext: '2026-03-15T19:45:00.000Z',   // 04:45 (AT) on the 16th there: the 15th's has passed at 06:45
    spendAt: '2026-03-14T15:00:00.000Z',        // midnight starting the 15th there (06:45)
    spendAt2: '2026-03-14T15:00:00.000Z',       // 09:45 on the 15th there: the same local day
  },
};
const LABEL_RE = /^(?:local|[A-Z]{2,5})$/;
// the facts of one run against WANT[z]: [name, ok, detail] per fact kind
function compare(f, z) {
  const w = WANT[z];
  if (!f) return [['the run gave its facts', false, 'none']];
  return [
    ['day folders: the rotated files older than the local day one day before T are pruned, the rest kept', json(f.pruned) === json(w.pruned) && json(f.keptRotated) === json(w.keptRotated), json([f.pruned, f.keptRotated])],
    ['todo\'s today: localToday', f.today === w.today, f.today],
    ['report time labels: the local clock, the day for another day, and the zone\'s own label', LABEL_RE.test(f.label) && f.report === report(...w.reportTimes, f.label), json([f.label, f.report])],
    ['nightly archive: nextArchiveAt is the next picked time (AT) local, the log line names it with the zone\'s label, and with no time picked no pass is armed', f.archiveNext === w.archiveNext && f.nightlyNext === w.archiveNext && f.archiveLog?.startsWith(`task archive: nightly pass at ${AT} ${LT.zoneLabel(Date.now(), { zone: z })} (`) && f.unsetArmed === false, json([f.archiveNext, f.nightlyNext, f.archiveLog, f.unsetArmed])],
    ['spend window: spendWindowStart is the local midnight at or before now', f.spendAt === w.spendAt && f.spendAt2 === w.spendAt2, json([f.spendAt, f.spendAt2])],
  ];
}
const RUN = {};

// =====================================================================
await section('A. two made-up zones, one instant: each child run gives its own zone\'s days and times', async () => {
  RUN[ZA] = runUnder(ZA);
  RUN[ZB] = runUnder(ZB);
  for (const [z, name] of [[ZA, 'zone A (5 h behind)'], [ZB, 'zone B (9 h ahead)']]) {
    const r = RUN[z];
    check(`${name}: the child ran under that TZ and zoneOf() returns it`, !r.error && r.intl === z && r.zone === z, json(r.error || { intl: r.intl, zone: r.zone }));
    compare(r.facts, z).forEach(([what, ok, detail], i) => check(`A${i + 1} ${name}: ${what}`, ok, detail));
  }
  const a = RUN[ZA].facts || {}, b = RUN[ZB].facts || {};
  check('the two runs differ in every kind for one instant: prune cut, today, labels, both nightly times', !!a.today && !!b.today
    && json(a.pruned) !== json(b.pruned) && a.today !== b.today
    && a.report !== b.report && a.archiveNext !== b.archiveNext && a.spendAt !== b.spendAt && a.nightlyNext !== b.nightlyNext, json([a, b]));
  check('the nightly pass was armed in each run (so its log line and next time were read, not skipped)', !!a.archiveLog && !!b.archiveLog && a.nightlyNext !== null && b.nightlyNext !== null, json([a.archiveLog, b.archiveLog]));
});

await section('B. the same in this process, through each module\'s { zone } option', async () => {
  for (const [z, name] of [[ZA, 'zone A'], [ZB, 'zone B']]) {
    const dir = path.join(SCRATCH, `option-${z === ZA ? 'a' : 'b'}`);
    const f = factsAt(dir, z);
    compare(f, z).forEach(([what, ok, detail], i) => check(`B${i + 1} ${name} by option: ${what}`, ok, detail));
    const run = RUN[z]?.facts;
    check(`${name}: the option gives exactly what the child run under that TZ gave`, !!run && json(f) === json(run), json([f, run]));
  }
});

await section('C. the timeZone config key wins over TZ in every module', async () => {
  const r = runUnder(ZA, ZB);
  check('C0 the child ran under zone A\'s TZ with the key set to zone B, and zoneOf() returns zone B', !r.error && r.intl === ZA && r.zone === ZB, json(r.error || { intl: r.intl, zone: r.zone }));
  compare(r.facts, ZB).forEach(([what, ok, detail], i) => check(`C${i + 1} key over TZ: ${what} follow zone B`, ok, detail));
  // at now: the zones furthest behind (TZ) and furthest ahead (the key) are 26 hours apart, so their local days always
  // differ and the day read shows which zone it came from
  const far = runUnder(zoneAt(-12), zoneAt(14));
  const n = far.now || {};
  const daysOf = (ahead) => [n.before, n.after].map((t) => dayAt(t, ahead));
  const okDay = (d) => !!d && daysOf(14).includes(d) && !daysOf(-12).includes(d);
  check('at now, under the zone 12 h behind with the key set to the zone 14 h ahead, a rotated file\'s day is the key zone\'s (runtime-bounds reads local-time.mjs, not Date\'s own local fields)', !far.error && far.zone === zoneAt(14) && okDay((/^events-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.jsonl$/.exec(n.rotatedName || '') || [])[1]), json(far.error || n));
  check('.. and formatItem\'s added day is the key zone\'s too', okDay(n.added), json(far.error || n));
});

await section('D. at now: a rotated file\'s day and formatItem\'s added day are the zone\'s local day then', async () => {
  for (const [z, name] of [[ZA, 'zone A'], [ZB, 'zone B']]) {
    const n = RUN[z]?.now || {};
    const days = [n.before, n.after].map((t) => dayAt(t, AHEAD[z]));
    const day = (/^events-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.jsonl$/.exec(n.rotatedName || '') || [])[1];
    check(`${name}: rotateIfBig names the rotated file by the local day of the call`, !!day && days.includes(day), json(n));
    check(`${name}: formatItem's default added day is the local day of the call`, !!n.added && days.includes(n.added), json(n));
  }
});

await section('E. the modules hold no fixed zone', async () => {
  const FILES = ['tools/lib/runtime-bounds.mjs', 'tools/lib/todo.mjs', 'tools/lib/report-run.mjs', 'tools/lib/task-index.mjs', 'tools/lib/api/guard.mjs', 'tools/lib/flow/claim-check.mjs'];
  // kinds: a time plus an offset read back as offset zero (toISOString), a wall time less an offset (Date.UTC), a
  // formatter given a zone by name, and a zone id in quotes (an Area/Place name, or the made-up zones' own form)
  const BAD = [
    [/new Date\(\s*\w+\s*\+\s*\w+\s*\)\.toISOString\(\)/, 'a time plus a fixed offset, read as offset zero'],
    [/Date\.UTC\([^)]*\)\s*-\s*\w+/, 'a wall time less a fixed offset'],
    [/timeZone:\s*['"`]/, 'a named zone in a formatter'],
    [new RegExp(`['"\`](?:[A-Z][a-z]+/[A-Z][A-Za-z_]+|${ETC}${ZERO_WORD}[+-]?\\d*)['"\`]`), 'a zone id'],
  ];
  for (const rel of FILES) {
    const src = fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
    const hits = BAD.filter(([re]) => re.test(src)).map(([, why]) => why);
    check(`${rel}: no fixed-zone arithmetic or zone id`, hits.length === 0, hits.join('; '));
    check(`${rel}: reads local time through local-time.mjs`, /local-time\.mjs['"]/.test(src), rel);
  }
});

console.log(`\nlocal-days: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
