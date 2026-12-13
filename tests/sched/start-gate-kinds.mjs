#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The usage-limit gate covers every start: tools/lib/sched/caps.mjs limitStart, asked by
// tools/lib/dispatch.mjs runJob before the seat pick of a critic, a planner and a report start, next to the work start's
// startGate. The limit readings go through the real limit reader (usage.mjs fromStream and record) from the recorded
// states in tests/fixtures/scheduler/*.json (read only), the way tests/sched/scheduler-lite.mjs applies them.
//   A. limitStart on its own: over the limit (wait-rest: the session refused, its reset in 6 min) a critic, a planner,
//      a report (or summary) start each get one plain line that names the kind and the reset in the user's zone, with
//      the limit gate's clear time; the work start's check refuses at the same gate with the same time; held one second
//      before the reset and not at it; a reset on another day names its weekday; a limit with no reset time keeps the
//      gate's own words; it never asks the memory, disk or slot gates, so critic slots are as they were; it fails
//      closed: a limit file that cannot be read, a limit reader that throws, a gate that throws and a gate that gives no
//      answer each hold the start with a plain line.
//   B. Through dispatch (runJob from dispatch.mjs _internals, on this scratch state folder, the mock CLI as the run): a
//      critic start, a planner start and a report start each (1) wait with the fail-closed line while the gate throws,
//      (2) wait with the plain limit line while the limit reader says over the limit (one second before its reset), the
//      line saved on the part or the task's planner or summary record with a wait record of kind reset, no run started,
//      and (3) start on a slot once the limit clears (at the reset). Each started run is the mock CLI; its task is then
//      marked cancelled on disk and the run ends on its own (nothing is killed).
//   C. No start kind slips past both gates (dispatch.mjs source): collectJobs makes only planner, summary, critic and
//      work jobs; runWorker is called only in startWork, startCritic, startPlanner and startSummary; each of those is
//      called once, from runJob, behind its gate (limitStart before the critic, planner and report seat picks, startGate
//      before the work seat pick; merge-queue units, steward and QA parts and lane runs are work or critic jobs); caps.mjs
//      limitStart asks only the limit gate.
// Scratch: %TEMP%\hq-start-gate-kinds-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. HQ_ENV is its
// state folder, HQ_REAL_ENV this worktree, HQ_DISPATCH 0 (no dispatcher loop) and HQ_CLAUDE_EXE the mock CLI, set before
// anything loads; every other HQ variable and the CLI's config folder variable are dropped. Memory and disk readings are
// stand-ins (resources.mjs _internals). No server, no port, no network, nothing paid, nothing written in the repo.
//
//   node tests/sched/start-gate-kinds.mjs [--keep]
//
// Prints PASS or FAIL per check and "start-gate-kinds: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Before anything loads: no live state folder and no inherited seams. The CLI's config folder variable is dropped too.
const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ|HQ_.*|NODE_ENV)$/i.test(k) || k === CFG_VAR) delete process.env[k];
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'scheduler');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('start-gate-kinds');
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
const D = await lib('dispatch.mjs');
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
if (!C.IS_SCRATCH || !inside(U.limitsDir(), STATE) || !inside(path.join(C.ENV, 'tasks'), SCRATCH)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }
// stand-in readings: the memory gate and the disk gate let every start through here (roomy), or refuse every start
// (tight); reset drops the memory reading's 15 s cache and any low-memory episode, so each takes effect at once
const roomy = () => { RS._internals.setReader(() => ({ availGB: 20, commitPct: 50, headroomGB: null })); RS._internals.setDisk(() => 100); RS._internals.reset(); };
const tight = () => { RS._internals.setReader(() => ({ availGB: 0.2, commitPct: 99, headroomGB: 0 })); RS._internals.setDisk(() => 0.1); RS._internals.reset(); };
roomy();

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
const MIN = 60000, DAY = 24 * 60 * MIN;

