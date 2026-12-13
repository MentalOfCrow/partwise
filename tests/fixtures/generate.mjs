#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/fixtures/generate.mjs: writes every fixture in tests/fixtures/ from made-up values, with Node built-ins only.
// A small seeded PRNG (mulberry32), one fixed seed per fixture, a fixed made-up base date (2025-06-02 09:00 UTC) and
// the shared made-up names (Project A to F and P, worker-1 and on, the user) give the same bytes on every run and every
// machine: fixed key order, 2-space JSON, LF line endings and a final newline. Nothing here reads the clock, the
// environment, the machine or a path into a fixture.
//
// What it makes (path under tests/fixtures/, then its reader):
//   critic-class-diffs.json          tests/core/critic-class.mjs: numstat diffs with the class each should get
//   critic-verdict-notes.json        tests/core/critic-verdict.mjs: critic verdicts with the judged result wanted
//   revise-limit-reached.json        the revise limit suite in tests/core/: a part at its revise limit, two REVISE
//                                    rounds, and a REVISE then PASS control
//   revise-limit-guard-pause.json    the same suite: a guard pause in the middle of round 2
//   needs-you-rows/task-folders/     tests/core/needs-you.mjs: task and part records with open questions, a land
//                                    approval and guard holds, plus a done and a cancelled task whose rows drop
//   needs-you-api/result-none.md     tests/core/needs-you-api.mjs: a part report whose NEEDS YOU: line says none
//   needs-you-api/result-decision.md tests/core/needs-you-api.mjs: a part report with one NEEDS YOU: question
//   needs-you-api/day-decisions.json tests/core/needs-you-api.mjs: NEEDS YOU: lines of finished parts
//   scheduler/*.json                 tests/sched/scheduler-lite.mjs: limit readings and rests, cold (none), with
//                                    room (fits), near a reset (wait), at a limit (wait-rest) and warm (warm)
// Times in the scheduler states are "+12m" or "-30m": minutes from the reader's own now.
//
//   node tests/fixtures/generate.mjs [--write]   write every fixture (the default)
//   node tests/fixtures/generate.mjs --check     build into a fresh temp folder and compare byte for byte with
//                                                tests/fixtures/; a changed, missing or extra file fails (this file,
//                                                .gitattributes and streamer/ are left out)
//   node tests/fixtures/generate.mjs --list      print the fixture paths
// To change a fixture, edit its builder below, run --write, then --check, and commit the fixtures with this file.
// tests/fixtures/.gitattributes keeps every fixture LF on checkout, so --check holds where git writes CRLF.
// Exit code 0 or 1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWN = new Set(['generate.mjs', '.gitattributes']);   // this script and its line ending rules: no fixtures
const LEFT_OUT = 'streamer/';   // another part's fixtures, never written or judged here

// ---------- the PRNG and made-up values ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const HEX = '0123456789abcdef';
class Gen {
  constructor(seed) { this.next = mulberry32(seed); }
  int(lo, hi) { return lo + Math.floor(this.next() * (hi - lo + 1)); }
  pick(xs) { return xs[this.int(0, xs.length - 1)]; }
  take(xs, k) { const a = [...xs], out = []; while (out.length < k && a.length) out.push(a.splice(this.int(0, a.length - 1), 1)[0]); return out; }
  frac(lo, hi) { return Math.round((lo + this.next() * (hi - lo)) * 100) / 100; }
  // hex with no run of more than 3 digits, so no long number shape appears in a commit id
  hex(n) {
    let s = '', run = 0;
    for (let i = 0; i < n; i++) {
      let c = HEX[this.int(0, 15)];
      if (c <= '9' && run >= 3) c = 'abcdef'[this.int(0, 5)];
      run = c <= '9' ? run + 1 : 0;
      s += c;
    }
    return s;
  }
  // n positive whole numbers that add up to total
  split(total, n) {
    const cuts = new Set();
    while (cuts.size < n - 1) cuts.add(this.int(1, total - 1));
    let prev = 0;
    return [...[...cuts].sort((x, y) => x - y), total].map((x) => { const d = x - prev; prev = x; return d; });
  }
  taskId(ms) { return `${stampOf(ms)}-${this.hex(4)}`; }
}

