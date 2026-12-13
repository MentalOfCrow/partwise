#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// no-founder-layout: every default folder comes from Partwise's own config and data folder (tools/lib/config.mjs,
// override keys projectsRoot, dataRoot and worktreeRoot), never from one person's disk layout, so no absolute
// home-folder path and no documents-folder path is left in tools/, dashboard/lib/ or tests/. The frozen LAYOUT_GAPS list
// below is empty: every known gap is fixed. The mechanism stays, so a hit can never be waved through without a frozen
// entry, and the list may never grow.
//
//   node tests/hygiene/no-founder-layout.mjs [root]      scan tools/, dashboard/lib/ and tests/ under root (default: the
//                                                       repo root, found from this file's own location)
//   node tests/hygiene/no-founder-layout.mjs --self-test check planted bad and good texts in memory against each rule
//                                                       and the LAYOUT_GAPS rules; it reads only this file and writes
//                                                       nothing
//
// Prints one PASS line with the file count and "known gaps: <n>" when every hit is a LAYOUT_GAPS entry and every entry
// still matches a hit. Otherwise one line per new hit, "<file>:<line> <rule>" (never the matched text, which can be a
// private path), one line per stale entry, then a FAIL line with the counts, and exits 1. Node built-ins and the
// .gitignore reader of tests/hygiene/doc-claims.mjs: it reads files, never imports or runs them, writes nothing and
// starts no process.
//
// The rules check shapes, never one layout: no person's name or folder name is written here. The self-test's planted
// names are made up.
//   home-path   an absolute home-folder path with a user name in it: a drive letter, the system's Users folder and a name
//               (with backslashes or slashes, doubled or not, any case), anywhere; and the Unix /home/<name> and
//               /Users/<name> forms outside tests/ (a test may plant a made-up home there). A placeholder name (<name>,
//               %USERNAME%, $USER, ${...}, *) and the system's shared profiles (Public, Default, All Users) are no hit
//   docs-path   a documents-folder path: a join or resolve call whose arguments, read to the matching bracket across
//               lines, name the home folder (homedir(), HOME, USERPROFILE or a home variable) and hold the Documents
//               folder as a quoted step; outside such a call, a quoted Documents step followed by a comma and another
//               quoted step (the split form, in an array too); and, in any string or comment, a path whose Documents step
//               has another step after it (with backslashes or slashes between)
// A hit is { file, rule, text, line }: the file from the root with forward slashes, the rule, the matched text and its
// line. The text is the token itself, never the whole line: the path, or the join call with its spaces collapsed. So an
// edit elsewhere on a line, or a line that moves, changes no text.
//
// The walk: every file under the three folders, never following a link; .git, node_modules, binary files (a NUL byte in
// their first 8 KB) and every path the root .gitignore ignores are skipped, so on a clean checkout it reads the files git
// tracks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIgnore, isIgnored } from './doc-claims.mjs';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');
export const SCAN_DIRS = Object.freeze(['tools', 'dashboard/lib', 'tests']);
export const RULES = Object.freeze(['home-path', 'docs-path']);
const TESTS_DIR = 'tests/';
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const SNIFF_BYTES = 8192;
const CALL_MAX = 2000;   // a join or resolve call longer than this is not read as one

