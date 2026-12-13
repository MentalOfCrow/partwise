// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Critic sizing and the evidence gate. Each critic start reads the part's committed diff (git diff --numstat
// base...HEAD) and sizes its critic: a docs-only, tests-only or small change gets a short diff-only critic (git diff, show
// and log only, the capped diff in its prompt, a 10-minute end, then the full critic as its retry); everything else gets
// the full critic. Before any critic, the part's report has to show a test run with its counts and the head commit it
// ran on; when that is missing the part resumes its own session once to add it.
//   CLASSES, DIFF_ONLY             'docs-only', 'tests-only', 'small', 'full'; the first three get the diff-only critic
//   SMALL_FILES, SMALL_LINES       3 and 150: small is 3 files or fewer and under 150 added plus deleted lines
//   ALWAYS_FULL, SECURITY_NAME, LANDING_NAME, GATE_NAME   the files that always get the full critic: the server entry and
//                                  the dispatcher (ALWAYS_FULL, by path), anything whose path names the guard, the
//                                  hooks, secrets or security (SECURITY_NAME: the guard lists and the guard tests too),
//                                  landing code (LANDING_NAME: land, lander or landing files, a merge queue) and the
//                                  critic gate itself (GATE_NAME: critic-*.mjs, verdict-trust.mjs, revise-limit.mjs and
//                                  their tests)
//   DIFF_CAP                       40000: the characters of the diff a diff-only critic gets in its prompt (cut after)
//   DIFF_ONLY_MS, DIFF_END         10 minutes; the stop reason tick gives a diff-only critic at that end
//   ALLOWED, DENIED                the diff-only critic's allowedTools (the git diff, git show and git log prefixes) and
//                                  disallowedTools (Edit, Write, NotebookEdit and the suite runners node, npm, npx,
//                                  powershell, pwsh and cmd: a run with bypassPermissions ignores allowedTools)
//   parseNumstat(text)             PURE -> [{ files, added, deleted, binary, bad }]: git diff --numstat lines; a rename
//                                  ("a => b", "dir/{a => b}") names both paths, "-" counts mark a binary file, a line
//                                  that is neither is bad
//   classOf(rows, opts)            PURE -> { cls, why }. Full first for: opts.rigor 'thorough', opts.worktree false,
//                                  opts.fullPart (a merge or QA part), opts.retry (the retry of a diff-only critic that
//                                  hit its 10-minute end), opts.evidence (the evidence gate's words), no change, a bad or
//                                  binary row, an always-full file. Then docs-only (every file .md or under docs/),
//                                  tests-only (every file under tests/), small; else full
//   classify(task, part, opts)     { criticClass, criticClassWhy } at each critic start (dispatch.mjs startCritic); git
//                                  diff --numstat in the part's worktree only when no rule before the diff decides
//                                  (opts.numstat: that text instead, for tests)
//   isDiffOnly(part), classWords(part)   part.criticClass is docs-only, tests-only or small (missing reads full); the
//                                  plain words the critic's thread line carries
//   runOptions(part)               dispatch.mjs startCritic: {} for full, else tools Bash, ALLOWED, DENIED
//   readDiff(part), capDiff(raw)   the part's git diff base...HEAD (null when git fails) and that text cut at DIFF_CAP
//   diffOnlyBlock(task, part, opts)  dispatch.mjs criticPrompt: the diff-only critic's lines (its class, the capped diff
//                                  or opts.diff, and that it may use only git diff, git show and git log)
//   tick({ runs, loadPart, stopRun, now })   stops each diff-only critic run DIFF_ONLY_MS after its start (stopRun with
//                                  DIFF_END) -> [{ id, n, seat }] stopped
//   diffEnded(part, seat, r)       for the run tick stopped (r.killed, r.paused DIFF_END): { outcome, patch, thread }; the
//                                  part stays reviewing and this round's retry is the full critic (part.criticDiffEnd);
//                                  null for any other run end
//   reportCounts(text), reportHead(text)   PURE: the report has a test count line ("<suite>: <n> passed, <m> failed",
//                                  "37 pass", "passed: 37"); the commit the report names as its head ("head <sha>",
//                                  "commit <sha>", 7 to 64 hex with a digit), or null
//   evidenceGate(task, part, opts) dispatch.mjs onWorkDone, before a part goes to reviewing. null when the gate does not
//                                  cover the part (opts.exempt: quick and skipCritic parts; no worktree). Else
//                                  { ok, resume, full, missing, patch, thread }. Needed: a commit past the base
//                                  (opts.commits: rev-list --count base..HEAD), a test count line in the report (not
//                                  for a change whose files are all docs, from opts.changed), and the head commit named
//                                  in the report. Missing: once per round the part resumes its own session, pinned to
//                                  the one that holds it, with the ask in its own words (patch.evidenceAsk, which
//                                  workerPrompt sends) and no critic round used; still missing in that round, it goes
//                                  on to the full critic (patch.evidenceFull). opts.report, opts.commits and
//                                  opts.changed may be functions, asked only for a part the gate covers
//   isLanderUnit(task)             a landing unit (task.landUnit): its own landing run checks it, so the gate skips the
//                                  changed-files read for it
//   changedFiles(part, opts)       the files its commits changed past its base (git diff --name-only base...HEAD), or null
//   mergeConflicts(part, opts)     the files that conflict when its HEAD merges into main ([] clean), or null when not
//                                  checked (no main, git older than 2.38); opts.attrs: a git attributes file. The gate
//                                  does not ask it; it stays for callers that do. opts.once(cwd, args, run) for both:
//                                  an answer read off the loop, else run here
//   gateGit(task, part, opts)      the read-ahead entries [cwd, args] of the git command changedFiles asks, so the
//                                  dispatcher reads it off the loop ([] for a part the gate never asks it for)
// Reads git in a part's worktree (classify, readDiff, changedFiles, mergeConflicts); everything else is pure. Imports
// Node built-ins only.
import { spawnSync } from 'node:child_process';

