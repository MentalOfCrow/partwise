#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Probe pieces for the guard tests. Every probe a guard test sends is joined at run time from the pieces
// the rules themselves hold (config/guard-lists.json through tools/lib/guard-lists.mjs, the tables of tools/lib/guard.mjs
// and tools/lib/guard-secrets.mjs) and the made-up words below, so no file holds a whole probe. tests/probes/no-literal.mjs
// checks that for every file this part added.
//
//   j(...parts)            the parts joined with nothing between them
//   line(...words)         words joined by one space; a word given as a list is joined from its pieces first
//   STEM                   the made-up word that stands in for a star in a rule word
//   OTHER                  a made-up word no rule names (near misses, plain pages, plain names)
//   fill(n, seed)          n made-up letters and digits, the same for the same seed
//   upper(n, seed)         n made-up upper-case letters and digits
//   ROOT                   this checkout's root
//   isMain(url)            true when the module at url is the script node was started with
//   tally(label)           { check(name, ok, why), done() }: one PASS or FAIL line per check, then "<label>: n passed,
//                          m failed", and the exit code (failures, at most 1)
//   scrubEnv(env)          a copy of env without the run-context variables (HQ*, CLAUDECODE, CLAUDE_CODE_*,
//                          CLAUDE_CONFIG_DIR), for a child a test spawns
//
// Node built-ins only, no network, nothing written. Run directly (node tests/probes/pieces.mjs) it checks itself.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const j = (...parts) => parts.join('');
export const line = (...words) => words.map((w) => (Array.isArray(w) ? w.join('') : w)).join(' ');
export const STEM = j('zq', 'stem');
export const OTHER = j('zq', 'other');

const LOWER = j('abcdefghijk', 'mnopqrstuvwxyz');
const UPPER = j('ABCDEFGHJK', 'LMNPQRSTUVWXYZ');
const DIGITS = j('2345', '6789');
const MIXED = j(UPPER, LOWER, DIGITS);
const UPDIG = j(UPPER, DIGITS);
const pick = (set, n, seed) => { let s = ''; for (let i = 0; i < n; i++) s += set[(i * 7 + seed * 13 + 3) % set.length]; return s; };
export const fill = (n, seed = 1) => pick(MIXED, n, seed);
export const upper = (n, seed = 1) => pick(UPDIG, n, seed);

export function isMain(url) {
  const a = process.argv[1];
  if (typeof a !== 'string' || !a) return false;
  try { return path.resolve(a).toLowerCase() === fileURLToPath(url).toLowerCase(); } catch { return false; }
}

export function tally(label) {
  let pass = 0, fail = 0;
  return {
    check(name, ok, why = '') {
      if (ok) pass++; else fail++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && why ? `  (${String(why).slice(0, 300)})` : ''}`);
      return !!ok;
    },
    get failed() { return fail; },
    done() {
      console.log(`\n${label}: ${pass} passed, ${fail} failed`);
      process.exitCode = fail ? 1 : 0;
      return fail;
    },
  };
}

const OWN_VARS = /^(HQ|HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i;
export const scrubEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !OWN_VARS.test(k)));

if (isMain(import.meta.url)) {
  const t = tally('probes/pieces');
  t.check('j joins pieces with nothing between them', j('ab', 'c', '', 'd') === 'abcd');
  t.check('line joins words by one space and joins a listed word first', line('a', ['b', 'c'], 'd') === 'a bc d');
  t.check('STEM and OTHER are lower-case made-up words', /^[a-z]+$/.test(STEM) && /^[a-z]+$/.test(OTHER) && STEM !== OTHER);
  t.check('fill gives n letters and digits, the same for the same seed', fill(40, 3) === fill(40, 3) && /^[A-Za-z0-9]{40}$/.test(fill(40, 3)) && fill(40, 3) !== fill(40, 4));
  t.check('upper gives n upper-case letters and digits', /^[A-Z0-9]{16}$/.test(upper(16)));
  t.check('fill mixes upper case, lower case and digits', /[A-Z]/.test(fill(30)) && /[a-z]/.test(fill(30)) && /[0-9]/.test(fill(30)));
  t.check('scrubEnv drops the run-context variables and keeps the rest', (() => {
    const e = scrubEnv({ HQ: 'x', HQ_ENV: 'x', hq_seat: 'x', CLAUDECODE: '1', CLAUDE_CODE_X: '1', CLAUDE_CONFIG_DIR: 'x', PATH: 'p', HQX: 'k' });
    return Object.keys(e).sort().join() === 'HQX,PATH';
  })());
  t.check('ROOT holds the tests folder', path.basename(path.join(ROOT, 'tests')) === 'tests');
  t.check('isMain is true for this file run directly', isMain(import.meta.url));
  t.done();
}
