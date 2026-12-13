#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// no-fixed-zone: every time Partwise shows or stores reads the user's own zone at run time (tools/lib/local-time.mjs,
// override key timeZone), so no named zone, zone short name next to a clock time or fixed offset is left in tools/,
// dashboard/lib/, dashboard/app-src/src/ or tests/. Tests may use made-up zones only (the whole-hour offset ids and
// whole-hour offsets, set through the timeZone key or a TZ variable inside the test).
//
//   node tests/hygiene/no-fixed-zone.mjs [root]      scan the four folders under root (default: the repo root, found
//                                                   from this file's own location)
//   node tests/hygiene/no-fixed-zone.mjs --self-test check planted bad, good and test-folder texts in memory against
//                                                   each rule, the ZONE_GAPS rules and that no output line prints a
//                                                   matched text; it reads only this file and writes nothing
//
// Prints one PASS line with the file count and "known gaps: <n>" when every hit is a ZONE_GAPS entry and every entry
// still matches a hit. Otherwise one line per new hit, "<file>:<line> <rule>" (never the matched text), one
// "<file> <rule> stale" line per stale entry, then a FAIL line with the counts, and exits 1. Node built-ins and the
// .gitignore reader of tests/hygiene/doc-claims.mjs: it reads files, never imports or runs them, writes nothing and
// starts no process.
//
// The rules check shapes, never one zone: no zone, region or place word is written here, and the self-test picks its
// planted zones from the runtime's own zone data.
//   zone-id       a named zone id that the runtime's zone data accepts (Intl.DateTimeFormat with that timeZone), in any
//                 case: of the Region/Place form (two or three steps with slashes) anywhere, and a one-step id given to
//                 a zone-named key (timeZone, tz, zone) or a TZ variable. An id the data reads as offset zero is no
//                 hit; a whole-hour fixed-offset id (the Etc area's GMT plus or minus a number of hours) and a one-step
//                 rule id with a digit (an offset and its clock-change rule in one word, no place) count only where
//                 whole hours do (below)
//   zone-word    a zone's short name written after a clock time ("10:00 XST", "9:30 pm (XDT)"): two to four capitals
//                 and a final T, other than the offset-zero words UTC and GMT, in code or a string (a comment of a
//                 script that shows a format is no hit; a file that is not a script is read whole)
//   fixed-offset  a fixed offset other than zero: a signed text (+hh:mm or +hhmm after an ISO time, a clock with
//                 seconds or an offset-zero word, +h:mm there too, a lone +hh:mm token, or an offset-zero word and a
//                 signed number of hours); a number given to an offset name that names a zone or a time unit (tzOffset,
//                 utcOffsetHours, offsetMinutes, or offset times an hour or minute constant); a getTimezoneOffset()
//                 reading compared with or shifted by a number; and prose that puts a count of minutes or hours ahead
//                 of or behind offset zero. An offset that is not a whole number of hours is a hit everywhere, in a
//                 comment too; a whole-hour offset is a hit outside tests/ and outside a comment of a script (a comment
//                 that shows a format) only, and never for an offset name with a time unit and no zone word (a schedule
//                 moved by hours). A bare offset with no zone or time word (a list offset) is no hit
// A hit is { file, rule, line, text }: the file from the root with forward slashes, the rule, its line and the matched
// text. The text stays inside this process (the self-test checks it); no output line carries it.
//
// The walk: every file under the four folders, never following a link; .git, node_modules, binary files (a NUL byte in
// their first 8 KB) and every path the root .gitignore ignores are skipped, so on a clean checkout it reads the files git
// tracks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIgnore, isIgnored } from './doc-claims.mjs';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');
export const SCAN_DIRS = Object.freeze(['tools', 'dashboard/lib', 'dashboard/app-src/src', 'tests']);
export const RULES = Object.freeze(['zone-id', 'zone-word', 'fixed-offset']);
const TESTS_DIR = 'tests/';
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const SNIFF_BYTES = 8192;
const SCRIPT_EXT = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts']);

