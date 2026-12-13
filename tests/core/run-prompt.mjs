#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Run prompts: tools/lib/strategy/run-prompt.mjs builds every run's prompt and system text from plain data,
// and the task text is data, never code. Checks:
//   1. env and controls: HQ dropped, HQ_ENV a new scratch state folder and HQ_REAL_ENV this worktree before any import;
//      the sentinel getters record a direct read; the tricky texts would change under String.prototype.replace templating
//   2. byte for byte: task text, title, brief, acceptance lines, follow-ups, replies and notes, each built at run time
//      from pieces (backticks, ${...} and $(...) around sentinel names, $& $' $` $1, single and double quotes,
//      backslashes, a NEEDS YOU: line, CRLF and non-ASCII), reach the planner, worker, resume, moved, critic and report
//      prompts (and the worker system text) unchanged, also as UTF-8 bytes in a file; no sentinel fires
//   3. the line formats the dispatcher parses: the NEEDS YOU: and OPTIONS: lines, the verdict line and words, handoff.md
//      and its headings, the plan's parts shape words; the critic names the exact commit and ends on the verdict line
//   4. generic roles: no built prompt or system text holds a private context marker, a standing orders heading, a
//      drive-letter path, the OS temp folder, a seat, a persona name, the release steward, the merge queue, a
//      coordination file, a tool path or a recursive delete
//   5. static scan of tools/lib/dispatch.mjs, every file in tools/lib/strategy/ and tools/lib/runner.mjs (read-only):
//      no eval, Function, vm, template engine or template run, String.raw, string timer, and no child_process call with
//      a shell option, a command string or a shell script that interpolates text; run-prompt.mjs imports nothing and
//      reads no process, clock or global state; strategy/apply.mjs (read as text) takes a run-slot count, has no steward
//      rule or seat read, and its merged and chain prompt text names no seat, persona or steward; this test imports only
//      Node built-ins, tests/lib and run-prompt.mjs
// Plain node, no packages, no server: node tests/core/run-prompt.mjs (--keep keeps the scratch folder). Writes nothing in
// the repo; its scratch folder goes at exit. Prints PASS or FAIL per check, then '<n> passed, <m> failed'; exit 0 only
// with no FAIL.

// ---------- 1. env first, before any import ----------
const urlPath = (u) => { let p = decodeURIComponent(u.pathname); if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1); return p.replace(/\/+$/, ''); };
const ROOT = urlPath(new URL('../../', import.meta.url));
const E = process.env;   // the OS temp folder the way os.tmpdir() finds it, before node:os is loaded
const TMP_BASE = String(E.HQ_TEST_SCRATCH_BASE || (process.platform === 'win32' ? E.TEMP || E.TMP : E.TMPDIR || E.TMP || E.TEMP) || '/tmp').replace(/[\\/]+$/, '');
const HQ_WAS_SET = 'HQ' in E;
delete E.HQ;
E.HQ_ENV = `${TMP_BASE}/hq-runprompt-${process.pid}-state`;
E.HQ_REAL_ENV = ROOT;
const PLANNED = E.HQ_ENV;

const fs = (await import('node:fs')).default;
const path = (await import('node:path')).default;
const { scratchDir } = await import('../lib/scratch.mjs');
const STATE = scratchDir('runprompt', { port: 'state' });   // created empty, removed at exit (tests/lib/scratch.mjs)
process.env.HQ_ENV = STATE;   // the folder scratchDir made (same place unless the OS temp folder differs from TEMP)
const RP = await import('../../tools/lib/strategy/run-prompt.mjs');

