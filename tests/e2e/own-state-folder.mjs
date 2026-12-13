#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/e2e/own-state-folder.mjs: a server on the user's own state folder cuts part worktrees in the user's repos.
// The end-to-end check found it: with no HQ_ENV, the state folder is <code root>\.partwise, which is not the code root,
// so the dispatcher took it for a scratch folder and refused every code part's worktree ("scratch state folder ...: no
// worktree or branch is cut in the real repo").
//   A. tools/lib/dispatch.mjs scratchServer (its test hook), the rule: a scratch state folder is one HQ_ENV names
//      and that is not the real folder. No HQ_ENV (the user's own state folder, .partwise or a stateDir) is never one;
//      HQ_ENV naming the real folder (any case) is not one; HQ_ENV naming another folder is one.
//   B. the scratch rule is unchanged where it applies: in this test's scratch state folder SCRATCH_ENV is true, and
//      ensureWorktree still refuses a repo outside it (this repo) before any git write: no new worktree, no new branch.
//
// The test drops the Claude Code and HQ variables from its env and points HQ_ENV at its own scratch state folder, so
// config.mjs never reads the user's config and nothing outside the scratch folder is written.
//   node tests/e2e/own-state-folder.mjs [--keep]
// Prints PASS or FAIL per check, then "own-state-folder: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('own-state-folder', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
env.HQ_ENV = STATE;
env.HQ_REAL_ENV = ROOT;
env.HQ_DISPATCH = '0';

const DISPATCH = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs')).href);
const I = DISPATCH._internals;

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
const git = (args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

try {
  // ---------- A. the rule ----------
  const code = path.join(SCRATCH, 'clone');
  // (null, not undefined: an undefined hqEnv takes the default, this process's HQ_ENV)
  check('A1 no HQ_ENV, state folder <code>\\.partwise: not scratch', I.scratchServer({ hqEnv: null, env: path.join(code, '.partwise'), realHq: code }) === false);
  check('A2 no HQ_ENV, a stateDir elsewhere: not scratch', I.scratchServer({ hqEnv: '', env: path.join(SCRATCH, 'elsewhere', 'state'), realHq: code }) === false);
  check('A3 HQ_ENV naming the real folder, in another case: not scratch', I.scratchServer({ hqEnv: code.toUpperCase(), env: code.toUpperCase(), realHq: code.toLowerCase() }) === false);
  check('A4 HQ_ENV naming another folder: scratch', I.scratchServer({ hqEnv: STATE, env: STATE, realHq: code }) === true);
  check('A5 the defaults read this process: HQ_ENV is a scratch folder here, so scratch', I.scratchServer() === true && I.SCRATCH_ENV === true);

  // ---------- B. the scratch rule still holds ----------
  const wtBefore = git(['worktree', 'list', '--porcelain']);
  const brBefore = git(['branch', '--list', '--format=%(refname)']);
  let threw = '';
  try { await I.ensureWorktree({ id: '20260101-0000-test', cwd: ROOT }, { n: 1 }, 'slot-1'); } catch (e) { threw = e.message; }
  check('B1 ensureWorktree in a scratch state folder refuses a repo outside it', /scratch state folder/.test(threw) && /no worktree or branch is cut in the real repo/.test(threw), threw || 'no throw');
  check('B2 and wrote nothing: the same worktrees and branches as before', git(['worktree', 'list', '--porcelain']) === wtBefore && git(['branch', '--list', '--format=%(refname)']) === brBefore);
} catch (e) {
  check('no exception', false, e?.stack || e);
}

console.log(`own-state-folder: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
