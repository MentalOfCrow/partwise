#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/held-part.mjs: a held part never lands inside another part's branch (tools/lib/land.mjs, gate step 3), on a
// made-up temporary repo (tests/land/harness.mjs).
//   held-part-inside-another-branch-refused   part 1 of task T2 is cut from the branch of part 1 of task T1. With a yes
//                               for T2's part only, T2's part is held, naming task T1 part 1, and nothing moves. Once
//                               T1's part has its yes it lands, then T2's part lands on top of it.
// The case checks that its land.mjs children ran with the scratch guard on and that the guard refused nothing.
// Run from the repo root: node tests/land/held-part.mjs. One line per case, then a totals line; exit 1 on any failed
// check.
import { startRun, kase, finish, makeCase, branchFrom, drive, guardClean, sha, parentsOf, task, part, passAtHead, landOf, unchanged, T1, T2 } from './harness.mjs';

startRun('held-part');

await kase('held-part-inside-another-branch-refused', async (expect) => {
  const c = makeCase('held-part');
  const a1 = branchFrom(c.repo, 'work/a-p1', 'main', { 'a1.txt': 'a1\n' });
  const b1 = branchFrom(c.repo, 'work/b-p1', 'work/a-p1', { 'b1.txt': 'b1\n' });
  const tip0 = sha(c.repo, 'refs/heads/main');
  task(c, T1);
  part(c, T1, 1, { branch: 'work/a-p1', repoRoot: c.repo, critic: passAtHead(a1) });
  task(c, T2);
  part(c, T2, 1, { branch: 'work/b-p1', repoRoot: c.repo, critic: passAtHead(b1) });
  drive(c, ['approve', T2, 1, b1, 'yes']);
  const r = drive(c, ['part', T2, 1]);
  expect('a branch carrying a commit of a part with no yes is refused, naming that part by task id and number', r.state === 'held' && String(r.reason).includes(`task ${T1} part 1`), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  expect('part.land of the carrying part is held', landOf(c, T2, 1)?.state === 'held', JSON.stringify(landOf(c, T2, 1)));
  drive(c, ['approve', T1, 1, a1, 'yes']);
  const ra = drive(c, ['part', T1, 1]);
  const mA = sha(c.repo, 'refs/heads/main');
  const rb = drive(c, ['part', T2, 1]);
  const mB = sha(c.repo, 'refs/heads/main');
  expect('once that part is cleared it lands, then the carrying part lands on top', ra.state === 'landed' && rb.state === 'landed' && parentsOf(c.repo, mA).join(' ') === `${tip0} ${a1}` && parentsOf(c.repo, mB).join(' ') === `${mA} ${b1}`, JSON.stringify({ ra, rb }));
  guardClean(expect, c);
});

finish();
