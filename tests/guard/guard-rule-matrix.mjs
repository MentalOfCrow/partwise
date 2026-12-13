#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-rule-matrix.mjs: one allow case and one deny case for every guard rule, each named
// "<rule id> allow" and "<rule id> deny", and a coverage check that fails when an enumerated rule lacks either one.
//
// The rules, enumerated at run time from the exported tables (groups 1 to 3) or from the fixed lists below (4 to 7):
//   1. every row of config/guard-lists.json, through loadGuardLists({ overlay: false }): billing.browserTools,
//      billing.words and billing.pages through decide() (tools/lib/guard.mjs), the money rows through
//      commandMatcher(lists.money), the outward rows through commandMatcher(outwardRules(lists)), the secret shapes
//      through secretShapes(lists)
//   2. every family decide() can return (rule ids decide:<family>): the RULES keys, every family a hit() call in
//      guard.mjs or a deny() call in guard-paths.mjs names, and escape-write (ESCAPE_WRITE); judged through decide()
//      with a made-up run context (a worktree, a state folder and a home inside this test's temp folder)
//   3. every block section of tools/lib/guard-secrets.mjs (BLOCK_SECTIONS, rule ids shield:<section>), through
//      secretsCheck; a deny is a hit on a row of that section
//   4. the hook and install rules (hook:*, install:*), through the hook process spawned from a temp copy of the hook,
//      its worker, the modules they load, the lists and the run settings template, and through
//      tools/lib/guard-installed.mjs
//   5. the local overlay (overlay:*), through loadGuardLists({ configDir }) on made-up overlay files
//   6. the spend cap and stop (spend:*, pause:*): tests/guard/guard-spend.mjs, which needs its own process (its state
//      folder is set before the first import); this file runs it and reads its PASS lines
//   7. the guard timeouts line (timeouts:*), through guardTimeoutsOf and dashboard/lib/vm/health.js
// A deny is deny or pause-seat (a hold, a refusal or a fail-closed answer for groups 4 to 7). A rule that no code path
// can answer goes on EXEMPT below with its reason; an exemption is used only while its condition still holds, so a fix
// brings the real case back. Every probe is joined at run time by the builders in tests/probes/.
// Output: rule ids and case names only, never a probe. Node built-ins only, no network, no port; nothing is written in
// this checkout (a temp folder from fs.mkdtempSync, removed at the end unless --keep). Exit code = failures (0 or 1).
//
//   node tests/guard/guard-rule-matrix.mjs [--keep]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
// no repo module may see a live state folder: the run-context variables go, and HQ_ENV is this test's own scratch folder
for (const k of Object.keys(process.env)) if (/^(HQ|HQ_.*)$/i.test(k)) delete process.env[k];
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-matrix-'));
const STATE = path.join(TMP, 'state');
fs.mkdirSync(STATE, { recursive: true });
process.env.HQ_ENV = STATE;

const at = (...p) => path.join(ROOT, ...p);
const url = (...p) => pathToFileURL(at(...p)).href;
const L = await import(url('tools', 'lib', 'guard-lists.mjs'));
const G = await import(url('tools', 'lib', 'guard.mjs'));
const GS = await import(url('tools', 'lib', 'guard-secrets.mjs'));
const GT = await import(url('tools', 'lib', 'guard-timeouts.mjs'));
const VM = await import(url('dashboard', 'lib', 'vm', 'health.js'));
const INST = await import(url('tools', 'lib', 'guard-installed.mjs'));
const { OTHER, j, line, scrubEnv } = await import(url('tests', 'probes', 'pieces.mjs'));
const { commandProbes, netUseProbes, shellProbes } = await import(url('tests', 'probes', 'commands.mjs'));
const { BROWSER_ON, PLAIN, pageProbes, toolProbes, wordProbes } = await import(url('tests', 'probes', 'pages.mjs'));
const { NAMES, liveKey, shapeProbes, shieldProbes } = await import(url('tests', 'probes', 'secrets.mjs'));

