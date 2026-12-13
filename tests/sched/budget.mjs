#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Spend limits: tools/lib/budget.mjs at module level, on a scratch state folder.
//   1. budgetTokensOf, modelHintOf and modelHintFor
//   2. the per-task budget: overBudgetStop and overBudgetCrossed raise one flag, one task-over-budget event and one
//      budget-stop thread line per task, in the state folder they are given, with distinct increasing event times
//   3. the daily caps: the ledger per local day, the token cap, the dollar cap from a made-up price table, a missing
//      price that holds, the next-day lift, a higher cap that lifts, one spend-cap event per cap and day, the lift text
//      when several causes hold, a bad setting that counts as unset (noted once), the config file read at the first
//      check and after each change, an unreadable ledger, no default figure, no sign-in read, and the test hook that
//      refuses outside a scratch state folder
//   4. the dispatcher's budget wiring, read from tools/lib/dispatch.mjs (static: that file does not load yet)
// Node built-ins only, no server, nothing paid. Every name and figure is made up. The state folder comes from
// fs.mkdtempSync in the system temp folder and is removed at the end unless --keep.
//
//   node tests/sched/budget.mjs [--keep]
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
const STATE = fs.mkdtempSync(path.join(TMP, 'spend-test-'));
// the state folder is set before the first import, so config.mjs sees a scratch folder and reads no user config
delete process.env.HQ_REAL_ENV;
process.env.HQ_ENV = STATE;
const libUrl = (f) => pathToFileURL(path.join(ROOT, 'tools', 'lib', f)).href;
const B = await import(libUrl('budget.mjs'));

// ---------- results ----------
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }

// ---------- helpers ----------
const J = JSON.stringify;
const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const EVENTS = path.join(STATE, 'runtime', 'events.jsonl');
const events = (type) => jsonl(EVENTS).filter((e) => !type || e.type === type);
const SHAPE = 'time,type,level,seat,task,part,text';
const markerOf = (id) => path.join(STATE, 'tasks', id, 'over-budget.json');
// local times built from date parts, so the local day is the same whatever the machine's time zone
const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi, 0);
const ledger = () => { try { return JSON.parse(fs.readFileSync(B.ledgerFile(), 'utf8')); } catch { return null; } };
let clockNow = at(2031, 1, 15).getTime();
const setNow = (d) => { clockNow = d.getTime(); };
const useSpend = (spend) => B._setSpendForTest(spend, { clock: () => clockNow });
const freshLedger = () => fs.rmSync(B.ledgerFile(), { force: true });
// one run of n tokens on a task, in the dispatcher's addUsage order: tokensUsed raised first, then overBudgetCrossed
function run(task, n, flag = null, now = new Date(clockNow)) {
  const before = task.tokensUsed || 0;
  task.tokensUsed = before + n;
  return B.overBudgetCrossed(task, before, flag, { now });
}
const flagSpy = () => { const calls = []; const fn = (...a) => { calls.push(a); }; fn.calls = calls; return fn; };

// =====================================================================
await section('budget and hint fields', async () => {
  check('budget (max tokens) is read', B.budgetTokensOf({ budget: 500 }) === 500);
  check('budgetTokens still works', B.budgetTokensOf({ budgetTokens: '300' }) === 300);
  check('budget wins when both are given', B.budgetTokensOf({ budget: 500, budgetTokens: 300 }) === 500);
  check('an invalid budget falls back to budgetTokens', B.budgetTokensOf({ budget: 'lots', budgetTokens: 200 }) === 200);
  check('no budget, zero or negative: none', B.budgetTokensOf({}) === null && B.budgetTokensOf({ budget: 0 }) === null && B.budgetTokensOf({ budget: -5 }) === null);
  check('model hints: model names kept, anything else dropped', B.modelHintOf('haiku') === 'haiku' && B.modelHintOf('claude-sonnet-5-5') === 'claude-sonnet-5-5' && B.modelHintOf('rm -rf /') === null && B.modelHintOf(42) === null);
  check('modelHintFor: only with allowModelHints: true', B.modelHintFor({ allowModelHints: true }, { modelHint: 'haiku' }) === 'haiku' && B.modelHintFor({ allowModelHints: false }, { modelHint: 'haiku' }) === null && B.modelHintFor({}, { modelHint: 'haiku' }) === null && B.modelHintFor({ allowModelHints: 'yes' }, { modelHint: 'haiku' }) === null);
});

