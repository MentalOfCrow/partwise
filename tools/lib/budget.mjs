// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Spend limits: the per-task token budget, the daily token and dollar caps, and per-part model hints.
//
// Per-task budget
// - POST /api/tasks takes `budget` (max tokens) or the older `budgetTokens`; both land in task.budgetTokens
//   (budgetTokensOf). `allowModelHints: true` lets parts use their modelHint (modelHintFor).
// - A task past its budget starts no new parts (dispatch.mjs holds them back; running parts finish). The first time a
//   part or a plan is held back for that reason, or a finished run's tokens push the task over (overBudgetCrossed:
//   even the last part, with nothing left to hold back), it raises one flag per task through the flag writer its
//   caller passes, appends one task-over-budget line to runtime/events.jsonl in the shared event shape (runtime-bounds
//   appendEvent: rotation, a unique time from opts.now; a line it could not write is logged, and the flag and the
//   thread line still go out) and adds one budget-stop line to the task thread, on the caller's task object and in
//   tasks/<id>/task.json (for a caller that saves only the part). tasks/<id>/over-budget.json marks the task as
//   flagged (created once, exclusively).
//
// Daily caps (both off until the user sets them)
// - One key of the user's config, config/partwise.local.json:
//     "spend": { "dailyTokens": <tokens>, "dailyDollars": <dollars>,
//                "prices": { "<model id>": <dollars per million tokens>, "default": <dollars per million tokens> } }
//   dailyTokens caps the tokens all runs of one local day use together. dailyDollars caps what those runs cost by the
//   estimate: each run's tokens at the price of its task's model, else at the "default" entry. No price, cap or other
//   figure ships with the code: the price table is the user's to fill in. A value that is not a number of 0 or more
//   counts as unset, and the log notes it once. The file is read at the first check and again whenever it changes,
//   so an edit needs no restart (a file that stops parsing keeps the last good settings). A scratch state folder never
//   reads it: _setSpendForTest sets its settings (or a test config file inside that folder) in the process instead.
// - The ledger: runtime/spend-ledger.json, one local day of this machine's clock, written atomically:
//     { day, tokens, dollars, runs, unpriced: { "<model>": tokens }, held: { tokens, dollars, price }, updated }
//   overBudgetCrossed adds every run's token delta and its dollar estimate before its per-task check, and never
//   throws. A run whose model has no price (and no default entry) adds its tokens to unpriced instead; once the user
//   adds the price, the estimate counts them at it.
// - The high-water mark: runtime/spend-mark.json and this process's memory keep, for the
//   newest local day seen, the highest tokens, dollars and unpriced tokens per model any ledger of that day showed:
//     { day, tokens, dollars, unpriced }
//   readLedger raises it from every readable ledger of today and counts a ledger below it as the record: one that is
//   zeroed, rewritten lower, deleted, dated another day or back-dated garbage reads as today's highest figures, and
//   the next write puts them back. A new local day starts fresh (the mark is of an earlier day). A mark file
//   that cannot be read and was written today holds the caps like an unreadable ledger, unless this process's memory
//   has today's figures. A run that rewrote the ledger and the mark and restarted the server would lift it: the guard's
//   path fence keeps every file in runtime/ out of a run's reach.
// - spendHold({ now }) -> { held, by: 'spend-cap', reason, since }. Held when today's ledger is at or over a set cap,
//   when a dollar cap is set and a run's model has no price (fail closed: the reason names the price to add), or when
//   a cap is set and today's ledger cannot be read. It lifts by itself on the next local day, or once every cause
//   that holds clears (a higher cap, the missing price added, the ledger fixed); its reason and events name each one.
//   The first time each cap holds in a day it writes one spend-cap event. pause.mjs
//   readPaused reports the hold, so nothing new starts and the runs in flight stop and re-queue with their sessions.
// - Which sign-in a run uses is never checked, and no credential or sign-in variable is read: the dollar cap applies
//   whenever the user sets it.
import fs from 'node:fs';
import path from 'node:path';
import { ENV, IS_SCRATCH, CONFIG_FILE, USER_CONFIG, loadConfig } from './config.mjs';
import { appendEvent } from './runtime-bounds.mjs';

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const MODEL_RE = /^[a-z0-9.-]{2,40}$/i;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Max tokens from a task body: the first positive integer of budget, budgetTokens; else null.
export function budgetTokensOf(body) {
  for (const v of [body?.budget, body?.budgetTokens]) {
    const n = Number.parseInt(v, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

// A model name a part may hint at ("haiku", "claude-sonnet-5-5"); anything else is dropped.
export const modelHintOf = (v) => (typeof v === 'string' && MODEL_RE.test(v.trim()) ? v.trim() : null);

// The model a part's hint asks for, only when the user allowed hints on its task.
export function modelHintFor(task, part) {
  if (task?.allowModelHints !== true || !part) return null;
  return modelHintOf(part.modelHint);
}

export const overBudget = (task) => !!task?.budgetTokens && (task.tokensUsed || 0) >= task.budgetTokens;

// The same atomic write dispatch uses for task.json: a temp file, then a rename (retried briefly on Windows).
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function writeJson(p, obj) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
const hasStop = (t) => Array.isArray(t?.messages) && t.messages.some((m) => m?.kind === 'budget-stop');

// The budget-stop line in the task thread: on the caller's object (a caller that saves the task keeps it)
// and in tasks/<id>/task.json read fresh (a caller that saves only a part). One per task in each.
function threadLine(task, msg, env) {
  if (!hasStop(task)) (task.messages = Array.isArray(task.messages) ? task.messages : []).push(msg);
  const file = path.join(env, 'tasks', task.id, 'task.json');
  let disk;
  try { disk = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }   // no task file: nothing to save
  if (hasStop(disk)) return;
  (disk.messages = Array.isArray(disk.messages) ? disk.messages : []).push(msg);
  disk.updated = msg.time;
  writeJson(file, disk);
}

// The run that pushes a task over its budget: tokensUsed went from under it (before) to at or over it (dispatch.mjs
// addUsage, after every work, critic, planner and summary run). First the run's token delta goes into today's spend
// ledger (recordSpend), then the same once-per-task flag, event and thread line as overBudgetStop (the
// over-budget.json marker), so a task whose last part goes over is flagged too. Never throws.
export function overBudgetCrossed(task, before, flag, opts) {
  try { recordSpend(task, before, opts); } catch (e) { noteOnce(`the spend ledger was not updated (${oneLine(e.message).slice(0, 160)})`); }
  try {
    if (!task?.budgetTokens || !(Number(before) < task.budgetTokens) || !overBudget(task)) return false;
    return overBudgetStop(task, flag, opts);
  } catch (e) {
    console.error(`Partwise budget: task ${task?.id}: ${e.message}`);
    return false;
  }
}

// Called where work is held back because the task is past its budget. Raises the flag and the
// event once per task; returns true when it raised them now. Never throws.
export function overBudgetStop(task, flag, { env = ENV, now = new Date() } = {}) {
  try {
    if (!task?.id || !overBudget(task)) return false;
    const marker = path.join(env, 'tasks', task.id, 'over-budget.json');
    const used = task.tokensUsed || 0, budget = task.budgetTokens;
    try {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      const fd = fs.openSync(marker, 'wx');
      fs.writeSync(fd, JSON.stringify({ time: now.toISOString(), tokensUsed: used, budgetTokens: budget }));
      fs.closeSync(fd);
    } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    const text = `Task ${task.id} passed its token budget: used ${used} of ${budget} tokens. No new parts start; running parts finish.`;
    const from = task.planner?.seat || task.seat || 'main';   // the flag writer's first argument: who raises it
    if (typeof flag === 'function') flag(from, 'medium', `Task ${task.id} passed its token budget (${used} of ${budget} tokens)`, `${oneLine(task.text).slice(0, 120)} | No new parts of this task start; running parts finish. Run the rest again with a larger budget if it is still needed.`);
    const ev = path.join(env, 'runtime', 'events.jsonl');
    if (!appendEvent(ev, { type: 'task-over-budget', level: 'warn', seat: null, task: task.id, part: null, text }, { now: now.getTime() })) console.error(`Partwise budget: task ${task.id}: task-over-budget event not saved in ${ev}`);
    try { threadLine(task, { from: 'hq', kind: 'budget-stop', text: `Stopped for its token budget: used ${used} of ${budget} tokens. No new parts start; running parts finish.`, time: now.toISOString() }, env); }
    catch (e) { console.error(`Partwise budget: task ${task.id}: thread line not saved: ${e.message}`); }
    return true;
  } catch (e) {
    console.error(`Partwise budget: task ${task?.id}: ${e.message}`);
    return false;
  }
}

// ---------- daily caps: settings ----------
export const SPEND_BY = 'spend-cap';
export const LEDGER_NAME = 'spend-ledger.json';
const NO_MODEL = '(none)';   // the ledger key for runs whose task names no model: only the "default" price covers them
const NOTED = new Set();
function noteOnce(why) {
  if (NOTED.has(why)) return;
  NOTED.add(why);
  console.error(`Partwise spend: ${why}`);
}
const capNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// The spend key as the user wrote it -> { dailyTokens, dailyDollars, prices, notes }. Both caps null (off) and no
// price unless the user set them; a bad value counts as unset and is noted once.
export function parseSpend(raw) {
  const out = { dailyTokens: null, dailyDollars: null, prices: {}, notes: [] };
  if (raw === undefined || raw === null) return out;
  if (!isObj(raw)) out.notes.push('spend is not an object; it counts as unset');
  else {
    for (const k of ['dailyTokens', 'dailyDollars']) {
      if (raw[k] === undefined || raw[k] === null) continue;
      if (capNumber(raw[k])) out[k] = raw[k];
      else out.notes.push(`spend.${k} is not a number of 0 or more; it counts as unset`);
    }
    if (raw.prices !== undefined && raw.prices !== null) {
      if (!isObj(raw.prices)) out.notes.push('spend.prices is not an object; it counts as unset');
      else for (const [key, v] of Object.entries(raw.prices)) {
        const id = key.trim();
        if (id !== 'default' && !MODEL_RE.test(id)) { out.notes.push('spend.prices has a key that is no model id; that entry counts as unset'); continue; }
        if (capNumber(v)) out.prices[id] = v;
        else out.notes.push(`spend.prices["${id}"] is not a number of 0 or more; it counts as unset`);
      }
    }
  }
  for (const n of out.notes) noteOnce(n);
  return out;
}

// The user's spend key, read from the config file at the first check (config.mjs read the file at start, which may
// be before an edit) and again whenever the file's time changes. A file that stops parsing keeps the last good
// settings. A scratch state folder never reads the user's file, only a test config file set by _setSpendForTest.
let USER = null;          // { file, mtime, spend }
let TEST_CONFIG = null;   // tests only: a config file inside the scratch state folder
function userSpend() {
  const file = IS_SCRATCH ? TEST_CONFIG : CONFIG_FILE;
  if (!file) return undefined;
  let mtime = null;
  try { mtime = fs.statSync(file).mtimeMs; } catch {}
  if (USER?.file === file && USER.mtime === mtime) return USER.spend;
  const last = USER?.file === file ? USER.spend : IS_SCRATCH ? undefined : USER_CONFIG.spend;
  let bad = null;
  const cfg = loadConfig({ file, note: (why) => { bad = why; } });
  if (bad && mtime !== null) noteOnce(`${bad}; the spend caps stay as they were`);
  USER = { file, mtime, spend: bad && mtime !== null ? last : cfg.spend };
  return USER.spend;
}

// Tests only: the spend settings (the object a user would write under "spend"; undefined goes back to the config),
// a clock (a function that returns epoch ms; null goes back to this machine's clock), a config file inside the
// scratch state folder to read as the user's (null: none) and forgetMark: true to drop this process's memory of the
// high-water mark (the file stays), set in this process. Refuses outside a scratch state folder.
let TEST_SPEND;
let CLOCK = null;
export function _setSpendForTest(spend, { clock, configFile, forgetMark } = {}) {
  if (!IS_SCRATCH) throw new Error('the spend test hook runs only on a scratch state folder (HQ_ENV)');
  if (forgetMark === true) MARKS.clear();
  if (configFile !== undefined) {
    const f = configFile ? path.resolve(configFile) : null;
    const rel = f ? path.relative(ENV, f) : '';
    if (f && (!rel || rel.startsWith('..') || path.isAbsolute(rel))) throw new Error('the test config file must be inside the scratch state folder');
    TEST_CONFIG = f;
    USER = null;
  }
  TEST_SPEND = spend === undefined ? undefined : structuredClone(spend);
  if (clock !== undefined) CLOCK = typeof clock === 'function' ? clock : null;
}
export function spendSettings() { return parseSpend(TEST_SPEND !== undefined ? TEST_SPEND : userSpend()); }

// ---------- daily caps: the ledger ----------
const pad = (n) => String(n).padStart(2, '0');
// YYYY-MM-DD of the local day that holds ms, on this machine's clock
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const msOf = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v ?? ''));
const nowMs = (now) => { const t = msOf(now); return Number.isFinite(t) ? t : CLOCK ? CLOCK() : Date.now(); };
export const ledgerFile = (env = ENV) => path.join(env, 'runtime', LEDGER_NAME);
const freshLedger = (day) => ({ day, tokens: 0, dollars: 0, runs: 0, unpriced: {}, held: { tokens: null, dollars: null, price: null }, updated: null });
const countsOf = (o) => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([, v]) => capNumber(v)));

