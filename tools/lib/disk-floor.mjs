// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The C: disk floor and the free-space trend.
// Free space on C: can fall fast (a build cache, a big download), so HQ starts no run while C: has under 15 GB free;
// trendLine gives the trend and the date it reaches that line. Pure, node built-ins and ./local-time.mjs only (the
// dates and times in trendLine read in the user's zone, with that zone's label): resources.mjs imports this, and
// admission reads no disk itself: the C: value comes from the cached CIM reading resources.mjs takes (in this build
// lib/empty-state.mjs CIM_COMMAND is empty, so there is no C: reading and the floor admits).
//   FLOOR_GB                       15
//   WAIT_DISK                      'waiting for disk': the start of every refusal (sched/waits.mjs reads it as kind 'disk')
//   diskWait(freeGB, floorGB)      '' at or over the floor or when the reading is unknown (null, NaN), else the refusal
//   CLEANUP_RISE_GB                8: a rise of more than this between two consecutive readings is a cleanup (a cleanup
//                                  frees more than that in one 30-minute step; ordinary drift stays well under it)
//   RECENT_DAYS, RECENT_MIN_H      1 and 20: the last-day fit beside the 3-day one (a 3-day fit
//                                  can read flat or rising while the last day falls fast); it counts only when its kept
//                                  rows span 20 h or more (a day of 30-minute readings spans just under 24 h)
//   EARLY_MIN_H                    16: the early date after a cleanup: a cut restarts the kept rows, so for
//                                  a day after every cleanup crossesAt stays null however fast C: falls; from 16 h of
//                                  kept rows trend also gives that
//                                  line's own date as earlyCrossesAt, and crossesAt and the one-day rule stay as they are
//   trend(rows, {now, days, floorGB}) -> {freeGB, slopeGBPerDay, crossesAt, rows, from, to[, cleanupAt][, threeDay][, earlyCrossesAt]}: rows are free.jsonl
//                                  rows {time, freeGB}; the last `days` (3) days up to now (rows after now are left out),
//                                  and of those only the readings from the last rise of more than CLEANUP_RISE_GB on (the
//                                  cleanup cut: a 3-day fit across a cleanup read a filling C: as rising);
//                                  freeGB the newest reading; slopeGBPerDay the least-squares slope over the kept rows;
//                                  crossesAt (ISO, to the minute) when that line reaches floorGB, null when C: is not
//                                  falling or the kept rows span under a day; rows the count used; from and to the first
//                                  and last row used; cleanupAt (ISO of the first kept reading) only after a cut, appended
//                                  as the last key, so with no cut the object is the same six keys as before.
//                                  Then the same fit, cut included, over the rows of the last RECENT_DAYS up to now: it wins
//                                  when its slope is lower on 2 decimals and its kept rows span RECENT_MIN_H or more, and
//                                  then slopeGBPerDay, crossesAt (from its own line), rows, from and to are its own, freeGB
//                                  is still the newest reading, and the 3-day object is appended as the last key threeDay.
//                                  A tie or a higher last-day slope gives the 3-day object exactly as before. A cut inside
//                                  the last day is the 3-day fit's last cut too, so both keep the same rows (a tie).
//                                  when the 3-day object has cleanupAt, crossesAt null, a falling slope
//                                  and kept rows spanning EARLY_MIN_H or more, earlyCrossesAt (ISO, to the minute) is where
//                                  that same line reaches floorGB, appended as the last key; otherwise there is no such key
//                                  (a falling last-day win spans RECENT_MIN_H or more, so its crossesAt is already set)
//   trendLine(t)                   one evidence line: "C: 60.0 GB free, -5.0 GB/day over 3 days, crosses 15 GB about
//                                  20 Jan" (the date in the user's zone);
//                                  after a cut the span reads "over 2.3 days since the cleanup"; with none every line is as
//                                  before; when the last day wins its span reads "over the last 24 h" with the 3-day slope
//                                  beside it: "C: 50.0 GB free, -10.0 GB/day over the last 24 h (+1.0 GB/day over 3 days),
//                                  crosses 15 GB about 20 Jan"; with earlyCrossesAt the under-a-day clause names it: "C:
//                                  30.0 GB free, -20.0 GB/day over 20 h since the cleanup (under a day of readings; early
//                                  date: 15 GB about 20 Jan 08:00 UTC)", the date, clock and zone label in the user's zone

import { localClock, localParts, zoneLabel } from './local-time.mjs';

export const FLOOR_GB = 15;
export const TREND_DAYS = 3;
export const CLEANUP_RISE_GB = 8;
export const RECENT_DAYS = 1;
export const RECENT_MIN_H = 20;
export const EARLY_MIN_H = 16;
export const WAIT_DISK = 'waiting for disk';
const H = 3600 * 1000, D = 24 * H;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;

// '' when a run may start as far as C: goes, else why not (the waiting text).
export function diskWait(freeGB, floorGB = FLOOR_GB) {
  const f = fin(freeGB);
  if (f === null || f >= floorGB) return '';
  return `${WAIT_DISK}: C: has ${f.toFixed(1)} GB free (minimum ${floorGB} GB); Partwise starts no new seat run until space is freed`;
}

