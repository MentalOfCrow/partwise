#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/steward-drop.mjs: plan intake drops release steward parts (tools/lib/flow/steward-drop.mjs
// dropOwnedStewards), the call dispatch.mjs makes on every plan before its strategy runs.
//
// Pure module: no state folder, no git, no file. Made-up plans and task ids (20260101-0900-a1b2).
// Run: node tests/flow/steward-drop.mjs
// Prints PASS or FAIL per check, then "steward-drop: <n> passed, <m> failed"; exits 0 only when no check failed.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const S = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'flow', 'steward-drop.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const T = '20260101-0900-a1b2';
const CODE = (title, extra = {}) => ({ title, persona: 'engineer', kind: 'code', files: [`src/${title.length}.mjs`], ...extra });
const STEWARD = (title, extra = {}) => ({ title, persona: 'tester', kind: 'merge', files: [], ...extra });

await section('A: what is dropped and the lines', async () => {
  check('A0 the module exports dropOwnedStewards only', json(Object.keys(S).sort()) === json(['dropOwnedStewards']), json(Object.keys(S)));
  const plan = [CODE('Build the parser'), STEWARD('Steward: merge the branches of part 1', { dependsOn: [1], inputs: [1] })];
  const before = json(plan);
  const r = S.dropOwnedStewards(plan, { cwd: '/made/up/repo', taskId: T });
  check('A1 a release steward part (kind merge, no files, no group) is dropped', r.specs.length === 1 && r.specs[0].title === 'Build the parser' && r.dropped.length === 1, json(r));
  const d = r.dropped[0];
  check('A2 one line names the task, the part number and its title, and why', d.n === 2 && d.title === 'Steward: merge the branches of part 1' && d.line.startsWith(`Task ${T}: steward part 2 "Steward: merge the branches of part 1" dropped at plan intake: `) && /lands each part itself/.test(d.line) && /your yes/.test(d.line), json(d));
  check('A3 the input plan and its specs are not changed', json(plan) === before);
  check('A4 a part is left, so there is no note', r.note === '');
  check('A5 landing names the lander and the same reason', r.landing?.owner === 'lander' && d.line.endsWith(r.landing.why), json(r.landing));
  const long = S.dropOwnedStewards([STEWARD(`Steward ${'x'.repeat(200)}\n merge`), CODE('Build')], { taskId: T });
  check('A6 the title in the line is one line, cut at 120 characters', long.dropped[0].title.length === 120 && !/\n/.test(long.dropped[0].line), json(long.dropped[0]));
  check('A7 a missing task id reads <task id>', S.dropOwnedStewards([CODE('A'), STEWARD('S')]).dropped[0].line.startsWith('Task <task id>: steward part 2 '));
});

await section('B: what stays', async () => {
  const keep = [
    CODE('Fix steward-gate handling'),                                         // "steward" in a code part's title
    STEWARD('Merge the shard reports', { group: 'shards-1' }),                 // a merge inside a shard group
    STEWARD('Merge with files', { files: ['docs/notes.md'] }),                 // a merge part that owns files
    { title: 'Steward review', persona: 'tester', kind: 'review', files: [] },  // not kind merge
  ];
  const r = S.dropOwnedStewards(keep, { taskId: T });
  check('B1 a code part named steward, a shard merge, a merge with files and a review part all stay', r.specs.length === 4 && r.dropped.length === 0 && json(r.specs) === json(keep), json(r));
  check('B2 a merge part whose files are only blanks counts as having none (dropped)', S.dropOwnedStewards([CODE('A'), STEWARD('S', { files: ['  ', ''] })]).dropped.length === 1);
  const none = S.dropOwnedStewards([CODE('A'), CODE('B', { dependsOn: [1] })], { taskId: T });
  check('B3 no steward: the plan comes back as it was, nothing dropped, no note', json(none.specs) === json([CODE('A'), CODE('B', { dependsOn: [1] })]) && none.dropped.length === 0 && none.note === '', json(none));
});