export const CLASSES = Object.freeze(['docs-only', 'tests-only', 'small', 'full']);
export const DIFF_ONLY = Object.freeze(['docs-only', 'tests-only', 'small']);
export const SMALL_FILES = 3;
export const SMALL_LINES = 150;
export const ALWAYS_FULL = Object.freeze(['tools/hq.mjs', 'tools/lib/dispatch.mjs']);
export const SECURITY_NAME = /guard|secur|secret|hook/i;
export const LANDING_NAME = /(?:^|\/)land(?:er|ing)?(?=[-_./]|$)|merge-?queue/i;
export const GATE_NAME = /(?:^|\/)(?:critic-[\w-]+|verdict-trust|revise-limit)\.mjs$/i;
export const DIFF_CAP = 40000;
export const DIFF_ONLY_MS = 10 * 60000;
export const DIFF_END = 'the diff-only critic reached its 10-minute end';
export const ALLOWED = Object.freeze(['Bash(git diff:*)', 'Bash(git show:*)', 'Bash(git log:*)']);
export const DENIED = Object.freeze(['Edit', 'Write', 'NotebookEdit', ...['node', 'npm', 'npx', 'powershell', 'pwsh', 'cmd'].map((c) => `Bash(${c}:*)`)]);
const FULL_KINDS = new Set(['merge', 'qa']);   // a merge or QA part checks the whole change, so its critic does too

