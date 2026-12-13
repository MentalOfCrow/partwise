#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/suite-map.mjs: the suite map (tools/lib/flow/suite-map.mjs): TABLE, suitesFor, repoPath and codeRootOf,
// the four names own-files.mjs imports.
//
// The older suite's checks of these functions, kept on this repo's own table: backslashes, ./ and an absolute path
// inside the repo map the same (B1); two files give the union, each suite once, in full-list order (B2); an unknown
// file gives the full list (B3), and beside a mapped file the full list plus that file's own suites (B4); a path
// outside the repo is unknown (B5); core files give the full list (B6); top-level notes give none (B7); a changed suite
// covers itself and a shared test helper gives the full list (B8); no files give none (B9); every suite the table names
// is a file, named tests/<folder>/<name>.mjs once (A2, A3); every table key exists (A4); a part outside this repo gets
// no root (C2). Not carried: the checks of functions this module does not have (the prompt lines, trial lists, rigor,
// report counts, the CLI) and of the older table's own rows.
// Reads this repo's tests folder; git runs only in scratch repos. Made-up values only. Nothing in the repo is written.
//
// Run: node tests/flow/suite-map.mjs [--keep]
// Prints PASS or FAIL per check, then "suite-map: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('flow-suite-map', { keep: () => KEEP });
const SM = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'flow', 'suite-map.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const t = (...n) => n.map((x) => `tests/${x}.mjs`);
const opts = { root: ROOT, cwd: ROOT };
// the full list as npm test finds it: every .mjs in every folder under tests/ but lib/ and fixtures/
const FULL = (() => {
  const out = [];
  for (const d of fs.readdirSync(path.join(ROOT, 'tests'), { withFileTypes: true }).filter((x) => x.isDirectory() && !['lib', 'fixtures'].includes(x.name)).map((x) => x.name).sort()) {
    for (const f of fs.readdirSync(path.join(ROOT, 'tests', d)).filter((x) => x.endsWith('.mjs')).sort()) out.push(`tests/${d}/${f}`);
  }
  return out;
})();
const full = (files) => SM.suitesFor(files, opts);

