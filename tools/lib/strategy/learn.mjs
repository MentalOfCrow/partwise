// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Strategy learning: predicted
// versus actual finish time and tokens per mode, and the cost model's per-mode scale adjusted by simple
// smoothing. Plain code, no model calls, no packages.
//
//   reconcile(env, { now }) -> { added: [outcome], coeffs: <file object> | null }
//     Every task whose newest decision line in <env>\runtime\strategy-history.jsonl has no outcome line
//     yet and whose tasks\<id>\task.json says done or failed gets one outcome line:
//       {"type":"outcome","time":ISO,"task":id,"mode":m,"predicted":{minutes,tokens},
//        "actual":{"minutes":n,"tokens":n},"ratio":{"minutes":r,"tokens":r}}
//     actual minutes = decision time to the task's finish (its last ended part attempt, work or critic;
//     task.updated when no attempt ended); actual tokens = the planner's tokens plus every part attempt's
//     tokens (work and critic), read from parts\<n>\status.json.
//     Then updateCoeffs folds each outcome into <env>\runtime\strategy-coeffs.json (temp file + rename).
//     A second run adds nothing; broken lines and unreadable tasks are skipped.
//   recentDecisions(env, n = 20) -> decision lines newest first, each { ...decision, outcome } where
//     outcome is its outcome line or null (a task's outcome belongs to its newest decision only).
//   updateCoeffs(file, outcome, now) -> a new coeffs file object (pure): for outcome.mode,
//     scale.minutes and scale.tokens become old x ((1 - ALPHA) + ALPHA x actual / predicted), clamped to
//     SCALE_MIN..SCALE_MAX; version + 1, updated = now, samples[mode] + 1.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODES } from './estimate.mjs';

export const ALPHA = 0.3;
export const SCALE_MIN = 0.25;
export const SCALE_MAX = 4;
export const HISTORY_FILE = 'strategy-history.jsonl';
export const COEFFS_FILE = 'strategy-coeffs.json';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;
const rootOf = (env) => (env ? path.resolve(env) : process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : CODE_ROOT);
const isoOf = (now) => {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now ?? '');
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
};
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const pair = (o) => (isObj(o) ? { minutes: num(o.minutes), tokens: num(o.tokens) } : { minutes: null, tokens: null });

// ---------- history ----------

function validDecision(j) {
  return isObj(j) && j.type === 'decision' && typeof j.task === 'string' && ID_RE.test(j.task) && Number.isFinite(Date.parse(j.time)) && MODES.includes(j.mode);
}
function validOutcome(j) {
  return isObj(j) && j.type === 'outcome' && typeof j.task === 'string' && ID_RE.test(j.task) && Number.isFinite(Date.parse(j.time)) && MODES.includes(j.mode) && isObj(j.actual);
}

// Every well-formed line in file order; anything else (broken JSON, wrong shape) is skipped.
export function readHistory(env) {
  let text = '';
  try { text = fs.readFileSync(path.join(rootOf(env), 'runtime', HISTORY_FILE), 'utf8'); } catch { return { decisions: [], outcomes: [] }; }
  const decisions = [], outcomes = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (validDecision(j)) decisions.push(j);
    else if (validOutcome(j)) outcomes.push(j);
  }
  return { decisions, outcomes };
}

// task -> its newest decision (later lines win a tie)
function newestByTask(decisions) {
  const m = new Map();
  for (const d of decisions) { const cur = m.get(d.task); if (!cur || Date.parse(d.time) >= Date.parse(cur.time)) m.set(d.task, d); }
  return m;
}

// ---------- measuring a finished task ----------

// { status, finishMs, tokens } of tasks\<id>, or null when task.json cannot be read.
function measureTask(root, id) {
  const tdir = path.join(root, 'tasks', id);
  const task = readJson(path.join(tdir, 'task.json'));
  if (!isObj(task)) return null;
  let tokens = num(task.planner?.tokensUsed) ?? 0, finishMs = -Infinity;
  let ns = [];
  try { ns = fs.readdirSync(path.join(tdir, 'parts')).filter((d) => /^\d+$/.test(d)); } catch {}
  for (const n of ns) {
    const p = readJson(path.join(tdir, 'parts', n, 'status.json'));
    for (const a of Array.isArray(p?.attempts) ? p.attempts : []) {
      if (!a || (a.kind !== 'work' && a.kind !== 'critic')) continue;
      tokens += num(a.tokens) ?? 0;
      const end = Date.parse(a.ended ?? '');
      if (Number.isFinite(end) && end > finishMs) finishMs = end;
    }
  }
  if (!Number.isFinite(finishMs)) finishMs = Date.parse(task.updated ?? '');
  return { status: task.status, finishMs, tokens };
}

