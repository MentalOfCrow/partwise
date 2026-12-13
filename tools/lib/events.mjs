// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Event log: runtime/events.jsonl, the shared event contract (docs/api/events.md).
// One JSON line per event: {"time", "type", "level", "seat", "task", "part", "text"}; other writers
// (hq.mjs and other modules) append the same format and may add keys after "text".
//   emitEvent(ev)       append one line (rotates first at 5 MB); never throws; the event or null
//   writeEvent(fields)  the same writer for hq.mjs's hqEvent (any type, extra keys); always the event
//   rotateIfBig(max)    events.jsonl -> events-<local date>[-n].jsonl when it is max bytes or more; after a rotation the
//                       rotated files over 14 days old are deleted
//   readEvents(opts)    events oldest first, filtered by since and level, across the newest rotation
//   onEvents(cb)        every new line from any writer (1 s poll, survives rotation); returns unsubscribe
// the rotation and the 14-day prune are runtime-bounds.mjs's (rotateIfBig, pruneRotated).
// the append and its unique, strictly increasing time are runtime-bounds.mjs
// appendEvent, the one events.jsonl appender for every writer (one lastMs per process).
// Leaf module: imports only config.mjs and runtime-bounds.mjs, so hq.mjs, dispatch.mjs and the api modules can all use it.
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from './config.mjs';
import { ROTATE_BYTES, rotateIfBig as rotateFile, appendEvent, pruneRotated } from './runtime-bounds.mjs';

export { ROTATE_BYTES };
export const POLL_MS = 1000;
export const LEVELS = ['info', 'warn', 'high'];
const RANK = { info: 0, warn: 1, high: 2 };
const TYPE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ROTATED_RE = /^events-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.jsonl$/;
const TEXT_MAX = 1000;

export const eventsFile = () => path.join(ENV, 'runtime', 'events.jsonl');
const runtimeDir = () => path.dirname(eventsFile());
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const levelRank = (l) => RANK[l] ?? 0;

// A level name the filters accept, or null.
export const parseLevel = (v) => (LEVELS.includes(v) ? v : null);
// An ISO date-time with a zone (what emitEvent writes, or any offset) as epoch ms, else NaN.
export function parseSince(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return NaN;
  return Date.parse(v);
}

// A parsed line is an event when it is an object with a parseable time and a type; anything else is skipped.
function parseLine(line) {
  const s = line.trim();
  if (!s) return null;
  let e; try { e = JSON.parse(s); } catch { return null; }
  if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.type !== 'string' || !e.type) return null;
  return Number.isFinite(Date.parse(e.time)) ? e : null;
}

// ---------- write ----------
// An event's time is its stream id (the SSE id, Last-Event-ID): runtime-bounds.mjs appendEvent stamps a time later
// than both the last one this process wrote and the last line already in events.jsonl (another writer or process in
// the same millisecond), so ids are unique and strictly increasing in file order and
// still plain ISO times.
// Rotate first (a rotation also prunes), stamp a unique time, append {time, ...fields}. The event, or null when the
// write failed.
const append = (fields, maxBytes) => appendEvent(eventsFile(), fields, { maxBytes });
// opts.maxBytes: the rotation limit (tests inject a small one).
export function emitEvent(event, opts) {
  try {
    const { type, seat = null, task = null, part = null, text } = event || {};
    const level = event?.level ?? 'info';
    const maxBytes = opts?.maxBytes ?? ROTATE_BYTES;
    if (typeof type !== 'string' || !TYPE_RE.test(type) || !LEVELS.includes(level)) return null;
    const n = part === null || part === undefined || part === '' ? NaN : Number(part);
    return append({
      type,
      level,
      seat: seat ? String(seat) : null,
      task: task ? String(task) : null,
      part: Number.isInteger(n) ? n : null,
      text: oneLine(text).slice(0, TEXT_MAX),
    }, maxBytes);
  } catch {
    return null;
  }
}
// hq.mjs's hqEvent: the same rotating writer and unique time for an event it built itself (any type, extra
// keys after text). Returns {time, ...fields} even when the write failed, as hqEvent always did; never throws.
export function writeEvent(fields, opts) {
  return append(fields, opts?.maxBytes ?? ROTATE_BYTES) ?? { time: new Date().toISOString(), ...fields };
}

