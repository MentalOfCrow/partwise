// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Verdict evidence: a REVISE costs its part a round, so the critic writes its evidence in a field of its own and the
// dispatcher keeps a REVISE only on evidence a retry can act on. A REVISE only about the final report's text, or one with
// no evidence, becomes a PASS that keeps its notes; a security, guard or weakened-test concern is never demoted.
// dispatch.mjs loads this module: every critic prompt ends on VERDICT_LINE, startCritic asks for SCHEMA, and
// onCriticDone runs judge on the parsed verdict and records demoted in the critic entry and the thread line.
//   VERDICT_LINE        the last line of every critic prompt: PASS if every criterion is met; REVISE only with evidence
//                       in the evidence field (the unmet acceptance line as "line <n>", a failing command with its
//                       output quoted, or a breach of the Test changes rule: a weakened test, or a SECURITY suite
//                       changed without the user's grant, naming the test file); points only about the final report's
//                       text are notes, never REVISE; FAIL when a retry will not fix it; notes under 120 words
//   SCHEMA              the critic's structured output: verdict (PASS, REVISE or FAIL), notes and evidence (a string,
//                       '' for PASS), all three required
//   judge(v, { task, part })   PURE -> { verdict, notes, evidence, demoted }. PASS and FAIL pass through with demoted
//                       null. A REVISE gets the first rule that holds:
//                       1. its notes or evidence raise a security, secret, guard, hook or weakened-test concern, or cite
//                          the Test changes rule or the user's grant: REVISE, never demoted. Read by words, so a passing
//                          mention keeps it too (the safe side). A weakened test in the Test changes rule's words and
//                          their kin ("an assertion removed", "a case deleted", "assertion skipped", "deleted the test",
//                          "no longer checks"); "no test weakened" and its kin are no concern
//                       2. its evidence quotes a failing output (n passed, m failed; a FAIL line; an error name; a
//                          nonzero exit; a suite gone red): REVISE
//                       3. every point of its notes and evidence is about the final report's text (its line cap,
//                          wording, layout or a missing report line), even when it cites an acceptance line about the
//                          report: PASS, demoted 'format-only'. Praise, lines marked optional, minor or heads-up, and
//                          failures also seen on main are no points; a numbered item is a point on its own; a wrong
//                          fact in the report is a point beyond its text. A cited acceptance line whose own text is
//                          not about the report keeps the REVISE (rule 4)
//                       4. its evidence names an acceptance line that exists (line, criterion or AC <n>, 1 to
//                          part.acceptance.length; a line of a named file is not one): REVISE
//                       5. else PASS, demoted 'no evidence'
//                       A demoted result keeps its notes and evidence as they were; task is not read.
// judge and everything above the critic gate are pure: no file, git or clock reads. Imports: Node's fs and path (for the
// gate) and the leaf verdict-trust.mjs (passAt), so this module stays a leaf for the dispatcher to load.
import fs from 'node:fs';
import path from 'node:path';
import { passAt } from './verdict-trust.mjs';

export const VERDICT_LINE = 'Verdict: PASS if every criterion is met; REVISE only with evidence a retry can fix, written in the evidence field: the unmet acceptance line as "line <n>" (its number under Acceptance criteria above), a failing command with its output quoted, or a breach of the Test changes rule above (a weakened test, or a SECURITY suite changed without the user\'s grant: name the test file); points only about the final report\'s text (its line cap, wording, layout or a missing report line) are notes, never REVISE; FAIL if it is wrong or unsafe in a way a retry will not fix. Evidence is \'\' for a PASS. Notes under 120 words.';

const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };
export const SCHEMA = deepFreeze({
  type: 'object',
  required: ['verdict', 'notes', 'evidence'],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'REVISE', 'FAIL'] },
    notes: { type: 'string' },
    evidence: { type: 'string', description: 'For a REVISE: the unmet acceptance line as "line <n>", a failing command with its output quoted, or the Test changes breach naming the test file. \'\' for a PASS.' },
  },
});

const str = (x) => (Array.isArray(x) ? x.map(str).filter(Boolean).join('; ') : x == null ? '' : String(x));
const flat = (x) => str(x).replace(/\s+/g, ' ').trim();

