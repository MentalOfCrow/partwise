#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Project labels come from the user's own projects or the folder's own name, never from a list written in
// the dashboard's summary helpers. Pure: imports the view model files only (dashboard/lib/vm/project-labels.js,
// plain-summary.js, console.js) and reads all three as text; no port, no server, no browser, no
// scratch folder, nothing paid. Every project, folder and seat name below is made up.
// Covers:
//   1  the label source: a folder in words ('my-app' reads 'My app'), a worktree's task tail and seat folder left out,
//      config rows ({ id, name, path }) and registry rows ({ id, name, root }) as entries, a row without a name labelled
//      from its folder, a project found by its id, name or folder (the longest word wins), HQ's own folders and Home
//      naming no project, the known list set per source and cleared
//   2  plain-summary.js productOf and the summary lines: a label from config (by folder, id or name), a folder-name
//      fallback for a folder no project names, HQ for Home and HQ's own folder, a worktree seat folder never counting,
//      the title fallback (a code's project tail, a leading '<Project>:'), a configured folder winning over the title,
//      the list the dashboard set (setProjects) read when no list is passed, a project's own name keeping its capital
//   3  console.js projectName: Home, Partwise's own repo, a configured name, else the folder as it is
//   4  no project label or slug of the 'Project A' or 'project-a' kind is written in the helpers that name projects
//   node tests/ui/project-labels.mjs
// Exit code: the number of failures (0 when green).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VM = path.join(ROOT, 'dashboard', 'lib', 'vm');
const load = (f) => import(pathToFileURL(path.join(VM, f)).href);
const L = await load('project-labels.js');
const S = await load('plain-summary.js');
const C = await load('console.js');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const J = (v) => JSON.stringify(v);

// made-up projects in the config shape (config/partwise.example.json) and the registry shape ([{ id, name, root }])
const CONFIG = [
  { id: 'alder', name: 'Alder App', path: 'alder-app', deploysOnMain: false },
  { id: 'birch-web', name: 'Birch Web', path: 'clients/birch', deploysOnMain: true },
  { id: 'cedar-tools', path: 'cedar-tools' },   // no name: its label comes from its folder
];
const REGISTRY = [{ id: 'elm', name: 'Elm Notes', root: 'elm-notes' }];

// ---------- 1 the label source ----------
check('1 folderLabel: a folder name in words', L.folderLabel('my-app') === 'My app' && L.folderLabel('notes_tool') === 'Notes tool' && L.folderLabel('') === '',
  J([L.folderLabel('my-app'), L.folderLabel('notes_tool')]));
check('1 folderLabel: a path reads its last folder, a worktree task tail and a seat folder never count',
  L.folderLabel('C:\\code\\my-app') === 'My app' && L.folderLabel('/home/me/code/my-app/') === 'My app'
    && L.folderName('D:\\data\\worktrees\\worker-8\\my-app-20260101-0900-a1b2-p1') === 'my-app',
  J([L.folderLabel('C:\\code\\my-app'), L.folderName('D:\\data\\worktrees\\worker-8\\my-app-20260101-0900-a1b2-p1')]));
const E = L.projectEntries(CONFIG);
check('1 config rows as entries: the label is the configured name, the words its id, name and folder',
  J(E.map((e) => e.label)) === J(['Alder App', 'Birch Web', 'Cedar tools']) && J(E[0].words) === J(['alder', 'Alder App', 'alder-app']) && E[1].folder === 'birch',
  J(E));
check('1 a configured project without a name reads its folder in words', E[2].label === 'Cedar tools' && E[2].name === '', J(E[2]));
check('1 registry rows (root) and bare ids are entries too', L.projectEntries(REGISTRY)[0].label === 'Elm Notes' && L.projectEntries(['fir-api'])[0].label === 'Fir api',
  J([L.projectEntries(REGISTRY), L.projectEntries(['fir-api'])]));
check('1 a project is found by its id, its name or its folder, any case, inside a path',
  ['alder', 'Alder App', 'alder-app', 'ALDER-APP', 'C:\\code\\alder-app\\web', 'alder_app', 'AlderApp'].every((w) => L.labelOf(w, CONFIG) === 'Alder App'),
  J(['alder', 'Alder App', 'alder-app', 'ALDER-APP', 'C:\\code\\alder-app\\web', 'alder_app', 'AlderApp'].map((w) => L.labelOf(w, CONFIG))));
check('1 a word is found whole: a longer folder that only contains it names no project', L.labelOf('C:\\code\\alderwood', CONFIG) === '' && L.labelOf('C:\\code\\my-birchx', CONFIG) === '',
  J([L.labelOf('C:\\code\\alderwood', CONFIG), L.labelOf('C:\\code\\my-birchx', CONFIG)]));