// ---------- the shapes ----------
const SEP = '(?:\\\\{1,4}|\\/{1,2})';   // one path separator as a text holds it: a backslash (doubled in a string), a slash
const PLACEHOLDER = '(?![<%$*{.])';     // a name that starts like a placeholder or a dot step is no name
const NAME = '([^\\\\/\'"`\\s<>|:;,()[\\]{}]+)';
const WIN_HOME_RE = new RegExp(`(?<![A-Za-z0-9])[A-Za-z]:${SEP}Users${SEP}${PLACEHOLDER}${NAME}`, 'gi');
const NIX_HOME_RE = new RegExp(`(?<![\\w.~$-])\\/(?:home|Users)\\/${PLACEHOLDER}${NAME}`, 'g');
const SHARED = new Set(['public', 'default', 'default user', 'all users', 'defaultuser0']);
const DOCS = 'Documents';
const DOCS_STEP_RE = new RegExp(`(?<![A-Za-z0-9_])${DOCS}[\\\\/]+(?=[\\w.<>%$~{-])`, 'gi');
const SPLIT_RE = new RegExp(`(['"\`])${DOCS}\\1\\s*,\\s*(['"\`])([^'"\`\\r\\n]*)\\2`, 'gi');
const CALL_RE = /(?<![\w$])(?:[A-Za-z_$][\w$]*\s*\.\s*)*(?:join|resolve)\s*\(/g;
const HOME_RE = /\bhomedir\s*\(\s*\)|\bUSERPROFILE\b|\bHOME\b|\bhome(?:Dir|dir|Path|Folder)?\b/;
const STRING_RE = /(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
const PATH_CH = /[\w.<>%$~:{}\\/-]/;

// ---------- the known gaps (frozen and empty: the list may never grow) ----------
// Each entry would be one hit that has to wait, by file, rule and matched text, never by line. The test fails on a hit
// no entry covers (fix it, never add it here) and on an entry no hit matches any more (delete it).
export const LAYOUT_GAPS = Object.freeze([]);

// ---------- one text ----------
// the index after the bracket that closes the one at open, or -1: strings, template literals and nested brackets skipped
function closeOf(text, open) {
  let depth = 0;
  const end = Math.min(text.length, open + CALL_MAX);
  for (let i = open; i < end; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < end && text[i] !== c; i++) if (text[i] === '\\') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return -1;
}
const collapse = (s) => s.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*,\s*/g, ', ');
// the run of ch characters around [a, b)
function around(text, a, b, ch) {
  while (a > 0 && ch.test(text[a - 1])) a--;
  while (b < text.length && ch.test(text[b])) b++;
  return [a, b];
}

// every hit in one text: [{ rule, text, line }], in text order within each rule. rel (the file from the root, forward
// slashes) decides the tests/ allowance.
export function scanText(src, rel = '') {
  const text = String(src);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (at) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= at) lo = m; else hi = m - 1; } return lo + 1; };
  const inTests = rel.startsWith(TESTS_DIR);
  const hits = [];
  const taken = [];   // [a, b) ranges a docs-path hit already stands for
  const inTaken = (a, b) => taken.some(([x, y]) => a >= x && b <= y);
  const add = (rule, a, b, shown) => { hits.push({ rule, text: shown, line: lineOf(a) }); taken.push([a, b]); };

  // home-path: the Windows form anywhere, the Unix forms outside tests/
  const homes = [[WIN_HOME_RE, true], [NIX_HOME_RE, !inTests]];
  for (const [re, on] of homes) {
    if (!on) continue;
    for (const m of text.matchAll(re)) {
      if (SHARED.has(m[1].toLowerCase())) continue;
      const [a, b] = around(text, m.index, m.index + m[0].length, PATH_CH);
      if (!inTaken(a, b)) add('home-path', a, b, text.slice(a, b).replace(/[\\/]+/g, '/'));
    }
  }

  // docs-path: a call that names the home folder and holds a quoted Documents step
  const stringsOf = (s) => [...s.matchAll(STRING_RE)].map((x) => x[2]);
  for (const m of text.matchAll(CALL_RE)) {
    const open = m.index + m[0].length - 1;
    const b = closeOf(text, open);
    if (b < 0) continue;
    const args = text.slice(open + 1, b - 1);
    if (HOME_RE.test(args) && stringsOf(args).some((v) => v.toLowerCase() === DOCS.toLowerCase())) add('docs-path', m.index, b, collapse(text.slice(m.index, b)));
  }
  // docs-path: the split form outside such a call
  for (const m of text.matchAll(SPLIT_RE)) {
    const a = m.index, b = a + m[0].length;
    if (!inTaken(a, b)) add('docs-path', a, b, `'${text.slice(a + 1, a + 1 + DOCS.length)}', '${m[3]}'`);
  }
  // docs-path: a path with a Documents step and a step after it, in a string or a comment
  for (const m of text.matchAll(DOCS_STEP_RE)) {
    const [a, b] = around(text, m.index, m.index + m[0].length, PATH_CH);
    if (!inTaken(m.index, m.index + m[0].length)) add('docs-path', a, b, text.slice(a, b).replace(/[\\/]+/g, '/'));
  }
  return hits.sort((x, y) => RULES.indexOf(x.rule) - RULES.indexOf(y.rule) || x.line - y.line);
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
// { files, hits: [{ file, rule, text, line }] } for one root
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

