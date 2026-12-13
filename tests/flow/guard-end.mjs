#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/guard-end.mjs: a run that ends on a guard denial never asks the user to approve the call
// (tools/lib/flow/guard-end.mjs onGuardEnd and committed). A SECURITY-class suite: every check of the older suite is
// here, on made-up values, either kept (the same assertion) or rewritten at module level where the older check ran
// the in-process dispatcher (dispatch.mjs loads only once part 2 rewires its imports; what dispatch does with each
// answer is its own code). The parser and the denial reader are not exported, so their checks go through onGuardEnd's
// answer (guard[].rule, reason, alt; other[]).
//
// Older checks and where each went (in the older suite's order):
//   parser: full reason E1 | no tail E2 | extra colons E3 | behind a label E4 | folded lines E5 | empty reason E6 |
//     no rule E7 | the 12 wrong prefixes and non-texts E8.1 to E8.12 | 1 MB in linear time E9
//   denials and note: guard and mode denials apart U1 | no denials U2 | the full reason from the run output U3 | an
//     earlier run's reason U4 | a classifier reject U5 | the violations fallback U6, its kebab rule U7, the lines that
//     do not count U8 | the note's rule, reason, "do not retry" and alternative U9 | the default alternative U10 |
//     no dash in the note U11
//   paused seat: P1 to P6, kept
//   finished work (three made-up cases standing in for the older fixture): G1 to G3 on the cases; per case and run
//     G4 to G12 (committed, review, status, no flag or prompt change, outcome, note, thread, event, result.md); G13 an
//     earlier result.md; G14 to G16 no commits; G17, G18 no report
//   no worktree (the reportedPartReview switch): R1 to R5 per case, kept
//   the dispatcher's runs, rewritten at module level: D0 the scratch state folder (was: the dispatcher runs on it);
//     the re-queue checks Q1 to Q9 for each of (a) A, (a error) AE, (d) DM, (f) F and the real hook X: no question and
//     no needs input (Q1, Q2), the attempt's outcome and the resume on the same seat (Q3), guardRequeues (Q4), the
//     follow-up the resumed session gets (Q5), the part's prompt (Q6), the event (Q7), no failure and no flag (Q8),
//     the other calls listed (Q9); A9 the alternative in full, A10 the thread line, AE9 no worker error counted;
//     (b) B1 to B9 (B7: the one high flag goes through the dispatcher's flag callback; B9: failed with no followup,
//     so nothing resumes it); (c) C1 to C7: a non-guard denial answers null and changes nothing (part, thread, events,
//     attempts, allowed tools, result.md), so the ask and Approve path stays the dispatcher's own; CA1 a classifier
//     denial; X1 the real hook denies and logs the call, then the re-queue checks (it has the prefix), X1b the older
//     check's no-prefix branch: that reason without the prefix keeps the needs-input path; GE1 to GE9 a committed part through review, the critic prompt
//     carrying the note (run-prompt.mjs criticPrompt)
//   New, with no older check: N1 to N6 (the no-worktree rule fails closed on each missing fact), N7 the hook's own
//   rule names count as cleanup, N8 committed's answer shape.
// It points HQ_ENV at its own scratch state folder before it loads the modules, so events, violations and the switch
// file are the scratch ones. git runs only in scratch repos (test identity, no signing). The real guard hook runs once
// with a scratch state folder. Made-up run slots (slot-1 and so on), task ids and calls; nothing in the repo is written.
//
// Run: node tests/flow/guard-end.mjs [--keep]
// Prints PASS or FAIL per check, then "guard-end: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('flow-guard-end', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
for (const d of ['runtime', 'comms', 'tasks']) fs.mkdirSync(path.join(ENV, d), { recursive: true });
const OWN_VARS = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i;
for (const k of Object.keys(process.env)) if (OWN_VARS.test(k)) delete process.env[k];
const CLEAN_ENV = { ...process.env };
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const mod = (...p) => import(pathToFileURL(path.join(ROOT, 'tools', ...p)).href);
const CFG = await mod('lib', 'config.mjs');
const G = await mod('lib', 'flow', 'guard-end.mjs');
const RP = await mod('lib', 'strategy', 'run-prompt.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const events = (id) => jsonl(path.join(ENV, 'runtime', 'events.jsonl')).filter((e) => e.task === id);
const readMaybe = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);   // the two long dash characters, from their codes

const RULE = 'rm-recursive';
const ALT = 'node tools/scratch-clean.mjs <folder> (dry run, then --apply).';
const SEAT = 'slot-1';
let seq = 0;
const TID = () => `20260101-0900-u${String(++seq).padStart(3, '0')}`;
const deny = (cmd, reason, extra = {}) => ({ tool: 'Bash', toolUseId: null, input: { command: cmd }, action: `Bash: ${cmd}`, reason, ...extra });
// dispatch's endAttempt: the last open attempt of that kind ends with the outcome
const endAttempt = (obj, kind, outcome) => { const a = [...(obj.attempts || [])].reverse().find((x) => x.kind === kind && !x.ended); if (a) Object.assign(a, { ended: new Date().toISOString(), outcome }); };
const newPart = (extra = {}) => ({ n: 1, title: 'Made-up part', prompt: 'Do the made-up part.', attempts: [{ kind: 'work', seat: SEAT, started: new Date().toISOString() }], status: 'running', sessionSeat: SEAT, ...extra });
const lastWork = (part) => part.attempts.filter((a) => a.kind === 'work').at(-1);
// one guard-ended run through onGuardEnd with dispatch's helpers; returns the answer and what it touched
function end({ task = { id: TID(), messages: [] }, part = newPart(), seat = SEAT, r, outFile = null, committed = () => ({ ahead: 0 }) }) {
  const flags = [], writes = [];
  const g = G.onGuardEnd({ task, part, seat, r, outFile, flag: (...a) => flags.push(a), endAttempt, writeFile: (p, t) => { writes.push([p, t]); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); }, committed });
  return { g, task, part, flags, writes };
}
// the parser through onGuardEnd: the first guard entry, or null when the reason is no guard denial
const parsed = (reason) => end({ r: { text: '', denials: [deny('rm -rf x', reason)] } }).g?.guard?.[0] ?? null;

