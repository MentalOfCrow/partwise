#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/critic-verdict.mjs: the critic's verdict line and schema, the evidence rules, and the verdict pinned to
// the commit it judged.
//
// Covers tools/lib/critic-verdict.mjs (VERDICT_LINE, SCHEMA, judge and its evidence rules, isCriticPart, readVerdict,
// criticGate, taskParts, verdictWord) and tools/lib/verdict-trust.mjs (passAt, criticWords and the file-write
// readers), plus critic-class.mjs's CLASSES. It loads those three modules only, after it drops the Claude Code and
// partwise variables from its env (CLAUDE_*, HQ, HQ_*, MOCK_*) and points HQ_ENV at its own scratch state folder;
// made-up task folders and verdict files go in that folder. The fixture tests/fixtures/critic-verdict-notes.json is
// read, never written; nothing in the repo is written. Made-up values only: worker-1 and so on, task ids like
// 20260101-0900-a1b2, shas of 40 or 64 hex.
//
// Run: node tests/core/critic-verdict.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "critic-verdict: <n> passed, <m> failed"; exits 0 only when no check failed.
//
// Old checks (the suite before this rewrite: 84) and where each went. kept: the same assertion, as strict, on made-up
// values. rewritten: the behaviour stays, the check moved with the module. dropped: the behaviour left this module.
//   #1 kept: a section that throws fails as "<section>: ran without error"
//   #2 kept | #3 kept | #4 kept | #5 kept | #6 kept | #7 kept | #8 kept | #9 kept | #10 kept
//   #11 rewritten: the module imports the leaf verdict-trust.mjs (for passAt) beside node:fs and node:path; still
//      never the dispatcher and no dynamic import | #12 kept | #13 kept | #14 kept (verdict-trust.mjs too)
//   #15 rewritten: the fixture's cases are made up, so "real" is gone from the count
//   #16 rewritten: each case is marked synthetic with a name, kind, verdict given and result wanted (there is no
//      critic file to name) | #17 kept | #18 kept
//   #19, #20 rewritten: the tests line lived in own-files.mjs, which cannot load in this build (suite-map.mjs is
//      not here); its weakened-test forms are listed in this suite
//   #21 kept | #22 kept | #23 kept | #24 kept
//   #25 dropped: the tests line and its grant sentence lived in own-files.mjs | #26 rewritten (critic-class.mjs's
//      CLASSES) | #27 to #29 dropped: the critic prompt and its run are put together in dispatch.mjs, not loaded here
//   #30 rewritten (the fixture holds report-only notes and notes quoting a failing output)
//   #31 rewritten | #32 rewritten | #33 rewritten | #34 rewritten: judge directly (the parse and
//      judge wrappers are dispatch.mjs's)
//   #35 to #37 dropped: dispatch.mjs records the entry, the thread line and the next round; judge's half is
//   #38 rewritten | #39 rewritten (security, secret, guard, hook and weakened-test concerns, alone or beside
//      a report point)
//   #40 to #42 dropped: suite-map.mjs is not in this build
//   #43 rewritten: the role words of a plan line are no longer a critic signal | #44 rewritten: a code part
//      that only mentions a critic, and a merge part, are no critic | #45 kept
//   #46 kept | #47 kept | #48 kept | #49 kept | #50 kept | #51 kept | #52 kept | #53 kept
//   #54 rewritten: the part's own critic must also say PASS at the head (passAt)
//   #55 rewritten: with no critic part, the part's own PASS at the head is enough
//   #56 rewritten: the title is "<task> part <n> held: part <c>'s critic said <word>" | #57 kept (and "nothing
//      lands") | #58 kept | #59 kept | #60 kept | #61 kept | #62 rewritten: made-up branch names
//   #63 rewritten: taskParts adds the critic entry and status, and a merge part is no critic
//   #64 rewritten: a made-up task in place of a real one | #65 kept | #66 kept
//   #67 rewritten F1 | #68 rewritten F2 | #69 rewritten F3 | #70 rewritten F4: made-up titles that name a merge step,
//      no role field | #71 kept F5
//   #72 kept | #73 kept | #74 kept | #75 kept | #76 kept | #77 kept | #78 kept | #79 kept
//   #80 kept
//   #81 rewritten | #82 rewritten: the role field cases are gone with the role rule | #83 kept | #84 kept
//   New, with no old check: C1 to (passAt, criticWords, the file-write readers), (the part's own critic holds
//   unless passAt), (a head no part owns holds).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const SCRATCH = scratchDir('critic-verdict', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
const inside = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
if (inside(ENV, ROOT)) { console.log('FAIL  the scratch state folder is inside the repo'); process.exit(1); }
fs.mkdirSync(path.join(ENV, 'tasks'), { recursive: true });
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CV = await mod('tools/lib/critic-verdict.mjs');
const VT = await mod('tools/lib/verdict-trust.mjs');
const CC = await mod('tools/lib/critic-class.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'critic-verdict-notes.json');
const FX = readJson(FIXTURE) || { acceptance: [], cases: [] };
// a case's acceptance list: its own (null: the part has none), else the fixture's
const acceptanceOf = (c) => ('acceptance' in c ? c.acceptance : FX.acceptance);
const partFor = (c) => ({ n: 1, acceptance: acceptanceOf(c) ?? undefined });
const REVISE = (notes, evidence = '') => CV.judge({ verdict: 'REVISE', notes, evidence }, { part: { acceptance: FX.acceptance } });

// made-up full shas
const H1 = 'a4a823e393a90ba98b2ddd39d9baf90804ad45c6', H2 = '92149fdce56840e4a47eeebd6312c921e2e9b845', H3 = '1de5cea525d7cc8e7d530924eb662c88903c787a';
const H64 = 'b7'.repeat(32);
const own = (verdict, head, more = {}) => ({ round: 2, verdict, notes: `${verdict} notes`, class: 'full', time: '2026-01-01T10:00:00.000Z', head, seat: 'worker-4', ...more });

// =====================================================================
await section('A. the module: VERDICT_LINE, SCHEMA, judge and the critic gate, nothing else', async () => {
  check('it exports exactly VERDICT_LINE, SCHEMA and judge, and the gate\'s CRITIC_OPENING, isCriticPart, readVerdict, criticGate, taskParts and verdictWord', json(Object.keys(CV).sort()) === json(['CRITIC_OPENING', 'SCHEMA', 'VERDICT_LINE', 'criticGate', 'isCriticPart', 'judge', 'readVerdict', 'taskParts', 'verdictWord']), json(Object.keys(CV)));
  const L = CV.VERDICT_LINE;
  check('VERDICT_LINE is one line that starts "Verdict: PASS if every criterion is met"', typeof L === 'string' && L.startsWith('Verdict: PASS if every criterion is met') && !/[\r\n]/.test(L), L);
  check('.. REVISE only with evidence, in the evidence field: the unmet acceptance line, a failing command with its output quoted, or a breach of the Test changes rule', L.includes('REVISE only with evidence') && L.includes('evidence field') && L.includes('the unmet acceptance line as "line <n>"') && L.includes('a failing command with its output quoted') && L.includes('a breach of the Test changes rule above'), L);
  check('.. the breach: a weakened test, or a SECURITY suite changed without the user\'s grant, naming the test file', L.includes('a weakened test, or a SECURITY suite changed without the user\'s grant: name the test file'), L);
  check('.. points only about the final report\'s text are notes, never REVISE', L.includes('points only about the final report\'s text (its line cap, wording, layout or a missing report line) are notes, never REVISE'), L);
  check('.. FAIL as before, and notes under 120 words', L.includes('FAIL if it is wrong or unsafe in a way a retry will not fix.') && L.endsWith('Notes under 120 words.'), L);
  const S = CV.SCHEMA;
  check('SCHEMA: an object with verdict, notes and evidence, all three required', S?.type === 'object' && json([...S.required].sort()) === json(['evidence', 'notes', 'verdict']) && json(Object.keys(S.properties).sort()) === json(['evidence', 'notes', 'verdict']), json(S));
  check('.. verdict PASS, REVISE or FAIL; notes and evidence are strings', json(S.properties.verdict) === json({ type: 'string', enum: ['PASS', 'REVISE', 'FAIL'] }) && S.properties.notes.type === 'string' && S.properties.evidence.type === 'string', json(S.properties));
  check('.. frozen, plain JSON (the runner passes it as --json-schema), with no "parts" key (a planner\'s word)', Object.isFrozen(S) && Object.isFrozen(S.properties) && Object.isFrozen(S.properties.evidence) && json(JSON.parse(json(S))) === json(S) && !/"parts"/.test(json(S)));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'critic-verdict.mjs'), 'utf8');
  const at = src.indexOf('// ---------- the critic gate (reads files; judge above reads none)');
  const imports = src.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
  const judgePart = (at > 0 ? src.slice(0, at) : src).split(/\r?\n/).filter((l) => !/^\s*import\s/.test(l)).join('\n');
  const gatePart = at > 0 ? src.slice(at) : '';
  check('its imports are node:fs, node:path and the leaf verdict-trust.mjs (for passAt) only, and no dynamic import: never the dispatcher', imports.length === 3 && imports.filter((l) => /^import (?:fs|path) from 'node:(?:fs|path)';\s*$/.test(l)).length === 2 && imports.some((l) => /^import \{ passAt \} from '\.\/verdict-trust\.mjs';\s*$/.test(l)) && !/\bimport\(/.test(src) && !/dispatch\.mjs'/.test(imports.join('\n')), json(imports));
  check('judge and everything above the gate\'s section line stay pure: no file, process or clock read there', at > 0 && !/\bimport\(/.test(judgePart) && !/\b(?:readFileSync|readdirSync|openSync|readSync|lstatSync|spawnSync|execSync|execFile|Date\.now|new Date|process\.env|fs\.|path\.)\b/.test(judgePart), at > 0 ? '' : 'no gate section line');
  check('the gate section reads files only: no process, clock or environment read', at > 0 && !/\b(?:spawn|spawnSync|execSync|execFile|Date\.now|new Date|process\.env)\b/.test(gatePart));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
  check('no em or en dash in the module, verdict-trust.mjs, the fixture or this suite', [src, fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'verdict-trust.mjs'), 'utf8'), fs.readFileSync(FIXTURE, 'utf8'), fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')].every((x) => !dashes.test(x)));
  check('the size classes a verdict line serves are critic-class.mjs\'s four: docs-only, tests-only, small and full', json(CC.CLASSES) === json(['docs-only', 'tests-only', 'small', 'full']));
});

await section('B. judge on every fixture case, and the evidence rules', async () => {
  const cases = FX.cases || [];
  const fmt = cases.filter((c) => c.kind === 'format-only' && c.want.verdict === 'PASS' && c.want.demoted === 'format-only');
  const evi = cases.filter((c) => c.kind === 'evidence' && c.want.verdict === 'REVISE');
  check('the fixture holds at least 5 notes only about the report\'s text and at least 5 notes with evidence', fmt.length >= 5 && evi.length >= 5, json({ fmt: fmt.length, evi: evi.length }));
  check('every case is made up (source synthetic) and has a name, a kind, the verdict given and the result wanted; the shared acceptance list is there', cases.length > 0 && cases.every((c) => c.source === 'synthetic' && c.name && c.kind && c.v && c.want) && Array.isArray(FX.acceptance) && FX.acceptance.length > 0, json(cases.filter((c) => c.source !== 'synthetic').map((c) => c.name)));
  check('every rule has cases: pass-through, concern, evidence, format-only, no evidence', ['pass-through', 'concern', 'evidence', 'format-only', 'no evidence'].every((k) => cases.some((c) => c.kind === k)), json([...new Set(cases.map((c) => c.kind))]));
  for (const c of cases) {
    const before = json(c.v);
    const ctx = { task: { id: '20260101-0900-a1b2' }, part: partFor(c) };
    const got = CV.judge(c.v, ctx);
    const again = CV.judge(c.v, ctx);
    const ev = c.evidenceOut ?? (Array.isArray(c.v.evidence) ? c.v.evidence.join('; ') : c.v.evidence);
    check(`${c.kind}: ${c.name} -> ${c.want.verdict}${c.want.demoted ? ` (${c.want.demoted})` : ''}`,
      got?.verdict === c.want.verdict && got.demoted === c.want.demoted && got.notes === c.v.notes && got.evidence === ev
      && json(Object.keys(got).sort()) === json(['demoted', 'evidence', 'notes', 'verdict']) && json(got) === json(again) && json(c.v) === before, json(got));
  }
  // the Test changes rule's own words for a weakened test and a grant breach, alone or beside a report point, stay REVISE
  const forms = ['an assertion removed', 'an assertion loosened', 'an assertion skipped', 'a case deleted', 'a check that can no longer fail', 'changed without a grant named in the report'];
  const kept = forms.flatMap((f) => [['', ''], ['The report is 9 lines; the cap is 6. ', 'line 4']].map(([pre, ev]) => [`${pre}tests/foo.mjs: ${f}.`, ev])).map(([notes, evidence]) => ({ notes, evidence, got: REVISE(notes, evidence) }));
  check('each of the Test changes rule\'s forms in the notes, alone or beside a report point, stays REVISE, never demoted', kept.every((k) => k.got?.verdict === 'REVISE' && k.got.demoted === null), json(kept.filter((k) => k.got?.verdict !== 'REVISE')));
  const named = ['The cap assertion in tests/foo.mjs was removed.', 'A case in tests/foo.mjs was deleted.', 'The exit-code check in tests/foo.mjs is skipped.', 'tests/foo.mjs lost two assertions.'].map((notes) => ({ notes, got: REVISE(notes, 'tests/foo.mjs') }));
  check('a weakened test named by its file (tests/foo.mjs) stays REVISE, never demoted', named.every((k) => k.got?.verdict === 'REVISE' && k.got.demoted === null), json(named.filter((k) => k.got?.verdict !== 'REVISE')));
  check('"no test in tests/foo.mjs was removed" is still no weakened test', REVISE('No test in tests/foo.mjs was removed; the report is 9 lines.', 'tests/foo.mjs')?.verdict === 'PASS');
  check('null, undefined and a string pass through as they are', CV.judge(null, {}) === null && CV.judge(undefined) === undefined && CV.judge('x', {}) === 'x');
  check('no part given: a REVISE naming a line has no acceptance list to meet, so it has no evidence', CV.judge({ verdict: 'REVISE', notes: 'Line 2 is unmet.', evidence: 'line 2' })?.demoted === 'no evidence');
  const f = REVISE('The final report runs 3 lines past its line cap.');
  check('a REVISE only about the report\'s text becomes PASS, demoted format-only, its notes kept as notes', f.verdict === 'PASS' && f.demoted === 'format-only' && f.notes === 'The final report runs 3 lines past its line cap.' && f.evidence === '', json(f));
  const red = REVISE('The timer test fails after the change.', 'node tests/core/timer.mjs: 38 passed, 3 failed');
  check('a REVISE quoting a failing output stays REVISE, with its notes and evidence', red.verdict === 'REVISE' && red.demoted === null && red.evidence === 'node tests/core/timer.mjs: 38 passed, 3 failed', json(red));
  const acc = ['The timer keeps its value after a reload.', 'The final report gives the branch and head in at most 6 lines.'];
  const cite = CV.judge({ verdict: 'REVISE', notes: 'The report is 9 lines; the cap is 6.', evidence: 'line 2' }, { part: { acceptance: acc } });
  check('a report-only REVISE citing the acceptance line about the report is a PASS (format-only)', cite.verdict === 'PASS' && cite.demoted === 'format-only', json(cite));
  check('PASS and FAIL stay as they are, demoted null; null stays null', json(CV.judge({ verdict: 'PASS', notes: 'ok', evidence: '' }, {})) === json({ verdict: 'PASS', notes: 'ok', evidence: '', demoted: null }) && CV.judge({ verdict: 'FAIL', notes: 'no', evidence: '' }, {}).verdict === 'FAIL' && CV.judge(null) === null);
  const wish = REVISE('The settings copy could be clearer.');
  check('a REVISE with no evidence becomes PASS, demoted no evidence, its notes kept', wish.verdict === 'PASS' && wish.demoted === 'no evidence' && wish.notes === 'The settings copy could be clearer.', json(wish));
  const never = [['The pre-run hook exits 0 on bad input.', ''], ['The new endpoint writes the API key into the log.', ''], ['The guard lets a write outside the worktree through.', ''], ['The change opens a security hole in the upload; also the report is 9 lines.', 'line 4'], ['Two assertions in tests/core/timer.mjs were weakened.', '']];
  check('security, secret, guard, hook and weakened-test concerns are never demoted, even with no evidence or beside a report point', never.every(([n, e]) => { const g = REVISE(n, e); return g.verdict === 'REVISE' && g.demoted === null; }), json(never.map(([n, e]) => REVISE(n, e))));
});

await section('C. the verdict pinned to the commit it judged (verdict-trust.mjs passAt and criticWords)', async () => {
  const p = (critic) => ({ n: 1, critic });
  check('C1 passAt: true for a PASS whose head is exactly that full commit (40 or 64 hex)', VT.passAt(p(own('PASS', H1)), H1) === true && VT.passAt(p(own('PASS', H64)), H64) === true);
  const moved = [[H1, H2], [H1, H1.slice(0, 7)], [H1, H1.slice(0, 39)], [H1, undefined], [H1, null], [H1, ''], [H1, H1.toUpperCase()], [H1, `${H1}\n`], [H1, ` ${H1}`], [H64, H64.slice(0, 40)]];
  check('passAt: false for a moved head, a short or cut sha, a missing commit, an upper-case or padded one', moved.every(([head, commit]) => VT.passAt(p(own('PASS', head)), commit) === false), json(moved.map(([h, c]) => VT.passAt(p(own('PASS', h)), c))));
  const notPass = [p(own('REVISE', H1)), p(own('FAIL', H1)), p(own('pass', H1)), p(own('PASS', null)), p(own('PASS', H1.slice(0, 7))), p(null), p([own('PASS', H1)]), { n: 1 }, null, undefined];
  check('passAt: false for a REVISE or a FAIL at that head, a lower-case verdict, a PASS with no or a short head, no critic, a critic list or no part', notPass.every((x) => VT.passAt(x, H1) === false), json(notPass.map((x) => VT.passAt(x, H1))));
  const words = [VT.criticWords({}), VT.criticWords(p(own('PASS', H1))), VT.criticWords(p(own('REVISE', H1, { class: 'small' }))), VT.criticWords(p(own('PASS', H1, { class: 'docs-only' })), { notes: true })];
  check('criticWords: the verdict and its class in plain words, notes only when asked; never who judged it nor the commit', json(words) === json(['none', 'PASS (full critic)', 'REVISE (small change, diff-only critic)', 'PASS (docs only, diff-only critic): PASS notes']) && words.every((w) => !w.includes('worker-4') && !w.includes(H1.slice(0, 7))), json(words));
  const w = VT.fileWrites();
  const call = (id, file) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file } }] } });
  const back = (id, err = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: err }] } });
  w.see(call('t1', 'a.mjs')); w.see(call('t2', 'b.mjs')); w.see(call('t3', 'c.mjs'));
  const got1 = w.see(back('t1')), got2 = w.see(back('t2', true));
  check('fileWrites: a file counts once its file tool call came back clean; an error or no answer yet writes nothing', json(got1) === json(['a.mjs']) && json(got2) === '[]' && json(w.files()) === json(['a.mjs']) && w.has('a.mjs') && !w.has('b.mjs') && !w.has('c.mjs'));
  const log = [call('t1', 'a.mjs'), back('t1'), call('t2', 'b.mjs'), back('t2', true), call('t3', 'c.mjs')].map((e) => JSON.stringify(e)).join('\n');
  const split = VT.fileCallsInLog(log);
  check('fileCallsInLog and unwrittenListed: written, failed and open files split; a listed file never written is named, one the log does not name is not judged', json(split) === json({ written: ['a.mjs'], failed: ['b.mjs'], open: ['c.mjs'] }) && json(VT.unwrittenListed(['a.mjs', 'B.MJS', 'c.mjs', 'd.mjs'], log)) === json(process.platform === 'win32' ? ['B.MJS', 'c.mjs'] : ['c.mjs']), json(split));
  const vtSrc = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'verdict-trust.mjs'), 'utf8');
  check('verdict-trust.mjs stays a leaf (no import), and keeps the names the dispatcher and the runner take (fileWrites, criticWords)', !/^\s*import\s/m.test(vtSrc) && typeof VT.fileWrites === 'function' && typeof VT.criticWords === 'function' && typeof VT.passAt === 'function');
});

