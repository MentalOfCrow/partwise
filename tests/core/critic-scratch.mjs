#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/critic-scratch.mjs: the scratch folder dispatch gives a critic run lies where the guard's path fence lets
// that critic write. A critic run gets its part's outputs folder (tasks/<id>/parts/<n> in the state folder) as its one
// write root inside the state folder: startCritic hands it to runner.mjs, which puts it in HQ_OUTPUTS, and the guard
// hook reads it back as ctx.outputs. The scratch folder the critic prompt named used to be tasks/<id>/critic/<n>-scratch,
// outside that root, so the fence denied every write there.
//
// The test drops the Claude Code and partwise variables from its env and points HQ_ENV at its own scratch state folder,
// so config.mjs never reads the user's config and nothing outside the scratch folder is read or written. Every command
// below is only judged by pathDecision, never run.
//   A. dispatch.mjs: _internals.criticFolders gives the critic's outputs folder (the part's outputs folder) and its
//      scratch folder; the scratch folder lies strictly inside the outputs folder; the critic prompt dispatch builds
//      names it as the critic's own scratch folder and never names the old path; startCritic hands the run the outputs
//      folder from the same helper.
//   B. guard-paths.mjs pathDecision, with the ctx the guard hook builds for that critic run (role critic, the part's
//      worktree, outputs as the run's HQ_OUTPUTS, the state folder as env): the Write tool, a Bash mkdir -p, a Bash
//      redirect and a PowerShell Set-Content in the scratch folder are allowed. Control: a Write outside is denied.
//   C. the same fence still denies a Write, a mkdir and a redirect into the old tasks/<id>/critic/<n>-scratch path, and
//      a Write into a sibling part's critic-scratch, which proves the fence was not widened.
//
// Run: node tests/core/critic-scratch.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "critic-scratch: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('critic-scratch', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
const WT = path.join(SCRATCH, 'wt');
const OUTSIDE = path.join(SCRATCH, 'outside');
const norm = (p) => path.resolve(p).toLowerCase();
const inside = (p, root) => norm(p).startsWith(norm(root) + path.sep);   // strictly inside: the root itself is not
if (inside(STATE, ROOT) || inside(WT, ROOT)) { console.log('FAIL  the scratch folders are inside the repo'); process.exit(1); }
for (const d of [path.join(STATE, 'runtime'), path.join(WT, 'src'), OUTSIDE]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, '.git'), 'gitdir: ../made-up-repo/.git/worktrees/wt\n');
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*|CDPATH)$/i.test(k)) delete env[k];
env.HQ_ENV = STATE;
env.HQ_REAL_ENV = ROOT;

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const DISPATCH = await mod('tools/lib/dispatch.mjs');
const { pathDecision } = await mod('tools/lib/guard-paths.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
function section(title, fn) {
  console.log(`\n# ${title}`);
  try { fn(); } catch (e) { check(`${title}: ran without throwing`, false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e); }
}

// made-up facts: a task with one part, its outputs folder made the way the part's worker run leaves it
const ID = ['20260101', '0900', 'c1d2'].join('-');
const N = 2;
const task = { id: ID, text: 'A made-up task.', preamble: '', mode: 'fleet' };
const part = { n: N, title: 'A made-up part', prompt: 'A made-up brief.', acceptance: ['A made-up line.'] };
const PART_OUT = path.join(STATE, 'tasks', ID, 'parts', String(N));
const OLD = path.join(STATE, 'tasks', ID, 'critic', `${N}-scratch`);   // where dispatch put the critic's scratch folder before
const SIBLING = path.join(STATE, 'tasks', ID, 'parts', String(N + 1), 'critic-scratch');
fs.mkdirSync(PART_OUT, { recursive: true });
fs.writeFileSync(path.join(PART_OUT, 'result.md'), 'A made-up worker report.\n');

const I = DISPATCH._internals || {};
let folders = null, prompt = '';
section('A. the folders dispatch gives a critic run', () => {
  check('dispatch _internals names criticFolders and criticPrompt, both functions', typeof I.criticFolders === 'function' && typeof I.criticPrompt === 'function');
  folders = I.criticFolders(task, N);
  check('the critic\'s outputs folder is its part\'s outputs folder, tasks/<id>/parts/<n> in the state folder', !!folders && norm(folders.outputs) === norm(PART_OUT), folders && folders.outputs);
  check('the critic\'s scratch folder lies strictly inside its outputs folder', !!folders && inside(folders.scratch, folders.outputs), folders && folders.scratch);
  check('the scratch folder is critic-scratch, not the old tasks/<id>/critic/<n>-scratch path', !!folders && path.basename(folders.scratch) === 'critic-scratch' && norm(folders.scratch) !== norm(OLD) && !inside(folders.scratch, path.dirname(OLD)));
  prompt = String(I.criticPrompt(task, part) || '');
  check('the critic prompt names that folder as the critic\'s own scratch folder', !!folders && prompt.includes(`your own scratch folder is ${folders.scratch} (make it first)`), prompt.split('\n').find((l) => /scratch folder is/.test(l)));
  check('the critic prompt never names the old scratch path', prompt.length > 0 && !prompt.includes(OLD) && !prompt.includes(`${N}-scratch`));
  // startCritic hands runner.mjs the outputs folder (HQ_OUTPUTS, the fence's write root) from the same helper
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  const start = src.indexOf('function startCritic(');
  const body = start >= 0 ? src.slice(start, src.indexOf('\n}\n', start)) : '';
  check('startCritic gives the run its outputs folder from criticFolders, the helper the prompt reads', /\boutputs:\s*criticFolders\(task, part\.n\)\.outputs/.test(body) && !/critic',\s*`\$\{part\.n\}-scratch`/.test(src));
});

// the ctx the guard hook builds for this critic run (pretooluse-guard.mjs contextOf over runner.mjs workerEnv's values)
const ctx = { seat: 'critic-run-1', task: ID, part: String(N), role: 'critic', worktree: WT, outputs: folders ? folders.outputs : PART_OUT, env: STATE, projectRoot: null, cwd: WT };
const fwd = (p) => p.split(path.sep).join('/');
const sq = (p) => `'${p}'`;
const bash = (command) => pathDecision('Bash', { command }, ctx);
const pwsh = (command) => pathDecision('PowerShell', { command }, ctx);
const tool = (name, input) => pathDecision(name, input, ctx);
const ruleOf = (d) => (d === null ? 'null' : d && d.rule ? String(d.rule) : 'no rule');
const allow = (name, d) => check(`allow: ${name}`, d === null, `got ${ruleOf(d)}`);
const deny = (name, d, rule) => check(`deny: ${name}`, !!d && d.action === 'deny' && d.rule === rule, `got ${ruleOf(d)}, want ${rule}`);

section('B. the fence lets the critic write in its scratch folder', () => {
  const S = folders ? folders.scratch : path.join(PART_OUT, 'critic-scratch');
  check('the scratch folder does not exist yet: the critic makes it first', !fs.existsSync(S));
  allow('a Bash mkdir -p of the scratch folder', bash(['mkdir', '-p', sq(fwd(S))].join(' ')));
  allow('the Write tool into the scratch folder', tool('Write', { file_path: path.join(S, 'notes.md'), content: 'x' }));
  allow('a Bash redirect into the scratch folder', bash(['echo', 'x', '>', sq(fwd(path.join(S, 'test.log')))].join(' ')));
  allow('a PowerShell Set-Content into the scratch folder', pwsh(['Set-Content', sq(path.join(S, 'notes.md')), sq('x')].join(' ')));
  fs.mkdirSync(S, { recursive: true });
  allow('the Write tool into the scratch folder once it exists', tool('Write', { file_path: path.join(S, 'notes.md'), content: 'x' }));
  deny('control: the Write tool outside the worktree and the outputs folder', tool('Write', { file_path: path.join(OUTSIDE, 'notes.md'), content: 'x' }), 'write-outside:write');
});

section('C. the fence was not widened', () => {
  deny('the Write tool into the old tasks/<id>/critic/<n>-scratch path', tool('Write', { file_path: path.join(OLD, 'notes.md'), content: 'x' }), 'write-outside:write');
  deny('a Bash mkdir of the old path', bash(['mkdir', '-p', sq(fwd(OLD))].join(' ')), 'write-outside:mkdir');
  deny('a Bash redirect into the old path', bash(['echo', 'x', '>', sq(fwd(path.join(OLD, 'test.log')))].join(' ')), 'write-outside:redirect');
  fs.mkdirSync(OLD, { recursive: true });
  deny('the Write tool into the old path once it exists', tool('Write', { file_path: path.join(OLD, 'notes.md'), content: 'x' }), 'write-outside:write');
  deny('the Write tool into a sibling part\'s critic-scratch', tool('Write', { file_path: path.join(SIBLING, 'notes.md'), content: 'x' }), 'write-outside:write');
  deny('the Write tool into the task folder beside the parts', tool('Write', { file_path: path.join(STATE, 'tasks', ID, 'notes.md'), content: 'x' }), 'write-outside:write');
});

console.log(`\ncritic-scratch: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
