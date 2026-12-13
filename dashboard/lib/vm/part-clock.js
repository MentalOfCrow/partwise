// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the honest part clock. A part's elapsed time is the time its work attempts ran, not the wall time since
// its first start, so hours of waiting for the user or a critic's run on another seat never read as an overrun.
// Plain JS with no imports, so the dashboard view models
// the React app (dashboard/app-src/src/lib/tasks.ts imports it by relative path) and
// the Node tests all use this one copy.
//   activeMinutes(attempts, now, { kind, status })  minutes of the attempts of one kind (default 'work'), overlaps
//     counted once. The gaps between attempts (waiting for the user, needs_input, parked, paused, waiting for a seat,
//     a slot or a critic) are never counted, and neither are critic attempts on the owner's clock. An attempt still
//     open runs to now only while the part runs (status running, or reviewing for the critic's clock, or no status
//     given); a part that is waiting (needs_input, paused, parked, queued, waiting) stops its clock at that start.
//   attempts: the part's attempts as the task API gives them: [{ kind, started, ended }]; an attempt with no kind
//     counts as work (older attempts had none).
const RUNS = { work: ['running'], critic: ['reviewing'] };
const ms = (v) => (typeof v === 'string' && v ? Date.parse(v) : NaN);
const nowMs = (now) => (now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : Number(now));

/**
 * @param {Array<{kind?: string, started?: string, ended?: string | null}> | null | undefined} attempts
 * @param {number | string | Date} [now]
 * @param {{kind?: string, status?: string | null}} [opts]
 * @returns {number}
 */
export function activeMinutes(attempts, now = Date.now(), { kind = 'work', status = null } = {}) {
  const t = nowMs(now);
  const open = status === null || status === undefined || (RUNS[kind] || []).includes(status);
  const spans = [];
  for (const a of Array.isArray(attempts) ? attempts : []) {
    if (!a || (a.kind || 'work') !== kind) continue;
    const s = ms(a.started);
    if (!Number.isFinite(s)) continue;
    let e = ms(a.ended);
    if (!Number.isFinite(e)) e = open && Number.isFinite(t) ? t : s;
    if (e > s) spans.push([s, e]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  let total = 0, end = -Infinity;
  for (const [s, e] of spans) {
    if (e <= end) continue;
    total += e - Math.max(s, end);
    end = e;
  }
  return total / 60000;
}