await section('D0: the scratch state folder', async () => {
  check('D0 config.mjs reads the scratch state folder, so events and violations land there', CFG.IS_SCRATCH && path.resolve(CFG.ENV) === path.resolve(ENV), CFG.ENV);
  check('the module exports onGuardEnd and committed only', json(Object.keys(G).sort()) === json(['committed', 'onGuardEnd']), json(Object.keys(G)));
});

await section('E: reading a guard reason', async () => {
  const full = parsed(`Partwise guard: ${RULE}: Recursive deletes are blocked for runs. Allowed instead: ${ALT}`);
  check('E1 full reason: rule, reason and alternative', full?.rule === RULE && full.reason === 'Recursive deletes are blocked for runs.' && full.alt === ALT, json(full));
  const noAlt = parsed('Partwise guard: write-outside: Writes outside the worktree are blocked.');
  check('E2 no "Allowed instead:" tail: alt is null', noAlt?.rule === 'write-outside' && noAlt.reason === 'Writes outside the worktree are blocked.' && noAlt.alt === null, json(noAlt));
  const colons = parsed('Partwise guard: hold-rule: Hold stop: site.example.invalid/page: a held page. Allowed instead: leave it to the user: write a NEEDS YOU: line.');
  check('E3 extra colons in the reason and the alternative stay in them', colons?.rule === 'hold-rule' && colons.reason === 'Hold stop: site.example.invalid/page: a held page.' && colons.alt === 'leave it to the user: write a NEEDS YOU: line.', json(colons));
  const labelled = parsed(`hook: Partwise guard: ${RULE}: Recursive deletes are blocked for runs.`);
  check('E4 behind the runner\'s "hook: " label', labelled?.rule === RULE && labelled.reason === 'Recursive deletes are blocked for runs.', json(labelled));
  const multi = parsed(`Partwise guard: ${RULE}:\n  Recursive deletes\n are blocked.   Allowed instead:\n ${ALT}`);
  check('E5 line breaks and runs of spaces are folded', multi?.rule === RULE && multi.reason === 'Recursive deletes are blocked.' && multi.alt === ALT, json(multi));
  const emptyReason = parsed('Partwise guard: hold-rule: Allowed instead: leave held pages to the user.');
  check('E6 an empty reason with an alternative', emptyReason?.rule === 'hold-rule' && emptyReason.reason === '' && emptyReason.alt === 'leave held pages to the user.', json(emptyReason));
  const noRule = parsed('Partwise guard: something went wrong without a rule');
  check('E7 the prefix with no rule: still a guard denial, rule "unknown"', noRule?.rule === 'unknown' && noRule.reason === 'something went wrong without a rule', json(noRule));
  const bads = ['partwise guard: rm-recursive: no.', 'Partwise-guard: rm-recursive: no.', 'Guard: rm-recursive: no.', 'Partwise guard rm-recursive: no.', 'Partwise Guard: rm-recursive: no.', 'Partwiseguard: rm-recursive: no.', ['HQ', 'guard: rm-recursive: no.'].join(' '), 'Recursive deletes are blocked. Instead: use the cleaner.', 'Permission to use Bash has been denied because the run is in don\'t ask mode.', '', null, undefined, 42];
  bads.forEach((bad, i) => check(`E8.${i + 1} wrong prefix or no text is not a guard denial: ${json(bad)}`, parsed(bad) === null, json(parsed(bad))));
  const big = `Partwise guard: ${RULE}: ${'x '.repeat(500000)}Allowed instead: ${ALT}`;
  const t1 = performance.now(); const b = parsed(big); const ms = performance.now() - t1;
  check(`E9 a 1 MB reason reads in linear time, the whole onGuardEnd call under 200 ms (${ms.toFixed(1)} ms)`, b?.rule === RULE && b.alt === ALT && ms < 200, `${ms} ms`);
});