const BASE = Date.UTC(2025, 5, 2, 9, 0, 0);   // made up: a Monday, 09:00
const MIN = 60000, H = 60 * MIN;
const isoAt = (ms) => new Date(ms).toISOString();
const two = (n) => String(n).padStart(2, '0');
function stampOf(ms) { const d = new Date(ms); return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}`; }

const PROJECTS = ['A', 'B', 'C', 'D', 'E', 'F', 'P'].map((x) => ({ name: `Project ${x}`, slug: `project-${x.toLowerCase()}` }));
const worker = (n) => `worker-${n}`;
const WORDS = ['amber', 'birch', 'cobalt', 'dune', 'ember', 'fern', 'glade', 'harbor', 'iris', 'juniper', 'kelp', 'lumen', 'maple', 'nectar', 'onyx', 'pebble', 'quartz', 'reef', 'sable', 'thistle', 'umber', 'velvet', 'willow', 'yarrow', 'zinnia'];
const NOUNS = ['export button', 'settings page', 'search box', 'upload form', 'status badge', 'sort order', 'empty state', 'retry timer', 'page footer', 'date picker', 'color theme', 'progress bar', 'sidebar list', 'welcome screen'];
const TEST_AREAS = ['core', 'sched', 'server', 'ui'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const pair = (g) => g.take(WORDS, 2).join('-');
const testFile = (g, area = g.pick(TEST_AREAS)) => `tests/${area}/${pair(g)}.mjs`;

// ---------- critic-class-diffs.json ----------
function criticClassDiffs(g) {
  const cases = [];
  const add = (name, rule, numstat, cls, opts = null) => cases.push({ name, rule, numstat, ...(opts ? { opts } : {}), class: cls });
  const docs = () => `docs/${pair(g)}.md`;
  const md = () => `${g.pick(['src', 'examples', 'notes'])}/${g.pick(WORDS)}/${pair(g)}.md`;
  const row = (lines, p) => { const added = g.int(0, lines); return `${added}\t${lines - added}\t${p}`; };
  const rows = (paths, total) => g.split(total, paths.length).map((n, i) => row(n, paths[i]));
  const site = (slug) => ({ repo: `../${slug}-site`, id: `${slug}-site`, branch: `agents/${worker(g.int(1, 9))}/${slug}-site-change`, head: g.hex(40), target: 'main' });
  const docsRows = () => rows([docs()], g.int(2, 40));

  add('one docs file', 'docs-only', rows([docs()], g.int(2, 60)), 'docs-only');
  add('three docs files in different folders', 'docs-only', rows([docs(), md(), 'README.md'], g.int(10, 140)), 'docs-only');
  add('a large docs change: 8 files, 300 lines or more', 'docs-only', rows(Array.from({ length: 8 }, docs), g.int(300, 900)), 'docs-only');
  { const [a, b] = g.take(WORDS, 2); add('a docs rename written with braces', 'docs-only', [`${g.int(0, 9)}\t${g.int(0, 9)}\tdocs/{${a}.md => ${b}.md}`], 'docs-only'); }
  { const [a, b] = g.take(WORDS, 2); add('a docs path in quotes with a space', 'docs-only', [`${g.int(1, 20)}\t${g.int(0, 5)}\t"docs/${a} ${b}.md"`], 'docs-only'); }
  { const [a, b] = g.take(WORDS, 2); add('a docs path with backslashes', 'docs-only', [`${g.int(1, 20)}\t${g.int(0, 5)}\tdocs\\${a}\\${b}.md`], 'docs-only'); }
  add('a docs path that starts with ./', 'docs-only', [`${g.int(1, 20)}\t${g.int(0, 5)}\t./${docs()}`], 'docs-only');

  add('one test file', 'tests-only', rows([testFile(g)], g.int(2, 80)), 'tests-only');
  add('a large tests change: 5 files, 500 lines or more', 'tests-only', rows(Array.from({ length: 5 }, () => testFile(g)), g.int(500, 1200)), 'tests-only');
  { const [a, b] = g.take(WORDS, 2); add('a tests rename written with braces', 'tests-only', [`${g.int(0, 9)}\t${g.int(0, 9)}\ttests/${g.pick(TEST_AREAS)}/{${a}.mjs => ${b}.mjs}`], 'tests-only'); }
  add('a test file in a guard folder', 'security-name', rows([testFile(g, 'guard')], g.int(2, 30)), 'full');

  add('a docs file and a test file, few lines', 'small', rows([docs(), testFile(g)], g.int(4, 60)), 'small');
  add('three files, one line under the line bound (149)', 'small', rows([docs(), testFile(g), testFile(g)], 149), 'small');
  add('three files at the line bound (150)', 'size', rows([docs(), testFile(g), testFile(g)], 150), 'full');
  add('four files, few lines', 'size', rows([docs(), docs(), testFile(g), testFile(g)], g.int(4, 40)), 'full');
  add('five files over the line bound', 'size', rows([docs(), docs(), testFile(g), testFile(g), testFile(g)], g.int(150, 600)), 'full');

  add('the server entry file', 'always-full-name', rows(['tools/hq.mjs'], g.int(1, 9)), 'full');
  add('a docs file and the dispatcher', 'always-full-name', rows([docs(), 'tools/lib/dispatch.mjs'], g.int(2, 20)), 'full');
  add('a hooks file', 'security-name', rows([`tools/hooks/${g.pick(WORDS)}-check.mjs`], g.int(1, 20)), 'full');
  add('a guard file in a source folder', 'security-name', rows([`src/${g.pick(WORDS)}/guard-${g.pick(WORDS)}.mjs`], g.int(1, 20)), 'full');
  add('a docs file whose name says security', 'security-name', rows([`docs/security-${g.pick(WORDS)}.md`], g.int(1, 20)), 'full');

  add('a binary file', 'binary', [`-\t-\tdocs/images/${pair(g)}.png`], 'full');
  add('a binary file after a docs file', 'binary', [...docsRows(), `-\t-\tdocs/images/${pair(g)}.png`], 'full');
  add('a line that is not numstat', 'bad-line', [`${g.pick(WORDS)} ${g.pick(WORDS)} changed`], 'full');
  add('a bad line after a docs file', 'bad-line', [...docsRows(), `${g.int(1, 9)} ${docs()}`], 'full');
  add('no rows at all', 'no-change', [], 'full');
  add('blank lines only', 'no-change', ['', '   '], 'full');

  add('thorough rigor on a docs change', 'rigor', docsRows(), 'full', { rigor: 'thorough' });
  add('quick rigor on a docs change', 'rigor', docsRows(), 'docs-only', { rigor: 'quick' });
  add('a part outside the main repo', 'outside-repo', docsRows(), 'full', { hq: false });
  add('a part with no worktree', 'no-worktree', docsRows(), 'full', { worktree: false });
  add('a steward, merge or QA part', 'full-part', docsRows(), 'full', { fullPart: true });
  add('the retry after a diff-only critic hit its 10-minute end', 'retry', docsRows(), 'full', { retry: true });
  add('evidence still missing after one resume, with its words', 'evidence', docsRows(), 'full', { evidence: `no pass and fail counts for ${testFile(g)}` });
  add('evidence still missing after one resume, no words', 'evidence', docsRows(), 'full', { evidence: true });
  add('work in one project site', 'site', docsRows(), 'full', { site: [site(PROJECTS[1].slug)] });
  add('work in two project sites', 'site', docsRows(), 'full', { site: [site(PROJECTS[1].slug), site(PROJECTS[2].slug)] });
  add('an empty site list on a tests change', 'site', rows([testFile(g)], g.int(2, 40)), 'tests-only', { site: [] });
  return { cases };
}

// ---------- critic-verdict-notes.json ----------
function criticVerdictNotes(g) {
  const [n1, n2, n3, n4] = g.take(NOUNS, 4);
  const proj = g.pick(PROJECTS.slice(0, 6)).name;
  const t1 = testFile(g, 'core'), t2 = testFile(g, 'ui'), t3 = testFile(g, 'server');
  const maxLines = g.int(4, 8);
  const acceptance = [
    `The ${n1} in ${proj} keeps its value after a page reload.`,
    `${t1} passes.`,
    `The ${n2} shows one line of plain copy when the list is empty.`,
    'No file outside the part\'s own files changes.',
    `The final report gives the branch and the head commit in at most ${maxLines} lines.`,
    `The ${n3} opens in under ${g.int(2, 5)} seconds on the sample data.`,
  ];
  const cases = [];
  const add = (name, kind, v, want, extra = {}) => cases.push({ name, source: 'synthetic', kind, v, want, ...extra });
  const pass = g.int(6, 40), failed = g.int(1, 4), shortBy = g.int(2, 5);

  add('a PASS with notes stays PASS', 'pass-through', { verdict: 'PASS', notes: `Every criterion is met; the ${n1} works as asked.`, evidence: '' }, { verdict: 'PASS', demoted: null });
  add('a FAIL stays FAIL', 'pass-through', { verdict: 'FAIL', notes: `The change rewrites the ${n4} in a way a retry will not fix.`, evidence: '' }, { verdict: 'FAIL', demoted: null });
  add('a verdict in lower case with spaces reads as PASS', 'pass-through', { verdict: ' pass ', notes: `The ${n2} reads well.`, evidence: '' }, { verdict: 'PASS', demoted: null });

  add('a hook concern with no evidence stays REVISE', 'concern', { verdict: 'REVISE', notes: `The pre-run hook now exits 0 when its input is bad, so the ${n3} check never runs.`, evidence: '' }, { verdict: 'REVISE', demoted: null });
  add('a weakened test stays REVISE', 'concern', { verdict: 'REVISE', notes: `Two assertions in ${t2} were removed.`, evidence: t2 }, { verdict: 'REVISE', demoted: null });
  add('a suite outside the part changed with no grant stays REVISE', 'concern', { verdict: 'REVISE', notes: `The part edits ${t3}, outside its own files, and the report names no grant for it.`, evidence: t3 }, { verdict: 'REVISE', demoted: null });
  add('a guard concern stays REVISE', 'concern', { verdict: 'REVISE', notes: `The guard now lets a write outside the worktree through when the ${n4} saves.`, evidence: '' }, { verdict: 'REVISE', demoted: null });

  add('a quoted suite count with failures stays REVISE', 'evidence', { verdict: 'REVISE', notes: `The ${n1} test fails after the change.`, evidence: `node ${t1}: ${pass} passed, ${failed} failed` }, { verdict: 'REVISE', demoted: null });
  add('a nonzero exit stays REVISE', 'evidence', { verdict: 'REVISE', notes: 'The dashboard build does not finish.', evidence: `npm run build exited with code ${g.int(1, 2)}` }, { verdict: 'REVISE', demoted: null });
  add('an error name in the output stays REVISE', 'evidence', { verdict: 'REVISE', notes: `Opening the ${n3} throws.`, evidence: `TypeError: cannot read the ${n3} count` }, { verdict: 'REVISE', demoted: null });
  add('an acceptance line not about the report stays REVISE', 'evidence', { verdict: 'REVISE', notes: `The ${n2} shows two lines when the list is empty.`, evidence: 'line 3' }, { verdict: 'REVISE', demoted: null });
  add('criterion 1 named as unmet stays REVISE', 'evidence', { verdict: 'REVISE', notes: `Criterion 1 is not met: the ${n1} forgets its value after a reload.`, evidence: 'line 1' }, { verdict: 'REVISE', demoted: null });

  add('a report over its line cap becomes PASS', 'format-only', { verdict: 'REVISE', notes: `The final report runs ${shortBy} lines past its line cap.`, evidence: '' }, { verdict: 'PASS', demoted: 'format-only' });
  add('a report wording point citing the report line becomes PASS', 'format-only', { verdict: 'REVISE', notes: 'The report should name the branch on its first line.', evidence: 'line 5' }, { verdict: 'PASS', demoted: 'format-only' });
  add('numbered points all about the report become PASS', 'format-only', { verdict: 'REVISE', notes: '1. The report wording is hard to follow. 2. The report layout puts the head commit last.', evidence: '' }, { verdict: 'PASS', demoted: 'format-only' });

  add('a wish with no evidence becomes PASS', 'no evidence', { verdict: 'REVISE', notes: `The ${n4} copy could be clearer.`, evidence: '' }, { verdict: 'PASS', demoted: 'no evidence' });
  add('a line number past the acceptance list becomes PASS', 'no evidence', { verdict: 'REVISE', notes: `The ${n2} looks plain.`, evidence: `line ${acceptance.length + g.int(2, 6)}` }, { verdict: 'PASS', demoted: 'no evidence' });
  add('a line of a named file is no acceptance line', 'no evidence', { verdict: 'REVISE', notes: `The ${n3} could use a shorter label.`, evidence: `src/${g.pick(WORDS)}/${pair(g)}.mjs line ${g.int(3, 40)}` }, { verdict: 'PASS', demoted: 'no evidence' });
  add('a part with no acceptance list has no line to cite', 'no evidence', { verdict: 'REVISE', notes: `The ${n1} could keep its value longer.`, evidence: 'line 1' }, { verdict: 'PASS', demoted: 'no evidence' }, { acceptance: null });

  add('a report point citing a line not about the report stays REVISE', 'evidence', { verdict: 'REVISE', notes: 'The report is hard to follow.', evidence: 'line 2' }, { verdict: 'REVISE', demoted: null });
  add('evidence given as a list is joined and stays REVISE', 'evidence', { verdict: 'REVISE', notes: `The ${n3} test fails.`, evidence: ['line 2', `node ${t1}: ${pass} passed, ${failed} failed`] }, { verdict: 'REVISE', demoted: null }, { evidenceOut: `line 2; node ${t1}: ${pass} passed, ${failed} failed` });
  add('a report point under its own acceptance list becomes PASS', 'format-only', { verdict: 'REVISE', notes: 'The report wording is hard to follow.', evidence: 'line 2' }, { verdict: 'PASS', demoted: 'format-only' },
    { acceptance: [`The ${n4} saves on every change.`, `The report says what changed in at most ${g.int(3, 6)} lines.`] });
  // last, with no draw of its own, so every case above keeps its values
  add('a missing report line becomes PASS', 'format-only', { verdict: 'REVISE', notes: 'The final report leaves out the line that names the head commit.', evidence: '' }, { verdict: 'PASS', demoted: 'format-only' });
  return { acceptance, cases };
}

// ---------- revise-limit-reached.json and revise-limit-guard-pause.json ----------
function verdictOf(g, { round, verdict, notes, evidence, seat, at }) {
  return { round, verdict, notes, evidence, seat, time: isoAt(at), head: g.hex(40) };
}
function reviseLimitReached(g) {
  const p = g.pick(PROJECTS.slice(0, 6));
  const [noun, other] = g.take(NOUNS, 2);
  const [own, critic] = g.take([1, 2, 3, 4, 5, 6, 7, 8, 9], 2).map(worker);
  const t0 = BASE + g.int(10, 50) * MIN;
  const id = g.taskId(t0);
  const test = testFile(g, 'core');
  const title = `Keep the ${noun} value after a reload`;
  const v1 = verdictOf(g, { round: 1, verdict: 'REVISE', notes: `The ${noun} still starts empty after a reload; keep its last value.`, evidence: 'line 1', seat: critic, at: t0 + g.int(30, 50) * MIN });
  const v2 = verdictOf(g, { round: 2, verdict: 'REVISE', notes: `The ${noun} keeps its value now, but ${test} has no case for a reload.`, evidence: 'line 2', seat: critic, at: t0 + g.int(80, 110) * MIN });
  const part = {
    n: 1, title, kind: 'code', status: 'revise-limit', round: 2, maxRounds: 2, owner: own, authors: [own],
    acceptance: [`The ${noun} keeps its value after a reload.`, `${test} covers the reload.`],
    branch: `agents/${own}/${id}-p1`, base: 'main', critic: v2, waiting: 'the critic still wants changes after the last round',
  };
  const c0 = t0 + g.int(5, 9) * MIN;
  const cid = g.taskId(c0);
  const ctest = testFile(g, 'ui');
  const c1 = verdictOf(g, { round: 1, verdict: 'REVISE', notes: `The ${other} hides its label on narrow screens.`, evidence: 'line 1', seat: critic, at: c0 + g.int(30, 50) * MIN });
  const c2 = verdictOf(g, { round: 2, verdict: 'PASS', notes: `The ${other} shows its label on every width, and ${ctest} covers it.`, evidence: '', seat: critic, at: c0 + g.int(80, 110) * MIN });
  const control = {
    task: { id: cid, text: `Show the ${other} label on narrow screens in ${p.name}.`, mode: 'fleet', status: 'done', project: p.slug, by: 'user', created: isoAt(c0) },
    part: { n: 1, title: `Show the ${other} label on narrow screens`, kind: 'code', status: 'done', round: 2, maxRounds: 2, owner: own, authors: [own], acceptance: [`The ${other} shows its label at every width.`], branch: `agents/${own}/${cid}-p1`, base: 'main', critic: c2 },
    verdicts: [c1, c2],
  };
  return {
    task: { id, text: `${title} in ${p.name}, with a test for it.`, mode: 'fleet', status: 'running', project: p.slug, by: 'user', created: isoAt(t0) },
    part,
    verdicts: [v1, v2],
    control,
  };
}
function reviseLimitGuardPause(g) {
  const p = g.pick(PROJECTS.slice(0, 6));
  const noun = g.pick(NOUNS);
  const critic = worker(g.int(1, 9));
  const t0 = BASE + g.int(120, 200) * MIN;
  const test = testFile(g, 'core');
  const size = g.int(2, 9);
  return {
    brief: `Add a ${size} MB size limit to the ${noun} upload in ${p.name}, and a test for it.`,
    verdicts: [
      verdictOf(g, { round: 1, verdict: 'REVISE', notes: `A file over ${size} MB still uploads through the ${noun}.`, evidence: 'line 1', seat: critic, at: t0 + g.int(30, 50) * MIN }),
      verdictOf(g, { round: 2, verdict: 'REVISE', notes: `The limit holds now, but ${test} does not try a file just over it.`, evidence: 'line 2', seat: critic, at: t0 + g.int(90, 120) * MIN }),
    ],
    pause: { rule: 'write-outside', reason: `held a write to <home>/${g.pick(WORDS)}/${pair(g)}.txt, outside the part's worktree` },
    fixPass: `The ${noun} refuses a file just over ${size} MB, and ${test} covers it.`,
  };
}

