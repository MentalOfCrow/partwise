// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// claim-check: before a finished report is trusted, the merges, commits and restarts it claims are held up
// against what can really be read, and the report file gets one rewrite saying what was found.
//
// checkTask({ id, file, env, repo, port, health, branches, load, save, lookupMs }) is async and never throws: a failure
// is logged and gives null, and the task carries on either way. dispatch.mjs calls it once a task's report.md appears.
//   id         task id
//   file       path of report.md
//   env        state folder (config ENV by default), home of context/projects.json and tasks/
//   repo       the task's own repo (env by default)
//   port       server whose GET /health is quoted (else the port written in runtime/health.json)
//   health     the caller's reader for that answer: health(port) -> { status, body }, or a string for a 200. The
//              module opens no socket; with no reader the /health line says so and a restart claim stays unshown
//   branches   the task's part branches
//   load, save optional; with both, the task summary gains verified and claimCheck
//   lookupMs   time allowed for lookups outside the task's repo (tests pass a small one)
// Result: { verified, claims: [{ kind, text, shas, branches, onMain, ok, why }], unverified, evidence }, or
// null. If any claim stays unshown, one warn event of type report-unverified goes out.
//
// What counts as a claim (at most one per kind in a sentence):
//   merge       "merged", or "pushed" with "to main" later in the clause
//   commit      "committed", or a bare commit id with no other verb
//   restart     "restarted"             (only when repo is env or the code root)
// A commit id: 7 to 40 hex digits mixing numbers and letters, standing alone (not glued into a longer id or a file
// path), and not right after a word such as digest, blob or tree. Nothing counts when a negation or a condition comes
// earlier in the same clause, when the merge targets a named branch other than main, or when the text sits under a
// "Not checked:" or "Not verified:" label: the label's own sentence, for a label opening a line the indented lines
// below it, and for a label with nothing after its colon the list right underneath.
//
// What proves a claim:
//   merge       every id and branch it names exists, ids said to be on main reachable from main; naming none, main's
//               tip is a merge commit
//   restart     /health replies "partwise ok <sha>" with git's current HEAD and no stale note
//   commit      every id it names exists; naming none, a branch it names or one of the task's branches exists
// Git is only read here (rev-parse, log, merge-base); nothing is fetched or written. A branch that left refs/heads
// still counts when main's history holds its landing merge: "Merge <branch> into ...", git's default
// "Merge branch '<branch>'", or for a part branch named hq-<id>-p<n> the lander's "Land part <n> of task <id>".
// Reachable from main means from the local main or master, or from origin/<defaultBranch in the registry>. Ids and
// branches the task's repo lacks are tried in the other repos listed in <env>/context/projects.json. An id that no repo
// has still counts as a commit when a .bundle header under <env>/tasks/<task>/parts/<n>/ lists it; folders tried: this
// task, each full task id the report mentions, then task folders from the last 8 days. An id carries the local clock
// of whoever made it and no zone, so it is read through local-time.mjs taskIdWindow: a folder counts as recent when
// the latest instant its id can stand for, in any zone, is within the 8 days (an id from another zone, or one made
// before ids followed the user's zone, is still found). A bundle is not a repo, so an id seen only there is never on
// main. Lookups outside the task's repo share one time budget, and whatever is left when it runs out reads as not found.
// An unshown claim adds a marker and verified: false; the report's own words are never removed or rejected.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ENV, PROJECTS_ROOT, CODE_ROOT } from '../config.mjs';
import { emitEvent } from '../events.mjs';
import { taskIdWindow } from '../local-time.mjs';

