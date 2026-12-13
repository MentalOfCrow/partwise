// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Per-file read cache for GET /api/v2/overview and GET /api/v2/health (tools/lib/api/overview.mjs), so a call does not
// read every file again. The overview reads task.json and every part's
// status.json in the task folders on each call; this keeps each file's parsed value keyed by its path and
// re-reads the file only when its mtime or size changed, so a warm call stats the files instead of reading
// and parsing them. A changed file is re-read on the next call. A missing file reads as null and is checked
// again on the next call; a file that does not parse caches null until it changes.
//
//   entryOf(file, parse)          { value, mtime, mtimeMs, size } or null for a missing file; value = parse(text),
//                                 null when parse throws. The entry is reused while mtime and size stay and the
//                                 same parse function asks; mtime is the stat's Date (readTasks gives parts
//                                 their status.json mtime as at).
//   readJsonCached(file, pick)    pick(JSON of the file), null for a missing or broken file or when pick says so
//   readTail(file, maxBytes)      the newest maxBytes of a log file as text, cut at a line start (the overview's
//                                 history scan is capped with it); cached by mtime and size too
//   clearCache  cacheStats    for tests: drop every entry; { entries, hits, reads }
//
// The cache holds at most MAX_ENTRIES files, least recently used out first (a round figure that covers some hundreds of
// task folders with their parts). Callers keep only the fields they need in parse, so each entry stays small.
//
// The server's read cache: many modules read the same files with fs.readFileSync again and again on the
// server's event loop. With a busy state folder and dashboard polls, the dispatcher's 1.5 s
// tick reads runtime/hq-config.json many times a second and every task.json of its tasks each tick, and GET /api/tasks
// reads hundreds of files per call; an open costs far more than a stat, so ticks and loop lag grow with the folder. installReadCache patches fs.readFileSync for text reads (an encoding given, no flag) of
// files under its roots: each read stats the file and returns the text it read last while mtime, size and file id stay
// the same; anything else reads as without the cache (a missing file still throws).
// A file whose mtime was under RACY_MS old when it was read is not kept (a same-size write inside the file system's
// clock tick keeps mtime and size: git's racy-clean rule), and this process's own writes through fs drop the entry.
// At most READ_CACHE_FILES files and READ_CACHE_BYTES of text, least recently used out first; files over
// READ_CACHE_FILE_MAX are never kept. Only the server installs it (tools/hq.mjs serve); HQ_READ_CACHE=0 leaves fs as is.
// Most of what this cache can hold is a few big texts read once or changed
// every minute (runtime\events.jsonl and run logs, out.jsonl, read whole by overhead.mjs) kept as two-byte strings:
// one character past U+00FF makes V8 keep a text at two bytes a character, so a run log takes about twice its file
// size. Text is counted at that size (textBytes), a
// text over READ_CACHE_FILE_MAX (1 MB) at that size is never kept, and READ_CACHE_BYTES is 48 MB of it.
//   installReadCache({ roots })   patch fs (idempotent); roots: the folders whose files may be kept
//   uninstallReadCache          tests: fs as it was, the entries dropped
//   readCacheStats              { on, files, bytes, hits, misses, racy, big } (big: texts over the cap read, not kept)
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

export const MAX_ENTRIES = 20000;
const cache = new Map();   // path -> { parse, mtimeMs, size, mtime, value }
let hits = 0, reads = 0;

function statOf(file) { try { return fs.statSync(file); } catch { return null; } }
function remember(file, e) {
  cache.delete(file);
  cache.set(file, e);
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return e;
}
// Stat first, read after: a write that lands in between stores the new text under the older stat, so the
// next call sees a different stat and reads once more. Never the other way round (an old text kept).
function cached(file, parse, read) {
  const st = statOf(file);
  if (!st || !st.isFile()) { cache.delete(file); return null; }
  const c = cache.get(file);
  if (c && c.parse === parse && c.mtimeMs === st.mtimeMs && c.size === st.size) { hits++; return remember(file, c); }
  reads++;
  let value = null;
  try { value = parse(read(st)); } catch { value = null; }
  return remember(file, { parse, mtimeMs: st.mtimeMs, size: st.size, mtime: st.mtime, value });
}

export const entryOf = (file, parse) => cached(file, parse, () => fs.readFileSync(file, 'utf8'));
// One parse function per pick, made once, so every call with the same pick reuses its entries.
const jsonParsers = new WeakMap();
const identity = (j) => j;
export function readJsonCached(file, pick = identity) {
  let parse = jsonParsers.get(pick);
  if (!parse) jsonParsers.set(pick, parse = (text) => pick(JSON.parse(text)));
  return entryOf(file, parse)?.value ?? null;
}

// The newest maxBytes of the file, starting at a line start: when the file is longer, the first whole line
// kept is the first one that begins inside the slice (a cut line is dropped, never half parsed).
const tailParsers = new Map();
export function readTail(file, maxBytes) {
  let parse = tailParsers.get(maxBytes);
  if (!parse) tailParsers.set(maxBytes, parse = (text) => text);
  return cached(file, parse, (st) => {
    if (st.size <= maxBytes) return fs.readFileSync(file, 'utf8');
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(maxBytes + 1);   // one byte before the slice tells whether it starts a line
      const got = fs.readSync(fd, buf, 0, buf.length, st.size - maxBytes - 1);
      const b = buf.subarray(0, got);
      const nl = b[0] === 0x0a ? 0 : b.indexOf(0x0a);
      return nl < 0 ? '' : b.subarray(nl + 1).toString('utf8');
    } finally { fs.closeSync(fd); }
  })?.value ?? '';
}

