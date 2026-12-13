// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The demo's made-up state: one function that fills a throwaway home folder (the state folder a demo server runs on)
// with every state the README's screenshots show, and the scenes that step through the seven flows. Node built-ins
// only, and nothing here imports a Partwise module, so loading it reads no config and no state folder.
//
//   seedHome(home, { now })        writes the base state into home (a folder this function owns: it refuses a folder
//                                  that holds anything but an earlier demo's files, see isDemoHome) and returns a
//                                  summary { tasks, ids, files }. now: the clock every time is relative to (default
//                                  Date.now()); no time zone is named anywhere, task ids use the machine's own local
//                                  clock the way the server makes them
//   SCENES, scene(home, flow, step, { now })   the seven flows (split, verdict, land, pause, modes, needs-you, cli), each
//                                  a few steps that rewrite only the files of that flow's own task (and, for pause and
//                                  modes, runtime/modes.json); step 1 resets the flow. Returns { flow, step, of, task,
//                                  route, say } (route: the page to watch; say: one line on what changed). FLOWS names
//                                  the seven; SCENES also holds overview, not a flow: two Overview states no flow passes
//                                  through (step 2 a usage limit hold, step 3 a runtime/modes.json that cannot be read),
//                                  and step 1 puts both files back
//   ids(now)                       the task ids of the seed, by role (the test and the scenes use them)
//   isDemoHome(home)               true when the folder is empty or carries the demo's marker file
//   MARKER                         the marker file's name, written first into every home this seeds
//
// Every name is made up: projects project-a, project-b and project-c, run slots slot-1 to slot-5, the user "you".
// Every time is an ISO time relative to now. Commits are made-up hex strings. No real path, user, product or person.
import fs from 'node:fs';
import path from 'node:path';

export const MARKER = 'partwise-demo.json';
const MIN = 60 * 1000, H = 60 * MIN;

