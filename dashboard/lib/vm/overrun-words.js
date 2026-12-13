// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A part that has worked over 60 minutes, in one plain line. Pure ESM: no fetch, no DOM, no clock, no node built-ins,
// so the view models (vm/plain-words.js) and the app bundle (lib/api.ts) load this one copy.
// The part record (its status.json, the task detail's part, a seat card or a queue row that copies them) may carry
//   overrun    { state: 'asked' | 'answered' | 'finishing' | 'split' | 'no-reply', workedMin, askedAt, leftMin,
//              status (the seat's one-line status), splitTo (the new part's n), splitSeat }
//   splitFrom  the n of the part this one picks up the rest of (a record with { part } reads the same)
// Both may be absent (an older part): the line is '' then.
//   overrunWords(part, { seat, status })  '' or one line:
//     asked      'Worked 64 min, over the 60 min mark: HQ asked for a status'
//     no-reply   'Worked 64 min: no status reply yet'
//     answered, finishing   'Worked 64 min: about 15 min left, finishing here'
//     split      'Worked 64 min: the rest moved to part 6 (worker-8)'
//     splitFrom  'Picks up the rest of part 2' (a part with both reads its own overrun)
//   The seat's status follows as '. The seat says: <status>' (plain words, at most STATUS_MAX characters), last, so a
//   cut slot drops it first. seat: false leaves out the seat name and status: false the seat's status (the Merge queue
//   page shows no seat names and no free text).
import { plainLive } from './plain-title.js';

export const OVERRUN_STATES = Object.freeze(['asked', 'answered', 'finishing', 'split', 'no-reply']);
export const STATUS_MAX = 80;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const partNo = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const SEAT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3).replace(/[\s,;:.-]+$/, '')}...` : s);

// the seat's one-line status as plain words: no ids, paths or commands (plainLive), no long dashes, no closing stop
function statusOf(v) {
  if (typeof v !== 'string' || !v.trim()) return '';
  const t = plainLive(v.replace(/[‒-―]/g, '-').replace(/\s+/g, ' ').trim()).replace(/[\s.]+$/, '');
  return t ? cut(t, STATUS_MAX) : '';
}

/**
 * The part's over-60-minutes check in one plain line; '' when the part carries neither overrun nor splitFrom.
 * @param {any} part  a part record, or anything that carries its overrun and splitFrom
 * @param {{ seat?: boolean, status?: boolean }} [opts]
 * @returns {string}
 */
export function overrunWords(part, { seat = true, status = true } = {}) {
  if (!isObj(part)) return '';
  const o = isObj(part.overrun) && OVERRUN_STATES.includes(part.overrun.state) ? part.overrun : null;
  if (!o) {
    const from = partNo(part.splitFrom) ?? (isObj(part.splitFrom) ? partNo(part.splitFrom.part) : null);
    return from ? `Picks up the rest of part ${from}` : '';
  }
  const worked = whole(o.workedMin);
  const lead = worked !== null ? `Worked ${worked} min` : 'Worked over 60 min';
  const left = whole(o.leftMin);
  let line;
  switch (o.state) {
    case 'asked': line = worked !== null ? `${lead}, over the 60 min mark: Partwise asked for a status` : `${lead}: Partwise asked for a status`; break;
    case 'no-reply': line = `${lead}: no status reply yet`; break;
    case 'split': {
      const to = partNo(o.splitTo);
      const who = seat && typeof o.splitSeat === 'string' && SEAT_RE.test(o.splitSeat.trim()) ? ` (${o.splitSeat.trim()})` : '';
      line = `${lead}: the rest moved to ${to ? `part ${to}` : 'a new part'}${who}`;
      break;
    }
    // 0 min left reads 'finishing now', never 'about 0 min left'
    default: line = left === 0 ? `${lead}: finishing now` : left !== null ? `${lead}: about ${left} min left, finishing here` : `${lead}: the run slot answered, finishing here`;
  }
  const said = status && o.state !== 'asked' && o.state !== 'no-reply' ? statusOf(o.status) : '';
  return said ? `${line}. The run slot says: ${said}` : line;
}
