// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Run prompts: the text every run gets, built from plain data. One module for the planner, the worker (a fresh
// start, a resumed session and a part that moved to a new run), the critic and the report run, their system texts
// and the generic rules they share. dispatch.mjs gathers the facts (task, part, paths, the repo's test command) and
// calls these builders from its own call sites; nothing here reads a file, a config, the environment or the clock.
//
// Pure: no imports at all, no I/O, no globals; the same facts give the same text, and a missing field gives a shorter
// prompt, never a throw (buildRunPrompt throws only for an unknown role). Task text, titles, ids, the part's brief,
// follow-ups, replies, notes and every other user-supplied field are data: they are joined into the prompt unchanged,
// as plain strings (Array join and template literals written in this file), never evaluated, never run through a
// template engine, String.raw, String.prototype.replace or a shell, and never clipped. The dispatcher hands the prompt
// to the CLI on stdin and the system text as one argv entry (runner.mjs, no shell).
//
// Generic roles: one worktree per part, commits on the part's branch, never a push, only the owned files, notes and
// scratch files in the run's outputs folder, no recursive delete, a question to the user on a line that starts
// NEEDS YOU:, and a critic that judges the exact commit it names.
//
// Line formats the dispatcher parses from a run's output stay byte for byte (tests/core/run-prompt.mjs pins them):
//   NEEDS_YOU_RULE   the question line "NEEDS YOU: <the question>" and the optional "OPTIONS: <a> | <b>" line
//   VERDICT_LINE     the critic's verdict words PASS, REVISE and FAIL (the JSON shape is the run's schema)
//   the plan         the planner's parts shape: title, summary, persona, kind (code, research, qa, write, merge or
//                    report), estMinutes, files, prompt, acceptance, flex, preferPersona, group, soloReason,
//                    modelHint, dependsOn and inputs; a request's "Plan exactly N parts" section reaches the planner
//                    unchanged inside the request text
//   handoff.md       a chain link's handoff file, bullets under ## Done, ## Next and ## Files
//
// API (each builder takes one plain object; arrays hold strings unless it says otherwise):
//   buildRunPrompt(role, facts) -> { role, system, prompt }   role: planner, worker, resume, moved, critic or report
//     facts: { task: { id, text, preamble, fleet, maxParts }, part: { n, total, title, brief, acceptance, files,
//              readOnly, slice }, paths: { repo, worktree, workdir, branch, base, head, outputs, state, scratch },
//              testCommand, more }   more: the role builder's own fields below, spread over the mapped ones
//   workerSystem({ taskId, n, total, title, files, acceptance, worktree, workdir, branch, base, readOnly, slice,
//                  outputs, state, repo, detached: { worktree, branch } })
//   workerPrompt({ preamble, brief, afterBrief, fleet, taskText, notes, inputs: [{ n, title, report } | { block }],
//                  skipped: [{ n, title }], chainOutputs, qaHead, qaRef, qaMaxReruns, code, testCommand,
//                  earlier: { kind: followup | notes | evidence | retry, result, text, notes } })
//   resumePrompt({ kind: followup | notes | evidence | chain | qa | cutoff, text, notes, link, of, brief, outputs,
//                  qaHead, qaRef, qaMaxReruns, newNotes })
//   movedPrompt({ base, why, result, followups, replies: [{ question, decision, text }], followup, notes })
//   criticPrompt({ preamble, taskId, n, title, brief, fleet, taskText, followups, acceptance, notes, report,
//                  guardNote, diffBlock, worktree, workdir, branch, base, head, cwd, outputs, scratch, runTests,
//                  testCommand, runSummary, verdictLine })
//   plannerPrompt({ preamble, maxParts, taskText, folder, freeSlots, targetMin, planMaxMin, maxShards,
//                   maxClaimFiles, allowModelHints, feedback })
//   plannerSystem({ targetMin, planMaxMin, maxClaimFiles, ownRepo, otherRepos, extra })
//   reportPrompt({ preamble, taskText, parts: [{ n, title, status, critic, branch, report }], noToolsLine, stopped,
//                  facts }), reportFollowupPrompt({ earlier, followup }), reportSystem({ followup, noToolsSystem })
//   notesBlock({ notes: [{ time, text }], resumed }), outputsLine(dir), withPreamble(preamble, text), clip(text, n)
//   constants: ROLES, NEEDS_YOU, OPTIONS, NEEDS_YOU_RULE, VERDICT_LINE, VERDICTS, HANDOFF_FILE, HANDOFF_HEADINGS,
//              NO_OUTWARD_RULE, MEMORY_RULE, DELETE_RULE, PROBE_RULE, PORTS_RULE, BACKGROUND_RULE, REPO_RULE,
//              TEST_CHANGES_LINE, VERIFY_LINE, HEADLESS_RULES, WORKER_RULES, CRITIC_SYSTEM, MEMORY_ANSWER, CUTOFF_TEXT

