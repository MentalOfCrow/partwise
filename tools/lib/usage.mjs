// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Limit readings for one sign-in per person, read only from what the CLI itself prints:
//   - rate_limit_event lines in a stream-json run (fromStream),
//   - the limit message and the result error text a run ends with (fromText),
//   - the rate_limits block of the statusline JSON on stdin (fromStatusline).
// Nothing else: no web page, no network, no child process, and no credential or sign-in file is ever read. Input is
// never logged. Imports Node built-ins plus fable-family.mjs (a leaf with no imports), so tools/statusline.mjs starts
// fast.
//
// Every reading lands in ONE file for the user's sign-in: <state>/runtime/limits/limits.json. A label (the run that
// saw the reading, such as worker-1) is kept on the reading for display only; it is never a file name, so readings
// recorded under different labels are one sign-in's readings.
// The file keeps session { pct, resetAt, windowStart, asOf, history } and weekly { "<key>": { pct, resetAt, asOf, type,
// source, model, history } }, plus lastModel, trackedSince, asOf (times ISO) and limit (the last limit message). Weekly
// is keyed by limit type, never by the run's model (weeklyKeyOf); an entry keyed another way is re-keyed on read.
// History is newest first, at most 12 readings.
//
// startHold(now) says whether a new run may start now, from the recorded readings only. It starts and stops nothing;
// the hold waits for the reset the CLI reported (or LIMIT_FALLBACK_MS when it reported none), never longer.
import fs from 'node:fs';
import path from 'node:path';
import { FABLE_WEEK_KEY, isFable, versionKeyOf } from './fable-family.mjs';   // a leaf with no imports

// ---------- where the file lives ----------
// The state folder, resolved like config.mjs's ENV (this module must not import config.mjs: config.mjs imports it
// through sched/models.mjs, and the statusline must start fast): HQ_ENV first; else the code root plus the stateDir
// key of config/partwise.local.json (default .partwise). Resolved per call, so a scratch HQ_ENV set after import wins.
const CODE_ROOT = path.resolve(import.meta.dirname, '..', '..');
function stateDirOf() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'config', 'partwise.local.json'), 'utf8'));
    const v = raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.stateDir === 'string' ? raw.stateDir.trim().slice(0, 400) : '';
    return v || '.partwise';
  } catch { return '.partwise'; }
}
const envRoot = () => (process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : path.resolve(CODE_ROOT, stateDirOf()));
export const limitsDir = () => path.join(envRoot(), 'runtime', 'limits');
export const LIMITS_FILE = 'limits.json';
const fileOf = () => path.join(limitsDir(), LIMITS_FILE);

// A limit that reports no reset of its own, and whose window reported none still ahead, holds new starts this long
// from its reading time.
export const LIMIT_FALLBACK_MS = 15 * 60 * 1000;

const WINDOWS = ['five_hour', 'seven_day'];
const MODEL_LABELS = { seven_day_opus: 'Opus weekly', seven_day_sonnet: 'Sonnet weekly', seven_day_overage_included: 'Model weekly' };
const FRESH_MS = 24 * 3600 * 1000;
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FIVE_H_MS = 5 * 3600 * 1000;
const OPUS_ID = 'claude-opus-5-5';
const FABLE_ID = FABLE_WEEK_KEY;   // the one weekly key every Fable version shares
const HISTORY_MAX = 12;
// The model a weekly type is tied to: seven_day_overage_included is the Fable week whatever model the run used;
// seven_day_opus is the Opus week.
const TYPE_MODEL = { seven_day_overage_included: FABLE_ID, seven_day_opus: OPUS_ID };
const SLOT_MODELS = new Set([FABLE_ID, OPUS_ID]);
// a week a reading names for one Fable version alone is kept under that version's id (versionKeyOf): its model is it
const modelOfKey = (key) => (SLOT_MODELS.has(key) || isFable(key) ? key : null);

