// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Strategy wiring.
// After the planner drafts parts and checkPlan has fixed them, HQ picks how the task runs (choose.mjs on the
// coupling score and the cost model) and reshapes the draft before any part exists:
//   Fleet   the parts as planned
//   Solo    every builder part (kind code or write with files) merged into one part 'Solo: <first builder title>'
//   Pair    the same merged part, plus criticSeat = the decision's second run slot when there is one
// when the brief's Plan section asks for exactly N >= 2 parts (plan-section.mjs planExactly
//           on task.text), Solo and Pair keep the planned parts as Fleet would (Pair still sets criticSeat on each
//           builder part) and the thread gets "Strategy: <mode> kept the N planned parts: the brief's Plan section
//           asks for exactly N"; "Plan exactly 1 part" or no Plan section merges as above
//   Chain   the builder parts run one after another: each depends on and takes the report of the previous
//           link, and carries the sticky-chain field { id, link, of } (handoff.mjs: a link resumes the
//           previous link's session when that seat is free)
//   Hybrid  the builder parts named in the coupling's shared file, design-system or module entries merged
//           into one foundation part; the other builder parts depend on it
// Non-builder parts (research, qa, merge, report) stay, with dependsOn and inputs renumbered.
//
//   strategyOverride(body)          -> { value: { mode, by } | null, error }   for POST /api/tasks { strategy }
//   decide(task, specs, ctx)        -> choose's result plus { by, parts, workMinutes, coeffsVersion }
//   applyStrategy(specs, decision, { exactly })  -> specs (new objects; the input is not changed); exactly: the
//                                   brief's Plan count (planExactly), null when it names none
//   keepsPlan(specs, mode, exactly) -> true when Solo or Pair keeps the planned parts (exactly >= 2 and 2 or more
//                                   builder parts, so there was something to merge)
//   recordDecision(env, task, decision)  one decision line in <env>/runtime/strategy-history.jsonl and a
//                                        strategy-chosen event in runtime/events.jsonl
//   planWithStrategy(task, specs, ctx)   all of the above for dispatch.mjs: sets task.strategy and adds
//                                        "Strategy: <reason>" to the thread. Never throws: any error runs the
//                                        plan as Fleet with reason "strategy failed: <msg>; ran as fleet" and a
//                                        warn event, so dispatch never waits on it.
//   runSlotsOf(runSlots)            -> the run-slot count: runSlots when it is a whole number of 1 or more, else
//                                   resources.mjs limits().maxWorkers, else DEFAULT_RUN_SLOTS (5)
//   slotSeats(k)                    -> the k run slots as the cost model's seats: slot-1 to slot-k, each fresh
// Inputs of decide (ctx may give any of them): ctx.runSlots, the run-slot count (dispatch.mjs passes no ctx, so
// runSlotsOf gives the default); slots K = that count now, no forecast; seats = slotSeats(K), K equal slots
// with their whole budget and no reset time (no seat list, seat policy or seat window ledger is read); ctx.slots and
// ctx.seats replace those two (ctx.slots.now also sets K when ctx.runSlots is missing); input.overhead only from
// ctx.overhead (the cost model reads the overhead tracker's medians through loadCoeffs); coefficients from loadCoeffs(env); task.strategyOverride. Hybrid is no candidate when it
// would be Fleet or Solo under another name (no foundation, or every builder part in it): it ties them and the
// chooser's mode order would name it.
// Auto (no override on the task): on unless runtime/hq-config.json has "strategy": {"auto": false}. In a scratch
// HQ_ENV it is off unless that says true, as the drift check is: suites test the scheduler on the
// plans they draft. An override always applies.
// Test switch, scratch HQ_ENV only: a file runtime/strategy-fail-test makes decide throw.
// No part is added after the strategy: a plan's landing is not a part's job, so planWithStrategy returns the strategy's
// shape (or the Fleet fallback) as it is.
import fs from 'node:fs';
import path from 'node:path';
import { ENV, IS_SCRATCH, readPolicy } from '../config.mjs';
import { emitEvent } from '../events.mjs';
import { limits } from '../resources.mjs';
import { couplingScore } from './coupling.mjs';
import { estimate, loadCoeffs, MODES } from './estimate.mjs';
import { choose } from './choose.mjs';
import { planExactly } from './plan-section.mjs';

