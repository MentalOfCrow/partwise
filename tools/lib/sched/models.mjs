// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Models and effort for a new run, for one sign-in: one model state, no per-label state and no API sign-in rule.
// The model fallback reads only usage.mjs's limit readings.
//
// effectiveModel(seat, { now, pol, limits, estMinutes }) -> { model, configured, reason, since, run? }
//   The model a NEW run gets. configured: config.mjs configuredFrom(seat, pol), the model config.runModel resolved before
//   this rule (the user's item or task model and HQ_WORKER_MODEL stay in runModel and win over this). A configured Fable
//   id (fable-family.mjs isFable) runs claude-opus-5-5 while the Fable weekly reading is at or above models.fableCapPct
//   (80), or the 5-hour window is exhausted (status rejected) or at or above models.fableSessionCapPct (95); it returns
//   to its own Fable id once the weekly reading is below the cap (after its reset) and the 5-hour window has reset. The
//   Fable week is one bucket for the family (fable-family.mjs FABLE_WEEK_KEY) unless a reading names that version
//   separately (weekKeyFor). The readings: usage.mjs readLimits(null, now), the one sign-in's file; limits given by the
//   caller win (tests). A reading older than models.readingFreshHours (24) is ignored; no usable reading counts as 0
//   percent with one model-reading-missing warn event per local day; a pct above 100 counts as over. A Fable week reading
//   at 100 percent or more (or refused) whose reset is still ahead counts whatever its age, until that reset.
//   The state lives in runtime/model-switch.json, so each switch writes exactly one model-switched event (events.jsonl
//   through config.appendEvent: from, to, reason, text), not one per run, and a restart never repeats it. A running
//   unit is never switched: config.runModel is read at run start only. Each switch keeps the 5-hour reading behind it
//   (sessionAsOf, sessionResetAt): a later reading older than that one, or, while the window behind a switch to Opus on
//   the 5-hour rule has not reset, one with no reset time or not of a newer window, is no news (staleSession).
// The start rule (models.fableSessionRoom, on by default): checked after the weekly rule and the hard line, a new run gets
//   the Fable id only when the 5-hour window can hold it (sessionRoom). Room: 100 minus the window's pct. Need: the run's
//   minutes before the window resets (all of them when no reset is ahead) times the use per Fable minute (fableRate), and
//   its minutes past that reset must fit one whole new window. Run minutes: the caller's estMinutes, else
//   RUN_MIN_DEFAULT (60). Use per Fable minute: the steeper of the default, a whole window in models.fableWindowMinutes
//   (80) Fable minutes, and the steepest climb between two session readings of one window at least RATE_SPAN_MIN (10)
//   minutes apart (readLimits session.history). Less room than the need: Opus, reason session-room. The state and its
//   model-switched rows follow the verdict for a run of the default 60 minutes; a caller's longer estimate the window
//   cannot hold gets Opus for that run only (run: true, no state, no row). It runs only while the 5-hour rule is on.
//
// effortFor({ task, part, pol }) -> 'xhigh' | 'max' | 'ultracode'
//   The user's explicit effort (task.effort or HQ_WORKER_EFFORT) wins; else a sharded research or QA part (part.group
//   set, kind research or qa) is ultracode; class L (estMinutes over 24) or a brief whose title or prompt names design,
//   spec, audit, root cause or architecture is max; class S or M is xhigh, or defaults.effort when that is max. The floor
//   stays xhigh: config.runModel refuses a configured effort below it.
//
// Flags (runtime/hq-config.json "models", keys override FLAG_DEFAULTS; this module never writes hq-config.json):
//   models.on false, or models.fableCapPct null, false or 0: the switch is off and the configured model runs.
//   models.fableSessionCapPct null, false or 0: only the 5-hour rule is off (the weekly rule stays); the start rule with it.
//   models.fableSessionRoom false, null or 0: only the start rule is off; missing or anything else: on.
//   models.fableWindowMinutes: a number from 10 to 600, else 80. models.readingFreshHours: hours a reading counts (24).
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, readPolicy, appendEvent, configuredFrom } from '../config.mjs';
import { FABLE_IDS, FABLE_WEEK_KEY, isFable, weekKeyFor } from '../fable-family.mjs';
// usage.mjs, the limit reader, loaded on its own: without it the configured model runs and nothing is written
let limitReader = null;
try { limitReader = await import('../usage.mjs'); } catch {}
const readLimits = (now) => (limitReader?.readLimits ? limitReader.readLimits(null, now) : undefined);