// ---------- the smoothing ----------

const defaultScale = () => Object.fromEntries(MODES.map((m) => [m, { minutes: 1, tokens: 1 }]));
const clampScale = (x) => Math.min(SCALE_MAX, Math.max(SCALE_MIN, x));

// A coeffs file object in the format loadCoeffs reads, whatever was on disk.
function normalizeFile(file) {
  const f = isObj(file) ? file : {};
  const coeffs = isObj(f.coeffs) ? JSON.parse(JSON.stringify(f.coeffs)) : {};
  const scale = defaultScale();
  for (const m of MODES) {
    const s = isObj(coeffs.scale?.[m]) ? coeffs.scale[m] : {};
    for (const k of ['minutes', 'tokens']) if (num(s[k]) !== null && s[k] > 0) scale[m][k] = clampScale(s[k]);
  }
  coeffs.scale = scale;
  const samples = Object.fromEntries(MODES.map((m) => [m, Math.max(0, Math.floor(num(f.samples?.[m]) ?? 0))]));
  return { version: Math.max(0, Math.floor(num(f.version) ?? 0)), updated: typeof f.updated === 'string' ? f.updated : null, coeffs, samples };
}

// Pure: the coeffs file object after one outcome. A dimension whose predicted or actual value is missing
// or not above 0 keeps its scale; an outcome with neither usable returns the file unchanged (normalized).
export function updateCoeffs(file, outcome, now = new Date().toISOString()) {
  const out = normalizeFile(file);
  const mode = outcome?.mode;
  if (!MODES.includes(mode)) return out;
  const pred = pair(outcome.predicted), act = pair(outcome.actual);
  let changed = false;
  for (const k of ['minutes', 'tokens']) {
    if (!(pred[k] > 0) || act[k] === null || act[k] < 0) continue;
    const old = out.coeffs.scale[mode][k];
    out.coeffs.scale[mode][k] = r3(clampScale(old * ((1 - ALPHA) + ALPHA * (act[k] / pred[k]))));
    changed = true;
  }
  if (!changed) return out;
  out.version += 1;
  out.updated = isoOf(now);
  out.samples[mode] += 1;
  return out;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// ---------- reconcile ----------

export function reconcile(env, { now } = {}) {
  const root = rootOf(env);
  const time = isoOf(now);
  const { decisions, outcomes } = readHistory(root);
  const seen = new Set(outcomes.map((o) => o.task));
  const added = [];
  for (const d of [...newestByTask(decisions).values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))) {
    if (seen.has(d.task)) continue;
    let m;
    try { m = measureTask(root, d.task); } catch { m = null; }
    if (!m || (m.status !== 'done' && m.status !== 'failed')) continue;
    const predicted = pair(d.predicted);
    const minutes = Number.isFinite(m.finishMs) ? r1(Math.max(0, (m.finishMs - Date.parse(d.time)) / 60000)) : null;
    const actual = { minutes, tokens: Math.round(m.tokens) };
    const ratio = {
      minutes: predicted.minutes > 0 && minutes !== null ? r3(minutes / predicted.minutes) : null,
      tokens: predicted.tokens > 0 ? r3(actual.tokens / predicted.tokens) : null,
    };
    added.push({ type: 'outcome', time, task: d.task, mode: d.mode, predicted, actual, ratio });
    seen.add(d.task);
  }
  if (!added.length) return { added, coeffs: null };
  const runtime = path.join(root, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  // outcome lines first: a crash before the coeffs write loses one update instead of applying it twice
  fs.appendFileSync(path.join(runtime, HISTORY_FILE), added.map((o) => JSON.stringify(o) + '\n').join(''));
  let file = normalizeFile(readJson(path.join(runtime, COEFFS_FILE)));
  for (const o of added) file = updateCoeffs(file, o, time);
  writeAtomic(path.join(runtime, COEFFS_FILE), JSON.stringify(file, null, 2) + '\n');
  return { added, coeffs: file };
}

// ---------- recent decisions ----------

export function recentDecisions(env, n = 20) {
  const { decisions, outcomes } = readHistory(env);
  const newest = newestByTask(decisions);
  const outcomeOf = new Map();
  for (const o of outcomes) if (!outcomeOf.has(o.task)) outcomeOf.set(o.task, o);
  const limit = Math.max(0, Math.floor(num(n) ?? 20));
  return decisions
    .map((d, i) => ({ d, i }))
    .sort((a, b) => Date.parse(b.d.time) - Date.parse(a.d.time) || b.i - a.i)
    .slice(0, limit)
    .map(({ d }) => ({ ...d, outcome: newest.get(d.task) === d ? outcomeOf.get(d.task) ?? null : null }));
}