// ---------- needs-you-rows/task-folders/ ----------
function needsYouRows(g) {
  const files = [];
  const put = (rel, value) => files.push([`task-folders/${rel}`, value]);
  const nouns = g.take(NOUNS, 5);
  const projects = g.take(PROJECTS.slice(0, 6), 5);
  const workers = g.take([1, 2, 3, 4, 5, 6, 7, 8, 9], 5).map(worker);
  let t = BASE + g.int(10, 30) * MIN;
  const next = () => { t += g.int(6, 25) * MIN; return t; };
  const task = (status, i, text, needsInput) => {
    const created = next();
    const id = g.taskId(created);
    put(`${id}/task.json`, { id, text, mode: 'fleet', status, project: projects[i].slug, by: 'user', created: isoAt(created), updated: isoAt(created + g.int(20, 50) * MIN), needsInput, messages: [] });
    return { id, created };
  };
  const part = (id, n, fields) => put(`${id}/parts/${n}/status.json`, { n, title: fields.title, owner: fields.owner, kind: 'code', status: fields.status, round: 1, maxRounds: 2, attempts: [], ...fields.more });

  // an open question
  const q = task('running', 0, `Add a page size choice to the ${nouns[0]} in ${projects[0].name}.`, true);
  const rows = g.pick([25, 50]), rows2 = rows * 2;
  part(q.id, 1, { title: `Page size for the ${nouns[0]}`, owner: workers[0], status: 'needs_input', more: { needsInput: { question: `Which default page size should the ${nouns[0]} use: ${rows} or ${rows2} rows?`, asked: isoAt(q.created + g.int(15, 40) * MIN), seat: workers[0], options: [`${rows} rows`, `${rows2} rows`] } } });
  part(q.id, 2, { title: `Tests for the ${nouns[0]}`, owner: workers[0], status: 'done', more: {} });

  // a land approval: the critic said PASS on the exact head, and landing waits for the user's yes
  const l = task('running', 1, `Tidy the ${nouns[1]} copy in ${projects[1].name}.`, true);
  const head = g.hex(40), branch = `agents/${workers[1]}/${l.id}-p1`;
  part(l.id, 1, { title: `Tidy the ${nouns[1]} copy`, owner: workers[1], status: 'needs_input', more: {
    branch, base: 'main',
    critic: { round: 1, verdict: 'PASS', notes: `The ${nouns[1]} copy reads well.`, evidence: '', seat: workers[2], time: isoAt(l.created + g.int(30, 60) * MIN), head },
    needsInput: { question: `Land part 1 (branch ${branch} at ${head.slice(0, 7)})? Its critic said PASS on that commit.`, asked: isoAt(l.created + g.int(61, 80) * MIN), seat: workers[1], blocked: [{ action: `land ${branch} at ${head}`, reason: 'landing waits for your yes' }] },
  } });

  // a guard hold: the part is paused on a held call
  const h = task('running', 2, `Move the ${nouns[2]} settings into one file in ${projects[2].name}.`, false);
  part(h.id, 1, { title: `One settings file for the ${nouns[2]}`, owner: workers[3], status: 'paused', more: { paused: { since: isoAt(h.created + g.int(10, 30) * MIN), rule: 'write-outside', reason: `held a write to <home>/${g.pick(WORDS)}/${pair(g)}.json, outside the part's worktree` } } });

  // rows that drop: a question of a done task, a guard hold of a cancelled task
  const d = task('done', 3, `Rename the ${nouns[3]} labels in ${projects[3].name}.`, false);
  part(d.id, 1, { title: `Rename the ${nouns[3]} labels`, owner: workers[4], status: 'needs_input', more: { needsInput: { question: `Should the ${nouns[3]} labels use title case?`, asked: isoAt(d.created + g.int(10, 30) * MIN), seat: workers[4] } } });
  const c = task('cancelled', 4, `Try a darker ${nouns[4]} in ${projects[4].name}.`, false);
  part(c.id, 1, { title: `A darker ${nouns[4]}`, owner: workers[2], status: 'paused', more: { paused: { since: isoAt(c.created + g.int(10, 30) * MIN), rule: 'rm-recursive', reason: 'held a recursive delete outside the part\'s worktree' } } });
  return files;
}