await section('task-over-budget lines go to the state folder given, in the shared shape, with distinct increasing times on one clock', async () => {
  const UNIT = path.join(STATE, 'other-state');   // not the state folder of HQ_ENV
  const evFile = path.join(UNIT, 'runtime', 'events.jsonl');
  const now = new Date(Date.now() + 3600000);
  const ids = ['made-up-task-h1', 'made-up-task-h2'];
  const raised = ids.map((id) => B.overBudgetStop({ id, text: 'Made-up unit task', budgetTokens: 10, tokensUsed: 20 }, null, { env: UNIT, now }));
  const rows = jsonl(evFile);
  check('both raised now, one line each in the given folder\'s events.jsonl, in file order', raised.every((r) => r === true) && rows.map((e) => e.task).join() === ids.join(), `${raised} ${J(rows)}`);
  check('... none in the events.jsonl of HQ_ENV', ids.every((id) => !events('task-over-budget').some((e) => e.task === id)));
  check('... the shared shape, time first', rows.length === 2 && rows.every((e) => Object.keys(e).join() === SHAPE && e.type === 'task-over-budget' && e.level === 'warn' && e.seat === null && e.part === null && /^Task \S+ passed its token budget: used 20 of 10 tokens\./.test(e.text)), J(rows));
  const ms = rows.map((e) => Date.parse(e.time));
  check('... the same now, two writes: distinct, increasing times from now', ms.length === 2 && ms[0] >= now.getTime() && ms[1] > ms[0], J(rows.map((e) => e.time)));
});

await section('overBudgetStop: one flag, one event, one thread line and the marker per task', async () => {
  const id = 'made-up-task-stop';
  const text = 'Write the made-up widget notes';
  fs.mkdirSync(path.join(STATE, 'tasks', id), { recursive: true });
  fs.writeFileSync(path.join(STATE, 'tasks', id, 'task.json'), J({ id, text, messages: [{ from: 'user', text, time: new Date().toISOString() }] }));
  const task = { id, text, budgetTokens: 40, tokensUsed: 45, messages: [] };
  const flag = flagSpy();
  const first = B.overBudgetStop(task, flag);
  const second = B.overBudgetStop(task, flag);
  const third = B.overBudgetStop({ ...task, messages: [] }, flag);   // a fresh copy of the task: the marker still says flagged
  check('raised once: true, then false on every later call', first === true && second === false && third === false, `${first} ${second} ${third}`);
  const f0 = flag.calls[0] || [];
  check('exactly one flag: medium, the title names the task and its budget', flag.calls.length === 1 && f0[1] === 'medium' && f0[2] === `Task ${id} passed its token budget (45 of 40 tokens)`, J(flag.calls));
  check('... the detail starts with the task text and says what stops', String(f0[3]).startsWith(`${text} | `) && /No new parts of this task start; running parts finish\./.test(String(f0[3])), String(f0[3]));
  const ev = events('task-over-budget').filter((e) => e.task === id);
  check('exactly one task-over-budget event: warn, the shared shape and text', ev.length === 1 && Object.keys(ev[0]).join() === SHAPE && ev[0].level === 'warn' && ev[0].seat === null && ev[0].part === null && ev[0].text === `Task ${id} passed its token budget: used 45 of 40 tokens. No new parts start; running parts finish.`, J(ev));
  let mk = null;
  try { mk = JSON.parse(fs.readFileSync(markerOf(id), 'utf8')); } catch {}
  check('the task is marked as flagged once (tasks/<id>/over-budget.json with the counts)', mk && mk.tokensUsed === 45 && mk.budgetTokens === 40 && Number.isFinite(Date.parse(mk.time)), J(mk));
  const disk = JSON.parse(fs.readFileSync(path.join(STATE, 'tasks', id, 'task.json'), 'utf8'));
  const stops = (list) => (list || []).filter((m) => m.kind === 'budget-stop');
  check('one budget-stop line in the thread: on the task object and in task.json', stops(task.messages).length === 1 && stops(disk.messages).length === 1 && disk.messages.length === 2 && stops(disk.messages)[0].from === 'hq' && /^Stopped for its token budget: used 45 of 40 tokens\. No new parts start; running parts finish\.$/.test(stops(disk.messages)[0].text), J(disk.messages));
  const lone = { id: 'made-up-task-no-file', budgetTokens: 5, tokensUsed: 9 };
  check('no task file and no flag writer: the event, the marker and the line on the object, no throw', B.overBudgetStop(lone, null) === true && events('task-over-budget').filter((e) => e.task === lone.id).length === 1 && fs.existsSync(markerOf(lone.id)) && stops(lone.messages).length === 1);
  check('a task under its budget, or with none: false, nothing written', B.overBudgetStop({ id: 'made-up-task-under', budgetTokens: 100, tokensUsed: 5 }, flag) === false && B.overBudgetStop({ id: 'made-up-task-none', tokensUsed: 5 }, flag) === false
    && !fs.existsSync(markerOf('made-up-task-under')) && !fs.existsSync(markerOf('made-up-task-none')) && flag.calls.length === 1);
});