export const STRATEGIES = MODES;
const BY = new Set(['user', 'main']);   // who set an override: the user (the Console) or main (a caller that names itself)
export const DEFAULT_RUN_SLOTS = 5;
const STRONG = new Set(['file', 'design-system', 'module']);   // the shared entries a Hybrid foundation takes
const ACCEPT_MAX = 6;                                         // newPart keeps 6 acceptance lines
const CHAIN_ID = 'strategy-chain';

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isBuilder = (s) => !!s && (s.kind === 'code' || s.kind === 'write') && Array.isArray(s.files) && s.files.some((f) => String(f ?? '').trim());
const estOf = (s) => (Number(s.estMinutes) > 0 ? Number(s.estMinutes) : 0);
const sortedNums = (xs) => [...new Set(xs)].sort((a, b) => a - b);

// ---------- override ----------
// body.strategy: absent or null means HQ chooses; else one of the five. by: main when the caller names
// itself (body.by), else user.
export function strategyOverride(body) {
  const v = body?.strategy;
  if (v === undefined || v === null) return { value: null, error: '' };
  if (!STRATEGIES.includes(v)) return { value: null, error: `strategy must be one of ${STRATEGIES.join(', ')} (leave it out and Partwise chooses)` };
  return { value: { mode: v, by: typeof body.by === 'string' && body.by.trim() ? 'main' : 'user' }, error: '' };
}

// ---------- inputs ----------
// The run-slot count (ctx.runSlots when a caller passes it): a whole number of 1 or more, else the worker
// cap (resources.mjs limits().maxWorkers), else DEFAULT_RUN_SLOTS.
export function runSlotsOf(runSlots = null) {
  const k = Math.floor(Number(runSlots));
  if (Number.isFinite(k) && k >= 1) return k;
  try { const m = Math.floor(Number(limits().maxWorkers)); return Number.isFinite(m) && m >= 1 ? m : DEFAULT_RUN_SLOTS; }
  catch { return DEFAULT_RUN_SLOTS; }
}
// k run slots as the cost model's seats: slot-1 to slot-k, each with its whole budget and no reset time
export const slotSeats = (k) => Array.from({ length: Math.max(1, Math.floor(Number(k)) || 1) }, (_, i) => ({ seat: `slot-${i + 1}`, pctLeft: 100, resetAt: null, enabled: true }));

// ---------- decide ----------
// The builder parts (0-based) and those a Hybrid foundation takes: the ones named in a shared file,
// design-system or module entry of the coupling score.
function foundationOf(list) {
  const builders = list.map((s, i) => (isBuilder(s) ? i : -1)).filter((i) => i >= 0);
  const named = new Set(couplingScore(list).shared.filter((u) => STRONG.has(u.kind)).flatMap((u) => u.parts).map((n) => n - 1));
  return { builders, found: builders.filter((i) => named.has(i)) };
}