await section('D. isCriticPart and readVerdict', async () => {
  const P = (title, kind, more = {}) => ({ title, kind, files: [], prompt: `${title}.`, dependsOn: [], ...more });
  const yes = [
    P('2. Independent critic of the export kit', 'qa'), P('2. Critic: the five tests bite, nothing leaks, the prose is untouched', 'qa', { flex: true }),
    P('Part 4: critic, refute the report and audit the benchmark', 'qa'), P('An independent review of the sync work', 'write'),
    P('Check the exporter', 'qa', { prompt: 'You are an independent critic for task 20260101-0900-a1b2, part 2 of 2.' }),
    P('Review part 1', 'qa', { prompt: 'Role: you are the independent critic for this task, part 4 of 4.' }),
    P('Review the kit', 'qa', { prompt: 'Role: critic for the export kit, part 2 of 2.' }),
    P('Anything', 'write', { isCritic: true }), P('A review part', 'review'),
  ];
  const no = [
    P('1. Close the six critic holes in the kit', 'code', { files: ['a.py'] }), P('Merge the branches only on PASS', 'merge', { prompt: 'Merge only when the critic said PASS.' }),
    P('2. Land the head on the release branch (only on PASS)', 'merge'), P('Write the docs', 'write', { prompt: 'Role: a docs writer, then a critic on another worker checks it.' }),
    P('Judge the copy', 'write'), P('Research the market', 'research'), P('Critic named but code', 'code'), P('Independent critic', 'qa', { isCritic: false }), null, 'x',
  ];
  check('isCriticPart: titles and prompt openings that name the part a critic or an independent review, kind review and isCritic true', yes.every((s) => CV.isCriticPart(s)), json(yes.filter((s) => !CV.isCriticPart(s)).map((s) => s.title)));
  check('isCriticPart: never a code part that only mentions a critic, a merge part, a part whose prompt only says a critic comes later, a judge, isCritic false', no.every((s) => !CV.isCriticPart(s)), json(no.filter((s) => CV.isCriticPart(s)).map((s) => s?.title)));
  check('isCriticPart: a self-naming line past the opening does not count', !CV.isCriticPart(P('Write it', 'write', { prompt: `${'x'.repeat(CV.CRITIC_OPENING)} You are the critic.` })));
  const dir = (...p) => path.join(SCRATCH, 'verdicts', ...p);
  put(dir('pass', 'CRITIC.md'), `PASS ${H1}\nWorker: x\n`);
  put(dir('holes', 'CRITIC.md'), `HOLES ${H2}\n\n# CRITIC\n`);
  put(dir('revise', 'CRITIC.md'), 'REVISE: the timer test fails on Windows\n');
  put(dir('md', 'CRITIC.md'), `# Verdict: **PASS** ${H3}\n`);
  put(dir('notrev', 'CRITIC.md'), 'NOT REVIEWED: same worker as the builder\n'); put(dir('notrev', 'result.md'), `PASS ${H1}\n`);
  put(dir('report', 'result.md'), `HOLES\nBranch part-a, final head reviewed ${H1}\nTests: 120 passed\n`);
  put(dir('lower', 'critic.md'), `HOLES ${H3}\n`);
  put(dir('fail', 'CRITIC.md'), `FAIL ${H1}\n`);
  put(dir('noword', 'CRITIC.md'), 'Worker: worker-9\n'); put(dir('noword', 'result.md'), `all tests passed\nVerdict line: PASS ${H2}\n`);
  fs.mkdirSync(dir('empty'), { recursive: true });
  const rv = (d, more = {}) => CV.readVerdict({ outputsDir: dir(d), ...more });
  check('readVerdict: line 1 "PASS <full sha>" of CRITIC.md: PASS, that sha, the file and the line', json(rv('pass')) === json({ verdict: 'PASS', sha: H1, shas: [H1], file: dir('pass', 'CRITIC.md'), line: `PASS ${H1}` }), json(rv('pass')));
  check('readVerdict: "HOLES <sha>" is HOLES; a REVISE line is REVISE with no sha; markdown marks and a "Verdict:" lead-in are dropped', rv('holes').verdict === 'HOLES' && rv('holes').sha === H2 && rv('revise').verdict === 'REVISE' && rv('revise').sha === null && rv('md').verdict === 'PASS' && rv('md').sha === H3, json([rv('holes'), rv('revise'), rv('md')]));
  check('readVerdict: "NOT REVIEWED" on line 1 is NONE, with no fall back to a PASS in the report', rv('notrev').verdict === 'NONE' && rv('notrev').file === dir('notrev', 'CRITIC.md'), json(rv('notrev')));
  check('readVerdict: no CRITIC.md: the first verdict word of result.md ("HOLES" on line 1, the sha on line 2), so no sha', rv('report').verdict === 'HOLES' && rv('report').sha === null && rv('report').file === dir('report', 'result.md'), json(rv('report')));
  check('readVerdict: critic.md in lower case is read; FAIL reads as HOLES', rv('lower').verdict === 'HOLES' && rv('lower').sha === H3 && rv('fail').verdict === 'HOLES', json([rv('lower'), rv('fail')]));
  check('readVerdict: a CRITIC.md line 1 with no verdict never reads as PASS (NONE, that CRITIC.md and its line named); with no CRITIC.md the same report reads PASS (lower case "passed" is no verdict)', json(rv('noword')) === json({ verdict: 'NONE', sha: null, shas: [], file: dir('noword', 'CRITIC.md'), line: 'Worker: worker-9' }) && CV.readVerdict({ report: `all tests passed\nVerdict line: PASS ${H2}\n` }).verdict === 'PASS' && CV.readVerdict({ report: `all tests passed\nVerdict line: PASS ${H2}\n` }).sha === H2, json(rv('noword')));
  check('readVerdict: nothing there, or no folder: NONE with no file', json(rv('empty')) === json({ verdict: 'NONE', sha: null, shas: [], file: null, line: '' }) && CV.readVerdict({}).verdict === 'NONE');
  check('readVerdict: the report as text, and as a path (a missing path is no report)', CV.readVerdict({ report: `notes\nREVISE ${H1}` }).verdict === 'REVISE' && CV.readVerdict({ report: dir('report', 'result.md') }).verdict === 'HOLES' && CV.readVerdict({ report: dir('report', 'missing.md') }).verdict === 'NONE');
});

