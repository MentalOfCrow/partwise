#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/revise-limit.mjs: the revise limit. A part whose critic still says REVISE at its last round stops there
// with status revise-limit, its last notes and the commit the critic judged, and one event; nothing else is made.
//
// Covers tools/lib/revise-limit.mjs: atLimit, onReviseLimit (the record, the one event, the one thread line, nothing
// else written), the kept names fixOfTask, fixWorktree, onFixPass and sweep (each answers an honest empty value), and
// deadEnd, waitingDependents and deadEndWait (the parts behind a stopped part wait on a person). It loads that module
// only (it brings events.mjs for the event), after it drops the Claude Code and partwise variables from its env
// (CLAUDE_*, HQ, HQ_*, MOCK_*) and points HQ_ENV at its own scratch state folder, so the one event lands in that
// folder's runtime/events.jsonl. git runs only in a scratch repo standing in for the part's worktree. The fixtures
// tests/fixtures/revise-limit-reached.json and revise-limit-guard-pause.json are read, never written; nothing in the
// repo is written. Made-up values only: worker-1 and so on, task ids like 20260101-0900-a1b2, test@example.com.
//
// Run: node tests/core/revise-limit.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "revise-limit: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('revise-limit', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
const inside = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
if (inside(ENV, ROOT)) { console.log('FAIL  the scratch state folder is inside the repo'); process.exit(1); }
fs.mkdirSync(ENV, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const RL = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'revise-limit.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const FULL = /^[0-9a-f]{40}$/;

// every file under a folder, as slash paths relative to it
function filesUnder(dir) {
  const out = [];
  const walk = (d, rel) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out.push(r); }
  };
  walk(dir, '');
  return out.sort();
}
const EVENTS = path.join(ENV, 'runtime', 'events.jsonl');
const events = () => { try { return fs.readFileSync(EVENTS, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

// a scratch git repo standing in for the part's worktree: the revise limit leaves it as it is
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.error?.message}`);
  return String(r.stdout || '').trim();
}
function scratchRepo(branch) {
  const dir = path.join(SCRATCH, 'repos', 'part');
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'timer.mjs'), 'export const keep = 1;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', branch);
  fs.writeFileSync(path.join(dir, 'timer.mjs'), 'export const keep = 2;\n');
  git(dir, 'commit', '-q', '-am', 'the part');
  return dir;
}
const gitState = (dir) => ({ worktrees: git(dir, 'worktree', 'list', '--porcelain'), branches: git(dir, 'branch', '--list', '--format=%(refname)'), status: git(dir, 'status', '--porcelain'), head: git(dir, 'rev-parse', 'HEAD') });

const FX = readJson(path.join(ROOT, 'tests', 'fixtures', 'revise-limit-reached.json'));
const GP = readJson(path.join(ROOT, 'tests', 'fixtures', 'revise-limit-guard-pause.json'));
const H2 = '9d4be0d1c2a7f3e5b6a8c9d0e1f2a3b4c5d6e7f8', H64 = 'e5'.repeat(32);

// =====================================================================
await section('A. the module: the revise limit and the names it keeps', async () => {
  const names = ['EVENT', 'STATUS', 'atLimit', 'deadEnd', 'deadEndWait', 'fixOfTask', 'fixWorktree', 'onFixPass', 'onReviseLimit', 'sweep', 'waitingDependents'];
  check('it exports exactly STATUS and EVENT (both "revise-limit"), atLimit, onReviseLimit, deadEnd, waitingDependents, deadEndWait and the kept names fixOfTask, fixWorktree, onFixPass and sweep', json(Object.keys(RL).sort()) === json(names) && RL.STATUS === 'revise-limit' && RL.EVENT === 'revise-limit' && names.slice(2).every((n) => typeof RL[n] === 'function'), json(Object.keys(RL)));
  check('the kept names keep the call shapes the dispatcher uses: fixOfTask(task), fixWorktree(task, part, deps) async, onFixPass({ task, part, entry, deps }), sweep({ tasks, partsOf, deps, now })', RL.fixOfTask.length === 1 && RL.fixWorktree.constructor.name === 'AsyncFunction' && RL.fixWorktree.length === 2 && RL.onFixPass.length === 0 && RL.sweep.length === 0 && RL.deadEndWait.length === 1 && RL.waitingDependents.length === 2);
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'revise-limit.mjs'), 'utf8');
  const imports = src.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
  check('its one import is events.mjs (for the one event); no dynamic import, and no file, process or git call of its own', imports.length === 1 && /^import \{ emitEvent \} from '\.\/events\.mjs';\s*$/.test(imports[0]) && !/\bimport\(/.test(src) && !/\b(?:readFileSync|writeFileSync|appendFileSync|mkdirSync|rmSync|renameSync|spawn|spawnSync|execSync|execFile|process\.env)\b/.test(src), json(imports));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
  const texts = [src, fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'revise-limit-reached.json'), 'utf8'), fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'revise-limit-guard-pause.json'), 'utf8'), fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')];
  check('no em or en dash in the module, its two fixtures or this suite', texts.every((x) => !dashes.test(x)));
  const at = [[{ round: 2, maxRounds: 2 }, true], [{ round: 3, maxRounds: 2 }, true], [{ round: '2', maxRounds: '2' }, true], [{ round: 1, maxRounds: 2 }, false], [{ round: 2 }, false], [{ maxRounds: 2 }, false], [{ round: 'x', maxRounds: 2 }, false], [null, false], [undefined, false]];
  check('atLimit: true at or past the last round (round 2 of 2, 3 of 2, numbers as text), false before it or without both numbers', at.every(([p, want]) => RL.atLimit(p) === want), json(at.map(([p]) => RL.atLimit(p))));
});

let stopped = null, task = null, repoDir = null, before = null, gitBefore = null;
await section('B. a REVISE at the last round: the part stops there, keeps its last notes and the judged commit, and one event goes out', async () => {
  const fx = FX || {};
  const crit = fx.part?.critic || {};
  check('the fixture: a running task, its part at round 2 of 2 whose critic said REVISE at round 2 on a full commit (evidence line 2), both rounds REVISE; the control part passed at round 2 and is done', fx.task?.status === 'running' && fx.part?.round === 2 && fx.part?.maxRounds === 2 && crit.verdict === 'REVISE' && crit.round === 2 && FULL.test(crit.head || '') && crit.evidence === 'line 2' && json(fx.verdicts?.map((v) => v.verdict)) === json(['REVISE', 'REVISE']) && json(fx.verdicts?.[1]) === json(crit) && fx.control?.part?.status === 'done' && fx.control?.part?.critic?.verdict === 'PASS', json({ task: fx.task?.status, part: [fx.part?.round, fx.part?.maxRounds, crit.verdict] }));
  repoDir = scratchRepo(fx.part.branch);
  task = { ...clone(fx.task), messages: [] };
  // as the dispatcher hands it over: the part's status and waiting line already set, the critic's entry for this round
  stopped = { ...clone(fx.part), worktree: repoDir };
  gitBefore = gitState(repoDir);
  before = filesUnder(ENV);
  const entry = clone(fx.verdicts[1]);
  const got = RL.onReviseLimit({ task, part: stopped, entry, deps: {} });
  check('onReviseLimit: the part ends revise-limit (not done), its waiting line kept; the task stays running; it answers { status, record, emitted: true }', got?.status === 'revise-limit' && got.emitted === true && stopped.status === 'revise-limit' && stopped.waiting === fx.part.waiting && task.status === 'running' && got.record === stopped.reviseLimit, json(got));
  const want = { round: 2, maxRounds: 2, notes: crit.notes, evidence: 'line 2', head: crit.head, time: crit.time };
  check('the part\'s record: round 2 of 2, the last notes, the evidence line and the full commit the critic judged, at the critic\'s time; part.notes holds the last notes', json(stopped.reviseLimit) === json(want) && stopped.notes === crit.notes, json(stopped.reviseLimit));
  const ev = events();
  const at = `round 2 of 2 on ${crit.head.slice(0, 7)}`;
  check('exactly one event, in the event log under the state folder: type revise-limit, level warn, the task, part 1, the part\'s owner, and a text naming where it stopped and the notes; no part-end event', ev.length === 1 && ev[0].type === 'revise-limit' && ev[0].level === 'warn' && ev[0].task === fx.task.id && ev[0].part === 1 && ev[0].seat === fx.part.owner && ev[0].text === `Part 1 of task ${fx.task.id} stopped at the revise limit (critic REVISE at ${at}): ${crit.notes}` && typeof ev[0].time === 'string', json(ev));
  check('one thread line on the task: where it stopped, that nothing restarts it and no fix task is made, at the critic\'s time', task.messages.length === 1 && json(task.messages[0]) === json({ from: 'hq', part: 1, text: `Part 1 stopped at the revise limit: its critic still says REVISE after ${at}. Nothing restarts it on its own and no fix task is made; read the notes, then cancel the task or plan the fix as a new one.`, time: crit.time }), json(task.messages));
  const made = filesUnder(ENV).filter((f) => !before.includes(f));
  check('nothing else is written: the only new file under the state folder is the event log (no task, backlog, worktree or Needs you file), and the part\'s repo has the same worktrees, branches, head and a clean tree', json(made) === json(['runtime/events.jsonl']) && json(gitState(repoDir)) === json(gitBefore), json({ made, git: gitState(repoDir) }));
  const again = RL.onReviseLimit({ task, part: stopped, entry: clone(fx.verdicts[1]), deps: {} });
  check('the same REVISE again (a re-run of the end handler): nothing new, no second event or thread line; it answers emitted false with the record it has', again?.emitted === false && again.status === 'revise-limit' && json(again.record) === json(want) && events().length === 1 && task.messages.length === 1, json(again));
  const newer = { ...clone(fx.verdicts[1]), head: H2, time: '2025-06-02T12:05:00.000Z', notes: 'Still no case for a reload in tests/core/yarrow-reef.mjs.' };
  const moved = RL.onReviseLimit({ task, part: stopped, entry: newer, deps: {} });
  check('a REVISE at the last round on a newer commit (the critic ran again): that commit and its notes are the record, one more event and thread line, nothing else made', moved?.emitted === true && stopped.reviseLimit.head === H2 && stopped.notes === newer.notes && events().length === 2 && events()[1].text.includes(`round 2 of 2 on ${H2.slice(0, 7)}`) && task.messages.length === 2 && json(filesUnder(ENV).filter((f) => !before.includes(f))) === json(['runtime/events.jsonl']), json(moved));
  const sent = [];
  const p9 = { n: 2, title: 'Part two', status: 'reviewing', round: 3, maxRounds: 3, owner: 'worker-2' };
  const r9 = RL.onReviseLimit({ task: { id: '20260101-0900-a1b2', messages: [] }, part: p9, entry: { round: 3, verdict: 'REVISE', notes: 'n', evidence: 'line 1', head: H64, time: '2026-01-01T10:00:00.000Z' }, deps: { emit: (e) => sent.push(e) } });
  check('deps.emit takes the event when given (the log gets none); a part handed over without status or waiting gets both; a 64-hex commit is kept', r9?.emitted === true && sent.length === 1 && json(sent[0]) === json({ type: 'revise-limit', level: 'warn', seat: 'worker-2', task: '20260101-0900-a1b2', part: 2, text: `Part 2 of task 20260101-0900-a1b2 stopped at the revise limit (critic REVISE at round 3 of 3 on ${H64.slice(0, 7)}): n` }) && events().length === 2 && p9.status === 'revise-limit' && p9.waiting === 'critic still wants changes after the last round' && p9.reviseLimit.head === H64, json({ r9, sent }));
  const heard = [];
  const p10 = { n: 3, status: 'revise-limit', round: 2, maxRounds: 2 };
  RL.onReviseLimit({ part: p10, entry: { round: 2, verdict: 'REVISE', notes: 'x', head: 'abc1234' }, deps: { emit: (e) => heard.push(e) } });
  const p10b = { n: 3, status: 'revise-limit', round: 2, maxRounds: 2 };
  const r10b = RL.onReviseLimit({ part: p10b, entry: { round: 2, verdict: 'REVISE', notes: 'x' }, deps: { emit: () => { throw new Error('the log is gone'); } } });
  check('a short or missing commit is no commit (head null, "round 2 of 2" with no "on"), no task is named when none is given, and an emit that throws stops nothing', p10.reviseLimit.head === null && p10.reviseLimit.evidence === '' && heard.length === 1 && heard[0].task === null && heard[0].text === 'Part 3 stopped at the revise limit (critic REVISE at round 2 of 2): x' && r10b?.status === 'revise-limit' && r10b.emitted === true && p10b.reviseLimit.head === null, json({ heard, r10b }));
  const p11 = { n: 4, status: 'revise-limit', round: 2, maxRounds: 2, critic: { round: 2, verdict: 'REVISE', notes: 'from the part\'s own entry', head: H2, time: '2026-01-01T11:00:00.000Z' } };
  const r11 = RL.onReviseLimit({ task: { id: '20260101-0900-a1b2' }, part: p11, deps: { emit: () => {} } });
  check('with no entry given, the part\'s own critic entry is read; a task with no thread list is left as it is; no part (or none at all) answers null', r11?.record?.head === H2 && p11.notes === 'from the part\'s own entry' && RL.onReviseLimit({ part: null }) === null && RL.onReviseLimit() === null && RL.onReviseLimit({ part: [] }) === null, json(r11));
  const long = `${'word '.repeat(500)}\n\n${'more '.repeat(200)}`;
  const kept = [];
  const p12 = { n: 5, status: 'revise-limit', round: 2, maxRounds: 2 };
  RL.onReviseLimit({ task: { id: '20260101-0900-a1b2', messages: [] }, part: p12, entry: { round: 2, verdict: 'REVISE', notes: long, evidence: `line 1\nline 2`, head: H2, time: '2026-01-01T12:00:00.000Z' }, deps: { emit: (e) => kept.push(e) } });
  check('the notes and evidence are kept as one line each, notes cut at 1500 characters, the event text at 900', p12.reviseLimit.notes.length === 1500 && !/[\r\n]/.test(p12.reviseLimit.notes) && p12.reviseLimit.evidence === 'line 1 line 2' && kept.length === 1 && kept[0].text.length === 900, json({ notes: p12.reviseLimit.notes.length, text: kept[0]?.text.length }));
});

await section('C. the kept names make nothing: no fix task, no fix worktree, no closing PASS, nothing to sweep', async () => {
  const fx = FX || {};
  const tasks = [fx.task, fx.control?.task, task, { id: '20260101-0900-a1b2', fixOf: { task: fx.task?.id, part: 1 } }, { id: 'x', source: { ref: 'fix:20250602-0943-e288:1' } }, {}, null, undefined];
  check('C1 fixOfTask: null for every task, one that still carries an older fix link included (no task is a fix task)', tasks.every((t) => RL.fixOfTask(t) === null));
  const filesBefore = filesUnder(ENV), gitThen = gitState(repoDir);
  const p = RL.fixWorktree(task, stopped, { createTask: () => { throw new Error('no task may be made'); } });
  const v = await p;
  check('Worktree: a promise that resolves false; no worktree is added to the part\'s repo and nothing is written', p instanceof Promise && v === false && json(gitState(repoDir)) === json(gitThen) && json(filesUnder(ENV)) === json(filesBefore), json({ v }));
  const was = clone(stopped), evBefore = events().length;
  const passEntry = { round: 1, verdict: 'PASS', notes: (GP || {}).fixPass || 'pass', evidence: '', seat: 'worker-5', time: '2025-06-02T14:10:00.000Z', head: H2 };
  check('onFixPass: null; a PASS somewhere else closes nothing, the stopped part and its record stay as they were, no event', RL.onFixPass({ task, part: stopped, entry: passEntry, deps: {} }) === null && RL.onFixPass() === null && json(stopped) === json(was) && events().length === evBefore && json(filesUnder(ENV)) === json(filesBefore));
  const calls = [];
  const spy = (name) => (...a) => { calls.push(name); throw new Error(`${name} may not run`); };
  const deps = { createTask: spy('createTask'), loadTask: spy('loadTask'), saveTask: spy('saveTask'), loadPart: spy('loadPart'), savePart: spy('savePart'), thread: spy('thread'), stop: spy('stop') };
  const out = RL.sweep({ tasks: [task], partsOf: () => [stopped], deps, now: Date.parse('2025-06-03T09:00:00.000Z') });
  check('sweep: [] for a task with a stopped part; it asks none of its deps (no task made, saved, stopped or told) and writes nothing', json(out) === '[]' && calls.length === 0 && json(RL.sweep()) === '[]' && json(stopped) === json(was) && json(filesUnder(ENV)) === json(filesBefore), json(calls));
});

await section('D. the parts behind a part stopped at the limit wait on a person', async () => {
  const H = (FX?.part?.critic?.head) || H2;
  const P = (n, status, dependsOn = [], more = {}) => ({ n, title: `Part ${n} of the made-up plan`, status, dependsOn, ...more });
  const one = P(1, 'revise-limit', [], { round: 2, maxRounds: 2, reviseLimit: { round: 2, maxRounds: 2, head: H } });
  const short = H.slice(0, 7);
  const ends = [
    [one, `round 2 of 2 on ${short}`],
    [P(1, 'revise-limit', [], { round: 2, maxRounds: 2, reviseLimit: { round: 2, maxRounds: 2, head: null } }), 'round 2 of 2'],
    [P(1, 'revise-limit', [], { round: 2, maxRounds: 2, critic: { round: 2, head: H } }), `round 2 of 2 on ${short}`],
    [P(1, 'revise-limit', [], { round: 3, maxRounds: 3 }), 'round 3 of 3'],
    [P(1, 'revise-limit', [], { round: 2, maxRounds: 2, reviseLimit: { round: 2, maxRounds: 2, head: 'abc1234' } }), 'round 2 of 2'],
    [P(1, 'done'), null], [P(1, 'queued'), null], [P(1, 'running'), null], [P(1, 'reviewing'), null], [null, null], ['x', null],
  ];
  check('deadEnd: where a stopped part stopped (from its record, else its critic entry, else its rounds; a full commit as 7 characters), null for any part not stopped at the limit', ends.every(([p, want]) => RL.deadEnd(p) === want), json(ends.map(([p]) => RL.deadEnd(p))));
  const parts = [one, P(2, 'queued', [1]), P(3, 'waiting', [2]), P(4, 'running', [1]), P(5, 'queued', [4]), P(6, 'done', [1]), P(7, 'queued', []), P(8, 'queued', [3])];
  check('waitingDependents: the queued or waiting parts behind part 1, directly or through one that waits, with the part they wait through; never through a running part, never a done one or one on nothing', json(RL.waitingDependents(parts, 1)) === json([{ n: 2, title: 'Part 2 of the made-up plan', via: null }, { n: 3, title: 'Part 3 of the made-up plan', via: 2 }, { n: 8, title: 'Part 8 of the made-up plan', via: 3 }]), json(RL.waitingDependents(parts, 1)));
  const byN = Object.fromEntries(parts.map((p) => [p.n, p]));
  const why = `part 1 still wants changes after its last round (round 2 of 2 on ${short}) and nothing restarts it on its own`;
  const w2 = RL.deadEndWait(byN[2], [one], byN);
  check('deadEndWait: part 2 (on part 1) waits on a person: kind fix, owner main, fallback for-main, its text naming part 1 and where it stopped', json(w2) === json({ text: `waiting for part 1: ${why}, so this waits on a person`, wait: { kind: 'fix', owner: 'main', fallback: 'for-main' } }), json(w2));
  const again = P(1, 'queued', [], { round: 2, maxRounds: 2 });
  check('none behind a running part, and none once part 1 is queued again or done (the plain dependency wait stands)', RL.deadEndWait(byN[5], [byN[4]], byN) === null && RL.deadEndWait(byN[2], [again], { ...byN, 1: again }) === null && RL.deadEndWait(byN[2], [P(1, 'done')], byN) === null);
  check('its words are "still wants changes after its last round", the words the wait table reads as a fix wait', /still wants changes after its last round/.test(w2?.text || ''));
  const w3 = RL.deadEndWait(byN[3], [byN[2]], byN), w8 = RL.deadEndWait(byN[8], [byN[3]], byN);
  check('(through part 2) and part 8 (through 3 and 2) wait on part 1 the same way', json(w3) === json({ text: `waiting for part 2: ${why}, so this waits on a person`, wait: { kind: 'fix', owner: 'main', fallback: 'for-main' } }) && w8?.text === `waiting for part 3: ${why}, so this waits on a person`, json([w3, w8]));
  check('nobody waits on a part no other part depends on: waitingDependents gives []', json(RL.waitingDependents(parts, 7)) === '[]' && json(RL.waitingDependents([], 1)) === '[]' && json(RL.waitingDependents(null, 1)) === '[]');
  const plan = [one, P(2, 'queued', [1]), P(3, 'queued', [2]), P(4, 'queued', []), P(5, 'done', [1])];
  check('a plan with a done part 5 and a part 4 on nothing: parts 2 and 3 (3 through 2) are named, not 5 or 4', json(RL.waitingDependents(plan, 1).map((d) => [d.n, d.via])) === json([[2, null], [3, 2]]));
  const nine = P(9, 'revise-limit', [], { round: 1, maxRounds: 1 });
  const both = RL.deadEndWait(P(10, 'queued', [9, 1]), [nine, one], { ...byN, 9: nine });
  check('two stopped parts ahead: both named, in part order, after the parts it waits for', both?.text === `waiting for part 9, 1: ${why}; part 9 still wants changes after its last round (round 1 of 1) and nothing restarts it on its own, so this waits on a person`, json(both));
  check('odd input answers null: no open list, entries that are no parts, a missing byN', RL.deadEndWait(byN[2]) === null && RL.deadEndWait(byN[2], [null, 'x', 3]) === null && RL.deadEndWait(byN[3], [byN[2]]) === null && RL.deadEndWait(null, []) === null);
});

await section('E. a part paused by the guard in its last round, queued again, then a REVISE at the limit', async () => {
  const gp = GP || {};
  check('the fixture: two REVISE rounds on full commits (evidence lines 1 and 2), a guard pause with its rule and reason, and the notes of a PASS', json(gp.verdicts?.map((v) => [v.round, v.verdict, v.evidence])) === json([[1, 'REVISE', 'line 1'], [2, 'REVISE', 'line 2']]) && gp.verdicts.every((v) => FULL.test(v.head)) && typeof gp.pause?.rule === 'string' && typeof gp.pause?.reason === 'string' && typeof gp.fixPass === 'string', json(gp.verdicts?.map((v) => v.round)));
  const t = { id: '20250602-1205-c4d1', text: gp.brief, status: 'running', messages: [] };
  const pauses = [{ round: 2, rule: gp.pause.rule, reason: gp.pause.reason, time: '2025-06-02T13:10:00.000Z' }];
  const part = { n: 1, title: 'Add the upload size limit', kind: 'code', status: 'revise-limit', waiting: 'critic still wants changes after the last round', round: 2, maxRounds: 2, owner: 'worker-6', pauses: clone(pauses), critic: clone(gp.verdicts[1]) };
  const evBefore = events().length, filesBefore = filesUnder(ENV);
  const got = RL.onReviseLimit({ task: t, part, entry: clone(gp.verdicts[1]), deps: {} });
  const ev = events().slice(evBefore);
  check('the REVISE at round 2 of 2 after the pause and the re-queue: revise-limit with round 2\'s notes, evidence and commit, one event and one thread line; the pause on record is kept', got?.emitted === true && part.status === 'revise-limit' && part.reviseLimit.head === gp.verdicts[1].head && part.reviseLimit.evidence === 'line 2' && part.notes === gp.verdicts[1].notes && ev.length === 1 && ev[0].type === 'revise-limit' && ev[0].task === t.id && t.messages.length === 1 && json(part.pauses) === json(pauses) && json(filesUnder(ENV)) === json(filesBefore), json({ got, ev }));
  const was = clone(part);
  const passEntry = { round: 1, verdict: 'PASS', notes: gp.fixPass, evidence: '', seat: 'worker-5', time: '2025-06-02T15:00:00.000Z', head: H2 };
  const swept = RL.sweep({ tasks: [t], partsOf: () => [part], deps: {}, now: Date.parse('2025-06-02T16:00:00.000Z') });
  check('a PASS on the fix\'s notes closes nothing and a sweep makes nothing: the part stays revise-limit as it was, still one event, nothing written', RL.onFixPass({ task: t, part, entry: passEntry, deps: {} }) === null && json(swept) === '[]' && json(part) === json(was) && events().length === evBefore + 1 && json(filesUnder(ENV)) === json(filesBefore));
});

console.log(`\nrevise-limit: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