// a label: a string, or an object with a label (or the older seat key); only a short plain name is kept
const labelOf = (x) => {
  const s = typeof x === 'string' ? x : x && typeof x.label === 'string' ? x.label : x && typeof x.seat === 'string' ? x.seat : '';
  return LABEL_RE.test(s) ? s : null;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round1 = (v) => Math.round(v * 10) / 10;
// the stream sends 0..1; values above 100 (over the limit) are kept
const pctOf = (u) => (num(u) === null ? null : round1(u * 100));
const iso = (sec) => (num(sec) === null ? null : new Date(sec * 1000).toISOString());
const secOf = (s) => { const t = Date.parse(s || ''); return Number.isNaN(t) ? null : Math.round(t / 1000); };
const modelOf = (m) => (typeof m === 'string' && m ? m : null);

// Weekly keys (by type, never the run's model): seven_day is "all" (the all-models week), seven_day_overage_included
// is the Fable week, seven_day_opus is the Opus week; weekly limit text goes to the week of the model it names (Fable
// or Opus), else "weekly_text"; every other type (seven_day_sonnet, unknown ones) keeps its raw name. model: the model
// limit text names (record passes only that; runner.mjs passes the run's model to find a refused week's reset). The
// Fable week is one bucket for the family, so limit text on any Fable run goes to it; a type naming one Fable version
// (seven_day_fable_5_2) goes to that version's id, the one case where a reading names models separately.
export const isKnownType = (t) => t === 'five_hour' || t === 'weekly_text' || /^seven_day(_|$)/.test(String(t));
export const weeklyKeyOf = (type, model) => (type === 'seven_day' ? 'all'
  : TYPE_MODEL[type] ? TYPE_MODEL[type]
  : versionKeyOf(type) ? versionKeyOf(type)
  : type === 'weekly_text' ? (SLOT_MODELS.has(model) ? model : isFable(model) ? FABLE_ID : 'weekly_text')
  : typeof type === 'string' && type ? type : 'unknown');
// A statusline seven_day is not proven to be either week: kept under its raw name.
const storeKey = (type, named, source) => (type === 'seven_day' && source === 'statusline' ? 'seven_day' : weeklyKeyOf(type, named));

// ---------- readings ----------

// Stream-json rate_limit_event -> reading, or null for anything else. model: the run's model, kept as lastModel.
export function fromStream(ev, { model = null } = {}) {
  try {
    if (!ev || ev.type !== 'rate_limit_event' || !ev.rate_limit_info || typeof ev.rate_limit_info !== 'object') return null;
    const i = ev.rate_limit_info;
    const at = new Date().toISOString();
    const windows = {}, models = {};
    const status = typeof i.status === 'string' ? i.status : null;
    const type = typeof i.rateLimitType === 'string' ? i.rateLimitType : null;
    const uw = i.unifiedWindows && typeof i.unifiedWindows === 'object' ? i.unifiedWindows : {};
    for (const [key, w] of Object.entries(uw)) {
      if (!w || typeof w !== 'object' || num(w.utilization) === null) continue;
      const o = { pct: pctOf(w.utilization), resetsAt: num(w.resetsAt) };
      if (WINDOWS.includes(key)) windows[key] = o; else models[key] = o; // per-model bucket
    }
    if (type) {
      const top = { pct: pctOf(i.utilization), resetsAt: num(i.resetsAt) };
      const target = WINDOWS.includes(type) ? windows : models;
      // Top-level utilization describes the limiting window. Without it a window is kept when it warns or
      // refuses, and a per-model or unknown type always (raw type string, never dropped).
      if (!target[type] && (top.pct !== null || target === models || status === 'allowed_warning' || status === 'rejected')) target[type] = top;
      if (target[type]) {
        if (target[type].resetsAt === null) target[type].resetsAt = top.resetsAt;
        if (status) target[type].status = status;
      }
    }
    const overage = (i.overageStatus !== undefined || i.isUsingOverage !== undefined)
      ? { status: i.overageStatus ?? null, reason: i.overageDisabledReason ?? null, inUse: i.isUsingOverage === true }
      : null;
    if (!Object.keys(windows).length && !Object.keys(models).length && !overage) return null;
    return { at, source: 'stream', sessionId: typeof ev.session_id === 'string' ? ev.session_id : null, windows, models, overage, model: modelOf(model) };
  } catch { return null; }
}

// Statusline stdin JSON -> reading, or null when the CLI sent no rate_limits (API keys, before the first response).
export function fromStatusline(j) {
  try {
    const r = j && j.rate_limits;
    if (!r || typeof r !== 'object') return null;
    const windows = {};
    for (const key of WINDOWS) {
      const w = r[key];
      if (w && typeof w === 'object' && num(w.used_percentage) !== null) windows[key] = { pct: round1(w.used_percentage), resetsAt: num(w.resets_at) };
    }
    if (!Object.keys(windows).length) return null;
    const model = j.model && typeof j.model.id === 'string' ? j.model.id : null;
    return { at: new Date().toISOString(), source: 'statusline', sessionId: typeof j.session_id === 'string' ? j.session_id : null, windows, models: {}, overage: null, model };
  } catch { return null; }
}

// The run's limit message as runner.mjs reads it: a limit text -> { resetAt } (epoch ms, 0 when the text names no
// reset in the "|<epoch seconds>" form), or null for any other text. A context-window text is null. The same answer as
// the runner's local stand-in on every text, so the runner swaps its stand-in for an import of this one.
export function parseLimit(text) {
  const t = String(text ?? '').slice(0, 2000);
  if (!/usage limit|(?:hit|reached) your (?:[\w.-]+ )?limit/i.test(t) || /context (?:window|limit|length)/i.test(t)) return null;
  const m = t.match(/\|(\d{10})\b/);
  return { resetAt: m ? Number(m[1]) * 1000 : 0 };
}

// Limit text -> reading, or null for any other text: the synthetic assistant error message (source "message"), the
// result error text (source "result") and the run's stderr (source "stderr") of a run that hit a limit, such as
// "You've hit your session limit · resets 12:40am (UTC)", "You've reached your Fable limit." or
// "Claude AI usage limit reached|<epoch seconds>". It reads every limit text parseLimit reads (and a few more wordings),
// except a text about the context window in any spelling.
// type by wording: five_hour for the session limit, weekly_text for a weekly or per-model limit, else null.
// hit.model: the model a weekly_text names ("reached your Fable limit"), or null; it picks the weekly key.
// resetAt: epoch ms from the text, or null when it gives none.
const LIMIT_TEXT_RE = /usage limit|(?:hit|reached) your (?:[\w.-]+ )?limit|limit reached|out of (?:extra )?usage|rate.?limit(?:ed)?\b.*reset/i;
const CONTEXT_RE = /context[\s_-]*(?:window|limit|length)|(?:hit|reached) your context\b/i;
export function fromText(text, { model = null, source = 'message', now = Date.now() } = {}) {
  try {
    const t = String(text ?? '').slice(0, 2000);
    if (!LIMIT_TEXT_RE.test(t) || CONTEXT_RE.test(t)) return null;
    const type = /session limit|5.?hour|five.?hour/i.test(t) ? 'five_hour'
      : /week|seven.?day|(?:fable|opus|sonnet|haiku)[\w .-]{0,12}\blimit/i.test(t) ? 'weekly_text' : null;
    const resetMs = textReset(t, now);
    const resetsAt = resetMs ? Math.round(resetMs / 1000) : null;
    const named = type === 'weekly_text' ? (t.match(/\b(fable|opus)\b[\w .-]{0,12}\blimit/i)?.[1] || '').toLowerCase() : '';
    return {
      at: new Date(now).toISOString(), source: source === 'result' || source === 'stderr' ? source : 'message', sessionId: null, model: modelOf(model),
      type, resetAt: resetMs || null, hit: { type, resetsAt, model: named === 'fable' ? FABLE_ID : named === 'opus' ? OPUS_ID : null },
      windows: type === 'five_hour' ? { five_hour: { pct: null, resetsAt, status: 'rejected' } } : {}, models: {}, overage: null,
    };
  } catch { return null; }
}

// Reset time in limit text: "...|1791751800", or "resets 12:40am (Etc/GMT-3)", "resets 3pm (UTC)",
// "resets Jan 5, 2027, 5:30am (UTC)" (the CLI adds the year when the reset is in another year).
// The next such wall-clock time in that zone (the machine's zone when none or unknown), as epoch ms; null when absent.
// Exported for usage-read.mjs, which reads the reset of each /usage line with it.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function textReset(t, now) {
  const epoch = t.match(/\|(\d{10})\b/);
  if (epoch) return Number(epoch[1]) * 1000;
  const m = t.match(/resets?\s+(?:at\s+)?(?:([A-Z][a-z]{2,8})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i);
  if (!m) return null;
  let h = Number(m[4]);
  const min = Number(m[5] || 0), ampm = (m[6] || '').toLowerCase();
  if (ampm === 'pm' && h < 12) h += 12;
  if (ampm === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  const off = zoneOffset(m[7], now);
  const local = new Date(now + off); // wall clock in that zone, held in UTC fields
  let y = local.getUTCFullYear(), mo = local.getUTCMonth(), d = local.getUTCDate();
  if (m[1]) {
    mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mo < 0) return null;
    d = Number(m[2]);
    if (m[3]) return Date.UTC(Number(m[3]), mo, d, h, min) - off;   // the year is given: no rollover
    let target = Date.UTC(y, mo, d, h, min) - off;
    if (target < now - 86400000) target = Date.UTC(y + 1, mo, d, h, min) - off;
    return target;
  }
  let target = Date.UTC(y, mo, d, h, min) - off;
  if (target <= now) target += 86400000;
  return target;
}
// Offset of an IANA zone from UTC at a moment, in ms (the machine's zone when none is given or it is unknown).
function zoneOffset(zone, at) {
  const z = zone ? zone.trim() : undefined;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at / 60000) * 60000;
  } catch { return z ? zoneOffset(null, at) : 0; }
}