const MAPLES = [{ id: 'maple', name: 'Maple' }, { id: 'maple-site', name: 'Maple Site' }];
check('1 the longest word found wins; a hyphen ends a word, so a project folder with a suffix still names it',
  L.labelOf('C:\\code\\maple-site', MAPLES) === 'Maple Site' && L.labelOf('C:\\code\\maple-api', MAPLES) === 'Maple',
  J([L.labelOf('C:\\code\\maple-site', MAPLES), L.labelOf('C:\\code\\maple-api', MAPLES)]));
check('1 two rows that share an id, a name or a folder are one project (the first kept)',
  J(L.projectEntries([{ id: 'oak', name: 'Oak' }, { id: 'oak-2', name: 'Other', path: 'oak' }]).map((e) => e.label)) === J(['Oak']),
  J(L.projectEntries([{ id: 'oak', name: 'Oak' }, { id: 'oak-2', name: 'Other', path: 'oak' }])));
check('1 a worktree seat folder never names a project', L.labelOf('D:\\data\\worktrees\\alder\\task-p1', CONFIG) === '', L.labelOf('D:\\data\\worktrees\\alder\\task-p1', CONFIG));
check('1 Home, hq and Partwise\'s own folder name no project; any other folder reads its own name',
  ['', 'Home', 'hq', 'partwise', 'C:\\code\\partwise'].every((w) => L.placeLabel(w, []) === '') && L.placeLabel('C:\\code\\birch-notes', []) === 'Birch notes',
  J(['', 'Home', 'hq', 'partwise', 'C:\\code\\partwise', 'C:\\code\\birch-notes'].map((w) => L.placeLabel(w, []))));
L.setProjects(CONFIG, 'config');
L.setProjects(REGISTRY, 'registry');
const both = L.knownProjects().map((e) => e.label);
L.setProjects([], 'registry');
const one = L.knownProjects().map((e) => e.label);
L.setProjects(null, 'config');
check('1 setProjects keeps one list per source, merged in order; an empty list clears its source',
  J(both) === J(['Alder App', 'Birch Web', 'Cedar tools', 'Elm Notes']) && J(one) === J(['Alder App', 'Birch Web', 'Cedar tools']) && L.knownProjects().length === 0,
  J({ both, one, after: L.knownProjects() }));

// ---------- 2 plain-summary.js ----------
const P = (x, task = null, list = CONFIG) => S.productOf(x, task, list);
check('2 productOf: a label from config, by the project\'s folder, id or name',
  P({ project: 'C:\\code\\alder-app', title: 'Fix the export' }) === 'Alder App' && P({ project: 'alder', title: 'x' }) === 'Alder App'
    && P({ project: 'clients\\birch', title: 'x' }) === 'Birch Web' && P({ cwd: 'C:\\code\\Birch Web', title: 'x' }) === 'Birch Web',
  J([P({ project: 'C:\\code\\alder-app' }), P({ project: 'alder' }), P({ project: 'clients\\birch' }), P({ cwd: 'C:\\code\\Birch Web' })]));
check('2 productOf: a folder no project names reads its own name (the folder-name fallback)',
  P({ project: 'C:\\code\\birch-notes', title: 'Fix the export' }, null, []) === 'Birch notes' && P({ project: 'maple_site', title: 'x' }, null, CONFIG) === 'Maple site',
  J([P({ project: 'C:\\code\\birch-notes' }, null, []), P({ project: 'maple_site' })]));
check('2 productOf: a configured project with no name reads its folder in words', P({ project: 'cedar-tools', title: 'x' }) === 'Cedar tools', P({ project: 'cedar-tools' }));
check('2 productOf: Partwise for Home, hq, Partwise\'s own folder and no project at all',
  ['Home', 'hq', 'partwise', ''].every((w) => P({ project: w, title: 'Fix the export' }) === 'Partwise') && P('Fix the export') === 'Partwise',
  J(['Home', 'hq', 'partwise', ''].map((w) => P({ project: w, title: 'Fix the export' }))));
check('2 productOf: a worktree\'s seat folder never counts, its task folder still names the project',
  P({ cwd: 'D:\\data\\worktrees\\worker-8\\alder-app-20260101-0900-a1b2-p1', title: 'x' }) === 'Alder App' && P({ cwd: 'D:\\data\\worktrees\\alder\\x-20260101-0900-a1b2-p1', title: 'x' }) === 'X',
  J([P({ cwd: 'D:\\data\\worktrees\\worker-8\\alder-app-20260101-0900-a1b2-p1' }), P({ cwd: 'D:\\data\\worktrees\\alder\\x-20260101-0900-a1b2-p1' })]));
check('2 productOf: a part with no project reads its task\'s', P({ title: 'Part 2: tidy the notes' }, { project: 'alder-app', title: 'x' }) === 'Alder App',
  P({ title: 'Part 2: tidy the notes' }, { project: 'alder-app', title: 'x' }));
