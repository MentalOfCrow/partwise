#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/sign-in-folder.mjs: the one sign-in's folder and the dispatcher's project check against it.
//   1. signInDir (tools/lib/config.mjs): CLAUDE_CONFIG_DIR when set, else <home>\.claude; a scratch state folder always
//      its own <state>\home\.claude, whatever CLAUDE_CONFIG_DIR says (each case in a child process, so the module reads
//      its own env)
//   2. inSignInDir: the folder itself and every folder inside it, in any case and with either slash; never a sibling
//      that only shares the name's start, a parent, or an empty value
//   3. resolveProject (tools/lib/dispatch.mjs) refuses a project inside the sign-in folder with 400 "project may not be
//      the sign-in folder", checked before the folder is looked at, and reads no HQ variable for the real folder
//   4. the secrets guard refuses a shell write to settings.json in the one sign-in's config folder (CLAUDE_CONFIG_DIR),
//      and no module the cut touched reads or names the bare command variable
// Node built-ins and the modules under test only; nothing is written outside the scratch folder.
//
//   node tests/core/sign-in-folder.mjs [--keep]
//
// Each check prints "PASS  <name>" or "FAIL  <name>  (<detail>)"; the last line is "sign-in-folder: N passed, M failed".
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = scratchDir('sign-in-folder');
const STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(STATE, { recursive: true });

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }

// signInDir as a fresh process sees it: env is the child's whole HQ and CLI part of the env
const CONFIG_URL = pathToFileURL(path.join(ROOT, 'tools', 'lib', 'config.mjs')).href;
function signInOf(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(HQ|HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i.test(k)) delete env[k];
  Object.assign(env, extra);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const C = await import(${json(CONFIG_URL)}); console.log(JSON.stringify({ dir: C.signInDir(), home: C.HOME, scratch: C.IS_SCRATCH }));`], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  try { return JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop()); } catch { return { error: `${r.stdout}${r.stderr}`.slice(0, 400) }; }
}
const SET = path.join(SCRATCH, 'made-up-sign-in');

console.log('# 1. signInDir');
{
  const live = signInOf({ HQ_ENV: STATE, HQ_REAL_ENV: STATE, CLAUDE_CONFIG_DIR: SET });
  check('1a not scratch, CLAUDE_CONFIG_DIR set: that folder', live.scratch === false && live.dir === path.resolve(SET), json(live));
  const plain = signInOf({ HQ_ENV: STATE, HQ_REAL_ENV: STATE });
  check('1b not scratch, no CLAUDE_CONFIG_DIR: <home>\\.claude', plain.scratch === false && plain.dir === path.join(plain.home, '.claude'), json(plain));
  const blank = signInOf({ HQ_ENV: STATE, HQ_REAL_ENV: STATE, CLAUDE_CONFIG_DIR: '   ' });
  check('1c a blank CLAUDE_CONFIG_DIR counts as unset', blank.dir === path.join(blank.home, '.claude'), json(blank));
  const scratch = signInOf({ HQ_ENV: STATE, HQ_REAL_ENV: ROOT, CLAUDE_CONFIG_DIR: SET });
  check('1d a scratch state folder: its own <state>\\home\\.claude, never the CLAUDE_CONFIG_DIR it was given', scratch.scratch === true && scratch.dir === path.join(STATE, 'home', '.claude'), json(scratch));
}

process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = ROOT;
process.env.HQ_DISPATCH = '0';
const C = await import(CONFIG_URL);

console.log('# 2. inSignInDir');
{
  const D = 'C:\\made-up\\cfg\\.claude';
  const yes = [D, D + '\\', D + '\\projects', D.toUpperCase() + '\\X', D.replace(/\\/g, '/') + '/projects/a', 'c:/made-up/cfg/.claude'];
  const no = ['C:\\made-up\\cfg\\.claude-x', 'C:\\made-up\\cfg', 'C:\\made-up\\cfg\\other', '', '   ', null, undefined, 42];
  check('2a the folder and every folder inside it count, in any case and with either slash', yes.every((p) => C.inSignInDir(p, D)), json(yes.filter((p) => !C.inSignInDir(p, D))));
  check('2b a sibling sharing the start of the name, a parent, another folder and an empty value do not', no.every((p) => !C.inSignInDir(p, D)), json(no.filter((p) => C.inSignInDir(p, D))));
  check('2c no folder to compare with: false', !C.inSignInDir(D, '') && !C.inSignInDir(D, null));
  check('2d by default it compares with signInDir', C.inSignInDir(path.join(C.signInDir(), 'x')) && !C.inSignInDir(path.join(STATE, 'projects')));
}

console.log('# 3. resolveProject');
{
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  const a = src.indexOf('function resolveProject('), b = src.indexOf('\n}', a);
  const body = a < 0 || b < 0 ? '' : src.slice(a, b);
  const at = body.indexOf("if (inSignInDir(p)) throw new HttpError(400, 'project may not be the sign-in folder');");
  check('3a resolveProject refuses a project inside the sign-in folder with 400, before it looks at the folder', at > 0 && at < body.indexOf('fs.statSync(p)'), body.slice(0, 300));
  check('3b dispatch.mjs reads no bare HQ variable for the real folder', !/process\.env\.HQ\b(?!_)/.test(src));
  const D = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs')).href);
  const r = (() => { try { return { dir: D._internals.resolveProject('project-a') }; } catch (e) { return { status: e.status, error: e.message }; } })();
  check('3c a project inside the projects root and outside the sign-in folder is not refused for it', !/sign-in folder/.test(String(r.error || '')), json(r));
  check('3d the real folder is the install root the config names (HQ_REAL_ENV), never one an HQ variable points at', path.resolve(D._internals.REAL_HQ) === path.resolve(ROOT), D._internals.REAL_HQ);
}

console.log('# 4. the guard\'s settings row for the one sign-in, and no bare command variable');
{
  const GS = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'guard-secrets.mjs')).href);
  const dir = path.join(SCRATCH, 'made-up-config');
  const cmd = { command: `echo {} > "${path.join(dir, 'settings.json')}"` };
  const withDir = GS.secretsCheck('Bash', cmd, { env: { CLAUDE_CONFIG_DIR: dir }, cwd: SCRATCH, seat: true });
  const without = GS.secretsCheck('Bash', cmd, { env: {}, cwd: SCRATCH, seat: true });
  check('4a a shell write to settings.json in the one sign-in\'s config folder (CLAUDE_CONFIG_DIR) is refused as tamper', withDir?.action === 'deny' && withDir?.where === 'tamper', json(withDir));
  check('4b the same file with no CLAUDE_CONFIG_DIR naming its folder is no tamper hit', !without || without.where !== 'tamper', json(without));
  const V = 'H' + 'Q';   // the bare command variable's name, built here
  const src = (f) => fs.readFileSync(path.join(ROOT, 'tools', 'lib', f), 'utf8');
  const bare = new RegExp(`\\benv\\.${V}\\b(?!_)|\\be\\.${V}\\b(?!_)|"\\$${V}"|\\$env:${V}\\b(?!_)`);
  const named = ['port-lease.mjs', 'guard-secrets.mjs', 'long-part.mjs', 'notes.mjs', 'dispatch.mjs'].filter((f) => bare.test(src(f)));
  check('4c port-lease, guard-secrets, long-part, notes and dispatch read or name no bare command variable', named.length === 0, json(named));
}

console.log(`sign-in-folder: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