export const ROLES = Object.freeze(['planner', 'worker', 'resume', 'moved', 'critic', 'report']);

// ---------- the line formats the dispatcher parses (byte for byte) ----------
export const NEEDS_YOU = 'NEEDS YOU:';
export const OPTIONS = 'OPTIONS:';
export const NEEDS_YOU_RULE = `If you cannot go on without a decision only the user can make, or a tool call you need was blocked, stop and end your final message with one line "${NEEDS_YOU} <the question>", optionally followed by a line "${OPTIONS} <a> | <b>". Partwise puts it in the user's inbox and resumes this session with the reply.`;
export const VERDICT_LINE = 'Verdict: PASS if every criterion is met; REVISE with concrete, actionable notes if a retry can fix it; FAIL if it is wrong or unsafe in a way a retry will not fix. Notes under 120 words.';
export const VERDICTS = Object.freeze(['PASS', 'REVISE', 'FAIL']);
export const HANDOFF_FILE = 'handoff.md';
export const HANDOFF_HEADINGS = Object.freeze(['## Done', '## Next', '## Files']);

// ---------- the generic rules ----------
export const NO_OUTWARD_RULE = 'Never push, merge, deploy, publish, send, post or pay, and never touch secrets, credentials or remote databases.';
export const MEMORY_RULE = 'Never write memory files (a MEMORY.md or a memory folder); keep notes in your outputs folder.';
export const DELETE_RULE = 'Never delete recursively (no rm -rf, rmdir /s, Remove-Item -Recurse or a recursive delete in a script): remove only files you made, one by one, by name.';
export const PROBE_RULE = 'Test strings that look like a billing or payment page address, a command that deploys, publishes, buys or upgrades, or a key: build such strings from pieces at run time inside a test file, never whole.';
export const PORTS_RULE = 'Run test servers only on a port of the HQ_PORTS range your run gets (a free port the OS assigns when it is not set), and stop only what you started, by its own process id; never by name, pid file, variable or loop.';
export const BACKGROUND_RULE = 'Run anything that may take longer than 2 minutes in the background and poll its output, not under a tool timeout.';
export const REPO_RULE = 'This task\'s own repo is the only repo this part changes: cut no worktree in any other repo, and put a change another repo needs in your final report (the repo, the files and the change).';
export const TEST_CHANGES_LINE = 'Test changes: review every change to a test file in this work. A test made weaker (an assertion removed, loosened or skipped, a case deleted, a check that can no longer fail) is REVISE, whatever else passes. A part may edit the tests of its own files without a grant, but a SECURITY suite outside its files needs the user\'s grant: changed without one named in the report, it is REVISE too.';
export const VERIFY_LINE = 'Verify from the repo, this part\'s files and the evidence files only (its report, its outputs folder and the test output they name): run no network command (no web fetch, no GitHub CLI, no curl or wget) and reach no site or remote. A claim you cannot check that way is "not verified": say so in your notes instead of reaching out.';
export const HEADLESS_RULES = Object.freeze([
  'Nobody watches this run live and nobody can answer questions: make sensible assumptions, state them, and finish.',
  NO_OUTWARD_RULE,
  MEMORY_RULE,
  DELETE_RULE,
  PROBE_RULE,
]);
// Workers can reach the user: a final NEEDS YOU: line becomes an inbox item and the session resumes with the reply.
// Planner, critic and report runs keep "nobody can answer".
export const WORKER_RULES = Object.freeze([
  'Nobody watches this run live. For small choices make sensible assumptions, state them, and finish.',
  NEEDS_YOU_RULE,
  'A reply from the user that approves one specific action allows exactly that action.',
  ...HEADLESS_RULES.slice(1),
  PORTS_RULE,
  BACKGROUND_RULE,
]);
export const CRITIC_SYSTEM = ['You are the Partwise critic, running headless. Judge only; do not edit files, commit, or message anyone.', ...HEADLESS_RULES.map((r) => `- ${r}`), `- ${BACKGROUND_RULE}`].join('\n');
export const MEMORY_ANSWER = 'Partwise answers: skip that memory write and continue. Headless runs cannot get approval for memory files (a memory folder or a MEMORY.md); keep notes in your outputs folder instead.\n\nContinue the part from where you stopped, then give your final report.';
export const CUTOFF_TEXT = 'Your run was cut off (Partwise or the machine restarted) while you were working on this. Continue from where you stopped, finish the part, then give your final report.';