// ---------- recorded limit states (as tests/sched/scheduler-lite.mjs applies them) ----------
// "+12m" / "-30m": minutes from now, as epoch seconds (the unit of rate_limit_event times)
function at(v, now) {
  if (typeof v === 'string') { const m = v.match(/^([+-]\d+)m$/); return m ? Math.round((now + Number(m[1]) * 60000) / 1000) : v; }
  if (Array.isArray(v)) return v.map((x) => at(x, now));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, at(x, now)]));
  return v;
}
// one limits file for the one sign-in, through the real reader, the readings a second apart in file order
function apply(name) {
  const st = JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'));
  const now = Date.now();
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  const readings = Object.entries(st.limits || {}).flatMap(([label, list]) => list.map((x) => ({ label, ...x })));
  readings.forEach(({ label, model, event }, i) => {
    const r = U.fromStream(at(event, now), { model });
    if (!r) throw new Error(`${name}: reading ${i + 1} is not a rate_limit_event`);
    U.record(label, { ...r, at: new Date(now - (readings.length - i) * 1000).toISOString() });
  });
  S._internals.setUsageLib(null);
  return { now, resetMs: at('+6m', now) * 1000 };
}

// ---------- the plain lines (the oracle: the user's zone through local-time.mjs, the weekday only off today) ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clearText = (untilMs, now) => (LT.localDay(untilMs) === LT.localDay(now) ? LT.localClock(untilMs) : `${DAYS[LT.localParts(untilMs).wd]} ${LT.localClock(untilMs)}`);
const heldLine = (word, untilMs, now) => `waiting for the usage limit reset at ${clearText(untilMs, now)}; ${word} start held`;
const LINE_RE = /^waiting for the usage limit reset at (?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) )?\d{2}:\d{2}; (?:critic|planner|report) start held$/;
const checkLine = (word) => `waiting for the usage limit check: it failed (RangeError), so the ${word} start is held until it works`;
const UNREAD = 'the limit reading cannot be read (the limit file is there but cannot be read), so no run starts until it can';
const plain = (s) => typeof s === 'string' && s.length > 0 && s.length <= 300 && !/[\r\n]/.test(s);
const KINDS = [['critic', 'critic'], ['planner', 'planner'], ['report', 'report'], ['summary', 'report']];