await section('overBudgetCrossed: the run that takes a task over its budget flags it once; a task under it raises nothing', async () => {
  const id = 'made-up-task-cross';
  const flag = flagSpy();
  const task = { id, text: 'Made-up last part', budgetTokens: 25, tokensUsed: 0, messages: [] };
  const now = new Date();
  const a = run(task, 15, flag, now), b = run(task, 15, flag, now), c = run(task, 15, flag, now);
  check('under: false; the run that crosses: true; a run when already over: false', a === false && b === true && c === false, `${a} ${b} ${c}`);
  check('one flag, one event, one thread line and the marker for the task', flag.calls.length === 1 && events('task-over-budget').filter((e) => e.task === id).length === 1 && task.messages.filter((m) => m.kind === 'budget-stop').length === 1 && fs.existsSync(markerOf(id)));
  const boom = () => { throw new Error('flag called again'); };
  check('the same task again from a fresh copy: false, the marker holds', B.overBudgetCrossed({ ...task, messages: [] }, 0, boom) === false && events('task-over-budget').filter((e) => e.task === id).length === 1);
  check('a task already over before the run: false, no flag', B.overBudgetCrossed({ id: 'made-up-task-over', budgetTokens: 10, tokensUsed: 20 }, 15, boom) === false && !fs.existsSync(markerOf('made-up-task-over')));
  const roomy = { id: 'made-up-task-roomy', budgetTokens: 100000, tokensUsed: 0 };
  check('a task under its budget raises nothing: no flag, no event, no marker', run(roomy, 15, boom, now) === false && !events('task-over-budget').some((e) => e.task === roomy.id) && !fs.existsSync(markerOf(roomy.id)));
  const odd = [() => B.overBudgetCrossed(null, 0, boom), () => B.overBudgetCrossed({}, 'x', boom), () => B.overBudgetCrossed({ id: 'made-up-task-odd', tokensUsed: 'many', budgetTokens: 'few' }, undefined, boom), () => B.overBudgetCrossed(undefined)];
  check('never throws: no task, no numbers, a bad before', odd.every((f) => { try { return f() === false; } catch { return false; } }));
});

// =====================================================================
await section('the ledger: one local day of this machine\'s clock, every run added with its dollar estimate, written atomically', async () => {
  freshLedger();
  useSpend({ prices: { 'model-made-up-a': 2, default: 1 } });   // prices only: no cap is set, so nothing holds
  setNow(at(2031, 1, 15, 9, 0));
  const t1 = { id: 'made-up-task-l1', model: 'model-made-up-a', tokensUsed: 0 };
  const t2 = { id: 'made-up-task-l2', model: 'model-made-up-c', tokensUsed: 0 };
  const t3 = { id: 'made-up-task-l3', tokensUsed: 0 };   // its task names no model
  run(t1, 2000000);
  run(t2, 1000000);
  run(t3, 500000, null, at(2031, 1, 15, 23, 59));
  const l = ledger();
  check('the day is the local date; every run counted (tokens, runs)', l?.day === '2031-01-15' && l.tokens === 3500000 && l.runs === 3, J(l));
  check('dollars at each task model\'s price, else the default entry (4 + 1 + 0.5)', l?.dollars === 5.5 && J(l.unpriced) === '{}', J(l));
  check('the file holds exactly the ledger keys, no hold yet', l && Object.keys(l).join() === 'day,tokens,dollars,runs,unpriced,held,updated' && J(l.held) === J({ tokens: null, dollars: null, price: null }) && Number.isFinite(Date.parse(l.updated)));
  check('written atomically: no temp file left beside it', !fs.readdirSync(path.dirname(B.ledgerFile())).some((f) => f.startsWith(B.LEDGER_NAME) && f !== B.LEDGER_NAME), fs.readdirSync(path.dirname(B.ledgerFile())).join(', '));
  check('the ledger lives in the runtime folder of the state folder', path.resolve(B.ledgerFile()) === path.join(STATE, 'runtime', B.LEDGER_NAME));
  const before = J(ledger());
  run(t1, 0);
  B.overBudgetCrossed({ ...t1 }, t1.tokensUsed + 5, null, { now: new Date(clockNow) });
  check('a run that adds no tokens changes nothing', J(ledger()) === before);
  run(t1, 1000000, null, at(2031, 1, 16, 0, 1));
  const l2 = ledger();
  check('a run on the next local day starts a fresh ledger', l2?.day === '2031-01-16' && l2.tokens === 1000000 && l2.runs === 1 && l2.dollars === 2, J(l2));
  check('localDay: local midnight to local midnight', B.localDay(at(2031, 1, 15, 0, 0).getTime()) === '2031-01-15' && B.localDay(at(2031, 1, 15, 23, 59).getTime()) === '2031-01-15' && B.localDay(at(2031, 1, 16, 0, 0).getTime()) === '2031-01-16');
  check('no cap set: nothing holds, whatever the ledger says', B.spendHold().held === false);
});