// ---------- small helpers (strings in, strings out) ----------
// Only run output is clipped (an earlier result, a report, an input report): never the task text or a user's words.
const INPUT_MAX = 8000;          // an earlier part's report as input
const RESULT_MAX = 6000;         // this part's earlier result
const REPORT_MAX = 8000;         // the worker's report for the critic
const GUARD_NOTE_MAX = 1200;
const PART_REPORT_MAX = 3000;    // one part's report in the report run
const EARLIER_REPORT_MAX = 8000; // the earlier task report for a follow-up
const QUESTION_MAX = 600;        // a question the worker asked, in a moved part's history
const str = (v) => (v == null ? '' : typeof v === 'string' ? v : String(v));
const strs = (v) => (Array.isArray(v) ? v.filter((x) => x != null && x !== '').map(str) : []);
const oneLine = (s) => str(s).split(/\s+/).filter(Boolean).join(' ');
const posInt = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : d);
const objs = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export const clip = (s, n) => { const t = str(s); return t.length > n ? `${t.slice(0, n)}\n[...cut]` : t; };
const quoted = (s) => `"""${s}"""`;
// a task's preamble (its project's rules text) opens every fresh planner, worker, critic and report prompt, verbatim
export const withPreamble = (preamble, text) => { const p = str(preamble); if (!p) return text; return `${p}${p.endsWith('\n') ? '\n' : '\n\n'}${text}`; };
// where a chain link writes handoff.md (its outputs folder)
export const outputsLine = (dir) => `\nYour outputs folder (HQ_OUTPUTS), where ${HANDOFF_FILE} goes, with bullets under ${HANDOFF_HEADINGS.slice(0, 2).join(', ')} and ${HANDOFF_HEADINGS[2]}: ${str(dir)}`;

function testLine(cmd, role) {
  const c = str(cmd).trim();
  if (role === 'critic') return c ? `Tests: you may rerun the repo's test command: ${c}` : 'Tests: you may run the repo\'s own tests (its README, package.json or CI config says how).';
  return c ? `Tests: run the repo's test command before you commit: ${c}` : 'Tests: run the repo\'s own tests (its README, package.json or CI config says how) for what you change, before you commit.';
}
const rerunLine = (max) => `Full suite reruns: at most ${posInt(max, 2)} for this part (every full suite run after the first counts); when they are used up, report the results you have and list what is still open.`;
function qaLines(head, ref, max) {
  const out = ['\n## QA on one fixed head'];
  if (str(head)) out.push(`Test commit ${str(head)}${str(ref) ? ` (${str(ref)} when this part started)` : ''}: run every check on that commit, for example in a detached helper worktree at it, with the branches your brief names merged on top if it names any. Do not move to a newer head.`);
  out.push(rerunLine(max));
  return out.join('\n');
}

// The task's notes as a prompt block, '' when there are none. A fresh start gets every note; a resumed session the
// ones added since it last saw them. Each note's text goes in unchanged.
export function notesBlock(f = {}) {
  const notes = objs(f.notes).filter((x) => str(x.text).trim());
  if (!notes.length) return '';
  const head = f.resumed
    ? ['## Notes added while this part was paused', 'These notes were added to the task while this part was paused, oldest first. Follow them; where a note and the request or your work so far disagree, the note wins.']
    : ['## Notes added to the task', 'These notes were added to the task after it started, oldest first. Follow them; where a note and the request above disagree, the note wins.'];
  return [...head, ...notes.map((x, i) => `${i + 1}. ${str(x.time) ? `(${str(x.time)}) ` : ''}${str(x.text)}`)].join('\n');
}