const low = (s) => String(s ?? '').toLowerCase();
const norm = (f) => String(f ?? '').trim().replace(/^"(.*)"$/, '$1').replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
export const isDocsFile = (f) => { const p = norm(f); return /\.md$/i.test(p) || /^docs\//i.test(p); };
export const isTestsFile = (f) => /^tests\//i.test(norm(f));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- the class from the diff ----------
function pathsOf(p) {
  const s = norm(p);
  const m = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(s);
  if (m) return [...new Set([m[1] + m[2] + m[4], m[1] + m[3] + m[4]].map(norm))];
  const two = s.split(' => ');
  return two.length === 2 ? [...new Set(two.map(norm))] : [s];
}
export function parseNumstat(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
    if (!m) { rows.push({ files: [norm(line)], added: 0, deleted: 0, binary: false, bad: true }); continue; }
    const binary = m[1] === '-' || m[2] === '-';
    rows.push({ files: pathsOf(m[3]), added: binary ? 0 : Number(m[1]), deleted: binary ? 0 : Number(m[2]), binary, bad: false });
  }
  return rows;
}
// why a file keeps the full critic, or ''
function alwaysFullWhy(file) {
  const p = norm(file);
  if (ALWAYS_FULL.includes(low(p))) return `${p} is the server entry or the dispatcher, which always get the full critic`;
  if (SECURITY_NAME.test(p)) return `${p} touches the guard, the hooks or secrets`;
  if (LANDING_NAME.test(p)) return `${p} is landing code`;
  if (GATE_NAME.test(p)) return `${p} is part of the critic gate itself`;
  return '';
}
function fullFirst({ rigor = null, worktree = true, fullPart = false, retry = false, evidence = '' } = {}) {
  if (low(rigor) === 'thorough') return 'the task asked for thorough rigor';
  if (!worktree) return 'the part has no worktree';
  if (fullPart) return 'a merge or QA part checks the whole change';
  if (retry) return 'the retry after a diff-only critic hit its 10-minute end';
  if (evidence) return `the evidence check: ${evidence === true ? 'its evidence was still missing' : `still ${evidence}`} after one resume`;
  return '';
}
export function classOf(rows, opts = {}) {
  const full = (why) => ({ cls: 'full', why });
  const first = fullFirst(opts);
  if (first) return full(first);
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && Array.isArray(r.files) && r.files.length);
  if (!list.length) return full('no committed change past the base');
  for (const r of list) {
    if (r.bad) return full(`a numstat line that does not parse (${r.files[0]})`);
    if (r.binary) return full(`a binary file (${r.files[0]})`);
    for (const f of r.files) { const why = alwaysFullWhy(f); if (why) return full(why); }
  }
  const files = list.length, lines = list.reduce((n, r) => n + (Number(r.added) || 0) + (Number(r.deleted) || 0), 0);
  const size = `${plural(files, 'file')}, ${plural(lines, 'line')}`;
  if (list.every((r) => r.files.every(isDocsFile))) return { cls: 'docs-only', why: `every file is docs (${size})` };
  if (list.every((r) => r.files.every(isTestsFile))) return { cls: 'tests-only', why: `every file is under tests/ (${size})` };
  if (files <= SMALL_FILES && lines < SMALL_LINES) return { cls: 'small', why: `${size}: ${SMALL_FILES} files or fewer, under ${SMALL_LINES} lines, nothing always-full` };
  return full(`${size}: ${[files > SMALL_FILES ? `more than ${SMALL_FILES} files` : '', lines >= SMALL_LINES ? `${SMALL_LINES} lines or more` : ''].filter(Boolean).join(' and ')}`);
}

// git in a part's worktree: its output, or null. partial: past maxBuffer, what was read (readDiff cuts it anyway).
function gitText(cwd, args, { maxBuffer = 1 << 20, partial = false } = {}) {
  if (!cwd) return null;
  try {
    const r = spawnSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-c', 'core.quotepath=off', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer });
    if (r.status === 0) return String(r.stdout ?? '');
    return partial && r.error?.code === 'ENOBUFS' ? String(r.stdout ?? '') : null;
  } catch { return null; }
}
const optsOf = (task, part) => ({
  rigor: task?.rigor ?? null, worktree: !!part?.worktree, fullPart: FULL_KINDS.has(part?.kind),
  retry: part?.criticDiffEnd != null && part.criticDiffEnd === part.round,
  evidence: part?.evidenceFull != null && part.evidenceFull === part.round ? (part.evidenceMissing || true) : '',
});
export function classify(task, part, { numstat } = {}) {
  const opts = optsOf(task, part);
  const first = fullFirst(opts);
  let c;
  if (first) c = { cls: 'full', why: first };
  else if (!part.base) c = { cls: 'full', why: 'the part has no base to diff against' };
  else {
    const text = numstat !== undefined ? numstat : gitText(part.worktree, ['diff', '--numstat', '--no-renames', `${part.base}...HEAD`]);
    c = text == null ? { cls: 'full', why: 'git diff --numstat failed in the part\'s worktree' } : classOf(parseNumstat(text), opts);
  }
  return { criticClass: c.cls, criticClassWhy: c.why };
}
export const isDiffOnly = (part) => DIFF_ONLY.includes(part?.criticClass);
const CLASS_WORDS = Object.freeze({ 'docs-only': 'docs only, diff-only critic', 'tests-only': 'tests only, diff-only critic', small: 'small change, diff-only critic' });
export const classWords = (part) => (isDiffOnly(part) ? CLASS_WORDS[part.criticClass] : 'full critic');