await section('the daily token cap: held at or over the cap, one event, lifted by a higher cap or the next local day', async () => {
  freshLedger();
  setNow(at(2031, 2, 3, 10));
  useSpend({ dailyTokens: 1000 });
  const t = { id: 'made-up-task-cap', tokensUsed: 0 };
  check('no run yet today: not held', B.spendHold().held === false);
  run(t, 400);
  const h0 = B.spendHold();
  check('under the cap (400 of 1000): not held, the off shape', J(h0) === J({ held: false, by: 'spend-cap', reason: null, since: null }), J(h0));
  const n0 = events('spend-cap').length;
  run(t, 600);
  const h = B.spendHold();
  check('at the cap (1000 of 1000): held, by spend-cap, the reason names the tokens and what lifts it', h.held === true && h.by === 'spend-cap' && h.reason === 'Spend cap: 1000 of 1000 tokens used today. Nothing new starts until the next local day or a higher cap.' && h.since === new Date(clockNow).toISOString(), J(h));
  const ev = events('spend-cap').slice(n0);
  check('one spend-cap event: high, the shared shape, the cap in its text', ev.length === 1 && Object.keys(ev[0]).join() === SHAPE && ev[0].level === 'high' && ev[0].seat === null && ev[0].task === null && ev[0].part === null && /^Spend cap: 1000 of 1000 tokens used today\./.test(ev[0].text), J(ev));
  setNow(at(2031, 2, 3, 11));
  const h2 = B.spendHold();
  check('later checks the same day: still held since the first hold, no new event', h2.held && h2.since === h.since && events('spend-cap').length === n0 + 1, J(h2));
  check('the ledger records when the cap first held', ledger()?.held?.tokens === h.since, J(ledger()?.held));
  useSpend({ dailyTokens: 5000 });
  check('a higher cap lifts it at once', B.spendHold().held === false);
  useSpend({ dailyTokens: 1000 });
  run(t, 200);
  check('over the cap (1200 of 1000): held', /1200 of 1000 tokens used today/.test(B.spendHold().reason || ''));
  setNow(at(2031, 2, 4, 0, 0));
  check('the next local day: lifted by itself', B.spendHold().held === false);
  run(t, 1000);
  check('at the cap on the new day: held again, with one new event', B.spendHold().held === true && events('spend-cap').length === n0 + 2);
});

await section('the dollar cap: an estimate from a made-up price table', async () => {
  freshLedger();
  setNow(at(2031, 3, 10, 8));
  const prices = { 'model-made-up-a': 2, default: 1 };
  useSpend({ dailyDollars: 7, prices });
  check('priceFor: the model\'s own entry, else the default, else none', B.priceFor('model-made-up-a', prices) === 2 && B.priceFor('MODEL-MADE-UP-A', prices) === 2 && B.priceFor('model-made-up-c', prices) === 1 && B.priceFor(null, prices) === 1 && B.priceFor('model-made-up-c', { 'model-made-up-a': 2 }) === null);
  const a = { id: 'made-up-task-d1', model: 'model-made-up-a', tokensUsed: 0 };
  const c = { id: 'made-up-task-d2', model: 'model-made-up-c', tokensUsed: 0 };
  run(a, 2000000);
  run(c, 2000000);
  check('6 of 7 dollars by the estimate: not held', B.spendHold().held === false && ledger()?.dollars === 6, J(ledger()));
  const n0 = events('spend-cap').length;
  run(a, 1000000);
  const h = B.spendHold();
  check('8 of 7: held, the reason gives the estimate and the cap', h.held === true && h.reason === 'Spend cap: about $8 of $7 spent today by the estimate. Nothing new starts until the next local day or a higher cap.', J(h));
  check('one spend-cap event for the dollar cap', events('spend-cap').length === n0 + 1 && /^Spend cap: about \$8 of \$7/.test(events('spend-cap').at(-1)?.text || ''));
  useSpend({ dailyDollars: 9, prices });
  check('a higher dollar cap lifts it', B.spendHold().held === false);
  useSpend({ dailyTokens: 5000000, dailyDollars: 7, prices });
  const both = B.spendHold();
  check('both caps at or over (5000000 tokens, about $8): one reason names both', both.held && /5000000 of 5000000 tokens used today; about \$8 of \$7 spent today/.test(both.reason), J(both));
  setNow(at(2031, 3, 11, 8));
  check('the next local day: lifted by itself', B.spendHold().held === false);
});