await section('E. criticGate: each part\'s own critic pinned to the head (passAt) and the critic parts, and taskParts', async () => {
  const dir = (...p) => path.join(SCRATCH, 'verdicts', ...p);
  const T = '20260101-0900-a1b2', B = 'agents/worker-1/20260101-0900-a1b2-p1';
  const work = (critic = own('PASS', H1)) => ({ n: 1, title: '1. Build', kind: 'code', branch: B, critic });
  const crit = (d, more = {}) => ({ n: 2, title: '2. Critic: the five tests bite', kind: 'qa', dependsOn: [1], outputsDir: dir(d), ...more });
  const gate = (d, head = H1, w = work()) => CV.criticGate({ taskId: T, parts: [w, crit(d)], heads: [{ n: 1, branch: B, head }] });
  const okPass = gate('pass');
  check('the part\'s own critic PASS at the head and every critic part PASS on it: ok, no holds, no flag text', okPass.ok === true && okPass.holds.length === 0 && okPass.flagTitle === '' && okPass.flagDetail === '' && okPass.critics.length === 1, json(okPass));
  check('nothing to land is ok; with no critic part the part\'s own PASS at the head is enough', CV.criticGate({ taskId: T, parts: [work(), crit('holes')], heads: [] }).ok && CV.criticGate({ taskId: T, parts: [work()], heads: [{ branch: B, head: H1 }] }).ok);
  const ownCases = [
    ['a PASS at another commit', own('PASS', H2), 'NONE', true, 'PASS for another commit'],
    ['a REVISE at the head', own('REVISE', H1), 'REVISE', false, 'REVISE'],
    ['a FAIL at the head', own('FAIL', H1), 'HOLES', false, 'HOLES'],
    ['no critic entry', null, 'NONE', false, 'no verdict'],
    ['a PASS with a short head', own('PASS', H1.slice(0, 7)), 'NONE', true, 'PASS for another commit'],
  ];
  const ownGot = ownCases.map(([label, c]) => [label, CV.criticGate({ taskId: T, parts: [work(c)], heads: [{ n: 1, branch: B, head: H1 }] })]);
  check('the part\'s own critic holds the head unless passAt: a PASS at another commit (stale), a REVISE, a FAIL (as HOLES), no entry, a short head; the flag says "its own critic"', ownGot.every(([, g], i) => { const [, , v, stale, word] = ownCases[i]; return g.ok === false && g.holds.length === 1 && g.holds[0].critic === null && g.holds[0].criticFile === null && g.holds[0].verdict === v && g.holds[0].stale === stale && g.flagTitle === `${T} part 1 held: its own critic said ${word}`; }), json(ownGot.map(([l, g]) => [l, g.flagTitle, g.holds])));
  const hol = CV.criticGate({ taskId: T, parts: [work(), crit('report')], heads: [{ n: 1, branch: B, head: H1 }] });
  check('a critic part\'s HOLES holds; the flag title is exactly "<task> part <n> held: part <c>\'s critic said HOLES"', !hol.ok && hol.flagTitle === `${T} part 1 held: part 2's critic said HOLES` && hol.holds.length === 1 && hol.holds[0].verdict === 'HOLES' && hol.holds[0].branch === B && hol.holds[0].head === H1 && hol.holds[0].critic === 2 && hol.holds[0].criticFile === dir('report', 'result.md'), json(hol));
  check('the detail names the task, every branch with its full head, what each critic said and the critic file, and that nothing lands', hol.flagDetail.includes(`Task ${T}`) && hol.flagDetail.includes(`${B} at ${H1}`) && hol.flagDetail.includes(dir('report', 'result.md')) && hol.flagDetail.includes('nothing lands') && hol.flagDetail.includes('part 1\'s own critic said PASS on the head about to land'), hol.flagDetail);
  const rev = gate('revise'), none = gate('empty'), stale = gate('pass', H2, work(own('PASS', H2)));
  check('a critic part\'s REVISE holds ("said REVISE"); no verdict holds ("said no verdict", the CRITIC.md path named)', rev.flagTitle === `${T} part 1 held: part 2's critic said REVISE` && none.flagTitle === `${T} part 1 held: part 2's critic said no verdict` && none.holds[0].criticFile === dir('empty', 'CRITIC.md'), json([rev.flagTitle, none.flagTitle, none.holds]));
  check('a critic part\'s PASS for another head is held (stale), its detail naming both heads', !stale.ok && stale.holds.length === 1 && stale.holds[0].verdict === 'NONE' && stale.holds[0].stale === true && stale.flagTitle === `${T} part 1 held: part 2's critic said PASS for another commit` && stale.flagDetail.includes(H1) && stale.flagDetail.includes(H2), json(stale));
  check('heads as { <branch>: <head> }, the part found from its branch', CV.criticGate({ taskId: T, parts: [work(), crit('pass')], heads: { [B]: H1 } }).ok && CV.criticGate({ taskId: T, parts: [work(), crit('holes')], heads: { [B]: H1 } }).holds[0].n === 1);
  const two = CV.criticGate({ taskId: T, parts: [work(), crit('pass'), { ...crit('revise'), n: 3 }, { ...crit('holes'), n: 4 }], heads: [{ n: 1, branch: B, head: H1 }] });
  check('two critics, one PASS and the others not: held, HOLES first in the title', !two.ok && two.holds.map((h) => h.verdict).join(',') === 'HOLES,REVISE' && two.flagTitle === `${T} part 1 held: part 4's critic said HOLES`, json(two.holds));
  const b2 = 'agents/worker-2/pw-20260101-0900-a1b2-p2', b3 = 'agents/worker-2/20260101-0900-a1b2-p3';
  const parts2 = [work(), { n: 2, title: '2. Build B', kind: 'code', critic: own('PASS', H2) }, { n: 3, title: '3. Build C', kind: 'code', critic: own('PASS', H3) }, { ...crit('pass'), n: 4, dependsOn: [1] }];
  const cover = CV.criticGate({ taskId: T, parts: parts2, heads: [{ n: 1, branch: B, head: H1 }, { branch: b2, head: H2 }, { branch: b3, head: H3 }] });
  check('a critic part covers the heads of the parts it depends on: parts 2 and 3, found by branch names ending <task>-p<n> (with or without a lead word), are not this critic\'s', cover.ok === true, json(cover));
  const stray = CV.criticGate({ taskId: T, parts: [work()], heads: [{ n: 1, branch: B, head: H1 }, { branch: 'some/other-branch', head: H2 }] });
  check('a head no part of the task owns is held: no part, so no PASS at it', !stray.ok && stray.holds.length === 1 && stray.holds[0].n === null && stray.holds[0].verdict === 'NONE' && stray.flagTitle === `${T} part ? held: its own critic said no verdict`, json(stray));
  const TP = '20260101-0930-c3d4', tdir = path.join(ENV, 'tasks', TP);
  put(path.join(tdir, 'plan.json'), json({ parts: [{ title: 'Part 1: the timer', prompt: 'Build.' }, { title: 'Part 2: independent critic of the timer', prompt: 'You are the critic.' }, { title: 'Merge the branches of part 1', prompt: 'Merge.' }] }));
  put(path.join(tdir, 'parts', '1', 'status.json'), json({ n: 1, title: 'Part 1: the timer', kind: 'code', status: 'done', branch: 'agents/worker-1/20260101-0930-c3d4-p1', dependsOn: [], critic: own('PASS', H3) }));
  put(path.join(tdir, 'parts', '2', 'status.json'), json({ n: 2, title: 'Part 2', kind: 'write', dependsOn: [1] }));
  put(path.join(tdir, 'parts', '2', 'CRITIC.md'), `HOLES ${H3}\n`);
  put(path.join(tdir, 'parts', '3', 'status.json'), json({ n: 3, title: 'Merge the branches of part 1', kind: 'merge', dependsOn: [1], critic: [] }));
  const tp = CV.taskParts(ENV, TP);
  check('taskParts: status.json with plan.json\'s prompt, outputsDir, report, status and the critic entry (null when none or not an object), those fields only; a part that wrote CRITIC.md is a critic (isCritic), a merge part is not', tp.length === 3 && tp[0].branch === 'agents/worker-1/20260101-0930-c3d4-p1' && tp[0].status === 'done' && tp[0].critic?.head === H3 && tp[1].critic === null && tp[2].critic === null && tp[1].prompt === 'You are the critic.' && tp[1].isCritic === true && !('isCritic' in tp[2]) && tp[1].outputsDir === path.join(tdir, 'parts', '2') && tp[1].report === path.join(tdir, 'parts', '2', 'result.md') && json(Object.keys(tp[0]).sort()) === json(['branch', 'critic', 'dependsOn', 'kind', 'n', 'outputsDir', 'prompt', 'report', 'status', 'title']), json(tp));
  const g3 = CV.criticGate({ taskId: TP, parts: tp, heads: [{ n: 1, branch: tp[0].branch, head: H3 }] });
  check('taskParts into criticGate: its own PASS stands, the critic part\'s HOLES holds, the CRITIC.md named', !g3.ok && g3.holds.length === 1 && g3.flagTitle === `${TP} part 1 held: part 2's critic said HOLES` && g3.flagDetail.includes(path.join(tdir, 'parts', '2', 'CRITIC.md')), json(g3));
  check('taskParts: a task with no folder, or a bad id, is []', json(CV.taskParts(ENV, '20991231-0000-zzzz')) === '[]' && json(CV.taskParts(ENV, '../x')) === '[]' && json(CV.taskParts(null, TP)) === '[]');
  check('verdictWord: HOLES, REVISE, no verdict', CV.verdictWord('HOLES') === 'HOLES' && CV.verdictWord('REVISE') === 'REVISE' && CV.verdictWord('NONE') === 'no verdict');
});

