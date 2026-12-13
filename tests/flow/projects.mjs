#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/projects.mjs: the project registry lookup (tools/lib/flow/projects.mjs resolveProject), the one call
// repo-scope.mjs makes to turn a registered project id into its root.
//
// It points HQ_ENV at its own scratch state folder before it loads the module, so config.mjs reads PROJECTS_ROOT as
// <state>/projects and the registry as <state>/context/projects.json. Made-up values only (project ids alpha-app,
// beta-site, folders under the scratch folder). Nothing in the repo is written.
//
// Run: node tests/flow/projects.mjs [--keep]
// Prints PASS or FAIL per check, then "projects: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('flow-projects', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
fs.mkdirSync(ENV, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const CFG = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'config.mjs')).href);
const P = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'flow', 'projects.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const REG = path.join(ENV, 'context', 'projects.json');
const writeReg = (v) => { fs.mkdirSync(path.dirname(REG), { recursive: true }); fs.writeFileSync(REG, typeof v === 'string' ? v : json(v)); };
const listAll = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(p); if (e.isDirectory()) walk(p); } }; walk(dir); return out.sort(); };

const ABS = path.join(SCRATCH, 'elsewhere', 'beta-site');
const LOOSE = path.join(SCRATCH, 'loose-folder');
fs.mkdirSync(path.join(CFG.PROJECTS_ROOT, 'alpha', 'app'), { recursive: true });
fs.mkdirSync(ABS, { recursive: true });
fs.mkdirSync(LOOSE, { recursive: true });

await section('A: ids, roots and folders', async () => {
  check('A0 the scratch state folder is in use (PROJECTS_ROOT under it)', CFG.IS_SCRATCH && path.resolve(CFG.PROJECTS_ROOT) === path.join(ENV, 'projects'), CFG.PROJECTS_ROOT);
  writeReg({ projects: [{ id: 'alpha-app', name: 'Alpha app', root: 'alpha/app' }, { id: 'beta-site', root: ABS }, 'not an entry', null, ['x']] });
  const a = P.resolveProject('alpha-app', ENV);
  check('A1 a registry id: its entry, the relative root read against PROJECTS_ROOT', a?.project?.id === 'alpha-app' && a.root === path.resolve(CFG.PROJECTS_ROOT, 'alpha', 'app'), json(a));
  check('A2 the id in another case finds the same entry', P.resolveProject('ALPHA-App', ENV)?.project?.id === 'alpha-app');
  check('A3 the entry keeps its root as written (repo-scope compares project.root with its relative root)', a?.project?.root === 'alpha/app', json(a?.project));
  const b = P.resolveProject('beta-site', ENV);
  check('A4 an absolute root stays as it is', b?.root === path.resolve(ABS) && b.project.id === 'beta-site', json(b));
  const byRoot = P.resolveProject(path.join(CFG.PROJECTS_ROOT, 'ALPHA', 'App'), ENV);
  check('A5 a folder that is a registered root (any case): that entry', byRoot?.project?.id === 'alpha-app' && byRoot.root === path.resolve(CFG.PROJECTS_ROOT, 'alpha', 'app'), json(byRoot));
  const loose = P.resolveProject(LOOSE, ENV);
  check('A6 a folder the registry does not know: no entry, its own root', loose && loose.project === null && loose.root === path.resolve(LOOSE), json(loose));
  check('A7 an unknown id that is no folder: null', P.resolveProject('gamma-tool', ENV) === null);
  check('A8 empty, blank or non-string input: null', [undefined, null, '', '   ', 42, {}].every((v) => P.resolveProject(v, ENV) === null));
  check('A9 the default env is config.mjs ENV', P.resolveProject('alpha-app')?.project?.id === 'alpha-app');
});

await section('B: a missing or broken registry', async () => {
  fs.rmSync(REG, { force: true });
  check('B1 no registry: an id is unknown (null)', P.resolveProject('alpha-app', ENV) === null);
  check('B2 no registry: an existing folder still answers with no entry', P.resolveProject(LOOSE, ENV)?.project === null);
  writeReg('{ not json');
  check('B3 broken JSON: no entries, no throw', P.resolveProject('alpha-app', ENV) === null && P.resolveProject(LOOSE, ENV)?.root === path.resolve(LOOSE));
  writeReg({ projects: 'nope' });
  check('B4 projects that is not a list: no entries', P.resolveProject('alpha-app', ENV) === null);
  writeReg({ projects: [{ id: 'alpha-app', name: 'Alpha app', root: 'alpha/app' }] });
  const before = listAll(SCRATCH);
  P.resolveProject('alpha-app', ENV); P.resolveProject(LOOSE, ENV); P.resolveProject('gamma-tool', ENV);
  check('B5 a lookup writes nothing', json(listAll(SCRATCH)) === json(before));
});

console.log(`\nprojects: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