// ---------- the zone data ----------
const ZERO_WORDS = Object.freeze(['UTC', 'GMT']);
const ZERO = ZERO_WORDS.join('|');
const ZERO_CANON = new RegExp(`^(?:Etc/)?(?:${ZERO})$`, 'i');
const HOURS_CANON = new RegExp(`^Etc/(?:${ZERO})[+-]\\d{1,2}$`, 'i');
const KIND = new Map();
// the kind of id the runtime's zone data reads: null (no zone), 'zero' (offset zero, a fixed id), 'hours' (a whole-hour
// fixed-offset id) or 'region' (a zone of a place)
export function zoneKind(id) {
  if (!KIND.has(id)) {
    let kind = null;
    try {
      const canon = new Intl.DateTimeFormat('en', { timeZone: id }).resolvedOptions().timeZone;
      kind = ZERO_CANON.test(canon) ? 'zero' : HOURS_CANON.test(canon) ? 'hours' : 'region';
    } catch {}
    KIND.set(id, kind);
  }
  return KIND.get(id);
}
// a hit for a kind: a region zone anywhere; a fixed or rule zone ('hours', 'rule') only where whole hours count
const zoneHit = (kind, wholeCounts) => kind === 'region' || ((kind === 'hours' || kind === 'rule') && wholeCounts);
// a one-step id with a digit is a rule zone (an offset and its clock-change rule in one word): it names no place
const oneStepKind = (id) => { const kind = zoneKind(id); return kind === 'region' && /\d/.test(id) ? 'rule' : kind; };