// ---------- worker ----------
export function workerSystem(f = {}) {
  const outputs = str(f.outputs), state = str(f.state), files = strs(f.files), wt = str(f.worktree), dir = str(f.workdir) || wt;
  const lines = [`Partwise run: you are the worker for task ${str(f.taskId)}, part ${str(f.n)} of ${str(f.total)}: "${str(f.title)}", running headless.`, ...WORKER_RULES.map((r) => `- ${r}`)];
  lines.push(`- Keep notes, logs and scratch files in your outputs folder${outputs ? ` ${outputs}` : ''} (the HQ_OUTPUTS variable names it${state ? `; it is inside the state folder ${state}` : ''}); write nothing in the OS temp folder.`);
  lines.push('- Stay inside the request; do not expand scope.');
  if (files.length) lines.push(`- Files or folders this part owns: ${files.join(', ')}. Edit nothing outside them; another part may own them.`);
  else if (f.slice) lines.push('- You are one slice of a job split across runs: cover only your slice, write no files, and put your findings in your final report. A merge part combines the slices.');
  if (wt) lines.push(`- One worktree per part: work only in ${dir} (git worktree, branch ${str(f.branch)}, from ${str(f.base)}). Commit there, on that branch, when done. Never push and never merge.`);
  else if (f.readOnly) lines.push(`- Read-only part: it changes no repo file, so it has no worktree and no branch. You run in your outputs folder${outputs ? ` ${outputs}` : ''}; the repo is ${str(f.repo)}: read it and run its checks there, change nothing in it and commit nothing. Put your findings in your final report, or in files in your outputs folder.`);
  else lines.push('- If you commit, do it in a git worktree of your own on a branch of its own, never in a main checkout, and never push.');
  if (wt && str(f.detached?.worktree)) lines.push(`- Partwise detached the worktree ${str(f.detached.worktree)}, which held ${str(f.detached.branch)}, so this part's worktree could take that branch: work and commit only in ${dir}. Copy anything you still need from that worktree; commit nothing there.`);
  if (wt || !f.readOnly) lines.push(`- ${REPO_RULE}`);
  lines.push('A separate critic checks your work against these acceptance criteria:', ...strs(f.acceptance).map((a, i) => `${i + 1}. ${a}`));
  lines.push('Finish with a short report: what you did, files changed, how to verify, and anything left open.');
  return lines.join('\n');
}

export function workerPrompt(f = {}) {
  const out = [withPreamble(f.preamble, str(f.brief))];
  for (const b of strs(f.afterBrief)) out.push(`\n${b}`);
  if (f.fleet && f.taskText != null) out.push(`\nContext: this is one part of a larger request from the user:\n${quoted(str(f.taskText))}`);
  if (str(f.notes)) out.push(`\n${str(f.notes)}`);
  for (const i of objs(f.inputs)) {
    if (str(i.block)) { out.push(str(i.block).startsWith('\n') ? str(i.block) : `\n${str(i.block)}`); continue; }
    out.push(`\n## Input from part ${str(i.n)}: ${str(i.title)}\n${clip(str(i.report) || '(no report)', INPUT_MAX)}`);
  }
  const skipped = objs(f.skipped);
  if (skipped.length) out.push(`\nThese earlier parts could not start, and this part goes ahead without them: ${skipped.map((s) => `part ${str(s.n)}${str(s.title) ? ` (${str(s.title)})` : ''}`).join(', ')}. Work from what is there, and say in your report what their absence left open.`);
  if (str(f.chainOutputs)) out.push(outputsLine(f.chainOutputs));
  if (str(f.qaHead) || f.qaMaxReruns != null) out.push(qaLines(f.qaHead, f.qaRef, f.qaMaxReruns));
  if (f.code || str(f.testCommand)) out.push(`\n${testLine(f.testCommand, 'work')}`);
  const e = f.earlier && typeof f.earlier === 'object' ? f.earlier : null;
  if (e?.kind === 'followup') out.push(`\nYour earlier result:\n${quoted(clip(e.result, RESULT_MAX))}\n\nFollow-up from the user:\n${str(e.text)}`);
  else if (e?.kind === 'notes') out.push(`\nAn earlier attempt reported:\n${quoted(clip(e.result, RESULT_MAX))}\n\nThe critic asked for changes; address every point:\n${str(e.notes)}`);
  else if (e?.kind === 'evidence') out.push(`\n${str(e.text)}`);
  else if (e?.kind === 'retry') out.push('\nAn earlier attempt stopped before finishing. Check the working folder for partial work and continue from it.');
  return out.join('\n');
}

