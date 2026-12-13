#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/gate.mjs: the landing gate of tools/lib/land.mjs, on a made-up temporary repo (tests/land/harness.mjs).
// A part lands only with a critic PASS pinned to its exact head plus the user's yes for that head, or with land.auto
// on; a moved head, a no or a missing PASS lands nothing.
//   pass-and-yes-lands          a PASS and a yes land one --no-ff merge (first parent the old tip, second the head) and
//                               nothing else; part.land records it; the checked-out target fast-forwards and stays
//                               clean; peekQueue lists it; a second run lands nothing more; the repo has no remote
//   pass-without-yes-waits      a PASS with no yes waits: part.land is the wait (kept with its since on a second pass),
//                               nothing moves, and peekQueue and partLanding show the wait
//   auto-on-lands-without-yes   with land.auto on it lands with no yes and no approvals file
//   moved-head-refused          a head the critic did not pass is held as head moved; a new PASS with the yes still on
//                               the old head waits; a new PASS and a new yes on the new head land it
//   your-no-refused             a no for this head holds it, even with land.auto on
//   no-pass-does-not-land       a yes without a critic PASS lands nothing
// Every case checks that its land.mjs children ran with the scratch guard on and that the guard refused nothing.
// Run from the repo root: node tests/land/gate.mjs. One line per case, then a totals line; exit 1 on any failed check.
import fs from 'node:fs';
import path from 'node:path';
import { startRun, kase, finish, setup, drive, guardClean, git, sha, parentsOf, addTo, part, passAtHead, landOf, unchanged, T1, BR } from './harness.mjs';

startRun('gate');

await kase('pass-and-yes-lands', async (expect) => {
  const { c, head, tip0 } = setup('pass-and-yes', { 'a.txt': 'a\n' });
  const r = drive(c, ['part', T1, 1]);
  const tip1 = sha(c.repo, 'refs/heads/main');
  const parents = tip1 ? parentsOf(c.repo, tip1) : [];
  expect('it lands', r.state === 'landed', JSON.stringify(r));
  expect('the target moved to the trial merge', !!tip1 && tip1 !== tip0 && r.merge === tip1);
  expect('one --no-ff merge: first parent the old tip, second parent the approved head', parents.length === 2 && parents[0] === tip0 && parents[1] === head, parents.join(' '));
  expect('exactly one merge commit and nothing else was added', git(c.repo, ['rev-list', '--count', '--merges', `${tip0}..${tip1}`]).out === '1' && git(c.repo, ['rev-list', '--count', `${tip0}..${tip1}`]).out === '2');
  const l = landOf(c, T1, 1);
  expect('part.land records landed: commit, merge, target, at', l?.state === 'landed' && l.commit === head && l.merge === tip1 && l.target === 'main' && typeof l.at === 'string', JSON.stringify(l));
  expect('the checked-out target came forward by fast-forward and is clean', fs.existsSync(path.join(c.repo, 'a.txt')) && sha(c.repo, 'HEAD') === tip1 && git(c.repo, ['status', '--porcelain']).out === '');
  const p = drive(c, ['peek']);
  expect('peekQueue lists it as landed', p.items?.length === 1 && p.items[0].id === `${T1}/1` && p.items[0].state === 'landed' && p.items[0].branch === BR && Array.isArray(p.items[0].files), JSON.stringify(p));
  const again = drive(c, ['part', T1, 1]);
  expect('a second run lands nothing more', again.state === 'landed' && sha(c.repo, 'refs/heads/main') === tip1, JSON.stringify(again));
  expect('the repo still has no remote', git(c.repo, ['remote']).out === '');
  guardClean(expect, c);
});