// ---------- the shapes ----------
// zone-id: a run of path steps (every window of two or three steps is asked of the zone data), and a one-step value of a
// zone-named key or a TZ variable
const STEPS_RE = /(?<![A-Za-z0-9_.\-/\\])[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z][A-Za-z0-9_+-]*)+/g;
const ID = '[A-Za-z_$][\\w$]*';
const ZONE_KEY_RE = new RegExp(`(${ID})['"\`]?\\s*(?::|=(?![=>]))\\s*(['"\`])([A-Za-z][\\w+-]{0,39})\\2|\\bTZ=([A-Za-z][\\w+-]{0,39})(?![\\w/])`, 'g');
const ZONE_NAME_WORDS = new Set(['tz', 'zone', 'timezone', 'utc', 'gmt', 'tzoffset', 'utcoffset']);
// zone-word: a clock time, an optional am or pm, then the short name (in brackets too)
const WORD_RE = /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?\s*)?\(?([A-Z]{2,4}T)\)?(?![A-Za-z])/g;
// fixed-offset, the signed text: after an ISO time, a clock with seconds or an offset-zero word (+hh:mm, +hhmm, +h:mm),
// a lone +hh:mm or +h:mm token, and an offset-zero word with a signed number of hours
const SIGNED_AFTER_RE = new RegExp(`(?:(?<=T\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d+)?)?)|(?<=\\d:\\d\\d:\\d\\d(?:\\.\\d+)?)|(?<=(?<![\\w/])(?:${ZERO})\\s?))([+-])(\\d\\d|\\d(?=:)):?(\\d\\d)(?![\\d:])`, 'g');
const SIGNED_ALONE_RE = /(?<=['"`(\s]|^)([+-])(\d\d?):(\d\d)(?![\d:])/gm;
const ZERO_HOURS_RE = new RegExp(`(?<![\\w/])(?:${ZERO})\\s?([+-])(\\d{1,2}(?:\\.\\d+)?)(?![\\d:.])`, 'g');
// fixed-offset, the number of an offset name: name, then : or =, then the number with an optional factor on either side,
// and nothing more before the end of the value
const NUM = '-?\\s*\\d+(?:\\.\\d+)?(?:e\\d+)?';
const KEYED_RE = new RegExp(`(${ID})['"\`]?\\s*(?::|=(?![=>]))\\s*(?:(${ID})\\s*\\*\\s*)?(${NUM})(?:\\s*\\*\\s*(${ID}|\\d+(?:\\.\\d+)?(?:e\\d+)?))?(?=\\s*(?:[,;})\\]]|\\/[/*]|$))`, 'gm');
// fixed-offset, a getTimezoneOffset() reading next to a comparison or a shift and a number
const READING_RE = /getTimezoneOffset\s*\(\s*\)\s*(?:[=!]==?|[<>]=?|[+-])\s*(-?\s*\d+(?:\.\d+)?)(?![\w.])(?!\s*[*/])/g;
// fixed-offset, prose
const PROSE_RE = new RegExp(`(?<![\\w.])(\\d+(?:\\.\\d+)?)\\s*(minutes?|mins?|hours?|hrs?)\\s+(?:ahead of|behind)\\s+(?:${ZERO}|offset zero|universal time)`, 'gi');
const wordsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// the largest time unit a name's words carry, in minutes, or null (HOUR, HOUR_MS and MS_PER_HOUR are all an hour)
const UNITS = [[/^(?:h|hrs?|hours?)$/, 60], [/^(?:m|mins?|minutes?)$/, 1], [/^(?:s|secs?|seconds?)$/, 1 / 60], [/^(?:ms|msecs?|millis|milliseconds?)$/, 1 / 60000]];
function unitOf(words) {
  for (const [re, unit] of UNITS) if (words.some((w) => re.test(w))) return unit;
  return null;
}
const isOffsetName = (words) => words.some((w) => /^(?:tz|utc)?offset$/.test(w));
const hasZoneWord = (words) => words.some((w) => ZONE_NAME_WORDS.has(w));
const near = (x, y) => Math.abs(x - y) < 1e-6;
// minutes that make a hit: not zero, at most 14 hours, and not whole hours (or whole hours when wholeCounts)
function offsetHit(minutes, wholeCounts) {
  if (!Number.isFinite(minutes) || near(minutes, 0) || Math.abs(minutes) > 14 * 60 + 1e-6) return false;
  return wholeCounts || !near(minutes / 60, Math.round(minutes / 60));
}

// ---------- the known gaps (frozen: the list may only shrink) ----------
// Hits in files this test's part could not edit, by file, rule and matched text, never by line. The test fails on a hit
// no entry covers (fix it, never add it here) and on an entry no hit matches any more (delete it). It starts empty.
export const ZONE_GAPS_MAX = 0;   // the count this list started with; it may never grow past it
export const ZONE_GAPS = Object.freeze([]);

// ---------- the comments of a script ----------
// The [start, end) ranges of every comment, found the way a script is read: a quote, a template literal or a regex
// literal is skipped (a quote or a regex that is not closed on its line is read to the end of that line only), and a
// template ${...} expression is code.
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
function regexCanStart(text, at) {
  let j = at - 1;
  while (j >= 0 && /\s/.test(text[j])) j--;
  if (j < 0) return true;
  const p = text[j];
  if (/[\w$]/.test(p)) {
    let k = j;
    while (k >= 0 && /[\w$]/.test(text[k])) k--;
    return REGEX_AFTER_WORDS.has(text.slice(k + 1, j + 1));
  }
  return !/[)\]'"`]/.test(p);
}
export function commentRanges(src) {
  const text = String(src);
  const n = text.length;
  const out = [];
  const holes = [];   // brace depth at each open ${, innermost last
  let depth = 0;
  const templateFrom = (i) => {
    let j = i;
    while (j < n) {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '`') return j + 1;
      if (text[j] === '$' && text[j + 1] === '{') { holes.push(depth); return j + 2; }
      j++;
    }
    return n;
  };
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? n : e; out.push([i, end]); i = end; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; out.push([i, end]); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = text[j] === c ? j + 1 : j;
      continue;
    }
    if (c === '`') { i = templateFrom(i + 1); continue; }
    if (c === '{') { depth++; i++; continue; }
    if (c === '}') {
      if (holes.length && holes[holes.length - 1] === depth) { holes.pop(); i = templateFrom(i + 1); continue; }
      depth--; i++; continue;
    }
    if (c === '/' && regexCanStart(text, i)) {
      let j = i + 1, cls = false;
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '[') cls = true;
        else if (text[j] === ']') cls = false;
        else if (text[j] === '/' && !cls) break;
        j++;
      }
      if (j < n && text[j] === '/') { i = j + 1; continue; }
    }
    i++;
  }
  return out;
}

