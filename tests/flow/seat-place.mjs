#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/seat-place.mjs: the seat rules of a work part (tools/lib/flow/seat-place.mjs): held parts, the seats a
// brief rules out, review parts and their builders, the one question a review part asks, and the reroute reply.
//
// The module exports only the names dispatch.mjs and long-part.mjs call, so its inner rules are checked through those
// names: a cue by what it rules out (placement) or by askDue (which answers only for a review part), a builder walk by
// what it keeps on the part, a git error by the words it leaves in the why.
//   A  the module: its exports, its imports, the names its callers use, routing.mjs's busy words
//   B  held parts                         C  seats a brief rules out          D  placement and the waiting lines
//   E  carry and partFields               F  review parts: cues and kinds     G  builders, with a fake git
//   H  the question                       I  the reroute                      J  builders through real git
// Made-up values only: run slots slot-1 to slot-12 as seats, made-up task ids,
// briefs, commits and paths, and a made-up whole-hour zone (set through TZ) for the clock times of section D. Section J makes a git repo in a scratch folder (tests/lib/scratch.mjs, removed at exit
// unless --keep); every other section uses a fake git and writes nothing. No port, no server, no network.
// Run: node tests/flow/seat-place.mjs [--keep]
// Prints PASS or FAIL per check, then "seat-place: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('flow-seat-place', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
for (const d of ['runtime', 'comms', 'tasks']) fs.mkdirSync(path.join(ENV, d), { recursive: true });
// the modules below read the state folder through config.mjs: point it at the scratch one before they load
const OWN_VARS = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i;
for (const k of Object.keys(process.env)) if (OWN_VARS.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const lib = (...p) => pathToFileURL(path.join(ROOT, 'tools', 'lib', ...p)).href;
const RO = await import(lib('routing.mjs'));
const ACT = await import(lib('actor.mjs'));
const SP = await import(lib('flow', 'seat-place.mjs'));

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 900)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
// A made-up whole-hour zone `ahead` hours ahead of offset zero (negative: behind), built from pieces so no real place's
// zone is named here; the Etc names count the other way round. underZone runs fn with TZ set to it, then puts TZ back.
// The state folder is a scratch one, so config.mjs carries no timeZone key and the modules read the zone from TZ.
const madeUpZone = (ahead) => `${['Et', 'c/'].join('')}${['G', 'MT'].join('')}${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
function underZone(zone, fn) {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try { return fn(); } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
}
const same = (a, b) => json([...a].sort()) === json([...b].sort());
const MIN = 60000;

// ---------- made-up seats, tasks and parts ----------
const SEATS = Array.from({ length: 12 }, (_, i) => `slot-${i + 1}`);
const USER = ACT.ACTORS.find((a) => ACT.actorText(a) === 'the user');
const REPO = path.join(SCRATCH, 'made-up-repo');   // never created: the fake git only compares it
const TID = '20260101-0612-c0de';
const fleetTask = (more = {}) => ({ id: TID, mode: 'fleet', seat: null, cwd: REPO, status: 'running', ...more });
const work = (seat, more = {}) => ({ kind: 'work', seat, round: 1, started: '2026-01-01T01:00:00.000Z', ended: '2026-01-01T01:30:00.000Z', ...more });
const built = (n, seat, more = {}) => ({ n, persona: 'engineer', kind: 'code', prompt: `Build item ${n}.`, status: 'done', owner: seat, authors: [seat], sessionSeat: seat, attempts: [work(seat), { kind: 'critic', seat: 'slot-10', round: 1 }], ...more });
const review = (n, more = {}) => ({ n, persona: 'tester', kind: 'qa', prompt: 'Check the work of the other parts and say go or no-go.', status: 'queued', owner: null, authors: [], sessionSeat: null, attempts: [], ...more });
const loader = (parts) => { const loads = []; const loadPart = (id, k) => { loads.push(k); return parts[k] || null; }; return { loadPart, loads }; };
// fakeGit(out) stands in for git: the log of the task's commits (the call with --grep) answers out.task, any other
// call answers out[<its last argument>], and a key out lacks exits 128 with a bad-revision line
function fakeGit(out = {}) {
  const calls = [];
  const git = (args, o) => {
    calls.push({ args, o });
    const r = args.some((a) => String(a).startsWith('--grep=')) ? 'task' : args[args.length - 1];
    if (!(r in out)) return { status: 128, stdout: '', stderr: `fatal: bad revision '${r}'\n` };
    return typeof out[r] === 'object' ? out[r] : { status: 0, stdout: out[r], stderr: '' };
  };
  return { git, calls };
}
const commit = (message, ...seats) => `\x1e${message}\n\n${seats.map((s) => `Agent-Seat: ${s}`).join('\n')}\n\x1f${seats.join(',')}\n`;
// A cue seen from outside: a witness part of the same task, built on slot-9 with no brief of its own, is ruled out
// exactly when the brief carries a cue (before this part: as an earlier author; after it: as a builder of the review
// part the cue makes). kind code keeps the part from being a review part by its kind.
function cueSeen(text, n = 1, { task = {}, kind = 'code' } = {}) {
  const w = n === 1 ? 2 : 1;
  const witness = { n: w, kind: 'code', owner: 'slot-9', authors: ['slot-9'], attempts: [work('slot-9')] };
  const part = { ...(n == null ? {} : { n }), kind, prompt: text };
  const place = SP.placement(fleetTask(task), part, { loadPart: (id, k) => (k === w ? witness : null), git: fakeGit({ task: '' }).git, seats: SEATS });
  return !!place && place.exclude.includes('slot-9');
}
// A review part seen from outside: askDue answers true only for a review part, given a builder that sits idle
function reviewSeen(task, part) {
  if (!part) return SP.askDue(task, part, { now: 2 * MIN, free: ['slot-9'] });
  const p = { ...part, status: 'waiting', reviewAsk: null, seatWaitSince: new Date(0).toISOString(), builderSeats: ['slot-9'] };
  return SP.askDue(task, p, { now: 2 * MIN, moveAfterMs: MIN, free: ['slot-9'] });
}
// git's own words, a branch, a task id or a commit: none of these may reach a why
const RAW = /fatal|revision|ambiguous|agents\/|origin\/|\d{8}-\d{4}-[0-9a-f]{4}|\b[0-9a-f]{7,40}\b/;
const BUSY = (() => { const s = Object.keys(RO.seatFacts())[0]; return RO.unavailable(s, { busy: new Set([s]) }); })();

// ---------- made-up briefs ----------
const SHA = 'c0ffee1230000000000000000000000000000000';
// a second review with a Step 0 that names five seats, the branch under review and a commit range
const BRIEF_A = [
  `Role: independent security reviewer. Your one deliverable is docs/review/SECOND_REVIEW.md, committed on your part's branch: the short second review of the parser fix as part 1 left it (head ${SHA}, branch agents/slot-8/pw-20260101-0042-a1b2-p1, not landed). Its last line is exactly GO or NO-GO: <why>. You review only: you fix nothing and you change no guard, test or doc file other than that one.`,
  '',
  'Background: the first review (seat slot-7) said NO-GO for one reason, its finding 1. Part 1 (seat slot-8) says it gave the new readings budgets of their own, added the rows that hold the fix and corrected three doc sentences. You decide whether that head may land.',
  '',
  'Step 0, in every link, before anything else',
  '- Your seat is in the run\'s environment. Run git -C "<wt>" log --format="%h %(trailers:key=Agent-Seat,valueonly)" main..c0ffee123 and read the "Seats:" line at the end of <p1>\\result.md.',
  '- If your seat appears in either, or is one of slot-11, slot-4, slot-2, slot-5 or slot-8: write no file, make no commit, and end with exactly one line: Not independent: <why>',
  '- Otherwise save the command and its output in the outputs folder as checks.txt and go on. The dispatcher may run this part as two links; a link on a different seat runs Step 0 again for itself and adds its output to checks.txt.',
].join('\n');
// an independent check that names the authors it expects and, in a qualifying sentence, seats that may take it
const BRIEF_B = [
  'Role: independent checker. Mission: item 4 of task NOTES1. Part 1 corrected the three faults that the earlier review found in the public draft (docs/drafts/public/REVIEW.md, findings F1 to F3). Re-check only the lines part 1 changed and the three numbers against their sources. Then append a short section to REVIEW.md that ends with one verdict line.',
  '',
  '0. Independence comes first. The checker must be a seat that wrote none of NOTES1 or this task. List the Agent-Seat trailers of every commit that touched the folder: git -C "<worktree>" log --format="%h %s %(trailers:key=Agent-Seat,valueonly)" -- docs/drafts/public. Add part 1\'s seat from the part 1 report the dispatcher passed you. Expected authors: slot-8 (the draft), slot-5 (the review) and part 1\'s seat. If your seat is any of them, you are not independent. In that case, change and commit nothing, and stop with a question asking to re-queue this part on a seat that is none of them (slot-10, slot-3, a researcher seat or an engineer seat qualify, unless one of them wrote part 1).',
  '',
  '1. Find what changed. Read REVIEW.md in full and the part 1 report, then run git -C "<worktree>" diff facade123 HEAD -- docs/drafts/public. facade123 landed the review, so part 1\'s commits come after it.',
].join('\n');
// part 1 of BRIEF_B's task: slot-2 wrote it, slot-3 was its critic
const P1 = { n: 1, persona: 'writer', pinned: null, owner: 'slot-2', authors: ['slot-2'], sessionSeat: 'slot-2', status: 'done', attempts: [{ kind: 'work', seat: 'slot-2', round: 1 }, { kind: 'critic', seat: 'slot-3', round: 1 }] };
// three ways a review brief asks for a seat that built none of the work
const W1 = '3. (tester, qa, 60 min, after 2) Item 7, on a seat that built neither part 1 nor part 2.';
const W2 = 'You are the reviewer for task NOTES2, part 4. First: you must be a seat that built none of parts 1 to 3. Compare your seat with the <seat> in each branch name from your inputs (agents/<seat>/...); if it matches any, write REVIEW.md in your outputs folder saying \'reviewer conflict: this seat built part N\' and stop.';
const W3 = 'Role: reviewer for task NOTES3, part 2. Mission: check part 1\'s build against the request\'s items 1 to 6 and say go or no-go for landing in one line, with open items. You review only: no code changes, no commits.\n\nFirst: you must not be a seat that built part 1.';
// builders' words about a later review
const B_PLAN = '## Plan\n\nPlan exactly 2 parts: part 1 builds; part 2 reviews, on a seat that built none of part 1 (the rule this task adds).';
const B_PLAN4 = '## Plan\n\nPlan exactly 4 parts: part 1 gap 1, part 2 gap 2 (after part 1, same files in the web app), part 3 gap 3, part 4 the\nreview on a seat that built none of 1 to 3.';
const B_QUOTED = 'The gaps: (a) its CUES list (about line 91) misses the newer wordings, quoted: "a seat that built neither part 1 nor part 2", "a seat that built none of parts 1 to 3", "built none"; (b) a tester qa part with no such words counts as nothing.';
const B_MISSION = 'Role: dispatch engineer. Mission: the dispatcher never starts a review part on a seat that built the work it reviews, asks you once when only builder seats are free, and gives you a reroute that really moves a waiting part to another seat with a fresh session. A later part checks your branch from another seat.';