export function decide(task, specs, ctx = {}) {
  const env = ctx.env || ENV;
  if (IS_SCRATCH && fs.existsSync(path.join(env, 'runtime', 'strategy-fail-test'))) throw new Error('test switch runtime/strategy-fail-test is on');
  const list = Array.isArray(specs) ? specs : [];
  const coeffs = ctx.coeffs || loadCoeffs(env);
  const k = runSlotsOf(ctx.runSlots ?? ctx.slots?.now);   // the run-slot count, an argument with a default
  const input = { parts: list, slots: ctx.slots || { now: k, forecast: [] }, seats: ctx.seats || slotSeats(k), now: ctx.now || new Date().toISOString() };
  if (ctx.overhead) input.overhead = ctx.overhead;
  const ov = task?.strategyOverride;
  if (ov && STRATEGIES.includes(ov.mode)) input.override = { mode: ov.mode, by: BY.has(ov.by) ? ov.by : 'user' };
  // Hybrid with no foundation (or every builder part in it) is Fleet (or Solo) under another name and ties
  // it, and the chooser's fixed order would then name it Hybrid: it is no candidate unless overridden
  const { builders, found } = foundationOf(list);
  const sameAsOther = !found.length || found.length === builders.length;
  const est = (inp, c) => { const r = estimate(inp, c); return sameAsOther && input.override?.mode !== 'hybrid' && r?.modes ? { ...r, modes: { ...r.modes, hybrid: null } } : r; };
  const d = choose(input, { couplingScore, estimate: est, coeffs });
  return {
    ...d, by: d.overridden ? input.override.by : 'hq', parts: list.length,
    workMinutes: list.filter(isBuilder).reduce((s, p) => s + estOf(p), 0), coeffsVersion: Number.isFinite(coeffs.version) ? coeffs.version : 0,
  };
}

// ---------- apply ----------
// Acceptance lines of the merged parts, concatenated; over newPart's 6, one line per source part instead.
function mergedAcceptance(ps) {
  const flat = ps.flatMap((p) => (p.acceptance || []).map(String).filter(Boolean));
  if (flat.length <= ACCEPT_MAX) return flat;
  const lines = ps.map((p, k) => `Section ${k + 1} (${oneLine(p.title)}): ${(p.acceptance || []).map(String).filter(Boolean).join('; ') || 'done completely and correctly'}`);
  return lines.length <= ACCEPT_MAX ? lines : [...lines.slice(0, ACCEPT_MAX - 1), lines.slice(ACCEPT_MAX - 1).join(' ')];
}
// One part from the parts at idx (plan order): base fields from the first code part (else the first part),
// each prompt as a numbered section, the files' union, the summed estimate.
function mergeParts(list, idx, label, reason) {
  const ps = idx.map((i) => list[i]);
  const base = ps.find((p) => p.kind === 'code') || ps[0];
  const files = [], seen = new Set();
  for (const p of ps) for (const f of p.files || []) {
    const s = String(f ?? '').trim(), key = s.replace(/\\/g, '/').toLowerCase();
    if (s && !seen.has(key)) { seen.add(key); files.push(s); }
  }
  const sections = ps.map((p, k) => `## ${k + 1}. ${oneLine(p.title)}\n${String(p.prompt || '').trim()}`);
  const { chain: _c, criticSeat: _s, ...rest } = base;
  return {
    ...rest, title: `${label}: ${oneLine(ps[0].title)}`.slice(0, 120), kind: ps.some((p) => p.kind === 'code') ? 'code' : 'write',
    prompt: `Partwise runs these ${ps.length} planned parts as one part in one run (${reason || label}). Do them in order, in one session, then report once.\n\n${sections.join('\n\n')}`,
    files, estMinutes: ps.reduce((s, p) => s + estOf(p), 0) || base.estMinutes, acceptance: mergedAcceptance(ps),
    soloReason: reason || null, group: null, skipCritic: false,
  };
}

