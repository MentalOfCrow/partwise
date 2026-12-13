#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/e2e/project-id.mjs: `partwise task --project <id>` runs in the folder of the configured project with that id.
// The end-to-end check found it: with a project { id: 'e2e-target', path: 'pw-e2e-<n>' }, the dispatcher read the id as
// a folder name under the projects root and answered 400 "project folder not found: e2e-target".
//   A. tools/lib/config.mjs projectDirOf(id, list): the dir of the entry with that id, ids matched without case; null
//      for an unknown id, an empty or missing one, and a list with no entries.
//   B. tools/lib/dispatch.mjs resolveProject (its test hook) in a scratch state folder, whose projects are the defaults
//      under <state>\projects: a configured id resolves to that project's own folder (its dir, as configured, whatever
//      case the id came in); a folder name that is no id still resolves under the projects root, as before; a name
//      that is neither still gets 400 "project folder not found".
//
// The test drops the Claude Code and HQ variables from its env and points HQ_ENV at its own scratch state folder, so
// config.mjs never reads the user's config and nothing outside the scratch folder is written.
//   node tests/e2e/project-id.mjs [--keep]
// Prints PASS or FAIL per check, then "project-id: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('project-id', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
env.HQ_ENV = STATE;
env.HQ_REAL_ENV = ROOT;
env.HQ_DISPATCH = '0';

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CONFIG = await mod('tools/lib/config.mjs');
const DISPATCH = await mod('tools/lib/dispatch.mjs');

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
const tryResolve = (p) => { try { return { dir: DISPATCH._internals.resolveProject(p) }; } catch (e) { return { status: e.status, error: e.message }; } };

try {
  // ---------- A. projectDirOf ----------
  const list = [
    { id: 'e2e-target', name: 'E2E target', path: 'pw-e2e-1234', dir: 'X:\\projects\\pw-e2e-1234' },
    { id: 'other', name: 'Other', path: 'other-folder', dir: 'X:\\projects\\other-folder' },
  ];
  check('A1 an id gives its project\'s folder, not a folder named like the id', CONFIG.projectDirOf('e2e-target', list) === 'X:\\projects\\pw-e2e-1234', CONFIG.projectDirOf('e2e-target', list));
  check('A2 ids match without case', CONFIG.projectDirOf('E2E-Target', list) === 'X:\\projects\\pw-e2e-1234' && CONFIG.projectDirOf('OTHER', list) === 'X:\\projects\\other-folder');
  check('A3 an unknown id, or a folder name that is no id, gives null', CONFIG.projectDirOf('pw-e2e-1234', list) === null && CONFIG.projectDirOf('nope', list) === null);
  check('A4 an empty, blank or missing id gives null', [undefined, null, '', '   ', 42].every((v) => CONFIG.projectDirOf(v, list) === null));
  check('A5 an empty list gives null', CONFIG.projectDirOf('e2e-target', []) === null && CONFIG.projectDirOf('e2e-target', null) === null);

  // ---------- B. resolveProject ----------
  const a = CONFIG.PROJECTS.find((p) => p.id === 'project-a');
  check('B0 a scratch state folder runs on the default projects, under <state>\\projects', !!a && path.resolve(a.dir).toLowerCase() === path.join(STATE, 'projects', 'project-a').toLowerCase(), json(CONFIG.PROJECTS.map((p) => p.dir)));
  fs.mkdirSync(a.dir, { recursive: true });
  const byId = tryResolve('project-a');
  check('B1 a configured id resolves to that project\'s folder', byId.dir === path.resolve(a.dir), json(byId));
  const upper = tryResolve('PROJECT-A');
  check('B2 the id in another case resolves to the folder as configured', upper.dir === path.resolve(a.dir), json(upper));
  const plain = path.join(CONFIG.PROJECTS_ROOT, 'plain-folder');
  fs.mkdirSync(plain, { recursive: true });
  const byFolder = tryResolve('plain-folder');
  check('B3 a folder name that is no id still resolves under the projects root', byFolder.dir === path.resolve(plain), json(byFolder));
  const none = tryResolve('no-such-project');
  check('B4 a name that is neither still gets 400 project folder not found', none.status === 400 && /project folder not found/.test(none.error || ''), json(none));
} catch (e) {
  check('no exception', false, e?.stack || e);
}

console.log(`project-id: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
