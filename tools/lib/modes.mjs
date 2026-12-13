// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Modes: runtime/modes.json, read with every missing key defaulted, written atomically with a version bump, and
// switched by the night and away schedules on this machine's own clock (its local time zone, daylight saving
// included). Routes: tools/lib/api/modes.mjs.
// The third mode is stored as 'vacation', the id every reader of the file uses. People read it as Away (MODE_WORDS),
// and a caller may name it 'away' (modeId). Night and away also carry maxWorkers and maxBrowserParts (LIMIT_DEFAULTS).
//
//   readModes({ env })                  the file with every missing key defaulted (missing file = defaults); env: read
//                                       another state folder's runtime/modes.json instead of this one's
//   normalize(raw)                      a modes object as readModes returns it: defaults filled, flags checked
//   modeId(name), modeWord(id)          a mode name or alias ('away') -> its stored id, or null; a stored id -> the
//                                       word a person reads ('away' for vacation)
//   writeModes(patch | fn, { by, now }) bump version; since and by only when active changes; paused untouched
//   evaluateSchedule({ now })           switch active when a schedule boundary was crossed (by 'schedule')
//   scheduledMode(m, t)                 the mode the schedules ask for at t; lastBoundary(m, now): the last change
//   inNightWindow(m, t)                 t is inside the enabled night schedule's window, in local time
//   nightScheduleProblem(m)             why the night schedule can never switch (start equals end), or null
//   vacationBound(s, isEnd)             an away date or date-time as epoch ms, or null
//   clockNow()                          HQ_FAKE_NOW_FILE (an ISO time, re-read on every call) or Date.now()
//   diffModes(a, b), changesText(list)  the keys a write changed, [{ key, from, to }], and as one line
//   requestActor(headers)               who sent a POST that names no by: 'user' or 'unknown'
//
// Leaf module: imports only config.mjs. Every write appends exactly one line to runtime/events.jsonl that names the
// actor (BY_NAMES; unknown when the writer names none) and each changed key with its old and new value: mode-changed
// when active switched, mode-updated otherwise. The paused block belongs to lib/pause.mjs, which writes it and logs
// its own event: every write here keeps it exactly as found on disk.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';
// The maintenance hook is not in this build: the stand-ins run no maintenance step, and a mode boundary's scheduler
// trigger has no scheduler to wake.
const maintenanceTick = () => {};
const maintenanceDeps = () => ({ trigger: () => {} });

export const MODE_NAMES = ['day', 'night', 'vacation'];
// what a person reads for each stored id, and the names a caller may use instead of an id
export const MODE_WORDS = Object.freeze({ day: 'day', night: 'night', vacation: 'away' });
export const MODE_ALIASES = Object.freeze({ away: 'vacation' });
export const FLAG_NAMES = ['outsideProject', 'browser'];
// who a write names: the user at the dashboard, the schedule's own timer, main, a run that names itself ('seat', the
// id runs send), or unknown when the writer names none
export const BY_NAMES = ['user', 'schedule', 'main', 'seat', 'unknown'];
export const modesFile = () => path.join(PATHS.runtime, 'modes.json');
export const eventsFile = () => path.join(PATHS.runtime, 'events.jsonl');

export const modeId = (name) => (typeof name !== 'string' ? null : MODE_NAMES.includes(name) ? name : Object.hasOwn(MODE_ALIASES, name) ? MODE_ALIASES[name] : null);
export const modeWord = (id) => (typeof id === 'string' && Object.hasOwn(MODE_WORDS, id) ? MODE_WORDS[id] : String(id));

const MIN = 60 * 1000, HOUR = 60 * MIN;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };

// ---------- clock ----------
// Tests and rehearsals move time by writing an ISO string into the file named by HQ_FAKE_NOW_FILE.
export function clockNow() {
  const f = process.env.HQ_FAKE_NOW_FILE;
  if (f) {
    try { const ms = Date.parse(fs.readFileSync(f, 'utf8').trim()); if (Number.isFinite(ms)) return ms; } catch {}
  }
  return Date.now();
}

