// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Strategy chooser.
// Picks how HQ runs one task: Solo, Chain, Pair, Hybrid or Fleet. Rule: the earliest expected finish
// whose token need fits the budget left before the limit reset; exact ties go to the fixed mode order; an
// override from the user or main wins and says what HQ would have picked. Coupled work (coupling above 0.5) is split across parallel builders only when Fleet or Hybrid
// is expected to beat the better of Solo and Chain by more than 25% (the cost model prices coupled
// parallel work end to end, rework included); otherwise Fleet and Hybrid are excluded. When both
// qualify, Hybrid (one seat builds the shared foundation, then the leaves fan out) is preferred and
// Fleet is excluded, unless only Fleet fits the budget.
//
//   choose(input, deps) -> { mode, seats, reason, overridden, coupling: { score, reasons },
//                            predicted: { minutes, tokens }, candidates: { <mode>: { minutes, tokens, fits, excluded } } }
//   deps  = { couplingScore, estimate, coeffs } from the caller (the coupling score and the cost model
//           live in their own modules, coupling.mjs and estimate.mjs; this file imports neither)
//   input = the cost model's input ({ parts, coupling?, workMinutes?, slots, seats, overhead?, now })
//           plus an optional override: { mode, by }
//
// Pure: no I/O of its own, no clock (time comes from input.now), same input in the same zone gives the same output.
// The one import is ../local-time.mjs: a reset in the reason reads as a clock time in the user's zone (the timeZone
// config key, else the process zone) with that zone's label. Missing seats mean none and missing slots mean K = 1;
// only bad deps or an override naming an unknown mode throw.
import { localClock, zoneLabel } from '../local-time.mjs';

const MODES = ['solo', 'chain', 'pair', 'hybrid', 'fleet'];   // same order as the cost model's MODES
export const MODE_NAMES = Object.freeze({ solo: 'Solo', chain: 'Chain', pair: 'Pair', hybrid: 'Hybrid', fleet: 'Fleet' });

const COUPLING_MAX = 0.5;                  // above this, parallel builders only past the split gain
const SPLIT_GAIN = 0.25;                   // coupled work splits only when more than 25% faster than Solo and Chain
const PARALLEL = new Set(['hybrid', 'fleet']);
const SEQUENTIAL = ['solo', 'chain'];
const REASON_MAX = 160;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clean = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[‒-―−]/g, '-').replace(/ {2,}/g, ' ').trim();
const mins = (m) => String(Math.round(m));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// 0.62 -> "0.62"; a score just above 0.5 never reads as "0.50"
function fmtScore(s) {
  let t = s.toFixed(2);
  if (s > COUPLING_MAX && Number(t) <= COUPLING_MAX) t = s.toFixed(3);
  return t;
}

// 'HH:MM <label>' in the user's zone for a time in ms: '01:00 UTC', '22:30 local'
const resetClock = (ms) => `${localClock(ms)} ${zoneLabel(ms)}`;

function normCoupling(c) {
  if (typeof c === 'number') c = { score: c };
  const o = c && typeof c === 'object' ? c : {};
  const score = Math.min(1, Math.max(0, num(Number(o.score)) ?? 0));
  return {
    score,
    shared: Array.isArray(o.shared) ? o.shared : [],
    reasons: Array.isArray(o.reasons) ? o.reasons.map((r) => String(r)) : [],
  };
}

// The candidate's run slots in its own order, each once.
function slotRows(ids) {
  const seen = new Set();
  const rows = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const s = typeof id === 'string' ? id : id?.seat;
    if (typeof s !== 'string' || !s || seen.has(s)) continue;
    seen.add(s);
    rows.push({ seat: s });
  }
  return rows;
}

// Earliest minutes; exact ties to the fixed mode order.
function byMinutes(a, b) { return a.minutes - b.minutes || a.order - b.order; }

function partsPhrase(n, score) {
  if (!n) return 'the work';
  const kind = score > COUPLING_MAX ? 'coupled ' : score <= 0.25 ? 'independent ' : '';
  return `${n} ${kind}part${n === 1 ? '' : 's'}`;
}

