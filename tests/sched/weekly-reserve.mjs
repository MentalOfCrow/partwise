#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The weekly reserve on the server: tools/lib/weekly-reserve.mjs (the setting, the reading, the gate, its events and the
// one-part override), its hooks in tools/lib/slots.mjs (check, the reserve gate, slotOrder), tools/lib/sched/caps.mjs
// (limitStart), tools/lib/routing.mjs (pickSeat, pickCritic) and tools/lib/dispatch.mjs (runJob, armReserve), and
// tools/lib/usage-read.mjs (the one /usage read). The rule itself is tests/core/reserve-rule.mjs's.
//   A. the setting: no file, a missing, bad or good reserve, a file that turns unreadable (the last good copy stays),
//      a file that is gone, lastResort
//   B. the readings: missing, bad, older than staleMinutes and past the reset each hold with the waiting line; armed,
//      each asks one fresh reading (a stand-in for the read), and a later ask waits for it; a read that fails keeps the
//      start held with its reason and is asked again only after RETRY_MS; a fresh reading opens the gate. Unarmed: no
//      read, no event
//   C. the margin: held and open on each side of 20% plus the 3% margin, the line in the owner's local time, work and
//      short checks at the reserve gate, critic, planner and report starts through limitStart; off and no rows hold
//      nothing; an error inside holds (fail closed)
//   D. through dispatch (runJob, the mock CLI as the run): a part pinned to a slot waits with the line and stays pinned,
//      a priority-1 task's part waits the same, a run already going is never touched, critic, planner and report
//      starts wait with the line; the owner's override lets that part's work gate and critic start through, others
//      still wait, with one reserve-override event. With every worker slot taken (runSlots 1, a lower-priority part's
//      stand-in run on it) a held priority-1 part and planner still wait with the reserve's line, never a slot wait
//      (runJob asks the reserve before any slot wait), so priority.mjs's 5 minutes never start and preemptTick stops
//      nothing; with the reserve off the same jobs wait for the slot
//   E. lastResort in every picker: made-up sign-ins seat-a (slot-1) and seat-b (slot-2): pickSeat, pickCritic, the
//      slot check and acquire, and a critic start through dispatch pick them last and never skip them; with the one
//      real sign-in nothing changes
//   F. hold and release events once per change, none after a restart (runtime/reserve-state.json), the release words;
//      a stale reading writes nothing while its read is in flight: the answer decides (no event, or one hold with why)
//   G. usage-read.mjs: fromUsage, and readUsage against a stand-in CLI script (HQ_CLAUDE_EXE): the fixed read's
//      arguments, a good answer recorded as the all-models week, an answer with no weekly line, one with token use
//      (reads stop, one warn event), one that is not JSON
//   H. the hooks as written: the gate order, limitStart, routing, dispatch's arming and the critic's part, and runJob
//      asking the reserve right after memory admission and before every slot wait
// Scratch: %TEMP%\hq-weekly-reserve-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. HQ_ENV is its
// state folder, HQ_REAL_ENV this worktree, HQ_DISPATCH 0 and HQ_CLAUDE_EXE the mock CLI, set before anything loads;
// every other HQ variable and the CLI's config folder variable are dropped. Memory and disk readings are stand-ins
// (resources.mjs _internals); the usage read is a stand-in (weekly-reserve.mjs _internals.setRefresher) or a stand-in
// script. Times are this process's local wall time, moved in whole hours. Made-up names only. No server, no network.
//
//   node tests/sched/weekly-reserve.mjs [--keep]
//
// Prints PASS or FAIL per check and "weekly-reserve: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ|HQ_.*|NODE_ENV)$/i.test(k) || k === CFG_VAR) delete process.env[k];
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('weekly-reserve');
const STATE = path.join(SCRATCH, 'state');
const PROJ = path.join(SCRATCH, 'proj');
const RT = (...f) => path.join(STATE, 'runtime', ...f);
for (const d of [RT(), path.join(STATE, 'tasks'), PROJ]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { HQ_ENV: STATE, HQ_REAL_ENV: ROOT, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: MOCK });
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'tools', 'lib', ...f.split('/'))).href);
const C = await lib('config.mjs');
const U = await lib('usage.mjs');
const S = await lib('slots.mjs');
const RS = await lib('resources.mjs');
const LT = await lib('local-time.mjs');
const CAPS = await lib('sched/caps.mjs');
const RO = await lib('routing.mjs');
const W = await lib('weekly-reserve.mjs');
const UR = await lib('usage-read.mjs');
const P = await lib('priority.mjs');
const D = await lib('dispatch.mjs');
const RULE = await import(pathToFileURL(path.join(ROOT, 'dashboard', 'lib', 'reserve-rule.js')).href);
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
if (!C.IS_SCRATCH || !inside(U.limitsDir(), STATE) || !inside(C.policyPath(), STATE) || !inside(path.join(C.ENV, 'tasks'), SCRATCH)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }
RS._internals.setReader(() => ({ availGB: 20, commitPct: 50, headroomGB: null }));
RS._internals.setDisk(() => 100);
RS._internals.reset();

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// ---------- the week: floors 3:20, 2:5, 1:0 and a reset on a Monday 07:30, local ----------
const RESET = new Date(2027, 0, 18, 7, 30).getTime();
const SAT = RESET - 2 * DAY, SUN = RESET - DAY;
const FRI = RESET - 3 * DAY + 2 * HOUR;   // Friday 09:30: floor 20 until Saturday 07:30
const FLOORS = [{ daysBeforeReset: 3, keepLeftPct: 20 }, { daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 1, keepLeftPct: 0 }];
const RESERVE = { enabled: true, floors: FLOORS, startMarginPct: 3, staleMinutes: 60 };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayClock = (ms) => `${DAYS[LT.localParts(ms).wd]} ${LT.localClock(ms)}`;
const WAIT = 'holds its weekly reserve: waiting for a fresh usage reading';
const FAILED = (why) => `holds its weekly reserve: no fresh usage reading (${why})`;
const HELD = (left, floor, until, margin = true) => `holds its weekly reserve: ${left}% left, keeps ${floor}%${margin ? ' plus a 3% start margin' : ''} until ${dayClock(until)}`;
const EXTRA = { defaults: { model: 'claude-opus-5-5' }, projects: { proj: { enabled: true } } };
function policy(seats) { writeJson(C.policyPath(), { ...EXTRA, seats }); W._internals.dropCache(); }
const onMain = (reserve = RESERVE, more = {}) => policy({ main: { reserve, ...more }, 'seat-a': { lastResort: false }, 'seat-b': { model: 'claude-haiku-5-5' } });
// one all-models week reading, recorded through the real reader (the file is made new, so an older reading counts)
function week(pct, { at, reset = RESET } = {}) {
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  U.record('test-run', { at: iso(at), source: 'cli', sessionId: null, windows: { seven_day: { pct, resetsAt: reset === null ? null : Math.round(reset / 1000) } }, models: {}, overage: null, model: null });
}
const noWeek = () => fs.rmSync(RT('limits'), { recursive: true, force: true });
const events = (type) => (fs.existsSync(RT('events.jsonl')) ? fs.readFileSync(RT('events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e && (!type || e.type === type)) : []);
const clearEvents = () => fs.rmSync(RT('events.jsonl'), { force: true });
const fresh = () => { W._internals.reset(); W._internals.setClock(null); W._internals.setSignInOf(null); W._internals.setRefresher(null); fs.rmSync(RT(W.STATE_NAME), { force: true }); clearEvents(); };
// a stand-in for the usage read: counts its calls; ok records a fresh reading at the clock the test sets
function standIn({ ok = true, pct = 50, at = () => FRI, reason = 'stand-in: the read gave no answer' } = {}) {
  const calls = [];
  W._internals.setRefresher(async (id) => { calls.push(id); await sleep(5); if (!ok) return { ok: false, reason }; week(pct, { at: at() - MIN }); return { ok: true }; });
  return calls;
}
const settle = async () => { const p = W._internals.refreshOf('main'); if (p) await p; await sleep(5); };

// =====================================================================
await section('A. the setting', async () => {
  fresh();
  fs.rmSync(C.policyPath(), { force: true });
  check('no policy file: off, not picked last', W.readSetting('main').settings === null && W.readSetting('main').lastResort === false);
  policy({ main: { model: 'claude-opus-5-5' } });
  check('an entry with no reserve: off', W.readSetting('main').settings === null);
  policy({ main: { reserve: { enabled: true, floors: [{ daysBeforeReset: 9, keepLeftPct: 20 }] }, lastResort: 'yes' } });
  check('a bad reserve is off and never throws; a lastResort that is not true is false', W.readSetting('main').settings === null && W.readSetting('main').lastResort === false);
  noWeek();
  check('a bad reserve holds nothing: the gate is open with no reading at all', W.reserveGate({ now: FRI }) === null && W.reserveView('main', { now: FRI }).on === false);
  onMain({ enabled: true, floors: [...FLOORS] }, { lastResort: true });
  const good = W.readSetting('main');
  check('a good reserve: on, floors sorted, the margin (3) and staleMinutes (60) filled in; lastResort true', good.settings?.enabled === true && json(good.settings.floors.map((r) => r.daysBeforeReset)) === '[1,2,3]' && good.settings.startMarginPct === 3 && good.settings.staleMinutes === 60 && good.lastResort === true, json(good));
  fs.writeFileSync(C.policyPath(), '{ "seats": { "main": { "reserve": ');   // caught mid-write, or broken by hand
  const kept = W.readSetting('main');
  check('a policy file that turns unreadable keeps the last good setting (a bad read never switches the reserve off)', kept.settings?.enabled === true && kept.lastResort === true, json(kept));
  fs.rmSync(C.policyPath(), { force: true });
  check('a policy file that is gone is no setting: off', W.readSetting('main').settings === null);
  check('the ids: one sign-in, main, shown as "Your sign-in"', json(W.reserveIds()) === '["main"]' && W.LABELS.main === 'Your sign-in' && W.signInOf('slot-3') === 'main');
});

await section('B. missing, bad, stale and past-reset readings: held, one read asked, held with its reason, open once fresh', async () => {
  const cases = [
    ['no reading at all (missing)', () => noWeek(), 'missing'],
    ['a weekly reading with no figure (bad)', () => { fs.mkdirSync(U.limitsDir(), { recursive: true }); writeJson(path.join(U.limitsDir(), U.LIMITS_FILE), { v: 1, windows: {}, models: {}, weekly: { all: { pct: 'x', resetAt: iso(RESET), asOf: iso(FRI - MIN), type: 'seven_day' } } }); }, 'bad'],
    ['a reading 61 minutes old (older than staleMinutes 60)', () => week(10, { at: FRI - 61 * MIN }), 'ok'],
    ['a reading from before its reset (the week rolled)', () => week(10, { at: FRI - 5 * MIN, reset: FRI - MIN }), 'ok'],
  ];
  for (const [name, setUp, kind] of cases) {
    fresh();
    onMain();
    setUp();
    // unarmed: held with the waiting line, nothing asked, nothing written
    const calls = standIn({ ok: true, pct: 50 });
    const g0 = W.reserveGate({ now: FRI });
    check(`${name}: held with "${g0?.reason}", the reading read as ${kind}`, g0?.reason === WAIT && g0.untilMs === null && W.reserveView('main', { now: FRI }).reading === kind && W.reserveView('main', { now: FRI }).stale === true, json(g0));
    check(`${name}: unarmed, no read is asked and no event or state file is written`, calls.length === 0 && events().length === 0 && !fs.existsSync(RT(W.STATE_NAME)));
    // armed: one read, asked once however often the gate is asked while it runs
    W.armReserve(true);
    const g1 = W.reserveGate({ now: FRI });
    const g2 = W.reserveGate({ now: FRI });
    const inFlight = !!W._internals.refreshOf('main');
    await settle();
    check(`${name}: armed, one fresh reading is asked, and asked once while it runs; the start stays held meanwhile`, inFlight && calls.length === 1 && g1?.reason === WAIT && g2?.reason === WAIT, json({ inFlight, calls, g1, g2 }));
    check(`${name}: once the read brings a fresh reading (50% used on Friday, floor 20) the gate opens`, W.reserveGate({ now: FRI }) === null && W.reserveView('main', { now: FRI }).stale === false);
  }
  // a read that fails: held with why, and asked again only after the back-off
  fresh();
  onMain();
  noWeek();
  let t = FRI;
  W._internals.setClock(() => t);
  const calls = standIn({ ok: false, reason: 'stand-in: the CLI gave no answer' });
  W.armReserve(true);
  W.reserveGate({ now: t });
  await settle();
  const g = W.reserveGate({ now: t });
  check(`a read that fails keeps the start held and says why: "${g?.reason}"`, calls.length === 1 && g?.reason === FAILED('stand-in: the CLI gave no answer'), json({ calls, g }));
  t += W.RETRY_MS - 1000;
  W.reserveGate({ now: t });
  check('no second read inside the back-off (RETRY_MS, 10 minutes)', calls.length === 1 && W.RETRY_MS === 10 * MIN);
  t += 2000;
  const again = W.reserveGate({ now: t });
  await settle();
  check('after the back-off the read is asked again, and the line waits for it', calls.length === 2 && again?.reason === WAIT, json({ calls, again }));
  // a read that says ok but leaves the week stale counts as failed
  fresh();
  onMain();
  noWeek();
  W._internals.setRefresher(async () => ({ ok: true }));
  W.armReserve(true);
  W.reserveGate({ now: FRI });
  await settle();
  const stale = W.reserveGate({ now: FRI });
  check(`a read that brings no fresh weekly reading counts as failed: "${stale?.reason}"`, stale?.reason === FAILED('the usage read gave no fresh weekly reading'), json(stale));
  // the reserve off, or on with no rows: nothing asked, nothing held
  for (const [name, reserve] of [['off', { ...RESERVE, enabled: false }], ['on with no floor rows', { ...RESERVE, floors: [] }]]) {
    fresh();
    onMain(reserve);
    noWeek();
    const c = standIn();
    W.armReserve(true);
    check(`the reserve ${name} with no reading: open, no read asked`, W.reserveGate({ now: FRI }) === null && c.length === 0);
  }
  fresh();
});

await section('C. the margin, the line, every start kind at the gate', async () => {
  fresh();
  onMain();
  week(77, { at: FRI - 5 * MIN });
  check('Friday 09:30, 77% used: 23% left is 20% plus the 3% margin, open (work check gets a slot)', W.reserveGate({ now: FRI }) === null && S.check({ kind: 'work', live: [], now: FRI }).ok === true);
  week(77.1, { at: FRI - 5 * MIN });
  const g = W.reserveGate({ now: FRI });
  const want = HELD('22.9', 20, SAT);
  check(`77.1% used: held, "${g?.reason}" (the owner's local time, until the floor changes)`, g?.reason === want && g.untilMs === SAT, json(g));
  for (const kind of ['work', 'short', 'critic', 'planner']) {
    const v = S.check({ kind, live: [], now: FRI });
    check(`slots.mjs check (${kind}) refuses at the reserve gate with the line`, v.ok === false && v.gate === 'reserve' && v.reason === want && v.untilMs === SAT && v.until === iso(SAT), json(v));
  }
  const ac = S.acquire({ runId: 'weekly-reserve-test-1', kind: 'work', now: FRI });
  check('acquire books no slot while it holds', ac.ok === false && ac.gate === 'reserve' && S.liveRuns().length === 0, json(ac));
  for (const [kind, word] of [['critic', 'critic'], ['planner', 'planner'], ['report', 'report'], ['summary', 'report']]) {
    const l = CAPS.limitStart(kind, { now: FRI });
    check(`limitStart(${kind}) after the limit gate: "${l?.reason}"`, l?.reason === `${want}; ${word} start held` && l.gate === 'reserve' && l.untilMs === SAT, json(l));
  }
  const sg = CAPS.startGate({ n: 1 }, { id: '20270115-0930-a001' }, { jobs: [], now: FRI });
  check('a work start\'s gate (caps.mjs startGate) gives the same line', sg?.reason === want && sg.gate === 'reserve', json(sg));
  for (const [kind, tail] of [['work', ''], ['critic', '; critic start held'], ['planner', '; planner start held'], ['summary', '; report start held']]) {
    const rf = CAPS.reserveFirst(kind, { now: FRI });
    check(`reserveFirst(${kind}), asked before any slot wait, gives the words of the start's own gate: "${rf?.reason}"`, rf?.reason === `${want}${tail}` && rf.gate === 'reserve' && rf.untilMs === SAT && rf.until === iso(SAT), json(rf));
  }
  week(98, { at: SUN + 2 * HOUR });
  check(`the last day at 98% used keeps 0% plus the margin until the reset: "${W.reserveGate({ now: SUN + 3 * HOUR })?.reason}"`, W.reserveGate({ now: SUN + 3 * HOUR })?.reason === HELD('2', 0, RESET));
  week(94, { at: FRI - 5 * MIN });
  check(`under the floor the line names no margin: "${W.reserveGate({ now: FRI })?.reason}"`, W.reserveGate({ now: FRI })?.reason === HELD('6', 20, SAT, false));
  onMain({ ...RESERVE, enabled: false });
  check('the reserve off: open at 94% used', W.reserveGate({ now: FRI }) === null && S.check({ kind: 'work', live: [], now: FRI }).ok === true && ['work', 'critic', 'planner', 'summary'].every((kind) => CAPS.reserveFirst(kind, { now: FRI }) === null));
  // fail closed: an error inside the reserve gate holds every kind
  CAPS._internals.setReserveGate(() => { throw new RangeError('stand-in failure'); });
  const boom = CAPS.limitStart('critic', { now: FRI });
  const boomFirst = CAPS.reserveFirst('work', { now: FRI });
  CAPS._internals.setReserveGate(() => undefined);
  const silent = CAPS.limitStart('planner', { now: FRI });
  CAPS._internals.setReserveGate(null);
  check(`an error inside the reserve gate holds a critic start: "${boom?.reason}"`, boom?.gate === 'check' && boom.reason === 'holds its weekly reserve: its check failed (RangeError), so the critic start is held until it works', json(boom));
  check(`and holds a work start asked before any slot wait (reserveFirst): "${boomFirst?.reason}"`, boomFirst?.gate === 'check' && boomFirst.reason === 'holds its weekly reserve: its check failed (RangeError), so the work start is held until it works', json(boomFirst));
  check('a reserve gate that gives no answer holds too', silent?.gate === 'check' && /^holds its weekly reserve: its check failed \(TypeError\)/.test(silent.reason), json(silent));
  W._internals.setUsageLib({ readLimits: () => { throw new Error('stand-in reader failure'); }, limitsDir: () => U.limitsDir(), LIMITS_FILE: U.LIMITS_FILE });
  onMain();
  const unread = W.reserveGate({ now: FRI });
  W._internals.setUsageLib(null);
  check(`a limit reader that throws: the reading reads as bad, held: "${unread?.reason}"`, unread?.reason === WAIT, json(unread));
  check('decide (pure) holds on a given reserve reading and lets a left-out one through', S.decide({ kind: 'work', readings: { k: 5, hold: { held: false }, memory: '', disk: { freeGB: 100 }, reserve: { reason: want, untilMs: SAT } } }).gate === 'reserve' && S.decide({ kind: 'work', readings: { k: 5, hold: { held: false }, memory: '', disk: { freeGB: 100 } } }).ok === true);
  fresh();
});

// ---------- D. through dispatch ----------
const H = D.holdStore;
const I = D._internals;
const TASKS = path.join(STATE, 'tasks');
let serial = 0;
const newTaskId = () => `20270115-0930-w${String(++serial).padStart(3, '0')}`;
function baseTask(id, more) {
  const t0 = FRI - 30 * MIN;
  return { id, text: `Paint the garden shed (${id})`, mode: 'fleet', seat: null, project: 'proj', cwd: PROJ, maxParts: 6, budgetTokens: null, allowApi: false, model: null, effort: null, by: null, status: 'running', created: iso(t0), updated: iso(t0), tokensUsed: 0, costUsd: 0, error: null, messages: [], planner: { status: 'done', errors: 0 }, summary: null, ...more };
}
function basePart(n, more) {
  const t0 = FRI - 20 * MIN;
  return { n, title: `Sand the shed boards ${n}`, summary: null, persona: 'engineer', prompt: 'Sand the boards.', files: [], dependsOn: [], acceptance: ['The boards are smooth.'], pinned: null, kind: 'code', estMinutes: 10, flex: false, group: null, skipCritic: false, soloReason: null, chain: null, preferPersona: null, modelHint: null, inputs: [], status: 'queued', round: 1, maxRounds: 2, owner: null, authors: [], attempts: [], errors: 0, criticErrors: 0, sessionId: null, sessionSeat: null, notes: null, followup: null, tokensUsed: 0, costUsd: 0, filesChanged: [], logTail: [], critic: null, waiting: '', cwd: PROJ, ...more };
}
const doneWork = (seat = 'slot-3') => ({ status: 'reviewing', owner: seat, authors: [seat], attempts: [{ kind: 'work', seat, round: 1, started: iso(FRI - 20 * MIN), ended: iso(FRI - 12 * MIN), outcome: 'done' }] });
function makeJob(kind, { task = {}, part = {} } = {}) {
  const id = newTaskId();
  if (kind === 'planner') writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, { status: 'planning', planner: { status: 'queued', errors: 0 }, ...task }));
  else if (kind === 'summary') { writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, { status: 'summarizing', summary: { status: 'queued' }, ...task })); writeJson(path.join(TASKS, id, 'parts', '1', 'status.json'), basePart(1, { status: 'done' })); }
  else { writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, task)); writeJson(path.join(TASKS, id, 'parts', '1', 'status.json'), basePart(1, kind === 'critic' ? { ...doneWork(), ...part } : part)); }
  const t = H.loadTask(id);
  const p = kind === 'critic' || kind === 'work' ? H.loadPart(id, 1) : null;
  const job = p ? { kind, task: t, part: p, age: 0, save: () => H.savePart(id, p) } : { kind, task: t, age: 0 };
  const key = `${id}/${kind}/${p ? 1 : 0}`;
  const record = () => (p ? H.loadPart(id, 1) : H.loadTask(id)?.[kind]);
  return { id, job, key, record };
}
const runOnce = (job) => I.runJob(job, []);
async function endRun(id) {
  const t = JSON.parse(fs.readFileSync(path.join(TASKS, id, 'task.json'), 'utf8'));
  t.status = 'cancelled';
  writeJson(path.join(TASKS, id, 'task.json'), t);
  const until = Date.now() + 60000;
  while ([...I.JOBS.keys()].some((k) => k.startsWith(`${id}/`)) && Date.now() < until) await sleep(50);
  await sleep(100);
  return ![...I.JOBS.keys()].some((k) => k.startsWith(`${id}/`));
}

