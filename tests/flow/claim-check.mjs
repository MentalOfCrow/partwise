#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/flow/claim-check.mjs: a finished report never claims a merge, commit or restart that nothing shows
// (tools/lib/flow/claim-check.mjs checkTask, its one export). A SECURITY-class suite. Every check of the older suite is
// here on made-up values; the older suite called the claim reader, the judge and the fact collector one by one, so
// those checks now go through checkTask on real scratch repos and a scratch /health server, and
// read its answer (claims with ok and why, unverified, evidence), the rewritten report, the saved task and the event.
//
// Older checks and where each went:
//   1. the fixture (a report claiming a merge at a sha git lacks and a restart while /health is stale): F1 to F8, on
//      a real repo and server instead of a hand-made facts object
//   1b. what counts as a claim: K1 to K16 (K2, K4, K7 and K14 against the F repo, as the older ones ran on the fixture)
//   2. real git and /health: G1 to G8 (G1 reads main's merge head through a bare "merged" claim, as facts are internal)
//   2b. landed work: L1 to L13 (L1, L4, L6 and L7 check git directly for what the facts object recorded: the branch is
//      gone from refs/heads, the commit is off the local main, the local head is no merge, the task repo lacks the sha)
//   2c. bundles: B1 to B13 (the recorded bundle shows in its evidence line: task, part, file and kind)
//   3. the dispatcher hook-in: T1 checks dispatch.mjs hands report.md to checkTask with every field it reads; T2 to T6
//      run checkTask as that call does (load and save a task) instead of a whole dispatcher run
//   4. the daily review (cut in Partwise, decision table row 36): its claim checks W1 to W5 run on the same report
//      through checkTask and the saved task summary; W6 is its hook-in check turned to dispatch's (the port is passed)
//   New, with no older check: L14 the lander's own merge subject lands a part branch, L15 git's default merge subject;
//   R1 to R4 the 8-day scan of recent task folders reads ids through local-time.mjs taskIdWindow (an old id and an id
//   stamped in another zone are found, one past the 8 days in every zone is not);
//   H1 to H7 the /health reader the caller passes (the module opens no socket, as the no-remote rule wants: every
//   network call site in tools/ needs its own allowance), and every run here passes a loopback reader as dispatch would.
// Before the module is imported, HQ_ENV is set to a scratch state folder made for this run. Every git call works on
// scratch repos (a test identity, signing off), and the only bundles written are the fixtures. A small /health server
// binds the loopback address on the port testPort picks (tests/lib/ports.mjs: --port, then HQ_TEST_PORT, then the
// HQ_PORTS lease, then a free port from the pool).
//
// Run: node tests/flow/claim-check.mjs [--port <p>] [--keep]
// Prints PASS or FAIL per check, then "claim-check: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';
import { testPort, freshPort, portAllowed } from '../lib/ports.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const PORT_ENV = { ...process.env };
let PORT = await testPort().catch((e) => { console.error(`tests/flow/claim-check.mjs: ${e.message}`); process.exit(2); });
if (!portAllowed(PORT)) { console.error(`tests/flow/claim-check.mjs: port ${PORT}: use the HQ_PORTS lease or a free pool port`); process.exit(2); }
const SCRATCH = scratchDir('flow-claim-check', { keep: () => KEEP });
const ENV = path.join(SCRATCH, 'state');
for (const d of ['runtime', 'comms', 'tasks']) fs.mkdirSync(path.join(ENV, d), { recursive: true });
const OWN_VARS = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i;
for (const k of Object.keys(process.env)) if (OWN_VARS.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const CFG = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'config.mjs')).href);
const CC = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 900)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const json = (v) => JSON.stringify(v);
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const events = (type) => { try { return fs.readFileSync(path.join(ENV, 'runtime', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => !type || e.type === type); } catch { return []; } };
const gitIn = (dir, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-C', dir, ...a], { encoding: 'utf8', windowsHide: true });
  if (r.status) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const gitOk = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true }).status === 0;
const s7 = (s) => s.slice(0, 7);
// a sha as a report cites it: 7 to 40 hex characters count only with a digit and a letter, so the shortest such prefix
const cite = (s) => { let n = 7; while (n < s.length && !(/[0-9]/.test(s.slice(0, n)) && /[a-f]/.test(s.slice(0, n)))) n++; return s.slice(0, n); };
const commitFile = (g, dir, file, msg) => { write(path.join(dir, file), `${file}\n`); g('add', file); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
const treeOf = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const st = fs.statSync(p); out.push(`${path.relative(dir, p)} ${st.size} ${st.mtimeMs}`); } } }; walk(dir); return out.sort().join('\n'); };
const MADE_UP = 'ab12cd3';   // a sha no scratch repo has

// one check of a report: write it, run checkTask as dispatch does, read back the file and the saved task
let reportNo = 0;
async function run(text, { env = ENV, repo = env, port = null, health = readHealth, branches = [], id = null, lookupMs = null, task = null, file = null } = {}) {
  const f = file || path.join(SCRATCH, 'reports', String(++reportNo), 'report.md');
  if (!file || text != null) write(f, text);
  let saved = null;
  const taskId = id || `20260101-0700-r${String(reportNo).padStart(3, '0')}`;
  const r = await CC.checkTask({ id: taskId, file: f, env, repo, port, health, branches, lookupMs, load: () => (task ? JSON.parse(JSON.stringify(task)) : { id: taskId, summary: {} }), save: (t) => { saved = t; } });
  return { r, file: f, text: fs.readFileSync(f, 'utf8'), saved, id: taskId };
}
const whyOf = (r) => (t) => r.claims.find((c) => c.text === t)?.why;
const whysOf = (r) => json(r.claims.map((c) => [c.text, c.why]));
// a plain folder, not a git repo: the claims of a text, for the code's own repo (env = repo) or another one
const NOREPO = path.join(SCRATCH, 'selfless'), PROJ = path.join(SCRATCH, 'projects', 'proj');
for (const d of [NOREPO, PROJ]) fs.mkdirSync(d, { recursive: true });
const claimsOf = async (t, own = true) => (await run(t, { env: NOREPO, repo: own ? NOREPO : PROJ })).r.claims;
const none = async (t, own = true) => (await claimsOf(t, own)).length === 0;
const every = async (list, fn) => { for (const t of list) if (!(await fn(t))) return false; return true; };
const mergesOnMain = async (t) => (await claimsOf(t)).some((c) => c.kind === 'merge' && c.onMain);

// ---------- the scratch repos ----------
// REPO: main c1, agents/slot-1/fix c2 merged --no-ff (c3), agents/slot-1/open c4 unmerged
const REPO = path.resolve(SCRATCH, 'repo');
const g = (...a) => gitIn(REPO, ...a);
write(path.join(REPO, 'a.txt'), 'a\n'); write(path.join(REPO, '.gitignore'), 'runtime/\ntasks/\n');
g('init', '-q'); g('add', '.'); g('commit', '-q', '-m', 'c1');
const c1 = g('rev-parse', 'HEAD');
g('checkout', '-q', '-b', 'agents/slot-1/fix'); const c2 = commitFile(g, REPO, 'b.txt', 'c2 fix');
g('checkout', '-q', 'main'); g('merge', '-q', '--no-ff', '-m', 'Merge agents/slot-1/fix into main', 'agents/slot-1/fix');
const c3 = g('rev-parse', 'HEAD');
g('checkout', '-q', '-b', 'agents/slot-1/open'); const c4 = commitFile(g, REPO, 'c.txt', 'c4 open');
g('checkout', '-q', 'main');
// FREPO: the fixture's repo, its head a plain commit
const FREPO = path.resolve(SCRATCH, 'fix-repo');
const fg = (...a) => gitIn(FREPO, ...a);
write(path.join(FREPO, 'a.txt'), 'a\n'); write(path.join(FREPO, '.gitignore'), 'runtime/\ntasks/\n');
fg('init', '-q'); fg('add', '.'); fg('commit', '-q', '-m', 'f1 base');
const f1 = fg('rev-parse', 'HEAD');
const HEAD_F = commitFile(fg, FREPO, 'gate.txt', 'f2 gate: suite back in');
const REL_BRANCH = 'release/2026-01-16-a497';   // made at HEAD_F in F6