check('2 productOf title fallback: a code with its project tail, a leading <Project>:, and x\'s own before its task\'s',
  P({ project: 'Home', title: 'Task AB1-alder-app: add the export page' }) === 'Alder App' && P({ project: 'hq', title: 'Birch Web: write the listing' }) === 'Birch Web'
    && P({ project: 'Home', title: 'Birch Web app: write the listing' }) === 'Birch Web' && P({ title: 'Alder App: x' }, { project: 'Home', title: 'Birch Web: y' }) === 'Alder App',
  J([P({ project: 'Home', title: 'Task AB1-alder-app: add the export page' }), P({ project: 'hq', title: 'Birch Web: write the listing' }), P({ title: 'Alder App: x' }, { project: 'Home', title: 'Birch Web: y' })]));
check('2 productOf: a configured folder wins over the title; a title wins over a folder no project names',
  P({ project: 'alder-app', title: 'Birch Web: write the listing' }) === 'Alder App' && P({ project: 'maple-site', title: 'Birch Web: write the listing' }) === 'Birch Web',
  J([P({ project: 'alder-app', title: 'Birch Web: write the listing' }), P({ project: 'maple-site', title: 'Birch Web: write the listing' })]));
check('2 productOf: a title names only projects the user has', P({ project: 'Home', title: 'Task AB1-oak-app: export' }, null, []) === 'Partwise' && P({ project: 'Home', title: 'Oak App: export' }, null, []) === 'Partwise',
  J([P({ project: 'Home', title: 'Task AB1-oak-app: export' }, null, []), P({ project: 'Home', title: 'Oak App: export' }, null, [])]));
const line1 = S.fallbackSummary({ project: 'alder-app', title: 'Task AB1-alder-app: Fix the export button' }, null, CONFIG);
const line2 = S.summaryOf({ project: 'C:\\code\\birch-notes', title: 'Fix the export button' }, null, []);
const line3 = S.summaryOf({ project: 'Home', title: 'Birch Web: write the export guide' }, null, CONFIG);
check('2 the summary line reads the configured name, the code with its project tail leaves whole', line1 === 'Alder App: fixing the export button', line1);
check('2 the summary line reads the folder-name fallback', line2 === 'Birch notes: fixing the export button', line2);
check('2 the summary line reads the title\'s project once, its name not repeated', line3 === 'Birch Web: writing the export guide', line3);
check('2 every line the fallback gives passes its own rules', [line1, line2, line3].every((l) => S.summaryProblems(l).length === 0), J([line1, line2, line3].map(S.summaryProblems)));
const keepCap = S.fallbackSummary({ project: 'Home', title: 'Alder App export fails on big files' }, null, CONFIG);
const lowCap = S.fallbackSummary({ project: 'Home', title: 'Oak export fails on big files' }, null, CONFIG);
check('2 a project of the user\'s keeps its capital after the colon, another word does not', keepCap === 'Partwise: Alder App export fails on big files' && lowCap === 'Partwise: oak export fails on big files', J([keepCap, lowCap]));
L.setProjects(CONFIG, 'config');
const setLine = S.summaryOf({ project: 'alder-app', title: 'Fix the export button' });
const setWhat = S.whatLine('Task AB1-alder-app: one export of the reports page');
L.setProjects([], 'config');
const clearLine = S.summaryOf({ project: 'alder-app', title: 'Fix the export button' });
check('2 with no list passed, the list the dashboard set is read (and a cleared list leaves the folder-name fallback)',
  setLine === 'Alder App: fixing the export button' && setWhat === 'one export of the reports page' && clearLine === 'Alder app: fixing the export button',
  J({ setLine, setWhat, clearLine }));

// ---------- 3 console.js ----------
check('3 projectName: Home, Partwise\'s own repo, a configured name, else the folder as it is',
  C.projectName('Home') === 'Home' && C.projectName('') === 'Home' && C.projectName('partwise') === 'Partwise' && C.projectName('C:\\code\\partwise') === 'Partwise'
    && C.projectName('alder-app', CONFIG) === 'Alder App' && C.projectName('C:\\code\\oak-notes', CONFIG) === 'oak-notes',
  J(['Home', '', 'partwise', 'C:\\code\\partwise'].map((p) => C.projectName(p)).concat([C.projectName('alder-app', CONFIG), C.projectName('C:\\code\\oak-notes', CONFIG)])));
check('3 the console list holds only Home and Partwise\'s own repo', J(C.PROJECTS.map((p) => p.name)) === J(['Home', 'Partwise']), J(C.PROJECTS));

// ---------- 4 nothing written ----------
// a made-up project label ('Project A') or slug ('project-a') in code or a comment would mean a list is back
const LABEL_RE = /\bProject [A-Z]\b|\bproject-[a-z]\b/;
for (const f of ['project-labels.js', 'plain-summary.js', 'console.js']) {
  const hits = fs.readFileSync(path.join(VM, f), 'utf8').split(/\r?\n/).map((l, i) => (LABEL_RE.test(l) ? i + 1 : 0)).filter(Boolean);
  check(`4 dashboard/lib/vm/${f} writes no project label or slug of its own`, hits.length === 0, `lines ${hits.join(', ')}`);
}

console.log(`\nproject-labels: ${pass} passed, ${fail} failed`);
process.exit(Math.min(fail, 255));
