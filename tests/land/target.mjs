#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/target.mjs: how tools/lib/land.mjs moves the target branch after a good trial, on a made-up temporary repo
// (tests/land/harness.mjs). The target moves only by compare-and-swap, and no user checkout is ever reset.
//   dirty-target-checkout-refused                      a checked-out target with uncommitted changes holds the part:
//                                                      the target ref and the uncommitted change both stay as they were
//   target-not-checked-out-lands-by-compare-and-swap   with the target checked out nowhere it lands as one --no-ff merge
//                                                      of the head, and the user's detached checkout stays where it was
// Every case checks that its land.mjs children ran with the scratch guard on and that the guard refused nothing.
// Run from the repo root: node tests/land/target.mjs. One line per case, then a totals line; exit 1 on any failed check.
import fs from 'node:fs';
import path from 'node:path';
import { startRun, kase, finish, setup, drive, guardClean, git, sha, parentsOf, put, unchanged, T1 } from './harness.mjs';

startRun('target');

await kase('dirty-target-checkout-refused', async (expect) => {
  const { c, tip0 } = setup('dirty-target', { 'a.txt': 'a\n' });
  put(c.repo, 'README.md', 'changed and not committed\n');
  const r = drive(c, ['part', T1, 1]);
  expect('a checked-out target with uncommitted changes refuses it', r.state === 'held' && /uncommitted changes/.test(String(r.reason)), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  expect('the uncommitted change is still there', fs.readFileSync(path.join(c.repo, 'README.md'), 'utf8') === 'changed and not committed\n' && /README\.md/.test(git(c.repo, ['status', '--porcelain']).out));
  guardClean(expect, c);
});

await kase('target-not-checked-out-lands-by-compare-and-swap', async (expect) => {
  const { c, head, tip0 } = setup('target-not-out', { 'a.txt': 'a\n' });
  git(c.repo, ['checkout', '-q', '--detach', 'main']);
  const r = drive(c, ['part', T1, 1]);
  const tip1 = sha(c.repo, 'refs/heads/main');
  expect('it lands', r.state === 'landed', JSON.stringify(r));
  expect('one --no-ff merge whose second parent is the head', !!tip1 && parentsOf(c.repo, tip1).join(' ') === `${tip0} ${head}`);
  expect('the user checkout is left where it was', sha(c.repo, 'HEAD') === tip0 && git(c.repo, ['status', '--porcelain']).out === '');
  guardClean(expect, c);
});

finish();
