#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Needs you, the core: tools/lib/needs-you.mjs, needs-you-lane.mjs, needs-you-plain.mjs and needs-you-answered.mjs.
// The item model has three kinds (question, guard-hold, land-approval) and nothing else is ever an item. Runs in this
// process on a scratch state folder of its own (HQ_ENV; HQ_REAL_ENV is this worktree; HQ and every other HQ_ variable
// dropped before any import), with made-up values only (Project A and B, worker-1, example.com, task ids of 2026-01-01).
//   A. kinds and ids: KINDS and LANES, laneOf, isItemKind and refOf know the three kinds and nothing else
//   B. who acted: normalizeBy and USER_BY (the user's value as tools/lib/actor.mjs records it)
//   C. each kind from its source state: a question from a part in needs_input, a guard hold from a paused part, a land
//      approval from the land wait land.mjs writes on a part; every item field (by, origin and source included); the
//      order of the list
//   D. the hygiene: every drop reason of the three kinds (answered, approved, denied, part or task done or cancelled,
//      resumed, stopped, commit moved, landed, not waiting) and what stays (a question asked again, a land wait answered
//      for another commit, a land wait of a finished task, an unreadable part)
//   E. the answers on disk: the land approvals store (yes and no recorded against the exact commit) and the guard hold
//      writer (resume and stop as the dispatcher changes a part; 400, 404 and 409 change nothing)
//   F. the words: every line plain (no task id, sha, path, command, file name, rule code, em or en dash), the empty
//      states, the project names, taskWords, a land ask that names its command, and plainText on a branch, a route and
//      a task id no folder has
//   G. the kept outside names still answer: hygiene, needsYouTasks, readDigestCursor, TASKS_LISTED, needsYouData,
//      currentNeedsYou, needsYouNow, nightShipRowsOf, and the dispatcher's five (normalizeBy, noteTask, notePart,
//      registerWaiting, waitingNow)
//   H. cut kinds give no item (below)
//   I. the sources cache the question and guard hold lists read (tools/lib/sources-cache.mjs, 60 task folders of its
//      own): cold and warm read counts, the stats of a warm call, a changed part, a new task folder, a reopened task
//      after the sweep, the dispatcher's memory; sourcesOf (the overview's call) warm, and an answered part leaving it
//   J. the land scan (landWaitsNow, counted by landScanStats, 305 task folders of its own): the cold scan reads each part
//      file of the newest 300 once, a warm call touches nothing, a land change that notePart saw is one walk by stat that
//      reads the changed file only, the same record saved again moves nothing, an older folder is not read
// Cut-kind checks (H): records of kinds outside the three, planted in the scratch state; none gives an item:
//   triage       a triage tier on a question's needsInput (the question stays one plain question, no tier on it)
//   night        a night report with a NEEDS YOU: decision, a night branch stall and a daytime decision
//   deadline     a backlog item whose deadline is at risk (runtime/backlog.json)
//   and          open flags, a held go-live and a failed landing in the merge queue, an unmerged watch go-live, a dead end
//                alert, a seat waiting in its terminal, a parked and a revise-limit part
//   The list then holds exactly the planted question, guard hold and land approval.
// Section I also checks that sourcesOf, warm, builds and serves nothing from a memo (its other sources answer honest
// empties), and section F that plainText reads a task id no folder has in plain words. This file never starts
// tools/hq.mjs; tests/smoke/boot.mjs serves the route.
// Prints PASS or FAIL per check and "<n> passed, <m> failed"; exits 0 only with no FAIL; removes its scratch folder
// (--keep keeps it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const LIVE = [process.env.HQ_ENV, process.env.HQ ? path.join(path.dirname(process.env.HQ), '..') : null].filter(Boolean);
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ny-core-'));
const ENV = path.join(SCRATCH, 'state');
if ([...LIVE, ROOT].some((e) => same(e, ENV))) { console.log('FAIL  the scratch state folder is a real one'); process.exit(1); }
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
fs.mkdirSync(path.join(ENV, 'tasks'), { recursive: true });

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CFG = await mod('tools/lib/config.mjs');
if (!same(CFG.ENV, ENV) || !CFG.IS_SCRATCH) { console.log(`FAIL  the modules read ${CFG.ENV}, not the scratch state folder`); process.exit(1); }
const NY = await mod('tools/lib/needs-you.mjs');
const LANE = await mod('tools/lib/needs-you-lane.mjs');
const PLAIN = await mod('tools/lib/needs-you-plain.mjs');
const ANS = await mod('tools/lib/needs-you-answered.mjs');
const SC = await mod('tools/lib/sources-cache.mjs');
const ACTOR = await mod('tools/lib/actor.mjs');
const API = await mod('tools/lib/api/needs-you.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const J = (v) => JSON.stringify(v);
const eqJ = (a, b) => J(a) === J(b);
const MIN = 60000, H = 60 * MIN;
const NOW = Date.now();
const iso = (t) => new Date(t).toISOString();
// made-up commits, built at run time
const sha = (seed) => seed.repeat(Math.ceil(40 / seed.length)).slice(0, 40);
const C1 = sha('c0ffee12'), C2 = sha('5eed4321'), C3 = sha('0b1e2c3d');
const USER = ACTOR.ACTORS.find((a) => ACTOR.actorText(a) === 'the user');
const HELPER = 'old-helper';   // a made-up name of a cut actor that had a by of its own

const tdir = (id) => path.join(ENV, 'tasks', id);
const pfile = (id, n) => path.join(tdir(id), 'parts', String(n), 'status.json');
function writeJson(f, obj) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj, null, 2)); }
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function task(id, { status = 'running', project = 'project-a', text = 'A made-up task', by } = {}, parts = []) {
  writeJson(path.join(tdir(id), 'task.json'), { id, text, project, status, created: iso(NOW - 3 * H), ...(by !== undefined ? { by } : {}) });
  for (const p of parts) writeJson(pfile(id, p.n), p);
}
const setPart = (id, n, patch) => writeJson(pfile(id, n), { ...readJson(pfile(id, n)), ...patch });
const setTask = (id, patch) => writeJson(path.join(tdir(id), 'task.json'), { ...readJson(path.join(tdir(id), 'task.json')), ...patch });
const fresh = () => { SC.resetSourcesCache(); NY.resetWaiting(); API.resetNeedsYouCache(); };
const wipe = () => { for (const d of ['tasks', 'runtime', 'comms', 'context']) fs.rmSync(path.join(ENV, d), { recursive: true, force: true }); fs.mkdirSync(path.join(ENV, 'tasks'), { recursive: true }); fresh(); };
const ask = (question, asked, more = {}) => ({ question, asked: iso(asked), ...more });
const landRec = (commit, more = {}) => ({ state: 'waiting', commit, verdict: 'PASS', since: iso(NOW - 10 * MIN), branch: 'agents/worker-1/csv-export', target: 'main', ...more });
const registry = () => writeJson(path.join(ENV, 'context', 'projects.json'), { projects: [{ id: 'project-a', name: 'Project A', root: 'project-a', repo: true }, { id: 'project-b', name: 'project-b (Project B)', root: 'project-b', repo: true }] });

