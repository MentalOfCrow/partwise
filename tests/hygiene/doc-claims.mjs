#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// doc-claims: the docs Partwise writes claim only what this tree backs.
//
//   node tests/hygiene/doc-claims.mjs [file...]    check the files given (paths from the current folder); with none,
//                                                 every doc Partwise writes: the root *.md files except
//                                                 THIRD_PARTY_NOTICES.md, and the Markdown under docs/ and .github/
//   node tests/hygiene/doc-claims.mjs --self-test  plant one failing doc per rule and one clean doc in a temp folder,
//                                                 and pass only when each rule fires on its plant and the clean doc
//                                                 passes
//
// Prints one line per finding, "<file>:<line>:<rule>  <what>", then one summary line. The exit code is the number of
// findings, capped at 255 so a large count never wraps around to 0. Node built-ins only: it reads files, writes only
// in its own temp folder during --self-test, and starts no process.
//
// Rules
//   path    Every repo path a doc names exists in this tree.
//           - Links: Markdown links and images ([x](target), ![x](target), [id]: target) and the href or src of an
//             HTML tag, when the target has no scheme. The #anchor and ?query come off, and the rest resolves from the
//             doc's own folder. A target that leaves the repo counts as missing.
//           - Code: in inline code and fenced code, every word that starts with a layout folder (LAYOUT_DIRS) or is a
//             root file name (ROOT_FILES) resolves from the repo root. Backslashes count as slashes; wrapping quotes,
//             brackets and trailing punctuation come off, and so does a trailing :<line> or :<line>:<column>.
//           - A trailing / must be a folder. Names compare case-sensitively, whatever the file system does.
//           - Skipped: placeholders (a word with <, >, *, {, }, $ or %, or three dots), routes and absolute paths
//             (a leading / or ~, a drive letter, a scheme), and missing paths the root .gitignore ignores (your own
//             config, the state folder, build output: files a user makes, not files the tree ships).
//   phrase  No banned phrase: the two marketing grades (MARKETING), and the must-not-say list. That list pairs a verb
//           of beating, bypassing, avoiding or getting around with a limits noun, and a verb of sharing or rotating
//           with a plan, subscription, account, seat or sign-in noun. A pair is the verb and the noun with at most
//           PAIR_GAP words between them, either order, inside one clause (a comma, colon, semicolon, bracket, table
//           pipe, spaced hyphen or sentence end splits clauses). So a permission-mode name, or a "bypass attempt"
//           row in a threat table, passes. Read across line wraps, case-insensitively.
//   email   No email address of any kind: a plain address, a mailto: link, or one spelled with [at] and [dot]. The
//           finding never repeats the address.
//   claude  The vendor word, capitalised, only as the start of "Claude Code" (spaces or one line wrap between the two
//           words), and never in the title or in an image's alt text, in any form or case. Lowercase command and
//           file names (a claude --version line, a mock-claude file) are fine.
//
// The banned phrases and every planted value of the self-test are built from pieces at run time, so this file holds
// no literal banned phrase and no literal address.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');

const jn = (...p) => p.join('');

export const RULES = Object.freeze(['path', 'phrase', 'email', 'claude']);
export const LAYOUT_DIRS = Object.freeze(['tools/', 'dashboard/', 'docs/', 'tests/', 'config/', 'bin/', '.github/']);
export const ROOT_FILES = Object.freeze(['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md', 'package.json', '.gitignore', '.gitattributes']);
export const SKIP_DOCS = Object.freeze(['THIRD_PARTY_NOTICES.md']);
export const DOC_DIRS = Object.freeze(['docs', '.github']);
export const PAIR_GAP = 4;
export const MAX_EXIT = 255;