const HEADER = 'UNVERIFIED (claim check)';
const BLOCK = '## Checked against (claim check';
const MAX_SHAS = 20, MAX_BRANCHES = 10, GIT_MS = 10000, HEALTH_MS = 3000, LOOKUP_MS = 15000;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { s = oneLine(s); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const sameDir = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// ---------- reading the claims ----------
const SHA_RE = /(?<![\w/.:#-])([0-9a-f]{7,40})(?![\w-])/gi;
const isSha = (s) => /[0-9]/.test(s) && /[a-f]/i.test(s);
// a hash that a word before it calls a digest, blob or tree ("blob is 7e3b2a9", "sha256 begins 3c9d0f12") is no commit
const LABELLED_RE = /(?:\^\{tree\}|\b(?:sha-?(?:256|512)|md5|digest|checksum|blob|tree))(?:\s+(?:is|was|starting|starts|prefix))?\s*[`("']?$/i;
const BRANCH_RE = /(?<![\w/-])((?:agents|night|hold|steward|release|feature|fix)\/[A-Za-z0-9._/-]*[A-Za-z0-9])/g;
const VERBS = [['merge', /\bmerged\b|\bpushed\b(?=[^.;:!?]{0,300}?\bto\s+(?:origin[\s/])?(?:main|master)\b)/gi], ['restart', /\brestarted\b/gi], ['commit', /\bcommitted\b/gi]];
// a negation or a condition reaches the verb across at most 8 words of the same clause. Clauses break at . ; : ! ?,
// at but, however, though and although, and at yet or then where they start a clause (following a comma or "and", or
// followed by a subject); for a negation, a comma that starts a new clause (", and", ", I", ", the") breaks it too.
// Read bounded, so no text a run writes can make it backtrack: only the last NEG_CHARS characters before the verb, from
// the last clause end on, split once (on whitespace, hyphens and slashes), and of those only the last NEG_WORDS words,
// each reduced to its shape (a word these rules name, a contraction of one, a n't word or any other word) with its
// commas kept. NEG_RE and COND_RE read that short string. The text around each claim is read in windows (CLAIM_WINDOW)
// and a sentence longer than SENTENCE_MAX in pieces of that length, so a report's check takes time in line with its size.
const NEG_CHARS = 300, NEG_WORDS = 10, CLAIM_WINDOW = 300, SENTENCE_MAX = 2000;
const RULE_WORDS = new Set(['not', 'never', 'no', 'none', 'nothing', 'without', 'unable', 'failed', 'to', 'before', 'once', 'if',
  'when', 'until', 'unless', 'after', 'be', 'will', 'would', 'should', 'must', 'can', 'need', 'needs', 'wait', 'waits', 'ready',
  'but', 'however', 'though', 'although', 'yet', 'then', 'and', 'so', 'i', 'we', 'you', 'he', 'she', 'they', 'it', 'the', 'this',
  'that', 'my', 'our', 'its', 'their', 'a', 'an']);
function shape(tok) {
  let a = 0, b = tok.length;
  while (a < b && !/\w/.test(tok[a])) a++;
  while (b > a && !/\w/.test(tok[b - 1])) b--;
  const core = tok.slice(a, b).toLowerCase(), lead = tok.slice(0, a).includes(','), trail = tok.slice(b).includes(',');
  if (!core) return lead || trail ? ',' : '';
  const pre = /^[a-z]+/.exec(core)?.[0];
  const w = core.endsWith("n't") ? "xn't" : RULE_WORDS.has(core) ? core : pre && core[pre.length] === "'" && RULE_WORDS.has(pre) ? `${pre}'s` : 'w';
  return `${lead ? ', ' : ''}${w}${trail ? ',' : ''}`;
}
const WORD = String.raw`[\w'/-]+(?:\.[\w'/-]+)*`;
const NO_BREAK = String.raw`(?!(?:but|however|though|although)\b)(?!(?<=(?:,|\band)[^\w.;:!?]*)(?:yet|then)\b)(?!(?:yet|then)[^\w.;:!?]+(?:i|we|you|he|she|they)\b)`;
const NO_NEW_CLAUSE = String.raw`(?!(?<=,[^\w.;:!?]*)(?:and|so|i|we|you|he|she|they|it|the|this|that|my|our|its|their|a|an)\b)`;
const NEG_RE = new RegExp(String.raw`(?:\bnot|\bnever|\bno|\bnone|\bnothing|\bwithout|n't|\bunable|\bfailed to)\b[^\w.;:!?]+(?:${NO_BREAK}${NO_NEW_CLAUSE}${WORD}[^\w.;:!?]+){0,8}$`, 'i');
const COND_RE = new RegExp(String.raw`(?:\bbefore|\bonce|\bif|\bwhen|\buntil|\bunless|\bafter|\bto be|\bwill be|\bwould be|\bshould be|\bmust be|\bcan be|\bneeds?|\bwaits?|\bready)\b[^\w.,;:!?]+(?:${NO_BREAK}${WORD}[^\w.,;:!?]+(?:${NO_BREAK}(?!(?:i|we|you|he|she|they)\b)${WORD}[^\w.,;:!?]+){0,7})?$`, 'i');
function negated(before) {
  let t = String(before);
  if (t.length > NEG_CHARS) {   // a word the cut splits is not read: the caller hands one more character, the one before the cut
    const cut = t.slice(-NEG_CHARS);
    t = /\S/.test(t[t.length - NEG_CHARS - 1]) ? cut.replace(/^\S*/, '') : cut;
  }
  for (let i = t.length - 1; i >= 0; i--) {   // the last clause: after the last . ; : ! ? that no word goes on past
    const c = t[i];
    if (';:!?'.includes(c) || (c === '.' && !(/[\w'/-]/.test(t[i - 1] || '') && /[\w'/-]/.test(t[i + 1] || '')))) { t = t.slice(i + 1); break; }
  }
  const words = t.split(/[\s/-]+/).map(shape).filter(Boolean).slice(-NEG_WORDS);
  const tail = `${words.join(' ')} `;
  return words.length > 0 && (NEG_RE.test(tail) || COND_RE.test(tail));
}
// a merge into some other named branch ("into the release branch", "into agents/a/b") is not a claim about main
const INTO_RE = /\binto\s+(?:the\s+|my\s+|our\s+|its\s+|their\s+|this\s+|that\s+|your\s+)?(`?)([\w./-]+)\1(\s+branch\b)?/gi;
const NAMED_BRANCH_RE = /^(?:agents|night|hold|steward|release|feature|fix)\//i;
const intoOtherBranch = (rest) => {
  const into = [...String(rest).split(/[;:!?]/)[0].matchAll(INTO_RE)];
  return into.length > 0 && into.every((m) => !/^(?:origin\/)?(?:main|master)$/i.test(m[2]) && (!!m[3] || m[2].toLowerCase() === 'branch' || NAMED_BRANCH_RE.test(m[2])));
};
const ON_MAIN_RE = /\b(?:into|to|on|at|in)\s+(?:main|master)\b|\b(?:main|master)\s+(?:at|is at|now at)\b/i;
// the report without an earlier check's marker and block, so a second check reads the words as written
const stripMarks = (text) => {
  let s = String(text ?? '');
  if (s.startsWith(HEADER)) { const i = s.indexOf('\n\n'); s = i >= 0 ? s.slice(i + 2) : ''; }
  const j = s.indexOf(`\n${BLOCK}`);
  return (j >= 0 ? s.slice(0, j) : s).replace(/\s+$/, '') + '\n';
};
const sentences = (text) => String(text ?? '').split(/\r?\n+|(?<=[.!?])\s+(?=[A-Z0-9`"(*])/).map((s) => s.trim()).filter(Boolean)
  .flatMap((s) => (s.length > SENTENCE_MAX ? s.match(new RegExp(`[\\s\\S]{1,${SENTENCE_MAX}}`, 'g')) : [s]));
const UNCHECKED_RE = /^[\s>]*(?:[-*+]\s+|\d+[.)]\s+)?[*_]*not\s+(?:checked|verified)[*_]*\s*:/i;
const LIST_ITEM_RE = /^[\s>]*(?:[-*+]|\d+[.)])\s/;
const indentOf = (l) => /^\s*/.exec(l)[0].length;
// drop what a "Not checked:" label heads: deeper lines under it and, for a label alone on its line, the items below it
function dropUnchecked(text) {
  const out = [];
  let label = null;
  for (const l of String(text ?? '').split(/\r?\n/)) {
    if (label && l.trim() && (indentOf(l) > label.indent || (label.alone && indentOf(l) >= label.indent && LIST_ITEM_RE.test(l)))) continue;
    const m = UNCHECKED_RE.exec(l);
    label = m ? { indent: indentOf(l), alone: !l.slice(m[0].length).replace(/[*_\s]/g, '') } : null;
    out.push(l);
  }
  return out.join('\n');
}
function findClaims(text, { own = true } = {}) {
  const out = [];
  for (const s of sentences(dropUnchecked(stripMarks(text)))) {
    if (UNCHECKED_RE.test(s)) continue;
    const shas = [...new Set([...s.matchAll(SHA_RE)].filter((m) => !LABELLED_RE.test(s.slice(Math.max(0, m.index - 40), m.index))).map((m) => m[1].toLowerCase()).filter(isSha))].slice(0, MAX_SHAS);
    const branches = [...new Set([...s.matchAll(BRANCH_RE)].map((m) => m[1]))].slice(0, MAX_BRANCHES);
    const kinds = [];
    for (const [kind, re] of VERBS) {
      if (kind === 'restart' && !own) continue;   // /health is this code's own server, so only its repo restarts
      if ([...s.matchAll(re)].some((m) => !negated(s.slice(Math.max(0, m.index - NEG_CHARS - 1), m.index)) && !(kind === 'merge' && intoOtherBranch(s.slice(m.index + m[0].length, m.index + m[0].length + CLAIM_WINDOW))))) kinds.push(kind);
    }
    if (!kinds.length && shas.length) kinds.push('commit');
    for (const kind of kinds) out.push({ kind, text: clip(s, 200), shas, branches, onMain: ON_MAIN_RE.test(s) });
  }
  return out;
}

// ---------- judging (pure) ----------
const bundleAt = (b) => `tasks/${b.task}/parts/${b.part}/${b.file}`;
function evidenceLines(facts) {
  const g = facts.git || {}, h = facts.health || {};
  return [
    g.head ? `git: ${g.repo || '?'} rev-parse HEAD ${g.head}; log -1 ${g.headLine || '?'}` : `git: ${g.repo || '?'} has no readable HEAD${g.error ? ` (${clip(g.error, 160)})` : ''}`,
    h.line ? `/health: ${oneLine(h.line)}` : `/health: no answer${h.error ? ` (${clip(h.error, 160)})` : ''}`,
    ...Object.entries(g.commits || {}).filter(([, c]) => c?.bundle).map(([s, c]) => `bundle: ${s} is ${c.bundle.kind === 'head' ? 'a ref head' : 'a prerequisite'} of ${bundleAt(c.bundle)} (in a bundle, not in a repo)`),
  ];
}
// '' when the claim is shown, else why not
function judge(c, facts) {
  const g = facts.git || {}, commits = g.commits || {}, branches = g.branches || {};
  if (c.kind === 'restart') {
    const m = /^partwise ok ([0-9a-f]{7,40})(.*)$/i.exec(oneLine(facts.health?.line));
    if (!m) return '/health gave no "partwise ok <sha>" answer to show a restart';
    if (/stale/i.test(m[2])) return `/health says the server is stale (${oneLine(facts.health.line)})`;
    if (!g.head || !g.head.startsWith(m[1].toLowerCase())) return `/health runs ${m[1]}, not git's HEAD ${String(g.head || '').slice(0, 7) || '(none)'}`;
    return '';
  }
  const missingSha = c.shas.find((s) => !commits[s]);
  if (missingSha) return `commit ${missingSha} is not in git (${g.repo || 'the repo'})`;
  const bundled = c.onMain ? c.shas.find((s) => commits[s].bundle) : null;
  if (bundled) return `commit ${bundled} is only in a bundle (${bundleAt(commits[bundled].bundle)}), not in a repo: a claim on main needs it on ${g.mainRef || 'main'}`;
  const mainOf = (s) => commits[s].mainRef || g.mainRef;
  const offMain = c.onMain ? c.shas.find((s) => commits[s].onMain === false && mainOf(s)) : null;
  const missingBranch = c.branches.find((b) => !branches[b]);
  if (c.kind === 'merge') {
    if (offMain) return `commit ${offMain} is in git but not on ${mainOf(offMain)}`;
    if (missingBranch) return `branch ${missingBranch} is not in git (${g.repo || 'the repo'})`;
    if (c.shas.length || c.branches.length) return '';
    if (g.mainIsMerge) return '';
    return `it names no commit or branch, and no merge commit at the head of ${g.mainRef || 'main'} shows a merge`;
  }
  if (c.shas.length) return '';
  if (missingBranch) return `branch ${missingBranch} is not in git (${g.repo || 'the repo'})`;
  if (c.branches.length || (g.taskBranches || []).length) return '';
  return 'it names no commit sha or branch that git shows';
}
function verifyClaims(text, facts) {
  const claims = findClaims(text, { own: facts.own !== false }).map((c) => { const why = judge(c, facts); return { ...c, ok: !why, why }; });
  const unverified = claims.filter((c) => !c.ok);
  return { verified: unverified.length === 0, claims, unverified, evidence: evidenceLines(facts) };
}
function markReport(text, result, at) {
  const head = result.unverified.length
    ? `${HEADER}: this report claims ${result.unverified.length} thing(s) git or /health does not show:\n${result.unverified.map((c) => `- ${c.kind}: "${c.text}": ${c.why}`).join('\n')}\n\n`
    : '';
  return `${head}${stripMarks(text)}\n${BLOCK}, ${at}; quoted as read)\n${result.evidence.map((l) => `- ${l}`).join('\n')}\n`;
}

// ---------- git, read only ----------
const git = (repo, args, ms = GIT_MS) => new Promise((resolve) => {
  execFile('git', ['-c', `safe.directory=${String(repo).replace(/\\/g, '/')}`, '-C', repo, ...args], { encoding: 'utf8', timeout: ms, windowsHide: true, maxBuffer: 1024 * 1024 }, (e, out, err) => resolve({ ok: !e, out: String(out || '').trim(), err: oneLine(err || e?.message || '') }));
});
// the lookups outside the task's repo draw on one budget: a call may use the smaller of GIT_MS and the remainder, and
// none runs after it is used up
function lookups(ms) {
  let left = ms;
  const look = async (repo, args) => { if (left <= 0) return null; const t0 = Date.now(), r = await git(repo, args, Math.min(GIT_MS, left)); left -= Date.now() - t0; return r; };
  look.read = (fn) => { if (left <= 0) return null; const t0 = Date.now(); try { return fn(); } catch { return null; } finally { left -= Date.now() - t0; } };
  return look;
}
// the registered projects: root (absolute, or under the projects folder), default branch, and whether it is a repo
function registry(env) {
  const projects = readJson(path.join(env, 'context', 'projects.json'))?.projects;
  return (Array.isArray(projects) ? projects : []).filter((p) => p && typeof p.root === 'string' && p.root)
    .map((p) => ({ root: path.resolve(path.isAbsolute(p.root) ? p.root : path.join(PROJECTS_ROOT, p.root)), target: typeof p.defaultBranch === 'string' && p.defaultBranch ? p.defaultBranch : null, repo: p.repo === true }));
}
async function repoMain(repo, target, read, look) {
  let mainRef = null;
  for (const ref of ['main', 'master']) if ((await read(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`]))?.ok) { mainRef = ref; break; }
  target = target || mainRef;
  const remote = target && (await look(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${target}`]))?.ok ? `origin/${target}` : null;
  return { mainRef, target, remote, refs: [...(mainRef ? [`refs/heads/${mainRef}`] : []), ...(remote ? [`refs/remotes/${remote}`] : [])] };
}
async function onMainOf(repo, sha, m, read, look) {
  if (!m.refs.length) return null;
  if (m.mainRef && (await read(repo, ['merge-base', '--is-ancestor', sha, `refs/heads/${m.mainRef}`]))?.ok) return true;
  return !!(m.remote && (await look(repo, ['merge-base', '--is-ancestor', sha, `refs/remotes/${m.remote}`]))?.ok);
}
// the subjects that land a branch; --grep matches anywhere in a message, so the subject itself is compared after
const PART_BRANCH_RE = /(?:^|\/)(?:pw|hq)-(\d{8}-\d{4}-[a-z0-9]{4})-p(\d+)$/;   // pw- since 0.1.0; hq- branches of older runs still read
function landingSubjects(b) {
  const m = PART_BRANCH_RE.exec(b);
  return { greps: [`Merge ${b} into `, `Merge branch '${b}'`, ...(m ? [`Land part ${Number(m[2])} of task ${m[1]}`] : [])], lander: m ? `Land part ${Number(m[2])} of task ${m[1]}` : null };
}
const landsBranch = (subject, b, lander) => subject.startsWith(`Merge ${b} into `) || subject === `Merge branch '${b}'` || subject.startsWith(`Merge branch '${b}' into `) || (!!lander && subject === lander);
async function landedIn(repo, b, refs, look) {
  if (!refs.length) return null;
  const { greps, lander } = landingSubjects(b);
  const r = await look(repo, ['log', '--merges', '--fixed-strings', ...greps.map((g) => `--grep=${g}`), '--format=%H%x09%s', ...refs, '--']);
  const hit = r?.ok ? r.out.split(/\r?\n/).map((l) => l.split('\t')).find(([, subject]) => landsBranch(String(subject || ''), b, lander)) : null;
  return hit ? hit[0].toLowerCase() : null;
}

// ---------- bundle headers, read as files ----------
const MAX_TASKS = 10, MAX_BUNDLES = 40, BUNDLE_HEAD = 64 * 1024, RECENT_DAYS = 8;
const TASK_ID_RE = /(?<![0-9A-Za-z])\d{8}-\d{4}-[a-z0-9]{4}(?![0-9A-Za-z])/g;
const isTaskId = (id) => /^\d{8}-\d{4}-[a-z0-9]{4}$/.test(String(id ?? ''));
// [{ sha, kind }] from a v2 or v3 header (the lines before the first blank line), or null for any other shape
function bundleHeader(buf) {
  const end = buf.indexOf('\n\n');
  if (end < 0) return null;
  const [first, ...lines] = buf.subarray(0, end).toString('latin1').split('\n');
  const v3 = first === '# v3 git bundle';
  if (!v3 && first !== '# v2 git bundle') return null;
  const out = [];
  for (const l of lines) {
    if (v3 && l.startsWith('@')) continue;
    const m = /^-([0-9a-f]{40})(?: .*)?$/i.exec(l) || /^([0-9a-f]{40}) \S+$/i.exec(l);
    if (!m) return null;
    out.push({ sha: m[1].toLowerCase(), kind: l.startsWith('-') ? 'prerequisite' : 'head' });
  }
  return out;
}
const readHead = (file) => { const fd = fs.openSync(file, 'r'); try { const buf = Buffer.alloc(BUNDLE_HEAD); return buf.subarray(0, fs.readSync(fd, buf, 0, BUNDLE_HEAD, 0)); } finally { fs.closeSync(fd); } };
const namedTasks = (task, text) => [...new Set([task, ...[...stripMarks(text).matchAll(TASK_ID_RE)].map((m) => m[0])].filter(isTaskId))].slice(0, MAX_TASKS);
const DAY_MS = 24 * 3600000;
// the latest instant a task id can stand for (its clock digits read in the zone furthest behind), or NaN
const idLatestMs = (id) => taskIdWindow(id)?.latest ?? NaN;
const recentTasks = (env, skip, look, now = Date.now()) => (look.read(() => fs.readdirSync(path.join(env, 'tasks'), { withFileTypes: true })) || [])
  .filter((e) => e.isDirectory() && isTaskId(e.name) && !skip.includes(e.name) && now - idLatestMs(e.name) <= RECENT_DAYS * DAY_MS).map((e) => e.name).sort().reverse();
function bundleHeads(env, tasks, look, budget) {
  const out = [], list = (dir) => look.read(() => fs.readdirSync(dir, { withFileTypes: true })) || [];
  for (const task of tasks.filter(isTaskId)) {
    const parts = path.join(env, 'tasks', task, 'parts');
    for (const part of list(parts).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => e.name).sort((a, b) => a - b)) {
      for (const file of list(path.join(parts, part)).filter((e) => e.isFile() && e.name.endsWith('.bundle')).map((e) => e.name).sort()) {
        if (budget.files-- <= 0) return out;
        for (const h of look.read(() => bundleHeader(readHead(path.join(parts, part, file)))) || []) out.push({ ...h, task, part, file });
      }
    }
  }
  return out;
}

// ---------- the facts ----------
async function gitFacts(repo, claims, extraBranches, { reg, look, env, tasks }) {
  const g = { repo, head: null, headLine: null, mainRef: null, target: null, remote: null, mainIsMerge: false, commits: {}, branches: {}, taskBranches: [] };
  const shas = [...new Set(claims.flatMap((c) => c.shas))].slice(0, MAX_SHAS), branches = [...new Set(claims.flatMap((c) => c.branches))].slice(0, MAX_BRANCHES);
  const head = await git(repo, ['rev-parse', 'HEAD']);
  if (head.ok) {
    g.head = head.out.toLowerCase();
    g.headLine = (await git(repo, ['log', '-1', '--format=%h %s'])).out || null;
    const m = await repoMain(repo, reg.find((p) => sameDir(p.root, repo))?.target, git, look);
    Object.assign(g, { mainRef: m.mainRef, target: m.target, remote: m.remote });
    if (g.mainRef) g.mainIsMerge = (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${g.mainRef}^2`])).ok;
    if (!g.mainIsMerge && g.remote) g.mainIsMerge = !!(await look(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/${g.remote}^2`]))?.ok;
    for (const s of shas) {
      const r = await git(repo, ['rev-parse', '--verify', '--quiet', `${s}^{commit}`]);
      g.commits[s] = r.ok && r.out ? { sha: r.out.toLowerCase(), onMain: await onMainOf(repo, r.out, m, git, look) } : null;
    }
    for (const b of branches) {
      const r = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]);
      const landed = r.ok && r.out ? null : await landedIn(repo, b, m.refs, look);
      g.branches[b] = r.ok && r.out ? { sha: r.out.toLowerCase() } : landed ? { sha: null, landed } : null;
    }
    for (const b of [...new Set((extraBranches || []).filter(Boolean))].slice(0, MAX_BRANCHES)) {
      if ((await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])).ok || await landedIn(repo, b, m.refs, look)) g.taskBranches.push(b);
    }
  } else g.error = head.err;
  const missingShas = shas.filter((s) => !g.commits[s]), missingBranches = branches.filter((b) => !g.branches[b]);
  if (!missingShas.length && !missingBranches.length) return g;
  // the other registered repos that exist, the first that has a sha or branch wins
  const others = [], mains = new Map();
  for (const p of reg) if (p.repo && !sameDir(p.root, repo) && !others.some((o) => sameDir(o.root, p.root)) && fs.existsSync(p.root)) others.push(p);
  const mainIn = async (o) => { if (!mains.has(o.root)) mains.set(o.root, await repoMain(o.root, o.target, look, look)); return mains.get(o.root); };
  for (const s of missingShas) {
    g.commits[s] = null;
    for (const o of others) {
      const r = await look(o.root, ['rev-parse', '--verify', '--quiet', `${s}^{commit}`]);
      if (!r?.ok || !r.out) continue;
      const m = await mainIn(o);
      g.commits[s] = { sha: r.out.toLowerCase(), onMain: await onMainOf(o.root, r.out, m, look, look), repo: o.root, mainRef: m.mainRef || m.target };
      break;
    }
  }
  for (const b of missingBranches) {
    g.branches[b] = null;
    for (const o of others) {
      const r = await look(o.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]);
      if (r?.ok && r.out) { g.branches[b] = { sha: r.out.toLowerCase(), repo: o.root }; break; }
      const landed = await landedIn(o.root, b, (await mainIn(o)).refs, look);
      if (landed) { g.branches[b] = { sha: null, landed, repo: o.root }; break; }
    }
  }
  // a sha in no repo: the bundle headers of the named tasks, then of the other recent tasks, on one file count; a ref
  // head beats a prerequisite
  const unseen = missingShas.filter((s) => !g.commits[s]);
  if (unseen.length && env) {
    const budget = { files: MAX_BUNDLES };
    const mark = (heads) => {
      for (const s of unseen.filter((x) => !g.commits[x])) {
        const h = heads.find((x) => x.kind === 'head' && x.sha.startsWith(s)) || heads.find((x) => x.sha.startsWith(s));
        if (h) g.commits[s] = { sha: h.sha, onMain: false, bundle: { task: h.task, part: h.part, file: h.file, kind: h.kind } };
      }
    };
    mark(bundleHeads(env, tasks, look, budget));
    if (unseen.some((s) => !g.commits[s])) mark(bundleHeads(env, recentTasks(env, tasks, look), look, budget));
  }
  return g;
}
// The /health answer comes from the caller's reader, so this module opens no socket of its own. health(port) gives
// { status, body } (a plain string counts as a 200 answer) and gets HEALTH_MS; a missing port or reader is said so
// in the evidence, which leaves any restart claim unshown.
async function healthFacts(env, port, health) {
  const p = Number(port) || Number(readJson(path.join(env, 'runtime', 'health.json'))?.port) || null;
  if (!p) return { line: null, error: 'no server port known' };
  if (typeof health !== 'function') return { line: null, error: 'no health reader given' };
  let timer = null;
  try {
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${HEALTH_MS} ms`)), HEALTH_MS); });
    const a = await Promise.race([Promise.resolve().then(() => health(p)), late]);
    const status = typeof a === 'string' ? 200 : Number(a?.status);
    const body = oneLine(typeof a === 'string' ? a : a?.body).slice(0, 300);
    return status >= 200 && status < 300 ? { line: body } : { line: null, error: `GET /health on ${p} answered ${Number.isFinite(status) ? status : 'nothing usable'}${body ? `: ${body}` : ''}` };
  } catch (e) { return { line: null, error: `GET /health on ${p}: ${oneLine(e?.message || e)}` }; }
  finally { clearTimeout(timer); }
}
async function collectFacts({ env, repo, text, port, health, branches, task, lookupMs }) {
  const own = sameDir(repo, env) || sameDir(repo, CODE_ROOT);
  const claims = findClaims(text, { own });
  const budget = Number.isFinite(lookupMs) && lookupMs >= 0 && lookupMs < LOOKUP_MS ? lookupMs : LOOKUP_MS;
  const [gitF, healthF] = await Promise.all([
    gitFacts(path.resolve(repo || env), claims, branches, { reg: registry(env), look: lookups(budget), env, tasks: namedTasks(task, text) }),
    healthFacts(env, port, health),
  ]);
  return { own, git: gitF, health: healthF };
}

// ---------- the hook ----------
export async function checkTask({ id, file, env = ENV, repo = env, port = null, health = null, branches = [], load, save, lookupMs = null } = {}) {
  try {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
    const at = new Date().toISOString();
    const facts = await collectFacts({ env, repo, text, port, health, branches, task: id, lookupMs });
    // the report may change while the facts come in: mark what is on disk now
    let now = text;
    try { now = fs.readFileSync(file, 'utf8'); } catch { /* keep the first read */ }
    const r = verifyClaims(now, facts);
    fs.writeFileSync(file, markReport(now, r, at));
    const t = load?.(id);
    if (t) {
      t.summary = { ...(t.summary || {}), verified: r.verified, claimCheck: { verified: r.verified, at, claims: r.claims.length, unverified: r.unverified.map((c) => ({ kind: c.kind, claim: c.text, why: c.why })), evidence: r.evidence } };
      save?.(t);
    }
    if (!r.verified) emitEvent({ type: 'report-unverified', level: 'warn', task: id, text: `Task ${id} report claims ${r.unverified.length} thing(s) git or /health does not show: ${r.unverified.map((c) => `${c.kind}: ${c.why}`).join('; ')}` });
    return r;
  } catch (e) { console.error(`claim check of task ${id} failed: ${e?.message || e}`); return null; }
}
