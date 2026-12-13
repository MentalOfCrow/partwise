// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Local time for every server time: the user's own zone, read at run time. The zone is the user config's timeZone key
// when Intl accepts it, else the process zone (Intl's own, which follows a TZ variable). No zone id, zone name or fixed
// offset is written in this file. Node built-ins and USER_CONFIG from ./config.mjs only; it reads no file, writes
// nothing and starts nothing.
//   ZONE_KEY                     'timeZone': the user config key that overrides the zone
//   zoneOf({ cfg })              the zone id in use: cfg.timeZone when Intl accepts it, else the process zone. Read on
//                                every call; the formatters are cached per zone id
//   zoneLabel(at, { zone })      the zone's short name at that instant when it is 2 to 5 capital letters, else 'local'
//   offsetMs(at, { zone })       local time minus offset-zero time at that instant, in ms
//   localParts(at, { zone })     { y, mo (1-12), d, h, mi, s, wd (0 is Sunday) }
//   localStamp(at, { zone })     'YYYY-MM-DD HH:MM'; localDay 'YYYY-MM-DD'; localClock 'HH:MM'
//   localToMs({ y, mo, d, h, mi }, { zone })   the instant of that local wall time. In a daylight-saving gap the later
//                                instant (the clock reads the wall time plus the gap there); in a repeated hour the
//                                earlier one. Fields past their range roll over (d 32 is the next month's 1st)
//   nextLocalMs(now, h, mi, { zone })   the first instant after now whose local time is h:mi (a gap day as above)
//   dayStartMs(at, { zone })     the instant of the local midnight that starts at's day (the first instant of the day
//                                when midnight itself falls in a gap)
//   taskIdStamp(at, { zone })    'YYYYMMDD-HHMM' in local time: the head of a task id, whose shape does not change
//   taskIdWindow(id)             { wall, earliest, latest } for a task id (YYYYMMDD-HHMM-xxxx, optionally /n), else
//                                null. An id carries no zone, so its head is read as clock digits only: wall is those
//                                digits as an offset-zero ms number, and every instant the id can stand for, in any
//                                zone, lies from wall - 14 h (the zones furthest ahead) to wall + 12 h (furthest behind)
// at: ms, a Date or an ISO string; it defaults to now only where the signature says so (zoneLabel, localStamp,
// taskIdStamp). An invalid at gives '' from the string helpers, NaN from the number helpers and NaN in every field of
// localParts. { zone } overrides the zone for one call; a zone Intl does not accept is ignored, as in the config.
import { USER_CONFIG } from './config.mjs';

export const ZONE_KEY = 'timeZone';
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const AHEAD_MOST = 14 * HOUR, BEHIND_MOST = 12 * HOUR;   // the widest offsets any zone has, ahead of and behind zero
const MAX_MS = 8.64e15;   // the Date range
const LOCALE = 'en-US';   // one fixed form for the digits and the short zone names, whatever the process locale
const CACHE_MAX = 512;

// ---------- the zone ----------
const accepted = new Map();   // zone id -> whether Intl takes it
function accepts(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 100) return false;
  let ok = accepted.get(zone);
  if (ok === undefined) {
    try { new Intl.DateTimeFormat(LOCALE, { timeZone: zone }); ok = true; } catch { ok = false; }
    if (accepted.size >= CACHE_MAX) accepted.clear();
    accepted.set(zone, ok);
  }
  return ok;
}
const asZone = (v) => (typeof v === 'string' ? v.trim() : '');
// The process zone. Node re-reads its own zone only when the TZ variable changes, so it is resolved again exactly then.
let seenTz = Symbol('none'), seenZone = '';
function processZone() {
  const tz = process.env.TZ;
  if (tz !== seenTz) { seenZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; seenTz = tz; }
  return seenZone;
}
export function zoneOf({ cfg = USER_CONFIG } = {}) {
  const set = asZone(cfg?.[ZONE_KEY]);
  return accepts(set) ? set : processZone();
}
const zoneFor = (zone) => { const z = asZone(zone); return accepts(z) ? z : zoneOf(); };

// ---------- formatters, one pair per zone id ----------
const formatters = new Map();
function fmt(zone) {
  let f = formatters.get(zone);
  if (!f) {
    const timeZone = zone || undefined;
    f = {
      parts: new Intl.DateTimeFormat(LOCALE, { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }),
      name: new Intl.DateTimeFormat(LOCALE, { timeZone, timeZoneName: 'short' }),
    };
    if (formatters.size >= CACHE_MAX) formatters.clear();
    formatters.set(zone, f);
  }
  return f;
}