// =====================================================================
await section('A. limitStart on its own', async () => {
  check('caps.mjs exports limitStart next to the names dispatch.mjs already used', ['startGate', 'heldWait', 'heldVerdict', 'noteRefusal', 'limitStart'].every((n) => typeof CAPS[n] === 'function'));
  const { now, resetMs } = apply('wait-rest');
  const before = resetMs - 1000;
  for (const [kind, word] of KINDS) {
    const g = CAPS.limitStart(kind, { now: before });
    check(`over the limit, a ${kind} start waits with one plain line naming the kind and the reset: "${g?.reason}"`, !!g && g.reason === heldLine(word, resetMs, before) && LINE_RE.test(g.reason) && plain(g.reason) && g.gate === 'limit' && g.untilMs === resetMs && g.until === new Date(resetMs).toISOString(), json(g));
  }
  const work = S.check({ kind: 'work', now: before });
  const crit = CAPS.limitStart('critic', { now: before });
  check('the same limit reader and rule as the work start: its check refuses at the limit gate with the same clear time', work.ok === false && work.gate === 'limit' && work.untilMs === crit?.untilMs, json({ work, crit }));
  const odd = [CAPS.limitStart('work', { now: before }), CAPS.limitStart('mystery', { now: before }), CAPS.limitStart(undefined, { now: before })];
  check('the kind only names the words: work reads "work start held", any other kind "run start held", each held the same', odd.every((g) => g && g.gate === 'limit' && g.untilMs === resetMs) && odd[0].reason.endsWith('; work start held') && odd[1].reason.endsWith('; run start held') && odd[2].reason.endsWith('; run start held'), json(odd));
  const atReset = KINDS.map(([kind]) => CAPS.limitStart(kind, { now: resetMs }));
  check('held one second before the reset and not at it: at the reset every kind goes on (null)', atReset.every((g) => g === null), json(atReset));
  apply('fits');
  check('under the limit (fits, 88% of the session) nothing is held for any kind', KINDS.every(([kind]) => CAPS.limitStart(kind, { now: Date.now() }) === null));
  // the words for a reset on another day and for a limit that reported no reset time (the gate stood in by the seam)
  const t0 = Date.now(), far = t0 + 3 * DAY;
  CAPS._internals.setLimitGate(() => ({ ok: false, slot: null, gate: 'limit', reason: `${S.WAIT_LIMIT}: the weekly limit was reached`, untilMs: far, until: new Date(far).toISOString() }));
  const week = CAPS.limitStart('planner', { now: t0 });
  check(`a reset on another day names its weekday: "${week?.reason}"`, !!week && week.reason === `waiting for the usage limit reset at ${DAYS[LT.localParts(far).wd]} ${LT.localClock(far)}; planner start held` && LINE_RE.test(week.reason) && week.untilMs === far, json(week));
  CAPS._internals.setLimitGate(() => ({ ok: false, slot: null, gate: 'limit', reason: `${S.WAIT_LIMIT}: a limit was reached`, untilMs: null, until: null }));
  const noTime = CAPS.limitStart('report', { now: t0 });
  check(`a limit with no reset time keeps the gate's own words: "${noTime?.reason}"`, !!noTime && noTime.reason === 'waiting for the usage limit reset: a limit was reached; report start held' && noTime.untilMs === null && noTime.until === null && plain(noTime.reason), json(noTime));
  CAPS._internals.setLimitGate(null);
  // never the memory, disk or slot gates: with those refusing, the limit gate alone answers
  tight();
  const crits = ['c1', 'c2'].map((runId) => S.acquire({ runId, kind: 'critic', now: Date.now() }));
  roomy();
  const booked = ['c1', 'c2'].map((runId) => S.acquire({ runId, kind: 'critic', now: Date.now() }));
  const third = S.check({ kind: 'critic', now: Date.now() });
  tight();
  const mem = S.check({ kind: 'critic', now: Date.now() });
  const lone = KINDS.map(([kind]) => CAPS.limitStart(kind, { now: Date.now() }));
  roomy();
  for (const id of ['c1', 'c2']) S.release(id);
  check('the memory and disk stand-ins do refuse a start (the start gate\'s check), and the critic cap is full (2 of 2)', crits.every((x) => x.ok === false && x.gate === 'memory') && mem.ok === false && mem.gate === 'memory' && booked.every((x) => x.ok === true) && third.ok === false && third.gate === 'slot', json({ crits, mem, booked, third }));
  check('limitStart asks the limit gate alone: with memory, disk and the critic slots all refusing it lets every kind through', lone.every((g) => g === null), json(lone));
  // fail closed
  apply('wait-rest');
  const file = path.join(U.limitsDir(), U.LIMITS_FILE);
  fs.writeFileSync(file, '{ not json');
  const unread = CAPS.limitStart('critic', { now: Date.now() });
  check(`a limit file that is there but cannot be read holds the start: "${unread?.reason}"`, !!unread && unread.reason === `waiting for the usage limit reset: ${UNREAD}; critic start held` && unread.gate === 'limit' && unread.untilMs === null && plain(unread.reason), json(unread));
  const boom = () => { throw new Error('stand-in reader failure'); };
  S._internals.setUsageLib({ readLimits: boom, startHold: boom });
  const failing = CAPS.limitStart('planner', { now: Date.now() });
  S._internals.setUsageLib(null);
  check(`a limit reader that throws holds the start: "${failing?.reason}"`, !!failing && failing.reason === 'waiting for the usage limit reset: the limit reading cannot be read (the limit reader failed (Error)), so no run starts until it can; planner start held' && failing.gate === 'limit' && plain(failing.reason), json(failing));
  CAPS._internals.setLimitGate(() => { throw new RangeError('stand-in gate failure'); });
  const thrown = KINDS.map(([kind]) => CAPS.limitStart(kind, { now: Date.now() }));
  CAPS._internals.setLimitGate(() => undefined);
  const silent = CAPS.limitStart('critic', { now: Date.now() });
  CAPS._internals.setLimitGate(null);
  check('an error inside the gate holds every kind (fail closed): gate check, its plain line, no clear time', thrown.every((g, i) => g && g.gate === 'check' && g.reason === checkLine(KINDS[i][1]) && g.untilMs === null && g.until === null && plain(g.reason)), json(thrown));
  check(`a gate that gives no answer holds the start too: "${silent?.reason}"`, !!silent && silent.gate === 'check' && silent.reason === 'waiting for the usage limit check: it failed (TypeError), so the critic start is held until it works', json(silent));
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  check('with no limit reading yet nothing is held (the reader\'s own rule: no file is no reading)', KINDS.every(([kind]) => CAPS.limitStart(kind, { now: Date.now() }) === null));
});