// ---------- storage ----------

const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function readFile(p) { try { const j = JSON.parse(fs.readFileSync(p, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } }

// Short exclusive lock so concurrent writers (runs plus the statusline) merge instead of losing updates.
// Gives up after about 1.5 s and writes anyway: the atomic rename still keeps the file valid JSON.
function withLock(p, fn) {
  const lock = `${p}.lock`;
  let fd = null;
  for (let n = 0; n < 300 && fd === null; n++) {
    try { fd = fs.openSync(lock, 'wx'); }
    catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch {}
      sleep(5);
    }
  }
  try { return fn(); }
  finally { if (fd !== null) { try { fs.closeSync(fd); } catch {} try { fs.rmSync(lock, { force: true }); } catch {} } }
}

function writeAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n');
  // Windows refuses a rename onto a file another process has open for a moment: retry briefly.
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleep(5); }
  }
}

const newer = (a, b) => !b || !b.observedAt || Date.parse(a.observedAt) >= Date.parse(b.observedAt);

// A reading without a number or reset of its own (a refusal without utilization, limit text) borrows from the
// reading it replaces: a missing reset keeps the known one when it is still ahead of the reading, and a refusal is
// at least 100%, or the earlier exact figure (such as 103%) when that was for the same window.
function settle(next, prev, atMs) {
  const prevReset = prev ? num(prev.resetsAt) : null;
  if (next.resetsAt === null && prevReset !== null && prevReset * 1000 > atMs) next.resetsAt = prevReset;
  if (next.pct === null && next.status === 'rejected') {
    const same = prevReset !== null && next.resetsAt !== null && Math.abs(prevReset - next.resetsAt) <= 60;
    next.pct = same && num(prev.pct) !== null && prev.pct >= 100 ? prev.pct : 100;
  }
  return next;
}