const T1 = '20260101-0900-a1b2', T2 = '20260101-0910-b2c3', T3 = '20260101-0920-c3d4', T4 = '20260101-0930-d4e5';
const T5 = '20260101-0940-e5f6', T6 = '20260101-0950-f6a7', T7 = '20260101-1000-a7b8', T8 = '20260101-1010-b8c9';

try {
  // ---------- A. kinds and ids ----------
  check('KINDS is question, guard-hold, land-approval, in that order', eqJ(LANE.KINDS, ['question', 'guard-hold', 'land-approval']) && NY.KINDS === LANE.KINDS, J(LANE.KINDS));
  check('LANES maps each kind to its list', eqJ(LANE.LANES, { question: 'questions', 'guard-hold': 'guardHolds', 'land-approval': 'landApprovals' }), J(LANE.LANES));
  const CUT_KINDS = ['decision', 'go-live', 'golive', 'deadline', 'stall', 'board', 'terminal', 'flag', 'notice', 'night-ship', 'night', 'land-held', 'land-failed', 'land-wait', 'triage-question', 'pause-wait', 'dead-end', 'ask-once'];
  check('laneOf and isItemKind know no cut kind', CUT_KINDS.every((k) => LANE.laneOf({ kind: k, id: 'x' }) === null && !LANE.isItemKind(k)) && LANE.laneOf(null) === null, CUT_KINDS.filter((k) => LANE.laneOf({ kind: k }) !== null).join(', '));
  check('laneOf and kindRank on the three kinds', LANE.laneOf({ kind: 'question' }) === 'questions' && LANE.laneOf({ kind: 'land-approval' }) === 'landApprovals' && LANE.kindRank('question') < LANE.kindRank('guard-hold') && LANE.kindRank('guard-hold') < LANE.kindRank('land-approval') && LANE.kindRank('stall') === Infinity);
  check('nightShipRowsOf is an honest empty for a branch stall', eqJ(LANE.nightShipRowsOf({ kind: 'night-ship', key: 'night-ship:products', rows: [{ branch: 'night/2026-01-01-a1b2', repo: 'project-a', head: C1 }] }), []) && eqJ(LANE.nightShipRowsOf(), []));
  check('the ids', NY.questionId(T1, 2) === `${T1}/2` && NY.holdId(T1, '3') === `hold:${T1}/3` && NY.landId(T1, 4, C1) === `land:${T1}/4@${C1.slice(0, 12)}`);
  check('refOf reads each id back', eqJ(NY.refOf(`${T1}/2`), { kind: 'question', task: T1, part: 2, commit12: null }) && eqJ(NY.refOf(`hold:${T1}/3`), { kind: 'guard-hold', task: T1, part: 3, commit12: null })
    && eqJ(NY.refOf(NY.landId(T1, 4, C1)), { kind: 'land-approval', task: T1, part: 4, commit12: C1.slice(0, 12) }), J(NY.refOf(NY.landId(T1, 4, C1))));
  const cutIds = [`mq:mq-${T1}-p1`, `golive:${T1}/1:${C1.slice(0, 12)}`, `day:${T1}/1:abcd1234`, `night:2026-01-01:${T1}/1:abcd1234`, `pause-wait:${T1}/2`, 'dead-end:revise-limit-1', 'ask-once:ask-1', 'SK-001', 'F-TEST1', 'worker-3', `night-ship:products:project-a:night/2026-01-01@${C1.slice(0, 12)}`, `land:${T1}/1@short`];
  check('refOf knows no cut id', cutIds.every((id) => NY.refOf(id) === null), cutIds.filter((id) => NY.refOf(id) !== null).join(', '));
  check('refOf refuses an item whose kind does not match its id', NY.refOf({ kind: 'guard-hold', id: `${T1}/2` }) === null && NY.refOf({ kind: 'question', id: `${T1}/2` })?.kind === 'question');

  // ---------- B. who acted ----------
  check('USER_BY is the user as actor.mjs records it', typeof USER === 'string' && NY.USER_BY === USER, String(NY.USER_BY));
  check('BY_VALUES are the user, main, seat and hq', eqJ(NY.BY_VALUES, [USER, 'main', 'seat', 'hq']), J(NY.BY_VALUES));
  check('no name is the user', eqJ(NY.normalizeBy(''), { by: USER, origin: null }) && eqJ(NY.normalizeBy(null), { by: USER, origin: null }) && eqJ(NY.normalizeBy(USER), { by: USER, origin: null }));
  check('main, hq and a seat', eqJ(NY.normalizeBy('Main'), { by: 'main', origin: 'Main' }) && eqJ(NY.normalizeBy('hq:land'), { by: 'hq', origin: 'hq:land' }) && eqJ(NY.normalizeBy('worker-7'), { by: 'seat', origin: 'worker-7' }) && eqJ(NY.normalizeBy('slot-3'), { by: 'seat', origin: 'slot-3' }));
  check('the cut actors are no by of their own: two made-up helpers read as main with their name kept', eqJ(NY.normalizeBy('helper-c'), { by: 'main', origin: 'helper-c' }) && eqJ(NY.normalizeBy(HELPER), { by: 'main', origin: HELPER }) && !NY.BY_VALUES.includes('helper-c') && !NY.BY_VALUES.includes(HELPER));

  // ---------- C. each kind from its source state ----------
  registry();
  task(T1, { project: 'project-a', text: 'Add a CSV export\nwith the long brief' }, [
    { n: 1, title: 'Add the CSV export button', status: 'needs_input', owner: 'worker-1', needsInput: ask('Should the export keep the old column names? The new ones read better.', NOW - 30 * MIN, { options: ['Keep them', 'Rename them'] }), replies: [] },
    { n: 2, title: 'Write the export docs', status: 'running', owner: 'worker-2' },
  ]);
  task(T2, { project: 'project-b', by: 'main' }, [
    { n: 1, title: 'Tidy the release notes', status: 'paused', owner: 'worker-2', paused: { since: iso(NOW - 20 * MIN), rule: 'push-guard', reason: 'A seat tried to run git push origin agents/worker-2/notes from C:\\work\\project-b\\notes.md' } },
  ]);
  task(T3, { status: 'done', project: 'project-a' }, [
    { n: 1, title: 'Fix the date filter', status: 'done', owner: 'worker-1', critic: { verdict: 'PASS', head: C1 }, land: landRec(C1) },
  ]);
  task(T4, {}, [
    { n: 1, title: 'Queued work', status: 'queued' },
    { n: 2, title: 'Done, nothing to land', status: 'done' },
    { n: 3, title: 'Landed already', status: 'done', land: landRec(C2, { state: 'landed' }) },
    { n: 4, title: 'Critic said revise', status: 'done', land: landRec(C2, { verdict: 'REVISE' }) },
    { n: 5, title: 'Short commit', status: 'done', land: landRec('abc1234') },
    { n: 6, title: 'Cancelled with a wait', status: 'cancelled', land: landRec(C3) },
  ]);
  fresh();
  const waiting = NY.waitingNow({ now: NOW });
  check('C1 waitingNow holds the question and the paused part only', eqJ(waiting.map((w) => `${w.task.id}/${w.part.n}`).sort(), [`${T1}/1`, `${T2}/1`]), J(waiting.map((w) => `${w.task.id}/${w.part.n}`)));
  const lands = NY.landWaitsNow();
  check('landWaitsNow holds the one real land wait (a finished task keeps it)', lands.length === 1 && lands[0].task.id === T3 && lands[0].part.n === 1 && lands[0].part.land.commit === C1, J(lands.map((l) => `${l.task.id}/${l.part.n}`)));
  check('landWaitOf reads land.mjs\'s record and nothing else', NY.landWaitOf({ land: landRec(C1) })?.commit === C1 && NY.landWaitOf({ land: landRec(C1.toUpperCase()) })?.commit === C1
    && NY.landWaitOf({ land: landRec(C1, { state: 'landed' }) }) === null && NY.landWaitOf({ land: landRec(C1, { verdict: 'REVISE' }) }) === null
    && NY.landWaitOf({ land: landRec('abc1234') }) === null && NY.landWaitOf({ land: { state: 'waiting', verdict: 'PASS' } }) === null && NY.landWaitOf({}) === null);
  let items = await NY.currentNeedsYou();
  const q = items.find((it) => it.kind === 'question'), g = items.find((it) => it.kind === 'guard-hold'), l = items.find((it) => it.kind === 'land-approval');
  check('three items, one per kind, in the order question, guard hold, land approval', eqJ(items.map((it) => it.id), [`${T1}/1`, `hold:${T2}/1`, NY.landId(T3, 1, C1)]), J(items.map((it) => it.id)));
  const FIELDS = ['id', 'kind', 'task', 'part', 'title', 'line', 'since'];
  check('every item carries id, kind, task, part, title, line and since', items.every((it) => FIELDS.every((f) => it[f] !== undefined && it[f] !== null && it[f] !== '')), J(items.map((it) => FIELDS.filter((f) => it[f] === undefined || it[f] === null || it[f] === ''))));
  check('the question: its task, part, title, ask, options and since', q && q.task === T1 && q.part === 1 && q.title === 'Add the CSV export button' && q.since === iso(NOW - 30 * MIN) && q.at === q.since
    && q.question.startsWith('Should the export keep') && eqJ(q.options, ['Keep them', 'Rename them']) && eqJ(q.actions, ['answer']) && q.seat === 'worker-1' && q.project === 'project-a' && q.lane === 'user', J(q));
  check('the question line: the project first, then one question', q?.line === 'Project A: should the export keep the old column names? (the new ones read better)', q?.line);
  check('the guard hold: rule, reason, since, resume or stop', g && g.task === T2 && g.part === 1 && g.rule === 'push-guard' && g.reason.includes('git push') && g.since === iso(NOW - 20 * MIN) && eqJ(g.actions, ['resume', 'stop']) && g.by === 'main', J(g));
  check('the guard hold line is plain and asks resume or stop', g?.line.startsWith('Project B: the guard paused "Tidy the release notes"') && g.line.endsWith('Resume or stop?') && PLAIN.plainProblems(g.line).length === 0, g?.line);
  check('the land approval: commit, verdict, branch, target, since, yes or no', l && l.task === T3 && l.part === 1 && l.commit === C1 && l.verdict === 'PASS' && l.branch === 'agents/worker-1/csv-export' && l.target === 'main' && l.since === iso(NOW - 10 * MIN) && eqJ(l.actions, ['yes', 'no']), J(l));
  check('the land approval line is plain and names no commit', l?.line === 'Project A: "Fix the date filter" passed review. Land it?' && !l.line.includes(C1.slice(0, 7)), l?.line);
  check('every line is plain', items.every((it) => PLAIN.plainProblems(it.line).length === 0), J(items.map((it) => [it.line, PLAIN.plainProblems(it.line)])));
  check('details carry the task and part for the Inbox', items.every((it) => it.details.taskId === it.task && it.details.partId === it.part && it.details.stuck === false && it.details.links[0]?.href === `#/tasks/${it.task}`), J(items.map((it) => it.details)));
  // who made the task (by, origin) and where the ask came from (source; details.source is the needsInput's own)
  const T12 = '20260101-1050-f2a3', T13 = '20260101-1055-a3b4';
  task(T12, { project: 'project-b', by: 'worker-7' }, [{ n: 1, title: 'Pick the chart colours', status: 'needs_input', owner: 'worker-7', needsInput: ask('Blue or green for the chart?', NOW - 8 * MIN, { source: 'marker' }) }]);
  task(T13, { project: 'project-b', by: 'hq:land' }, [{ n: 1, title: 'Name the export file', status: 'needs_input', owner: 'worker-2', needsInput: ask('Keep the date in the file name?', NOW - 7 * MIN, { source: 'heuristic' }) }]);
  setTask(T13, { actor: 'main' });
  fresh();
  const more = await NY.currentNeedsYou();
  const q12 = more.find((it) => it.id === `${T12}/1`), q13 = more.find((it) => it.id === `${T13}/1`);
  check('a question keeps who made its task: a seat-made task reads by seat with origin worker-7, a task with no by is the user\'s (origin null), main\'s reads main', q12?.by === 'seat' && q12.origin === 'worker-7' && q.by === USER && q.origin === null && g.by === 'main' && g.origin === null && l.by === USER && l.origin === null, J({ q12: q12 && [q12.by, q12.origin], q: [q.by, q.origin], g: [g.by, g.origin], l: [l.by, l.origin] }));
  check('a task with an actor reads that actor as by and keeps its raw by as origin', q13?.by === 'main' && q13.origin === 'hq:land', J(q13 && [q13.by, q13.origin]));
  check('source is dispatch on every item; details.source is the ask\'s own (marker, heuristic, or null for none)', [...items, ...more].every((it) => it.source === 'dispatch') && q12?.details.source === 'marker' && q13?.details.source === 'heuristic' && q.details.source === null, J(more.map((it) => [it.id, it.source, it.details.source])));

  // ---------- D. the hygiene ----------
  const qi = (id, n, since) => ({ kind: 'question', id: `${id}/${n}`, since: iso(since) });
  task(T5, {}, [
    { n: 1, title: 'answered', status: 'needs_input', needsInput: ask('Keep it?', NOW - 40 * MIN), replies: [{ decision: 'answer', text: 'yes', time: iso(NOW - 35 * MIN), by: USER }] },
    { n: 2, title: 'approved', status: 'queued', needsInput: null, replies: [{ decision: 'approve', time: iso(NOW - 35 * MIN), by: USER }] },
    { n: 3, title: 'denied', status: 'queued', needsInput: null, replies: [{ decision: 'deny', time: iso(NOW - 35 * MIN), by: USER }] },
    { n: 4, title: 'moved on', status: 'queued', needsInput: null, replies: [] },
    { n: 5, title: 'done', status: 'done' },
    { n: 6, title: 'cancelled', status: 'cancelled' },
    { n: 7, title: 'asked again', status: 'needs_input', needsInput: ask('And now?', NOW - 5 * MIN), replies: [{ decision: 'answer', time: iso(NOW - 35 * MIN), by: USER }] },
  ]);
  const d = (it) => NY.dropReason(it);
  check('a question with a reply after it was asked is answered', d(qi(T5, 1, NOW - 40 * MIN)) === 'answered', d(qi(T5, 1, NOW - 40 * MIN)));
  check('an approve reply is approved, a deny reply denied', d(qi(T5, 2, NOW - 40 * MIN)) === 'approved' && d(qi(T5, 3, NOW - 40 * MIN)) === 'denied', `${d(qi(T5, 2, NOW - 40 * MIN))} ${d(qi(T5, 3, NOW - 40 * MIN))}`);
  check('a part that no longer waits is answered', d(qi(T5, 4, NOW - 40 * MIN)) === 'answered');
  check('a done or cancelled part', d(qi(T5, 5, NOW - 40 * MIN)) === 'part-done' && d(qi(T5, 6, NOW - 40 * MIN)) === 'part-cancelled');
  check('a question asked again after an older reply stays', d(qi(T5, 7, NOW - 5 * MIN)) === null);
  check('a part that cannot be read keeps its item', d(qi(T5, 9, NOW)) === null && d({ kind: 'question', id: 'nonsense' }) === null);
  task(T6, { status: 'cancelled' }, [{ n: 1, title: 'q', status: 'needs_input', needsInput: ask('Q?', NOW - MIN) }]);
  task(T7, { status: 'done' }, [{ n: 1, title: 'q', status: 'needs_input', needsInput: ask('Q?', NOW - MIN) }]);
  check('a question of a cancelled or done task', d(qi(T6, 1, NOW - MIN)) === 'task-cancelled' && d(qi(T7, 1, NOW - MIN)) === 'task-done');
  const pausedRec = { since: iso(NOW - 15 * MIN), rule: 'money-guard', reason: 'A seat tried to open a settings page' };
  task(T8, {}, [
    { n: 1, title: 'still paused', status: 'paused', paused: pausedRec },
    { n: 2, title: 'resumed', status: 'queued', paused: null, pauses: [{ ...pausedRec, requeued: iso(NOW - MIN), by: USER }] },
    { n: 3, title: 'stopped', status: 'cancelled', paused: null, pauses: [{ ...pausedRec, stopped: iso(NOW - MIN), by: 'main' }] },
    { n: 4, title: 'running again', status: 'running', paused: null },
  ]);
  const hi = (id, n) => ({ kind: 'guard-hold', id: `hold:${id}/${n}` });
  check('a guard hold stays while its part is paused', d(hi(T8, 1)) === null);
  check('a resumed hold is resumed, a stopped one stopped, a running part resumed', d(hi(T8, 2)) === 'resumed' && d(hi(T8, 3)) === 'stopped' && d(hi(T8, 4)) === 'resumed', `${d(hi(T8, 2))} ${d(hi(T8, 3))} ${d(hi(T8, 4))}`);
  const T9 = '20260101-1020-c9d0';
  task(T9, { status: 'failed' }, [{ n: 1, title: 'paused in a failed task', status: 'paused', paused: pausedRec }]);
  check('a hold whose task ended', d(hi(T9, 1)) === 'task-failed', d(hi(T9, 1)));
  const T10 = '20260101-1030-d0e1';
  task(T10, { status: 'done' }, [
    { n: 1, title: 'waits', status: 'done', land: landRec(C1) },
    { n: 2, title: 'moved', status: 'done', land: landRec(C2) },
    { n: 3, title: 'landed', status: 'done', land: landRec(C1, { state: 'landed' }) },
    { n: 4, title: 'no land record', status: 'done' },
    { n: 5, title: 'cancelled', status: 'cancelled', land: landRec(C1) },
  ]);
  const li = (id, n, c) => ({ kind: 'land-approval', id: NY.landId(id, n, c), commit: c });
  check('a land wait of a finished task stays', d(li(T10, 1, C1)) === null);
  check('a land wait whose commit moved', d(li(T10, 2, C1)) === 'commit-moved' && d({ kind: 'land-approval', id: NY.landId(T10, 2, C1) }) === 'commit-moved');
  check('landed, no record and cancelled', d(li(T10, 3, C1)) === 'land-landed' && d(li(T10, 4, C1)) === 'not-waiting' && d(li(T10, 5, C1)) === 'part-cancelled', `${d(li(T10, 3, C1))} ${d(li(T10, 4, C1))} ${d(li(T10, 5, C1))}`);
  const h = NY.hygiene([{ item: qi(T5, 1, NOW - 40 * MIN) }, { item: qi(T5, 7, NOW - 5 * MIN) }, { item: { kind: 'stall', id: 'hold:x' } }, { item: { kind: 'board', id: 'SK-001' } }]);
  check('hygiene drops an answered question and keeps the rest as it came', eqJ(h.kept.map((x) => x.id), [`${T5}/7`, 'hold:x', 'SK-001']) && h.dropped.length === 1 && h.dropped[0].reason === 'answered', J(h));

  // ---------- E. the answers on disk ----------
  const AF = ANS.landApprovalsFile();
  check('the store is runtime/land-approvals.json of the state folder', same(AF, path.join(ENV, 'runtime', 'land-approvals.json')), AF);
  const rec = ANS.writeLandApproval({ task: T10, part: 1, answer: 'yes', commit: C1, verdict: 'PASS', by: USER, text: 'ship it' }, { now: NOW });
  const onDisk = readJson(AF);
  check('a yes is recorded against the exact commit', rec.answer === 'yes' && rec.commit === C1 && onDisk?.version === 1 && onDisk.approvals[`${T10}/1`]?.commit === C1 && onDisk.approvals[`${T10}/1`]?.by === USER, J(onDisk));
  check('landApprovalOf: the record, only for its own commit', NY.landApprovalOf(T10, 1)?.answer === 'yes' && NY.landApprovalOf(T10, 1, { commit: C1 })?.answer === 'yes' && NY.landApprovalOf(T10, 1, { commit: C2 }) === null && NY.landApprovalOf(T10, 2) === null);
  check('the hygiene reads it: approved', d(li(T10, 1, C1)) === 'approved');
  ANS.writeLandApproval({ task: T10, part: 1, answer: 'no', commit: C1, verdict: 'PASS', by: 'main' }, { now: NOW + 1000 });
  check('a no replaces it (the newest answer wins) and reads denied', NY.landApprovalOf(T10, 1)?.answer === 'no' && d(li(T10, 1, C1)) === 'denied');
  const bad = [{ task: 'x', part: 1, answer: 'yes', commit: C1 }, { task: T10, part: 1, answer: 'maybe', commit: C1 }, { task: T10, part: 1, answer: 'yes', commit: 'abc1234' }, { task: T10, part: 0, answer: 'yes', commit: C1 }];
  check('a bad approval is refused and nothing changes', bad.every((b) => { try { ANS.writeLandApproval(b); return false; } catch { return true; } }) && NY.landApprovalOf(T10, 1)?.answer === 'no');
  const raw = readJson(AF); raw.approvals[`${T10}/3`] = { task: T10, part: 3, answer: 'yes', commit: 'short' }; writeJson(AF, raw);
  check('readLandApprovals leaves a broken record out', NY.landApprovalOf(T10, 3) === null && NY.landApprovalOf(T10, 1)?.answer === 'no');
  const T11 = '20260101-1040-e1f2';
  task(T11, {}, [{ n: 1, title: 'resume me', status: 'paused', paused: pausedRec, pauses: [] }, { n: 2, title: 'stop me', status: 'paused', paused: pausedRec }]);
  const r1 = ANS.answerHold({ task: T11, n: 1, decision: 'resume', by: USER, now: NOW });
  const p1 = readJson(pfile(T11, 1));
  check('resume puts the part back in the queue as requeuePart does', r1.ok && p1.status === 'queued' && p1.paused === null && p1.waiting === 're-queued by the user' && p1.seatWaitSince === null
    && p1.pauses.at(-1)?.rule === 'money-guard' && p1.pauses.at(-1)?.requeued === iso(NOW) && p1.pauses.at(-1)?.by === USER, J(p1));
  const r2 = ANS.answerHold({ task: T11, n: 2, decision: 'stop', by: 'main', byWords: 'main', text: 'not worth it', now: NOW });
  const p2 = readJson(pfile(T11, 2));
  check('stop cancels the part and keeps the pause with stopped, by and the note', r2.ok && p2.status === 'cancelled' && p2.paused === null && p2.pauses.at(-1)?.stopped === iso(NOW) && p2.pauses.at(-1)?.by === 'main' && p2.pauses.at(-1)?.note === 'not worth it' && p2.waiting === 'stopped by main after a guard hold', J(p2));
  const again = ANS.answerHold({ task: T11, n: 1, decision: 'resume', by: USER });
  const before = fs.readFileSync(pfile(T11, 1), 'utf8');
  check('a part no longer paused is 409, unchanged', !again.ok && again.status === 409 && fs.readFileSync(pfile(T11, 1), 'utf8') === before, J(again));
  check('no such part is 404, a bad decision 400', ANS.answerHold({ task: T11, n: 9, decision: 'resume' }).status === 404 && ANS.answerHold({ task: 'nope', n: 1, decision: 'stop' }).status === 404 && ANS.answerHold({ task: T11, n: 1, decision: 'later' }).status === 400);
  check('a hold whose task ended is 409', ANS.answerHold({ task: T9, n: 1, decision: 'resume', by: USER }).status === 409 && readJson(pfile(T9, 1)).status === 'paused');
  check('replyAfter takes the newest reply at or after the ask', ANS.replyAfter(readJson(pfile(T5, 1)), Date.parse(iso(NOW - 40 * MIN)))?.text === 'yes' && ANS.replyAfter(readJson(pfile(T5, 7)), Date.parse(iso(NOW - 5 * MIN))) === null);
  check('answeredBy per kind', ANS.answeredBy('question', readJson(pfile(T5, 1))) === USER && ANS.answeredBy('guard-hold', p2) === 'main' && ANS.answeredBy('land-approval', null, NY.landApprovalOf(T10, 1)) === 'main');

  // ---------- F. the words ----------
  const NOISY = [
    `May I run git push origin agents/worker-1/x for task ${T1} part 2? It is blocked.`,
    `Bash was blocked: npm run build -- --watch. Should I try again?`,
    `Can I edit C:\\work\\project-a\\src\\export.ts at head ${C1.slice(0, 8)}? See https://example.com/notes`,
    `Is POST /api/v2/needs-you/ack fine for ${T1}/3, or should notes.md change?`,
  ];
  const lines = [...NOISY.map((text) => PLAIN.questionLine({ name: 'Project A', text })), ...NOISY.map((text) => PLAIN.questionLine({ text })),
    PLAIN.landLine({ name: 'Project A', title: `Fix C:\\work\\a.ts at ${C2.slice(0, 9)}` }), PLAIN.landLine({ title: '' }),
    ...NOISY.map((reason) => PLAIN.holdLine({ name: 'Project B', title: 'Tidy notes.md', reason })), PLAIN.holdLine({ title: 'x' })];
  check('F1 every line is plain whatever the input holds', lines.every((s) => s && PLAIN.plainProblems(s).length === 0), J(lines.filter((s) => !s || PLAIN.plainProblems(s).length).map((s) => [s, PLAIN.plainProblems(s)])));
  check('F2 a command ask reads as its intent', PLAIN.questionLine({ name: 'Project A', text: NOISY[0] }) === 'Project A: can it push its branch?', PLAIN.questionLine({ name: 'Project A', text: NOISY[0] }));
  check('F3 a line is one question of at most QUESTION_MAX characters', PLAIN.questionLine({ name: 'Project A', text: `${'Very long words here '.repeat(30)}?` }).length <= PLAIN.QUESTION_MAX && PLAIN.questionLine({ text: '' }) === 'What should happen next?');
  check('F4 the land and hold lines', PLAIN.landLine({ title: '' }) === 'This work passed review. Land it?' && PLAIN.holdLine({ title: 'x' }) === 'The guard paused a part and did not say why. Resume or stop?' && PLAIN.holdLine({ name: 'Project B', title: 'Tidy notes', reason: 'A seat tried to open a settings page.' }) === 'Project B: the guard paused "Tidy notes" (a seat tried to open a settings page). Resume or stop?', `${PLAIN.holdLine({ title: 'x' })} | ${PLAIN.holdLine({ name: 'Project B', title: 'Tidy notes', reason: 'A seat tried to open a settings page.' })}`);
  const E = PLAIN.EMPTY;
  check('F5 the empty states: one line each, plain, no dash, all different', ['all', 'questions', 'guardHolds', 'landApprovals'].every((k) => typeof E[k] === 'string' && E[k].length > 10 && PLAIN.plainProblems(E[k]).length === 0) && new Set(Object.values(E)).size === 4, J(E));
  check('F6 project names: the registry name, its alias, the id in words', PLAIN.projectWords('project-a', new Map([['project-a', 'Project A']])) === 'Project A' && PLAIN.projectWords('project-b', new Map([['project-b', 'project-b (Project B)']])) === 'Project B' && PLAIN.projectWords('project-c') === 'Project C' && PLAIN.projectWords('') === '');
  check('F7 plainProblems catches each thing a line must not carry', ['a task id', 'a sha', 'a file name', 'an em or en dash', 'a rule code'].every((p, i) => PLAIN.plainProblems([`see ${T1}`, `head ${C3.slice(0, 9)}`, 'open notes.md', `one \u2013 two`, 'rule push-guard'][i]).includes(p)));
  check('F8 plainText cuts paths, commands, routes, branches and ids whole', PLAIN.plainText(`Run node tools/x.mjs on agents/worker-1/y for ${T1}/2 via GET /api/v2/needs-you`) === 'Run a command', PLAIN.plainText(`Run node tools/x.mjs on agents/worker-1/y for ${T1}/2 via GET /api/v2/needs-you`));
  check('F9 taskWords: a title as a short quoted name (no quotes, ids or file names, at most 50 characters at a word); nothing for no words', PLAIN.taskWords('Fix "the" lanes in tools\\lib\\x.mjs.') === 'Fix the lanes in a file' && PLAIN.taskWords('a'.repeat(3) + ' ' + 'word '.repeat(20)).length <= PLAIN.NAME_MAX && PLAIN.NAME_MAX === 50 && PLAIN.taskWords('').length === 0 && PLAIN.taskWords('node tools/hq.mjs up') === '', J([PLAIN.taskWords('Fix "the" lanes in tools\\lib\\x.mjs.'), PLAIN.taskWords('node tools/hq.mjs up')]));
  const TGONE = '20260101-1110-0a0b';   // a task id no folder has
  check('F10 a branch or an /api/ route is never "a file"; an unknown task id keeps "a task" and a bare one goes', PLAIN.plainText('see GET /api/v2/unmerged and agents/x/pw-w8fix.') === 'see and a branch.' && PLAIN.plainText(`task ${TGONE} waits`) === 'a task waits' && PLAIN.plainText(`done in ${TGONE}`) === 'done in', J([PLAIN.plainText('see GET /api/v2/unmerged and agents/x/pw-w8fix.'), PLAIN.plainText(`task ${TGONE} waits`), PLAIN.plainText(`done in ${TGONE}`)]));
  const LAND_Q = String.raw`May I run node tools\hq.mjs land agents/worker-1/csv-export?`;
  const landQ = PLAIN.questionLine({ name: 'Project A', text: LAND_Q });
  check('F11 a land ask that names its command reads as the ask, with no command, path or branch in the line', landQ === 'Project A: can it land its branch?' && PLAIN.plainProblems(landQ).length === 0, landQ);

  // ---------- G. the kept outside names ----------
  check('TASKS_LISTED is 40', NY.TASKS_LISTED === 40);
  const list = [];
  for (let i = 0; i < 45; i++) list.push({ id: `20260102-${String(1000 + i).padStart(4, '0')}-a${i.toString(16).padStart(3, '0')}`, parts: [{ raw: 'running' }] });
  list.push({ id: '20251201-0900-0dd1', parts: [{ raw: 'needs_input' }] }, { id: '20251201-0800-0dd2', parts: [{ raw: 'done' }] });
  const nt = NY.needsYouTasks(list);
  check('needsYouTasks: the newest 40, then every older task with a question', nt.length === 41 && eqJ(nt.slice(0, 40).map((t) => t.id), list.slice(0, 40).map((t) => t.id)) && nt[40].id === '20251201-0900-0dd1' && eqJ(NY.needsYouTasks(null), []));
  check('readDigestCursor is an honest null', NY.readDigestCursor() === null);
  check('hygiene answers for no rows and with the old options', eqJ(NY.hygiene([]), { kept: [], dropped: [] }) && eqJ(NY.hygiene(undefined, { now: NOW, readUntil: NOW }), { kept: [], dropped: [] }));
  fresh();
  const data = await NY.needsYouData({ readTasks: () => list });
  check('needsYouData: the task list, the waiting parts, the land waits and the approvals', data.tasks.list.length === 41 && Array.isArray(data.waiting) && data.waiting.some((w) => w.task.id === T1 && w.part.n === 1) && data.lands.some((x) => x.task.id === T3) && data.approvals[`${T10}/1`]?.answer === 'no', J({ n: data.tasks.list.length, w: data.waiting.map((w) => `${w.task.id}/${w.part.n}`), l: data.lands.map((x) => `${x.task.id}/${x.part.n}`) }));
  items = await NY.currentNeedsYou();
  const now5 = await NY.needsYouNow();
  check('currentNeedsYou: only the three kinds, each with lane user', items.length > 0 && items.every((it) => NY.KINDS.includes(it.kind) && it.lane === 'user'), J(items.map((it) => [it.kind, it.id])));
  check('needsYouNow: count, top of five, no notices and an empty forMain', now5.count === items.length && now5.top.length === Math.min(5, items.length) && now5.notices === 0 && eqJ(now5.forMain, { count: 0, top: [] }) && eqJ(now5.top.map((x) => x.id), items.slice(0, 5).map((x) => x.id)), J({ count: now5.count, top: now5.top.length }));
  // the dispatcher's five: registerWaiting, waitingNow, noteTask, notePart, normalizeBy (B)
  NY.registerWaiting(() => [{ task: { id: T1, status: 'running' }, part: { n: 1, status: 'needs_input' } }]);
  const viaGetter = NY.waitingSource({ now: NOW });
  NY.registerWaiting(null);
  check('registerWaiting: the route reads the dispatcher\'s getter, and none once it is gone', Array.isArray(viaGetter) && viaGetter[0]?.task.id === T1 && NY.waitingSource({ now: NOW }) === null);
  fresh();
  const seeded = NY.waitingNow({ now: NOW });
  const v0 = NY.waitingVersion();
  NY.notePart(T1, { ...readJson(pfile(T1, 1)), status: 'queued', needsInput: null });
  const afterPart = NY.waitingNow({ now: NOW });
  check('notePart: a part that stops waiting leaves the memory at once', seeded.some((w) => w.task.id === T1) && !afterPart.some((w) => w.task.id === T1) && NY.waitingVersion() > v0, J(afterPart.map((w) => `${w.task.id}/${w.part.n}`)));
  NY.noteTask({ id: T2, status: 'cancelled', text: 'x' });
  check('noteTask: an ended task takes its parts out of the memory', !NY.waitingNow({ now: NOW }).some((w) => w.task.id === T2));
  const lv = NY.landVersion();
  NY.notePart(T3, { n: 1, status: 'done', land: landRec(C1) });
  const lv1 = NY.landVersion();
  NY.notePart(T3, { n: 1, status: 'done', land: landRec(C1) });
  check('notePart watches the land record: a change moves landVersion, the same record does not', lv1 > lv && NY.landVersion() === lv1);
  NY.notePart('not-a-task', { n: 1, status: 'needs_input' });
  NY.noteTask(null);
  check('the waiting memory ignores what is no task', NY.landVersion() === lv1);

  // ---------- H. cut kinds give no item ----------
  wipe();
  registry();
  const day = '2026-01-01';
  task(T1, { project: 'project-a' }, [
    { n: 1, title: 'Pick the export columns', status: 'needs_input', owner: 'worker-1', needsInput: ask('Keep the old column names?', NOW - 30 * MIN, { triage: { tier: 2, state: 'open', suggestion: 'Keep them', dueAt: iso(NOW + 10 * MIN) } }) },
    { n: 2, title: 'Parked behind a pause', status: 'parked', parked: { kind: 'pause-wait', since: iso(NOW - 40 * MIN), on: [3] } },
    { n: 3, title: 'Dead end', status: 'revise-limit', critic: { verdict: 'REVISE' } },
  ]);
  task(T2, { project: 'project-b' }, [{ n: 1, title: 'Tidy notes', status: 'paused', paused: pausedRec }]);
  task(T3, { status: 'done' }, [{ n: 1, title: 'Fix the filter', status: 'done', land: landRec(C1) }]);
  fs.mkdirSync(path.join(ENV, 'comms'), { recursive: true });
  fs.writeFileSync(path.join(ENV, 'comms', 'flags.jsonl'), `${J({ id: 'F-TEST1', status: 'open', level: 'high', title: 'For main: worker-2 is stuck', time: `${day} 09:10` })}\n${J({ id: 'F-TEST2', status: 'open', level: 'low', title: `Part ${T1}/1 paused`, time: `${day} 09:20` })}\n`);
  fs.mkdirSync(path.join(ENV, 'comms', 'presence'), { recursive: true });
  writeJson(path.join(ENV, 'comms', 'presence', 'worker-3.json'), { seat: 'worker-3', state: 'waiting', question: 'Continue with the refactor?', since: iso(NOW - 5 * MIN) });
  writeJson(path.join(ENV, 'runtime', 'night', day, 'state.json'), { date: day, decisions: [{ task: T1, part: 1, line: 'NEEDS YOU: pick a name for the export button', at: iso(NOW - 6 * H) }], report: 'NEEDS YOU: pick a name for the export button' });
  writeJson(path.join(ENV, 'runtime', 'stalls.json'), { items: { 'night-ship:products': { kind: 'night-ship', since: iso(NOW - 2 * H), rows: [{ branch: `night/${day}-a1b2`, repo: 'project-a', project: 'project-a', head: C2, choices: ['ship', 'review', 'drop'] }] }, [`hold:${T1}/2`]: { kind: 'hold', task: T1, text: 'A part has waited 40 min for a file another task holds', since: iso(NOW - 40 * MIN) } } });
  writeJson(path.join(ENV, 'runtime', 'day-decisions.json'), { items: [{ task: T1, part: 1, line: 'NEEDS YOU: pick the export format', at: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'backlog.json'), { items: [{ id: `b-${T4}`, title: 'Ship the invoice page', deadline: iso(NOW + H), state: 'open', project: 'project-a' }] });
  writeJson(path.join(ENV, 'runtime', 'merge-queue.json'), { items: [{ id: `mq-${T3}-p1`, task: T3, part: 1, state: 'held', deploys: true, heldAt: iso(NOW - H), head: C1, branch: 'agents/worker-1/filter' }, { id: `mq-${T2}-p1`, task: T2, part: 1, state: 'failed', error: 'tests failed', at: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'unmerged-watch.json'), { golive: [{ task: T3, part: 1, head: C1, branch: 'agents/worker-1/filter', repo: 'project-a', target: 'main', since: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'dead-end-alerts.json'), { alerts: [{ key: `revise-limit:${T1}/3`, state: 'open', task: T1, part: 3, question: 'Land it with a reason, fix it by hand or drop it?', since: iso(NOW - H) }] });
  fresh();
  items = await NY.currentNeedsYou();
  check('with each cut record of the header\'s list planted the list holds exactly the planted question, guard hold and land approval', eqJ(items.map((it) => it.id), [`${T1}/1`, `hold:${T2}/1`, NY.landId(T3, 1, C1)]), J(items.map((it) => [it.kind, it.id])));
  check('every item is one of the three kinds', items.every((it) => NY.KINDS.includes(it.kind)), J(items.map((it) => it.kind)));
  const qj = J(items[0] || {});
  check('a triage tier on a question changes nothing: one plain question, no tier words', items[0]?.kind === 'question' && !/triage|tier/i.test(qj) && items[0].line === 'Project A: keep the old column names?', qj);
  check('no item comes from the board, a flag, a terminal, a night line, a daytime decision, a stall, a deadline, the merge queue, the unmerged watch or a dead end',
    !items.some((it) => /SK-001|F-TEST|worker-3|night|day:|b-|mq-|golive|dead-end|revise/i.test(`${it.id} ${it.kind}`)));
  const nn = await NY.needsYouNow();
  check('needsYouNow counts the three alone', nn.count === 3 && nn.forMain.count === 0 && nn.notices === 0, J(nn));
  check('the hygiene of the planted rows judges only the three kinds', NY.hygiene([{ item: { kind: 'board', id: 'SK-001' } }, { item: { kind: 'flag', id: 'F-TEST1', since: iso(NOW - 48 * H) } }]).kept.length === 2);

  // ---------- I. the sources cache (tools/lib/sources-cache.mjs, what the question and guard hold lists read) ----------
  const scRoot = path.join(SCRATCH, 'sc-root');
  const sTask = (id, status) => writeJson(path.join(scRoot, id, 'task.json'), { id, text: `t ${id}`, status, project: 'project-a' });
  const sPart = (id, n, status, extra = {}) => writeJson(path.join(scRoot, id, 'parts', String(n), 'status.json'), { n, title: `part ${n}`, status, owner: 'worker-1', ...extra });
  const scIds = [];
  for (let i = 0; i < 60; i++) {
    const id = `20260104-${String(1000 + i).slice(-4)}-${(0xa000 + i).toString(16)}`;
    scIds.push(id);
    const open = i % 6 === 0;   // 10 open tasks, 50 done
    sTask(id, open ? 'running' : 'done');
    for (let n = 1; n <= (open ? 2 : 3); n++) sPart(id, n, open && n === 2 && i < 12 ? 'needs_input' : open ? 'running' : 'done', open && n === 2 && i < 12 ? { needsInput: { question: `Q ${i}?`, asked: iso(NOW) } } : {});
  }
  SC.resetSourcesCache();
  const first = SC.waitingFromDisk({ root: scRoot });
  const s1 = SC.sourcesCacheStats();
  check('cold: the index reads every task.json once and the parts of the open tasks only (2 waiting parts)', first.length === 2 && s1.taskReads === 60 && s1.partReads === 20 && s1.rootLists === 1, J(s1));
  const second = SC.waitingFromDisk({ root: scRoot });
  const s2 = SC.sourcesCacheStats();
  const dd = (k) => s2[k] - s1[k];
  check('warm: the second call reads no file and lists nothing (no full scan)', second.length === 2 && dd('taskReads') === 0 && dd('partReads') === 0 && dd('rootLists') === 0 && dd('partLists') === 0, J({ s1, s2 }));
  check('warm: it stats the tasks root plus each open task\'s task.json, parts folder and part files only (1 + 10 x 4 = 41), not the 230 files', dd('stats') === 41, String(dd('stats')));
  sPart(scIds[6], 1, 'needs_input', { needsInput: { question: 'A new question?', asked: iso(NOW) } });
  const third = SC.waitingFromDisk({ root: scRoot });
  const s3 = SC.sourcesCacheStats();
  check('a changed part status shows on the next call, from one read', third.length === 3 && third.some((w) => w.task.id === scIds[6] && w.part.n === 1) && s3.partReads - s2.partReads === 1 && s3.taskReads === s2.taskReads, J(s3));
  const nid = '20260104-1100-b0b0';
  sTask(nid, 'running'); sPart(nid, 1, 'needs_input', { needsInput: { question: 'Newest?', asked: iso(NOW) } });
  check('a new task folder shows on the next call (the root\'s mtime moved)', SC.waitingFromDisk({ root: scRoot }).some((w) => w.task.id === nid));
  sTask(scIds[1], 'running'); sPart(scIds[1], 3, 'needs_input', { needsInput: { question: 'Reopened?', asked: iso(NOW) } });
  const beforeSweep = SC.waitingFromDisk({ root: scRoot }).some((w) => w.task.id === scIds[1]);
  const swept = SC.diskIndex({ root: scRoot, sweep: true });
  check('a final task that opens again is not re-read on a warm call, and shows after the sweep (every SWEEP_MS)', !beforeSweep && swept.parts.has(`${scIds[1]}/3`) && SC.SWEEP_MS === 30000, J({ beforeSweep }));
  const mem = [{ task: { id: 'memory' }, part: { n: 1, status: 'needs_input' } }];
  const s4 = SC.sourcesCacheStats();
  const got = SC.waitingOf({ root: scRoot, memory: () => mem });
  const s5 = SC.sourcesCacheStats();
  check('with a dispatcher in the process its memory is served and the disk is not touched', got === mem && s5.memory === s4.memory + 1 && s5.refreshes === s4.refreshes && s5.stats === s4.stats);
  // through sourcesOf, what tools/lib/api/overview.mjs calls on each refresh (the state folder's own tasks, no dispatcher)
  API.sourcesOf({ now: NOW });
  const sa = SC.sourcesCacheStats();
  const src = API.sourcesOf({ now: NOW });
  const sb = SC.sourcesCacheStats();
  check('sourcesOf, warm: one index refresh that reads no task or part file and lists no root, and nothing built or served from the memo (its other sources are honest empties)', sb.taskReads === sa.taskReads && sb.partReads === sa.partReads && sb.rootLists === sa.rootLists && sb.refreshes === sa.refreshes + 1 && sb.memoBuilds === sa.memoBuilds && sb.memoHits === sa.memoHits && src.waiting.some((w) => `${w.task.id}/${w.part.n}` === `${T1}/1`), J({ sa, sb }));
  setPart(T1, 1, { status: 'queued', needsInput: null, replies: [{ decision: 'answer', text: 'Keep them', time: iso(NOW + MIN), by: USER }] });
  const afterAnswer = API.sourcesOf({ now: NOW + MIN });
  check('sourcesOf: the answered part leaves the waiting rows on the next call; the paused one stays', !afterAnswer.waiting.some((w) => `${w.task.id}/${w.part.n}` === `${T1}/1`) && afterAnswer.waiting.some((w) => `${w.task.id}/${w.part.n}` === `${T2}/1`), J(afterAnswer.waiting.map((w) => `${w.task.id}/${w.part.n}`)));

  // ---------- J. the land scan (landWaitsNow over the newest LAND_SCAN_TASKS task folders, counted by landScanStats) ----------
  NY.resetWaiting();
  const lsRoot = path.join(SCRATCH, 'land-root');
  const lsIds = [];
  for (let i = 0; i < NY.LAND_SCAN_TASKS + 5; i++) {
    const id = `20260106-${String(1000 + Math.floor(i / 60)).padStart(4, '0')}-${(0xd000 + i).toString(16)}`;
    lsIds.push(id);
    writeJson(path.join(lsRoot, id, 'task.json'), { id, text: `t ${i}`, status: 'done', project: 'project-a' });
    writeJson(path.join(lsRoot, id, 'parts', '1', 'status.json'), { n: 1, title: `part of ${i}`, status: 'done', ...(i === 2 || i === 200 ? { land: landRec(C1) } : {}) });
  }
  const coldLands = NY.landWaitsNow({ root: lsRoot });
  const c1 = NY.landScanStats();
  check('cold: one scan lists the root and each parts folder of the newest LAND_SCAN_TASKS folders, and reads each part file once and the task.json of a part that waits only', coldLands.length === 1 && coldLands[0].task.id === lsIds[200] && c1.scans === 1 && c1.dirLists === NY.LAND_SCAN_TASKS + 1 && c1.partReads === NY.LAND_SCAN_TASKS && c1.taskReads === 1 && c1.stats === NY.LAND_SCAN_TASKS + 1, J(c1));
  check('a land wait in a folder older than the newest LAND_SCAN_TASKS (300) is not read', NY.LAND_SCAN_TASKS === 300 && !coldLands.some((r) => r.task.id === lsIds[2]));
  NY.landWaitsNow({ root: lsRoot });
  const c2 = NY.landScanStats();
  check('warm, nothing changed: no scan, no stat, no read', eqJ(c2, c1), J({ c1, c2 }));
  // land.mjs records a wait on part 1 of folder 100, then tells the memory (notePart), as the contract asks
  const moved = { n: 1, title: 'part of 100', status: 'done', land: landRec(C2) };
  writeJson(path.join(lsRoot, lsIds[100], 'parts', '1', 'status.json'), moved);
  NY.notePart(lsIds[100], moved);
  const afterLand = NY.landWaitsNow({ root: lsRoot });
  const c3 = NY.landScanStats();
  check('after notePart saw a land change: one walk by stat that reads only the changed part file and its task.json', afterLand.length === 2 && afterLand.some((r) => r.task.id === lsIds[100] && r.part.land.commit === C2) && c3.scans === 2 && c3.partReads - c2.partReads === 1 && c3.taskReads - c2.taskReads === 1 && c3.stats - c2.stats === NY.LAND_SCAN_TASKS + 2, J({ c2, c3 }));
  NY.notePart(lsIds[100], moved);
  NY.landWaitsNow({ root: lsRoot });
  check('the same land record saved again moves nothing: no scan', eqJ(NY.landScanStats(), c3), J(NY.landScanStats()));
} catch (e) {
  check('the suite ran to its end', false, e?.stack || e);
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (process.argv.includes('--keep')) console.log(`kept the scratch folder ${SCRATCH}`);
  else { try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {} }
  process.exitCode = fail ? 1 : 0;
}
