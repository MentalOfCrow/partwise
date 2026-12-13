#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The pause and stop switch (tools/lib/pause.mjs), the spend hold it reports (tools/lib/budget.mjs spendHold), the
// pause route (tools/lib/api/pause.mjs, called in process) and the parts that wait on paused parts
// (tools/lib/pause-wait.mjs), on a scratch state folder.
//   1. the switch at module level: a missing file or key is off, the defaults of tools/lib/modes.mjs are filled in
//      (no dropped key comes back) and every other field is kept, the version bumps, the write is atomic, a re-pause
//      keeps since, the actor is recorded, one event per setPaused and none from writePaused
//   2. a spend hold shows in readPaused and survives a resume, from the module and through the pause route, whose
//      contract is checked in process: bad bodies change nothing, the write keeps every other field, stopped is 0
//      with no runs here, and the answer, modes.json and both events name the same actor
//   3. pause-wait: park and recheck with stub save, emit and thread
//   4. the dispatcher's wiring, read from tools/lib/dispatch.mjs while it cannot load (its imports, the tick's
//      readPaused gate before stopAllRuns, addUsage calling overBudgetCrossed), plus the other importers' lines; a live
//      import check runs only when every relative import of dispatch.mjs is in this tree. One line says which ran.
// Node built-ins only, no server, nothing paid. Every name and figure is made up. The state folder comes from
// fs.mkdtempSync in the system temp folder and is removed at the end unless --keep.
//
//   node tests/sched/pause.mjs [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const TMP = path.resolve(os.tmpdir());
const STATE = fs.mkdtempSync(path.join(TMP, 'pause-test-'));
// the state folder is set before the first import, so config.mjs sees a scratch folder and reads no user config
delete process.env.HQ_REAL_ENV;
process.env.HQ_ENV = STATE;
const libUrl = (f) => pathToFileURL(path.join(ROOT, 'tools', 'lib', f)).href;
const PZ = await import(libUrl('pause.mjs'));
const B = await import(libUrl('budget.mjs'));
const M = await import(libUrl('modes.mjs'));
const PW = await import(libUrl('pause-wait.mjs'));
const PK = await import(libUrl('parked.mjs'));
const ROUTE = await import(libUrl('api/pause.mjs'));

// ---------- results ----------
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }

// ---------- helpers ----------
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : J(v, null, 2)); };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const MODES = path.join(STATE, 'runtime', 'modes.json');
const EVENTS = path.join(STATE, 'runtime', 'events.jsonl');
const events = (type) => jsonl(EVENTS).filter((e) => !type || e.type === type);
const SHAPE = 'time,type,level,seat,task,part,text';
const shapeOk = (e) => Object.keys(e).join() === SHAPE && e.time === new Date(e.time).toISOString() && ['info', 'warn', 'high'].includes(e.level);
// local times built from date parts, so the local day is the same whatever the machine's time zone
const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi, 0);
let clockNow = at(2031, 7, 20, 10).getTime();
const setNow = (d) => { clockNow = d.getTime(); };
const useSpend = (spend) => B._setSpendForTest(spend, { clock: () => clockNow });
const run = (task, n) => { const before = task.tokensUsed || 0; task.tokensUsed = before + n; return B.overBudgetCrossed(task, before, null, { now: new Date(clockNow) }); };
// the pause route called in process, as the server calls it once the token and Origin checks passed
async function route(method, body) {
  const res = {};
  const logs = [];
  const send = (r, status, obj) => { r.status = status; r.body = obj; return true; };
  const owned = await ROUTE.handle({ method, headers: {} }, res, body, { url: '/api/v2/pause', send, log: (l) => logs.push(l), remote: null });
  return { owned, status: res.status, body: res.body, logs };
}