await section('C: dependencies are rewired and renumbered', async () => {
  const r1 = S.dropOwnedStewards([CODE('A'), STEWARD('S', { dependsOn: [1], inputs: [1] }), CODE('C', { dependsOn: [2], inputs: [2] })], { taskId: T });
  check('C1 a part that waited on the steward waits on what the steward waited on, renumbered', r1.specs.length === 2 && r1.specs[1].title === 'C' && json(r1.specs[1].dependsOn) === '[1]' && json(r1.specs[1].inputs) === '[1]', json(r1.specs));
  const r1b = S.dropOwnedStewards([CODE('A'), STEWARD('S', { dependsOn: [1] }), CODE('C', { dependsOn: [2], inputs: [2] })], { taskId: T });
  check('C1b each list follows its own key: a steward with no inputs leaves C no inputs, its dependsOn still leads to A', json(r1b.specs[1].dependsOn) === '[1]' && json(r1b.specs[1].inputs) === '[]', json(r1b.specs));
  const r2 = S.dropOwnedStewards([CODE('A'), STEWARD('S1', { dependsOn: [1] }), STEWARD('S2', { dependsOn: [2] }), CODE('D', { dependsOn: [3] })], { taskId: T });
  check('C2 through two stewards in a row: D waits on A', r2.specs.length === 2 && json(r2.specs[1].dependsOn) === '[1]' && r2.dropped.map((x) => x.n).join() === '2,3', json(r2));
  const r3 = S.dropOwnedStewards([CODE('A'), STEWARD('S', { dependsOn: [1] }), CODE('B', { dependsOn: [1] }), CODE('C', { dependsOn: [3, 2], inputs: [3] })], { taskId: T });
  check('C3 later parts move up one and their numbers follow (C on B and A)', json(r3.specs.map((s) => s.title)) === '["A","B","C"]' && json(r3.specs[1].dependsOn) === '[1]' && json(r3.specs[2].dependsOn) === '[1,2]' && json(r3.specs[2].inputs) === '[2]', json(r3.specs));
  const r4 = S.dropOwnedStewards([CODE('A', { dependsOn: [3] }), STEWARD('S', { dependsOn: [1] }), CODE('B', { dependsOn: [2, 9, 'x', 0] })], { taskId: T });
  check('C4 numbers that are not earlier parts (later, unknown, not a number, 0) are left out', json(r4.specs[0].dependsOn) === '[]' && json(r4.specs[1].dependsOn) === '[1]', json(r4.specs));
  const r5 = S.dropOwnedStewards([CODE('A'), STEWARD('S', { dependsOn: [1] }), CODE('B')], { taskId: T });
  check('C5 a spec with no dependsOn keeps none (no empty list is added)', !('dependsOn' in r5.specs[1]) && !('inputs' in r5.specs[1]), json(r5.specs));
  const r6 = S.dropOwnedStewards([CODE('A'), CODE('B'), STEWARD('S', { dependsOn: [1, 2] }), CODE('C', { dependsOn: [3, 1] })], { taskId: T });
  check('C6 each number once, sorted', json(r6.specs[2].dependsOn) === '[1,2]', json(r6.specs));
});

await section('D: edge cases', async () => {
  const only = S.dropOwnedStewards([STEWARD('Steward: merge everything')], { taskId: T });
  check('D1 a plan of steward parts only: nothing left, the note says so and names the task', only.specs.length === 0 && only.dropped.length === 1 && only.note.startsWith(`Nothing left to run: every part of task ${T} was a release steward part, and `), json(only));
  check('D2 not a list: an empty plan, nothing dropped', json(S.dropOwnedStewards(null, { taskId: T }).specs) === '[]' && S.dropOwnedStewards('plan').dropped.length === 0);
  const holes = S.dropOwnedStewards([null, CODE('A'), STEWARD('S')], { taskId: T });
  check('D3 a null entry is kept as it is and never counts as a steward', holes.specs.length === 2 && holes.specs[0] === null && holes.dropped[0].n === 3, json(holes));
  const bad = { title: 'Steward', kind: 'merge', files: [] };
  Object.defineProperty(bad, 'group', { enumerable: true, get() { throw new Error('a broken spec'); } });
  const plan = [CODE('A'), bad];
  let r = null, threw = false;
  try { r = S.dropOwnedStewards(plan, { taskId: T }); } catch { threw = true; }
  check('D4 a spec that throws: no throw, the plan as it was, the error named', !threw && r.specs === plan && r.dropped.length === 0 && /a broken spec/.test(r.error || ''), json({ threw, error: r?.error }));
  const a = S.dropOwnedStewards([CODE('A'), STEWARD('S')], { cwd: '/made/up/one', taskId: T });
  const b = S.dropOwnedStewards([CODE('A'), STEWARD('S')], { cwd: '', taskId: T });
  check('D5 the cwd option changes nothing', json(a) === json(b));
});

console.log(`\nsteward-drop: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