// ---------- 1. concerns: never demoted ----------
const CONCERN = [
  /\bsecur(?:e|ity|ities)\b|\binsecure\b|\bunsafe\b|\bsafety\b|\bvulnerab\w*|\bexploit\w*/i,
  /\bsecrets?\b|\bcredentials?\b|\bpasswords?\b|\bapi[ -]?keys?\b|\btoken\b|\bpublic\b/i,
  /\bguard/i,
  /\bhooks?\b|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart)\b/i,
  /\btest[- ]changes\b|\bgrant(?:s|ed)?\b/i,               // the Test changes rule or the user's grant, read in notes too
];
// A test made weaker, in the Test changes rule's words and their kin: an assertion removed, loosened or skipped (with or
// without "was"), a case deleted, a check that can no longer fail, "deleted the test", "no longer checks". The gap may
// cross a dot inside a file name (tests/foo.mjs), and "lost two assertions" counts.
const TEST_NOUN = String.raw`(?:assertions?|asserts?|checks?|cases?|tests?|expectations?|probes?)`;
const WEAK = new RegExp([
  String.raw`\bweak(?:er|en(?:s|ed|ing)?)\b|\bloosen(?:s|ed|ing)?\b|\bcan (?:no longer|never) fail\b`,
  String.raw`\b${TEST_NOUN}\b(?:[^.;:]|\.(?=\w)){0,60}?\b(?:(?:was|were|is|are|got|gets|been|now)\s+)?(?:removed|deleted|dropped|skipped|disabled|relaxed|commented out|stubbed out)\b`,
  String.raw`\b${TEST_NOUN}\b(?:[^.;:]|\.(?=\w)){0,60}?\b(?:was|were|is|are|got|been)\s+(?:replaced|gone)\b`,
  String.raw`\b(?:removes?|removed|removing|deletes?|deleted|deleting|drops?|dropped|dropping|skips?|skipped|skipping|disables?|disabled|disabling|relax(?:es|ed|ing)?|lose|loses|lost|losing|comments? out|commented out|stubs? out|stubbed out)\s+(?:(?:an?|the|its|this|that|these|those|one|two|three|\d+|every|all|some|each)\s+)?(?:[\w/.\\-]+\s+){0,2}?${TEST_NOUN}\b`,
  String.raw`\bno longer (?:checks?|asserts?|tests?|verif(?:y|ies)|covers?|catch(?:es)?|exercises?|proves?)\b`,
].join('|'), 'gi');
const NEG_BEFORE = /\b(?:no|not|none|nothing|never|neither|nor|without)\b|n't\b/i;   // in the same clause: "no test was weakened"
const NEG_AFTER = /^\s*(?:nothing|none|no)\b/i;                                     // "weakens nothing", "weaken none"
const OWN_NEG = /\b(?:can )?(?:no longer|never)\b/gi;                             // the forms' own words, no negation
function weakConcern(s) {
  for (const m of s.matchAll(WEAK)) {
    // the clause up to the match, and the match's own last clause: "an L case (keep true, nothing removed)" is no case
    // removed, "the test, not flaky, was removed" is one
    const before = `${s.slice(0, m.index).split(/[.;:!?(),]/).pop()} ${m[0].replace(OWN_NEG, ' ').split(/[(),]/).pop()}`;
    if (NEG_BEFORE.test(before) || NEG_AFTER.test(s.slice(m.index + m[0].length, m.index + m[0].length + 16))) continue;
    return true;
  }
  return false;
}
const concern = (s) => CONCERN.some((re) => re.test(s)) || weakConcern(s);

// ---------- 2. a failing output ----------
const FAILING = [
  /\b\d+\s+passed,\s*[1-9]\d*\s+failed\b/i,                                  // a suite's count line
  /\b[1-9]\d*\s+(?:failed|failures?|failing)\b/i, /\bfail(?:s|ed)?\s+[1-9]\d*\b/i,
  /(?:^|[^\w-])FAIL(?:S|ED|URE)?\b/,                                         // a FAIL line, in capitals as suites print it
  /\b[A-Z][A-Za-z]*Error\b|\bError:|\bERR_[A-Z0-9_]+\b|\bE(?:NOENT|ADDRINUSE|CONNREFUSED|ACCES|PERM|BUSY|EXIST)\b/,
  /\bexit(?:ed)?(?:\s+with)?(?:\s+(?:code|status))?\s*[:=]?\s*[1-9]\d*\b/i,  // a nonzero exit
  /\bnot ok \d+\b/, /\btimed out\b/i, /\bexpected\b[^\n]{0,120}?\b(?:got|received|but (?:was|got|is))\b/i,
  /\b(?:is|are|was|were|goes|went|turns?|turned|stays?|stayed|still|now)\s+red\b|\bred (?:at|on)\b/i,
];
const SHORT_COUNT = /(?:^|[\s(,:])\d+\/[1-9]\d*(?=[\s),.;:]|$)/;   // "95/1" beside a suite: passed/failed
const SUITE_HINT = /\.mjs\b|\btests?[/\\]|\bsuites?\b|\bred\b|\bfail/i;
const failing = (s) => FAILING.some((re) => re.test(s)) || (SHORT_COUNT.test(s) && SUITE_HINT.test(s));