export function trend(rows, { now = Date.now(), days = TREND_DAYS, floorGB = FLOOR_GB } = {}) {
  const all = (Array.isArray(rows) ? rows : [])
    .map((r) => ({ t: msOf(r?.time), y: fin(r?.freeGB) }))
    .filter((p) => p.t !== null && p.y !== null && p.t <= now && p.t >= now - days * D)
    .sort((a, b) => a.t - b.t);
  const threeDay = fit(all, floorGB, D);
  // the last day, fitted the same way, wins on a lower slope (2 decimals) over RECENT_MIN_H or more
  const recent = fit(all.filter((p) => p.t >= now - RECENT_DAYS * D), floorGB, RECENT_MIN_H * H);
  const spanMs = recent.rows ? Date.parse(recent.to) - Date.parse(recent.from) : 0;
  if (recent.slopeGBPerDay === null || threeDay.slopeGBPerDay === null || spanMs < RECENT_MIN_H * H || !(recent.slopeGBPerDay < threeDay.slopeGBPerDay)) return early(threeDay, all, floorGB);
  return { ...recent, threeDay };   // the new key, last, only when the last day wins
}

// after a cut, falling, undated and with EARLY_MIN_H or more of kept rows, the same fit's own crossing
// (the same rows and line, only the shorter span) as earlyCrossesAt, the last key; any other object is returned as it is
function early(t, all, floorGB) {
  if (!t.cleanupAt || t.crossesAt !== null || !(t.slopeGBPerDay < 0) || Date.parse(t.to) - Date.parse(t.from) < EARLY_MIN_H * H) return t;
  return { ...t, earlyCrossesAt: fit(all, floorGB, EARLY_MIN_H * H).crossesAt };
}

// one window's fit (all sorted by time); crossesAt only when the kept rows span minSpanMs or more
function fit(all, floorGB, minSpanMs) {
  // the cleanup cut: keep the readings from the last rise of more than CLEANUP_RISE_GB on
  let cut = 0;
  for (let i = 1; i < all.length; i++) if (all[i].y - all[i - 1].y > CLEANUP_RISE_GB) cut = i;
  const pts = cut ? all.slice(cut) : all;
  const out = { freeGB: null, slopeGBPerDay: null, crossesAt: null, rows: pts.length, from: null, to: null };
  if (cut) out.cleanupAt = new Date(pts[0].t).toISOString();   // the seventh key, last, only after a cut
  if (!pts.length) return out;
  const first = pts[0], last = pts[pts.length - 1];
  Object.assign(out, { freeGB: r2(last.y), from: new Date(first.t).toISOString(), to: new Date(last.t).toISOString() });
  if (pts.length < 2 || last.t === first.t) return out;
  // least squares in days from the first kept row
  const xs = pts.map((p) => (p.t - first.t) / D), n = pts.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = pts.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0, sxx = 0;
  pts.forEach((p, i) => { sxy += (xs[i] - mx) * (p.y - my); sxx += (xs[i] - mx) ** 2; });
  const slope = sxy / sxx;
  out.slopeGBPerDay = r2(slope);
  if (!(slope < 0) || last.t - first.t < minSpanMs) return out;
  // where the fitted line reaches the floor (a past time when the line is already under it), to the minute
  const x = mx + (floorGB - my) / slope;
  out.crossesAt = new Date(Math.round((first.t + x * D) / 60000) * 60000).toISOString();
  return out;
}

const spanText = (ms) => (ms >= D ? `${r1(ms / D)} day${r1(ms / D) === 1 ? '' : 's'}` : `${Math.max(1, Math.round(ms / 3600000))} h`);
const spanOf = (f) => `${spanText(Date.parse(f.to) - Date.parse(f.from))}${f.cleanupAt ? ' since the cleanup' : ''}`;   // a fit's span words
// '20 Jan' and '20 Jan 08:00 UTC' (or '... local'): the day, clock and zone label in the user's zone
const dayText = (iso) => { const p = localParts(iso); return `${p.d} ${MONTHS[p.mo - 1]}`; };
const timeText = (iso) => `${dayText(iso)} ${localClock(iso)} ${zoneLabel(iso)}`;
const signed = (n) => `${n > 0 ? '+' : ''}${n.toFixed(1)}`;

export function trendLine(t, { floorGB = FLOOR_GB } = {}) {
  if (!t || !t.rows || fin(t.freeGB) === null) return 'C: no free-space readings in runtime\\disk\\free.jsonl for the last 3 days';
  const head = `C: ${t.freeGB.toFixed(1)} GB free`;
  const since = t.cleanupAt ? ' since the cleanup' : '';
  if (fin(t.slopeGBPerDay) === null) return `${head} (one reading${since}, no trend yet)`;
  // when the last day's fit won, its span reads "the last ..." with the 3-day slope beside it
  const w = t.threeDay && fin(t.threeDay.slopeGBPerDay) !== null ? t.threeDay : null;
  const span = w ? `the last ${spanOf(t)} (${signed(w.slopeGBPerDay)} GB/day over ${spanOf(w)})` : spanOf(t);
  const slope = `${signed(t.slopeGBPerDay)} GB/day over ${span}`;
  if (t.crossesAt) return `${head}, ${slope}, ${Date.parse(t.crossesAt) <= Date.parse(t.to) ? `under ${floorGB} GB on trend since about` : `crosses ${floorGB} GB about`} ${dayText(t.crossesAt)}`;
  if (!(t.slopeGBPerDay < 0)) return `${head}, ${slope}, not falling`;
  if (t.earlyCrossesAt) return `${head}, ${slope} (under a day of readings; early date: ${floorGB} GB about ${timeText(t.earlyCrossesAt)})`;
  return `${head}, ${slope} (under a day of readings, no crossing date yet)`;
}