// The 5-hour window as stored, from the windows.five_hour reading.
function sessionOf(w) {
  if (!w || typeof w !== 'object') return null;
  const reset = num(w.resetsAt);
  const s = { pct: num(w.pct), resetAt: iso(reset), windowStart: reset === null ? null : iso(reset - FIVE_H_MS / 1000), asOf: w.observedAt || null, source: w.source || null };
  if (w.status) s.status = w.status;
  return s;
}

// ---------- history: newest first, at most 12 {pct, resetAt, asOf, source}, an identical repeat skipped ----------
const msOf = (s) => { const t = Date.parse(s || ''); return Number.isNaN(t) ? 0 : t; };
const histItem = (w) => ({ pct: num(w.pct), resetAt: typeof w.resetAt === 'string' ? w.resetAt : null, asOf: w.asOf, source: w.source || null });
const sameReading = (a, b) => a.pct === b.pct && a.resetAt === b.resetAt && a.source === b.source;
// Lists merged by time; of readings that repeat one after another only the first seen is kept.
function mergeHistory(...lists) {
  const all = lists.flat().filter((h) => h && typeof h === 'object' && msOf(h.asOf)).map(histItem).sort((a, b) => msOf(a.asOf) - msOf(b.asOf));
  const out = [];
  for (const h of all) if (!out.length || !sameReading(out[out.length - 1], h)) out.push(h);
  return out.reverse().slice(0, HISTORY_MAX);
}
// A history that always holds the current reading w ({pct, resetAt, asOf, source}).
const pushHistory = (list, w) => mergeHistory(Array.isArray(list) ? list : [], w && w.asOf ? [w] : []);
const sessionHistoryOf = (f) => pushHistory(f.session?.history, sessionOf(f.windows?.five_hour));