// ---------- plain calendar arithmetic (no zone) ----------
// days from 1970-01-01 to the civil date y-mo-d; mo and d may run past their range and roll over
function civilDays(y, mo, d) {
  y += Math.floor((mo - 1) / 12);
  mo = (((mo - 1) % 12) + 12) % 12 + 1;
  if (mo <= 2) y -= 1;
  const era = Math.floor(y / 400), yoe = y - era * 400;
  const doy = Math.floor((153 * ((mo + 9) % 12) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}
// a wall time as if it stood at offset zero, in ms
const wallMs = (y, mo, d, h = 0, mi = 0, s = 0) => civilDays(y, mo, d) * DAY + h * HOUR + mi * MIN + s * SEC;
const daysIn = (y, mo) => civilDays(y, mo + 1, 1) - civilDays(y, mo, 1);

// ---------- instants ----------
function toMs(at) {
  const t = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : typeof at === 'string' && at.trim() ? Date.parse(at) : NaN;
  return Number.isFinite(t) && Math.abs(t) <= MAX_MS ? t : NaN;
}
function partsAt(t, zone) {
  const o = {};
  for (const p of fmt(zone).parts.formatToParts(t)) if (p.type !== 'literal') o[p.type] = p.value;
  const y = Number(o.year), mo = Number(o.month), d = Number(o.day);
  return { y, mo, d, h: Number(o.hour), mi: Number(o.minute), s: Number(o.second), wd: (((civilDays(y, mo, d) + 4) % 7) + 7) % 7 };
}
const offsetAt = (t, zone) => { const p = partsAt(t, zone); return wallMs(p.y, p.mo, p.d, p.h, p.mi, p.s) - Math.floor(t / SEC) * SEC; };
// The instants whose local wall time is w (a wall time at offset zero), earliest first: one on a normal day, two in a
// repeated hour, and in a gap (none really) the later instant, the one the offset before the gap gives.
function wallInstants(w, zone) {
  if (!Number.isFinite(w) || Math.abs(w) > MAX_MS - 2 * DAY) return [];
  const offs = [...new Set([offsetAt(w - DAY, zone), offsetAt(w, zone), offsetAt(w + DAY, zone)])];
  const hits = [...new Set(offs.map((o) => w - o).filter((t) => t + offsetAt(t, zone) === w))].sort((a, b) => a - b);
  return hits.length ? hits : [Math.max(...offs.map((o) => w - o))];
}

// ---------- the exports ----------
const NO_PARTS = Object.freeze({ y: NaN, mo: NaN, d: NaN, h: NaN, mi: NaN, s: NaN, wd: NaN });
const pad = (n, w = 2) => String(n).padStart(w, '0');

export function zoneLabel(at = Date.now(), { zone } = {}) {
  const t = toMs(at);
  if (Number.isNaN(t)) return '';
  const name = fmt(zoneFor(zone)).name.formatToParts(t).find((p) => p.type === 'timeZoneName')?.value || '';
  return /^[A-Z]{2,5}$/.test(name) ? name : 'local';
}
export function offsetMs(at, { zone } = {}) {
  const t = toMs(at);
  return Number.isNaN(t) ? NaN : offsetAt(t, zoneFor(zone));
}
export function localParts(at, { zone } = {}) {
  const t = toMs(at);
  return Number.isNaN(t) ? { ...NO_PARTS } : partsAt(t, zoneFor(zone));
}
export function localStamp(at = Date.now(), { zone } = {}) {
  const p = localParts(at, { zone });
  return Number.isNaN(p.y) ? '' : `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
}
export function localDay(at, { zone } = {}) {
  const p = localParts(at, { zone });
  return Number.isNaN(p.y) ? '' : `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`;
}
export function localClock(at, { zone } = {}) {
  const p = localParts(at, { zone });
  return Number.isNaN(p.y) ? '' : `${pad(p.h)}:${pad(p.mi)}`;
}
export function localToMs({ y, mo, d, h = 0, mi = 0 } = {}, { zone } = {}) {
  if (![y, mo, d, h, mi].every(Number.isInteger)) return NaN;
  return wallInstants(wallMs(y, mo, d, h, mi), zoneFor(zone))[0] ?? NaN;
}
export function nextLocalMs(now, h, mi, { zone } = {}) {
  const t = toMs(now);
  if (Number.isNaN(t) || !Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(mi) || mi < 0 || mi > 59) return NaN;
  const z = zoneFor(zone), p = partsAt(t, z);
  for (let k = 0; k <= 2; k++) for (const c of wallInstants(wallMs(p.y, p.mo, p.d + k, h, mi), z)) if (c > t) return c;
  return NaN;
}
export function dayStartMs(at, { zone } = {}) {
  const t = toMs(at);
  if (Number.isNaN(t)) return NaN;
  const z = zoneFor(zone), p = partsAt(t, z);
  return wallInstants(wallMs(p.y, p.mo, p.d), z)[0] ?? NaN;
}
export function taskIdStamp(at = Date.now(), { zone } = {}) {
  const p = localParts(at, { zone });
  return Number.isNaN(p.y) ? '' : `${pad(p.y, 4)}${pad(p.mo)}${pad(p.d)}-${pad(p.h)}${pad(p.mi)}`;
}
const TASK_ID_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-[0-9a-z]{4}(?:\/\d+)?$/i;
export function taskIdWindow(id) {
  const m = TASK_ID_RE.exec(typeof id === 'string' ? id : '');
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 23 || mi > 59) return null;
  const wall = wallMs(y, mo, d, h, mi);
  return { wall, earliest: wall - AHEAD_MOST, latest: wall + BEHIND_MOST };
}
