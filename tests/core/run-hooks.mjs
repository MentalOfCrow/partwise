#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/run-hooks.mjs: the Agent-Seat trailer on a run's commits comes from run-scoped git config
// (tools/lib/run-hooks.mjs, wired in by runner.mjs workerEnv), never from a hook installed in the user's repo.
//   1. wiring     workerEnv names the run hooks folder as core.hooksPath after safe.directory; ensureHooks writes every
//                 hook, leaves an up-to-date one alone, replaces a stale one and gives null when it cannot write
//   2. trailer    a run's commit in a linked worktree ends with one "Agent-Seat: <seat>"; an Agent-Seat trailer already
//                 there (any case, any seat) is kept with no second one; the repo's own pre-commit and commit-msg hooks
//                 run first, and a failing one stops the commit
//   3. untouched  a run's commit in the main checkout, a commit with no run env and a seat name that is not plain keep
//                 their messages; an empty message still aborts
//   4. no install the repo's hooks folder and config are as before, and no config file sets core.hooksPath
//   node tests/core/run-hooks.mjs [--keep]    last line: "run-hooks: N passed, M failed"
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { scratchDir } from '../lib/scratch.mjs';

for (const k of Object.keys(process.env)) if (/^(GIT_CONFIG_PARAMETERS|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|HQ_(KIND|SEAT|TASK|PART|ROLE|WORKTREE|OUTPUTS))$/i.test(k)) delete process.env[k];
const STATE = scratchDir('run-hooks');
process.env.HQ_ENV = STATE;
const H = await import('../../tools/lib/run-hooks.mjs');
const R = await import('../../tools/lib/runner.mjs');
const E = await import('../../tools/lib/run-env.mjs');

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const CTL = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
const git = (cwd, args, env = process.env) => spawnSync('git', ['-C', cwd, ...CTL, ...args], { encoding: 'utf8', env, windowsHide: true, timeout: 30000 });
const message = (cwd) => git(cwd, ['log', '-1', '--format=%B']).stdout.replace(/\s+$/, '');
const head = (cwd) => git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
const seats = (cwd) => message(cwd).split('\n').filter((l) => /^agent-seat\s*:/i.test(l));

const REPO = path.join(STATE, 'repo'), WT = path.join(STATE, 'wt'), LOG = path.join(STATE, 'own-hooks.log'), OWN = path.join(REPO, '.git', 'hooks');
fs.mkdirSync(REPO, { recursive: true });
git(REPO, ['init', '-q', '-b', 'main']);
git(REPO, ['commit', '--allow-empty', '-q', '-m', 'base']);
fs.writeFileSync(path.join(OWN, 'pre-commit'), '#!/bin/sh\necho pre-commit >> "$HOOK_TEST_LOG"\n', { mode: 0o755 });
fs.writeFileSync(path.join(OWN, 'commit-msg'), '#!/bin/sh\ngrep -qi "^agent-seat" "$1" && echo "msg after" >> "$HOOK_TEST_LOG" || echo "msg before" >> "$HOOK_TEST_LOG"\n! grep -q REFUSE "$1" || { echo "own hook refuses" >&2; exit 1; }\n', { mode: 0o755 });
git(REPO, ['worktree', 'add', '-q', '-b', 'agents/slot-3/change', WT]);
const snap = () => json([fs.readdirSync(OWN).sort().map((f) => fs.readFileSync(path.join(OWN, f), 'utf8')), fs.readFileSync(path.join(REPO, '.git', 'config'), 'utf8')]);
const before = snap();

