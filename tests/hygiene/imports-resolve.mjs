#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// imports-resolve: every relative import in the repo's code names a file that is in the repo. Nothing is let off: a
// single import that does not resolve fails the test.
//
//   node tests/hygiene/imports-resolve.mjs [root]      check the tree under root (default: the repo root, found from this
//                                                     file's own location)
//   node tests/hygiene/imports-resolve.mjs --self-test plant one missing import and one good one in a temp folder (with
//                                                     text that only looks like an import, and the TypeScript forms),
//                                                     and pass only when the missing one fails, the good one resolves
//                                                     and nothing else is read as an import; then check that the report
//                                                     fails on that tree and passes once the missing file is added
//
// Prints one PASS line with the counts and "gaps: 0" when every import resolves. Otherwise it prints one line per gap
// (an import that does not resolve), "<file>:<line> <specifier>" (the file from the root with forward slashes, the line
// of the specifier), then a FAIL line with the counts, and exits 1. Node built-ins only: it reads files and never imports
// or runs them, writes only in its own temp folder during --self-test, and starts no process.
//
// What it reads
//   - every .mjs, .js and .ts file under tools/, dashboard/lib/ and tests/;
//   - every .mjs, .js, .ts and .tsx file under dashboard/app-src/src/ (the dashboard app's own source).
//   node_modules and .git folders are skipped, and no symlink or junction is followed.
//
// What counts as an import. A small lexer reads each file, so a comment, a string, a template literal, a regex literal
// or JSX text that only looks like an import never counts:
//   import ... from '<spec>'    import '<spec>'    export ... from '<spec>'    import('<spec>')
// A dynamic import counts only with a plain string (or a template literal with no ${...}); any other argument is not
// read. Only relative specifiers are checked: './...', '../...', '.' and '..'. Bare package names, node: built-ins and
// aliases such as @lib/... are left to the package manager and the bundler. A ?query or #hash comes off first.
//
// How a specifier resolves (the extension forms each kind of file can use)
//   - node: a .mjs, .js or .cjs file outside dashboard/app-src/src runs under Node, which adds no extension and reads no
//     index file, so the specifier must name the file itself;
//   - ts: a .ts or .tsx file, and anything under dashboard/app-src/src, goes through TypeScript and the bundler: the
//     file itself, else a .js, .jsx, .mjs or .cjs name read as its TypeScript twin (.ts, .tsx, .mts, .cts), else the
//     name with an extension added (EXTS), else a folder's index file with one of those extensions.
// The file must lie inside the root, and every name on the way compares case-sensitively against what its folder
// lists, whatever the file system does: an import that works only on a case-blind disk fails here, as it would on
// Linux.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');
export const SCAN_DIRS = Object.freeze(['tools', 'dashboard/lib', 'tests']);
export const APP_SRC = 'dashboard/app-src/src';
const READ_EXTS = new Set(['.mjs', '.js', '.ts']);
const APP_EXTS = new Set(['.mjs', '.js', '.ts', '.tsx']);
const SKIP_DIRS = new Set(['node_modules', '.git']);
export const EXTS = Object.freeze(['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json']);
const TS_TWIN = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
const TS_FILE = new Set(['.ts', '.tsx', '.mts', '.cts']);
const toSlash = (p) => p.split(path.sep).join('/');
const inside = (p, root) => { const rel = path.relative(root, p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };

// ---------- the lexer ----------
// A keyword after which an expression starts: a / there opens a regex literal, and in a .tsx file a < opens JSX.
const EXPR_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'default']);
const ID_START = /[A-Za-z_$#\u0080-￿]/;
const ID_PART = /[\w$\u0080-￿]/;
const NUM = /(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)n?/y;

// The code tokens of src: { t, v, line } with t 'id', 'num', 'str', 'tpl' (dynamic true when it has ${...}), 're' or
// 'p' (one punctuator character). Comments, JSX text and JSX attribute strings give no token; code inside ${...} and
// inside JSX braces gives its tokens in place. jsx: read < at an expression start as JSX (a .tsx file).
export function lex(src, { jsx = false } = {}) {
  const text = String(src);
  const n = text.length;
  const toks = [];
  let i = 0;
  let line = 1;
  const stack = [{ k: 'code', depth: 0, last: null }];
  const top = () => stack[stack.length - 1];
  const emit = (f, t, v, ln, extra = {}) => { const tok = { t, v, line: ln, ...extra }; toks.push(tok); f.last = tok; };
  const exprAt = (f) => { const l = f.last; return !l || (l.t === 'p' && l.v !== ')' && l.v !== ']') || (l.t === 'id' && EXPR_WORDS.has(l.v)); };
  const jsxAt = (f) => exprAt(f) && !(f.last && f.last.t === 'p' && f.last.v === '}');
  const lines = (a, b) => { let c = 0; for (let k = a; k < b; k++) if (text.charCodeAt(k) === 10) c++; return c; };
  // a quoted run from i (quote q): its value and the index after the closing quote; a raw newline ends it
  const quoted = (q, escapes) => {
    let j = i + 1;
    let v = '';
    while (j < n && text[j] !== q && text[j] !== '\n') {
      if (escapes && text[j] === '\\' && j + 1 < n) { if (text[j + 1] === '\n') line++; else v += text[j + 1]; j += 2; continue; }
      v += text[j];
      j++;
    }
    return { v, end: j < n && text[j] === q ? j + 1 : j };
  };
  if (text.startsWith('#!')) { const e = text.indexOf('\n'); i = e < 0 ? n : e; }
  while (i < n) {
    const f = top();
    const c = text[i];
    if (f.k === 'tpl') {
      if (c === '\\') { if (text[i + 1] === '\n') line++; f.text += text[i + 1] ?? ''; i += 2; continue; }
      if (c === '`') { stack.pop(); emit(top(), 'tpl', f.text, f.line, { dynamic: f.dynamic }); i++; continue; }
      if (c === '$' && text[i + 1] === '{') { f.dynamic = true; stack.push({ k: 'code', depth: 0, last: null }); i += 2; continue; }
      if (c === '\n') line++;
      f.text += c;
      i++;
      continue;
    }
    if (f.k === 'jsx') {
      if (c === '\n') { line++; i++; continue; }
      if (f.state === 'kids') {
        if (c === '{') { stack.push({ k: 'code', depth: 0, last: null }); i++; continue; }
        if (c === '<') {
          i++;
          while (i < n && /\s/.test(text[i])) { if (text[i] === '\n') line++; i++; }
          f.closing = text[i] === '/';
          if (f.closing) i++;
          f.state = 'tag';
          continue;
        }
        i++;   // JSX text: quotes and slashes in it are plain text
        continue;
      }
      // in a tag: its name, attributes and attribute strings, up to > or />
      if (c === '{') { stack.push({ k: 'code', depth: 0, last: null }); i++; continue; }
      if (c === '"' || c === "'") { const q = quoted(c, false); line += lines(i, q.end); i = q.end; continue; }
      const selfClose = c === '/' && text[i + 1] === '>';
      if (selfClose || c === '>') {
        i += selfClose ? 2 : 1;
        if (!selfClose && !f.closing) { f.depth++; f.state = 'kids'; continue; }
        if (f.closing) f.depth--;
        f.closing = false;
        if (f.depth <= 0) { stack.pop(); top().last = { t: 'jsx', v: '', line }; continue; }   // the JSX expression ends
        f.state = 'kids';
        continue;
      }
      i++;
      continue;
    }
    // code
    if (c === '\n') { line++; i++; continue; }
    if (c <= ' ' || /\s/.test(c)) { i++; continue; }
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; line += lines(i, end); i = end; continue; }
    if (c === '"' || c === "'") { const ln = line; const q = quoted(c, true); i = q.end; emit(f, 'str', q.v, ln); continue; }
    if (c === '`') { stack.push({ k: 'tpl', text: '', dynamic: false, line }); i++; continue; }
    if (c === '{') { f.depth++; emit(f, 'p', c, line); i++; continue; }
    if (c === '}') {
      if (f.depth > 0) { f.depth--; emit(f, 'p', c, line); i++; continue; }
      if (stack.length > 1) { stack.pop(); i++; continue; }   // the end of a ${...} or of JSX braces
      emit(f, 'p', c, line);
      i++;
      continue;
    }
    if (c === '/' && exprAt(f)) {   // a regex literal: to the closing slash outside a [...] class, on this line
      let j = i + 1;
      let cls = false;
      let closed = false;
      while (j < n && text[j] !== '\n') {
        const d = text[j];
        if (d === '\\') { j += 2; continue; }
        if (cls) { if (d === ']') cls = false; } else if (d === '[') cls = true; else if (d === '/') { closed = true; break; }
        j++;
      }
      if (closed) { j++; while (j < n && ID_PART.test(text[j])) j++; emit(f, 're', text.slice(i, j), line); i = j; continue; }
    }
    if (jsx && c === '<' && jsxAt(f) && /[A-Za-z_$>]/.test(text[i + 1] ?? '')) { stack.push({ k: 'jsx', depth: 0, state: 'tag', closing: false }); i++; continue; }
    if (ID_START.test(c)) { let j = i + 1; while (j < n && ID_PART.test(text[j])) j++; emit(f, 'id', text.slice(i, j), line); i = j; continue; }
    if (/\d/.test(c) || (c === '.' && /\d/.test(text[i + 1] ?? ''))) { NUM.lastIndex = i; const m = NUM.exec(text); const j = m && m[0] ? i + m[0].length : i + 1; emit(f, 'num', text.slice(i, j), line); i = j; continue; }
    emit(f, 'p', c, line);
    i++;
  }
  return toks;
}

