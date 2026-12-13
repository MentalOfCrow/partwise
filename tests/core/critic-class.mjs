#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/critic-class.mjs: the critic gate's sizing, its diff-only critic, the evidence gate and the critic slots.
//
// Covers tools/lib/critic-class.mjs (a part's change sized docs-only, tests-only, small or full from its changed files
// and diff size; the paths that are always full; the diff-only critic's run options, prompt block and 10-minute end;
// the evidence gate; the git facts it reads) and tools/lib/critic-slots.mjs (critic and short-lane slot numbers).
// It loads those two modules only, after it drops the Claude Code and partwise variables from its env (CLAUDE_*,
// HQ, HQ_*, MOCK_*) and points HQ_ENV at its own scratch state folder. git runs only in scratch repos made under that
// folder; the fixture tests/fixtures/critic-class-diffs.json is read, never written; nothing in the repo is written.
// Made-up values only: worker-1 and so on, task 20260101-0900-a1b2, test@example.com.
//
// Run: node tests/core/critic-class.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "critic-class: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('critic-class', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
const inside = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
if (inside(ENV, ROOT)) { console.log('FAIL  the scratch state folder is inside the repo'); process.exit(1); }
fs.mkdirSync(ENV, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CC = await mod('tools/lib/critic-class.mjs');
const CS = await mod('tools/lib/critic-slots.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const one = (file, added = 1, deleted = 1) => CC.classOf(CC.parseNumstat(`${added}\t${deleted}\t${file}`));

// ---------- scratch git repos and made-up parts ----------
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.error?.message}`);
  return String(r.stdout || '').trim();
}
const put = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const BRANCH = 'agents/worker-1/20260101-0900-a1b2-p1';
// a repo on main with one base commit, checked out on a part branch with the given commits
function repo(name, commits = []) {
  const dir = path.join(SCRATCH, 'repos', name);
  put(dir, 'docs/notes.md', 'notes\n'); put(dir, 'tools/lib/handoff.mjs', 'export const x = 1;\n'); put(dir, 'tests/README.md', 'tests\n');
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', BRANCH);
  for (const c of commits) { for (const [rel, text] of Object.entries(c)) put(dir, rel, text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `change ${Object.keys(c).join(' ')}`); }
  return dir;
}
const onMain = (dir, files) => { git(dir, 'checkout', '-q', 'main'); for (const [rel, text] of Object.entries(files)) put(dir, rel, text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'main moves'); git(dir, 'checkout', '-q', BRANCH); };
const partIn = (dir, extra = {}) => ({ n: 1, title: 'Keep the timer value after a reload', kind: 'code', round: 1, maxRounds: 2, worktree: dir, workdir: dir, base: 'main', branch: BRANCH, sessionSeat: 'worker-3', ...extra });
const cls = (dir, extra = {}, task = {}) => CC.classify({ id: '20260101-0900-a1b2', ...task }, partIn(dir, extra));
const GONE = path.join(SCRATCH, 'repos', 'no-such-folder');

// =====================================================================
await section('A. the class from a diff: the fixture and the rules', async () => {
  const fx = readJson(path.join(ROOT, 'tests', 'fixtures', 'critic-class-diffs.json'));
  const cases = Array.isArray(fx?.cases) ? fx.cases : [];
  check('the fixture file holds its cases, each with a name, a rule, numstat lines and the class wanted', cases.length >= 30 && cases.every((c) => c.name && c.rule && Array.isArray(c.numstat) && CC.CLASSES.includes(c.class)), json(cases.length));
  const CUT = new Set(['outside-repo', 'site']);   // rules this build no longer has (see the map above)
  const run = cases.filter((c) => !CUT.has(c.rule)), skipped = cases.filter((c) => CUT.has(c.rule));
  for (const c of run) {
    const got = CC.classOf(CC.parseNumstat(c.numstat.join('\n')), c.opts || {});
    check(`${c.name}: ${c.class}`, got.cls === c.class && typeof got.why === 'string' && got.why.length > 0, json(got));
  }
  check('only the cases of the cut rules are left out (a part outside the main repo, work in a project site)', skipped.length === 4 && run.length === cases.length - 4, json(skipped.map((c) => c.rule)));
  check('the bounds: 3 files or fewer, under 150 lines; the diff-only classes; a 10-minute end; the diff cap', CC.SMALL_FILES === 3 && CC.SMALL_LINES === 150 && json(CC.DIFF_ONLY) === json(['docs-only', 'tests-only', 'small']) && json(CC.CLASSES) === json(['docs-only', 'tests-only', 'small', 'full']) && CC.DIFF_ONLY_MS === 10 * 60000 && CC.DIFF_CAP === 40000);
  const groups = [
    ['the server entry or the dispatcher', /server entry or the dispatcher/, ['tools/hq.mjs', 'tools/lib/dispatch.mjs']],
    ['the guard, the hooks, secrets or security', /touches the guard, the hooks or secrets/, ['tools/lib/guard.mjs', 'tools/hooks/pretooluse-guard.mjs', 'config/guard-lists.json', 'tools/lib/guard-secrets.mjs', 'docs/security-notes.md', 'src/app/secret-store.mjs', 'tools/lib/http-guard.mjs']],
    ['landing code', /is landing code/, ['tools/lib/lander-worktree.mjs', 'tools/lib/land.mjs', 'tools/lib/landing/made-up.mjs', 'tools/lib/made-up-merge-queue.mjs']],   // the last two are made-up names for the rule's other shapes
    ['the critic gate itself', /part of the critic gate itself/, ['tools/lib/critic-class.mjs', 'tools/lib/critic-slots.mjs', 'tools/lib/critic-verdict.mjs', 'tools/lib/revise-limit.mjs', 'tools/lib/verdict-trust.mjs', 'tests/core/critic-class.mjs', 'tests/core/revise-limit.mjs']],
  ];
  for (const [label, why, files] of groups) {
    const bad = files.filter((f) => { const c = one(f); return c.cls !== 'full' || !why.test(c.why) || !c.why.startsWith(f); });
    check(`always full, alone and in one line: ${label} (${files.length} paths), the reason naming the file`, bad.length === 0, json(bad.map((f) => [f, one(f)])));
  }
  const guardTests = fs.readdirSync(path.join(ROOT, 'tests', 'guard')).filter((f) => f.endsWith('.mjs')).map((f) => `tests/guard/${f}`);
  const hooks = fs.readdirSync(path.join(ROOT, 'tools', 'hooks')).filter((f) => f.endsWith('.mjs')).map((f) => `tools/hooks/${f}`);
  const real = [...guardTests, ...hooks, 'config/guard-lists.json', 'tools/lib/guard-lists.mjs', 'tools/lib/lander-worktree.mjs'];
  check('this repo\'s own guard tests, hooks, guard lists and landing file exist and each alone is full', guardTests.length >= 3 && hooks.length >= 2 && real.every((f) => fs.existsSync(path.join(ROOT, ...f.split('/'))) && one(f).cls === 'full'), json(real.filter((f) => one(f).cls !== 'full' || !fs.existsSync(path.join(ROOT, ...f.split('/'))))));
  const looks = [['tools/lib/island.mjs', 'small'], ['docs/landscape.md', 'docs-only'], ['tools/lib/criticism.mjs', 'small'], ['docs/CRITIC.md', 'docs-only'], ['tools/lib/handoff.mjs', 'small'], ['tests/core/timer.mjs', 'tests-only']];
  check('look-alikes keep their size class: island, landscape, criticism, the critic brief in docs, a plain module and test', looks.every(([f, c]) => one(f).cls === c), json(looks.map(([f]) => [f, one(f)])));
  const rows = CC.parseNumstat('3\t1\tdocs/a.md\r\n-\t-\tassets/b.png\n2\t0\ttools/{x.mjs => y.mjs}\n\n"docs/with space.md"\t\n1\t1\tsrc/old.mjs => src/new.mjs\n4\t0\t"docs/quoted name.md"\n2\t2\tdocs\\win\\path.md\n1\t0\t./docs/dot.md\n');
  check('parseNumstat: counts, a binary row, renames naming both paths, blank lines skipped, a bad line kept as bad, quotes, backslashes and ./ dropped', rows.length === 8 && rows[0].added === 3 && rows[0].deleted === 1 && rows[1].binary && rows[1].added === 0 && json(rows[2].files) === json(['tools/x.mjs', 'tools/y.mjs']) && rows[3].bad && json(rows[4].files) === json(['src/old.mjs', 'src/new.mjs']) && json(rows[5].files) === json(['docs/quoted name.md']) && json(rows[6].files) === json(['docs/win/path.md']) && json(rows[7].files) === json(['docs/dot.md']), json(rows));
  const docsRows = CC.parseNumstat('2\t1\tdocs/a.md');
  const first = [
    [{ rigor: 'thorough', worktree: false, fullPart: true }, /thorough rigor/],
    [{ worktree: false, fullPart: true, retry: true }, /no worktree/],
    [{ fullPart: true, retry: true }, /a merge or QA part/],
    [{ retry: true, evidence: true }, /10-minute end/],
    [{ evidence: 'no test counts in its report' }, /^the evidence check: still no test counts in its report after one resume$/],
    [{ evidence: true }, /its evidence was still missing after one resume/],
  ];
  check('the full-first rules, in order: thorough rigor, no worktree, a merge or QA part, the diff-only retry, the evidence check with its words', first.every(([o, re]) => { const c = CC.classOf(docsRows, o); return c.cls === 'full' && re.test(c.why); }) && CC.classOf(docsRows, { rigor: 'quick' }).cls === 'docs-only', json(first.map(([o]) => CC.classOf(docsRows, o))));
  const small = CC.classOf(CC.parseNumstat('2\t1\ttools/lib/a.mjs')), wide = CC.classOf(CC.parseNumstat('1\t0\ta.mjs\n1\t0\tb.mjs\n1\t0\tc.mjs\n1\t0\td.mjs')), long = CC.classOf(CC.parseNumstat('100\t50\ta.mjs'));
  check('the size words: small names its size and bounds; full by size names more than 3 files or 150 lines or more', small.cls === 'small' && small.why === '1 file, 3 lines: 3 files or fewer, under 150 lines, nothing always-full' && wide.cls === 'full' && /^4 files, 4 lines: more than 3 files$/.test(wide.why) && long.cls === 'full' && /^1 file, 150 lines: 150 lines or more$/.test(long.why), json([small, wide, long]));
});

await section('B. classify at a critic start, on scratch git repos (git diff --numstat base...HEAD)', async () => {
  const docs = repo('cls-docs', [{ 'docs/notes.md': 'notes\nmore notes\n' }]);
  const small = repo('cls-small', [{ 'tools/lib/handoff.mjs': 'export const x = 2;\nexport const y = 3;\n' }]);
  const tests = repo('cls-tests', [{ 'tests/core/handoff.mjs': '// a test line\n'.repeat(400) }]);
  const guard = repo('cls-guard', [{ 'tests/guard/extra-check.mjs': '// a guard test\n' }]);
  const core = repo('cls-core', [{ 'tools/lib/dispatch.mjs': '// the dispatcher stand-in\n' }]);
  const none = repo('cls-none');
  const bin = repo('cls-bin', [{ 'assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 255, 0]) }]);
  check('a docs commit: docs-only, every file docs', cls(docs).criticClass === 'docs-only' && cls(docs).criticClassWhy === 'every file is docs (1 file, 1 line)', json(cls(docs)));
  check('a 3-line code commit: small, with its size in the reason', cls(small).criticClass === 'small' && /^1 file, 3 lines/.test(cls(small).criticClassWhy), json(cls(small)));
  check('a 400-line tests commit: tests-only', cls(tests).criticClass === 'tests-only', json(cls(tests)));
  check('a guard test: full, the reason naming the file', cls(guard).criticClass === 'full' && /^tests\/guard\/extra-check\.mjs touches the guard/.test(cls(guard).criticClassWhy), json(cls(guard)));
  check('an always-full file: full, the reason naming it', cls(core).criticClass === 'full' && /^tools\/lib\/dispatch\.mjs is the server entry or the dispatcher/.test(cls(core).criticClassWhy), json(cls(core)));
  check('no commit past the base: full', cls(none).criticClass === 'full' && /no committed change/.test(cls(none).criticClassWhy), json(cls(none)));
  check('a binary file: full', cls(bin).criticClass === 'full' && /binary file \(assets\/logo\.png\)/.test(cls(bin).criticClassWhy), json(cls(bin)));
  check('a part with no worktree: full', cls(docs, { worktree: null, workdir: null }).criticClass === 'full' && /no worktree/.test(cls(docs, { worktree: null }).criticClassWhy));
  check('a merge or QA part: full', cls(docs, { kind: 'merge' }).criticClass === 'full' && cls(docs, { kind: 'qa' }).criticClass === 'full' && /a merge or QA part/.test(cls(docs, { kind: 'qa' }).criticClassWhy) && cls(docs, { kind: 'write' }).criticClass === 'docs-only');
  check('thorough rigor: full, without reading the diff (a worktree git cannot read keeps the rigor reason)', cls(docs, {}, { rigor: 'thorough' }).criticClass === 'full' && /thorough/.test(cls(GONE, {}, { rigor: 'thorough' }).criticClassWhy));
  check('quick rigor: the diff decides (docs-only)', cls(docs, {}, { rigor: 'quick' }).criticClass === 'docs-only');
  check('no base, or a worktree git cannot read: full, each with its reason', cls(docs, { base: null }).criticClass === 'full' && /no base/.test(cls(docs, { base: null }).criticClassWhy) && cls(GONE).criticClass === 'full' && /git diff --numstat failed/.test(cls(GONE).criticClassWhy));
  check('the retry of a diff-only critic that hit its 10-minute end (this round): full; an earlier round\'s end does not count', cls(docs, { criticDiffEnd: 1 }).criticClass === 'full' && /10-minute end/.test(cls(docs, { criticDiffEnd: 1 }).criticClassWhy) && cls(docs, { round: 2, criticDiffEnd: 1 }).criticClass === 'docs-only');
  const ev = cls(docs, { evidenceFull: 1, evidenceMissing: 'no test counts in its report' });
  check('evidence still missing after the gate\'s resume (this round): full, naming the evidence check and its words; an earlier round\'s does not count', ev.criticClass === 'full' && ev.criticClassWhy === 'the evidence check: still no test counts in its report after one resume' && cls(docs, { round: 2, evidenceFull: 1, evidenceMissing: 'x' }).criticClass === 'docs-only', json(ev));
  check('numstat given: no git read (a worktree git cannot read), the text decides', CC.classify({}, partIn(GONE), { numstat: '1\t1\ttools/lib/dispatch.mjs' }).criticClass === 'full' && CC.classify({}, partIn(GONE), { numstat: '5\t0\ttests/core/handoff.mjs' }).criticClass === 'tests-only');
  const other = repo('cls-second-repo', [{ 'docs/guide.md': 'a guide\n' }]);
  check('a part in a second repo, beside the task\'s own folder, is sized by its own diff', CC.classify({ cwd: docs }, partIn(other)).criticClass === 'docs-only', json(CC.classify({ cwd: docs }, partIn(other))));
  const words = ['docs-only', 'tests-only', 'small', 'full'].map((c) => CC.classWords({ criticClass: c }));
  check('isDiffOnly and classWords: docs-only, tests-only and small are diff-only, in plain words; full or missing reads full', ['docs-only', 'tests-only', 'small'].every((c) => CC.isDiffOnly({ criticClass: c })) && !CC.isDiffOnly({ criticClass: 'full' }) && !CC.isDiffOnly({}) && !CC.isDiffOnly(null) && json(words) === json(['docs only, diff-only critic', 'tests only, diff-only critic', 'small change, diff-only critic', 'full critic']) && CC.classWords({}) === 'full critic' && CC.classWords(null) === 'full critic', json(words));
});

await section('C. the diff-only critic: its run options and its prompt block', async () => {
  const opts = CC.runOptions({ criticClass: 'small' });
  check('C1 runOptions, each diff-only class: tools Bash, the git diff, show and log prefixes, Edit, Write, NotebookEdit and the suite runners denied', ['docs-only', 'tests-only', 'small'].every((c) => json(CC.runOptions({ criticClass: c })) === json(opts)) && opts.tools === 'Bash' && json(opts.allowedTools) === json(['Bash(git diff:*)', 'Bash(git show:*)', 'Bash(git log:*)']) && opts.allowedTools !== CC.ALLOWED && ['Edit', 'Write', 'NotebookEdit', 'Bash(node:*)', 'Bash(npm:*)', 'Bash(npx:*)', 'Bash(powershell:*)', 'Bash(pwsh:*)', 'Bash(cmd:*)'].every((d) => opts.disallowedTools.split(' ').includes(d)), json(opts));
  check('runOptions, full or no class: nothing (the full critic\'s own options stand)', json(CC.runOptions({ criticClass: 'full' })) === '{}' && json(CC.runOptions({})) === '{}' && json(CC.runOptions(null)) === '{}');
  const diff = 'diff --git a/docs/notes.md b/docs/notes.md\n+more notes\n';
  for (const c of ['docs-only', 'tests-only', 'small']) {
    const part = { criticClass: c, criticClassWhy: `why for ${c}`, workdir: 'W', branch: 'B', base: 'main' };
    const block = CC.diffOnlyBlock({}, part, { diff });
    const lines = block.split('\n');
    check(`${c}: its class and reason first, the folder, branch and base, then the diff in quotes`, lines[0].includes(`sized ${c} (why for ${c})`) && lines[0].includes('W on branch B (base main)') && block.indexOf(diff.trim()) > lines[0].length && block.includes('(git diff main...HEAD):\n"""\n'), block);
    check(`${c}: only git diff, git show and git log, change nothing, rerun no suite; no landing trial claim`, block.includes('You may use only git diff, git show and git log') && block.includes('change nothing and run nothing else') && block.includes('Rerun no suite') && !/landing trial|SMOKE|SECURITY|merge queue/.test(block), block);
  }
  const big = 'x'.repeat(CC.DIFF_CAP + 500);
  const cut = CC.diffOnlyBlock({}, { criticClass: 'small', base: 'main' }, { diff: big });
  check('a diff past the cap is cut, and the block says so', cut.includes(`cut at ${CC.DIFF_CAP} characters`) && cut.includes('[... the diff is cut here') && !cut.includes('x'.repeat(CC.DIFF_CAP + 1)));
  check('capDiff: under the cap kept whole (trailing space trimmed); past it cut with the marker; null stays null', json(CC.capDiff('abc \n')) === json({ text: 'abc', cut: false }) && CC.capDiff(big).cut === true && CC.capDiff(big).text.startsWith('x'.repeat(CC.DIFF_CAP)) && CC.capDiff(null) === null && CC.capDiff(undefined) === null);
  check('a diff that could not be read: the block says to read it with git diff', CC.diffOnlyBlock({}, { criticClass: 'docs-only', base: 'abc123' }, { diff: null }).includes('read it with git diff abc123...HEAD'));
  const r = repo('cc-diff', [{ 'docs/notes.md': 'notes\nadded line\n' }]);
  const got = CC.readDiff(partIn(r));
  check('readDiff: the part\'s own diff on a scratch repo; no base or no worktree: null', typeof got === 'string' && got.includes('+added line') && got.includes('docs/notes.md') && CC.readDiff(partIn(r, { base: null })) === null && CC.readDiff({ base: 'main' }) === null, got);
});

await section('D. the 10-minute end: tick stops a diff-only critic, its retry is the full critic', async () => {
  const now = Date.parse('2026-01-01T10:00:00.000Z');
  const at = (ms) => new Date(now - ms).toISOString();
  const parts = {
    a: { n: 1, criticClass: 'docs-only', attempts: [{ kind: 'critic', started: at(3 * 3600e3), ended: at(3 * 3600e3 - 1000) }, { kind: 'critic', started: at(0) }] },
    b: { n: 1, criticClass: 'full', attempts: [{ kind: 'critic', started: at(2 * 3600e3) }] },
    c: { n: 1, criticClass: 'small', attempts: [{ kind: 'work', started: at(3600e3) }] },
  };
  const runs = [{ kind: 'critic', id: 'a', n: 1, seat: 'worker-2' }, { kind: 'critic', id: 'b', n: 1, seat: 'worker-3' }, { kind: 'work', id: 'c', n: 1, seat: 'worker-4' }];
  const loadPart = (id) => parts[id];
  const tickAt = (ms, refuse = false) => { const calls = []; const out = CC.tick({ runs, loadPart, stopRun: (...a) => { calls.push(a); return !refuse; }, now: now + ms }); return { out, calls }; };
  const early = tickAt(CC.DIFF_ONLY_MS - 1000);
  check('9 min 59 s after its start: no stop', early.out.length === 0 && early.calls.length === 0, json(early));
  const ten = tickAt(CC.DIFF_ONLY_MS);
  check('at 10 min: the diff-only critic stops (stopRun with DIFF_END); a full critic and a work run never; the open attempt counts, not the ended one', json(ten.out) === json([{ id: 'a', n: 1, seat: 'worker-2' }]) && json(ten.calls) === json([['a', 'critic', 1, CC.DIFF_END]]), json(ten));
  check('a full critic at 2 hours: never stopped', !tickAt(CC.DIFF_ONLY_MS).calls.some((c) => c[0] === 'b'));
  const refused = tickAt(CC.DIFF_ONLY_MS, true);
  check('stopRun refusing (the run is already stopping): nothing reported', refused.out.length === 0 && refused.calls.length === 1, json(refused));
  const end = CC.diffEnded({ n: 4, round: 2, criticClass: 'small' }, 'worker-2', { killed: true, paused: CC.DIFF_END });
  check('diffEnded: a killed run with DIFF_END keeps the round and names the full retry; the thread line names no worker', end?.outcome === CC.DIFF_END && json(end.patch) === json({ criticDiffEnd: 2, waiting: 'its diff-only critic reached the 10-minute end; the full critic takes it next' }) && end.thread === 'Part 4: the diff-only critic (small) hit its 10-minute end and was stopped; the full critic takes this round.' && !end.thread.includes('worker-2'), json(end));
  check('diffEnded: null for any other end (not killed, a stop with another reason such as the user\'s, no part)', CC.diffEnded({ n: 4, round: 2 }, 'w', { killed: false, paused: CC.DIFF_END }) === null && CC.diffEnded({ n: 4, round: 2 }, 'w', { killed: true, paused: 'paused by the user' }) === null && CC.diffEnded(null, 'w', { killed: true, paused: CC.DIFF_END }) === null);
  const docs = repo('cc-retry', [{ 'docs/notes.md': 'notes\nx\n' }]);
  check('its retry is the full critic: classify with criticDiffEnd at this round', cls(docs, { round: 2, criticDiffEnd: 2 }).criticClass === 'full', json(cls(docs, { round: 2, criticDiffEnd: 2 })));
});

await section('E. the evidence gate on made-up parts (evidenceGate)', async () => {
  const H = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';
  const OK = `Done.\n\ncore-suite: 12 passed, 0 failed\nhead ${H}`;
  const part = (extra = {}) => ({ n: 2, round: 1, worktree: 'W', base: 'main', branch: 'part-b', sessionSeat: 'worker-3', ...extra });
  const gate = (o = {}, p = part(), task = {}) => CC.evidenceGate(task, p, { report: OK, commits: '2', changed: ['tools/lib/timer.mjs'], ...o });
  const ok = gate();
  check('a commit, test counts and the head commit: ok, nothing to do (no thread line, the ask cleared)', ok?.ok === true && ok.resume === false && ok.full === false && json(ok.missing) === '[]' && json(ok.patch) === json({ evidenceAsk: null }) && ok.thread === '', json(ok));
  const counts = ['tests/core/a.mjs: 37 pass, 0 fail', 'passed: 12', 'core: 9 passed, 1 failed', 'all 40 tests passed'];
  const notCounts = ['40/40', 'all green', 'it passes the lint', 'no tests run'];
  check('count lines in the report: "<n> passed", "<n> pass" and "passed: <n>" count; n/m alone and words without a number do not', counts.every(CC.reportCounts) && !notCounts.some(CC.reportCounts), json([counts.map(CC.reportCounts), notCounts.map(CC.reportCounts)]));
  const heads = [['head a7cca86', 'a7cca86'], ['Head: `A7CCA86b`', 'a7cca86b'], ['head sha a7cca86', 'a7cca86'], ['at commit 0123abc', '0123abc'], [`head ${'a1'.repeat(32)}`, 'a1'.repeat(32)]];
  const notHeads = ['headless 1234567', 'the head of the queue', 'head deadbeef', 'head 12ab3', 'commits: 3'];
  check('the head in the report: "head <sha>" or "commit <sha>", 7 to 64 hex with a digit, read in lower case; look-alikes are none', heads.every(([t, s]) => CC.reportHead(t) === s) && notHeads.every((t) => CC.reportHead(t) === null), json([heads.map(([t]) => CC.reportHead(t)), notHeads.map(CC.reportHead)]));
  const noCounts = gate({ report: `Done.\nhead ${H}` });
  check('no counts: its own session resumes once (queued, pinned to the session it had, the round kept, notes and follow-up cleared, no critic)', noCounts?.ok === false && noCounts.resume === true && noCounts.full === false && json(noCounts.missing) === json(['counts']) && noCounts.patch.status === 'queued' && noCounts.patch.pinned === 'worker-3' && noCounts.patch.evidenceRound === 1 && noCounts.patch.notes === null && noCounts.patch.followup === null && noCounts.patch.waiting === 'evidence check: resuming its session once (no test counts in its report)', json(noCounts));
  check('.. its ask names the counts form and the once-a-round rule; its thread line says no critic round is used', noCounts.patch.evidenceAsk.startsWith('Evidence check (no critic has seen this part yet): it finds no test counts in your report.') && noCounts.patch.evidenceAsk.includes('`<suite>: <n> passed, <m> failed`') && noCounts.patch.evidenceAsk.includes('This is asked once a round') && noCounts.thread === 'Part 2: evidence check: no test counts in its report; its session resumes once to add it, and no critic round is used.', json(noCounts.patch.evidenceAsk));
  const noHead = gate({ report: 'core-suite: 12 passed, 0 failed' });
  check('no head commit named: resume, asking for "head <sha>"', noHead?.resume === true && json(noHead.missing) === json(['head']) && noHead.patch.evidenceAsk.includes('`head <sha>`') && /no head commit named in its report/.test(noHead.thread), json(noHead));
  const noCommit = gate({ commits: '0' });
  check('no commit past the base: resume, asking for a commit on its branch (no trailer words)', noCommit?.resume === true && json(noCommit.missing) === json(['commit']) && noCommit.patch.evidenceAsk.includes('Commit your work on part-b in your worktree.') && !/trailer/i.test(noCommit.patch.evidenceAsk) && /no commit past the base main on part-b/.test(noCommit.thread), json(noCommit));
  const nothing = gate({ commits: null, report: '' });
  check('none of it: commit, counts and head all named, in that order', json(nothing?.missing) === json(['commit', 'counts', 'head']) && nothing.thread.includes('no commit past the base main on part-b and no test counts in its report and no head commit named in its report'), json(nothing));
  const docsOnly = gate({ report: `Docs only.\nhead ${H}`, changed: ['docs/guide.md', 'README.md'] });
  const mixed = gate({ report: `Docs and code.\nhead ${H}`, changed: ['docs/guide.md', 'tools/lib/timer.mjs'] });
  const unknown = gate({ report: `Unknown.\nhead ${H}`, changed: null });
  check('a change of docs files only needs no counts (commit and head alone pass); docs with code, or changed files not known, still need them', docsOnly?.ok === true && json(mixed?.missing) === json(['counts']) && json(unknown?.missing) === json(['counts']), json([docsOnly, mixed?.missing, unknown?.missing]));
  let asked = 0;
  const landing = CC.evidenceGate({ landUnit: { kind: 'rebase' } }, part(), { report: `head ${H}`, commits: '1', changed: () => { asked++; return ['docs/a.md']; } });
  const noCommitAsk = CC.evidenceGate({}, part(), { report: OK, commits: '0', changed: () => { asked++; return ['docs/a.md']; } });
  check('the changed files are asked only with a commit and never for a landing unit; a landing unit still needs its counts and head', asked === 0 && json(landing?.missing) === json(['counts']) && json(noCommitAsk?.missing) === json(['commit']) && CC.isLanderUnit({ landUnit: { kind: 'fix' } }) && !CC.isLanderUnit({ landUnit: 'x' }) && !CC.isLanderUnit({}), json({ asked, landing: landing?.missing }));
  const again = gate({ report: `Done.\nhead ${H}` }, part({ evidenceRound: 1 }));
  check('one resume, then the full critic: still missing in the same round goes on (evidenceFull, no resume, no status change)', again?.ok === false && again.resume === false && again.full === true && json(again.patch) === json({ evidenceAsk: null, evidenceFull: 1, evidenceMissing: 'no test counts in its report' }) && again.thread === 'Part 2: evidence check: still no test counts in its report after one resume, so it goes to the full critic.', json(again));
  check('once per round: round 2 may resume again', gate({ report: `Done.\nhead ${H}` }, part({ round: 2, evidenceRound: 1 }))?.resume === true);
  const docs = repo('cc-evidence', [{ 'docs/notes.md': 'notes\ny\n' }]);
  const after = cls(docs, { ...again.patch });
  check('.. and the class at its critic start is full, naming the evidence check', after.criticClass === 'full' && after.criticClassWhy === 'the evidence check: still no test counts in its report after one resume', json(after));
  let touched = 0;
  const lazy = { report: () => { touched++; return OK; }, commits: () => { touched++; return '1'; }, changed: () => { touched++; return []; } };
  check('exempt parts (quick, help, skipCritic, as the dispatcher marks them): null, and neither the report nor git is asked', CC.evidenceGate({}, part(), { ...lazy, exempt: true }) === null && touched === 0, json({ touched }));
  check('no worktree: null, nothing asked', CC.evidenceGate({}, part({ worktree: null }), lazy) === null && CC.evidenceGate({}, null, lazy) === null && touched === 0);
  const texts = [noCounts, noHead, noCommit, nothing, again].flatMap((g) => [g.thread, g.patch.evidenceAsk || '', g.patch.waiting || '']);
  check('the ask, the thread line and the waiting line name no worker and no session, in plain words', texts.every((t) => !t.includes('worker-3') && !/\bHQ\b/.test(t)), json(texts.filter((t) => t.includes('worker-3') || /\bHQ\b/.test(t))));
  check('a part with no session holder gets no pin', !('pinned' in gate({ report: '' }, part({ sessionSeat: null })).patch));
});

await section('F. the git facts on scratch git repos (changedFiles, mergeConflicts, gateGit)', async () => {
  const two = repo('cf-two', [{ 'tools/lib/handoff.mjs': 'export const x = 9;\n', 'docs/api/timer.md': 'timer\n' }]);
  check('F1 changedFiles: the files its commits changed past its base', json(CC.changedFiles({ worktree: two, base: 'main' })) === json(['docs/api/timer.md', 'tools/lib/handoff.mjs']), json(CC.changedFiles({ worktree: two, base: 'main' })));
  check('F2 changedFiles: no base, no worktree or one git cannot read: null', CC.changedFiles({ worktree: two }) === null && CC.changedFiles({ base: 'main' }) === null && CC.changedFiles({ worktree: GONE, base: 'main' }) === null);
  check('F3 mergeConflicts: a branch main did not move under: [] (clean)', json(CC.mergeConflicts({ worktree: two })) === '[]', json(CC.mergeConflicts({ worktree: two })));
  onMain(two, { 'docs/notes.md': 'notes\nmain added a line\n' });
  check('F4 ... main moved on another file: still clean', json(CC.mergeConflicts({ worktree: two })) === '[]');
  const clash = repo('mc-clash', [{ 'tools/lib/handoff.mjs': 'export const x = 7;\n' }]);
  onMain(clash, { 'tools/lib/handoff.mjs': 'export const x = 8;\n' });
  check('F5 mergeConflicts: main changed the same line: the conflicting file', json(CC.mergeConflicts({ worktree: clash })) === json(['tools/lib/handoff.mjs']), json(CC.mergeConflicts({ worktree: clash })));
  // both sides add a line to an append-only file after one shared line: a conflict for git, clean with a union attribute
  const u = repo('mc-union');
  put(u, 'TODO.md', 'one\n'); git(u, 'add', '-A'); git(u, 'commit', '-q', '-m', 'todo on the branch base');
  git(u, 'checkout', '-q', 'main'); git(u, 'merge', '-q', '--ff-only', BRANCH); git(u, 'checkout', '-q', BRANCH);
  put(u, 'TODO.md', 'one\nfrom the branch\n'); git(u, 'commit', '-q', '-am', 'branch line');
  onMain(u, { 'TODO.md': 'one\nfrom main\n' });
  const attrs = path.join(SCRATCH, 'union-attributes');
  fs.writeFileSync(attrs, 'TODO.md merge=union\n');
  check('F6 mergeConflicts: an append-only file both sides added to: a conflict without attributes, clean with a union attributes file', json(CC.mergeConflicts({ worktree: u })) === json(['TODO.md']) && json(CC.mergeConflicts({ worktree: u }, { attrs })) === '[]', json({ plain: CC.mergeConflicts({ worktree: u }), union: CC.mergeConflicts({ worktree: u }, { attrs }) }));
  const trunk = repo('mc-trunk', [{ 'docs/notes.md': 'x\n' }]);
  git(trunk, 'branch', '-m', 'main', 'trunk');
  check('F7 mergeConflicts: no main branch, a worktree git cannot read, or none: null (not checked)', CC.mergeConflicts({ worktree: trunk }) === null && CC.mergeConflicts({ worktree: GONE }) === null && CC.mergeConflicts({}) === null);
  const p = { worktree: 'W', base: 'b1' };
  const gg = CC.gateGit({}, p);
  check('F8 gateGit: the changed-files command as one read-ahead entry; none for a landing unit, no worktree or no base', gg.length === 1 && gg[0][0] === 'W' && json(gg[0][1]) === json(['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', 'b1...HEAD']) && json(CC.gateGit({ landUnit: { kind: 'rebase' } }, p)) === '[]' && json(CC.gateGit({}, { base: 'b1' })) === '[]' && json(CC.gateGit({}, { worktree: 'W' })) === '[]', json(gg));
  const seen = [];
  const once = (answer) => (cwd, args, run) => { seen.push([cwd, args, typeof run]); return answer; };
  const files = CC.changedFiles(p, { once: once('docs/a.md\ntools\\b.mjs\n\ndocs/a.md') });
  check('F9 changedFiles asks once() with exactly gateGit\'s command and reads its answer (paths with slashes, no blanks, no repeats)', json(files) === json(['docs/a.md', 'tools/b.mjs']) && json(seen[0]) === json(['W', gg[0][1], 'function']), json({ files, seen }));
  const T = 'f'.repeat(40);
  const mc = (answer) => CC.mergeConflicts({ worktree: 'W' }, { once: once(answer) });
  const margs = seen.length;
  check('F10 mergeConflicts asks once() with its merge-tree command: the tree alone is clean ([]); the tree and files give the files; null or no tree id is not checked (null)', json(mc(T)) === '[]' && json(mc(`${T}\nsrc/a.mjs\nsrc/b.mjs`)) === json(['src/a.mjs', 'src/b.mjs']) && mc(null) === null && mc('not a tree') === null && seen.slice(margs).every(([cwd, args]) => cwd === 'W' && args.includes('merge-tree') && args.includes('refs/heads/main') && args.at(-1) === 'HEAD'), json(seen.slice(margs)));
});

await section('G. the module, and the critic slots beside it', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'critic-class.mjs'), 'utf8');
  const imports = src.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
  check('critic-class.mjs imports Node built-ins only (no suite map, no own-files list, no module of this repo), and no dynamic import', imports.length >= 1 && imports.every((l) => /from 'node:[a-z_]+';\s*$/.test(l)) && !/\bimport\(/.test(src) && !/suite-map|own-files/.test(src), json(imports));
  const names = ['isDiffOnly', 'diffOnlyBlock', 'gateGit', 'evidenceGate', 'changedFiles', 'mergeConflicts', 'classify', 'runOptions', 'diffEnded', 'classWords', 'tick'];
  check('every name the dispatcher takes from it is still a function: isDiffOnly, diffOnlyBlock, gateGit, evidenceGate, changedFiles, mergeConflicts, classify, runOptions, diffEnded, classWords, tick', names.every((n) => typeof CC[n] === 'function'), json(names.filter((n) => typeof CC[n] !== 'function')));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
  check('no em or en dash in the module, the critic slots, the fixture or this suite', [src, fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'critic-slots.mjs'), 'utf8'), fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'critic-class-diffs.json'), 'utf8'), fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')].every((x) => !dashes.test(x)));
  check('critic slots: criticCap is one per two worker slots, at least one; the short lane and its kept slots keep their values', CS.criticCap(0) === 1 && CS.criticCap(1) === 1 && CS.criticCap(4) === 2 && CS.criticCap(5) === 2 && CS.criticCap(7) === 3 && CS.criticCap('x') === 1 && CS.SHORT_LANE === 'short-run' && CS.SHORT_SLOTS === 1 && CS.SHORT_SLOTS_MAX === 3);
  const live = [{ kind: 'work' }, { kind: 'planner' }, { kind: 'critic' }, { kind: 'critic', lane: CS.SHORT_LANE }, { kind: 'work', lane: 'pause-review' }, { role: 'critic' }, null];
  const asMap = new Map(live.filter(Boolean).map((r, i) => [`k${i}`, r]));
  check('liveWork, liveCritics and liveLane: a run in a lane counts only in its lane, over an array, a Map or overview rows', CS.liveWork(live) === 2 && CS.liveCritics(live) === 2 && CS.liveLane(live, CS.SHORT_LANE) === 1 && CS.liveLane(live, 'pause-review') === 1 && CS.liveWork(asMap) === 2 && CS.liveCritics(asMap) === 2 && CS.liveWork(null) === 0 && CS.isCritic({ role: 'critic' }) && !CS.isCritic({ kind: 'work' }));
  check('shortRoom, criticRoom and workRoom', CS.shortRoom({ runs: [] }) === true && CS.shortRoom({ runs: [{ lane: CS.SHORT_LANE }] }) === false && CS.shortRoom({ slots: 3, runs: [{ lane: CS.SHORT_LANE }] }) === true && CS.shortRoom({ slots: 0, runs: [] }) === false && CS.criticRoom({ maxWorkers: 4, critics: 1 }) === '' && CS.criticRoom({ maxWorkers: 4, critics: 2 }) === 'waiting for a free critic slot' && CS.workRoom({ maxWorkers: 4 }) === 4 && CS.workRoom({ maxWorkers: 4, reviewWaits: true }) === 3 && CS.workRoom({ maxWorkers: 1, reviewWaits: true }) === 1);
  const order = CS.freedOrder(['slot-1', 'slot-2', 'slot-3', 'slot-4'], { 'slot-2': 1000, 'slot-4': '1970-01-01T00:00:02.000Z', 'slot-3': 'not a time' });
  check('freedOrder: the slots most recently freed first, then those with no record in the order given (numbers, ISO times or a Map)', json(order) === json(['slot-4', 'slot-2', 'slot-1', 'slot-3']) && json(CS.freedOrder(['a', 'b'], new Map([['b', 5]]))) === json(['b', 'a']), json(order));
  const slotsSrc = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'critic-slots.mjs'), 'utf8');
  check('critic-slots.mjs stays a leaf: no import at all', !/^\s*import\s/m.test(slotsSrc) && !/\bimport\(/.test(slotsSrc));
});

console.log(`\ncritic-class: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