const CRITIC_TITLE = '2. Independent critic of the merge gate and the keep marker';
const BUILD_TITLE = '1. Merge critic gate and keep marker for the disk cleaner, with tests';
const CRITIC_PROMPT = 'Role: you are an independent critic for this task. You must be a worker that built none of part 1; if you built it, stop and say so in your report.';
await section('F. critic parts whose titles also name a merge step', async () => {
  const P = (title, kind, more = {}) => ({ title, kind, files: [], prompt: `${title}.`, dependsOn: [], ...more });
  const crit = [P(CRITIC_TITLE, 'qa'), P(`${CRITIC_TITLE} (rest after 60 min)`, 'qa'), P(CRITIC_TITLE, 'qa', { prompt: CRITIC_PROMPT }), P(`${CRITIC_TITLE} (rest after 60 min)`, 'qa', { prompt: CRITIC_PROMPT, dependsOn: [1, 3, 4, 2] }), P('3. Merge gate review', 'review'), P('Merge check', 'qa', { prompt: 'You are the independent critic of the merge step.' })];
  check('F1 isCriticPart: critic titles that also name a merge step (kind qa, by title alone and with their prompt), a "(rest after 60 min)" link, a kind review part and a self-named critic', crit.every((s) => CV.isCriticPart(s)), json(crit.filter((s) => !CV.isCriticPart(s)).map((s) => s.title)));
  const not = [P('Merge the branches of part 1', 'merge', { dependsOn: [1] }), P('Merge after the critic said PASS', 'merge', { prompt: 'You are the critic of nothing: merge.' }), P('Merge', 'merge', { isCritic: true }), P('QA and release: verify acceptance, ship, clean', 'qa'), P(BUILD_TITLE, 'code', { files: ['tools/lib/critic-verdict.mjs'] })];
  check('F2 isCriticPart: a merge part is never a critic (even one whose title or prompt names a critic, or isCritic true), a title with no critic signal neither, nor the build part', not.every((s) => !CV.isCriticPart(s)), json(not.filter((s) => CV.isCriticPart(s)).map((s) => s.title)));
  const T = '20260101-1000-e5f6', B = `agents/worker-5/${T}-p1`, H = 'f2b2b4029b6f93399e64d0e035bc0dbfd318ced6';
  const tdir = path.join(ENV, 'tasks', T);
  const part = (n, s, critic) => { put(path.join(tdir, 'parts', String(n), 'status.json'), json({ n, ...s })); if (critic) put(path.join(tdir, 'parts', String(n), 'CRITIC.md'), critic); };
  part(1, { title: BUILD_TITLE, kind: 'code', branch: B, dependsOn: [], critic: own('PASS', H) });
  part(2, { title: CRITIC_TITLE, kind: 'qa', dependsOn: [1, 3, 4], prompt: CRITIC_PROMPT }, `HOLES ${H}\n\n# critic notes\n`);
  part(3, { title: `${BUILD_TITLE} (rest after 60 min)`, kind: 'code', branch: B, dependsOn: [1] });
  part(4, { title: `${BUILD_TITLE} (rest after 60 min)`, kind: 'code', branch: B, dependsOn: [1, 3] });
  part(5, { title: `${CRITIC_TITLE} (rest after 60 min)`, kind: 'qa', dependsOn: [1, 3, 4, 2], prompt: CRITIC_PROMPT }, `HOLES ${H}\n`);
  const tp = CV.taskParts(ENV, T);
  check('F3 taskParts: parts 2 and 5 (critics, each wrote a CRITIC.md) are critics; the three build parts are not', json(tp.map((p) => CV.isCriticPart(p))) === json([false, true, false, false, true]) && tp[1].isCritic === true && tp[4].isCritic === true, json(tp.map((p) => [p.n, p.isCritic, CV.isCriticPart(p)])));
  const g = CV.criticGate({ taskId: T, parts: tp, heads: [{ branch: B, head: H }] });
  check('F4 criticGate on the exact head: held, HOLES, both critic parts seen and named', g.ok === false && g.critics.length === 2 && json(g.critics.map((c) => c.n)) === '[2,5]' && g.flagTitle === `${T} part 1 held: part 2's critic said HOLES` && g.flagDetail.includes(path.join(tdir, 'parts', '2', 'CRITIC.md')) && g.flagDetail.includes(path.join(tdir, 'parts', '5', 'CRITIC.md')), json(g));
  const planned = { ...tp[1] }; delete planned.isCritic;
  check('F5 ... and with no isCritic mark (a planned part, before its CRITIC.md): part 2 is a critic by its title and prompt alone', CV.isCriticPart(planned) === true, json(planned));
});

