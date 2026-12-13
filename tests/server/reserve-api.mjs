#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The weekly reserve's routes and command: tools/lib/api/reserve.mjs (GET /api/v2/reserve, POST /api/v2/reserve/<id>,
// POST /api/v2/reserve/<id>/override), its place in tools/hq.mjs's v2 glue, and partwise reserve (tools/lib/cli.mjs,
// weekly-reserve.mjs reserveCli). The routes are called in process (handle with a stand-in send), never over a port.
//   A. the read: every id's row (on or off, today's floor, the next change and its time, the week left, held or
//      open), the bounds, no fresh reading asked and nothing written by a read; paths and methods it does not own
//   B. the setting: a write changes only seats.main.reserve and seats.main.lastResort, in one write with no temp file
//      left; seat-a, seat-b, main's other keys and every other key stay as they were; one reserve-setting event per
//      write that changes something, none for one that does not; bad bodies get 400 in plain words and change
//      nothing; an id the reserve is not kept for gets 404; a policy file that cannot be read gets 503
//   C. the override: saved on that part only, one reserve-override event, again changes nothing; 400, 404 and 409
//   D. partwise reserve: the read, a write of floors, margin and staleMinutes, on and off, pick last, the heads-ups,
//      refusals in plain words, the override, a write refused inside a run (a read is not), --help, and the round
//      trip both ways (the command's write in the route's read, the route's write in the command's read)
//   E. the hook: tools/hq.mjs lists reserve in V2_MODULES
// Scratch: %TEMP%\hq-reserve-api-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. HQ_ENV is its
// state folder, HQ_REAL_ENV this worktree, HQ_DISPATCH 0, set before anything loads; every other HQ variable and the
// CLI's config folder variable are dropped. Times are this process's local wall time. Made-up names only. No server,
// no network.
//
//   node tests/server/reserve-api.mjs [--keep]
//
// Prints PASS or FAIL per check and "reserve-api: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ|HQ_.*|NODE_ENV)$/i.test(k) || k === CFG_VAR) delete process.env[k];
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('reserve-api');
const STATE = path.join(SCRATCH, 'state');
const RT = (...f) => path.join(STATE, 'runtime', ...f);
for (const d of [RT(), path.join(STATE, 'tasks')]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { HQ_ENV: STATE, HQ_REAL_ENV: ROOT, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs') });
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'tools', 'lib', ...f.split('/'))).href);
const C = await lib('config.mjs');
const U = await lib('usage.mjs');
const LT = await lib('local-time.mjs');
const W = await lib('weekly-reserve.mjs');
const ROUTE = await lib('api/reserve.mjs');
const CLI = await lib('cli.mjs');
const RULE = await import(pathToFileURL(path.join(ROOT, 'dashboard', 'lib', 'reserve-rule.js')).href);
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
if (!C.IS_SCRATCH || !inside(C.policyPath(), STATE) || !inside(U.limitsDir(), STATE)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }

// ---------- harness ----------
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
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const iso = (ms) => new Date(ms).toISOString();
// the same value whatever the key order
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
const same = (a, b) => canon(a) === canon(b);
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// the week: a reset on a Monday 07:30, local; Friday 09:30 keeps 30% until Saturday 07:30 (made-up floors 3:30, 2:10, 1:2,
// not the docs' example ones)
const RESET = new Date(2027, 0, 18, 7, 30).getTime();
const SAT = RESET - 2 * DAY;
const FRI = RESET - 3 * DAY + 2 * HOUR;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayClock = (ms) => `${DAYS[LT.localParts(ms).wd]} ${LT.localClock(ms)}`;
const FLOORS_IN = [{ daysBeforeReset: 3, keepLeftPct: 30 }, { daysBeforeReset: 2, keepLeftPct: 10 }, { daysBeforeReset: 1, keepLeftPct: 2 }];
const RESERVE_IN = { enabled: true, floors: FLOORS_IN };
const STORED = RULE.checkReserve(RESERVE_IN).settings;
const POLICY = () => C.policyPath();
// a policy with other entries and keys around main's
const BASE = {
  defaults: { model: 'claude-opus-5-5', effort: 'xhigh' },
  projects: { 'garden-shed': { enabled: true } },
  seats: {
    main: { model: 'claude-opus-5-5', effort: 'xhigh' },
    'seat-a': { reserve: { enabled: true, floors: [{ daysBeforeReset: 2, keepLeftPct: 10 }], startMarginPct: 1, staleMinutes: 30 }, lastResort: true, model: 'claude-haiku-5-5' },
    'seat-b': { model: 'claude-sonnet-5-5', lastResort: false },
  },
  resources: { runSlots: 4 },
};
function week(pct, at = FRI - 5 * MIN) {
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  U.record('test-run', { at: iso(at), source: 'cli', sessionId: null, windows: { seven_day: { pct, resetsAt: Math.round(RESET / 1000) } }, models: {}, overage: null, model: null });
}
const events = (type) => (fs.existsSync(RT('events.jsonl')) ? fs.readFileSync(RT('events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e && (!type || e.type === type)) : []);
const tmpLeft = () => fs.readdirSync(RT()).filter((f) => /tmp/i.test(f));
// main's keys aside, the policy as it was
const withoutMain = (p) => { const c = JSON.parse(JSON.stringify(p)); if (c?.seats?.main) { delete c.seats.main.reserve; delete c.seats.main.lastResort; } return c; };

// the route in process
const send = (r, status, obj) => { r.status = status; r.body = obj; return true; };
async function call(method, url, body = null) {
  const res = {}, logs = [];
  const owned = await ROUTE.handle({ method, headers: {} }, res, body, { url, query: new URLSearchParams(), port: 0, log: (l) => logs.push(l), send, getData: async () => ({}) });
  return { owned: owned !== false, status: res.status, body: res.body, logs };
}
// the command in process
async function cli(argv) {
  const out = [], err = [];
  const code = await CLI.main(argv, { out: (s) => out.push(String(s)), err: (s) => err.push(String(s)) });
  return { code, out, err, text: out.join('\n'), errText: err.join('\n') };
}

W._internals.reset();
W._internals.setClock(() => FRI);

// =====================================================================
await section('A. the read', async () => {
  fs.rmSync(POLICY(), { force: true });
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  let r = await call('GET', '/api/v2/reserve');
  const off = r.body?.rows?.[0];
  check('GET with no setting: 200, one row, main as "Your sign-in", reserve off and open', r.owned && r.status === 200 && r.body.rows.length === 1 && off.id === 'main' && off.label === 'Your sign-in' && off.on === false && off.held === false && off.chip === 'reserve off' && off.settings === null && off.lastResort === false, json(r.body));
  check('the read carries the time and the bounds (reserve-rule.js RESERVE_LIMITS)', r.body.now === iso(FRI) && same(r.body.limits, RULE.RESERVE_LIMITS));
  writeJson(POLICY(), { ...BASE, seats: { ...BASE.seats, main: { ...BASE.seats.main, reserve: STORED } } });
  W._internals.dropCache();
  week(50);
  r = await call('GET', '/api/v2/reserve');
  const row = r.body?.rows?.[0] || {};
  check('on, Friday 09:30, 50% used: today keeps 30%, the next change is 10% from Saturday 07:30, 50% left, open', row.on === true && row.floorPct === 30 && same(row.next, { at: iso(SAT), floorPct: 10, words: dayClock(SAT) }) && row.leftPct === 50 && row.usedPct === 50 && row.held === false && row.chip === 'open, keeps 30%' && row.line === '' && row.until === null, json(row));
  check('the row has the setting, the reading and the days left', same(row.settings, STORED) && row.reading === 'ok' && row.stale === false && row.daysLeft === 3 && row.resetAt === iso(RESET) && row.readingAt === iso(FRI - 5 * MIN), json(row));
  week(94);
  const held = (await call('GET', '/api/v2/reserve/')).body?.rows?.[0] || {};
  check(`94% used: held, "${held.line}", until Saturday 07:30`, held.held === true && held.chip === 'held, keeps 30%' && held.line === `holds its weekly reserve: 6% left, keeps 30% until ${dayClock(SAT)}` && held.until === iso(SAT), json(held));
  // a read asks for no fresh reading and writes no event, armed or not
  const calls = [];
  W._internals.setRefresher(async (id) => { calls.push(id); return { ok: false, reason: 'stand-in' }; });
  W.armReserve(true);
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  const before = events().length;
  const stale = (await call('GET', '/api/v2/reserve')).body?.rows?.[0] || {};
  await new Promise((res) => setTimeout(res, 20));
  check('with no reading: held, waiting for a reading; the read asked for none and wrote nothing', stale.held === true && stale.stale === true && stale.chip === 'held, waiting for a reading' && stale.line === 'holds its weekly reserve: waiting for a fresh usage reading' && calls.length === 0 && events().length === before && !fs.existsSync(RT(W.STATE_NAME)), json({ stale, calls }));
  W._internals.reset();
  W._internals.setClock(() => FRI);
  // what the route does not own, and the methods it refuses
  const notMine = await Promise.all(['/api/v2/reserved', '/api/v2/events', '/api/v2/reservex/main'].map((u) => call('GET', u)));
  check('paths that are not its own are left to the next module (false)', notMine.every((x) => !x.owned && x.status === undefined), json(notMine));
  const odd = await Promise.all([call('GET', '/api/v2/reserve/main/other'), call('POST', '/api/v2/reserve/main/override/x', {}), call('GET', '/api/v2/reserve//override')]);
  check('another path under /api/v2/reserve/ is 404', odd.every((x) => x.owned && x.status === 404), json(odd.map((x) => [x.status, x.body])));
  const methods = await Promise.all([call('POST', '/api/v2/reserve', {}), call('GET', '/api/v2/reserve/main'), call('DELETE', '/api/v2/reserve/main/override'), call('PUT', '/api/v2/reserve/main', {})]);
  check('a wrong method is 405 with the method to use', json(methods.map((x) => x.status)) === '[405,405,405,405]' && /use GET$/.test(methods[0].body.error) && /use POST$/.test(methods[1].body.error), json(methods.map((x) => x.body)));
});

await section('B. the setting: only that id\'s keys, atomically, with one event', async () => {
  writeJson(POLICY(), BASE);
  W._internals.dropCache();
  week(50);
  fs.rmSync(RT('events.jsonl'), { force: true });
  const before = readJson(POLICY());
  let r = await call('POST', '/api/v2/reserve/main', { reserve: RESERVE_IN });
  let after = readJson(POLICY());
  check('POST a reserve: 200, changed [reserve], the row shows it on', r.status === 200 && json(r.body.changed) === '["reserve"]' && r.body.id === 'main' && r.body.row.on === true && r.body.row.floorPct === 30, json(r.body));
  check('stored as the rule returns it (floors sorted, margin 3 and staleMinutes 60 filled in)', same(after.seats.main.reserve, STORED) && STORED.floors[0].daysBeforeReset === 1 && STORED.startMarginPct === 3 && STORED.staleMinutes === 60, json(after.seats.main));
  check('main\'s model and effort, seat-a, seat-b and every other key are as they were', same(withoutMain(after), withoutMain(before)) && after.seats.main.model === 'claude-opus-5-5' && same(after.seats['seat-a'], BASE.seats['seat-a']) && same(after.seats['seat-b'], BASE.seats['seat-b']), json(after));
  check('no temp file is left next to it (one atomic write)', tmpLeft().length === 0, json(tmpLeft()));
  let ev = events('reserve-setting');
  check('one reserve-setting event naming the owner and the new setting', ev.length === 1 && ev[0].text === 'Your sign-in: weekly reserve changed by owner: reserve on, floors 3:30, 2:10, 1:2, start margin 3%, fresh within 60 min' && ev[0].by === 'owner' && ev[0].signIn === 'main' && json(ev[0].changed) === '["reserve"]' && same(ev[0].reserve, STORED), json(ev));
  check('the server log gets one line', json(r.logs) === '["weekly reserve: main reserve changed"]', json(r.logs));
  const m1 = fs.statSync(POLICY()).mtimeMs;
  r = await call('POST', '/api/v2/reserve/main', { reserve: RESERVE_IN });
  check('the same reserve again: 200, changed [], nothing written, no event', r.status === 200 && json(r.body.changed) === '[]' && fs.statSync(POLICY()).mtimeMs === m1 && events('reserve-setting').length === 1 && r.logs.length === 0, json(r.body));
  r = await call('POST', '/api/v2/reserve/main', { lastResort: true });
  after = readJson(POLICY());
  ev = events('reserve-setting');
  check('POST lastResort true: changed [lastResort], stored, one event "picked last"', r.status === 200 && json(r.body.changed) === '["lastResort"]' && after.seats.main.lastResort === true && r.body.row.lastResort === true && ev.length === 2 && ev[1].text === 'Your sign-in: weekly reserve changed by owner: picked last', json(ev));
  r = await call('POST', '/api/v2/reserve/main', { reserve: { ...RESERVE_IN, enabled: false, startMarginPct: 5 }, lastResort: false });
  after = readJson(POLICY());
  ev = events('reserve-setting');
  check('both at once: changed both, one event naming both', r.status === 200 && json(r.body.changed) === '["reserve","lastResort"]' && after.seats.main.reserve.enabled === false && after.seats.main.reserve.startMarginPct === 5 && after.seats.main.lastResort === false && ev.length === 3 && ev[2].text === 'Your sign-in: weekly reserve changed by owner: reserve off, floors 3:30, 2:10, 1:2, start margin 5%, fresh within 60 min; picked as usual', json(ev[2]));
  check('still only main\'s keys moved', same(withoutMain(after), withoutMain(before)), json(after));
  // bad bodies: 400 in plain words, nothing written, no event
  const snap = fs.readFileSync(POLICY(), 'utf8');
  const bad = [
    [null, 'the body must be one JSON object: {"reserve": {...}, "lastResort": true or false}'],
    [[{ reserve: RESERVE_IN }], 'the body must be one JSON object: {"reserve": {...}, "lastResort": true or false}'],
    [{}, 'send reserve, lastResort or both'],
    [{ reserve: RESERVE_IN, by: 'seat-a' }, 'unknown key "by": send reserve, lastResort or both'],
    [{ reserve: null }, 'reserve must be an object with enabled, floors, startMarginPct and staleMinutes'],
    [{ reserve: { enabled: 'yes', floors: [] } }, 'reserve.enabled must be true or false'],
    [{ reserve: { enabled: true, floors: 'none' } }, 'reserve.floors must be a list of rows, each with daysBeforeReset and keepLeftPct'],
    [{ reserve: { enabled: true, floors: [{ daysBeforeReset: 9, keepLeftPct: 20 }] } }, 'reserve.floors row 1: daysBeforeReset must be a whole number from 1 to 7'],
    [{ reserve: { enabled: true, floors: [{ daysBeforeReset: 3, keepLeftPct: 95 }] } }, 'reserve.floors row 1: keepLeftPct must be a whole number from 0 to 90'],
    [{ reserve: { enabled: true, floors: [{ daysBeforeReset: 3, keepLeftPct: 20 }, { daysBeforeReset: 3, keepLeftPct: 5 }] } }, 'reserve.floors row 2: daysBeforeReset 3 is already in another row'],
    [{ reserve: { enabled: true, floors: [], startMarginPct: 25 } }, 'reserve.startMarginPct must be a number from 0 to 20'],
    [{ reserve: { enabled: true, floors: [], staleMinutes: 2 } }, 'reserve.staleMinutes must be a whole number from 5 to 1440'],
    [{ lastResort: 'yes' }, 'lastResort must be true or false'],
  ];
  for (const [body, words] of bad) {
    const x = await call('POST', '/api/v2/reserve/main', body);
    check(`400 "${words}"`, x.status === 400 && x.body?.error === words, json(x.body));
  }
  check('after every bad body: the file as it was, no event', fs.readFileSync(POLICY(), 'utf8') === snap && events('reserve-setting').length === 3);
  // ids the reserve is not kept for
  for (const id of ['seat-a', 'seat-b', 'nobody']) {
    const x = await call('POST', `/api/v2/reserve/${id}`, { lastResort: true });
    check(`404 for ${id}, in plain words`, x.status === 404 && x.body?.error === `no sign-in "${id}" here: the reserve is kept for main`, json(x.body));
  }
  check('seat-a and seat-b untouched by the 404s', fs.readFileSync(POLICY(), 'utf8') === snap);
  // a policy file that cannot be read: 503, nothing written
  fs.writeFileSync(POLICY(), '{ "seats": { "main": ');
  const x = await call('POST', '/api/v2/reserve/main', { lastResort: true });
  check(`a policy file that cannot be read: 503 "${x.body?.error}", the file left as it is`, x.status === 503 && /could not be read; nothing was written/.test(x.body?.error || '') && fs.readFileSync(POLICY(), 'utf8') === '{ "seats": { "main": ' && events('reserve-setting').length === 3, json(x.body));
  fs.writeFileSync(POLICY(), snap);
  W._internals.dropCache();
});

// ---------- C. the override ----------
const TASK = '20270115-0930-r001';
const ENDED = '20270115-0930-r002';
function makePart(id, status) {
  writeJson(path.join(STATE, 'tasks', id, 'task.json'), { id, text: 'Paint the garden shed', mode: 'fleet', status: 'running', created: iso(FRI - HOUR), updated: iso(FRI - HOUR), planner: { status: 'done', errors: 0 } });
  writeJson(path.join(STATE, 'tasks', id, 'parts', '1', 'status.json'), { n: 1, title: 'Sand the shed boards', status, round: 1, waiting: '', files: [] });
  writeJson(path.join(STATE, 'tasks', id, 'parts', '2', 'status.json'), { n: 2, title: 'Paint the shed boards', status: 'queued', round: 1, waiting: '', files: [] });
}
const partOf = (id, n) => readJson(path.join(STATE, 'tasks', id, 'parts', String(n), 'status.json'));

await section('C. the override', async () => {
  makePart(TASK, 'queued');
  makePart(ENDED, 'done');
  writeJson(POLICY(), { ...BASE, seats: { ...BASE.seats, main: { ...BASE.seats.main, reserve: STORED } } });
  W._internals.dropCache();
  week(94);
  fs.rmSync(RT('events.jsonl'), { force: true });
  let r = await call('POST', '/api/v2/reserve/main/override', { task: TASK, part: 1 });
  const p1 = partOf(TASK, 1);
  check('POST an override: 200, changed, saved on that part', r.status === 200 && r.body.changed === true && r.body.task === TASK && r.body.part === 1 && same(r.body.override, { id: 'main', by: 'owner', at: iso(FRI) }) && same(p1.reserveOverride, r.body.override) && r.body.row.held === true, json(r.body));
  check('the part keeps every other key, the other part has no override', p1.title === 'Sand the shed boards' && p1.status === 'queued' && !partOf(TASK, 2).reserveOverride);
  let ev = events('reserve-override');
  check('one reserve-override event, warn, with the task and the part', ev.length === 1 && ev[0].level === 'warn' && ev[0].task === TASK && ev[0].part === 1 && ev[0].by === 'owner' && ev[0].text === `Override by owner: part 1 of task ${TASK} may start while the weekly reserve of Your sign-in holds (it holds now)`, json(ev));
  r = await call('POST', '/api/v2/reserve/main/override', { task: TASK, part: '1' });
  check('again (part as digits): 200, changed false, no second event', r.status === 200 && r.body.changed === false && events('reserve-override').length === 1, json(r.body));
  check('the gate lets that part through and holds the other', W.reserveGate({ part: partOf(TASK, 1), now: FRI }) === null && W.reserveGate({ part: partOf(TASK, 2), now: FRI })?.reason === `holds its weekly reserve: 6% left, keeps 30% until ${dayClock(SAT)}`);
  const bad = [
    [{ task: 'nope', part: 1 }, 400, 'task must be a task id (YYYYMMDD-HHMM-xxxx)'],
    [{ task: TASK, part: 0 }, 400, 'part must be a part number (1 or more)'],
    [{ task: TASK, part: 'one' }, 400, 'part must be a part number (1 or more)'],
    [{ task: TASK, part: 1, by: 'seat-a' }, 400, 'unknown key "by": send task and part'],
    [[TASK, 1], 400, 'the body must be one JSON object: {"task": "<task id>", "part": <n>}'],
    [{ task: TASK, part: 9 }, 404, `no part 9 in task ${TASK}`],
    [{ task: ENDED, part: 1 }, 409, `part 1 of task ${ENDED} is done: an override is for a part that still starts`],
  ];
  for (const [body, status, words] of bad) {
    const x = await call('POST', '/api/v2/reserve/main/override', body);
    check(`${status} "${words}"`, x.status === status && x.body?.error === words, json(x.body));
  }
  r = await call('POST', '/api/v2/reserve/seat-a/override', { task: TASK, part: 2 });
  check('an id the reserve is not kept for: 404, part 2 untouched', r.status === 404 && !partOf(TASK, 2).reserveOverride, json(r.body));
  ev = events('reserve-override');
  check('no event for any refused override', ev.length === 1);
});

await section('D. partwise reserve', async () => {
  writeJson(POLICY(), { ...BASE, seats: { ...BASE.seats, main: { ...BASE.seats.main, reserve: STORED } } });
  W._internals.dropCache();
  week(50);
  fs.rmSync(RT('events.jsonl'), { force: true });
  const before = readJson(POLICY());
  let r = await cli(['reserve']);
  const want = [
    'main (Your sign-in): reserve on, floors 3:30, 2:10, 1:2, start margin 3%, fresh within 60 min; pick last off',
    `week: 50% used, 50% left, resets ${dayClock(RESET)}`,
    `today: keeps 30%; 10% from ${dayClock(SAT)}`,
    'now: open, keeps 30%',
  ];
  check('partwise reserve reads: the setting, the week, today\'s floor and the next change, open', r.code === 0 && json(r.out) === json(want) && r.err.length === 0, json(r));
  check('the read wrote nothing', same(readJson(POLICY()), before) && events().length === 0);
  r = await cli(['reserve', 'main', '--floors', '3:25,1:0', '--margin', '2', '--stale=30']);
  let after = readJson(POLICY());
  check('a write of floors, margin and staleMinutes: saved, stored as the rule returns it', r.code === 0 && r.out[0] === 'saved: reserve changed' && same(after.seats.main.reserve, { enabled: true, floors: [{ daysBeforeReset: 1, keepLeftPct: 0 }, { daysBeforeReset: 3, keepLeftPct: 25 }], startMarginPct: 2, staleMinutes: 30 }), json({ r, main: after.seats.main }));
  check('only main\'s reserve moved; seat-a, seat-b and the rest as they were', same(withoutMain(after), withoutMain(before)) && after.seats.main.model === 'claude-opus-5-5');
  let ev = events('reserve-setting');
  check('one reserve-setting event from the command', ev.length === 1 && ev[0].by === 'owner (CLI)' && ev[0].text === 'Your sign-in: weekly reserve changed by owner (CLI): reserve on, floors 3:25, 1:0, start margin 2%, fresh within 30 min', json(ev));
  const viaApi = (await call('GET', '/api/v2/reserve')).body?.rows?.[0] || {};
  check('round trip: the route reads what the command wrote', same(viaApi.settings, after.seats.main.reserve) && viaApi.floorPct === 25, json(viaApi));
  await call('POST', '/api/v2/reserve/main', { reserve: RESERVE_IN, lastResort: true });
  r = await cli(['reserve']);
  check('round trip: the command reads what the route wrote', r.code === 0 && r.out[0] === 'main (Your sign-in): reserve on, floors 3:30, 2:10, 1:2, start margin 3%, fresh within 60 min; pick last on', json(r.out));
  r = await cli(['reserve', '--reserve', 'off']);
  after = readJson(POLICY());
  check('--reserve off keeps the floors and turns it off', r.code === 0 && after.seats.main.reserve.enabled === false && same(after.seats.main.reserve.floors, STORED.floors) && r.out.includes('now: reserve off'), json(r.out));
  r = await cli(['reserve', '--last-resort', 'off']);
  check('--last-resort off', r.code === 0 && readJson(POLICY()).seats.main.lastResort === false && r.out[0] === 'saved: lastResort changed', json(r.out));
  r = await cli(['reserve', '--last-resort', 'off']);
  check('the same again: nothing changed, no event', r.code === 0 && r.out[0] === 'nothing changed: already set that way' && events('reserve-setting').length === 4, json({ out: r.out, n: events('reserve-setting').length }));
  r = await cli(['reserve', '--reserve', 'on', '--floors', 'none']);
  check('on with no floors: saved, with the heads-up that it holds nothing', r.code === 0 && same(readJson(POLICY()).seats.main.reserve.floors, []) && r.out.includes('heads up: the reserve is on with no floors, so it holds nothing'), json(r.out));
  r = await cli(['reserve', '--floors', '3:5,1:20']);
  check('floors that grow toward the reset: saved, with the shrink heads-up', r.code === 0 && r.out.includes(`heads up: ${RULE.SHRINK_NOTE}`), json(r.out));
  const snap = fs.readFileSync(POLICY(), 'utf8');
  const refusals = [
    [['reserve', '--floors', '9:20'], 'reserve refused: reserve.floors row 1: daysBeforeReset must be a whole number from 1 to 7'],
    [['reserve', '--floors', '3-20'], 'reserve refused: --floors: "3-20" is not <days before the reset>:<percent to keep>'],
    [['reserve', '--margin', 'x'], 'reserve refused: --margin must be a number'],
    [['reserve', '--margin', '30'], 'reserve refused: reserve.startMarginPct must be a number from 0 to 20'],
    [['reserve', '--stale', '1'], 'reserve refused: reserve.staleMinutes must be a whole number from 5 to 1440'],
    [['reserve', '--reserve', 'maybe'], 'reserve refused: --reserve must be on or off'],
    [['reserve', '--last-resort', 'yes'], 'reserve refused: --last-resort must be on or off'],
    [['reserve', '--bogus', '1'], 'reserve refused: --bogus is not an option here'],
    [['reserve', '--margin'], 'reserve refused: --margin needs a value'],
    [['reserve', '--margin', '2', '--margin', '3'], 'reserve refused: --margin is given twice'],
    [['reserve', 'main', 'seat-a'], 'reserve refused: one id at most (got main seat-a)'],
    [['reserve', 'seat-a', '--margin', '2'], 'reserve refused: no sign-in "seat-a" here; the reserve is kept for main'],
    [['reserve', '--override', `${TASK}/2`, '--margin', '2'], 'reserve refused: --override goes alone'],
    [['reserve', '--override', 'part-two'], 'reserve refused: --override takes <task>/<part>, like 20270101-0900-a1b2/2 (got part-two)'],
    [['reserve', '--override', `${ENDED}/1`], `reserve refused: part 1 of task ${ENDED} is done: an override is for a part that still starts`],
  ];
  for (const [argv, words] of refusals) {
    const x = await cli(argv);
    check(`exit 1, "${words}"`, x.code === 1 && x.err[0] === words, json(x));
  }
  check('after every refusal: the file as it was, no event', fs.readFileSync(POLICY(), 'utf8') === snap && events('reserve-setting').length === 6, json(events('reserve-setting').length));
  r = await cli(['reserve', '--override', `${TASK}/2`]);
  ev = events('reserve-override');
  check('--override <task>/<part>: saved on that part, one event from the command', r.code === 0 && r.out[0] === `override saved: part 2 of task ${TASK} may start while the reserve holds` && partOf(TASK, 2).reserveOverride?.by === 'owner (CLI)' && ev.length === 1 && ev[0].by === 'owner (CLI)', json({ out: r.out, ev }));
  // inside a run a write refuses; a read does not
  process.env.HQ_TASK = '20270115-0930-r003';
  try {
    const w = await cli(['reserve', '--margin', '4']);
    const o = await cli(['reserve', '--override', `${TASK}/1`]);
    const rd = await cli(['reserve']);
    check('inside a run a write refuses with the run marker, exit 1', w.code === 1 && w.err[0] === 'reserve refused: this runs inside a Partwise run (HQ_TASK is set), and a run never changes the weekly reserve. Ask the user in a NEEDS YOU: line instead.' && o.code === 1 && fs.readFileSync(POLICY(), 'utf8') === snap, json({ w, o }));
    check('inside a run a read still answers', rd.code === 0 && rd.out[0].startsWith('main (Your sign-in): '), json(rd));
  } finally { delete process.env.HQ_TASK; }
  r = await cli(['reserve', '--help']);
  check('partwise reserve --help prints the usage with the reserve lines', r.code === 0 && /^\s+reserve \[<id>\]\s/m.test(r.text) && r.text.includes('--floors <days>:<percent>,...|none') && !/--floors \d/.test(r.text) && r.text.includes('--override <task>/<part>'), r.text);
  r = await cli(['help']);
  check('partwise help names reserve with the other verbs', r.code === 0 && ['init', 'doctor', 'start', 'stop', 'pause', 'resume', 'task', 'reserve'].every((v) => new RegExp(`^\\s+${v}\\b`, 'm').test(r.text)));
  check('no temp file left after the writes', tmpLeft().length === 0, json(tmpLeft()));
});

await section('E. the hook in tools/hq.mjs', async () => {
  const hq = fs.readFileSync(path.join(ROOT, 'tools', 'hq.mjs'), 'utf8');
  const m = /const V2_MODULES = \[([^\]]*)\]/.exec(hq);
  check('V2_MODULES lists reserve, after the modules that were there', !!m && /'events', 'pause', 'overview', 'holds', 'reserve'/.test(m[1]), m ? m[1] : 'no V2_MODULES');
  check('the module it loads exports handle and readAll', typeof ROUTE.handle === 'function' && typeof ROUTE.readAll === 'function');
});

W._internals.reset();
console.log(`\nreserve-api: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