// ---------- A ----------
await section('A. the module: exports, imports, the names its callers use, the busy words', () => {
  const WANT = ['KEPT_WAITING', 'SOURCE', 'askDue', 'askOf', 'askOpen', 'boundSeat', 'candidates', 'carry', 'checkChoice', 'closeAsk', 'freedSeat', 'isExcluded', 'openAsk', 'partFields', 'placement', 'reroute', 'rerouteSeatOf'];
  check('A1 it exports exactly the 17 names of the decision table', json(Object.keys(SP).sort()) === json(WANT), json(Object.keys(SP).sort()));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'seat-place.mjs'), 'utf8');
  const specs = [...src.matchAll(/^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]/gm), ...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]).sort();
  check('A2 it imports only node:child_process, ../actor.mjs, ../inbox.mjs and ../local-time.mjs (none of the files that load it)', json(specs) === json(['../actor.mjs', '../inbox.mjs', '../local-time.mjs', 'node:child_process']), json(specs));
  const dispatch = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  const used = [...new Set([...dispatch.matchAll(/\b(?:seatBind|reviewSeat)\.(\w+)/g)].map((m) => m[1]))].sort();
  if (!used.length) console.log('NOTE  dispatch.mjs calls no seatBind. or reviewSeat. name, so A3 checks nothing');
  check('A3 every seatBind.<name> and reviewSeat.<name> that dispatch.mjs calls is exported', used.every((n) => WANT.includes(n)), json(used.filter((n) => !WANT.includes(n))));
  const longPart = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'long-part.mjs'), 'utf8');
  const lp = [...longPart.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*(?:seat-bind|seat-place)\.mjs['"]/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean));
  check('A4 the names long-part.mjs imports for a split part (carry) are exported', lp.length > 0 && lp.every((n) => WANT.includes(n)), json(lp));
  check('A5 SOURCE and KEPT_WAITING are plain values', SP.SOURCE === 'review-seat' && /^waits for a seat that built none of this work/.test(SP.KEPT_WAITING) && !/[\u2013\u2014]/.test(SP.KEPT_WAITING));
  const first = Object.keys(RO.seatFacts())[0];
  const wait = SP.checkChoice({ why: `no free seat (${first}: ${BUSY})`, waitingFor: first }, { bound: null, exclude: [first], why: `${first} (built part 1)` });
  check('A6 checkChoice reads routing.mjs\'s own words for a busy seat and says "left out" instead', !!BUSY && wait.why.includes(`(no free seat (${first}: left out))`) && !wait.why.includes(BUSY) && !('waitingFor' in wait), json({ BUSY, wait }));
  check('A7 candidates offers a seat routing.mjs calls busy as busy, not free and not dropped', json(SP.candidates({ seats: [first], why: () => BUSY })) === json([{ seat: first, free: false }]));
});

// ---------- B ----------
await section('B. held parts: each source holds a part, each other kind does not', () => {
  const p = () => ({ n: 1, prompt: 'Do the thing.', persona: 'engineer', pinned: null });
  const fromOf = (task, part) => SP.placement(task, part, { unavailable: () => '' })?.from;
  check('B1 a fleet task sent to seat S holds every part to S (from the dispatcher)', SP.boundSeat({ id: 't', mode: 'fleet', seat: 'slot-3' }, p()) === 'slot-3' && SP.boundSeat({ id: 't', mode: 'fleet', seat: 'slot-3' }, { ...p(), n: 3 }) === 'slot-3' && fromOf({ id: 't', mode: 'fleet', seat: 'slot-3' }, p()) === 'dispatcher');
  check('B2 a direct task holds its part to its seat', SP.boundSeat({ id: 't', mode: 'direct', seat: 'slot-9', text: 'x' }, p()) === 'slot-9');
  check('B3 a pair task holds its one (doer) part to its seat', SP.boundSeat({ id: 't', mode: 'pair', seat: 'slot-9', text: 'x' }, p()) === 'slot-9');
  check('B4 a plan pin (part.seatBind from plan) holds a part of a fleet task with no seat', SP.boundSeat({ id: 't', mode: 'fleet', seat: null }, { ...p(), seatBind: { seat: 'slot-7', from: 'plan' } }) === 'slot-7' && fromOf({ id: 't', mode: 'fleet', seat: null }, { ...p(), seatBind: { seat: 'slot-7', from: 'plan' } }) === 'plan');
  check('B5 a fleet task with no seat: not held', SP.boundSeat({ id: 't', mode: 'fleet', seat: null }, p()) === null);
  check('B6 a soft session pin alone (part.pinned, no seatBind, no task.seat) does not hold a part', SP.boundSeat({ id: 't', mode: 'fleet', seat: null }, { ...p(), pinned: 'slot-8', sessionSeat: 'slot-8' }) === null);
  check('B8 a quick task is never held', SP.boundSeat({ id: 't', mode: 'direct', seat: 'slot-3', quick: { files: [] } }, p()) === null);
  check('B9 a merge queue unit is never held (a lander task, or a part of kind merge)', SP.boundSeat({ id: 't', mode: 'direct', seat: 'slot-3', by: 'lander', landUnit: { id: 'mq-1' } }, p()) === null && SP.boundSeat({ id: 't', mode: 'fleet', seat: 'slot-3' }, { ...p(), kind: 'merge' }) === null);
  check('B10 main never holds a part', SP.boundSeat({ id: 't', mode: 'fleet', seat: 'main' }, p()) === null && SP.boundSeat({ id: 't', mode: 'fleet' }, { ...p(), seatBind: { seat: 'main', from: 'plan' } }) === null);
  check('B11 a task of another mode (none given) holds nothing through task.seat', SP.boundSeat({ id: 't', seat: 'slot-3' }, p()) === null);
});