// The imports in src, in order: [{ spec, line }] (see the header for what counts)
export function scanImports(src, { jsx = false } = {}) {
  const toks = lex(src, { jsx });
  const at = (k, t, v) => !!toks[k] && toks[k].t === t && (v === undefined || toks[k].v === v);
  const plain = (k) => (toks[k] && (toks[k].t === 'str' || (toks[k].t === 'tpl' && !toks[k].dynamic)) ? toks[k] : null);
  // the specifier of an import or export clause starting at j: names, commas, braces, *, as and type, then from '<spec>'
  const fromClause = (j) => {
    let braces = 0;
    for (; j < toks.length; j++) {
      const t = toks[j];
      if (t.t === 'id') {
        if (t.v === 'from' && braces === 0 && plain(j + 1)) return plain(j + 1);
        if (t.v === 'import' || t.v === 'export') return null;   // the next statement
        continue;
      }
      if (t.t === 'p' && (t.v === ',' || t.v === '*')) continue;
      if (t.t === 'p' && t.v === '{') { braces++; continue; }
      if (t.t === 'p' && t.v === '}') { if (!braces) return null; braces--; continue; }
      if (t.t === 'str' && braces > 0) continue;   // import { "a name" as b }
      return null;
    }
    return null;
  };
  const found = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== 'id' || (t.v !== 'import' && t.v !== 'export') || at(k - 1, 'p', '.')) continue;
    if (t.v === 'import') {
      if (at(k + 1, 'p', '(')) { const s = plain(k + 2); if (s && (at(k + 3, 'p', ')') || at(k + 3, 'p', ','))) found.push(s); continue; }
      if (at(k + 1, 'p', '.')) continue;   // import.meta
      if (at(k + 1, 'str')) { found.push(toks[k + 1]); continue; }   // a side-effect import
    }
    const s = fromClause(k + 1);
    if (s) found.push(s);
  }
  return found.map((s) => ({ spec: s.v, line: s.line }));
}