// One weekly reading into weekly[key] (storeKey). Each type has its own key, so nothing goes aside.
function putWeekly(weekly, key, type, w, at, source) {
  const prev = weekly[key];
  if (prev && prev.asOf && Date.parse(at) < Date.parse(prev.asOf)) return;
  // limit text only says a weekly limit was hit: it borrows from, and keeps the exact type of, the reading it confirms
  const same = prev && (prev.type === type || type === 'weekly_text');
  const next = settle({ pct: num(w.pct), resetsAt: num(w.resetsAt), status: w.status || null }, same ? { pct: prev.pct, resetsAt: secOf(prev.resetAt) } : null, Date.parse(at));
  const entry = { pct: next.pct, resetAt: iso(next.resetsAt), asOf: at, type: type === 'weekly_text' && same && prev.type ? prev.type : type, source, model: modelOfKey(key) };
  if (next.status) entry.status = next.status;
  entry.history = pushHistory(prev?.history, entry);
  weekly[key] = entry;
}

// Weekly entries keyed by type, whatever key the file used (the run's model, "all", "<key>/<type>"):
// seven_day_overage_included under "all" or the Opus id moves to the Fable week. Two entries on one key: the newest
// asOf wins, their histories merge. Read only: the file itself changes on its next record.
function normWeekly(weekly) {
  const out = {};
  for (const [key, w] of Object.entries(weekly && typeof weekly === 'object' ? weekly : {})) {
    if (!w || typeof w !== 'object') continue;
    const type = typeof w.type === 'string' && w.type ? w.type : null;
    const k = type ? storeKey(type, type === 'weekly_text' ? w.model : null, w.source) : key;
    const e = { ...w, model: modelOfKey(k), history: pushHistory(w.history, w) };
    const held = out[k];
    out[k] = !held ? e : { ...(msOf(e.asOf) > msOf(held.asOf) ? e : held), history: mergeHistory(held.history, e.history) };
  }
  return out;
}

// Every reading time in a stored file (ISO strings).
function stampsOf(f) {
  return [...Object.values(f.windows || {}), ...Object.values(f.models || {})].map((w) => w && w.observedAt)
    .concat(Object.values(f.weekly || {}).flatMap((w) => [w && w.asOf, ...(Array.isArray(w?.history) ? w.history.map((h) => h && h.asOf) : [])]))
    .concat(Array.isArray(f.session?.history) ? f.session.history.map((h) => h && h.asOf) : [])
    .concat(f.limit && typeof f.limit === 'object' ? [f.limit.asOf] : [])
    .filter((s) => typeof s === 'string' && !Number.isNaN(Date.parse(s)));
}
// Newest reading time in a stored file (ISO), or null.
function freshestOf(f) {
  const stamps = stampsOf(f);
  return stamps.length ? stamps.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
}
// First reading ever kept (ISO), or null: the stored trackedSince, else the oldest reading time in the file.
function trackedSinceOf(f) {
  const stamps = [f.trackedSince, ...stampsOf(f)].filter((s) => typeof s === 'string' && !Number.isNaN(Date.parse(s)));
  return stamps.length ? stamps.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null;
}

const TEXT_SOURCES = new Set(['message', 'result', 'stderr']);