// The parts at `members` (0-based, plan order) become `merged`; every other part keeps its place. dependsOn
// and inputs on a member point at the merged part; the merged part keeps its members' outside dependencies
// except those that themselves wait for it (a cycle). `after`: parts (0-based) that must wait for the merged
// part (Hybrid), unless the merged part already waits for them. Then every part is ordered after its
// dependencies (plan order otherwise) and renumbered.
function regroup(list, members, merged, after = []) {
  const inM = new Set(members);
  const keyOf = (i) => (inM.has(i) ? 'm' : i);
  const nodes = new Map();
  list.forEach((s, i) => {
    const k = keyOf(i);
    if (!nodes.has(k)) nodes.set(k, { key: k, spec: k === 'm' ? merged : s, first: i, deps: new Set(), ins: new Set() });
    const n = nodes.get(k);
    const link = (xs, into) => { for (const d of Array.isArray(xs) ? xs : []) { const j = Number(d) - 1; if (Number.isInteger(j) && j >= 0 && j < list.length && keyOf(j) !== k) into.add(keyOf(j)); } };
    link(s.dependsOn, n.deps);
    link(s.inputs, n.ins);
  });
  // nodes that wait for `key`, directly or through others
  const waitingFor = (key) => {
    const out = new Set([key]);
    for (let grew = true; grew;) { grew = false; for (const n of nodes.values()) if (!out.has(n.key) && [...n.deps].some((d) => out.has(d))) { out.add(n.key); grew = true; } }
    out.delete(key);
    return out;
  };
  const m = nodes.get('m');
  if (m) {
    const down = waitingFor('m');
    for (const d of [...m.deps]) if (down.has(d)) m.deps.delete(d);
    for (const d of [...m.ins]) if (down.has(d) || !m.deps.has(d)) m.ins.delete(d);
    for (const i of after) {
      const n = nodes.get(keyOf(i));
      if (n && n !== m && !waitingFor(n.key).has('m')) n.deps.add('m');
    }
  }
  // dependencies first, plan order otherwise
  const order = [], placed = new Set();
  while (order.length < nodes.size) {
    const ready = [...nodes.values()].filter((n) => !placed.has(n.key) && [...n.deps].every((d) => placed.has(d))).sort((a, b) => a.first - b.first);
    const next = ready[0] || [...nodes.values()].filter((n) => !placed.has(n.key)).sort((a, b) => a.first - b.first)[0];
    order.push(next); placed.add(next.key);
  }
  const num = new Map(order.map((n, i) => [n.key, i + 1]));
  return order.map((n) => {
    const at = num.get(n.key);
    const deps = sortedNums([...n.deps].map((d) => num.get(d)).filter((d) => d < at));
    const ins = sortedNums([...n.ins].map((d) => num.get(d)).filter((d) => d < at));
    return { ...n.spec, dependsOn: sortedNums([...deps, ...ins]), inputs: ins };
  });
}

const chainNote = (k, of) => `Strategy Chain: this part is link ${k} of ${of}; the links run one after another, preferably in one session.${k > 1 ? ' Continue from the previous link\'s report (below, as input) and the work it left in the files.' : ''}${k < of ? ' Before you finish, write handoff.md in your outputs folder (the path in HQ_OUTPUTS) with bullets under ## Done, ## Next and ## Files; the next link starts from it.' : ''}`;

// Solo and Pair keep the planned parts when the brief's Plan section asks for exactly 2 or more and
// there are 2 or more builder parts to merge
export const keepsPlan = (specs, mode, exactly) => (mode === 'solo' || mode === 'pair') && Number(exactly) >= 2 && (Array.isArray(specs) ? specs : []).filter(isBuilder).length > 1;

export function applyStrategy(specs, decision, { exactly = null } = {}) {
  const list = (Array.isArray(specs) ? specs : []).map((s) => ({ ...s }));
  const builders = list.map((s, i) => (isBuilder(s) ? i : -1)).filter((i) => i >= 0);
  const reason = oneLine(decision?.reason).slice(0, 300);
  const mode = decision?.mode;
  if (!builders.length) return list;
  if (mode === 'solo' || mode === 'pair') {
    const critic = mode === 'pair' && Array.isArray(decision.seats) ? decision.seats[1] : null;
    if (keepsPlan(list, mode, exactly)) {   // the brief's Plan section wins: the parts as planned (Fleet shape)
      if (critic) for (const i of builders) list[i].criticSeat = critic;
      return list;
    }
    const merged = builders.length > 1 ? mergeParts(list, builders, 'Solo', reason) : { ...list[builders[0]], soloReason: list[builders[0]].soloReason || reason || null };   // the planner's own reason wins
    if (critic) merged.criticSeat = critic;
    return regroup(list, builders, merged);
  }
  if (mode === 'chain') {
    if (builders.length < 2) return list;
    builders.forEach((i, k) => {
      const s = list[i];
      s.chain = { id: CHAIN_ID, link: k + 1, of: builders.length };
      if (k) { const prev = builders[k - 1] + 1; s.dependsOn = sortedNums([...(s.dependsOn || []), prev]); s.inputs = sortedNums([...(s.inputs || []), prev]); }
      s.prompt = `${String(s.prompt || '').trim()}\n\n${chainNote(k + 1, builders.length)}`;
    });
    return list;
  }
  if (mode === 'hybrid') {
    const { found } = foundationOf(list);
    if (!found.length) return list;
    const others = builders.filter((i) => !found.includes(i));
    const merged = found.length > 1 ? mergeParts(list, found, others.length ? 'Foundation' : 'Solo', reason) : { ...list[found[0]] };
    return regroup(list, found, merged, others);
  }
  return list;
}

