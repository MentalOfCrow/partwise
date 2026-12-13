#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The polish kit and spacing, and the layout and voice rules
// on every dashboard page. Pure: no port, no server, no browser, nothing paid. It reads the app's source files only.
// Paths are relative to the repo root, found by walking up from this file to the folder that holds
// dashboard/app-src/src, so the file runs from any folder under tests/.
// Covers:
//   kit     the spacing scale (--space-1 to --space-13) and its roles; the type ramp (--fs-2xs to --fs-2xl with their
//           --lh-* line heights, on the --type-* steps); both wired into Tailwind's theme in index.css under new names
//           only (Tailwind's text-xs to text-2xl and p-1 to p-96 stay as they are); the lone section (the layout
//           rule: LoneSection in components/ui.tsx, .kit-lone in index.css) is centred on wide screens (max-width and
//           margin-inline auto), full width under 640 px, and its copy is start-aligned under 640 px (any centring
//           sits inside a min-width 640 px query); EmptyState (components/kit/EmptyState.tsx) exists, is exported,
//           sits in the lone section, and its copy (EMPTY_COPY and every literal in the file) passes the voice checks
//           and holds no digit (no invented number); the exports, classes and tokens the pages use are all still there
//   voice   no "No data", "Nothing to display", stock "No items found" lines, "enterprise-grade", "production-ready",
//           corporate buzzwords or a cheesy "oops"; the word Claude never on its own (only "Claude Code"), no other
//           vendor name; no em or en dash; a title is never a bare "No modes." with no voice at all
//   pages   every file under dashboard/app-src/src/pages (top level and subfolders). A page that imports EmptyState
//           or LoneSection gets real checks (FAIL on breach); any other page gets one INFO line naming what a later
//           polish pass will fix:
//             - hand-rolled empty states: copy that starts with "No ..." or "Nothing ..." in a hand-made empty box (its
//               nearest tag has text-center, justify-center, place-items-center, border-dashed or kit-list__msg--empty,
//               none behind an sm: style prefix), or that says "No data" or "Nothing to display" anywhere, outside an
//               EmptyState (an EmptyState's copy is voice-checked instead). Other lines that start with No or Nothing
//               (a status or error line, most likely) stay INFO even on an adopting page
//             - long copy centred on phones: a bare text-center (no sm: or wider prefix) on an element that holds
//               40 or more characters of copy (centre from 640 px with sm:text-center, or LoneSection align="center")
//             - every literal title and body of each EmptyState passes the voice checks; EMPTY_COPY.<key> must exist
//           A line holding the comment "ui-polish: ok" (with the reason after it) exempts that line and the next one,
//           for copy that starts with "No" but is not an empty state (an error line, say).
//   self    the page checks on small fixtures, so a page that adopts the kit really does get them
//   style   no file of the polish kit or the Tasks polish (pages/Tasks.tsx and the pages/tasks/ files it changed, the
//           POLISHED list below) holds an em or en dash
//   node tests/ui/ui-polish.mjs
// Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0, infos = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const info = (line) => { infos++; console.log(`INFO  ${line}`); };

const HERE = fileURLToPath(import.meta.url);
let ROOT = path.dirname(HERE);
while (!fs.existsSync(path.join(ROOT, 'dashboard', 'app-src', 'src')) && path.dirname(ROOT) !== ROOT) ROOT = path.dirname(ROOT);
const posix = (p) => p.split(path.sep).join('/');
const SELF = posix(path.relative(ROOT, HERE));
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return null; } };
const SRC = 'dashboard/app-src/src/';
const src = (rel) => read(SRC + rel) || '';
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);   // en and em dash, built so this file holds neither
const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

// ---------- CSS: comments out, then every rule with the media queries around it ----------
const uncomment = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
function rules(css, media = []) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const prelude = css.slice(i, open).replace(/^[\s;]*(@import[^;]*;\s*)*/g, '').trim();
    let d = 0, k = open;
    for (; k < css.length; k++) { if (css[k] === '{') d++; else if (css[k] === '}' && --d === 0) break; }
    const body = css.slice(open + 1, k);
    if (prelude.startsWith('@media')) out.push(...rules(body, [...media, prelude]));
    else out.push({ sel: prelude, body, media });
    i = k + 1;
  }
  return out;
}
const sels = (r) => r.sel.split(',').map((s) => s.trim());
const minWidth = (media) => media.map((m) => /min-width:\s*(\d+(?:\.\d+)?)px/.exec(m)).filter(Boolean).map((m) => Number(m[1]));