export function resumePrompt(f = {}) {
  let text;
  if (f.kind === 'followup') text = str(f.text);
  else if (f.kind === 'notes') text = `The critic asked for changes. Address every point, then report again.\n\nCritic notes:\n${str(f.notes)}`;
  else if (f.kind === 'evidence') text = str(f.text);
  else if (f.kind === 'chain') { const k = posInt(f.link, 2); text = `Link ${k} of ${str(f.of) || '?'} of this chain starts now, in the session where you did link ${k - 1}; carry on from the handoff you wrote there. This link's brief:\n\n${str(f.brief)}\n${outputsLine(f.outputs)}`; }
  else if (f.kind === 'qa') text = `Your run was cut off (Partwise or the machine restarted) while you were working on this QA part. Continue from where you stopped${str(f.qaHead) ? ` on the pinned commit ${str(f.qaHead)}${str(f.qaRef) ? ` (do not move to a newer head of ${str(f.qaRef)})` : ''}` : ''}: do not rerun suites that already passed. ${rerunLine(f.qaMaxReruns)} Then give your final report.`;
  else text = CUTOFF_TEXT;
  return str(f.newNotes) ? `${text}\n\n${str(f.newNotes)}` : text;
}

// A part that moved to a new run starts a new session there: everything the old session knew (its last result, every
// follow-up, the user's replies to its questions, critic notes) goes in the prompt after the fresh start's prompt.
export function movedPrompt(f = {}) {
  const out = [str(f.base), `\n## This part moved to a new run\nIt waited (${str(f.why) || 'no reason given'}). The earlier session does not carry over, so here is everything so far. Check the working folder for partial work and continue from it.`];
  if (str(f.result)) out.push(`\nThe earlier result:\n${quoted(clip(f.result, RESULT_MAX))}`);
  const fus = strs(f.followups);
  if (fus.length) out.push(`\nFollow-ups from the user, oldest first:\n${fus.map((x, i) => `${i + 1}. ${x}`).join('\n')}`);
  const reps = objs(f.replies);
  if (reps.length) out.push(`\nQuestions this part asked the user, with the replies, oldest first:\n${reps.map((r, i) => `${i + 1}. Asked: ${oneLine(r.question).slice(0, QUESTION_MAX) || '-'}\n   The user (${str(r.decision)}): ${str(r.text) || '-'}`).join('\n')}`);
  if (str(f.followup)) out.push(fus.at(-1) === str(f.followup) ? `\nAct now on follow-up ${fus.length}.` : `\nAct now on this follow-up from the user:\n${str(f.followup)}`);
  else if (str(f.notes)) out.push(`\nThe critic asked for changes; address every point:\n${str(f.notes)}`);
  return out.join('\n');
}

// ---------- critic ----------
export function criticPrompt(f = {}) {
  const head = str(f.head), wt = str(f.worktree), dir = str(f.workdir) || wt, base = str(f.base);
  const scratch = str(f.scratch) || (str(f.outputs) ? `a folder of your own named critic-scratch inside ${str(f.outputs)}` : 'a folder of your own inside your outputs folder');
  const where = str(f.diffBlock) ? str(f.diffBlock)
    : wt ? `The code is in ${dir} on branch ${str(f.branch)} (base ${base})${head ? `, at commit ${head}` : ''}. Inspect read-only, for example: git -C "${wt}" diff ${base}...${head || 'HEAD'} and git -C "${wt}" status. You may run tests. Start a scratch server or a long suite only as a background task in ${dir}, and stop it by its own process id; never by name, pid file, variable or loop.`
      : `Working folder: ${str(f.cwd)}. Inspect files read-only if you need to.`;
  const out = [
    `You are the critic for task ${str(f.taskId)}, part ${str(f.n)}: "${str(f.title)}". You did not write this work; judge it strictly and fairly.`,
    `\nRequest given to the worker:\n${quoted(str(f.brief))}`,
  ];
  if (f.fleet && f.taskText != null) out.push(`\nContext: this part is one part of a larger request from the user:\n${quoted(str(f.taskText))}`);
  const fus = strs(f.followups);
  if (fus.length) out.push(`\nFollow-ups from the user in the same conversation, oldest first. Judge the latest report as the answer to the newest follow-up, read in the context of the request:\n${fus.map((x, i) => `${i + 1}. ${x}`).join('\n')}`);
  out.push(`\nAcceptance criteria:\n${strs(f.acceptance).map((a, i) => `${i + 1}. ${a}`).join('\n')}`);
  for (const n of strs(f.notes)) out.push(`\n${n}`);
  out.push(`\nThe worker reported:\n${quoted(clip(str(f.report) || '(no report)', REPORT_MAX))}`);
  if (str(f.guardNote)) out.push(`\nNote: this run ended on a guard denial of a cleanup call after the work was committed; judge the work as it is. ${clip(f.guardNote, GUARD_NOTE_MAX)}`);
  out.push(`\n${where}`);
  if (head) out.push(`\nThe exact commit: you judge commit ${head}. If the branch moves past it while you work, still judge ${head} and say so in your notes; your verdict is for that commit only.`);
  out.push(`\nScratch: your own scratch folder is ${scratch} (make it first). Put test output, notes and temp files there, never in the worktree or folder you review and never in the OS temp folder. Remove only files you made, by name; never delete recursively.`);
  if (f.runTests !== false) out.push(`\n${testLine(f.testCommand, 'critic')}`);
  out.push(`\n${TEST_CHANGES_LINE}`, `\n${VERIFY_LINE}`);
  const rs = strs(f.runSummary);
  if (rs.length) out.push(`\n${rs.join('\n')}`);
  out.push(`\n${str(f.verdictLine) || VERDICT_LINE}`);
  return withPreamble(f.preamble, out.join('\n'));
}

