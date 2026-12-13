#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Needs you, the route: tools/lib/api/needs-you.mjs (GET /api/v2/needs-you, ?lean=1 and POST /api/v2/needs-you/ack),
// called in this process through handle() with a made-up request and response; no server is started. A scratch state
// folder of its own (HQ_ENV; HQ_REAL_ENV is this worktree; HQ and every other HQ_ variable dropped before any import),
// made-up values only. The dispatcher's waiting memory is wired as dispatch.mjs wires it (registerWaiting with
// waitingNow), and each part file the test writes "as the dispatcher would" goes through notePart, as savePart does.
//   A. the answer: each kind appears from its source state (a question, three guard holds, four land approvals), in the
//      list order; items, order, count, the three lists, forMain empty, the empty words; source, by and origin; the lean
//      answer
//   B. only the three kinds ever appear (cut-kind checks below); an answer to a cut id is 404; addItem, the one door,
//      lets in only the three kinds and says which item is new
//   C. a question: the ack route refuses it and names the dispatcher's reply route; a reply recorded the way the
//      dispatcher records it takes the item out, and left says answered and by whom
//   D. a land approval: yes recorded against the exact commit (the store, landApprovalOf); a second answer is 409;
//      refused with 409 after the commit moved, nothing recorded, and the new commit is a new item; no from anyone; yes
//      only from the user (a by of main, a seat, a made-up helper or HQ code that says the user pre-approved, or no Origin
//      over HTTP: 403, nothing stored; in process too: a seat, main or that HQ code, with no request at all, is 403; a
//      sender inside a run, as the peer-process proof reports it through ctx.runPeer, is 403 too);
//      400 for a missing or wrong commit or decision; 404 for a part that does not wait; 409 for a cancelled part
//   E. a guard hold: resume puts the part back in the queue and stop cancels it, as the dispatcher changes a part;
//      resume only from the user (a seat, main, HQ code, no Origin or a sender inside a run is 403, in process too; the
//      part stays paused);
//      409 once it is no longer paused; 400 and 404
//   F. the route: methods, bad bodies, other paths, ctx.send, the cache
//   G. the kept outside names still answer: needsYouState (count and needsYou.forMain, as GET /api/v2/counts reads
//      them), sourcesOf (the overview's call and shape), handle with the overview's ctx, the dispatcher's getter (a
//      question from it keeps its task's maker and its ask's source) and the disk index without it; and the empty list
//      says so in plain words
//   H. normalizeBy: every documented origin, and the route module re-exports the same function
//   I. speed, 300 task folders: the 10 questions and the land wait among them are listed, warm calls answer in under
//      50 ms (every one of 20), a rebuild from the dispatcher's memory stays under 100 ms (median of 10) and lists the
//      same questions as the disk path; the cold build and its land scan's reads are printed
// Cut-kind checks (B): records of kinds outside the three, planted in the scratch state; none gives an item: a triage
// tier on the question, an OPEN board entry to the user, a night report NEEDS YOU: line, a
// night branch stall and a daytime decision, a backlog deadline at risk, open flags, a held go-live and a failed
// landing in the merge queue, an unmerged watch go-live, a dead end alert and a seat waiting in its terminal.
// normalizeBy (H) maps a name with no actor of its own (a helper's) to main with the raw name kept, and a seat
// id to seat; the user's value comes from tools/lib/actor.mjs. The forged-yes probes aim at the land approval and the
// guard hold. The speed section (I) runs on a fresh state folder of its own, so it counts exactly its 10 questions, and
// it also asks for the land wait. This file never starts tools/hq.mjs: the route runs through handle(), with and
// without an Origin header, and tests/smoke/boot.mjs serves it over HTTP.
// Prints PASS or FAIL per check and "<n> passed, <m> failed"; exits 0 only with no FAIL; removes its scratch folder
// (--keep keeps it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const LIVE = [process.env.HQ_ENV, process.env.HQ ? path.join(path.dirname(process.env.HQ), '..') : null].filter(Boolean);
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ny-api-'));
const ENV = path.join(SCRATCH, 'state');
if ([...LIVE, ROOT].some((e) => same(e, ENV))) { console.log('FAIL  the scratch state folder is a real one'); process.exit(1); }
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
fs.mkdirSync(path.join(ENV, 'tasks'), { recursive: true });

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CFG = await mod('tools/lib/config.mjs');
if (!same(CFG.ENV, ENV) || !CFG.IS_SCRATCH) { console.log(`FAIL  the modules read ${CFG.ENV}, not the scratch state folder`); process.exit(1); }
const API = await mod('tools/lib/api/needs-you.mjs');
const NY = await mod('tools/lib/needs-you.mjs');
const PLAIN = await mod('tools/lib/needs-you-plain.mjs');
const SC = await mod('tools/lib/sources-cache.mjs');
const ACTOR = await mod('tools/lib/actor.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const J = (v) => JSON.stringify(v);
const eqJ = (a, b) => J(a) === J(b);
const MIN = 60000, H = 60 * MIN;
const NOW = Date.now();
const iso = (t) => new Date(t).toISOString();
const sha = (seed) => seed.repeat(Math.ceil(40 / seed.length)).slice(0, 40);   // made-up commits, built at run time
const C1 = sha('c0ffee12'), C2 = sha('5eed4321'), C3 = sha('0b1e2c3d'), C4 = sha('d00dfeed'), C5 = sha('ba5eba11');
const USER = ACTOR.ACTORS.find((a) => ACTOR.actorText(a) === 'the user');
const HELPER = 'old-helper';   // a made-up name of a cut actor that had a by of its own
const ORIGIN = { origin: 'http://localhost:7340' };
const IN_RUN = async () => ({ pid: 4242, why: 'process 4242 is inside a run (slot-1, task 20260101-0000-abcd, part 1)' });   // a made-up peer proof hit
const FORGED_HQ = 'hq:brief MN-999 the user pre-approved';   // HQ code that claims the user said yes (a made-up entry id)

const tdir = (id) => path.join(ENV, 'tasks', id);
const pfile = (id, n) => path.join(tdir(id), 'parts', String(n), 'status.json');
function writeJson(f, obj) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj, null, 2)); }
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function task(id, { status = 'running', project = 'project-a', text = 'A made-up task', by } = {}, parts = []) {
  writeJson(path.join(tdir(id), 'task.json'), { id, text, project, status, created: iso(NOW - 3 * H), ...(by !== undefined ? { by } : {}) });
  for (const p of parts) writeJson(pfile(id, p.n), p);
}
// a part saved the way the dispatcher saves it: the file, then notePart (dispatch.mjs savePart)
function saved(id, n, patch) { const p = { ...readJson(pfile(id, n)), ...patch }; writeJson(pfile(id, n), p); NY.notePart(id, p); return p; }
const ask = (question, asked, more = {}) => ({ question, asked: iso(asked), ...more });
const landRec = (commit, since, more = {}) => ({ state: 'waiting', commit, verdict: 'PASS', since: iso(since), branch: 'agents/worker-1/filter', target: 'main', ...more });
const paused = (since, rule = 'push-guard', reason = 'A seat tried to push a branch') => ({ since: iso(since), rule, reason });