// =====================================================================
await section('the switch: readPaused, writePaused and setPaused on runtime/modes.json', async () => {
  check('modesFile is runtime/modes.json of the state folder', path.resolve(PZ.modesFile()) === path.resolve(MODES), PZ.modesFile());
  const off = (p) => p.on === false && p.since === null && p.by === null;
  check('a missing file means not paused', off(PZ.readPaused()), J(PZ.readPaused()));
  write(MODES, { version: 3, active: 'day' });
  check('a file without a paused key means not paused', off(PZ.readPaused()));
  write(MODES, '{ not json');
  // an unreadable modes.json holds (fail closed): it never reads as not paused
  const bad = PZ.readPaused();
  check('an unreadable file means paused (fail closed), the reason names the file', bad.on === true && /modes\.json in the runtime folder could not be read/.test(bad.reason || ''), J(bad));
  write(MODES, { version: 3, paused: { on: 'yes', since: null, by: null } });
  check('only on: true pauses (a string does not)', PZ.readPaused().on === false);
  write(MODES, { version: 3, paused: { on: true, since: '2031-07-14T01:00:00.000Z', by: 'user' } });
  const p0 = PZ.readPaused();
  check('paused.on true is read with since and by', p0.on === true && p0.since === '2031-07-14T01:00:00.000Z' && p0.by === 'user' && J(Object.keys(p0)) === '["on","since","by"]', J(p0));

  fs.rmSync(MODES);
  const n0 = events().length;
  const t0 = Date.now();
  const r1 = PZ.setPaused({ on: true });
  const m1 = readJson(MODES);
  check('setPaused returns the new paused object { on, since, by }; an actor not named is recorded as unknown', J(Object.keys(r1)) === '["on","since","by"]' && r1.on === true && r1.by === 'unknown' && Date.parse(r1.since) >= t0 - 5 && r1.since === new Date(r1.since).toISOString(), J(r1));
  check('a missing file: the whole contract object is written (top-level by null), version 1 bumped to 2', m1 && m1.version === 2 && m1.active === 'day' && m1.by === null && 'since' in m1, J(m1));
  const want = M.defaultModes();
  check('a missing file: the modes get the defaults of tools/lib/modes.mjs exactly', J(m1.modes) === J(want.modes), J(m1.modes));
  check('... so no key that module dropped comes back (each flag set is outsideProject and browser only)', ['day', 'night', 'vacation'].every((k) => J(Object.keys(m1.modes[k].flags)) === J(M.FLAG_NAMES)) && !/nightProdDeploys/.test(fs.readFileSync(MODES, 'utf8')));
  check('pause.mjs defaultModes is the one of tools/lib/modes.mjs', J(PZ.defaultModes()) === J(want));
  check('the file holds paused as returned', J(m1.paused) === J(r1));
  const ev1 = events().slice(n0);
  check('one pause-on event: high, the shared shape, the actor and each changed key', ev1.length === 1 && ev1[0].type === 'pause-on' && ev1[0].level === 'high' && shapeOk(ev1[0]) && /^Kill switch on \(by unknown\): paused\.on false -> true; paused\.since null -> "[^"]+"; paused\.by null -> "unknown" \(version 2\)$/.test(ev1[0].text), J(ev1));

  const custom = {
    version: 7, active: 'night', since: '2031-07-14T18:00:00.000Z', by: 'schedule', note: 'written by another tool',
    paused: { on: false, since: null, by: null },
    modes: { night: { projects: ['project-a', 'project-b'], flags: { browser: true }, schedule: { enabled: true, start: '22:00', end: '06:00' }, fableNightlyCapPct: 20, extra: 1 } },
  };
  write(MODES, custom);
  const r2 = PZ.setPaused({ on: true, by: 'user' });
  const m2 = readJson(MODES);
  check('an existing file: version 7 bumped to 8', m2.version === 8, String(m2.version));
  check('an existing file: active, since, by and unknown keys are kept', m2.active === 'night' && m2.since === custom.since && m2.by === 'schedule' && m2.note === custom.note, J(m2));
  check('an existing file: the night values are kept, a missing flag and the limits are filled in', J(m2.modes.night.projects) === '["project-a","project-b"]' && m2.modes.night.flags.browser === true && m2.modes.night.flags.outsideProject === false
    && m2.modes.night.schedule.start === '22:00' && m2.modes.night.schedule.enabled === true && m2.modes.night.fableNightlyCapPct === 20 && m2.modes.night.extra === 1
    && m2.modes.night.maxWorkers === want.modes.night.maxWorkers && m2.modes.night.maxBrowserParts === want.modes.night.maxBrowserParts && !('nightProdDeploys' in m2.modes.night.flags), J(m2.modes.night));
  check('an existing file: the missing day and away modes are filled with the defaults', J(m2.modes.day) === J(want.modes.day) && J(m2.modes.vacation) === J(want.modes.vacation));
  check('an existing file: paused is { on: true, since, by: user }', m2.paused.on === true && m2.paused.by === 'user' && m2.paused.since === r2.since);
  const r3 = PZ.setPaused({ on: false });
  const m3 = readJson(MODES);
  check('setPaused({ on: false }) turns it off and bumps the version again', r3.on === false && m3.paused.on === false && m3.version === 9 && m3.active === 'night' && PZ.readPaused().on === false, J(m3.paused));
  let threw = false;
  try { PZ.setPaused({ on: 'yes' }); } catch (e) { threw = e instanceof TypeError; }
  check('a non-boolean on throws and leaves the file alone', threw && readJson(MODES).version === 9);
  check('no temp file is left behind (temp file, then rename)', !fs.readdirSync(path.dirname(MODES)).some((f) => f !== 'modes.json' && f.startsWith('modes.json')), fs.readdirSync(path.dirname(MODES)).join(', '));

  const p1 = PZ.setPaused({ on: true, by: 'user' });
  await sleep(20);
  const v1 = readJson(MODES).version;
  const p2 = PZ.setPaused({ on: true, by: 'made-up-actor' });
  const m4 = readJson(MODES);
  check('a re-pause while paused: since stays the first pause, by is the new one, version bumped', p2.on === true && p2.since === p1.since && p2.by === 'made-up-actor' && m4.paused.since === p1.since && m4.paused.by === 'made-up-actor' && m4.version === v1 + 1, `${J(p1)} -> ${J(p2)}`);
  await sleep(20);
  const p3 = PZ.setPaused({ on: false, by: 'user' });
  await sleep(20);
  const p4 = PZ.setPaused({ on: true, by: 'user' });
  check('a resume sets a new since; a pause after a resume starts a new since', p3.since !== p1.since && Date.parse(p3.since) > Date.parse(p1.since) && Date.parse(p4.since) > Date.parse(p3.since) && p4.by === 'user', `${p1.since} ${p3.since} ${p4.since}`);
  const p5 = PZ.setPaused({ on: true, by: 'made-up-watchdog', reason: 'the made-up server restarted 3 times in an hour' });
  const m5 = readJson(MODES);
  const p6 = PZ.setPaused({ on: false, by: 'user' });
  const p7 = PZ.setPaused({ on: true, by: 'user' });
  check('a reason is stored as paused.reason (a re-pause keeps since); a resume clears it; a pause without one has no reason key', p5.reason === 'the made-up server restarted 3 times in an hour' && m5.paused.reason === p5.reason && p5.since === p4.since && p5.by === 'made-up-watchdog'
    && !('reason' in p6) && J(Object.keys(p7)) === '["on","since","by"]' && !('reason' in readJson(MODES).paused) && J(Object.keys(PZ.readPaused())) === '["on","since","by"]', `${J(m5.paused)} ${J(p6)} ${J(p7)}`);
  PZ.setPaused({ on: false, by: 'user' });
  const n1 = events().length;
  const w = PZ.writePaused({ on: true, by: 'user' });
  check('writePaused logs nothing and returns { paused, changes, text } for its caller\'s one event', events().length === n1 && J(Object.keys(w)) === '["paused","changes","text"]' && J(w.changes.map((c) => c.key).filter((k) => k !== 'paused.since')) === '["paused.on"]' && /^paused\.on false -> true; .*\(version \d+\)$/.test(w.text), J(w));
  const n2 = events().length;
  PZ.setPaused({ on: false, by: 'user' });
  const ev2 = events().slice(n2);
  check('setPaused off: one pause-off event, info, the actor and the changes', ev2.length === 1 && ev2[0].type === 'pause-off' && ev2[0].level === 'info' && shapeOk(ev2[0]) && /^Kill switch off \(by user\): paused\.on true -> false; .*\(version \d+\)$/.test(ev2[0].text), J(ev2));
});

