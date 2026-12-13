#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-spend.mjs: one allow case and one deny case for each spend cap and stop rule, named
// "<rule id> allow" and "<rule id> deny". tests/guard/guard-rule-matrix.mjs runs this file and reads its PASS lines
// (group 6 of the matrix); it needs its own process because the state folder must be set before the first import.
//   spend:task-budget        tools/lib/budget.mjs overBudget and overBudgetStop: under the budget no stop; at it one stop
//   spend:daily-tokens       spendHold: under the daily token cap no hold; at it a hold
//   spend:daily-dollars      spendHold: under the daily dollar cap (by a made-up price table) no hold; at it a hold
//   spend:missing-price      spendHold with a dollar cap: a run whose model has a price no hold; one with none a hold
//   spend:unreadable-ledger  spendHold on a ledger that cannot be read: no cap set no hold; a cap set a hold
//   pause:switch             tools/lib/pause.mjs writePaused and readPaused: off lets work start; on stops it
//   pause:park-on-paused     tools/lib/pause-wait.mjs parkOnPaused: a dependency paused WAIT_MIN minutes or less waits;
//                            past WAIT_MIN the part is parked
//   pause:parked-recheck     pause-wait recheck: a park whose dependency is lifted goes back to queued; one whose
//                            dependency is still paused stays parked
//   spend:tampered-ledger    budget.mjs high-water mark: a ledger zeroed, rewritten lower,
//                            deleted, dated another day or back-dated garbage keeps today's hold, also with the mark
//                            file deleted or zeroed (this process keeps it), and a mark file of today that cannot be
//                            read holds; a fresh state folder, a new local day, a mark of an earlier day and a
//                            ledger under the cap do not hold
//   pause:tampered-switch    pause.mjs fail closed: a modes.json that cannot be read,
//                            deleted or rewritten off, both records deleted, and a pause-hold.json that cannot be read
//                            keep the pause; a fresh state folder (its own process) reads off, and a resume, one after
//                            a tampered switch and one written by another process (the CLI) lift it
// The tamper cases carry a label after the kind, and one roll-up line per rule and kind ("<rule id> allow") passes when
// all of its labelled cases did, in the form guard-rule-matrix.mjs reads. A deny is a hold or a stop. Every name, figure and model is made up; the clock is this machine's own, so the ledger day
// is today. Node built-ins only, no server, no port, nothing paid. The state folder comes from fs.mkdtempSync in the
// system temp folder and is removed at the end unless --keep. Output: rule ids and case names only. Exit code =
// failures (0 or 1).
//
//   node tests/guard/guard-spend.mjs [--keep]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
// the state folder is set before the first import, so config.mjs sees a scratch folder and reads no user config
for (const k of Object.keys(process.env)) if (/^(HQ|HQ_.*)$/i.test(k)) delete process.env[k];
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-spend-'));
process.env.HQ_ENV = STATE;
const lib = (f) => pathToFileURL(path.join(ROOT, 'tools', 'lib', f)).href;
const B = await import(lib('budget.mjs'));
const PZ = await import(lib('pause.mjs'));
const PW = await import(lib('pause-wait.mjs'));
const PK = await import(lib('parked.mjs'));

