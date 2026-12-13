// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Cost model: expected finish time and tokens of a
// planner draft under Solo, Chain, Pair, Hybrid and Fleet, given the coupling, the fixed cost per part,
// the slots K now and forecast, and the budget left before the limit reset (waiting for the reset or a slot
// counts as time). Pure apart from loadCoeffs, which reads <env>\runtime\strategy-coeffs.json and the overhead
// tracker's <env>\runtime\overhead.json. No packages.
//
//   estimate(input, coeffs = DEFAULT_COEFFS) -> { workMinutes, coupling, modes: { solo, chain, pair, hybrid, fleet } }
//   each mode: { minutes, tokens, builders, seats, waitMinutes, fits, notes }
//
// Work is the builder parts (kind code or write with files, as in coupling.mjs). Per builder part of
// estMinutes e: a fixed cost (session start and reading before the first edit, then tests), work
// minutesPerEstMinute x e at tokensPerWorkMinute, critic rounds, and the expected rework after a REVISE.
//   Solo   one seat, one session: the shared context (the coupling share of the reading) is read once,
//          the rest of each part's reading and its tests are still paid; one critic at the end; the run
//          waits for the limit reset when the budget runs out.
//   Chain  the builder parts as links in order on one run slot; each later link reads only its unshared
//          context (at least a session resume) instead of starting a new session; a critic per link; a link
//          that runs out of budget waits for the limit reset.
// Without any builder part there is nothing to split: every mode is one session (fixed cost only).
// minutes = expected finish from input.now, waits included; waitMinutes = minutes over the same plan
// with unlimited budgets and the most slots of the forecast; fits = tokens <= the budget left before the next
// limit reset; seats = the planned run slots in order of first use.
//   Pair   Solo's timeline with the critic on a second seat watching alongside (its tokens come from that
//          seat), then the end critic on that seat.
//   Fleet  every builder part in parallel over min(K, builder parts, slots with budget) builders along
//          the dependsOn critical path, fixed cost per part, then QA and the steward (the draft's qa and
//          merge parts, else the defaults) plus a conflict cost of conflictMinutes x coupling^2 for every
//          pair of builder parts that share a file, design system or module and can run at the same time
//          (coupledConflictMinutes above coupling 0.5: coupled work priced end to end, rework included).
//   Hybrid the shared foundation (builder parts in a file, design-system or module entry of
//          coupling.shared) built Solo on one seat, the other builder parts in parallel as in Fleet
//          (waiting for the foundation when they depend on it), then QA and the steward. All parts in the
//          foundation = Solo; none = Fleet.
// coeffs.scale[mode] multiplies each mode's minutes (waitMinutes too) and tokens (learn.mjs, the strategy learner).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { couplingScore } from './coupling.mjs';
import { readOverhead, mediansOf, MIN_SAMPLES } from '../overhead.mjs';

export const MODES = ['solo', 'chain', 'pair', 'hybrid', 'fleet'];