// ---------- B. through dispatch ----------
const H = D.holdStore;
const I = D._internals;
const TASKS = path.join(STATE, 'tasks');
const iso = (ms) => new Date(ms).toISOString();
let serial = 0;
const newTaskId = () => `20270115-0930-c${String(++serial).padStart(3, '0')}`;
function baseTask(id, more) {
  const t0 = Date.now() - 30 * MIN;
  return { id, text: `Light the lantern path (${id})`, mode: 'fleet', seat: null, project: 'proj', cwd: PROJ, maxParts: 6, budgetTokens: null, allowApi: false, model: null, effort: null, by: null, status: 'running', created: iso(t0), updated: iso(t0), tokensUsed: 0, costUsd: 0, error: null, messages: [], planner: { status: 'done', errors: 0 }, summary: null, ...more };
}
function basePart(n, more) {
  const t0 = Date.now() - 20 * MIN;
  return { n, title: `Lay the lantern stones ${n}`, summary: null, persona: 'engineer', prompt: 'Lay the stones along the path.', files: [], dependsOn: [], acceptance: ['The stones are laid.'], pinned: null, kind: 'code', estMinutes: 10, flex: false, group: null, skipCritic: false, soloReason: null, chain: null, preferPersona: null, modelHint: null, inputs: [], status: 'done', round: 1, maxRounds: 2, owner: 'slot-2', authors: ['slot-2'], attempts: [{ kind: 'work', seat: 'slot-2', round: 1, started: iso(t0), ended: iso(t0 + 8 * MIN), outcome: 'done' }], errors: 0, criticErrors: 0, sessionId: null, sessionSeat: null, notes: null, followup: null, tokensUsed: 0, costUsd: 0, filesChanged: [], logTail: [], critic: null, waiting: '', cwd: PROJ, ...more };
}
// a ready job of one kind, its files written as dispatch keeps them, and how to read its record back from disk
function makeJob(kind) {
  const id = newTaskId();
  if (kind === 'critic') {
    writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, {}));
    writeJson(path.join(TASKS, id, 'parts', '1', 'status.json'), basePart(1, { status: 'reviewing' }));
  } else if (kind === 'planner') {
    writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, { status: 'planning', planner: { status: 'queued', errors: 0 } }));
  } else {
    writeJson(path.join(TASKS, id, 'task.json'), baseTask(id, { status: 'summarizing', summary: { status: 'queued' } }));
    writeJson(path.join(TASKS, id, 'parts', '1', 'status.json'), basePart(1, {}));
  }
  const task = H.loadTask(id);
  const part = kind === 'critic' ? H.loadPart(id, 1) : null;
  const job = kind === 'critic' ? { kind, task, part, age: 0, save: () => H.savePart(id, part) } : { kind, task, age: 0 };
  const key = `${id}/${kind}/${kind === 'critic' ? 1 : 0}`;
  const record = () => (kind === 'critic' ? H.loadPart(id, 1) : H.loadTask(id)?.[kind]);
  return { id, job, key, record };
}
const runOnce = (job) => I.runJob(job, []);
// its task cancelled on disk, so the run's end handler only records that; then the mock run ends on its own
async function endRun(id) {
  const t = JSON.parse(fs.readFileSync(path.join(TASKS, id, 'task.json'), 'utf8'));
  t.status = 'cancelled';
  writeJson(path.join(TASKS, id, 'task.json'), t);
  const until = Date.now() + 60000;
  while ([...I.JOBS.keys()].some((k) => k.startsWith(`${id}/`)) && Date.now() < until) await sleep(50);
  await sleep(100);   // the end handler's own turn
  return ![...I.JOBS.keys()].some((k) => k.startsWith(`${id}/`));
}
const WORDS = { critic: 'critic', planner: 'planner', summary: 'report' };
const NAMES = { critic: 'a critic start', planner: 'a planner start', summary: 'a report start' };

