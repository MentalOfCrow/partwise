#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Release checks: the last review round's server and tool fixes stay in place. Each check reads the shipped source
// (no server, no port, no child process, nothing written), so a later edit that brings an old line back fails here.
//
//   node tests/server/release-checks.mjs
//
// Checks, each printed PASS or FAIL, then "release-checks: <n> passed, <m> failed"; the exit code is 0 only with no FAIL:
//   health words    tools/hq.mjs: a stale server's /health line ends "restart the server" (docs/api/health.md says so,
//                   and tools/lib/flow/claim-check.mjs copies the line into a final report), never the old product word
//   pool words      tools/worktree-clean.mjs: the pool refusal says "(the worktree pool)"
//   guard log       tools/lib/api/guard.mjs: a guard event that could not be saved logs "guard: <type> event not saved
//                   in <file>" to the server's err log, with no product word in front
//   token modes     tools/hq.mjs serve: runtime/ is made with mode 0o700 (and tightened to it on Linux and macOS when it
//                   is already there), and every token file is written with mode 0o600, so another local account on a
//                   shared host can neither list nor read it
//   open page       tools/hq.mjs build --open: the page opens through explorer.exe with the path as one argument and no
//                   shell; cmd.exe never gets the path (a folder named with & or ^ would run a command)
//   start writes    README.md "What start writes outside the clone" names the two default folders outside the clone:
//                   the OS temp folder (each run's env folder and the lander worktrees) and partwise-data in the home
//                   folder (the part worktrees), and the code still puts them there (tools/lib/run-env.mjs,
//                   tools/lib/lander-worktree.mjs and tools/lib/config.mjs outside a scratch state folder)
// The old product word is built from pieces at run time, so this file holds no literal of it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const OLD = ['H', 'Q'].join('');

let pass = 0, fail = 0;
const check = (name, ok, why = '') => { if (ok) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}${why ? `: ${why}` : ''}`); } };

// ---------- health words ----------
const hq = read('tools/hq.mjs');
const healthLine = hq.split(/\r?\n/).find((l) => l.includes('stale: code on disk is')) || '';
check('health words: the stale /health line ends "restart the server"', /stale: code on disk is \$\{[^}]+\}, restart the server`/.test(healthLine), healthLine.trim().slice(0, 200));
check('health words: no product word in the /health answer line', !new RegExp(`restart ${OLD}\\b`).test(hq), 'tools/hq.mjs still says restart and the old word');
const healthDoc = read('docs/api/health.md');
check('health words: docs/api/health.md says restart the server', /restart the server/.test(healthDoc));

// ---------- pool words ----------
const wc = read('tools/worktree-clean.mjs');
const poolLine = wc.split(/\r?\n/).find((l) => l.includes('which this tool never takes with')) || '';
check('pool words: the pool refusal says (the worktree pool)', poolLine.includes('(the worktree pool)'), poolLine.trim().slice(0, 200));
check('pool words: no product word on the refusal', !new RegExp(`${OLD}'s worktree pool`).test(wc));

// ---------- guard log ----------
const guardApi = read('tools/lib/api/guard.mjs');
const errLine = guardApi.split(/\r?\n/).find((l) => l.includes('event not saved in')) || '';
check('guard log: the err line reads guard: <type> event not saved in <file>', /console\.error\(`guard: \$\{ev\.type\} event not saved in \$\{p\}`\)/.test(errLine), errLine.trim().slice(0, 200));
check('guard log: no product word in front of it', !new RegExp(`\`${OLD} guard: \\$\\{ev\\.type\\} event not saved`).test(guardApi));

// ---------- token modes ----------
const serveStart = hq.indexOf("const rt = path.join(ENV, 'runtime');");
const serveBlock = serveStart >= 0 ? hq.slice(serveStart, serveStart + 4000) : '';
check('token modes: serve makes runtime/ with mode 0o700', /fs\.mkdirSync\(rt, \{ recursive: true, mode: 0o700 \}\)/.test(serveBlock));
check('token modes: an existing runtime/ is tightened to 0o700 off Windows', /process\.platform !== 'win32'\) \{ try \{ fs\.chmodSync\(rt, 0o700\); \} catch \{\} \}/.test(serveBlock));
const writeToken = /const writeToken = async[\s\S]*?\n {2}\};/.exec(serveBlock)?.[0] || '';
check('token modes: each token file is written with mode 0o600', /fs\.writeFileSync\(tmp, token, \{ mode: 0o600 \}\)/.test(writeToken), writeToken.slice(0, 300));
check('token modes: and set to 0o600 before the rename off Windows', /fs\.chmodSync\(tmp, 0o600\); fs\.renameSync\(tmp, f\)/.test(writeToken));
check('token modes: no token write without a mode', !/fs\.writeFileSync\(tmp, token\)/.test(hq));

// ---------- open page ----------
const buildFn = /async function build\(open[\s\S]*?\n\}/.exec(hq)?.[0] || '';
check('open page: build --open opens the page through explorer.exe with one argument and no shell', /spawnSync\('explorer\.exe', \[path\.join\(P\.dash, 'index\.html'\)\], \{ stdio: 'ignore', shell: false \}\)/.test(buildFn), buildFn.slice(0, 200));
check('open page: cmd.exe never gets the page path', !/spawnSync\(\s*'cmd(?:\.exe)?'/i.test(buildFn) && !/'\/c',\s*'start'/.test(hq));

// ---------- start writes ----------
const readme = read('README.md');
const outside = /### What start writes outside the clone\r?\n([\s\S]*?)\r?\n## /.exec(readme)?.[1] || '';
check('start writes: README has the What start writes outside the clone section', outside.length > 0);
check('start writes: README names the OS temp folder for the run env folders and the lander worktrees', /\*\*Your OS temp folder\.\*\* Each run's own env folder goes there, and so do the lander worktrees/.test(outside), outside.trim().slice(0, 200));
check('start writes: README names partwise-data in the home folder for the part worktrees', /\*\*`partwise-data` in your home folder\.\*\*[^\n]*every part's worktree/.test(outside));
check('start writes: a run env folder goes in the OS temp folder outside a scratch state folder', /export const runFolderBase = \(\) => \(.+ : os\.tmpdir\(\)\);/.test(read('tools/lib/run-env.mjs')));
check('start writes: lander worktrees go in the OS temp folder outside a scratch state folder', /export const landerRoot = \(\) => \(.+ : os\.tmpdir\(\)\);/.test(read('tools/lib/lander-worktree.mjs')));
check('start writes: the default data folder is partwise-data in the home folder', /const LIVE_DATA_ROOT = path\.join\(os\.homedir\(\), 'partwise-data'\);/.test(read('tools/lib/config.mjs')));

console.log(`\nrelease-checks: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