// Merge one reading into the sign-in's limits file; the newest reading wins per window. Never throws. label: the run
// that saw it (display only, never a path; anything but a short plain name is kept as null). obs.model is the run's
// model: it becomes lastModel only (the weekly key comes from the type, storeKey). A limit message is also kept as
// limit { asOf, source, type, key, resetAt, label }, the newest one only, for startHold and the overview.
export function record(label, obs) {
  try {
    if (!obs || typeof obs !== 'object' || obs.sessionId === 'test-forced') return;
    const by = labelOf(label);
    const at = typeof obs.at === 'string' && !Number.isNaN(Date.parse(obs.at)) ? new Date(Date.parse(obs.at)).toISOString() : new Date().toISOString();
    const atMs = Date.parse(at);
    const source = typeof obs.source === 'string' && obs.source ? obs.source : 'stream';
    const model = modelOf(obs.model);
    const p = fileOf();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    withLock(p, () => {
      const cur = readFile(p) || {};
      const since = trackedSinceOf(cur);
      const out = {
        v: 1, label: cur.label ?? null, windows: { ...(cur.windows || {}) }, models: { ...(cur.models || {}) }, overage: cur.overage || null,
        lastModel: cur.lastModel || null, trackedSince: since && Date.parse(since) < atMs ? since : at, weekly: normWeekly(cur.weekly),
        ...(cur.limit && typeof cur.limit === 'object' ? { limit: cur.limit } : {}),
      };
      for (const [bucket, src] of [['windows', obs.windows], ['models', obs.models]]) {
        for (const [key, w] of Object.entries(src && typeof src === 'object' ? src : {})) {
          if (!w || typeof w !== 'object') continue;
          const next = { pct: num(w.pct), resetsAt: num(w.resetsAt), observedAt: at, source };
          if (w.status) next.status = w.status;
          settle(next, out[bucket][key], atMs);
          if (newer(next, out[bucket][key])) out[bucket][key] = next;
        }
      }
      if (obs.overage) {
        const next = { status: obs.overage.status ?? null, reason: obs.overage.reason ?? null, observedAt: at };
        if (newer(next, out.overage)) out.overage = next;
      }
      if (model) out.lastModel = model;
      // weekly per type (storeKey); limit text after the stream readings it may confirm
      const items = [];
      if (obs.windows?.seven_day) items.push(['seven_day', obs.windows.seven_day, null]);
      for (const [type, w] of Object.entries(obs.models || {})) items.push([type, w, null]);
      if (obs.hit?.type === 'weekly_text') items.push(['weekly_text', { pct: null, resetsAt: obs.hit.resetsAt ?? null, status: 'rejected' }, obs.hit.model ?? null]);
      for (const [type, w, named] of items) if (w && typeof w === 'object') putWeekly(out.weekly, storeKey(type, named, source), type, w, at, source);
      // The limit message itself, the newest one whatever its type. A message with no reset of its own takes the
      // reset its window reported, when that was still ahead of the message (settled above); else none is kept and
      // startHold gives it LIMIT_FALLBACK_MS from its reading time.
      if (TEXT_SOURCES.has(source) && 'type' in obs && (!out.limit || msOf(out.limit.asOf) <= atMs)) {
        const type = typeof obs.type === 'string' ? obs.type : null;
        const key = type === 'weekly_text' ? storeKey('weekly_text', obs.hit?.model ?? null, source) : type;
        let reset = num(obs.resetAt), from = reset ? 'message' : null;
        if (!reset && (type === 'five_hour' || type === 'weekly_text')) {
          const w = type === 'five_hour' ? out.windows.five_hour : out.weekly[key];
          const wr = !w ? null : type === 'five_hour' ? (num(w.resetsAt) === null ? null : w.resetsAt * 1000) : msOf(w.resetAt) || null;
          if (wr && wr > atMs) { reset = wr; from = 'window'; }
        }
        out.limit = { asOf: at, source, type, key, resetAt: reset ? new Date(reset).toISOString() : null, resetFrom: from, label: by };
      }
      if (by) out.label = by;
      out.session = sessionOf(out.windows.five_hour);
      if (out.session) out.session.history = pushHistory(sessionHistoryOf(cur), out.session);
      out.asOf = freshestOf(out);
      writeAtomic(p, out);
    });
  } catch {}
}

// ---------- the start hold ----------

// The holds the stored readings make, each { untilMs, type, source, why }. A hold comes from:
//   - a window or per-model reading the CLI refused (status rejected) or that reads 100% or more,
//   - a weekly entry that does the same,
//   - the last limit message.
// Each lasts until its reported reset (a reading with no reset of its own already took its window's reset when that
// was ahead of it: settle, record). With none, it holds for LIMIT_FALLBACK_MS from its reading time. Never open-ended.
function holdsOf(f) {
  const out = [];
  const full = (w) => !!w && typeof w === 'object' && (w.status === 'rejected' || (num(w.pct) !== null && w.pct >= 100));
  const add = (resetMs, asOf, type, source) => {
    const atMs = msOf(asOf);
    if (!resetMs && !atMs) return;   // neither a reset nor a reading time: nothing to time a hold by
    out.push(resetMs ? { untilMs: resetMs, type, source: source || null, why: 'reset' } : { untilMs: atMs + LIMIT_FALLBACK_MS, type, source: source || null, why: 'fallback' });
  };
  for (const bucket of ['windows', 'models']) {
    for (const [key, w] of Object.entries(f[bucket] && typeof f[bucket] === 'object' ? f[bucket] : {})) {
      if (full(w)) add(num(w.resetsAt) === null ? null : w.resetsAt * 1000, w.observedAt, key, w.source);
    }
  }
  for (const w of Object.values(f.weekly && typeof f.weekly === 'object' ? f.weekly : {})) {
    if (full(w)) add(msOf(w.resetAt) || null, w.asOf, typeof w.type === 'string' ? w.type : null, w.source);
  }
  const l = f.limit;
  if (l && typeof l === 'object') add(msOf(l.resetAt) || null, l.asOf, typeof l.type === 'string' ? l.type : null, l.source);
  return out;
}