// First variant that fits in 160 chars, cleaned to one line without long dashes.
function fit(variants) {
  for (const v of variants) { const c = clean(v); if (c.length <= REASON_MAX) return c; }
  return clean(variants.at(-1)).slice(0, REASON_MAX).trim();
}

// The no-fit wait: the limit reset it ends on is now + wait, else the earliest reset the limit reading gave.
function waitPhrase(c, nowMs, readings) {
  const wait = num(c.waitMinutes);
  const resets = readings.map((s) => Date.parse(s?.resetAt ?? '')).filter((t) => Number.isFinite(t) && nowMs !== null && t > nowMs);
  let at = null;
  if (wait !== null && wait > 0 && nowMs !== null) at = nowMs + wait * 60000;
  else if (resets.length) at = Math.min(...resets);
  const when = at === null ? 'the limit reset (time unknown)' : `the limit reset at ${resetClock(at)}`;
  return wait !== null && wait > 0 ? `nothing fits the budget now, waits ~${mins(wait)} min for ${when}` : `nothing fits the budget now, next is ${when}`;
}

export function choose(input, deps) {
  if (!deps || typeof deps.couplingScore !== 'function' || typeof deps.estimate !== 'function') {
    throw new TypeError('choose(input, deps): deps.couplingScore and deps.estimate are required functions');
  }
  const src = input && typeof input === 'object' ? input : {};
  const override = src.override ?? null;
  if (override !== null && (typeof override !== 'object' || !MODES.includes(override.mode))) {
    throw new TypeError(`choose: override mode must be one of ${MODES.join(', ')}`);
  }

  // inputs for the cost model: coupling computed once here, missing seats or slots mean none and K = 1
  const parts = Array.isArray(src.parts) ? src.parts : [];
  const seats = Array.isArray(src.seats) ? src.seats : [];
  const slotsIn = src.slots && typeof src.slots === 'object' ? src.slots : {};
  const K = num(slotsIn.now) ?? 1;
  const slots = { ...slotsIn, now: K, forecast: Array.isArray(slotsIn.forecast) ? slotsIn.forecast : [] };
  const coupling = normCoupling(src.coupling != null ? src.coupling : deps.couplingScore(parts));
  const { override: _drop, ...rest } = src;
  const est = deps.estimate({ ...rest, parts, seats, slots, coupling }, deps.coeffs) || {};
  const estModes = est.modes && typeof est.modes === 'object' ? est.modes : {};

  const nowMs = Number.isFinite(Date.parse(src.now ?? '')) ? Date.parse(src.now) : null;

  const score = coupling.score;
  const scoreText = fmtScore(score);
  const coupled = score > COUPLING_MAX;
  const ruleText = `coupling ${scoreText} > ${COUPLING_MAX}: coupled work is split only when it beats Solo and Chain by more than ${Math.round(SPLIT_GAIN * 100)}%`;
  const preferText = `coupling ${scoreText} > ${COUPLING_MAX}: Hybrid is preferred over Fleet for coupled work`;

  // one row per mode, in the fixed order
  const rows = MODES.map((mode, order) => {
    const m = estModes[mode] && typeof estModes[mode] === 'object' ? estModes[mode] : null;
    const minutes = num(m?.minutes);
    return {
      mode, order, minutes, tokens: num(m?.tokens), fits: m?.fits === true, excluded: !m || minutes === null ? 'no estimate' : null,
      waitMinutes: m?.waitMinutes, rows: slotRows(m?.seats),
    };
  });
  // coupled work: a parallel mode qualifies only when more than SPLIT_GAIN faster than the better of
  // Solo and Chain (no sequential estimate: none qualifies); Hybrid wins over Fleet when both qualify
  const seqBest = Math.min(...rows.filter((r) => SEQUENTIAL.includes(r.mode) && r.excluded === null).map((r) => r.minutes));
  if (coupled) {
    const qualifies = (r) => r.excluded === null && Number.isFinite(seqBest) && r.minutes < (1 - SPLIT_GAIN) * seqBest;
    const hybrid = rows.find((r) => r.mode === 'hybrid'), fleet = rows.find((r) => r.mode === 'fleet');
    const hq = qualifies(hybrid), fq = qualifies(fleet);
    if (!hq && hybrid.excluded === null) hybrid.excluded = ruleText;
    if (!fq && fleet.excluded === null) fleet.excluded = ruleText;
    else if (fq && hq && (hybrid.fits || !fleet.fits)) fleet.excluded = preferText;
  }
  const candidates = {};
  for (const r of rows) candidates[r.mode] = { minutes: r.minutes, tokens: r.tokens, fits: r.fits, excluded: r.excluded };

  // automatic pick
  const open = rows.filter((r) => r.excluded === null);
  const fitting = open.filter((r) => r.fits).sort(byMinutes);
  let auto = null;
  if (fitting.length) auto = fitting[0];
  else if (open.length) auto = [...open].sort(byMinutes)[0];

  const result = (row, reason, overridden) => ({
    mode: row ? row.mode : 'solo',
    seats: row ? row.rows.map((r) => r.seat) : [],
    reason,
    overridden,
    coupling: { score, reasons: [...coupling.reasons] },
    predicted: { minutes: row ? row.minutes : null, tokens: row ? row.tokens : null },
    candidates,
  });

  const autoText = auto ? `${MODE_NAMES[auto.mode]} (~${mins(auto.minutes)} min)` : 'nothing (no estimate)';

  if (override !== null) {
    const row = rows.find((r) => r.mode === override.mode);
    const by = clean(override.by).slice(0, 40) || 'unknown';
    const head = `Override by ${by}: ${MODE_NAMES[row.mode]}; Partwise would pick ${autoText}`;
    const bypass = coupled && PARALLEL.has(row.mode) && (row.excluded === ruleText || row.excluded === preferText) ? `; bypasses the coupling ${scoreText} > ${COUPLING_MAX} rule` : '';
    return result(row, fit([head + bypass, head]), true);
  }

  if (!auto) {
    // the cost model gave no usable mode: one seat is the safe default
    return result(null, fit([`Solo: no usable mode estimate (coupling ${scoreText}), one seat by default`]), false);
  }

  const name = MODE_NAMES[auto.mode];
  const runner = open.filter((r) => r !== auto).sort(byMinutes)[0] || null;
  const vs = runner ? ` vs ${MODE_NAMES[runner.mode]} ~${mins(runner.minutes)} min${auto.fits && !runner.fits ? ' (over budget)' : ''}` : '';
  const slotText = plural(K, 'slot');
  const extras = [];
  if (coupled && PARALLEL.has(auto.mode)) extras.push(`beats Solo and Chain by ${Math.round((1 - auto.minutes / seqBest) * 100)}%`);
  else if (coupled) extras.push('no parallel split');
  const tail = extras.length ? `, ${extras.join(', ')}` : '';
  const what = partsPhrase(parts.length, score);

  let reason;
  if (auto.fits) {
    reason = fit([
      `${name}: ${what} (coupling ${scoreText}), ${slotText}, ~${mins(auto.minutes)} min${vs}${tail}`,
      `${name}: ${what} (coupling ${scoreText}), ${slotText}, ~${mins(auto.minutes)} min${vs}`,
      `${name}: coupling ${scoreText}, ~${mins(auto.minutes)} min${vs}`,
    ]);
  } else {
    const wait = waitPhrase(auto, nowMs, seats);
    reason = fit([
      `${name}: ${wait} (coupling ${scoreText}), ~${mins(auto.minutes)} min${vs}${tail}`,
      `${name}: ${wait} (coupling ${scoreText}), ~${mins(auto.minutes)} min${vs}`,
      `${name}: ${wait} (coupling ${scoreText}), ~${mins(auto.minutes)} min`,
    ]);
  }
  return result(auto, reason, false);
}