// =====================================================================
await section('a spend hold shows in readPaused and survives a resume', async () => {
  fs.rmSync(MODES, { force: true });
  fs.rmSync(B.ledgerFile(), { force: true });
  setNow(at(2031, 7, 20, 10));
  check('no cap set: readPaused stays off', PZ.readPaused().on === false);
  useSpend({ dailyTokens: 1000 });
  const t = { id: 'made-up-task-s1', tokensUsed: 0 };
  run(t, 999);
  check('under the cap: off', PZ.readPaused().on === false);
  run(t, 1);
  const h = PZ.readPaused();
  const s = B.spendHold();
  check('at the cap: on, by spend-cap, with the reason and since of spendHold', h.on === true && h.by === 'spend-cap' && h.reason === s.reason && h.since === s.since && /^Spend cap: 1000 of 1000 tokens used today\./.test(h.reason), J(h));
  check('the switch in modes.json is untouched: no file was written', !fs.existsSync(MODES));
  const u = PZ.setPaused({ on: true, by: 'user' });
  const both = PZ.readPaused();
  check('a user pause on top: readPaused shows the user\'s own pause', both.on === true && both.by === 'user' && both.since === u.since && !('reason' in both), J(both));
  const r = PZ.setPaused({ on: false, by: 'user' });
  const after = PZ.readPaused();
  check('a resume (setPaused off) turns the switch off but not the spend hold', r.on === false && readJson(MODES).paused.on === false && after.on === true && after.by === 'spend-cap' && after.reason === s.reason, J(after));
  PZ.writePaused({ on: false, by: 'user' });
  check('a resume through writePaused leaves it on too', PZ.readPaused().by === 'spend-cap' && PZ.readPaused().on === true);
  useSpend({ dailyTokens: 5000 });
  check('a higher cap lifts it: off, the switch as last written', J(PZ.readPaused()) === J({ on: false, since: readJson(MODES).paused.since, by: 'user' }), J(PZ.readPaused()));
  useSpend({ dailyTokens: 1000 });
  check('the cap back down: on again', PZ.readPaused().by === 'spend-cap');
  setNow(at(2031, 7, 21, 0, 0));
  check('the next local day: off by itself', PZ.readPaused().on === false);
  useSpend({ dailyDollars: 3, prices: { 'model-made-up-a': 2 } });
  run({ id: 'made-up-task-s2', model: 'model-made-up-q', tokensUsed: 0 }, 100);
  const miss = PZ.readPaused();
  check('a missing price under a dollar cap: on, the reason names the price to add', miss.on === true && miss.by === 'spend-cap' && /no price for "model-made-up-q" in spend\.prices/.test(miss.reason || ''), J(miss));
});