await section('U: denials, the run output, the violations fallback and the note', async () => {
  const u1 = end({ r: { denials: [deny('rm -rf x', `hook: Partwise guard: ${RULE}: blocked.`), deny('git push origin main', 'not allowed in this mode: Permission to use Bash has been denied.')] } });
  check('U1 a guard denial and a mode denial are told apart', u1.g?.guard.length === 1 && u1.g.guard[0].rule === RULE && u1.g.other.length === 1 && u1.g.other[0].action === 'Bash: git push origin main', json(u1.g));
  check('U2 no denials: nothing (null)', end({ r: {} }).g === null && end({ r: { denials: [] } }).g === null);
  const out = path.join(SCRATCH, 'unit', 'out.jsonl');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const L = (o) => JSON.stringify(o);
  fs.writeFileSync(out, [
    L({ type: 'hq', event: 'start', time: '2026-01-01T00:00:00.000Z' }),
    L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_old', content: `Partwise guard: ${RULE}: old run. Allowed instead: old.`, is_error: true }] } }),
    L({ type: 'hq', event: 'end' }),
    L({ type: 'hq', event: 'start', time: '2026-01-01T01:00:00.000Z' }),
    L({ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_new', message: `Partwise guard: ${RULE}: Recursive deletes are blocked for runs. Allowed instead: ${ALT}` }),
    '{not json',
    L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_auto', content: 'This action was blocked by the auto mode classifier.', is_error: true }] }, tool_result_meta: [{ id: 'toolu_auto', permission_decision: { decision: 'reject' } }] }),
  ].join('\n') + '\n');
  const u3 = end({ r: { denials: [deny('rm -rf build', `hook: Partwise guard: ${RULE}: Recursive deletes are blocked for runs.`, { toolUseId: 'toolu_new' }), deny('rm -rf old', '', { toolUseId: 'toolu_old' }), deny('git push', '', { toolUseId: 'toolu_auto' })] }, outFile: out });
  check('U3 the full reason (with the alternative) comes from the run output', u3.g?.guard.length === 1 && u3.g.guard[0].alt === ALT, json(u3.g?.guard));
  check('U4 a reason from an earlier run in the same out.jsonl does not count', u3.g?.other.some((x) => x.action === 'Bash: rm -rf old'), json(u3.g?.other));
  check('U5 a classifier reject is another denial', u3.g?.other.some((x) => x.action === 'Bash: git push'), json(u3.g?.other));
  const vio = path.join(ENV, 'comms', 'violations.jsonl');
  const vt = '20260101-0101-unit';
  const V = (o) => JSON.stringify({ time: '2026-01-01T01:00:05.000Z', seat: 'slot-4', task: vt, part: 1, role: 'work', rule: RULE, tool: 'Bash', head: 'rm -rf bare', action: 'deny', ...o });
  fs.appendFileSync(vio, [V({ time: '2026-01-01T00:59:00.000Z', head: 'rm -rf early' }), V({ part: 2, head: 'rm -rf otherpart' }), V({ seat: 'slot-5', head: 'rm -rf otherseat' }), V({}), V({ head: 'Remove-Item -Recurse x', rule: 'rm-recursive:ps' })].join('\n') + '\n');
  const u6 = end({ task: { id: vt, messages: [] }, seat: 'slot-4', r: { denials: [deny('rm -rf bare', ''), deny('rm -rf early', ''), deny('rm -rf otherpart', ''), deny('rm -rf otherseat', ''), deny('Remove-Item -Recurse x', '')] }, outFile: out });
  check('U6 violations fallback: the matching line since the run started makes it a guard denial', u6.g?.guard.some((g) => g.action === 'Bash: rm -rf bare' && g.rule === RULE), json(u6.g?.guard));
  check('U7 violations fallback: a "family:detail" rule is made kebab case', u6.g?.guard.some((g) => g.action === 'Bash: Remove-Item -Recurse x' && g.rule === 'rm-recursive-ps'), json(u6.g?.guard));
  check('U8 violations fallback: lines from before the run, another part or another seat do not count', ['early', 'otherpart', 'otherseat'].every((w) => u6.g?.other.some((x) => x.action === `Bash: rm -rf ${w}`)), json(u6.g?.other));
  const u9 = end({ r: { denials: [deny('rm -rf build', `Partwise guard: ${RULE}: Recursive deletes are blocked for runs. Allowed instead: ${ALT}`), { tool: 'Write', toolUseId: null, input: { file_path: '/made/up/x.txt' }, action: 'Write: /made/up/x.txt', reason: 'Partwise guard: write-outside: Writes outside the worktree are blocked.' }] } });
  const note = u9.part.prompt;
  check('U9 the note has the rule, the reason, "do not retry that call" and the alternative', note.includes(`Rule ${RULE}: Bash: rm -rf build`) && note.includes('Reason: Recursive deletes are blocked for runs.') && note.includes('do not retry that call') && note.includes(`Allowed instead: ${ALT}`), note);
  check('U10 the note gives a default alternative when the hook gave none', /Rule write-outside: .*Allowed instead: write a NEEDS YOU: line/.test(note), note);
  check('U11 no em or en dash in the note', !DASHES.test(note) && !DASHES.test(u9.part.followup));
});

await section('P: a paused seat is never pinned, and the pause file is never touched', async () => {
  const pf = path.join(ENV, 'runtime', 'paused-seats.json');
  const PS = 'slot-6';
  const before = JSON.stringify({ seats: { [PS]: { since: new Date().toISOString(), rule: 'hold', task: null, part: null, reason: 'unit' } } });
  fs.writeFileSync(pf, before);
  try {
    const out = path.join(SCRATCH, 'unit', 'paused', 'out.jsonl');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify({ type: 'hq', event: 'start', time: new Date(Date.now() - 1000).toISOString() })}\n${JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_p', message: 'Partwise guard: hold-rule: A held page is blocked. Allowed instead: leave held pages to the user.' })}\n`);
    const page = ['https://', 'site', '.example.invalid', '/page'].join('');
    const task = { id: TID(), messages: [] };
    const part = newPart({ sessionSeat: PS, pinned: PS });
    const a = end({ task, part, seat: PS, r: { text: 'stopped', sessionId: 'sid', denials: [{ tool: 'WebFetch', toolUseId: 'toolu_p', input: { url: page }, action: `WebFetch: ${page}`, reason: '' }] }, outFile: out });
    check('P1 re-queued, the rule from the reason', a.g?.action === 'requeue' && a.g.rule === 'hold-rule' && part.status === 'queued' && part.guardRequeues === 1, json(a.g && { action: a.g.action, rule: a.g.rule }));
    check('P2 not pinned to the paused seat (a pin to it is cleared)', part.pinned !== PS, part.pinned);
    check('P3 runtime/paused-seats.json is unchanged', fs.readFileSync(pf, 'utf8') === before);
    check('P4 no flag on the re-queue', a.flags.length === 0, json(a.flags));
    part.attempts.push({ kind: 'work', seat: PS, started: new Date().toISOString() });
    const b = end({ task, part, seat: PS, r: { text: 'stopped again', denials: [{ tool: 'WebFetch', toolUseId: 'toolu_p', input: {}, action: `WebFetch: ${page}`, reason: '' }] }, outFile: out });
    check('P5 the second guard-ended run: failed, one high flag through the callback naming the rule', b.g?.action === 'failed' && part.status === 'failed' && b.flags.length === 1 && b.flags[0][1] === 'high' && b.flags[0][2].includes('guard rule hold-rule'), json(b.flags));
    check('P6 the pause file is still unchanged after the failure', fs.readFileSync(pf, 'utf8') === before);
  } finally { fs.rmSync(pf, { force: true }); }
});

// ---------- done work that hit a cleanup refusal: off to the critic ----------
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-C', cwd, ...a], { encoding: 'utf8', windowsHide: true });
  if (r.status) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commitIn = (cwd, file) => { fs.writeFileSync(path.join(cwd, file), `export const x = ${JSON.stringify(file)};\n`); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', `work: ${file}`); };
function repo(name, ahead) {
  const dir = path.join(SCRATCH, 'repos', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'init', '-q'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  if (ahead) commitIn(dir, 'work.mjs');
  return { worktree: dir, base };
}
const den = (tool, input, action, reason) => ({ tool, toolUseId: null, input, action, reason });
// three made-up cases, two guard-ended runs each; the last runs end on write-outside, rm-recursive, system-change-kill
const CASES = [
  { id: 'ALPHA1', seat: 'slot-1', title: 'Alpha: tidy the report builder', runs: [
    { text: 'Done: the report builder is tidy and its suite passes (12 passed, 0 failed).', denials: [den('Bash', { command: 'rm -rf build' }, 'Bash: rm -rf build', `Partwise guard: ${RULE}: Recursive deletes are blocked for runs. Allowed instead: ${ALT}`)] },
    { text: 'Done: the report builder is tidy; one note left in the outputs folder.', denials: [den('Write', { file_path: '/made/up/elsewhere/notes.txt' }, 'Write: /made/up/elsewhere/notes.txt', 'Partwise guard: write-outside: Writes outside the worktree are blocked. Allowed instead: write inside your worktree or outputs folder.')] },
  ] },
  { id: 'BETA2', seat: 'slot-2', title: 'Beta: fix the queue counter', runs: [
    { text: 'Done: the queue counter is fixed (8 passed, 0 failed).', denials: [den('Write', { file_path: '/made/up/elsewhere/counter.txt' }, 'Write: /made/up/elsewhere/counter.txt', 'Partwise guard: write-outside: Writes outside the worktree are blocked. Allowed instead: write inside your worktree or outputs folder.')] },
    { text: 'Done: the queue counter is fixed; the scratch copy stays.', denials: [den('Bash', { command: 'rm -rf tmp-copy' }, 'Bash: rm -rf tmp-copy', `Partwise guard: ${RULE}: Recursive deletes are blocked for runs. Allowed instead: ${ALT}`)] },
  ] },
  { id: 'GAMMA3', seat: 'slot-3', title: 'Gamma: speed up the notes page', runs: [
    { text: 'Done: the notes page loads faster (5 passed, 0 failed).', denials: [den('Bash', { command: 'printf made-up > out.bin' }, 'Bash: printf made-up > out.bin', 'Partwise guard: escape-write-printf: The escape would write a control byte. Allowed instead: write the file with the Write tool.')] },
    { text: 'Done: the notes page loads faster; the test server is left to the sweep.', denials: [den('Bash', { command: 'stop-by-name made-up-server' }, 'Bash: stop-by-name made-up-server', 'Partwise guard: system-change-kill: Stopping processes by name is blocked. Allowed instead: stop a process by its own pid.')] },
  ] },
];
const ruleOf = (c, i) => parsed(c.runs[i].denials[0].reason)?.rule;
const TASKS = new Map();
function newCase(c, tag, { ahead = null, guardRequeues = 0, worktree = true } = {}) {
  const id = `20260101-1000-${c.id.toLowerCase().slice(0, 4)}${tag}`;
  TASKS.set(id, { id, messages: [] });
  const part = { n: 1, title: c.title, prompt: `Do ${c.id}.`, attempts: [], status: 'running', guardRequeues, ...(worktree ? repo(`${c.id}-${tag}`, ahead) : {}) };
  return { id, part, flags: [], result: path.join(ENV, 'tasks', id, 'parts', '1', 'result.md') };
}
function endRun(c, i, { id, part, text = c.runs[i].text, flags, isError = false, extra = [] }) {
  part.attempts.push({ kind: 'work', seat: c.seat, started: new Date().toISOString() });
  const outFile = path.join(ENV, 'tasks', id, 'parts', '1', 'out.jsonl');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  return G.onGuardEnd({ task: TASKS.get(id), part, seat: c.seat, r: { text, sessionId: `sid-${id}`, files: [], isError, denials: [...c.runs[i].denials, ...extra] }, outFile, flag: (...a) => flags.push(a), endAttempt, writeFile: (p, t) => fs.writeFileSync(p, t), committed: G.committed });
}

await section('G: the made-up cases', async () => {
  check('G1 three cases, two guard-ended runs each, every denial a guard denial', CASES.map((c) => c.id).join() === 'ALPHA1,BETA2,GAMMA3' && CASES.every((c) => c.runs.length === 2 && c.runs.every((r) => r.text && r.denials.length && r.denials.every((d) => parsed(d.reason)))));
  check('G2 the last runs end on write-outside, rm-recursive and system-change-kill', CASES.map((c) => ruleOf(c, 1)).join() === 'write-outside,rm-recursive,system-change-kill', CASES.map((c) => ruleOf(c, 1)).join());
  check('G3 no em or en dash in the cases', !DASHES.test(json(CASES)));
});

for (const c of CASES) {
  await section(`G ${c.id}: commits past base and a final report go to the critic, on the second run and the first`, async () => {
    for (const [i, before] of [[1, 1], [0, 0]]) {
      const label = `${c.id} run ${i + 1} (guardRequeues ${before})`;
      const { id, part, flags, result } = newCase(c, `r${i}`, { ahead: true, guardRequeues: before });
      const prompt = part.prompt, rule = ruleOf(c, i), action = c.runs[i].denials[0].action;
      check(`G4 ${label}: committed() sees the commit past base`, G.committed(part).ahead === 1);
      const g = endRun(c, i, { id, part, flags });
      check(`G5 ${label}: action review with the rule`, g?.action === 'review' && g.rule === rule && g.guard.length === 1, json(g && { action: g.action, rule: g.rule }));
      check(`G6 ${label}: not failed, not re-queued (dispatch sets reviewing), guardRequeues unchanged`, part.status === 'running' && part.guardRequeues === before, `${part.status} ${part.guardRequeues}`);
      check(`G7 ${label}: no flag, no prompt change, no followup`, flags.length === 0 && part.prompt === prompt && part.followup === undefined, json({ flags, prompt: part.prompt, followup: part.followup }));
      check(`G8 ${label}: the attempt ends finished, with the rule`, lastWork(part).outcome === `finished; guard denied a cleanup call (${rule})`, lastWork(part).outcome);
      check(`G9 ${label}: the note on the part names the rule and the denied call and says it was not retried`, part.guardNote?.includes(`rule ${rule}`) && part.guardNote.includes(action) && part.guardNote.includes('not retried') && !DASHES.test(part.guardNote), part.guardNote);
      const m = TASKS.get(id).messages;
      check(`G10 ${label}: one hq message in the thread naming the rule and the call; the part goes to its critic`, m.length === 1 && m[0].from === 'hq' && m[0].part === 1 && m[0].text.includes(`(${rule})`) && m[0].text.includes(action) && m[0].text.includes('goes to its critic'), json(m));
      const ev = events(id);
      check(`G11 ${label}: one guard-review event (warn), no guard-requeue or guard-failed`, ev.length === 1 && ev[0].type === 'guard-review' && ev[0].level === 'warn' && ev[0].part === 1 && ev[0].seat === c.seat && ev[0].text.includes(rule), json(ev));
      check(`G12 ${label}: result.md is the run's final report`, readMaybe(result) === c.runs[i].text);
    }
    const { id, part, flags, result } = newCase(c, 'keep', { ahead: true, guardRequeues: 1 });
    fs.mkdirSync(path.dirname(result), { recursive: true });
    fs.writeFileSync(result, c.runs[1].text);
    const g = endRun(c, 1, { id, part, flags, text: '' });
    check(`G13 ${c.id}: an empty run text with an earlier result.md: review, result.md kept`, g?.action === 'review' && readMaybe(result) === c.runs[1].text && flags.length === 0, `${g?.action} ${readMaybe(result)?.slice(0, 60)}`);
  });

  await section(`G ${c.id}: no commits past base keeps the usual path (re-queued once, then failed)`, async () => {
    const { id, part, flags } = newCase(c, 'nocm', { ahead: false });
    check(`G14 ${c.id} no commits: committed() is 0`, G.committed(part).ahead === 0);
    const g1 = endRun(c, 0, { id, part, flags });
    check(`G15 ${c.id} no commits, run 1: re-queued once, the rule in the prompt, no note`, g1?.action === 'requeue' && part.status === 'queued' && part.guardRequeues === 1 && part.prompt.includes(`Rule ${ruleOf(c, 0)}`) && part.prompt.includes('do not retry that call') && !part.guardNote && flags.length === 0, json({ g: g1?.action, s: part.status }));
    const g2 = endRun(c, 1, { id, part, flags });
    check(`G16 ${c.id} no commits, run 2: failed, one high flag naming the rule, guard-failed`, g2?.action === 'failed' && part.status === 'failed' && part.guardRequeues === 1 && flags.length === 1 && flags[0][1] === 'high' && flags[0][2].includes(`guard rule ${ruleOf(c, 1)}`) && events(id).map((e) => e.type).join() === 'guard-requeue,guard-failed' && !part.guardNote, json({ g: g2?.action, s: part.status, e: events(id).map((e) => e.type) }));
  });

  await section(`G ${c.id}: commits but no final report keeps the usual path`, async () => {
    const { id, part, flags, result } = newCase(c, 'nore', { ahead: true });
    const g1 = endRun(c, 0, { id, part, flags, text: '' });
    check(`G17 ${c.id} commits, empty report, run 1: re-queued, result.md gets the no-text placeholder`, g1?.action === 'requeue' && part.status === 'queued' && readMaybe(result) === '(the worker returned no text)', `${g1?.action} ${readMaybe(result)}`);
    const g2 = endRun(c, 1, { id, part, flags, text: '   ' });
    check(`G18 ${c.id} commits, empty report, run 2: failed with the high flag (the placeholder is no report)`, g2?.action === 'failed' && part.status === 'failed' && flags.length === 1 && !part.guardNote, `${g2?.action} ${part.status}`);
  });
}

// ---------- a part with no worktree: switch retroFixes.reportedPartReview in runtime/hq-config.json ----------
const SWITCH = path.join(ENV, 'runtime', 'hq-config.json');
for (const c of CASES) {
  await section(`R ${c.id}: no worktree, run 2, a report, a cleanup denial: review; switch false: failed; a worktree with no commit: failed`, async () => {
    const rule = ruleOf(c, 1), action = c.runs[1].denials[0].action, text = 'Done: the report is in this run text.';
    fs.rmSync(SWITCH, { force: true });
    const a = newCase(c, 'ron', { worktree: false, guardRequeues: 1 });
    const g = endRun(c, 1, { id: a.id, part: a.part, flags: a.flags, text });
    check(`R1 ${c.id} case 1: action review, not failed, guardRequeues still 1, no flag, no prompt change`, g?.action === 'review' && g.rule === rule && a.part.status === 'running' && a.part.guardRequeues === 1 && a.flags.length === 0 && a.part.prompt === `Do ${c.id}.` && a.part.followup === undefined, json({ g: g?.action, s: a.part.status, flags: a.flags }));
    check(`R2 ${c.id} case 1: the attempt ends finished with the rule; the note corrects the committed wording, names the rule and the call, not retried`, lastWork(a.part).outcome === `finished; guard denied a cleanup call (${rule})` && /^Correction for this part: it had no worktree, so nothing was committed/.test(a.part.guardNote || '') && a.part.guardNote.includes(`rule ${rule}`) && a.part.guardNote.includes(action) && a.part.guardNote.includes('not retried') && !DASHES.test(a.part.guardNote), a.part.guardNote);
    check(`R3 ${c.id} case 1: one guard-review event (warn), no guard-failed; result.md is the report`, events(a.id).map((e) => `${e.type}:${e.level}`).join() === 'guard-review:warn' && readMaybe(a.result) === text, json(events(a.id)));
    fs.writeFileSync(SWITCH, JSON.stringify({ retroFixes: { reportedPartReview: false } }));
    try {
      const b = newCase(c, 'rof', { worktree: false, guardRequeues: 1 });
      const g2 = endRun(c, 1, { id: b.id, part: b.part, flags: b.flags, text });
      check(`R4 ${c.id} case 2, switch false: failed, one high flag naming the rule, one guard-failed event, no note`, g2?.action === 'failed' && b.part.status === 'failed' && b.flags.length === 1 && b.flags[0][1] === 'high' && b.flags[0][2].includes(`guard rule ${rule}`) && events(b.id).map((e) => e.type).join() === 'guard-failed' && !b.part.guardNote, json({ g: g2?.action, ev: events(b.id).map((e) => e.type) }));
    } finally { fs.rmSync(SWITCH, { force: true }); }
    const w = newCase(c, 'rwt', { ahead: false, guardRequeues: 1 });
    const g3 = endRun(c, 1, { id: w.id, part: w.part, flags: w.flags, text });
    check(`R5 ${c.id} case 5: a worktree with no commit past base, run 2, a report: failed as before`, g3?.action === 'failed' && w.part.status === 'failed' && w.flags.length === 1 && !w.part.guardNote, json({ g: g3?.action, s: w.part.status }));
  });
}

await section('N: the no-worktree rule fails closed on every missing fact', async () => {
  const c = CASES[0];
  const failedWith = (label, opts) => {
    const x = newCase(c, label, { worktree: false, guardRequeues: 1 });
    const g = endRun(c, 1, { id: x.id, part: x.part, flags: x.flags, ...opts });
    return g?.action === 'failed' && x.part.status === 'failed' && x.flags.length === 1 && !x.part.guardNote;
  };
  check('N1 a report that holds a NEEDS YOU: line: failed', failedWith('n1', { text: `Done mostly.\n${RP.NEEDS_YOU} may I keep the notes file?` }));
  check('N2 a run that ended on an error: failed', failedWith('n2', { text: 'Done: the report.', isError: true }));
  check('N3 no report (empty text): failed', failedWith('n3', { text: '' }));
  check('N4 another blocked call beside the cleanup denial: failed', failedWith('n4', { text: 'Done: the report.', extra: [deny('git push origin main', 'not allowed in this mode.')] }));
  check('N5 a denial that is no cleanup rule (force-push-main): failed', failedWith('n5', { text: 'Done: the report.', extra: [deny('git push --force origin main', 'Partwise guard: force-push-main: Force pushes are blocked.')] }));
  check('N6 a rule that only starts like a cleanup family (write-outsider): failed', failedWith('n6', { text: 'Done: the report.', extra: [deny('touch x', 'Partwise guard: write-outsider: made up.')] }));
  const ok = newCase(c, 'n7', { worktree: false, guardRequeues: 1 });
  const g7 = endRun(c, 1, { id: ok.id, part: ok.part, flags: ok.flags, text: 'Done: the report.', extra: [deny('rm -rf build', 'Partwise guard: rm-recursive-rm: made up.'), deny('echo x > ../y', 'Partwise guard: write-outside-redirect: made up.')] });
  check('N7 the hook\'s own family-detail rule names count as cleanup (rm-recursive-rm, write-outside-redirect): review', g7?.action === 'review' && ok.flags.length === 0, json(g7 && { action: g7.action, rule: g7.rule }));
  const none = G.committed({});
  const some = G.committed(repo('n8', true));
  check('N8 committed: ahead 0 with no worktree or base; ahead, docsOnly and files of a real branch', none.ahead === 0 && none.docsOnly === false && json(none.files) === '[]' && some.ahead === 1 && some.docsOnly === false && json(some.files) === '["work.mjs"]', json({ none, some }));
});

// ---------- the dispatcher's runs, at module level ----------
// the re-queue checks shared by A, AE, DM, F and X
function requeueChecks(tag, x, { others = null, rule = RULE, call = 'Bash: rm -rf build', prompt = 'Do the made-up part.' } = {}) {
  const { g, task, part, flags } = x;
  check(`${tag} Q1 the run ends without a question for the user: re-queued`, g?.action === 'requeue' && part.status === 'queued' && !task.messages.some((m) => m.kind === 'question'), json(g && g.action));
  check(`${tag} Q2 never needs input, no Approve (needsInput cleared, no ask anywhere)`, part.needsInput === null && !task.needsInput && !/asked/.test(lastWork(part).outcome || ''), json(part.needsInput));
  check(`${tag} Q3 the attempt ends re-queued and the session resumes on the same seat`, lastWork(part).outcome === `guard denied (${rule}); re-queued` && part.pinned === part.sessionSeat && part.sessionSeat === SEAT, json({ outcome: lastWork(part).outcome, pinned: part.pinned }));
  check(`${tag} Q4 the part records guardRequeues 1`, part.guardRequeues === 1, part.guardRequeues);
  const fu = part.followup || '';
  check(`${tag} Q5 the resumed session's prompt has the rule, the reason, "do not retry that call" and the alternative`, fu.includes(`Rule ${rule}: ${call}`) && /Reason: \S/.test(fu) && fu.includes('do not retry that call') && fu.includes('Allowed instead: ') && fu.includes('Continue the part from where you stopped without that call'), fu.slice(0, 600));
  check(`${tag} Q6 the part's own prompt has the note appended`, part.prompt.startsWith(prompt) && part.prompt.includes('## Guard: a call of the last run was denied') && part.prompt.includes(`Rule ${rule}`), part.prompt.slice(0, 400));
  const ev = events(task.id).filter((e) => e.type === 'guard-requeue');
  check(`${tag} Q7 one guard-requeue event, level warn, with seat, task and part`, ev.length === 1 && ev[0].level === 'warn' && ev[0].seat === SEAT && ev[0].part === 1 && ev[0].text.includes(rule) && !Number.isNaN(Date.parse(ev[0].time)), json(ev));
  check(`${tag} Q8 no guard-failed event and no flag`, !events(task.id).some((e) => e.type === 'guard-failed') && flags.length === 0, json(flags));
  if (others) check(`${tag} Q9 the other blocked calls are listed in the event text`, ev[0]?.text.includes(`other blocked calls: ${others}`), ev[0]?.text);
  return ev;
}
const runOut = (name, lines) => { const f = path.join(ENV, 'tasks', name, 'parts', '1', 'out.jsonl'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${[{ type: 'hq', event: 'start', time: new Date(Date.now() - 2000).toISOString() }, ...lines].map((l) => JSON.stringify(l)).join('\n')}\n`); return f; };
const GUARD_WHY = `Partwise guard: ${RULE}: Recursive deletes are blocked for runs: rm -rf build. Allowed instead: ${ALT}`;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

await section('A: a guard deny on the plain branch: re-queued once with the rule in its prompt', async () => {
  const id = TID();
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_a', message: GUARD_WHY }]);
  const x = end({ task: { id, messages: [] }, r: { text: 'Cleaning up.', sessionId: 'sid-a', denials: [deny('rm -rf build', cut(GUARD_WHY, 60), { toolUseId: 'toolu_a' })] }, outFile: out });
  requeueChecks('A', x);
  check('A9 the alternative reached the prompt in full (from the run output, not the cut denial reason)', x.part.followup.includes(`Allowed instead: ${ALT}`) && x.part.prompt.includes(`Allowed instead: ${ALT}`));
  check('A10 the thread says why it was re-queued', x.task.messages.some((m) => m.from === 'hq' && /ended after a guard denial \(rm-recursive\): Bash: rm -rf build; re-queued once/.test(m.text)), json(x.task.messages));
});

await section('AE: a guard deny on the error-result branch: re-queued the same way', async () => {
  const id = TID();
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_e', message: GUARD_WHY }]);
  const x = end({ task: { id, messages: [] }, r: { text: 'Crashed out.', isError: true, sessionId: 'sid-e', denials: [deny('rm -rf build', '', { toolUseId: 'toolu_e' })] }, outFile: out });
  requeueChecks('AE', x);
  check('AE9 the error is not counted as a worker error (no errors field is set)', x.part.errors === undefined, x.part.errors);
});

await section('B: a second guard-ended run: failed, a high flag and a guard-failed event', async () => {
  const id = TID();
  const task = { id, messages: [] };
  const part = newPart(repo('b-plain', false));   // a worktree with nothing committed past base, as a dispatched part has
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_b', message: GUARD_WHY }]);
  const r = { text: 'Cleaning up.', sessionId: 'sid-b', denials: [deny('rm -rf build', '', { toolUseId: 'toolu_b' })] };
  const first = end({ task, part, r, outFile: out, committed: G.committed });
  part.attempts.push({ kind: 'work', seat: SEAT, started: new Date().toISOString(), resumed: true });
  const second = end({ task, part, r, outFile: out, committed: G.committed });
  check('B1 the part is failed', second.g?.action === 'failed' && part.status === 'failed', part.status);
  check('B2 never needs input, no Approve', part.needsInput === null && !task.messages.some((m) => m.kind === 'question'));
  const w = part.attempts.filter((a) => a.kind === 'work');
  check('B3 two work runs: re-queued, then failed on the second guard denial', w.length === 2 && w[0].outcome === `guard denied (${RULE}); re-queued` && w[1].resumed && w[1].outcome === `guard denied again (${RULE}); failed`, json(w));
  check('B4 re-queued only once (guardRequeues stays 1)', part.guardRequeues === 1, part.guardRequeues);
  const ev = events(id), rq = ev.filter((e) => e.type === 'guard-requeue'), gf = ev.filter((e) => e.type === 'guard-failed');
  check('B5 events: one guard-requeue (warn), then one guard-failed (high) with seat, task and part', rq.length === 1 && rq[0].level === 'warn' && gf.length === 1 && gf[0].level === 'high' && gf[0].part === 1 && gf[0].seat === SEAT && gf[0].text.includes(RULE) && Date.parse(gf[0].time) >= Date.parse(rq[0].time), json(ev));
  const flags = [...first.flags, ...second.flags];
  check('B6 one high flag whose title names the rule', flags.length === 1 && flags[0][1] === 'high' && flags[0][2].includes(`guard rule ${RULE}`), json(flags));
  check('B7 the flag goes through the dispatcher\'s flag callback once: the seat, high, the task and part in its title, the call in its detail', flags.length === 1 && flags[0][0] === SEAT && flags[0][2] === `Task ${id} part 1 failed: guard rule ${RULE} denied it twice` && flags[0][3].includes('Bash: rm -rf build'), json(flags));
  check('B8 the thread says it failed and why it was not offered for approval', task.messages.some((m) => m.from === 'hq' && /failed: a second run ended after a guard denial \(rm-recursive\)/.test(m.text) && /Not offered for approval/.test(m.text)), json(task.messages));
  check('B9 no third run: failed, no followup, nothing queued to resume it', part.status === 'failed' && part.followup === null && part.waiting === '');
});

await section('C: a non-guard denial changes nothing here, so the ask and Approve path is the dispatcher\'s own', async () => {
  const id = TID();
  const task = { id, messages: [] };
  const part = newPart({ allowedTools: [] });
  const before = json(part);
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_c', message: 'Permission to use Bash has been denied.' }]);
  const x = end({ task, part, r: { text: 'Pushing.', sessionId: 'sid-c', denials: [deny('git push origin main', 'Permission to use Bash has been denied.', { toolUseId: 'toolu_c' })] }, outFile: out });
  check('C1 a non-guard denial: null, so dispatch takes its needs-input path with the blocked call', x.g === null);
  check('C2 the part is untouched (status, needsInput, prompt, followup, session)', json(part) === before, json(part));
  check('C3 no attempt is ended here (dispatch ends it as asked)', part.attempts.every((a) => !a.ended));
  check('C4 no thread message (the question is the dispatcher\'s)', task.messages.length === 0, json(task.messages));
  check('C5 no guard event, no guardRequeues, the prompt unchanged', events(id).length === 0 && part.guardRequeues === undefined && part.prompt === 'Do the made-up part.');
  check('C6 the allowed tools are untouched (the Approve rule is the dispatcher\'s)', json(part.allowedTools) === '[]');
  check('C7 result.md is not written here (the asked run keeps its own path)', x.writes.length === 0 && readMaybe(path.join(path.dirname(out), 'result.md')) === null);
  const auto = end({ r: { text: 'Pushing.', denials: [deny('git push origin main', 'This action was blocked by the auto mode classifier.')] } });
  check('CA1 an auto-mode classifier denial also goes to the user: null, no guard event', auto.g === null && events(auto.task.id).length === 0);
});

await section('DM: mixed guard and non-guard denials take the guard path', async () => {
  const id = TID();
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_m', message: GUARD_WHY }]);
  const x = end({ task: { id, messages: [] }, r: { text: 'Clean and push.', denials: [deny('rm -rf build', '', { toolUseId: 'toolu_m' }), deny('git push origin main', 'Permission to use Bash has been denied.')] }, outFile: out });
  requeueChecks('DM', x, { others: 'Bash: git push origin main' });
});

await section('F: no reason in the run output: the violations.jsonl fallback', async () => {
  const id = TID();
  const out = runOut(id, []);
  fs.appendFileSync(path.join(ENV, 'comms', 'violations.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), seat: SEAT, task: id, part: 1, role: 'work', rule: RULE, tool: 'Bash', head: 'rm -rf build', action: 'deny' })}\n`);
  const x = end({ task: { id, messages: [] }, r: { text: 'Quietly.', denials: [deny('rm -rf build', '')] }, outFile: out });
  requeueChecks('F', x);
  check('F9 the reason says the guard denied it (comms\\violations.jsonl) and the default alternative is given', x.part.followup.includes('logged in comms\\violations.jsonl') && x.part.followup.includes('Allowed instead: write a NEEDS YOU: line'), x.part.followup.slice(0, 500));
});

await section('X: end to end through the real guard hook (tools/hooks/pretooluse-guard.mjs)', async () => {
  const id = TID();
  const wt = path.join(SCRATCH, 'hook-wt'), outputs = path.join(SCRATCH, 'hook-out');
  fs.mkdirSync(wt, { recursive: true }); fs.mkdirSync(outputs, { recursive: true });
  const env = { ...CLEAN_ENV, HQ_ENV: ENV, HQ_SEAT: SEAT, HQ_TASK: id, HQ_PART: '1', HQ_ROLE: 'work', HQ_KIND: 'headless', HQ_WORKTREE: wt, HQ_OUTPUTS: outputs };
  const stdin = JSON.stringify({ session_id: 'test-session', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, cwd: wt });
  const h = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'hooks', 'pretooluse-guard.mjs')], { input: stdin, encoding: 'utf8', env, cwd: wt, timeout: 60000, windowsHide: true });
  let why = '';
  try { why = JSON.parse(h.stdout).hookSpecificOutput.permissionDecisionReason || ''; } catch { why = h.status === 2 ? String(h.stderr).trim() : ''; }
  const vio = jsonl(path.join(ENV, 'comms', 'violations.jsonl')).filter((v) => v.task === id);
  check('X1 the real hook denied the call with the guard prefix and logged it for this seat, task and part', why.startsWith('Partwise guard: ') && vio.length === 1 && vio[0].seat === SEAT && vio[0].part === 1 && vio[0].action === 'deny', json({ status: h.status, why: why.slice(0, 200), vio }));
  const rule = (/^Partwise guard: ([a-z0-9-]+):/.exec(why) || [])[1] || 'none';
  const unprefixed = end({ r: { text: 'Tidying up.', denials: [deny('rm -rf build', why.replace('Partwise guard: ', ''))] } });
  check('X1b the same reason without the prefix keeps the usual needs-input path (null, no guard event)', unprefixed.g === null && events(unprefixed.task.id).length === 0);
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_x', message: why }]);
  const x = end({ task: { id, messages: [] }, r: { text: 'Tidying up.', denials: [deny('rm -rf build', '', { toolUseId: 'toolu_x' })] }, outFile: out });
  requeueChecks('X', x, { rule, call: 'Bash: rm -rf build' });
  const bareId = TID();
  const bareOut = runOut(bareId, []);   // the run starts before the hook logs its line
  spawnSync(process.execPath, [path.join(ROOT, 'tools', 'hooks', 'pretooluse-guard.mjs')], { input: stdin, encoding: 'utf8', env: { ...env, HQ_TASK: bareId }, cwd: wt, timeout: 60000, windowsHide: true });
  const bare = end({ task: { id: bareId, messages: [] }, r: { text: 'Tidying up.', denials: [deny('rm -rf build', '')] }, outFile: bareOut });
  check('X10 the hook\'s own violations line is enough when the run output names no reason: the same rule, kebab case', bare.g?.action === 'requeue' && bare.g.rule === rule, json(bare.g && { action: bare.g.action, rule: bare.g.rule }));
});