// ---------- one text ----------
// every hit in one text: [{ rule, line, text }], in text order within each rule. rel (the file from the root, forward
// slashes) decides the script reading and the tests/ allowance.
export function scanText(src, rel = '') {
  const text = String(src);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (at) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= at) lo = m; else hi = m - 1; } return lo + 1; };
  const inTests = rel.startsWith(TESTS_DIR);
  const comments = SCRIPT_EXT.has(path.extname(rel).toLowerCase()) ? commentRanges(text) : [];
  const inComment = (at) => comments.some(([a, b]) => at >= a && at < b);
  const whole = (at) => !inTests && !inComment(at);   // whole hours count outside tests/ and outside a comment of a script
  const found = { 'zone-id': [], 'zone-word': [], 'fixed-offset': [] };   // [at, text] per rule, one per spot
  const put = (rule, at, shown) => {
    if (!found[rule].some(([a, t]) => at < a + t.length && a < at + shown.length)) found[rule].push([at, shown]);
  };

  // zone-id: each window of two or three steps of a path-like run, three steps first
  for (const m of text.matchAll(STEPS_RE)) {
    const steps = m[0].split('/');
    let at = m.index;
    for (let i = 0; i < steps.length - 1; i++) {
      for (const k of [3, 2]) {
        if (i + k > steps.length) continue;
        const id = steps.slice(i, i + k).join('/');
        const kind = zoneKind(id);
        if (kind === null) continue;
        if (zoneHit(kind, whole(at))) put('zone-id', at, id);
        break;
      }
      at += steps[i].length + 1;
    }
  }
  for (const m of text.matchAll(ZONE_KEY_RE)) {
    const value = m[4] ?? m[3];
    if (m[4] === undefined && !hasZoneWord(wordsOf(m[1]))) continue;
    if (zoneHit(oneStepKind(value), whole(m.index))) put('zone-id', m.index, m[0]);
  }

  // zone-word: outside the comments of a script
  for (const m of text.matchAll(WORD_RE)) {
    if (ZERO_WORDS.includes(m[1]) || inComment(m.index)) continue;
    put('zone-word', m.index, m[0]);
  }

  // fixed-offset
  const signed = (m, sign, h, mm) => {
    const hours = Number(h), minutes = Number(mm);
    if (hours > 14 || ![0, 15, 30, 45].includes(minutes)) return;
    if (offsetHit((sign === '-' ? -1 : 1) * (hours * 60 + minutes), whole(m.index))) put('fixed-offset', m.index, m[0]);
  };
  for (const m of text.matchAll(SIGNED_AFTER_RE)) signed(m, m[1], m[2], m[3]);
  for (const m of text.matchAll(SIGNED_ALONE_RE)) signed(m, m[1], m[2], m[3]);
  for (const m of text.matchAll(ZERO_HOURS_RE)) {
    if (offsetHit((m[1] === '-' ? -1 : 1) * Number(m[2]) * 60, whole(m.index))) put('fixed-offset', m.index, m[0]);
  }
  for (const m of text.matchAll(KEYED_RE)) {
    const [, name, pre, num, post] = m;
    const words = wordsOf(name);
    if (!isOffsetName(words)) continue;
    const n = Number(num.replace(/\s/g, ''));
    const factorName = [pre, post].find((x) => x && /^[A-Za-z_$]/.test(x));
    let minutes = null;
    if (factorName) {
      const unit = unitOf(wordsOf(factorName));
      if (unit !== null) minutes = n * unit;
    } else {
      const unit = unitOf(words) ?? (hasZoneWord(words) ? 1 : null);
      if (unit !== null) minutes = n * (post ? Number(post) : 1) * unit;
    }
    // a whole-hour value counts only for a zone-named key or an offset times a time constant
    if (minutes !== null && offsetHit(minutes, whole(m.index) && (hasZoneWord(words) || Boolean(factorName)))) put('fixed-offset', m.index, m[0]);
  }
  for (const m of text.matchAll(READING_RE)) if (offsetHit(Number(m[1].replace(/\s/g, '')), whole(m.index))) put('fixed-offset', m.index, m[0]);
  for (const m of text.matchAll(PROSE_RE)) {
    const n = Number(m[1]);
    if (offsetHit(/^h/i.test(m[2]) ? n * 60 : n, whole(m.index))) put('fixed-offset', m.index, m[0]);
  }

  const hits = [];
  for (const rule of RULES) for (const [at, shown] of found[rule].sort((x, y) => x[0] - y[0])) hits.push({ rule, line: lineOf(at), text: shown });
  return hits;
}

