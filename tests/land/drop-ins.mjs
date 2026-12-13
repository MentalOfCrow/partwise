#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/land/drop-ins.mjs: the drop-in names of tools/lib/land.mjs (the ones the dispatcher and the CLI import) and its
// no-network rule, on a made-up temporary repo (tests/land/harness.mjs).
//   dispatch-tick-runs-one-pass   dispatchTick starts one landing pass and a second call does not start another; the
//                                 pass lands the part as one --no-ff merge of the head and gives the thread a line
//   drop-in-names                 the eight drop-in names are functions; productHeadsOf, productHeadReads and unionAttrs
//                                 give empty lists; productRepo knows the configured repo and nothing else; landCommand
//                                 takes only land; the land defaults (auto off, 20 minutes, no authors)
//   land-mjs-has-no-network-git   land.mjs names no network git command and no remote (the words are joined from pieces
//                                 here) and loads no network module. It reads land.mjs only and starts no child, so it
//                                 has no guard check
// Every case that starts a land.mjs child checks that the child ran with the scratch guard on and that the guard
// refused nothing.
// Run from the repo root: node tests/land/drop-ins.mjs. One line per case, then a totals line; exit 1 on any failed
// check.
import fs from 'node:fs';
import { startRun, kase, finish, makeCase, setup, drive, guardClean, sha, parentsOf, landOf, log, LAND, T1 } from './harness.mjs';

startRun('drop-ins');

await kase('dispatch-tick-runs-one-pass', async (expect) => {
  const { c, head, tip0 } = setup('dispatch-tick', { 'a.txt': 'a\n' });
  const r = drive(c, ['tick']);
  const tip1 = sha(c.repo, 'refs/heads/main');
  expect('dispatchTick starts one pass and a second call does not start another', r.first?.started === true && r.second?.started === false && r.lockGone === true, JSON.stringify(r));
  expect('the pass landed it as one --no-ff merge of the head', !!tip1 && parentsOf(c.repo, tip1).join(' ') === `${tip0} ${head}` && landOf(c, T1, 1)?.state === 'landed');
  expect('the thread got a line for the change', r.lines >= 1, JSON.stringify(r));
  guardClean(expect, c);
});

await kase('drop-in-names', async (expect) => {
  const c = makeCase('drop-in-names');
  const r = drive(c, ['api', c.repo]);
  expect('all eight drop-in names are exported functions', r.functions?.length === 8, JSON.stringify(r.functions));
  expect('productHeadsOf, productHeadReads and unionAttrs give empty lists and do not throw', Array.isArray(r.heads) && !r.heads.length && Array.isArray(r.reads) && !r.reads.length && Array.isArray(r.attrs) && !r.attrs.length, JSON.stringify(r));
  expect('productRepo gives the target of a configured repo and an error elsewhere', r.repo?.entry?.target === 'main' && typeof r.elsewhere?.error === 'string', JSON.stringify({ repo: r.repo, elsewhere: r.elsewhere }));
  expect('landCommand takes only land', r.other === false && r.list === true && r.listLines >= 1);
  expect('the defaults: auto off, 20 minutes, no authors', r.settings?.auto === false && r.settings?.testTimeoutMin === 20 && Array.isArray(r.settings?.authors) && !r.settings.authors.length, JSON.stringify(r.settings));
  guardClean(expect, c);
});

await kase('land-mjs-has-no-network-git', async (expect) => {
  const src = fs.readFileSync(LAND, 'utf8');
  const words = [['pu', 'sh'], ['fe', 'tch'], ['pu', 'll'], ['re', 'mote']].map((p) => p.join(''));
  const hits = words.map((w) => (src.match(new RegExp(`\\b${w}\\b`, 'gi')) || []).length);
  log(`[static] word counts in land.mjs: ${hits.join(' ')}`);
  expect('land.mjs names no network git command and no remote (0 of each word)', hits.every((n) => n === 0), hits.join(' '));
  const NET = ['http', 'https', 'http2', 'net', 'tls', 'dgram'].join('|');
  const loads = src.match(new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\brequire\\s*\\(\\s*)['"](?:node:)?(?:${NET})['"]`, 'g')) || [];
  expect('land.mjs loads no network module', loads.length === 0, String(loads.length));
});

finish();