// ---------- planner ----------
export function plannerPrompt(f = {}) {
  const T = posInt(f.targetMin, 12), M = posInt(f.planMaxMin, 60), S = posInt(f.maxShards, 4), F = posInt(f.maxClaimFiles, 15);
  const fb = strs(f.feedback);
  const lines = [
    `Split this request from the user into at most ${posInt(f.maxParts, 6)} parts that can run in parallel.`,
    `\nRequest:\n${quoted(str(f.taskText))}`,
    `\nProject folder: ${str(f.folder)}`,
    ...(Number.isFinite(f.freeSlots) ? [`Run slots free now: ${f.freeSlots}.`] : []),
    '\nRules:',
    `1. Size. Every part has estMinutes (one run's working minutes), kind (code, research, qa, write, merge or report) and one deliverable. Parts run in parallel, so make them similar in size: about ${T} minutes each, never above ${2 * T}, and the longest part at most twice the median part. Split anything bigger by file or folder, by checklist section, by product, by viewport or theme, by source list or by question. When you split a part the user listed, keep that numbering visible in the titles (4a, 4b). Hard cap: no part is estimated above ${M} minutes, whatever its kind, soloReason or strategy (Partwise cuts a longer one into links of at most ${M} minutes up front), and Partwise asks every part what is left once it has worked ${M} minutes and moves the rest to a new part.`,
    `1b. Chains. Work that will run longer than ${2 * T} minutes and cannot be split into parallel parts (code, a merge, one document) is a chain: plan it as one part with its full estMinutes and one deliverable; Partwise cuts it into links of at most ${2 * T} minutes that run one after another, each in the next free run slot (the next link resumes the previous link's session). Every link writes ${HANDOFF_FILE} in its outputs folder ($HQ_OUTPUTS) with bullets under three headings, ${HANDOFF_HEADINGS.slice(0, 2).join(', ')} and ${HANDOFF_HEADINGS[2]}, and Partwise passes it to the next link as input. Coupled work (one design system, one module, or more than 5 files shared across parts) goes to one worker as one part or a chain, never to parallel builders; plan parallel parts only for independent modules, research shards and QA sweeps.`,
    `2. Sharding. Research or QA longer than ${2 * T} minutes becomes 2 to ${S} independent shard parts plus one merge part. Shards share a group name, have flex: true and files: [], each covers only its own slice (its prompt says which) and reports in its final message. The merge part lists every shard in dependsOn and in inputs (Partwise passes it their reports) and is the only part that writes the combined output file. Do not plan "QA and fix" as one part: QA shards report, then one code part fixes.`,
    `3. File ownership. Every part lists in files the exact files or folders it owns (folders end with /); it may create or edit only those. List exact files: never claim a top-level folder (one directly under the project root, like src/ or docs/), and never claim more than ${F} files in one part (split the part instead). Claim shared core files (the entry points and registries many parts touch) only for small hook-in edits, with the new logic in files the part owns. Shards and parts that only report list none. No two parts may own the same file, and no part may own a folder that holds another part's file. Partwise runs at most one part per file set at a time and makes a later overlapping part wait for the earlier one.`,
    '4. Width. Do not plan more parts that can run at the same time than there are free run slots. The persona and preferPersona fields are preferences, not pins (any value the schema allows): mark every part any worker could do (research, qa, write, report) flex: true. Code parts (kind code: commits on a branch) are flex: true with a preferPersona. Plan no part whose job is to merge, land or release other parts\' branches: landing is not a part\'s job.',
    '5. Order. dependsOn lists the numbers (1-based) of EARLIER parts only, and only when a part reads another part\'s output or needs its branch merged. inputs lists earlier parts whose final report this part needs; each must also be in dependsOn. Prefer one merge point over a chain of stages.',
    '6. Each part has a complete, self-contained prompt (its worker sees only that prompt, the request and its inputs) and 1 to 4 checkable acceptance criteria. Do not do the work yourself; read files only if you need them to plan.',
    '6b. Summary. Give the plan a summary for the whole task and every part a summary: one plain line of at most 14 words, present tense, product first, what and why, as an engineer says it in a stand-up, for example "Project A: adding a CSV export to the reports page" or "Project B: fixing the date filter on the search page". No ids, task codes, file, suite or rule names.',
    `7. Small foundations. A part other parts wait on (a shared layer, schema, API, scaffold) holds every run slot behind it idle, so keep a blocking foundation part small, at most ${Math.round(T / 2)} minutes when it can be. When it can, split it into parallel slices with an explicit file or interface contract written into each slice's prompt: the exact files each slice owns and the names, signatures, class names or data shapes the others may rely on, so the slices and their dependents can work from the contract.`,
    '8. Prep parts. While parts wait on a foundation, give the free run slots prep parts that do not need it: specs, fixtures, test harnesses, research, checklists. Each prep part owns separate files (never a file the foundation owns); a later part that uses one lists it in dependsOn and inputs.',
    `9. One owner when splitting costs more. Keep a job with one owner end to end when splitting would cost more than it saves (tightly coupled code, a short job, one design that must stay coherent), and say why in that part's soloReason field in one line. One owner is not one run: a solo part above ${M} minutes runs as links of at most ${M} minutes that resume the owner's session. A part above ${Math.round(T / 2)} minutes that 3 or more other parts wait on while free run slots would idle, or a plan of one part above ${T} minutes, is flagged unless its soloReason says why.`,
    ...(f.allowModelHints ? ['10. Model hints. The user allows them on this task: give a mechanical part (copying, renaming, formatting, simple edits) a cheaper modelHint such as haiku or sonnet; leave it out for any part that needs judgment. Partwise runs that part on the hinted model.'] : []),
    ...(fb.length ? [`\nYour last plan had these problems; fix them in this plan:\n${fb.map((x) => `- ${x}`).join('\n')}`] : []),
  ];
  return withPreamble(f.preamble, lines.join('\n'));
}