// 1. wiring
const env = { ...R.workerEnv('slot-3', { task: '20260101-0900-a1b2', part: 1, role: 'work', worktree: WT, outputs: STATE, gitSafeDir: WT }), HOOK_TEST_LOG: LOG };
const ent = Array.from({ length: Number(env.GIT_CONFIG_COUNT || 0) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
const DIR = H.hooksDir();
check('workerEnv: safe.directory, then core.hooksPath naming <state>/runtime/run-hooks, once', path.resolve(DIR) === path.resolve(STATE, 'runtime', 'run-hooks') && ent[0]?.[0] === 'safe.directory' && ent[1]?.[0] === 'core.hooksPath' && ent[1][1] === DIR.replace(/\\/g, '/') && ent.filter(([k]) => /^core\.hookspath$/i.test(k)).length === 1, json(ent));
check('every hook is in that folder with its own text (sh, LF, the repo\'s own hook of its name first), and nothing else', json(fs.readdirSync(DIR).sort()) === json([...H.HOOK_NAMES].sort()) && H.HOOK_NAMES.every((n) => fs.readFileSync(path.join(DIR, n), 'utf8') === H.hookText(n) && H.hookText(n).startsWith('#!/bin/sh\n') && !H.hookText(n).includes('\r') && H.hookText(n).includes(`h="$own/${n}"`)));
const mt = fs.statSync(path.join(DIR, 'commit-msg')).mtimeMs;
fs.writeFileSync(path.join(DIR, 'pre-push'), '#!/bin/sh\nexit 0\n');
check('ensureHooks again: same folder, an up-to-date hook left alone, a stale one replaced', H.ensureHooks() === DIR && fs.statSync(path.join(DIR, 'commit-msg')).mtimeMs === mt && fs.readFileSync(path.join(DIR, 'pre-push'), 'utf8') === H.hookText('pre-push'));
check('ensureHooks gives null when it cannot write the folder', H.ensureHooks(path.join(REPO, '.git', 'HEAD', 'run-hooks')) === null);

// 2. trailer and the repo's own hooks
const commit = (cwd, msg, e = env) => git(cwd, ['commit', '--allow-empty', '-q', '-m', msg], e);
const c1 = commit(WT, 'Task part 1: the change\n\nBody line.');
check('a run\'s commit in a linked worktree ends with exactly one "Agent-Seat: slot-3"', c1.status === 0 && message(WT) === 'Task part 1: the change\n\nBody line.\n\nAgent-Seat: slot-3', `${c1.stderr} ${json(message(WT))}`);
const ran = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/) : [];
check('the repo\'s own pre-commit and commit-msg hooks ran, commit-msg before the trailer', json(ran) === json(['pre-commit', 'msg before']), json(ran));
commit(WT, 'Second change\n\nagent-seat: slot-3');
check('an Agent-Seat trailer in another letter case is kept, with no second one', json(seats(WT)) === json(['agent-seat: slot-3']), json(message(WT)));
commit(WT, 'Third change\n\nAgent-Seat: slot-7');
check('another seat\'s Agent-Seat trailer is kept, with no second one', json(seats(WT)) === json(['Agent-Seat: slot-7']), json(message(WT)));
const h0 = head(WT), cr = commit(WT, 'REFUSE this change');
check('a failing own commit-msg hook stops the run\'s commit', cr.status !== 0 && /own hook refuses/.test(cr.stderr) && head(WT) === h0, `${cr.status} ${cr.stderr}`);

// 3. untouched
const cm = commit(REPO, 'Main checkout change');
check('a run\'s commit in the main checkout keeps its message', cm.status === 0 && message(REPO) === 'Main checkout change', `${cm.stderr} ${json(message(REPO))}`);
commit(WT, 'Hand change outside a run', { ...process.env, HOOK_TEST_LOG: LOG });
check('a commit in the linked worktree with no run env keeps its message', message(WT) === 'Hand change outside a run', json(message(WT)));
commit(WT, 'Odd seat change', { ...env, HQ_SEAT: 'slot 3;x' });
check('a run whose seat name is not plain gets no trailer', message(WT) === 'Odd seat change', json(message(WT)));
const h1 = head(WT), ce = commit(WT, '');
check('an empty message still aborts the run\'s commit', ce.status !== 0 && head(WT) === h1, `${ce.status} ${ce.stderr}`);

// 4. no install
const hp = git(REPO, ['config', '--show-origin', '--get-all', 'core.hooksPath']);
check('the repo\'s hooks folder and config are as before, and no config file sets core.hooksPath', snap() === before && hp.status === 1 && hp.stdout.trim() === '', `${hp.status} ${hp.stdout}`);

E.releaseRunEnv(env);
git(REPO, ['worktree', 'remove', '--force', WT]);
console.log(`run-hooks: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