await section('a missing price holds while a dollar cap is set (fail closed)', async () => {
  freshLedger();
  setNow(at(2031, 4, 2, 9));
  useSpend({ dailyDollars: 7, prices: { 'model-made-up-a': 2 } });   // no default entry
  const b = { id: 'made-up-task-p1', model: 'model-made-up-b', tokensUsed: 0 };
  const n0 = events('spend-cap').length;
  run(b, 1000);
  let h = B.spendHold();
  check('a run on a model with no price and no default entry: held, the reason names the price to add', h.held === true && /^Spend cap: no price for "model-made-up-b" in spend\.prices: add one, or a "default" entry\. Nothing new starts until the price is added or the next local day\.$/.test(h.reason || ''), J(h));
  check('its tokens wait in unpriced, no dollars counted', J(ledger()?.unpriced) === J({ 'model-made-up-b': 1000 }) && ledger()?.dollars === 0 && ledger()?.tokens === 1000, J(ledger()));
  check('one spend-cap event for the missing price', events('spend-cap').length === n0 + 1 && /no price for "model-made-up-b"/.test(events('spend-cap').at(-1)?.text || ''));
  useSpend({ dailyDollars: 7, prices: { 'model-made-up-a': 2, 'model-made-up-b': 3 } });
  check('the price added: lifted, the waiting tokens counted at it', B.spendHold().held === false);
  useSpend({ dailyDollars: 7, prices: { 'model-made-up-a': 2 } });
  run({ id: 'made-up-task-p2', tokensUsed: 0 }, 1000);   // its task names no model
  h = B.spendHold();
  check('a run whose task names no model needs a default entry', h.held === true && /runs that name no model need a "default" entry in spend\.prices/.test(h.reason || ''), J(h));
  useSpend({ dailyDollars: 7, prices: { 'model-made-up-a': 2, default: 1 } });
  check('a default entry prices both', B.spendHold().held === false);
  useSpend({ dailyTokens: 1000000, prices: {} });
  check('no dollar cap: a missing price holds nothing', B.spendHold().held === false);
  useSpend({ dailyDollars: 7, prices: { 'model-made-up-a': 2 } });
  setNow(at(2031, 4, 3, 9));
  check('the next local day: lifted by itself', B.spendHold().held === false);
});

await section('several causes at once: the reason and the events say that each one has to clear', async () => {
  freshLedger();
  setNow(at(2031, 4, 20, 9));
  useSpend({ dailyTokens: 1000, dailyDollars: 7, prices: { 'model-made-up-a': 2 } });   // no default entry
  const n0 = events('spend-cap').length;
  run({ id: 'made-up-task-m1', model: 'model-made-up-b', tokensUsed: 0 }, 1500);
  let h = B.spendHold();
  const both = 'Nothing new starts until the next local day, or until the cap is raised and the price is added';
  check('the token cap and a missing price: the reason names both and what lifts them', h.held === true && h.reason === `Spend cap: 1500 of 1000 tokens used today; no price for "model-made-up-b" in spend.prices: add one, or a "default" entry. ${both}.`, J(h));
  const ev = events('spend-cap').slice(n0);
  check('one event per cause, each with the same lift text', ev.length === 2 && ev.every((e) => e.text.endsWith(`${both}; the runs in flight stop and re-queue.`)), J(ev));
  useSpend({ dailyTokens: 1000, dailyDollars: 7, prices: { 'model-made-up-a': 2, 'model-made-up-b': 1 } });
  h = B.spendHold();
  check('the price added alone: still held by the token cap, and the reason names only that', h.held === true && h.reason === 'Spend cap: 1500 of 1000 tokens used today. Nothing new starts until the next local day or a higher cap.', J(h));
  useSpend({ dailyTokens: 2000, dailyDollars: 7, prices: { 'model-made-up-a': 2 } });
  h = B.spendHold();
  check('the cap raised alone: still held by the missing price', h.held === true && /^Spend cap: no price for "model-made-up-b" [^]*Nothing new starts until the price is added or the next local day\.$/.test(h.reason || ''), J(h));
  useSpend({ dailyTokens: 2000, dailyDollars: 7, prices: { 'model-made-up-a': 2, 'model-made-up-b': 1 } });
  check('both cleared: lifted', B.spendHold().held === false);
  run({ id: 'made-up-task-m2', model: 'model-made-up-c', tokensUsed: 0 }, 100);
  run({ id: 'made-up-task-m3', tokensUsed: 0 }, 100);   // its task names no model
  useSpend({ dailyTokens: 1000, dailyDollars: 0.001, prices: { 'model-made-up-a': 2, 'model-made-up-b': 1 } });
  h = B.spendHold();
  check('both caps and two missing prices: both caps raised and the prices added', h.held === true && /tokens used today; no price for "model-made-up-c" [^]*; runs that name no model need [^]*; about \$0\.0015 of \$0\.001 spent today by the estimate\. Nothing new starts until the next local day, or until both caps are raised and the prices are added\.$/.test(h.reason || ''), J(h));
  useSpend({ dailyTokens: 1000, dailyDollars: 0.001, prices: { default: 1 } });
  h = B.spendHold();
  check('both caps at or over and no price missing: both caps raised', h.held === true && h.reason === 'Spend cap: 1700 of 1000 tokens used today; about $0.0017 of $0.001 spent today by the estimate. Nothing new starts until the next local day, or until both caps are raised.', J(h));
  setNow(at(2031, 4, 21, 9));
  check('the next local day: lifted by itself', B.spendHold().held === false);
});