// Calibrated on past tasks. "Builder parts" there are the done
// code or write parts with file claims; values are their medians unless stated, rounded.
// A caller's { minutesPerPart, tokensPerPart }
// (input.overhead) replaces the two fixed values for every part. Without it, the overhead tracker's median for a
// part's kind (coeffs.overhead, which loadCoeffs reads from runtime\overhead.json) replaces fixedMinutesPerPart
// for parts of that kind once the kind has MIN_SAMPLES (5) samples; fixedTokensPerPart stays (it measures minutes).
export const DEFAULT_COEFFS = {
  version: 0,
  windowTokens: 3200000,      // a round lower bound for the tokens one sign-in runs in one 5-hour usage window
  windowMinutes: 300,         // the usage window: 5 hours from its first use
  fixedMinutesPerPart: 8.4,   // minutes before a part's first edit (session start and reading) plus its test command minutes
  fixedTokensPerPart: 119000, // tokens of the turns before a part's first edit
  readShare: 0.76,            // share of the fixed minutes spent before the first edit: what Solo and Chain share by coupling
  minutesPerEstMinute: 0.78,  // (work minutes - fixedMinutesPerPart) / estMinutes on the builder parts of tasks with low coupling
  tokensPerWorkMinute: 6600,  // (work tokens - tokens before the first edit) / (work minutes - minutes before the first edit)
  refEstMinutes: 20,          // estMinutes of a builder part: the size the critic values below were measured on
  criticMinutes: 5.6,         // minutes per critic round (scaled by estMinutes / refEstMinutes)
  criticTokens: 88000,        // tokens per critic round (scaled the same way)
  criticRounds: 1.18,         // critic rounds per builder part (mean)
  reviseRate: 0.17,           // REVISE verdicts per builder part (mean)
  reworkPerEstMinute: 0.36,   // minutes of a round 2 work attempt per estMinute of its part
  resumeMinutes: 1.1,         // minutes of a resumed round 1 attempt that finished: the least a session resume costs
  resumeTokens: 6700,         // tokens of those resumed attempts
  qaMinutes: 0,               // QA stage when the draft has no qa part: none, HQ runs only the drafted parts
  qaTokens: 0,                // tokens of that stage: none, as above
  mergeMinutes: 46,           // work minutes of a merge (steward) part, attempts ended by an HQ restart left out, used when the draft has no merge part
  mergeTokens: 230000,        // tokens of a merge part
  conflictMinutes: 25.5,      // Fleet minutes per coupled pair of parallel builder parts, x coupling^2, for coupling up to 0.5: least-squares fit of the Fleet estimate on the measured Fleet minutes of tasks coupled 0.5 or less
  coupledConflictMinutes: 249.2, // the same above coupling 0.5, end to end: fitted so Fleet's estimate for a strongly coupled design build equals its measured span from its first part to the last merge of the rework it caused (a lower bound)
  scale: {
    solo: { minutes: 1, tokens: 1 },
    chain: { minutes: 1, tokens: 1 },
    pair: { minutes: 1, tokens: 1 },
    hybrid: { minutes: 1, tokens: 1 },
    fleet: { minutes: 1, tokens: 1 },
  },
};

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r1 = (x) => Math.round(x * 10) / 10;
const clone = (o) => JSON.parse(JSON.stringify(o));

// Finite numbers from `over` replace those in `base`, nested objects merge, anything else is ignored.
function mergeNumbers(base, over) {
  const out = clone(base);
  if (!isObj(over)) return out;
  for (const [k, v] of Object.entries(over)) {
    if (isObj(out[k]) && isObj(v)) out[k] = mergeNumbers(out[k], v);
    else if (k in out && typeof out[k] === 'number' && num(v) !== null) out[k] = v;
  }
  return out;
}

// DEFAULT_COEFFS deep-merged with <env>\runtime\strategy-coeffs.json { version, updated, coeffs, samples }.
// A missing or broken file gives the defaults (version 0). Never throws. The result also carries the overhead
// tracker's per-kind medians as coeffs.overhead (not enumerable: JSON copies and the strategy route's
// coefficient list stay as they were; an empty object when runtime\overhead.json is missing).
export function loadCoeffs(env) {
  let root = null;
  try { root = env ? path.resolve(env) : process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : CODE_ROOT; } catch {}
  const out = coeffsAt(root);
  let kinds = {};
  try { if (root) kinds = mediansOf(readOverhead(path.join(root, 'runtime', 'overhead.json'))); } catch {}
  Object.defineProperty(out, 'overhead', { value: kinds, enumerable: false, writable: true, configurable: true });
  return out;
}
function coeffsAt(root) {
  const base = clone(DEFAULT_COEFFS);
  try {
    if (!root) return base;
    const j = JSON.parse(fs.readFileSync(path.join(root, 'runtime', 'strategy-coeffs.json'), 'utf8'));
    if (!isObj(j) || !isObj(j.coeffs)) return base;
    const out = mergeNumbers(base, j.coeffs);
    out.version = num(j.version) ?? 0;
    if (typeof j.updated === 'string') out.updated = j.updated;
    if (isObj(j.samples)) out.samples = j.samples;
    return out;
  } catch {
    return base;
  }
}
// { <kind>: minutes } for the kinds whose overhead median may replace fixedMinutesPerPart: MIN_SAMPLES or more
// samples and a median (overhead.mjs mediansOf: before the first edit plus test minutes).
function measuredFixed(coeffs) {
  const o = isObj(coeffs) ? coeffs.overhead : null;
  const out = {};
  if (!isObj(o)) return out;
  for (const [kind, m] of Object.entries(o)) if (isObj(m) && num(m.samples) >= MIN_SAMPLES && num(m.minutesPerPart) !== null && m.minutesPerPart >= 0) out[kind] = m.minutesPerPart;
  return out;
}