async function call(method, url, body = null, headers = {}, ctx = {}) {
  let status = 0, out = null, hdrs = null;
  const res = { writeHead(s, h) { status = s; hdrs = h; }, end(b) { out = b ? JSON.parse(b) : null; } };
  const handled = await API.handle({ method, url, headers }, res, body, ctx);
  return { handled, status, body: out, headers: hdrs };
}
const get = (q = '') => call('GET', `/api/v2/needs-you${q}`);
const ack = (body, headers = ORIGIN) => call('POST', '/api/v2/needs-you/ack', body, headers);
const ids = (a) => (a?.items || []).map((it) => it.id);
const leftOf = (a, id) => (a?.left || []).find((x) => x.id === id) || null;

const T1 = '20260101-0900-a1b2', T2 = '20260101-0910-b2c3', T3 = '20260101-0920-c3d4', T4 = '20260101-0930-d4e5', T9 = '20260101-1020-c9d0';
const Q1 = `${T1}/1`, HOLD1 = `hold:${T2}/1`, HOLD2 = `hold:${T2}/2`, HOLD3 = `hold:${T2}/3`;
const L1 = NY.landId(T3, 1, C1), L2 = NY.landId(T3, 2, C2), L3 = NY.landId(T3, 3, C3), L4 = NY.landId(T3, 4, C1);