await section('a bad spend setting counts as unset and is noted once', async () => {
  const noted = [];
  const orig = console.error;
  console.error = (...a) => { noted.push(a.join(' ')); };
  try {
    useSpend({ dailyTokens: 'many', dailyDollars: -3, prices: { 'model-made-up-a': 'cheap', 'not a model id': 2, default: 1 } });
    const s1 = B.spendSettings();
    B.spendSettings();
    const h = B.spendHold();
    check('bad caps are unset (off), bad prices dropped, good ones kept', s1.dailyTokens === null && s1.dailyDollars === null && J(s1.prices) === J({ default: 1 }) && h.held === false, J(s1));
    const once = (k) => noted.filter((l) => l.includes(k)).length === 1;
    check('each problem is noted once in the log, however often the settings are read', ['spend.dailyTokens', 'spend.dailyDollars', 'spend.prices["model-made-up-a"]', 'a key that is no model id'].every(once), J(noted));
    useSpend('a lot');
    B.spendSettings();
    check('a spend value that is no object: both caps off, noted once', B.spendSettings().dailyTokens === null && B.spendSettings().dailyDollars === null && once('spend is not an object'));
    useSpend({ dailyTokens: '1000', dailyDollars: Number.NaN, prices: [2] });
    const s3 = B.spendSettings();
    check('a cap written as text, NaN and a price list that is no object: all unset', s3.dailyTokens === null && s3.dailyDollars === null && J(s3.prices) === '{}' && once('spend.prices is not an object'));
    useSpend({ dailyDollars: Infinity, prices: { default: -1 } });
    const s4 = B.spendSettings();
    check('Infinity and a negative price: unset', s4.dailyDollars === null && J(s4.prices) === '{}');
    check('every note says the value counts as unset and names no value', noted.length > 0 && noted.every((l) => /^Partwise spend: .*counts as unset$/.test(l) && !/many|cheap|a lot/.test(l)), J(noted));
  } finally { console.error = orig; }
});