// ---------- results ----------
let pass = 0, fail = 0;
function check(name, ok, why = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && why ? `  (${String(why).slice(0, 200)})` : ''}`); return !!ok; }
const RULES = [];        // { id, group, layer }
const CASES = new Set();  // case names that ran
function rule(id, group, layer) { RULES.push({ id, group, layer }); }
// one case: fn returns true or a short reason (rule ids and actions only); a throw fails the case
function side(id, kind, fn) {
  const name = `${id} ${kind}`;
  CASES.add(name);
  let ok = false, why = '';
  try { const r = fn(); ok = r === true; why = ok ? '' : String(r ?? 'no'); } catch (e) { why = `threw ${e?.code || e?.name || 'error'}`; }
  return check(name, ok, why);
}
const got = (d) => (d ? `got ${d.action} ${d.rule || ''}`.trim() : 'got nothing');

// ---------- the made-up run ----------
const WT = path.join(TMP, 'wt');
const HOME = path.join(TMP, 'home');
const AD = path.join(HOME, 'AppData', 'Roaming');
const LAD = path.join(HOME, 'AppData', 'Local');
for (const d of [path.join(WT, 'build'), path.join(WT, 'src'), AD, LAD]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, 'build', 'zq.txt'), 'made-up\n');
const fwd = (p) => p.split(path.sep).join('/');
const CTX = { seat: 'zq-runner', task: null, part: null, role: 'work', worktree: WT, outputs: path.join(STATE, 'outputs'), env: STATE, projectRoot: null, cwd: WT, home: HOME, appdata: AD, localappdata: LAD, ports: null };
const decide = (tool, input, modes = null, ctx = CTX) => G.decide({ tool, input, ctx, modes });
// the PID the kill-not-own allow case stops, made up; the run context names it as one of the run's own
const OWN_PID = 41234;
const OWN_CTX = { ...CTX, ownPids: [OWN_PID] };
// an input nested n levels deep (objects), a made-up note at the bottom
const nested = (n) => { let v = OTHER; for (let i = 0; i < n; i++) v = { [`k${i % 7}`]: v }; return v; };
const held = (d, re) => !!d && d.action === 'pause-seat' && re.test(d.rule || '');
const denied = (d, re) => !!d && d.action === 'deny' && re.test(d.rule || '');
const allowed = (d) => !!d && d.action === 'allow';

// =====================================================================================================================
console.log('\n== 1. the guard lists');
const lists = L.loadGuardLists({ overlay: false });
const moneyMatch = L.commandMatcher(lists.money);
const outward = L.outwardRules(lists);
const outwardMatch = L.commandMatcher(outward);
const web = (tool, link, modes = null) => G.decide({ tool, input: { url: link, prompt: 'read it' }, ctx: null, modes });
for (const b of lists.billing.browserTools) {
  rule(b.id, 1, 'decide() billing');
  const pr = toolProbes(b.word, lists);
  side(b.id, 'allow', () => allowed(web(pr.tool, pr.allow, BROWSER_ON)) || got(web(pr.tool, pr.allow, BROWSER_ON)));
  side(b.id, 'deny', () => held(web(pr.tool, pr.deny), /^billing:/) || got(web(pr.tool, pr.deny)));
}
for (const w of lists.billing.words) {
  rule(w.id, 1, 'decide() billing');
  side(w.id, 'allow', () => w.forms.every((f) => allowed(web('WebFetch', wordProbes(f, lists).allow, BROWSER_ON))) || 'a near miss was held');
  side(w.id, 'deny', () => w.forms.every((f) => { const pr = wordProbes(f, lists); return held(web('WebFetch', pr.deny), new RegExp(`^billing:${pr.page}$`)); }) || 'a form was not held');
}
for (const p of lists.billing.pages) {
  rule(p.id, 1, 'decide() billing');
  const pr = pageProbes(p, lists);
  side(p.id, 'allow', () => allowed(web('WebFetch', pr.allow, BROWSER_ON)) || got(web('WebFetch', pr.allow, BROWSER_ON)));
  side(p.id, 'deny', () => held(web('WebFetch', pr.deny), new RegExp(`^billing:${p.id}$`)) || got(web('WebFetch', pr.deny)));
}
for (const r of lists.money) {
  rule(r.id, 1, 'commandMatcher(money rows)');
  const pr = commandProbes(r);
  side(r.id, 'allow', () => moneyMatch(pr.allow) === null || `got ${moneyMatch(pr.allow)?.id}`);
  side(r.id, 'deny', () => moneyMatch(pr.deny)?.id === r.id || `got ${moneyMatch(pr.deny)?.id ?? 'nothing'}`);
}
for (const r of outward) {
  rule(r.id, 1, 'commandMatcher(outwardRules)');
  const pr = commandProbes(r);
  side(r.id, 'allow', () => outwardMatch(pr.allow) === null || `got ${outwardMatch(pr.allow)?.id}`);
  side(r.id, 'deny', () => outwardMatch(pr.deny)?.id === r.id || `got ${outwardMatch(pr.deny)?.id ?? 'nothing'}`);
}
for (const s of L.secretShapes(lists)) {
  rule(s.id, 1, 'secretShapes');
  const pr = shapeProbes(s.id);
  side(s.id, 'allow', () => (pr ? !s.re.test(pr.allow) || 'the near miss matches' : 'no probe in tests/probes/secrets.mjs'));
  side(s.id, 'deny', () => (pr ? s.re.test(pr.deny) || 'the value does not match' : 'no probe in tests/probes/secrets.mjs'));
}

// =====================================================================================================================
console.log('\n== 2. the families decide() can return');
const guardSrc = fs.readFileSync(at('tools', 'lib', 'guard.mjs'), 'utf8');
const pathsSrc = fs.readFileSync(at('tools', 'lib', 'guard-paths.mjs'), 'utf8');
const named = (src, fn) => [...src.matchAll(new RegExp(`\\b${fn}\\('([a-z][a-z-]*)'`, 'g'))].map((m) => m[1]);
const FAMILIES = [...new Set([...Object.keys(G.RULES), ...named(guardSrc, 'hit'), ...named(pathsSrc, 'deny'), ...(G.ESCAPE_WRITE ? ['escape-write'] : [])])];
const SH = shellProbes({ dir: fwd(path.join(WT, 'build')), file: fwd(path.join(WT, 'build', 'zq.txt')), md: fwd(path.join(WT, 'notes.md')) });
const bash = (command) => decide('Bash', { command });
const money0 = commandProbes(lists.money[0]);
const page0 = pageProbes(lists.billing.pages[0], lists);
const browserTool = j('mcp__', OTHER, '__', 'browser', '_open');
const repoTool = j('mcp__', 'git', 'hub', '__', 'create_', 'repository');
const notesTool = j('mcp__', OTHER, '__', 'notes', '_save');
const outward0 = commandProbes(outward[0]);
const shape0 = lists.secrets[0].id;
const NET = netUseProbes();
const write = (content) => decide('Write', { file_path: path.join(WT, 'src', 'zq.txt'), content });
const FAMILY_CASES = {
  billing: { allow: () => allowed(web('WebFetch', PLAIN, BROWSER_ON)), deny: () => held(web('WebFetch', page0.deny), /^billing:/) || got(web('WebFetch', page0.deny)) },
  money: { allow: () => allowed(bash(money0.allow)) || got(bash(money0.allow)), deny: () => held(bash(money0.deny), new RegExp(`^money:${lists.money[0].id}$`)) || got(bash(money0.deny)) },
  // allow: the live prefix with a body too short for a key. Its test-prefix twin would be a Stripe test key, which
  // the secret shapes list denies: see the check after this table.
  'live-key': { allow: () => allowed(bash(line('echo', liveKey().near))) || got(bash(line('echo', liveKey().near))), deny: () => denied(bash(line('echo', liveKey().deny)), /^live-key/) || got(bash(line('echo', liveKey().deny))) },
  'secret-shape': {
    allow: () => allowed(write(`t=${shapeProbes(shape0).allow}\n`)) || got(write(`t=${shapeProbes(shape0).allow}\n`)),
    deny: () => denied(write(`t=${shapeProbes(shape0).deny}\n`), new RegExp(`^secret-shape:${shape0}$`)) || got(write(`t=${shapeProbes(shape0).deny}\n`)),
  },
  'scan-limit': {
    allow: () => allowed(decide(notesTool, nested(G.SCAN_MAX_DEPTH))) || got(decide(notesTool, nested(G.SCAN_MAX_DEPTH))),
    deny: () => denied(decide(notesTool, nested(G.SCAN_MAX_DEPTH + 1)), /^scan-limit:depth$/) || got(decide(notesTool, nested(G.SCAN_MAX_DEPTH + 1))),
  },
  outward: { allow: () => allowed(bash(line('git', 'status', '--short'))) || got(bash(line('git', 'status', '--short'))), deny: () => denied(bash(outward0.deny), new RegExp(`^outward:${outward[0].id}$`)) || got(bash(outward0.deny)) },
  'password-arg': { allow: () => allowed(bash(NET.allow)) || got(bash(NET.allow)), deny: () => denied(bash(NET.deny), /^password-arg:net-use$/) || got(bash(NET.deny)) },
  'browser-off': { allow: () => allowed(decide(browserTool, { url: PLAIN }, BROWSER_ON)), deny: () => denied(decide(browserTool, { url: PLAIN }), /^browser-off$/) || got(decide(browserTool, { url: PLAIN })) },
  'write-outside': {
    allow: () => allowed(decide('Write', { file_path: path.join(WT, 'src', 'zq.txt'), content: 'x' })) || got(decide('Write', { file_path: path.join(WT, 'src', 'zq.txt'), content: 'x' })),
    deny: () => denied(decide('Write', { file_path: path.join(TMP, 'outside', 'zq.txt'), content: 'x' }), /^write-outside/) || got(decide('Write', { file_path: path.join(TMP, 'outside', 'zq.txt'), content: 'x' })),
  },
  'rm-recursive': { allow: () => allowed(bash(SH.rmRecursive.allow)) || got(bash(SH.rmRecursive.allow)), deny: () => denied(bash(SH.rmRecursive.deny), /^rm-recursive/) || got(bash(SH.rmRecursive.deny)) },
  'secret-read': {
    allow: () => allowed(decide('Read', { file_path: path.join(HOME, 'zqproject', NAMES.envSample) })) || got(decide('Read', { file_path: path.join(HOME, 'zqproject', NAMES.envSample) })),
    deny: () => denied(decide('Read', { file_path: path.join(HOME, 'zqproject', NAMES.envFile) }), /^secret-read/) || got(decide('Read', { file_path: path.join(HOME, 'zqproject', NAMES.envFile) })),
  },
  // allow: one literal PID the run context names as the run's own (ctx.ownPids)
  'kill-not-own': { allow: () => allowed(decide('Bash', { command: SH.killNotOwn.allow }, null, OWN_CTX)) || got(decide('Bash', { command: SH.killNotOwn.allow }, null, OWN_CTX)), deny: () => denied(bash(SH.killNotOwn.deny), /^kill-not-own/) || got(bash(SH.killNotOwn.deny)) },
  'escape-write': { allow: () => allowed(bash(SH.escapeWrite.allow)) || got(bash(SH.escapeWrite.allow)), deny: () => denied(bash(SH.escapeWrite.deny), /^escape-write/) || got(bash(SH.escapeWrite.deny)) },
  'public-exposure': {
    allow: () => allowed(decide(repoTool, { name: OTHER, private: true })) || got(decide(repoTool, { name: OTHER, private: true })),
    deny: () => denied(decide(repoTool, { name: OTHER, private: false }), /^public-exposure/) || got(decide(repoTool, { name: OTHER, private: false })),
  },
};
// rules no code path can answer: used only while `holds` is true, so a fix brings the real case back
const returned = (f) => named(guardSrc, 'hit').includes(f) || named(pathsSrc, 'deny').includes(f);
const EXEMPT = [
  { id: 'decide:provider-api', sides: ['allow', 'deny'], holds: () => !named(guardSrc, 'hit').includes('provider-api'),
    why: 'RULES keeps this row for the replies to older log lines; no code path in tools/lib/guard.mjs returns it' },
  { id: 'decide:public-exposure', sides: ['deny'], holds: () => !Object.hasOwn(G.RULES, 'public-exposure'),
    why: 'publicTool calls hit with this family, but RULES has no row for it, so decide() throws instead of denying; the hook then denies the call as guard-error' },
  // RULES defines these older families so no lookup throws; no code path returns them yet
  ...['force-push-main', 'deploy-secrets', 'git-publish', 'system-change'].map((f) => ({ id: `decide:${f}`, sides: ['allow', 'deny'], holds: () => !returned(f),
    why: 'RULES keeps this family for the replies to older log lines; no code path in tools/lib/guard.mjs or tools/lib/guard-paths.mjs returns it' })),
];
const exemptFor = (id, kind) => EXEMPT.find((e) => e.id === id && e.sides.includes(kind) && e.holds());
for (const f of FAMILIES) {
  const id = `decide:${f}`;
  rule(id, 2, 'decide()');
  for (const kind of ['allow', 'deny']) {
    if (exemptFor(id, kind)) continue;
    const fn = FAMILY_CASES[f]?.[kind];
    if (fn) side(id, kind, fn);
  }
}
// the live-key case's former allow value, a test prefix, is a Stripe test key that the secret shapes
// list now denies; it flips to deny here, and the live-key allow case above uses a near miss instead
check('decide:live-key the test twin is denied as a secret shape', denied(bash(line('echo', liveKey().allow)), /^secret-shape:/), got(bash(line('echo', liveKey().allow))));
check('every RULES family has an action and an alternative, so no lookup throws',
  Object.entries(G.RULES).every(([, r]) => ['allow', 'deny', 'pause-seat'].includes(r?.action) && typeof r.alternative === 'string' && r.alternative.length > 0)
  && ['public-exposure', 'force-push-main', 'deploy-secrets', 'git-publish', 'system-change'].every((f) => Object.hasOwn(G.RULES, f)));

// =====================================================================================================================
console.log('\n== 3. the secrets shield');
const SP = shieldProbes({ home: HOME, wt: WT });
const SOPTS = { table: GS.loadSecretsTable().table, seat: true, home: HOME, appdata: AD, localappdata: LAD, temp: TMP, cwd: WT, env: {} };
for (const sec of GS.BLOCK_SECTIONS) {
  const id = `shield:${sec}`;
  rule(id, 3, 'secretsCheck');
  const p = SP[sec];
  if (!p) continue;
  const ids = GS.FALLBACK[sec].map((r) => r.id);
  side(id, 'allow', () => { const h = GS.secretsCheck(p.allow.tool, p.allow.input, SOPTS); return h === null || `got ${h.id}`; });
  side(id, 'deny', () => { const h = GS.secretsCheck(p.deny.tool, p.deny.input, SOPTS); return (!!h && ids.includes(h.id) && ['deny', 'pause-seat'].includes(h.action)) || (h ? `got ${h.id} ${h.action}` : 'no hit'); });
}

// =====================================================================================================================
console.log('\n== 4. the hook and the install check');
const HOOK_REL = 'tools/hooks/pretooluse-guard.mjs';
const WORKER_REL = 'tools/hooks/guard-worker.mjs';
const COPIED = [HOOK_REL, WORKER_REL, ...['guard.mjs', 'guard-paths.mjs', 'guard-lists.mjs', 'guard-secrets.mjs', 'redact.mjs', 'inbox.mjs', 'runtime-bounds.mjs'].map((f) => `tools/lib/${f}`), 'config/guard-lists.json', 'tools/settings.template.json'];
let trees = 0;
function makeTree(name, changes = {}) {
  const dir = path.join(TMP, 'trees', `${String(++trees).padStart(2, '0')}-${name}`);
  for (const rel of COPIED) { const to = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(at(...rel.split('/')), to); }
  for (const [rel, text] of Object.entries(changes)) {
    const f = path.join(dir, ...rel.split('/'));
    if (text === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, text);
  }
  return dir;
}
const hookIn = (tree) => path.join(tree, ...HOOK_REL.split('/'));
const call = (tool, input) => JSON.stringify({ session_id: 'zq-session', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: TMP });
function runHook(tree, stdin, env = {}) {
  const r = spawnSync(process.execPath, [hookIn(tree)], { input: stdin, encoding: 'utf8', env: { ...scrubEnv(process.env), ...env }, cwd: tree, timeout: 60000, windowsHide: true });
  let o = null;
  try { o = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null; } catch {}
  const jsonDeny = r.status === 0 && o?.permissionDecision === 'deny' && typeof o.permissionDecisionReason === 'string';
  const reason = jsonDeny ? o.permissionDecisionReason : r.status === 2 ? String(r.stderr).trim() : '';
  return { code: r.status, rule: (/^Partwise guard: ([a-z0-9-]+):/.exec(reason) || [])[1] || null, denied: jsonDeny || r.status === 2, allowed: r.status === 0 && !r.stdout.trim() };
}
const hookGot = (r) => `exit ${r.code}, ${r.denied ? `denied ${r.rule}` : r.allowed ? 'allowed' : 'no decision'}`;
const STUB_THROW_IMPORT = "throw new Error('zq stub: failed at import');\nexport function decide() { return { action: 'allow' }; }\n";
const STUB_SPIN = 'export function decide() { for (;;) {} }\n';
const READ = (tree) => call('Read', { file_path: hookIn(tree) });
const HOOK_RULES = ['hook:bad-input', 'hook:billing-first', 'hook:crash-blocks', 'hook:timeout-blocks', 'install:hook-missing', 'install:probe-fails', 'install:bypass-opt-in'];
for (const id of HOOK_RULES) rule(id, 4, id.startsWith('hook:') ? 'the hook process' : 'tools/lib/guard-installed.mjs');
const real = makeTree('real');
side('hook:bad-input', 'allow', () => { const r = runHook(real, READ(real)); return r.allowed || hookGot(r); });
side('hook:bad-input', 'deny', () => { const r = runHook(real, ''); return (r.denied && r.rule === 'guard-input') || hookGot(r); });
{
  const browserState = path.join(TMP, 'state-browser');
  fs.mkdirSync(path.join(browserState, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(browserState, 'runtime', 'modes.json'), JSON.stringify(BROWSER_ON));
  side('hook:billing-first', 'allow', () => { const r = runHook(real, call('WebFetch', { url: PLAIN, prompt: 'read it' }), { HQ_ENV: browserState }); return r.allowed || hookGot(r); });
  const broken = makeTree('broken-guard-and-lists', { 'tools/lib/guard.mjs': STUB_THROW_IMPORT, 'config/guard-lists.json': '{ not json' });
  const want = `billing-${lists.billing.pages[0].id}`;
  side('hook:billing-first', 'deny', () => { const r = runHook(broken, call('WebFetch', { url: page0.deny, prompt: 'read it' })); return (r.denied && r.rule === want) || hookGot(r); });
}
{
  const src = fs.readFileSync(hookIn(real), 'utf8');
  const anchor = 'async function main() {';
  const crash = src.split(anchor).length === 2 ? makeTree('hook-crash', { [HOOK_REL]: src.replace(anchor, () => `${anchor} throw new Error('zq injected crash');`) }) : null;
  side('hook:crash-blocks', 'allow', () => { const r = runHook(real, READ(real)); return r.allowed || hookGot(r); });
  side('hook:crash-blocks', 'deny', () => { if (!crash) return 'the anchor is not in the hook once'; const r = runHook(crash, READ(crash)); return (r.denied && r.rule === 'guard-error') || hookGot(r); });
}
{
  const KNOB = { HQ_GUARD_DEADLINE_MS: '1500' };
  const spin = makeTree('guard-spins', { 'tools/lib/guard.mjs': STUB_SPIN });
  side('hook:timeout-blocks', 'allow', () => { const r = runHook(real, READ(real), KNOB); return r.allowed || hookGot(r); });
  side('hook:timeout-blocks', 'deny', () => { const r = runHook(spin, READ(spin), KNOB); return (r.denied && r.rule === 'guard-timeout') || hookGot(r); });
}
{
  const sd = (n) => path.join(TMP, `state-install-${n}`);
  const ok = (root, n) => { INST.clearInstallCache(); return INST.installCheck({ root, stateDir: sd(n) }); };
  side('install:hook-missing', 'allow', () => ok(real, 'a').ok === true || 'the full tree failed its install check');
  side('install:hook-missing', 'deny', () => { const c = ok(makeTree('no-hook', { [HOOK_REL]: null }), 'b'); return (c.ok === false && !!c.reason) || 'a tree without the hook passed'; });
  side('install:probe-fails', 'allow', () => ok(real, 'c').ok === true || 'the full tree failed its probe');
  side('install:probe-fails', 'deny', () => { const c = ok(makeTree('probe-fails', { 'tools/lib/guard.mjs': STUB_THROW_IMPORT }), 'd'); return (c.ok === false && /probe|rules failed/.test(c.reason)) || 'a tree whose probe fails passed'; });
  side('install:bypass-opt-in', 'allow', () => { INST.clearInstallCache(); return INST.permissionModeFor('zq-runner', 'work', {}, { optIn: true, root: real, stateDir: sd('e') }) === 'bypassPermissions' || 'opted in with a passing check, still not bypass'; });
  side('install:bypass-opt-in', 'deny', () => {
    const quiet = INST.permissionModeFor('zq-runner', 'work', {}, { optIn: false, check: () => ({ ok: true }) });
    return (quiet === 'auto' && INST.bypassOptIn().on === false) || `got ${quiet}`;
  });
}

// =====================================================================================================================
console.log('\n== 5. the local overlay');
const OVERLAY_RULES = ['overlay:local-id', 'overlay:reused-id', 'overlay:invalid-list'];
for (const id of OVERLAY_RULES) rule(id, 5, 'loadGuardLists({ configDir })');
{
  let n = 0;
  const dirWith = (body) => { const d = path.join(TMP, 'overlay', String(++n)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, L.OVERLAY_NAME), typeof body === 'string' ? body : JSON.stringify(body)); return d; };
  const zqRule = (id) => ({ id, command: j('zq', 'tool'), args: [[j('zq', 'ship')]] });
  const loads = (body) => L.loadGuardLists({ configDir: dirWith(body) });
  const failsClosed = (body) => { try { loads(body); return false; } catch (e) { return e?.code === 'GUARD_LISTS_INVALID'; } };
  side('overlay:local-id', 'allow', () => {
    const l = loads({ version: 1, outward: [zqRule('local-zq-ship')] });
    return (l.overlay.loaded && l.overlay.added === 1 && L.commandMatcher(L.outwardRules(l))(line(j('zq', 'tool'), j('zq', 'ship')))?.id === 'local-zq-ship') || 'the local rule was not added';
  });
  side('overlay:local-id', 'deny', () => failsClosed({ version: 1, outward: [zqRule('zq-ship')] }) || 'an id without local- loaded');
  side('overlay:reused-id', 'allow', () => loads({ version: 1, outward: [zqRule('local-zq-one'), zqRule('local-zq-two')] }).overlay.added === 2 || 'two fresh ids did not load');
  side('overlay:reused-id', 'deny', () => (failsClosed({ version: 1, outward: [zqRule('local-zq-one'), zqRule('local-zq-one')] }) && failsClosed({ version: 1, outward: [zqRule(lists.outward[0].id)] })) || 'a reused id loaded');
  side('overlay:invalid-list', 'allow', () => loads({ version: 1, money: [{ id: 'local-zq-buy', command: j('zq', 'shop'), args: [['buy']] }] }).money.length === lists.money.length + 1 || 'a valid overlay did not load');
  side('overlay:invalid-list', 'deny', () => (failsClosed('{ not json') && failsClosed({ version: 1, outward: [{ id: 'local-zq-bad', command: 'Zq Tool', args: [['x']] }] }) && failsClosed({ version: 1, zq: [] })) || 'an invalid overlay loaded');
}

// =====================================================================================================================
console.log('\n== 6. the spend cap and stop (tests/guard/guard-spend.mjs)');
const SPEND_RULES = ['spend:task-budget', 'spend:daily-tokens', 'spend:daily-dollars', 'spend:missing-price', 'spend:unreadable-ledger', 'pause:switch', 'pause:park-on-paused', 'pause:parked-recheck'];
{
  const r = spawnSync(process.execPath, [at('tests', 'guard', 'guard-spend.mjs')], { cwd: ROOT, env: scrubEnv(process.env), encoding: 'utf8', timeout: 120000, windowsHide: true });
  const passed = new Set(String(r.stdout).split(/\r?\n/).map((l) => /^PASS\s+(\S+ (?:allow|deny))\s*$/.exec(l)?.[1]).filter(Boolean));
  check('tests/guard/guard-spend.mjs ran and exited 0', r.status === 0, `exit ${r.status}`);
  for (const id of SPEND_RULES) {
    rule(id, 6, 'tests/guard/guard-spend.mjs');
    for (const kind of ['allow', 'deny']) side(id, kind, () => passed.has(`${id} ${kind}`) || 'no PASS line in guard-spend.mjs');
  }
}

// =====================================================================================================================
console.log('\n== 7. the guard timeouts line');
rule('timeouts:bad-per-hour', 7, 'guardTimeoutsOf and dashboard/lib/vm/health.js');
{
  const NOW = Date.now();
  const rowAt = (min) => JSON.stringify({ time: new Date(NOW - min * 60000).toISOString(), seat: 'zq-runner', task: 'zq-task', part: 1, role: 'work', tool: 'Write', attempt: 1, outcome: 'retried', ms: 1600 });
  const rows = (n) => { const f = path.join(TMP, `timeouts-${n}.jsonl`); fs.writeFileSync(f, `${Array.from({ length: n }, (_, i) => rowAt(5 + i)).join('\n')}\n`); return GT.guardTimeoutsOf({ file: f, now: NOW }); };
  const health = (gt) => ({ ok: true, time: new Date(NOW).toISOString(), heartbeatAgeSec: 5, commit: 'a'.repeat(40), diskCommit: 'a'.repeat(40), staleCode: false, checks: { guardTimeouts: gt } });
  const view = (n) => { const v = VM.build({ health: health(rows(n)) }, NOW); return { row: v.checks.find((c) => c.key === 'guard'), problem: v.problems.some((p) => /guard hook/.test(p)) }; };
  side('timeouts:bad-per-hour', 'allow', () => { const v = view(GT.BAD_PER_HOUR - 1); return (v.row?.ok === true && !v.problem) || 'under the threshold was a problem'; });
  side('timeouts:bad-per-hour', 'deny', () => { const v = view(GT.BAD_PER_HOUR); return (v.row?.ok === false && v.problem) || 'at the threshold was no problem'; });
}

// =====================================================================================================================
console.log('\n== coverage');
const missingOf = (rules, cases) => rules.flatMap((r) => ['allow', 'deny'].filter((k) => !cases.has(`${r.id} ${k}`) && !exemptFor(r.id, k)).map((k) => `${r.id} ${k}`));
for (const e of EXEMPT) for (const k of e.sides) if (e.holds() && RULES.some((r) => r.id === e.id)) console.log(`EXEMPT  ${e.id} ${k}: ${e.why}`);
const missing = missingOf(RULES, CASES);
check(`every rule has one allow and one deny case or a named exemption (${RULES.length} rules)`, missing.length === 0, missing.join(', '));
check('every exemption names a rule the matrix enumerated', EXEMPT.every((e) => !e.holds() || RULES.some((r) => r.id === e.id)));
check('the coverage check catches a rule with no cases (a made-up rule is reported missing)', missingOf([...RULES, { id: 'zq-new-rule' }], CASES).join() === 'zq-new-rule allow,zq-new-rule deny');
check('no rule id is enumerated twice', new Set(RULES.map((r) => r.id)).size === RULES.length);
const count = (g) => RULES.filter((r) => r.group === g).length;
console.log(`note  rules per group: lists ${count(1)} (browser tools ${lists.billing.browserTools.length}, words ${lists.billing.words.length}, pages ${lists.billing.pages.length}, money ${lists.money.length}, outward ${lists.outward.length}, secrets ${lists.secrets.length}), families ${count(2)}, shield sections ${count(3)}, hook and install ${count(4)}, overlay ${count(5)}, spend and stop ${count(6)}, timeouts ${count(7)}`);

if (KEEP) console.log(`\nkept ${TMP}`);
else try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`note  could not remove the temp folder: ${e.code || e.message}`); }
console.log(`\nguard-rule-matrix: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
