#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// no-old-name: the product is Partwise everywhere, and the old name never comes back into the tree.
//
//   node tests/hygiene/no-old-name.mjs [root]      walk the repo (or the folder given) and count every hit
//   node tests/hygiene/no-old-name.mjs --self-test plant one hit and one clean file in a temp folder, and pass only
//                                                 when the hit is caught and the clean file passes
//
// Prints one line per hit, "<file>:<line>", never the matched text, then one count line. The exit code is the number of
// hits, capped at 255 so a large count never wraps around to 0: 0 only when nothing hits. Node built-ins and the
// .gitignore reader of tests/hygiene/doc-claims.mjs: it reads files, writes only in its own temp folder during
// --self-test, and starts no process.
//
// The rule
//   old-name  The vendor word, then HQ: as two words (one whitespace character between them, a space or a tab) or as
//             one slug joined by a hyphen, an underscore or nothing, in any case, with HQ ending at a word end. A line that ends on the vendor word
//             and a next line that starts with HQ count too (a prose line wrap), on the first of the two lines.
//
// The walk
//   Every file under the root, never following a link. Skipped: .git (a folder, or the file a worktree has),
//   node_modules, build output (BUILD_DIRS) and every path the root .gitignore ignores (the state folder, your own
//   config, env files, worktrees, logs: files you make, not files the tree ships). Binary files (a NUL byte in their
//   first 8 KB) are skipped. On a clean checkout the walk is the files git tracks.
//
// The vendor word and every planted value of the self-test are built from pieces at run time, so this file holds no
// literal hit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIgnore, isIgnored } from './doc-claims.mjs';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');

const jn = (...p) => p.join('');
const VENDOR = jn('Cla', 'ude');
export const OLD_NAME = new RegExp(`${VENDOR}[\\s_-]?hq\\b`, 'i');
const ENDS_ON_VENDOR = new RegExp(`${VENDOR}\\s*$`, 'i');
const STARTS_ON_HQ = /^\s*hq\b/i;
export const SKIP_DIRS = Object.freeze(['.git', 'node_modules']);
export const BUILD_DIRS = Object.freeze(['dashboard/app', 'dist', 'build', 'out', 'coverage']);
export const MAX_EXIT = 255;
const SNIFF_BYTES = 8192;

// every file to scan under root, as paths relative to it with forward slashes, in name order
export function walk(root) {
  const rules = loadIgnore(root);
  const out = [];
  const visit = (rel) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink() || e.name === '.git') continue;   // .git is a file in a worktree, a folder in a checkout
      if (e.isDirectory()) {
        if (SKIP_DIRS.includes(e.name) || BUILD_DIRS.includes(r) || BUILD_DIRS.includes(e.name) || isIgnored(rules, r)) continue;
        visit(r);
      } else if (e.isFile() && !isIgnored(rules, r)) out.push(r);
    }
  };
  visit('');
  return out;
}

const isBinary = (buf) => buf.subarray(0, SNIFF_BYTES).includes(0);

// the 1-based line numbers of one text's hits
export function hitLines(text) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  lines.forEach((l, i) => {
    if (OLD_NAME.test(l) || (ENDS_ON_VENDOR.test(l) && i + 1 < lines.length && STARTS_ON_HQ.test(lines[i + 1]))) out.push(i + 1);
  });
  return out;
}

// { files, hits: ['<file>:<line>'] } for one root
export function scan(root = REPO_ROOT) {
  const files = walk(root);
  const hits = [];
  for (const rel of files) {
    let buf;
    try { buf = fs.readFileSync(path.join(root, rel)); } catch { continue; }
    if (isBinary(buf)) continue;
    for (const n of hitLines(buf.toString('utf8'))) hits.push(`${rel}:${n}`);
  }
  return { files: files.length, hits };
}

// ---------- the self-test ----------
export function selfTest({ log = console.log } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-no-old-name-'));
  let pass = 0, fail = 0;
  const check = (name, ok, detail = '') => { ok ? pass++ : fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); };
  try {
    const hq = jn('H', 'Q');
    fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(base, 'docs', 'planted.md'), ['# Notes', '', `This line names the old product: ${VENDOR} ${hq} runs it.`, ''].join('\n'));
    fs.writeFileSync(path.join(base, 'docs', 'clean.md'), ['# Notes', '', 'Partwise runs it, and its server is tools/hq.mjs.', `${VENDOR} Code is the CLI it runs.`, ''].join('\n'));
    const r = scan(base);
    check('the planted hit is caught, by file and line', r.hits.includes('docs/planted.md:3'), JSON.stringify(r.hits));
    check('the clean file passes (Partwise, tools/hq.mjs and the CLI name are no hit)', !r.hits.some((h) => h.startsWith('docs/clean.md:')), JSON.stringify(r.hits));
    check('exactly one hit in the planted folder', r.hits.length === 1 && r.files === 2, `${r.files} files, ${JSON.stringify(r.hits)}`);
    const forms = [`${VENDOR}-${hq}`, `${VENDOR}_${hq.toLowerCase()}`, `${VENDOR.toUpperCase()}${hq}`, `${VENDOR.toLowerCase()}\t${hq.toLowerCase()}`];
    check('each slug form is a hit: hyphen, underscore, joined, a tab between, any case', forms.every((f) => hitLines(`a ${f} b`).length === 1), JSON.stringify(forms.map((f) => hitLines(`a ${f} b`).length)));
    check('a prose line wrap between the two words is a hit on the first line', JSON.stringify(hitLines(`one ${VENDOR}\n${hq} two`)) === '[1]');
    check('a longer word after HQ is no hit', hitLines(`${VENDOR} ${hq}x`).length === 0);
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  } finally {
    try { fs.rmSync(base, { recursive: true, force: true }); } catch {}
  }
  log(`self-test: ${pass} passed, ${fail} failed`);
  return fail === 0;
}

function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  const root = args[0] ? path.resolve(args[0]) : REPO_ROOT;
  const r = scan(root);
  for (const h of r.hits) console.log(h);
  console.log(`no-old-name: ${r.hits.length ? 'FAIL' : 'PASS'} - ${r.hits.length} hit(s) in ${r.files} file(s)`);
  return Math.min(r.hits.length, MAX_EXIT);
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