// ---------- rotation ----------
// Rotated files, oldest first: by local date, then the -n suffix (none = 1).
export function rotatedFiles() {
  let names = [];
  try { names = fs.readdirSync(runtimeDir()); } catch { return []; }
  return names.map((name) => ({ name, m: name.match(ROTATED_RE) })).filter((x) => x.m)
    .sort((a, b) => a.m[1].localeCompare(b.m[1]) || Number(a.m[2] || 1) - Number(b.m[2] || 1))
    .map((x) => path.join(runtimeDir(), x.name));
}

// events.jsonl -> events-<YYYY-MM-DD>.jsonl (local date; 2, -3 when taken): runtime-bounds.mjs rotateIfBig (a hard
// link claims the new name, then the old one is removed). Returns the new path, or null (small file, missing file, or
// another writer rotated it first). A rotation also deletes the rotated files over KEEP_DAYS (14) days old.
export function rotateIfBig(maxBytes = ROTATE_BYTES) {
  const dest = rotateFile(eventsFile(), maxBytes);
  if (dest) pruneRotated(eventsFile());
  return dest;
}

// ---------- read ----------
// readEvents runs on the server's loop on every GET /api/v2/events and every stream catch-up, and events.jsonl grows
// with every event, so a file is not parsed whole on each read. Each
// file's parsed events are kept with the byte offset they reach and the file's identity (file id, size, mtime, its first
// bytes): a file that grew parses only its new whole lines (a last line without its newline is parsed on each read,
// never kept); a file that shrank, was replaced or rewritten is parsed again from the start. The events are shared:
// read only. sorted: the kept events are in time order, so readEvents skips its sort.
const HEAD_BYTES = 256;
const FILE_EVENTS = new Map();   // file -> { id, size, mtimeMs, offset, head, events, sorted, lastMs }
function headOf(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); const b = Buffer.alloc(HEAD_BYTES); return b.subarray(0, fs.readSync(fd, b, 0, HEAD_BYTES, 0)).toString('latin1'); }
  catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
function fileEvents(file) {
  const st = statOf(file);
  if (!st || !st.isFile()) { FILE_EVENTS.delete(file); return { events: [], sorted: true }; }
  const id = idOf(st), size = Number(st.size), mtimeMs = Number(st.mtimeMs);
  let c = FILE_EVENTS.get(file);
  if (c && c.id === id && c.size === size && c.mtimeMs === mtimeMs) return withTail(file, c);
  const head = headOf(file) ?? '';
  if (!c || c.id !== id || size < c.size || c.head !== head.slice(0, c.head.length) || (size === c.size && c.mtimeMs !== mtimeMs)) c = { id, offset: 0, head, events: [], sorted: true, lastMs: -Infinity };
  let r = { offset: c.offset, events: [] };
  try { r = readFrom(file, c.offset, size, false); } catch {}
  for (const e of r.events) { const t = Date.parse(e.time); if (t < c.lastMs) c.sorted = false; else c.lastMs = t; c.events.push(e); }
  Object.assign(c, { offset: r.offset, size, mtimeMs, head: c.head.length < HEAD_BYTES ? head : c.head });
  FILE_EVENTS.delete(file);
  FILE_EVENTS.set(file, c);
  if (FILE_EVENTS.size > 3) FILE_EVENTS.delete(FILE_EVENTS.keys().next().value);   // events.jsonl and the rotated files read last
  return withTail(file, c);
}
// a last line past the kept offset (no newline yet): parsed for this read only, as the whole-file read did
function withTail(file, c) {
  if (c.size <= c.offset) return c;
  let tail = [];
  try { tail = readFrom(file, c.offset, c.size, true).events; } catch {}
  if (!tail.length) return c;
  const t = Date.parse(tail[0].time);
  return { events: c.events.concat(tail), sorted: c.sorted && !(t < c.lastMs) };
}
export function clearEventsCache() { FILE_EVENTS.clear(); }