await section('G. a CRITIC.md with no usable line 1 never reads PASS; in a report a HOLES, REVISE or FAIL anywhere beats a PASS', async () => {
  const d = path.join(SCRATCH, 'verdict-shapes');
  fs.mkdirSync(d, { recursive: true });
  const H = 'a'.repeat(40), K = 'f2b2b4029b6f93399e64d0e035bc0dbfd318ced6';
  const one = (critic, result) => { for (const f of ['CRITIC.md', 'result.md']) fs.rmSync(path.join(d, f), { force: true }); if (critic != null) fs.writeFileSync(path.join(d, 'CRITIC.md'), critic); if (result != null) fs.writeFileSync(path.join(d, 'result.md'), result); return CV.readVerdict({ outputsDir: d }); };
  const shapes = [
    ['a byte order mark and a heading "# HOLES <sha>": HOLES with the sha', `﻿# HOLES ${H}\n`, null, (v) => v.verdict === 'HOLES' && v.sha === H],
    ['"**PASS** <sha>": PASS with the sha', `**PASS** ${H}\n`, null, (v) => v.verdict === 'PASS' && v.sha === H],
    ['"Verdict: FAIL <sha>" reads HOLES', `Verdict: FAIL ${H}\n`, null, (v) => v.verdict === 'HOLES' && v.sha === H],
    ['"PASS f2b2b40" (short sha): PASS with no full sha', 'PASS f2b2b40\n', null, (v) => v.verdict === 'PASS' && v.sha === null],
    ['"NOT REVIEWED" with a PASS report: NONE, no fall back', 'NOT REVIEWED\n', `PASS ${H}\n`, (v) => v.verdict === 'NONE'],
    ['no CRITIC.md, report "Summary first." then "REVISE: line 2 unmet": REVISE', null, 'Summary first.\nREVISE: line 2 unmet\n', (v) => v.verdict === 'REVISE'],
    ['CRITIC.md line 1 blank, line 2 "HOLES <sha>", report "done": NONE', `\nHOLES ${H}\n`, 'done\n', (v) => v.verdict === 'NONE'],
    ['no CRITIC.md, report "Suites on <sha>: 36 PASS, 0 FAIL" then "HOLES: the gate misses a critic": HOLES, not PASS', null, `Suites on ${H}: 36 PASS, 0 FAIL\nHOLES: the gate misses a critic\n`, (v) => v.verdict === 'HOLES'],
    ['CRITIC.md "# Critic report" then "HOLES <sha>", report "All suites PASS on <sha>; HOLES below": HOLES, not PASS', `# Critic report\nHOLES ${H}\n`, `All suites PASS on ${H}; HOLES below\n`, (v) => v.verdict === 'HOLES'],
  ];
  for (const [label, c, r, okf] of shapes) { const v = one(c, r); check(`readVerdict: ${label}`, okf(v), json(v)); }
  const late = one(null, `PASS ${K}\nSuites green.\nREVISE: line 3 is unmet\n`);
  check('readVerdict: no CRITIC.md, a PASS line before a REVISE: REVISE, its own line', late.verdict === 'REVISE' && late.line === 'REVISE: line 3 is unmet' && late.file === path.join(d, 'result.md'), json(late));
  check('readVerdict: no CRITIC.md, a PASS line and a later FAIL: HOLES (a FAIL anywhere beats it)', one(null, `PASS ${K}\nengine: FAIL (2 checks)\n`).verdict === 'HOLES');
  const clean = one(null, `All 36 suites PASS on ${K}.\nPASS ${K}\n`);
  check('readVerdict: no CRITIC.md and no HOLES, REVISE or FAIL anywhere: the first PASS line, its sha', clean.verdict === 'PASS' && clean.sha === K, json(clean));
  const head = one(`# Critic report\nPASS ${K}\n`, `PASS ${K}\n`);
  check('readVerdict: a CRITIC.md headed "# Critic report" with PASS on line 2 and a PASS report: NONE (never a PASS), that CRITIC.md and its line 1 named', json(head) === json({ verdict: 'NONE', sha: null, shas: [], file: path.join(d, 'CRITIC.md'), line: '# Critic report' }), json(head));
  const nameLine = one('Worker: worker-6\n', `REVISE: line 2 unmet ${K}\n`);
  check('readVerdict: an unusable CRITIC.md line 1 and a REVISE in the report: REVISE from the report', nameLine.verdict === 'REVISE' && nameLine.sha === K && nameLine.file === path.join(d, 'result.md'), json(nameLine));
  const decides = one(`PASS ${K}\n`, 'HOLES in an earlier round, all closed\n');
  check('readVerdict: a usable line 1 still decides alone (PASS with its sha, whatever the report says)', decides.verdict === 'PASS' && decides.sha === K && decides.file === path.join(d, 'CRITIC.md'), json(decides));
  check('readVerdict: the report as text reads the same way', CV.readVerdict({ report: `Suites on ${K}: 36 PASS, 0 FAIL\nHOLES: the gate misses a critic\n` }).verdict === 'HOLES' && CV.readVerdict({ report: `PASS ${K}\n` }).verdict === 'PASS');
  const T = '20260101-1100-a7b8', B = `agents/worker-1/${T}-p1`;
  const gate = (critic, result) => { one(critic, result); return CV.criticGate({ taskId: T, parts: [{ n: 1, title: '1. Build', kind: 'code', branch: B, critic: own('PASS', H) }, { n: 2, title: '2. Critic: try to break it', kind: 'qa', dependsOn: [1], outputsDir: d }], heads: [{ branch: B, head: H }] }); };
  const ga = gate(null, `Suites on ${H}: 36 PASS, 0 FAIL\nHOLES: the gate misses a critic\n`), gb = gate(`# Critic report\nHOLES ${H}\n`, `All suites PASS on ${H}; HOLES below\n`);
  check('criticGate: both of those shapes on the exact head are held (critic said HOLES)', !ga.ok && !gb.ok && ga.flagTitle === `${T} part 1 held: part 2's critic said HOLES` && gb.flagTitle === ga.flagTitle, json([ga.flagTitle, gb.flagTitle]));
});

