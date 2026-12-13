#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/trial.mjs: the trial of tools/lib/land.mjs (a --no-ff merge in a lander worktree, then the repo's test
// command), on a made-up temporary repo (tests/land/harness.mjs).
//   failing-test-refused        a failing test command holds the part, its output tail is logged, nothing moves
//   test-timeout-refused-and-its-child-stopped   a test command past land.testTimeoutMin holds the part, its output
//                               tail is logged as timed out, nothing moves, and no process the trial started outlives
//                               the hold. The slow test script writes its own pid and starts a child that writes its
//                               own; each appends a heartbeat every 100 ms. The child is detached, so no job object of
//                               Node's ends it with its parent: only the trial's own stop of the tree can. After the hold
//                               each must be gone (harness.mjs fates): seen not running within 10 s, or still listed
//                               under its pid but silent since the hold (its pid now names another process). A heartbeat
//                               written after the hold means it outlived the test run, and the case fails. The case line
//                               names what outlived ("outlived: none" when nothing did).
//   no-test-command-held        a repo with no test command (and none configured) holds the part
// Every case checks that its land.mjs children ran with the scratch guard on and that the guard refused nothing.
// Run from the repo root: node tests/land/trial.mjs. One line per case, then a totals line; exit 1 on any failed check.
import fs from 'node:fs';
import path from 'node:path';
import { startRun, kase, finish, setup, drive, guardClean, readJson, readText, fates, landOf, unchanged, log, T1 } from './harness.mjs';

const TIMEOUT_MIN = 0.2;    // land.testTimeoutMin for the slow test: 12 s

startRun('trial');

await kase('failing-test-refused', async (expect) => {
  const { c, tip0 } = setup('failing-test', { 'fail.flag': 'x\n' });
  const r = drive(c, ['part', T1, 1]);
  expect('a failing test command refuses it', r.state === 'held' && /tests failed/.test(String(r.reason)), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  expect('part.land is held and the test output tail is logged', landOf(c, T1, 1)?.state === 'held' && fs.existsSync(path.join(c.state, 'runtime', 'land', `${T1}-p1.log`)));
  guardClean(expect, c);
});

await kase('test-timeout-refused-and-its-child-stopped', async (expect) => {
  const { c, tip0 } = setup('test-timeout', { 'slow.flag': 'x\n' });
  const probe = path.join(c.dir, 'probe');
  fs.mkdirSync(probe, { recursive: true });
  const r = drive(c, ['part', T1, 1], { land: { testTimeoutMin: TIMEOUT_MIN }, env: { PARTWISE_LAND_PROBE: probe } });
  const since = Date.now();
  expect('a test command past land.testTimeoutMin refuses it', r.state === 'held' && /timed out/.test(String(r.reason)), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  expect('its output tail is logged as timed out', /\(timed out\)/.test(readText(path.join(c.state, 'runtime', 'land', `${T1}-p1.log`))));
  const t = readJson(path.join(probe, 'test.json'));
  const k = readJson(path.join(probe, 'child.json'));
  expect('the slow test started its child before the time out (both wrote their pids)', t?.pid > 0 && k?.pid > 0 && t.child === k.pid && k.ppid === t.pid, JSON.stringify({ test: t, child: k }));
  const fate = await fates([{ role: 'test', pid: t?.pid, beat: path.join(probe, 'test.beat') }, { role: 'child', pid: k?.pid, beat: path.join(probe, 'child.beat') }], since);
  log(`[test-timeout] test: ${fate.test.why} | child: ${fate.child.why}`);
  expect('the slow test process is gone after the hold', fate.test.gone, fate.test.why);
  expect('the child it started is gone after the hold', fate.child.gone, fate.child.why);
  const roles = ['test', 'child'];
  const unknown = roles.filter((x) => !(fate[x].pid > 0));
  const outlived = roles.filter((x) => fate[x].outlived).map((x) => `${x} pid ${fate[x].pid}`);
  const taken = roles.filter((x) => fate[x].taken).map((x) => `${x} pid ${fate[x].pid} now another process's`);
  const what = outlived.length ? outlived.join(', ') : unknown.length ? `unknown (${unknown.join(' and ')} wrote no pid)` : 'none';
  expect.note(`outlived: ${what}${taken.length ? ` (${taken.join(', ')})` : ''}`);
  guardClean(expect, c);
});

await kase('no-test-command-held', async (expect) => {
  const { c, tip0 } = setup('no-test-command', { 'a.txt': 'a\n' }, { testScript: false });
  const r = drive(c, ['part', T1, 1]);
  expect('no test command holds it', r.state === 'held' && /no test command/.test(String(r.reason)), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  guardClean(expect, c);
});

finish();