// ---------- the file ----------
const flags = () => ({ outsideProject: false, browser: false });
// night and away run at most this many workers and browser slots (the resource guard reads them from
// runtime/modes.json; a missing key means these defaults). Day has neither.
export const LIMIT_DEFAULTS = { maxWorkers: 4, maxBrowserParts: 1 };
export const LIMIT_RANGES = { maxWorkers: [1, 20], maxBrowserParts: [0, 5] };
export function defaultModes() {
  return {
    version: 1, active: 'day', since: null, by: null,
    paused: { on: false, since: null, by: null },
    modes: {
      day: { flags: flags() },
      night: { projects: [], flags: flags(), schedule: { enabled: false, start: null, end: null }, fableNightlyCapPct: 30, ...LIMIT_DEFAULTS },
      vacation: { projects: [], flags: flags(), schedule: { enabled: false, from: null, to: null }, fableNightlyCapPct: 30, ...LIMIT_DEFAULTS },
    },
  };
}
// Missing or wrongly typed keys take the default; keys the default does not know are kept after
// the known ones, so the file always reads in contract order.
function fill(def, raw) {
  if (isObj(def)) {
    const src = isObj(raw) ? raw : {};
    const out = {};
    for (const k of Object.keys(def)) out[k] = fill(def[k], src[k]);
    for (const k of Object.keys(src)) if (!(k in out)) out[k] = src[k];
    return out;
  }
  if (Array.isArray(def)) return Array.isArray(raw) ? raw : def;
  if (def === null) return raw === undefined ? null : raw;
  return typeof raw === typeof def ? raw : def;
}
function readRaw(file = modesFile()) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return isObj(j) ? j : null; } catch { return null; }
}
export function normalize(raw) {
  const out = fill(defaultModes(), raw || {});
  if (!Number.isInteger(out.version) || out.version < 1) out.version = 1;
  if (!MODE_NAMES.includes(out.active)) out.active = 'day';
  // flags are a closed set: a flag this build does not know (a retired one an older file still carries) reads as
  // gone, and the next write leaves it out
  for (const k of MODE_NAMES) out.modes[k].flags = Object.fromEntries(FLAG_NAMES.map((f) => [f, out.modes[k].flags[f]]));
  return out;
}
export function readModes(opts = {}) { const env = opts?.env; return normalize(readRaw(env ? path.join(path.resolve(env), 'runtime', 'modes.json') : modesFile())); }

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  // the guard hook reads this file on every tool call: Windows refuses a rename onto a file open for a moment
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
// one line of the shared event contract: time, type, level, the three ids a line may carry (all null here), text
export function appendEvent(ev, now = clockNow()) {
  const line = { time: new Date(now).toISOString(), type: ev.type, level: ev.level || 'info', seat: ev.seat ?? null, task: ev.task ?? null, part: ev.part ?? null, text: String(ev.text || '').replace(/\s+/g, ' ').trim() };
  fs.mkdirSync(path.dirname(eventsFile()), { recursive: true });
  fs.appendFileSync(eventsFile(), JSON.stringify(line) + '\n');
}
function merge(into, patch) {
  for (const [k, v] of Object.entries(patch)) into[k] = isObj(v) && isObj(into[k]) ? merge(into[k], v) : clone(v);
  return into;
}
// ---------- what changed, and who ----------
// Every leaf (arrays whole) that differs between a and b, as { key: 'modes.night.projects', from, to }, in b's key
// order then keys only a has. skip: top-level keys left out (writeModes: the bookkeeping and the paused block).
export function diffModes(a, b, { skip = ['version', 'since', 'by', 'paused'] } = {}) {
  const out = [];
  const walk = (x, y, at) => {
    if (isObj(x) && isObj(y)) {
      for (const k of [...new Set([...Object.keys(y), ...Object.keys(x)])]) if (!(at === '' && skip.includes(k))) walk(x[k], y[k], at ? `${at}.${k}` : k);
    } else if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ key: at, from: x === undefined ? null : clone(x), to: y === undefined ? null : clone(y) });
  };
  walk(a, b, '');
  return out;
}
const CHANGE_MAX = 900;
const valText = (v) => { const s = JSON.stringify(v ?? null); return s.length > 160 ? `${s.slice(0, 157)}...` : s; };
// "modes.night.projects [] -> ["project-a"]; modes.night.schedule.enabled false -> true", or "no key changed"
export function changesText(list) {
  let s = '';
  for (const [i, c] of (list || []).entries()) {
    const one = `${c.key} ${valText(c.from)} -> ${valText(c.to)}`;
    if (s && s.length + one.length + 2 > CHANGE_MAX) return `${s}; and ${list.length - i} more`;
    s = s ? `${s}; ${one}` : one;
  }
  return s || 'no key changed';
}
// A POST to /api/v2/modes that names no by: 'user' when the request carries an Origin header, else 'unknown', never a
// silent 'user'. The front door (http-guard.mjs) has already refused an Origin that is not the server's own, but any
// caller with the token can send the server's own, so the header is a label, not a proof of a page.
// headers: Node's lower-cased request headers.
export function requestActor(headers = {}) {
  const h = headers || {};
  return h.origin !== undefined ? 'user' : 'unknown';
}
// patch: a partial modes object merged in (arrays replace), or fn(modes) that edits it (or returns a new one).
// active may be a stored id or an alias ('away'); the file always gets the stored id.
// Nothing changed: no write, no version bump, no event. Returns the modes as written (or as they are).
// by: one of BY_NAMES; a writer that names none is recorded as 'unknown'.
export function writeModes(patch, { by = 'unknown', now = clockNow() } = {}) {
  if (!BY_NAMES.includes(by)) throw Object.assign(new Error(`by must be one of ${BY_NAMES.join(', ')}`), { status: 400 });
  const raw = readRaw();
  const cur = normalize(raw);
  let next = clone(cur);
  if (typeof patch === 'function') next = patch(next) || next;
  else if (isObj(patch)) merge(next, patch);
  const id = isObj(next) ? modeId(next.active) : null;
  if (!id) throw Object.assign(new Error(`active must be one of ${MODE_NAMES.map(modeWord).join(', ')}`), { status: 400 });
  next.active = id;
  next = normalize(next);
  next.version = cur.version;
  const switched = next.active !== cur.active;
  if (switched) { next.since = new Date(now).toISOString(); next.by = by; }
  if (JSON.stringify({ ...next, paused: null }) === JSON.stringify({ ...cur, paused: null })) return cur;
  next.paused = raw && 'paused' in raw ? raw.paused : cur.paused;
  next.version = cur.version + 1;
  const changes = diffModes(cur, next);
  writeAtomic(modesFile(), JSON.stringify(next, null, 2) + '\n');
  // one event per write, whatever changed
  const others = changes.filter((c) => c.key !== 'active');
  if (switched) appendEvent({ type: 'mode-changed', text: `Mode ${modeWord(cur.active)} -> ${modeWord(next.active)} by ${by} (version ${next.version})${others.length ? `; also ${changesText(others)}` : ''}` }, now);
  else appendEvent({ type: 'mode-updated', text: `Modes version ${next.version} by ${by}, mode stays ${modeWord(next.active)}: ${changesText(changes)}` }, now);
  return next;
}