// ---------- seats ----------

// A run slot's view of the limit: budget tokens left until the reset (minutes from now), or not open yet (opens on first use).
function seatStates(input, C, nowMs) {
  const list = (Array.isArray(input.seats) ? input.seats : []).filter((s) => s && s.enabled !== false);
  const states = list.map((s, i) => {
    const pct = Math.min(100, Math.max(0, num(s.pctLeft) ?? 100));
    const at = s.resetAt ? Date.parse(s.resetAt) : NaN;
    const resetIn = Number.isFinite(at) ? (at - nowMs) / 60000 : null;
    const open = resetIn !== null && resetIn > 0;
    // a limit that has already reset is full again; with no known reset the reading's pctLeft holds until first use
    const budget = resetIn !== null && resetIn <= 0 ? C.windowTokens : (pct / 100) * C.windowTokens;
    return { seat: String(s.seat ?? `seat-${i + 1}`), order: i, hot: !!s.hot, open, reset: open ? resetIn : null, budget, budget0: budget, free: 0 };
  });
  return states.length ? states : [{ seat: 'any', order: 0, hot: false, open: false, reset: null, budget: C.windowTokens, budget0: C.windowTokens, free: 0, assumed: true }];
}

// Runs `minutes` of work spending `tokens` evenly on run slot s from minute t. When the budget runs out the
// work waits for the limit reset; the reset refills the budget and work goes on at once.
function runOn(s, t0, minutes, tokens, C) {
  let t = Math.max(t0, s.free), left = Math.max(0, tokens), wait = 0;
  const start = t;
  if (!(minutes > 0)) { s.free = t; return { start, end: t, wait }; }
  const rate = left / minutes;
  if (!(rate > 0)) { t += minutes; s.free = t; return { start, end: t, wait }; }
  for (let i = 0; i < 1000 && left > 1e-6; i++) {
    if (!s.open) { s.open = true; s.reset = t + C.windowMinutes; }
    else if (t >= s.reset) { s.budget = C.windowTokens; s.reset = t + C.windowMinutes; }
    const toEmpty = s.budget / rate, toReset = s.reset - t, need = left / rate;
    if (need <= Math.min(toEmpty, toReset)) { t += need; s.budget -= left; left = 0; }
    else if (toReset <= toEmpty) { t += toReset; s.budget -= toReset * rate; left -= toReset * rate; }
    else { t += toEmpty; left -= s.budget; s.budget = 0; wait += s.reset - t; t = s.reset; }
  }
  s.free = t;
  return { start, end: t, wait };
}

const cloneSeat = (s) => ({ ...s });
// The free run slot (not in `busy`) that finishes the job soonest; ties: more budget, then input order.
function bestSeat(seats, busy, t, minutes, tokens, C) {
  let best = null;
  for (const s of seats) {
    if (busy.has(s.seat)) continue;
    const r = runOn(cloneSeat(s), t, minutes, tokens, C);
    if (!best || r.end < best.r.end - 1e-9 || (Math.abs(r.end - best.r.end) <= 1e-9 && (s.budget > best.s.budget + 1e-6 || (Math.abs(s.budget - best.s.budget) <= 1e-6 && s.order < best.s.order)))) best = { s, r };
  }
  return best;
}

// ---------- slots ----------