// ---------- needs-you-api/ ----------
function resultNone(g) {
  const p = g.pick(PROJECTS.slice(0, 6)), noun = g.pick(NOUNS), test = testFile(g, 'ui');
  return [
    '# Part report',
    '',
    `The ${noun} in ${p.name} now keeps its place when the page reloads.`,
    '',
    `- Changed: src/${g.pick(WORDS)}/${pair(g)}.mjs and ${test}`,
    `- Tests: ${test}: ${g.int(5, 30)} passed, 0 failed`,
    '',
    'NEEDS YOU: none.',
  ];
}
function resultDecision(g) {
  const p = g.pick(PROJECTS.slice(0, 6)), noun = g.pick(NOUNS), [a, b] = g.take(WORDS, 2);
  return [
    '# Part report',
    '',
    `Two layouts for the ${noun} in ${p.name} are drafted: ${a} and ${b}.`,
    '',
    `- Changed: docs/${pair(g)}.md`,
    '',
    `NEEDS YOU: Which layout should the ${noun} use, ${a} or ${b}?`,
    'NEEDS YOU: n/a',
  ];
}
function dayDecisions(g) {
  const parts = {};
  const nouns = g.take(NOUNS, 6);
  const projects = g.take(PROJECTS.slice(0, 6), 5);
  const workers = g.take([1, 2, 3, 4, 5, 6, 7, 8, 9], 5).map(worker);
  const entry = (i, n, ago, lines) => {
    const taskId = g.taskId(BASE - ago - g.int(20, 60) * MIN);
    parts[`${taskId}/${n}`] = { taskId, part: n, seat: workers[i], project: projects[i].slug, finishedAt: isoAt(BASE - ago), lines };
    return taskId;
  };
  const days = g.pick([7, 14]);
  entry(0, 2, g.int(40, 90) * MIN, [`Pick the trial length for the ${nouns[0]}: ${days} or ${days * 2} days?`, `Turn on the new ${nouns[1]} for everyone?`]);
  const tid = g.taskId(BASE - 3 * H);
  entry(1, 1, g.int(30, 70) * MIN, [`Should I land branch agents/${workers[1]}/${tid}-p1 into main now?`]);
  entry(2, 1, g.int(25, 30) * H, [`Keep the old ${nouns[2]} text on the home page?`]);
  entry(3, 1, g.int(20, 50) * MIN, [`Which order should the ${nouns[3]} list use, newest or oldest first?`]);
  entry(4, 1, g.int(5, 15) * MIN, [`Send the ${nouns[4]} note to the ${projects[4].name} list this week?`]);
  return { version: 1, parts };
}