// ---------- daily caps: the high-water mark ----------
export const MARK_NAME = 'spend-mark.json';
export const markFile = (env = ENV) => path.join(env, 'runtime', MARK_NAME);
const MARKS = new Map();   // resolved state folder -> { day, tokens, dollars, unpriced }: the highest this process saw
const maxCounts = (a = {}, b = {}) => { const out = { ...a }; for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] || 0, v); return out; };
const covers = (a = {}, b = {}) => Object.entries(b).every(([k, v]) => (a[k] || 0) >= v);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// the mark file: null (none), { day, tokens, dollars, unpriced } or { bad: true, at } (unreadable; at: its time in ms)
function readMarkFile(env) {
  const file = markFile(env);
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e?.code === 'ENOENT') return null; j = null; }
  if (isObj(j) && typeof j.day === 'string' && DAY_RE.test(j.day) && capNumber(j.tokens) && capNumber(j.dollars)) return { day: j.day, tokens: j.tokens, dollars: j.dollars, unpriced: countsOf(j.unpriced) };
  let at = null;
  try { at = fs.statSync(file).mtimeMs; } catch {}
  return { bad: true, at };
}
// today's record from memory and the file together (the highest of each figure); { bad, since } for a mark file of
// today that cannot be read while memory has nothing of today; null when neither knows today
function markFor(env, day, file) {
  const mem = MARKS.get(path.resolve(env));
  const list = [mem, file].filter((m) => m && !m.bad && m.day === day);
  if (!list.length) return file?.bad && Number.isFinite(file.at) && localDay(file.at) === day ? { bad: true, since: new Date(file.at).toISOString() } : null;
  return list.reduce((a, m) => ({ day, tokens: Math.max(a.tokens, m.tokens), dollars: Math.max(a.dollars, m.dollars), unpriced: maxCounts(a.unpriced, m.unpriced) }), { day, tokens: 0, dollars: 0, unpriced: {} });
}
// raise the mark to a readable ledger of today: memory always, the file when it does not hold these figures already
// (a file of a later day, from a clock set back, is left alone). Never throws.
function raiseMark(env, led, file) {
  if (!(led.tokens > 0 || led.dollars > 0 || Object.keys(led.unpriced).length)) return;
  const key = path.resolve(env), mem = MARKS.get(key);
  const base = mem && mem.day === led.day ? mem : { tokens: 0, dollars: 0, unpriced: {} };
  const next = { day: led.day, tokens: Math.max(led.tokens, base.tokens), dollars: Math.max(led.dollars, base.dollars), unpriced: maxCounts(led.unpriced, base.unpriced) };
  if (!mem || mem.day <= next.day) MARKS.set(key, next);
  if (file && !file.bad && (file.day > next.day || (file.day === next.day && file.tokens >= next.tokens && file.dollars >= next.dollars && covers(file.unpriced, next.unpriced)))) return;
  try {
    fs.mkdirSync(path.dirname(markFile(env)), { recursive: true });
    writeJson(markFile(env), next);
  } catch (e) { noteOnce(`${MARK_NAME} was not updated (${oneLine(e.message).slice(0, 160)}); this process keeps the figures`); }
}

