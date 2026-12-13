#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/leak-scope.mjs: the leak pass (tools/lib/proctree.mjs leakReport, and the leak option of the orphan sweep)
// judges only the processes that name the HQ folder: its own-folder scope, on the live folder too. Nothing else on the
// PC is judged, whatever its kind or age.
//   1. own scope    an orphaned headless browser and a dev build that name the HQ folder get a row; the same browser
//                   naming another folder, a debug-port browser elsewhere and a dev build in a git worktree outside the
//                   HQ folder get none; the same listing judged for another folder gives that folder's rows only
//   2. no wider     an old scope option is ignored: the pass never widens to every process
//   3. live folder  this suite runs as the live folder (HQ_ENV equals HQ_REAL_ENV); the sweep's start line names the own
//                   folder and never every process of the PC (Windows only: the sweep starts nowhere else)
//   4. kinds        the places a dev build may be stopped in and the names never judged are exactly the tool's own
// Every process here is a made-up row of a fake listing: nothing is listed for real, started or stopped, and no port is
// read (the listening ports are passed in). Node built-ins and the modules under test only.
//
//   node tests/core/leak-scope.mjs [--keep]
//
// Each check prints "PASS  <name>" or "FAIL  <name>  (<detail>)"; the last line is "leak-scope: N passed, M failed".
import path from 'node:path';
import { scratchDir } from '../lib/scratch.mjs';

const STATE = scratchDir('leak-scope');
process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = STATE;   // the live folder: the case the old every-process scope applied to
const PT = await import('../../tools/lib/proctree.mjs');
const LK = await import('../../tools/lib/leaks.mjs');
const CFG = await import('../../tools/lib/config.mjs');

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }

const OLD = new Date(Date.now() - 3 * 3600 * 1000).toISOString();   // past every age floor
const OTHER = 'C:\\made-up-elsewhere\\work';
const own = (...p) => path.join(STATE, ...p);
// odd pids, never a real Windows pid; ppid 9 is listed nowhere, so each row is an orphan
const row = (pid, name, commandLine) => ({ pid, ppid: 9, name, commandLine, created: OLD });
const EXE_EDGE = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"';
const A = row(1001, 'msedge.exe', `${EXE_EDGE} --headless=new --user-data-dir="${own('tasks', '20260101-0900-a1b2', 'parts', '1', 'profile')}"`);
const B = row(1003, 'msedge.exe', `${EXE_EDGE} --headless=new --user-data-dir="${OTHER}\\profile"`);
const C = row(1005, 'chrome.exe', `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9333 --user-data-dir="${OTHER}\\debug"`);
const D = row(1007, 'app.exe', `"${OTHER}\\app\\target\\debug\\app.exe" --serve`);
const E = row(1009, 'app.exe', `"${own('data', 'worktrees', 'repo-x', 'target', 'debug', 'app.exe')}" --serve`);
const LIST = [A, B, C, D, E];
// every folder a dev build sits in is a git worktree here, so only the scope decides
const gitKind = (dir) => ({ kind: 'worktree', root: String(dir) });
const report = (opts = {}) => PT.leakReport({ list: LIST, trees: [], leases: [], listening: [], roots: [], gitKind, ...opts });
const pids = (r) => r.rows.map((x) => x.p.pid).sort((a, b) => a - b);

check('the suite runs as the live folder (not a scratch state folder)', CFG.IS_SCRATCH === false && path.resolve(CFG.ENV) === path.resolve(STATE), json({ scratch: CFG.IS_SCRATCH, env: CFG.ENV }));

// 1. own scope
{
  const r = await report();
  check('1a only the processes naming the HQ folder get a row (the browser and the dev build there)', json(pids(r)) === json([A.pid, E.pid]), json(r.rows.map((x) => [x.p.pid, x.rule, x.reason])));
  check('1b the browser elsewhere, the debug-port browser elsewhere and the dev build in an outside worktree get none', ![B, C, D].some((p) => pids(r).includes(p.pid)), json(pids(r)));
  const a = r.rows.find((x) => x.p.pid === A.pid);
  check('1c the browser naming the HQ folder is judged by the browser rule and would go now', !!a && a.rule === 'browser' && a.action === 'kill' && a.now === true, json(a && { rule: a.rule, action: a.action, now: a.now }));
  const r2 = await report({ own: OTHER });
  check('1d the same listing judged for another folder gives only the rows naming that folder', json(pids(r2)) === json([B.pid, C.pid, D.pid]), json(pids(r2)));
}
// 2. no wider
{
  const r = await report({ scope: 'all' });
  check('2a an old scope option is ignored: still the own folder only', json(pids(r)) === json([A.pid, E.pid]), json(pids(r)));
}
// 3. the sweep's start line on the live folder
if (process.platform === 'win32') {
  const lines = [];
  const t = PT.startSweep({ log: (l) => lines.push(l), roots: [STATE], watchRoots: [], servers: false, leaks: true, intervalMs: 3600 * 1000 });
  PT.stopSweep();
  const leakLine = lines.find((l) => /leak rules/.test(l)) || '';
  check('3a the sweep starts with the leak rules on the processes naming the HQ folder', !!t && leakLine.includes(`only on processes naming ${STATE}`), json(lines));
  check('3b and never on every process of the PC', !lines.some((l) => /every process/i.test(l)), json(lines));
} else console.log('SKIP  3 the sweep starts on Windows only');
// 4. kinds
check('4a a dev build is stopped only in an HQ temp folder or a git worktree', json([...LK.FLEET_PLACES].sort()) === json(['hq-temp', 'worktree']), json([...LK.FLEET_PLACES]));
check('4b the names never judged are the webview below a dev build and the CLI itself', json([...LK.NEVER_NAMES].sort()) === json(['claude.exe', 'msedgewebview2.exe']), json([...LK.NEVER_NAMES]));
check('4c the leak rules are browser, dev-build, cargo and next', json([...LK.RULES]) === json(['browser', 'dev-build', 'cargo', 'next']), json(LK.RULES));

console.log(`\nleak-scope: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