// FABLE: the family's weekly key; FABLE_IDS and isFable: every Fable id follows the rule
export const FABLE = FABLE_WEEK_KEY;
export { FABLE_IDS, isFable };
export const OPUS = 'claude-opus-5-5';
export const FLAG_DEFAULTS = Object.freeze({ fableCapPct: 80, fableSessionCapPct: 95, fableSessionRoom: true, fableWindowMinutes: 80, readingFreshHours: 24 });
// a run's minutes when the caller passes no estimate, and the least time between two readings of a climb
export const RUN_MIN_DEFAULT = 60;
export const RATE_SPAN_MIN = 10;
const H = 3600 * 1000;
const FIVE_H = 5 * H;
const MIN = 60 * 1000;

export const modelsFile = () => path.join(PATHS.runtime, 'model-switch.json');
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ms = (s) => { const t = Date.parse(s || ''); return Number.isNaN(t) ? null : t; };
const pad = (n) => String(n).padStart(2, '0');
// the machine's own day and time
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localHm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The models flags as one object: { on, fableCapPct, fableSessionCapPct, fableSessionRoom, fableWindowMinutes,
// readingFreshHours }. fableSessionRoom is the start rule as it runs: off with its own flag or with the 5-hour rule.
export function modelFlags(pol = readPolicy()) {
  const m = isPlain(pol?.models) ? pol.models : {};
  const cap = (k) => {
    if (!(k in m)) return FLAG_DEFAULTS[k];
    const n = num(m[k]);
    return n !== null && n > 0 ? n : null;   // null, false or 0: that rule is off
  };
  const fableCapPct = cap('fableCapPct');
  const fableSessionCapPct = cap('fableSessionCapPct');
  const room = !('fableSessionRoom' in m) ? FLAG_DEFAULTS.fableSessionRoom : !(m.fableSessionRoom === false || m.fableSessionRoom === null || m.fableSessionRoom === 0);
  const wm = num(m.fableWindowMinutes);
  const fh = num(m.readingFreshHours);
  return {
    on: m.on !== false && fableCapPct !== null, fableCapPct, fableSessionCapPct,
    fableSessionRoom: fableSessionCapPct !== null && room,
    fableWindowMinutes: wm !== null && wm >= 10 && wm <= 600 ? wm : FLAG_DEFAULTS.fableWindowMinutes,
    readingFreshHours: fh !== null && fh > 0 ? fh : FLAG_DEFAULTS.readingFreshHours,
  };
}

// The configured model, config.configuredFrom's answer (its order and checks)
export function configuredOf(seat, pol = readPolicy()) { return configuredFrom(seat, isPlain(pol) ? pol : {}).model; }

// ---------- runtime/model-switch.json: { version, current: { model, from, reason, since, warnedDay, sessionAsOf, sessionResetAt } } ----------
export function readState() {
  try { const j = JSON.parse(fs.readFileSync(modelsFile(), 'utf8')); if (isPlain(j)) return { version: num(j.version) ?? 0, current: isPlain(j.current) ? j.current : null }; } catch {}
  return { version: 0, current: null };
}
function writeState(st) {
  try {
    fs.mkdirSync(path.dirname(modelsFile()), { recursive: true });
    const out = { version: (st.version || 0) + 1, current: st.current || null };
    const tmp = `${modelsFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
    fs.renameSync(tmp, modelsFile());
  } catch {}
}

// The two readings the rule watches, from a readLimits(null, now) object. Each is { pct, over, why, usable } where usable
// false means missing or older than readingFreshHours (counts 0). model: the configured Fable id; its week is the
// family's unless a reading names that version separately (weekKeyFor). Without a model the family's week is read.
export function readingsOf(limits, { now, flags, model = null }) {
  const freshMs = flags.readingFreshHours * H;
  const fresh = (asOf) => { const t = ms(asOf); return t !== null && now - t <= freshMs; };
  // the Fable week: readLimits already rolls a passed reset to pct 0 (rolled true)
  const w = limits?.weekly?.[weekKeyFor(limits?.weekly, model || FABLE)] || null;
  // a full week (100 percent or more, or refused) whose reset is still ahead stays full until that reset, however old the
  // reading: use only grows inside a window, so the freshness rule never flips it back to Fable early
  const fullAhead = !!w && !w.rolled && ((num(w.pct) ?? 0) >= 100 || w.status === 'rejected') && (ms(w.resetAt) ?? 0) > now;
  let weekly;
  if (!w || (num(w.pct) === null && w.status !== 'rejected')) weekly = { pct: 0, over: false, why: 'missing', usable: false };
  else if (!w.rolled && !fresh(w.asOf) && !fullAhead) weekly = { pct: 0, over: false, why: 'stale', usable: false };
  else {
    const pct = w.rolled ? 0 : (w.status === 'rejected' ? Math.max(100, num(w.pct) ?? 100) : num(w.pct));
    weekly = { pct, over: pct >= flags.fableCapPct, why: w.rolled ? 'reset' : 'reading', usable: true, resetAt: w.resetAt || null };
  }
  // session (the five_hour window): rolled past its reset reads 0; without a reset it ends 5 hours after its reading
  const s = limits?.session || null;
  let session;
  if (!s || (num(s.pct) === null && s.status !== 'rejected')) session = { pct: 0, over: false, why: 'missing', usable: false };
  else if (s.rolled || (!s.resetAt && ms(s.asOf) !== null && now - ms(s.asOf) >= FIVE_H)) session = { pct: 0, over: false, why: 'reset', usable: true };
  else if (!fresh(s.asOf)) session = { pct: 0, over: false, why: 'stale', usable: false };
  else {
    const exhausted = s.status === 'rejected';
    const pct = exhausted ? Math.max(100, num(s.pct) ?? 100) : num(s.pct);
    const capped = flags.fableSessionCapPct !== null && pct >= flags.fableSessionCapPct;
    session = { pct, over: flags.fableSessionCapPct !== null && (exhausted || capped), exhausted, why: exhausted ? 'exhausted' : 'reading', usable: true, resetAt: s.resetAt || null };
  }
  return { weekly, session };
}

const pctText = (p) => `${Math.round(p * 10) / 10}%`;
const rateText = (r) => `${Math.round(r * 100) / 100}%`;

// the use of the 5-hour window per Fable minute, in percent a minute: { rate, measured, source }. measured: the steepest
// climb between two session readings (limits.session.history, newest first, each { pct, resetAt, asOf }) of one window
// (resets at most 60 s apart) whose times are at least RATE_SPAN_MIN minutes apart, or null. rate: the steeper of measured
// and the default (100 percent per flags.fableWindowMinutes Fable minutes); source 'measured' when measured is steeper.
// A reading carries no model, so a slower climb (Opus or idle minutes) never lowers the rate.
export function fableRate(limits, { flags = modelFlags({}) } = {}) {
  const dflt = 100 / flags.fableWindowMinutes;
  const hist = Array.isArray(limits?.session?.history) ? limits.session.history : [];
  const rows = hist.map((h) => ({ pct: num(h?.pct), at: ms(h?.asOf), reset: ms(h?.resetAt) })).filter((h) => h.pct !== null && h.at !== null && h.reset !== null);
  let measured = null;
  for (const a of rows) for (const b of rows) {
    const span = (b.at - a.at) / MIN;
    if (span < RATE_SPAN_MIN || b.pct <= a.pct || Math.abs(b.reset - a.reset) > 60 * 1000) continue;
    const r = (b.pct - a.pct) / span;
    if (measured === null || r > measured) measured = r;
  }
  return measured !== null && measured > dflt ? { rate: measured, measured, source: 'measured' } : { rate: dflt, measured, source: 'default' };
}

// can the 5-hour window hold a Fable run of `minutes`? session: readingsOf's view. room: 100 minus its pct. need: the
// run's minutes before the window resets times fableRate; after: its minutes past that reset times the rate, which must
// fit one whole new window. -> { fits, room, need, after, minutes, left, resetAt, rate, measured, source }
export function sessionRoom(limits, session, { now = Date.now(), flags = modelFlags({}), minutes = RUN_MIN_DEFAULT } = {}) {
  const { rate, measured, source } = fableRate(limits, { flags });
  const pct = Math.max(0, num(session?.pct) ?? 0);
  const reset = session?.why === 'reading' || session?.why === 'exhausted' ? ms(session.resetAt) : null;
  const left = reset !== null && reset > now ? (reset - now) / MIN : null;
  const room = Math.max(0, 100 - pct);
  const need = Math.min(minutes, left ?? minutes) * rate;
  const after = Math.max(0, minutes - (left ?? minutes)) * rate;
  return { fits: need <= room && after <= 100, room, need, after, minutes, left, resetAt: left === null ? null : session.resetAt, rate, measured, source };
}
// The words of a session-room verdict (r: sessionRoom's answer) for the model-switched row.
function roomText(r, flags) {
  const how = `at ${rateText(r.rate)} a minute (${r.source === 'measured' ? 'the steepest climb in its own readings' : `the default, a whole window in ${flags.fableWindowMinutes} Fable minutes`})`;
  if (r.need > r.room) return `the 5-hour window at ${pctText(100 - r.room)} leaves ${pctText(r.room)}, less than the ${pctText(r.need)} a ${r.minutes}-minute Fable run needs ${how}`;
  return `a ${r.minutes}-minute Fable run needs ${pctText(r.after)} of the window after its ${localHm(ms(r.resetAt))} reset (local time), more than a whole window, ${how}`;
}

// is this 5-hour reading (readLimits' session: { asOf, resetAt }, or null) no news after the last switch (prev: the
// state's current entry)? Older than the reading behind that switch; or, while the window behind a switch to Opus on the
// 5-hour rule has not reset, missing, without a reset time, or of that window or an older one.
export const SESSION_RULES = new Set(['session-cap', 'session-exhausted', 'session-room']);
export function staleSession(s, prev, now) {
  if (!isPlain(prev)) return false;
  const asOf = ms(s?.asOf), behind = ms(prev.sessionAsOf);
  if (asOf !== null && behind !== null && asOf < behind) return true;
  const lastReset = ms(prev.sessionResetAt);
  if (!SESSION_RULES.has(prev.reason) || lastReset === null || now >= lastReset) return false;
  const reset = ms(s?.resetAt);
  return reset === null || reset <= lastReset;
}

// The effective model for a new run (see the header). Side effects, each at most once: one model-switched event per
// change of the effective model, one model-reading-missing warn per local day. estMinutes decides that run only.
export function effectiveModel(seat, { now = Date.now(), pol = null, limits, estMinutes } = {}) {
  pol = isPlain(pol) ? pol : (readPolicy() || {});
  const configured = configuredOf(seat, pol);
  const flags = modelFlags(pol);
  // only a configured Fable id follows the rule; flag off is the configured model
  if (!isFable(configured)) return { model: configured, configured, reason: 'configured', since: null };
  if (!flags.on) return { model: configured, configured, reason: 'models-off', since: null };
  if (limits === undefined) limits = readLimits(now);
  if (limits === undefined) return { model: configured, configured, reason: 'no-usage-module', since: null };
  const { weekly, session } = readingsOf(limits, { now, flags, model: configured });
  const st = readState();
  const prev = isPlain(st.current) ? st.current : null;
  const roomOn = flags.fableSessionRoom;
  // a switch the start rule made before its flag went off holds nothing (that window's next reading is judged afresh)
  const held = prev && prev.reason === 'session-room' && !flags.fableSessionRoom ? { ...prev, reason: 'session-room-off' } : prev;
  // a stale 5-hour reading keeps the last switch's verdict (over only when that switch was on the 5-hour rule)
  const stale = staleSession(limits?.session || null, held, now);
  const sessionOver = stale ? SESSION_RULES.has(held.reason) : session.over;

  let model = configured, reason, text, room = null;
  if (weekly.over) {
    model = OPUS; reason = 'weekly-cap';
    text = `Fable weekly ${pctText(weekly.pct)} is at or over the ${flags.fableCapPct}% cap`;
  } else if (sessionOver) {
    model = OPUS; reason = stale ? held.reason : session.exhausted ? 'session-exhausted' : 'session-cap';
    text = stale ? 'the 5-hour window behind the last switch has not reset' : session.exhausted ? 'the 5-hour window is exhausted' : `the 5-hour window ${pctText(session.pct)} is at or over the ${flags.fableSessionCapPct}% cap`;
  } else if (roomOn && !stale && !(room = sessionRoom(limits, session, { now, flags })).fits) {
    model = OPUS; reason = 'session-room';
    text = roomText(room, flags);
  } else {
    reason = weekly.usable || session.usable ? 'under-cap' : 'no-reading';
    text = `Fable weekly ${pctText(weekly.pct)} under the ${flags.fableCapPct}% cap and the 5-hour window under ${flags.fableSessionCapPct ?? 'no'}% (reset or below)${room ? `, with room for a ${RUN_MIN_DEFAULT}-minute Fable run` : ''}`;
  }

  // an entry left from another configured model keeps only its warnedDay, so a changed default is never a model switch
  if (prev?.model && prev.model !== OPUS && prev.model !== configured) st.current = { warnedDay: prev.warnedDay ?? null };
  const had = st.current?.model || configured;
  let dirty = false;
  // no usable weekly reading counts as 0 percent, with one warn per local day
  const day = localDay(now);
  if (!weekly.usable && (prev?.warnedDay !== day)) {
    appendEvent({ type: 'model-reading-missing', level: 'warn', text: `no Fable weekly reading within ${flags.readingFreshHours} h (${weekly.why}); counted as 0% until a run's rate_limit_event fills it`, why: weekly.why }, now);
    st.current = { ...(st.current || {}), model: had, warnedDay: day };
    dirty = true;
  }
  if (model !== had) {
    const since = new Date(now).toISOString();
    appendEvent({ type: 'model-switched', level: model === OPUS ? 'warn' : 'info', from: had, to: model, reason, text: `new runs switch from ${had} to ${model}: ${text} (running units keep their model)` }, now);
    // the 5-hour reading behind this switch
    st.current = { ...(st.current || {}), model, from: had, reason, since, sessionAsOf: limits?.session?.asOf || null, sessionResetAt: limits?.session?.resetAt || null };
    dirty = true;
  }
  if (dirty) writeState(st);
  const cur = st.current || {};
  // a run longer than the default that the window cannot hold gets Opus with no state and no row
  const est = Number(estMinutes);
  if (model !== OPUS && roomOn && !stale && Number.isFinite(est) && est > RUN_MIN_DEFAULT && !sessionRoom(limits, session, { now, flags, minutes: est }).fits) {
    return { model: OPUS, configured, reason: 'session-room', since: null, run: true };
  }
  return { model, configured, reason, since: cur.model === model ? cur.since || null : null };
}

// ---------- effort ----------
export const EFFORT_LEVELS = Object.freeze(['xhigh', 'max', 'ultracode']);
const MAX_RE = /\b(design(s|ed|ing)?|spec(s|ification)?|audit(s|ed|ing)?|root[ -]?causes?|architecture)\b/i;
// Class: S at most 12 minutes, M at most 24, L more (a backlog item's size.class wins when present).
export function classOf(part = {}, task = {}) {
  const c = part?.size?.class || task?.size?.class;
  if (c === 'S' || c === 'M' || c === 'L') return c;
  const est = num(part?.estMinutes) ?? num(task?.estMinutes);
  if (est === null) return 'M';
  return est <= 12 ? 'S' : est <= 24 ? 'M' : 'L';
}
// The effort level for a run; config.runModel applies the explicit value and the xhigh floor around it.
export function effortFor({ task = {}, part = {}, pol = null } = {}) {
  task = task || {}; part = part || {};
  const explicit = [task.effort, process.env.HQ_WORKER_EFFORT].find((e) => EFFORT_LEVELS.includes(e));
  if (explicit) return explicit;
  if (part.group && (part.kind === 'research' || part.kind === 'qa')) return 'ultracode';
  const brief = [part.title, part.prompt, ...(part.n === undefined ? [task.title, task.text] : [])].filter((s) => typeof s === 'string').join('\n');
  if (classOf(part, task) === 'L' || MAX_RE.test(brief)) return 'max';
  pol = isPlain(pol) ? pol : (readPolicy() || {});
  return pol.defaults?.effort === 'max' ? 'max' : 'xhigh';
}