await section('A: the table', async () => {
  check('A0 the module exports TABLE, suitesFor, repoPath and codeRootOf only', json(Object.keys(SM).sort()) === json(['TABLE', 'codeRootOf', 'repoPath', 'suitesFor']), json(Object.keys(SM)));
  check('A1 TABLE is frozen [key, suites] rows', Object.isFrozen(SM.TABLE) && SM.TABLE.every((r) => Array.isArray(r) && r.length === 2 && typeof r[0] === 'string'));
  const named = [...new Set(SM.TABLE.flatMap(([, s]) => (Array.isArray(s) ? s : [])))];
  const missing = named.filter((s) => !fs.existsSync(path.join(ROOT, s)));
  check('A2 every suite the table names is a file in tests/', missing.length === 0, missing.join(', '));
  const badShape = named.filter((s) => !/^tests\/[\w.-]+\/[\w.-]+\.mjs$/.test(s) || /\.mjs\.mjs$|^tests\/tests\//.test(s) || s.startsWith('tests/lib/') || s.startsWith('tests/fixtures/'));
  check('A3 every suite is tests/<folder>/<name>.mjs once, never a helper or fixture folder', badShape.length === 0, badShape.join(', '));
  const noPath = SM.TABLE.map(([k]) => k).filter((k) => !fs.existsSync(path.join(ROOT, k)));
  check('A4 every key exists in the repo', noPath.length === 0, noPath.join(', '));
  const guardRow = SM.TABLE.filter(([k]) => k === 'tools/lib/guard.mjs');
  const guardFiles = fs.readdirSync(path.join(ROOT, 'tests', 'guard')).filter((f) => f.endsWith('.mjs')).map((f) => `tests/guard/${f}`);
  check('A5 one tools/lib/guard.mjs row, a list holding every tests/guard suite (own-files reads it as the SECURITY suites)', guardRow.length === 1 && Array.isArray(guardRow[0][1]) && guardFiles.every((f) => guardRow[0][1].includes(f)), json(guardRow));
  check('A6 the guard row also runs the guard-end suite (it reads the hook\'s denial text)', guardRow[0]?.[1]?.includes('tests/flow/guard-end.mjs'));
  const flowMods = fs.readdirSync(path.join(ROOT, 'tools', 'lib', 'flow')).filter((f) => f.endsWith('.mjs'));
  const unmapped = flowMods.filter((f) => !SM.TABLE.some(([k, s]) => k === `tools/lib/flow/${f}` && Array.isArray(s) && s.includes(`tests/flow/${f}`)));
  check('A7 every tools/lib/flow module maps to its own tests/flow suite', unmapped.length === 0, unmapped.join(', '));
});

await section('B: suitesFor and repoPath', async () => {
  const own = full(['tools/lib/flow/projects.mjs']);
  check('B0 a mapped module: its own suite only', json(own) === json(t('flow/projects')), json(own));
  const abs = path.join(ROOT, 'tools', 'lib', 'flow', 'projects.mjs');
  check('B1 backslashes, ./ and an absolute path inside the repo map the same', json(full(['tools\\lib\\flow\\projects.mjs'])) === json(own) && json(full(['./tools/lib/flow/projects.mjs'])) === json(own) && json(full([abs])) === json(own) && SM.repoPath(abs, opts) === 'tools/lib/flow/projects.mjs');
  const two = full(['tools/lib/flow/steward-drop.mjs', 'tools/lib/flow/projects.mjs', 'tools/lib/flow/projects.mjs']);
  const wantTwo = t('flow/projects', 'flow/steward-drop').sort((a, b) => FULL.indexOf(a) - FULL.indexOf(b));
  check('B2 two files: the union, each suite once, in the full list\'s order', json(two) === json(wantTwo), json(two));
  check('B3 an unknown file gives the full list', json(full(['tools/lib/nothing-here.mjs'])) === json(FULL), json(full(['tools/lib/nothing-here.mjs']).length));
  const mixed = full(['tools/lib/nothing-here.mjs', 'tools/lib/flow/projects.mjs']);
  check('B4 an unknown file beside a mapped one: the full list, and the mapped file keeps its suites', FULL.every((s) => mixed.includes(s)) && mixed.includes('tests/flow/projects.mjs') && new Set(mixed).size === mixed.length, json(mixed.length));
  const outside = path.join(SCRATCH, 'elsewhere', 'x.mjs');
  check('B5 a path outside the repo is unknown: the full list', json(full([outside])) === json(FULL) && json(full(['../other/x.mjs'])) === json(FULL) && SM.repoPath(outside, opts) === outside.replace(/\\/g, '/').replace(/^\/+/, ''));
  check('B6 core files give the full list (hq.mjs, config.mjs, routing.mjs, dispatch.mjs, a test helper)', ['tools/hq.mjs', 'tools/lib/config.mjs', 'tools/lib/routing.mjs', 'tools/lib/dispatch.mjs', 'tests/lib/scratch.mjs'].every((f) => json(full([f])) === json(FULL)));
  check('B7 top-level notes give no suite; a docs page gives the doc check', full(['README.md', 'notes.txt']).length === 0 && json(full(['docs/CRITIC.md'])) === json(t('hygiene/doc-claims')));
  check('B8 a changed suite covers itself (a flow or a guard suite)', full(['tests/flow/projects.mjs']).includes('tests/flow/projects.mjs') && full(['tests/guard/guard-lists.mjs']).includes('tests/guard/guard-lists.mjs') && full(['tests/guard/guard-lists.mjs']).length === 1);
  check('B9 no files, or not a list: no suites', SM.suitesFor([]).length === 0 && SM.suitesFor().length === 0 && SM.suitesFor('tools/hq.mjs').length === 0);
  check('B10 a folder row covers what is under it (a dashboard file: the ui suites)', full(['dashboard/lib/routes.js']).every((s) => s.startsWith('tests/ui/')) && full(['dashboard/lib/routes.js']).length >= 1);
  check('B11 any case maps the same', json(full(['TOOLS/LIB/FLOW/Projects.mjs'])) === json(own));
  check('B12 repoPath: blank, quotes, ./ and leading slashes', SM.repoPath('') === '' && SM.repoPath(null) === '' && SM.repoPath('"./tools/x.mjs"') === 'tools/x.mjs' && SM.repoPath('./././a/b.md') === 'a/b.md');
  check('B13 the guard module runs every guard suite and the guard-end suite, nothing else', json([...full(['tools/lib/guard.mjs'])].sort()) === json([...fs.readdirSync(path.join(ROOT, 'tests', 'guard')).filter((f) => f.endsWith('.mjs')).map((f) => `tests/guard/${f}`), 'tests/flow/guard-end.mjs'].sort()));
});

await section('C: codeRootOf', async () => {
  const git = (cwd, ...a) => spawnSync('git', ['-c', 'init.defaultBranch=main', '-C', cwd, ...a], { encoding: 'utf8', windowsHide: true });
  const mk = (dir, files) => { fs.mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q'); for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), '// made up\n'); } return dir; };
  const code = mk(path.join(SCRATCH, 'code-copy'), ['tools/hq.mjs', 'tools/lib/dispatch.mjs', 'tests/flow/x.mjs']);
  const other = mk(path.join(SCRATCH, 'other-app'), ['src/app.mjs']);
  check('C1 a part whose folder is in this kind of checkout: that checkout', SM.codeRootOf({ cwd: path.join(code, 'tools') }, { n: 1 }) === code && SM.codeRootOf({}, { cwd: code }) === code);
  check('C2 a part in another repo, or in no repo: null', SM.codeRootOf({ cwd: other }, { n: 1 }) === null && SM.codeRootOf({ cwd: path.join(SCRATCH, 'no-repo-here') }, { n: 1 }) === null);
  check('C3 a part in another folder whose worktree is such a checkout: the worktree', SM.codeRootOf({ cwd: other }, { n: 1, worktree: code }) === code);
  check('C4 no part, or a part with nothing set: null', SM.codeRootOf({ cwd: code }, null) === null && SM.codeRootOf(null, {}) === null);
  const half = mk(path.join(SCRATCH, 'half-copy'), ['tools/hq.mjs', 'tests/x.mjs']);
  check('C5 a checkout without the dispatcher is not one', SM.codeRootOf({ cwd: half }, { n: 1 }) === null);
  check('C6 this repo is one', SM.codeRootOf({ cwd: ROOT }, { n: 1 }) !== null);
});

console.log(`\nsuite-map: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