await section('the pause route (api/pause.mjs, in process): its contract, and a resume there leaves a spend hold on', async () => {
  useSpend(undefined);
  setNow(at(2031, 8, 2, 9));
  // a modes.json another writer left (made-up values, no dropped key), so the route's write can be checked against it
  write(MODES, {
    version: 7, active: 'night', since: '2031-08-01T18:00:00.000Z', by: 'schedule', note: 'kept',
    paused: { on: false, since: null, by: null },
    modes: { day: { flags: { outsideProject: false, browser: false } }, night: { projects: ['project-made-up'], flags: { outsideProject: false, browser: true }, schedule: { enabled: true, start: '23:30', end: '07:30' }, fableNightlyCapPct: 25 } },
  });
  const seeded = fs.readFileSync(MODES, 'utf8');
  let r = await route('GET', null);
  check('GET: 405 with a JSON error', r.owned === true && r.status === 405 && /use POST/.test(r.body?.error || ''), J(r));
  check('another path is not its own', (await ROUTE.handle({ method: 'POST' }, {}, {}, { url: '/api/v2/other', send: () => true })) === false);
  const bad = [[{ on: true }, /confirm/], [{ on: true, confirm: 'pause' }, /confirm/], [{ on: true, confirm: 'YES' }, /confirm/], [{ on: 'true', confirm: ROUTE.CONFIRM }, /on must be true or false/], [{ confirm: ROUTE.CONFIRM }, /on must be true or false/], [{}, /on must be true or false/]];
  const onBefore = events('pause-on').length;
  for (const [body, re] of bad) { r = await route('POST', body); check(`${J(body)}: 400 with a JSON error`, r.status === 400 && re.test(r.body?.error || ''), J(r)); }
  check('modes.json is untouched (version 7, not paused)', fs.readFileSync(MODES, 'utf8') === seeded && readJson(MODES)?.version === 7 && readJson(MODES).paused.on === false);
  check('no pause-on event from the bad bodies', events('pause-on').length === onBefore);
  // the actor: whatever name the route records, the same non-empty one in its answer, modes.json and its events. A
  // failure detail shows it as <actor>, so no recorded name reaches the log.
  const n0 = events().length;
  r = await route('POST', { on: true, confirm: ROUTE.CONFIRM });
  const paused = r.body?.paused;
  const by = paused?.by;
  const hide = (v) => { const s = J(v) ?? String(v); return typeof by === 'string' && by.length > 2 ? s.split(by).join('<actor>') : s; };
  check('pause with the confirm word: 200 { paused: { on: true, since, by }, stopped: 0 } (no runs in this process)', r.status === 200 && J(Object.keys(r.body || {})) === '["paused","stopped"]' && paused.on === true && typeof by === 'string' && by.length > 0 && !Number.isNaN(Date.parse(paused.since)) && r.body.stopped === 0, hide(r));
  let m = readJson(MODES) || {};
  check('modes.json: paused.on true with the same since and by', m.paused?.on === true && m.paused.since === paused?.since && m.paused.by === by, hide(m.paused));
  check('modes.json: version bumped 7 -> 8', m.version === 8, String(m.version));
  check('modes.json: other fields kept (active, since, by, note, night projects, flags, schedule, cap)', m.active === 'night' && m.since === '2031-08-01T18:00:00.000Z' && m.by === 'schedule' && m.note === 'kept' && J(m.modes?.night?.projects) === '["project-made-up"]' && m.modes.night.flags.browser === true && m.modes.night.schedule?.enabled === true && m.modes.night.fableNightlyCapPct === 25, hide(m));
  check('modes.json: the missing away mode is filled with the defaults', J(m.modes?.vacation) === J(M.defaultModes().modes.vacation), hide(m.modes?.vacation));
  const on = events().slice(n0);
  check('one pause-on event, level high, the shared shape, naming the same actor and 0 runs stopped', on.length === 1 && on[0].type === 'pause-on' && on[0].level === 'high' && shapeOk(on[0]) && on[0].text.includes(`(by ${by}`) && /\b0 (?:\w+ ){0,2}run\(s\) stopped/.test(on[0].text), hide(on));
  r = await route('POST', { on: true, confirm: ROUTE.CONFIRM });
  check('pausing again: 200, still on, stopped 0 (nothing runs), since stays the first pause', r.status === 200 && r.body?.paused?.on === true && r.body.stopped === 0 && typeof paused?.since === 'string' && r.body.paused.since === paused.since, hide(r));
  useSpend({ dailyTokens: 10 });
  run({ id: 'made-up-task-r1', tokensUsed: 0 }, 50);
  const n1 = events('pause-off').length;
  r = await route('POST', { on: false });
  const p = PZ.readPaused();
  check('resume: 200 { paused: { on: false, since, by: the same actor }, stopped: 0 }', r.status === 200 && J(Object.keys(r.body || {})) === '["paused","stopped"]' && r.body.paused.on === false && r.body.paused.by === by && !Number.isNaN(Date.parse(r.body.paused.since)) && r.body.stopped === 0, hide(r));
  m = readJson(MODES) || {};
  check('modes.json: paused.on false by the same actor, version bumped again (10), other fields kept', m.paused?.on === false && m.paused.by === by && m.version === 10 && m.active === 'night' && m.note === 'kept', hide({ paused: m.paused, version: m.version }));
  const offs = events('pause-off').slice(n1);
  check('one pause-off event, level info, the shared shape, naming the same actor', offs.length === 1 && offs[0].level === 'info' && shapeOk(offs[0]) && offs[0].text.includes(`(by ${by}`), hide(offs));
  check('... while the spend hold stays on in readPaused', p.on === true && p.by === 'spend-cap' && /50 of 10 tokens used today/.test(p.reason || ''), J(p));
  useSpend(undefined);
  check('the cap unset: off', PZ.readPaused().on === false);
});

