#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Vendor words on screen (the dashboard copy rule): model names stay on screen (Opus 5.5, Fable 5.1, "Fable week",
// "Opus week"), the vendor words never do. Pure but for one local git ls-files: no port, no server, no browser, no
// scratch, nothing paid. It walks
// dashboard/app-src/src (*.ts, *.tsx) and dashboard/lib (*.js), skipping node_modules, drops // and /* */ comments with a
// small lexer (strings, templates and regex literals kept whole, so 'https://...' is not a comment), and fails on any
// string literal, template text or JSX text (the code left over once comments and literals are out) that holds the
// case-sensitive word Claude or Anthropic, unless the hit is in ALLOW below. Data keys and model ids (r.claude,
// 'claude-opus-5-5') are lower case and never match.
// Covers: the lexer on small fixtures; both trees clean (each walk reads every file of its kind that git tracks there,
// and at least a floor: 50 in app-src, where this build has about 75 files, and 20 in lib); the files the copy rule changed read the neutral copy (the Overview plan line, which the dashboard cut took
// out, so no plan text there names the vendor; the Health graphs) with their model labels unchanged;
// every ALLOW entry still matches (a stale one fails, so the list stays short).
//   node tests/ui/ui-vendor-names.mjs
// Exit code: the number of failures (0 when green).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 900)})` : ''}`); return ok; }

const VENDOR = /\b(?:Claude|Anthropic)\b/;
// The only vendor words allowed in the two trees: [file, the literal's exact text, why]. Keep it short.
const ALLOW = [];

// One pass over a JS or TS source: [{ kind: 'str' | 'tpl' | 'code', text, line }]. Comments are dropped. Quoted strings
// end at a newline (a JSX apostrophe such as "The user's" cannot swallow more than its line); a '/' starts a regex literal
// after an operator, an opening bracket, a keyword or the start of the file.
function lex(src) {
  const out = [];
  let i = 0, line = 1, buf = '', bufLine = 1, prev = '';
  const stack = [];   // brace depth of each open ${ ... } in a template
  const flush = () => { if (buf) out.push({ kind: 'code', text: buf, line: bufLine }); buf = ''; bufLine = line; };
  const word = () => { const m = /[A-Za-z_$][\w$]*$/.exec(buf); return m ? m[0] : ''; };
  const regexOk = () => !prev || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /^(?:return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new)$/.test(word());
  const template = () => {   // at the char after a backtick or a closing '}' of ${ }
    let text = '';
    const at = line;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { text += src.slice(i, i + 2); if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '`') { i++; out.push({ kind: 'tpl', text, line: at }); prev = '`'; return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; out.push({ kind: 'tpl', text, line: at }); stack.push(0); prev = '{'; bufLine = line; return; }
      if (c === '\n') line++;
      text += c; i++;
    }
    out.push({ kind: 'tpl', text, line: at });
  };
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? src.length : end + 2; line += (src.slice(i, stop).match(/\n/g) || []).length; buf += ' '; i = stop; continue; }
    if (c === '\'' || c === '"') {
      flush();
      let j = i + 1, text = '';
      while (j < src.length && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') { text += src.slice(j, j + 2); j += 2; continue; } text += src[j]; j++; }
      out.push({ kind: 'str', text, line });
      i = src[j] === c ? j + 1 : j; prev = c; continue;
    }
    if (c === '`') { flush(); i++; template(); continue; }
    if (c === '/' && regexOk()) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== '\n') { const r = src[j]; if (r === '\\') { j += 2; continue; } if (r === '[') cls = true; else if (r === ']') cls = false; else if (r === '/' && !cls) break; j++; }
      if (src[j] === '/') { buf += ' '; i = j + 1; while (/[a-z]/.test(src[i] || '')) i++; prev = '/'; continue; }
    }
    if (stack.length) {
      if (c === '{') stack[stack.length - 1]++;
      else if (c === '}') { if (stack[stack.length - 1] === 0) { stack.pop(); flush(); i++; template(); continue; } stack[stack.length - 1]--; }
    }
    if (c === '\n') { line++; if (!buf.trim()) bufLine = line; }
    buf += c; if (!/\s/.test(c)) prev = c; i++;
  }
  flush();
  return out;
}
// The vendor hits of one source: [{ kind, text, line }], the literal's text (or the code piece's matching line).
function hitsOf(src) {
  const hits = [];
  for (const tok of lex(src)) {
    if (!VENDOR.test(tok.text)) continue;
    if (tok.kind !== 'code') { hits.push(tok); continue; }
    tok.text.split('\n').forEach((l, k) => { if (VENDOR.test(l)) hits.push({ kind: 'code', text: l.trim(), line: tok.line + k }); });
  }
  return hits;
}