// ---------- record ----------
export function recordDecision(env, task, decision) {
  const root = path.resolve(env || ENV);
  const line = {
    type: 'decision', time: new Date().toISOString(), task: task.id, mode: decision.mode, overridden: !!decision.overridden,
    by: decision.by || (decision.overridden ? 'user' : 'hq'), reason: decision.reason, coupling: decision.coupling?.score ?? null,
    parts: decision.parts ?? null, workMinutes: decision.workMinutes ?? null, seats: decision.seats || [],
    predicted: decision.predicted || { minutes: null, tokens: null }, candidates: decision.candidates || {}, coeffsVersion: decision.coeffsVersion ?? 0,
  };
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
  fs.appendFileSync(path.join(root, 'runtime', 'strategy-history.jsonl'), JSON.stringify(line) + '\n');
  const ev = { type: 'strategy-chosen', level: 'info', seat: null, task: task.id, part: null, text: `Task ${task.id}: ${decision.reason}` };
  if (root.toLowerCase() === path.resolve(ENV).toLowerCase()) emitEvent(ev);
  else fs.appendFileSync(path.join(root, 'runtime', 'events.jsonl'), JSON.stringify({ time: line.time, ...ev }) + '\n');
  return line;
}

// ---------- the hook dispatch.mjs calls ----------
export function autoStrategy() {
  let v;
  try { v = readPolicy().strategy?.auto; } catch {}
  return typeof v === 'boolean' ? v : !IS_SCRATCH;
}

// ctx: decide's inputs (runSlots, slots, seats, now, coeffs, overhead, env) and auto (true or false: the auto switch)
export function planWithStrategy(task, specs, ctx = {}) {
  return strategize(task, specs, ctx);
}
function strategize(task, specs, ctx) {
  const time = new Date().toISOString();
  try {
    if (!task.strategyOverride && !(ctx.auto ?? autoStrategy())) return specs;
    const decision = decide(task, specs, ctx);
    const exactly = planExactly(task.text);   // the brief's Plan section
    const out = applyStrategy(specs, decision, { exactly });
    recordDecision(ctx.env || ENV, task, decision);
    task.strategy = { mode: decision.mode, reason: decision.reason, seats: decision.seats, overridden: decision.overridden, predicted: decision.predicted, coupling: decision.coupling };
    task.messages.push({ from: 'hq', text: `Strategy: ${decision.reason}`, time });
    if (keepsPlan(specs, decision.mode, exactly)) task.messages.push({ from: 'hq', text: `Strategy: ${decision.mode} kept the ${out.length} planned parts: the brief's Plan section asks for exactly ${exactly}`, time });
    return out;
  } catch (e) {
    const reason = `strategy failed: ${oneLine(e?.message || e).slice(0, 200)}; ran as fleet`;
    try {
      task.strategy = { mode: 'fleet', reason, seats: [], overridden: false, predicted: null, coupling: null, failed: true };
      task.messages.push({ from: 'hq', text: `Strategy: ${reason}`, time });
      emitEvent({ type: 'strategy-chosen', level: 'warn', seat: null, task: task.id, part: null, text: `Task ${task.id}: ${reason}` });
    } catch {}
    return specs;
  }
}
