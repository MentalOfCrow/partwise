// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The runtime logs and files HQ writes get a size or an age bound: every events.jsonl writer goes through appendEvent
// (rotated at 5 MB), a rotated events-<date>.jsonl file goes after KEEP_DAYS, and the *.tmp and *.bak-* files a crash
// or a hand edit leaves in runtime\ go after LEFTOVER_MS.
//   ROTATE_BYTES, KEEP_DAYS, LEFTOVER_MS   5 MB, 14 days, one day
//   rotateIfBig(file, maxBytes)        <dir>/<base>.jsonl -> <dir>/<base>-<local time YYYY-MM-DD>[-n].jsonl when it is maxBytes or
//                                      more (-2, -3 when the name is taken). The new name is claimed with a hard link,
//                                      which fails when it exists (a rename would overwrite it on Windows), then the old
//                                      name is removed. -> the new path, or null (small file, missing file, or another
//                                      writer rotated it first)
//   appendJsonl(file, rowOrRows, { maxBytes })   mkdir -p, rotateIfBig first, then one JSON line per row (an array is
//                                      rows); never throws -> true when the lines were appended, else false
//   appendEvent(file, fields, { maxBytes, now })   the one events.jsonl appender.
//                                      mkdir -p, rotateIfBig first (a rotation also runs pruneRotated), then one line
//                                      {time, ...fields}: time is the first key, a unique ISO time later than now's
//                                      millisecond, the last one this process wrote and the file's last event line;
//                                      fields.time is ignored; never throws -> the written row, or null
//   pruneRotated(file, { days, now, zone })   deletes the rotated siblings <base>-YYYY-MM-DD[-n].jsonl whose name date
//                                      (local time) is before the local date days ago, so a file rotated 15 days ago goes
//                                      and one rotated 13 days ago stays; never the live file, never a folder -> the
//                                      deleted paths. zone overrides the user's zone (tests)
//   sweepLeftovers(runtimeDir, { olderMs, now })   deletes the FILES named *.tmp or *.bak-* under runtimeDir, at any
//                                      depth, last changed more than olderMs ago; folders are never removed and symlinks
//                                      and junctions are neither followed nor removed -> the deleted paths
//   startupBounds({ env, log })        hq.mjs's one pass at server start: sweepLeftovers(<env>/runtime), then
//                                      pruneRotated(<env>/runtime/events.jsonl); one log line with the counts; never throws
// Leaf module: node built-ins only in its static imports and no top-level await, so config.mjs (which events.mjs
// imports) and the guard hook (which require()s it alone) can load it.
// The local day in a rotated name or a prune cut is local-time.mjs localDay: the user's zone, read at run time (the
// timeZone config key, else the process zone). local-time.mjs imports config.mjs, which imports this module and whose
// graph holds a top-level await, so it can be neither a static import nor a require() here: a dynamic import starts at
// load and its localDay is used once it has loaded (in the server and the CLIs, long before the first rotation or
// prune). Until then, or where it cannot load (a copy of tools\lib without it, as the guard hook's own tests make), the
// day is the process zone's, from Date's own local fields; pruneRotated's { zone } then reads that too.
import fs from 'node:fs';
import path from 'node:path';

export const ROTATE_BYTES = 5 * 1024 * 1024;
export const KEEP_DAYS = 14;
export const LEFTOVER_MS = 24 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
const MAX_DEPTH = 8;                       // runtime\ is a few folders deep; a deeper tree is not HQ's own
const LEFTOVER_RE = /\.tmp$|\.bak-/i;
let localTime = null;
import('./local-time.mjs').then((m) => { localTime = m; }, () => {});
const pad2 = (n) => String(n).padStart(2, '0');
const localDate = (ms = Date.now(), zone) => {
  const day = typeof localTime?.localDay === 'function' ? localTime.localDay(ms, { zone }) : '';
  if (day) return day;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const limitOf = (v) => (typeof v === 'number' && !Number.isNaN(v) ? v : ROTATE_BYTES);
function partsOf(file) {
  const ext = path.extname(file);
  return { dir: path.dirname(file), base: path.basename(file, ext), ext };
}

// ---------- rotation ----------
export function rotateIfBig(file, maxBytes = ROTATE_BYTES) {
  const max = limitOf(maxBytes);
  try {
    if (fs.statSync(file).size < max) return null;
    const { dir, base, ext } = partsOf(file);
    const date = localDate();
    for (let n = 1; n < 1000; n++) {
      const dest = path.join(dir, `${base}-${date}${n > 1 ? `-${n}` : ''}${ext}`);
      if (fs.existsSync(dest)) continue;
      try { fs.linkSync(file, dest); } catch (e) {
        if (e.code === 'EEXIST') continue;
        if (e.code === 'ENOENT') return null;
        // no hard links on this volume: plain rename (dest was just checked free)
        fs.renameSync(file, dest);
        return dest;
      }
      // another writer rotated and started a new small file in between: undo, nothing to rotate
      if (fs.statSync(dest).size < max) { fs.unlinkSync(dest); return null; }
      // a writer that holds the file without delete sharing blocks the unlink: undo, retry next time
      try { fs.unlinkSync(file); } catch { try { fs.unlinkSync(dest); } catch {} return null; }
      return dest;
    }
  } catch {}
  return null;
}

// ---------- append ----------
export function appendJsonl(file, rowOrRows, { maxBytes = ROTATE_BYTES } = {}) {
  try {
    const lines = (Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows]).map((r) => JSON.stringify(r)).filter((s) => typeof s === 'string');
    if (!lines.length) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotateIfBig(file, maxBytes);
    fs.appendFileSync(file, lines.join('\n') + '\n');
    return true;
  } catch {
    return false;
  }
}