// ---------- small helpers ----------
const pad = (n, w = 2) => String(n).padStart(w, '0');
// a task id the way the server stamps one: the local date and time of t, then four made-up hex characters (the
// server's ids end in four hex characters, and the overview reads only that shape: tools/lib/api/overview.mjs)
const idAt = (t, tail) => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${tail}`; };
const iso = (t) => new Date(t).toISOString();
// a made-up 40-hex commit from a short word, the same every time
const commitOf = (word) => {
  let h = 2166136261 >>> 0, out = '';
  for (let i = 0; out.length < 40; i++) { h ^= word.charCodeAt(i % word.length) + i; h = Math.imul(h, 16777619) >>> 0; out += h.toString(16).padStart(8, '0'); }
  return out.slice(0, 40);
};
function writeJson(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n'); }
function writeText(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
function writeLines(file, rows) { writeText(file, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')); }
const branchOf = (slot, id, n) => `agents/${slot}/pw-${id}-p${n}`;

export function isDemoHome(home) {
  let names;
  try { names = fs.readdirSync(home); } catch (e) { return e.code === 'ENOENT'; }
  return names.length === 0 || names.includes(MARKER);
}

// ---------- the ids ----------
// Newest first in the list: the order of the ids is the order of the minutes below.
export function ids(now = Date.now()) {
  const at = (minAgo, tail) => idAt(now - minAgo * MIN, tail);
  return {
    badges: at(4, 'a1aa'),       // queued, priority 1: on top
    theme: at(9, 'a2bb'),        // queued
    lint: at(14, 'a3cc'),        // queued
    dates: at(52, 'b1dd'),       // running: the flaky date test (split flow)
    rename: at(95, 'b2ee'),      // running: rename the config key (verdict and land flows)
    docs: at(130, 'b3ff'),       // running: tidy the docs (pause flow)
    library: at(170, 'b4a1'),    // running: the date library question (needs-you flow)
    runner: at(200, 'b5b2'),     // running: upgrade the test runner (chain, revise limit, guard re-queue)
    bundler: at(5 * 60, 'f3a7'), // failed: the new bundler, a part that got a FAIL
    guide: at(26 * 60, 'd1c3'),  // done: the setup guide, 9 of 9 parts and the report
    cache: at(30 * 60, 'd2d4'),  // done: the build cache, a report with an UNVERIFIED claim
    cli: at(1, 'c1e5'),          // the cli flow's task (only after cli step 2)
  };
}

// ---------- one task on disk ----------
function writeTask(home, t) {
  const dir = path.join(home, 'tasks', t.id);
  const { parts = [], report = null, plan = null, verdicts = {}, notes = [], inboxes = {}, extra = {}, ...task } = t;
  writeJson(path.join(dir, 'task.json'), { messages: [], ...task });
  if (plan) writeJson(path.join(dir, 'plan.json'), plan);
  for (const [name, obj] of Object.entries(extra)) writeJson(path.join(dir, name), obj);
  if (report !== null) writeText(path.join(dir, 'report.md'), report);
  for (const p of parts) writeJson(path.join(dir, 'parts', String(p.n), 'status.json'), { round: 1, maxRounds: 3, files: [], attempts: [], ...p });
  for (const [n, list] of Object.entries(verdicts)) writeJson(path.join(dir, 'critic', `${n}.json`), list);
  if (notes.length) writeLines(path.join(dir, 'notes.jsonl'), notes);
  for (const [n, list] of Object.entries(inboxes)) writeLines(path.join(dir, 'parts', String(n), 'inbox.jsonl'), list);
}
const work = (slot, startMs, endMs = null, extra = {}) => ({ kind: 'work', seat: slot, round: 1, started: iso(startMs), ...(endMs === null ? {} : { ended: iso(endMs), outcome: 'done' }), ...extra });
const crit = (slot, startMs, endMs = null, outcome = 'PASS', round = 1) => ({ kind: 'critic', seat: slot, round, started: iso(startMs), ...(endMs === null ? {} : { ended: iso(endMs), outcome }) });
const verdict = (v, { round = 1, slot = 'slot-4', at, notes = '', commit }) => ({ round, verdict: v, notes, seat: slot, time: iso(at), ...(commit ? { commit, head: commit } : {}) });

// ---------- the tasks ----------
function tasksOf(now) {
  const I = ids(now);
  const ago = (m) => now - m * MIN;
  const out = [];

  // 1-3: queued tasks (D5: three queued; T28: priority 1 on top)
  out.push({ id: I.badges, text: 'Update the README badges', summaryLine: 'project-c: refresh the README badges so they match the release', mode: 'fleet', project: 'project-c', status: 'queued', priority: 1, created: iso(ago(4)), updated: iso(ago(4)) });
  out.push({ id: I.theme, text: 'Add a dark theme to the settings page', summaryLine: 'project-c: a dark theme for the settings page', mode: 'fleet', project: 'project-c', status: 'queued', created: iso(ago(9)), updated: iso(ago(9)) });
  out.push({ id: I.lint, text: 'Speed up the lint step', summaryLine: 'project-a: make the lint step faster without dropping a rule', mode: 'fleet', project: 'project-a', status: 'queued', created: iso(ago(14)), updated: iso(ago(14)) });

  // 4: the flaky date test (T8 branches, T12 and T13 a hold, C2 a PASS at its commit, P1 the plan with minutes)
  const c1 = commitOf('dates-1');
  out.push({
    id: I.dates, text: 'Fix the flaky date test in project-a', summaryLine: 'project-a: find why the date test fails now and then and fix the cause', mode: 'fleet', project: 'project-a', status: 'running',
    strategy: { mode: 'fleet', reason: 'three parts with their own files finish first in parallel' },
    created: iso(ago(52)), updated: iso(ago(1)), tokensUsed: 182000,
    plan: { parts: [{ n: 1, title: 'Make the date test fail on purpose', estMinutes: 12, kind: 'qa' }, { n: 2, title: 'Fix the time math in src/date.js', estMinutes: 20, kind: 'code' }, { n: 3, title: 'Add a test for the month edge', estMinutes: 10, kind: 'code' }] },
    parts: [
      { n: 1, title: 'Make the date test fail on purpose', summary: 'Found it: the test reads the clock twice', status: 'done', owner: 'slot-1', kind: 'qa', estMinutes: 12, branch: branchOf('slot-1', I.dates, 1), files: ['tests/date.test.js'], critic: verdict('PASS', { at: ago(30), commit: c1, slot: 'slot-4' }), attempts: [work('slot-1', ago(50), ago(36)), crit('slot-4', ago(35), ago(30))] },
      { n: 2, title: 'Fix the time math in src/date.js', summary: 'Fixing the time math so one clock reading is used', status: 'running', owner: 'slot-2', kind: 'code', estMinutes: 20, branch: branchOf('slot-2', I.dates, 2), files: ['src/date.js'], attempts: [work('slot-2', ago(28))] },
      { n: 3, title: 'Add a test for the month edge', summary: 'Waits for src/date.js', status: 'waiting', owner: null, kind: 'code', estMinutes: 10, files: ['src/date.js', 'tests/month.test.js'], waiting: `file src/date.js is held by task ${I.runner} part 4 (slot-3)`, dependsOn: [] },
    ],
    verdicts: { 1: [verdict('PASS', { at: ago(30), commit: c1, slot: 'slot-4', notes: 'The failing run is shown and the cause is named.' })] },
  });

  // 5: rename the config key (C1 verdicts, M1 a land approval, T14 a message, T15 a note)
  const r1 = commitOf('rename-1'), r2 = commitOf('rename-2');
  out.push({
    id: I.rename, text: 'Rename the config key', summaryLine: 'project-b: rename the old config key everywhere it is read', mode: 'fleet', project: 'project-b', status: 'running',
    strategy: { mode: 'fleet', reason: 'the code, the docs and the tests change apart' },
    created: iso(ago(95)), updated: iso(ago(2)), tokensUsed: 240000,
    messages: [{ from: 'owner', part: 3, text: 'use the new key name in the examples too', time: iso(ago(6)) }],
    notes: [{ time: iso(ago(40)), by: 'you', text: 'Keep the old key as a read-only alias for one release.' }],
    inboxes: { 3: [{ time: iso(ago(6)), from: 'you', to: 'slot-5', text: 'use the new key name in the examples too', kind: 'say' }, { kind: 'delivered', time: iso(ago(5)), upto: 1, tool: 'Edit' }] },
    parts: [
      { n: 1, title: 'Rename the key in the code', summary: 'The code reads the new key name', status: 'done', owner: 'slot-1', kind: 'code', estMinutes: 15, branch: branchOf('slot-1', I.rename, 1), files: ['src/config.js'], critic: verdict('PASS', { at: ago(60), commit: r1 }), attempts: [work('slot-1', ago(90), ago(66)), crit('slot-4', ago(65), ago(60))] },
      { n: 2, title: 'Rename the key in the docs', summary: 'The docs use the new key name', status: 'done', owner: 'slot-2', kind: 'docs', estMinutes: 10, branch: branchOf('slot-2', I.rename, 2), files: ['docs/config.md'], critic: verdict('PASS', { at: ago(22), commit: r2 }), land: { state: 'waiting', commit: r2, verdict: 'PASS', since: iso(ago(21)), branch: branchOf('slot-2', I.rename, 2), target: 'main' }, attempts: [work('slot-2', ago(88), ago(70)), crit('slot-4', ago(30), ago(22))] },
      { n: 3, title: 'Rename the key in the tests', summary: 'Needs work: one test still reads the old key', status: 'running', owner: 'slot-5', kind: 'code', estMinutes: 15, round: 2, branch: branchOf('slot-5', I.rename, 3), files: ['tests/config.test.js'], critic: verdict('REVISE', { at: ago(12), notes: 'tests/config.test.js line 40 still reads the old key; rename it and show the test run.' }), attempts: [work('slot-5', ago(60), ago(20)), crit('slot-4', ago(19), ago(12), 'REVISE'), work('slot-5', ago(11), null, { round: 2, resumed: true })] },
    ],
    verdicts: {
      1: [verdict('PASS', { at: ago(60), commit: r1, notes: 'Every read of the key is renamed; the tests pass.' })],
      2: [verdict('PASS', { at: ago(22), commit: r2, notes: 'The docs match the code.' })],
      3: [verdict('REVISE', { at: ago(12), notes: 'tests/config.test.js line 40 still reads the old key; rename it and show the test run.' })],
    },
  });

  // 6: tidy the docs (T19 the 64-minute check and split, a guard hold, G22 a part parked on a paused part)
  out.push({
    id: I.docs, text: 'Tidy the docs folder', summaryLine: 'project-c: merge the duplicate pages and fix the dead links', mode: 'fleet', project: 'project-c', status: 'running',
    created: iso(ago(130)), updated: iso(ago(3)), tokensUsed: 310000,
    parts: [
      { n: 1, title: 'Merge the duplicate pages', summary: 'Checked at 64 min and split', status: 'running', owner: 'slot-1', kind: 'docs', estMinutes: 40, branch: branchOf('slot-1', I.docs, 1), files: ['docs/'], longRun: { checks: [{ worked: 64, outcome: 'split', answer: { minutes: 30 } }], split: { worked: 64, minutes: 30, to: 4 } }, attempts: [work('slot-1', ago(68))] },
      { n: 2, title: 'Clean the build folder', summary: 'Paused by the guard', status: 'paused', owner: 'slot-3', kind: 'code', estMinutes: 10, paused: { since: iso(ago(45)), rule: 'outside-worktree', reason: 'Asked to delete a folder outside its worktree' }, waiting: 'paused (outside-worktree): Asked to delete a folder outside its worktree; only you can re-queue it', attempts: [work('slot-3', ago(50), ago(45), { outcome: 'paused' })] },
      { n: 3, title: 'Fix the dead links', summary: 'Waits on part 2', status: 'parked', owner: null, kind: 'docs', estMinutes: 15, dependsOn: [2], parked: { since: iso(ago(14)), kind: 'pause-wait', question: 'Part 3 of Tidy the docs folder waits on 1 paused part: lift it or cancel the task', reason: 'waiting on paused part 2', ask: null, paused: [2], waitedOn: [2] }, attempts: [] },
      { n: 4, title: 'Merge the duplicate pages (the rest)', summary: 'Split from part 1: does the rest', status: 'queued', owner: null, kind: 'docs', estMinutes: 30, splitFrom: { part: 1, worked: 64, minutes: 30 }, attempts: [] },
    ],
  });

  // 7: the date library question (T11 a read-only research part, T17 a question)
  out.push({
    id: I.library, text: 'Check the date library options for project-a', summaryLine: 'project-a: compare two date libraries and pick one', mode: 'fleet', project: 'project-a', status: 'running', needsInput: true,
    created: iso(ago(170)), updated: iso(ago(8)), tokensUsed: 95000,
    parts: [
      { n: 1, title: 'Compare the two date libraries', summary: 'Read only: a report, no branch', status: 'done', owner: 'slot-2', kind: 'research', estMinutes: 20, readOnly: true, branch: null, files: [], critic: verdict('PASS', { at: ago(120), notes: 'Both libraries are compared on size, time zones and tests.' }), attempts: [work('slot-2', ago(165), ago(130)), crit('slot-4', ago(128), ago(120))] },
      { n: 2, title: 'Switch project-a to the chosen library', summary: 'Asks which library to use', status: 'needs_input', owner: 'slot-3', kind: 'code', estMinutes: 25, needsInput: { question: 'Which date library should project-a use?', asked: iso(ago(8)), options: ['the small one', 'the full one'] }, attempts: [work('slot-3', ago(30), ago(8), { outcome: 'needs_input' })] },
    ],
    verdicts: { 1: [verdict('PASS', { at: ago(120), notes: 'Both libraries are compared on size, time zones and tests.' })] },
  });

  // 8: upgrade the test runner (T20 a chain, T21 the honest clock, C7 the revise limit, G14 a guard re-queue, S11 over budget)
  const snapNotes = 'Two snapshots were deleted instead of updated; restore them and update their values.';
  const chain = (k) => ({ chain: { id: 'chain-1', link: k, of: 3 }, flex: true });
  out.push({
    id: I.runner, text: 'Upgrade the test runner', summaryLine: 'project-b: move to the new test runner and keep every test green', mode: 'fleet', project: 'project-b', status: 'running',
    created: iso(ago(200)), updated: iso(ago(1)), budgetTokens: 400000, tokensUsed: 452000,
    messages: [
      { from: 'hq', part: 6, text: 'Part 6 on slot-3 ended after a guard denial (outside-worktree): Write ../project-c/notes.md; re-queued once with the rule and the allowed alternative in its prompt.', time: iso(ago(95)) },
      { from: 'hq', part: 5, text: 'Part 5 stopped at the revise limit (round 3 of 3); its last notes are kept for you to read.', time: iso(ago(40)) },
      { from: 'hq', kind: 'budget-stop', text: 'Stopped for its token budget: used 452000 of 400000 tokens. No new parts start; running parts finish.', time: iso(ago(25)) },
    ],
    parts: [
      { n: 1, title: 'Move the config to the new runner (link 1 of 3)', summary: 'Link 1 of 3: done, handoff.md written', status: 'done', owner: 'slot-3', kind: 'code', estMinutes: 24, ...chain(1), branch: branchOf('slot-3', I.runner, 1), files: ['runner.config.js'], critic: verdict('PASS', { at: ago(150), commit: commitOf('runner-1') }), attempts: [work('slot-3', ago(195), ago(171)), crit('slot-4', ago(168), ago(150))] },
      { n: 2, title: 'Move the config to the new runner (link 2 of 3)', summary: 'Link 2 of 3: picks up from the handoff of link 1', status: 'running', owner: 'slot-3', kind: 'code', estMinutes: 24, ...chain(2), dependsOn: [1], branch: branchOf('slot-3', I.runner, 1), files: ['runner.config.js'], attempts: [work('slot-3', ago(14))] },
      { n: 3, title: 'Move the config to the new runner (link 3 of 3)', summary: 'Link 3 of 3: starts after link 2', status: 'queued', owner: null, kind: 'code', estMinutes: 24, ...chain(3), dependsOn: [2], waiting: 'waiting for part 2', attempts: [] },
      { n: 4, title: 'Port the date tests', summary: 'Worked 41 min of the 3 h since it started', status: 'running', owner: 'slot-3', kind: 'code', estMinutes: 45, branch: branchOf('slot-3', I.runner, 4), files: ['src/date.js', 'tests/date.test.js'], attempts: [work('slot-3', ago(180), ago(165), { outcome: 'waiting' }), work('slot-3', ago(120), ago(102), { resumed: true, outcome: 'waiting' }), work('slot-3', ago(8), null, { resumed: true })] },
      { n: 5, title: 'Update the snapshot tests', summary: 'Stopped at the revise limit', status: 'revise-limit', owner: 'slot-5', kind: 'code', estMinutes: 20, round: 3, maxRounds: 3, branch: branchOf('slot-5', I.runner, 5), notes: snapNotes, reviseLimit: { round: 3, maxRounds: 3, notes: snapNotes, evidence: null, head: commitOf('runner-5'), time: iso(ago(40)) }, critic: verdict('REVISE', { round: 3, at: ago(40), notes: snapNotes, commit: commitOf('runner-5') }), attempts: [work('slot-5', ago(150), ago(130)), crit('slot-4', ago(129), ago(120), 'REVISE'), work('slot-5', ago(118), ago(100), { round: 2 }), crit('slot-4', ago(99), ago(90), 'REVISE', 2), work('slot-5', ago(88), ago(60), { round: 3 }), crit('slot-4', ago(59), ago(40), 'REVISE', 3)] },
      { n: 6, title: 'Remove the old runner files', summary: 'Re-queued once after a guard denial', status: 'queued', owner: null, kind: 'code', estMinutes: 10, branch: branchOf('slot-3', I.runner, 6), files: ['old-runner/'], guardRequeues: 1, waiting: 're-queued after a guard denial (outside-worktree)', attempts: [work('slot-3', ago(110), ago(95), { outcome: 'guard denied (outside-worktree); re-queued' })] },
    ],
    verdicts: {
      1: [verdict('PASS', { at: ago(150), commit: commitOf('runner-1') })],
      5: [verdict('REVISE', { at: ago(120), notes: 'Two snapshots were deleted.' }), verdict('REVISE', { round: 2, at: ago(90), notes: 'The snapshots are still missing.' }), verdict('REVISE', { round: 3, at: ago(40), notes: snapNotes, commit: commitOf('runner-5') })],
    },
    extra: { 'over-budget.json': { time: iso(ago(25)), tokensUsed: 452000, budgetTokens: 400000 } },
  });

  // 8b: ended as failed (C1: a FAIL ends its part as failed; the task lands nothing and sits in History)
  const b0 = ago(5 * 60);
  const failNotes = 'The new bundler drops the source maps of the worker files, and no change inside this part can bring them back: the plan needs another way.';
  out.push({
    id: I.bundler, text: 'Move project-c to the new bundler', summaryLine: 'project-c: build with the new bundler and keep the source maps', mode: 'fleet', project: 'project-c', status: 'failed',
    created: iso(b0 - 5 * MIN), updated: iso(b0 + 70 * MIN), tokensUsed: 210000,
    parts: [
      { n: 1, title: 'Switch the build to the new bundler', summary: 'The build runs on the new bundler', status: 'done', owner: 'slot-1', kind: 'code', estMinutes: 20, branch: branchOf('slot-1', I.bundler, 1), files: ['bundler.config.js'], critic: verdict('PASS', { at: b0 + 35 * MIN, commit: commitOf('bundler-1') }), attempts: [work('slot-1', b0, b0 + 28 * MIN), crit('slot-4', b0 + 29 * MIN, b0 + 35 * MIN)] },
      { n: 2, title: 'Keep the source maps', summary: 'Failed review: the source maps cannot be kept this way', status: 'failed', owner: 'slot-2', kind: 'code', estMinutes: 15, branch: branchOf('slot-2', I.bundler, 2), files: ['src/workers/'], critic: verdict('FAIL', { at: b0 + 70 * MIN, notes: failNotes, commit: commitOf('bundler-2') }), attempts: [work('slot-2', b0 + 36 * MIN, b0 + 62 * MIN), crit('slot-4', b0 + 63 * MIN, b0 + 70 * MIN, 'FAIL')] },
    ],
    verdicts: {
      1: [verdict('PASS', { at: b0 + 35 * MIN, commit: commitOf('bundler-1'), notes: 'The build runs on the new bundler and every test passes.' })],
      2: [verdict('FAIL', { at: b0 + 70 * MIN, commit: commitOf('bundler-2'), notes: failNotes })],
    },
  });

  // 9: done, 9 of 9 parts (D6 the timeline, verdicts and report; D15 a list and a code block; T24 the report)
  const g0 = ago(26 * 60);
  const guideParts = [];
  const titles = ['Outline the setup guide', 'Write the install steps', 'Write the first task walk-through', 'Add the config section', 'Add the troubleshooting page', 'Check every command in the guide', 'Add the screenshots list', 'Link the guide from the README', 'Proofread the whole guide'];
  titles.forEach((title, i) => {
    const s = g0 + (i < 5 ? i * 6 : 30 + (i - 5) * 9) * MIN, e = s + (14 + (i % 3) * 5) * MIN;
    const slot = `slot-${(i % 5) + 1}`;
    guideParts.push({ n: i + 1, title, summary: title, status: 'done', owner: slot, kind: i === 5 ? 'qa' : 'docs', estMinutes: 15, branch: branchOf(slot, I.guide, i + 1), files: [`docs/guide/${i + 1}.md`], critic: verdict('PASS', { at: e + 6 * MIN, commit: commitOf(`guide-${i}`), slot: 'slot-4', round: i === 3 ? 2 : 1 }), attempts: [work(slot, s, e), crit('slot-4', e + MIN, e + 6 * MIN)] });
  });
  out.push({
    id: I.guide, text: 'Write the setup guide for project-a', summaryLine: 'project-a: a setup guide a new contributor can follow in ten minutes', mode: 'fleet', project: 'project-a', status: 'done',
    created: iso(g0 - 5 * MIN), updated: iso(g0 + 110 * MIN), tokensUsed: 520000,
    parts: guideParts,
    report: [
      '## What changed',
      '',
      '- A new setup guide in `docs/guide/`, nine pages.',
      '- The README links the guide from its first screen.',
      '- Every command in the guide was run once on a fresh clone.',
      '',
      '## Try it',
      '',
      '```sh',
      'npm install',
      'npm test',
      '```',
      '',
      'Nine of nine parts passed review; part 4 passed at round 2.',
      '',
    ].join('\n'),
  });

  // 10: done, a report with one claim marked UNVERIFIED (T25)
  const k0 = ago(30 * 60);
  out.push({
    id: I.cache, text: 'Cache the build step in project-b', summaryLine: 'project-b: cache the build so a second run is fast', mode: 'fleet', project: 'project-b', status: 'done',
    created: iso(k0 - 5 * MIN), updated: iso(k0 + 50 * MIN), tokensUsed: 140000,
    parts: [
      { n: 1, title: 'Add the build cache', summary: 'The build step keeps its cache', status: 'done', owner: 'slot-2', kind: 'code', estMinutes: 20, branch: branchOf('slot-2', I.cache, 1), files: ['build.config.js'], critic: verdict('PASS', { at: k0 + 30 * MIN, commit: commitOf('cache-1') }), attempts: [work('slot-2', k0, k0 + 24 * MIN), crit('slot-4', k0 + 25 * MIN, k0 + 30 * MIN)] },
      { n: 2, title: 'Time the second build', summary: 'The second build takes a third of the time', status: 'done', owner: 'slot-1', kind: 'qa', estMinutes: 10, branch: null, readOnly: true, critic: verdict('PASS', { at: k0 + 45 * MIN }), attempts: [work('slot-1', k0 + 31 * MIN, k0 + 40 * MIN), crit('slot-4', k0 + 41 * MIN, k0 + 45 * MIN)] },
    ],
    report: [
      'UNVERIFIED (claim check): this report claims 1 thing(s) git or /health does not show:',
      '- merge: "The cache change is merged into main": it names no commit sha or branch that git shows',
      '',
      'The cache change is merged into main.',
      '',
      '## What changed',
      '',
      '- The build step keeps its cache between runs.',
      '- A second build takes a third of the time of the first.',
      '',
    ].join('\n'),
  });
  return out;
}