function slotFn(input, nowMs) {
  const k0 = Math.max(0, Math.floor(num(input.slots?.now) ?? 1));
  const steps = (Array.isArray(input.slots?.forecast) ? input.slots.forecast : [])
    .map((f) => ({ at: (Date.parse(f?.at) - nowMs) / 60000, k: Math.max(0, Math.floor(num(f?.k) ?? 0)) }))
    .filter((f) => Number.isFinite(f.at) && f.at > 0).sort((a, b) => a.at - b.at);
  const raw = (t) => { let k = k0; for (const f of steps) if (f.at <= t) k = f.k; else break; return k; };
  // no slot now and none forecast later: one slot is assumed so the estimate stays finite
  const kAt = (t) => { const k = raw(t); return k >= 1 || steps.some((f) => f.at > t && f.k >= 1) ? k : 1; };
  const nextChange = (t) => steps.find((f) => f.at > t)?.at ?? Infinity;
  const max = Math.max(k0, ...steps.map((f) => f.k));
  return { k0, kAt, nextChange, max: Math.max(1, max), none: max <= 0 };
}
// First minute at or after t with at least one slot.
function slotFrom(t, S) { let x = t; while (S.kAt(x) < 1 && Number.isFinite(x)) x = S.nextChange(x); return x; }

// ---------- jobs ----------

// Event simulation of jobs [{ id, deps, minutes, tokens, prio, builder }] over the seats, at most
// min(K(t), lanes) running at once, one job per seat. -> { end, seats, maxBuilders }
function schedule(jobs, seats, S, lanes, C) {
  const done = new Map(), running = [], used = [];
  let pending = [...jobs], t = 0, maxBuilders = 0;
  for (let guard = 0; guard < 10000 && (pending.length || running.length); guard++) {
    const ready = pending.filter((j) => j.deps.every((d) => done.has(d))).sort((a, b) => b.prio - a.prio || a.order - b.order);
    for (const j of ready) {
      if (running.length >= Math.min(S.kAt(t), lanes)) break;
      const busy = new Set(running.map((r) => r.seat.seat));
      const pick = bestSeat(seats, busy, Math.max(t, ...j.deps.map((d) => done.get(d))), j.minutes, j.tokens, C);
      if (!pick) break;
      const r = runOn(pick.s, t, j.minutes, j.tokens, C);
      running.push({ j, end: r.end, seat: pick.s });
      if (!used.includes(pick.s.seat)) used.push(pick.s.seat);
      pending = pending.filter((x) => x !== j);
    }
    maxBuilders = Math.max(maxBuilders, running.filter((r) => r.j.builder).length);
    const nextEnd = Math.min(...running.map((r) => r.end));
    const next = Math.min(nextEnd, S.nextChange(t));
    if (!Number.isFinite(next)) break;
    t = next;
    for (const r of running.filter((x) => x.end <= t + 1e-9)) done.set(r.j.id, r.end);
    for (let i = running.length - 1; i >= 0; i--) if (running[i].end <= t + 1e-9) running.splice(i, 1);
  }
  const end = pending.length ? Infinity : Math.max(0, ...done.values());
  return { end, seats: used, maxBuilders };
}

// Longest remaining path (minutes) from each job: the scheduling priority.
function withPriority(jobs) {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const memo = new Map();
  const tail = (id, seen = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const kids = jobs.filter((x) => x.deps.includes(id));
    const v = (byId.get(id)?.minutes || 0) + Math.max(0, ...kids.map((k) => tail(k.id, seen)));
    memo.set(id, v);
    return v;
  };
  jobs.forEach((j, i) => { j.prio = tail(j.id); j.order = i; });
  return jobs;
}

// ---------- the model ----------

const STRONG = ['file', 'design-system', 'module'];
const COUPLED = 0.5;   // above this the conflict cost is coupledConflictMinutes (end to end), as the chooser's split gate
const BUILDER = (p) => p && (p.kind === 'code' || p.kind === 'write') && Array.isArray(p.files) && p.files.some((f) => String(f ?? '').trim());

function numbered(parts) {
  return (Array.isArray(parts) ? parts : []).map((p, i) => ({ ...(isObj(p) ? p : {}), n: num(Number(p?.n)) !== null && p?.n != null ? Number(p.n) : i + 1 }));
}

