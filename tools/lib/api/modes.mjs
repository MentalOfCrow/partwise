// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// GET and POST /api/v2/modes and the schedule check every 30 s. Mounted by the V2_AREAS hook in tools/hq.mjs, which
// checks the token on every /api/ path before it gets here. The file logic lives in tools/lib/modes.mjs; this module
// only validates, applies and answers.
// The third mode keeps its stored and API id 'vacation'; a POST may name it 'away' in active and mode, and every
// message here calls it away. Each write names its actor in its one event: body.by (user, main or seat), else the
// user when the request carries an Origin header, else unknown (lib/modes.mjs requestActor).
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from '../config.mjs';
import { readModes, writeModes, evaluateSchedule, nightScheduleProblem, requestActor, modeId, modeWord, MODE_NAMES, FLAG_NAMES, LIMIT_RANGES, validTime, vacationBound } from '../modes.mjs';

const ROUTE = '/api/v2/modes';
// HQ_MODES_TICK_MS shortens the check for tests; 30 s otherwise
export const TICK_MS = Number(process.env.HQ_MODES_TICK_MS) > 0 ? Number(process.env.HQ_MODES_TICK_MS) : 30000;
const LIMITS = Object.keys(LIMIT_RANGES);   // maxWorkers, maxBrowserParts: night and away only
const TOP = ['active', 'mode', 'schedule', 'projects', 'flags', 'fableNightlyCapPct', ...LIMITS, 'by'];
const PER_MODE = ['schedule', 'projects', 'flags', 'fableNightlyCapPct', ...LIMITS];
const POST_BY = ['user', 'main', 'seat'];   // schedule is the timer's own, unknown is what a silent caller gets
const WORDS = MODE_NAMES.map(modeWord);    // day, night, away: the names messages give
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const list = (a) => a.join(', ');

// GET body: the mode file plus scheduleProblems, why a schedule on disk can never switch ({ night: reason }; {} when none)
export function modesView() {
  const m = readModes();
  const night = nightScheduleProblem(m);
  return { ...m, scheduleProblems: night ? { night } : {} };
}