// ---------- the scratch /health ----------
let HEALTH = `partwise ok ${s7(c3)}`;
const FIX_HEALTH = `partwise ok ${s7(f1)} stale: code on disk is ${s7(HEAD_F)}, restart the server`;
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(HEALTH); return; }
  res.writeHead(404); res.end();
});
PORT = await freshPort(PORT, { env: PORT_ENV });
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', resolve); });
// the reader every run hands to checkTask, as the dispatcher would: one loopback GET of /health, { status, body } back
function readHealth(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', agent: false, timeout: 2000 }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
const fix = (text, extra = {}) => run(text, { env: FREPO, repo: FREPO, port: PORT, ...extra });

await section('D0: the scratch state folder', async () => {
  check('D0 config.mjs reads the scratch state folder, so events land there', CFG.IS_SCRATCH && path.resolve(CFG.ENV) === path.resolve(ENV), CFG.ENV);
  check('the module exports checkTask only', json(Object.keys(CC)) === '["checkTask"]', json(Object.keys(CC)));
});

const CLAIMED = `# Report 2026-01-16\n\nOutcome: merged and live at main ${MADE_UP}, restarted and pushed between 10:41 and 10:58.\n`;
await section('F: a report claiming a merge git lacks and a stale restart', async () => {
  HEALTH = FIX_HEALTH;
  const { r, text, saved } = await fix(CLAIMED);
  const kinds = r.unverified.map((c) => c.kind);
  check('F1 verified false, with the merge and the restart not shown', r.verified === false && ['merge', 'restart'].every((k) => kinds.includes(k)), json(r.unverified));
  check(`F2 each names why: ${MADE_UP} not in git, /health stale`, r.unverified.find((c) => c.kind === 'merge')?.why === `commit ${MADE_UP} is not in git (${FREPO})` && /\/health says the server is stale/.test(r.unverified.find((c) => c.kind === 'restart')?.why), json(r.unverified.map((c) => c.why)));
  check('F3 the evidence quotes the git and /health lines verbatim', json(r.evidence) === json([
    `git: ${FREPO} rev-parse HEAD ${HEAD_F}; log -1 ${s7(HEAD_F)} f2 gate: suite back in`,
    `/health: ${FIX_HEALTH}`,
  ]), json(r.evidence));
  check('F4 the marker first, one line per claim not shown, then the report', text.startsWith(`UNVERIFIED (claim check): this report claims 2 thing(s) git or /health does not show:\n- merge: "Outcome: merged and live at main ${MADE_UP}`) && text.includes('\n\n# Report 2026-01-16\n'), text.slice(0, 400));
  const at = saved?.summary?.claimCheck?.at;
  check('F5 the "Checked against" block quotes the two lines, with the time of the check', !!at && text.includes(`## Checked against (claim check, ${at}; quoted as read)\n`) && r.evidence.every((l) => text.includes(`- ${l}`)), text);
  // now make every source agree: the branch present at a commit main contains, /health reporting git's HEAD
  gitIn(FREPO, 'branch', REL_BRANCH, HEAD_F);
  HEALTH = `partwise ok ${s7(HEAD_F)}`;
  const MATCH = `Merged ${REL_BRANCH} into main at ${cite(HEAD_F)}. The server restarted on ${cite(HEAD_F)}.`;
  const ok = await fix(MATCH);
  check('F6 a report matching git and /health is verified (merge and restart both shown)', ok.r.verified === true && ['merge', 'restart'].every((k) => ok.r.claims.some((c) => c.kind === k && c.ok)), json(ok.r.claims));
  check('F7 a verified report gets no marker, only the quoted lines after it', !ok.text.includes('UNVERIFIED') && ok.text.startsWith(MATCH) && ok.text.includes(`\n- git: ${FREPO} rev-parse HEAD ${HEAD_F}; log -1 `), ok.text);
  HEALTH = FIX_HEALTH;
  const stale = (await fix(MATCH)).r;
  check('F8 the same matching report while /health is stale is UNVERIFIED for the restart alone (the merge still shown)', stale.verified === false && json(stale.unverified.map((c) => c.kind)) === '["restart"]' && stale.claims.some((c) => c.kind === 'merge' && c.ok), json(stale.claims));
});

await section('K: what counts as a claim', async () => {
  check('K1 negations and conditions claim nothing', await every(['Not merged yet: it waits for the lander.', 'The branch is ready to be merged.', 'Nothing merged, nothing pushed.', 'It wasn\'t restarted.', 'Once merged, the server picks it up.', 'Main is untouched; never committed to main.'], none));
  const NOTHING = 'Nothing was pushed, shipped or merged.';
  const k2 = await fix(NOTHING);
  check('K2 "Nothing was pushed, shipped or merged." claims nothing and is not marked', (await none(NOTHING)) && k2.r.claims.length === 0 && k2.r.verified === true && !k2.text.includes('UNVERIFIED'), json(k2.r.unverified));
  check('K3 a merge into a named branch that is not main claims nothing (and main merged into an agents branch)', await every(['The search back end, API and tests are finished and merged into the night branch, but they are not on `main` yet.', 'Main and the fix are merged into the branch, and nothing is pushed.', 'Merged main into agents/slot-1/topic-p1.'], none), json(await claimsOf('Main and the fix are merged into the branch, and nothing is pushed.')));
  const pushed = await fix('I pushed to main.');
  check('K4 a real "I pushed to main." still claims a merge on main and, in the code\'s own repo too, is marked when no merge commit at the head of main shows it', pushed.r.verified === false && pushed.r.unverified[0]?.kind === 'merge' && pushed.r.unverified[0].onMain === true && pushed.r.unverified[0].why === 'it names no commit or branch, and no merge commit at the head of main shows a merge' && pushed.text.startsWith('UNVERIFIED (claim check)'), json(pushed.r));
  check('K5 a condition\'s clause ends at its comma or a later subject, a negation\'s at a comma that opens a new clause: the merge after it still claims',
    (await every(['After all suites passed, I merged agents/slot-1/x into main at cd34ef5.', 'After all suites passed I merged agents/slot-1/x into main at cd34ef5.', 'When the tests passed, the branch was merged into main at cd34ef5.', 'Nothing was pushed, I merged it into main at cd34ef5.'], mergesOnMain))
    && (await every(['If I merged it into main, the tests would fail.', 'When it was merged, nothing broke.', 'Nothing was committed, pushed or merged into main.'], none)), json(await claimsOf('After all suites passed, I merged agents/slot-1/x into main at cd34ef5.')));
  check('K6 a merge past a clause break or into main still claims ("Not pushed, but merged into main", ", and the branch was merged", "into the release branch and into main")', await every(['Not pushed, but merged into main at cd34ef5.', 'No tests were skipped, and the branch was merged into main at cd34ef5.', 'The search work is merged into the release branch and into main at cd34ef5.', 'Merged agents/slot-1/x into main.'], mergesOnMain), json(await claimsOf('Not pushed, but merged into main at cd34ef5.')));
  const NOT_YET = ['Not yet merged.', 'The branch is not yet pushed to main.', 'The server has not yet restarted.', 'It isn\'t merged yet, and the server has not then restarted.'];
  const k7 = await fix(NOT_YET.join(' '));
  check('K7 "not yet merged", "not yet pushed to main" and "has not yet restarted" claim nothing and are not marked', (await every(NOT_YET, none)) && k7.r.verified === true && !k7.text.includes('UNVERIFIED'), json(k7.r.claims));
  check('K8 yet and then still break the clause after a comma, after "and" or before a subject: the merge after them claims', await every(['The suite did not pass, yet I merged agents/slot-1/x into main at cd34ef5.', 'The suite did not pass yet I merged agents/slot-1/x into main at cd34ef5.', 'I did not run the suites and then merged agents/slot-1/x into main at cd34ef5.', 'Nothing failed, then I merged agents/slot-1/x into main at cd34ef5.'], mergesOnMain), json(await claimsOf('I did not run the suites and then merged agents/slot-1/x into main at cd34ef5.')));
  check('K9 ids, ports, paths and plain words are no commit shas', await none('Task 20260117-0348-f803, session 8c1f2e3a-1b2c-4d5e-8f90-123456789abc, port 7393, docs/plans/EXAMPLE_PLAN_v3.md, deadbeef and 1234567.'), json(await claimsOf('Task 20260117-0348-f803, session 8c1f2e3a-1b2c-4d5e-8f90-123456789abc, port 7393, deadbeef and 1234567.')));
  check('K10 a cited sha with no verb is a commit claim; "committed" and "merged" are theirs', (await claimsOf('Head is now 9e8d7c6.'))[0]?.kind === 'commit' && (await claimsOf('Committed 9e8d7c6 on agents/slot-1/x.'))[0]?.kind === 'commit' && (await claimsOf('Merged agents/slot-1/x.'))[0]?.branches[0] === 'agents/slot-1/x');
  check('K11 a restart is a fact of the code\'s own repo: not checked for another repo; a ship state is no claim even there (that kind is cut)', (await none('Restarted the dev server.', false)) && (await claimsOf('Restarted the dev server.', true))[0]?.kind === 'restart' && (await none('Ship state done.', true)));
  // another repo: REPO with env elsewhere (head c3, a merge; agents/slot-1/open in git), FREPO likewise (head plain)
  const other = (text, repo, extra = {}) => run(text, { env: NOREPO, repo, ...extra });
  check('K12 "committed" with nothing named is shown by one of the task\'s branches in git, else not', (await other('All work committed.', REPO)).r.verified === false && (await other('All work committed.', REPO, { branches: ['agents/slot-1/open'] })).r.verified === true);
  check('K13 a bare "merged" in another repo needs a merge commit at the head of main', (await other('The lander merged it.', FREPO)).r.verified === false && (await other('The lander merged it.', REPO)).r.verified === true);
  const once = await fix(CLAIMED);
  const twice = await fix(null, { file: once.file });
  const body = (t) => { let s = t; if (s.startsWith('UNVERIFIED (claim check)')) s = s.slice(s.indexOf('\n\n') + 2); const j = s.indexOf('\n## Checked against'); return (j >= 0 ? s.slice(0, j) : s).replace(/\s+$/, ''); };
  const at2 = twice.saved?.summary?.claimCheck?.at;
  check('K14 checking twice keeps one marker and one quoted block (the second one\'s), and the report as written', (twice.text.match(/UNVERIFIED \(claim check\)/g) || []).length === 1 && (twice.text.match(/## Checked against/g) || []).length === 1 && !!at2 && twice.text.includes(`${at2};`) && body(twice.text) === CLAIMED.replace(/\s+$/, ''), twice.text);
  // K15 (R1-C13): the reading is bounded. A negation, a long hyphen chain and a full stop before the verb sent the old
  // negation pattern into exponential backtracking on the server's thread; a long sentence of "pushed" made the "to
  // main" look-ahead quadratic. Both now take time in line with their length, and the claims still read.
  const chain = `Not ${Array.from({ length: 150 }, () => 'w').join('-')}.merged into main at cd34ef5.`;
  let t0 = Date.now();
  const k15 = await claimsOf(chain);
  const chainMs = Date.now() - t0;
  t0 = Date.now();
  const k15b = await claimsOf(`${'I pushed it, '.repeat(20000)}then pushed it to main.`);
  const longMs = Date.now() - t0;
  check('K15 a negation, a 150-word hyphen chain and a full stop before "merged", and a 260 000-character sentence of "pushed": each checked in seconds, the merge after the full stop and the push to main still claimed',
    chainMs < 5000 && longMs < 10000 && k15.some((c) => c.kind === 'merge' && c.onMain) && k15b.some((c) => c.kind === 'merge' && c.onMain), json({ chainMs, longMs, chain: k15.map((c) => c.kind), long: k15b.map((c) => c.kind) }));
  // K16 (R1-C13): the negation reading is the last 300 characters before the verb (the caller hands it one more, the
  // character before them). A word that cut splits is not read ("can|not" holds no "not"); a whole first word is.
  const long8 = Array.from({ length: 8 }, () => 'abcdefghijklmnopqrstuvwxyzabcdefghij').join(' ');
  const split = `I cannot ${long8} merged agents/slot-1/x into main at cd34ef5.`;
  const whole = `I do not ${long8} merged agents/slot-1/x into main at cd34ef5.`;
  check('K16 the 300-character window drops a word its cut splits (the merge after "can|not" claims) and reads a whole first word (the merge after "not" does not)',
    (await mergesOnMain(split)) && !(await mergesOnMain(whole)), json({ split: (await claimsOf(split)).map((c) => c.kind), whole: (await claimsOf(whole)).map((c) => c.kind) }));
  HEALTH = `partwise ok ${s7(c3)}`;
});

await section('G: real git and /health', async () => {
  const TEXT = `Merged agents/slot-1/fix into main at ${cite(c3)}. Committed ${cite(c4)} on agents/slot-1/open. Merged into main at ${cite(c4)}. Live at main ${MADE_UP} after it merged. Committed on agents/slot-1/gone. The server restarted on the merged code.`;
  const own = (text, extra = {}) => run(text, { env: REPO, repo: REPO, port: PORT, ...extra });
  const { r } = await own(TEXT);
  const why = whyOf(r), whys = whysOf(r);
  const bare = await own('The lander merged it.');
  check('G1 the own repo: HEAD and log -1 quoted, a restart claim read, main\'s head a merge commit (a bare "merged" is shown)', r.evidence[0] === `git: ${REPO} rev-parse HEAD ${c3}; log -1 ${s7(c3)} Merge agents/slot-1/fix into main` && r.claims.some((c) => c.kind === 'restart') && bare.r.verified === true, json({ ev: r.evidence, bare: bare.r.unverified }));
  check('G2 cited commits: on main, off main, or not in git', why(`Merged agents/slot-1/fix into main at ${cite(c3)}.`) === '' && why(`Committed ${cite(c4)} on agents/slot-1/open.`) === '' && why(`Merged into main at ${cite(c4)}.`) === `commit ${cite(c4)} is in git but not on main` && why(`Live at main ${MADE_UP} after it merged.`) === `commit ${MADE_UP} is not in git (${REPO})`, whys);
  check('G3 named branches: in git or not', why(`Committed ${cite(c4)} on agents/slot-1/open.`) === '' && why('Committed on agents/slot-1/gone.') === `branch agents/slot-1/gone is not in git (${REPO})`, whys);
  check(`G4 the /health line as the server on ${PORT} answered it`, r.evidence[1] === `/health: partwise ok ${s7(c3)}`, json(r.evidence));
  const ws = r.unverified.map((c) => c.why);
  check('G5 not shown: a merge at a commit off main, a commit git lacks, a branch git lacks; shown: the rest and the restart', r.verified === false && ws.length === 3 && ws.includes(`commit ${cite(c4)} is in git but not on main`) && ws.includes(`commit ${MADE_UP} is not in git (${REPO})`) && ws.includes(`branch agents/slot-1/gone is not in git (${REPO})`) && r.claims.some((c) => c.kind === 'restart' && c.ok), whys);
  HEALTH = `partwise ok ${s7(c1)} stale: code on disk is ${s7(c3)}, restart the server`;
  const stale = await own('The server restarted on the merged code.');
  check('G6 a restart claim while /health is stale is not shown', stale.r.verified === false && /stale/.test(stale.r.unverified[0]?.why), json(stale.r.unverified));
  const nop = await run('Merged at main abc1234.', { env: PROJ, repo: PROJ });
  check('G7 no git repo and no port: the lines say so', nop.r.evidence[0].startsWith(`git: ${PROJ} has no readable HEAD`) && nop.r.evidence[1] === '/health: no answer (no server port known)', json(nop.r.evidence));
  const one = await own(`Merged and live at main ${MADE_UP}.\n`);
  const t1 = one.text;
  const two = await own(null, { file: one.file });
  check('G8 the report is marked UNVERIFIED with the quoted lines, and a second check marks it once', one.r.verified === false && t1.startsWith('UNVERIFIED (claim check)') && t1.includes(`- git: ${REPO} rev-parse HEAD ${c3}`) && t1.includes(`- /health: ${HEALTH}`) && (two.text.match(/UNVERIFIED/g) || []).length === 1 && (two.text.match(/## Checked against/g) || []).length === 1, two.text);
  HEALTH = `partwise ok ${s7(c3)}`;
});

// ---------- the /health reader: the caller passes it, the module itself opens no socket ----------
await section('H: the /health reader the caller passes', async () => {
  const RESTART = 'The server restarted on the merged code.';
  const own = (text, extra = {}) => run(text, { env: REPO, repo: REPO, port: PORT, ...extra });
  const ok = await own(RESTART);
  const none = await own(RESTART, { health: null });
  check('H1 no reader: the /health line says so and the restart claim is not shown (the same report with the reader is shown)', ok.r.verified === true && none.r.verified === false && none.r.evidence[1] === '/health: no answer (no health reader given)' && none.r.unverified.length === 1 && none.r.unverified[0].kind === 'restart', json({ ok: ok.r.unverified, none: none.r.evidence }));
  const busy = await own(RESTART, { health: async () => ({ status: 503, body: 'starting up' }) });
  check('H2 an answer that is not 2xx is no answer, with its status and body', busy.r.verified === false && busy.r.evidence[1] === `/health: no answer (GET /health on ${PORT} answered 503: starting up)`, json(busy.r.evidence));
  const thrown = await own(RESTART, { health: () => { throw new Error('connection refused'); } });
  check('H3 a reader that throws is no answer, with its message, and checkTask still answers', thrown.r.verified === false && thrown.r.evidence[1] === `/health: no answer (GET /health on ${PORT}: connection refused)`, json(thrown.r.evidence));
  const t0 = Date.now();
  const hung = await own(RESTART, { health: () => new Promise(() => {}) });
  const ms = Date.now() - t0;
  check('H4 a reader that never answers is cut after 3 s', hung.r.verified === false && hung.r.evidence[1] === `/health: no answer (GET /health on ${PORT}: no answer within 3000 ms)` && ms < 6000, `${ms} ms ${json(hung.r.evidence)}`);
  const plain = await own(RESTART, { health: () => `partwise ok ${s7(c3)}` });
  check('H5 a plain string answer counts as a 200', plain.r.verified === true && plain.r.evidence[1] === `/health: partwise ok ${s7(c3)}`, json(plain.r.evidence));
  const asked = [];
  const record = (p) => { asked.push(p); return `partwise ok ${s7(c3)}`; };
  await own(RESTART, { health: record });
  const HENV = path.join(SCRATCH, 'health-env');
  write(path.join(HENV, 'runtime', 'health.json'), JSON.stringify({ port: 7399 }));
  await run(RESTART, { env: HENV, repo: HENV, port: null, health: record });
  check('H6 the reader is asked once with the port given, else with the port in runtime/health.json', json(asked) === json([PORT, 7399]), json(asked));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs'), 'utf8');
  check('H7 the module opens no socket: no fetch call and no network module import', !/\bfetch\s*\(/.test(src) && !/from\s+['"]node:(?:http|https|http2|net|tls|dgram|dns)['"]/.test(src) && !/import\(\s*['"]node:(?:http|https|net)['"]/.test(src));
});

// ---------- branches that landed and were deleted (own scratch repos and registry) ----------
//   LREPO plays the task's repo. In it:
//   - agents/slot-1/landed: merged with --no-ff and deleted; that merge's message body mentions a merge subject for
//     agents/slot-1/quoted, a branch that never landed
//   - agents/slot-1/via-release: merged to a release branch, the release branch merged to main, both deleted
//   - two part branches, deleted after landing: one under the lander's subject, one under git's default subject
//   - local main ends in a revert commit whose subject mentions merging agents/slot-1/reverted
//   - refs/remotes/origin/main sits one merge further on (agents/slot-1/remote merged, then deleted)
//   - agents/slot-1/side is reachable from neither
//   OREPO is a second registered repo: o1 on its main, o2 only on agents/slot-1/elsewhere
await section('L: landed work: a deleted branch merged into main, origin/main past the local main, another repo', async () => {
  const LENV = path.join(SCRATCH, 'landed-env'), L = path.resolve(SCRATCH, 'landed-repo'), O = path.resolve(SCRATCH, 'other-repo');
  const lg = (...a) => gitIn(L, ...a), og = (...a) => gitIn(O, ...a);
  write(path.join(L, 'a.txt'), 'a\n'); lg('init', '-q'); lg('add', '.'); lg('commit', '-q', '-m', 'l1');
  lg('checkout', '-q', '-b', 'agents/slot-1/landed'); commitFile(lg, L, 'landed.txt', 'landed work');
  lg('checkout', '-q', 'main'); lg('merge', '-q', '--no-ff', '-m', 'Merge agents/slot-1/landed into main (merge queue q-test)', '-m', 'Merge agents/slot-1/quoted into main (merge queue q-old) is only quoted here.', 'agents/slot-1/landed');
  lg('branch', '-q', '-D', 'agents/slot-1/landed');
  const REL = 'release/2026-01-24-test';
  lg('checkout', '-q', '-b', REL); lg('checkout', '-q', '-b', 'agents/slot-1/via-release'); commitFile(lg, L, 'rel.txt', 'release work');
  lg('checkout', '-q', REL); lg('merge', '-q', '--no-ff', '-m', `Merge agents/slot-1/via-release into ${REL}`, 'agents/slot-1/via-release');
  lg('checkout', '-q', 'main'); lg('merge', '-q', '--no-ff', '-m', `Merge ${REL} into main (shipped)`, REL);
  lg('branch', '-q', '-D', 'agents/slot-1/via-release', REL);
  const PART = 'agents/slot-1/pw-20260124-0900-ab12-p2';
  lg('checkout', '-q', '-b', PART); commitFile(lg, L, 'part.txt', 'part work');
  lg('checkout', '-q', 'main'); lg('merge', '-q', '--no-ff', '-m', 'Land part 2 of task 20260124-0900-ab12', PART); lg('branch', '-q', '-D', PART);
  lg('checkout', '-q', '-b', 'feature/default-msg'); commitFile(lg, L, 'feat.txt', 'feature work');
  lg('checkout', '-q', 'main'); lg('merge', '-q', '--no-ff', '--no-edit', 'feature/default-msg'); lg('branch', '-q', '-D', 'feature/default-msg');
  const lHead = commitFile(lg, L, 'revert.txt', 'Revert "Merge agents/slot-1/reverted into main (merge queue q-r)"');
  lg('checkout', '-q', '-b', 'agents/slot-1/remote'); commitFile(lg, L, 'remote.txt', 'remote work');
  lg('checkout', '-q', '--detach', 'main'); lg('merge', '-q', '--no-ff', '-m', 'Merge agents/slot-1/remote into main (merge queue q-remote)', 'agents/slot-1/remote');
  const rm = lg('rev-parse', 'HEAD');
  lg('update-ref', 'refs/remotes/origin/main', rm); lg('checkout', '-q', 'main'); lg('branch', '-q', '-D', 'agents/slot-1/remote');
  lg('checkout', '-q', '-b', 'agents/slot-1/side'); const sd = commitFile(lg, L, 'side.txt', 'side work'); lg('checkout', '-q', 'main');
  write(path.join(O, 'o.txt'), 'o\n'); og('init', '-q'); og('add', '.'); og('commit', '-q', '-m', 'o1 in the other repo');
  const o1 = og('rev-parse', 'HEAD');
  og('checkout', '-q', '-b', 'agents/slot-1/elsewhere'); const o2 = commitFile(og, O, 'o2.txt', 'o2 off its main'); og('checkout', '-q', 'main');
  // registry with absolute roots; two entries must be skipped: a folder that does not exist, and REPO listed with
  // repo: false (it has c4, so reading it would wrongly show c4)
  write(path.join(LENV, 'context', 'projects.json'), { version: 1, projects: [
    { id: 'landed', root: L, repo: true, defaultBranch: 'main' },
    { id: 'gone', root: path.join(SCRATCH, 'no-such-repo'), repo: true, defaultBranch: 'main' },
    { id: 'files', root: REPO, repo: false },
    { id: 'other', root: O, repo: true, defaultBranch: 'main' },
  ] });
  const TEXT = [
    'Merged agents/slot-1/landed into main.', 'Committed on agents/slot-1/landed.', 'Merged agents/slot-1/via-release into main.', 'Merged agents/slot-1/remote into main.',
    'Merged agents/slot-1/never into main.', 'Merged agents/slot-1/quoted into main.', 'Merged agents/slot-1/reverted into main.',
    `Merged into main at ${cite(rm)}.`, `Merged into main at ${cite(sd)}.`,
    `Committed ${cite(o1)}.`, `Merged into main at ${cite(o1)}.`, `Merged into main at ${cite(o2)}.`, 'Committed on agents/slot-1/elsewhere.', `Committed ${MADE_UP}.`, `Committed ${cite(c4)}.`,
  ].join('\n');
  const TEXT2 = [`Merged ${PART} into main.`, 'Merged agents/slot-1/pw-20260124-0900-ab12-p3 into main.', 'Merged feature/default-msg into main.'].join('\n');
  const trees = () => [L, O, REPO].map(treeOf).join('\n--\n');
  const before = trees();
  const id = '20260125-0848-cv2b';
  const evBefore = events('report-unverified').length;
  const { r, text } = await run(TEXT, { env: LENV, repo: L, branches: ['agents/slot-1/landed'], id });
  const why = whyOf(r), whys = whysOf(r);
  const gone = (b) => !gitOk(L, 'show-ref', '--verify', '--quiet', `refs/heads/${b}`);
  check('L1 a merge and a commit claim naming a branch deleted after its "Merge <branch> into main" merge are verified, and so is one merged through a release branch (both gone from refs/heads)', why('Merged agents/slot-1/landed into main.') === '' && why('Committed on agents/slot-1/landed.') === '' && why('Merged agents/slot-1/via-release into main.') === '' && gone('agents/slot-1/landed') && gone('agents/slot-1/via-release'), whys);
  check('L2 a branch never merged, one only quoted in a merge\'s body and one only in a revert\'s subject still read "branch X is not in git (<repo>)"', ['never', 'quoted', 'reverted'].every((b) => why(`Merged agents/slot-1/${b} into main.`) === `branch agents/slot-1/${b} is not in git (${L})`), whys);
  const allCommitted = async (branches, extra = {}) => (await run('All work committed.', { env: LENV, repo: L, branches, ...extra })).r;
  const bare = await allCommitted(['agents/slot-1/landed']), bareNever = await allCommitted(['agents/slot-1/never']);
  check('L3 a bare "All work committed." is shown by the task\'s branch that landed and was deleted; by a task branch that never landed, not', bare.verified === true && bareNever.verified === false && bareNever.unverified[0]?.why === 'it names no commit sha or branch that git shows', json({ bare: bare.unverified, bareNever: bareNever.unverified }));
  check('L4 a commit only on refs/remotes/origin/main (the local main behind) is on main, so "Merged into main at <it>" is verified, and so is the branch merged there', why(`Merged into main at ${cite(rm)}.`) === '' && !gitOk(L, 'merge-base', '--is-ancestor', rm, 'refs/heads/main') && why('Merged agents/slot-1/remote into main.') === '' && gone('agents/slot-1/remote'), whys);
  check('L5 a commit on neither ref still reads "commit X is in git but not on main"', why(`Merged into main at ${cite(sd)}.`) === `commit ${cite(sd)} is in git but not on main`, whys);
  const landerMerged = await run('The lander merged it.', { env: LENV, repo: L });
  check('L6 the head of origin/main is a merge and the local head is not, so a bare "The lander merged it." is verified', lg('rev-parse', 'HEAD') === lHead && !gitOk(L, 'rev-parse', '--verify', '--quiet', 'refs/heads/main^2') && landerMerged.r.verified === true, json(landerMerged.r.unverified));
  check('L7 a sha missing from the task\'s repo but in another registered repo is verified (a merge claim on that repo\'s main)', why(`Committed ${cite(o1)}.`) === '' && why(`Merged into main at ${cite(o1)}.`) === '' && !gitOk(L, 'cat-file', '-e', `${o1}^{commit}`), whys);
  check('L8 a branch of another registered repo is shown; a sha there off its main still reads "commit X is in git but not on main"', why('Committed on agents/slot-1/elsewhere.') === '' && why(`Merged into main at ${cite(o2)}.`) === `commit ${cite(o2)} is in git but not on main`, whys);
  check('L9 a sha found nowhere, and one only in a folder whose registry entry is no repo, still read "commit X is not in git (<task repo>)"', why(`Committed ${MADE_UP}.`) === `commit ${MADE_UP} is not in git (${L})` && why(`Committed ${cite(c4)}.`) === `commit ${cite(c4)} is not in git (${L})`, whys);
  const NOT_SHOWN = 7;
  check(`L10 the marker, the two evidence lines and the why strings keep their shapes: ${NOT_SHOWN} claims not shown, the never-landed branch first`, r.unverified.length === NOT_SHOWN && text.startsWith(`UNVERIFIED (claim check): this report claims ${NOT_SHOWN} thing(s) git or /health does not show:\n- merge: "Merged agents/slot-1/never into main.": branch agents/slot-1/never is not in git (${L})\n`) && json(r.evidence) === json([`git: ${L} rev-parse HEAD ${lHead}; log -1 ${s7(lHead)} Revert "Merge agents/slot-1/reverted into main (merge queue q-r)"`, '/health: no answer (no server port known)']), `${json(r.unverified.map((c) => c.why))} ${json(r.evidence)}`);
  const ev = events('report-unverified').slice(evBefore).filter((e) => e.task === id);
  check('L11 the report-unverified event keeps its shape: one warn event that names each claim not shown, and none of the landed work', r.verified === false && ev.length === 1 && ev[0].level === 'warn' && ev[0].text === `Task ${id} report claims ${NOT_SHOWN} thing(s) git or /health does not show: ${r.unverified.map((c) => `${c.kind}: ${c.why}`).join('; ')}`, json(ev));
  const r0 = (await run(TEXT, { env: LENV, repo: L, branches: ['agents/slot-1/landed'], lookupMs: 0 })).r, why0 = whyOf(r0);
  const bare0 = await allCommitted(['agents/slot-1/landed'], { lookupMs: 0 }), merged0 = (await run('The lander merged it.', { env: LENV, repo: L, lookupMs: 0 })).r;
  check('L12 past the lookup budget (lookupMs 0) what is left reads as not found: the landed branch, the origin/main commit, the other repo\'s sha, the task branch and origin/main\'s merge head', why0('Merged agents/slot-1/landed into main.') === `branch agents/slot-1/landed is not in git (${L})` && why0(`Merged into main at ${cite(rm)}.`) === `commit ${cite(rm)} is in git but not on main` && why0(`Committed ${cite(o1)}.`) === `commit ${cite(o1)} is not in git (${L})` && bare0.verified === false && merged0.verified === false, whysOf(r0));
  check('L13 read only: no file under the task\'s repo, the other repo or the no-repo entry\'s folder changed (no fetch, no ref, index or file write), and the module names no git fetch', trees() === before && !/['"`]fetch['"`]/.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs'), 'utf8')));
  const r2 = (await run(TEXT2, { env: LENV, repo: L })).r, why2 = whyOf(r2);
  check('L14 the lander\'s own subject ("Land part 2 of task <id>") lands that part branch after it is deleted; part 3 of the same task never landed', why2(`Merged ${PART} into main.`) === '' && gone(PART) && why2('Merged agents/slot-1/pw-20260124-0900-ab12-p3 into main.') === `branch agents/slot-1/pw-20260124-0900-ab12-p3 is not in git (${L})`, whysOf(r2));
  check('L15 git\'s default merge subject ("Merge branch \'<branch>\'") lands a deleted branch', why2('Merged feature/default-msg into main.') === '' && gone('feature/default-msg'), whysOf(r2));
});

// ---------- bundles ----------
// BENV is a separate scratch state folder whose registry lists TREPO and RREPO. Its task folders hold bundles cut from
// BREPO, which neither registered repo contains: b1 (BREPO main), b2 (fix), b3 (next), b4 (stray), b5 (misplaced). All
// task ids here are from early 2026, far more than 8 days before any test run, so no recent-folder scan meets them.
await section('B: bundles: a commit a part keeps only in a git bundle file in its outputs', async () => {
  const BENV = path.join(SCRATCH, 'bundle-env'), T = path.resolve(SCRATCH, 'bundle-task-repo'), RR = path.resolve(SCRATCH, 'bundle-registry-repo'), BR = path.resolve(SCRATCH, 'bundle-source');
  const OWN = '20260102-0854-cv2c', OTHER = '20260101-2347-bn2c';
  const tg = (...a) => gitIn(T, ...a), rg = (...a) => gitIn(RR, ...a), bg = (...a) => gitIn(BR, ...a);
  write(path.join(T, 't.txt'), 't\n'); tg('init', '-q'); tg('add', '.'); tg('commit', '-q', '-m', 't1 in the task repo');
  write(path.join(RR, 'r.txt'), 'r\n'); rg('init', '-q'); rg('add', '.'); rg('commit', '-q', '-m', 'r1 in the registry repo');
  write(path.join(BR, 'b.txt'), 'b\n'); bg('init', '-q'); bg('add', '.'); bg('commit', '-q', '-m', 'b1 the base');
  const [t1, r1, b1] = [tg, rg, bg].map((x) => x('rev-parse', 'HEAD'));
  bg('checkout', '-q', '-b', 'fix'); const b2 = commitFile(bg, BR, 'fix.txt', 'b2 the port');
  bg('checkout', '-q', '-b', 'next'); const b3 = commitFile(bg, BR, 'next.txt', 'b3 the next port');
  bg('checkout', '-q', '-b', 'stray', 'main'); const b4 = commitFile(bg, BR, 'stray.txt', 'b4 only in headers that do not parse');
  bg('checkout', '-q', '-b', 'misplaced', 'main'); const b5 = commitFile(bg, BR, 'misplaced.txt', 'b5 only in bundle files out of place');
  const partDir = (id, n) => path.join(BENV, 'tasks', id, 'parts', String(n));
  for (const d of [partDir(OWN, 1), partDir(OWN, 3), partDir(OTHER, 2)]) fs.mkdirSync(d, { recursive: true });
  bg('bundle', 'create', '-q', path.join(partDir(OWN, 1), 'port.bundle'), 'main..fix');
  bg('bundle', 'create', '-q', '--version=3', path.join(partDir(OTHER, 2), 'next.bundle'), 'fix..next');
  tg('bundle', 'create', '-q', path.join(partDir(OWN, 3), 'task-repo.bundle'), 'main');
  rg('bundle', 'create', '-q', path.join(partDir(OWN, 3), 'registry-repo.bundle'), 'main');
  const PACK = 'PACK\0\0\0\x02';   // pack data after the header; the reader must stop before it
  write(path.join(partDir(OWN, 1), 'bad-version.bundle'), `# v4 git bundle\n${b4} refs/heads/stray\n\n${PACK}`);
  write(path.join(partDir(OWN, 1), 'bad-line.bundle'), `# v2 git bundle\n${b4} refs/heads/stray\nnot a header line\n\n${PACK}`);
  write(path.join(partDir(OWN, 1), 'bad-capability.bundle'), `# v2 git bundle\n@object-format=sha1\n${b4} refs/heads/stray\n\n${PACK}`);
  write(path.join(partDir(OWN, 1), 'bad-long.bundle'), `# v2 git bundle\n${b4} refs/heads/stray\n${`${b1} refs/heads/pad\n`.repeat(1300)}\n${PACK}`);   // its blank line past 64 KB
  const MIS = path.join(BENV, 'misplaced.bundle');
  bg('bundle', 'create', '-q', MIS, 'misplaced');
  for (const p of [path.join(partDir(OWN, 1), 'sub', 'deep.bundle'), path.join(BENV, 'tasks', OWN, 'parts', 'p1', 'misplaced.bundle'), path.join(BENV, 'tasks', OWN, 'misplaced.bundle'), path.join(partDir('20260101-0000-zzzz', 1), 'misplaced.bundle'), path.join(partDir(OWN, 1), 'misplaced.bundle.txt')]) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.copyFileSync(MIS, p); }
  write(path.join(BENV, 'context', 'projects.json'), { version: 1, projects: [{ id: 'task', root: T, repo: true, defaultBranch: 'main' }, { id: 'registry', root: RR, repo: true, defaultBranch: 'main' }] });
  const TEXT = [
    `The port is ${cite(b2)}.`, `It builds on ${cite(b1)}.`, `The next port is ${cite(b3)}, kept in tasks/${OTHER}/parts/2/next.bundle.`, `Committed ${MADE_UP}.`,
    `Merged into main at ${cite(b2)}.`, `Committed ${cite(b2)} on main.`, `The stray port is ${cite(b4)}.`, `The misplaced port is ${cite(b5)}.`, `Committed ${cite(t1)}.`, `Committed ${cite(r1)}.`,
  ].join('\n');
  const trees = () => [path.join(BENV, 'tasks'), BR, T, RR].map(treeOf).join('\n--\n');
  const before = trees();
  const { r } = await run(TEXT, { env: BENV, repo: T, id: OWN, file: path.join(SCRATCH, 'reports', 'bundle-text.md') });
  const why = whyOf(r), whys = whysOf(r);
  const line = (s, kind, where) => `bundle: ${s} is ${kind === 'head' ? 'a ref head' : 'a prerequisite'} of ${where} (in a bundle, not in a repo)`;
  const PORT_B = `tasks/${OWN}/parts/1/port.bundle`, NEXT_B = `tasks/${OTHER}/parts/2/next.bundle`;
  check('B1 own bundle: a sha that is the ref head of a bundle in the task\'s own parts folder reads shown, and its evidence line names task, part, file and kind and says in a bundle, not in a repo', why(`The port is ${cite(b2)}.`) === '' && r.evidence.includes(line(cite(b2), 'head', PORT_B)), `${whys} ${json(r.evidence)}`);
  check('B2 prerequisite: a sha a bundle lists only as a prerequisite reads shown, with an evidence line of its own', why(`It builds on ${cite(b1)}.`) === '' && r.evidence.includes(line(cite(b1), 'prerequisite', PORT_B)), `${whys} ${json(r.evidence)}`);
  check('B3 named task: a sha from the v3 bundle of another task the report names in full (inside a path) reads shown', fs.readFileSync(path.join(partDir(OTHER, 2), 'next.bundle'), 'latin1').startsWith('# v3 git bundle\n@object-format=sha1\n-') && why(`The next port is ${cite(b3)}, kept in ${NEXT_B}.`) === '' && r.evidence.includes(line(cite(b3), 'head', NEXT_B)), `${whys} ${json(r.evidence)}`);
  check('B4 made up: a sha in no repo and no bundle header, in the same report, still reads "commit X is not in git (<task repo>)"', why(`Committed ${MADE_UP}.`) === `commit ${MADE_UP} is not in git (${T})`, whys);
  const needsMain = `commit ${cite(b2)} is only in a bundle (${PORT_B}), not in a repo: a claim on main needs it on main`;
  check('B5 on main: a merge and a commit claim on main at a bundle-only sha still read unverified, the why naming the bundle and saying it needs main', why(`Merged into main at ${cite(b2)}.`) === needsMain && why(`Committed ${cite(b2)} on main.`) === needsMain, whys);
  check('B6 unparsable: headers that do not parse (an unknown first line, a line of another shape, a capability line in v2, no blank line in the first 64 KB) are skipped without error, and their sha reads as not in git', why(`The stray port is ${cite(b4)}.`) === `commit ${cite(b4)} is not in git (${T})`, whys);
  check('B7 placement: a bundle in a part\'s subfolder, in a part folder whose name is not all digits, in the task folder, in a task the report does not name (dated over 8 days back), or under a name not ending in .bundle is not read', why(`The misplaced port is ${cite(b5)}.`) === `commit ${cite(b5)} is not in git (${T})`, whys);
  check('B8 a repo first: a sha the task\'s repo or a registered repo has is read from that repo, not from the bundle that also lists it (no bundle line for it)', why(`Committed ${cite(t1)}.`) === '' && why(`Committed ${cite(r1)}.`) === '' && !r.evidence.some((l) => l.startsWith(`bundle: ${cite(t1)} `) || l.startsWith(`bundle: ${cite(r1)} `)), json(r.evidence));
  check('B9 evidence: the git and /health lines as before, then one line per sha a bundle showed, in the report\'s order', json(r.evidence.slice(2)) === json([line(cite(b2), 'head', PORT_B), line(cite(b1), 'prerequisite', PORT_B), line(cite(b3), 'head', NEXT_B)]) && r.evidence[0].startsWith(`git: ${T} rev-parse HEAD ${t1}`) && r.evidence[1] === '/health: no answer (no server port known)', json(r.evidence));
  // B10: this report names the other task by its last four characters only; its full id, written in capitals in a path
  // and inside an earlier check's block, must not count as naming it
  const SHORT = `Committed ${cite(b3)} for task ${OTHER.slice(-4)}; tasks/${OTHER.toUpperCase()}/parts/2/next.bundle has it.`;
  const past = `UNVERIFIED (claim check): this report claims ${r.unverified.length} thing(s) git or /health does not show:\n${r.unverified.map((c) => `- ${c.kind}: "${c.text}": ${c.why}`).join('\n')}\n\n${SHORT}\n\n## Checked against (claim check, t; quoted as read)\n${r.evidence.map((l) => `- ${l}`).join('\n')}\n`;
  const rs = (await run(past, { env: BENV, repo: T, id: OWN })).r;
  check('B10 short id: the same sha with only that task\'s short id named (its id in upper case or only in a past check\'s lines name no task; the task dated over 8 days back) reads unverified', past.includes(NEXT_B) && rs.claims.length === 1 && rs.unverified[0]?.why === `commit ${cite(b3)} is not in git (${T})` && rs.evidence.length === 2, json(rs.unverified));
  const evBefore = events('report-unverified').length;
  const tr = await run(`The port is ${cite(b2)}.\nCommitted ${MADE_UP}.\n`, { env: BENV, repo: T, id: OWN });
  const ev = events('report-unverified').slice(evBefore).filter((e) => e.task === OWN);
  const noTask = (await run(`The port is ${cite(b2)}.`, { env: BENV, repo: T, id: '20260103-0000-zero' })).r;
  check('B11 checkTask: a report naming no task id reads its own task\'s bundle head as shown, the Checked against block shows the bundle line, and its one event names only the made-up sha; for a task with no bundle of its own nothing is read (the task dated over 8 days back)', tr.r.verified === false && tr.r.claims.some((c) => c.shas.includes(cite(b2)) && c.ok) && tr.r.unverified.length === 1 && tr.text.includes(`\n- ${line(cite(b2), 'head', PORT_B)}\n`) && ev.length === 1 && ev[0].text === `Task ${OWN} report claims 1 thing(s) git or /health does not show: commit: commit ${MADE_UP} is not in git (${T})` && noTask.unverified[0]?.why === `commit ${cite(b2)} is not in git (${T})`, `${json(tr.r.unverified)} ${tr.text} ${json(ev)}`);
  const r0 = (await run(TEXT, { env: BENV, repo: T, id: OWN, lookupMs: 0 })).r, why0 = whyOf(r0);
  check('B12 past the lookup budget (lookupMs 0) no bundle is read: the bundle shas read as not in git', why0(`The port is ${cite(b2)}.`) === `commit ${cite(b2)} is not in git (${T})` && why0(`It builds on ${cite(b1)}.`) === `commit ${cite(b1)} is not in git (${T})` && why0(`The next port is ${cite(b3)}, kept in ${NEXT_B}.`) === `commit ${cite(b3)} is not in git (${T})` && r0.evidence.length === 2, whysOf(r0));
  check('B13 read only: nothing under the task folders, the bundle source repo, the task\'s repo or the registry repo changed, and the module gives git no bundle command', trees() === before && !/['"`]bundle['"`]/.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs'), 'utf8')));
});

// ---------- recent task folders, under any zone ----------
// ZENV is a scratch state folder of its own whose task folders are named with ids stamped at run time, relative to now,
// in made-up whole-hour zones (built from pieces, so this file names no zone): an id carries a clock and no zone, so the
// 8-day scan must find a folder whose id was made in any zone within those 8 days. Each folder holds one bundle cut
// from ZREPO, which no registered repo contains: z1 (old), z2 (far), z3 (gone), each one commit on main's z0.
await section('R: recent task folders: an old id and an id from another zone are found by the 8-day scan', async () => {
  const LT = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'local-time.mjs')).href);
  const ETC = ['Et', 'c/'].join(''), ZERO_WORD = ['G', 'MT'].join('');
  const zoneAt = (ahead) => `${ETC}${ZERO_WORD}${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;   // the Etc names count the other way round
  const HOUR = 3600000, DAY = 24 * HOUR, now = Date.now();
  const idAt = (t, ahead, tail) => `${LT.taskIdStamp(t, { zone: zoneAt(ahead) })}-${tail}`;
  // OLD: an id made before ids followed the user's zone, stamped ahead of offset zero as those were (6 h here), 7 days
  //      20 h ago. FAR: an id stamped in the zone furthest behind (12 h), 7 days 20 h ago: its clock digits read at
  //      offset zero, or in any zone ahead of it, fall 8 days 8 h back. GONE: an id stamped in the zone furthest ahead
  //      (14 h) 10 days ago, past the 8 days in every zone.
  const OLD = idAt(now - 7 * DAY - 20 * HOUR, 6, 'old1'), FAR = idAt(now - 7 * DAY - 20 * HOUR, -12, 'far1'), GONE = idAt(now - 10 * DAY, 14, 'gon1');
  const ZENV = path.join(SCRATCH, 'zone-env'), T = path.resolve(SCRATCH, 'zone-task-repo'), ZR = path.resolve(SCRATCH, 'zone-source');
  const tg = (...a) => gitIn(T, ...a), zg = (...a) => gitIn(ZR, ...a);
  write(path.join(T, 't.txt'), 't\n'); tg('init', '-q'); tg('add', '.'); tg('commit', '-q', '-m', 't1 in the task repo');
  write(path.join(ZR, 'z.txt'), 'z\n'); zg('init', '-q'); zg('add', '.'); zg('commit', '-q', '-m', 'z0 the base');
  const base = zg('rev-parse', '--abbrev-ref', 'HEAD');
  const cut = (branch, id) => {
    zg('checkout', '-q', '-b', branch, base); const sha = commitFile(zg, ZR, `${branch}.txt`, `${branch} only in a bundle`);
    const dir = path.join(ZENV, 'tasks', id, 'parts', '1'); fs.mkdirSync(dir, { recursive: true });
    zg('bundle', 'create', '-q', path.join(dir, `${branch}.bundle`), `${base}..${branch}`);
    return sha;
  };
  const z1 = cut('old', OLD), z2 = cut('far', FAR), z3 = cut('gone', GONE);
  write(path.join(ZENV, 'context', 'projects.json'), { version: 1, projects: [{ id: 'task', root: T, repo: true, defaultBranch: 'main' }] });
  const TEXT = [`Committed ${cite(z1)}.`, `Committed ${cite(z2)}.`, `Committed ${cite(z3)}.`].join('\n');
  const { r } = await run(TEXT, { env: ZENV, repo: T, id: '20260105-0000-zone' });
  const why = whyOf(r), whys = whysOf(r);
  const line = (s, id, branch) => `bundle: ${s} is a ref head of tasks/${id}/parts/1/${branch}.bundle (in a bundle, not in a repo)`;
  const w = (id) => LT.taskIdWindow(id);
  check('R1 an old id (made before ids followed the user\'s zone, ahead of offset zero) still parses, and its folder, 7 days 20 h back, is found: its bundle\'s sha reads shown with its evidence line', !!w(OLD) && w(OLD).earliest < w(OLD).latest && why(`Committed ${cite(z1)}.`) === '' && r.evidence.includes(line(cite(z1), OLD, 'old')), `${OLD} ${whys} ${json(r.evidence)}`);
  check('R2 an id stamped in another zone (12 h behind zero), 7 days 20 h back, is found though its clock digits read at offset zero lie over 8 days back', !!w(FAR) && now - w(FAR).wall > 8 * DAY && why(`Committed ${cite(z2)}.`) === '' && r.evidence.includes(line(cite(z2), FAR, 'far')), `${FAR} ${whys} ${json(r.evidence)}`);
  check('R3 an id from 10 days back (stamped in the zone furthest ahead) is past the scan in every zone: its sha reads "commit X is not in git (<task repo>)"', !!w(GONE) && now - w(GONE).latest > 8 * DAY && why(`Committed ${cite(z3)}.`) === `commit ${cite(z3)} is not in git (${T})`, `${GONE} ${whys}`);
  check('R4 the module reads ids through local-time.mjs taskIdWindow and keeps no fixed offset of its own', /\btaskIdWindow\(/.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs'), 'utf8')) && !/Date\.UTC\(/.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'flow', 'claim-check.mjs'), 'utf8')));
});

await section('T: the dispatcher hook-in (dispatch.mjs, when a task\'s report.md is new)', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  const call = /checkTask\(\{([^}]*)\}\)/.exec(src)?.[1] || '';
  const FIELDS = ['id', "file: tdir(id, 'report.md')", 'repo: task.cwd || ENV', 'port: DISPATCHER.port', 'branches: parts.map((p) => p.branch).filter(Boolean)', 'load: loadTask', 'save: saveTask'];
  const fieldsOf = call.split(/,\s+(?=[a-z]+(?::|,|$))/i).map((s) => s.trim());
  check('T1 dispatch.mjs hands a new report.md to checkTask with its id, the task\'s repo, the server\'s port, the part branches and the task loader and saver', !!call && FIELDS.every((f) => fieldsOf.includes(f)), call);
  if (!/\bhealth:/.test(call)) console.log('NOTE  dispatch.mjs passes checkTask no health reader yet, so a restart claim reads unverified until the rewiring part adds one');
  const task = { id: '20260104-0900-tk01', status: 'done', summary: { status: 'done', sessionId: 'sid-t' } };
  const evBefore = events('report-unverified').length;
  const bad = await run(`Merged and live at main ${MADE_UP}\nrestarted and pushed\n`, { env: ENV, repo: PROJ, port: PORT, id: task.id, task });
  check('T2 the task keeps its status and its own summary fields (status done) and gains verified and claimCheck', bad.saved?.status === 'done' && bad.saved.summary.status === 'done' && bad.saved.summary.sessionId === 'sid-t' && 'verified' in bad.saved.summary && !!bad.saved.summary.claimCheck, json(bad.saved));
  check(`T3 report.md: the UNVERIFIED marker naming the merge at ${MADE_UP}, the report as written, the quoted lines`, bad.text.startsWith('UNVERIFIED (claim check): this report claims 1 thing(s)') && bad.text.includes(`- merge: "Merged and live at main ${MADE_UP}": commit ${MADE_UP} is not in git`) && bad.text.includes('\nrestarted and pushed') && bad.text.includes(`- git: ${PROJ} has no readable HEAD`) && bad.text.includes(`- /health: partwise ok ${s7(c3)}`), bad.text);
  check('T4 task.summary.verified false; claimCheck lists the claim and the quoted lines', bad.saved.summary.verified === false && bad.saved.summary.claimCheck?.unverified?.length === 1 && bad.saved.summary.claimCheck.unverified[0].kind === 'merge' && bad.saved.summary.claimCheck.evidence.length === 2, json(bad.saved.summary.claimCheck));
  const ev = events('report-unverified').slice(evBefore).filter((e) => e.task === task.id);
  check('T5 one report-unverified event (warn) for the task', ev.length === 1 && ev[0].level === 'warn' && new RegExp(`${MADE_UP} is not in git`).test(ev[0].text), json(ev));
  const good = await run('Wrote the other note.\n', { env: ENV, repo: PROJ, port: PORT, id: '20260104-0900-tk02', task: { id: '20260104-0900-tk02', summary: {} } });
  check('T6 a report that claims nothing: verified true, no marker, the quoted lines after it, no event', good.saved?.summary?.verified === true && !good.text.includes('UNVERIFIED') && good.text.includes('## Checked against (claim check') && !events('report-unverified').some((e) => e.task === '20260104-0900-tk02'), good.text);
});

await section('W: the claim checks of a scheduled review report (the review itself is cut), through checkTask', async () => {
  const W1 = '20260116-0800-a497', W2 = '20260117-0800-b111';
  HEALTH = `partwise ok ${s7(c1)} stale: code on disk is ${s7(c3)}, restart the server`;
  const own = (text, id) => run(text, { env: REPO, repo: REPO, port: PORT, id, task: { id, status: 'done', summary: {} } });
  const evBefore = events('report-unverified').length;
  const a = await own(CLAIMED, W1);
  const cc = a.saved?.summary?.claimCheck || {};
  const kinds = (cc.unverified || []).map((c) => c.kind);
  check('W1 the ended review report is recorded with verified false and the claims not shown (merge, restart)', a.saved?.summary?.verified === false && ['merge', 'restart'].every((k) => kinds.includes(k)), json(a.saved?.summary));
  check('W2 claimCheck quotes the git and /health lines verbatim', json(cc.evidence) === json([
    `git: ${REPO} rev-parse HEAD ${c3}; log -1 ${s7(c3)} Merge agents/slot-1/fix into main`,
    `/health: ${HEALTH}`,
  ]), json(cc.evidence));
  const ev = events('report-unverified').slice(evBefore).filter((e) => e.task === W1);
  check('W3 one warn event that names the claims not shown', ev.length === 1 && ev[0].level === 'warn' && new RegExp(`merge: commit ${MADE_UP} is not in git`).test(ev[0].text) && /restart: \/health says the server is stale/.test(ev[0].text), json(ev));
  check('W4 claimCheck lists each claim not shown with its kind, its words and why', (cc.unverified || []).length === kinds.length && kinds.length > 0 && cc.unverified.every((c) => c.kind && c.claim && c.why), json(cc.unverified));
  HEALTH = `partwise ok ${s7(c3)}`;
  const b = await own(`Merged agents/slot-1/fix into main at ${cite(c3)}. The server restarted on ${cite(c3)}.\n`, W2);
  const cc2 = b.saved?.summary?.claimCheck || {};
  check('W5 a matching report: verified true, no claim listed, both claims read, no event', b.saved?.summary?.verified === true && (cc2.unverified || []).length === 0 && cc2.claims === 2 && !events('report-unverified').some((e) => e.task === W2), json(b.saved?.summary));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  check('W6 the hook-in passes its server\'s port, so the quoted /health line is the one that port answered', /checkTask\(\{[^}]*port: DISPATCHER\.port/.test(src) && json(cc2.evidence?.[1]) === json(`/health: partwise ok ${s7(c3)}`), json(cc2.evidence));
});

server.close();
console.log(`\nclaim-check: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