// =====================================================================
await section('pause-wait: park and recheck with stub save, emit and thread', async () => {
  const NOW = at(2031, 9, 1, 12).getTime();
  const MIN = 60000;
  const iso = (ms) => new Date(ms).toISOString();
  const task = { id: 'made-up-task-w', title: 'Tidy the made-up garden notes. Then sort them', text: 'Tidy the made-up garden notes' };
  const mk = (n, status, more = {}) => ({ n, status, dependsOn: [], ...more });
  const parts = [
    mk(1, 'paused', { paused: { since: iso(NOW - 40 * MIN) } }),
    mk(2, 'paused', { paused: { since: iso(NOW - 10 * MIN) } }),
    mk(3, 'queued', { dependsOn: [1] }),
    mk(4, 'queued', { dependsOn: [2] }),
    mk(5, 'blocked', { dependsOn: [3], blocked: { since: iso(NOW), parts: [3] } }),
    mk(6, 'queued', { dependsOn: [1, 7] }),
    mk(7, 'paused', { paused: { since: iso(NOW - 50 * MIN) } }),
  ];
  const byN = Object.fromEntries(parts.map((p) => [p.n, p]));
  const saved = [], emitted = [], lines = [];
  const deps = { save: (p) => saved.push(p.n), emit: (e) => emitted.push(e), thread: (n, text) => lines.push([n, text]) };
  const title = 'Tidy the made-up garden notes';
  check('taskTitle: the first sentence of the first line', PW.taskTitle(task) === title && PW.taskTitle({ text: '# Made-up heading\nmore' }) === 'Made-up heading' && PW.taskTitle({}) === null);
  check('taskTitle: clipped to max with three dots', PW.taskTitle({ text: 'A made-up title that runs on and on' }, 12) === 'A made-up...');
  check('partWords and its fallback for a task with no words', PW.partWords(2, task) === `part 2 of ${title}` && PW.partWords(2, {}) === 'part 2 of a task');
  const p3 = byN[3];
  const parked = PW.parkOnPaused({ task, part: p3, byN, now: NOW, ...deps });
  const line = `Part 3 of ${title} waits on 1 paused part: lift it or cancel the task`;
  check('a part whose dependency was paused over WAIT_MIN minutes is parked, kind pause-wait, with its one line', parked === true && p3.status === 'parked' && p3.parked.kind === PW.KIND && p3.parked.question === line && p3.parked.reason === line && J(p3.parked.paused) === '[1]' && J(p3.parked.waitedOn) === '[1]' && p3.parked.since === iso(NOW) && p3.parked.ask === null, J(p3));
  check('... saved once, one part-parked event (warn) and one thread line', J(saved) === '[3]' && emitted.length === 1 && emitted[0].type === 'part-parked' && emitted[0].level === 'warn' && emitted[0].task === task.id && emitted[0].part === 3 && emitted[0].text.startsWith(line) && J(lines) === J([[3, `part 3 parked: ${line}`]]), J({ saved, emitted, lines }));
  check('isPauseWait knows its own park', PW.isPauseWait(p3) === true && PW.isPauseWait(byN[4]) === false);
  check('a reply never un-parks it (parked.mjs unparkable is false for a kind)', PK.unparkable(task, p3, 'answer') === false);
  check('a dependency paused WAIT_MIN minutes or less: it keeps waiting, nothing saved or sent', PW.parkOnPaused({ task, part: byN[4], byN, now: NOW, ...deps }) === false && byN[4].status === 'queued' && saved.length === 1 && emitted.length === 1);
  const p6 = byN[6];
  PW.parkOnPaused({ task, part: p6, byN, now: NOW, ...deps });
  check('two paused dependencies: the line says them and them both', p6.parked?.question === `Part 6 of ${title} waits on 2 paused parts: lift them or cancel the task` && J(p6.parked.paused) === '[1,7]', J(p6.parked));
  check('every line fits the 140 characters the card shows', [p3.parked.question, p6.parked.question, PW.lineFor(9, { text: 'x'.repeat(300) }, 2)].every((l) => l.length <= 140));
  saved.length = 0; emitted.length = 0; lines.length = 0;
  check('recheck while the dependencies are still paused: nothing freed, nothing saved', J(PW.recheck({ task, parts, now: NOW + MIN, ...deps })) === '[]' && saved.length === 0 && emitted.length === 0);
  byN[1].status = 'queued';   // part 1 lifted
  const freed = PW.recheck({ task, parts, now: NOW + 2 * MIN, ...deps });
  check('part 1 lifted: part 3 is queued again with one plain waiting line', J(freed) === '[3]' && p3.status === 'queued' && p3.parked === null && p3.waiting === 'un-parked: part 1 is no longer paused' && p3.unparked?.at(-1)?.kind === PW.KIND, J(p3));
  check('... one part-unparked event (info) and one thread line for it', emitted.filter((e) => e.part === 3).length === 1 && emitted.find((e) => e.part === 3).type === 'part-unparked' && emitted.find((e) => e.part === 3).level === 'info' && emitted.find((e) => e.part === 3).text === `Part 3 of ${title} is queued again: part 1 is no longer paused` && lines.some(([n, l]) => n === 3 && l === 'part 3 un-parked: part 1 is no longer paused'), J({ emitted, lines }));
  check('... its blocked dependant is freed too', byN[5].status === 'queued' && byN[5].blocked === null, J(byN[5]));
  check('part 6 still waits on part 7: still parked, its line and list brought up to date, everything it waited on kept', p6.status === 'parked' && p6.parked.question === `Part 6 of ${title} waits on 1 paused part: lift it or cancel the task` && J(p6.parked.paused) === '[7]' && J(p6.parked.waitedOn) === '[1,7]' && p6.waiting === p6.parked.question, J(p6.parked));
  byN[7].status = 'cancelled';   // a paused part that ended is no longer paused either
  const freed2 = PW.recheck({ task, parts, now: NOW + 3 * MIN, ...deps });
  check('part 7 ended: part 6 is queued again, naming both parts it waited on', J(freed2) === '[6]' && p6.status === 'queued' && p6.waiting === 'un-parked: parts 1 and 7 are no longer paused', p6.waiting);
});