// ---------- schedules (local time) ----------
// Every wall time here is this machine's own clock: local Date getters read it, and an instant is built from local
// date parts (new Date(year, month, day, hour, minute)), never by adding 24 hours, so a day that daylight saving makes
// 23 or 25 hours long still runs from one local midnight to the next.
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const validTime = (s) => typeof s === 'string' && HM_RE.test(s);
const minutesOf = (hm) => { const m = HM_RE.exec(hm); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const localMinutes = (t) => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
const offsetOf = (t) => new Date(t).getTimezoneOffset();
// The instant the local clock reads hm on the local day k days after t's own. A reading the spring-forward jump skips
// (02:30 on the night the clock goes from 02:00 to 03:00) never shows on the clock, so the window starts at the jump
// itself: the first minute on the new offset.
function wallTime(t, k, hm) {
  const d = new Date(t), m = minutesOf(hm);
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, Math.floor(m / 60), m % 60).getTime();
  if (localMinutes(at) === m) return at;
  let lo = at - 3 * HOUR, hi = at;
  if (offsetOf(lo) === offsetOf(hi)) return at;
  while (hi - lo > MIN) {
    const mid = lo + Math.floor((hi - lo) / (2 * MIN)) * MIN;
    if (offsetOf(mid) === offsetOf(hi)) hi = mid; else lo = mid;
  }
  return hi;
}
const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
const ISO_RE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/i;
// a real calendar day (2026-02-30 is not one), checked on the calendar alone, with no time zone in it
const realDay = (y, mo, d) => { const p = new Date(Date.UTC(y, mo - 1, d)); return p.getUTCFullYear() === y && p.getUTCMonth() === mo - 1 && p.getUTCDate() === d; };
// An away bound. YYYY-MM-DD is a whole local day: from is its local midnight and to (isEnd) the next local midnight,
// both built from the date parts. An ISO date-time is that instant: local time when it has no zone, its own offset
// (Z or +hh:mm) when it has one. Null for anything else, impossible dates and times included.
export function vacationBound(s, isEnd = false) {
  if (typeof s !== 'string') return null;
  let m = DATE_RE.exec(s);
  if (m) {
    const [y, mo, d] = m.slice(1, 4).map(Number);
    return realDay(y, mo, d) ? new Date(y, mo - 1, d + (isEnd ? 1 : 0)).getTime() : null;
  }
  if (!(m = ISO_RE.exec(s))) return null;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] || '0'].map(Number);
  const ms = m[7] ? Math.floor(Number(`0${m[7]}`) * 1000) : 0;
  if (!realDay(y, mo, d) || h > 23 || mi > 59 || sec > 59) return null;
  if (!m[8]) return new Date(y, mo - 1, d, h, mi, sec, ms).getTime();
  if (m[8].toUpperCase() === 'Z') return Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  const oh = Number(m[8].slice(1, 3)), om = Number(m[8].slice(4, 6));
  if (oh > 23 || om > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, sec, ms) - (m[8][0] === '-' ? -1 : 1) * (oh * 60 + om) * MIN;
}
function vacationRange(m) {
  const v = m.modes.vacation.schedule;
  if (v.enabled !== true) return null;
  const from = vacationBound(v.from), to = vacationBound(v.to, true);
  return from !== null && to !== null && to > from ? { from, to } : null;
}
// A night schedule whose start equals its end (only a hand edit makes one: POST refuses it) is an empty window,
// so the schedule never asks for night. -> the reason GET /api/v2/modes shows, or null.
export function nightScheduleProblem(m) {
  const n = m.modes.night.schedule;
  return validTime(n.start) && n.start === n.end ? `night schedule start and end are both ${n.start}: an empty window, so the schedule never switches to night; set a different start or end` : null;
}
// The night schedule's own window at time t, whatever the away schedule says: enabled, start and end valid and
// different, t from start up to end on the local clock (over midnight when start is later).
export function inNightWindow(m, t) {
  const n = m.modes.night.schedule;
  const s = minutesOf(n.start), e = minutesOf(n.end);
  if (n.enabled !== true || s === null || e === null || s === e) return false;
  const x = localMinutes(t);
  return s < e ? x >= s && x < e : x >= s || x < e;
}
// The mode the schedules ask for at time t: away wins over night, otherwise day.
export function scheduledMode(m, t) {
  const v = vacationRange(m);
  if (v && t >= v.from && t < v.to) return 'vacation';
  return inNightWindow(m, t) ? 'night' : 'day';
}
// The last instant at or before now where scheduledMode changes, or null when there is none. The night candidates
// are the start and end on today's local day and the two before it.
export function lastBoundary(m, now) {
  const c = [];
  const n = m.modes.night.schedule;
  if (n.enabled === true && validTime(n.start) && validTime(n.end)) {
    for (let k = -2; k <= 0; k++) for (const hm of [n.start, n.end]) c.push(wallTime(now, k, hm));
  }
  const v = vacationRange(m);
  if (v) c.push(v.from, v.to);
  for (const t of c.filter((x) => x <= now).sort((a, b) => b - a)) if (scheduledMode(m, t) !== scheduledMode(m, t - 1)) return t;
  return null;
}
// Switches active only when a boundary was crossed after the last switch: a manual toggle holds
// until the next boundary. Returns { switched, active, scheduled, boundary, from? }.
export function evaluateSchedule({ now = clockNow(), deps = {} } = {}) {
  try { maintenanceTick({ now, deps }); } catch {}
  const m = readModes();
  const scheduled = scheduledMode(m, now);
  const boundary = lastBoundary(m, now);
  const since = m.since ? Date.parse(m.since) : NaN;
  const held = boundary === null || (Number.isFinite(since) && since >= boundary);
  if (held || m.active === scheduled) return { switched: false, active: m.active, scheduled, boundary };
  const next = writeModes({ active: scheduled }, { by: 'schedule', now });
  (deps.trigger || maintenanceDeps(now).trigger)('mode-boundary');   // a mode boundary is a scheduler trigger
  return { switched: true, from: m.active, active: next.active, scheduled, boundary };
}