// ---------- phrase tables (built from pieces) ----------
export const MARKETING = Object.freeze([
  { id: jn('enterprise', '-', 'grade'), re: new RegExp(jn('\\b', 'enter', 'prise', '[\\s-]*', 'grade', '\\b'), 'gi') },
  { id: jn('production', '-', 'ready'), re: new RegExp(jn('\\b', 'pro', 'duction', '[\\s-]*', 'ready', '\\b'), 'gi') },
]);
const words = (s) => new Set(s.split(/\s+/).filter(Boolean));
// verbs of beating, bypassing, avoiding or getting around, paired with a limits noun
const LIMIT_VERBS = words([
  'beat beats beating beaten', jn('by', 'pass'), jn('by', 'passes'), jn('by', 'passed'), jn('by', 'passing'),
  'avoid avoids avoided avoiding avoidance', 'circumvent circumvents circumvented circumventing circumvention',
  'evade evades evaded evading evasion', 'dodge dodges dodged dodging', 'skirt skirts skirted skirting',
  'sidestep sidesteps sidestepped sidestepping', 'game games gamed gaming', 'outsmart outsmarts outsmarted outsmarting',
].join(' '));
// these count as a verb only when "around" comes right after them
const AROUND_VERBS = words('get gets getting got gotten work works worked working go goes going went gone sneak sneaks sneaked snuck sneaking route routes routed routing');
const LIMIT_NOUNS = words('limit limits ratelimit ratelimits rate-limit rate-limits quota quotas');
// verbs of sharing or rotating, paired with a plan, subscription, account, seat or sign-in noun
const SHARE_VERBS = words('share shares shared sharing rotate rotates rotated rotating rotation rotations');
const SHARE_NOUNS = words('plan plans subscription subscriptions account accounts seat seats sign-in sign-ins signin signins login logins log-in log-ins');
const PAIRS = Object.freeze([
  { id: 'limits', verbs: LIMIT_VERBS, nouns: LIMIT_NOUNS, what: 'a getting-around verb paired with a limits noun' },
  { id: 'sharing', verbs: SHARE_VERBS, nouns: SHARE_NOUNS, what: 'a sharing or rotating verb paired with a plan, account or sign-in noun' },
]);
// a word (letters and digits, with inner apostrophes or hyphens) or a clause break
const TOKEN_RE = /([A-Za-z0-9]+(?:['\u2019-][A-Za-z0-9]+)*)|([.,;:!?()[\]{}|<>"]|\s-\s)/g;

// ---------- email shapes (the @ is written as a code point, never as a literal) ----------
const AT = '\\u0040';
const EMAIL_RE = new RegExp(`[A-Za-z0-9._%+-]+${AT}(?:[A-Za-z0-9-]+\\.)+[A-Za-z]{2,}`, 'g');
const MAILTO_RE = new RegExp(jn('\\b', 'mail', 'to', ':'), 'gi');
const SPELLED_RE = /[A-Za-z0-9._%+-]+\s*[[({]\s*at\s*[\])}]\s*[A-Za-z0-9-]+(?:\s*[[({]\s*dot\s*[\])}]\s*[A-Za-z0-9-]+)+/gi;

// ---------- the vendor word ----------
const VENDOR = jn('Clau', 'de');
const VENDOR_RE = new RegExp(`(?<![A-Za-z])${VENDOR}`, 'g');
const VENDOR_ANY_RE = new RegExp(VENDOR, 'i');
const PRODUCT_TAIL_RE = /^\s+Code(?![A-Za-z])/;

// ---------- Markdown pieces ----------
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LINK_RE = /(!?)\[((?:[^[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const REF_IMAGE_RE = /!\[((?:[^[\]\\]|\\.)*)\]\[[^\]]*\]/g;
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/;
const HTML_LINK_RE = /<(?:a|img|source|link|script|iframe|video|audio)\b[^>]*?\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const HTML_ALT_RE = /<img\b[^>]*?\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const ATX_H1_RE = /^ {0,3}#(?!#)(?:[ \t]+(.*?))?[ \t]*$/;
const SETEXT_H1_RE = /^ {0,3}=+[ \t]*$/;
const HTML_H1_RE = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const PLACEHOLDER_RE = /[<>*{}$%]|\.\.\./;

// ---------- small helpers ----------
const toSlash = (p) => p.split(path.sep).join('/');
export const exitCodeFor = (n) => Math.max(0, Math.min(Number(n) || 0, MAX_EXIT));

function readdirNames(dir, cache) {
  if (cache.has(dir)) return cache.get(dir);
  let names = null;
  try { names = new Map(fs.readdirSync(dir, { withFileTypes: true }).map((e) => [e.name, e])); } catch { names = null; }
  cache.set(dir, names);
  return names;
}
// { exists, isDir } for a repo-relative path, every segment compared case-sensitively
function lookup(root, rel, cache) {
  const parts = rel.split('/').filter((s) => s && s !== '.');
  let dir = root;
  let isDir = true;
  for (let i = 0; i < parts.length; i++) {
    const names = readdirNames(dir, cache);
    const e = names && names.get(parts[i]);
    if (!e) return { exists: false, isDir: false };
    const full = path.join(dir, parts[i]);
    let st = null;
    try { st = fs.statSync(full); } catch { return { exists: false, isDir: false }; }
    isDir = st.isDirectory();
    if (i < parts.length - 1 && !isDir) return { exists: false, isDir: false };
    dir = full;
  }
  return { exists: true, isDir };
}

// ---------- .gitignore (the common subset: comments, !, a trailing /, anchoring, *, ?, ** and [...]) ----------
function globToRe(g) {
  let s = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      const before = i === 0 || g[i - 1] === '/';
      if (before && g[i + 2] === '/') { s += '(?:.*/)?'; i += 2; continue; }
      s += '.*'; i++; continue;
    }
    if (c === '*') { s += '[^/]*'; continue; }
    if (c === '?') { s += '[^/]'; continue; }
    if (c === '[') {
      const k = g.indexOf(']', i + 1);
      if (k > i + 1) { s += `[${g.slice(i + 1, k).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`; i = k; continue; }
    }
    if (c === '\\' && i + 1 < g.length) { i++; s += g[i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); continue; }
    s += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return new RegExp(`^${s}$`);
}
export function loadIgnore(root) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch { return []; }
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let neg = false;
    if (line.startsWith('!')) { neg = true; line = line.slice(1); }
    let dirOnly = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.replace(/\/+$/, ''); }
    if (!line) continue;
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    try { rules.push({ neg, dirOnly, anchored, re: globToRe(line) }); } catch {}
  }
  return rules;
}
// a missing path counts as ignored when it, or a folder above it, matches the ignore rules (its own type is unknown,
// so folder-only rules apply to its last part too)
export function isIgnored(rules, rel) {
  const parts = rel.split('/').filter((s) => s && s !== '.');
  for (let k = 1; k <= parts.length; k++) {
    const sub = parts.slice(0, k).join('/');
    let hit = false;
    for (const r of rules) if (r.re.test(r.anchored ? sub : parts[k - 1])) hit = !r.neg;
    if (hit) return true;
  }
  return false;
}

// ---------- reading a doc ----------
// inline code spans on one line: [{ text, start, end }], a run of n backticks closed by the next run of exactly n
function inlineCode(line) {
  const spans = [];
  let i = 0;
  while (i < line.length) {
    const open = line.indexOf('`', i);
    if (open < 0) break;
    let n = 0;
    while (line[open + n] === '`') n++;
    let j = open + n;
    let close = -1;
    while (j < line.length) {
      const k = line.indexOf('`', j);
      if (k < 0) break;
      let r = 0;
      while (line[k + r] === '`') r++;
      if (r === n) { close = k; break; }
      j = k + r;
    }
    if (close < 0) { i = open + n; continue; }
    spans.push({ text: line.slice(open + n, close), start: open, end: close + n });
    i = close + n;
  }
  return spans;
}
const blank = (line, spans) => {
  let out = line;
  for (const s of spans) out = out.slice(0, s.start) + ' '.repeat(s.end - s.start) + out.slice(s.end);
  return out;
};

// lines with their kind: { text, kind: 'prose' | 'code' | 'fence' }
function classify(lines) {
  const out = [];
  let fence = null;
  for (const text of lines) {
    const m = FENCE_RE.exec(text);
    if (!fence && m && !(m[1][0] === '`' && m[2].includes('`'))) { fence = { ch: m[1][0], len: m[1].length }; out.push({ text, kind: 'fence' }); continue; }
    if (fence && m && m[1][0] === fence.ch && m[1].length >= fence.len && !m[2].trim()) { fence = null; out.push({ text, kind: 'fence' }); continue; }
    out.push({ text, kind: fence ? 'code' : 'prose' });
  }
  return out;
}

// blocks for the rules that read across line wraps: runs of non-blank lines of one kind
function blocks(rows) {
  const out = [];
  let cur = null;
  rows.forEach((r, i) => {
    const breaks = r.kind === 'fence' || !r.text.trim();
    if (breaks || (cur && cur.kind !== r.kind)) { if (cur) out.push(cur); cur = null; }
    if (breaks) return;
    if (!cur) cur = { kind: r.kind, first: i, lines: [] };
    cur.lines.push(r.text);
  });
  if (cur) out.push(cur);
  return out.map((b) => {
    const starts = [];
    let at = 0;
    for (const l of b.lines) { starts.push(at); at += l.length + 1; }
    return { ...b, text: b.lines.join('\n'), lineAt: (idx) => { let k = 0; while (k + 1 < starts.length && starts[k + 1] <= idx) k++; return b.first + k + 1; } };
  });
}

// ---------- the path rule ----------
function cleanWord(raw) {
  if (!raw || PLACEHOLDER_RE.test(raw)) return null;
  let s = raw.replace(/\\/g, '/');
  s = s.replace(/^[("'`[]+/, '').replace(/[)"'`\],.;:!?]+$/, '');
  s = s.replace(/:\d+(?::\d+)?$/, '').replace(/[#?].*$/, '');
  if (s.startsWith('./')) s = s.slice(2);
  if (!s || s.startsWith('/') || s.startsWith('~') || /^[A-Za-z]:/.test(s) || SCHEME_RE.test(s)) return null;
  return s;
}
function codeClaim(raw) {
  const s = cleanWord(raw);
  if (!s) return null;
  if (LAYOUT_DIRS.some((d) => s.startsWith(d)) || ROOT_FILES.includes(s)) return s;
  return null;
}
function checkRepoPath(rel, { root, cache, ignore }) {
  const wantDir = rel.endsWith('/');
  const got = lookup(root, rel, cache);
  if (got.exists) return wantDir && !got.isDir ? 'names a folder, but it is a file' : null;
  if (isIgnored(ignore, rel)) return null;
  return 'does not exist';
}
function checkLink(target, { file, root, cache, ignore }) {
  let t = String(target || '').trim();
  if (!t || t.startsWith('<') || t.startsWith('#') || SCHEME_RE.test(t) || PLACEHOLDER_RE.test(t)) return null;
  t = t.replace(/[#?].*$/, '');
  if (!t || t.startsWith('/') || t.startsWith('~') || /^[A-Za-z]:/.test(t)) return null;
  const abs = path.resolve(path.dirname(file), t);
  const rel = path.relative(root, abs);
  if (!rel) return null;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { rel: t, why: 'leaves the repo' };
  const relSlash = toSlash(rel) + (/[\\/]$/.test(t) ? '/' : '');
  const why = checkRepoPath(relSlash, { root, cache, ignore });
  return why ? { rel: relSlash, why } : null;
}

// ---------- the phrase rule ----------
function pairFindings(text) {
  const toks = [];
  for (const m of text.matchAll(TOKEN_RE)) toks.push(m[1] ? { w: m[1].toLowerCase(), idx: m.index } : { brk: true, idx: m.index });
  const found = [];
  const seen = new Set();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.brk) continue;
    for (const p of PAIRS) {
      let verbEnd = i;
      let isVerb = p.verbs.has(t.w);
      if (!isVerb && p.id === 'limits' && AROUND_VERBS.has(t.w) && toks[i + 1] && !toks[i + 1].brk && toks[i + 1].w === 'around') { isVerb = true; verbEnd = i + 1; }
      if (!isVerb) continue;
      const look = (from, step) => {
        let gap = 0;
        for (let j = from; j >= 0 && j < toks.length; j += step) {
          if (toks[j].brk) return -1;
          if (p.nouns.has(toks[j].w)) return j;
          if (++gap > PAIR_GAP) return -1;
        }
        return -1;
      };
      const j = Math.max(look(verbEnd + 1, 1), look(i - 1, -1));
      if (j < 0) continue;
      const key = `${p.id}:${Math.min(i, j)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ idx: toks[Math.min(i, j)].idx, what: p.what });
    }
  }
  return found;
}

// ---------- one doc ----------
// findings for one file: [{ line, rule, what }], sorted by line
export function checkFile(file, { root = REPO_ROOT, ignore = null } = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return [{ line: 0, rule: 'path', what: 'the doc to check does not exist' }]; }
  const ign = ignore || loadIgnore(root);
  const cache = new Map();
  const ctx = { file, root, cache, ignore: ign };
  const out = [];
  const add = (line, rule, what) => out.push({ line, rule, what });
  const rows = classify(text.replace(/^\uFEFF/, '').split(/\r?\n/));

  rows.forEach((r, i) => {
    const n = i + 1;
    const line = r.text;
    // email: every line, code too
    for (const re of [EMAIL_RE, MAILTO_RE, SPELLED_RE]) for (const _ of line.matchAll(re)) add(n, 'email', 'an email address (not repeated here)');
    if (r.kind === 'fence') return;
    if (r.kind === 'code') {
      for (const w of line.split(/\s+/)) { const c = codeClaim(w); if (c) { const why = checkRepoPath(c, ctx); if (why) add(n, 'path', `${c} ${why}`); } }
      return;
    }
    const spans = inlineCode(line);
    for (const s of spans) for (const w of s.text.split(/\s+/)) { const c = codeClaim(w); if (c) { const why = checkRepoPath(c, ctx); if (why) add(n, 'path', `${c} ${why}`); } }
    const prose = blank(line, spans);
    for (const m of prose.matchAll(LINK_RE)) {
      const bad = checkLink(m[3], ctx);
      if (bad) add(n, 'path', `link to ${bad.rel} ${bad.why}`);
      if (m[1] === '!' && VENDOR_ANY_RE.test(m[2])) add(n, 'claude', 'the vendor word in an image alt text');
    }
    for (const m of prose.matchAll(REF_IMAGE_RE)) if (VENDOR_ANY_RE.test(m[1])) add(n, 'claude', 'the vendor word in an image alt text');
    const def = REF_DEF_RE.exec(prose);
    if (def) { const bad = checkLink(def[1], ctx); if (bad) add(n, 'path', `link to ${bad.rel} ${bad.why}`); }
    for (const m of prose.matchAll(HTML_LINK_RE)) { const bad = checkLink(m[1] ?? m[2], ctx); if (bad) add(n, 'path', `link to ${bad.rel} ${bad.why}`); }
    for (const m of prose.matchAll(HTML_ALT_RE)) if (VENDOR_ANY_RE.test(m[1] ?? m[2] ?? '')) add(n, 'claude', 'the vendor word in an image alt text');
    // the H1 title: ATX, setext (this line above a row of =) or an HTML h1
    const atx = ATX_H1_RE.exec(line);
    const setext = line.trim() && rows[i + 1] && rows[i + 1].kind === 'prose' && SETEXT_H1_RE.test(rows[i + 1].text);
    const h1 = atx ? (atx[1] || '') : setext ? line : null;
    if (h1 !== null && VENDOR_ANY_RE.test(h1)) add(n, 'claude', 'the vendor word in the H1 title');
    for (const m of line.matchAll(HTML_H1_RE)) if (VENDOR_ANY_RE.test(m[1])) add(n, 'claude', 'the vendor word in the H1 title');
  });

  for (const b of blocks(rows)) {
    for (const m of MARKETING) for (const hit of b.text.matchAll(m.re)) add(b.lineAt(hit.index), 'phrase', `banned phrase: ${m.id}`);
    for (const p of pairFindings(b.text)) add(b.lineAt(p.idx), 'phrase', p.what);
    for (const m of b.text.matchAll(VENDOR_RE)) {
      if (!PRODUCT_TAIL_RE.test(b.text.slice(m.index + VENDOR.length))) add(b.lineAt(m.index), 'claude', 'the vendor word without "Code" after it');
    }
  }

  const seen = new Set();
  return out.filter((f) => { const k = `${f.line}|${f.rule}|${f.what}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

// ---------- which docs ----------
function walkMd(dir, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isSymbolicLink() || e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
  }
}
// every doc Partwise writes, under root: root *.md (but SKIP_DOCS), then the Markdown under DOC_DIRS
export function defaultDocs(root = REPO_ROOT) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch {}
  for (const e of entries) if (e.isFile() && /\.md$/i.test(e.name) && !SKIP_DOCS.includes(e.name)) out.push(path.join(root, e.name));
  for (const d of DOC_DIRS) walkMd(path.join(root, d), out);
  return out.sort((a, b) => toSlash(path.relative(root, a)).localeCompare(toSlash(path.relative(root, b))));
}
const shown = (file, root) => {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? toSlash(rel) : toSlash(file);
};
export const formatFinding = (file, f, root = REPO_ROOT) => `${shown(file, root)}:${f.line}:${f.rule}  ${f.what}`;

// ---------- the self-test ----------
export function selfTest({ log = console.log } = {}) {
  const tmp = path.resolve(os.tmpdir());
  const base = fs.mkdtempSync(path.join(tmp, 'hq-doc-claims-'));
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };
  try {
    const put = (rel, text = '') => {
      const f = path.join(base, ...rel.split('/'));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
      return f;
    };
    // a made-up tree for the plants to point at
    put('tools/lib/thing.mjs', '// made up\n');
    put('docs/images/shot.png', '');
    put('docs/other.md', '# Other\n');
    put('README.md', '# A made-up tool\n');
    put('THIRD_PARTY_NOTICES.md', '# Notices\n');
    put('notes.txt', 'not Markdown\n');
    put('.github/pull_request_template.md', '# Template\n');
    put('.gitignore', '.state/\nconfig/*.local.json\n');
    put('config/example.json', '{}\n');

    // planted values, from pieces
    const vendor = jn('Clau', 'de');
    const product = `${vendor} Code`;
    const address = jn('some', 'one', String.fromCharCode(64), 'example', '.', 'org');
    const getAround = jn('by', 'pass');
    const limitsNoun = jn('lim', 'its');
    const shareVerb = jn('sha', 'ring');
    const ready = jn('produc', 'tion', '-', 'ready');

    const clean = put('docs/clean.md', [
      '# Clean doc',
      '',
      `A part runs as a headless ${vendor}`,
      'Code run, and `claude --version` prints the CLI version. A lowercase mock-claude name is fine.',
      '',
      'Links: [the thing](../tools/lib/thing.mjs), [other](other.md#top), [a folder](../tools/lib/), [home](#top),',
      '[a site](https://example.org/x) and ![a screenshot of the dashboard](images/shot.png).',
      '',
      'Code: `tools/lib/thing.mjs`, `node tools/lib/thing.mjs --flag`, `tools/lib/`, `README.md`, `tools/lib/thing.mjs:12`,',
      '`config/my.local.json` (ignored, made by the user), `tools/lib/*.mjs`, `<your folder>/x.md`, `/api/v2/pause`,',
      '`D:/work/tool`, `.state/runs/out.jsonl` and `docs/...`.',
      '',
      '| Threat | What happens |',
      '|---|---|',
      '| A bypass attempt on the guard | denied |',
      '',
      'The `bypassPermissions` mode name passes, and so does the bypass permission mode.',
      'Holds come only from the CLI\'s own limit signals. The critic reads the plan. Rotate the LAN token now and then.',
      '',
      '```sh',
      'node tools/lib/thing.mjs --apply',
      '```',
      '',
    ].join('\n'));
    const plants = {
      path: put('docs/plant-path.md', '# Paths\n\nSee `tools/lib/missing.mjs`, `tools/lib/thing.mjs/` and [the guide](missing-guide.md).\n'),
      phrase: put('docs/plant-phrase.md', `# Words\n\nIt lets you ${getAround} the usage ${limitsNoun} with style.\nNo ${shareVerb} of\naccounts. It is ${ready}.\n`),
      email: put('docs/plant-email.md', `# Mail\n\nWrite to ${address} for help.\n`),
      claude: put('docs/plant-claude.md', `# ${product} helper\n\nAsk ${vendor} to do it. ![${product} logo](images/shot.png)\n`),
    };

    const ign = loadIgnore(base);
    const run = (f) => checkFile(f, { root: base, ignore: ign });
    const cleanFound = run(clean);
    check('clean doc passes', cleanFound.length === 0, cleanFound.map((f) => formatFinding(clean, f, base)).join('; '));
    const want = { path: 3, phrase: 3, email: 1, claude: 3 };
    for (const rule of RULES) {
      const found = run(plants[rule]);
      const mine = found.filter((f) => f.rule === rule);
      const other = found.filter((f) => f.rule !== rule);
      check(`${rule} fires on its plant`, mine.length > 0 && other.length === 0,
        `${mine.length} ${rule} finding(s)${other.length ? `, ${other.length} from other rules: ${other.map((f) => f.rule).join(', ')}` : ''}`);
      check(`${rule} plant: every planted case found`, mine.length === want[rule], `${mine.length} of ${want[rule]}`);
    }
    const emailLines = run(plants.email).map((f) => formatFinding(plants.email, f, base));
    check('an email finding never repeats the address', emailLines.length > 0 && emailLines.every((l) => !l.includes(address)));
    const docs = defaultDocs(base).map((f) => toSlash(path.relative(base, f)));
    const wantDocs = ['.github/pull_request_template.md', 'README.md', 'docs/clean.md', 'docs/other.md', 'docs/plant-claude.md', 'docs/plant-email.md', 'docs/plant-path.md', 'docs/plant-phrase.md'];
    check('default docs: root Markdown, docs/ and .github/, no notices file', JSON.stringify([...docs].sort()) === JSON.stringify([...wantDocs].sort()), docs.join(', '));
    check('exit code is the count, capped', exitCodeFor(0) === 0 && exitCodeFor(3) === 3 && exitCodeFor(300) === MAX_EXIT);
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  } finally {
    if (path.dirname(base) === tmp && path.basename(base).startsWith('hq-doc-claims-')) {
      try { fs.rmSync(base, { recursive: true, force: true }); } catch (e) { log(`note  temp folder left at ${base}: ${e.message}`); }
    }
  }
  log(`self-test: ${pass} passed, ${fail} failed`);
  return fail === 0;
}

// ---------- the command ----------
function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  const files = args.length ? args.map((a) => path.resolve(a)) : defaultDocs(REPO_ROOT);
  const ignore = loadIgnore(REPO_ROOT);
  let n = 0;
  for (const f of files) for (const x of checkFile(f, { root: REPO_ROOT, ignore })) { console.log(formatFinding(f, x)); n++; }
  console.log(`doc-claims: ${n ? 'FAIL' : 'PASS'} - ${n} finding(s) in ${files.length} file(s)`);
  return exitCodeFor(n);
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