// ---------- the diff-only critic ----------
export const runOptions = (part) => (isDiffOnly(part) ? { tools: 'Bash', allowedTools: [...ALLOWED], disallowedTools: DENIED.join(' ') } : {});
export const readDiff = (part) => (part?.worktree && part.base ? gitText(part.worktree, ['diff', '--no-renames', '--no-color', '--no-ext-diff', `${part.base}...HEAD`], { maxBuffer: DIFF_CAP * 4, partial: true }) : null);
export function capDiff(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/\s+$/, '');
  return s.length > DIFF_CAP ? { text: `${s.slice(0, DIFF_CAP)}\n[... the diff is cut here at ${DIFF_CAP} characters; read the rest with git diff]`, cut: true } : { text: s, cut: false };
}
export function diffOnlyBlock(task, part, { diff } = {}) {
  const d = capDiff(diff !== undefined ? diff : readDiff(part));
  const base = part?.base || 'its base', branch = part?.branch || 'its branch';
  return [
    `Diff-only review: this change was sized ${part?.criticClass} (${part?.criticClassWhy || '-'}), so judge it from its diff. The code is in ${part?.workdir || part?.worktree || '-'} on branch ${branch} (base ${base}).`,
    d ? `Its diff (git diff ${base}...HEAD${d.cut ? `, cut at ${DIFF_CAP} characters` : ''}):\n"""\n${d.text}\n"""` : `The diff could not be read here; read it with git diff ${base}...HEAD.`,
    `You may use only git diff, git show and git log, run in your working folder without -C (for example git log --oneline ${base}..HEAD or git show HEAD -- <file>); change nothing and run nothing else. Rerun no suite: judge the diff and the test counts the part's report gives.`,
  ].join('\n');
}
export function tick({ runs = [], loadPart, stopRun, now = Date.now() } = {}) {
  const stopped = [];
  for (const r of Array.isArray(runs) ? runs : []) {
    if (r?.kind !== 'critic') continue;
    const p = loadPart(r.id, r.n);
    if (!isDiffOnly(p)) continue;
    const a = [...(p.attempts || [])].reverse().find((x) => x?.kind === 'critic' && !x.ended);
    const t0 = Date.parse(a?.started || '');
    if (!Number.isFinite(t0) || now - t0 < DIFF_ONLY_MS) continue;
    if (stopRun(r.id, 'critic', r.n, DIFF_END)) stopped.push({ id: r.id, n: r.n, seat: r.seat || null });
  }
  return stopped;
}
// seat stays in the call shape; the thread line names no one
export function diffEnded(part, seat, r) {
  if (!part || !r?.killed || r.paused !== DIFF_END) return null;
  return {
    outcome: DIFF_END,
    patch: { criticDiffEnd: part.round, waiting: 'its diff-only critic reached the 10-minute end; the full critic takes it next' },
    thread: `Part ${part.n}: the diff-only critic (${part.criticClass || '-'}) hit its 10-minute end and was stopped; the full critic takes this round.`,
  };
}

// ---------- the git facts ----------
const MERGE_TARGET = 'main';   // the default branch a part's work lands on
const SHA = /^[0-9a-f]{40}$/;
export const isLanderUnit = (task) => !!task?.landUnit && typeof task.landUnit === 'object';
// The commands, so gateGit and the checks ask the same ones. git merge-tree --name-only --no-messages prints the
// tree's id, then one conflicting file per line (none when clean); it ends 1 on a conflict, so that end answers too.
const diffArgs = (base) => ['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', `${base}...HEAD`];
const mergeArgs = (attrs) => [...(attrs ? ['-c', `core.attributesFile=${attrs}`] : []), '-c', 'core.quotepath=off', 'merge-tree', '--write-tree', '--name-only', '--no-messages', `refs/heads/${MERGE_TARGET}`, 'HEAD'];
const MERGE_CODES = Object.freeze([0, 1]);
// one of them in a part's worktree: its output trimmed, or null when git failed or ended with a code not in codes.
// once(cwd, args, run): the answer the dispatcher read off the loop, else run
function gitAnswer(cwd, args, { codes = [0], once = null } = {}) {
  const run = () => {
    try {
      const r = spawnSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1 << 20 });
      return !r.error && codes.includes(r.status) ? String(r.stdout ?? '').trim() : null;
    } catch { return null; }
  };
  return typeof once === 'function' ? once(cwd, args, run) : run();
}
export function changedFiles(part, { once = null } = {}) {
  if (!part?.worktree || !part.base) return null;
  const out = gitAnswer(part.worktree, diffArgs(part.base), { once });
  return out == null ? null : [...new Set(out.split(/\r?\n/).map(norm).filter(Boolean))];
}
export function mergeConflicts(part, { attrs = null, once = null } = {}) {
  if (!part?.worktree) return null;
  const out = gitAnswer(part.worktree, mergeArgs(attrs), { codes: MERGE_CODES, once });
  const lines = String(out ?? '').split(/\r?\n/);
  if (out == null || !SHA.test(lines[0].trim())) return null;   // no main branch, git older than 2.38: not checked
  const end = lines.indexOf('', 1);   // with --no-messages no messages follow the files; a blank line would start them
  return [...new Set((end < 0 ? lines.slice(1) : lines.slice(1, end)).map(norm).filter(Boolean))];
}
// the read-ahead for the gate: the changed-files command, for a part the gate may ask it for (attrs: no longer used)
export function gateGit(task, part, opts = {}) {
  if (!part?.worktree || !part.base || isLanderUnit(task)) return [];
  return [[part.worktree, diffArgs(part.base)]];
}