await section('D. through dispatch: pinned and priority parts wait, running runs untouched, the override', async () => {
  fresh();
  onMain();
  I.setClock(() => FRI);
  W._internals.setClock(() => FRI);
  week(50, { at: FRI - 5 * MIN });
  // a run that is going before the reserve holds: a planner start while it is open
  const run = makeJob('planner');
  const pr = runOnce(run.job);
  check('while open a planner start goes on to slot-1 (a live run of the mock CLI)', I.JOBS.has(run.key) && run.record()?.status === 'running' && run.record()?.seat === 'slot-1', json({ live: [...I.JOBS.keys()], rec: run.record() }));
  // now the week is used down to 94%: the reserve holds
  week(94, { at: FRI - 5 * MIN });
  const line = HELD('6', 20, SAT, false);
  const pin = makeJob('work', { part: { pinned: 'slot-3' } });
  await runOnce(pin.job);
  const pr1 = pin.record();
  check(`a part pinned to slot-3 waits with the line, "${pr1?.waiting}", and stays pinned there (not moved)`, pr1?.waiting === line && pr1.pinned === 'slot-3' && pr1.status === 'queued' && !I.JOBS.has(pin.key), json(pr1));
  const prio = makeJob('work', { task: { priority: 1 } });
  await runOnce(prio.job);
  const pp = prio.record();
  check('a priority-1 task\'s part waits the same: priority does not lift the reserve', pp?.waiting === line && !I.JOBS.has(prio.key), json(pp));
  check('the line is no slot wait, so no priority stop frees a slot for it and no slot is held for it', !P._internals.SLOT_WAIT.test(line) && !P._internals.HOLD_WAIT.test(line));
  for (const kind of ['critic', 'summary']) {
    const j = makeJob(kind);
    await runOnce(j.job);
    const w = kind === 'critic' ? 'critic' : 'report';
    check(`a ${w} start waits with "${j.record()?.waiting}"`, j.record()?.waiting === `${line}; ${w} start held` && !I.JOBS.has(j.key), json(j.record()));
  }
  const pl = makeJob('planner');
  await runOnce(pl.job);
  check('a planner start waits with the line too', pl.record()?.waiting === `${line}; planner start held` && !I.JOBS.has(pl.key));
  check('the run that was going is untouched: still live, its record still running, nothing stopped or paused', I.JOBS.has(run.key) && run.record()?.status === 'running' && !I.JOBS.get(run.key)?.paused, json(run.record()));
  // the owner's override, one part only
  const crit = makeJob('critic');
  const other = makeJob('critic');
  clearEvents();
  const ov = W.overridePart({ task: crit.id, part: 1, by: 'owner', store: H, now: FRI });
  check('the override is saved on that part only (part.reserveOverride)', ov.ok === true && ov.changed === true && crit.record()?.reserveOverride?.id === 'main' && crit.record().reserveOverride.by === 'owner' && !other.record()?.reserveOverride, json(ov));
  const ev = events('reserve-override');
  check('one reserve-override event, warn, naming the task and the part', ev.length === 1 && ev[0].level === 'warn' && ev[0].task === crit.id && ev[0].part === 1 && ev[0].signIn === 'main' && ev[0].text === `Override by owner: part 1 of task ${crit.id} may start while the weekly reserve of Your sign-in holds (it holds now)`, json(ev));
  const again = W.overridePart({ task: crit.id, part: 1, by: 'owner', store: H, now: FRI });
  check('the same override again changes nothing and writes no second event', again.ok === true && again.changed === false && events('reserve-override').length === 1);
  check('the overridden part\'s work gate lets it through; another part is still held', CAPS.startGate(crit.record(), crit.job.task, { jobs: [], now: FRI }) === null && CAPS.startGate(other.record(), other.job.task, { jobs: [], now: FRI })?.gate === 'reserve');
  crit.job.part = crit.record();
  crit.job.save = () => H.savePart(crit.id, crit.job.part);
  const pc = runOnce(crit.job);
  const cr = crit.record();
  check('through dispatch the overridden part\'s critic starts while the reserve holds', I.JOBS.has(crit.key) && !!cr?.criticSeat && cr.waiting === '', json({ live: [...I.JOBS.keys()], cr }));
  await runOnce(other.job);
  check('the other part\'s critic still waits with the line', other.record()?.waiting === `${line}; critic start held` && !I.JOBS.has(other.key));
  const bad = [W.overridePart({ task: 'nope', part: 1 }), W.overridePart({ task: crit.id, part: 0 }), W.overridePart({ task: crit.id, part: 9 }), W.overridePart({ id: 'seat-a', task: crit.id, part: 1 })];
  check('a bad task id or part number is 400, a missing part or an unknown id 404', json(bad.map((r) => r.status)) === '[400,400,404,404]', json(bad));
  const ended = makeJob('work', { part: { status: 'done' } });
  const late = W.overridePart({ task: ended.id, part: 1, now: FRI });
  check('a part that has ended gets 409: the override is for a part that still starts', late.ok === false && late.status === 409, json(late));
  const e1 = await endRun(crit.id); await pc;
  const e2 = await endRun(run.id); await pr;
  check('the runs end on their own once their tasks are cancelled; nothing is left live', e1 && e2 && I.JOBS.size === 0, json([...I.JOBS.keys()]));
  // every worker slot taken: one run slot (runSlots 1), held by a lower-priority task's part (a stand-in run in the
  // dispatcher's live runs whose stop is only counted). A held priority-1 part and planner wait with the reserve's line,
  // not a slot wait, so the priority rule's 5 minutes never start and no run is stopped for a start that cannot go on
  RS._internals.setConfig({ runSlots: 1 });
  P._reset();
  const low = makeJob('work', { part: { status: 'running', owner: 'slot-1', authors: ['slot-1'], attempts: [{ kind: 'work', seat: 'slot-1', round: 1, started: iso(FRI - 40 * MIN) }] } });
  const lowKey = `${low.id}/work/1`;
  let kills = 0;
  I.JOBS.set(lowKey, { id: low.id, n: 1, kind: 'work', seat: 'slot-1', lane: null, tail: [], handle: { kill: () => { kills++; } } });
  try {
    week(94, { at: FRI - 5 * MIN });
    const pw = makeJob('work', { task: { priority: 1 } });
    const pp = makeJob('planner', { task: { priority: 1 } });
    await runOnce(pp.job);
    await runOnce(pw.job);
    check(`one run slot, taken by a lower-priority part: a held priority-1 part waits with the reserve's line, "${pw.record()?.waiting}", not a slot wait`, pw.record()?.waiting === line && !I.JOBS.has(pw.key), json(pw.record()));
    check(`a held priority-1 planner waits with "${pp.record()?.waiting}", not a slot wait`, pp.record()?.waiting === `${line}; planner start held` && !I.JOBS.has(pp.key), json(pp.record()));
    clearEvents();
    const jobs = [pp.job, pw.job];   // the tick's order: planners first
    const t0 = P.preemptTick({ jobs, running: I.JOBS, now: FRI });
    const t1 = P.preemptTick({ jobs, running: I.JOBS, now: FRI + 6 * MIN });
    const lowRun = I.JOBS.get(lowKey);
    check('the priority rule counts no wait for them: its 5 minutes never start, and 6 minutes later it stops nothing (no stop, no priority-preempt event, the run not paused)', t0 === null && t1 === null && P._internals.clock.since(pw.id) === null && P._internals.clock.since(pp.id) === null && events('priority-preempt').length === 0 && kills === 0 && !!lowRun && !lowRun.paused && !lowRun.preemptedFor, json({ t0, t1, kills, clock: P._internals.clock.snapshot(), ev: events('priority-preempt') }));
    // the order is what does it: with the reserve off the same jobs wait for the slot, the wait the priority rule counts
    onMain({ ...RESERVE, enabled: false });
    await runOnce(pw.job);
    await runOnce(pp.job);
    check('with the reserve off the same part and planner wait for the slot, the wait the priority rule counts (so with it on, the reserve was asked first)', pw.record()?.waiting === 'waiting for a free worker slot' && pp.record()?.waiting === 'waiting for a free worker slot' && P._internals.SLOT_WAIT.test(pw.record().waiting), json([pw.record()?.waiting, pp.record()?.waiting]));
  } finally {
    I.JOBS.delete(lowKey);
    RS._internals.setConfig(null);
    P._reset();
  }
  I.setClock(null);
  fresh();
});