// ---------- scheduler/*.json ----------
const rel = (m) => `${m >= 0 ? '+' : ''}${m}m`;
function reading({ status = 'allowed', type = 'five_hour', util, reset, week, weekReset }) {
  return {
    model: null,
    event: {
      type: 'rate_limit_event',
      rate_limit_info: { status, rateLimitType: type, utilization: util, resetsAt: rel(reset), unifiedWindows: { five_hour: { utilization: util, resetsAt: rel(reset) }, seven_day: { utilization: week, resetsAt: rel(weekReset) } } },
    },
  };
}
const schedNone = () => ({ policy: {}, limits: {}, rests: {} });
function schedFits(g) {
  return {
    policy: {},
    limits: {
      [worker(1)]: [reading({ util: g.frac(0.55, 0.75), reset: g.int(90, 200), week: g.frac(0.1, 0.3), weekReset: g.int(2000, 8000) })],
      [worker(2)]: [reading({ util: g.frac(0.8, 0.9), reset: g.int(4, 9), week: g.frac(0.1, 0.3), weekReset: g.int(2000, 8000) })],
    },
    rests: {},
  };
}
function schedWait(g) {
  return {
    policy: {},
    limits: {
      run: [reading({ status: 'allowed_warning', util: g.frac(0.9, 0.97), reset: g.int(5, 14), week: g.frac(0.2, 0.5), weekReset: g.int(2000, 8000) })],
    },
    rests: {},
  };
}
function schedWaitRest(g) {
  const reset = g.int(5, 14);
  return {
    policy: {},
    limits: {
      [worker(1)]: [reading({ util: g.frac(0.4, 0.6), reset: g.int(100, 200), week: g.frac(0.1, 0.4), weekReset: g.int(2000, 8000) })],
      [worker(2)]: [reading({ status: 'rejected', util: 1, reset, week: g.frac(0.3, 0.6), weekReset: g.int(2000, 8000) })],
    },
    rests: { [worker(2)]: [{ until: rel(reset), reason: 'five_hour limit reached', type: 'five_hour', model: null }] },
  };
}
function schedWarm(g) {
  return {
    policy: {},
    limits: {
      [worker(1)]: [reading({ util: g.frac(0.2, 0.4), reset: g.int(120, 240), week: g.frac(0.1, 0.3), weekReset: g.int(2000, 8000) })],
      [worker(2)]: [reading({ util: g.frac(0.5, 0.7), reset: g.int(30, 90), week: g.frac(0.1, 0.3), weekReset: g.int(2000, 8000) })],
      [worker(3)]: [reading({ status: 'allowed_warning', util: g.frac(0.9, 0.99), reset: -g.int(20, 40), week: g.frac(0.3, 0.6), weekReset: g.int(2000, 8000) })],
    },
    rests: {},
  };
}