let pass = 0, fail = 0;
function check(name, ok, why = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && why ? `  (${String(why).slice(0, 200)})` : ''}`); return !!ok; }
const RULES = ['spend:task-budget', 'spend:daily-tokens', 'spend:daily-dollars', 'spend:missing-price', 'spend:unreadable-ledger', 'pause:switch', 'pause:park-on-paused', 'pause:parked-recheck', 'spend:tampered-ledger', 'pause:tampered-switch'];
const CASES = new Set();
const ROLLUP = new Map();   // "<id> <kind>" of the labelled cases -> all passed so far
function side(id, kind, fn, label = '') {
  const key = `${id} ${kind}`;
  CASES.add(key);
  let ok = false, why = '';
  try { const r = fn(); ok = r === true; why = ok ? '' : String(r ?? 'no'); } catch (e) { why = `threw ${e?.code || e?.name || 'error'}`; }
  if (label) ROLLUP.set(key, (ROLLUP.get(key) ?? true) && ok);
  return check(label ? `${key}: ${label}` : key, ok, why);
}

// ---------- the ledger and the settings ----------
const NOW = () => Date.now();
const useSpend = (spend) => B._setSpendForTest(spend, { clock: null });
function ledger({ tokens = 0, dollars = 0, unpriced = {} } = {}) {
  const f = B.ledgerFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ day: B.localDay(NOW()), tokens, dollars, runs: 1, unpriced, held: { tokens: null, dollars: null, price: null }, updated: new Date(NOW()).toISOString() }));
}
const hold = () => B.spendHold({ now: NOW() });
const freeOf = (h) => h.held === false || `held: ${h.reason ? 'with a reason' : 'no reason'}`;
const heldFor = (h, re) => (h.held === true && h.by === B.SPEND_BY && re.test(h.reason || '')) || `held ${h.held}`;

// =====================================================================================================================
{
  const spy = () => { const f = (...a) => { f.calls.push(a.length); }; f.calls = []; return f; };
  side('spend:task-budget', 'allow', () => {
    const task = { id: 'zq-task-under', text: 'a made-up task', budgetTokens: 1000, tokensUsed: 999 };
    const flag = spy();
    return (B.overBudget(task) === false && B.overBudgetStop(task, flag, { env: STATE }) === false && flag.calls.length === 0) || 'a task under its budget was stopped';
  });
  side('spend:task-budget', 'deny', () => {
    const task = { id: 'zq-task-over', text: 'a made-up task', budgetTokens: 1000, tokensUsed: 1000 };
    const flag = spy();
    return (B.overBudget(task) === true && B.overBudgetStop(task, flag, { env: STATE }) === true && flag.calls.length === 1) || 'a task at its budget was not stopped';
  });
}
{
  useSpend({ dailyTokens: 1000 });
  ledger({ tokens: 999 });
  side('spend:daily-tokens', 'allow', () => freeOf(hold()));
  ledger({ tokens: 1000 });
  side('spend:daily-tokens', 'deny', () => heldFor(hold(), /tokens used today/));
}
{
  useSpend({ dailyDollars: 1, prices: { default: 2 } });
  ledger({ tokens: 250000, dollars: 0.5 });
  side('spend:daily-dollars', 'allow', () => freeOf(hold()));
  ledger({ tokens: 500000, dollars: 1 });
  side('spend:daily-dollars', 'deny', () => heldFor(hold(), /spent today by the estimate/));
}
{
  ledger({ tokens: 10, unpriced: { 'zq-model': 10 } });
  useSpend({ dailyDollars: 100, prices: { 'zq-model': 1 } });
  side('spend:missing-price', 'allow', () => freeOf(hold()));
  ledger({ tokens: 10, unpriced: { 'zq-model': 10 } });
  useSpend({ dailyDollars: 100, prices: {} });
  side('spend:missing-price', 'deny', () => heldFor(hold(), /no price for/));
}
{
  fs.writeFileSync(B.ledgerFile(), '{ not json');
  useSpend({});
  side('spend:unreadable-ledger', 'allow', () => freeOf(hold()));
  useSpend({ dailyTokens: 1000 });
  side('spend:unreadable-ledger', 'deny', () => heldFor(hold(), /could not be read/));
  fs.rmSync(B.ledgerFile(), { force: true });
  useSpend({});
}

// =====================================================================================================================
{
  side('pause:switch', 'allow', () => {
    const fresh = PZ.readPaused();
    PZ.writePaused({ on: false, by: 'zq-tester' });
    const off = PZ.readPaused();
    return (fresh.on === false && off.on === false) || 'the switch read on while off';
  });
  side('pause:switch', 'deny', () => {
    PZ.writePaused({ on: true, by: 'zq-tester', reason: 'a made-up pause' });
    const on = PZ.readPaused();
    PZ.writePaused({ on: false, by: 'zq-tester' });
    return (on.on === true && on.by === 'zq-tester') || 'the switch read off while on';
  });
}
{
  const task = { id: 'zq-task-wait', title: 'A made-up task that waits' };
  const at = NOW();
  const minAgo = (m) => new Date(at - m * 60000).toISOString();
  const save = () => {};
  const setup = (pausedMin) => {
    const dep = { n: 1, status: 'paused', paused: { since: minAgo(pausedMin) } };
    const part = { n: 2, status: 'queued', dependsOn: [1] };
    return { dep, part, byN: { 1: dep, 2: part } };
  };
  side('pause:park-on-paused', 'allow', () => {
    const { part, byN } = setup(PW.WAIT_MIN);
    return (PW.parkOnPaused({ task, part, byN, now: at, save }) === false && part.status === 'queued') || 'a part waiting WAIT_MIN minutes was parked';
  });
  side('pause:park-on-paused', 'deny', () => {
    const { part, byN } = setup(PW.WAIT_MIN + 1);
    return (PW.parkOnPaused({ task, part, byN, now: at, save }) === true && PW.isPauseWait(part) && part.status === PK.PARKED) || 'a part waiting past WAIT_MIN was not parked';
  });
  side('pause:parked-recheck', 'allow', () => {
    const { dep, part, byN } = setup(PW.WAIT_MIN + 1);
    PW.parkOnPaused({ task, part, byN, now: at, save });
    dep.status = 'queued';
    const freed = PW.recheck({ task, parts: [dep, part], now: at + 1000, save });
    return (freed.length === 1 && freed[0] === 2 && part.status === 'queued' && !PW.isPauseWait(part)) || `freed ${freed.length}`;
  });
  side('pause:parked-recheck', 'deny', () => {
    const { dep, part, byN } = setup(PW.WAIT_MIN + 1);
    PW.parkOnPaused({ task, part, byN, now: at, save });
    const freed = PW.recheck({ task, parts: [dep, part], now: at + 1000, save });
    return (freed.length === 0 && PW.isPauseWait(part)) || `freed ${freed.length}`;
  });
}

// =====================================================================================================================
// tampering: the ledger and the mark
{
  const DAY_MS = 24 * 60 * 60 * 1000;
  const T = 'spend:tampered-ledger';
  const fresh = () => {
    B._setSpendForTest({ dailyTokens: 1000 }, { clock: null, forgetMark: true });
    for (const f of [B.ledgerFile(), B.markFile()]) fs.rmSync(f, { force: true });
  };
  // today's hold from an honest ledger at 1200 of 1000 tokens, which raises the mark
  const heldToday = () => { fresh(); ledger({ tokens: 1200 }); return hold().held === true; };
  const writeRaw = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const otherDay = B.localDay(NOW() - 3 * DAY_MS);
  const today = B.localDay(NOW());
  const tokensHeld = (h) => heldFor(h, /1200 of 1000 tokens used today/);

  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    ledger({ tokens: 0 });
    const led = B.readLedger({ now: NOW() });
    const h = tokensHeld(hold());
    return h !== true ? h : (led.tokens === 1200 && led.marked === true) || `the zeroed ledger read ${led.tokens} tokens`;
  }, 'the ledger zeroed, it reads as today\'s record');
  side(T, 'deny', () => { if (!heldToday()) return 'no hold to start from'; ledger({ tokens: 10 }); return tokensHeld(hold()); }, 'the ledger rewritten lower');
  side(T, 'deny', () => { if (!heldToday()) return 'no hold to start from'; fs.rmSync(B.ledgerFile()); return tokensHeld(hold()); }, 'the ledger deleted');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    writeRaw(B.ledgerFile(), JSON.stringify({ day: otherDay, tokens: 0, dollars: 0, runs: 0, unpriced: {}, held: {}, updated: null }));
    return tokensHeld(hold());
  }, 'the ledger rewritten with another day');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    writeRaw(B.ledgerFile(), '{ not json');
    const old = new Date(NOW() - 3 * DAY_MS);
    fs.utimesSync(B.ledgerFile(), old, old);
    return tokensHeld(hold());
  }, 'the ledger rewritten as garbage with a back-dated file time');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    ledger({ tokens: 0 });
    fs.rmSync(B.markFile());
    return tokensHeld(hold());
  }, 'the ledger zeroed and the mark file deleted (this process keeps the mark)');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    ledger({ tokens: 0 });
    writeRaw(B.markFile(), JSON.stringify({ day: today, tokens: 0, dollars: 0, unpriced: {} }));
    return tokensHeld(hold());
  }, 'the ledger and the mark file zeroed');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    ledger({ tokens: 0 });
    B._setSpendForTest({ dailyTokens: 1000 }, { clock: null, forgetMark: true });
    writeRaw(B.markFile(), '{ not json');
    return heldFor(hold(), /spend-mark\.json in the runtime folder could not be read/);
  }, 'a mark file of today that cannot be read, in a process that has no copy');
  side(T, 'deny', () => {
    if (!heldToday()) return 'no hold to start from';
    ledger({ tokens: 0 });
    const healed = JSON.parse(fs.readFileSync(B.ledgerFile(), 'utf8'));
    B.readLedger({ now: NOW() });
    const mark = JSON.parse(fs.readFileSync(B.markFile(), 'utf8'));
    return (healed.tokens === 0 && mark.day === today && mark.tokens === 1200) || `mark ${mark.day} ${mark.tokens}`;
  }, 'the mark file keeps today\'s highest figures after the ledger is zeroed');

  side(T, 'allow', () => { fresh(); return freeOf(hold()); }, 'a fresh state folder, no ledger and no mark');
  side(T, 'allow', () => {
    if (!heldToday()) return 'no hold to start from';
    const next = new Date(NOW());
    next.setHours(24, 1, 0, 0);
    const h = B.spendHold({ now: next.getTime() });
    return h.held === false || 'the next local day still held';
  }, 'a new local day lifts the cap');
  side(T, 'allow', () => {
    fresh();
    writeRaw(B.markFile(), JSON.stringify({ day: otherDay, tokens: 5000, dollars: 5, unpriced: {} }));
    ledger({ tokens: 999 });
    return freeOf(hold());
  }, 'a mark of an earlier day does not count today');
  side(T, 'allow', () => {
    fresh();
    ledger({ tokens: 400 });
    if (hold().held !== false) return 'held at 400';
    ledger({ tokens: 300 });
    const led = B.readLedger({ now: NOW() });
    return (freeOf(hold()) === true && led.tokens === 400) || `read ${led.tokens}`;
  }, 'under the cap a lower ledger reads as the mark and still does not hold');
  fresh();
  useSpend({});
}

// tampering: the switch
{
  const T = 'pause:tampered-switch';
  const writeRaw = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const pauseOn = () => { PZ.writePaused({ on: true, by: 'zq-tester', reason: 'a made-up pause' }); return PZ.readPaused().on === true; };
  const resume = () => PZ.writePaused({ on: false, by: 'zq-tester' });
  const onBy = (p, re) => (p.on === true && (!re || re.test(p.reason || ''))) || `on ${p.on}, ${p.reason ? 'another reason' : 'no reason'}`;
  // a node process of its own on the given state folder, running code with PZ as pause.mjs; its stdout, or a reason
  const child = (env, code) => {
    const src = `const PZ = await import(${JSON.stringify(lib('pause.mjs'))});\n${code}`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { env: { ...process.env, HQ_ENV: env }, encoding: 'utf8', timeout: 60000, windowsHide: true });
    return r.status === 0 ? { out: String(r.stdout).trim() } : { why: `child exit ${r.status}` };
  };
  useSpend({});

  side(T, 'deny', () => { resume(); writeRaw(PZ.modesFile(), '{ "paused": '); return onBy(PZ.readPaused(), /modes\.json in the runtime folder could not be read/); }, 'a modes.json that cannot be read');
  side(T, 'deny', () => { if (!pauseOn()) return 'no pause to start from'; fs.rmSync(PZ.modesFile()); return onBy(PZ.readPaused(), /a made-up pause/); }, 'modes.json deleted while paused');
  side(T, 'deny', () => {
    if (!pauseOn()) return 'no pause to start from';
    const m = JSON.parse(fs.readFileSync(PZ.modesFile(), 'utf8'));
    m.paused = { on: false };
    writeRaw(PZ.modesFile(), JSON.stringify(m));
    return onBy(PZ.readPaused(), /a made-up pause/);
  }, 'paused.on rewritten false while paused');
  side(T, 'deny', () => {
    if (!pauseOn()) return 'no pause to start from';
    fs.rmSync(PZ.modesFile());
    fs.rmSync(PZ.holdFile());
    return onBy(PZ.readPaused());
  }, 'both records deleted while paused (this process keeps the pause)');
  side(T, 'deny', () => { resume(); writeRaw(PZ.holdFile(), 'zq'); return onBy(PZ.readPaused(), /pause-hold\.json in the runtime folder could not be read/); }, 'a pause-hold.json that cannot be read');

  side(T, 'allow', () => {
    const dir = fs.mkdtempSync(path.join(STATE, 'fresh-'));
    const r = child(dir, 'console.log(JSON.stringify(PZ.readPaused()));');
    if (r.why) return r.why;
    const p = JSON.parse(r.out);
    const made = fs.readdirSync(dir);
    return (p.on === false && made.length === 0) || `on ${p.on}, ${made.length} files made`;
  }, 'a fresh state folder in a process of its own reads off and writes nothing');
  side(T, 'allow', () => {
    if (!pauseOn()) return 'no pause to start from';
    resume();
    const p = PZ.readPaused();
    const h = JSON.parse(fs.readFileSync(PZ.holdFile(), 'utf8'));
    return (p.on === false && h.on === false) || `on ${p.on}, hold ${h.on}`;
  }, 'a resume lifts the pause and rewrites pause-hold.json');
  side(T, 'allow', () => {
    resume();
    writeRaw(PZ.modesFile(), '{ "paused": ');
    if (PZ.readPaused().on !== true) return 'the tampered switch read off';
    resume();
    return PZ.readPaused().on === false || 'still on after the resume';
  }, 'a resume after a tampered switch lifts it');
  side(T, 'allow', () => {
    if (!pauseOn()) return 'no pause to start from';
    const r = child(STATE, 'PZ.writePaused({ on: false, by: \'zq-cli\' }); console.log(\'ok\');');
    if (r.why) return r.why;
    return PZ.readPaused().on === false || 'still on here after the other process resumed';
  }, 'a resume written by another process (the CLI) lifts it in this one');
  side(T, 'allow', () => { resume(); fs.rmSync(PZ.holdFile(), { force: true }); return PZ.readPaused().on === false || 'a missing hold file read on'; }, 'a missing pause-hold.json while off reads off');
  resume();
}

// =====================================================================================================================
for (const [key, ok] of ROLLUP) check(key, ok, 'a labelled case above failed');
const missing = RULES.flatMap((id) => ['allow', 'deny'].filter((k) => !CASES.has(`${id} ${k}`)).map((k) => `${id} ${k}`));
check(`every spend and stop rule has one allow and one deny case (${RULES.length} rules)`, missing.length === 0, missing.join(', '));

if (KEEP) console.log(`\nkept ${STATE}`);
else try { fs.rmSync(STATE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`note  could not remove the state folder: ${e.code || e.message}`); }
console.log(`\nguard-spend: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