const TYPE_WORDS = { five_hour: 'session', seven_day: 'weekly', weekly_text: 'weekly' };
const SOURCE_WORDS = { statusline: 'the status line', stream: 'a run\'s stream', message: 'a limit message', result: 'a run result', stderr: 'a run\'s error output' };
const NOT_HELD = (reason) => ({ held: false, untilMs: 0, until: null, type: null, source: null, reason });

// Whether a new run may start now under the user's own sign-in, from the recorded readings only:
// { held, untilMs, until (ISO or null), type, source, reason }. Several live holds: held until the latest reset.
// Every reset passed: not held (the window has rolled). A missing, empty or corrupt file: not held. Never throws.
export function startHold(now = Date.now()) {
  try { return holdFrom(readFile(fileOf()), num(now) ?? Date.now()); } catch { return NOT_HELD('no limit reading yet'); }
}
function holdFrom(f, t) {
  try {
    if (!f) return NOT_HELD('no limit reading yet');
    const live = holdsOf(f).filter((h) => h.untilMs > t);
    if (!live.length) return NOT_HELD('no limit is in force');
    const h = live.reduce((a, b) => (b.untilMs > a.untilMs ? b : a));
    const what = `${TYPE_WORDS[h.type] || MODEL_LABELS[h.type] || (h.type ? h.type.replace(/_/g, ' ') : 'usage')} limit`;
    const from = SOURCE_WORDS[h.source] || 'a reading';
    const reason = h.why === 'reset'
      ? `the ${what} was reached (from ${from}); new runs wait for the reset it reported`
      : `the ${what} was reached (from ${from}) with no reset reported; new runs wait ${Math.round(LIMIT_FALLBACK_MS / 60000)} min from the reading`;
    return { held: true, untilMs: h.untilMs, until: new Date(h.untilMs).toISOString(), type: h.type, source: h.source, reason };
  } catch { return NOT_HELD('no limit reading yet'); }
}

