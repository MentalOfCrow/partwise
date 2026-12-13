#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/probes/no-literal.mjs: no file this part added holds a whole probe. It builds every deny probe the
// builders in tests/probes/ make (each money and outward command line, the stop by name, each billing link, billing
// domain and billing word link, each made-up secret value, the live key, each secret file name, each shield command and
// code line) and reads every file in tests/probes/ plus the guard files this part added (NEW_GUARD_FILES). A file fails
// when it holds a probe whole, in any case; a secret file name counts only as a whole name (process.env is no env file).
// Output: file names and probe ids only, never a probe. Node built-ins only, read only. Exit code = failures (0 or 1).
//
//   node tests/probes/no-literal.mjs
import fs from 'node:fs';
import path from 'node:path';
import { loadGuardLists } from '../../tools/lib/guard-lists.mjs';
import { ROOT, isMain, tally } from './pieces.mjs';
import { denyProbes as commandDeny } from './commands.mjs';
import { denyProbes as pageDeny } from './pages.mjs';
import { denyProbes as secretDeny } from './secrets.mjs';

export const NEW_GUARD_FILES = Object.freeze(['guard-rule-matrix.mjs', 'guard-spend.mjs', 'guard-decide.mjs']);

export function allDenyProbes(lists = loadGuardLists({ overlay: false })) {
  return [...commandDeny(lists), ...pageDeny(lists), ...secretDeny()].filter((p) => typeof p.text === 'string' && p.text.trim().length >= 3);
}

export function filesToScan(root = ROOT) {
  const probes = path.join(root, 'tests', 'probes');
  const out = fs.readdirSync(probes, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(probes, d.name));
  for (const n of NEW_GUARD_FILES) { const f = path.join(root, 'tests', 'guard', n); if (fs.existsSync(f)) out.push(f); }
  return out.sort();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the ids of the probes text holds whole
export function heldIn(text, probes) {
  const low = String(text).toLowerCase();
  return probes.filter((p) => {
    const t = p.text.toLowerCase();
    if (!p.bounded) return low.includes(t);
    // a whole name: no letter, digit, _ or . before it (a spread such as ...env is no file name), none of those or - after
    return new RegExp(`(?<![a-z0-9_.])${escapeRe(t)}(?![a-z0-9_-])`).test(low);
  }).map((p) => p.id);
}

if (isMain(import.meta.url)) {
  const t = tally('probes/no-literal');
  const probes = allDenyProbes();
  const files = filesToScan();
  t.check(`the probe list is built (${probes.length} deny probes)`, probes.length > 100);
  t.check(`the files to read are found (${files.length})`, files.length >= 7 && NEW_GUARD_FILES.every((n) => files.some((f) => path.basename(f) === n)));
  const sample = probes.find((p) => !p.bounded);
  const name = probes.find((p) => p.bounded);
  t.check('control: a text that holds a probe whole is caught', heldIn(`x ${sample.text} y`, probes).includes(sample.id));
  t.check('control: a name inside a longer word is not a name', !heldIn(`x${name.text}x`, [name]).length && heldIn(`x ${name.text} y`, [name]).length === 1 && heldIn(`x/${name.text}`, [name]).length === 1);
  for (const f of files) {
    const hits = heldIn(fs.readFileSync(f, 'utf8'), probes);
    t.check(`${path.relative(ROOT, f).split(path.sep).join('/')} holds no whole probe`, hits.length === 0, hits.join(', '));
  }
  t.done();
}