// ---------- zone names (for a test that checks a few named files; no rule of this scan) ----------
// A helper named after a zone, and a zone's short name as a word, both read through the runtime's zone data: a call whose
// name has a part the data reads as a zone of a place (three or four lower case letters before a capital, an underscore
// or a digit; three or four capitals after a lower case letter or a digit; three or four capitals before an underscore
// or as the whole name), and a word of two to four capitals ending in T that the data reads so, outside the comments of
// a script. Across the whole tree it would hit estimate and network names, so the scan above does not run it.
const NAME_PARTS = [/^([a-z]{3,4})(?=[A-Z_\d])/, /[a-z\d]([A-Z]{3,4})$/, /^([A-Z]{3,4})(?=_|$)/];
const placePart = (p) => Boolean(p) && !ZERO_WORDS.includes(p.toUpperCase()) && zoneKind(p.toUpperCase()) === 'region';
// true when name has a part the zone data reads as a zone of a place
export const namedAfterZone = (name) => NAME_PARTS.some((re) => placePart(re.exec(String(name))?.[1]));
// [{ line, text }]: every zone-named call and every zone short name word in one text
export function zoneNames(src, rel = '') {
  const text = String(src);
  const comments = SCRIPT_EXT.has(path.extname(rel).toLowerCase()) ? commentRanges(text) : [];
  const inComment = (at) => comments.some(([a, b]) => at >= a && at < b);
  const lineAt = (at) => text.slice(0, at).split('\n').length;
  const out = [];
  for (const m of text.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) if (namedAfterZone(m[1])) out.push({ line: lineAt(m.index), text: m[1] });
  for (const m of text.matchAll(/(?<![A-Za-z])([A-Z]{2,4}T)(?![A-Za-z])/g)) if (!inComment(m.index) && placePart(m[1])) out.push({ line: lineAt(m.index), text: m[1] });
  return out.sort((x, y) => x.line - y.line);
}

// ---------- the walk ----------
// every file to scan under root's SCAN_DIRS, as paths from root with forward slashes, in name order
export function walk(root) {
  const rules = loadIgnore(root);
  const out = [];
  const visit = (rel) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, ...rel.split('/')), { withFileTypes: true }); } catch { return; }
    ents.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    for (const e of ents) {
      const r = `${rel}/${e.name}`;
      if (e.isSymbolicLink() || SKIP_DIRS.has(e.name)) continue;
      if (e.isDirectory()) { if (!isIgnored(rules, r)) visit(r); }
      else if (e.isFile() && !isIgnored(rules, r)) out.push(r);
    }
  };
  for (const d of SCAN_DIRS) visit(d);
  return out;
}
// { files, hits: [{ file, rule, line, text }] } for one root
export function scan(root = REPO_ROOT) {
  const files = walk(root);
  const hits = [];
  for (const rel of files) {
    let buf;
    try { buf = fs.readFileSync(path.join(root, ...rel.split('/'))); } catch { continue; }
    if (buf.subarray(0, SNIFF_BYTES).includes(0)) continue;
    for (const h of scanText(buf.toString('utf8'), rel)) hits.push({ file: rel, ...h });
  }
  return { files: files.length, hits };
}

// ---------- the gaps and the report ----------
const sameGap = (h, g) => h.file === g.file && h.rule === g.rule && h.text === g.text;
// { fresh: hits no entry covers, stale: entries no hit matches, listed: the hits the entries cover }
export function judge(hits, gaps = ZONE_GAPS) {
  return {
    fresh: hits.filter((h) => !gaps.some((g) => sameGap(h, g))),
    stale: gaps.filter((g) => !hits.some((h) => sameGap(h, g))),
    listed: hits.filter((h) => gaps.some((g) => sameGap(h, g))),
  };
}
// { ok, lines, fresh, stale, listed }: one "<file>:<line> <rule>" line per new spot (a rule hit twice on one line is one
// line), one "<file> <rule> stale" line per stale entry, then PASS or FAIL
export function report(r, { gaps = ZONE_GAPS } = {}) {
  const j = judge(r.hits, gaps);
  const ok = !j.fresh.length && !j.stale.length;
  const spots = [...new Set(j.fresh.map((h) => `${h.file}:${h.line} ${h.rule}`))];
  const fileCount = new Set(j.fresh.map((h) => h.file)).size;
  const byRule = RULES.map((x) => `${x} ${j.fresh.filter((h) => h.rule === x).length}`).join(', ');
  return {
    ok,
    ...j,
    lines: [
      ...spots,
      ...j.stale.map((g) => `${g.file} ${g.rule} stale`),
      ok
        ? `PASS  no fixed zone in ${r.files} file(s) of ${SCAN_DIRS.join(', ')} past the list; known gaps: ${gaps.length} (${j.listed.length} hit(s), ZONE_GAPS)`
        : `FAIL  ${j.fresh.length} new hit(s) in ${fileCount} of ${r.files} file(s) (${byRule}), ${j.stale.length} stale ZONE_GAPS entr${j.stale.length === 1 ? 'y' : 'ies'}; known gaps: ${gaps.length}. Take times from tools/lib/local-time.mjs; delete a stale entry`,
    ],
  };
}