// ---------- the fixture table: path, seed, builder ----------
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const text = (lines) => `${lines.join('\n')}\n`;
const FIXTURES = [
  ['critic-class-diffs.json', 0x7a3c0101, (g) => json(criticClassDiffs(g))],
  ['critic-verdict-notes.json', 0x7a3c0202, (g) => json(criticVerdictNotes(g))],
  ['revise-limit-reached.json', 0x7a3c0303, (g) => json(reviseLimitReached(g))],
  ['revise-limit-guard-pause.json', 0x7a3c0404, (g) => json(reviseLimitGuardPause(g))],
  ['needs-you-rows/', 0x7a3c0505, (g) => needsYouRows(g).map(([r, v]) => [r, json(v)])],
  ['needs-you-api/result-none.md', 0x7a3c0606, (g) => text(resultNone(g))],
  ['needs-you-api/result-decision.md', 0x7a3c0707, (g) => text(resultDecision(g))],
  ['needs-you-api/day-decisions.json', 0x7a3c0808, (g) => json(dayDecisions(g))],
  ['scheduler/none.json', 0x7a3c0909, () => json(schedNone())],
  ['scheduler/fits.json', 0x7a3c0a0a, (g) => json(schedFits(g))],
  ['scheduler/wait.json', 0x7a3c0b0b, (g) => json(schedWait(g))],
  ['scheduler/wait-rest.json', 0x7a3c0c0c, (g) => json(schedWaitRest(g))],
  ['scheduler/warm.json', 0x7a3c0d0d, (g) => json(schedWarm(g))],
];