await kase('pass-without-yes-waits', async (expect) => {
  const { c, head, tip0 } = setup('pass-no-yes', { 'a.txt': 'a\n' }, { yes: false });
  const r1 = drive(c, ['pass']);
  const mine = r1.results?.find((x) => x.task === T1 && x.n === 1);
  expect('a landing pass leaves it waiting', r1.ok === true && mine?.state === 'waiting', JSON.stringify(r1));
  expect('nothing lands: the target ref is unchanged', unchanged(c, tip0));
  const l1 = landOf(c, T1, 1);
  expect('part.land is the wait: state, full commit, verdict PASS, since, branch, target', l1?.state === 'waiting' && l1.commit === head && l1.verdict === 'PASS' && typeof l1.since === 'string' && l1.branch === BR && l1.target === 'main', JSON.stringify(l1));
  const r2 = drive(c, ['pass']);
  const l2 = landOf(c, T1, 1);
  expect('a second pass keeps the wait and its since', r2.ok === true && l2?.state === 'waiting' && l2.since === l1?.since && unchanged(c, tip0), JSON.stringify(l2));
  const p = drive(c, ['peek']);
  expect('peekQueue lists it as waiting', p.items?.length === 1 && p.items[0].state === 'waiting', JSON.stringify(p));
  const lane = drive(c, ['lane', T1, 1]);
  expect('partLanding shows it waiting for the yes', lane.lane?.state === 'landing' && /yes/.test(String(lane.lane?.text)), JSON.stringify(lane));
  guardClean(expect, c);
});

await kase('auto-on-lands-without-yes', async (expect) => {
  const { c, head, tip0 } = setup('auto-on', { 'a.txt': 'a\n' }, { yes: false });
  const r = drive(c, ['part', T1, 1], { land: { auto: true } });
  const tip1 = sha(c.repo, 'refs/heads/main');
  const parents = tip1 ? parentsOf(c.repo, tip1) : [];
  expect('with land.auto on it lands with no yes', r.state === 'landed' && !fs.existsSync(path.join(c.state, 'runtime', 'land-approvals.json')), JSON.stringify(r));
  expect('one --no-ff merge whose second parent is the head', parents.length === 2 && parents[0] === tip0 && parents[1] === head, parents.join(' '));
  guardClean(expect, c);
});

await kase('moved-head-refused', async (expect) => {
  const { c, head: head1, tip0 } = setup('moved-head', { 'a.txt': 'a\n' });
  const head2 = addTo(c.repo, BR, { 'b.txt': 'b\n' });
  const r1 = drive(c, ['part', T1, 1]);
  expect('a head the critic did not pass is refused as head moved', r1.state === 'held' && /^head moved/.test(String(r1.reason)), JSON.stringify(r1));
  expect('the target ref is unchanged', unchanged(c, tip0));
  const l1 = landOf(c, T1, 1);
  expect('part.land is held on the new head with a reason', l1?.state === 'held' && l1.commit === head2 && /head moved/.test(String(l1.reason)) && typeof l1.at === 'string', JSON.stringify(l1));
  part(c, T1, 1, { critic: passAtHead(head2) });
  const r2 = drive(c, ['part', T1, 1]);
  expect('a new PASS with the yes still on the old head does not land (head moved, it waits)', r2.state === 'waiting' && /head moved/.test(String(r2.reason)) && unchanged(c, tip0), JSON.stringify(r2));
  drive(c, ['approve', T1, 1, head2, 'yes']);
  const r3 = drive(c, ['part', T1, 1]);
  const tip1 = sha(c.repo, 'refs/heads/main');
  expect('a new PASS and a new yes on the new head land it', r3.state === 'landed' && !!tip1 && parentsOf(c.repo, tip1).join(' ') === `${tip0} ${head2}` && head1 !== head2, JSON.stringify(r3));
  guardClean(expect, c);
});

await kase('your-no-refused', async (expect) => {
  const { c, head, tip0 } = setup('your-no', { 'a.txt': 'a\n' }, { yes: false });
  drive(c, ['approve', T1, 1, head, 'no']);
  const r = drive(c, ['part', T1, 1], { land: { auto: true } });
  expect('a no for this head refuses it, even with land.auto on', r.state === 'held' && /said no/.test(String(r.reason)), JSON.stringify(r));
  expect('the target ref is unchanged', unchanged(c, tip0));
  guardClean(expect, c);
});

await kase('no-pass-does-not-land', async (expect) => {
  const { c, head, tip0 } = setup('no-pass', { 'a.txt': 'a\n' });
  part(c, T1, 1, { critic: { ...passAtHead(head), verdict: 'REVISE' } });
  const r = drive(c, ['part', T1, 1]);
  expect('a yes without a critic PASS lands nothing', r.state !== 'landed' && !r.error && unchanged(c, tip0), JSON.stringify(r));
  guardClean(expect, c);
});

finish();