// ids from context/projects.json (an array or {projects: [...]}, each with an id); null when the file is absent
function projectIds() {
  const f = path.join(ENV, 'context', 'projects.json');
  if (!fs.existsSync(f)) return null;
  const j = readJson(f);
  const items = Array.isArray(j) ? j : Array.isArray(j?.projects) ? j.projects : null;
  if (!items) throw bad('context/projects.json is not a readable project list; fix it before choosing projects');
  return new Set(items.map((p) => p?.id).filter((id) => typeof id === 'string'));
}
function parseSchedule(mode, s) {
  const word = modeWord(mode);
  if (!isObj(s)) throw bad('schedule must be an object');
  const keys = mode === 'night' ? ['enabled', 'start', 'end'] : ['enabled', 'from', 'to'];
  const unknown = Object.keys(s).filter((k) => !keys.includes(k));
  if (unknown.length) throw bad(`unknown ${word} schedule key(s): ${list(unknown)} (known: ${list(keys)})`);
  if (!Object.keys(s).length) throw bad('schedule is empty');
  if ('enabled' in s && typeof s.enabled !== 'boolean') throw bad(`${word} schedule enabled must be true or false`);
  for (const k of ['start', 'end']) if (k in s && !validTime(s[k])) throw bad(`night schedule ${k} must be HH:MM in 24-hour local time (00:00 to 23:59), got ${JSON.stringify(s[k])}`);
  for (const k of ['from', 'to']) if (k in s && s[k] !== null && vacationBound(s[k]) === null) throw bad(`${word} schedule ${k} must be YYYY-MM-DD, an ISO date-time or null, got ${JSON.stringify(s[k])}`);
  return s;
}
// Strict: every problem answers 400 with one message, and nothing is written. active and mode take a stored id or
// an alias ('away'); the parsed answer always holds the stored id.
export function parsePost(body) {
  if (!isObj(body)) throw bad('body must be a JSON object');
  const unknown = Object.keys(body).filter((k) => !TOP.includes(k));
  if (unknown.length) throw bad(`unknown key(s): ${list(unknown)} (allowed: ${list(TOP)})`);
  // a caller names itself (user, main or seat); none named: handleApi asks requestActor (user or unknown)
  const by = body.by === undefined ? null : body.by;
  if (by !== null && !POST_BY.includes(by)) throw bad(`by must be ${POST_BY.join(', ')}`);
  const active = 'active' in body ? modeId(body.active) : undefined;
  if (active === null) throw bad(`active must be one of ${list(WORDS)}`);
  const per = PER_MODE.filter((k) => k in body);
  const mode = 'mode' in body ? modeId(body.mode) : undefined;
  if ('mode' in body) {
    if (!mode) throw bad(`mode must be one of ${list(WORDS)}`);
    if (!per.length) throw bad(`mode ${modeWord(mode)} has nothing to change: send ${list(PER_MODE)} with it`);
  } else if (per.length) throw bad(`${list(per)} need a mode (${list(WORDS)})`);
  if (!('active' in body) && !per.length) throw bad(`nothing to change: send active, or mode with ${list(PER_MODE)}`);
  const dayLimits = mode === 'day' ? LIMITS.filter((k) => k in body) : [];
  if (dayLimits.length) throw bad(`${list(dayLimits)} ${dayLimits.length > 1 ? 'apply' : 'applies'} to the night and away modes only, not day`);
  if (mode === 'day' && per.some((k) => k !== 'flags')) throw bad(`the day mode has only flags (got ${list(per.filter((k) => k !== 'flags'))})`);
  const edit = {};
  if ('flags' in body) {
    const f = body.flags;
    if (!isObj(f) || !Object.keys(f).length) throw bad('flags must be an object like {"browser": true}');
    const unk = Object.keys(f).filter((k) => !FLAG_NAMES.includes(k));
    if (unk.length) throw bad(`unknown flag(s): ${list(unk)} (known: ${list(FLAG_NAMES)})`);
    for (const [k, v] of Object.entries(f)) if (typeof v !== 'boolean') throw bad(`flag ${k} must be true or false`);
    edit.flags = f;
  }
  if ('projects' in body) {
    const p = body.projects;
    if (!Array.isArray(p) || p.some((x) => typeof x !== 'string' || !x.trim())) throw bad('projects must be an array of project ids (strings)');
    const dup = [...new Set(p.filter((x, i) => p.indexOf(x) !== i))];
    if (dup.length) throw bad(`duplicate project id(s): ${list(dup)}`);
    const ids = projectIds();
    const missing = ids ? p.filter((x) => !ids.has(x)) : [];
    if (missing.length) throw bad(`unknown project id(s): ${list(missing)} (not in context/projects.json)`);
    edit.projects = p;
  }
  if ('fableNightlyCapPct' in body) {
    const v = body.fableNightlyCapPct;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw bad('fableNightlyCapPct must be a number from 0 to 100');
    edit.fableNightlyCapPct = v;
  }
  for (const k of LIMITS) {
    if (!(k in body)) continue;
    const [lo, hi] = LIMIT_RANGES[k], v = body[k];
    if (!Number.isInteger(v) || v < lo || v > hi) throw bad(`${k} must be a whole number from ${lo} to ${hi}, got ${JSON.stringify(v)}`);
    edit[k] = v;
  }
  if ('schedule' in body) edit.schedule = parseSchedule(mode, body.schedule);
  return { by, active, mode, edit };
}
// Rules on the schedules after the partial edit is merged in (`was`: the edited mode's schedule before).
// Night start equal to end is refused only when this POST changes start or end to get there, naming that
// field: a hand-edited file with an empty night window (see nightScheduleProblem) never blocks a POST that
// changes something else, or sends start and end back unchanged.
function checkMerged(m, p, was) {
  const n = m.modes.night.schedule, s = p.mode === 'night' ? p.edit.schedule : null;
  const changed = s ? ['start', 'end'].filter((k) => k in s && s[k] !== was[k]) : [];
  if (changed.length && n.start === n.end) throw bad(changed.length > 1 ? `night schedule start and end must differ (both ${n.start})` : `night schedule ${changed[0]} must differ from ${changed[0] === 'start' ? 'end' : 'start'} (both ${n.start})`);
  const v = m.modes.vacation.schedule;
  if (v.enabled && (!v.from || !v.to)) throw bad('an enabled away schedule needs both from and to');
  if (v.from && v.to && vacationBound(v.to, true) <= vacationBound(v.from)) throw bad('away schedule to must be after from');
}
// One write, one version bump and one event (lib/modes.mjs writeModes), for everything in the body. p.by null: 'unknown'.
export function applyPost(p) {
  return writeModes((m) => {
    if (p.active) m.active = p.active;
    let was = null;
    if (p.mode) {
      const t = m.modes[p.mode];
      const { flags, schedule, ...rest } = p.edit;
      was = { ...(t.schedule || {}) };
      if (flags) t.flags = { ...t.flags, ...flags };
      if (schedule) t.schedule = { ...t.schedule, ...schedule };
      Object.assign(t, rest);
    }
    checkMerged(m, p, was);
    return m;
  }, { by: p.by || 'unknown' });
}

// Only GET and POST on /api/v2/modes itself; any other path or method is not this route's (hq.mjs answers 404).
export async function handleApi(req, res, body, ctx) {
  let url;
  try { url = decodeURIComponent(String(req.url || '').split('?')[0]); } catch { return false; }
  if (url !== ROUTE) return false;
  if (req.method === 'GET') return void ctx.send(res, 200, modesView());
  if (req.method !== 'POST') return false;
  try {
    const before = readModes().version;
    const p = parsePost(body);
    p.by = p.by || requestActor(req.headers);
    const after = applyPost(p);
    if (after.version !== before) ctx.log(`modes: version ${after.version} by ${p.by} (${Object.keys(body).join(', ')})`);
  } catch (e) {
    if (e.status === 400) return void ctx.send(res, 400, { error: e.message });
    throw e;
  }
  return void ctx.send(res, 200, modesView());
}

let timer = null;
export function start(ctx) {
  ctx.log(`modes: start, schedule check every ${TICK_MS / 1000} s on the local clock`);
  if (timer) return;
  const tick = () => {
    try { const r = evaluateSchedule(); if (r.switched) ctx.log(`modes: schedule switched ${modeWord(r.from)} -> ${modeWord(r.active)}`); }
    catch (e) { ctx.log(`modes: schedule check failed: ${e.message}`); }
  };
  tick();
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
}