await section('E. lastResort in every picker: last, never skipped', async () => {
  fresh();
  const map = { 'slot-1': 'seat-a', 'slot-2': 'seat-b' };
  W._internals.setSignInOf((slot) => map[slot] || 'main');
  policy({ main: { lastResort: false }, 'seat-a': { lastResort: true }, 'seat-b': { lastResort: false } });
  const k = S.poolSize();
  check('the pick order puts slot-1 (seat-a, picked last) after every other slot', json(S.slotOrder(k)) === json([...S.slotIds(k).slice(1), 'slot-1']), json(S.slotOrder(k)));
  check('pickSeat takes slot-2 first', RO.pickSeat({}).seat === 'slot-2');
  check('pickCritic takes slot-2 first', RO.pickCritic({ authors: ['slot-3'] }).seat === 'slot-2');
  const others = S.slotIds(k).filter((s) => s !== 'slot-1');
  check('never skipped: with every other slot busy, pickSeat and pickCritic take slot-1', RO.pickSeat({ busy: others }).seat === 'slot-1' && RO.pickCritic({ busy: new Set(others) }).seat === 'slot-1');
  check('a slot the caller prefers is still taken first when free (an explicit pick)', RO.pickSeat({ prefer: 'slot-1' }).seat === 'slot-1');
  week(10, { at: Date.now() - 5 * MIN, reset: Date.now() + 2 * DAY });
  check('the slot check gives slot-2 first', S.check({ kind: 'work', live: [] }).slot === 'slot-2');
  const lastOne = S.check({ kind: 'work', live: others.map((slot) => ({ kind: 'planner', slot })) });
  check('the slot check gives slot-1 when every other slot is in use', lastOne.ok === true && lastOne.slot === 'slot-1', json(lastOne));
  S._internals.reset();
  const a1 = S.acquire({ runId: 'lr-1', kind: 'short' });
  check('acquire books slot-2 first', a1.ok && a1.slot === 'slot-2', json(a1));
  S._internals.reset();
  policy({ main: {}, 'seat-a': { lastResort: true }, 'seat-b': { lastResort: true } });
  check('both picked last: slot-1 and slot-2 come after the rest, in their own order', json(S.slotOrder(k)) === json([...S.slotIds(k).slice(2), 'slot-1', 'slot-2']) && RO.pickSeat({}).seat === 'slot-3');
  // through dispatch: a critic start picks through pickCritic
  policy({ main: {}, 'seat-a': { lastResort: true } });
  I.setClock(() => Date.now());
  const j = makeJob('critic');
  const pc = runOnce(j.job);
  check('through dispatch a critic start lands on slot-2, not on slot-1 picked last', I.JOBS.has(j.key) && j.record()?.criticSeat === 'slot-2', json(j.record()));
  await endRun(j.id); await pc;
  I.setClock(null);
  // the one real sign-in: every slot is main's, so pick last changes no pick
  W._internals.setSignInOf(null);
  policy({ main: { lastResort: true } });
  check('one sign-in picked last: every slot is its, so the order is slot-1 to slot-K as before', json(S.slotOrder(k)) === json(S.slotIds(k)) && RO.pickSeat({}).seat === 'slot-1');
  fresh();
});