// ---------- resolving ----------
export const isRelative = (spec) => spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../');
// a file on disk inside root whose every name below root is what its folder lists, case and all
export function makeExists(root) {
  const lists = new Map();
  const names = (dir) => {
    if (!lists.has(dir)) { let s = null; try { s = new Set(fs.readdirSync(dir)); } catch {} lists.set(dir, s); }
    return lists.get(dir);
  };
  return (p) => {
    if (!inside(p, root)) return false;
    let dir = root;
    for (const seg of path.relative(root, p).split(path.sep)) {
      if (!names(dir)?.has(seg)) return false;
      dir = path.join(dir, seg);
    }
    try { return fs.statSync(p).isFile(); } catch { return false; }
  };
}
export function modeOf(file, root) {
  const rel = toSlash(path.relative(root, file));
  return TS_FILE.has(path.extname(file).toLowerCase()) || rel.startsWith(`${APP_SRC}/`) ? 'ts' : 'node';
}
// the file spec names from fromFile, or null
export function resolveSpec(fromFile, spec, { mode = 'node', exists }) {
  const base = path.resolve(path.dirname(fromFile), spec.replace(/[?#].*$/, ''));
  const cands = [base];
  if (mode === 'ts') {
    const ext = path.extname(base).toLowerCase();
    for (const e of TS_TWIN[ext] || []) cands.push(base.slice(0, -ext.length) + e);
    for (const e of EXTS) cands.push(base + e);
    for (const e of EXTS) cands.push(path.join(base, `index${e}`));
  }
  return cands.find((c) => exists(c)) || null;
}

// ---------- the tree ----------
function walk(dir, keep, out) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, keep, out); } else if (e.isFile() && keep(e.name)) out.push(p);
  }
  return out;
}
export function filesOf(root) {
  const ext = (name) => path.extname(name).toLowerCase();
  const files = [];
  for (const d of SCAN_DIRS) walk(path.join(root, ...d.split('/')), (name) => READ_EXTS.has(ext(name)), files);
  walk(path.join(root, ...APP_SRC.split('/')), (name) => APP_EXTS.has(ext(name)), files);
  return [...new Set(files)].sort();
}
// -> { files, imports, failures: [{ file, line, spec }] } over every file filesOf names
export function checkTree(root = REPO_ROOT) {
  const exists = makeExists(root);
  const files = filesOf(root);
  const failures = [];
  let imports = 0;
  for (const file of files) {
    let src;
    try { src = fs.readFileSync(file, 'utf8'); } catch (e) { failures.push({ file, line: 0, spec: `(not read: ${e.code || e.message})` }); continue; }
    const mode = modeOf(file, root);
    for (const { spec, line } of scanImports(src, { jsx: /\.[jt]sx$/i.test(file) })) {
      if (!isRelative(spec)) continue;
      imports++;
      if (!resolveSpec(file, spec, { mode, exists })) failures.push({ file, line, spec });
    }
  }
  return { files: files.length, imports, failures };
}
export const formatFailure = (f, root = REPO_ROOT) => `${toSlash(path.relative(root, f.file))}:${f.line} ${f.spec}`;