// =====================================================================
await section('the dispatcher\'s wiring and the other importers (read from the files; dispatch.mjs does not load yet)', async () => {
  const file = path.join(ROOT, 'tools', 'lib', 'dispatch.mjs');
  const src = fs.readFileSync(file, 'utf8');
  const rel = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  const missing = rel.filter((r) => !fs.existsSync(path.resolve(path.dirname(file), r)));
  check('dispatch.mjs imports readPaused from pause.mjs', /^import \{ readPaused \} from '\.\/pause\.mjs';/m.test(src) && typeof PZ.readPaused === 'function');
  check('dispatch.mjs imports pause-wait.mjs as a namespace, and every name it uses there is exported', /^import \* as pauseWait from '\.\/pause-wait\.mjs';/m.test(src)
    && [...new Set([...src.matchAll(/pauseWait\.([A-Za-z]+)/g)].map((m) => m[1]))].every((n) => typeof PW[n] === 'function'), [...new Set([...src.matchAll(/pauseWait\.([A-Za-z]+)/g)].map((m) => m[1]))].join());
  check('dispatch.mjs imports the five budget names, and budget.mjs exports each', /^import \{ budgetTokensOf, modelHintOf, modelHintFor, overBudgetStop, overBudgetCrossed \} from '\.\/budget\.mjs';/m.test(src) && ['budgetTokensOf', 'modelHintOf', 'modelHintFor', 'overBudgetStop', 'overBudgetCrossed'].every((n) => typeof B[n] === 'function'));
  const tick = (src.match(/\nexport function tick\(\) \{[\s\S]*?\r?\n\}/) || [''])[0];
  const gate = tick.indexOf("if (readPaused().on) { stopAllRuns('paused by the user'); return; }");
  const firstStart = Math.min(...['endTick(', 'drainPending()', 'for (const id of [...ACTIVE])'].map((s) => { const i = tick.indexOf(s); return i < 0 ? Infinity : i; }));
  check('the tick: readPaused on stops every run and returns before any other work', gate > 0 && gate < firstStart && Number.isFinite(firstStart), `gate at ${gate}, first work at ${firstStart}`);
  const stop = (src.match(/\nexport function stopAllRuns\([^)]*\) \{[\s\S]*?\r?\n\}/) || [''])[0];
  check('stopAllRuns marks each live run paused and kills it, so its end handler re-queues it with its session', /for \(const job of JOBS\.values\(\)\) if \(!job\.paused\) \{ job\.paused = why; job\.handle\.kill\(\); n\+\+; \}/.test(stop) && /r\.paused \? 'paused' : 'stopped'/.test(src) && /part\.status = 'queued'; if \(r\.paused\) part\.waiting = r\.paused;/.test(src));
  const add = (src.match(/\nfunction addUsage\(task, owner, r\) \{[\s\S]*?\r?\n\}/) || [''])[0];
  const iRaise = add.indexOf('task.tokensUsed = (task.tokensUsed || 0) + (r.tokens?.work || 0);'), iCross = add.indexOf('overBudgetCrossed(task, before, flag);');
  check('addUsage raises tokensUsed, then calls overBudgetCrossed(task, before, flag), which feeds the spend ledger', iRaise > 0 && iCross > iRaise);
  const others = [['api/pause.mjs', /^import \{ writePaused \} from '\.\.\/pause\.mjs';/m, () => typeof PZ.writePaused === 'function'], ['api/guard.mjs', /^import \{ taskTitle \} from '\.\.\/pause-wait\.mjs';/m, () => typeof PW.taskTitle === 'function'], ['api/needs-you.mjs', /^import \{ taskTitle \} from '\.\.\/pause-wait\.mjs';/m, () => typeof PW.taskTitle === 'function'], ['land.mjs', /^import \{ taskTitle \} from '\.\/pause-wait\.mjs';/m, () => typeof PW.taskTitle === 'function']];
  for (const [f, re, ok] of others) check(`${f}: its import line is unchanged and the name is exported`, re.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', f), 'utf8')) && ok());
  if (missing.length) {
    console.log(`dispatcher: checked statically only (${missing.length} of its ${rel.length} relative imports are not in this tree, so it cannot load)`);
    return;
  }
  console.log('dispatcher: every relative import is in this tree, so a live import check runs too');
  const code = `import(${J(pathToFileURL(file).href)}).then((D) => { console.log('LOADED ' + [typeof D.tick, typeof D.stopAllRuns].join(',')); process.exit(0); }, (e) => { console.log('LOAD-FAIL ' + e.message); process.exit(1); });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HQ_ENV: path.join(STATE, 'live-dispatch') }, encoding: 'utf8', timeout: 60000, windowsHide: true });
  check('live: dispatch.mjs loads on a scratch state folder with tick and stopAllRuns', /LOADED function,function/.test(r.stdout || ''), `${r.status} ${r.stdout} ${String(r.stderr).slice(0, 300)}`);
});

// ---------- done ----------
const inTmp = path.dirname(STATE) === TMP && path.basename(STATE).startsWith('pause-test-');
if (KEEP) console.log(`\nkept the state folder ${STATE}`);
else if (inTmp) { try { fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`note  could not remove the state folder: ${e.code || e.message}`); } }
console.log(`\npause: ${pass} passed, ${fail} failed`);
process.exit(fail);