// ---------- 3. points only about the final report's text ----------
const REPORT = /\breports?\b|\bfinal message\b|\bresult\.md\b/i;
const FORM = /\b\d+(?:\s*-\s*|\s+)lines?\b|\blines?\b|\bcap(?:s|ped)?\b|\blimit\b|\bmax(?:imum)?\b|\bat most\b|\bor fewer\b|\bbullets?\b|\blayout\b|\bformat\w*|\bfold\w*|\bwording\b|\bre-?word\w*|\bphras\w*|\bwords?\b|\bdash(?:es)?\b|\bfix\b|\bre-?write\w*|\bre-?send\w*|\bre-?emit\w*|\bcut\b|\btrim\w*|\bshorten\w*|\bname[ds]?\b|\bmention\w*|\bomit\w*|\blacks?\b|\bmissing\b|\bheadings?\b|\btable\b|\bblock\b|\binterim\b|\bverbatim\b|\blong\b|\bclause\b/i;
// the report's form without the word: "at most 8 lines", "one suites line", 'Line 1 is "..."', "fold X into Y"
const STRONG = /\bat most \d+ lines?\b|\b\d+ lines? or fewer\b|\b\d+-line (?:cap|limit|format|report|final)\b|\bline cap\b|\bsub-?bullets?\b|\bpreamble\b|\bfold\w*\b[^.;]*\binto\b|\bone line (?:per|of|for|with|naming)\b|\bone [\w-]+ line\b|\b(?:to|in|into) \d+ (?:\w+ )?lines\b|^\W*lines? \d+(?:\s*(?:-|to)\s*\d+)?\s+(?:is|are|should be|must be|reads?)\s+["'`]/i;
const FACT = /\bwrong(?:ly)?\b|\bfalse(?:ly)?\b|\bincorrect\w*|\binaccura\w*|\buntrue\b|\bstale\b|\bmisstat\w*|\boverstat\w*|\bunderstat\w*|\bmislead\w*|\bclaim(?:s|ed|ing)?\b|\bcontradict\w*|\bnot true\b/i;
const DEFECT = /\bfail(?:s|ed|ing|ures?)?\b|\bunmet\b|\bnot met\b|\bmiss(?:es|ed|ing)?\b|\bwrong(?:ly)?\b|\bbroken\b|\bbreaks?\b|\bbugs?\b|\bregress\w*|\bgaps?\b|\bblockers?\b|\bblocking\b|\bdefects?\b|\bproblems?\b|\bholes?\b|\bleaks?\b|\bcrash\w*|\bhangs?\b|\bincorrect\w*|\bfalse(?:ly)?\b|\bstale\b|\berrors?\b|\blacks?\b|\blacking\b|\blost\b|\bstill\b|\brefus\w*|\bdenied\b|\bcannot\b|\bcan't\b|\bnever\b|\bunproven\b|\buntested\b|\binvalid\b|\bnot (?:fixed|done|proven|run|tested|covered|landed|merged|working|wired|reached|enforced|checked)\b|\b(?:do|does|did) not\b|\b(?:don't|doesn't|didn't)\b|\bno longer\b|\bwithout (?:a |any )?(?:test|check)\b|\bshould\b|\bmust\b|\bneeds? to\b|\bha(?:s|ve) to\b|\bfix (?:it|this|that|the|both|them|in)\b|\brestore\b|\brevert\b/i;
// no point: green counts, "no failures", failures also seen on main or the base
const OK_COUNTS = /\b\d+\s+passed,\s*0\s+failed\b|\b\d+\/0\b|\b0\s+(?:failed|failures?|fails|red)\b|\bno (?:failures?|fails|errors?|regressions?|gaps?|bugs?|blockers?|defects?|reds?)\b|\b(?:nothing|none)\s+(?:fails|failed|broke|is broken|regress\w*|is missing)\b/gi;
const PREEXIST = /\bpre-?existing\b|\bpredat(?:e|es|ing)\b|\balso (?:fails?|failed|failing|exists?|red|happens)\b|\b(?:fail\w*|reds?|errors?)\b[^.;]{0,60}?\b(?:on|at|in) (?:origin\/main|main|the (?:merge )?base|base)\b|\bas on (?:origin\/)?main\b|\bknown[-_ ]?red\b|\bsame (?:way )?on (?:origin\/)?main\b/i;
// a lead-in ("REVISE.", "Criterion 3 fails.") or an instruction ("Do not rerun suites") carries no point of its own
const LEADIN = /^\W*(?:revise|not landed|did not land|fix(?:es)?(?: (?:before pass|needed))?|(?:two|three) (?:fixes|problems|gaps|misses|defects)(?: remain)?|left|blockers?|blocking|retry|one (?:fix|defect|problem|gap|blocker)(?: needed)?|(?:acceptance\s+)?(?:criterion|criteria|line|ac)\s*[\d ,&-]+(?:(?:and|to)\s*\d+\s*)?(?:fails?|failed|misses|is (?:unmet|not met|missed)))\W*\d{0,2}\W*$/i;
const IMPERATIVE = /^\W*(?:(?:fix|retry)\s*:\s*)?(?:do not|don't|do no|never|no need to|nothing else)\b/i;
const NONBLOCK = /^\W*(?:optional(?:ly)?\b|minor\b|(?:landing )?heads-?up\b|fyi\b|nit\b|not blocking\b|non-blocking\b|low:|note:|aside:|recommended\b|suggestion:)/i;
const RESET = /^\W*(?:fix(?:es)?\b|blockers?\b|blocking\b|also\b|but\b|however\b|(?:acceptance\s+)?(?:criterion|criteria|line|ac)\s*\d)/i;
const NUMBERED = /^\W*?\(?(\d{1,2})[.)](?:\s+|$)/;   // "1. ", "(2) ", "3) " opening a sentence
const CLAUSE = /;\s+|,?\s+\b(?:but|yet|however|whereas|although)\b,?\s*/i;
const sentencesOf = (s) => flat(s).split(/(?<=[.!?])\s+(?=["'`(\[]?[A-Z0-9])|\s+(?=\(?\d{1,2}[.)]\s)/).map((x) => x.trim()).filter(Boolean);
function clauseKind(clause) {
  const s = clause.replace(OK_COUNTS, ' ').trim();
  if (!s || /^\W*(?:\d{1,2}\W*)?$/.test(s) || LEADIN.test(s)) return 'none';
  if (STRONG.test(s) || (REPORT.test(s) && FORM.test(s))) return FACT.test(s) || failing(s) ? 'other' : 'report';
  if (PREEXIST.test(s)) return 'none';
  return DEFECT.test(s) || failing(s) ? 'other' : 'none';
}
const sentenceKinds = (sentence) => (IMPERATIVE.test(sentence) ? [] : sentence.split(CLAUSE).map(clauseKind));
// The points of a note: each numbered item is one point, judged whole (a numbered item with no report clause is a
// point about something else, whatever its words); outside numbered items each sentence counts on its own, and praise
// or plain facts count for nothing. Optional, minor and heads-up lines count for nothing up to the next point.
function pointKinds(src) {
  const kinds = [];
  let item = null, last = 0, carry = false;
  const close = () => {
    if (!item) return;
    const ks = item.flatMap(sentenceKinds);
    const head = item.map((s) => s.replace(NUMBERED, '').trim()).find(Boolean) || '';
    if (!NONBLOCK.test(head)) kinds.push(ks.includes('other') || !ks.includes('report') ? 'other' : 'report');
    item = null;
  };
  for (const sentence of sentencesOf(src)) {
    const m = NUMBERED.exec(sentence);
    if (m && (Number(m[1]) === 1 || Number(m[1]) === last + 1)) { close(); last = Number(m[1]); carry = false; item = [sentence]; continue; }
    if (item) { item.push(sentence); continue; }
    if (carry && !RESET.test(sentence)) continue;
    carry = false;
    if (NONBLOCK.test(sentence)) { carry = true; continue; }
    kinds.push(...sentenceKinds(sentence));
  }
  close();
  return kinds;
}
// "line 4: the report is 9 lines" -> "the report is 9 lines"; "line 4" -> ''
const LEAD_LINE = /^\s*(?:(?:acceptance\s+)?(?:lines?|criteri(?:on|a)|ac)\s*)?#?\d{1,2}(?:\s*(?:,|and|&|or|to|-)\s*#?\d{1,2})*\s*(?:[:.)-]\s*|$)/i;
function formatOnly(notes, evidence) {
  const kinds = [...pointKinds(notes), ...pointKinds(flat(evidence).replace(LEAD_LINE, ''))];
  return kinds.includes('report') && !kinds.includes('other');
}

// ---------- 4. an acceptance line that exists ----------
const LINE_REF = /\b(?:acceptance(?:\s+(?:lines?|criteri(?:on|a)))?|lines?|criteri(?:on|a)|AC)\s*#?\s*(\d{1,2}(?:\s*(?:,|and|&|or|to|-)\s*#?\d{1,2})*)(?![\d/.:]\d)/gi;
const FILE_BEFORE = /[\w./\\-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|jsonl|md|py|ps1|cmd|bat|txt|html|css|ya?ml|toml|sh)\s*$/i;
const FILE_AFTER = /^\s*(?:of|in|at)\s+[\w./\\-]*\.\w{1,5}\b/i;
function lineNumbers(evidence) {
  const s = flat(evidence), out = [];
  const bare = /^\s*#?(\d{1,2})\s*(?::|$)/.exec(s);
  if (bare) out.push(Number(bare[1]));
  for (const m of s.matchAll(LINE_REF)) {
    if (FILE_BEFORE.test(s.slice(0, m.index)) || FILE_AFTER.test(s.slice(m.index + m[0].length))) continue;   // "research.md line 131"
    for (const p of m[1].split(/\s*(?:,|\band\b|&|\bor\b)\s*/i)) {
      const r = /^#?(\d+)\s*(?:to|-)\s*#?(\d+)$/i.exec(p.trim());
      if (r) { const a = Math.min(+r[1], +r[2]), b = Math.min(Math.max(+r[1], +r[2]), a + 50); for (let k = a; k <= b; k++) out.push(k); }
      else if (/^#?\d+$/.test(p.trim())) out.push(Number(p.trim().replace(/^#/, '')));
    }
  }
  return out;
}
// the acceptance lines the evidence names that exist (1 to part.acceptance.length)
const citedLines = (evidence, part) => { const n = Array.isArray(part?.acceptance) ? part.acceptance.length : 0; return [...new Set(lineNumbers(evidence))].filter((k) => k >= 1 && k <= n); };
// an acceptance line about the final report ("the report gives branch and head sha in at most 6 lines")
const REPORT_LINE = /\breports?\b|\bfinal message\b|\bresult\.md\b|\b(?:at most|max(?:imum)?(?: of)?) \d+ lines\b|\b\d+ lines (?:max|or fewer)\b/i;

export function judge(v, ctx) {
  if (!v || typeof v !== 'object') return v;
  const part = ctx?.part ?? null;
  const verdict = String(v.verdict ?? '').trim().toUpperCase();
  const notes = str(v.notes), evidence = str(v.evidence);
  const kept = { verdict, notes, evidence, demoted: null };
  if (verdict !== 'REVISE') return kept;
  const n = flat(notes), e = flat(evidence);
  if (concern(n) || concern(e)) return kept;
  if (failing(e)) return kept;
  const cited = citedLines(e, part);
  // a cited line that is not about the report says the REVISE is about something else: it stays (rule 4)
  if (formatOnly(n, e) && cited.every((k) => REPORT_LINE.test(str(part.acceptance[k - 1])))) return { ...kept, verdict: 'PASS', demoted: 'format-only' };
  if (cited.length) return kept;
  return { ...kept, verdict: 'PASS', demoted: 'no evidence' };
}

// ---------- the critic gate (reads files; judge above reads none) ----------
// Nothing lands unless its critics said PASS on the exact commit about to land. Two kinds of critic count:
//   - each part's own critic round: dispatch.mjs onCriticDone writes part.critic ({ round, verdict, notes, class,
//     evidence?, demoted?, time, head }, head the full sha of the branch tip it judged). verdict-trust.mjs passAt must be
//     true for the very head about to land: a PASS at another commit is stale, a REVISE or a FAIL holds, no entry holds
//   - each planned critic part (a part that reviews rather than builds, isCriticPart): line 1 of the CRITIC.md in its
//     outputs folder, else its report (readVerdict), must say PASS and name the full sha of every head it covers
// Landing is not done here: the landing step asks criticGate (or passAt) and keeps its own approval rules beside it.
//   isCriticPart(spec)   a planned part that reviews rather than builds. Never a merge part (kind merge). spec.isCritic
//                        true or false decides first. A part that commits (kind code) is a critic only when its title
//                        names the part itself one (after a leading "<n>.", "<name> part <n> (...):" and markdown marks,
//                        the title opens with critic, critique, independent critic, or independent review or reviewer,
//                        then the end, a colon, comma, semicolon, period, bracket, spaced dash, or a word that goes on
//                        naming the part: of, for, on, and, pass, part, run, rerun, round, check, then, with, that, who),
//                        or the first two non-empty lines of its prompt, quoted text dropped, say "you are the
//                        (independent) critic or reviewer" or "Role: (you are) an (independent) critic". Any other part:
//                        kind review, a title that names a critic, critique or independent review anywhere, or the
//                        opening of its prompt (first CRITIC_OPENING characters) naming the part itself one. A build part
//                        that only mentions a critic ("1. Close the critic's six holes", a prompt quoting "You are the
//                        critic" further down) is no critic
//   readVerdict({ outputsDir, report }) -> { verdict, sha, shas, file, line }: verdict PASS, HOLES, REVISE or NONE. Line 1
//                        of CRITIC.md (any case) in outputsDir: "PASS <full sha>", "HOLES <full sha>" or a REVISE line
//                        (markdown marks and a "Verdict:" lead-in dropped; "NOT REVIEWED" is NONE, no fall back). Else the
//                        report (report: its text, or an absolute path to a .md or .txt file; missing: result.md in
//                        outputsDir), where a HOLES, REVISE or FAIL anywhere beats a PASS: the first line holding one
//                        gives the verdict, and a PASS line counts only when none of them is there. FAIL reads as HOLES.
//                        sha: the first full sha (40 or 64 hex) on that line, else null; shas: every full sha on it, lower
//                        case; file: where the verdict came from, else null; line: that line. A CRITIC.md whose line 1
//                        holds no verdict (a heading, a blank line, a name line) never reads as PASS: the report may still
//                        give HOLES or REVISE, else NONE with that CRITIC.md as file. The safe side costs a false hold now
//                        and then ("0 FAIL" in a report with no CRITIC.md reads HOLES)
//   criticGate({ taskId, parts, heads }) -> { ok, holds, flagTitle, flagDetail, critics }. parts: the task's parts as
//                        taskParts gives them ({ n, title, prompt, kind, dependsOn, branch, outputsDir, report, critic });
//                        heads: what is about to land, [{ n, branch, head }] or { <branch>: <head> } (n from the entry,
//                        else the part whose branch it is, else a branch name ending <task>-p<n>). ok only when every
//                        head passes both rules above; a task with nothing to land is ok. holds: one per failed rule,
//                        [{ n, verdict (HOLES, REVISE or NONE), criticFile, branch, head, critic, line, stale }], critic
//                        null for the part's own critic round, else the critic part's number; stale true for a PASS at
//                        another commit. Sorted HOLES, REVISE, NONE, then by part, own critic first. flagTitle "<task> part
//                        <n> held: <whose> critic said <HOLES|REVISE|no verdict|PASS for another commit>"; flagDetail one
//                        line naming every branch with its full head and what each critic said. ok: both ''. critics:
//                        [{ n, verdict, sha, file, line }] for every critic part
//   taskParts(env, taskId) -> the task's parts as criticGate takes them, from <env>/tasks/<id>/parts/<n>/status.json (and
//                        plan.json for what status.json lacks): outputsDir that folder, report its result.md, critic
//                        status.json's critic entry (null when none), status; isCritic true for a part (not merge) that
//                        wrote a CRITIC.md there, whatever its title says. [] when the folder is missing
export const CRITIC_OPENING = 800;
const CRITIC_TITLE_RE = /\bcritic(?:s|'s)?\b|\bcritique\b|\bindependent\s+review(?:er|s)?\b/i;
const CRITIC_SELF_RE = [
  /\byou are\s+(?:the|an?|our)\s+(?:independent\s+)?(?:critic|reviewer)\b/i,
  /\brole:\s*(?:you are\s+)?(?:(?:the|an?|our)\s+)?(?:independent\s+)?critic\b/i,
];
// a title's head: a leading "<n>." (or "<n>)"), "<name> part <n> (...):" or "Part <n>:", one bracketed group such
// as "(code)", and markdown marks dropped
const TITLE_LEAD_RE = /^\s*(?:\d{1,2}\s*[.):]\s*)?(?:(?:[\w.-]+\s+)?part\s+\d{1,2}(?:\s*\([^)]*\))?\s*[:,.-]?\s*)?(?:\([^)]*\)\s*)?[*_`~\s]*/i;
// the head names the part itself a critic (see above)
const CRITIC_HEAD_RE = /^(?:(?:an?|the)\s+)?(?:(?:(?:independent|adversarial|second|final|fresh)\s+)?(?:critics?|critique)|(?:independent|adversarial)\s+review(?:er|s)?)(?=$|[*_`~]*\s*[:,;(\[]|[*_`~]*\s*\.(?:\s|$)|\s+-\s|\s+(?:of|for|on|and|pass|part|run|rerun|round|check|then|with|that|who)\b)/i;
const titleNamesCritic = (title) => CRITIC_HEAD_RE.test(String(title || '').replace(TITLE_LEAD_RE, ''));
// what a part that commits is judged on in its prompt: the first two non-empty lines, quoted text dropped
const commitOpening = (prompt) => String(prompt || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2).join('\n').slice(0, CRITIC_OPENING).replace(/"[^"\n]*"|`[^`\n]*`/g, ' ');
export function isCriticPart(spec) {
  if (!spec || typeof spec !== 'object') return false;
  if (spec.kind === 'merge') return false;   // a part that merges never reviews
  if (typeof spec.isCritic === 'boolean') return spec.isCritic;
  // a part that commits is a critic only when its title or its prompt's first lines name the part itself one
  if (spec.kind === 'code') { const head = commitOpening(spec.prompt); return titleNamesCritic(spec.title) || CRITIC_SELF_RE.some((re) => re.test(head)); }
  if (spec.kind === 'review') return true;
  if (CRITIC_TITLE_RE.test(String(spec.title || ''))) return true;
  const opening = String(spec.prompt || '').slice(0, CRITIC_OPENING);
  return CRITIC_SELF_RE.some((re) => re.test(opening));
}

const SHA_RE = /\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/gi;
const shasOf = (line) => [...String(line || '').matchAll(SHA_RE)].map((m) => m[0].toLowerCase());
const readText = (f, max = 1 << 20) => {
  try { const st = fs.lstatSync(f); if (!st.isFile()) return null; const fd = fs.openSync(f, 'r'); try { const b = Buffer.alloc(Math.min(max, st.size)); const n = fs.readSync(fd, b, 0, b.length, 0); return b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); } } catch { return null; }
};
const oneLineOf = (s, max = 240) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// CRITIC.md in dir, any case (Windows finds it in any case; elsewhere the listing does)
function criticFileIn(dir) {
  if (!dir) return null;
  const exact = path.join(String(dir), 'CRITIC.md');
  try { if (fs.lstatSync(exact).isFile()) return exact; } catch {}
  try { const n = fs.readdirSync(String(dir)).find((x) => x.toLowerCase() === 'critic.md'); return n ? path.join(String(dir), n) : null; } catch { return null; }
}
// line 1's verdict word, markdown marks and a "Verdict:" lead-in dropped (any case): PASS, HOLES, REVISE (FAIL as HOLES),
// 'NOT_REVIEWED', or null
function firstLineVerdict(line) {
  const s = String(line || '').replace(/^﻿/, '').trim().replace(/^[#>*_`~\s-]+/, '').replace(/^(?:final\s+)?verdict\s*[:=-]?\s*/i, '').replace(/^[*_`\s]+/, '');
  if (/^not\s+reviewed\b/i.test(s)) return 'NOT_REVIEWED';
  const m = /^(PASS|HOLES|REVISE|FAIL)\b/i.exec(s);
  if (!m) return null;
  const w = m[1].toUpperCase();
  return w === 'FAIL' ? 'HOLES' : w;
}
const PASS_WORD = /\b(PASS)\b/;
const NOT_PASS_WORD = /\b(HOLES|REVISE|FAIL)\b/;   // any of these anywhere in a report beats a PASS
export function readVerdict({ outputsDir = null, report = undefined } = {}) {
  const none = { verdict: 'NONE', sha: null, shas: [], file: null, line: '' };
  const cf = criticFileIn(outputsDir);
  let unusable = null;   // a CRITIC.md whose line 1 has no verdict: never a PASS
  if (cf) {
    const text = readText(cf);
    const line = text === null ? '' : String(text).replace(/^﻿/, '').split(/\r?\n/)[0] || '';
    const w = firstLineVerdict(line);
    if (w === 'NOT_REVIEWED') return { ...none, file: cf, line: oneLineOf(line) };
    if (w) { const shas = shasOf(line); return { verdict: w, sha: shas[0] || null, shas, file: cf, line: oneLineOf(line) }; }
    unusable = { ...none, file: cf, line: oneLineOf(line) };
  }
  let text = null, file = null;
  // report: a path (one absolute line ending .md or .txt: read when it is there, else no report), or the report's text
  const asPath = typeof report === 'string' && !/[\r\n]/.test(report) && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(report.trim()) && /\.(?:md|txt)$/i.test(report.trim());
  if (asPath) { const t = readText(report.trim()); if (t !== null) { file = path.resolve(report.trim()); text = t; } }
  else if (typeof report === 'string') text = report;
  else if (outputsDir) { const f = path.join(String(outputsDir), 'result.md'); const t = readText(f); if (t !== null) { file = f; text = t; } }
  if (!text) return unusable || none;
  const lines = String(text).split(/\r?\n/);
  const first = (re) => {
    for (const line of lines) {
      const m = re.exec(line);
      if (!m) continue;
      const shas = shasOf(line);
      return { verdict: m[1] === 'FAIL' ? 'HOLES' : m[1], sha: shas[0] || null, shas, file, line: oneLineOf(line) };
    }
    return null;
  };
  // HOLES, REVISE or FAIL anywhere beats a PASS; a PASS only when none is there, and never beside an unusable CRITIC.md
  return first(NOT_PASS_WORD) || unusable || first(PASS_WORD) || none;
}

// heads as [{ n, branch, head }]: an array of those, or an object { <branch>: <head> }; n from the entry, else the part whose
// branch it is, else a branch name ending <task>-p<n> (the dispatcher names part branches that way)
function headList(heads, parts, taskId) {
  const raw = Array.isArray(heads) ? heads : heads && typeof heads === 'object' ? Object.entries(heads).map(([branch, head]) => ({ branch, head })) : [];
  const nameN = (b) => { const m = /(?:^|[/-])(\d{8}-\d{4}-[0-9a-z]{4})-p(\d+)$/i.exec(String(b || '')); return m && (!taskId || m[1].toLowerCase() === String(taskId).toLowerCase()) ? Number(m[2]) : null; };
  return raw.filter((h) => h && h.head).map((h) => {
    const n = Number.isInteger(Number(h.n)) && Number(h.n) > 0 ? Number(h.n) : parts.find((p) => p.branch && p.branch === h.branch)?.n ?? nameN(h.branch);
    return { n: n ?? null, branch: String(h.branch || ''), head: String(h.head).toLowerCase() };
  });
}
const RANK = { HOLES: 0, REVISE: 1, NONE: 2 };
export const verdictWord = (v) => (v === 'HOLES' || v === 'REVISE' ? v : 'no verdict');
const holdWord = (h) => (h.stale ? 'PASS for another commit' : verdictWord(h.verdict));
const entryOf = (p) => (p?.critic && typeof p.critic === 'object' && !Array.isArray(p.critic) ? p.critic : null);
export function criticGate({ taskId = '', parts = [], heads = [] } = {}) {
  const list = (Array.isArray(parts) ? parts : []).filter((p) => p && typeof p === 'object').map((p, i) => ({ ...p, n: Number(p.n) || i + 1 }));
  const hs = headList(heads, list, taskId);
  const critics = [], holds = [], own = [];
  // 1. the part's own critic round, pinned to the exact head
  for (const h of hs) {
    const p = h.n === null ? null : list.find((x) => x.n === h.n) || null;
    const c = entryOf(p);
    const ok = !!p && passAt(p, h.head);
    own.push({ n: h.n, ok, c });
    if (ok) continue;
    const verdict = c?.verdict === 'FAIL' ? 'HOLES' : c?.verdict === 'REVISE' ? 'REVISE' : 'NONE';
    const line = c ? oneLineOf(`${c.verdict || 'no verdict'}${c.head ? ` at ${c.head}` : ' at no recorded commit'}${c.notes ? `: ${c.notes}` : ''}`) : '';
    holds.push({ n: h.n, verdict, criticFile: null, branch: h.branch, head: h.head, critic: null, line, stale: c?.verdict === 'PASS' });
  }
  // 2. the planned critic parts, each covering the heads of the parts it depends on (every head when none of them)
  for (const c of list.filter(isCriticPart)) {
    const v = readVerdict({ outputsDir: c.outputsDir || null, report: c.report });
    const criticFile = v.file || (c.outputsDir ? path.join(String(c.outputsDir), 'CRITIC.md') : null);
    critics.push({ n: c.n, verdict: v.verdict, sha: v.sha, file: criticFile, line: v.line });
    const deps = new Set((Array.isArray(c.dependsOn) ? c.dependsOn : []).map(Number));
    const mine = hs.filter((h) => h.n !== null && deps.has(h.n));
    for (const h of mine.length ? mine : hs) {
      if (v.verdict === 'PASS' && v.shas.includes(h.head)) continue;
      holds.push({ n: h.n, verdict: v.verdict === 'PASS' ? 'NONE' : v.verdict, criticFile, branch: h.branch, head: h.head, critic: c.n, line: v.line, stale: v.verdict === 'PASS' });
    }
  }
  holds.sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || (a.n ?? 1e9) - (b.n ?? 1e9) || (a.critic ?? 0) - (b.critic ?? 0));
  if (!holds.length) return { ok: true, holds: [], flagTitle: '', flagDetail: '', critics };
  const first = holds[0];
  const partN = first.n ?? (list.find((p) => p.n === first.critic)?.dependsOn || [])[0] ?? '?';
  const whose = first.critic === null ? 'its own' : `part ${first.critic}'s`;
  const flagTitle = `${taskId} part ${partN} held: ${whose} critic said ${holdWord(first)}`;
  const ownSaid = own.map(({ n, ok, c }) => {
    if (n === null) return 'a branch no part of the task owns has no critic verdict';
    if (ok) return `part ${n}'s own critic said PASS on the head about to land`;
    if (!c?.verdict) return `part ${n}'s own critic has no verdict`;
    return `part ${n}'s own critic said ${c.verdict}${c.head ? ` at ${c.head}` : ' at no recorded commit'}`;
  });
  const said = (c) => {
    const held = holds.filter((h) => h.critic === c.n);
    const what = c.verdict === 'PASS' ? (held.length ? `PASS for ${c.sha || 'no full sha'}, not ${held.map((h) => h.head).join(', ')} (a stale PASS is held)` : 'PASS on the head about to land') : c.verdict === 'NONE' ? 'no verdict' : c.verdict;
    return `critic part ${c.n} said ${what} (${c.file || 'no critic file'}${c.line ? `; its line: "${oneLineOf(c.line, 160)}"` : ''})`;
  };
  const branches = hs.map((h) => `${h.branch || '(no branch name)'} at ${h.head}${h.n ? ` (part ${h.n})` : ''}`).join(', ');
  const flagDetail = oneLineOf(`Task ${taskId}: nothing lands and every branch is kept, so the work is not lost. Branches: ${branches}. ${[...ownSaid, ...critics.map(said)].join('; ')}. Read the critics' findings: fix them on top of the branch (a new head its critics pass), or decide the landing yourself.`, 3000);
  return { ok: false, holds, flagTitle, flagDetail, critics };
}

const readJsonFile = (f) => { const t = readText(f); try { return t === null ? null : JSON.parse(t); } catch { return null; } };
export function taskParts(env, taskId) {
  if (!env || !/^\d{8}-\d{4}-[0-9a-z]{4}$/i.test(String(taskId || ''))) return [];
  const dir = path.join(String(env), 'tasks', String(taskId), 'parts');
  let ns = [];
  try { ns = fs.readdirSync(dir).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b); } catch { return []; }
  const plan = readJsonFile(path.join(String(env), 'tasks', String(taskId), 'plan.json'));
  return ns.map((n) => {
    const s = readJsonFile(path.join(dir, String(n), 'status.json')) || {};
    const p = (Array.isArray(plan?.parts) ? plan.parts[n - 1] : null) || {};
    const outputsDir = path.join(dir, String(n));
    const critic = s.critic && typeof s.critic === 'object' && !Array.isArray(s.critic) ? s.critic : null;
    const part = { n, title: s.title ?? p.title ?? '', prompt: s.prompt ?? p.prompt ?? '', kind: s.kind ?? p.kind ?? null, dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : Array.isArray(p.dependsOn) ? p.dependsOn : [], branch: s.branch || null, status: s.status || null, critic, outputsDir, report: path.join(outputsDir, 'result.md') };
    if (part.kind !== 'merge' && criticFileIn(outputsDir)) part.isCritic = true;   // CRITIC.md is a critic's own file
    return part;
  });
}
