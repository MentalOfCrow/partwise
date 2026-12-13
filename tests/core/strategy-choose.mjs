#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Chooser tests: tools/lib/strategy/choose.mjs against the contract in its header, with stub deps
// (couplingScore, estimate, coeffs) that return hand-built objects in the contract shapes. Covers: the
// earliest fitting finish wins; a slower mode that fits beats a faster one that does not; coupling above
// 0.5 allows Fleet or Hybrid only when more than 25% faster than the better of Solo and Chain, Hybrid
// preferred over Fleet, 0.5 is not coupled (plus a seeded sweep); exact ties go to the fixed mode order and
// the slots keep the candidate's order; no fit picks the earliest with the wait and the limit reset time; valid
// and invalid overrides (by the user, by main, by nobody); every reason one line, at most 160 chars, no
// long dashes; same input gives the same output; choose.mjs imports neither coupling.mjs nor estimate.mjs, and only
// the two zone helpers of local-time.mjs. Section G runs under a made-up whole-hour zone set here through TZ: a reset
// reads as that zone's clock time and label, not offset zero's.
// Made-up values only: worker-8 and so on, seats A to E, made-up minute and token estimates, a made-up Etc zone built
// from pieces (no real place's zone is named in this file).
// Plain node, no packages, no server: node tests/core/strategy-choose.mjs [--keep]. choose.mjs reads the zone through
// local-time.mjs and config.mjs, so HQ_ENV points at this run's own scratch folder (removed at exit unless --keep)
// before it loads: config.mjs then runs on its defaults and never reads the user's config file. Exit code = failures.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = scratchDir('strategy-choose', { keep: () => process.argv.includes('--keep') });
process.env.HQ_ENV = path.join(SCRATCH, 'state');
process.env.HQ_REAL_ENV = ROOT;
const { choose, MODE_NAMES } = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'strategy', 'choose.mjs')).href);
// a made-up whole-hour zone `ahead` hours ahead of offset zero; the Etc names count the other way round
const madeUpZone = (ahead) => `${['Et', 'c/'].join('')}${['G', 'MT'].join('')}${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
const SRC = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'strategy', 'choose.mjs'), 'utf8');

// ---------- results ----------
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); return ok; }
function section(name, fn) { try { fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = (v) => JSON.stringify(v);

// ---------- fixtures in the contract shapes ----------
const NOW = '2026-10-14T18:00:00.000Z';   // section G's reset times count from 21:00, in its made-up zone
const at = (min) => new Date(Date.parse(NOW) + min * 60000).toISOString();
const MODES = ['solo', 'chain', 'pair', 'hybrid', 'fleet'];
// one cost model mode entry: M = { minutes, tokens, builders, seats, waitMinutes, fits, notes }
const M = (minutes, tokens, seats, fits = true, more = {}) => ({ minutes, tokens, builders: Math.max(1, seats.length), seats, waitMinutes: 0, fits, notes: [], ...more });
const parts = (n) => Array.from({ length: n }, (_, i) => ({ title: `part ${i + 1}`, files: [`tools/lib/m${i + 1}.mjs`] }));
const SEATS = [
  { seat: 'worker-8', pctLeft: 80, resetAt: at(300) },
  { seat: 'worker-14', pctLeft: 70, resetAt: at(300) },
  { seat: 'worker-10', pctLeft: 60, resetAt: at(300) },
  { seat: 'worker-16', pctLeft: 50, resetAt: at(300) },
];
const FOUR = SEATS.map((s) => s.seat);
// made-up estimates: Fleet fastest, Solo the runner up
const BASE = {
  solo: M(71, 900000, ['worker-8']),
  chain: M(80, 950000, ['worker-8', 'worker-14']),
  pair: M(90, 1300000, ['worker-8', 'worker-14']),
  hybrid: M(75, 1500000, FOUR),
  fleet: M(26, 1800000, FOUR),
};
const input = (more = {}) => ({ parts: parts(4), slots: { now: 4, forecast: [] }, seats: SEATS, now: NOW, ...more });

// stub deps: count calls and keep what the chooser passed in
function stub(modes, score = 0.12) {
  const log = { coupling: 0, estimate: 0, couplingParts: null, input: null, coeffs: null };
  return {
    log,
    coeffs: { tag: 'coeffs-v1' },
    couplingScore(p) { log.coupling++; log.couplingParts = p; return { score, shared: [], reasons: [`stub score ${score}`] }; },
    estimate(inp, coeffs) { log.estimate++; log.input = inp; log.coeffs = coeffs; return { workMinutes: 120, coupling: inp.coupling, modes: JSON.parse(JSON.stringify(modes)) }; },
  };
}
const REASONS = [];   // every result's reason, checked together at the end
function run(inp, deps) { const r = choose(inp, deps); REASONS.push({ r, inp }); return r; }
const RULE = (s) => `coupling ${s} > 0.5: coupled work is split only when it beats Solo and Chain by more than 25%`;
const PREFER = (s) => `coupling ${s} > 0.5: Hybrid is preferred over Fleet for coupled work`;

// ---------- A. contract, purity, source ----------
section('contract', () => {
  check('MODE_NAMES maps the five modes to their display names', same(MODE_NAMES, { solo: 'Solo', chain: 'Chain', pair: 'Pair', hybrid: 'Hybrid', fleet: 'Fleet' }), show(MODE_NAMES));
  check('choose is a function of (input, deps)', typeof choose === 'function' && choose.length === 2);
  const importLines = SRC.split(/\r?\n/).filter((l) => /^\s*import\b/.test(l) || /\bimport\s*\(/.test(l) || /\brequire\s*\(/.test(l));
  check('choose.mjs has no import of coupling.mjs or estimate.mjs', !/\bimport\b[^;]*['"][^'"]*(coupling|estimate)(\.mjs)?['"]/.test(SRC) && !/\bfrom\s*['"][^'"]*(coupling|estimate)/.test(SRC), importLines.join(' | '));
  check('choose.mjs imports only localClock and zoneLabel from ../local-time.mjs (no other module, no I/O of its own)', importLines.length === 1 && /^import \{ localClock, zoneLabel \} from '\.\.\/local-time\.mjs';\s*$/.test(importLines[0]), importLines.join(' | '));
  check('no clock reads, randomness or process state in choose.mjs', !/Date\.now|new Date\(\s*\)|Math\.random|process\.|performance\./.test(SRC));
  check('choose.mjs source has no em or en dash', !/[\u2013\u2014]/.test(SRC));
  const r = run(input(), stub(BASE));
  check('result has exactly the contract keys', same(Object.keys(r).sort(), ['candidates', 'coupling', 'mode', 'overridden', 'predicted', 'reason', 'seats']), show(Object.keys(r)));
  check('candidates has all five modes with minutes, tokens, fits, excluded', same(Object.keys(r.candidates), MODES) && MODES.every((m) => same(Object.keys(r.candidates[m]).sort(), ['excluded', 'fits', 'minutes', 'tokens'])), show(r.candidates));
  check('coupling is { score, reasons } and predicted is { minutes, tokens }', same(Object.keys(r.coupling).sort(), ['reasons', 'score']) && same(Object.keys(r.predicted).sort(), ['minutes', 'tokens']));
  check('candidates carry the cost model numbers', r.candidates.chain.minutes === 80 && r.candidates.chain.tokens === 950000 && r.candidates.chain.fits === true && r.candidates.chain.excluded === null, show(r.candidates.chain));
});

// ---------- B. coupling computed once and passed into the cost model ----------
section('coupling once', () => {
  const d = stub(BASE, 0.12);
  const inp = input({ override: null });
  const r = run(inp, d);
  check('no input.coupling: couplingScore runs exactly once, on the parts', d.log.coupling === 1 && d.log.couplingParts === inp.parts, `${d.log.coupling} calls`);
  check('estimate runs once with that coupling and deps.coeffs', d.log.estimate === 1 && d.log.input.coupling.score === 0.12 && d.log.coeffs === d.coeffs, show(d.log.input.coupling));
  check('estimate does not receive the override field', !('override' in d.log.input));
  check('result coupling is the computed score and reasons', r.coupling.score === 0.12 && same(r.coupling.reasons, ['stub score 0.12']), show(r.coupling));
  const d2 = stub(BASE, 0.9);
  const r2 = run(input({ coupling: { score: 0.3, shared: [{ key: 'a.css', kind: 'file', parts: [1, 2] }], reasons: ['given'] } }), d2);
  check('input.coupling present: couplingScore is not called', d2.log.coupling === 0);
  check('the given coupling goes to estimate and into the result', d2.log.input.coupling.score === 0.3 && r2.coupling.score === 0.3 && same(r2.coupling.reasons, ['given']), show(r2.coupling));
});

// ---------- C. earliest fitting finish wins ----------
section('earliest fitting', () => {
  const r = run(input(), stub(BASE));
  check('C1 Fleet (26 min) beats Hybrid, Solo, Chain and Pair', r.mode === 'fleet' && r.overridden === false, r.mode);
  check('predicted is the chosen mode\'s numbers', r.predicted.minutes === 26 && r.predicted.tokens === 1800000, show(r.predicted));
  check('reason matches the contract example', r.reason === 'Fleet: 4 independent parts (coupling 0.12), 4 slots, ~26 min vs Solo ~71 min', r.reason);
  check('seats are the Fleet seats in the candidate\'s order', same(r.seats, ['worker-8', 'worker-14', 'worker-10', 'worker-16']), show(r.seats));
  const r2 = run(input(), stub({ ...BASE, chain: M(50, 950000, ['worker-8']), fleet: M(60, 1800000, FOUR) }, 0.3));
  check('Chain at 50 min beats Fleet at 60 and Solo at 71', r2.mode === 'chain' && r2.predicted.minutes === 50, r2.mode);
  check('reason names mode, coupling, minutes and runner up', r2.reason === 'Chain: 4 parts (coupling 0.30), 4 slots, ~50 min vs Fleet ~60 min', r2.reason);
});

// ---------- D. a slower mode that fits beats a faster one that does not ----------
section('fits first', () => {
  const modes = { ...BASE, fleet: M(26, 3000000, FOUR, false), hybrid: M(30, 2800000, FOUR, false) };
  const r = run(input(), stub(modes));
  check('Solo (71, fits) beats Fleet (26) and Hybrid (30) that do not fit', r.mode === 'solo' && r.predicted.minutes === 71, r.mode);
  check('the faster mode that does not fit is the runner up, marked over budget', r.reason === 'Solo: 4 independent parts (coupling 0.12), 4 slots, ~71 min vs Fleet ~26 min (over budget)', r.reason);
  check('candidates show fleet as not fitting and not excluded', r.candidates.fleet.fits === false && r.candidates.fleet.excluded === null, show(r.candidates.fleet));
});

// ---------- E. coupling above 0.5: split only past a 25% gain, Hybrid before Fleet ----------
section('coupling rule', () => {
  // Solo 71 is the better sequential mode: a parallel mode must come in under 0.75 x 71 = 53.25 min
  const fast = { ...BASE, hybrid: M(30, 1500000, FOUR) };   // Fleet 26 and Hybrid 30: both qualify, both fit
  const r = run(input(), stub(fast, 0.51));
  check('coupling 0.51, Fleet and Hybrid both > 25% faster than Solo: Hybrid, preferred over the faster Fleet', r.mode === 'hybrid', r.mode);
  check('coupling 0.51: Fleet excluded as Hybrid is preferred, Hybrid open', r.candidates.fleet.excluded === PREFER('0.51') && r.candidates.hybrid.excluded === null, show(r.candidates.fleet));
  check('coupling 0.51: solo, chain and pair stay open', ['solo', 'chain', 'pair'].every((m) => r.candidates[m].excluded === null));
  check('coupling 0.51: reason says coupled and by how much it beats Solo and Chain', r.reason === 'Hybrid: 4 coupled parts (coupling 0.51), 4 slots, ~30 min vs Solo ~71 min, beats Solo and Chain by 58%', r.reason);
  const slow = { ...BASE, hybrid: M(60, 1500000, FOUR), fleet: M(54, 1800000, FOUR) };   // 54 and 60: neither under 53.25
  const r62 = run(input(), stub(slow, 0.62));
  check('coupling 0.62, Fleet only 24% faster: no split, Solo, both excluded with the rule text', r62.mode === 'solo' && r62.candidates.fleet.excluded === RULE('0.62') && r62.candidates.hybrid.excluded === RULE('0.62'), r62.candidates.fleet.excluded);
  check('coupling 0.62 without a split: reason says no parallel split', r62.reason === 'Solo: 4 coupled parts (coupling 0.62), 4 slots, ~71 min vs Chain ~80 min, no parallel split', r62.reason);
  const r50 = run(input(), stub(slow, 0.5));
  check('coupling exactly 0.5 is not coupled: the fastest (Fleet 54) wins, nothing excluded', r50.mode === 'fleet' && r50.candidates.fleet.excluded === null && r50.candidates.hybrid.excluded === null, r50.mode);
  const r501 = run(input(), stub(slow, 0.501));
  check('coupling 0.501 is coupled and never reads as 0.50', r501.mode === 'solo' && r501.candidates.fleet.excluded === RULE('0.501'), r501.candidates.fleet.excluded);
  const edge = run(input(), stub({ ...slow, fleet: M(53.25, 1800000, FOUR), hybrid: M(53.2, 1500000, FOUR) }, 0.7));
  check('exactly 25% faster does not qualify, just more does: Hybrid 53.2 open, Fleet 53.25 excluded', edge.mode === 'hybrid' && edge.candidates.fleet.excluded === RULE('0.70') && edge.candidates.hybrid.excluded === null, show(edge.candidates));
  const fleetOnly = run(input(), stub({ ...slow, fleet: M(40, 1800000, FOUR) }, 0.7));
  check('only Fleet qualifies (Hybrid 60 does not): Fleet allowed and chosen', fleetOnly.mode === 'fleet' && fleetOnly.candidates.hybrid.excluded === RULE('0.70') && fleetOnly.candidates.fleet.excluded === null, show(fleetOnly.candidates));
  const chainBest = run(input(), stub({ ...fast, solo: M(120, 900000, ['worker-8']), chain: M(40, 950000, ['worker-8']) }, 0.7));
  check('the gate uses the better of Solo and Chain (Chain 40: threshold 30, Hybrid 30 and Fleet 26)', chainBest.mode === 'fleet' && chainBest.candidates.hybrid.excluded === RULE('0.70'), `${chainBest.mode} ${show(chainBest.candidates.hybrid)}`);
  const onlyFleetFits = { solo: M(200, 1e6, ['worker-8'], false), chain: M(220, 1e6, ['worker-8'], false), pair: M(240, 1e6, ['worker-8'], false), hybrid: M(40, 1e6, FOUR, false), fleet: M(30, 1e6, FOUR) };
  const rFits = run(input(), stub(onlyFleetFits, 0.7));
  check('both qualify but only Fleet fits: Fleet allowed and chosen', rFits.mode === 'fleet' && rFits.candidates.fleet.excluded === null, show(rFits.candidates.fleet));
  const noSeq = run(input(), stub({ hybrid: M(30, 1e6, FOUR), fleet: M(26, 1e6, FOUR), pair: M(90, 1e6, FOUR) }, 0.7));
  check('no Solo or Chain estimate: nothing to beat, the never-split rule holds (Pair)', noSeq.mode === 'pair' && noSeq.candidates.fleet.excluded === RULE('0.70'), noSeq.mode);
  const rIn = run(input({ coupling: { score: 0.8, shared: [], reasons: ['one design system'] } }), stub(slow, 0.1));
  check('a given input.coupling above 0.5 is gated too', rIn.mode === 'solo' && rIn.candidates.fleet.excluded === RULE('0.80'), rIn.mode);

  // seeded sweep: random times, fits and scores; above 0.5 a parallel pick is more than 25% faster than
  // the better of Solo and Chain and is Fleet only when Hybrid did not qualify or did not fit while Fleet
  // did; the pick is the fastest fitting open mode or, with no fit, the earliest
  let seed = 20261014;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  let badSplit = 0, badPick = 0, splits = 0, cases = 0;
  for (let i = 0; i < 400; i++) {
    const modes = {};
    for (const m of MODES) modes[m] = M(Math.round(5 + rnd() * 300), Math.round(rnd() * 3e6), m === 'solo' ? ['worker-8'] : FOUR, rnd() < 0.6, { waitMinutes: Math.round(rnd() * 120) });
    const score = i % 2 ? 0.5 + 0.001 + rnd() * 0.499 : rnd() * 0.5;
    const r = choose(input(), stub(modes, score));
    cases++;
    const seq = Math.min(modes.solo.minutes, modes.chain.minutes);
    const q = (m) => modes[m].minutes < 0.75 * seq;
    let open = MODES;
    if (score > 0.5) {
      open = MODES.filter((m) => !['hybrid', 'fleet'].includes(m) || q(m));
      if (q('hybrid') && q('fleet') && (modes.hybrid.fits || !modes.fleet.fits)) open = open.filter((m) => m !== 'fleet');
      if (r.mode === 'fleet' || r.mode === 'hybrid') { splits++; if (!q(r.mode) || (r.mode === 'fleet' && q('hybrid') && (modes.hybrid.fits || !modes.fleet.fits))) badSplit++; }
    }
    const fitting = open.filter((m) => modes[m].fits);
    if (fitting.length) {
      const best = Math.min(...fitting.map((m) => modes[m].minutes));
      if (!modes[r.mode].fits || modes[r.mode].minutes !== best || !open.includes(r.mode)) badPick++;
    } else if (modes[r.mode].minutes !== Math.min(...open.map((m) => modes[m].minutes))) badPick++;
  }
  check(`sweep of ${cases} cases: coupled work splits only past the 25% gain, Hybrid before Fleet (${splits} coupled splits seen)`, badSplit === 0 && splits > 0, `${badSplit} bad`);
  check(`sweep of ${cases} cases: pick is the fastest fitting open mode or, with no fit, the earliest`, badPick === 0, `${badPick} bad`);
});

// ---------- F. ties and slot order ----------
section('ties and slot order', () => {
  const TS = [{ seat: 'A', pctLeft: 50, resetAt: at(300) }, { seat: 'B', pctLeft: 60, resetAt: at(30) }];
  const modes = (chainMin) => ({ solo: M(100, 1e6, ['A']), chain: M(chainMin, 1e6, ['B']), pair: M(140, 1e6, ['A']), hybrid: M(150, 1e6, ['A', 'B'], false), fleet: M(160, 1e6, ['A', 'B'], false) });
  const r = run(input({ seats: TS, slots: { now: 2 } }), stub(modes(103), 0.3));
  check('F1 a slower fitting mode never wins (103 vs 100 min): the faster Solo wins', r.mode === 'solo' && same(r.seats, ['A']), `${r.mode} ${show(r.seats)}`);
  check('F2 the reason names the faster mode and the runner up, no slot window', r.reason === 'Solo: 4 parts (coupling 0.30), 2 slots, ~100 min vs Chain ~103 min', r.reason);
  const rTie = run(input({ seats: TS, slots: { now: 2 } }), stub(modes(100), 0.3));
  check('F3 an exact tie (100 vs 100 min) goes to the fixed mode order: Solo before Chain', rTie.mode === 'solo', rTie.mode);
  const rNoNow = run(input({ seats: TS, slots: { now: 2 }, now: undefined }), stub(modes(103), 0.3));
  check('F4 without input.now: the fastest wins, no throw', rNoNow.mode === 'solo', rNoNow.mode);
  const om = { solo: M(300, 1e6, ['A'], false), chain: M(300, 1e6, ['A'], false), pair: M(300, 1e6, ['A'], false), hybrid: M(90, 1e6, ['A'], false), fleet: M(40, 1e6, ['Z', 'A', 'B', 'A', 'C']) };
  const ro = run(input({ seats: TS, parts: parts(6), slots: { now: 5 } }), stub(om, 0.1));
  check('F5 slot order: the candidate\'s own order, a slot listed twice comes once', same(ro.seats, ['Z', 'A', 'B', 'C']), show(ro.seats));
});

// ---------- G. no candidate fits ----------
// Under a made-up zone 3 hours ahead of offset zero, set through TZ for this section only: NOW (18:00 at offset zero)
// is 21:00 there, so the resets at +90 and +120 min read 22:30 and 23:00. Its short name is not letters, so the label
// is 'local'.
const G_ZONE = madeUpZone(3);
section('no fit', () => {
  const tzWas = process.env.TZ;
  process.env.TZ = G_ZONE;
  try { noFit(); } finally { if (tzWas === undefined) delete process.env.TZ; else process.env.TZ = tzWas; }
});
function noFit() {
  const NS = [{ seat: 'A', pctLeft: 2, resetAt: at(90) }, { seat: 'B', pctLeft: 1, resetAt: at(120) }];
  const modes = {
    solo: M(200, 1e6, ['A'], false, { waitMinutes: 90 }),
    chain: M(260, 1e6, ['B'], false, { waitMinutes: 120 }),
    pair: M(300, 1e6, ['A', 'B'], false, { waitMinutes: 120 }),
    hybrid: M(170, 1e6, ['A', 'B'], false, { waitMinutes: 90 }),
    fleet: M(150, 1e6, ['A', 'B'], false, { waitMinutes: 90 }),
  };
  const r = run(input({ seats: NS, slots: { now: 2 } }), stub(modes, 0.62));
  check('nothing fits: the earliest open mode (Solo 200, Fleet and Hybrid excluded) wins', r.mode === 'solo' && r.predicted.minutes === 200, r.mode);
  check('reason names the wait and the limit reset as HH:MM in the made-up zone with its label (21:00 + 90 min = 22:30 local)', r.reason === 'Solo: nothing fits the budget now, waits ~90 min for the limit reset at 22:30 local (coupling 0.62), ~200 min vs Chain ~260 min, no parallel split', r.reason);
  check('the time is the made-up zone\'s time, not UTC (19:30)', !r.reason.includes('19:30') && r.reason.includes('the limit reset at 22:30 local'), r.reason);
  const r2 = run(input({ seats: NS, slots: { now: 2 } }), stub({ ...modes, chain: M(180, 1e6, ['B'], false, { waitMinutes: 120 }) }, 0.2));
  check('coupling 0.2 keeps Fleet open: Fleet 150 is the earliest and wins', r2.mode === 'fleet', r2.mode);
  const r3 = run(input({ seats: NS, slots: { now: 2 } }), stub({ ...modes, chain: M(180, 1e6, ['B'], false, { waitMinutes: 120 }) }, 0.62));
  check('with Fleet excluded, Chain 180 (waits 120) beats Solo 200 (waits 90)', r3.mode === 'chain' && /waits ~120 min for the limit reset at 23:00 local/.test(r3.reason), r3.reason);
  const r4 = run(input({ seats: NS, slots: { now: 2 } }), stub({ ...modes, solo: M(200, 1e6, ['A'], false, { waitMinutes: 0 }) }, 0.62));
  check('no wait figure: names the earliest limit reset the reading gave', r4.mode === 'solo' && r4.reason.includes('next is the limit reset at 22:30 local'), r4.reason);
  const r5 = run(input({ seats: [], slots: { now: 2 } }), stub(modes, 0.62));
  check('no reset known: falls back to now + wait', r5.reason.includes('the limit reset at 22:30 local'), r5.reason);
}

// ---------- H. override ----------
section('override', () => {
  // Solo 30: Fleet 26 is not more than 25% faster, so coupled work at 0.62 stays unsplit
  const d = stub({ ...BASE, solo: M(30, 900000, ['worker-8']) }, 0.62);
  const r = run(input({ override: { mode: 'fleet', by: 'user' } }), d);   // 'user': the by strategy/apply.mjs passes for the user
  check('override Fleet: mode fleet, overridden, its predicted numbers', r.mode === 'fleet' && r.overridden === true && r.predicted.minutes === 26 && r.predicted.tokens === 1800000, show(r));
  check('override reason says what Partwise would pick and the bypassed 0.5 rule', r.reason === 'Override by user: Fleet; Partwise would pick Solo (~30 min); bypasses the coupling 0.62 > 0.5 rule', r.reason);
  check('override keeps the truthful candidates (fleet still marked excluded)', r.candidates.fleet.excluded === RULE('0.62'));
  check('override seats are that mode\'s seats in the candidate\'s order', same(r.seats, ['worker-8', 'worker-14', 'worker-10', 'worker-16']), show(r.seats));
  const r2 = run(input({ override: { mode: 'chain', by: 'main' } }), stub(BASE, 0.12));
  check('override without a bypass: plain reason', r2.mode === 'chain' && r2.overridden && r2.reason === 'Override by main: Chain; Partwise would pick Fleet (~26 min)' && r2.predicted.minutes === 80, r2.reason);
  const r3 = run(input({ override: { mode: 'solo' } }), stub(BASE, 0.12));
  check('override without by: named unknown', r3.reason === 'Override by unknown: Solo; Partwise would pick Fleet (~26 min)', r3.reason);
  const r4 = run(input({ override: null }), stub(BASE, 0.12));
  check('override null: automatic pick', r4.mode === 'fleet' && r4.overridden === false);
  for (const bad of [{ mode: 'swarm', by: 'user' }, { mode: 'Solo', by: 'user' }, { by: 'user' }, { mode: null }, 'fleet', 5]) {
    const db = stub(BASE);
    let err = null;
    try { choose(input({ override: bad }), db); } catch (e) { err = e; }
    check(`invalid override ${show(bad)} throws TypeError before any estimate`, err instanceof TypeError && db.log.estimate === 0 && db.log.coupling === 0, err ? err.message : 'no throw');
  }
});

// ---------- I. missing seats, slots, now; bad deps ----------
section('missing inputs', () => {
  const noSeats = { solo: M(60, 5e5, []), chain: M(70, 5e5, []), pair: M(80, 5e5, []), hybrid: M(90, 5e5, []), fleet: M(65, 5e5, []) };
  const d = stub(noSeats, 0.2);
  let r = null, err = null;
  try { r = run({ parts: parts(2), now: NOW }, d); } catch (e) { err = e; }
  check('no seats and no slots: no throw', !err && r && r.mode === 'solo', err ? err.message : r.mode);
  check('missing seats mean none and missing slots mean K = 1 in the estimate input', d.log.input && same(d.log.input.seats, []) && d.log.input.slots.now === 1 && same(d.log.input.slots.forecast, []), show(d.log.input && d.log.input.slots));
  check('reason says 1 slot', r && r.reason === 'Solo: 2 independent parts (coupling 0.20), 1 slot, ~60 min vs Fleet ~65 min', r && r.reason);
  const d3 = stub(noSeats, 0.2);
  run(input({ slots: { forecast: [{ at: at(60), k: 3 }] } }), d3);
  check('slots without now: K = 1, forecast passed on', d3.log.input.slots.now === 1 && d3.log.input.slots.forecast.length === 1);
  let r2 = null, err2 = null;
  try { r2 = run(undefined, stub(noSeats, 0)); } catch (e) { err2 = e; }
  check('input undefined: no throw, a mode comes back', !err2 && r2 && MODES.includes(r2.mode), err2 ? err2.message : '');
  let r3 = null, err3 = null;
  try { r3 = run(input(), { couplingScore: () => ({ score: 0.2, shared: [], reasons: [] }), estimate: () => ({}), coeffs: {} }); } catch (e) { err3 = e; }
  check('estimate returns no modes: Solo by default, no throw', !err3 && r3 && r3.mode === 'solo' && r3.predicted.minutes === null && MODES.every((m) => r3.candidates[m].excluded === 'no estimate'), err3 ? err3.message : r3 && r3.reason);
  for (const deps of [undefined, {}, { couplingScore: () => ({ score: 0 }) }, { estimate: () => ({}) }]) {
    let e = null;
    try { choose(input(), deps); } catch (x) { e = x; }
    check(`deps ${deps ? Object.keys(deps).join('+') || 'empty' : 'missing'} throws TypeError`, e instanceof TypeError, e ? e.message : 'no throw');
  }
});

// ---------- J. reasons: one line, at most 160 chars, no long dashes ----------
section('reason rules', () => {
  const long = 'seat-with-a-very-long-name\u2014that-has-an-em-dash\u2013and-an-en-dash-and-goes-on-and-on-and-on';   // the dashes as escapes, so this file holds none
  const LS = [{ seat: long, pctLeft: 90, resetAt: at(20) }, { seat: 'A', pctLeft: 10, resetAt: at(400) }];
  const lm = { solo: M(100, 1e6, ['A']), chain: M(98, 1e6, [long]), pair: M(9999.4, 1e6, [long]), hybrid: M(150, 1e6, [long]), fleet: M(160, 1e6, [long]) };
  const r = run(input({ seats: LS, parts: parts(40), slots: { now: 12 } }), stub(lm, 0.55));
  check('long seat name with dashes: reason still fits the rules', r.mode === 'chain' && r.reason.length <= 160, `${r.reason.length}: ${r.reason}`);
  const r2 = run(input({ override: { mode: 'fleet', by: 'main\nwith a newline \u2014 and an em dash and a very very long name that keeps going' } }), stub(BASE, 0.99));
  check('override by with newline and dash: one line, capped', !/[\r\n]/.test(r2.reason) && r2.reason.length <= 160, r2.reason);
  let bad = 0;
  for (const { r: x, inp } of REASONS) {
    const auto = !x.overridden;
    const ok = typeof x.reason === 'string' && x.reason.length > 0 && x.reason.length <= 160 && !/[\r\n]/.test(x.reason) && !/[\u2012-\u2015\u2212]/.test(x.reason)
      && (auto ? x.reason.startsWith(`${MODE_NAMES[x.mode]}:`) : x.reason.startsWith('Override by '))
      && x.reason.includes(auto ? 'coupling' : 'Partwise would pick')
      && (!auto || x.predicted.minutes === null || x.reason.includes(`~${Math.round(x.predicted.minutes)} min`));
    if (!ok) { bad++; console.log(`      bad reason: ${show(x.reason)} for ${show(inp && inp.override)}`); }
  }
  check(`all ${REASONS.length} reasons: one line, 1 to 160 chars, no em or en dash, name the mode, coupling and minutes`, bad === 0, `${bad} bad`);
});

// ---------- K. deterministic and pure ----------
section('determinism', () => {
  const inp = input({ seats: [{ seat: 'A', pctLeft: 50, resetAt: at(300) }, { seat: 'B', pctLeft: 60, resetAt: at(30) }] });
  const before = JSON.stringify(inp);
  const modes = { solo: M(100, 1e6, ['A']), chain: M(103, 1e6, ['B']), pair: M(140, 1e6, ['A', 'B']), hybrid: M(150, 1e6, ['A', 'B'], false), fleet: M(90, 1e6, ['A', 'B'], false) };
  const a = choose(inp, stub(modes, 0.3));
  const b = choose(inp, stub(modes, 0.3));
  check('same input gives the same output', same(a, b), `${show(a)}\n  vs ${show(b)}`);
  check('the input is not changed', JSON.stringify(inp) === before);
  const c = choose(JSON.parse(before), stub(modes, 0.3));
  check('a structural copy of the input gives the same output', same(a, c));
});

console.log(`\nstrategy-choose: ${pass} pass, ${fail} fail`);
process.exit(fail);
