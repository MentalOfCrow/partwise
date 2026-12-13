#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dashboard never shows "not paused" when the overview cannot tell. A runtime/modes.json that is there
// but cannot be read reads, in GET /api/v2/overview (tools/lib/api/overview.mjs readMode), as pause state unknown and
// treated as paused: mode.paused { on: true, since: null, by: null, unknown: true, reason }. This file builds that answer
// for real, from broken files in a scratch state folder (overviewView, the function the route serves), and feeds it to
// the dashboard's view model and its pause read.
//   1  each broken file (empty, not JSON, not a JSON object, a folder at its path, so unreadable): the API answer says
//      unknown and paused; dashboard/lib/vm/overview.js pauseOf reads it unknown, paused, tone bad, with the words that
//      say to fix or remove the file; nothing the overview view model renders from that answer (the runs card, the Runs
//      tile, the Needs you chips and rows, the limit line) says not paused or all clear
//   2  the dashboard's own pause read of the same answer: api.js pauseState (with a stand-in fetch) passes paused.on
//      true and unknown true through; the rule the pages read (mode.paused.on true: the top bar, the status cards, the
//      Overview lead and the app banner) reads paused, so the paused banner shows (live-rules.js bannersFor) and the
//      Overview lead says Paused, never All clear (vm/health.js overviewLead); pauseOf agrees with that rule
//   3  the healthy cases are unchanged: a missing file (not paused), a paused file and a file that is not paused give the
//      API answers they gave before, with no unknown key; pauseOf reads off, on and off, exactly what the pages' rule
//      reads; a not-paused answer still shows no paused banner and an All clear lead
//   4  pauseOf on answers that cannot tell (no paused record, an on that is not true or false) reads unknown and paused,
//      never off; with no answer at all (null, not an object) it is null, and it never throws
// Scratch: %TEMP%\hq-overview-pause-unknown-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep; HQ_ENV is
// its state folder, set before anything loads, and every other HQ variable and the CLI's config folder variable are
// dropped. No server, no port, no network, no browser, no child process, nothing paid, nothing written in the repo. No
// view (page or component) changes with this part, so no layout is checked here.
//
//   node tests/ui/overview-pause-unknown.mjs [--keep]
//
// Prints PASS or FAIL per check and "overview-pause-unknown: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Before anything loads: no live state folder. The CLI's config folder variable is dropped too.
const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ|HQ_.*)$/i.test(k) || k === CFG_VAR) delete process.env[k];
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const load = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
const { scratchDir } = await load('tests', 'lib', 'scratch.mjs');
const STATE = path.join(scratchDir('overview-pause-unknown'), 'state');
for (const d of ['runtime', 'tasks', 'comms']) fs.mkdirSync(path.join(STATE, d), { recursive: true });
process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = ROOT;
const C = await load('tools', 'lib', 'config.mjs');
const OV = await load('tools', 'lib', 'api', 'overview.mjs');
const VM = await load('dashboard', 'lib', 'vm', 'overview.js');
const API = await load('dashboard', 'lib', 'api.js');
const LR = await load('dashboard', 'lib', 'live-rules.js');
const HV = await load('dashboard', 'lib', 'vm', 'health.js');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
if (!C.IS_SCRATCH || !same(C.ENV, STATE)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }

let pass = 0, fail = 0;
const json = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}`); return true; }
  fail++;
  console.log(`FAIL ${name}`);
  if (detail !== '') console.log(`     ${String(detail).slice(0, 900)}`);
  return false;
}
async function section(name, fn) {
  console.log(`\n-- ${name}`);
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  check(`${name}: ran without error`, !err, err ? String(err?.stack || err).split('\n').slice(0, 5).join(' | ') : '');
}

const MODES_FILE = path.join(STATE, 'runtime', 'modes.json');
const clear = () => fs.rmSync(MODES_FILE, { recursive: true, force: true });
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// words that would tell the user nothing is paused
const NOT_PAUSED = /\bnot paused\b|\bunpaused\b|\bisn'?t paused\b|\bresumed\b|\ball clear\b/i;
const UNKNOWN_VIEW = { state: 'unknown', paused: true, unknown: true, tone: 'bad', text: VM.PAUSE_WORDS.unknown };
// the rule the pages read today (StatusCards, TopBar, Overview's lead, AppBanner): mode.paused.on true
const pagesRule = (answer) => answer?.mode?.paused?.on === true;
// the overview answer through the dashboard's API client, with a stand-in fetch that serves it
function apiOver(answer, asked) {
  const fetch = async (url) => { asked.push(String(url)); return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }); };
  return API.createApi({ fetch, live: false, token: '', storage: null, session: null });
}
// everything the overview view model renders from one answer, as one text
const rendered = (a) => json([
  VM.runsCardOf(a, NOW), VM.runsTileOf({}, a.slots), VM.needChipsOf(a.needsYou?.top, a.needsYou?.count),
  (a.needsYou?.top || []).map((it) => VM.needRowOf(it, NOW)), VM.limitLineOf(a.limit, NOW), VM.slotsLineOf(a.slots), VM.pauseOf(a.mode),
]);

const BROKEN = [
  ['empty', () => fs.writeFileSync(MODES_FILE, '')],
  ['not JSON', () => fs.writeFileSync(MODES_FILE, '{"active": "night", "paused": {"on": fal')],
  ['not a JSON object', () => fs.writeFileSync(MODES_FILE, '[{"paused": {"on": false}}]')],
  ['unreadable (a folder at its path)', () => fs.mkdirSync(MODES_FILE)],
];

for (const [what, make] of BROKEN) {
  await section(`1-2. a modes.json that is ${what}`, async () => {
    clear(); make();
    const a = await OV.overviewView({ now: NOW });
    check(`the API answer: pause state unknown, treated as paused, with the plain line (${what})`, json(a.mode) === json({ active: 'day', since: null, by: null, paused: { on: true, since: null, by: null, unknown: true, reason: OV.PAUSE_UNKNOWN } }), json(a.mode));
    const pv = VM.pauseOf(a.mode);
    check(`the view model reads it unknown and paused, tone bad, with the words to fix or remove the file: "${pv?.text}"`, json(pv) === json(UNKNOWN_VIEW) && /unknown/i.test(pv.text) && /\bpaused\b/.test(pv.text) && /fix or remove the file/i.test(pv.text) && !NOT_PAUSED.test(pv.text), json(pv));
    const text = rendered(a);
    check('nothing the overview view model renders from that answer says not paused or all clear', !NOT_PAUSED.test(text), text.slice(0, 600));
    const asked = [];
    const api = apiOver(a, asked);
    const ps = await api.pauseState();
    const ov = await api.overview();
    check('the dashboard\'s pause read (api.js pauseState) passes it through as paused and unknown', ps?.paused?.on === true && ps.paused.unknown === true && ps.paused.reason === OV.PAUSE_UNKNOWN && json(ov?.mode) === json(a.mode) && asked.length === 2 && asked.every((u) => u === '/api/v2/overview'), json({ ps, asked }));
    const banners = LR.bannersFor({ auth: 'ok', paused: pagesRule(a), offline: false, idleAlarm: false }).map((b) => b.kind);
    const lead = HV.overviewLead({ paused: pagesRule(a), needsYou: 0, word: 'All clear' });
    check('the pages\' rule reads it paused: the paused banner shows and the Overview lead says Paused, never All clear', pagesRule(a) === true && banners.includes('paused') && lead.parts.map((p) => p.key).join() === 'paused' && !NOT_PAUSED.test(json(lead)), json({ banners, lead }));
    check('pauseOf agrees with the pages\' rule (both paused)', pv.paused === pagesRule(a));
  });
}

await section('3. the healthy cases are unchanged', async () => {
  const PAUSED = { version: 4, active: 'night', since: iso(NOW - 7200000), by: 'schedule', paused: { on: true, since: iso(NOW - 900000), by: 'you' }, modes: {} };
  const cases = [
    ['no modes.json', () => clear(), { active: 'day', since: null, by: null, paused: { on: false, since: null, by: null } }, 'off'],
    ['a paused modes.json', () => writeJson(MODES_FILE, PAUSED), { active: 'night', since: PAUSED.since, by: 'schedule', paused: { on: true, since: PAUSED.paused.since, by: 'you' } }, 'on'],
    ['a modes.json that is not paused', () => writeJson(MODES_FILE, { ...PAUSED, paused: { on: false, since: null, by: 'you' } }), { active: 'night', since: PAUSED.since, by: 'schedule', paused: { on: false, since: null, by: 'you' } }, 'off'],
  ];
  for (const [what, make, want, state] of cases) {
    clear(); make();
    const a = await OV.overviewView({ now: NOW });
    check(`${what}: the API answer is as before, with no unknown key`, json(a.mode) === json(want) && !('unknown' in a.mode.paused), json(a.mode));
    const pv = VM.pauseOf(a.mode);
    const viewWant = state === 'on' ? { state: 'on', paused: true, unknown: false, tone: 'bad', text: VM.PAUSE_WORDS.on } : { state: 'off', paused: false, unknown: false, tone: null, text: '' };
    check(`${what}: pauseOf reads ${state}, exactly what the pages' rule reads`, json(pv) === json(viewWant) && pv.paused === pagesRule(a), json(pv));
    const asked = [];
    const ps = await apiOver(a, asked).pauseState();
    check(`${what}: the dashboard's pause read passes the same paused record through`, json(ps?.paused) === json(want.paused), json(ps));
    const banners = LR.bannersFor({ auth: 'ok', paused: pagesRule(a), offline: false, idleAlarm: false }).map((b) => b.kind);
    const lead = HV.overviewLead({ paused: pagesRule(a), needsYou: 0, word: 'All clear' });
    check(`${what}: the paused banner and the Overview lead as before (${state === 'on' ? 'Paused' : 'no banner, All clear'})`, state === 'on' ? banners.includes('paused') && lead.parts[0]?.text === 'Paused' : !banners.includes('paused') && lead.parts.map((p) => p.text).join() === 'All clear', json({ banners, lead }));
  }
  clear();
});