// ---------- results ----------
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
function section(name, fn) { try { fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const show = (v) => JSON.stringify(v);
const same = (a, b) => show(a) === show(b);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

section('1. env and controls', () => {
  check('HQ dropped before any import', !('HQ' in process.env), HQ_WAS_SET ? 'it was set and is still set' : '');
  check('HQ_ENV named this scratch state folder before the first import', samePath(PLANNED, STATE), `${PLANNED} vs ${STATE}`);
  check('HQ_ENV is this run\'s new scratch state folder, outside the repo', samePath(process.env.HQ_ENV, STATE) && fs.existsSync(STATE) && fs.readdirSync(STATE).length === 0 && !path.resolve(STATE).toLowerCase().startsWith(path.resolve(ROOT).toLowerCase() + path.sep), STATE);
  check('HQ_REAL_ENV is this worktree', samePath(process.env.HQ_REAL_ENV, ROOT) && fs.existsSync(path.join(ROOT, 'tools', 'lib', 'strategy', 'run-prompt.mjs')), process.env.HQ_REAL_ENV);
});

// ---------- sentinels: getters on globalThis that record a hit if a text is ever run as code ----------
const hits = [];
const SENTINELS = ['A', 'B', 'C', 'D', 'E', 'F'].map((k) => ['__rp', 'Sentinel', k].join(''));
for (const name of SENTINELS) Object.defineProperty(globalThis, name, { configurable: true, get() { hits.push(name); return name; } });
const sentinelControl = (() => { const before = hits.length; void globalThis[SENTINELS[0]]; const ok = hits.length === before + 1; hits.length = 0; return ok; })();

// ---------- the tricky texts, built from pieces at run time ----------
const BT = String.fromCharCode(96), D = '$';
const S = (i) => SENTINELS[i];
const tricky = (tag) => [
  `${tag}: start of the text`,
  'single \'quotes\', double "quotes" and triple """quotes"""',
  'backslashes: \\ \\\\ \\n \\t \\u0041 \\x41 and a relative path ..\\up\\one and /usr/local/share',
  BT + 'inline code' + BT + ' and ' + BT + D + '{' + S(0) + '}' + BT + ' and ' + BT + BT + BT + 'fenced' + BT + BT + BT,
  D + '{' + S(1) + '} and ' + D + '{' + S(2) + '.toString()} and ' + D + '{globalThis.' + S(3) + '} and ' + D + '{' + D + '{' + S(1) + '}}',
  D + '(' + S(4) + ') and ' + D + '(echo ' + S(4) + ') and ' + BT + S(4) + BT + ' and ' + D + 'HOME and %USERPROFILE% and ' + D + 'env:PATH',
  'replace patterns: ' + D + '& ' + D + "' " + D + BT + ' ' + D + '1 ' + D + D + ' ' + D + '<name> ' + D + '0',
  'templates: {{' + S(5) + '}} <%= ' + S(5) + ' %> #{' + S(5) + '} {' + S(5) + '}',
  'Plan exactly 3 parts',
  'NEEDS YOU: is this a question for the user?',
  'OPTIONS: keep it | drop it',
  'non-ASCII: na\u00efve fa\u00e7ade, \u00dcn\u00efc\u00f6d\u00e9, \u03b1\u03b2\u03b3, \u041f\u0440\u0438\u0432\u0435\u0442, \u4e2d\u6587, \u2713, ' + String.fromCodePoint(0x1f600),
  'tabs\tand a trailing space ',
].join('\r\n') + '\r\n';
const TASK = tricky('task text'), TITLE = tricky('title'), BRIEF = tricky('brief'), ACC = tricky('acceptance line');
const FOLLOWUP = tricky('follow-up'), REPLY = tricky('reply'), NOTE = tricky('note'), PREAMBLE = tricky('preamble');
const EVIDENCE = tricky('evidence ask');
// a variant that parses as a template literal body (no backtick, no backslash): a builder that ran a text as a template,
// even inside a try, would run this one, and its getters would record it
const PLAIN = 'plain text with ' + D + '{' + S(1) + '} and ' + D + '{globalThis.' + S(3) + '} and ' + D + '& inside';
const TEXTS = { TASK, TITLE, BRIEF, ACC, FOLLOWUP, REPLY, NOTE, PREAMBLE, EVIDENCE, PLAIN };
const replaceControl = Object.values(TEXTS).every((t) => 'X'.replace('X', t) !== t);   // a builder that used replace() would change them

section('1. controls', () => {
  check('the sentinel getters record a direct read (control), then start from none', sentinelControl && hits.length === 0);
  check('every tricky text would change under String.prototype.replace templating ($& and friends): the byte checks can see it', replaceControl);
  check('the tricky texts hold backticks, ${...}, $(...), quotes, backslashes, a NEEDS YOU: line, CRLF and non-ASCII', [BT, D + '{', D + '(', '\'', '"', '\\', '\r\nNEEDS YOU: ', '\r\n', '\u00e7', '\u4e2d'].every((p) => TASK.includes(p)) && /[^\x00-\x7f]/.test(TASK));
  check('the plain variant parses as a template literal body (no backtick, no backslash), so running it would fire a getter', !PLAIN.includes(BT) && !PLAIN.includes('\\') && PLAIN.includes(D + '{' + S(1) + '}'));
});

// ---------- made-up facts (synthetic names and paths only) ----------
const ID = ['20260101', '0900', 'a1b2'].join('-');
const HEAD = 'ab12'.repeat(10), BASE_SHA = 'cd34'.repeat(10);
const REPO = '/work/project-a', WT = '/work/wt/project-a-part-2', STATE_DIR = '/work/state';
const OUT = `${STATE_DIR}/tasks/${ID}/parts/2`, SCRATCH = `${OUT}/critic-scratch`;   // where dispatch puts a critic's scratch folder: inside its outputs folder
const PATHS = { repo: REPO, worktree: WT, workdir: WT, branch: 'parts/project-a-2', base: BASE_SHA, head: HEAD, outputs: OUT, state: STATE_DIR, scratch: SCRATCH };
const TASK_F = { id: ID, text: TASK, preamble: PREAMBLE, fleet: true, maxParts: 4 };
const PART_F = { n: 2, total: 3, title: TITLE, brief: BRIEF, acceptance: [ACC, 'Second line.'], files: ['src/a.mjs', 'tests/a.mjs'] };

// every role, built through buildRunPrompt (the API the dispatcher's call sites use through the role builders)
const built = {};
section('2. build every role', () => {
  built.planner = RP.buildRunPrompt('planner', { task: TASK_F, paths: { repo: REPO }, more: { freeSlots: 3, targetMin: 12, planMaxMin: 60, maxShards: 4, maxClaimFiles: 15, allowModelHints: true, feedback: ['part 2 is too big', PLAIN] } });
  built.worker = RP.buildRunPrompt('worker', { task: TASK_F, part: PART_F, paths: PATHS, testCommand: 'node tests/run.mjs', more: { notes: RP.notesBlock({ notes: [{ time: '2026-01-01T09:00:00Z', text: NOTE }, { text: PLAIN }] }), earlier: { kind: 'followup', result: 'an earlier report', text: FOLLOWUP } } });
  built.workerEvidence = RP.buildRunPrompt('worker', { task: TASK_F, part: PART_F, paths: PATHS, more: { earlier: { kind: 'evidence', text: EVIDENCE } } });
  built.resume = RP.buildRunPrompt('resume', { task: TASK_F, part: PART_F, paths: PATHS, more: { kind: 'followup', text: FOLLOWUP, newNotes: RP.notesBlock({ notes: [{ text: NOTE }], resumed: true }) } });
  built.resumeChain = RP.buildRunPrompt('resume', { task: TASK_F, part: PART_F, paths: PATHS, more: { kind: 'chain', link: 2, of: 3 } });
  built.resumeQa = RP.buildRunPrompt('resume', { task: TASK_F, part: PART_F, paths: PATHS, more: { kind: 'qa', qaHead: HEAD, qaRef: 'main', qaMaxReruns: 2 } });
  built.resumeCutoff = RP.buildRunPrompt('resume', { task: TASK_F, part: PART_F, paths: PATHS, more: { kind: 'cutoff' } });
  built.moved = RP.buildRunPrompt('moved', { task: TASK_F, part: PART_F, paths: PATHS, more: { why: 'it waited for a free run slot', result: 'an earlier report', followups: [PLAIN, FOLLOWUP], replies: [{ question: 'Keep it?', decision: 'answered', text: REPLY }], followup: FOLLOWUP } });
  built.critic = RP.buildRunPrompt('critic', { task: TASK_F, part: PART_F, paths: PATHS, testCommand: 'node tests/run.mjs', more: { followups: [PLAIN, FOLLOWUP], report: 'the worker report', runSummary: ['Run summary: none for this part.'] } });
  built.report = RP.buildRunPrompt('report', { task: TASK_F, more: { parts: [{ n: 1, title: TITLE, status: 'done', critic: 'PASS', branch: 'parts/project-a-1', report: 'part report' }, { n: 2, title: PLAIN, status: 'done' }], noToolsLine: 'This run has no tools.', facts: 'What landed: nothing yet.', followup: false, noToolsSystem: '- No tools.' } });
  built.reportFollowup = { role: 'report', system: RP.reportSystem({ followup: true }), prompt: RP.reportFollowupPrompt({ earlier: 'the earlier report', followup: FOLLOWUP }) };
  check('buildRunPrompt gives { role, system, prompt } strings for every role', Object.values(built).every((b) => b && typeof b.system === 'string' && typeof b.prompt === 'string' && b.prompt.length > 0 && b.system.length > 0) && RP.ROLES.every((r) => Object.values(built).some((b) => b.role === r)), show(Object.keys(built)));
  let threw = null; try { RP.buildRunPrompt('nope', {}); } catch (e) { threw = e; }
  check('an unknown role throws, naming the roles', threw instanceof Error && RP.ROLES.every((r) => threw.message.includes(r)), threw?.message);
  check('pure: the same facts give the same text', same(RP.buildRunPrompt('critic', { task: TASK_F, part: PART_F, paths: PATHS }), RP.buildRunPrompt('critic', { task: TASK_F, part: PART_F, paths: PATHS })) && same(RP.buildRunPrompt('planner', { task: TASK_F, paths: { repo: REPO } }), RP.buildRunPrompt('planner', { task: TASK_F, paths: { repo: REPO } })));
  check('missing facts give a shorter prompt, never a throw', ['planner', 'worker', 'resume', 'moved', 'critic', 'report'].every((r) => { try { const b = RP.buildRunPrompt(r); return typeof b.prompt === 'string' && typeof b.system === 'string'; } catch { return false; } }));
});

// ---------- 2. byte for byte ----------
const has = (hay, needle) => hay.includes(needle) && Buffer.from(hay, 'utf8').indexOf(Buffer.from(needle, 'utf8')) >= 0;
section('2. byte for byte', () => {
  const want = {
    'planner prompt': [built.planner.prompt, ['TASK', 'PREAMBLE', 'PLAIN']],
    'worker prompt': [built.worker.prompt, ['BRIEF', 'TASK', 'NOTE', 'PLAIN', 'FOLLOWUP', 'PREAMBLE']],
    'worker system': [built.worker.system, ['TITLE', 'ACC']],
    'worker prompt (evidence ask)': [built.workerEvidence.prompt, ['BRIEF', 'TASK', 'EVIDENCE']],
    'resume prompt (follow-up)': [built.resume.prompt, ['FOLLOWUP', 'NOTE']],
    'resume prompt (chain link)': [built.resumeChain.prompt, ['BRIEF']],
    'moved prompt': [built.moved.prompt, ['BRIEF', 'TASK', 'PLAIN', 'FOLLOWUP', 'REPLY', 'PREAMBLE']],
    'critic prompt': [built.critic.prompt, ['TITLE', 'BRIEF', 'TASK', 'PLAIN', 'FOLLOWUP', 'ACC', 'PREAMBLE']],
    'report prompt': [built.report.prompt, ['TASK', 'TITLE', 'PLAIN', 'PREAMBLE']],
    'report follow-up prompt': [built.reportFollowup.prompt, ['FOLLOWUP']],
  };
  for (const [where, [text, keys]] of Object.entries(want)) {
    const missing = keys.filter((k) => !has(text, TEXTS[k]));
    check(`${where}: ${keys.join(', ')} reach it unchanged`, !missing.length, `missing: ${missing.join(', ')}`);
  }
  check('the preamble opens every fresh prompt verbatim (planner, worker, critic, report)', [built.planner, built.worker, built.critic, built.report].every((b) => b.prompt.startsWith(PREAMBLE)));
  // as UTF-8 bytes in a file, the way the dispatcher writes prompt.md
  const dir = path.join(STATE, 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  const bad = [];
  for (const [k, b] of Object.entries(built)) {
    const f = path.join(dir, `${k}.md`);
    fs.writeFileSync(f, `<!-- ${k} -->\n${b.prompt}\n`, 'utf8');
    const bytes = fs.readFileSync(f);
    if (!bytes.equals(Buffer.from(`<!-- ${k} -->\n${b.prompt}\n`, 'utf8'))) bad.push(k);
  }
  check('every prompt round-trips through a UTF-8 file byte for byte, task text included', !bad.length && fs.readFileSync(path.join(dir, 'planner.md')).indexOf(Buffer.from(TASK, 'utf8')) > 0 && fs.readFileSync(path.join(dir, 'critic.md')).indexOf(Buffer.from(BRIEF, 'utf8')) > 0, bad.join(', '));
  check('no sentinel fired: no text was run as code while every role was built', hits.length === 0, show([...new Set(hits)]));
});

// ---------- 3. the line formats the dispatcher parses ----------
section('3. line formats', () => {
  check('NEEDS YOU: and OPTIONS: markers', RP.NEEDS_YOU === 'NEEDS YOU:' && RP.OPTIONS === 'OPTIONS:');
  check('the worker rule asks for one line "NEEDS YOU: <the question>", optionally "OPTIONS: <a> | <b>"', RP.NEEDS_YOU_RULE.includes('"NEEDS YOU: <the question>"') && RP.NEEDS_YOU_RULE.includes('"OPTIONS: <a> | <b>"') && RP.WORKER_RULES.includes(RP.NEEDS_YOU_RULE) && built.worker.system.includes(`- ${RP.NEEDS_YOU_RULE}`));
  // the dispatcher's reading of a run's last message (hq.mjs askedQuestion and askedOptions, the same patterns)
  const last = 'Report line.\nNEEDS YOU: may part 3 drop the old route?\nOPTIONS: drop | keep';
  const q = last.split('\n').map((l) => l.match(/^NEEDS YOU\s*:\s*(.*)$/i)?.[1]).filter((m) => m !== undefined).pop();
  const o = last.match(/^\s*\**OPTIONS\**\s*:\s*(.+)$/im)?.[1].split('|').map((s) => s.trim());
  check('a final message in the rule\'s form parses as a question with options', q === 'may part 3 drop the old route?' && same(o, ['drop', 'keep']));
  check('the critic\'s verdict line, word for word, and the verdict words', RP.VERDICT_LINE === 'Verdict: PASS if every criterion is met; REVISE with concrete, actionable notes if a retry can fix it; FAIL if it is wrong or unsafe in a way a retry will not fix. Notes under 120 words.' && same([...RP.VERDICTS], ['PASS', 'REVISE', 'FAIL']));
  check('the critic prompt ends on the verdict line (default)', built.critic.prompt.split('\n').at(-1) === RP.VERDICT_LINE);
  const custom = 'Verdict: a stand-in line from another module.';
  check('... and on the verdict line it is given (the dispatcher\'s seam)', RP.buildRunPrompt('critic', { task: TASK_F, part: PART_F, paths: PATHS, more: { verdictLine: custom } }).prompt.split('\n').at(-1) === custom);
  check('the critic judges the exact commit it names (diff to that commit, verdict for that commit only)', built.critic.prompt.includes(`you judge commit ${HEAD}`) && built.critic.prompt.includes(`diff ${BASE_SHA}...${HEAD}`) && built.critic.prompt.includes('your verdict is for that commit only'));
  check('the Test changes rule comes before the verdict line', built.critic.prompt.indexOf(RP.TEST_CHANGES_LINE) > 0 && built.critic.prompt.indexOf(RP.TEST_CHANGES_LINE) < built.critic.prompt.lastIndexOf(RP.VERDICT_LINE) && RP.TEST_CHANGES_LINE.startsWith('Test changes:'));
  check('handoff.md and its headings', RP.HANDOFF_FILE === 'handoff.md' && same([...RP.HANDOFF_HEADINGS], ['## Done', '## Next', '## Files']));
  const chainW = RP.buildRunPrompt('worker', { task: TASK_F, part: PART_F, paths: PATHS, more: { chainOutputs: OUT } }).prompt;
  check('a chain link is told where handoff.md goes, with the three headings', [chainW, built.resumeChain.prompt, built.planner.prompt].every((t) => t.includes(RP.HANDOFF_FILE) && RP.HANDOFF_HEADINGS.every((h) => t.includes(h))) && chainW.includes(OUT) && built.resumeChain.prompt.includes('Link 2 of 3'));
  const fields = ['estMinutes', 'kind (code, research, qa, write, merge or report)', 'files', 'prompt', 'acceptance', 'flex', 'preferPersona', 'group', 'soloReason', 'summary', 'dependsOn', 'inputs', 'modelHint'];
  check('the planner prompt names the parts shape the dispatcher reads', fields.every((w) => built.planner.prompt.includes(w)), fields.filter((w) => !built.planner.prompt.includes(w)).join(', '));
  check('a request\'s "Plan exactly 3 parts" line reaches the planner unchanged', built.planner.prompt.includes('\r\nPlan exactly 3 parts\r\n'));
  check('the planner gets the free run slots and the other-repo line as data', built.planner.prompt.includes('Run slots free now: 3.') && RP.plannerSystem({ ownRepo: 'project-a', otherRepos: ['project-b', 'project-c'] }).includes('names project-b and project-c besides this task\'s own repo, project-a'));
  check('a QA part keeps its pinned head and a rerun cap', built.resumeQa.prompt.includes(`pinned commit ${HEAD}`) && built.resumeQa.prompt.includes('at most 2'));
});

// ---------- 4. generic roles ----------
section('4. generic roles', () => {
  const all = Object.entries(built).flatMap(([k, b]) => [[`${k} prompt`, b.prompt], [`${k} system`, b.system]]);
  const own = (t) => Object.values(TEXTS).reduce((s, x) => s.split(x).join(' '), t);   // the user's texts are data: judge the rest
  const rules = [
    ['a private context marker', (t) => t.toLowerCase().includes('private-context')],
    ['a standing orders heading', (t) => t.toLowerCase().includes('standing orders')],
    ['a drive-letter path', (t) => /(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(t)],
    ['the OS temp folder as a place to write', (t) => /%TEMP%|%TMP%|\$env:TEMP|\/tmp\/|tmpdir/i.test(t)],
    ['a seat', (t) => /\bseats?\b/i.test(t)],
    ['a persona (outside the plan\'s field names)', (t) => /persona/i.test(t.split('The persona and preferPersona fields').join('').split('preferPersona').join(''))],
    ['the release steward', (t) => /steward/i.test(t)],
    ['the merge queue', (t) => /merge[- ]queue/i.test(t)],
    ['a coordination file or trailer', (t) => /LOCKS\.md|BOARD\.md|tracking file|Agent-Seat|live channel/i.test(t)],
    ['a tool path', (t) => /scratch-clean|worktree-clean|launch\.mjs|hq\.mjs|hq leaks|kill-port|tools[\\/]/i.test(t)],
    ['a recursive delete to run', (t) => /rm -rf|rmdir \/s|Remove-Item -Recurse/i.test(t.split(RP.DELETE_RULE).join('').split('(no rm -rf, rmdir /s or Remove-Item -Recurse)').join(''))],
    ['an em or en dash', (t) => /[\u2013\u2014]/.test(t)],
  ];
  for (const [what, bad] of rules) {
    const found = all.filter(([, t]) => bad(own(t))).map(([k]) => k);
    check(`no built prompt or system text holds ${what}`, !found.length, found.join(', '));
  }
  check('the critic\'s scratch folder is the one it is given, inside its outputs folder in the state folder', built.critic.prompt.includes(`your own scratch folder is ${SCRATCH} `) && SCRATCH.startsWith(`${OUT}/`) && SCRATCH.startsWith(STATE_DIR) && built.critic.prompt.includes('never delete recursively'));
  check('the worker keeps notes and scratch in its outputs folder, inside the state folder', built.worker.system.includes(`outputs folder ${OUT}`) && built.worker.system.includes(`inside the state folder ${STATE_DIR}`));
  check('one worktree per part, commits on its branch, never a push', built.worker.system.includes(`work only in ${WT}`) && built.worker.system.includes(`branch ${PATHS.branch}`) && built.worker.system.includes('Never push and never merge'));
  check('the worker stays inside its owned files', built.worker.system.includes('Files or folders this part owns: src/a.mjs, tests/a.mjs. Edit nothing outside them'));
  check('every role says never to delete recursively and never to push', [built.worker.system, built.critic.system, built.planner.system, built.report.system].every((t) => t.includes(RP.DELETE_RULE) && t.includes(RP.NO_OUTWARD_RULE)));
  check('the repo\'s test command reaches the worker and the critic as data', built.worker.prompt.includes('test command before you commit: node tests/run.mjs') && built.critic.prompt.includes('rerun the repo\'s test command: node tests/run.mjs'));
});

// ---------- 5. static scan ----------
// A small lexer: code with comments blanked (strings kept), and bare code with comments, string text, template text and
// regex bodies blanked (template expressions kept), both the length of the source, so a pattern finds code only.
function lex(src) {
  const code = [], bare = [];
  const put = (c, b = c) => { code.push(c); bare.push(b); };
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const KW = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
  let i = 0, prev = '', word = '', depth = 0, ok = true;
  const tpl = [];
  const regexOk = () => !prev || '([{,;:=!&|?+-*%<>~^}'.includes(prev) || KW.has(word);
  const templateText = (from) => {   // from: just after a backtick or after the } that closes ${
    let j = from;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === BT) { put(src.slice(from, j), blank(src.slice(from, j))); put(BT); prev = BT; word = ''; return j + 1; }
      if (src[j] === '$' && src[j + 1] === '{') { put(src.slice(from, j), blank(src.slice(from, j))); put('${'); depth++; tpl.push(depth); prev = '{'; word = ''; return j + 2; }
      j++;
    }
    put(src.slice(from), blank(src.slice(from))); ok = false; return src.length;
  };
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const j = src.indexOf('\n', i); const e = j < 0 ? src.length : j; put(blank(src.slice(i, e))); i = e; continue; }
    if (c === '/' && d === '*') { const j = src.indexOf('*/', i + 2); const e = j < 0 ? src.length : j + 2; put(blank(src.slice(i, e))); i = e; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      if (src[j] !== c) ok = false;
      const s = src.slice(i, Math.min(j + 1, src.length));
      put(s, c + blank(s.slice(1, -1)) + (s.length > 1 ? s.at(-1) : '')); i += s.length; prev = c; word = ''; continue;
    }
    if (c === BT) { put(BT); i = templateText(i + 1); continue; }
    if (c === '/' && regexOk()) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== '\n') { const ch = src[j]; if (ch === '\\') { j += 2; continue; } if (cls) { if (ch === ']') cls = false; } else if (ch === '[') cls = true; else if (ch === '/') break; j++; }
      if (src[j] !== '/') ok = false;
      j++; while (j < src.length && /[a-z]/i.test(src[j])) j++;
      const s = src.slice(i, j); put(s, '/' + blank(s.slice(1))); i = j; prev = ')'; word = ''; continue;
    }
    if (c === '{') { depth++; put(c); i++; prev = c; word = ''; continue; }
    if (c === '}') {
      if (tpl.length && tpl.at(-1) === depth) { tpl.pop(); depth--; put(c); i = templateText(i + 1); continue; }
      depth--; put(c); i++; prev = c; word = ''; continue;
    }
    if (/[\w$]/.test(c)) { let j = i; while (j < src.length && /[\w$]/.test(src[j])) j++; word = src.slice(i, j); put(word); prev = word.at(-1); i = j; continue; }
    put(c); i++; if (!/\s/.test(c)) { prev = c; word = ''; }
  }
  return { code: code.join(''), bare: bare.join(''), ok: ok && !tpl.length };
}
// the text between the bracket at open and its match (bare decides the structure), or null
function inside(lx, open) {
  const pairs = { '(': ')', '[': ']', '{': '}' }, stack = [];
  for (let j = open; j < lx.bare.length; j++) {
    const ch = lx.bare[j];
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === ')' || ch === ']' || ch === '}') { if (stack.pop() !== ch) return null; if (!stack.length) return { from: open + 1, to: j, code: lx.code.slice(open + 1, j), bare: lx.bare.slice(open + 1, j) }; }
  }
  return null;
}
// top-level pieces of a bracket's content, split at commas
function pieces(seg) {
  const out = []; let depth = 0, start = 0;
  for (let j = 0; j < seg.bare.length; j++) {
    const ch = seg.bare[j];
    if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) { out.push({ code: seg.code.slice(start, j).trim(), bare: seg.bare.slice(start, j).trim() }); start = j + 1; }
  }
  const last = { code: seg.code.slice(start).trim(), bare: seg.bare.slice(start).trim() };
  if (last.code) out.push(last);
  return out;
}
const specifiers = (lx) => {
  const out = [];
  for (const m of lx.code.matchAll(/(?:^|[;\n])\s*import\s+(?:[\w$*{}\s,]+?\s+from\s+)?(['"])([^'"\n]+)\1/g)) out.push({ spec: m[2], text: m[0], at: m.index });
  for (const m of lx.code.matchAll(/(?<![.\w$])import\s*\(\s*(['"])([^'"\n]+)\1/g)) out.push({ spec: m[2], text: m[0], at: m.index, dynamic: true });
  for (const m of lx.code.matchAll(/(?<![.\w$])require\s*\(\s*(['"])([^'"\n]+)\1/g)) out.push({ spec: m[2], text: m[0], at: m.index, require: true });
  return out;
};
const ENGINES = new Set(['handlebars', 'hbs', 'mustache', 'hogan.js', 'ejs', 'pug', 'jade', 'nunjucks', 'lodash', 'lodash.template', 'lodash-es', 'underscore', 'dot', 'eta', 'liquidjs', 'liquid', 'squirrelly', 'art-template', 'dustjs-linkedin', 'marko', 'swig', 'twig', 'velocityjs', 'consolidate', 'string-template', 'es6-template-strings', 'vm2', 'isolated-vm', 'safe-eval', 'static-eval', 'notevil']);
const SHELLS = new Set(['cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe', 'bash', 'bash.exe', 'sh', 'zsh', 'dash', 'fish']);
const literalOf = (p) => { const m = /^(['"])((?:\\.|(?!\1).)*)\1$/s.exec(p.code); return m ? m[2] : null; };
// a template literal piece whose ${...} parts are all Number(x): no text can reach a shell through it
const numericTemplate = (p) => p.code.startsWith(BT) && p.code.endsWith(BT) && [...p.bare.matchAll(/\$\{([^}]*)\}/g)].every((m) => /^\s*Number\(\s*[\w$.]+\s*\)\s*$/.test(m[1]));
function scanFile(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8'), lx = lex(src), hitsOut = [], notes = [];
  const line = (at) => src.slice(0, at).split('\n').length;
  if (!lx.ok) hitsOut.push('the lexer could not read the file to its end');
  for (const [re, what] of [
    [/(?<![.\w$])eval\s*\(/g, 'eval'], [/\bnew\s+Function\b/g, 'new Function'], [/(?<![.\w$])Function\s*\(/g, 'Function()'],
    [/\bString\s*\.\s*raw\b/g, 'String.raw'], [/\.\s*template\s*\(/g, 'a template run'], [/(?<![.\w$])(?:setTimeout|setInterval|setImmediate)\s*\(\s*['"`]/g, 'a string timer'],
  ]) for (const m of lx.bare.matchAll(re)) hitsOut.push(`${what} at line ${line(m.index)}`);
  const cp = { named: new Map(), spaces: new Set() };
  for (const s of specifiers(lx)) {
    if (/^(?:node:)?vm$/.test(s.spec)) hitsOut.push(`vm imported at line ${line(s.at)}`);
    if (ENGINES.has(s.spec)) hitsOut.push(`template engine ${s.spec} imported at line ${line(s.at)}`);
    if (!/^(?:node:)?child_process$/.test(s.spec)) continue;
    const braces = /\{([^}]*)\}/.exec(s.text), star = /\*\s+as\s+([\w$]+)/.exec(s.text), def = /import\s+([\w$]+)\s*(?:,|\s+from)/.exec(s.text);
    if (braces) for (const b of braces[1].split(',').map((x) => x.trim()).filter(Boolean)) { const [imp, local = imp] = b.split(/\s+as\s+/).map((x) => x.trim()); cp.named.set(local, imp); }
    if (star) cp.spaces.add(star[1]);
    if (def && def[1] !== 'from') cp.spaces.add(def[1]);
    if (s.dynamic || s.require) notes.push(`child_process loaded by ${s.dynamic ? 'import()' : 'require()'} at line ${line(s.at)}`);
  }
  const calls = [];
  for (const [local, imp] of cp.named) for (const m of lx.bare.matchAll(new RegExp(`(?<![.\\w$])${local.replace(/\$/g, '\\$')}\\s*\\(`, 'g'))) calls.push({ fn: imp, open: m.index + m[0].length - 1 });
  for (const ns of cp.spaces) for (const m of lx.bare.matchAll(new RegExp(`(?<![.\\w$])${ns.replace(/\$/g, '\\$')}\\s*\\.\\s*([\\w$]+)\\s*\\(`, 'g'))) calls.push({ fn: m[1], open: m.index + m[0].length - 1 });
  let shellOk = 0;
  for (const call of calls) {
    const at = `${call.fn} at line ${line(call.open)}`, seg = inside(lx, call.open);
    if (!seg) { hitsOut.push(`${at}: its arguments could not be read`); continue; }
    if (call.fn === 'exec' || call.fn === 'execSync') { hitsOut.push(`${at}: runs a command string in a shell`); continue; }
    if (/\bshell\s*:\s*(?!false\b)/.test(seg.bare)) hitsOut.push(`${at}: a shell option`);
    const args = pieces(seg), first = args[0];
    if (first && first.code.startsWith(BT) && first.bare.includes('${')) hitsOut.push(`${at}: a command string built from a template`);
    const exe = first ? literalOf(first) : null;
    if (exe && SHELLS.has(exe.toLowerCase().split(/[\\/]/).pop())) {
      const list = args[1] && args[1].bare.startsWith('[') ? pieces(inside(lx, seg.from + seg.bare.indexOf(args[1].bare)) || { code: '', bare: '' }) : null;
      const safe = !!list && list.every((p) => literalOf(p) !== null || numericTemplate(p));
      if (safe) { shellOk++; notes.push(`${at}: ${exe} with constant text and Number() values only`); } else hitsOut.push(`${at}: a ${exe} script that is not constant text and Number() values`);
    }
  }
  return { rel, src, lx, hits: hitsOut, notes, calls: calls.length, shellOk, imports: specifiers(lx) };
}

section('5. static scan', () => {
  const strategy = fs.readdirSync(path.join(ROOT, 'tools', 'lib', 'strategy')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `tools/lib/strategy/${f}`);
  const files = ['tools/lib/dispatch.mjs', ...strategy, 'tools/lib/runner.mjs'];
  check(`the scan covers dispatch.mjs, all ${strategy.length} strategy files and runner.mjs`, strategy.includes('tools/lib/strategy/run-prompt.mjs') && files.every((f) => fs.existsSync(path.join(ROOT, f))), files.join(', '));
  const scans = files.map(scanFile);
  for (const s of scans) check(`${s.rel}: no eval, Function, vm, template engine or run, String.raw, string timer, shell option, command string or text in a shell script (${s.calls} child_process call(s)${s.shellOk ? `, ${s.shellOk} constant shell script` : ''})`, !s.hits.length, s.hits.join('; '));
  for (const s of scans) for (const n of s.notes) console.log(`note  ${s.rel}: ${n}`);
  // the lexer is not fooled by its own words: a planted eval in a comment and a string is not code, a planted call is
  const planted = lex('// eval(x)\nconst a = "eval(y)"; const b = `${1} eval(z)`; const r = /eval\\(/; eval(w);\n');
  check('the scan\'s lexer reads code only (control: one planted call found, three planted words skipped)', planted.ok && [...planted.bare.matchAll(/(?<![.\w$])eval\s*\(/g)].length === 1);
  const rp = scans.find((s) => s.rel.endsWith('run-prompt.mjs'));
  check('run-prompt.mjs imports nothing and reads no process, clock, random or global state', !!rp && !rp.imports.length && !/(?<![.\w$])(?:import|require)\b|\bprocess\s*\.|\bDate\b|\bMath\s*\.\s*random\b|\bglobalThis\b|\bfs\b/.test(rp.lx.bare), rp ? '' : 'not found');
  const runner = scans.find((s) => s.rel.endsWith('runner.mjs'));
  check('runner.mjs hands the prompt to the CLI on stdin and the system text as one argv entry, no shell', !!runner && /\.stdin\.end\(\s*opts\.prompt\s*\)/.test(runner.lx.code) && /args\.push\(\s*'--append-system-prompt'\s*,\s*opts\.system\s*\)/.test(runner.lx.code) && !runner.hits.length);
  const dispatch = scans.find((s) => s.rel.endsWith('dispatch.mjs'));
  check('dispatch.mjs builds its prompts through run-prompt.mjs and no longer imports the guard\'s scratch name', !!dispatch && dispatch.imports.some((i) => i.spec === './strategy/run-prompt.mjs') && !/\bscratchName\b/.test(dispatch.lx.bare) && !dispatch.imports.some((i) => /guard-paths\.mjs$/.test(i.spec)));
  // strategy/apply.mjs (read, not imported): the merged and chain prompts it writes and its messages are string text
  const textOf = (lx) => { let t = ''; for (let j = 0; j < lx.code.length; j++) t += lx.bare[j] === ' ' && lx.code[j] !== ' ' ? lx.code[j] : (lx.code[j] === '\n' ? '\n' : ' '); return t; };
  const apply = scans.find((s) => s.rel.endsWith('/apply.mjs'));
  check('strategy/apply.mjs takes a run-slot count (runSlotsOf), imports no steward rule and reads no seat list or seat policy', !!apply && /\bexport\s+function\s+runSlotsOf\s*\(\s*runSlots\b/.test(apply.lx.code) && !apply.imports.some((i) => /steward-rule\.mjs$/.test(i.spec)) && !/\b(?:managedSeats|seatPolicy|stewardRuleOn|ensureSteward)\b/.test(apply.lx.bare));
  check('the prompt and message text strategy/apply.mjs writes (merged parts, chain links) names no seat, persona or steward', !!apply && textOf(apply.lx).includes('one part in one run') && !/\b(?:seats?|personas?|steward)\b/i.test(textOf(apply.lx)));
  const me = lex(fs.readFileSync(new URL(import.meta.url), 'utf8'));
  const mine = specifiers(me).map((s) => s.spec);
  check('this test imports only Node built-ins, tests/lib helpers and run-prompt.mjs (never dispatch.mjs)', mine.length > 0 && mine.every((s) => s.startsWith('node:') || s.startsWith('../lib/') || s === '../../tools/lib/strategy/run-prompt.mjs'), mine.join(', '));
});

check('no sentinel fired in the whole run', hits.length === 0, show([...new Set(hits)]));
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