// ---------- reading ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
// a time in the machine's own zone: "HH:MM", or "Ddd HH:MM" with the weekday
function localText(ms, withDay) { const d = new Date(ms); const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`; return withDay ? `${DAYS[d.getDay()]} ${hm}` : hm; }
const ageMinOf = (s, now) => { const t = Date.parse(s); return Number.isNaN(t) ? null : Math.max(0, Math.floor((now - t) / 60000)); };

function view(w, now, withDay) {
  if (!w || typeof w !== 'object') return null;
  const resetMs = num(w.resetsAt) === null ? null : w.resetsAt * 1000;
  const rolled = resetMs !== null && resetMs <= now;
  const v = {
    pct: rolled ? 0 : num(w.pct),
    resetsAt: resetMs === null ? null : new Date(resetMs).toISOString(),
    resetLocal: resetMs === null ? null : localText(resetMs, withDay),
    ageMin: ageMinOf(w.observedAt, now),
    source: w.source || null,
    rolled,
  };
  if (w.status && !rolled) v.status = w.status;
  return v;
}

// One stored weekly entry as readLimits gives it; past its reset it rolls to pct 0 like the session.
function weeklyView(w, now) {
  if (!w || typeof w !== 'object') return null;
  const resetMs = Date.parse(w.resetAt || '');
  const rolled = !Number.isNaN(resetMs) && resetMs <= now;
  const v = { pct: rolled ? 0 : num(w.pct), resetAt: Number.isNaN(resetMs) ? null : new Date(resetMs).toISOString(), asOf: w.asOf || null, type: w.type || null, model: w.model || null, source: w.source || null, rolled, history: Array.isArray(w.history) ? w.history : [] };
  if (w.status && !rolled) v.status = w.status;
  return v;
}

// The sign-in's limits, or null while no reading was ever kept. label is accepted for the callers' sake and changes
// nothing: there is one file for the sign-in. Gives session (with resetAt, windowStart, asOf and history), week,
// models, overage { status, reason }, freshest, weekly {"<key>": {pct, resetAt, asOf, type, model, source, rolled,
// history}} keyed by type, lastModel, trackedSince, asOf, rings, limit (the last limit message, or null), label (the
// run that recorded last, or null) and hold (startHold's answer at now).
export function readLimits(label, now = Date.now()) {
  try {
    void label;
    const f = readFile(fileOf());
    if (!f) return null;
    const win = f.windows && typeof f.windows === 'object' ? f.windows : {}, mods = f.models && typeof f.models === 'object' ? f.models : {};
    const models = Object.entries(mods).map(([key, w]) => {
      const v = view(w, now, true);
      return v && { key, label: MODEL_LABELS[key] || key, pct: v.pct, status: v.status || null, resetLocal: v.resetLocal, ageMin: v.ageMin, source: v.source, rolled: v.rolled };
    }).filter(Boolean);
    const session = view(win.five_hour, now, false);
    if (session) { const s = sessionOf(win.five_hour); Object.assign(session, { resetAt: s.resetAt, windowStart: s.windowStart, asOf: s.asOf, history: sessionHistoryOf(f) }); }
    const weekly = {};
    for (const [key, w] of Object.entries(normWeekly(f.weekly))) { const v = weeklyView(w, now); if (v) weekly[key] = v; }
    const asOf = freshestOf(f);
    const l = f.limit && typeof f.limit === 'object' ? f.limit : null;
    return {
      session,
      week: view(win.seven_day, now, true), // null: the CLI has not reported a weekly window
      models,
      overage: f.overage ? { status: f.overage.status ?? null, reason: f.overage.reason ?? null } : null,
      freshest: asOf,
      weekly,
      lastModel: f.lastModel || null,
      trackedSince: trackedSinceOf(f),
      asOf,
      rings: ringsOf(session, weekly),
      limit: l ? { asOf: l.asOf || null, source: l.source || null, type: l.type ?? null, resetAt: l.resetAt || null, label: l.label || null } : null,
      label: typeof f.label === 'string' ? f.label : null,
      hold: holdFrom(f, num(now) ?? Date.now()),   // the same object startHold(now) gives, from this one read
    };
  } catch { return null; }
}

// Three meters from the readings above: five_hour (the session), seven_day (the all-models week: weekly "all") and
// seven_day_fable (the Fable week). Each { pct, resetsAt (ISO), asOf, source, rolled, status? } or null when never
// read; a window past its reset reads pct 0 and resetsAt null (rolled), as the session and weekly views do.
const ringOf = (w, resetIso) => (w ? { pct: num(w.pct), resetsAt: w.rolled ? null : resetIso || null, asOf: w.asOf || null, source: w.source || null, rolled: !!w.rolled, ...(w.status ? { status: w.status } : {}) } : null);
export function ringsOf(session, weekly = {}) {
  return {
    five_hour: session ? ringOf(session, session.resetAt) : null,
    seven_day: weekly.all ? ringOf(weekly.all, weekly.all.resetAt) : null,
    seven_day_fable: weekly[FABLE_ID] ? ringOf(weekly[FABLE_ID], weekly[FABLE_ID].resetAt) : null,
  };
}

// Attention items for the overview: a window at 90% or more, or any warning or refusal. Stale or rolled readings are
// skipped. Each { severity, title, detail, seat } (seat: the label the caller passed, for its own grouping).
export function limitAttention(label, limits) {
  const name = typeof label === 'string' ? label : label && typeof label === 'object' ? (label.label || label.seat || '') : '';
  const out = [];
  if (!limits) return out;
  const ago = (m) => (m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`);
  const src = (s) => ({ statusline: 'the status line', stream: 'a run', message: 'a limit message', result: 'a run result', stderr: 'a run\'s error output' })[s] || s || 'unknown';
  const check = (what, w) => {
    if (!w || w.rolled || w.ageMin === null || w.ageMin * 60000 >= FRESH_MS) return;
    const pct = num(w.pct);
    const refused = w.status === 'rejected', warned = w.status === 'allowed_warning';
    if (!refused && !warned && !(pct !== null && pct >= 90)) return;
    const pctText = pct === null ? '' : ` (${Math.round(pct)}%)`;
    const title = refused ? `Your sign-in hit its ${what} limit${pctText}` : `Your sign-in is near its ${what} limit${pctText}`;
    const at = w.resetLocal || null;
    const reset = at ? `${refused ? 'New runs wait until' : 'Resets'} ${at} local time. ` : '';
    out.push({ severity: refused || (pct !== null && pct >= 100) ? 'high' : 'medium', title, detail: `${reset}Reading from ${src(w.source)}, ${ago(w.ageMin)}.`, seat: name || null });
  };
  check('session', limits.session);
  check('weekly', limits.week);
  for (const m of limits.models || []) check(m.label || m.key, m);
  return out;
}