// ---------- events ----------
// An event's time is its stream id (the SSE id, Last-Event-ID), so every write gets a time later than both the last
// one any caller in this process wrote and the last event line already in the file (another writer or process in the
// same millisecond): ids are unique and strictly increasing in file order, still plain ISO times.
let lastMs = 0;
const TAIL_BYTES = 16 * 1024;
// The time of the last line in the file's last 16 KB that parses to an object with a time and a type, as ms; else 0.
function lastLineMs(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return 0; }
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const got = fs.readSync(fd, buf, 0, len, size - len);
    const rows = buf.subarray(0, got).toString('utf8').split('\n');
    for (let i = rows.length - 1; i >= 0; i--) {
      const s = rows[i].trim();
      if (!s) continue;
      let e; try { e = JSON.parse(s); } catch { continue; }
      if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.type !== 'string' || !e.type) continue;
      const t = Date.parse(e.time);
      if (Number.isFinite(t)) return t;
    }
  } catch {} finally { try { fs.closeSync(fd); } catch {} }
  return 0;
}
export function appendEvent(file, fields, { maxBytes = ROTATE_BYTES, now = Date.now() } = {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (rotateIfBig(file, maxBytes)) pruneRotated(file);
    lastMs = Math.max(Number.isFinite(now) ? now : Date.now(), lastMs + 1, lastLineMs(file) + 1);
    const row = { time: '', ...fields };
    row.time = new Date(lastMs).toISOString();
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    return row;
  } catch {
    return null;
  }
}

// ---------- age bounds ----------
export function pruneRotated(file, { days = KEEP_DAYS, now = Date.now(), zone } = {}) {
  const out = [];
  try {
    const { dir, base, ext } = partsOf(file);
    const re = new RegExp(`^${esc(base)}-(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?${esc(ext)}$`, 'i');
    const cut = localDate(now - (Number(days) >= 0 ? Number(days) : KEEP_DAYS) * DAY, zone);
    const live = path.basename(file).toLowerCase();
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return out; }
    for (const name of names) {
      const m = re.exec(name);
      if (!m || name.toLowerCase() === live || m[1] >= cut) continue;
      const p = path.join(dir, name);
      try { if (!fs.lstatSync(p).isFile()) continue; fs.unlinkSync(p); out.push(p); } catch {}
    }
  } catch {}
  return out;
}

export function sweepLeftovers(runtimeDir, { olderMs = LEFTOVER_MS, now = Date.now() } = {}) {
  const out = [];
  const age = Number(olderMs) >= 0 ? Number(olderMs) : LEFTOVER_MS;
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of ents) {
      const p = path.join(dir, d.name);
      if (d.isSymbolicLink()) continue;   // a symlink or a junction (node reports both as links): never followed or removed
      if (d.isDirectory()) { if (depth < MAX_DEPTH) walk(p, depth + 1); continue; }
      if (!d.isFile() || !LEFTOVER_RE.test(d.name)) continue;
      try {
        const st = fs.lstatSync(p);
        if (!st.isFile() || now - st.mtimeMs <= age) continue;
        fs.unlinkSync(p);
        out.push(p);
      } catch {}
    }
  };
  try { if (runtimeDir && !fs.lstatSync(runtimeDir).isSymbolicLink()) walk(path.resolve(runtimeDir), 0); } catch {}
  return out;
}

// ---------- server start ----------
export function startupBounds({ env, log = null } = {}) {
  const say = (s) => { try { log?.(s); } catch {} };
  try {
    const rt = path.join(env, 'runtime');
    const swept = sweepLeftovers(rt);
    const pruned = pruneRotated(path.join(rt, 'events.jsonl'));
    say(`runtime bounds: ${swept.length} leftover file(s) (*.tmp, *.bak-*) over a day old removed, ${pruned.length} rotated events file(s) over ${KEEP_DAYS} days old deleted`);
    return { swept, pruned };
  } catch (e) {
    say(`runtime bounds: ${e?.message || e}`);
    return { swept: [], pruned: [] };
  }
}
