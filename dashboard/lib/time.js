// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Dashboard time helpers.
// Every time is shown in the viewer's local time zone: the browser's, or the machine's for a
// test runner. The helpers read the Date object's local fields at run time, so daylight saving is handled
// and no zone is fixed anywhere. Only dashboard modules import them (the view models and the pages).
// Null or invalid input always gives ''.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ISO string, epoch ms or Date to epoch ms; NaN when missing or invalid.
export function toMs(value) {
  if (value === null || value === undefined || value === '') return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  return Date.parse(value);
}

function local(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return {
    day: DAYS[d.getDay()],
    date: d.getDate(),
    month: MONTHS[d.getMonth()],
    hm: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
  };
}

// 'Sat 21:30'
export function localClock(iso) {
  const t = local(iso);
  return t ? `${t.day} ${t.hm}` : '';
}

// '17:10'
export function localTime(iso) {
  const t = local(iso);
  return t ? t.hm : '';
}

// the local calendar day of a moment, as a number (days since the epoch, in local time)
const localDayNo = (ms) => Math.floor((ms - new Date(ms).getTimezoneOffset() * MIN) / DAY);

// 'Sat 17 Oct 21:30'
export function localDay(iso) {
  const t = local(iso);
  return t ? `${t.day} ${t.date} ${t.month} ${t.hm}` : '';
}

// The viewer's zone as a short label for an axis, read at run time: the browser's short zone name when it is letters
// only ('UTC', say), else 'local' (a name with a digit or a sign, like 'GMT+9', reads 'local'). at picks the moment,
// so a daylight saving change shows; locale is for tests (the browser's own by default). Never ''.
const zoneFormats = new Map();
export function localZone(at = Date.now(), locale = undefined) {
  const ms = toMs(at);
  try {
    const key = locale || '';
    if (!zoneFormats.has(key)) zoneFormats.set(key, new Intl.DateTimeFormat(locale, { timeZoneName: 'short' }));
    const part = zoneFormats.get(key).formatToParts(Number.isFinite(ms) ? ms : Date.now()).find((p) => p.type === 'timeZoneName');
    const name = part ? part.value : '';
    return /^[A-Za-z]+$/.test(name) ? name : 'local';
  } catch {
    return 'local';
  }
}

function span(ms) {
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min`;
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    const m = Math.floor((ms % HOUR) / MIN);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  return h ? `${d} d ${h} h` : `${d} d`;
}

// 'now', 'in 22 min', '22 min ago', 'in 1 h 28 min', '2 h ago', 'in 3 d 5 h', '3 d ago'
export function relative(iso, now = Date.now()) {
  const ms = toMs(iso);
  const ref = toMs(now);
  if (!Number.isFinite(ms) || !Number.isFinite(ref)) return '';
  const diff = ms - ref;
  const abs = Math.abs(diff);
  if (abs < MIN) return 'now';
  return diff > 0 ? `in ${span(abs)}` : `${span(abs)} ago`;
}

// '45 s', '12 min', '1 h 5 min'
export function duration(ms) {
  if (ms === null || ms === undefined || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < MIN) return `${Math.floor(ms / 1000)} s`;
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min`;
  const h = Math.floor(ms / HOUR);
  const m = Math.floor((ms % HOUR) / MIN);
  return m ? `${h} h ${m} min` : `${h} h`;
}

// The text half of a time trio: '17:10' today, 'Sat 21:30' on another day, and
// 'Sat 17 Oct 21:30' when more than 6 days away. "Today" is the local day of now.
export function timeText(iso, now = Date.now()) {
  const ms = toMs(iso);
  const ref = toMs(now);
  if (!Number.isFinite(ms)) return '';
  if (Number.isFinite(ref) && Math.abs(ms - ref) > 6 * DAY) return localDay(ms);
  if (Number.isFinite(ref) && localDayNo(ms) === localDayNo(ref)) return localTime(ms);
  return localClock(ms);
}
export const clock = timeText;

// Time trio for a view model: trio('reset', iso, now) gives
// {resetAt, resetText, resetIn}; trio('', iso, now) gives the bare {at, atText, atIn}.
// A missing or invalid time gives {fooAt: null, fooText: '', fooIn: ''}.
export function trio(name, iso, now = Date.now()) {
  const ms = toMs(iso);
  const ok = Number.isFinite(ms);
  const at = ok ? (typeof iso === 'string' ? iso : new Date(ms).toISOString()) : null;
  const text = ok ? timeText(ms, now) : '';
  const rel = ok ? relative(ms, now) : '';
  if (!name) return { at, atText: text, atIn: rel };
  return { [`${name}At`]: at, [`${name}Text`]: text, [`${name}In`]: rel };
}