// ---------- the gaps ----------
const sameGap = (h, g) => h.file === g.file && h.rule === g.rule && h.text === g.text;
// { fresh: hits no entry covers, stale: entries no hit matches, listed: the hits the entries cover }
export function judge(hits, gaps = LAYOUT_GAPS) {
  return {
    fresh: hits.filter((h) => !gaps.some((g) => sameGap(h, g))),
    stale: gaps.filter((g) => !hits.some((h) => sameGap(h, g))),
    listed: hits.filter((h) => gaps.some((g) => sameGap(h, g))),
  };
}
export function report(r, { gaps = LAYOUT_GAPS } = {}) {
  const j = judge(r.hits, gaps);
  const ok = !j.fresh.length && !j.stale.length;
  const lines = [
    ...j.fresh.map((h) => `${h.file}:${h.line} ${h.rule}   new hit: fix it; LAYOUT_GAPS does not list it`),
    ...j.stale.map((g) => `${g.file} ${g.rule}   stale LAYOUT_GAPS entry (#${gaps.indexOf(g) + 1}): no hit matches it now; delete it`),
    ok
      ? `PASS  no founder layout in ${r.files} file(s) of ${SCAN_DIRS.join(', ')} past the list; known gaps: ${gaps.length} (${j.listed.length} hit(s), LAYOUT_GAPS)`
      : `FAIL  ${j.fresh.length} new hit(s), ${j.stale.length} stale LAYOUT_GAPS entr${j.stale.length === 1 ? 'y' : 'ies'}; ${r.files} file(s), known gaps: ${gaps.length}`,
  ];
  return { ok, lines, ...j };
}