for (const kind of ['critic', 'planner', 'summary']) {
  await section(`B. ${NAMES[kind]} through dispatch: held while the gate fails or the limit holds, started once it clears`, async () => {
    const { resetMs } = apply('wait-rest');
    const { id, job, key, record } = makeJob(kind);
    const word = WORDS[kind];
    const fresh = record();
    check(`the ${kind} job is ready: its record waits on nothing yet and no run of it is live`, !!fresh && !fresh.waiting && !I.JOBS.has(key), json(fresh));
    // 1. an error inside the gate: fail closed
    I.setClock(() => resetMs + 60000);   // the limit itself is clear here: only the gate's error holds the start
    CAPS._internals.setLimitGate(() => { throw new RangeError('stand-in gate failure'); });
    try { await runOnce(job); } finally { CAPS._internals.setLimitGate(null); }
    const r1 = record();
    check(`an error inside the gate holds ${NAMES[kind]}: it waits with "${r1?.waiting}", no run starts`, r1?.waiting === checkLine(word) && !I.JOBS.has(key) && (kind === 'critic' ? r1.attempts.length === 1 && !r1.criticSeat : r1.status === 'queued' && !r1.seat), json(r1));
    // 2. over the limit, one second before the reset the reader reported
    I.setClock(() => resetMs - 1000);
    await runOnce(job);
    const r2 = record(), want = heldLine(word, resetMs, resetMs - 1000);
    check(`over the limit ${NAMES[kind]} waits with the plain line "${r2?.waiting}", saved on its record`, r2?.waiting === want && LINE_RE.test(r2.waiting) && plain(r2.waiting), json({ waiting: r2?.waiting, want }));
    check('its wait record is kind reset (the limit gate\'s kind, waits.mjs), owner scheduler, with the same words', r2?.wait?.kind === 'reset' && r2.wait.owner === 'scheduler' && r2.wait.text === want, json(r2?.wait));
    check(`no run started while over the limit: no live ${kind} run, no slot taken, no attempt added`, !I.JOBS.has(key) && I.JOBS.size === 0 && (kind === 'critic' ? r2.attempts.length === 1 && !r2.criticSeat && r2.status === 'reviewing' : r2.status === 'queued' && !r2.seat && !r2.started), json(r2));
    await runOnce(job);
    check('asked again while the limit holds: the same line, still no run', record()?.waiting === want && !I.JOBS.has(key));
    // 3. the limit clears at its reset: the start goes on to its seat pick and starts on a slot
    I.setClock(() => resetMs);
    const p = runOnce(job);
    const r3 = record();
    const started = I.JOBS.has(key) && (kind === 'critic'
      ? r3.criticSeat === 'slot-1' && r3.waiting === '' && r3.attempts.length === 2 && r3.attempts[1].kind === 'critic' && r3.attempts[1].seat === 'slot-1'
      : r3.status === 'running' && r3.seat === 'slot-1' && r3.waiting === '');
    check(`once the limit clears ${NAMES[kind]} starts on slot-1 (a live run of the mock CLI, its record running, its wait line gone)`, started, json({ live: [...I.JOBS.keys()], r3 }));
    const ended = await endRun(id);
    await p;
    check(`its run ended on its own after its task was cancelled; no run left live`, ended && I.JOBS.size === 0, json([...I.JOBS.keys()]));
    I.setClock(null);
  });
}