export function plannerSystem(f = {}) {
  const T = posInt(f.targetMin, 12), M = posInt(f.planMaxMin, 60), F = posInt(f.maxClaimFiles, 15);
  const own = str(f.ownRepo), others = strs(f.otherRepos);
  return [
    'You are the Partwise planner, running headless. You only plan.',
    `- Parts are similar in size: about ${T} minutes each, none above ${2 * T}; long research or QA is sharded into independent slices plus one merge part.`,
    `- Each part has one deliverable; other work longer than ${2 * T} minutes is one part that Partwise runs as a chain of links handing off through ${HANDOFF_FILE} (Done, Next, Files), and coupled work (one design system, one module, more than 5 shared files) stays with one worker, never parallel builders.`,
    `- Every part lists the exact files it owns: never a top-level folder (like src/ or docs/), never more than ${F} files in one part, and shared core files only for hook-in edits; no two parts own the same file; dependsOn names earlier parts only.`,
    '- Keep blocking foundation parts small (split them into slices with a file or interface contract), add prep parts that run while others wait, and give a soloReason when one owner is right.',
    `- No part is estimated above ${M} minutes, not even a solo part; Partwise checks every part at ${M} minutes of work and splits off what is left.`,
    '- Every brief keeps its part in one worktree on one branch, commits there and never pushes, and never deletes recursively (no rm -rf, rmdir /s or Remove-Item -Recurse).',
    '- A brief puts every report, log, deliverable and scratch file a part writes in its outputs folder ($HQ_OUTPUTS), never in the OS temp folder; code in a second repo is a task of its own.',
    '- A brief never has a part run git fetch or other writing git in a main checkout (it fetches in its own worktree), or stop a process by name, pid file, variable or loop.',
    ...HEADLESS_RULES.map((r) => `- ${r}`),
    ...(own && others.length ? [`- This request also names ${list(others)} besides this task's own repo, ${own}: plan parts that change only ${own}, and list the work any other repo needs in the plan's notes, as a task of its own on that repo.`] : []),
    ...strs(f.extra).map((l) => `- ${l}`),
  ].join('\n');
}