// ---------- the evidence gate ----------
const COUNTS = /\b\d+\s*(?:tests?\s+|checks?\s+)?pass(?:ed|es|ing)?\b|\bpass(?:ed|es)?\s*[:=]\s*\d+/i;
const HEAD = /\b(?:head|commit)\b[^\n]{0,12}?\b((?=[0-9a-f]*\d)[0-9a-f]{7,64})\b/i;
export const reportCounts = (text) => COUNTS.test(String(text ?? ''));
export const reportHead = (text) => { const m = HEAD.exec(String(text ?? '')); return m ? m[1].toLowerCase() : null; };
const val = (v) => (typeof v === 'function' ? v() : v);
const listOf = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : null);
function missingWords(missing, part) {
  return [
    missing.includes('commit') ? `no commit past the base ${part.base || '-'} on ${part.branch || 'its branch'}` : '',
    missing.includes('counts') ? 'no test counts in its report' : '',
    missing.includes('head') ? 'no head commit named in its report' : '',
  ].filter(Boolean).join(' and ');
}
function askLine(missing, part) {
  const has = (k) => missing.includes(k);
  const found = [
    has('commit') ? `no commit past the base ${part.base || '-'} on your branch ${part.branch || '-'}` : '',
    has('counts') ? 'no test counts in your report' : '',
    has('head') ? 'no head commit named in your report' : '',
  ].filter(Boolean).join(', and ');
  return [
    `Evidence check (no critic has seen this part yet): it finds ${found}.`,
    has('commit') ? `Commit your work on ${part.branch || 'your branch'} in your worktree.` : '',
    has('counts') ? 'Run the tests that cover your change and give one line per suite in your report, `<suite>: <n> passed, <m> failed`.' : '',
    has('head') || has('commit') ? 'Name the commit those runs saw as `head <sha>`.' : '',
    'Then end with your final report again. This is asked once a round; after this run the part goes to its critic as it is.',
  ].filter(Boolean).join(' ');
}
export function evidenceGate(task, part, { report = '', commits = null, exempt = false, changed = null } = {}) {
  if (exempt || !part?.worktree) return null;
  const text = String(val(report) ?? '');
  const missing = [];
  const committed = Number(val(commits)) > 0;
  if (!committed) missing.push('commit');
  // a change of docs files only has no tests to count (its changed files read only with a commit, never for a landing unit)
  const files = committed && !isLanderUnit(task) ? listOf(val(changed)) : null;
  const docsOnly = !!files?.length && files.every(isDocsFile);
  if (!docsOnly && !reportCounts(text)) missing.push('counts');
  if (!reportHead(text)) missing.push('head');
  if (!missing.length) return { ok: true, resume: false, full: false, missing, patch: { evidenceAsk: null }, thread: '' };
  const words = missingWords(missing, part);
  if (part.evidenceRound != null && part.evidenceRound === part.round) {
    return { ok: false, resume: false, full: true, missing, patch: { evidenceAsk: null, evidenceFull: part.round, evidenceMissing: words }, thread: `Part ${part.n}: evidence check: still ${words} after one resume, so it goes to the full critic.` };
  }
  return {
    ok: false, resume: true, full: false, missing,
    patch: { status: 'queued', evidenceAsk: askLine(missing, part), evidenceRound: part.round, notes: null, followup: null, waiting: `evidence check: resuming its session once (${words})`, ...(part.sessionSeat ? { pinned: part.sessionSeat } : {}) },
    thread: `Part ${part.n}: evidence check: ${words}; its session resumes once to add it, and no critic round is used.`,
  };
}