// Today's ledger: a fresh one when there is none or the file holds another day. A file that cannot be read was
// written today (by its time) or on an earlier day: today's is unreadable (the caps hold), an earlier one is replaced.
// Then the high-water mark: a ledger below today's record reads as the record (marked: true), and a readable one
// raises it; a mark file of today that cannot be read makes the ledger read as unreadable (markBad: true).
export function readLedger({ env = ENV, now } = {}) {
  const t = nowMs(now), day = localDay(t);
  const led = readLedgerFile(env, day);
  const file = readMarkFile(env);
  const mark = markFor(env, day, file);
  if (mark?.bad) return led.unreadable ? led : { ...led, unreadable: true, markBad: true, since: mark.since };
  if (led.unreadable) return led;
  if (!mark) { raiseMark(env, led, file); return led; }
  const out = { ...led, tokens: Math.max(led.tokens, mark.tokens), dollars: Math.max(led.dollars, mark.dollars), unpriced: maxCounts(led.unpriced, mark.unpriced) };
  if (out.tokens !== led.tokens || out.dollars !== led.dollars || !covers(led.unpriced, mark.unpriced)) out.marked = true;
  raiseMark(env, out, file);
  return out;
}
function readLedgerFile(env, day) {
  const file = ledgerFile(env);
  let j = null;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return freshLedger(day); }
  if (isObj(j) && typeof j.day === 'string' && j.day !== day) return freshLedger(day);
  if (isObj(j) && j.day === day && capNumber(j.tokens) && capNumber(j.dollars)) {
    const held = isObj(j.held) ? j.held : {};
    const at = (k) => (typeof held[k] === 'string' && Number.isFinite(Date.parse(held[k])) ? held[k] : null);
    return { day, tokens: j.tokens, dollars: j.dollars, runs: capNumber(j.runs) ? j.runs : 0, unpriced: countsOf(j.unpriced), held: { tokens: at('tokens'), dollars: at('dollars'), price: at('price') }, updated: typeof j.updated === 'string' ? j.updated : null };
  }
  let mtime = null;
  try { mtime = fs.statSync(file).mtimeMs; } catch {}
  if (mtime !== null && localDay(mtime) !== day) return freshLedger(day);
  return { ...freshLedger(day), unreadable: true, since: mtime !== null ? new Date(mtime).toISOString() : null };
}
function writeLedger(env, led) {
  const file = ledgerFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { day, tokens, dollars, runs, unpriced, held, updated } = led;
  writeJson(file, { day, tokens, dollars, runs, unpriced, held, updated });
}