// ---------- runtime files ----------
// the CLI's limit readings: the week at 41 percent and the session window open. held: the session window reads 100
// percent, so a limit holds new runs until the reset it reported, 2 hours on (the overview scene's step 2)
function writeLimits(home, now, { held = false } = {}) {
  writeJson(path.join(home, 'runtime', 'limits', 'limits.json'), { v: 1, windows: {
    five_hour: { pct: held ? 100 : 24, resetsAt: Math.floor((now + (held ? 2 : 3) * H) / 1000), observedAt: iso(now - 2 * MIN), source: 'statusline' },
    seven_day: { pct: 41, resetsAt: Math.floor((now + 4 * 24 * H) / 1000), observedAt: iso(now - 2 * MIN), source: 'statusline' },
  } });
}

function runtimeOf(home, now) {
  const rt = (...p) => path.join(home, 'runtime', ...p);
  const I = ids(now);
  // modes: Day active; Night 22:00 to 07:00 on project-a and project-b; Away with made-up dates
  const day = (offsetDays) => { const d = new Date(now + offsetDays * 24 * H); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  writeJson(rt('modes.json'), {
    version: 3, active: 'day', since: iso(now - 20 * MIN), by: 'user',
    paused: { on: false, since: null, by: null },
    modes: {
      day: { flags: { outsideProject: false, browser: false } },
      night: { projects: ['project-a', 'project-b'], flags: { outsideProject: false, browser: true }, schedule: { enabled: true, start: '22:00', end: '07:00' }, fableNightlyCapPct: 30, maxWorkers: 3, maxBrowserParts: 1 },
      vacation: { projects: ['project-c'], flags: { outsideProject: false, browser: false }, schedule: { enabled: true, from: day(20), to: day(27) }, fableNightlyCapPct: 30, maxWorkers: 2, maxBrowserParts: 0 },
    },
  });
  // health history: the 24 h the server serves, one row every 10 minutes, made up: memory with one dip under 2 GB,
  // the disk slowly down from about 40 GB, a calm server delay
  const rows = [];
  for (let t = now - 24 * H, i = 0; t <= now; t += 10 * MIN, i++) {
    const dip = Math.abs(t - (now - 7 * H)) < 25 * MIN;
    rows.push({ time: iso(t), availGB: dip ? 1.6 : Math.round((9 + 3 * Math.sin(i / 9) + (i % 7) * 0.2) * 100) / 100, commitPct: Math.round((48 + 10 * Math.sin(i / 11)) * 10) / 10, workers: i % 5, claude: i % 5, node: 6 + (i % 3), browsers: 0, freeDiskGB: Math.round((40 - (1 - (now - t) / (24 * H)) * 1.6 + Math.sin(i / 5) * 0.2) * 10) / 10, lagP99: 12 + (i % 6) * 3, lagMax: 30 + (i % 9) * 4, rssMB: 180 + (i % 10) * 4, spawnsPerMin: i % 4 });
  }
  writeLines(rt('health-history.jsonl'), rows);
  // the made-up readings the server's own 60 s heartbeat uses (HQ_RESOURCES_FAKE), the same as the last row so the
  // charts run on without a jump: never this machine's. freeDiskPct is a made-up free share of the drive, so the
  // Health page's Disk check reads it too (tools/lib/health.mjs fakeDiskFree), not the drive the demo runs on.
  const last = rows.at(-1);
  writeJson(rt('demo-resources.json'), { availGB: last.availGB, commitPct: last.commitPct, claude: 3, node: 7, browsers: 0, freeDiskGB: last.freeDiskGB, freeDiskPct: 41 });
  writeLimits(home, now);
  // the policy file: the weekly reserve for the one sign-in, floors 3:20, 2:5, 1:0
  writeJson(rt('hq-config.json'), { seats: { main: { reserve: { enabled: true, floors: [{ daysBeforeReset: 3, keepLeftPct: 20 }, { daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 1, keepLeftPct: 0 }], startMarginPct: 3, staleMinutes: 1440 }, lastResort: false } } });
  // guard: three blocked tool calls, today's API key spend under its cap, no timeouts
  const pay = ['pay', 'ment'].join('');
  writeLines(path.join(home, 'comms', 'violations.jsonl'), [
    { time: iso(now - 95 * MIN), seat: 'slot-3', role: 'worker', task: I.runner, part: 6, tool: 'Write', rule: 'outside-worktree', action: 'deny', head: 'Write ../project-c/notes.md' },
    { time: iso(now - 50 * MIN), seat: 'slot-3', role: 'worker', task: I.docs, part: 2, tool: 'Bash', rule: 'outside-worktree', action: 'pause-seat', head: 'delete ../shared-build' },
    { time: iso(now - 20 * MIN), seat: 'slot-2', role: 'worker', task: I.dates, part: 2, tool: 'WebFetch', rule: `${pay}-page`, action: 'deny', head: `a ${pay} page` },
  ]);
  writeLines(rt('api-spend.jsonl'), [
    { time: iso(now - 80 * MIN), org: 'team', costUsd: 1.4, task: I.rename, part: 1 },
    { time: iso(now - 30 * MIN), org: 'team', costUsd: 0.9, task: I.dates, part: 1 },
  ]);
  writeLines(rt('guard-timeouts.jsonl'), []);
  // events: a short made-up history
  writeLines(rt('events.jsonl'), [
    { time: iso(now - 52 * MIN), type: 'task-created', level: 'info', seat: null, task: I.dates, part: null, text: 'Task created: Fix the flaky date test in project-a' },
    { time: iso(now - 30 * MIN), type: 'critic-verdict', level: 'info', seat: 'slot-4', task: I.dates, part: 1, text: 'Part 1 passed review' },
    { time: iso(now - 21 * MIN), type: 'land-waiting', level: 'info', seat: null, task: I.rename, part: 2, text: 'Part 2 waits for your yes to land' },
    { time: iso(now - 12 * MIN), type: 'critic-verdict', level: 'warn', seat: 'slot-4', task: I.rename, part: 3, text: 'Part 3 needs work (round 1)' },
    { time: iso(now - 8 * MIN), type: 'needs-input', level: 'info', seat: 'slot-3', task: I.library, part: 2, text: 'Part 2 asks: Which date library should project-a use?' },
  ]);
}

// a tiny git-free project folder: the dashboard reads project names from the config, so no repo is needed for the
// screens (the cli flow's server runs no part, so it needs none either)
// three templates for the composer's Templates picker (the picker's file, context/task-templates.json); the ids are the
// ones the dashboard ships, so the picker shows their short names and groups
function templatesOf(home) {
  writeJson(path.join(home, 'context', 'task-templates.json'), [
    { id: 'fix-flaky-test', title: 'Fix a test that fails now and then', mode: 'fleet', text: 'One test in this project fails now and then. Find it, make it fail on purpose to learn why, fix the cause, and show three green runs in a row.' },
    { id: 'docs-match-code', title: 'Check the docs against the code', mode: 'fleet', text: 'Read the docs folder against the code and fix every page that says something the code does not do.' },
    { id: 'cover-a-module', title: 'Add tests to the least tested module', mode: 'pair', text: 'Pick the module with the fewest tests and add tests for what it does today, one case per behaviour.' },
  ]);
}

function projectsOf(home) {
  for (const p of ['project-a', 'project-b', 'project-c']) writeText(path.join(home, 'projects', p, 'README.md'), `# ${p}\n\nA made-up project for the Partwise demo.\n`);
}

// what a seed writes, so a second seed of the same home starts clean; a server's own files (its token, log and
// records in runtime/) stay, so a server running on the home keeps going
const MODES_SAVED = 'demo-modes-saved.json';   // the good runtime/modes.json, kept while the overview scene breaks it
const SEEDED = ['tasks', path.join('comms', 'violations.jsonl'), path.join('context', 'task-templates.json'), 'projects', ...['modes.json', MODES_SAVED, 'health-history.jsonl', 'demo-resources.json', 'limits', 'hq-config.json', 'api-spend.jsonl', 'guard-timeouts.jsonl', 'events.jsonl', 'land-approvals.json', 'reserve-state.json'].map((f) => path.join('runtime', f))];

export function seedHome(home, { now = Date.now() } = {}) {
  if (!isDemoHome(home)) throw new Error(`refusing to seed ${path.basename(home)}: the folder holds files that are not from a Partwise demo`);
  fs.mkdirSync(home, { recursive: true });
  for (const rel of SEEDED) fs.rmSync(path.join(home, rel), { recursive: true, force: true });
  writeJson(path.join(home, MARKER), { demo: 'partwise', seededAt: iso(now) });
  for (const d of ['comms', 'runtime', 'tasks', 'home']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const tasks = tasksOf(now);
  for (const t of tasks) writeTask(home, t);
  runtimeOf(home, now);
  projectsOf(home);
  templatesOf(home);
  return { tasks: tasks.length, ids: ids(now) };
}

// ---------- the seven flows ----------
// Each step rewrites only its own task's folder (and runtime/modes.json for pause and modes; the overview scene only
// runtime/limits/limits.json and runtime/modes.json); a step's state is the whole state of that moment, so steps can be
// shown in any order and step 1 always resets the flow.
const FLOW_TASK = { split: 'theme', verdict: 'lint', land: 'rename', pause: 'docs', modes: null, 'needs-you': 'library', cli: 'cli', overview: null };
function readJsonSafe(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function rmTask(home, id) { fs.rmSync(path.join(home, 'tasks', id), { recursive: true, force: true }); }
// runtime/modes.json as the demo last wrote it: the file, else the good copy the overview scene kept while it broke it
const modesFile = (home) => path.join(home, 'runtime', 'modes.json');
const modesSaved = (home) => path.join(home, 'runtime', MODES_SAVED);
const readModesFile = (home) => readJsonSafe(modesFile(home)) || readJsonSafe(modesSaved(home)) || {};
function writeModesFile(home, m) { writeJson(modesFile(home), m); fs.rmSync(modesSaved(home), { force: true }); }
function setPaused(home, on, now) {
  const m = readModesFile(home);
  m.version = (Number(m.version) || 1) + 1;
  m.paused = on ? { on: true, since: iso(now), by: 'you' } : { on: false, since: null, by: null };
  writeModesFile(home, m);
}
function setMode(home, active, now) {
  const m = readModesFile(home);
  m.version = (Number(m.version) || 1) + 1;
  m.active = active; m.since = iso(now); m.by = 'user';
  writeModesFile(home, m);
}
// the file put back when it cannot be read (the overview scene broke it); a file that reads stays as it is
function restoreModes(home) { if (readJsonSafe(modesFile(home)) === null && readJsonSafe(modesSaved(home)) !== null) writeModesFile(home, readJsonSafe(modesSaved(home))); fs.rmSync(modesSaved(home), { force: true }); }
// a write cut off half way: the server reads the pause state as unknown and treats it as paused
function breakModes(home) {
  const good = readJsonSafe(modesFile(home));
  if (good) writeJson(modesSaved(home), good);
  writeText(modesFile(home), '{"version": 3, "active": "day", "paused": {');
}

export const FLOWS = Object.freeze(['split', 'verdict', 'land', 'pause', 'modes', 'needs-you', 'cli']);
export const SCENES = Object.freeze({
  split: { of: 3, route: (I) => `#/tasks/${I.theme}`, about: 'a task splits into parts' },
  verdict: { of: 3, route: (I) => `#/tasks/${I.lint}`, about: 'a part runs and gets its critic verdict' },
  land: { of: 3, route: () => '#/inbox', about: 'the merge queue lands a part' },
  pause: { of: 4, route: () => '#/health/guard', about: 'the guard pauses a part, you pause everything, then you resume' },
  modes: { of: 3, route: () => '#/modes', about: 'the modes switch' },
  'needs-you': { of: 3, route: () => '#/inbox', about: 'a question and its answer' },
  cli: { of: 3, route: () => '#/tasks', about: 'the CLI starts a task' },
  overview: { of: 3, route: () => '#/overview', about: 'not a flow: a usage limit hold (step 2) and a pause state that cannot be read (step 3)' },
});

export function scene(home, flow, step, { now = Date.now() } = {}) {
  const def = SCENES[flow];
  if (!def) throw new Error(`no flow ${flow}; the flows are ${Object.keys(SCENES).join(', ')}`);
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1 || n > def.of) throw new Error(`flow ${flow} has steps 1 to ${def.of}`);
  if (!isDemoHome(home) || !fs.existsSync(path.join(home, MARKER))) throw new Error('not a seeded demo home: run the demo once first');
  const I = ids(readSeedTime(home) ?? now);
  const ago = (m) => now - m * MIN;
  const say = (text) => ({ flow, step: n, of: def.of, task: FLOW_TASK[flow] ? I[FLOW_TASK[flow]] : null, route: def.route(I), say: text });

  if (flow === 'split') {
    const base = { id: I.theme, text: 'Add a dark theme to the settings page', mode: 'fleet', project: 'project-c', created: iso(ago(9)), updated: iso(now) };
    rmTask(home, I.theme);
    if (n === 1) { writeTask(home, { ...base, summaryLine: 'project-c: a dark theme for the settings page', status: 'queued' }); return say('The task is queued, not split yet.'); }
    if (n === 2) { writeTask(home, { ...base, summaryLine: 'project-c: a dark theme for the settings page', status: 'planning', planner: { status: 'running', seat: 'slot-1', waiting: '' } }); return say('The planner run reads the task and sizes the parts.'); }
    writeTask(home, {
      ...base, summaryLine: 'project-c: a dark theme for the settings page', status: 'running', strategy: { mode: 'fleet', reason: 'three parts with their own files finish first in parallel' },
      planner: { status: 'done', seat: 'slot-1' },
      plan: { parts: [{ n: 1, title: 'Add the theme colours', estMinutes: 15 }, { n: 2, title: 'Add the theme switch', estMinutes: 20 }, { n: 3, title: 'Test both themes', estMinutes: 10 }] },
      parts: [
        { n: 1, title: 'Add the theme colours', summary: 'The dark colours as tokens', status: 'running', owner: 'slot-1', kind: 'code', estMinutes: 15, branch: branchOf('slot-1', I.theme, 1), files: ['src/theme.css'], attempts: [work('slot-1', now)] },
        { n: 2, title: 'Add the theme switch', summary: 'A switch on the settings page', status: 'running', owner: 'slot-2', kind: 'code', estMinutes: 20, branch: branchOf('slot-2', I.theme, 2), files: ['src/settings.js'], attempts: [work('slot-2', now)] },
        { n: 3, title: 'Test both themes', summary: 'Starts after parts 1 and 2', status: 'queued', owner: null, kind: 'qa', estMinutes: 10, dependsOn: [1, 2], attempts: [] },
      ],
    });
    return say('The plan has three parts with their minutes; two start at once, each on its own branch.');
  }

  if (flow === 'verdict') {
    const c = commitOf('lint-1');
    const base = { id: I.lint, text: 'Speed up the lint step', summaryLine: 'project-a: make the lint step faster without dropping a rule', mode: 'fleet', project: 'project-a', status: 'running', created: iso(ago(14)), updated: iso(now) };
    const p = { n: 1, title: 'Cache the lint results', kind: 'code', estMinutes: 15, owner: 'slot-2', branch: branchOf('slot-2', I.lint, 1), files: ['lint.config.js'] };
    rmTask(home, I.lint);
    if (n === 1) { writeTask(home, { ...base, parts: [{ ...p, summary: 'Caching the lint results', status: 'running', attempts: [work('slot-2', ago(12))] }] }); return say('The part runs in its own worktree.'); }
    if (n === 2) { writeTask(home, { ...base, parts: [{ ...p, summary: 'In review', status: 'reviewing', criticSeat: 'slot-4', attempts: [work('slot-2', ago(12), ago(2)), crit('slot-4', ago(1))] }] }); return say('A separate critic run reviews the part.'); }
    writeTask(home, { ...base, parts: [{ ...p, summary: 'Passed review at its commit', status: 'done', critic: verdict('PASS', { at: now, commit: c, notes: 'Every rule still runs; the second lint run takes half the time.' }), attempts: [work('slot-2', ago(12), ago(2)), crit('slot-4', ago(1), now)] }], verdicts: { 1: [verdict('PASS', { at: now, commit: c, notes: 'Every rule still runs; the second lint run takes half the time.' })] } });
    return say('The critic says PASS, pinned to the commit it judged.');
  }

  if (flow === 'land') {
    const dir = path.join(home, 'tasks', I.rename, 'parts', '2', 'status.json');
    const p = readJsonSafe(dir);
    if (!p) throw new Error('the rename task is missing: seed the demo again');
    const commit = commitOf('rename-2'), key = `${I.rename}/2`;
    const af = path.join(home, 'runtime', 'land-approvals.json');
    const approvals = readJsonSafe(af)?.approvals || {};
    const wait = { state: 'waiting', commit, verdict: 'PASS', since: iso(ago(21)), branch: p.branch, target: 'main' };
    if (n === 1) {
      delete approvals[key];
      writeJson(af, { approvals });
      Object.assign(p, { status: 'done', land: wait }); writeJson(dir, p);
      return say('Part 2 passed review at its commit and waits for your yes to land.');
    }
    approvals[key] = { task: I.rename, part: 2, answer: 'yes', commit, verdict: 'PASS', by: 'you', origin: 'dashboard', text: '', at: iso(n === 2 ? now : ago(1)) };
    writeJson(af, { approvals });
    if (n === 2) { Object.assign(p, { status: 'done', land: wait }); writeJson(dir, p); return say('You said yes for that commit: the item leaves Needs you, and the trial merge and the tests run before main moves.'); }
    Object.assign(p, { status: 'done', land: { state: 'landed', commit, merge: commitOf('rename-2-merge'), target: 'main', at: iso(now) } }); writeJson(dir, p);
    return say('Part 2 landed on main.');
  }

  if (flow === 'pause') {
    const dir = path.join(home, 'tasks', I.docs, 'parts', '2', 'status.json');
    const dir3 = path.join(home, 'tasks', I.docs, 'parts', '3', 'status.json');
    const p = readJsonSafe(dir), p3 = readJsonSafe(dir3);
    if (!p || !p3) throw new Error('the docs task is missing: seed the demo again');
    const pause = { rule: 'outside-worktree', reason: 'Asked to delete a folder outside its worktree' };
    const waitOn2 = { status: 'waiting', parked: null, waiting: 'waiting for part 2' };
    const guardPaused = () => {
      Object.assign(p, { status: 'paused', owner: 'slot-3', paused: { since: iso(ago(45)), ...pause }, waiting: `paused (${pause.rule}): ${pause.reason}; only you can re-queue it`, pauses: [], attempts: [work('slot-3', ago(50), ago(45), { outcome: 'paused' })] });
      Object.assign(p3, { status: 'parked', waiting: '', parked: { since: iso(ago(14)), kind: 'pause-wait', question: 'Part 3 of Tidy the docs folder waits on 1 paused part: lift it or cancel the task', reason: 'waiting on paused part 2', ask: null, paused: [2], waitedOn: [2] } });
    };
    if (n === 1) {
      setPaused(home, false, now);
      Object.assign(p, { status: 'running', owner: 'slot-3', paused: null, waiting: '', pauses: [], attempts: [work('slot-3', ago(4))] });
      Object.assign(p3, waitOn2);
      writeJson(dir, p); writeJson(dir3, p3); return say('Nothing is paused: part 2 runs and part 3 waits for it.');
    }
    if (n === 2) {
      setPaused(home, false, now);
      guardPaused();
      writeJson(dir, p); writeJson(dir3, p3); return say('The guard paused part 2 (it asked to delete a folder outside its worktree); part 3, which waits on it, is parked with one line saying so.');
    }
    if (n === 3) {
      guardPaused();
      writeJson(dir, p); writeJson(dir3, p3);
      setPaused(home, true, now);
      return say('You held to pause: no new run starts anywhere, and every page shows who paused and when, with Resume.');
    }
    setPaused(home, false, now);
    Object.assign(p, { status: 'queued', owner: null, paused: null, waiting: 're-queued by you', pauses: [{ since: iso(ago(45)), ...pause, requeued: iso(now), by: 'you' }] });
    Object.assign(p3, waitOn2);
    writeJson(dir, p); writeJson(dir3, p3);
    return say('You resumed, and re-queued part 2: nothing is paused, and part 3 waits for part 2 again.');
  }

  if (flow === 'modes') {
    setPaused(home, false, now);
    if (n === 1) { setMode(home, 'day', now); return say('Day mode is on.'); }
    if (n === 2) { setMode(home, 'night', now); return say('Night mode is on, with project-a and project-b on its saved project list.'); }
    setMode(home, 'vacation', now);
    return say('Away mode is on.');
  }

  if (flow === 'needs-you') {
    const tf = path.join(home, 'tasks', I.library, 'task.json');
    const pf = path.join(home, 'tasks', I.library, 'parts', '2', 'status.json');
    const t = readJsonSafe(tf), p = readJsonSafe(pf);
    if (!t || !p) throw new Error('the library task is missing: seed the demo again');
    if (n === 1) {
      Object.assign(p, { status: 'needs_input', needsInput: { question: 'Which date library should project-a use?', asked: iso(ago(8)), options: ['the small one', 'the full one'] }, replies: [] });
      t.needsInput = true; t.messages = (t.messages || []).filter((m) => m.from !== 'owner');
      writeJson(pf, p); writeJson(tf, t); return say('Part 2 asks which date library to use.');
    }
    if (n === 2) {
      Object.assign(p, { status: 'queued', needsInput: null, replies: [{ text: 'the small one', time: iso(now), by: 'you' }], waiting: 'resumes with your answer' });
      t.needsInput = false; t.messages = [...(t.messages || []).filter((m) => m.from !== 'owner'), { from: 'owner', part: 2, text: 'the small one', time: iso(now) }];
      writeJson(pf, p); writeJson(tf, t); return say('You answered; the item leaves Needs you.');
    }
    // step 3 stands on its own from a fresh seed: the answer is in and the task no longer waits for input
    const answered = p.replies?.length ? p.replies : [{ text: 'the small one', time: iso(now), by: 'you' }];
    Object.assign(p, { status: 'running', needsInput: null, waiting: '', replies: answered, attempts: [...(p.attempts || []).filter((a) => !a.resumed), work('slot-3', now, null, { resumed: true })] });
    if (!(t.messages || []).some((m) => m.from === 'owner')) t.messages = [...(t.messages || []), { from: 'owner', part: 2, text: 'the small one', time: answered[0].time }];
    t.needsInput = false;
    writeJson(pf, p); writeJson(tf, t);
    return say('Part 2 resumes its own session with your answer.');
  }

  if (flow === 'overview') {
    writeLimits(home, now, { held: n === 2 });
    if (n === 3) breakModes(home); else restoreModes(home);
    if (n === 1) return say('No limit holds, and the pause state reads again.');
    if (n === 2) return say('The session limit reads 100 percent: new runs wait for the reset it reported, and the runs card says until when.');
    return say('runtime/modes.json cannot be read: the pause state reads as unknown, and Partwise treats it as paused.');
  }

  // cli: the task the command line files, as the server stores it
  rmTask(home, I.cli);
  if (n === 1) return say('No task yet: run --cli task list (docs/DEMO.md).');
  if (n === 2) { writeTask(home, { id: I.cli, text: 'Add a changelog entry for the date fix', mode: 'fleet', project: 'project-a', status: 'queued', created: iso(now), updated: iso(now) }); return say('The task is in, queued on project-a.'); }
  writeTask(home, { id: I.cli, text: 'Add a changelog entry for the date fix', summaryLine: 'project-a: one changelog line for the date fix', mode: 'fleet', project: 'project-a', status: 'planning', created: iso(ago(1)), updated: iso(now), planner: { status: 'running', seat: 'slot-1', waiting: '' } });
  return say('The planner picks it up.');
}

// the time the home was seeded (its ids are relative to it), or null
export function readSeedTime(home) {
  const j = readJsonSafe(path.join(home, MARKER));
  const t = Date.parse(j?.seededAt || '');
  return Number.isFinite(t) ? t : null;
}