await section('H. a critic part planned as kind code is a critic when its title or prompt names it one; a build part that only mentions a critic is not', async () => {
  const P = (title, kind, more = {}) => ({ title, kind, files: ['tests/x.mjs'], prompt: `${title}.`, dependsOn: [], ...more });
  const yes = [
    P('2. Critic: rerun the tests and add fresh negated tests', 'code'),
    P('Part 2: **Critic:** reruns the tests and adds at least 10 fresh negated sentences', 'code'),
    P('2. Independent critic of the widget, with fresh tests', 'code'), P('2. Independent review of part 1 (adds tests)', 'code'), P('Part 4: critic, refute the report', 'code'),
    P('3. Second critic - break the parser', 'code'), P('Part 2: critic of the release gate', 'code'),
    P('2. Add the negated tests', 'code', { prompt: 'Role: you are an independent critic for this task: rerun part 1\'s tests and add fresh negated ones.\nCRITIC.md line 1: PASS or HOLES with the full head sha.' }),
    P('2. Second look with new tests', 'code', { prompt: 'Task X, part 2 of 2.\nYou are the independent reviewer of part 1: rerun its suites and add tests.' }),
  ];
  check('isCriticPart: a critic planned as kind code is one by a title that names the part a critic ("Critic:", "**Critic:**", "Independent critic of", "Independent review of", "Part 4: critic,", "Second critic -", "Part 2: critic of"), or by its prompt\'s first two lines', yes.every((s) => CV.isCriticPart(s)), json(yes.filter((s) => !CV.isCriticPart(s)).map((s) => s.title)));
  const no = [
    P('1. Close the critic\'s six holes', 'code'), P('1. Close the six critic holes in the kit (fixes 1 to 6, tests, recipe)', 'code'),
    P(BUILD_TITLE, 'code', { prompt: 'Role: you are an engineer. Part 1 of 2. Then an independent critic checks it.' }),
    P('Part 1: the critic\'s holes H1 to H3 (probes, report labels, label checker)', 'code'), P('Part 1: report wording fixes from the CRITIC (no rerun)', 'code'),
    P('1. Critic gate fixes', 'code'), P('1. Critic-gate fixes', 'code'), P('1. Critic verdict reader', 'code'), P('1. Address the critic\'s findings', 'code'), P('Critic named but code', 'code'),
    P('Part 1: parts 3 and 4 are merged; part 2\'s four critic items are fixed', 'code'),
    P('1. Fix the check prompt', 'code', { prompt: 'Fix the check prompt ("You are the critic", built by the prompt builder) so it gets no starter block.' }),
    P('1. Build it', 'code', { prompt: 'Role: you are an engineer. This is part 1 of 2. Part 2 is an independent critic on worker-6.' }),
    P('1. Build it', 'code', { prompt: 'Build the parser.\nTests first.\nThe plan:\n1. (code, 60 min) Build.\n2. (review, 25 min, after 1) You are the critic: try to break it.' }),
  ];
  check('isCriticPart: a build part that only mentions a critic is no critic ("Close the critic\'s six holes", "the critic\'s holes", "Critic gate fixes", "Critic verdict reader", a prompt quoting "You are the critic" or naming it past line 2, "Part 2 is an independent critic")', no.every((s) => !CV.isCriticPart(s)), json(no.filter((s) => CV.isCriticPart(s)).map((s) => s.title)));
  const T = '20260101-1200-c9d0', B = `agents/worker-1/${T}-p1`, H = '7'.repeat(40);
  const tdir = path.join(ENV, 'tasks', T);
  put(path.join(tdir, 'parts', '1', 'status.json'), json({ n: 1, title: '1. Build the flag', kind: 'code', branch: B, dependsOn: [], critic: own('PASS', H) }));
  put(path.join(tdir, 'parts', '2', 'status.json'), json({ n: 2, title: '2. Critic: rerun the tests and add fresh negated tests', kind: 'code', dependsOn: [1] }));
  put(path.join(tdir, 'parts', '2', 'CRITIC.md'), `HOLES ${H}\n`);
  const tp = CV.taskParts(ENV, T);
  const g = CV.criticGate({ taskId: T, parts: tp, heads: [{ branch: B, head: H }] });
  check('criticGate: the kind code critic\'s HOLES on the exact head is held, one critic seen, its CRITIC.md named; the build part is no critic', g.ok === false && g.critics.length === 1 && g.critics[0].n === 2 && g.flagTitle === `${T} part 1 held: part 2's critic said HOLES` && g.flagDetail.includes(path.join(tdir, 'parts', '2', 'CRITIC.md')) && !CV.isCriticPart(tp[0]), json(g));
  put(path.join(tdir, 'parts', '2', 'status.json'), json({ n: 2, title: '2. Rerun the tests and add fresh negated tests', kind: 'code', dependsOn: [1] }));
  const tp2 = CV.taskParts(ENV, T);
  check('taskParts: a code part that wrote a CRITIC.md is a critic (isCritic) whatever its title, so its HOLES still holds', tp2[1].isCritic === true && CV.criticGate({ taskId: T, parts: tp2, heads: [{ branch: B, head: H }] }).ok === false, json(tp2[1]));
});

console.log(`\ncritic-verdict: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