// The price of a model in dollars per million tokens: its own entry, else the default entry; null when neither.
export function priceFor(model, prices = {}) {
  if (typeof model === 'string' && model && model !== NO_MODEL && model !== 'default') {
    if (Object.hasOwn(prices, model)) return prices[model];
    const k = Object.keys(prices).find((x) => x !== 'default' && x.toLowerCase() === model.toLowerCase());
    if (k !== undefined) return prices[k];
  }
  return Object.hasOwn(prices, 'default') ? prices.default : null;
}
const modelKey = (m) => (typeof m === 'string' && MODEL_RE.test(m.trim()) ? m.trim() : NO_MODEL);
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// One run's token delta (tokensUsed now minus before) into today's ledger, priced for the task's model. Throws on a
// write error (overBudgetCrossed catches it). A ledger of today that cannot be read is left as it is.
function recordSpend(task, before, opts = {}) {
  const delta = (Number(task?.tokensUsed) || 0) - (Number(before) || 0);
  if (!task || !Number.isFinite(delta) || delta <= 0) return;
  const env = opts?.env || ENV, t = nowMs(opts?.now);
  const led = readLedger({ env, now: t });
  if (led.unreadable && !led.markBad) { noteOnce(`${LEDGER_NAME} could not be read; it is left as it is and the caps hold until it is fixed or removed`); return; }
  const model = modelKey(task.model);
  const price = priceFor(model, spendSettings().prices);
  led.tokens += delta;
  led.runs += 1;
  led.unpriced = { ...led.unpriced };
  if (price === null) led.unpriced[model] = (led.unpriced[model] || 0) + delta;
  else led.dollars = round6(led.dollars + (delta * price) / 1e6);
  led.updated = new Date(t).toISOString();
  writeLedger(env, led);
  raiseMark(env, led, null);   // the mark follows every write (and replaces a mark file that could not be read)
}