await section('4. pauseOf on answers that cannot tell, and on no answer', async () => {
  const cannotTell = [{ active: 'day' }, { active: 'day', paused: null }, { paused: 'on' }, { paused: [] }, { paused: {} }, { paused: { on: 'yes' } }, { paused: { on: 1 } }, { paused: { on: null, since: null, by: null } }, { paused: { on: false, unknown: true } }];
  const views = cannotTell.map((m) => VM.pauseOf(m));
  check('no paused record, an on that is not true or false, or unknown true: unknown and paused, never off', views.every((v) => json(v) === json(UNKNOWN_VIEW)), json(views));
  const none = [undefined, null, 'paused', 7, true, []].map((m) => VM.pauseOf(m));
  check('no answer yet (not an object): null, nothing shown', none.every((v) => v === null), json(none));
  let threw = null;
  try { for (const m of [Object.create(null), { paused: Object.create(null) }, { get paused() { return { on: true }; } }]) VM.pauseOf(m); } catch (e) { threw = e; }
  check('it never throws on odd objects', threw === null, String(threw));
  const LONG_DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);   // built from char codes: this source holds no long dash
  check('the words are plain one-liners with no dash of the long kinds', Object.values(VM.PAUSE_WORDS).every((s) => typeof s === 'string' && s && !/[\r\n]/.test(s) && !LONG_DASH.test(s)) && Object.isFrozen(VM.PAUSE_WORDS));
});

console.log(`\noverview-pause-unknown: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