// ---------- the voice checks ----------
const BANNED = [
  [/\bno data\b/i, '"No data"'],
  [/\bnothing to (?:display|show)\b/i, '"Nothing to display"'],
  [/\bno (?:records|results|items|entries) (?:found|to (?:display|show))\b/i, 'a stock "No items found" line'],
  [/\benterprise[- ]grade\b/i, '"enterprise-grade"'],
  [/\bproduction[- ]ready\b/i, '"production-ready"'],
  [/\b(?:seamless(?:ly)?|leverag(?:e|es|ed|ing)|best[- ]in[- ]class|world[- ]class|cutting[- ]edge|synerg(?:y|ies)|empower(?:s|ed|ing)?)\b/i, 'a corporate buzzword'],
  [/\b(?:oops|whoops|uh[- ]oh)\b/i, 'a cheesy oops'],
  [/\bClaude\b(?!\s+Code\b)/, 'the word Claude on its own'],
  [/\bAnthropic\b/, 'a vendor name'],
];
// a bare empty line with no voice: "No modes.", "Nothing here", "No items yet"
const PLAIN = /^(?:No|Nothing|None|Empty)\b(?:\s+[\w']+){0,2}\s*[.!]?$/;
function voice(text, { kit = false } = {}) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  const out = BANNED.filter(([re]) => re.test(t)).map(([, why]) => why);
  if (DASH.test(t)) out.push('an em or en dash');
  if (PLAIN.test(t)) out.push('a bare empty line with no voice');
  if (kit && /\d/.test(t)) out.push('a digit (the kit invents no number)');
  return out;
}
// a class list, an id, a route or a path, not copy
const notCopy = (t) => !/[A-Za-z]/.test(t) || /^(?:#|\/|\.|https?:)/.test(t) || (!/[A-Z]/.test(t) && !/[.!?]$/.test(t) && !/'/.test(t));

// ---------- TSX: comments blanked (offsets kept), strings recorded ----------
function lexTsx(source) {
  const s = source, n = s.length, out = s.split(''), strings = [], stack = [];
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0, prev = '';
  const word = (k) => { const m = /[A-Za-z_$][\w$]*$/.exec(s.slice(Math.max(0, k - 12), k)); return m ? m[0] : ''; };
  const regexOk = (k) => !prev || /[(,=:[!&|?{};+\-*%~^]/.test(prev) || /^(?:return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new)$/.test(word(k));
  const tpl = (k) => {   // template text from k: up to the closing backtick or the next ${
    const a = k;
    while (k < n) {
      if (s[k] === '\\') { k += 2; continue; }
      if (s[k] === '`') { strings.push({ start: a, end: k, text: s.slice(a, k) }); return k + 1; }
      if (s[k] === '$' && s[k + 1] === '{') { strings.push({ start: a, end: k, text: s.slice(a, k) }); stack.push(0); return k + 2; }
      k++;
    }
    return n;
  };
  while (i < n) {
    const c = s[i], d = s[i + 1];
    if (c === '/' && d === '/') { const e = s.indexOf('\n', i); const end = e < 0 ? n : e; blank(i, end); i = end; continue; }
    if (c === '/' && d === '*') { const e = s.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; blank(i, end); i = end; continue; }
    if (c === "'" || c === '"') {   // a quoted string ends at its quote or the line's end (a JSX apostrophe swallows one line at most)
      let k = i + 1;
      while (k < n && s[k] !== c && s[k] !== '\n') k += s[k] === '\\' ? 2 : 1;
      strings.push({ start: i + 1, end: k, text: s.slice(i + 1, k) });
      i = k + 1; prev = c; continue;
    }
    if (c === '`') { i = tpl(i + 1); prev = '`'; continue; }
    if (stack.length && c === '{') stack[stack.length - 1]++;
    if (stack.length && c === '}') {
      if (stack[stack.length - 1] === 0) { stack.pop(); i = tpl(i + 1); prev = '`'; continue; }
      stack[stack.length - 1]--;
    }
    if (c === '/' && regexOk(i)) {
      let k = i + 1, cls = false;
      while (k < n && s[k] !== '\n') {
        if (s[k] === '\\') { k += 2; continue; }
        if (s[k] === '[') cls = true; else if (s[k] === ']') cls = false; else if (s[k] === '/' && !cls) break;
        k++;
      }
      if (s[k] === '/') { i = k + 1; prev = '/'; continue; }
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { clean: out.join(''), strings };
}

// the '>' that ends the JSX opening tag starting at p (quotes and braces skipped), or -1
function openEnd(s, p) {
  let depth = 0;
  for (let k = p + 1; k < s.length && k < p + 4000; k++) {
    const c = s[k];
    if (c === '"' || c === "'" || c === '`') { const e = s.indexOf(c, k + 1); if (e < 0) return -1; k = e; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0 && s[k - 1] !== '=') return k;
  }
  return -1;
}
// the start of the closing tag that matches an element named name opened just before from, or -1
function closeOf(s, name, from) {
  const re = new RegExp(`<(/?)${name.replace(/[.$]/g, '\\$&')}(?=[\\s>/])`, 'g');
  re.lastIndex = from;
  let depth = 1, m;
  while ((m = re.exec(s))) {
    if (m[1]) { if (--depth === 0) return m.index; continue; }
    const e = openEnd(s, m.index);
    if (e > 0 && s[e - 1] !== '/') depth++;
  }
  return -1;
}
// the JSX opening tag around offset idx, or null when idx is not inside one (a class list in a const, say)
function tagAround(s, idx) {
  for (let p = s.lastIndexOf('<', idx); p >= 0 && idx - p < 1200; p = s.lastIndexOf('<', p - 1)) {
    const m = /^<([A-Za-z][\w.]*)/.exec(s.slice(p, p + 80));
    if (!m) { if (s[p + 1] === '/') return null; continue; }
    const e = openEnd(s, p);
    return e > idx ? { p, name: m[1], end: e } : null;
  }
  return null;
}
// the opening tags still open at offset off, outermost first (each as its tag text); a stray generic such as
// useState<string> only adds a tag with no class, which no check reads
function ancestors(s, off) {
  const stack = [];
  for (let p = s.indexOf('<'); p >= 0 && p < off; p = s.indexOf('<', p + 1)) {
    if (s[p + 1] === '/') {
      const m = /^<\/([A-Za-z][\w.]*)?\s*>/.exec(s.slice(p, p + 80));
      if (!m) continue;
      const name = m[1] || '';
      const at = stack.map((t) => t.name).lastIndexOf(name);
      if (at >= 0) stack.length = at;
      continue;
    }
    if (s[p + 1] === '>') { stack.push({ name: '', text: '' }); continue; }
    const m = /^<([A-Za-z][\w.]*)/.exec(s.slice(p, p + 80));
    if (!m) continue;
    const e = openEnd(s, p);
    if (e < 0) continue;
    if (e < off && s[e - 1] === '/') { p = e; continue; }
    stack.push({ name: m[1], text: s.slice(p, Math.min(e + 1, off)) });
    if (e < off) p = e;
  }
  return stack.map((t) => t.text);
}
// what an element holds: its JSX text, and the copy strings inside its {...} expressions
function stripBraces(s) {
  let out = '', depth = 0;
  const inside = [];
  let cur = '';
  for (const c of s) {
    if (c === '{') { if (depth++ === 0) cur = ''; else cur += c; continue; }
    if (c === '}' && depth > 0) { if (--depth === 0) inside.push(cur); else cur += c; continue; }
    if (depth) cur += c; else out += c;
  }
  return { text: out, inside };
}
function copyLength(inner) {
  const { text, inside } = stripBraces(inner);
  const jsx = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const strs = inside.flatMap((e) => [...e.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map((m) => m[2])).filter((t) => !notCopy(t) && / /.test(t));
  return Math.max(jsx.length, ...strs.map((t) => t.length));
}

const EMPTY_RX = /^(?:No|Nothing)\s+\S/;
const NODATA_RX = /\bno data\b|\bnothing to display\b/i;
// the classes of a hand-made empty box: centred text or content, a dashed frame, a list's empty line
const BLOCK_RX = /(?<![\w:-])(?:text-center|justify-center|place-items-center|border-dashed|kit-list__msg--empty)(?![\w-])/;
const LONG = 40;

// one page file: does it adopt the kit, and what would the page checks say
function analyze(source, kitKeys) {
  const { clean, strings } = lexTsx(source);
  const lines = source.split('\n');
  const lineOf = (off) => source.slice(0, off).split('\n').length;
  const marked = (ln) => [ln, ln - 1].some((k) => k >= 1 && /ui-polish: ok/.test(lines[k - 1] || ''));
  const imports = clean.match(/import\s*(?:type\s*)?\{[^}]*\}\s*from\s*['"][^'"]+['"]/g) || [];
  const adopts = {
    empty: imports.some((s) => /\bEmptyState\b/.test(s) && /components\/kit\/EmptyState['"]$/.test(s)),
    lone: imports.some((s) => /\bLoneSection\b/.test(s) && /components\/ui['"]$/.test(s)),
  };
  // EmptyState elements: their spans, and their copy
  const uses = [];
  for (const m of clean.matchAll(/<EmptyState(?=[\s/>])/g)) {
    const e = openEnd(clean, m.index);
    if (e < 0) continue;
    let end = e + 1;
    if (clean[e - 1] !== '/') { const c = closeOf(clean, 'EmptyState', e + 1); end = c < 0 ? e + 1 : clean.indexOf('>', c) + 1; }
    const span = clean.slice(m.index, end);
    const copy = strings.filter((x) => x.start >= m.index && x.end <= end).map((x) => x.text)
      .concat([...span.matchAll(/(?<![=])>([^<>{}]+)(?=[<{])/g)].map((x) => x[1].trim()))
      .filter((t) => t && !notCopy(t));
    const problems = copy.flatMap((t) => voice(t).map((why) => `"${short(t)}": ${why}`));
    const computed = [];
    for (const a of span.matchAll(/\b(title|body)=\{([^}]*)\}/g)) {
      const v = a[2].trim();
      if (/^['"`<]/.test(v)) continue;
      const k = /^EMPTY_COPY\.(\w+)\.(?:title|body)$/.exec(v);
      if (k) { if (!kitKeys.includes(k[1])) problems.push(`EMPTY_COPY.${k[1]} does not exist`); }
      else computed.push(`${a[1]}={${short(v, 40)}}`);
    }
    uses.push({ start: m.index, end, line: lineOf(m.index), problems, computed });
  }
  const inUse = (off) => uses.some((u) => off >= u.start && off < u.end);
  // hand-rolled empty states: JSX text and strings outside an EmptyState
  const texts = [...clean.matchAll(/(?<![=])>([^<>{}]+)(?=[<{])/g)].map((m) => ({ off: m.index + 1 + (m[1].length - m[1].trimStart().length), text: m[1].trim() }))
    .concat(strings.map((x) => ({ off: x.start, text: x.text.trim() })));
  // hard: an empty-state block (the nearest opening tag before the copy is centred, dashed or a list's empty line) or a
  // banned "No data" line; soft: any other line that starts with No or Nothing (a status or error line, most likely)
  const blockOf = (off) => ancestors(clean, off).slice(-2).some((t) => BLOCK_RX.test(t));
  const cands = texts.filter((t) => (EMPTY_RX.test(t.text) || NODATA_RX.test(t.text)) && !inUse(t.off))
    .map((t) => ({ line: lineOf(t.off), text: t.text, hard: NODATA_RX.test(t.text) || blockOf(t.off) }))
    .filter((t, i, a) => !marked(t.line) && a.findIndex((x) => x.line === t.line && x.text === t.text) === i);
  const hand = cands.filter((t) => t.hard), soft = cands.filter((t) => !t.hard);
  // bare text-center (no responsive prefix) on long copy
  const centred = [], unmeasured = [];
  for (const m of clean.matchAll(/(?<=^|[\s"'`{(!])text-center!?(?=[\s"'`)}]|$)/g)) {
    const ln = lineOf(m.index);
    if (marked(ln)) continue;
    const tag = tagAround(clean, m.index);
    if (!tag) { unmeasured.push(ln); continue; }
    let inner = '';
    if (clean[tag.end - 1] !== '/') { const c = closeOf(clean, tag.name, tag.end + 1); inner = c < 0 ? '' : clean.slice(tag.end + 1, c); }
    const len = copyLength(inner);
    if (len >= LONG) centred.push({ line: ln, len });
  }
  return { adopts, uses, hand, soft, centred, unmeasured };
}

// ======================================================================================================
console.log(`# polish kit (${SRC}) and the page checks`);

// ---------- spacing scale ----------
console.log('\n# spacing scale (tokens.css) and its Tailwind names (index.css)');
const TOKENS = src('tokens.css');
const TOK = uncomment(TOKENS);
const INDEX = src('index.css');
const IDX = uncomment(INDEX);
const theme = (() => { const i = IDX.indexOf('@theme inline'); if (i < 0) return ''; const r = rules(IDX.slice(i + '@theme inline'.length)); return r.length ? r[0].body : ''; })();
const steps = [...TOK.matchAll(/--space-(\d+):\s*(\d+(?:\.\d+)?)px/g)].map((m) => [Number(m[1]), Number(m[2])]);
check('the scale has --space-1 to --space-13, one value each, in px', steps.length === 13 && steps.every(([n], i) => n === i + 1), JSON.stringify(steps));
check('each step is larger than the one before (2 px base: 2, 4, 6 ... 40)', steps.every(([, v], i) => i === 0 || v > steps[i - 1][1]) && steps[0][1] === 2, JSON.stringify(steps.map((s) => s[1])));
const ROLES = ['inline', 'stack', 'group', 'section', 'page', 'page-lg'];
const roleStep = Object.fromEntries(ROLES.map((r) => [r, Number((new RegExp(`--space-${r}:\\s*var\\(--space-(\\d+)\\)`).exec(TOK) || [])[1])]));
check('the spacing roles inline, stack, group, section, page and page-lg each name a step of the scale', ROLES.every((r) => roleStep[r] >= 1 && roleStep[r] <= 13), JSON.stringify(roleStep));
check('the roles grow: inline < stack < group < section, and page-lg > page', roleStep.inline < roleStep.stack && roleStep.stack < roleStep.group && roleStep.group < roleStep.section && roleStep['page-lg'] > roleStep.page, JSON.stringify(roleStep));
check('Tailwind gets them as gap-stack, mt-section, px-page and so on (--spacing-<role>: var(--space-<role>))', ROLES.every((r) => new RegExp(`--spacing-${r}:\\s*var\\(--space-${r}\\)`).test(theme)), theme.slice(0, 300));
check('no numbered or base spacing key in the theme, so p-1 to p-96 keep Tailwind\'s 4 px steps', !/--spacing-\d/.test(theme) && !/--spacing:/.test(theme) && !/--spacing-\d/.test(TOK));

// ---------- type ramp ----------
console.log('\n# type ramp (tokens.css) and its Tailwind names (index.css)');
const RAMP = ['2xs', 'xs', 'sm', 'base', 'md', 'lg', 'xl', '2xl'];
const fs_ = Object.fromEntries(RAMP.map((r) => [r, Number((new RegExp(`--fs-${r}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(TOK) || [])[1])]));
const lh_ = Object.fromEntries(RAMP.map((r) => [r, Number((new RegExp(`--lh-${r}:\\s*(\\d+(?:\\.\\d+)?)\\s*;`).exec(TOK) || [])[1])]));
check('the ramp has --fs-2xs to --fs-2xl in px, each larger than the one before', RAMP.every((r, i) => fs_[r] > 0 && (i === 0 || fs_[r] > fs_[RAMP[i - 1]])), JSON.stringify(fs_));
check('each size has its unitless line height --lh-<step>, between 1 and 1.6', RAMP.every((r) => lh_[r] >= 1 && lh_[r] <= 1.6), JSON.stringify(lh_));
const typeOf = (name) => { const m = new RegExp(`--type-${name}:\\s*\\d+\\s+(\\d+(?:\\.\\d+)?)px\\/(\\d+(?:\\.\\d+)?)`).exec(TOK); return m ? [Number(m[1]), Number(m[2])] : null; };
const SAME = [['label', '2xs'], ['meta', 'xs'], ['small', 'sm'], ['body', 'base'], ['title', 'lg'], ['h2', 'xl'], ['h1', '2xl']];
check('the ramp sits on the --type-* steps (label 2xs, meta xs, small sm, body base, title lg, h2 xl, h1 2xl): same size and line height', SAME.every(([t, r]) => { const v = typeOf(t); return v && v[0] === fs_[r] && v[1] === lh_[r]; }), JSON.stringify(SAME.map(([t, r]) => [t, typeOf(t), r, fs_[r], lh_[r]])));
check('Tailwind gets them as text-ramp-2xs to text-ramp-2xl, size and line height together', RAMP.every((r) => new RegExp(`--text-ramp-${r}:\\s*var\\(--fs-${r}\\)`).test(theme) && new RegExp(`--text-ramp-${r}--line-height:\\s*var\\(--lh-${r}\\)`).test(theme)));
check('Tailwind\'s own text-xs to text-9xl are not redefined (tokens.css and the theme), so no page changes size', !/--text-(?:xs|sm|base|lg|xl|[2-9]xl)\s*:/.test(theme) && !/--text-(?:xs|sm|base|lg|xl|[2-9]xl)\s*:/.test(TOK));

// ---------- lone section ----------
console.log('\n# the lone section, the layout rule (components/ui.tsx LoneSection, index.css .kit-lone)');
const UI = src('components/ui.tsx');
const CSSR = rules(IDX.replace(/@import[^;]*;/g, ''));
const top = (sel) => CSSR.find((r) => !r.media.length && sels(r).includes(sel));
const lone = top('.kit-lone');
const loneMax = Number((/--lone-max:\s*(\d+)px/.exec(TOK) || [])[1]);
const loneWide = Number((/--lone-max-wide:\s*(\d+)px/.exec(TOK) || [])[1]);
check('tokens: --lone-max and --lone-max-wide are px reading widths, wide the larger, read at least 640 px', loneMax >= 640 && loneWide > loneMax, `${loneMax} ${loneWide}`);
check('wide screens: .kit-lone is centred (max-width: var(--lone-max); margin-inline: auto; width: 100%)', !!lone && /max-width:\s*var\(--lone-max\)/.test(lone.body) && /margin-inline:\s*auto/.test(lone.body) && /width:\s*100%/.test(lone.body), lone?.body);
check('its copy reads from the start by default (.kit-lone text-align: start)', !!lone && /text-align:\s*(?:start|left)/.test(lone.body), lone?.body);
check('.kit-lone--wide caps it at --lone-max-wide', /max-width:\s*var\(--lone-max-wide\)/.test(top('.kit-lone--wide')?.body || ''));
const phone = CSSR.filter((r) => r.media.some((m) => /max-width:\s*639\.98px/.test(m)) && sels(r).includes('.kit-lone'));
check('under 640 px (@media (max-width: 639.98px)) it is full width and start-aligned (max-width: none; text-align: start)', phone.some((r) => /max-width:\s*none/.test(r.body) && /text-align:\s*(?:start|left)/.test(r.body)), JSON.stringify(phone));
const centring = CSSR.filter((r) => /kit-lone|kit-empty/.test(r.sel) && /text-align:\s*center|align-items:\s*center/.test(r.body));
check('every rule that centres lone or empty copy sits inside a min-width query of 640 px or more, so phones never get it', centring.length > 0 && centring.every((r) => minWidth(r.media).some((w) => w >= 640)), JSON.stringify(centring.map((r) => [r.sel, r.media])));
check('ui.tsx exports LoneSection, size read or wide, align start (default) or center, as section or div', /export function LoneSection\(/.test(UI) && /size = 'read'/.test(UI) && /align = 'start'/.test(UI) && /as = 'section'/.test(UI) && /'kit-lone'/.test(UI) && /size === 'wide' && 'kit-lone--wide'/.test(UI) && /align === 'center' && 'kit-lone--center'/.test(UI));

// ---------- empty state ----------
console.log('\n# EmptyState (components/kit/EmptyState.tsx) and its copy');
const ES = read(`${SRC}components/kit/EmptyState.tsx`);
check('components/kit/EmptyState.tsx exists', ES !== null);
const ESS = ES || '';
check('it exports EmptyState, its props and EMPTY_COPY', /export function EmptyState\(/.test(ESS) && /export interface EmptyStateProps\b/.test(ESS) && /export const EMPTY_COPY = \{/.test(ESS));
check('size page (the default) sits in the lone section, copy centred from 640 px (LoneSection align="center")', /import \{ LoneSection \} from '\.\.\/ui';/.test(ESS) && /size = 'page'/.test(ESS) && /<LoneSection [^>]*align="center"/.test(ESS));
check('size inline is a compact block (kit-empty--inline); at most one action, a small kit Button', /'kit-empty kit-empty--inline'/.test(ESS) && /action\?: EmptyStateAction;/.test(ESS) && /<Button size="sm"/.test(ESS));
const empty = top('.kit-empty');
check('index.css: .kit-empty is a start-aligned column (align-items: flex-start), spaced with the roles', !!empty && /flex-direction:\s*column/.test(empty.body) && /align-items:\s*flex-start/.test(empty.body) && /var\(--space-(?:stack|section|page)\)/.test(empty.body), empty?.body);
check('index.css: the title uses the ramp (--fs-md), the body --fs-base at a 52ch measure', /font-size:\s*var\(--fs-md\)/.test(top('.kit-empty__title')?.body || '') && /max-width:\s*52ch/.test(top('.kit-empty__body')?.body || ''));
const copyBlock = (/export const EMPTY_COPY = \{([\s\S]*?)\n\} as const;/.exec(ESS) || [])[1] || '';
const KIT_KEYS = [...copyBlock.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
const pairs = [...copyBlock.matchAll(/(title|body): '([^']*)'/g)].map((m) => [m[1], m[2]]);
check('EMPTY_COPY has default, tasks, needsYou, health and modes, each a title and a body', ['default', 'tasks', 'needsYou', 'health', 'modes'].every((k) => KIT_KEYS.includes(k)) && pairs.length === KIT_KEYS.length * 2, JSON.stringify(KIT_KEYS));
for (const [k, t] of pairs) {
  const why = voice(t, { kit: true });
  check(`EMPTY_COPY ${k} "${short(t, 70)}" passes the voice checks`, why.length === 0, why.join('; '));
}
const esLex = lexTsx(ESS);
const esCopy = esLex.strings.map((x) => x.text).filter((t) => t && !notCopy(t) && !/^\.\.?\//.test(t));
const esBad = esCopy.flatMap((t) => voice(t).map((w) => `"${short(t)}": ${w}`));
check(`every string in EmptyState.tsx passes the voice checks (${esCopy.length} read)`, esCopy.length >= 10 && esBad.length === 0, esBad.join('; '));
check('with no title it shows EMPTY_COPY.default', /EMPTY_COPY\.default\.title/.test(ESS) && /EMPTY_COPY\.default\.body/.test(ESS));

// ---------- nothing removed ----------
console.log('\n# additive only: the exports, classes and tokens the pages use are still there');
check('ui.tsx still exports Card, CardGrid, Slot, StateDot, Bar, Skeleton, Label and Section', ['Card', 'CardGrid', 'Slot', 'StateDot', 'Bar', 'Skeleton', 'Label', 'Section'].every((n) => new RegExp(`export function ${n}\\(`).test(UI)));
const KEPT_CLASSES = ['.hq-btn', '.hq-chip', '.glass', '.lift', '.skeleton', '.kit-card', '.kit-grid-eq', '.kit-slot', '.kit-banner', '.kit-toast', '.kit-badge', '.kit-glyph', '.kit-disclosure__head', '.page-glow', '.tabular'];
check(`index.css still styles ${KEPT_CLASSES.join(' ')}`, KEPT_CLASSES.every((c) => CSSR.some((r) => sels(r).includes(c))), KEPT_CLASSES.filter((c) => !CSSR.some((r) => sels(r).includes(c))).join(' '));
check('the theme still maps the colours and fonts (--color-text, --color-ok, --color-you, --font-sans, --font-mono)', ['--color-text: var(--text)', '--color-ok: var(--ok)', '--color-you: var(--you)', '--font-sans: var(--font-sans)', '--font-mono: var(--font-mono)'].every((s) => theme.includes(s)));
check('tokens.css still has --type-label to --type-numeral, --hit-min 44 px and --rail-w 336 px', ['label', 'meta', 'small', 'body', 'strong', 'title', 'h2', 'h1', 'numeral'].every((t) => new RegExp(`--type-${t}:`).test(TOK)) && /--hit-min:\s*44px/.test(TOK) && /--rail-w:[ \t]*336px/.test(TOK));

// ---------- the page checks on fixtures ----------
console.log('\n# self test: the page checks on small fixtures');
const FIX_BAD = `import { EmptyState } from '../components/kit/EmptyState';
export function A({ list }) {
  if (!list.length) return <div className="glass p-8 text-center text-[14px] text-text3">No modes.</div>;
  return (
    <div className="text-center">
      <p>This is a long paragraph of copy that should never sit centred on a phone screen.</p>
      <EmptyState title="No data" body="Our enterprise-grade engine is production-ready." />
      <EmptyState title={EMPTY_COPY.nope.title} />
    </div>
  );
}`;
const FIX_GOOD = `import { LoneSection } from '../components/ui';
import { EmptyState, EMPTY_COPY } from '../components/kit/EmptyState';
// "No data" in a comment is not copy
export function B({ list, err }) {
  if (!list.length) return <LoneSection label="Modes"><EmptyState title={EMPTY_COPY.modes.title} body={EMPTY_COPY.modes.body} /></LoneSection>;
  return (
    <LoneSection>
      <p className="sm:text-center">This is a long paragraph of copy that reads from the start on phones and centres from 640 px.</p>
      <EmptyState title="No tasks. Bold strategy." body={'Write one in the box and it gets split into parts.'} />
      <span className="text-center">OK</span>
      <p className="text-[13px] text-text3">Nothing waiting. Enjoy it while it lasts.</p>
      {/* ui-polish: ok, an error line, not an empty state */}
      {err && <span className="text-center">No answer from the server after a while.</span>}
    </LoneSection>
  );
}`;
const FIX_PLAIN = FIX_BAD.replace(/^import .*\n/, '').replace(/<EmptyState[^\n]*\n/g, '');
{
  const a = analyze(FIX_BAD, KIT_KEYS);
  check('an adopting page is seen as one (it imports EmptyState from components/kit/EmptyState)', a.adopts.empty && !a.adopts.lone);
  check('its hand-rolled "No modes." block is found (line 3), and copy inside an EmptyState is not counted twice', a.hand.length === 1 && a.hand[0].line === 3 && a.hand[0].text === 'No modes.', JSON.stringify(a.hand));
  check('its long copy under a bare text-center is found (line 5), the short "No modes." centre is not', a.centred.length === 1 && a.centred[0].line === 5, JSON.stringify(a.centred));
  check('its EmptyState copy fails the voice checks ("No data", enterprise-grade, production-ready, a bare title)', a.uses.length === 2 && ['"No data"', '"enterprise-grade"', '"production-ready"', 'a bare empty line with no voice'].every((w) => a.uses[0].problems.some((p) => p.endsWith(w))), JSON.stringify(a.uses));
  check('an EMPTY_COPY key that does not exist fails', a.uses[1].problems.some((p) => /EMPTY_COPY\.nope does not exist/.test(p)), JSON.stringify(a.uses[1]));
  const b = analyze(FIX_GOOD, KIT_KEYS);
  check('a page that does it right passes: both imports seen, nothing hand-rolled, no long copy centred on phones, voice clean', b.adopts.empty && b.adopts.lone && b.hand.length === 0 && b.centred.length === 0 && b.uses.length === 2 && b.uses.every((u) => !u.problems.length && !u.computed.length), JSON.stringify(b));
  check('an inline status line that starts with Nothing is only INFO; a line marked "ui-polish: ok" is skipped, centred or not', b.soft.length === 1 && b.soft[0].text.startsWith('Nothing waiting') && !b.soft.concat(b.hand).some((h) => /No answer/.test(h.text)), JSON.stringify(b.soft));
  check('the "No data" comment in the fixture is not read as copy (comments are blanked)', !b.hand.concat(b.soft).some((h) => /No data/.test(h.text)));
  const c = analyze(FIX_PLAIN, KIT_KEYS);
  check('a page that has not adopted the kit is seen as such, with its findings kept for an INFO line', !c.adopts.empty && !c.adopts.lone && c.hand.length === 1 && c.centred.length === 1, JSON.stringify(c));
  const d = analyze('export const G = () => <div className="flex">{x ? <p>No data yet</p> : null}<p className="sm:text-center">No rows to read here yet</p></div>;', KIT_KEYS);
  check('"No data" fails anywhere; a box centred only from 640 px (sm:text-center) is not a hand-made empty box', d.hand.length === 1 && d.hand[0].text === 'No data yet' && d.soft.length === 1, JSON.stringify(d));
  const e = analyze(`export const H = ({ n }: { n: number }) => {
  const [v] = useState<string>('');
  return (
    <div className="glass p-6 text-center">
      <div className="text-[15px] text-text">Nothing needs you</div>
      <div className="mx-auto mt-2 max-w-xs">{v}</div>
    </div>
  );
};`, KIT_KEYS);
  check('the empty box may be the parent: "Nothing needs you" in a plain div inside a centred card is found', e.hand.length === 1 && e.hand[0].line === 5, JSON.stringify(e));
  check('the voice checks: a lone Claude fails, "Claude Code" and "Bold strategy." pass, a dash fails', voice('Ask Claude').length === 1 && voice('Runs on Claude Code. Bold strategy.').length === 0 && voice(`Done ${String.fromCharCode(0x2014)} ok`).length === 1);
}

// ---------- every page ----------
console.log('\n# every page (dashboard/app-src/src/pages, top level and subfolders)');
const PAGES_DIR = path.join(ROOT, 'dashboard', 'app-src', 'src', 'pages');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : /\.tsx?$/.test(d.name) ? [path.join(dir, d.name)] : []));
const PAGES = fs.existsSync(PAGES_DIR) ? walk(PAGES_DIR).sort() : [];
const relPage = (f) => posix(path.relative(path.join(ROOT, 'dashboard', 'app-src', 'src'), f));
const topLevel = PAGES.filter((f) => path.dirname(f) === PAGES_DIR).length;
check(`walked ${PAGES.length} page files (${topLevel} top level, ${PAGES.length - topLevel} in subfolders), Tasks, Inbox, Health and Modes among them`, PAGES.length > topLevel && ['Tasks.tsx', 'Inbox.tsx', 'Health.tsx', 'Modes.tsx'].every((n) => PAGES.some((f) => path.basename(f) === n && path.dirname(f) === PAGES_DIR)));
let adopters = 0, withInfo = 0;
for (const f of PAGES) {
  const name = relPage(f);
  const a = analyze(fs.readFileSync(f, 'utf8'), KIT_KEYS);
  const uses = [a.adopts.empty && 'EmptyState', a.adopts.lone && 'LoneSection'].filter(Boolean);
  if (uses.length) {
    adopters++;
    const tag = `${name} (imports ${uses.join(' and ')})`;
    check(`${tag}: no hand-rolled empty state left (use EmptyState, or mark a non-empty line "ui-polish: ok")`, a.hand.length === 0, a.hand.map((h) => `L${h.line} "${short(h.text)}"`).join(', '));
    if (a.soft.length) info(`${tag}: ${a.soft.length} other line${a.soft.length > 1 ? 's' : ''} starting with No or Nothing (${a.soft.slice(0, 3).map((h) => `L${h.line} "${short(h.text, 40)}"`).join(', ')}${a.soft.length > 3 ? ', ...' : ''}); if one is an empty state, give it EmptyState`);
    check(`${tag}: no long copy centred under 640 px (bare text-center on ${LONG}+ characters; use sm:text-center)`, a.centred.length === 0, a.centred.map((c) => `L${c.line} (${c.len} chars)`).join(', '));
    for (const u of a.uses) {
      check(`${tag}: the EmptyState at line ${u.line} passes the voice checks`, u.problems.length === 0, u.problems.join('; '));
      if (u.computed.length) info(`${tag}: the EmptyState at line ${u.line} takes computed copy (${u.computed.join(', ')}); read it by eye`);
    }
    if (a.unmeasured.length) info(`${tag}: a text-center in a class list outside a tag (L${a.unmeasured.join(', L')}); check by eye that it centres no long copy on phones`);
  } else if (a.hand.length || a.centred.length) {
    withInfo++;
    const bits = [];
    if (a.hand.length) bits.push(`${a.hand.length} hand-rolled empty state${a.hand.length > 1 ? 's' : ''} (${a.hand.slice(0, 3).map((h) => `L${h.line} "${short(h.text, 40)}"`).join(', ')}${a.hand.length > 3 ? ', ...' : ''})`);
    if (a.centred.length) bits.push(`${a.centred.length} long cop${a.centred.length > 1 ? 'ies' : 'y'} centred on phones (${a.centred.map((c) => `L${c.line}`).join(', ')})`);
    info(`${name}: ${bits.join('; ')}. Becomes a check once this file imports EmptyState or LoneSection`);
  }
}
check(`page summary: ${adopters} file${adopters === 1 ? '' : 's'} adopt the kit (real checks above), ${withInfo} more have INFO lines for a later polish pass`, true);

// ---------- house style ----------
console.log('\n# house style: no em or en dash in the polish kit and the Tasks polish files');
// the kit, then the Tasks page and the pages/tasks/ files its polish changed, then this test
const POLISHED = ['pages/Tasks.tsx', ...['Detail', 'Parts', 'Report', 'Sidebar', 'MainArea', 'Legend', 'shared'].map((n) => `pages/tasks/${n}.tsx`)];
const OWNED = ['tokens.css', 'index.css', 'components/ui.tsx', 'components/kit/EmptyState.tsx', ...POLISHED].map((f) => SRC + f).concat(SELF);
for (const f of OWNED) {
  const s = read(f);
  check(`${f}: present, no em or en dash`, s !== null && !DASH.test(s), s === null ? 'missing' : (s.match(DASH) || [''])[0]);
}

console.log(`\n${pass} passed, ${fail} failed, ${infos} info`);
process.exitCode = fail ? 1 : 0;