await section('F. hold and release events once per change, none after a restart', async () => {
  fresh();
  onMain();
  week(94, { at: FRI - 5 * MIN });
  W.armReserve(true);
  for (let i = 0; i < 5; i++) W.reserveGate({ now: FRI });
  const holds = events('reserve-hold');
  check('five asks while it holds: one reserve-hold event with the line', holds.length === 1 && holds[0].line === HELD('6', 20, SAT, false) && holds[0].signIn === 'main' && holds[0].level === 'info' && holds[0].floorPct === 20 && holds[0].leftPct === 6, json(holds));
  const st = readJson(RT(W.STATE_NAME));
  check('runtime/reserve-state.json keeps the held state', st?.ids?.main?.held === true && st.ids.main.line === holds[0].line, json(st));
  W._internals.reset(); W.armReserve(true);   // a restart: the module state is new, the file stays
  W.reserveGate({ now: FRI });
  check('after a restart, still held: no second reserve-hold', events('reserve-hold').length === 1);
  week(60, { at: FRI - 5 * MIN });
  for (let i = 0; i < 3; i++) W.reserveGate({ now: FRI });
  const rel = events('reserve-release');
  check('the week fits again: one reserve-release with plain words', rel.length === 1 && rel[0].text === 'Your sign-in: new parts start again, 40% of the week is left and it keeps 20%' && rel[0].leftPct === 40, json(rel));
  check('the state file no longer says held', !readJson(RT(W.STATE_NAME))?.ids?.main);
  week(94, { at: FRI - 5 * MIN });
  W.reserveGate({ now: FRI });
  onMain({ ...RESERVE, enabled: false });
  W.reserveGate({ now: FRI });
  const r2 = events('reserve-release');
  check('held again, then switched off: one more hold, then a release that says the reserve is off', events('reserve-hold').length === 2 && r2.length === 2 && r2[1].text === 'Your sign-in: new parts start again, the weekly reserve is off', json(r2));
  W.reserveGate({ now: FRI });
  check('no more events while nothing changes', events('reserve-hold').length === 2 && events('reserve-release').length === 2);
  // a stale reading: the hold that only waits for the read in flight is no change yet, the read's answer decides
  fresh();
  onMain();
  noWeek();
  standIn({ ok: true, pct: 50 });
  W.armReserve(true);
  W.reserveGate({ now: FRI });
  await settle();
  W.reserveGate({ now: FRI });
  check('a stale reading whose read opens the gate writes no hold and no release', events('reserve-hold').length === 0 && events('reserve-release').length === 0, json(events()));
  fresh();
  onMain();
  noWeek();
  standIn({ ok: false, reason: 'stand-in: no answer' });
  W.armReserve(true);
  W.reserveGate({ now: FRI });
  const inFlight = events('reserve-hold').length;
  await settle();
  W.reserveGate({ now: FRI });
  const h = events('reserve-hold');
  check('a read that fails: no hold while it is in flight, then one hold that says why', inFlight === 0 && h.length === 1 && h[0].line === FAILED('stand-in: no answer'), json(h));
  fresh();
});