// Drops dependsOn edges to unknown parts and edges that close a cycle (kept in part order).
function cleanDeps(parts) {
  const ns = new Set(parts.map((p) => p.n));
  const deps = new Map(parts.map((p) => [p.n, []]));
  const reaches = (from, to, seen = new Set()) => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (deps.get(from) || []).some((d) => reaches(d, to, seen));
  };
  for (const p of parts) for (const d of (Array.isArray(p.dependsOn) ? p.dependsOn : []).map(Number)) {
    if (ns.has(d) && d !== p.n && !deps.get(p.n).includes(d) && !reaches(d, p.n)) deps.get(p.n).push(d);
  }
  return deps;
}

// Coefficients: finite non-negative numbers only, a window of at least one token and one minute.
function sane(coeffs) {
  const C = mergeNumbers(DEFAULT_COEFFS, coeffs);
  const fix = (o, d) => { for (const k of Object.keys(d)) { if (isObj(d[k])) fix(o[k], d[k]); else if (!(o[k] >= 0)) o[k] = d[k]; } };
  fix(C, DEFAULT_COEFFS);
  if (!(C.windowTokens > 0)) C.windowTokens = DEFAULT_COEFFS.windowTokens;
  if (!(C.windowMinutes > 0)) C.windowMinutes = DEFAULT_COEFFS.windowMinutes;
  if (!(C.refEstMinutes > 0)) C.refEstMinutes = DEFAULT_COEFFS.refEstMinutes;
  return C;
}