// ---------- the report ----------
// checkTree's result -> { ok, lines }. lines are what the command prints: one per gap, then the PASS or FAIL line with
// the counts. ok only when there is no gap at all.
export function report(r, { root = REPO_ROOT } = {}) {
  const ok = !r.failures.length;
  const lines = [
    ...r.failures.map((f) => `${formatFailure(f, root)}   gap: it does not resolve`),
    ok
      ? `PASS  ${r.imports} of ${r.imports} relative import(s) in ${r.files} file(s) resolve; gaps: 0`
      : `FAIL  ${r.imports} relative import(s) in ${r.files} file(s); gaps: ${r.failures.length}`,
  ];
  return { ok, lines };
}

// ---------- the self-test ----------
// Every planted line is built from these pieces at run time, so no line of this file reads as an import to a plain
// text search either.
const IMP = ['im', 'port'].join('');
const EXP = ['ex', 'port'].join('');
const FROM = ['fr', 'om'].join('');
export function selfTest({ log = console.log } = {}) {
  const tmp = path.resolve(os.tmpdir());
  const base = fs.mkdtempSync(path.join(tmp, 'hq-imports-resolve-'));
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };
  try {
    const put = (rel, text = '') => { const f = path.join(base, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    put('tools/lib/there.mjs', `${EXP} const thing = 1;\n`);
    const good = put('tools/lib/good.mjs', [
      `${IMP} { thing } ${FROM} './there.mjs';`,
      `// ${IMP} { a } ${FROM} './gone-one.mjs';`,
      `/* ${IMP} './gone-two.mjs'; */`,
      `const s = "${IMP} { b } ${FROM} './gone-three.mjs'";`,
      `const t = \`line\n${IMP} { c } ${FROM} './gone-four.mjs';\n\`;`,
      `const r = /${FROM}\\s+['"]\\.\\/gone-five\\.mjs['"]/;`,
      `const later = (x) => ${IMP}(\`./gone-\${x}.mjs\`);`,
      `${EXP} { thing };`,
      '',
    ].join('\n'));
    const bad = put('tools/lib/bad.mjs', [
      `${EXP} const other = 2;`,
      `${IMP} { missing } ${FROM} './not-there.mjs';`,
      '',
    ].join('\n'));
    // the dashboard app's forms: no extension, a folder's index file, a .js name for a .ts file, JSX text with quotes
    put('dashboard/app-src/src/App.tsx', `${EXP} const App = () => <p>it's "fine"</p>;\n`);
    put('dashboard/app-src/src/lib/index.ts', `${EXP} const one = 1;\n`);
    put('dashboard/app-src/src/util.ts', `${EXP} const two = 2;\n`);
    put('dashboard/app-src/src/pages/Page.tsx', `${EXP} default function Page() { return <div className='x'>a / b</div>; }\n`);
    const main = put('dashboard/app-src/src/main.tsx', [
      `${IMP} { App } ${FROM} './App';`,
      `${IMP} { one } ${FROM} './lib';`,
      `${IMP} { two } ${FROM} './util.js';`,
      `const view = <div title="don't" data-x={'}'}>don't ${IMP} './gone-six'</div>;`,
      `const Page = () => ${IMP}('./pages/Page');`,
      '',
    ].join('\n'));

    const r = checkTree(base);
    const lines = r.failures.map((f) => formatFailure(f, base));
    check('the missing import fails, at its file and line', JSON.stringify(lines) === JSON.stringify(['tools/lib/bad.mjs:2 ./not-there.mjs']), lines.join('; ') || 'no failure');
    const goodSeen = scanImports(fs.readFileSync(good, 'utf8'));
    check('the good import is read and resolves', JSON.stringify(goodSeen.map((x) => x.spec)) === JSON.stringify(['./there.mjs']) && !r.failures.some((f) => f.file === good), JSON.stringify(goodSeen));
    check('text that only looks like an import (comments, strings, template and regex literals, a dynamic template) is not read', goodSeen.length === 1);
    check('the bad file\'s own import is read', JSON.stringify(scanImports(fs.readFileSync(bad, 'utf8')).map((x) => x.spec)) === JSON.stringify(['./not-there.mjs']));
    const appSeen = scanImports(fs.readFileSync(main, 'utf8'), { jsx: true }).map((x) => x.spec);
    check('the app\'s forms are read past JSX text with quotes: no extension, an index, a .js twin, a dynamic import', JSON.stringify(appSeen) === JSON.stringify(['./App', './lib', './util.js', './pages/Page']), JSON.stringify(appSeen));
    check('the counts: 8 files, 6 relative imports', r.files === 8 && r.imports === 6, `${r.files} files, ${r.imports} imports`);
    const exists = makeExists(base);
    check('a name that differs only in case does not resolve', resolveSpec(main, './app', { mode: 'ts', exists }) === null && !!resolveSpec(main, './App', { mode: 'ts', exists }));
    check('a .mjs file names the file itself: no extension added', resolveSpec(good, './there', { mode: 'node', exists }) === null && !!resolveSpec(good, './there.mjs', { mode: 'node', exists }));
    check('a path out of the root does not resolve', resolveSpec(good, '../../../outside.mjs', { mode: 'node', exists }) === null);
    check('the node and ts modes by file', modeOf(good, base) === 'node' && modeOf(main, base) === 'ts');

    // the report on this tree: its one gap (bad.mjs line 2) fails it; once the file that import names is added, it passes
    const last = (x) => x.lines[x.lines.length - 1];
    const shown = (x) => x.lines.join(' | ');
    const gapRun = report(r, { root: base });
    check('the report fails on the gap, at its file and line', !gapRun.ok && gapRun.lines.length === 2 && gapRun.lines[0].startsWith('tools/lib/bad.mjs:2 ./not-there.mjs ') && /^FAIL\b/.test(last(gapRun)) && last(gapRun).includes('gaps: 1'), shown(gapRun));
    put('tools/lib/not-there.mjs', `${EXP} const missing = 3;\n`);
    const fixedRun = report(checkTree(base), { root: base });
    check('with that file added the report passes, gaps: 0', fixedRun.ok && fixedRun.lines.length === 1 && /^PASS\b/.test(last(fixedRun)) && last(fixedRun).includes('gaps: 0'), shown(fixedRun));
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  } finally {
    if (path.dirname(base) === tmp && path.basename(base).startsWith('hq-imports-resolve-')) {
      try { fs.rmSync(base, { recursive: true, force: true }); } catch (e) { log(`note  temp folder left at ${base}: ${e.message}`); }
    }
  }
  log(`self-test: ${fail ? 'FAIL' : 'PASS'} - ${pass} passed, ${fail} failed`);
  return fail === 0;
}

// ---------- the command ----------
function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  const root = args[0] ? path.resolve(args[0]) : REPO_ROOT;
  if (!fs.existsSync(root)) { console.log(`FAIL  no such folder: ${root}`); return 1; }
  const out = report(checkTree(root), { root });
  for (const line of out.lines) console.log(line);
  return out.ok ? 0 : 1;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