// ---------- the self-test (in memory: it reads only this file) ----------
// The planted user names and folders are made up; the drive letter and the separators come from the loop below.
export function selfTest({ log = console.log } = {}) {
  let pass = 0, fail = 0;
  const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `: ${detail}` : ''}`); };
  try {
    const q = (s) => `'${s}'`;
    const drive = String.fromCharCode(88);   // a made-up drive letter
    const who = ['zq', 'river'].join('-');   // a made-up user name
    const bs = '\\', slash = '/';
    const winHome = [drive + ':', 'Users', who, 'notes'].join(bs);
    const winHomeDoubled = [drive + ':', 'Users', who].join(bs + bs);
    const winHomeSlash = [drive + ':', 'users', who, 'x'].join(slash);
    const nixHome = ['', 'home', who, 'src'].join(slash);
    const macHome = ['', 'Users', who].join(slash);
    const bad = [
      [`const A = ${q(winHome)};`, 'home-path'],
      [`const B = "${winHomeDoubled}";   // a doubled backslash in a string`, 'home-path'],
      [`// an old home: ${winHomeSlash}`, 'home-path'],
      [`const C = ${q(nixHome)}, D = ${q(macHome)};`, 'home-path'],
      ['export const ROOT_A = path.join(', 'docs-path'],
      ['  os.homedir(),', null],
      [`  ${q(DOCS)},`, null],
      [`  ${q('made-up-folder')});`, null],
      [`const E = path.resolve(process.env.USERPROFILE, ${q(DOCS.toLowerCase())});`, 'docs-path'],
      [`const F = [${q(DOCS)}, ${q('made-up')}].join(${q(bs + bs)});`, 'docs-path'],
      [`// the files went to <home>${bs}${DOCS}${bs}made-up${bs}tasks before`, 'docs-path'],
      [`const G = '~/${DOCS}/notes.md';`, 'docs-path'],
    ];
    const good = [
      "import os from 'node:os';",
      "export const DATA = path.join(os.homedir(), 'partwise-data'), CLI = path.join(os.homedir(), '.local', 'bin', 'cli.exe');",
      `const P = ${q([drive + ':', 'Users', '<name>', 'x'].join(bs))}, Q = ${q([drive + ':', 'Users', '%USERNAME%'].join(bs))}, R = ${q(['', 'home', '$USER'].join(slash))};`,
      `const S = ${q([drive + ':', 'Users', 'Public', 'x'].join(bs))}, T = ${q([drive + ':', 'Users', 'Default'].join(bs))}, U = ${q([drive + ':', 'Users'].join(bs))};`,
      `const V = path.join(ENV, ${q(DOCS.toLowerCase() + '-made-up')}), W = ${q(DOCS)}, X = 'my${DOCS}/x';   // a folder of a task, a bare word`,
      `const Y = ${q([drive + ':', 'projects', 'x'].join(bs))};   // a drive path with no user name`,
    ];
    const at = (lines, rel) => scanText(lines.join('\n'), rel).map((h) => `${h.line} ${h.rule}`);
    const got = at(bad.map(([l]) => l), 'tools/lib/bad.mjs');
    const want = bad.flatMap(([, rule], i) => (rule ? [`${i + 1} ${rule}`] : []));
    want.splice(want.indexOf('4 home-path') + 1, 0, '4 home-path');   // line 4 holds two homes
    const sorted = (a) => [...a].sort();
    check('the bad text fails: each planted form is one hit, at its line, with its rule', JSON.stringify(sorted(got)) === JSON.stringify(sorted(want)),
      `missing [${want.filter((w) => !got.includes(w)).join(', ')}], extra [${got.filter((g) => !want.includes(g)).join(', ')}]`);
    for (const rule of RULES) check(`rule ${rule} fails on its planted lines`, got.filter((g) => g.endsWith(` ${rule}`)).length === want.filter((w) => w.endsWith(` ${rule}`)).length && want.some((w) => w.endsWith(` ${rule}`)));
    check('a split call is one hit at the line the call starts on', got.filter((g) => /^[5-8] /.test(g)).join() === '5 docs-path', got.filter((g) => /^[5-8] /.test(g)).join());
    const goodHits = at(good, 'tools/lib/good.mjs');
    check('the good text passes: no hit', goodHits.length === 0, goodHits.join(', '));
    const inTests = at(bad.slice(3, 4).map(([l]) => l), 'tests/core/x.mjs');
    check('a Unix home passes under tests/, a Windows home with a name does not', inTests.length === 0 && at(bad.slice(0, 1).map(([l]) => l), 'tests/core/x.mjs').join() === '1 home-path', inTests.join(', '));
    const texts = scanText(bad.map(([l]) => l).join('\n'), 'tools/lib/bad.mjs').map((h) => h.text);
    check('a hit text is the token only: the path or the call', texts.includes(winHome.replace(/\\/g, '/')) && texts.includes(`path.join(os.homedir(), '${DOCS}', 'made-up-folder')`), texts.join(' | '));

    // the report and the LAYOUT_GAPS rules on those hits
    const hits = scanText(bad.map(([l]) => l).join('\n'), 'tools/lib/bad.mjs').map((h) => ({ file: 'tools/lib/bad.mjs', ...h }));
    const r = { files: 2, hits };
    const plain = report(r, { gaps: [] });
    check('the planted hits fail with a FAIL line', !plain.ok && /^FAIL\b/.test(plain.lines.at(-1)) && plain.lines.at(-1).includes(`${hits.length} new hit(s)`), plain.lines.at(-1));
    const uniq = hits.map(({ file, rule, text }) => ({ file, rule, text })).filter((g, i, a) => a.findIndex((x) => sameGap(x, g)) === i);
    const listedRun = report(r, { gaps: uniq });
    check('every hit listed: PASS with the gap count', listedRun.ok && /^PASS\b/.test(listedRun.lines.at(-1)) && listedRun.lines.at(-1).includes(`known gaps: ${uniq.length}`), listedRun.lines.at(-1));
    const newRun = report(r, { gaps: uniq.slice(1) });
    check('a hit the list does not name fails, by file and line, never its text', !newRun.ok && newRun.fresh.length === 1 && newRun.lines[0] === 'tools/lib/bad.mjs:1 home-path   new hit: fix it; LAYOUT_GAPS does not list it' && /^FAIL\b/.test(newRun.lines.at(-1)), newRun.lines[0]);
    const staleRun = report(r, { gaps: [...uniq, { file: 'tools/lib/good.mjs', rule: 'home-path', text: winHome }] });
    check('an entry no hit matches any more fails as stale', !staleRun.ok && staleRun.fresh.length === 0 && staleRun.stale.length === 1 && /^FAIL\b/.test(staleRun.lines.at(-1)), staleRun.lines.join(' | '));
    const otherText = report(r, { gaps: uniq.map((g, i) => (i === 0 ? { ...g, text: `${g.text} ` } : g)) });
    check('an entry with the right file and rule but another text covers nothing', !otherText.ok && otherText.fresh.length === 1 && otherText.stale.length === 1);
    const shown = [...plain.lines, ...newRun.lines, ...staleRun.lines].join('\n');
    check('no output line prints a matched text or the planted name', !shown.includes(who) && !hits.some((h) => shown.includes(h.text)));
    check('LAYOUT_GAPS is frozen and empty: every known gap is fixed, and none can be added at run time', Object.isFrozen(LAYOUT_GAPS) && Array.isArray(LAYOUT_GAPS) && LAYOUT_GAPS.length === 0 && (() => { try { LAYOUT_GAPS.push({ file: 'x', rule: RULES[0], text: 'x' }); } catch {} return LAYOUT_GAPS.length === 0; })(), `${LAYOUT_GAPS.length} entr${LAYOUT_GAPS.length === 1 ? 'y' : 'ies'}, frozen ${Object.isFrozen(LAYOUT_GAPS)}`);
    const own = scanText(fs.readFileSync(SELF, 'utf8'), 'tests/hygiene/no-founder-layout.mjs');
    check('this file holds no hit of its own', own.length === 0, own.map((h) => `${h.line} ${h.rule}`).join(', '));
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