// ---------- C. no start kind slips past both gates ----------
await section('C. every start kind in dispatch.mjs is behind a gate', async () => {
  const SRC = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const bodyOf = (head) => { const a = SRC.indexOf(head); if (a < 0) return ''; const b = SRC.indexOf('\n}\n', a); return b < 0 ? '' : SRC.slice(a, b); };
  const kinds = [...new Set([...SRC.matchAll(/jobs\.push\(\{ kind: '(\w+)'/g)].map((m) => m[1]))].sort();
  check('collectJobs makes only planner, summary, critic and work jobs (a merge-queue unit, a steward or QA part is a work job; a short-run critic a critic job)', json(kinds) === json(['critic', 'planner', 'summary', 'work']), json(kinds));
  const starts = { startWork: 'async function startWork(', startCritic: 'function startCritic(', startPlanner: 'function startPlanner(', startSummary: 'function startSummary(' };
  const bodies = Object.fromEntries(Object.entries(starts).map(([n, head]) => [n, bodyOf(head)]));
  const workerCalls = [...SRC.matchAll(/\brunWorker\(/g)].length;
  check('runWorker (the one spawn of a run) is called four times, once in each of startWork, startCritic, startPlanner and startSummary', workerCalls === 4 && Object.values(bodies).every((b) => (b.match(/\brunWorker\(/g) || []).length === 1), json({ workerCalls }));
  const RJ = bodyOf('async function runJob(');
  const callsOf = (name) => [...SRC.matchAll(new RegExp(`\\b${name}\\(`, 'g'))].length - 1;   // less its definition
  check('each start function is called once, and that call is in runJob', RJ && Object.keys(starts).every((n) => callsOf(n) === 1 && RJ.includes(`${n}(`)), json(Object.fromEntries(Object.keys(starts).map((n) => [n, callsOf(n)]))));
  const branch = (from, to) => { const a = RJ.indexOf(from); const b = a < 0 ? -1 : to ? RJ.indexOf(to, a + 1) : RJ.length; return a < 0 || b < 0 ? '' : RJ.slice(a, b); };
  const critic = branch("if (job.kind === 'critic') {", "if (job.kind === 'planner') {");
  const planner = branch("if (job.kind === 'planner') {", "if (job.kind === 'summary') {");
  const summary = branch("if (job.kind === 'summary') {", '\n  }\n');
  const work = RJ.slice(RJ.indexOf(summary) + summary.length);
  const before = (text, gate, ...later) => { const g = text.indexOf(gate); return g >= 0 && later.every((x) => { const i = text.indexOf(x); return i > g; }); };
  // the seat pick's call, as dispatch.mjs writes it
  const PICK = 'pickSeat(';
  check('the critic start asks limitStart before its seat pick and its start', before(critic, "limitStart('critic'", 'pickCritic(', 'startCritic('), critic.slice(0, 300));
  check('the planner start asks limitStart before its seat pick and its start', before(planner, "limitStart('planner'", PICK, 'startPlanner('), planner.slice(0, 300));
  check('the report start asks limitStart before its seat pick and its start', before(summary, "limitStart('report'", PICK, 'startSummary('), summary.slice(0, 300));
  check('the work start (merge-queue units, steward and QA parts too) asks startGate before its seat pick and its start', before(work, 'startGate(part, task', 'chooseSeat(', 'startWork('), work.slice(0, 300));
  check('a refusal is the wait of the part (critic), the task\'s planner record or its summary record, through setWaiting', /if \(gate\) return setWaiting\(part, gate\.reason, save\)/.test(critic) && /if \(gate\) return setWaiting\(task\.planner, gate\.reason, \(\) => saveTask\(task\)\)/.test(planner) && /if \(gate\) return setWaiting\(task\.summary, gate\.reason, \(\) => saveTask\(task\)\)/.test(summary));
  const CAPS_SRC = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'sched', 'caps.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const ls = (() => { const a = CAPS_SRC.indexOf('export function limitStart('); const b = CAPS_SRC.indexOf('\n}\n', a); return a < 0 || b < 0 ? '' : CAPS_SRC.slice(a, b); })();
  check('caps.mjs limitStart asks slots.mjs limitGate and never check (no slot, memory or disk verdict)', /import \{[^}]*\blimitGate\b[^}]*\} from '\.\.\/slots\.mjs'/.test(CAPS_SRC) && /LIMIT_GATE\(now\)/.test(ls) && !/\bcheck\(/.test(ls), ls.slice(0, 200));
});

RS._internals.setConfig(null);
RS._internals.setReader(null);
RS._internals.setDisk(null);
S._internals.setUsageLib(null);
S._internals.reset();
CAPS._internals.setLimitGate(null);
console.log(`\nstart-gate-kinds: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