// ---------- the self-test (in memory: it reads only this file) ----------
// Every planted zone comes from the runtime's zone data, every planted offset is built from numbers and every planted
// short name from letters, so this file holds no hit of its own.
function selfTest() {
  let pass = 0, fail = 0;
  const log = (s) => console.log(s);
  const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${!ok && detail ? ` (${detail})` : ''}`); };
  try {
    const all = Intl.supportedValuesOf('timeZone');
    const region = all.find((z) => z.split('/').length === 2 && zoneKind(z) === 'region');
    const region3 = all.find((z) => z.split('/').length === 3 && zoneKind(z) === 'region');
    const letters = [...Array(26)].map((_, i) => String.fromCharCode(65 + i));
    const oneStep = letters.flatMap((a) => letters.map((b) => `${a}${b}T`)).find((z) => oneStepKind(z) === 'region');
    const ruleId = letters.flatMap((a) => [...'123456789'].map((d) => `${a}${letters[18]}T${d}${a}${letters[3]}T`)).find((z) => oneStepKind(z) === 'rule');
    const madeWord = ['Q', 'Z', 'T'].join('');
    const [area, w0, w1] = ['Etc', ...ZERO_WORDS];
    const hourId = `${area}/${w1}+${3 + 2}`, hourBack = `${area}/${w1}-${3 + 6}`, zeroId = `${area}/${w0}`;
    const pad = (x) => String(x).padStart(2, '0');
    const H = 3, M = 30, mins = H * 60 + M;   // an offset that is not whole hours, from numbers
    const q = (s) => `'${s}'`;
    check('the zone data gives a two-step and a three-step region id, a one-step zone and a rule id', Boolean(region && region3 && oneStep && ruleId), `${Boolean(region)} ${Boolean(region3)} ${Boolean(oneStep)} ${Boolean(ruleId)}`);
    const bad = [
      [`const zone = ${q(region)};`, 'zone-id'],
      [`// a comment names ${region3.toLowerCase()} in lower case`, 'zone-id'],
      [`const fixedId = ${q(hourId)};   // a whole-hour id outside tests/`, 'zone-id'],
      [`const tz = { timeZone: ${q(oneStep)} };`, 'zone-id'],
      [`const run = 'TZ=${oneStep} node x', rule = { tz: ${q(ruleId)} };   // a rule id outside tests/`, 'zone-id'],
      [`const when = 'opens 9:30 pm (${madeWord})', at = '10:00 ${madeWord}';`, 'zone-word'],
      [`const stamp = '2026-01-01T10:00:00+${pad(H)}:${M}';`, 'fixed-offset'],
      [`const tail = '10:00:00.000-${pad(H + 1)}${M + 15}';`, 'fixed-offset'],
      [`const word = '${w1}+${H + 6}:${M - 15}', and = '${w0}+${H}.5';`, 'fixed-offset'],
      [`const lone = '-${pad(H - 1)}:${M}';`, 'fixed-offset'],
      [`const tzOffset = ${mins};`, 'fixed-offset'],
      [`const z = { offset: ${H}.5 * HOUR }, y = { offsetMinutes: -${mins} };`, 'fixed-offset'],
      [`const whole = { utcOffsetHours: ${H + 6} }, sign = '+${pad(H + 6)}:00', moved = { offset: -${H + 2} * HOUR };`, 'fixed-offset'],
      [`if (d.getTimezoneOffset() === -${mins}) run();`, 'fixed-offset'],
      [`// the clock runs ${mins} minutes ahead of ${w0}, at +${pad(H)}:${M} in a comment too`, 'fixed-offset'],
    ];
    const good = [
      '// a planted sample for no-fixed-zone --self-test: near misses, none a hit',
      `const z0 = ${q(zeroId)}, z1 = ${q(w1)}, z2 = { timeZone: ${q(w0)} }, z3 = '${w0}+0', z4 = '+00:00';`,
      `const id = '20260101-0930-ab12', range = '10:00-12:${M}', move = 'translateX(-1${M}%)', when = '10:00 ${w0}';`,
      `const page = { offset: ${M} }, files = ${mins}, list = [${mins}, ${mins * 2}], y = x - ${mins};`,
      `const shift = { offsetHours: ${H + 6} }, later = { offsetMs: ${3600000 * 2} };   // a schedule moved by whole hours`,
      `// a format in a comment: 10:00 ${madeWord}`,
      "const p = 'tools/lib/x.mjs', pair = 'en/EU', many = 'a/b/c';",
      'const ms = d.getTimezoneOffset() * 60000, back = -d.getTimezoneOffset() / 60;',
      `// a comment that shows a format: '${w1}+${H + 6}', ${hourId}, +${pad(H + 6)}:00, ${q(ruleId)}, whole hours only`,
    ];
    const testOk = [
      '// a planted sample under tests/: the whole-hour ids and offsets a test may use',
      `const Z1 = ${q(hourId)}, Z2 = { timeZone: ${q(hourBack)} }, Z3 = { offset: -${H + 2} * HOUR, tzOffset: ${(H + 6) * 60} }, Z4 = { tz: ${q(ruleId)} };`,
      `const at = '2026-01-01T10:00:00+${pad(H + 6)}:00';`,
    ];
    const testBad = [
      `const Z = ${q(region)};`,
      `const at = '2026-01-01T10:00:00-${pad(H)}:${M}';`,
    ];
    const md = [`<!-- 10:00 ${madeWord} -->`, `see ${region}`];
    const of = (lines, rel) => scanText(lines.join('\n'), rel).map((h) => ({ file: rel, ...h }));
    const badHits = of(bad.map(([l]) => l), 'tools/lib/bad.mjs');
    const want = bad.map(([, rule], i) => `${i + 1} ${rule}`);
    const got = [...new Set(badHits.map((x) => `${x.line} ${x.rule}`))];
    const sorted = (a) => [...a].sort();
    check('the bad text fails: each planted line is a hit, with its rule', JSON.stringify(sorted(got)) === JSON.stringify(sorted(want)),
      `missing [${want.filter((w) => !got.includes(w)).join(', ')}], extra [${got.filter((g) => !want.includes(g)).join(', ')}]`);
    const onLine = (n) => badHits.filter((x) => x.line === n).length;
    check('each form on a line with more than one form is its own hit', onLine(5) === 2 && onLine(9) === 2 && onLine(13) === 3 && onLine(15) === 2, [5, 9, 13, 15].map(onLine).join(' '));
    for (const rule of RULES) {
      const n = got.filter((g) => g.endsWith(` ${rule}`)).length;
      check(`rule ${rule} fails on its planted lines`, n > 0 && n === want.filter((w) => w.endsWith(` ${rule}`)).length, `${n} hit(s)`);
    }
    const goodHits = of(good, 'tools/lib/good.mjs');
    check('the good text passes: no hit', goodHits.length === 0, goodHits.map((x) => `${x.line} ${x.rule}`).join(', '));
    const okHits = of(testOk, 'tests/core/zones-ok.mjs');
    check('whole-hour ids and offsets pass under tests/', okHits.length === 0, okHits.map((x) => `${x.line} ${x.rule}`).join(', '));
    const testBadHits = of(testBad, 'tests/core/zones-bad.mjs');
    check('a named zone and an offset that is not whole hours are hits under tests/ too', JSON.stringify(testBadHits.map((x) => `${x.line} ${x.rule}`)) === JSON.stringify(['1 zone-id', '2 fixed-offset']), testBadHits.map((x) => `${x.line} ${x.rule}`).join(', '));
    const mdHits = of(md, 'tools/notes.md');
    check('a file that is not a script is read whole', JSON.stringify(mdHits.map((x) => `${x.line} ${x.rule}`)) === JSON.stringify(['2 zone-id', '1 zone-word']), mdHits.map((x) => `${x.line} ${x.rule}`).join(', '));

    const hits = [...badHits, ...goodHits, ...testBadHits, ...mdHits];
    const r = { files: 4, hits };
    const out = report(r, { gaps: [] });
    const last = out.lines.at(-1);
    check('the planted hits fail with a FAIL line and their counts', !out.ok && /^FAIL\b/.test(last) && last.includes(`${hits.length} new hit(s)`) && last.includes('known gaps: 0'), last);
    const spots = out.lines.slice(0, -1);
    check('every hit line is "<file>:<line> <rule>" only', spots.length > 0 && spots.every((l) => /^[\w./-]+:\d+ (?:zone-id|zone-word|fixed-offset)$/.test(l)), spots.find((l) => !/^[\w./-]+:\d+ \S+$/.test(l)) || '');
    const bare = (lines) => RULES.reduce((s, x) => s.split(x).join(' '), lines.join('\n'));
    const leaked = hits.filter((x) => bare(out.lines).includes(x.text));
    check('no output line prints a matched text', leaked.length === 0, `${leaked.length} text(s) shown`);
    const clean = report({ files: 0, hits: [] }, { gaps: [] });
    check('no hit passes with a PASS line', clean.ok && clean.lines.length === 1 && /^PASS\b/.test(clean.lines[0]) && clean.lines[0].includes('known gaps: 0'), clean.lines.join(' | '));

    const listed = hits.map(({ file, rule, text }) => ({ file, rule, text })).filter((g, i, a) => a.findIndex((x) => sameGap(x, g)) === i);
    const listedRun = report(r, { gaps: listed });
    check('every hit listed: PASS with the gap count', listedRun.ok && listedRun.lines.at(-1).includes(`known gaps: ${listed.length}`), listedRun.lines.at(-1));
    const first = listed[0];
    const newRun = report(r, { gaps: listed.slice(1) });
    check('a hit the list does not name fails, by file and line, never its text', !newRun.ok && newRun.lines[0] === `${first.file}:1 ${first.rule}` && /^FAIL\b/.test(newRun.lines.at(-1)), newRun.lines[0]);
    const staleRun = report(r, { gaps: [...listed, { file: 'tools/lib/good.mjs', rule: 'zone-id', text: region }] });
    check('an entry no hit matches any more fails as stale, by file and rule', !staleRun.ok && staleRun.stale.length === 1 && staleRun.lines[0] === 'tools/lib/good.mjs zone-id stale', staleRun.lines.join(' | '));
    check('a FAIL or stale line never prints a matched text', !hits.some((x) => bare([...newRun.lines, ...staleRun.lines]).includes(x.text)));
    check('ZONE_GAPS is frozen, never longer than it started, and names only known rules and files outside tests/',
      Object.isFrozen(ZONE_GAPS) && ZONE_GAPS.length <= ZONE_GAPS_MAX && ZONE_GAPS.every((g) => Object.isFrozen(g) && RULES.includes(g.rule) && SCAN_DIRS.some((d) => g.file.startsWith(`${d}/`)) && !g.file.startsWith(TESTS_DIR) && typeof g.text === 'string' && g.text.length > 0));
    const lower = oneStep.toLowerCase();
    const named = zoneNames([
      `const a = ${lower}Clock(at), b = d.to${oneStep}(), c = ${oneStep}_NOW();`,
      `const w = 'opens at ${oneStep}';`,
      `// a comment names ${oneStep}`,
      `const n = { ${lower}Minutes: 1 }, v = ${lower}(x), l = localClock(at);`,
    ].join('\n'), 'tools/lib/x.mjs');
    const perLine = [1, 2, 3, 4].map((n) => named.filter((h) => h.line === n).length);
    check('zoneNames finds a zone-named call in each form and a short name word in code, never in a comment, a name that is no call or a call with no zone part',
      perLine[0] >= 3 && perLine[1] === 1 && perLine[2] === 0 && perLine[3] === 0 && ['Clock', `to${oneStep}`, '_NOW'].every((x) => named.some((h) => h.text.includes(x))), JSON.stringify(perLine));
    check('namedAfterZone reads the name alone', namedAfterZone(`${lower}Clock`) && namedAfterZone(`${oneStep}_NOW`) && !namedAfterZone(lower) && !namedAfterZone('localClock'));
    const own = scanText(fs.readFileSync(SELF, 'utf8'), 'tests/hygiene/no-fixed-zone.mjs');
    check('this file holds no hit of its own', own.length === 0, own.map((x) => `${x.line} ${x.rule}`).join(', '));
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  }
  log(`self-test: ${fail ? 'FAIL' : 'PASS'} - ${pass} passed, ${fail} failed`);
  return fail === 0;
}

// ---------- the command ----------
function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  const root = args[0] ? path.resolve(args[0]) : REPO_ROOT;
  if (!fs.existsSync(root)) { console.log(`FAIL  no such folder: ${root}`); return 1; }
  const out = report(scan(root));
  for (const line of out.lines) console.log(line);
  return out.ok ? 0 : 1;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