export function estimate(input = {}, coeffs = DEFAULT_COEFFS) {
  const C = sane(coeffs);
  const nowMs = Number.isFinite(Date.parse(input.now)) ? Date.parse(input.now) : Date.now();
  const parts = numbered(input.parts);
  const deps = cleanDeps(parts);
  const builders = parts.filter(BUILDER);
  const coupling = isObj(input.coupling) && num(input.coupling.score) !== null
    ? { score: Math.min(1, Math.max(0, input.coupling.score)), shared: Array.isArray(input.coupling.shared) ? input.coupling.shared : [], reasons: Array.isArray(input.coupling.reasons) ? input.coupling.reasons : [] }
    : couplingScore(parts);
  const c = coupling.score;
  const estOf = (p) => (num(Number(p.estMinutes)) > 0 ? Number(p.estMinutes) : C.refEstMinutes);
  const builderEst = builders.reduce((s, p) => s + estOf(p), 0);
  const workMinutes = num(input.workMinutes) !== null && input.workMinutes >= 0 ? input.workMinutes : builders.reduce((s, p) => s + (num(Number(p.estMinutes)) > 0 ? Number(p.estMinutes) : 0), 0);
  // a given workMinutes spreads over the builder parts in proportion to their estimates
  const wScale = builderEst > 0 ? workMinutes / builderEst : 0;
  const eOf = (p) => estOf(p) * wScale;
  const given = num(input.overhead?.minutesPerPart);
  const F = given ?? C.fixedMinutesPerPart;
  const FT = num(input.overhead?.tokensPerPart) ?? C.fixedTokensPerPart;
  // the fixed minutes of a part of a measured kind (5 or more overhead samples), else F
  const byKind = given === null ? measuredFixed(coeffs) : {};
  const Fof = (p) => byKind[p?.kind] ?? F;
  const S = slotFn(input, nowMs);

  // ---- costs ----
  const workOf = (e) => C.minutesPerEstMinute * e;
  const criticOf = (e) => ({ m: C.criticRounds * C.criticMinutes * (e / C.refEstMinutes), t: C.criticRounds * C.criticTokens * (e / C.refEstMinutes) });
  const reworkOf = (e) => C.reviseRate * C.reworkPerEstMinute * e;
  // one builder part in its own session (f: its fixed minutes)
  const partCost = (e, f = F) => {
    const w = workOf(e), k = criticOf(e), rw = reworkOf(e);
    return { m: f + w + k.m + rw, t: FT + C.tokensPerWorkMinute * (w + rw) + k.t };
  };
  // a set of builder parts in one session (buildM and buildT without the end critic, for Pair); with parts of
  // measured kinds the shared reading is the mean fixed minutes of the set, each part's tests its own
  const soloCost = (set, cs) => {
    const n = set.length, e = set.reduce((s, p) => s + eOf(p), 0);
    const reads = n ? 1 + (n - 1) * (1 - cs) : 1;
    const w = workOf(e), k = criticOf(e), rw = reworkOf(e);
    const sumF = set.reduce((s, p) => s + Fof(p), 0);
    const fixedM = set.every((p) => Fof(p) === F) ? F * C.readShare * reads + F * (1 - C.readShare) * n : (sumF / n) * C.readShare * reads + (1 - C.readShare) * sumF;
    const buildM = fixedM + w + rw;
    const buildT = FT * reads + C.tokensPerWorkMinute * (w + rw);
    return { m: buildM + k.m, t: buildT + k.t, buildM, buildT, critic: k };
  };
  const otherCost = (p) => partCost(estOf(p), Fof(p));

  // ---- one mode on fresh seat states; unlimited = no budgets, best K (the no-wait baseline) ----
  const nB = builders.length;
  const runMode = (mode, unlimited) => {
    const seats = seatStates(input, C, nowMs);
    if (unlimited) for (const s of seats) { s.budget = Infinity; s.open = true; s.reset = Infinity; }
    const CC = unlimited ? { ...C, windowTokens: Infinity } : C;
    const SS = unlimited ? { ...S, kAt: () => S.max, nextChange: () => Infinity } : S;
    const notes = [];
    if (seats[0].assumed) notes.push('no enabled seat given: assumed one fresh seat');
    if (S.none) notes.push('no slot now or forecast: assumed one');
    const withBudget = seats.filter((s) => s.budget > 0).length;
    const lanesCap = Math.max(1, Math.min(S.k0 || 1, nB, withBudget || 1));

    // single job on the best seat, after the first free slot
    const single = (m, t) => {
      const t0 = slotFrom(0, SS);
      const pick = bestSeat(seats, new Set(), t0, m, t, CC);
      const r = runOn(pick.s, t0, m, t, CC);
      return { end: r.end, seats: [pick.s.seat] };
    };

    if (!nB) {
      const k = soloCost([], c);
      const r = single(k.m, k.t);
      notes.push('no builder parts (code or write with files): nothing to split, every mode is one session');
      return { minutes: r.end, tokens: k.t, builders: 0, seats: r.seats, notes };
    }

    if (mode === 'solo') {
      const k = soloCost(builders, c);
      const r = single(k.m, k.t);
      notes.push(`one session: ${nB} builder parts, ${r1(workMinutes)} est min, shared context (coupling ${c}) read once`);
      return { minutes: r.end, tokens: k.t, builders: 1, seats: r.seats, notes };
    }

    if (mode === 'pair') {
      const k = soloCost(builders, c);
      const t0 = slotFrom(0, SS);
      const b = bestSeat(seats, new Set(), t0, k.buildM, k.buildT, CC);
      const rb = runOn(b.s, t0, k.buildM, k.buildT, CC);
      const watchT = C.criticTokens * (builderEst * wScale / C.refEstMinutes);
      const twoSlots = SS.kAt(t0) >= 2 && seats.length >= 2;
      const cs = twoSlots ? bestSeat(seats, new Set([b.s.seat]), t0, k.buildM, watchT, CC).s : b.s;
      if (cs !== b.s) runOn(cs, t0, k.buildM, watchT, CC);
      else notes.push('one seat or one slot: the critic runs after the builder on the same seat');
      const rc = runOn(cs, rb.end, k.critic.m, k.critic.t, CC);
      notes.push(`builder plus a critic seat watching alongside; end critic on ${cs.seat}`);
      return { minutes: rc.end, tokens: k.t + (cs !== b.s ? watchT : 0), builders: 1, seats: cs === b.s ? [b.s.seat] : [b.s.seat, cs.seat], notes };
    }

    if (mode === 'chain') {
      // links in dependency order (part order breaks ties)
      const order = [], placed = new Set();
      while (order.length < nB) {
        const next = builders.find((p) => !placed.has(p.n) && (deps.get(p.n) || []).every((d) => placed.has(d) || !builders.some((b) => b.n === d)));
        const p = next || builders.find((x) => !placed.has(x.n));
        order.push(p); placed.add(p.n);
      }
      let t = slotFrom(0, SS), cur = null, tokens = 0;
      const used = [];
      for (const [i, p] of order.entries()) {
        const e = eOf(p), w = workOf(e), k = criticOf(e), rw = reworkOf(e), f = Fof(p);
        const fresh = { m: f + w + rw + k.m, t: FT + C.tokensPerWorkMinute * (w + rw) + k.t };
        // a resumed link reads only its unshared context, and never less than a session resume
        const resumed = { m: Math.max(C.resumeMinutes, f * C.readShare * (1 - c)) + f * (1 - C.readShare) + w + rw + k.m, t: Math.max(C.resumeTokens, FT * (1 - c)) + C.tokensPerWorkMinute * (w + rw) + k.t };
        const cost = cur ? resumed : fresh;
        const pick = cur || bestSeat(seats, new Set(), t, cost.m, cost.t, CC).s;
        t = runOn(pick, t, cost.m, cost.t, CC).end;
        tokens += cost.t; cur = pick;
        if (!used.includes(pick.seat)) used.push(pick.seat);
        if (i < order.length - 1) t = slotFrom(t, SS);
      }
      notes.push(`${nB} links in order on one run slot`);
      return { minutes: t, tokens, builders: 1, seats: used, notes };
    }

    // fleet and hybrid: jobs on parallel lanes, then QA and the steward
    const strong = new Set(coupling.shared.filter((u) => u && STRONG.includes(u.kind)).flatMap((u) => (Array.isArray(u.parts) ? u.parts : []).map(Number)));
    const found = mode === 'hybrid' ? builders.filter((p) => strong.has(p.n)) : [];
    if (mode === 'hybrid' && found.length === nB) {
      const r = runMode('solo', unlimited);
      return { ...r, notes: ['the shared foundation covers every builder part: same as Solo', ...r.notes] };
    }
    if (mode === 'hybrid' && !found.length) {
      const r = runMode('fleet', unlimited);
      return { ...r, notes: ['no shared foundation: same as Fleet', ...r.notes] };
    }
    const rest = builders.filter((p) => !found.some((f) => f.n === p.n));
    const jobs = [];
    const fid = 'foundation';
    const inFound = (n) => found.some((f) => f.n === n);
    if (found.length) {
      const k = soloCost(found, couplingScore(found).score);
      const fdeps = [...new Set(found.flatMap((p) => deps.get(p.n) || []).filter((d) => !inFound(d) && rest.some((r) => r.n === d)).map(String))];
      jobs.push({ id: fid, deps: fdeps, minutes: k.m, tokens: k.t, builder: true });
    }
    const dependsOnFound = (n, seen = new Set()) => !seen.has(n) && (seen.add(n), (deps.get(n) || []).some((d) => inFound(d) || dependsOnFound(d, seen)));
    for (const p of rest) {
      const k = partCost(eOf(p), Fof(p));
      const ds = (deps.get(p.n) || []).filter((d) => rest.some((r) => r.n === d)).map(String);
      if (found.length && dependsOnFound(p.n)) ds.push(fid);
      jobs.push({ id: String(p.n), deps: ds, minutes: k.m, tokens: k.t, builder: true });
    }
    const buildIds = jobs.map((j) => j.id);
    const qaParts = parts.filter((p) => p.kind === 'qa');
    const mergeParts = parts.filter((p) => p.kind === 'merge');
    const qa = qaParts.length ? qaParts.map((p) => ({ id: `qa${p.n}`, ...otherCost(p) })) : [{ id: 'qa', m: C.qaMinutes, t: C.qaTokens }];
    for (const q of qa) jobs.push({ id: q.id, deps: buildIds, minutes: q.m, tokens: q.t, builder: false });
    const cR = found.length ? couplingScore(rest).score : c;
    const nPar = rest.length;
    // conflict: every pair of parallel builder parts that share a file, design system or module and can
    // run at the same time (neither depends on the other); coupling given without shared: every pair
    const anc = (n, seen = new Set()) => { for (const d of deps.get(n) || []) if (!seen.has(d)) { seen.add(d); anc(d, seen); } return seen; };
    const units = isObj(input.coupling) && !Array.isArray(input.coupling.shared) ? null : coupling.shared.filter((u) => u && STRONG.includes(u.kind) && Array.isArray(u.parts));
    let pairs = 0;
    for (const [i, a] of rest.entries()) for (const b of rest.slice(i + 1)) {
      if (anc(a.n).has(b.n) || anc(b.n).has(a.n)) continue;
      if (!units || units.some((u) => u.parts.map(Number).includes(a.n) && u.parts.map(Number).includes(b.n))) pairs++;
    }
    const lanes = Math.max(1, Math.min(S.k0 || 1, nPar, withBudget || 1));
    const pairsRun = nPar > 1 ? pairs * Math.min(1, (lanes - 1) / (nPar - 1)) : 0;
    // coupled work (above 0.5) is priced end to end: the rework a split causes, not only its own wall
    const conflictM = (cR > COUPLED ? C.coupledConflictMinutes : C.conflictMinutes) * cR * cR * pairsRun;
    const merges = mergeParts.length ? mergeParts.map((p) => ({ id: `merge${p.n}`, ...otherCost(p) })) : [{ id: 'merge', m: C.mergeMinutes, t: C.mergeTokens }];
    merges.forEach((g, i) => jobs.push({ id: g.id, deps: [...buildIds, ...qa.map((q) => q.id)], minutes: g.m + (i === merges.length - 1 ? conflictM : 0), tokens: g.t + (i === merges.length - 1 ? C.tokensPerWorkMinute * conflictM : 0), builder: false }));
    const r = schedule(withPriority(jobs), seats, SS, Math.max(1, withBudget), CC);
    const tokens = jobs.reduce((s, j) => s + j.tokens, 0);
    if (found.length) notes.push(`foundation parts ${found.map((p) => p.n).join(', ')} on one seat, then ${nPar} part${nPar === 1 ? '' : 's'} in parallel`);
    else notes.push(`${nB} builder parts over ${Math.min(lanesCap, nB)} builders, critical path by dependsOn`);
    notes.push(`QA and steward after the builders; conflict ${r1(conflictM)} min (coupling ${Math.round(cR * 100) / 100}, ${pairs} coupled pair${pairs === 1 ? '' : 's'} that can run at once)`);
    return { minutes: r.end, tokens, builders: r.maxBuilders || 1, seats: r.seats, notes };
  };

  const initial = seatStates(input, C, nowMs);
  const modes = {};
  for (const mode of MODES) {
    const real = runMode(mode, false);
    const base = runMode(mode, true);
    const sc = C.scale?.[mode] || {};
    const sm = num(sc.minutes) ?? 1, st = num(sc.tokens) ?? 1;
    const minutes = real.minutes * sm, tokens = Math.round(real.tokens * st);
    const waitMinutes = Math.max(0, real.minutes - base.minutes) * sm;
    if (waitMinutes > 0.05) real.notes.push(`waits ${r1(waitMinutes)} min for the limit reset or a slot`);
    const budget = real.seats.reduce((s, name) => s + (initial.find((x) => x.seat === name)?.budget0 ?? 0), 0);
    const fits = tokens <= budget + 1e-6;
    if (!fits) real.notes.push(`needs ${tokens} tokens, ${Math.round(budget)} left before the limit reset`);
    modes[mode] = { minutes: r1(minutes), tokens, builders: real.builders, seats: real.seats, waitMinutes: r1(waitMinutes), fits, notes: real.notes };
  }
  return { workMinutes, coupling, modes };
}