await section('G. usage-read.mjs: the answer and the read (a stand-in CLI script)', async () => {
  const at = Date.UTC(2027, 0, 15, 9, 30);
  const text = ['Current session: 12% used - resets 3pm (UTC)', 'Current week (all models): 41.5% used - resets Jan 18, 2027, 7:30am (UTC)', 'Current week (Opus): 3% used'].join('\n');
  const obs = UR.fromUsage(text, { now: at });
  check('fromUsage: the session, the all-models week with its reset, a model week with none', obs?.source === 'cli' && obs.windows.five_hour?.pct === 12 && obs.windows.seven_day?.pct === 41.5 && obs.windows.seven_day.resetsAt === Date.UTC(2027, 0, 18, 7, 30) / 1000 && obs.models.seven_day_opus?.pct === 3 && obs.models.seven_day_opus.resetsAt === null, json(obs));
  check('fromUsage: no usage line is null', UR.fromUsage('Not signed in.', { now: at }) === null && UR.fromUsage('', { now: at }) === null);
  // the stand-in CLI: answers by the mode it is given, and writes down the arguments it got. Its week resets at 07:30 UTC
  // two to three days after this run's clock, written with its year as the CLI writes a date, so its answer is read
  // back before that reset on any date this suite runs
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ahead = new Date(Date.now() + 3 * DAY);
  const standReset = Date.UTC(ahead.getUTCFullYear(), ahead.getUTCMonth(), ahead.getUTCDate(), 7, 30);
  const resetWords = `${MON[ahead.getUTCMonth()]} ${ahead.getUTCDate()}, ${ahead.getUTCFullYear()}, 7:30am (UTC)`;
  const STAND = path.join(SCRATCH, 'standin-cli.mjs');
  const ARGS = path.join(SCRATCH, 'standin-args.jsonl');
  fs.writeFileSync(STAND, [
    "import fs from 'node:fs';",
    `fs.appendFileSync(${JSON.stringify(ARGS)}, JSON.stringify({ args: process.argv.slice(2), role: process.env.HQ_ROLE || null, kind: process.env.HQ_KIND || null, cwd: process.cwd() }) + '\\n');`,
    'const mode = process.env.PW_STANDIN_MODE || "ok";',
    `const week = ${JSON.stringify(`Current session: 20% used - resets 3pm (UTC)\nCurrent week (all models): 33% used - resets ${resetWords}`)};`,
    'if (mode === "nojson") { process.stdout.write("not an answer"); process.exit(1); }',
    'const result = mode === "noweek" ? "Current session: 20% used - resets 3pm (UTC)" : week;',
    'const usage = { input_tokens: mode === "tokens" ? 7 : 0, output_tokens: 0 };',
    'process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result, usage }));',
  ].join('\n'));
  process.env.HQ_CLAUDE_EXE = STAND;
  try {
    noWeek();
    process.env.PW_STANDIN_MODE = 'ok';
    const ok = await UR.readUsage();
    const got = fs.readFileSync(ARGS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const a = got[0]?.args || [];
    const all = U.readLimits(null, Date.now())?.weekly?.all;
    check(`a good answer: ok, recorded as the all-models week (33%), its reset the stand-in's (${resetWords})`, ok.ok === true && all?.pct === 33 && Date.parse(all.resetAt) === standReset && all.rolled !== true, json({ ok, all, standReset: iso(standReset) }));
    check('the read is the fixed one: -p /usage, json, no session kept, one turn, the small model, strict MCP', a[0] === '-p' && a[1] === '/usage' && a.includes('--no-session-persistence') && a[a.indexOf('--max-turns') + 1] === '1' && a[a.indexOf('--model') + 1] === UR.READ_MODEL && a[a.indexOf('--output-format') + 1] === 'json' && a.includes('--strict-mcp-config'), json(a));
    check('it runs as a headless run of role usage, in <state>/runtime/usage-read', got[0]?.role === 'usage' && got[0]?.kind === 'headless' && path.resolve(got[0]?.cwd || '').toLowerCase() === path.resolve(RT('usage-read')).toLowerCase(), json(got[0]));
    noWeek();
    process.env.PW_STANDIN_MODE = 'noweek';
    const nw = await UR.readUsage();
    check(`an answer with no weekly line fails with the API key reason: "${nw.reason}"`, nw.ok === false && nw.reason === 'the /usage answer had no weekly line: a sign-in with an API key sends no weekly reading' && U.readLimits(null, Date.now())?.weekly?.all === undefined, json(nw));
    process.env.PW_STANDIN_MODE = 'nojson';
    const nj = await UR.readUsage();
    check(`an answer that is not JSON fails: "${nj.reason}"`, nj.ok === false && /exit code 1/.test(nj.reason), json(nj));
    clearEvents();
    process.env.PW_STANDIN_MODE = 'tokens';
    const tk = await UR.readUsage();
    process.env.PW_STANDIN_MODE = 'ok';
    const after = await UR.readUsage();
    const warn = events('usage-read');
    check('an answer that reports tokens stops every later read in this process, with one warn event', tk.ok === false && after.ok === false && /^usage reads stopped/.test(after.reason) && warn.length === 1 && warn[0].level === 'warn', json({ tk, after, warn }));
    check('the stopped read did not start the CLI again', fs.readFileSync(ARGS, 'utf8').split('\n').filter(Boolean).length === 4);
  } finally {
    UR._internals.reset();
    process.env.HQ_CLAUDE_EXE = MOCK;
    delete process.env.PW_STANDIN_MODE;
  }
  const runDirs = fs.existsSync(RT('run-env')) ? fs.readdirSync(RT('run-env')) : [];
  check('each read\'s run folder is removed when it ends', runDirs.length === 0, json(runDirs));
});

await section('H. the hooks as written', async () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, 'tools', 'lib', ...f.split('/')), 'utf8').replace(/\r\n/g, '\n');
  const SL = src('slots.mjs'), CA = src('sched/caps.mjs'), RT2 = src('routing.mjs'), DI = src('dispatch.mjs'), WR = src('weekly-reserve.mjs');
  const chk = SL.slice(SL.indexOf('export function check('), SL.indexOf('\n}\n', SL.indexOf('export function check(')));
  const order = ['limitVerdict(', 'memoryVerdict(', 'diskVerdict(', 'reserveVerdict(', 'slotVerdict('].map((x) => chk.indexOf(x));
  check('slots.mjs check asks limit, memory, disk, reserve, slot in that order (the reserve never reads while memory refuses)', order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])) && json(S.GATES) === json(['limit', 'memory', 'disk', 'reserve', 'slot']), json(order));
  const ls = CA.slice(CA.indexOf('export function limitStart('), CA.indexOf('\n}\n', CA.indexOf('export function limitStart(')));
  check('caps.mjs limitStart asks the limit gate first, then the reserve with the part', ls.indexOf('LIMIT_GATE(now)') >= 0 && ls.indexOf('reserveStart(word, part, now)') > ls.indexOf('LIMIT_GATE(now)'));
  check('routing.mjs picks in slots.mjs slotOrder', /const all = slots\.slotOrder\(/.test(RT2));
  check('dispatch.mjs arms the reserve with its dispatcher and passes the part to the critic\'s limitStart', DI.includes('armReserve(() => DISPATCHER.running);') && DI.includes("limitStart('critic', { now: clock(), part })"));
  const rj = (() => { const a = DI.indexOf('async function runJob('); return a < 0 ? '' : DI.slice(a, DI.indexOf('\n}\n', a)); })();
  const mem = rj.indexOf('if (mem) return'), rf = rj.indexOf('reserveFirst(job.kind, { now: clock(), part })');
  const slotWaits = [...rj.matchAll(/prio\.holdGate\(|waiting for a free (?:worker|critic) slot|if \(!room\) return;/g)].map((m) => m.index);
  check('dispatch.mjs runJob asks the reserve (caps.mjs reserveFirst, with the part) right after memory admission and before every slot wait: the priority hold, the critic allowance, the planner, report and work rooms', /import \{[^}]*\breserveFirst\b[^}]*\} from '\.\/sched\/caps\.mjs'/.test(DI) && mem > 0 && rf > mem && slotWaits.length === 5 && slotWaits.every((i) => i > rf), json({ mem, rf, slotWaits }));
  check('usage-read.mjs loads only on the first read (no import of it at load)', !/^import[^\n]*usage-read\.mjs/m.test(WR) && WR.includes("await import('./usage-read.mjs')"));
  check('the rule is the shared module (dashboard/lib/reserve-rule.js)', /from '\.\.\/\.\.\/dashboard\/lib\/reserve-rule\.js'/.test(WR) && typeof RULE.checkReserve === 'function');
});

S._internals.reset();
RS._internals.setReader(null);
RS._internals.setDisk(null);
W._internals.reset();
console.log(`\nweekly-reserve: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