// Events oldest first, newer than `since` (ISO), at or above `level`. With since: the first `limit`
// after it (page forward with since = the last time); without: the last `limit`. The newest rotated
// file is read too when since is older than the current file's first event (or there is no since
// and the current file holds fewer than limit matches). An invalid since or level is ignored here;
// the API answers 400 for them.
export function readEvents({ since = null, level = null, limit = 200 } = {}) {
  const sinceMs = since === null || since === undefined || since === '' ? null : (typeof since === 'number' ? since : Date.parse(since));
  const minRank = parseLevel(level) ? RANK[level] : 0;
  const max = Number.isInteger(limit) && limit > 0 ? limit : 200;
  const keep = (e) => (sinceMs === null || !Number.isFinite(sinceMs) || Date.parse(e.time) > sinceMs) && levelRank(e.level) >= minRank;
  const cur = fileEvents(eventsFile());
  const current = cur.events;
  let list = current.filter(keep), inOrder = cur.sorted;
  const firstMs = current.length ? Math.min(...current.slice(0, 50).map((e) => Date.parse(e.time))) : Infinity;
  const needOlder = sinceMs !== null && Number.isFinite(sinceMs) ? sinceMs < firstMs : list.length < max;
  if (needOlder) {
    const newest = rotatedFiles().at(-1);
    if (newest) {
      const old = fileEvents(newest);
      const older = old.events.filter(keep);
      inOrder = inOrder && old.sorted && !(older.length && list.length && Date.parse(older.at(-1).time) > Date.parse(list[0].time));
      list = older.concat(list);
    }
  }
  // the stable sort by time; a list already in time order (the usual case) is that order
  const sorted = inOrder ? list : list.map((e, i) => [Date.parse(e.time), i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  return sinceMs !== null && Number.isFinite(sinceMs) ? sorted.slice(0, max) : sorted.slice(-max);
}

// ---------- follow ----------
// One shared poller for every subscriber. It remembers the file's identity (inode / NTFS file index)
// and how far it read; when events.jsonl is rotated it finishes the old file under its rotated name,
// then reads the new file from the start. Only whole lines are read; a half-written last line waits.
const subs = new Set();
let timer = null, cursor = null;          // cursor: { id, offset, exists } of events.jsonl
const statOf = (f) => { try { return fs.statSync(f, { bigint: true }); } catch { return null; } };
const idOf = (st) => (st && st.ino ? String(st.ino) : null);

function readFrom(file, offset, size, final) {
  if (size <= offset) return { offset, events: [] };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    const got = fs.readSync(fd, buf, 0, buf.length, offset);
    const data = buf.subarray(0, got);
    const end = final ? data.length : data.lastIndexOf(0x0a) + 1;
    return { offset: offset + end, events: data.subarray(0, end).toString('utf8').split('\n').map(parseLine).filter(Boolean) };
  } finally { fs.closeSync(fd); }
}

function poll() {
  const file = eventsFile();
  const out = [];
  try {
    const st = statOf(file);
    const id = idOf(st);
    if (cursor.exists && (!st || (cursor.id && id !== cursor.id))) {
      // rotated (or removed): the rest of the old file, found under its new name by its identity
      const old = cursor.id && rotatedFiles().reverse().find((f) => idOf(statOf(f)) === cursor.id);
      if (old) { try { out.push(...readFrom(old, cursor.offset, Number(statOf(old).size), true).events); } catch {} }
      cursor = { id, offset: 0, exists: !!st };
    } else if (!cursor.exists && st) cursor = { id, offset: 0, exists: true };
    if (st) {
      const size = Number(st.size);
      if (size < cursor.offset) cursor.offset = 0;          // truncated in place
      const r = readFrom(file, cursor.offset, size, false);
      cursor.offset = r.offset;
      out.push(...r.events);
    }
  } catch {}
  for (const e of out) for (const cb of [...subs]) { if (subs.has(cb)) try { cb(e); } catch {} }
}

// cb(event) for every line appended after this call, by any writer. Returns the unsubscribe function.
export function onEvents(cb) {
  if (typeof cb !== 'function') return () => {};
  if (!timer) {
    const st = statOf(eventsFile());
    cursor = { id: idOf(st), offset: st ? Number(st.size) : 0, exists: !!st };
    timer = setInterval(poll, POLL_MS);
    timer.unref?.();
  } else poll();                                           // earlier subscribers get what is pending; cb starts after it
  const sub = (e) => cb(e);
  subs.add(sub);
  return () => {
    subs.delete(sub);
    if (!subs.size && timer) { clearInterval(timer); timer = null; cursor = null; }
  };
}
export const subscriberCount = () => subs.size;
