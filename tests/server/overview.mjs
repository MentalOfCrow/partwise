#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Overview, counts and health API tests: GET /api/v2/overview and GET /api/v2/health (tools/lib/api/overview.mjs) and
// GET /api/v2/counts (tools/lib/api/counts.mjs), called through their route functions behind a real http server on an
// ephemeral 127.0.0.1 port, in a scratch state folder under the system temp folder. Every name here is made up.
// Fixtures: a task with one running part and one reviewing part (plus parts that are no live run: a critic that ended,
// an owner that is no slot, a question, a guard hold, a queued, a failed and a cancelled part), a finished task with a
// stale running part, a planning task, modes.json, health.json and a limit file: held,
// then past its reset, then broken. Also the reads the routes keep from before: the per-file stat cache
// (tools/lib/overview-cache.mjs), the capped log tails, the task list (the newest TASKS_READ plus older open tasks, the
// overview's tasks capped at TASKS_LISTED), heartbeat ages either side of 180 s, and broken or missing state files: a
// modes.json that is there but cannot be read (empty, not JSON, not a JSON object, a folder at its path) reads as pause
// state unknown and treated as paused, as tools/lib/pause.mjs reads it; a missing one is the defaults.
// Node 24, no packages, never touches a real state folder; stops only the server it started.
//
//   node tests/server/overview.mjs [--keep]
//   node tests/server/overview.mjs --fail-early   test only (tests/server/first-run-cleanup.mjs): once the server is
//                                                 up, the run stops with one FAIL before its first check
//
// The run folder is this run's own, <system temp folder>/partwise-overview-test-XXXXXX, with the state folder inside
// it. Everything after the setup runs in one try block; its finally closes the server, then removes the run folder,
// pass or fail (a crash too). --keep keeps it and prints its path.
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIVE_ENV = path.resolve(process.env.HQ_ENV || ROOT);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const KEEP = process.argv.includes('--keep');
const FAIL_EARLY = process.argv.includes('--fail-early');   // test only: tests/server/first-run-cleanup.mjs
// Scratch state folder, inside this run's own folder: set before any module loads, so every path points into it.
const RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'partwise-overview-test-'));
const ENV = path.join(RUN, 'state');
fs.mkdirSync(ENV);
if (same(ENV, LIVE_ENV) || same(ENV, ROOT)) { console.log('refusing: the scratch state folder resolved to a real one'); process.exit(2); }
process.env.HQ_ENV = ENV;
for (const k of ['HQ_HEALTH', 'HQ_SCRATCH_ALLOW', 'CLAUDE_CONFIG_DIR']) delete process.env[k];
const at = (...p) => path.join(ENV, ...p);
for (const d of ['comms', 'runtime', 'tasks']) fs.mkdirSync(at(d), { recursive: true });

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); }
}
let server = null;   // the route server below; the finally at the end closes it before the run folder goes
try {
  const ov = await import('../../tools/lib/api/overview.mjs');
  const counts = await import('../../tools/lib/api/counts.mjs');
  const NY = await import('../../tools/lib/api/needs-you.mjs');
  const SL = await import('../../tools/lib/slots.mjs');
  const cache = await import('../../tools/lib/overview-cache.mjs');
  const NYL = await import('../../tools/lib/needs-you.mjs');
  const eq = (got, want, what = '') => { if (got !== want) throw new Error(`${what}${what ? ': ' : ''}got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  const deq = (got, want, what = '') => eq(JSON.stringify(got), JSON.stringify(want), what);
  const ok = (v, what) => { if (!v) throw new Error(what); };
  const MIN = 60 * 1000, H = 60 * MIN;
  const iso = (ms) => new Date(ms).toISOString();
  const writeJson = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };

  // ---------- fixtures ----------
  const NOW = Date.now();
  const TA = '20261014-0300-aaaa', TB = '20261014-0200-bbbb', TC = '20261014-0400-cccc';
  function task(id, status, text, parts) {
    writeJson(at('tasks', id, 'task.json'), { id, text, mode: 'fleet', status, created: iso(NOW - 2 * H), updated: iso(NOW - MIN) });
    parts.forEach((p, i) => writeJson(at('tasks', id, 'parts', String(i + 1), 'status.json'), { n: i + 1, title: `Part ${i + 1} of ${id}`, round: 1, ...p }));
  }
  const work = (slot, startedAgo, endedAgo = null) => ({ kind: 'work', seat: slot, round: 1, started: iso(NOW - startedAgo), ...(endedAgo === null ? {} : { ended: iso(NOW - endedAgo), outcome: 'done' }) });
  const critic = (slot, startedAgo, endedAgo = null) => ({ kind: 'critic', seat: slot, round: 1, started: iso(NOW - startedAgo), ...(endedAgo === null ? {} : { ended: iso(NOW - endedAgo), outcome: 'REVISE' }) });
  const RUN_TITLE = 'Sketch the lantern rows', CRITIC_TITLE = 'Check the lantern   rows\n';
  task(TA, 'running', 'Build the lantern garden', [
    { status: 'done', owner: 'slot-1', attempts: [work('slot-1', 3 * H, 2 * H)] },
    { status: 'running', owner: 'slot-2', title: RUN_TITLE, attempts: [work('slot-2', 12 * MIN)] },
    { status: 'reviewing', owner: 'slot-1', criticSeat: 'slot-4', title: CRITIC_TITLE, attempts: [work('slot-1', 50 * MIN, 20 * MIN), critic('slot-4', 5 * MIN)] },
    { status: 'reviewing', owner: 'slot-3', criticSeat: 'slot-1', title: 'Waits for a critic slot', attempts: [work('slot-3', 70 * MIN, 40 * MIN), critic('slot-1', 39 * MIN, 30 * MIN)] },
    { status: 'running', owner: 'helper-9', title: 'An owner that is no run slot', attempts: [work('helper-9', 8 * MIN)] },
    { status: 'needs_input', owner: 'slot-3', title: 'Pick the lantern colour', needsInput: { question: 'Warm white or amber for the lanterns?', asked: iso(NOW - 10 * MIN) }, attempts: [work('slot-3', 30 * MIN, 11 * MIN)] },
    { status: 'paused', owner: 'slot-5', title: 'Tidy the sketch folder', paused: { since: iso(NOW - 30 * MIN), reason: 'Asked to delete a folder outside its worktree', rule: 'delete-outside-worktree' }, attempts: [work('slot-5', 35 * MIN)] },
    { status: 'queued' },
    { status: 'failed', title: 'Hang the lanterns', error: 'tests red' },
    { status: 'cancelled', title: 'Paint the fence' },
  ]);
  task(TB, 'done', 'Finished garden path', [{ status: 'running', owner: 'slot-3', title: 'A stale run of a finished task', attempts: [work('slot-3', 2 * MIN)] }]);
  task(TC, 'planning', 'Plan the pond', []);
  const MODES = { version: 4, active: 'night', since: iso(NOW - 2 * H), by: 'schedule', paused: { on: true, since: iso(NOW - 15 * MIN), by: 'you' }, modes: {} };
  writeJson(at('runtime', 'modes.json'), MODES);
  const SHA = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
  const heartbeat = (ageMs, o = {}) => writeJson(at('runtime', 'health.json'), { time: iso(Date.now() - ageMs), pid: 1234, port: 7336, commit: SHA, diskCommit: SHA, workers: 2, staleCode: false, ...o });
  heartbeat(30 * 1000);
  // the limit file the CLI limit reader keeps (tools/lib/usage.mjs): the session window refused, reset in 40 minutes
  const LIMITS = at('runtime', 'limits', 'limits.json');
  const RESET = Math.floor((NOW + 40 * MIN) / 1000), WEEK_RESET = Math.floor((NOW + 3 * 24 * H) / 1000);
  const limitFile = (resetSec) => writeJson(LIMITS, { v: 1, windows: {
    five_hour: { pct: 100, resetsAt: resetSec, observedAt: iso(NOW - 2 * MIN), source: 'statusline', status: 'rejected' },
    seven_day: { pct: 64, resetsAt: WEEK_RESET, observedAt: iso(NOW - 2 * MIN), source: 'statusline' },
  } });
  limitFile(RESET);

  // ---------- the server: the overview module's handle and the counts area's handleApi ----------
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  let running = null;   // the dispatcher's busy slot ids, as the server's ctx.running gives them (null: no dispatcher)
  server = http.createServer(async (req, res) => {
    try {
      const url = decodeURIComponent(String(req.url || '/').split('?')[0]);
      if (url.startsWith('/api/v2/counts')) {
        if ((await counts.handleApi(req, res, null, { dispatch: running ? { runningSeats: () => running } : null })) === false && !res.headersSent) send(res, 404, { error: 'no route', foreign: true });
        return;
      }
      const ctx = { url, port: server.address().port, log: () => {}, send, running: () => running || [] };
      if ((await ov.handle(req, res, null, ctx)) === false && !res.headersSent) send(res, 404, { error: `no route ${req.method} ${url}`, foreign: true });
    } catch (e) { if (!res.headersSent) send(res, 500, { error: e.message }); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port;
  function call(method, p) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method }, (res) => {
        let s = ''; res.on('data', (c) => { s += c; });
        res.on('end', () => { try { resolve({ status: res.statusCode, type: res.headers['content-type'], json: JSON.parse(s) }); } catch { resolve({ status: res.statusCode, text: s }); } });
      });
      req.on('error', reject); req.end();
    });
  }
  const get = (p) => call('GET', p);
  const fresh = () => { counts.invalidate(); NY.invalidate(); };
  console.log(`scratch state folder ${ENV}, server on 127.0.0.1:${PORT}`);
  if (FAIL_EARLY) throw new Error('--fail-early, the test-only switch: the run stops before its first check');

  // keys no answer may carry any more, at any depth: the old worker states, rests, lanes, banners and plan tiles, and the
  // old account flags (chatPolling stands for a cut chat helper's polling flag)
  const GONE = new Set(['seat', 'seats', 'persona', 'org', 'resting', 'lanes', 'signedOut', 'idleAlarm', 'nightTonight', 'chatPolling', 'unread', 'unreadTotal', 'logins', 'startupProgram', 'program', 'credits', 'apiCredit']);
  const keysDeep = (v, out = []) => { if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); keysDeep(x, out); } return out; };
  const ISO_Z = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
  const RUN_KEYS = ['task', 'part', 'kind', 'slot', 'title', 'since'];
  const K = SL.poolSize();
  const WANT_RUNS = [
    { task: TA, part: 2, kind: 'work', slot: 'slot-2', title: RUN_TITLE, since: iso(NOW - 12 * MIN) },
    { task: TA, part: 3, kind: 'critic', slot: 'slot-4', title: 'Check the lantern rows', since: iso(NOW - 5 * MIN) },
  ];

  // ---------- GET /api/v2/overview ----------
  console.log('\n# GET /api/v2/overview');
  fresh();
  const r1 = await get('/api/v2/overview');
  const o = r1.json || {};
  await t('answers 200 JSON with exactly the eight keys, in order', () => {
    eq(r1.status, 200); ok(/json/.test(r1.type), 'json content type');
    deq(Object.keys(o), ['needsYou', 'runs', 'slots', 'limit', 'mode', 'tasks', 'health', 'time']);
    deq(Object.keys(o), [...ov.OVERVIEW_KEYS], 'OVERVIEW_KEYS');
    ok(ISO_Z.test(o.time) && Math.abs(Date.parse(o.time) - Date.now()) < 60 * 1000, `time is ISO now: ${o.time}`);
  });
  await t('runs: the running part and the reviewing part, oldest first, each { task, part, kind, slot, title, since }', () => {
    deq(o.runs, WANT_RUNS);
    for (const r of o.runs) deq(Object.keys(r), RUN_KEYS);
  });
  await t('runs leave out an ended critic, an owner that is no slot, a question, a guard hold and a finished task', () => {
    const where = o.runs.map((r) => `${r.task}/${r.part}`);
    for (const x of [`${TA}/4`, `${TA}/5`, `${TA}/6`, `${TA}/7`, `${TB}/1`]) ok(!where.includes(x), `${x} is no live run`);
    ok(!JSON.stringify(o).includes('helper-9'), 'an owner that is no slot never leaves the server');
  });
  await t('slots: total from the pool, busy the distinct slots in use, free the rest', () => {
    ok(Number.isInteger(K) && K >= 2, `pool size ${K}`);
    deq(o.slots, { total: K, busy: 2, free: K - 2 });
  });
  await t('limit: held with the reset the CLI reported, one plain reason line and a slim reading', () => {
    deq(Object.keys(o.limit), ['held', 'until', 'reason', 'unreadable', 'reading']);
    eq(o.limit.held, true); eq(o.limit.until, iso(RESET * 1000)); eq(o.limit.unreadable, '');
    ok(/session limit was reached/.test(o.limit.reason) && /wait for the reset/.test(o.limit.reason) && !/\n/.test(o.limit.reason), o.limit.reason);
    deq(o.limit.reading, { session: { pct: 100, resetsAt: iso(RESET * 1000) }, week: { pct: 64, resetsAt: iso(WEEK_RESET * 1000) } });
  });
  await t('needsYou: { count, top } with count equal to the Needs you answer, top rows { kind, id, title, since, task, part }', async () => {
    const st = await NY.needsYouState({ now: Date.now() });
    deq(Object.keys(o.needsYou), ['count', 'top']);
    eq(o.needsYou.count, st.count, 'needsYouState count'); eq(o.needsYou.count, 2, 'a question and a guard hold');
    deq(o.needsYou.top.map((x) => `${x.kind}:${x.id}`), [`question:${TA}/6`, `guard-hold:hold:${TA}/7`]);
    for (const x of o.needsYou.top) deq(Object.keys(x), ['kind', 'id', 'title', 'since', 'task', 'part']);
    deq(o.needsYou.top[0], { kind: 'question', id: `${TA}/6`, title: 'Pick the lantern colour', since: iso(NOW - 10 * MIN), task: TA, part: 6 });
  });
  await t('mode: active, since, by and the paused state from runtime/modes.json', () => {
    deq(o.mode, { active: 'night', since: MODES.since, by: 'schedule', paused: { on: true, since: MODES.paused.since, by: 'you' } });
  });
  await t('tasks: open tasks only, newest first, with part counts and pct (a cancelled part counts only in total)', async () => {
    deq(o.tasks.map((x) => x.id), [TC, TA]);
    deq(Object.keys(o.tasks[1]), ['id', 'title', 'status', 'parts', 'pct']);
    deq(o.tasks[1], { id: TA, title: 'Build the lantern garden', status: 'running', parts: { total: 10, done: 1, running: 4, queued: 2, waiting: 1, failed: 1 }, pct: 10 });
    deq(o.tasks[0], { id: TC, title: 'Plan the pond', status: 'planning', parts: { total: 0, done: 0, running: 0, queued: 0, waiting: 0, failed: 0 }, pct: 0 });
    // one task with every part state, written here and removed after so the other cases keep their fixture: a 'waiting'
    // part counts as waiting next to the question (waiting 2, queued 1), and 1 of 8 done is 12.5, which only Math.round
    // makes 13 (floor gives 12)
    const TE = '20261014-0500-eeee';
    task(TE, 'running', 'Light the lantern path', [
      { status: 'done' },
      { status: 'running', title: 'Lay the path stones' },
      { status: 'queued' },
      { status: 'waiting', waiting: 'no free slot' },
      { status: 'failed', error: 'tests red' },
      { status: 'needs_input', title: 'Pick the path width', needsInput: { question: 'Narrow or wide for the path?', asked: iso(NOW - 10 * MIN) } },
      { status: 'reviewing' },
      { status: 'cancelled' },
    ]);
    try {
      fresh();
      const e = ((await get('/api/v2/overview')).json.tasks || []).find((x) => x.id === TE);
      ok(e, 'the task with every part state is listed');
      deq(e.parts, { total: 8, done: 1, running: 2, queued: 1, waiting: 2, failed: 1 }, 'part counts (cancelled only in total)');
      eq(e.pct, 13, '1 of 8 done');
    } finally { fs.rmSync(at('tasks', TE), { recursive: true, force: true }); fresh(); }
  });
  await t('health: a heartbeat 30 s old is ok, with commit, disk commit and stale code', () => {
    deq(Object.keys(o.health), ['heartbeatAgeSec', 'staleCode', 'commit', 'diskCommit', 'ok']);
    ok(o.health.heartbeatAgeSec >= 30 && o.health.heartbeatAgeSec <= 40, `age ${o.health.heartbeatAgeSec}`);
    eq(o.health.ok, true); eq(o.health.staleCode, false); eq(o.health.commit, SHA); eq(o.health.diskCommit, SHA);
  });
  await t('health: a heartbeat 10 min old is not ok and stale code shows; 179 s is still ok, 181 s is not', async () => {
    heartbeat(10 * MIN, { diskCommit: SHA2, staleCode: true });
    const h = (await get('/api/v2/overview')).json.health;
    ok(h.heartbeatAgeSec >= 600 && h.heartbeatAgeSec <= 610, `age ${h.heartbeatAgeSec}`);
    eq(h.ok, false); eq(h.staleCode, true); eq(h.commit, SHA); eq(h.diskCommit, SHA2);
    heartbeat(179 * 1000); eq((await get('/api/v2/overview')).json.health.ok, true, '179 s is still ok');
    heartbeat(181 * 1000); eq((await get('/api/v2/overview')).json.health.ok, false, '181 s is not');
    heartbeat(30 * 1000);
  });
  await t('none of the gone keys at any depth (GONE above, and working); every time is ISO in UTC', () => {
    const gone = keysDeep(o).filter((k) => GONE.has(k) || k === 'working');
    deq(gone, [], 'keys that left');
    for (const r of o.runs) ok(ISO_Z.test(r.since), r.since);
    for (const x of o.needsYou.top) ok(x.since === null || ISO_Z.test(x.since), x.since);
    ok(!/\+0\d:\d\d"/.test(JSON.stringify(o)), 'no fixed offset in any time');
  });

  // ---------- GET /api/v2/counts ----------
  console.log('\n# GET /api/v2/counts');
  fresh();
  const c1 = await get('/api/v2/counts');
  const c = c1.json || {};
  await t('answers 200 with the kept fields plus runs, slots and limit, in FIELDS order', () => {
    eq(c1.status, 200);
    deq(Object.keys(c), ['rev', 'at', 'needsYou', 'ops', 'running', 'waitingOnMain', 'working', 'freeSeats', 'queued', 'runs', 'slots', 'limit', 'partial']);
    deq(Object.keys(c), [...counts.FIELDS], 'FIELDS');
    ok(Number.isInteger(c.rev) && c.rev > 0, `rev ${c.rev}`); ok(ISO_Z.test(c.at), c.at);
    deq(c.partial, []);
  });
  await t('runs, slots and limit equal the overview answer: one builder', () => {
    deq(c.runs, o.runs); deq(c.slots, o.slots); deq(c.limit, o.limit);
  });
  await t('working is the runs in flight, freeSeats the free slots, queued 0; running counts the two open tasks', async () => {
    eq(c.working, 2); eq(c.freeSeats, K - 2); eq(c.queued, 0);
    eq(c.running + c.waitingOnMain, 2, 'the open tasks'); eq(c.running, 2);
    eq(c.needsYou, (await NY.needsYouState({ now: Date.now() })).count, 'needsYouState count'); eq(c.ops, 0);
  });
  await t('none of the gone keys at any depth (GONE above)', () => {
    deq(keysDeep(c).filter((k) => GONE.has(k)), [], 'keys that left');
    ok(!JSON.stringify(c).includes('helper-9'), 'an owner that is no slot never leaves the server');
  });
  await t('rev rises when a field changes and stays while nothing does', async () => {
    fresh();
    const again = (await get('/api/v2/counts')).json;
    eq(again.rev, c.rev, 'same fields, same rev');
    running = ['slot-4'];
    fresh();
    const moved = (await get('/api/v2/counts')).json;
    ok(moved.rev > c.rev, `rev ${moved.rev} after ${c.rev}`);
    running = null;
  });

  // ---------- the dispatcher's running set ----------
  console.log('\n# the running set');
  await t('a non-empty running set has the last word: runs on its slots only, busy its size (a planner holds a slot too)', async () => {
    running = ['slot-4', 'slot-5', 'helper-9'];
    try {
      fresh();
      const a = (await get('/api/v2/overview')).json;
      deq(a.runs, [WANT_RUNS[1]], 'only the critic run on slot-4');
      deq(a.slots, { total: K, busy: 2, free: K - 2 }, 'slot-4 and slot-5; an id that is no slot is left out');
      const b = (await get('/api/v2/counts')).json;
      deq(b.runs, a.runs); deq(b.slots, a.slots); eq(b.working, 1); eq(b.freeSeats, K - 2);
    } finally { running = null; }
  });
  await t('an empty running set (a server that does not dispatch) leaves the part files to decide', async () => {
    running = [];
    try { fresh(); deq((await get('/api/v2/overview')).json.runs, WANT_RUNS); } finally { running = null; }
  });
  await t('runsView: one run per slot (the later start wins), a file without attempts is taken at its status, oldest first', () => {
    const rows = [
      { id: TC, raw: 'running', parts: [
        { n: 1, raw: 'running', owner: 'slot-1', title: 'Older run', attempts: true, work: { started: iso(NOW - 10 * MIN), ended: false } },
        { n: 2, raw: 'running', owner: 'slot-1', title: 'Newer run', attempts: true, work: { started: iso(NOW - 3 * MIN), ended: false } },
        { n: 3, raw: 'running', owner: 'slot-2', title: 'Old file', attempts: false, work: null },
        { n: 4, raw: 'running', owner: 'slot-3', title: 'Ended', attempts: true, work: { started: iso(NOW - 9 * MIN), ended: true } },
      ] },
    ];
    const v = ov.runsView({ now: NOW, running: () => null, tasks: rows });
    deq(v.runs.map((r) => [r.part, r.slot, r.since]), [[2, 'slot-1', iso(NOW - 3 * MIN)], [3, 'slot-2', null]]);
    deq(v.slots, { total: K, busy: 2, free: K - 2 });
  });

  // ---------- the limit reading over time ----------
  console.log('\n# the limit reading');
  await t('past its reset: not held, no until, the plain line says so, the reading rolled', async () => {
    limitFile(Math.floor((Date.now() - 5 * MIN) / 1000));
    fresh();
    const l = (await get('/api/v2/overview')).json.limit;
    deq({ ...l, reading: null }, { held: false, until: null, reason: 'no limit is in force', unreadable: '', reading: null });
    deq(l.reading.session, { pct: 0, resetsAt: null }, 'the session rolled');
    deq((await get('/api/v2/counts')).json.limit, l, 'counts says the same');
  });
  await t('a broken limit file: held null, unreadable says why, the reason says no run starts until it can be read', async () => {
    fs.writeFileSync(LIMITS, '{"v": 1, "windows": ');
    fresh();
    const l = (await get('/api/v2/overview')).json.limit;
    eq(l.held, null); eq(l.until, null); eq(l.reading, null);
    ok(l.unreadable && /cannot be read/.test(l.unreadable), l.unreadable);
    ok(/no run starts until it can/.test(l.reason), l.reason);
  });
  await t('no limit file yet: not held, no reading', async () => {
    fs.rmSync(LIMITS, { force: true });
    fresh();
    const l = (await get('/api/v2/overview')).json.limit;
    deq(l, { held: false, until: null, reason: 'no limit reading yet', unreadable: '', reading: null });
    limitFile(RESET);
  });
  await t('limitOf: a hold whose reset passed is no hold, whatever its old reason says', () => {
    const l = ov.limitOf({ hold: { held: false, untilMs: NOW - MIN, until: iso(NOW - MIN), reason: 'the session limit was reached', unreadable: '' }, limits: null });
    deq(l, { held: false, until: null, reason: 'no limit is in force', unreadable: '', reading: null });
    eq(ov.limitOf(null).held, null, 'no snapshot reads as unreadable');
  });
  await t('needsYouTop: the first five items, slimmed; a missing answer is a null count', () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ kind: 'question', id: `${TA}/${i + 1}`, title: ` Q  ${i} `, since: iso(NOW - i * MIN), task: TA, part: i + 1, seat: 'slot-1', line: 'x' }));
    const top = ov.needsYouTop({ count: 7, items });
    eq(top.count, 7); eq(top.top.length, 5); deq(top.top[0], { kind: 'question', id: `${TA}/1`, title: 'Q 0', since: iso(NOW), task: TA, part: 1 });
    deq(ov.needsYouTop(null), { count: null, top: [] });
  });

  // ---------- cached reads, capped tails and the task list ----------
  console.log('\n# cached reads, capped tails and the task list');
  await t('a part file rewritten with the same size and a newer mtime shows in the very next answer', async () => {
    const f = at('tasks', TA, 'parts', '2', 'status.json');
    const before = fs.readFileSync(f, 'utf8');
    const after = before.replace(RUN_TITLE, 'Sketch the lantern rugs');
    eq(after.length, before.length, 'same size');
    fs.writeFileSync(f, after);
    const later = new Date(Date.now() + 2000); fs.utimesSync(f, later, later);
    eq((await get('/api/v2/overview')).json.runs[0].title, 'Sketch the lantern rugs');
    fresh(); eq((await get('/api/v2/counts')).json.runs[0].title, 'Sketch the lantern rugs', 'counts reads it too');
    fs.writeFileSync(f, before);
    const back = new Date(Date.now() + 4000); fs.utimesSync(f, back, back);
    eq((await get('/api/v2/overview')).json.runs[0].title, RUN_TITLE);
    fresh(); eq((await get('/api/v2/counts')).json.runs[0].title, RUN_TITLE);
  });
  await t('overview-cache: re-read on a size or mtime change, reused otherwise; a broken or missing file is null', () => {
    const f = at('cachecheck', 'a.json');
    writeJson(f, { v: 1 });
    const s0 = cache.cacheStats();
    eq(cache.readJsonCached(f)?.v, 1);
    eq(cache.readJsonCached(f)?.v, 1);
    const s1 = cache.cacheStats();
    eq(s1.reads - s0.reads, 1, 'read once'); eq(s1.hits - s0.hits, 1, 'then reused');
    fs.writeFileSync(f, JSON.stringify({ v: 22 }));
    eq(cache.readJsonCached(f)?.v, 22, 'a new size is re-read');
    fs.writeFileSync(f, JSON.stringify({ v: 33 }));
    const later = new Date(Date.now() + 5000); fs.utimesSync(f, later, later);
    eq(cache.readJsonCached(f)?.v, 33, 'the same size with a new mtime is re-read');
    fs.writeFileSync(f, '{"v": broken');
    eq(cache.readJsonCached(f), null, 'a broken file is null');
    fs.rmSync(f);
    eq(cache.readJsonCached(f), null, 'a missing file is null');
    writeJson(f, { v: 4 });
    eq(cache.readJsonCached(f)?.v, 4, 'and read again once it is back');
  });
  await t('history cap: readTail keeps the newest bytes from a line start; the deploy ledger reads only the newest 512 KB', () => {
    const f = at('cachecheck', 'log.txt');
    fs.writeFileSync(f, 'aaaa\nbbbb\ncccc\n');
    eq(cache.readTail(f, 7), 'cccc\n', 'a cut line is dropped');
    eq(cache.readTail(f, 10), 'bbbb\ncccc\n', 'a slice that starts on a line start keeps that line');
    eq(cache.readTail(f, 100), 'aaaa\nbbbb\ncccc\n', 'a short file is read whole');
    fs.rmSync(at('cachecheck'), { recursive: true, force: true });
  });
  await t('readTasksCached: the newest TASKS_READ tasks, plus older ones that are still open', () => {
    const made = [];
    for (let i = 0; i < 62; i++) { const id = `20261001-${String(1000 + i).slice(-4)}-e${String(i).padStart(3, '0')}`; made.push(id); task(id, i === 0 ? 'running' : 'done', `Old task ${i}`, [{ status: 'done' }]); }
    try {
      eq(ov.TASKS_READ, 60);
      const ids = ov.readTasksCached().map((x) => x.id);
      eq(ids.length, ov.TASKS_READ + 1, 'the newest 60 and one older open task');
      ok(ids.includes('20261001-1000-e000'), 'an open task past the newest 60 is kept');
      ok(!ids.includes('20261001-1001-e001'), 'a finished task past the newest 60 is left out');
      deq(ids.slice(0, 3), [TC, TA, TB], 'newest first');
    } finally { for (const id of made) fs.rmSync(at('tasks', id), { recursive: true, force: true }); }
  });
  await t('tasks hold the newest TASKS_LISTED open tasks; a question past them still counts in needsYou', async () => {
    const OLD = '20261001-0000-0dd2', made = [OLD], newer = [];
    task(OLD, 'running', 'An old task that still waits on you', [{ status: 'needs_input', title: 'Pick the gate colour', needsInput: { question: 'Green or blue for the gate?', asked: iso(NOW - 3 * H) } }]);
    for (let i = 0; i < 45; i++) { const id = `20261020-0100-b${i.toString(16).padStart(3, '0')}`; made.push(id); newer.unshift(id); task(id, 'running', `Newer task ${i}`, [{ status: 'queued' }]); }
    try {
      eq(NYL.TASKS_LISTED, 40, 'TASKS_LISTED');
      fresh();
      const out = (await get('/api/v2/overview')).json;
      eq(out.tasks.length, NYL.TASKS_LISTED, 'the tasks array holds TASKS_LISTED tasks');
      deq(out.tasks.map((x) => x.id), newer.slice(0, NYL.TASKS_LISTED), 'the newest TASKS_LISTED, newest first');
      ok(!out.tasks.some((x) => x.id === OLD), 'the old task is not in the tasks array');
      const st = await NY.needsYouState({ now: Date.now() });
      eq(out.needsYou.count, st.count, 'needsYou.count equals the Needs you answer');
      ok(out.needsYou.top.some((x) => x.kind === 'question' && x.id === `${OLD}/1`), `the old question is a top row: ${out.needsYou.top.map((x) => x.id).join(', ')}`);
    } finally { for (const id of made) fs.rmSync(at('tasks', id), { recursive: true, force: true }); fresh(); }
  });

  // ---------- GET /api/v2/health ----------
  console.log('\n# GET /api/v2/health');
  await t('health.json fields plus heartbeatAgeSec, ok, history and checks (no deploy log, private network, repo or sign-in key)', async () => {
    heartbeat(30 * 1000, { diskCommit: SHA2, staleCode: true });
    const r = await get('/api/v2/health');
    eq(r.status, 200);
    const h = r.json;
    deq(Object.keys(h), ['time', 'pid', 'port', 'commit', 'diskCommit', 'workers', 'staleCode', 'heartbeatAgeSec', 'ok', 'history', 'checks']);
    eq(h.pid, 1234); eq(h.port, 7336); eq(h.commit, SHA); eq(h.diskCommit, SHA2); eq(h.workers, 2); eq(h.staleCode, true); eq(h.ok, true);
    ok(h.heartbeatAgeSec >= 30 && h.heartbeatAgeSec <= 40, `age ${h.heartbeatAgeSec}`);
    deq(Object.keys(h.checks), ['taskQueue', 'disk', 'guardTimeouts']); deq(h.checks.taskQueue, { waiting: 1 }, 'the queued part');
  });

  // ---------- missing files ----------
  console.log('\n# missing files give the empty shapes');
  await t('no modes.json, health.json or tasks: the empty shapes, never an error', async () => {
    for (const f of [at('runtime', 'modes.json'), at('runtime', 'health.json')]) fs.rmSync(f, { force: true });
    fs.rmSync(at('tasks'), { recursive: true, force: true });
    fresh();
    const r = await get('/api/v2/overview');
    eq(r.status, 200);
    deq(r.json.mode, { active: 'day', since: null, by: null, paused: { on: false, since: null, by: null } });
    deq(r.json.health, { heartbeatAgeSec: null, staleCode: null, commit: null, diskCommit: null, ok: false });
    deq(r.json.runs, []); deq(r.json.tasks, []); deq(r.json.slots, { total: K, busy: 0, free: K });
    deq(r.json.needsYou, { count: 0, top: [] });
    const c2 = (await get('/api/v2/counts')).json;
    eq(c2.working, 0); eq(c2.freeSeats, K); deq(c2.runs, []); eq(c2.needsYou, 0);
    const h = await get('/api/v2/health');
    eq(h.status, 200);
    deq({ ...h.json, checks: undefined }, { time: null, pid: null, port: null, commit: null, diskCommit: null, workers: null, staleCode: null, heartbeatAgeSec: null, ok: false, history: [] });
    eq(h.json.checks.disk, null, 'no heartbeat, no disk check');
  });
  await t('a broken health.json reads as missing; a broken modes.json reads as pause state unknown, treated as paused; a bad mode name reads as day', async () => {
    fs.writeFileSync(at('runtime', 'modes.json'), '{"active": "night",');
    fs.writeFileSync(at('runtime', 'health.json'), 'not json');
    const r = (await get('/api/v2/overview')).json;
    eq(r.mode.active, 'day'); eq(r.health.ok, false); eq(r.health.heartbeatAgeSec, null);
    // a modes.json that cannot be read no longer reads as not paused (the fail-open gap); it reads as tools/lib/pause.mjs reads it
    deq(r.mode, { active: 'day', since: null, by: null, paused: { on: true, since: null, by: null, unknown: true, reason: ov.PAUSE_UNKNOWN } }, 'broken modes.json');
    writeJson(at('runtime', 'modes.json'), { active: 'holiday', paused: { on: 'yes' } });
    deq((await get('/api/v2/overview')).json.mode, { active: 'day', since: null, by: null, paused: { on: false, since: null, by: null } });
    writeJson(at('runtime', 'health.json'), { pid: 1 });
    const h = (await get('/api/v2/health')).json;
    eq(h.pid, 1); eq(h.time, null); eq(h.heartbeatAgeSec, null); eq(h.ok, false);
  });

  // ---------- a modes.json that cannot be read ----------
  // The rule tools/lib/pause.mjs reads the file with (fail closed): a file that is there but cannot be read is pause state
  // unknown and treated as paused; a missing file is the defaults. Each case sets the file, then the next one replaces it;
  // the last puts back what the case above left.
  console.log('\n# a modes.json that cannot be read: pause state unknown, treated as paused');
  const MODES_FILE = at('runtime', 'modes.json');
  const UNKNOWN_MODE = { active: 'day', since: null, by: null, paused: { on: true, since: null, by: null, unknown: true, reason: ov.PAUSE_UNKNOWN } };
  const modeNow = async () => { const r = await get('/api/v2/overview'); eq(r.status, 200, 'GET /api/v2/overview'); return r.json.mode; };
  await t('the plain line names runtime/modes.json, says Partwise treats it as paused and to fix or remove the file, on one line', () => {
    eq(ov.PAUSE_UNKNOWN, 'pause state unknown: runtime/modes.json cannot be read, so Partwise treats it as paused; fix or remove the file');
    ok(!/[\r\n]/.test(ov.PAUSE_UNKNOWN), 'one line');
  });
  for (const [what, text] of [['empty', ''], ['only white space', ' \r\n'], ['not JSON', '{"active": "night", "paused": {"on": fal'], ['a JSON array, not an object', '[{"paused": {"on": false}}]'], ['JSON null', 'null'], ['a JSON string', '"day"']]) {
    await t(`modes.json ${what}: the overview says pause state unknown and treats it as paused (paused.on true, unknown true, the plain line)`, async () => {
      fs.rmSync(MODES_FILE, { recursive: true, force: true });
      fs.writeFileSync(MODES_FILE, text);
      deq(await modeNow(), UNKNOWN_MODE, 'GET /api/v2/overview mode');
      deq(ov.readMode(MODES_FILE), UNKNOWN_MODE, 'readMode');
    });
  }
  await t('modes.json that cannot be read (a folder at that path): pause state unknown, treated as paused', async () => {
    fs.rmSync(MODES_FILE, { recursive: true, force: true });
    fs.mkdirSync(MODES_FILE);
    try {
      deq(await modeNow(), UNKNOWN_MODE, 'GET /api/v2/overview mode');
      deq(ov.readMode(MODES_FILE), UNKNOWN_MODE, 'readMode');
    } finally { fs.rmSync(MODES_FILE, { recursive: true, force: true }); }
  });
  await t('the healthy cases are unchanged: a missing file is the defaults, a file that reads is its own answer, neither carries an unknown key', async () => {
    fs.rmSync(MODES_FILE, { recursive: true, force: true });
    deq(await modeNow(), { active: 'day', since: null, by: null, paused: { on: false, since: null, by: null } }, 'missing');
    writeJson(MODES_FILE, MODES);
    deq(await modeNow(), { active: 'night', since: MODES.since, by: 'schedule', paused: { on: true, since: MODES.paused.since, by: 'you' } }, 'paused');
    writeJson(MODES_FILE, { ...MODES, paused: { on: false, since: null, by: 'you' } });
    const off = await modeNow();
    deq(off, { active: 'night', since: MODES.since, by: 'schedule', paused: { on: false, since: null, by: 'you' } }, 'not paused');
    ok(!('unknown' in off.paused) && !('reason' in off.paused), 'no unknown or reason key on a file that reads');
    writeJson(MODES_FILE, { active: 'holiday', paused: { on: 'yes' } });   // what the case above left
    deq(await modeNow(), { active: 'day', since: null, by: null, paused: { on: false, since: null, by: null } }, 'a JSON object that reads: only on true pauses, as in pause.mjs');
  });

  // ---------- routing ----------
  console.log('\n# routing');
  await t('handle() returns false for foreign paths, the old seats route included, and never writes to them', async () => {
    const res = { writeHead() { throw new Error('wrote to a foreign path'); }, end() { throw new Error('wrote to a foreign path'); }, headersSent: false };
    for (const u of ['/api/v2/events', '/api/v2/pause', '/api/tasks', '/api/v2/overview/seats-free-soon', '/api/v2/overview/', '/api/v2/overviewx', '/api/v2/health/stream', '/api/health', '/api/v2/seats', '/']) {
      eq(await ov.handle({ method: 'GET', url: u }, res, null, { url: u }), false, u);
    }
    eq(await counts.handleApi({ method: 'GET', url: '/api/v2/countsx' }, res, null, {}), false, '/api/v2/countsx');
    eq((await get('/api/v2/overview/seats-free-soon')).status, 404);
    const r = await get('/api/v2/events');
    eq(r.status, 404); eq(r.json.foreign, true);
  });
  await t('POST, PUT and DELETE get 405 on all three routes; a query string still answers', async () => {
    for (const p of ['/api/v2/overview', '/api/v2/health', '/api/v2/counts']) {
      eq((await get(`${p}?x=1`)).status, 200, `${p}?x=1`);
      for (const m of ['POST', 'PUT', 'DELETE']) {
        const r = await call(m, p);
        eq(r.status, 405, `${m} ${p}`); ok(/read only/.test(r.json.error), r.json.error);
      }
    }
  });
  await t('without a ctx the overview still answers from the files alone', async () => {
    let out = null;
    const res = { writeHead(s) { this.s = s; }, end(b) { out = JSON.parse(b); } };
    eq(await ov.handle({ method: 'GET', url: '/api/v2/overview' }, res, null, {}), true);
    eq(res.s, 200); deq(Object.keys(out), [...ov.OVERVIEW_KEYS]);
    deq(out.needsYou, { count: 0, top: [] }, 'no task folder, nothing needs you'); deq(out.runs, []); deq(out.tasks, []);
  });
} catch (e) {
  fail++;
  console.log(`FAIL the run stopped early: ${e?.message || e}`);
} finally {
  // the server first, then the run folder: pass or fail, unless --keep
  if (server?.listening) await new Promise((r) => server.close(r));
  if (KEEP) console.log(`kept the run folder ${RUN}`);
  else { try { fs.rmSync(RUN, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { fail++; console.log(`FAIL the run folder could not be removed: ${e.message}`); } }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail;