await section('GE: a committed part whose run ends on a guard denial goes to its critic', async () => {
  const id = TID();
  const proj = repo('ge', false);
  const task = { id, messages: [] };
  const part = newPart({ ...proj, title: 'Fix the layout' });
  commitIn(proj.worktree, 'layout.mjs');
  const out = runOut(id, [{ type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_g', message: GUARD_WHY }]);
  const text = 'Fixed the layout and committed it.';
  const flags = [];
  const x = G.onGuardEnd({ task, part, seat: SEAT, r: { text, sessionId: 'sid-g', files: [path.join(proj.worktree, 'layout.mjs')], denials: [deny('rm -rf build', '', { toolUseId: 'toolu_g' })] }, outFile: out, flag: (...a) => flags.push(a), endAttempt, writeFile: (p, t) => fs.writeFileSync(p, t) });
  check('GE1 review: dispatch takes its normal finished path (not failed, not queued)', x?.action === 'review' && part.status === 'running', json(x && x.action));
  check('GE2 one work run, ended finished with the rule', part.attempts.filter((a) => a.kind === 'work').length === 1 && lastWork(part).outcome === `finished; guard denied a cleanup call (${RULE})`, json(part.attempts));
  check('GE3 the denied call is never retried: no followup, no re-queue', part.followup === undefined && part.guardRequeues === undefined);
  check('GE4 the note is on the part, naming the rule and the call', part.guardNote?.includes(`rule ${RULE}`) && part.guardNote.includes('Bash: rm -rf build') && part.guardNote.includes('not retried'), part.guardNote);
  check('GE5 the thread says it goes to its critic', task.messages.some((m) => m.from === 'hq' && m.text.includes(`guard denial (${RULE})`) && m.text.includes('goes to its critic')), json(task.messages));
  const critic = RP.criticPrompt({ taskId: id, n: 1, title: part.title, brief: part.prompt, acceptance: ['the layout is fixed'], report: text, guardNote: part.guardNote, worktree: proj.worktree, branch: 'main', base: proj.base, head: git(proj.worktree, 'rev-parse', 'HEAD') });
  check('GE6 the critic prompt carries the guard note and says the call was not retried', critic.includes('Note: this run ended on a guard denial of a cleanup call after the work was committed') && critic.includes(`rule ${RULE}`) && critic.includes('not retried'), critic.slice(0, 300));
  check('GE7 the normal finish has what it needs: the run\'s files in filesChanged, result.md is the run text', part.filesChanged.some((f) => /layout\.mjs$/.test(f)) && readMaybe(path.join(path.dirname(out), 'result.md')) === text, json(part.filesChanged));
  check('GE8 no prompt change, no guardRequeues, events: guard-review only', part.prompt === 'Do the made-up part.' && part.guardRequeues === undefined && events(id).map((e) => e.type).join() === 'guard-review', json(events(id).map((e) => e.type)));
  check('GE9 no flag', flags.length === 0, json(flags));
});

console.log(`\nguard-end: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