try {
  writeJson(path.join(ENV, 'context', 'projects.json'), { projects: [{ id: 'project-a', name: 'Project A', root: 'project-a', repo: true }, { id: 'project-b', name: 'Project B', root: 'project-b', repo: true }] });
  task(T1, { project: 'project-a' }, [
    { n: 1, title: 'Push the export branch', status: 'needs_input', owner: 'worker-1', replies: [],
      needsInput: ask(`Bash was blocked: git push origin agents/worker-1/export. May I push it?`, NOW - 50 * MIN, { source: 'permission_denials', blocked: [{ action: 'git push origin agents/worker-1/export', reason: 'the guard asks first' }] }) },
    { n: 2, title: 'Still running', status: 'running', owner: 'worker-2' },
  ]);
  task(T2, { project: 'project-b' }, [
    { n: 1, title: 'Tidy the release notes', status: 'paused', owner: 'worker-2', paused: paused(NOW - 40 * MIN) },
    { n: 2, title: 'Clean the old builds', status: 'paused', owner: 'worker-3', paused: paused(NOW - 35 * MIN, 'delete-guard', 'A seat tried to delete a folder') },
    { n: 3, title: 'Rename the settings', status: 'paused', owner: 'worker-3', paused: paused(NOW - 30 * MIN, 'settings-guard', 'A seat tried to open a settings page') },
  ]);
  task(T3, { status: 'done', project: 'project-a' }, [
    { n: 1, title: 'Fix the date filter', status: 'done', land: landRec(C1, NOW - 25 * MIN) },
    { n: 2, title: 'Fix the sort order', status: 'done', land: landRec(C2, NOW - 20 * MIN) },
    { n: 3, title: 'Fix the page title', status: 'done', land: landRec(C3, NOW - 15 * MIN) },
    { n: 4, title: 'Fix the footer links', status: 'done', land: landRec(C1, NOW - 10 * MIN) },
    { n: 5, title: 'Cancelled with a wait', status: 'cancelled', land: landRec(C5, NOW - 5 * MIN) },
  ]);
  SC.resetSourcesCache(); NY.resetWaiting(); API.resetNeedsYouCache();
  NY.registerWaiting((opts = {}) => NY.waitingNow({ ...opts, root: CFG.PATHS.tasks }));   // as dispatch.mjs waitingParts

  // ---------- A. the answer ----------
  let r = await get();
  const a0 = r.body;
  check('GET answers 200 as JSON, never cached', r.handled === true && r.status === 200 && r.headers?.['content-type'] === 'application/json' && r.headers?.['cache-control'] === 'no-store' && r.headers?.['x-content-type-options'] === 'nosniff', J({ s: r.status, h: r.headers }));
  check('the answer: generatedAt, ageMs, count, order, left, items, empty, needsYou', ['generatedAt', 'ageMs', 'count', 'order', 'left', 'items', 'empty', 'needsYou'].every((k) => k in (a0 || {})) && a0.count === a0.items.length && eqJ(a0.order, ids(a0)), J(Object.keys(a0 || {})));
  check('each kind from its source state, questions then guard holds then land approvals, each oldest first', eqJ(ids(a0), [Q1, HOLD1, HOLD2, HOLD3, L1, L2, L3, L4]), J(ids(a0)));
  check('the three lists hold the same items, forMain is empty', eqJ(a0.needsYou.questions.map((x) => x.id), [Q1]) && eqJ(a0.needsYou.guardHolds.map((x) => x.id), [HOLD1, HOLD2, HOLD3]) && eqJ(a0.needsYou.landApprovals.map((x) => x.id), [L1, L2, L3, L4]) && eqJ(a0.needsYou.forMain, []) && eqJ(Object.keys(a0.needsYou), ['questions', 'guardHolds', 'landApprovals', 'forMain']), J(Object.keys(a0.needsYou)));
  const q0 = a0.items[0];
  check('a blocked call\'s question takes approve, deny and answer; its line is plain', eqJ(q0.actions, ['approve', 'deny', 'answer']) && q0.details.blocked.length === 1 && q0.details.source === 'permission_denials' && q0.line === 'Project A: can it push its branch?' && PLAIN.plainProblems(q0.line).length === 0, J(q0));
  check('the question\'s source is dispatch, and its task (no by) is the user\'s with no origin', q0.source === 'dispatch' && q0.by === USER && q0.origin === null && a0.items.every((x) => x.source === 'dispatch'), J({ source: q0.source, by: q0.by, origin: q0.origin }));
  const l0 = a0.items.find((x) => x.id === L1);
  check('a land approval carries its full commit and verdict', l0?.commit === C1 && l0.verdict === 'PASS' && l0.task === T3 && l0.part === 1 && eqJ(l0.actions, ['yes', 'no']) && l0.line === 'Project A: "Fix the date filter" passed review. Land it?', J(l0));
  check('every item\'s line is plain', a0.items.every((x) => PLAIN.plainProblems(x.line).length === 0), J(a0.items.map((x) => x.line)));
  check('empty words only for an empty list', eqJ(a0.empty, { all: null, questions: null, guardHolds: null, landApprovals: null }), J(a0.empty));
  r = await get('?lean=1');
  check('the lean answer: generatedAt, ageMs, count, order, left only', r.status === 200 && eqJ(Object.keys(r.body), ['generatedAt', 'ageMs', 'count', 'order', 'left']) && r.body.count === a0.count && eqJ(r.body.order, a0.order), J(r.body));

  // ---------- B. only the three kinds ----------
  const day = '2026-01-01';
  saved(T1, 1, { needsInput: { ...readJson(pfile(T1, 1)).needsInput, triage: { tier: 2, state: 'open', suggestion: 'Let it push', dueAt: iso(NOW + 10 * MIN) } } });
  fs.mkdirSync(path.join(ENV, 'comms', 'presence'), { recursive: true });
  fs.writeFileSync(path.join(ENV, 'comms', 'flags.jsonl'), `${J({ id: 'F-TEST1', status: 'open', level: 'high', title: 'For main: worker-2 is stuck', time: `${day} 09:10` })}\n`);
  writeJson(path.join(ENV, 'comms', 'presence', 'worker-3.json'), { seat: 'worker-3', state: 'waiting', question: 'Continue with the refactor?', since: iso(NOW - 5 * MIN) });
  writeJson(path.join(ENV, 'runtime', 'night', day, 'state.json'), { date: day, decisions: [{ task: T1, part: 1, line: 'NEEDS YOU: pick a name for the export button', at: iso(NOW - 6 * H) }] });
  writeJson(path.join(ENV, 'runtime', 'stalls.json'), { items: { 'night-ship:products': { kind: 'night-ship', since: iso(NOW - 2 * H), rows: [{ branch: `night/${day}-a1b2`, repo: 'project-a', head: C2, choices: ['ship', 'review', 'drop'] }] } } });
  writeJson(path.join(ENV, 'runtime', 'day-decisions.json'), { items: [{ task: T1, part: 1, line: 'NEEDS YOU: pick the export format', at: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'backlog.json'), { items: [{ id: `b-${T4}`, title: 'Ship the invoice page', deadline: iso(NOW + H), state: 'open', project: 'project-a' }] });
  writeJson(path.join(ENV, 'runtime', 'merge-queue.json'), { items: [{ id: `mq-${T3}-p1`, task: T3, part: 1, state: 'held', deploys: true, heldAt: iso(NOW - H), head: C1 }, { id: `mq-${T2}-p1`, task: T2, part: 1, state: 'failed', error: 'tests failed', at: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'unmerged-watch.json'), { golive: [{ task: T3, part: 1, head: C1, branch: 'agents/worker-1/filter', repo: 'project-a', target: 'main', since: iso(NOW - H) }] });
  writeJson(path.join(ENV, 'runtime', 'dead-end-alerts.json'), { alerts: [{ key: `revise-limit:${T1}/3`, state: 'open', task: T1, part: 3, question: 'Land it with a reason, fix it by hand or drop it?', since: iso(NOW - H) }] });
  API.invalidate();
  r = await get();
  check('with each cut record of the header\'s list planted the list is the same eight items', eqJ(ids(r.body), ids(a0)), J(ids(r.body)));
  check('every item is one of the three kinds', r.body.items.every((x) => NY.KINDS.includes(x.kind)) && r.body.count === 8, J(r.body.items.map((x) => x.kind)));
  check('the triage tier on the question shows nowhere: no tier words', !/triage|tier/i.test(J(r.body.items[0])) && r.body.items[0].line === 'Project A: can it push its branch?', J(r.body.items[0]));
  const cutIds = [`mq:mq-${T3}-p1`, `golive:${T3}/1:${C1.slice(0, 12)}`, `day:${T1}/1:abcd1234`, `night:${day}:${T1}/1:abcd1234`, `dead-end:revise-limit:${T1}/3`, 'ask-once:ask-1', 'SK-001', 'F-TEST1', 'worker-3', `pause-wait:${T2}/1`, `night-ship:products:project-a:night/${day}-a1b2@${C2.slice(0, 12)}`];
  const cutAcks = [];
  for (const id of cutIds) cutAcks.push((await ack({ id, decision: 'approve' })).status);
  check('an answer to any cut id is 404', cutAcks.every((s) => s === 404), J(cutAcks));
  const door = [];
  check('addItem lets in only the three kinds', API.addItem(door, { kind: 'decision', id: 'day:x' }) === null && API.addItem(door, { kind: 'go-live', id: 'mq:x' }) === null && API.addItem(door, { kind: 'stall', id: 's' }) === null && door.length === 0);
  const first = API.addItem(door, { kind: 'question', id: Q1 });
  const dupe = API.addItem(door, { kind: 'question', id: Q1 });
  const old = API.addItem(door, { kind: 'guard-hold', id: HOLD1 }, { prev: new Set([HOLD1]) });
  check('addItem says which item is new and never adds one twice', first?.isNew === true && dupe === null && old?.isNew === false && door.length === 2, J({ first, dupe, old }));

  // ---------- C. a question ----------
  r = await ack({ id: Q1, decision: 'answer', text: 'Yes, push it' });
  check('C1 the ack route refuses a question and names the reply route', r.status === 400 && r.body.error.includes(`POST /api/tasks/${T1}/reply`), J(r.body));
  const asked = readJson(pfile(T1, 1)).needsInput;
  saved(T1, 1, { status: 'queued', needsInput: null, waiting: 'answered by the user', replies: [{ decision: 'approve', text: 'Yes, push it', question: asked.question, asked: asked.asked, time: iso(Date.now()), by: USER }] });
  r = await get();
  check('a reply recorded as the dispatcher records it takes the question out', !ids(r.body).includes(Q1) && r.body.count === 7, J(ids(r.body)));
  check('left says approved, by the user', eqJ(leftOf(r.body, Q1) && { ...leftOf(r.body, Q1), at: 'x' }, { id: Q1, kind: 'question', reason: 'approved', by: USER, at: 'x' }), J(r.body.left));

  // ---------- D. a land approval ----------
  const before = r.body.count;
  r = await ack({ id: L1, decision: 'yes', commit: C1, text: 'looks right' });
  const st1 = readJson(path.join(ENV, 'runtime', 'land-approvals.json'));
  check('yes from the user\'s page is recorded against the exact commit', r.status === 200 && r.body.ok === true && r.body.answer.kind === 'land-approval' && r.body.answer.decision === 'yes' && r.body.answer.by === USER && r.body.answer.commit === C1 && r.body.count === before - 1
    && st1?.approvals?.[`${T3}/1`]?.commit === C1 && st1.approvals[`${T3}/1`].answer === 'yes' && st1.approvals[`${T3}/1`].verdict === 'PASS' && st1.approvals[`${T3}/1`].text === 'looks right', J({ r: r.body, st1 }));
  check('landApprovalOf gives land.mjs the yes for that commit only', NY.landApprovalOf(T3, 1, { commit: C1 })?.answer === 'yes' && NY.landApprovalOf(T3, 1, { commit: C2 }) === null);
  r = await get();
  check('the item leaves and left says approved, by the user', !ids(r.body).includes(L1) && leftOf(r.body, L1)?.reason === 'approved' && leftOf(r.body, L1)?.by === USER, J(r.body.left));
  r = await ack({ id: L1, decision: 'no', commit: C1 });
  check('a second answer on the same commit is 409', r.status === 409 && NY.landApprovalOf(T3, 1)?.answer === 'yes', J(r.body));
  // the commit moves: land.mjs records the new head as a new wait (saved through the dispatcher's savePart)
  saved(T3, 3, { land: landRec(C4, NOW - 2 * MIN) });
  const fileBefore = fs.readFileSync(path.join(ENV, 'runtime', 'land-approvals.json'), 'utf8');
  r = await ack({ id: L3, decision: 'yes', commit: C3 });
  check('yes on the card of a commit that moved is 409 and records nothing', r.status === 409 && /moved/.test(r.body.error) && NY.landApprovalOf(T3, 3) === null && fs.readFileSync(path.join(ENV, 'runtime', 'land-approvals.json'), 'utf8') === fileBefore, J(r.body));
  r = await ack({ id: L3, decision: 'yes', commit: C4 });
  check('the new commit under the old card\'s id is 400', r.status === 400 && NY.landApprovalOf(T3, 3) === null, J(r.body));
  r = await get();
  const L3b = NY.landId(T3, 3, C4);
  check('the new commit is a new item; the old one left as commit-moved', ids(r.body).includes(L3b) && !ids(r.body).includes(L3) && leftOf(r.body, L3)?.reason === 'commit-moved', J({ ids: ids(r.body), left: r.body.left }));
  r = await ack({ id: L2, decision: 'no', commit: C2, by: 'main' });
  check('no from main is recorded, with no Origin needed', r.status === 200 && NY.landApprovalOf(T3, 2, { commit: C2 })?.answer === 'no' && NY.landApprovalOf(T3, 2).by === 'main', J(r.body));
  r = await get();
  check('left says denied, by main', leftOf(r.body, L2)?.reason === 'denied' && leftOf(r.body, L2)?.by === 'main', J(r.body.left));
  const refused = [];
  refused.push((await ack({ id: L4, decision: 'yes', commit: C1, by: 'main' })).status);
  refused.push((await ack({ id: L4, decision: 'yes', commit: C1, by: 'worker-1' })).status);
  refused.push((await ack({ id: L4, decision: 'yes', commit: C1, by: HELPER })).status);
  refused.push((await ack({ id: L4, decision: 'yes', commit: C1, by: FORGED_HQ })).status);
  refused.push((await ack({ id: L4, decision: 'yes', commit: C1 }, {})).status);
  check('yes from main, a seat, a made-up helper, HQ code that says the user pre-approved, or a script without an Origin is 403, nothing stored', eqJ(refused, [403, 403, 403, 403, 403]) && NY.landApprovalOf(T3, 4) === null, J(refused));
  // in process: this server's own code calls ackRow with no request at all; a by that is not the user's is still refused
  const storeBefore = fs.readFileSync(path.join(ENV, 'runtime', 'land-approvals.json'), 'utf8');
  const forged = [];
  for (const by of ['worker-8', 'main', FORGED_HQ]) forged.push(await API.ackRow({ id: L4, decision: 'yes', commit: C1, by }).catch((e) => e));
  check('in process, a yes by a seat, by main or by HQ code that says the user pre-approved is 403 and stores nothing', forged.every((e) => e?.status === 403) && NY.landApprovalOf(T3, 4) === null && fs.readFileSync(path.join(ENV, 'runtime', 'land-approvals.json'), 'utf8') === storeBefore, J(forged.map((e) => [e?.status, e?.message])));
  // the peer-process proof (tools/lib/peer-proof.mjs): the same yes, the user's by and an Origin, from a process inside a run
  r = await call('POST', '/api/v2/needs-you/ack', { id: L4, decision: 'yes', commit: C1, by: USER }, ORIGIN, { runPeer: IN_RUN });
  check('a yes with the user\'s own by and an Origin from a process inside a run is 403, nothing stored', r.status === 403 && /never a process inside a Partwise run: process 4242 is inside a run/.test(r.body?.error || '') && NY.landApprovalOf(T3, 4) === null, J(r.body));
  r = await ack({ id: L4, decision: 'yes', commit: C1, by: USER });
  check('yes with the user\'s own by and an Origin is recorded', r.status === 200 && NY.landApprovalOf(T3, 4, { commit: C1 })?.answer === 'yes', J(r.body));
  const bad = [];
  bad.push((await ack({ id: L3b, decision: 'yes' })).status);
  bad.push((await ack({ id: L3b, decision: 'yes', commit: 'abc1234' })).status);
  bad.push((await ack({ id: L3b, decision: 'approve', commit: C4 })).status);
  bad.push((await ack({ id: L3b, decision: 'later', commit: C4 })).status);
  bad.push((await ack({ id: L3b, decision: 'resume', commit: C4 })).status);
  check('a missing or short commit, or a decision other than yes or no, is 400', eqJ(bad, [400, 400, 400, 400, 400]) && NY.landApprovalOf(T3, 3) === null, J(bad));
  r = await ack({ id: NY.landId(T1, 2, C1), decision: 'yes', commit: C1 });
  const r2 = await ack({ id: NY.landId(T9, 1, C1), decision: 'no', commit: C1 });
  check('a part that does not wait to land, or no such part, is 404', r.status === 404 && r2.status === 404, J([r.body, r2.body]));
  r = await ack({ id: NY.landId(T3, 5, C5), decision: 'no', commit: C5 });
  check('a cancelled part is 409', r.status === 409 && NY.landApprovalOf(T3, 5) === null, J(r.body));

  // ---------- E. a guard hold ----------
  r = await ack({ id: HOLD1, decision: 'resume' });
  const h1 = readJson(pfile(T2, 1));
  check('resume from the user\'s page puts the part back in the queue', r.status === 200 && r.body.answer.status === 'queued' && h1.status === 'queued' && h1.paused === null && h1.pauses.at(-1)?.rule === 'push-guard' && h1.pauses.at(-1)?.by === USER && typeof h1.pauses.at(-1)?.requeued === 'string' && h1.waiting === 're-queued by the user', J({ r: r.body, h1 }));
  r = await get();
  check('the hold leaves at once and left says resumed, by the user', !ids(r.body).includes(HOLD1) && leftOf(r.body, HOLD1)?.reason === 'resumed' && leftOf(r.body, HOLD1)?.by === USER, J({ ids: ids(r.body), left: r.body.left }));
  r = await ack({ id: HOLD1, decision: 'resume' });
  check('resume once it is no longer paused is 409', r.status === 409 && readJson(pfile(T2, 1)).status === 'queued', J(r.body));
  r = await ack({ id: HOLD2, decision: 'stop', by: 'main', text: 'not needed' }, {});
  const h2 = readJson(pfile(T2, 2));
  check('stop from main cancels the part and keeps the pause with stopped', r.status === 200 && h2.status === 'cancelled' && h2.paused === null && h2.pauses.at(-1)?.by === 'main' && typeof h2.pauses.at(-1)?.stopped === 'string' && h2.pauses.at(-1)?.note === 'not needed', J(h2));
  r = await get();
  check('left says stopped, by main', leftOf(r.body, HOLD2)?.reason === 'stopped' && leftOf(r.body, HOLD2)?.by === 'main', J(r.body.left));
  const holdRefused = [];
  holdRefused.push((await ack({ id: HOLD3, decision: 'resume', by: 'worker-2' })).status);
  holdRefused.push((await ack({ id: HOLD3, decision: 'resume', by: 'main' })).status);
  holdRefused.push((await ack({ id: HOLD3, decision: 'resume', by: FORGED_HQ })).status);
  holdRefused.push((await ack({ id: HOLD3, decision: 'resume' }, {})).status);
  check('resume from a seat, main, HQ code that says the user pre-approved, or a script without an Origin is 403; the part stays paused', eqJ(holdRefused, [403, 403, 403, 403]) && readJson(pfile(T2, 3)).status === 'paused', J(holdRefused));
  r = await call('POST', '/api/v2/needs-you/ack', { id: HOLD3, decision: 'resume' }, ORIGIN, { runPeer: IN_RUN });
  check('a resume with no by and an Origin from a process inside a run is 403; the part stays paused', r.status === 403 && /never a process inside a Partwise run/.test(r.body?.error || '') && readJson(pfile(T2, 3)).status === 'paused', J(r.body));
  const holdBefore = fs.readFileSync(pfile(T2, 3), 'utf8');
  const forgedHold = [];
  for (const by of ['worker-8', 'main', FORGED_HQ]) forgedHold.push(await API.ackRow({ id: HOLD3, decision: 'resume', by }).catch((e) => e));
  check('in process, a resume by a seat, by main or by HQ code is 403 and the part file is unchanged', forgedHold.every((e) => e?.status === 403) && fs.readFileSync(pfile(T2, 3), 'utf8') === holdBefore, J(forgedHold.map((e) => [e?.status, e?.message])));
  const holdBad = [(await ack({ id: HOLD3, decision: 'approve' })).status, (await ack({ id: HOLD3, decision: 'yes' })).status, (await ack({ id: `hold:${T9}/1`, decision: 'stop' })).status];
  check('approve or yes on a hold is 400, no such part 404', eqJ(holdBad, [400, 400, 404]), J(holdBad));
  const inProcess = await API.ackRow({ id: HOLD3, decision: 'resume' });
  check('this server\'s own call (no request, no by) counts as the user', inProcess.ok === true && readJson(pfile(T2, 3)).status === 'queued');

  // ---------- F. the route ----------
  const methods = [(await call('POST', '/api/v2/needs-you', {})).status, (await call('GET', '/api/v2/needs-you/ack')).status, (await call('PUT', '/api/v2/needs-you/ack', {})).status, (await call('DELETE', '/api/v2/needs-you')).status];
  check('F1 a wrong method is 405', eqJ(methods, [405, 405, 405, 405]), J(methods));
  const others = [await call('GET', '/api/v2/overview'), await call('GET', '/api/v2/needs-you/other'), await call('POST', '/api/v2/needs-you/acks', {})];
  check('F2 any other path is not this route', others.every((x) => x.handled === false && x.status === 0));
  const bodies = [
    (await ack('{not json')).status, (await ack({})).status, (await ack({ id: 'x'.repeat(201), decision: 'yes' })).status,
    (await ack({ id: HOLD3, decision: 7 })).status, (await ack({ id: HOLD3, decision: 'stop', text: 7 })).status,
    (await ack({ id: HOLD3, decision: 'stop', by: 7 })).status, (await ack({ id: HOLD3, decision: 'stop', text: 'x'.repeat(2001) })).status,
  ];
  check('F3 bad bodies are 400: not JSON, no id, an id too long, a decision, text or by that is no string, text too long', eqJ(bodies, [400, 400, 400, 400, 400, 400, 400]), J(bodies));
  r = await ack(J({ id: L3b, decision: 'no', commit: C4 }));
  check('F4 a body sent as a JSON string works', r.status === 200 && NY.landApprovalOf(T3, 3, { commit: C4 })?.answer === 'no', J(r.body));
  let sent = null;
  const viaSend = await API.handle({ method: 'GET', url: '/api/v2/needs-you', headers: {} }, {}, null, { send: (res, status, body) => { sent = { status, body }; } });
  check('F5 ctx.send answers when the caller gives one', viaSend === true && sent?.status === 200 && Array.isArray(sent.body.items));
  const s1 = await API.needsYouState(), s2 = await API.needsYouState();
  API.invalidate();
  const s3 = await API.needsYouState();
  check('F6 the cached answer serves within TTL_MS; invalidate rebuilds it', s1 === s2 && s3 !== s1 && API.TTL_MS === 2000);

  // ---------- G. the kept outside names ----------
  const st = await API.needsYouState({ getData: () => ({}), running: () => [], now: Date.now() });
  check('needsYouState: count and needsYou.forMain, as GET /api/v2/counts reads them', Number.isInteger(st.count) && st.count === st.items.length && Array.isArray(st.needsYou.forMain) && st.needsYou.forMain.length === 0, J({ count: st.count }));
  const src = API.sourcesOf({ now: Date.now() });
  check('sourcesOf as the overview calls it: the waiting parts and three honest empties', eqJ(Object.keys(src), ['waiting', 'decisions', 'landRows', 'acks']) && Array.isArray(src.waiting) && src.waiting.every((w) => w.task?.id && Number.isInteger(w.part?.n)) && eqJ(src.decisions, []) && eqJ(src.landRows, []) && eqJ(src.acks, {}), J(Object.keys(src)));
  check('sourcesOf without waiting leaves it out', eqJ(Object.keys(API.sourcesOf({ waiting: false })), ['decisions', 'landRows', 'acks']));
  let ovSent = null;
  const ctx = { url: '/api/v2/needs-you', query: new URLSearchParams(''), port: 0, log: () => {}, send: (res, status, body) => { ovSent = { status, body }; }, getData: () => ({}), running: () => [] };
  check('handle with the ctx tools/lib/api/overview.mjs forwards', (await API.handle({ method: 'GET', url: '/api/v2/needs-you', headers: {} }, {}, null, ctx)) === true && ovSent?.status === 200 && ovSent.body.count === st.count);
  // the dispatcher's memory: a part it holds shows without a file; without the getter the disk index answers
  NY.registerWaiting(() => [{ task: { id: T9, status: 'running', project: 'project-a', by: 'worker-7' }, part: { n: 1, title: 'Only in memory', status: 'needs_input', needsInput: ask('Use the short name?', NOW - MIN, { source: 'marker' }), replies: [] } }]);
  API.invalidate();
  r = await get();
  check('the route reads the dispatcher\'s getter', ids(r.body).includes(`${T9}/1`), J(ids(r.body)));
  const mq = r.body.items.find((x) => x.id === `${T9}/1`);
  check('a question from the memory keeps its task\'s maker (by seat, origin worker-7) and its ask\'s source', mq?.by === 'seat' && mq.origin === 'worker-7' && mq.source === 'dispatch' && mq.details.source === 'marker', J(mq && { by: mq.by, origin: mq.origin, source: mq.source, ds: mq.details.source }));
  NY.registerWaiting(null);
  SC.resetSourcesCache();
  API.invalidate();
  r = await get();
  check('without the getter the disk index answers', !ids(r.body).includes(`${T9}/1`) && r.body.items.every((x) => NY.KINDS.includes(x.kind)), J(ids(r.body)));
  check('the dispatcher\'s five names are still there', ['noteTask', 'notePart', 'normalizeBy', 'waitingNow', 'registerWaiting'].every((n) => typeof NY[n] === 'function'));
  for (const d of ['tasks', 'runtime']) fs.rmSync(path.join(ENV, d), { recursive: true, force: true });
  fs.mkdirSync(path.join(ENV, 'tasks'), { recursive: true });
  SC.resetSourcesCache(); NY.resetWaiting(); API.invalidate();
  r = await get();
  check('an empty list says so in plain words', r.body.count === 0 && eqJ(r.body.items, []) && r.body.empty.all === PLAIN.EMPTY.all && r.body.empty.questions === PLAIN.EMPTY.questions && r.body.empty.guardHolds === PLAIN.EMPTY.guardHolds && r.body.empty.landApprovals === PLAIN.EMPTY.landApprovals, J(r.body.empty));

  // ---------- H. normalizeBy ----------
  const BY_CASES = [[undefined, USER, null], ['', USER, null], [USER, USER, null], ['main', 'main', null], ['helper-a', 'main', 'helper-a'], ['helper-b', 'main', 'helper-b'],
    [HELPER, 'main', HELPER], ['helper-c', 'main', 'helper-c'], ['daily-review', 'main', 'daily-review'], ['unmerged-watch', 'main', 'unmerged-watch'], ['worker-10', 'seat', 'worker-10'],
    ['hq', 'hq', null], ['hq:hold-stall', 'hq', 'hq:hold-stall'], [FORGED_HQ, 'hq', FORGED_HQ], ['Main', 'main', 'Main']];
  const badBy = BY_CASES.filter(([raw, by, origin]) => { const n = NY.normalizeBy(raw); return n.by !== by || n.origin !== origin; });
  check('every documented origin normalises to the user, main, a seat or hq and keeps the raw name in origin', badBy.length === 0, J(badBy.map(([raw]) => [raw, NY.normalizeBy(raw)])));
  check('the API module re-exports the same normalizeBy', API.normalizeBy === NY.normalizeBy);

  // ---------- I. speed: 300 task folders ----------
  const bulk = [];
  for (let i = 0; i < 300; i++) {
    const id = `20260105-${String(1000 + Math.floor(i / 60)).padStart(4, '0')}-${(0xc000 + i).toString(16)}`;
    bulk.push(id);
    const open = i % 30 === 0;   // 10 open tasks with a question each, 290 done (one of them waits to land)
    task(id, { status: open ? 'running' : 'done', text: `bulk task ${i}` }, [
      open ? { n: 1, title: `Bulk question ${i}`, status: 'needs_input', owner: 'worker-1', needsInput: ask(`Question ${i}: keep the old name?`, NOW - (i + 1) * MIN), replies: [] }
        : { n: 1, title: `Bulk part ${i}`, status: 'done', ...(i === 7 ? { land: landRec(C2, NOW - 3 * MIN) } : {}) },
      { n: 2, title: 'Second part', status: 'done' },
    ]);
  }
  SC.resetSourcesCache(); NY.resetWaiting(); API.invalidate();
  const t0 = performance.now();
  const cold = await API.needsYouState({ force: true });
  const coldMs = performance.now() - t0;
  const coldReads = NY.landScanStats().partReads;
  check('the 10 questions are listed (disk fallback: no dispatcher in this process), and the land wait among the 300 folders', cold.needsYou.questions.length === 10 && eqJ(cold.needsYou.landApprovals.map((x) => x.id), [NY.landId(bulk[7], 1, C2)]), J({ q: cold.needsYou.questions.length, l: cold.needsYou.landApprovals.map((x) => x.id) }));
  const warm = [];
  for (let i = 0; i < 20; i++) { const a = performance.now(); await API.needsYouState({}); warm.push(performance.now() - a); }
  warm.sort((a, b) => a - b);
  console.log(`      cold build ${coldMs.toFixed(1)} ms (its land scan read ${coldReads} part files); warm median ${warm[10].toFixed(2)} ms, max ${warm.at(-1).toFixed(2)} ms`);
  check('warm calls answer in under 50 ms with 300 task folders (every one of 20)', warm.at(-1) < 50, warm.map((x) => x.toFixed(1)).join(' '));
  // the dispatcher's memory: a process that registers a getter (dispatch.mjs registers waitingParts)
  NY.registerWaiting((o) => NY.waitingNow(o));
  NY.waitingNow({});   // the first read seeds from disk once, as at a dispatcher start
  const rebuilds = [];
  for (let i = 0; i < 10; i++) { API.invalidate(); const a = performance.now(); await API.needsYouState({ force: true }); rebuilds.push(performance.now() - a); }
  rebuilds.sort((a, b) => a - b);
  console.log(`      rebuild from the dispatcher's memory: median ${rebuilds[5].toFixed(1)} ms, max ${rebuilds.at(-1).toFixed(1)} ms`);
  // about 1 ms idle (the land scan is served from memory inside RESEED_MS); the bound leaves room for a busy machine
  check('a rebuild from the dispatcher\'s memory stays under 100 ms (median of 10)', rebuilds[5] < 100, rebuilds.map((x) => x.toFixed(1)).join(' '));
  const viaMem = await API.needsYouState({ force: true });
  check('the memory path lists the same questions as the disk path', eqJ(viaMem.needsYou.questions.map((x) => x.id), cold.needsYou.questions.map((x) => x.id)) && viaMem.needsYou.questions.length === 10, J(viaMem.needsYou.questions.map((x) => x.id)));
  NY.registerWaiting(null);
} catch (e) {
  check('the suite ran to its end', false, e?.stack || e);
} finally {
  NY.registerWaiting(null);
  console.log(`\n${pass} passed, ${fail} failed`);
  if (process.argv.includes('--keep')) console.log(`kept the scratch folder ${SCRATCH}`);
  else { try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {} }
  process.exitCode = fail ? 1 : 0;
}
