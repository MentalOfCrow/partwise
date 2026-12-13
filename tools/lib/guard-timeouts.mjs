// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the guard hook's timeouts per hour, for the Health screen's Guard timeouts
// line (checks.guardTimeouts in GET /api/v2/health, docs/api/health.md). The hook (tools/hooks/pretooluse-guard.mjs
// timeoutRow) appends one row to runtime/guard-timeouts.jsonl for each check that gave no decision in time:
//   { time, seat, task, part, role, tool, attempt (1 or 2), outcome ('retried': checked once more, 'denied': the call
//     was denied guard-timeout), ms }
// so a call whose first check timed out and whose retry decided is one retried row, and a call denied after its retry is
// a retried row and a denied one.
//   guardTimeoutsOf({ file, now, hours }) -> { lastHour, deniedLastHour, perHour, peak, since } or null
//     lastHour        rows (timed-out checks) in the hour before now
//     deniedLastHour  of those, the calls denied (outcome denied)
//     perHour         rows per hour for the last `hours` (24) hours, oldest first; the last entry is lastHour
//     peak            the largest perHour entry
//     since           the start of the first hour (ISO)
//   A missing file is no timeouts (zeros). null when the file cannot be read. Only the newest READ_MAX bytes are read
//   (about 5,000 rows); rows that are not JSON objects with a valid time are skipped.
// Node built-ins only and read only, so tools/lib/api/overview.mjs can load it on every health call.
import fs from 'node:fs';
import path from 'node:path';

export const FILE_NAME = 'guard-timeouts.jsonl';
export const HOURS = 24;
// The Health line is a problem from this many timed-out checks in the last hour; fewer is information.
export const BAD_PER_HOUR = 3;
const READ_MAX = 1 << 20;
const HOUR_MS = 3600 * 1000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function tail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error(`not a file: ${file}`), { code: 'EISDIR' });   // Windows opens a folder
    const size = st.size, len = Math.min(size, READ_MAX), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    return len < size ? text.slice(text.indexOf('\n') + 1) : text;   // a cut first line is not a row
  } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

export function guardTimeoutsOf({ file, env, now = Date.now(), hours = HOURS } = {}) {
  const f = file || path.join(env || '.', 'runtime', FILE_NAME);
  let text = '';
  try { text = tail(f); } catch (e) { if (e?.code !== 'ENOENT') return null; }
  const t = Number(now instanceof Date ? now.getTime() : now);
  const start = t - hours * HOUR_MS;
  const perHour = Array.from({ length: hours }, () => 0);
  let deniedLastHour = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!isObj(r)) continue;
    const at = Date.parse(r.time);
    if (!Number.isFinite(at) || at <= start || at > t) continue;
    const i = Math.min(hours - 1, Math.floor((at - start) / HOUR_MS));
    perHour[i]++;
    if (i === hours - 1 && r.outcome === 'denied') deniedLastHour++;
  }
  return { lastHour: perHour[hours - 1], deniedLastHour, perHour, peak: Math.max(0, ...perHour), since: new Date(start).toISOString() };
}