// ---------- daily caps: the hold ----------
const money = (n) => `$${Number(n.toFixed(4))}`;
const quoted = (list) => list.map((m) => `"${m}"`).join(', ');
const OFF = Object.freeze({ held: false, by: SPEND_BY, reason: null, since: null });
const EMITTED = new Set();   // day|cap pairs this process wrote an event for (a ledger write that failed does not repeat it)

// What lifts a hold, for its reason and its events. The next local day always does (it starts a fresh ledger); before
// then every cause that holds has to clear, so the text names each one.
function liftText(why) {
  if (why.some((w) => w.cap === 'ledger')) return 'the ledger is fixed or the next local day';
  const raised = why.filter((w) => w.cap === 'tokens' || w.cap === 'dollars').length;
  const missing = why.find((w) => w.cap === 'price');
  const added = missing ? (missing.n > 1 ? 'the prices are added' : 'the price is added') : '';
  if (!added) return raised > 1 ? 'the next local day, or until both caps are raised' : 'the next local day or a higher cap';
  if (!raised) return `${added} or the next local day`;
  return `the next local day, or until ${raised > 1 ? 'both caps are raised' : 'the cap is raised'} and ${added}`;
}

// Whether the daily caps hold now. Never throws: with a cap set, a check that fails holds.
export function spendHold({ now, env = ENV } = {}) {
  let s;
  try { s = spendSettings(); } catch { return { ...OFF }; }
  if (s.dailyTokens === null && s.dailyDollars === null) return { ...OFF };
  try {
    const t = nowMs(now);
    const led = readLedger({ env, now: t });
    const why = [];
    if (led.unreadable) why.push({ cap: 'ledger', text: `${led.markBad ? MARK_NAME : LEDGER_NAME} in the runtime folder could not be read: fix or remove it` });
    else {
      if (s.dailyTokens !== null && led.tokens >= s.dailyTokens) why.push({ cap: 'tokens', text: `${led.tokens} of ${s.dailyTokens} tokens used today` });
      if (s.dailyDollars !== null) {
        let dollars = led.dollars;
        const named = [], none = [];
        for (const [m, n] of Object.entries(led.unpriced)) {
          const p = priceFor(m, s.prices);
          if (p !== null) dollars += (n * p) / 1e6;
          else (m === NO_MODEL ? none : named).push(m);
        }
        if (named.length || none.length) {
          why.push({ cap: 'price', n: named.length + none.length, text: [named.length ? `no price for ${quoted(named)} in spend.prices: add one, or a "default" entry` : '', none.length ? 'runs that name no model need a "default" entry in spend.prices' : ''].filter(Boolean).join('; ') });
        }
        if (dollars >= s.dailyDollars) why.push({ cap: 'dollars', text: `about ${money(dollars)} of ${money(s.dailyDollars)} spent today by the estimate` });
      }
    }
    if (!why.length) return { ...OFF };
    const at = new Date(t).toISOString();
    const fresh = why.filter((w) => w.cap !== 'ledger' && !led.held[w.cap]);
    for (const w of fresh) led.held[w.cap] = at;
    if (fresh.length) { try { writeLedger(env, led); } catch (e) { noteOnce(`the spend hold was not saved (${oneLine(e.message).slice(0, 160)})`); } }
    const since = led.unreadable ? led.since : why.map((w) => led.held[w.cap]).filter(Boolean).sort()[0] || at;
    const lifts = liftText(why);
    const reason = `Spend cap: ${why.map((w) => w.text).join('; ')}. Nothing new starts until ${lifts}.`;
    for (const w of why) {
      const key = `${led.day}|${w.cap}`;
      if (EMITTED.has(key) || (w.cap !== 'ledger' && !fresh.includes(w))) continue;
      EMITTED.add(key);
      appendEvent(path.join(env, 'runtime', 'events.jsonl'), { type: SPEND_BY, level: 'high', seat: null, task: null, part: null, text: `Spend cap: ${w.text}. Nothing new starts until ${lifts}; the runs in flight stop and re-queue.` }, { now: t });
    }
    return { held: true, by: SPEND_BY, reason, since };
  } catch (e) {
    noteOnce(`the spend check failed (${oneLine(e.message).slice(0, 160)}); nothing new starts until it works`);
    return { held: true, by: SPEND_BY, reason: 'Spend cap: the spend check failed. Nothing new starts until it works again.', since: null };
  }
}