// every fixture file: Map of path under tests/fixtures/ (forward slashes) -> its text
function build() {
  const out = new Map();
  for (const [where, seed, make] of FIXTURES) {
    const made = make(new Gen(seed));
    if (typeof made === 'string') out.set(where, made);
    else for (const [r, body] of made) out.set(`${where}${r}`, body);
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
function writeAll(root, files) {
  let wrote = 0;
  for (const [r, body] of files) {
    const f = path.join(root, ...r.split('/'));
    const want = Buffer.from(body, 'utf8');
    let have = null;
    try { have = fs.readFileSync(f); } catch { /* new file */ }
    if (have && have.equals(want)) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, want);
    wrote++;
  }
  return wrote;
}
// the files under root this script judges: all but this file and the left-out folder
function treeFiles(root) {
  const out = [];
  const walk = (dir, pre) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = `${pre}${e.name}`;
      if (e.isDirectory()) { if (`${r}/` !== LEFT_OUT) walk(path.join(dir, e.name), `${r}/`); }
      else if (!OWN.has(r)) out.push(r);
    }
  };
  walk(root, '');
  return out.sort();
}

function firstDifference(want, got) {
  const built = want.toString('utf8').split('\n');
  const disk = got.toString('utf8').split('\n');
  let i = 0;
  while (i < built.length && built[i] === disk[i]) i++;
  const show = (text) => text === undefined ? '<end of file>' : JSON.stringify(text);
  const a = show(built[i]), b = show(disk[i]);
  // Keep the mismatch visible even when the lines share a long prefix.
  let column = 0;
  while (column < a.length && a[column] === b[column]) column++;
  const start = column < 80 ? 0 : column - 32;
  const clip = (s) => (start ? '...' : '') + s.slice(start, start + 80) + (s.length > start + 80 ? '...' : '');
  return `  line ${i + 1}\n  built: ${clip(a)}\n  disk:  ${clip(b)}`;
}