await section('the config file is read as it is at the first spend check, and again after each change', async () => {
  const cfg = path.join(STATE, 'config-made-up', 'partwise.local.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  // each write gets its own file time, so a change is seen whatever the file system's time resolution
  const put = (v, sec) => { fs.writeFileSync(cfg, typeof v === 'string' ? v : J(v)); const t = new Date(Date.UTC(2031, 0, 1, 0, 0, sec)); fs.utimesSync(cfg, t, t); };
  put({ spend: { dailyTokens: 500 } }, 1);
  B._setSpendForTest(undefined, { configFile: cfg });   // a fresh process: nothing read yet
  check('a file edited before the first check is read at that check, not taken from the start-up read', B.spendSettings().dailyTokens === 500, J(B.spendSettings()));
  put({ spend: { dailyTokens: 700, dailyDollars: 3 } }, 2);
  check('an edit is read at the next check', B.spendSettings().dailyTokens === 700 && B.spendSettings().dailyDollars === 3, J(B.spendSettings()));
  const noted = [];
  const orig = console.error;
  console.error = (...a) => { noted.push(a.join(' ')); };
  try {
    put('{ not json', 3);
    const s = B.spendSettings();
    B.spendSettings();
    check('a file that stops parsing keeps the last good settings, noted once', s.dailyTokens === 700 && s.dailyDollars === 3 && noted.filter((l) => /the spend caps stay as they were$/.test(l)).length === 1, J({ s, noted }));
  } finally { console.error = orig; }
  fs.rmSync(cfg, { force: true });
  check('the file removed: both caps off', B.spendSettings().dailyTokens === null && B.spendSettings().dailyDollars === null);
  let refused = '';
  try { B._setSpendForTest(undefined, { configFile: path.join(ROOT, 'config', 'partwise.local.json') }); } catch (e) { refused = e.message; }
  check('a test config file outside the scratch state folder is refused', /inside the scratch state folder/.test(refused), refused);
  B._setSpendForTest(undefined, { configFile: null });
  check('no test config file: a scratch state folder reads none', B.spendSettings().dailyTokens === null && J(B.spendSettings().prices) === '{}');
});

await section('an unreadable ledger: today\'s holds while a cap is set, an earlier day\'s is replaced', async () => {
  setNow(at(2031, 5, 6, 10));
  useSpend({ dailyTokens: 1000 });
  fs.mkdirSync(path.dirname(B.ledgerFile()), { recursive: true });
  fs.writeFileSync(B.ledgerFile(), '{ not json');
  fs.utimesSync(B.ledgerFile(), at(2031, 5, 6, 9), at(2031, 5, 6, 9));   // written today, by the test clock
  const h = B.spendHold();
  check('written today and unreadable: held, the reason names the ledger', h.held === true && /^Spend cap: spend-ledger\.json in the runtime folder could not be read: fix or remove it\./.test(h.reason || '') && h.since === at(2031, 5, 6, 9).toISOString(), J(h));
  const t = { id: 'made-up-task-u', tokensUsed: 0 };
  const quiet = console.error;
  console.error = () => {};
  let left = false;
  try { left = run(t, 10) === false && fs.readFileSync(B.ledgerFile(), 'utf8') === '{ not json'; } finally { console.error = quiet; }
  check('a run leaves that file as it is and does not throw', left);
  useSpend({});
  check('with no cap set, an unreadable ledger holds nothing', B.spendHold().held === false);
  useSpend({ dailyTokens: 1000 });
  fs.utimesSync(B.ledgerFile(), at(2031, 5, 5, 9), at(2031, 5, 5, 9));   // written on the day before
  check('unreadable but written on an earlier local day: a fresh ledger, not held', B.spendHold().held === false);
  run(t, 10);
  check('the next run replaces it with today\'s ledger', ledger()?.day === '2031-05-06' && ledger()?.tokens === 10, J(ledger()));
});

await section('no default figure ships, and no sign-in is read', async () => {
  B._setSpendForTest(undefined);   // back to the config, which a scratch state folder never reads
  const s = B.spendSettings();
  check('no spend settings: both caps off and no price', s.dailyTokens === null && s.dailyDollars === null && J(s.prices) === '{}' && J(s.notes) === '[]', J(s));
  setNow(at(2031, 6, 1, 9));
  run({ id: 'made-up-task-big', model: 'model-made-up-a', tokensUsed: 0 }, 90000000);
  check('caps off: nothing holds, whatever the ledger holds', B.spendHold().held === false && ledger()?.tokens === 90000000);
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'budget.mjs'), 'utf8');
  const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n');
  check('budget.mjs sets no cap and no price in its code', !/\b(?:dailyTokens|dailyDollars)\s*[:=]\s*-?\d/.test(code) && !/['"]?default['"]?\s*:\s*-?\d/.test(code) && !/\bprices\s*[:=]\s*\{\s*['"]/.test(code));
  check('budget.mjs reads no environment variable and names no credential or sign-in file', !/process\.env/.test(src) && !/['"`][^'"`\n]*(?:credential|oauth)/i.test(src));
  const ex = path.join(ROOT, 'config', 'partwise.example.json');
  let exSpend;
  try { exSpend = JSON.parse(fs.readFileSync(ex, 'utf8')).spend; } catch { exSpend = undefined; }
  const exOk = exSpend === undefined || (exSpend && (exSpend.dailyTokens ?? null) === null && (exSpend.dailyDollars ?? null) === null && Object.keys(exSpend.prices || {}).length === 0);
  check('the example config ships no spend figure', exOk, J(exSpend));
});

await section('the test hook refuses outside a scratch state folder', async () => {
  const probe = (envDir, realDir) => {
    const code = `import(${J(libUrl('budget.mjs'))}).then((B) => { try { B._setSpendForTest({ dailyTokens: 1 }); console.log('SET'); } catch (e) { console.log('REFUSED: ' + e.message); } }, (e) => console.log('LOAD: ' + e.message));`;
    const env = { ...process.env, HQ_ENV: envDir };
    if (realDir) env.HQ_REAL_ENV = realDir; else delete env.HQ_REAL_ENV;
    return spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  };
  const own = path.join(STATE, 'install-own');
  fs.mkdirSync(own, { recursive: true });
  const r1 = probe(own, own);
  check('a state folder that is the install\'s own: refused', /^REFUSED: /m.test(r1.stdout || '') && !/^SET$/m.test(r1.stdout || ''), `${r1.status} ${r1.stdout} ${r1.stderr}`);
  const r2 = probe(path.join(STATE, 'another-scratch'), null);
  check('a scratch state folder: allowed', /^SET$/m.test(r2.stdout || ''), `${r2.status} ${r2.stdout} ${r2.stderr}`);
});

// =====================================================================
await section('the dispatcher\'s budget wiring (read from tools/lib/dispatch.mjs, static: it does not load yet)', async () => {
  const file = path.join(ROOT, 'tools', 'lib', 'dispatch.mjs');
  const src = fs.readFileSync(file, 'utf8');
  const rel = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  const missing = rel.filter((r) => !fs.existsSync(path.resolve(path.dirname(file), r)));
  console.log(missing.length ? `dispatcher: checked statically (${missing.length} of its ${rel.length} relative imports are not in this tree)` : 'dispatcher: all its relative imports are in this tree; this suite still checks its wiring statically');
  const line = (src.match(/^import \{([^}]*)\} from '\.\/budget\.mjs';/m) || [])[1] || '';
  const names = line.split(',').map((s) => s.trim()).filter(Boolean);
  check('it imports budgetTokensOf, modelHintOf, modelHintFor, overBudgetStop and overBudgetCrossed from budget.mjs', J(names) === J(['budgetTokensOf', 'modelHintOf', 'modelHintFor', 'overBudgetStop', 'overBudgetCrossed']), line);
  check('... and budget.mjs exports each of them as a function', names.length === 5 && names.every((n) => typeof B[n] === 'function'));
  check('createTask stores budget or budgetTokens through budgetTokensOf, and allowModelHints only when true', /const budgetTokens = budgetTokensOf\(b\);/.test(src) && /task\.allowModelHints = b\.allowModelHints === true;/.test(src));
  check('a task past its budget before its plan: overBudgetStop, then failed without a planner run', /if \(overBudget\(task\)\) \{ overBudgetStop\(task, flag\); Object\.assign\(task, \{ status: 'failed', error: 'task token budget used up before a plan was made' \}\);/.test(src));
  check('a part that becomes ready past the budget: overBudgetStop, then cancelled without a run', /if \(overBudget\(task\)\) \{ overBudgetStop\(task, flag\); Object\.assign\(part, \{ status: 'cancelled', waiting: 'task token budget used up' \}\); save\(\); continue; \}/.test(src));
  const add = (src.match(/\nfunction addUsage\(task, owner, r\) \{[\s\S]*?\r?\n\}/) || [''])[0];
  const iBefore = add.indexOf('const before = task.tokensUsed || 0;'), iRaise = add.indexOf('task.tokensUsed = (task.tokensUsed || 0) + (r.tokens?.work || 0);'), iCross = add.indexOf('overBudgetCrossed(task, before, flag);');
  check('addUsage takes before, raises tokensUsed, then calls overBudgetCrossed(task, before, flag)', iBefore > 0 && iRaise > iBefore && iCross > iRaise, add.slice(0, 200));
  check('only work runs take a part\'s model hint; critic, planner and report runs keep the usual model', /const hint = role === 'work' \? modelHintFor\(task, part\) : null;/.test(src) && /const partModel = \(task, part\) => modelHintFor\(task, part\) \|\| task\.model \|\| null;/.test(src));
});

// ---------- done ----------
const inTmp = path.dirname(STATE) === TMP && path.basename(STATE).startsWith('spend-test-');
if (KEEP) console.log(`\nkept the state folder ${STATE}`);
else if (inTmp) { try { fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`note  could not remove the state folder: ${e.code || e.message}`); } }
console.log(`\nbudget: ${pass} passed, ${fail} failed`);
process.exit(fail);