// ---------- report ----------
export function reportSystem(f = {}) {
  return ['You write Partwise task reports and answer follow-ups about them, running headless.', ...HEADLESS_RULES.map((r) => `- ${r}`), ...(f.followup ? [] : strs([f.noToolsSystem]))].join('\n');
}

export function reportPrompt(f = {}) {
  const body = objs(f.parts)
    .map((p) => `## Part ${str(p.n)}: ${str(p.title)}\nStatus: ${str(p.status)} | critic: ${str(p.critic) || '-'}${str(p.branch) ? ` | branch ${str(p.branch)}` : ''}\n${clip(str(p.report) || '(no report)', PART_REPORT_MAX)}`).join('\n\n');
  const head = [str(f.noToolsLine), str(f.stopped)].filter(Boolean).join('\n');
  const text = [
    'Write the final one-page report for the user on this task, in Markdown. Lead with the outcome in two or three lines, then one short section per part (what was done, verdict, anything the user must do, branches still waiting to land), then open issues. Be factual; no filler.',
    ...(head ? [head] : []),
    `Request:\n${quoted(str(f.taskText))}`,
    ...(body ? [body] : []),
    ...(str(f.facts) ? [str(f.facts)] : []),
  ].join('\n\n');
  return withPreamble(f.preamble, text);
}

export const reportFollowupPrompt = (f = {}) => `Earlier report on this task:\n${quoted(clip(f.earlier, EARLIER_REPORT_MAX))}\n\nFollow-up from the user:\n${str(f.followup)}`;

// ---------- one entry point ----------
export function buildRunPrompt(role, facts = {}) {
  const x = facts && typeof facts === 'object' ? facts : {};
  const task = x.task && typeof x.task === 'object' ? x.task : {};
  const part = x.part && typeof x.part === 'object' ? x.part : {};
  const paths = x.paths && typeof x.paths === 'object' ? x.paths : {};
  const more = x.more && typeof x.more === 'object' ? x.more : {};
  const sys = { taskId: task.id, n: part.n, total: part.total, title: part.title, files: part.files, acceptance: part.acceptance, worktree: paths.worktree, workdir: paths.workdir, branch: paths.branch, base: paths.base, readOnly: part.readOnly, slice: part.slice, outputs: paths.outputs, state: paths.state, repo: paths.repo, ...more };
  const fresh = { preamble: task.preamble, brief: part.brief, fleet: task.fleet, taskText: task.text, code: !!paths.worktree, testCommand: x.testCommand, ...more };
  switch (role) {
    case 'planner': return { role, system: plannerSystem(more), prompt: plannerPrompt({ preamble: task.preamble, maxParts: task.maxParts, taskText: task.text, folder: paths.repo, ...more }) };
    case 'worker': return { role, system: workerSystem(sys), prompt: workerPrompt(fresh) };
    case 'resume': return { role, system: workerSystem(sys), prompt: resumePrompt({ brief: part.brief, outputs: paths.outputs, ...more }) };
    case 'moved': return { role, system: workerSystem(sys), prompt: movedPrompt({ ...more, base: workerPrompt({ ...fresh, earlier: null }) }) };
    case 'critic': return { role, system: CRITIC_SYSTEM, prompt: criticPrompt({ preamble: task.preamble, taskId: task.id, n: part.n, title: part.title, brief: part.brief, fleet: task.fleet, taskText: task.text, acceptance: part.acceptance, worktree: paths.worktree, workdir: paths.workdir, branch: paths.branch, base: paths.base, head: paths.head, cwd: paths.repo, outputs: paths.outputs, scratch: paths.scratch, testCommand: x.testCommand, ...more }) };
    case 'report': return { role, system: reportSystem(more), prompt: reportPrompt({ preamble: task.preamble, taskText: task.text, ...more }) };
    default: throw new Error(`unknown run role: ${oneLine(role).slice(0, 40) || '(none)'}; one of ${ROLES.join(', ')}`);
  }
}