const args = process.argv.slice(2);
const mode = args.length === 0 ? '--write' : args[0];
if (args.length > 1 || !['--write', '--check', '--list'].includes(mode)) {
  console.log('usage: node tests/fixtures/generate.mjs [--write | --check | --list]');
  process.exit(1);
}
const files = build();
if (mode === '--list') {
  for (const r of files.keys()) console.log(`tests/fixtures/${r}`);
  process.exit(0);
}
if (mode === '--write') {
  const wrote = writeAll(HERE, files);
  const extra = treeFiles(HERE).filter((r) => !files.has(r));
  for (const r of extra) console.log(`extra: tests/fixtures/${r} (no builder makes it; remove it or add a builder)`);
  console.log(`write: ${files.size} fixture files, ${wrote} written, ${files.size - wrote} already equal${extra.length ? `, ${extra.length} extra` : ''}`);
  process.exit(extra.length ? 1 : 0);
}
// --check: build into a fresh temp folder, then compare byte for byte
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fixtures-check-'));
const problems = [];
try {
  writeAll(tmp, files);
  const built = treeFiles(tmp), have = new Set(treeFiles(HERE));
  for (const r of built) {
    if (!have.has(r)) { problems.push(`missing: tests/fixtures/${r}`); continue; }
    const want = fs.readFileSync(path.join(tmp, ...r.split('/'))), got = fs.readFileSync(path.join(HERE, ...r.split('/')));
    if (want.equals(got)) continue;
    const lf = Buffer.from(got.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    const hint = lf.equals(want) ? ' (only CRLF line endings: check it out with LF, for example tests/fixtures/** text eol=lf)' : '';
    problems.push(`changed: tests/fixtures/${r}${hint}\n${firstDifference(want, got)}`);
  }
  for (const r of have) if (!built.includes(r)) problems.push(`extra: tests/fixtures/${r}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const p of problems) console.log(p);
console.log(problems.length ? `check: FAIL, ${problems.length} of ${files.size} fixture files differ` : `check: PASS, ${files.size} fixture files equal their build`);
process.exit(problems.length ? 1 : 0);