// ---------- the lexer on small fixtures ----------
const kinds = (src) => hitsOf(src).map((h) => `${h.kind}:${h.text}`);
check('lexer: a // or /* */ comment that names the vendor is not a hit', kinds("// the Claude app\nconst a = 1; /* Anthropic */\n/**\n * Claude\n */").length === 0, kinds("// the Claude app\nconst a = 1; /* Anthropic */"));
check('lexer: a quoted string with the vendor word is a hit', kinds("const p = 'Claude app';").join() === 'str:Claude app', kinds("const p = 'Claude app';"));
check('lexer: template text is a hit, its ${ } code is read as code', kinds('const t = `x ${a ? `Claude ${b}` : "y"} z`;').join() === 'tpl:Claude ', kinds('const t = `x ${a ? `Claude ${b}` : "y"} z`;'));
check('lexer: JSX text is a hit', kinds('const el = <p className="x">Ask Claude here</p>;').join() === 'code:>Ask Claude here</p>;', kinds('const el = <p className="x">Ask Claude here</p>;'));
// the four lines this item changed, as they read before it: each one is a hit
const BEFORE = ["  plan: 'Claude plan, example tier',", "series={[{ name: 'Claude', points: pts(list, (r) => n(r.claude)) }]}",
  "...([['claude', 'Claude sessions'], ['apps', 'Your apps']] as [string, string][])", "  { value: 'opus', label: 'Opus 5.5', group: 'Claude' },"];
check('lexer: the four pre-change lines are each a hit', BEFORE.every((l) => hitsOf(l).length === 1), BEFORE.map((l) => kinds(l).join()).join(' | '));
check('lexer: a // inside a string or a regex is not a comment', kinds("const u = 'https://x.y/Claude'; const r = /\\/\\/ Anthropic/;").join() === 'str:https://x.y/Claude', kinds("const u = 'https://x.y/Claude'; const r = /\\/\\/ Anthropic/;"));
check('lexer: data keys, model ids and longer words never match', kinds("r.claude; 'claude-opus-5-5'; const ClaudeIcon = 1; 'Claudes'; `anthropic`").length === 0, kinds("r.claude; 'claude-opus-5-5'; const ClaudeIcon = 1; 'Claudes'"));
check('lexer: a JSX apostrophe ends at its line and the next line still lexes', kinds("<p>the user's view</p>\nconst k = 'Anthropic';").join() === 'str:Anthropic', kinds("<p>the user's view</p>\nconst k = 'Anthropic';"));

// ---------- the two trees ----------
function walk(dir, exts, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, acc);
    else if (exts.some((x) => e.name.endsWith(x)) && !e.name.endsWith('.d.ts')) acc.push(p);
  }
  return acc;
}
const TREES = [['dashboard/app-src/src', ['.ts', '.tsx'], 50], ['dashboard/lib', ['.js'], 20]];
// the files of a tree's kind that git tracks (the walk must read every one); null when git cannot answer
function tracked(dir, exts) {
  const r = spawnSync('git', ['ls-files', '-z', '--', dir], { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return r.stdout.split('\0').filter((p) => p && exts.some((x) => p.endsWith(x)) && !p.endsWith('.d.ts') && !/(^|\/)node_modules\//.test(p));
}
const used = new Set();
for (const [dir, exts, min] of TREES) {
  const files = walk(path.join(ROOT, dir), exts);
  const git = tracked(dir, exts), seen = new Set(files.map(rel));
  const missed = git ? git.filter((p) => !seen.has(p)) : null;
  check(`${dir}: the walk reads the tree (${files.length} files, at least ${min}, and every one of the ${git ? git.length : '?'} git tracks there)`,
    files.length >= min && missed !== null && missed.length === 0, missed === null ? 'git ls-files did not answer' : `not read: ${missed.join(', ')}`);
  const bad = [];
  for (const f of files) {
    const r = rel(f);
    for (const h of hitsOf(fs.readFileSync(f, 'utf8'))) {
      const k = ALLOW.findIndex(([af, text]) => af === r && h.kind !== 'code' && h.text === text);
      if (k >= 0) used.add(k); else bad.push(`${r}:${h.line} ${h.kind} ${JSON.stringify(h.text)}`);
    }
  }
  check(`${dir}: no user-visible Claude or Anthropic outside the allowlist`, bad.length === 0, bad.join('; '));
}
ALLOW.forEach(([f, text, why], k) => check(`allowlist still matches: ${f} ${JSON.stringify(text)} (${why})`, used.has(k), 'stale entry: remove it'));

// ---------- the files the copy rule changed ----------
const src = (p) => read(`dashboard/app-src/src/${p}`);
const strs = (p) => lex(src(p)).filter((t) => t.kind !== 'code').map((t) => t.text);
const planTexts = strs('components/StatusCards.tsx').filter((t) => /\bplan\b/i.test(t));
check('Overview plan line: no plan text in StatusCards.tsx names the vendor (the dashboard cut took the line out)', planTexts.every((t) => !VENDOR.test(t)), planTexts.join(' | '));
check('Health Processes graph: the seat series reads Run slots, its data key stays r.claude', /\{ name: 'Run slots', points: pts\(list, \(r\) => n\(r\.claude\)\) \}/.test(src('pages/health/Resources.tsx')));
check('Health Memory bucket: Run slot sessions, its key stays claude', /\['claude', 'Run slot sessions'\]/.test(src('pages/health/Graphs.tsx')));
console.log(`\nui-vendor-names: ${pass} passed, ${fail} failed`);
process.exit(Math.min(fail, 255));