// ---------- C ----------
await section('C1. a Step 0 that names five seats, the branch under review and a range', () => {
  const task = { id: '20260101-0353-a1b2', mode: 'fleet', seat: 'slot-3', cwd: REPO };
  const part = { n: 1, prompt: BRIEF_A, persona: 'researcher' };
  const { git, calls } = fakeGit({ 'main..c0ffee123': 'slot-8\n\nslot-8\n' });
  check('the brief carries an independence cue', cueSeen(BRIEF_A, 1));
  const ex = SP.placement(task, part, { loadPart: () => null, git, seats: SEATS, unavailable: () => '' });
  check('it rules out slot-11, slot-4, slot-2, slot-5 and slot-8', ['slot-11', 'slot-4', 'slot-2', 'slot-5', 'slot-8'].every((s) => ex.exclude.includes(s)), json(ex));
  check('it does not rule out slot-7 (the first review, named with no excluding word)', !ex.exclude.includes('slot-7'), json(ex.exclude));
  check('nor slot-3, the seat it was sent to', !ex.exclude.includes('slot-3') && SP.boundSeat(task, part) === 'slot-3', json(ex.exclude));
  check('exactly those five', same(ex.exclude, ['slot-11', 'slot-4', 'slot-2', 'slot-5', 'slot-8']), json(ex.exclude));
  check('the why names the brief, the branch and the range', /slot-8 \(.*its brief leaves it out.*agents\/slot-8\/pw-20260101-0042-a1b2-p1.*main\.\.c0ffee123/.test(ex.why), ex.why);
  check('git ran once, read only: a log of main..c0ffee123 with the Agent-Seat trailer format, in the task\'s repo, under a timeout, never a fetch', calls.length === 1 && calls[0].args[0] === 'log' && calls[0].args.includes('main..c0ffee123') && calls[0].args.includes('--format=%(trailers:key=Agent-Seat,valueonly)') && calls[0].o.cwd === REPO && calls[0].o.timeout > 0 && calls[0].o.timeout <= 10000 && !calls.some((c) => c.args.includes('fetch')), json(calls));
  check('the answer is kept on the part (excludeSeats, excludeWhy, excludeKey, excludeGit) and marked changed', ex.changed === true && same(part.excludeSeats, ex.exclude) && part.excludeWhy === ex.why && typeof part.excludeKey === 'string' && part.excludeGit?.['main..c0ffee123']?.seats?.[0] === 'slot-8');
  const again = SP.placement(task, part, { loadPart: () => null, git, seats: SEATS, unavailable: () => '' });
  check('asked again: the kept answer stands, git does not run again, nothing changed', again.changed === false && calls.length === 1 && same(again.exclude, ex.exclude), json({ changed: again.changed, calls: calls.length }));
  check('isExcluded reads the kept list', SP.isExcluded(part, 'slot-2') && !SP.isExcluded(part, 'slot-7') && !SP.isExcluded(part, null) && !SP.isExcluded(null, 'slot-2'));
});

await section('C2. an independent check: the authors it names and part 1\'s author, not the seats it names as qualifying', () => {
  const T2 = '20260101-0234-b0b0';
  const task = { id: T2, mode: 'fleet', seat: null, cwd: REPO };
  const part = { n: 2, prompt: BRIEF_B, persona: 'operator', flex: true, pinned: null };
  let p1 = JSON.parse(JSON.stringify(P1));
  const loads = [];
  const loadPart = (id, k) => { loads.push(`${id}/${k}`); return k === 1 ? p1 : null; };
  const { git, calls } = fakeGit({ task: '' });
  const ex = SP.placement(task, part, { loadPart, git, seats: SEATS });
  check('it rules out slot-8 and slot-5 (Expected authors) and slot-2 (part 1\'s author, from its record)', ['slot-8', 'slot-5', 'slot-2'].every((s) => ex.exclude.includes(s)), json(ex));
  check('it does not rule out slot-10 or slot-3 (the qualifying sentence)', !ex.exclude.includes('slot-10') && !ex.exclude.includes('slot-3'), json(ex.exclude));
  check('part 1\'s critic seat (slot-3) never counts as an author; exactly the three', same(ex.exclude, ['slot-8', 'slot-5', 'slot-2']), json(ex.exclude));
  check('the parts are read twice, once for the earlier authors and once for the builders: part 1, never its own number, and later numbers only up to the first gap (part 3)', json(loads) === json([`${T2}/1`, `${T2}/3`, `${T2}/1`, `${T2}/3`]), json(loads));
  check('the brief names no range, so the one git read is the task\'s own commits: a read-only log of the commits that name the task id, in the task\'s repo, under a timeout, never a fetch', calls.length === 1 && calls[0].args[0] === 'log' && calls[0].args.includes(`--grep=${T2}`) && calls[0].args.includes('--fixed-strings') && calls[0].o.cwd === REPO && calls[0].o.timeout > 0 && calls[0].o.timeout <= 10000 && !calls.some((c) => c.args.includes('fetch')), json(calls));
  check('part 1\'s author is said once: "wrote part 1", never "built part 1" beside it', /slot-2 \(wrote part 1\)/.test(ex.why) && !/built part 1/.test(ex.why), ex.why);
  const rest = { n: 3, splitFrom: { part: 1 }, owner: 'slot-9', authors: ['slot-9'], attempts: [work('slot-9')] };
  const exRest = SP.placement(task, { n: 2, prompt: BRIEF_B, persona: 'operator' }, { loadPart: (id, k) => (k === 1 ? p1 : k === 3 ? rest : null), git: fakeGit({ task: '' }).git, seats: SEATS });
  check('the rest of an earlier part, numbered after this one by a split (splitFrom), counts as an earlier author', exRest.exclude.includes('slot-9') && /slot-9 \(wrote part 3\)/.test(exRest.why), json(exRest));
  check('the why says who wrote part 1 and whom the brief leaves out', /slot-2 \(wrote part 1\)/.test(ex.why) && /slot-5 \(its brief leaves it out\)/.test(ex.why), ex.why);
  p1 = { ...p1, attempts: [...p1.attempts, { kind: 'work', seat: 'slot-6', round: 2 }] };
  const ex2 = SP.placement(task, part, { loadPart, git, seats: SEATS });
  check('when an earlier part gains an author, the list is worked out again and takes it', ex2.changed === true && ex2.exclude.includes('slot-6') && same(part.excludeSeats, ex2.exclude), json(ex2));
  const ex3 = SP.placement(task, part, { loadPart, git, seats: SEATS });
  check('and is kept again after that', ex3.changed === false && same(ex3.exclude, ex2.exclude));
});

await section('C3. no cue, strong words, qualifying words, quoted cues, a git error, paths, no seat list, refs', () => {
  const task = fleetTask({ id: 't1' });
  const author1 = () => ({ n: 1, owner: 'slot-9', authors: ['slot-9'], attempts: [work('slot-9')] });
  const none = { n: 2, prompt: 'Build the settings page on top of the API. slot-9 wrote the API in part 1; is one of slot-4 or slot-9 free? Use agents/slot-9/api as the base and read main..abc1234 first.', persona: 'engineer' };
  const g0 = fakeGit({});
  const ex = SP.placement(task, none, { loadPart: author1, git: g0.git, seats: SEATS });
  check('a part with no independence cue rules out nothing (author words, branches, ranges and earlier authors need a cue)', ex.exclude.length === 0 && ex.why === '' && g0.calls.length === 0, json({ ex, calls: g0.calls }));
  const strong = { n: 1, prompt: 'Write the FAQ. It must never run on slot-8 tonight. slot-2 is excluded. Not on slot-4 either; prefer slot-3.', persona: 'tester' };
  const ex2 = SP.placement(task, strong, { seats: SEATS });
  check('strong words rule out in any brief (never run on, excluded, not on); the clause that prefers rules out nothing', same(ex2.exclude, ['slot-8', 'slot-2', 'slot-4']), json(ex2.exclude));
  const qual = { n: 2, prompt: 'Role: independent reviewer. slot-10 may take it, unless it wrote part 1. Re-queue on slot-3 if it is not excluded. It should run on slot-6, which qualifies, never on a seat that wrote part 1.', persona: 'tester' };
  const ex3 = SP.placement(task, qual, { loadPart: () => null, seats: SEATS });
  check('sentences with a qualifying word never rule out, even beside author or strong words (may take, re-queue on, should run on, qualifies)', ex3.exclude.length === 0, json(ex3.exclude));
  const quoted = { n: 2, prompt: 'Teach the dispatcher to read cues such as "a seat that wrote none of" and "Not independent", and wait words like "slot-8 and slot-2 are left out".', persona: 'engineer' };
  check('a quoted cue is no cue, and a quoted sentence rules out nothing', !cueSeen(quoted.prompt, 2) && SP.placement(task, quoted, { loadPart: author1, git: fakeGit({}).git, seats: SEATS }).exclude.length === 0);
  const builders = ['The task text binds you: its frozen items 1 and 2 are yours, and part 2 of this task is an independent security reviewer who reads every line you change.', 'Part 2 of this task is an independent security reviewer who reads every changed line of your branch.', 'Carry it onto main, so that part 2, an independent review, can say yes.', 'The independent checker in part 2 re-checks only these lines.'];
  check('a builder\'s brief that names the reviewer after it carries no cue of its own', builders.every((t) => !cueSeen(t, 1)), json(builders.map((t) => cueSeen(t, 1))));
  check('a builder part that continues another seat\'s branch and names the later reviewer rules no one out', SP.placement(fleetTask({ id: 't2' }), { n: 1, prompt: 'Finish the reach side from agents/slot-5/pw-20260101-1248-d00d-p1. Part 2 of this task is an independent security reviewer who reads every line you change.' }, { git: fakeGit({}).git, seats: SEATS }).exclude.length === 0);
  check('the cue words are found: wrote none of, independent (up to two words) before review, reviewer, check or checker, Not independent', ['a seat that wrote none of it', 'Role: independent security reviewer.', 'an independent checker', 'an independent review of part 1', 'end with: Not independent: <why>'].every((t) => cueSeen(t, 1)) && !cueSeen('an independent company', 1) && !cueSeen('Review it carefully.', 1));
  const bad = { n: 1, prompt: 'Role: independent reviewer. Review agents/slot-4/fix-1 and the commits in main..deadbee. If your seat is slot-2, stop.', persona: 'tester' };
  const ex4 = SP.placement(task, bad, { loadPart: () => null, git: fakeGit({}).git, seats: SEATS });
  check('a git error on a range the brief names goes into the why, and the other sources still stand', ex4.exclude.includes('slot-4') && ex4.exclude.includes('slot-2') && /could not read the commits in main\.\.deadbee: fatal: bad revision/.test(ex4.why), json(ex4));
  const after = SP.placement(task, { n: 1, prompt: 'The fix slot-8 made is not on main yet. Run it never on slot-11, slot-4 or slot-7.' }, { seats: SEATS });
  check('"not on" and "never on" rule out only the seats named after them: "the fix slot-8 made is not on main yet" rules out nothing', same(after.exclude, ['slot-11', 'slot-4', 'slot-7']), json(after.exclude));
  check('seat names inside a path or a branch are not read as named seats', SP.placement(task, { n: 1, prompt: 'Never on state\\slot-8\\notes.json paths; never on agents/slot-9/x either.' }, { seats: SEATS }).exclude.length === 0);
  check('without a seat list a seat-shaped name (a name, a hyphen and a number) is found', same(SP.placement(task, { n: 1, prompt: 'It must not run on slot-8 or slot-11.' }).exclude, ['slot-8', 'slot-11']));
  const refs = fakeGit({ 'main..c0ffee123': 'slot-6\n' });
  const exR = SP.placement(task, { n: 1, prompt: 'Role: independent reviewer. Check branch agents/slot-8/pw-1-p1; git diff main...c0ffee123; git log main..<head>' }, { loadPart: () => null, git: refs.git, seats: SEATS });
  check('refs: an agents/<seat>/ branch gives its seat; a...b reads as a..b; a placeholder is skipped', /slot-8 \(its branch agents\/slot-8\/pw-1-p1 is the work checked\)/.test(exR.why) && refs.calls.length === 1 && refs.calls[0].args.at(-1) === 'main..c0ffee123' && /slot-6 \(signed commits in main\.\.c0ffee123\)/.test(exR.why), json({ why: exR.why, calls: refs.calls.map((c) => c.args.at(-1)) }));
});

// ---------- D ----------
// Section D runs under a made-up zone 4 hours behind offset zero: 23:40 at offset zero reads 19:40 there and 01:30 reads
// 21:30 (the day before). Its short name is not letters, so the label is 'local'.
await section('D. placement and the waiting lines', () => underZone(madeUpZone(-4), () => {
  const task = { id: '20260101-0353-a1b2', mode: 'fleet', seat: 'slot-3', cwd: REPO };
  const mk = () => ({ n: 1, prompt: BRIEF_A, persona: 'researcher' });
  const git = fakeGit({ 'main..c0ffee123': 'slot-8\n' }).git;
  const free = SP.placement(task, mk(), { busy: new Set(['slot-9']), unavailable: () => '', git, seats: SEATS });
  check('D1 held and free: the held seat now', free.bound === 'slot-3' && free.from === 'dispatcher' && free.choice.seat === 'slot-3' && free.changed === true, json(free));
  const callerBusy = new Set(['slot-9']);
  const own = SP.placement(task, mk(), { busy: callerBusy, unavailable: () => '', git, seats: SEATS });
  check('D2 the busy set every picker sees gains the ruled-out seats; the caller\'s set is untouched', ['slot-9', 'slot-2', 'slot-8'].every((s) => own.busy.has(s)) && !own.busy.has('slot-7') && json([...callerBusy]) === json(['slot-9']), json([...own.busy]));
  const busy = SP.placement(task, mk(), { unavailable: (s) => (s === 'slot-3' ? BUSY : ''), git, seats: SEATS });
  check('D3 held and busy: it waits, the words name the seat, the dispatcher will not move it', !busy.choice.seat && busy.choice.waitingFor === 'slot-3' && busy.choice.why === `waits for slot-3, the seat it was sent to: ${BUSY}; the dispatcher will not move it`, json(busy.choice));
  const resting = SP.placement(task, mk(), { unavailable: () => 'resting until 2026-01-01T23:40:00.000Z', git, seats: SEATS });
  check('D4 held and resting: "resting until 19:40 local", the clock of the made-up zone with its label', resting.choice.why === 'waits for slot-3, the seat it was sent to: resting until 19:40 local; the dispatcher will not move it', resting.choice.why);
  const model = SP.placement(task, mk(), { unavailable: () => 'resting for model-x until 2026-01-01T01:30:00.000Z', git, seats: SEATS });
  check('D5 every ISO time in the reason reads as a clock time in the made-up zone', /resting for model-x until 21:30 local;/.test(model.choice.why), model.choice.why);
  const plan = SP.placement({ id: 't', mode: 'fleet', seat: null }, { n: 2, prompt: 'Do it.', seatBind: { seat: 'slot-7', from: 'plan' } }, { unavailable: () => 'disabled for dispatch' });
  check('D6 a plan pin says so', plan.choice.why === 'waits for slot-7, the seat its plan pins it to: disabled for dispatch; the dispatcher will not move it', plan.choice.why);
  const threw = SP.placement({ id: 't', mode: 'fleet', seat: null }, { n: 2, prompt: 'Do it.', seatBind: { seat: 'slot-7', from: 'plan' } }, { unavailable: () => { throw new Error('no reading'); } });
  check('D7 an unavailable() that throws reads as its message, never a start', !threw.choice.seat && /: no reading; the dispatcher will not move it$/.test(threw.choice.why), json(threw.choice));
  const exb = SP.placement({ ...task, seat: 'slot-2' }, mk(), { unavailable: () => '', git, seats: SEATS });
  check('D8 held to a seat the brief rules out: it waits and says so, never a start', !exb.choice.seat && exb.choice.waitingFor === 'slot-2' && /^waits for slot-2, the seat it was sent to, but its brief leaves slot-2 out \(.*\): the dispatcher will neither start it there nor move it/.test(exb.choice.why), json(exb.choice));
  const unb = SP.placement({ id: 't', mode: 'fleet', seat: null }, { n: 1, prompt: 'Plain work.' }, { busy: new Set(['x']) });
  check('D9 not held, nothing ruled out: no choice, the busy set as it came', unb.bound === null && unb.choice === null && unb.exclude.length === 0 && json([...unb.busy]) === json(['x']), json(unb));
  check('D10 quick, lander and merge parts: placement answers null (rules of their own)', SP.placement({ id: 't', mode: 'direct', seat: 's', quick: {} }, { n: 1 }) === null && SP.placement({ id: 't', mode: 'fleet', seat: 's' }, { n: 1, kind: 'merge' }) === null && SP.placement({ id: 't', mode: 'direct', seat: 's', by: 'lander', landUnit: {} }, { n: 1 }) === null && SP.placement({ id: 't' }, null) === null);
  const place = { bound: null, exclude: ['slot-4'], why: 'slot-4 (wrote part 1)' };
  const refused = SP.checkChoice({ seat: 'slot-4', note: 'slot 1 of 4 to slot-4 (cold)' }, place);
  check('D11 checkChoice: a pick of a ruled-out seat becomes a wait, never a start, and its note naming that seat goes', !refused.seat && !refused.note && refused.why === 'waits for a seat that did none of this work: slot-4 is left out (slot-4 (wrote part 1)); no other seat is free (slot-4 was picked and refused)', json(refused));
  const kept = { seat: 'slot-10', note: 'slot 1 of 4 to slot-10 (cold)' };
  check('D12 checkChoice: a pick of a seat that qualifies stays as it is', SP.checkChoice(kept, place) === kept);
  const waitOut = SP.checkChoice({ why: `no free engineer seat (slot-4: ${BUSY})`, waitingFor: 'slot-4', note: 'n' }, place);
  check('D13 checkChoice: a wait gets the plain words, calls the ruled-out seat left out (not busy) and never waits for it', waitOut.why === 'waits for a seat that did none of this work: slot-4 is left out (slot-4 (wrote part 1)); no other seat is free (no free engineer seat (slot-4: left out))' && !('waitingFor' in waitOut) && waitOut.note === 'n', json(waitOut));
  check('D14 checkChoice: a wait for another seat keeps that seat', SP.checkChoice({ why: 'x', waitingFor: 'slot-10' }, place).waitingFor === 'slot-10');
  check('D15 checkChoice: a held part, no ruled-out seats or no placement leave the choice alone', (() => { const c = { seat: 'slot-4' }; return SP.checkChoice(c, { ...place, bound: 'slot-4' }) === c && SP.checkChoice(c, { ...place, exclude: [] }) === c && SP.checkChoice(c, null) === c && SP.checkChoice({ seat: 'slot-4', bound: true }, place).seat === 'slot-4'; })());
  const two = SP.checkChoice({ why: '' }, { bound: null, exclude: ['slot-8', 'slot-2'], why: 'they wrote part 1 or the commits it checks' });
  check('D16 the wait words for two seats', two.why === 'waits for a seat that did none of this work: slot-8 and slot-2 are left out (they wrote part 1 or the commits it checks); no other seat is free', two.why);
  const plainBase = SP.checkChoice({ why: 'resting until 2026-01-01T01:30:00.000Z' }, place);
  check('D17 a time in the wait\'s own reason reads as a clock time in the made-up zone too', /\(resting until 21:30 local\)$/.test(plainBase.why), plainBase.why);
}));

// ---------- E ----------
await section('E. carry and partFields: the rest of a split part keeps its binding and its ruled-out list', () => {
  const T2 = '20260101-0234-b0b0';
  const task = { id: T2, mode: 'fleet', seat: null, cwd: REPO };
  const first = { n: 2, prompt: BRIEF_B, persona: 'operator', seatBind: { seat: 'slot-10', from: 'plan' } };
  const loadPart = (id, k) => (k === 1 ? P1 : k === 2 ? { ...first, owner: 'slot-10', authors: ['slot-10'], attempts: [work('slot-10')] } : null);
  SP.placement(task, first, { loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  const spec = SP.carry(first, { title: 'rest', prompt: `${BRIEF_B}\n\n## Split at the 40-minute check`, pinned: null });
  check('E1 the spec keeps seatBind, the ruled-out list and its why, and excludeUpTo is the first share\'s n', json(spec.seatBind) === json(first.seatBind) && same(spec.excludeSeats, first.excludeSeats) && spec.excludeWhy === first.excludeWhy && spec.excludeUpTo === 2 && same(spec.excludeCarried, first.excludeSeats), json(spec));
  const fields = SP.partFields(spec, 'fleet');
  check('E2 partFields brings the carried fields into the new part, as copies', json(fields.seatBind) === json({ seat: 'slot-10', from: 'plan' }) && same(fields.excludeSeats, spec.excludeSeats) && fields.excludeSeats !== spec.excludeSeats && fields.excludeWhy === spec.excludeWhy && same(fields.excludeCarried, spec.excludeCarried) && fields.excludeUpTo === 2, json(fields));
  const rest = { n: 3, ...spec, ...fields };
  const ex = SP.placement(task, rest, { loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  check('E3 the rest (part 3) does not count the first share (part 2, slot-10) as an earlier author', !ex.exclude.includes('slot-10') && same(ex.exclude, ['slot-8', 'slot-5', 'slot-2']), json(ex));
  check('E4 and stays held to the plan\'s seat', SP.boundSeat(task, rest) === 'slot-10');
  const floor = SP.placement(task, { n: 3, prompt: 'Finish the table.', excludeCarried: ['slot-4'], excludeUpTo: 2 }, { seats: SEATS });
  check('E5 the carried list is a floor: a seat it holds stays out though the rest\'s own brief names it nowhere', same(floor.exclude, ['slot-4']) && /slot-4 \(left out of part 2, which this part continues\)/.test(floor.why), json(floor));
  check('E6 carry with no binding or list sets only excludeUpTo; a missing part or spec passes the spec through', json(SP.carry({ n: 4 }, {})) === json({ excludeUpTo: 4 }) && SP.carry(null, 'x') === 'x' && SP.carry({ n: 1 }, null) === null);
  check('E7 partFields: a fleet plan\'s pin holds the part (from plan); none, empty or main holds nothing', json(SP.partFields({ pinned: 'slot-7' }, 'fleet')) === json({ seatBind: { seat: 'slot-7', from: 'plan' } }) && json(SP.partFields({}, 'fleet')) === '{}' && json(SP.partFields({ pinned: '' }, 'fleet')) === '{}' && json(SP.partFields({ pinned: 'main' }, 'fleet')) === '{}');
  check('E8 partFields: a direct or pair part is held through task.seat, not its pin', json(SP.partFields({ pinned: 'slot-7' }, 'direct')) === '{}' && json(SP.partFields({ pinned: 'slot-7' }, 'pair')) === '{}');
  check('E9 partFields: a carried binding wins over a pin, keeps from dispatcher, and main is never carried', json(SP.partFields({ pinned: 'slot-7', seatBind: { seat: 'slot-4', from: 'x' } }, 'fleet')) === json({ seatBind: { seat: 'slot-4', from: 'dispatcher' } }) && json(SP.partFields({ pinned: 'slot-7', seatBind: { seat: 'main', from: 'plan' } }, 'fleet')) === json({ seatBind: { seat: 'slot-7', from: 'plan' } }));
});

// ---------- F ----------
await section('F1. three wordings of "a seat that built none of this" are cues, on a part of any persona', () => {
  const eng = (prompt, n) => ({ n, persona: 'engineer', kind: 'code', prompt });
  check('"on a seat that built neither part 1 nor part 2"', cueSeen(W1, 3) && reviewSeen(fleetTask(), eng(W1, 3)));
  check('"you must be a seat that built none of parts 1 to 3"', cueSeen(W2, 3) && reviewSeen(fleetTask(), eng(W2, 3)));
  check('"you must not be a seat that built part 1"', cueSeen(W3, 2) && reviewSeen(fleetTask(), eng(W3, 2)));
  check('"built none" alone, and the three with no part number known', cueSeen('The reviewer built none.', null) && cueSeen(W1, null) && cueSeen(W3, null));
  check('the older cues still count (wrote none of, independent reviewer, Not independent, independence check, independent checker)', ['a seat that wrote none of it', 'Role: independent security reviewer.', 'end with: Not independent: <why>', 'Run the independence check first.', 'an independent checker'].every((t) => cueSeen(t, 1)));
  check('words that only describe building are no cue', ['The reviewer built the report.', 'It runs on a seat that built the work.', 'Check what part 1 built.', 'an independent company'].every((t) => !cueSeen(t, 2)));
});

await section('F2. kind qa or review makes a review part with no cue; other kinds keep their own rules', () => {
  const t = fleetTask();
  check('kind qa: a review part, with no cue in its brief', reviewSeen(t, review(2)) && !cueSeen(review(2).prompt, 2));
  check('kind qa on any persona (Partwise routes by slot, not persona): a review part', ['engineer', 'researcher', 'writer', 'operator', undefined].every((persona) => reviewSeen(t, review(2, { persona }))));
  check('kind review, the other checking kind: a review part', reviewSeen(t, review(2, { kind: 'review' })));
  check('another kind (write, research, code, report, none) and no cue: not a review part', ['write', 'research', 'code', 'report', null].every((kind) => !reviewSeen(t, review(2, { kind }))));
  check('a merge part, even with a cue: rules of its own', !reviewSeen(t, review(4, { kind: 'merge' })) && !reviewSeen(t, review(4, { kind: 'merge', prompt: W3 })) && SP.placement(t, { n: 1, kind: 'merge' }) === null);
  check('a quick task and a merge queue lander task: rules of their own', !reviewSeen({ ...t, quick: { files: [] } }, review(1)) && !reviewSeen({ ...t, by: 'lander', landUnit: { id: 'mq-1' } }, review(1)));
  check('a direct task reads its task text too', reviewSeen({ id: TID, mode: 'direct', text: W3 }, { n: 1, persona: 'engineer', kind: 'code', prompt: 'See the task.' }) && !reviewSeen({ id: TID, mode: 'fleet', text: W3 }, { n: 1, persona: 'engineer', kind: 'code', prompt: 'See the task.' }));
  check('no part, no task or nothing to read: not a review part', !reviewSeen(t, null) && !reviewSeen(null, review(1)) && !reviewSeen(t, { n: 1 }));
});

await section('F3. a builder\'s brief that mentions a later review is no review part', () => {
  const t = fleetTask();
  const eng = (prompt, n = 1) => ({ n, persona: 'engineer', kind: 'code', prompt });
  check('the plan line "part 1 builds; part 2 reviews, on a seat that built none of part 1" in part 1\'s brief: no cue', !cueSeen(B_PLAN, 1) && !reviewSeen(t, eng(B_PLAN, 1)));
  check('the same line in part 2\'s own brief is its cue', cueSeen(B_PLAN, 2) && reviewSeen(t, eng(B_PLAN, 2)));
  check('"part 4 the review on a seat that built none of 1 to 3" (wrapped): no cue for parts 1 to 3, a cue for part 4', [1, 2, 3].every((n) => !cueSeen(B_PLAN4, n) && !reviewSeen(t, eng(B_PLAN4, n))) && cueSeen(B_PLAN4, 4) && reviewSeen(t, eng(B_PLAN4, 4)), json([1, 2, 3, 4].map((n) => cueSeen(B_PLAN4, n))));
  check('a brief that quotes the wordings in double quotes: quoted, not said', !cueSeen(B_QUOTED, 1) && !reviewSeen(t, eng(B_QUOTED)));
  check('a mission line ("a seat that built the work it reviews", "a later part checks your branch") carries no cue', !cueSeen(B_MISSION, 1) && !reviewSeen(t, eng(`${B_MISSION}\n\n${B_QUOTED}`)));
  check('the older builder briefs still carry none', ['Part 2 of this task is an independent security reviewer who reads every changed line of your branch.', 'Carry it onto main, so that part 2, an independent review, can say yes.', 'The independent checker in part 2 re-checks only these lines.', 'Part 2 checks it on a seat that wrote none of part 1.'].every((x) => !cueSeen(x, 1) && !reviewSeen(t, eng(x))));
  check('a review brief that names the part it checks as an object keeps its cue', ['Review part 1 on a seat that built none of it.', 'Check that part 1 is complete, on a seat that built none of it.'].every((x) => cueSeen(x, 2)));
});

// ---------- G ----------
await section('G1. builders: who built the work a review part checks', () => {
  const p1 = built(1, 'slot-8', { branch: `agents/slot-8/pw-${TID}-p1`, base: 'origin/main' });
  const range = `origin/main..agents/slot-8/pw-${TID}-p1`;
  {
    const part = review(2, { prompt: W3 });
    const { loadPart } = loader({ 1: p1 });
    const { git, calls } = fakeGit({ [range]: 'slot-8\n\n', task: commit(`Task ${TID} part 1: typed lines`, 'slot-8') });
    const place = SP.placement(fleetTask(), part, { loadPart, git, seats: SEATS });
    check('its builder is slot-8, part 1\'s seat; part 1\'s critic seat (slot-10) is not', json(part.builderSeats) === json(['slot-8']) && json(part.builderBy['slot-8'].parts) === json([1]) && place.exclude.includes('slot-8') && !place.exclude.includes('slot-10'), json({ by: part.builderBy, exclude: place.exclude }));
    check('the why says it in plain words: "slot-8 (built part 1)"', part.builderWhy === 'slot-8 (built part 1)', part.builderWhy);
    check('git ran twice, read only: the log of part 1\'s branch from its base and the log of the commits that name the task id, in the task\'s repo, under a short timeout, never a fetch', calls.length === 2 && calls.every((c) => c.args[0] === 'log' && c.o.cwd === REPO && c.o.timeout > 0 && c.o.timeout <= 10000) && calls[0].args.at(-1) === range && calls[1].args.includes(`--grep=${TID}`) && calls[1].args.includes('--fixed-strings') && calls[1].args.includes('--all') && !calls.some((c) => c.args.some((a) => /fetch|pull|push/.test(String(a)))), json(calls));
    check('the answer is kept on the part (builderSeats, builderWhy, builderBy, builderKey, builderGit) and marked changed', place.changed === true && typeof part.builderKey === 'string' && part.builderGit?.['part 1']?.seats?.[0] === 'slot-8' && Array.isArray(part.builderGit?.task?.commits));
    const again = SP.placement(fleetTask(), part, { loadPart, git, seats: SEATS });
    check('asked again with nothing changed: git is not read again', again.changed === false && calls.length === 2 && same(again.exclude, place.exclude), json({ changed: again.changed, calls: calls.length }));
  }
  // Seven parts around review part 2: builders numbered before and after it, a second review, two parts on part 2's own
  // line (a split rest and a chain link), and task commits signed by several seats
  const T = fleetTask();
  const parts = {
    1: built(1, 'slot-4', { branch: `agents/slot-4/pw-${TID}-p1`, base: 'origin/main' }),
    3: built(3, 'slot-9'),   // numbered after the review, still counted
    4: { n: 4, persona: 'researcher', kind: 'research', prompt: 'Role: independent reviewer of part 1.', owner: 'slot-7', authors: ['slot-7'], sessionSeat: 'slot-7', attempts: [work('slot-7')] },   // a second review (its cue), never a builder
    // the rest of part 2 and its chain link: kind code with no cue, so only the review's own line keeps them out
    5: built(5, 'slot-1', { splitFrom: { part: 2 }, prompt: 'The rest of part 2.' }),
    6: built(6, 'slot-6', { chain: { id: 'c1', link: 2, of: 2 }, prompt: 'Go on from link 1 of this chain.' }),
    7: built(7, 'slot-5', { splitFrom: { part: 3 } }),   // cut from part 3, so counted like part 3
  };
  const part = review(2, { chain: { id: 'c1', link: 1, of: 2 }, owner: 'slot-3', authors: ['slot-3'], attempts: [work('slot-3')] });
  const out = {
    [`origin/main..agents/slot-4/pw-${TID}-p1`]: 'slot-4\n\nslot-2\n\n',
    task: [
      commit(`Task ${TID} part 1: the build`, 'slot-4'),
      commit(`Task ${TID} part 2: the review report`, 'slot-3'),   // part 2's report: skipped
      commit(`Task ${TID} part 4: a second opinion`, 'slot-7'),    // the second review's commit: skipped
      commit(`Hand fix for ${TID}`, 'slot-10'),                    // no part number: slot-10 counts
      commit(`Notes for ${TID}`, 'slot-1'),                        // no part number, but slot-1 sits on part 2's own line: skipped
      commit(`Merge agents/slot-9/pw-${TID}-p3 into main`, 'slot-11'),   // names a builder part by its branch
    ].join(''),
  };
  const { loadPart, loads } = loader(parts);
  const { git, calls } = fakeGit(out);
  SP.placement(T, part, { loadPart, git, seats: SEATS });
  const by = part.builderBy || {};
  check('builders: the seats of every other part that is no review part, earlier (1) or later (3, and 7, the rest of 3)', ['slot-4', 'slot-9', 'slot-5'].every((s) => part.builderSeats.includes(s)) && json(by['slot-9']?.parts) === json([3]) && json(by['slot-5']?.parts) === json([7]), json(by));
  check('plus the seats that signed commits on a builder part\'s branch (slot-2) or commits that name the task (slot-10, and slot-11 through the branch name of part 3)', json(by['slot-2']) === json({ parts: [], branches: [1], task: false }) && by['slot-10']?.task === true && by['slot-11']?.task === true, json(by));
  check('never a critic seat, another review part\'s seat (slot-7), the review\'s own seat (slot-3), the rest split off it (slot-1) or its chain link (slot-6)', !['slot-7', 'slot-3', 'slot-1', 'slot-6'].some((s) => part.builderSeats.includes(s)), json(part.builderSeats));
  check('exactly those six, and placement rules them all out', same(part.builderSeats, ['slot-4', 'slot-9', 'slot-5', 'slot-2', 'slot-10', 'slot-11']) && same(part.excludeSeats, part.builderSeats), json(part.builderSeats));
  check('the why, in plain words', /slot-4 \(built part 1\)/.test(part.builderWhy) && /slot-2 \(signed commits on the branch of part 1\)/.test(part.builderWhy) && /slot-10 \(signed commits that name this task\)/.test(part.builderWhy) && /slot-9 \(built part 3\)/.test(part.builderWhy), part.builderWhy);
  check('every part but its own number is read, up to the first gap after it (8)', json(loads) === json([1, 3, 4, 5, 6, 7, 8]), json(loads));
  check('two git reads (part 1 has a branch, parts 3 and 7 have none)', calls.length === 2, json(calls.map((c) => c.args.at(-1))));
  parts[3] = { ...parts[3], authors: ['slot-9', 'slot-8'], attempts: [...parts[3].attempts, work('slot-8', { round: 2 })] };
  const p2 = SP.placement(T, part, { loadPart, git, seats: SEATS });
  check('when a builder part gains a seat, the list is worked out again and takes it; its branch is not read again, the task\'s commits are', p2.changed === true && part.builderSeats.includes('slot-8') && calls.length === 3 && calls[2].args.includes(`--grep=${TID}`), json({ seats: part.builderSeats, calls: calls.length }));
  const tipped = fakeGit({ [`origin/main..agents/slot-4/pw-${TID}-p1`]: 'slot-4\n', task: '' });
  const tip = { ref: 'origin/release', sha: 'a'.repeat(40) };
  const tp = review(2);
  SP.placement(T, tp, { loadPart: loader({ 1: parts[1] }).loadPart, git: tipped.git, seats: SEATS, target: () => tip });
  check('a merge target\'s tip leaves its commits out of the branch walk (^<sha>) and joins the walk\'s stamp', tipped.calls[0].args.includes(`^${tip.sha}`) && /\|not origin\/release@a{40}$/.test(tp.builderGit?.['part 1']?.stamp || ''), json({ args: tipped.calls[0]?.args, stamp: tp.builderGit?.['part 1']?.stamp }));
  const badTip = fakeGit({ [`origin/main..agents/slot-4/pw-${TID}-p1`]: 'slot-4\n', task: '' });
  SP.placement(T, review(2), { loadPart: loader({ 1: parts[1] }).loadPart, git: badTip.git, seats: SEATS, target: () => { throw new Error('no tip'); } });
  SP.placement(T, review(2), { loadPart: loader({ 1: parts[1] }).loadPart, git: badTip.git, seats: SEATS, target: { ref: 'origin/release', sha: 'short' } });
  check('a target that throws or is no ref and full sha: the walk as without one', badTip.calls.filter((c) => !c.args.some((a) => String(a).startsWith('--grep='))).every((c) => !c.args.some((a) => String(a).startsWith('^'))), json(badTip.calls.map((c) => c.args)));
});

await section('G2. builders: git errors in plain words, edges, and the reasons a seat is ruled out', () => {
  const T = fleetTask();
  const p1 = built(1, 'slot-4', { branch: `agents/slot-4/pw-${TID}-p1`, base: 'origin/main' });
  const bad = review(2);
  const place = SP.placement(T, bad, { loadPart: loader({ 1: p1 }).loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  check('a branch that git cannot read: the error goes into the why in plain words and the other sources stand', json(place.exclude) === json(['slot-4']) && place.why === 'slot-4 (built part 1); could not read the commits on the branch of part 1: the branch is gone, landed or deleted', place.why);
  check('git\'s own line (its branch, task id and words) stays out of the why and is kept in the part\'s builderGit record', !RAW.test(place.why) && /^fatal: bad revision 'origin\/main\.\.agents\/slot-4\/pw-/.test(bad.builderGit?.['part 1']?.error || ''), json({ why: place.why, kept: bad.builderGit?.['part 1'] }));
  const waitWords = SP.checkChoice({ why: 'no free engineer seat' }, place).why;
  check('the wait words you read carry no git line, branch, task id or commit', !RAW.test(waitWords) && /^waits for a seat that did none of this work: slot-4 is left out \(slot-4 \(built part 1\); could not read the commits on the branch of part 1: the branch is gone, landed or deleted\)/.test(waitWords), waitWords);
  const branchErr = (answer) => {
    const git = (args) => (args.some((a) => String(a).startsWith('--grep=')) ? { status: 0, stdout: '', stderr: '' } : answer);
    return SP.placement(T, review(2), { loadPart: loader({ 1: p1 }).loadPart, git, seats: SEATS }).why.replace(/^slot-4 \(built part 1\); could not read the commits on the branch of part 1: /, '');
  };
  const words = [
    branchErr({ status: null, stdout: '', stderr: '', error: { message: 'spawnSync git ETIMEDOUT', code: 'ETIMEDOUT' } }),
    branchErr({ status: null, stdout: '', stderr: '', error: { message: 'spawnSync git ENOENT', code: 'ENOENT' } }),
    branchErr({ status: 128, stdout: '', stderr: 'fatal: unable to read tree 0123456789abcdef\n' }),
    branchErr({ status: 128, stdout: '', stderr: "fatal: ambiguous argument 'origin/main..agents/x/y': unknown revision or path not in the working tree.\n" }),
  ];
  check('a timeout, a git that cannot run, any other failure and a missing branch, each in plain words', json(words) === json(['git took longer than 4 seconds', 'git could not be run', 'git failed', 'the branch is gone, landed or deleted']), json(words));
  const slow = SP.placement(T, review(2), { loadPart: loader({ 1: p1 }).loadPart, git: (args) => (args.some((a) => String(a).startsWith('--grep=')) ? { status: null, stdout: '', stderr: '', error: { message: 'spawnSync git ETIMEDOUT', code: 'ETIMEDOUT' } } : { status: 0, stdout: 'slot-4\n', stderr: '' }), seats: SEATS });
  check('a read of the task\'s commits that times out: "could not read the commits that name this task: git took longer than 4 seconds", the records stand', json(slow.exclude) === json(['slot-4']) && slow.why === 'slot-4 (built part 1); could not read the commits that name this task: git took longer than 4 seconds', slow.why);
  const thrown = SP.placement(T, review(2), { loadPart: loader({ 1: p1 }).loadPart, git: () => { throw new Error('spawn git EPERM'); }, seats: SEATS });
  check('a git stand-in that throws reads as an error in plain words, never a crash', json(thrown.exclude) === json(['slot-4']) && /could not read the commits on the branch of part 1: git could not be run/.test(thrown.why), thrown.why);
  const folder = SP.placement(T, review(2), { loadPart: loader({ 1: p1 }).loadPart, git: () => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' }), seats: SEATS });
  check('a folder that is no git repo has no commits to read: no error, the records stand', json(folder.exclude) === json(['slot-4']) && folder.why === 'slot-4 (built part 1)', folder.why);
  const lone = fakeGit({});
  const alone = SP.placement(T, review(1), { loadPart: loader({}).loadPart, git: lone.git, seats: SEATS });
  const onlyReviews = SP.placement(T, review(1), { loadPart: loader({ 2: review(2, { owner: 'slot-7', authors: ['slot-7'], attempts: [work('slot-7')] }) }).loadPart, git: lone.git, seats: SEATS });
  check('a review part with no builder part beside it (alone, or only review parts) has no builders and reads no git', alone.exclude.length === 0 && onlyReviews.exclude.length === 0 && lone.calls.length === 0, json({ alone: alone.exclude, onlyReviews: onlyReviews.exclude, calls: lone.calls.length }));
  const none = loader({ 1: p1 });
  const nbPart = built(2, 'slot-9');
  const nb = SP.placement(T, nbPart, { loadPart: none.loadPart, git: lone.git, seats: SEATS });
  check('a part that is no review part: no builders, no part read, no git, nothing kept for builders', nb.exclude.length === 0 && none.loads.length === 0 && lone.calls.length === 0 && !('builderSeats' in nbPart), json({ nb, loads: none.loads }));
  // the reasons for one seat: parts it built, branches it signed that are not its own parts, and task commits only
  // when nothing else is said
  const rParts = { 1: built(1, 'slot-9', { branch: 'agents/slot-9/b1', base: 'origin/main' }), 2: built(2, 'slot-9'), 3: built(3, 'slot-5', { branch: 'agents/slot-5/b3', base: 'origin/main' }) };
  const rp = review(4);
  SP.placement(T, rp, { loadPart: loader(rParts).loadPart, git: fakeGit({ 'origin/main..agents/slot-9/b1': 'slot-9\n', 'origin/main..agents/slot-5/b3': 'slot-9\nslot-5\n', task: commit(`Fix for ${TID}`, 'slot-9') }).git, seats: SEATS });
  check('reasons: "built part 1 and 2; signed commits on the branch of part 3" (the task commit is not said again)', /slot-9 \(built part 1 and 2; signed commits on the branch of part 3\)/.test(rp.builderWhy), rp.builderWhy);
  const said = review(2, { kind: 'code', prompt: W3 });
  SP.placement(T, said, { loadPart: loader({ 1: built(1, 'slot-9', { branch: 'agents/slot-9/b1', base: 'origin/main' }) }).loadPart, git: fakeGit({ 'origin/main..agents/slot-9/b1': 'slot-9\n', task: commit(`Fix for ${TID}`, 'slot-9') }).git, seats: SEATS });
  check('a part already said as written ("wrote part 1") is not said again as built, signed or named', said.excludeWhy === 'slot-9 (wrote part 1)', said.excludeWhy);
});

await section('G3. the kept list: a review part rules out its builders; a part that is no review part is unchanged', () => {
  const T = fleetTask();
  const parts = { 1: built(1, 'slot-3'), 2: built(2, 'slot-4', { prompt: 'Extend the note of part 1.' }), 4: built(4, 'slot-9') };
  const { loadPart } = loader(parts);
  const rv = review(3);
  const ex = SP.placement(T, rv, { loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  check('a qa part with no cue rules out the builders of parts 1 and 2, and of part 4, a later part', same(ex.exclude, ['slot-3', 'slot-4', 'slot-9']) && same(rv.excludeSeats, ex.exclude) && ex.changed === true, json(ex));
  check('its why: "slot-3 (built part 1)", "slot-9 (built part 4)"', /slot-3 \(built part 1\)/.test(ex.why) && /slot-9 \(built part 4\)/.test(ex.why), ex.why);
  check('isExcluded sees them', SP.isExcluded(rv, 'slot-3') && SP.isExcluded(rv, 'slot-9') && !SP.isExcluded(rv, 'slot-10'));
  const place = SP.placement(T, rv, { busy: new Set(['slot-7']), loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  check('placement: the busy set every pick sees gains the builders', ['slot-3', 'slot-4', 'slot-9', 'slot-7'].every((s) => place.busy.has(s)) && !place.busy.has('slot-10') && place.bound === null);
  check('checkChoice: a pick of a builder becomes a wait that says who is left out', (() => { const c = SP.checkChoice({ seat: 'slot-3' }, place); return !c.seat && /^waits for a seat that did none of this work: .*slot-3.* left out \(.*slot-3 \(built part 1\)/.test(c.why); })());
  const before = json(parts[2]);
  const p2 = JSON.parse(before);
  const ex2 = SP.placement(T, p2, { loadPart, git: fakeGit({}).git, seats: SEATS });
  check('part 2, an engineer code part of the same task: nothing ruled out, no builder fields, a key with no review part', ex2.exclude.length === 0 && ex2.why === '' && !('builderSeats' in p2) && !/review:/.test(p2.excludeKey) && SP.placement(T, JSON.parse(before), { busy: new Set(['x']), loadPart }).exclude.length === 0, json({ ex2, key: p2.excludeKey }));
  const again = SP.placement(T, rv, { loadPart, git: fakeGit({}).git, seats: SEATS });
  check('the review part\'s list is kept: asked again, nothing changed', again.changed === false && same(again.exclude, ex.exclude));
  const bound = SP.placement({ ...T, seat: 'slot-3' }, review(3), { loadPart, git: fakeGit({ task: '' }).git, seats: SEATS, unavailable: () => '' });
  check('a review part sent to a builder seat waits and never starts there', !bound.choice.seat && bound.choice.waitingFor === 'slot-3' && /but its brief leaves slot-3 out/.test(bound.choice.why), json(bound.choice));
  const restRv = review(5, { splitFrom: { part: 2 } });
  const restOf = SP.placement(T, restRv, { loadPart: loader({ 1: built(1, 'slot-3'), 2: built(2, 'slot-4', { prompt: 'The first share of this check.' }) }).loadPart, git: fakeGit({ task: '' }).git, seats: SEATS });
  check('the rest of a review part never counts the share it was split from (part 2, slot-4) as a builder, whatever that share\'s kind', same(restOf.exclude, ['slot-3']) && same(restRv.builderSeats, ['slot-3']), json(restOf));
});

// ---------- H ----------
await section('H. the question: due once after the usual wait, plain words, reroute options', () => {
  const T = fleetTask({ project: 'proj-a' });
  const T0 = Date.parse('2026-01-01T06:00:00.000Z');
  const mk = (more = {}) => review(2, { title: 'Review of part 1, go or no-go', status: 'waiting', seatWaitSince: new Date(T0).toISOString(), builderSeats: ['slot-8'], builderBy: { 'slot-8': { parts: [1], branches: [1], task: true } }, excludeSeats: ['slot-8'], ...more });
  const o = (more = {}) => ({ now: T0 + 3 * MIN, moveAfterMs: 2 * MIN, free: ['slot-8'], exclude: ['slot-8'], ...more });
  check('H1 due: waited moveAfterMs, a builder seat idle, no seat it may take idle', SP.askDue(T, mk(), o()) === true);
  check('H2 not before moveAfterMs, and not while it waits for other things (no seatWaitSince)', !SP.askDue(T, mk(), o({ now: T0 + MIN })) && !SP.askDue(T, mk({ seatWaitSince: null }), o()));
  check('H3 not while a seat it may take is idle; due when that seat cannot take it by the pick\'s own rules (usable)', !SP.askDue(T, mk(), o({ free: ['slot-8', 'slot-4'] })) && SP.askDue(T, mk(), o({ free: ['slot-8', 'slot-4'], usable: (s) => s !== 'slot-4' })) && !SP.askDue(T, mk(), o({ free: ['slot-8', 'slot-4'], usable: () => true })));
  check('H4 not when no builder seat is idle (every seat is busy: the resources decide)', !SP.askDue(T, mk(), o({ free: [] })) && !SP.askDue(T, mk(), o({ free: ['slot-5'], exclude: ['slot-8', 'slot-5'] })));
  check('H5 never a second time (part.reviewAsk), never a part that is no review part, never a running or asking part, never one with no builders', !SP.askDue(T, mk({ reviewAsk: { at: 'x' } }), o()) && !SP.askDue(T, mk({ persona: 'engineer', kind: 'code', prompt: 'Build it.' }), o()) && !SP.askDue(T, mk({ status: 'running' }), o()) && !SP.askDue(T, mk({ status: 'needs_input' }), o()) && !SP.askDue(T, mk({ builderSeats: [] }), o()));
  check('H6 held to a seat it may take, it waits for that seat and nobody is asked; held to a builder, it asks', !SP.askDue(T, mk(), o({ bound: 'slot-4' })) && SP.askDue(T, mk(), o({ bound: 'slot-8', free: [] })));
  check('H7 a usable() that throws counts the seat as able to take it (the question waits)', !SP.askDue(T, mk(), o({ free: ['slot-8', 'slot-4'], usable: () => { throw new Error('x'); } })));
  const why = (s) => ({ 'slot-4': '', 'slot-10': BUSY, 'slot-3': 'resting until 2026-01-05T00:00:00.000Z', 'slot-7': 'disabled for dispatch', 'slot-9': 'not signed in' }[s] ?? 'disabled for dispatch');
  const cands = SP.candidates({ seats: [...SEATS, 'main'], exclude: ['slot-8'], why });
  check('H8 candidates: the seats that could take it, free first; never a builder, main, or a seat that is resting, off or signed out', json(cands) === json([{ seat: 'slot-4', free: true }, { seat: 'slot-10', free: false }]), json(cands));
  check('H9 an old api or allowApi option changes nothing: every free seat is offered', SP.candidates({ seats: ['slot-11', 'slot-12'], why: () => '', api: ['slot-11', 'slot-12'], allowApi: false }).length === 2);
  check('H10 a why() that throws: its message is the reason, so the seat is not offered as free', json(SP.candidates({ seats: ['slot-4'], why: () => { throw new Error('no reading'); } })) === '[]');
  const part = mk();
  const ask = SP.askOf(T, part, { seats: cands, now: T0 + 12 * MIN, free: ['slot-8'] });
  check('H11 the options: one "reroute <seat>" per seat, free ones first and marked, then "keep waiting"', json(ask.options) === json(['reroute slot-4 (free now)', 'reroute slot-10 (busy)', 'keep waiting']) && json(ask.seats) === json(['slot-4', 'slot-10']), json(ask.options));
  check('H12 the question says which seat built the work, how long it waited and that only that seat is free', /slot-8 built part 1/.test(ask.question) && /waited 12 min/.test(ask.question) && /Only slot-8 is free now/.test(ask.question) && /^Part 2 is a review, and the dispatcher never starts a review on a seat that built the work/.test(ask.question), ask.question);
  check('H13 plain words: no task id, no commit, no long dash', !/\d{8}-\d{4}-[0-9a-f]{4}/.test(ask.question) && !/\b[0-9a-f]{7,40}\b/.test(ask.question) && !/[\u2013\u2014]/.test(ask.question + ask.options.join(' ')), ask.question);
  check('H14 every option that reroutes reads back as its seat (a tap on an option sends it as the answer)', ask.options.slice(0, -1).every((opt, i) => SP.rerouteSeatOf({ decision: 'answer', text: opt }) === ask.seats[i]) && SP.rerouteSeatOf({ decision: 'answer', text: ask.options.at(-1) }) === null);
  const task = { ...T, needsInput: false, messages: [] };
  const rec = SP.openAsk(task, part, ask, { now: T0 + 12 * MIN });
  check('H15 openAsk: the part turns to needs input (source review-seat) with the question and options, and records the ask (when, the builders, the seats offered)', part.status === 'needs_input' && part.needsInput.source === SP.SOURCE && part.needsInput.question === ask.question && json(part.needsInput.options) === json(ask.options) && !!rec.at && json(rec.builders) === json(['slot-8']) && json(rec.seats) === json(ask.seats) && rec.waitedMin === 12 && SP.askOpen(part) && /^waiting for your answer/.test(part.waiting), json(part));
  check('H16 the task gets one question line from the dispatcher and task.needsInput', task.needsInput === true && task.messages.length === 1 && task.messages[0].from === 'hq' && task.messages[0].kind === 'question' && task.messages[0].part === 2 && task.messages[0].source === SP.SOURCE);
  check('H17 asked once: it is not due again while open, nor after it is answered', !SP.askDue(T, part, o()) && !SP.askDue(T, { ...part, status: 'waiting', needsInput: null }, o()));
  check('H18 the open question blocks nothing: an idle seat it may take is found, a builder or an unusable seat is not, a held part never', SP.freedSeat(part, { free: ['slot-8', 'slot-4'] }) === 'slot-4' && SP.freedSeat(part, { free: ['slot-8'] }) === null && SP.freedSeat(part, { free: ['slot-4'], usable: () => false }) === null && SP.freedSeat(part, { free: ['slot-4'], bound: 'slot-8' }) === null && SP.freedSeat({ ...part, status: 'waiting' }, { free: ['slot-4'] }) === null);
  check('H19 askOpen is false for another source and for a part that is not asking', !SP.askOpen({ status: 'needs_input', needsInput: { source: 'marker' } }) && !SP.askOpen({ status: 'waiting', needsInput: { source: SP.SOURCE } }) && !SP.askOpen(null));
  const line = SP.closeAsk(task, part, { seat: 'slot-4' });
  check('H20 closeAsk: queued again, the question closed with one plain line, the record kept (so it never asks again)', part.status === 'queued' && part.needsInput === null && part.reviewAsk.closed?.why === 'seat-freed' && /^Part 2 no longer waits for an answer: slot-4, which built none of the work, is free, so the dispatcher places it now/.test(line) && !SP.askDue(T, { ...part, status: 'waiting' }, o()), line);
  const boundAsk = SP.askOf(T, mk(), { seats: cands, now: T0 + 5 * MIN, free: ['slot-4'], bound: 'slot-8' });
  check('H21 a part held to a builder: the question says where it was sent', /It was sent to slot-8, which is one of them/.test(boundAsk.question), boundAsk.question);
  const noSeats = SP.askOf(T, mk(), { seats: [], now: T0 + 5 * MIN, free: ['slot-8'] });
  check('H22 no seat that could take it: the only option is to keep waiting, and the question says so', json(noSeats.options) === json(['keep waiting']) && /the only choice is to keep waiting/.test(noSeats.question), noSeats.question);
});

// ---------- I ----------
await section('I. the reroute: the seat a reply names, plain refusals, the move', () => {
  check('I1 decision reroute with a seat; the seat from its text when the field is missing; none: an empty name the reroute refuses', SP.rerouteSeatOf({ part: 2, decision: 'reroute', seat: 'Slot-10', by: 'main' }) === 'slot-10' && SP.rerouteSeatOf({ decision: 'reroute', text: 'reroute to slot-4 please' }) === 'slot-4' && SP.rerouteSeatOf({ decision: 'reroute' }) === '');
  check('I2 an answer that starts with reroute and a seat name: "reroute slot-10 (free now)", "Reroute it to slot-4.", "re-route part 2 to seat slot-7", "reroute main"', SP.rerouteSeatOf({ decision: 'answer', text: 'reroute slot-10 (free now)' }) === 'slot-10' && SP.rerouteSeatOf({ text: 'Reroute it to slot-4.' }) === 'slot-4' && SP.rerouteSeatOf({ text: 're-route part 2 to seat slot-7' }) === 'slot-7' && SP.rerouteSeatOf({ decision: 'answer', text: 'reroute main' }) === 'main');
  check('I3 every other reply is no reroute: an answer that names no seat, reroute later in the text, approve, deny, dismiss, park', [{ decision: 'answer', text: 'reroute the request through the proxy' }, { decision: 'answer', text: 'keep waiting' }, { text: 'please reroute slot-10' }, { decision: 'approve', text: 'reroute slot-10' }, { decision: 'deny' }, { decision: 'dismiss' }, { decision: 'park', text: 'reroute slot-10' }, {}, null].every((b) => SP.rerouteSeatOf(b) === null));
  check('I4 a seat of the list handed in counts too, also one that is not seat-shaped', SP.rerouteSeatOf({ text: 'reroute lab-one' }) === null && SP.rerouteSeatOf({ text: 'reroute lab-one' }, { seats: ['lab-one'] }) === 'lab-one');
  const T = fleetTask();
  const parts = { 1: built(1, 'slot-8') };
  const deps = (more = {}) => ({ seats: [...SEATS, 'main'], loadPart: loader(parts).loadPart, git: fakeGit({ task: '' }).git, by: 'main', ...more });
  // a review part that ran on its builder, stopped and asked
  const stuck = () => review(2, { status: 'needs_input', owner: 'slot-8', authors: ['slot-8'], sessionSeat: 'slot-8', sessionId: 'builder-session', pinned: 'slot-8', followup: 'old follow-up', seatWaitSince: '2026-01-01T06:00:00.000Z', attempts: [work('slot-8', { outcome: 'asked (marker)' })], needsInput: { question: 'This seat built part 1. Move the review?', blocked: [], options: [], source: 'marker', asked: '2026-01-01T06:10:00.000Z', seat: 'slot-8', sessionId: 'builder-session' }, worktree: 'wt/p2', branch: 'agents/slot-8/x', base: 'origin/main' });
  const refusals = [
    ['a builder seat, for a review part: 409, the refusal names the seat\'s part and the seats that built none of it', 'slot-8', 409, /^slot-8 built part 1 of this task, so it cannot take part 2, the review of that work\. Seats that built none of it: .*slot-10.*slot-4/],
    ['an unknown seat: 400', 'slot-99', 400, /^unknown seat slot-99: there is no seat of that name\. Seats that can take it: /],
    ['main: 400', 'main', 400, /^main never takes dispatched work/],
    ['no seat: 400', '', 400, /^reroute needs a seat name: reroute <seat>/],
  ];
  const strip = (p) => json({ ...p, builderSeats: 0, builderWhy: 0, builderBy: 0, builderKey: 0, builderGit: 0 });
  for (const [name, seat, status, re] of refusals) {
    const p = stuck(), before = strip(p);
    const r = SP.reroute(T, p, seat, deps());
    check(`I5 refused, ${name}; the part is left as it was`, r.ok === false && r.status === status && re.test(r.error) && p.status === 'needs_input' && p.sessionId === 'builder-session' && strip(p) === before, json(r));
  }
  check('I6 the builder refusal never lists a builder or main', (() => { const r = SP.reroute(T, stuck(), 'slot-8', deps()); const list = (r.error.split('Seats that built none of it: ')[1] || '').replace(/\.$/, '').split(/, | and /); return list.length > 0 && !list.some((s) => ['slot-8', 'main'].includes(s)) && list.includes('slot-3') && list.includes('slot-11'); })());
  for (const status of ['running', 'reviewing', 'done', 'failed', 'cancelled', 'parked', 'paused']) {
    const r = SP.reroute(T, { ...stuck(), status, needsInput: null }, 'slot-10', deps());
    check(`I7 refused, a part that is ${status}: 409 in plain words`, r.ok === false && r.status === 409 && /^part 2 is (running on slot-8|in review|done|failed|cancelled|parked|paused): only a part that is queued, waiting or asking a question can be moved to another seat$/.test(r.error), json(r));
  }
  // deps.live: the dispatcher has begun a run of this part that is not saved yet, so the file still says queued or waiting
  for (const [name, status, live, words] of [
    ['queued on disk, its start claimed on slot-4', 'queued', { seat: 'slot-4', starting: true }, 'part 2 is starting on slot-4: only a part that is queued, waiting or asking a question can be moved to another seat'],
    ['waiting on disk, its start claimed on slot-4', 'waiting', { seat: 'slot-4', starting: true }, 'part 2 is starting on slot-4: only a part that is queued, waiting or asking a question can be moved to another seat'],
    ['queued on disk while its run is live on slot-4', 'queued', { seat: 'slot-4', starting: false }, 'part 2 is running on slot-4: only a part that is queued, waiting or asking a question can be moved to another seat'],
  ]) {
    const q = { ...stuck(), status, needsInput: null }, before = json(q);
    const r = SP.reroute(T, q, 'slot-10', deps({ live }));
    check(`I8 refused, a part ${name}: 409 "${words.split(':')[0]}", and the part is left as it was (no seatBind, no reroute, no reply)`, r.ok === false && r.status === 409 && r.error === words && json(q) === before && !q.seatBind && !q.reroutes, json(r));
  }
  check('I9 refused: a finished task (409 "task is done"), and a quick, lander or merge part (rules of their own)', SP.reroute({ ...T, status: 'done' }, stuck(), 'slot-10', deps()).error === 'task is done' && SP.reroute(T, { ...stuck(), kind: 'merge' }, 'slot-10', deps()).status === 409 && /places by its own rules/.test(SP.reroute({ ...T, quick: {} }, stuck(), 'slot-10', deps()).error) && SP.reroute({ ...T, by: 'lander', landUnit: {} }, stuck(), 'slot-10', deps()).status === 409 && SP.reroute(T, null, 'slot-10', deps()).status === 404);
  check('I10 refused: a seat the part\'s brief leaves out, for any part', (() => { const r = SP.reroute(T, { ...built(3, null), status: 'waiting', excludeSeats: ['slot-2'], excludeWhy: 'slot-2 (its brief leaves it out)' }, 'slot-2', deps()); return r.status === 409 && /^the brief of part 3 leaves slot-2 out \(slot-2 \(its brief leaves it out\)\)/.test(r.error); })());
  const p = stuck();
  const r = SP.reroute(T, p, 'slot-10', deps({ text: 'reroute slot-10 (free now)' }));
  check('I11 moved: held to the named seat, so the move rule and the any-seat fallback leave it there', r.ok === true && json(p.seatBind) === json({ seat: 'slot-10', from: 'dispatcher', by: 'reroute' }) && SP.boundSeat(T, p) === 'slot-10' && p.pinned === 'slot-10', json(p.seatBind));
  check('I12 its session, follow-up and seat wait are cleared and it is queued: the next start cannot resume the builder\'s session', p.sessionId === null && p.sessionSeat === null && p.followup === null && p.seatWaitSince === null && p.status === 'queued' && p.needsInput === null, json({ s: p.sessionId, seat: p.sessionSeat, f: p.followup, w: p.seatWaitSince, st: p.status }));
  check('I13 its worktree and branch stay as they are', p.worktree === 'wt/p2' && p.branch === 'agents/slot-8/x' && p.base === 'origin/main' && p.owner === 'slot-8');
  check('I14 the reply is recorded (decision reroute, by, the question it answered) and the move kept (from, to)', p.replies.length === 1 && p.replies[0].decision === 'reroute' && p.replies[0].by === 'main' && p.replies[0].seat === 'slot-10' && /built part 1/.test(p.replies[0].question) && p.replies[0].text === 'reroute slot-10 (free now)' && p.reroutes[0].to === 'slot-10' && p.reroutes[0].from === 'slot-8', json(p.replies));
  check('I15 one thread line: "Main moved part 2 to slot-10; it starts a fresh session there."', r.line === 'Main moved part 2 to slot-10; it starts a fresh session there.' && json(r.result) === json({ ok: true, part: 2, decision: 'reroute', seat: 'slot-10', status: 'queued', sessionId: null }), r.line);
  check('I16 the moved part then waits for that seat with the held-part words, or starts there', (() => { const d = deps(); const waits = SP.placement(T, p, { loadPart: d.loadPart, git: d.git, seats: SEATS, unavailable: () => BUSY }); const starts = SP.placement(T, p, { loadPart: d.loadPart, git: d.git, seats: SEATS, unavailable: () => '' }); return waits.choice.why === `waits for slot-10, the seat it was sent to: ${BUSY}; the dispatcher will not move it` && starts.choice.seat === 'slot-10'; })());
  for (const status of ['queued', 'waiting']) { const q = { ...stuck(), status, needsInput: null }; check(`I17 a ${status} part moves too`, SP.reroute(T, q, 'slot-4', deps()).ok === true && q.seatBind.seat === 'slot-4' && q.status === 'queued'); }
  check('I18 a part that is no review part may move to any seat, also one that built another part', (() => { const q = { ...built(3, null), status: 'waiting' }; return SP.reroute(T, q, 'slot-8', deps()).ok === true && q.seatBind.seat === 'slot-8'; })());
  check('I19 any run slot is taken, an old allowApi flag on the task or not; the user\'s own reply and main\'s say so in the line', SP.reroute({ ...T, allowApi: false }, stuck(), 'slot-11', deps()).ok === true && SP.reroute(T, stuck(), 'slot-12', deps()).ok === true && SP.reroute(T, stuck(), 'slot-4', deps({ by: USER })).line === 'The user moved part 2 to slot-4; it starts a fresh session there.' && SP.reroute(T, stuck(), 'slot-4', deps({ by: 'main' })).line === 'Main moved part 2 to slot-4; it starts a fresh session there.');
  check('I20 an origin is kept on the reply when given', (() => { const q = stuck(); SP.reroute(T, q, 'slot-4', deps({ by: USER, origin: 'phone' })); return q.replies[0].origin === 'phone' && q.replies[0].by === USER; })());
});

// ---------- J ----------
await section('J. builders through real git: a builder part\'s branch and the commits that name the task', () => {
  const PROJ = path.join(SCRATCH, 'proj');
  fs.mkdirSync(PROJ, { recursive: true });
  const gitIn = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', '-C', PROJ, ...a], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (r.status) throw new Error(`git ${a.join(' ')}: ${r.stderr || r.error?.message}`);
    return String(r.stdout || '').trim();
  };
  gitIn('init', '-q');
  fs.writeFileSync(path.join(PROJ, 'README.md'), 'scratch project\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'base');
  const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-0101-abcd`;   // dated today: the task log read starts a day before the id's date
  const branch = `agents/slot-4/pw-${id}-p1`;
  const commitFile = (file, msg) => { fs.writeFileSync(path.join(PROJ, file), `${msg}\n`); gitIn('add', file); gitIn('commit', '-q', '-m', msg); };
  const base = gitIn('rev-parse', '--abbrev-ref', 'HEAD');
  gitIn('checkout', '-q', '-b', branch);
  commitFile('f-build.txt', `Task ${id} part 1: the build\n\nBody line.\n\nCo-Authored-By: X <x@example.com>\nAgent-Seat: slot-4`);
  commitFile('f-help.txt', 'A helper change on the same branch\n\nAgent-Seat: slot-2');
  gitIn('checkout', '-q', base);
  gitIn('checkout', '-q', '-b', `f-side-${process.pid}`);
  commitFile('f-fix.txt', `Hand fix for ${id}\n\nAgent-Seat: slot-10`);
  commitFile('f-report.txt', `Task ${id} part 2: the review report\n\nAgent-Seat: slot-3`);
  commitFile('f-other.txt', 'Unrelated work\n\nAgent-Seat: slot-9');
  gitIn('checkout', '-q', base);
  const T = { id, mode: 'fleet', cwd: PROJ, status: 'running' };
  const parts = { 1: built(1, 'slot-4', { branch, base }) };
  const rv = review(2, { owner: 'slot-3', authors: ['slot-3'], attempts: [work('slot-3')] });
  const place = SP.placement(T, rv, { loadPart: (t, k) => parts[k] || null, seats: SEATS });
  check('real git, no error: the builder (slot-4), the seat that signed a commit on its branch (slot-2) and the seat that signed a commit naming the task (slot-10)', json(rv.builderSeats) === json(['slot-10', 'slot-2', 'slot-4']) && !/could not read/.test(place.why), json({ seats: rv.builderSeats, why: place.why, git: rv.builderGit }));
  check('the review part\'s own report commit (it names part 2) and a commit that does not name the task build nothing', !rv.builderSeats.includes('slot-3') && !rv.builderSeats.includes('slot-9') && json(rv.builderBy['slot-2']) === json({ parts: [], branches: [1], task: false }) && rv.builderBy['slot-10'].task === true, json(rv.builderBy));
  const goneRv = review(2);
  const gone = SP.placement(T, goneRv, { loadPart: (t, k) => (k === 1 ? built(1, 'slot-4', { branch: 'agents/slot-4/no-such-branch', base }) : null), seats: SEATS });
  check('a branch that is gone (as after it landed and was deleted): said in plain words, and the records and the task\'s commits stand', gone.exclude.includes('slot-4') && gone.exclude.includes('slot-10') && gone.why.endsWith('could not read the commits on the branch of part 1: the branch is gone, landed or deleted'), json(gone));
  check('real git\'s own line (the branch name) stays out of the why, kept in the builderGit record', !/agents\/|fatal|revision|ambiguous/.test(gone.why) && /no-such-branch/.test(goneRv.builderGit?.['part 1']?.error || ''), json({ why: gone.why, kept: goneRv.builderGit?.['part 1'] }));
  const PLAIN = path.join(SCRATCH, 'plain');
  fs.mkdirSync(PLAIN, { recursive: true });
  const plain = SP.placement({ ...T, cwd: PLAIN }, review(2), { loadPart: (t, k) => parts[k] || null, seats: SEATS });
  check('a task folder that is no git repo: no error, the records stand', json(plain.exclude) === json(['slot-4']) && plain.why === 'slot-4 (built part 1)', json(plain));
});

console.log(`\nseat-place: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