export function clearCache() { cache.clear(); hits = 0; reads = 0; }
export const cacheStats = () => ({ entries: cache.size, hits, reads });

// ---------- the server's read cache ----------
export const RACY_MS = 3000;   // over the coarsest mtime step HQ may meet (FAT's 2 s; NTFS and exFAT are finer)
export const READ_CACHE_FILES = 6000;
export const READ_CACHE_BYTES = 48 * 1024 * 1024;
export const READ_CACHE_FILE_MAX = 1024 * 1024;
// the bytes V8 keeps a string in (one a character for Latin-1 text, two once any character is past U+00FF)
const WIDE = /[^\u0000-\u00ff]/;
export const textBytes = (text) => (WIDE.test(text) ? text.length * 2 : text.length);
const RC = { on: false, roots: [], files: new Map(), bytes: 0, hits: 0, misses: 0, racy: 0, big: 0, orig: null };
const keyOf = (p) => (typeof p === 'string' ? path.resolve(p).toLowerCase() : null);
const keptUnder = (key) => RC.roots.some((r) => key.startsWith(r));
function forget(p) { const k = keyOf(p); const e = k && RC.files.get(k); if (e) { RC.files.delete(k); RC.bytes -= e.bytes; } }
function keep(key, e) {
  forget(key);
  RC.files.set(key, e);
  RC.bytes += e.bytes;
  while (RC.files.size > READ_CACHE_FILES || RC.bytes > READ_CACHE_BYTES) { const [k, old] = RC.files.entries().next().value; RC.files.delete(k); RC.bytes -= old.bytes; }
}
function readCached(p, opt) {
  const { readFileSync, statSync } = RC.orig;
  const enc = typeof opt === 'string' ? opt : opt && typeof opt === 'object' && !opt.flag ? opt.encoding : null;
  const key = enc ? keyOf(p) : null;
  if (!key || !keptUnder(key)) return readFileSync.call(fs, p, opt);
  let st = null;
  try { st = statSync.call(fs, p, { throwIfNoEntry: false }); } catch {}
  if (!st || !st.isFile() || st.size > READ_CACHE_FILE_MAX) { forget(p); return readFileSync.call(fs, p, opt); }
  const e = RC.files.get(key);
  if (e && e.enc === enc && e.mtimeMs === st.mtimeMs && e.size === st.size && e.ino === st.ino) {
    RC.hits++;
    RC.files.delete(key); RC.files.set(key, e);   // most recently used last
    return e.text;
  }
  // stat first, read after (as cached above): a write in between leaves the newer text under the older stat
  const readAt = Date.now();
  const text = readFileSync.call(fs, p, opt);
  RC.misses++;
  if (readAt - st.mtimeMs < RACY_MS) { RC.racy++; forget(p); return text; }
  if (typeof text !== 'string') return text;
  const bytes = textBytes(text);
  if (bytes > READ_CACHE_FILE_MAX) { RC.big++; forget(p); return text; }   // a two-byte text over the cap at its size
  keep(key, { enc, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, text, bytes });
  return text;
}
// every fs call that changes a file by path drops what the cache holds for it (and for a rename's source)
const WRITES = { writeFileSync: [0], appendFileSync: [0], renameSync: [0, 1], unlinkSync: [0], rmSync: [0], copyFileSync: [1], truncateSync: [0], cpSync: [1], utimesSync: [0] };
export function installReadCache({ roots = [] } = {}) {
  if (RC.on || process.env.HQ_READ_CACHE === '0') return RC.on;
  RC.roots = roots.filter(Boolean).map((r) => path.resolve(r).toLowerCase().replace(/[\\/]+$/, '') + path.sep);
  RC.orig = { readFileSync: fs.readFileSync, statSync: fs.statSync };
  for (const [name, args] of Object.entries(WRITES)) {
    const o = fs[name];
    if (typeof o !== 'function') continue;
    RC.orig[name] = o;
    fs[name] = function (...a) { try { return o.apply(this, a); } finally { for (const i of args) if (typeof a[i] === 'string' && RC.files.size) forget(a[i]); } };
  }
  fs.readFileSync = function (p, opt) { return readCached(p, opt); };
  syncBuiltinESMExports();
  RC.on = true;
  return true;
}
export function uninstallReadCache() {
  if (!RC.on) return;
  for (const [name, o] of Object.entries(RC.orig)) if (name !== 'statSync') fs[name] = o;
  syncBuiltinESMExports();
  Object.assign(RC, { on: false, roots: [], files: new Map(), bytes: 0, hits: 0, misses: 0, racy: 0, big: 0, orig: null });
}
export const readCacheStats = () => ({ on: RC.on, files: RC.files.size, bytes: RC.bytes, hits: RC.hits, misses: RC.misses, racy: RC.racy, big: RC.big });
