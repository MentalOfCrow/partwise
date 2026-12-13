#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Guard hook tests: the hook entry tools/hooks/pretooluse-guard.mjs, its worker tools/hooks/guard-worker.mjs,
// the run settings template tools/settings.template.json and tools/lib/guard-installed.mjs.
// Most cases spawn the hook from a temp tree made with fs.mkdtempSync under os.tmpdir(): the hook and its worker copied
// from this checkout, the modules they load (guard.mjs, guard-paths.mjs, guard-lists.mjs, guard-secrets.mjs, redact.mjs,
// inbox.mjs, runtime-bounds.mjs), config/guard-lists.json and the template. A case swaps in a stub guard.mjs or
// guard-secrets.mjs generated here, a broken or missing list or module, or a copy of the hook with a throw put in at a
// fixed point.
//   1. bad stdin is denied (rule guard-input)
//   2. a guard.mjs that throws or hangs at import, throws, spins or hangs in decide(), ends its thread or answers no valid
//      decision is denied (guard-error, guard-timeout) before the template's timeout; HQ_GUARD_DEADLINE_MS only lowers
//      the deadline; what the guard prints never reaches the hook's stdout
//   3. a hook crash is denied: a throw in main, in the answer handler, in a timer, an unhandled rejection, a throw in the
//      deny path itself; a deny that cannot go to stdout goes to stderr with exit code 2
//   4. billing first: billing pages and money commands are denied while guard.mjs spins, fast, and with guard.mjs and the
//      lists broken or missing; the local overlay's rows count once the lists load
//   5. no drift: the hook's fallback rows equal billingTable of the default lists, its shared matcher equals guard.mjs's,
//      it imports node built-ins only and names no billing domain
//   6. the hook with the real modules: allow, a decide deny, the run's hook context, modes and session_id, logs, events
//      through runtime-bounds (a unique time, rotation, its fallback), the secrets rule and its fallback, a password
//      typed as an argument masked for a call the secrets rule hit (a credstore hold, decide's own deny, the deadline),
//      the redactor and its fallback, the inbox context
//   7. import-safe: a plain import of each hook file, guard.mjs and guard-installed.mjs runs nothing; eval mode runs
//      nothing; a spawn by a different-case or relative path still decides
//   8. the template and guard-installed.mjs: renderRunSettings, guardHookInstalled, installCheck, runSettingsArgs
//      (ok; a missing script, a relative path, a broken guard.mjs), permissionModeFor, withOwnGuard, raiseGuardHook;
//      the documented hook schema (one command string, no args or onFailure), the exec form and a short
//      timeout refused, a root with a space, & and ', the probe's planted bad call (a do-nothing hook fails)
//   9. odd shapes (tool_input not an object, a built-in name in another case: bash, monitor, MONITOR; and
//      a Bash or PowerShell call whose command is missing or not a string, while a money command in a
//      list still pauses first), a
//      crash, a worker error and the deadline end in exit code 2 with one Partwise guard line on stderr; BUILTIN_TOOLS holds
//      a real CLI run's tool list and every exact tool name the rules judge; billing still pauses first; a made-up
//      password leaves no copy in either log whatever rule decided, glued (-p<pw>, -uzq:<pw>), quoted (zq:"<pw>") and
//      written as list items in the raw input or a string tool_input (["--password","<pw>"]) too, and with JSON or
//      shell escapes at any depth (\" for a quote, \t for a tab), -pw and user%password;
//      ConvertTo-SecureString's string piped in ('<pw>', "<pw>", $name = '<pw>'), after -String in any place, case and
//      short form, or positional, through the real guard and in the raw input of a guard-input deny, with no switch
//      word masked in its place; and piped across a line break or line continuation around the | (LF,
//      CRLF, ` or \ before a line break, PowerShell 7's leading |), into a module-qualified name (in JSON text too) and
//      with PowerShell's other blanks, and a here-string as one string, through the Bash and the PowerShell tool;
//      with comments around the | (# to the end of a line, a line that is only one, <# ... #>), a
//      <# ... #> between a call's words, a here-string with blanks after its @' or .Trim() after it;
//      the secret flags of any program (--passphrase, -storepass, -keypass, -pwd, --client-secret, --token) and the
//      password flags only some programs have (redis-cli -a, schtasks /rp, openssl -k, ssh-keygen -N and -P, net
//      user's and htpasswd -b's password word), each with = or a blank, through the real guard and as a list's items
//      (a list tool_input, the raw input, a string tool_input), with the short flags of other programs (curl -k, ls -a)
//      left as they are
//  10. the masking is bounded and linear: credMask on ~300 KB crafted texts, the cut and credLogged's budget
//      still mask every password a log could keep, and ~300 KB crafted calls are denied within a quarter of the
//      deadline with 0 copies of a password in either log; ConvertTo-SecureString's scans on crafted texts,
//      and its budget (a text that spends it is masked whole, an ordinary long script does not); the secret
//      flags' and the program walk's crafted texts, and a list of 150000 items read as one command
// A deny is the PreToolUse JSON deny on stdout with exit code 0, or exit code 2 with the reason on stderr; no case may end
// with any other exit code. Every fail-closed deny (guard-input, guard-error, guard-timeout) is exit code 2.
// Node built-ins only, no packages, no server, no port, no paid runs; nothing is written inside this checkout. Probe
// strings (billing pages, money commands, a key shape, a saved-password tool) are joined from pieces at run time.
// A timing check may measure once more after a slow run that behaved; a behaviour check never retries.
//
//   node tests/guard/guard-hook.mjs [--keep]      (--keep leaves the temp tree)
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-hook-'));

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 500)})` : ''}`); return ok; }
const note = (t) => console.log(`note  ${t}`);
const section = (t) => console.log(`\n== ${t}`);
const j = (v) => JSON.stringify(v);
const jn = (...p) => p.join('');
const lf = (s) => String(s).replace(/\r\n/g, '\n');
const toSlash = (p) => p.split(path.sep).join('/');
const read = (f) => fs.readFileSync(f, 'utf8');
const readLines = (f) => { try { return read(f).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

const HOOK_REL = 'tools/hooks/pretooluse-guard.mjs';
const WORKER_REL = 'tools/hooks/guard-worker.mjs';
const LIB = (f) => `tools/lib/${f}`;
const LIB_FILES = ['guard.mjs', 'guard-paths.mjs', 'guard-lists.mjs', 'guard-secrets.mjs', 'redact.mjs', 'inbox.mjs', 'runtime-bounds.mjs'];
const at = (rel) => path.join(ROOT, ...rel.split('/'));
const HOOK_SRC = lf(read(at(HOOK_REL)));
const GUARD_SRC = lf(read(at(LIB('guard.mjs'))));
const TEMPLATE = JSON.parse(read(at('tools/settings.template.json')));

const hook = await import(pathToFileURL(at(HOOK_REL)).href);
const worker = await import(pathToFileURL(at(WORKER_REL)).href);
const lists = await import(pathToFileURL(at(LIB('guard-lists.mjs'))).href);
const inst = await import(pathToFileURL(at(LIB('guard-installed.mjs'))).href);

// ---- probe strings, joined at run time ----
const SETTINGS_PAGE = jn('settings', '/', 'bil', 'ling');
const BILL = `https://${jn('claude', '.', 'ai')}/${SETTINGS_PAGE}`;
const CONSOLE_PAGE = `https://${jn('console', '.', 'anthropic', '.', 'com')}/${jn('settings', '/', 'lim', 'its')}`;
const STRIPE_PAGE = `https://${jn('dash', 'board', '.', 'stripe', '.', 'com')}/${jn('acct', '/', 'x1')}`;
const WIDE_BILL = `https://${jn('claude', '．', 'ai')}/${SETTINGS_PAGE}`;
const ZW_BILL = `https://${jn('clau', '​', 'de', '.', 'ai')}/${SETTINGS_PAGE}`;
const MONEY = [jn('ver', 'cel'), 'domains', jn('b', 'uy'), jn('example', '.', 'com')].join(' ');
const MONEY_RUNNER = ['npx', jn('stri', 'pe'), 'payment_intents', jn('cre', 'ate')].join(' ');
const LOCAL_HOST = jn('example', '.', 'test');
const LOCAL_PAGE = `https://${LOCAL_HOST}/${jn('acc', 'ount')}`;
const PLAIN_PAGE = `https://${jn('example', '.', 'com')}/${jn('docs')}`;
const KEY = jn('sk', '_li', 've_', 'Zx81Qw52Er63Ty74Ui85Op96');
const CK = jn('cmd', 'key');
const CRED_LIST = [CK, '/list'].join(' ');
const PASS = jn('Hu', 'nter', '2', 'Pro', 'be', '77');   // a made-up password with no key shape, so the redactor keeps it

// ---- temp trees ----
let trees = 0;
// changes: { 'tools/lib/guard.mjs': text, or null to delete the file }
function makeTree(name, changes = {}) {
  const dir = path.join(TMP, `${String(++trees).padStart(2, '0')}-${name}`);
  const copy = (rel) => { const to = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(at(rel), to); };
  copy(HOOK_REL); copy(WORKER_REL);
  for (const f of LIB_FILES) copy(LIB(f));
  copy('config/guard-lists.json');
  copy('tools/settings.template.json');
  for (const [rel, text] of Object.entries(changes)) {
    const f = path.join(dir, ...rel.split('/'));
    if (text === null) fs.rmSync(f, { force: true });
    else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  }
  return dir;
}
const hookIn = (tree) => path.join(tree, ...HOOK_REL.split('/'));

// stub guard.mjs files (the decide contract: decide({ tool, input, ctx, modes }) -> { action, rule, reason, alternative })
const STUB = {
  allow: "export function decide() { return { action: 'allow', rule: null, reason: '', alternative: '' }; }\n",
  deny: "export function decide() { return { action: 'deny', rule: 'stub-rule', reason: 'the stub guard denies this call.', alternative: 'ask the stub.' }; }\n",
  pause: "export function decide() { return { action: 'pause-seat', rule: 'stub-hold', reason: 'the stub guard holds this run.', alternative: 'wait.' }; }\n",
  throwImport: "throw new Error('stub guard: failed at import');\nexport function decide() { return { action: 'allow' }; }\n",
  hangImport: "await new Promise(() => { setInterval(() => {}, 1000); });\nexport function decide() { return { action: 'allow' }; }\n",
  spinImport: "for (;;) {}\nexport function decide() { return { action: 'allow' }; }\n",
  throwDecide: "export function decide() { throw new Error('stub guard: failed in decide'); }\n",
  spinDecide: 'export function decide() { for (;;) {} }\n',
  hangDecide: 'export function decide() { return new Promise(() => { setInterval(() => {}, 1000); }); }\n',
  undefinedDecide: 'export function decide() { return undefined; }\n',
  badAction: "export function decide() { return { action: 'maybe', rule: 'x' }; }\n",
  noDecide: 'export const nothing = 1;\n',
  exitDecide: 'export function decide() { process.exit(0); }\n',
  noisyAllow: "export function decide() { console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } })); process.stdout.write('noise'); console.error('more noise'); return { action: 'allow' }; }\n",
  ctxEcho: "export function decide({ ctx }) { return { action: 'deny', rule: 'stub-ctx', reason: 'ctx=' + JSON.stringify(ctx) + ' end', alternative: '' }; }\n",
  keyDeny: () => `export function decide() { return { action: 'deny', rule: 'stub-key', reason: ${j(`the call holds ${KEY} in it.`)}, alternative: '' }; }\n`,
  modesEcho: "export function decide({ modes, ctx }) { return { action: 'deny', rule: 'stub-modes', reason: 'echo=' + JSON.stringify({ modes, session: ctx.session }) + ' end', alternative: '' }; }\n",
  credHold: "export function decide() { return { action: 'pause-seat', rule: 'credstore:probe', reason: 'the stub secrets hold.', alternative: 'leave it to the user.' }; }\n",
};
const THROWS = "throw new Error('stub module: failed at import');\n";
const SPINS = 'for (;;) {}\n';
// a stub guard-secrets.mjs whose secrets rule hits every call with a deny (so the worker goes on to decide)
const SECRETS_DENY = "export const judgesTool = () => true;\nexport const loadSecretsTable = () => ({ table: {} });\nexport function secretsCheck() { return { family: 'credstore', rule: 'credstore:probe-deny', action: 'deny', what: 'a stub secrets hit' }; }\n";
function filesUnder(dir) {
  const out = [];
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) out.push(...filesUnder(p)); else out.push(p); } } catch {}
  return out;
}
// how many files under a state folder hold s
const inState = (dir, s) => filesUnder(dir).filter((f) => read(f).includes(s)).length;
const hidePass = (s) => String(s).split(PASS).join('<PASS>');

// ---- running the hook ----
const OWN_VARS = /^(HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i;
const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWN_VARS.test(k)));
const KNOB = { HQ_GUARD_DEADLINE_MS: '1500' };
const call = (tool, input, extra = {}) => JSON.stringify({ session_id: 'test-session', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: TMP, ...extra });
const READ = (file) => call('Read', { file_path: file });
function runHook(tree, stdin, { env = {}, file = null, args = null, cwd = null, timeout = 60000 } = {}) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, args || [file || hookIn(tree)], { input: stdin, encoding: typeof stdin === 'string' ? 'utf8' : undefined, env: { ...BASE_ENV, ...env }, cwd: cwd || tree || TMP, timeout, windowsHide: true });
  const ms = Math.round(performance.now() - t0);
  const stdout = String(r.stdout ?? '');
  const stderr = String(r.stderr ?? '');
  let out = null;
  try { out = stdout.trim() ? JSON.parse(stdout) : null; } catch {}
  const o = out && typeof out === 'object' ? out.hookSpecificOutput : null;
  const jsonDeny = r.status === 0 && o?.hookEventName === 'PreToolUse' && o?.permissionDecision === 'deny' && typeof o?.permissionDecisionReason === 'string';
  const reason = jsonDeny ? o.permissionDecisionReason : r.status === 2 ? stderr.trim() : '';
  const rule = (/^Partwise guard: ([a-z0-9-]+):/.exec(reason) || [])[1] || null;
  const allowed = r.status === 0 && (!stdout.trim() || (!!o && o.permissionDecision === undefined));
  return { code: r.status, signal: r.signal, error: r.error?.code || null, stdout, stderr, out, ms, reason, rule, denied: jsonDeny || r.status === 2, allowed, context: o?.additionalContext ?? null };
}
const brief = (r) => j({ code: r.code, error: r.error, rule: r.rule, ms: r.ms, reason: r.reason.slice(0, 240), stdout: r.stdout.slice(0, 200), stderr: r.stderr.slice(0, 200) });
const okCode = (r) => r.code === 0 || r.code === 2;
function denied(name, r, rule) {
  const ruleOk = !rule || (rule instanceof RegExp ? rule.test(r.rule || '') : r.rule === rule);
  return check(name, r.denied && ruleOk && okCode(r), brief(r));
}
function allowed(name, r) { return check(name, r.allowed && r.stdout === '', brief(r)); }
// a timing check: one more measurement when the first run behaved but was slow; behaviour is checked on the first run only
function timing(name, first, again, behaved, maxMs) {
  let r = first;
  if (behaved(r) && r.ms > maxMs) { const r2 = again(); if (behaved(r2)) r = r2; }
  return check(name, behaved(r) && r.ms <= maxMs, `took ${r.ms} ms, limit ${maxMs} ms`);
}

const TEMPLATE_MS = (TEMPLATE.hooks?.PreToolUse?.[0]?.hooks?.[0]?.timeout ?? 0) * 1000;

// =====================================================================================================================
section('1. bad stdin is denied');
{
  const tree = makeTree('stdin', { 'tools/lib/guard.mjs': STUB.allow });
  const cases = [
    ['empty stdin', ''], ['blank stdin', '  \n\t  '], ['stdin that is not JSON', '{nope'], ['a JSON array', '[1,2]'], ['a JSON number', '42'],
    ['a JSON string', '"text"'], ['JSON null', 'null'], ['an object without tool_name', '{"tool_input":{}}'], ['a tool_name that is not a string', '{"tool_name":7,"tool_input":{}}'],
    ['an empty tool_name', '{"tool_name":"","tool_input":{}}'],
  ];
  for (const [name, stdin] of cases) denied(`${name} is denied (guard-input)`, runHook(tree, stdin), 'guard-input');
  const r = runHook(tree, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(READ(hookIn(tree)), 'utf16le')]));
  allowed('a UTF-16 hook input with a byte-order mark is read (allowed by the stub)', r);
  const ok = runHook(tree, READ(hookIn(tree)));
  allowed('control: a well-formed Read call is allowed by the allow stub, with nothing on stdout', ok);
  check('the hook input is read whole: a call larger than 1 MB is still decided', runHook(tree, call('Read', { file_path: hookIn(tree), pad: 'x'.repeat(1 << 20) })).allowed);
}

// =====================================================================================================================
section('2. a guard.mjs that fails, hangs or answers nothing valid is denied');
{
  const fast = [
    ['throws at import', STUB.throwImport, 'guard-error'],
    ['throws in decide()', STUB.throwDecide, 'guard-error'],
    ['returns undefined from decide()', STUB.undefinedDecide, 'guard-error'],
    ['returns an action that is not allow, deny or pause-seat', STUB.badAction, 'guard-error'],
    ['exports no decide()', STUB.noDecide, 'guard-error'],
    ['ends its thread in decide()', STUB.exitDecide, 'guard-error'],
    ['is missing', null, 'guard-error'],
  ];
  for (const [name, stub, rule] of fast) {
    const tree = makeTree(`guard-${rule}`, { 'tools/lib/guard.mjs': stub });
    denied(`a guard.mjs that ${name} is denied (${rule})`, runHook(tree, READ(hookIn(tree))), rule);
  }
  const noWorker = makeTree('no-worker', { 'tools/lib/guard.mjs': STUB.allow, [WORKER_REL]: null });
  denied('a missing guard worker is denied (guard-error)', runHook(noWorker, READ(hookIn(noWorker))), 'guard-error');

  const slow = [['hangs at import (an await that never settles)', STUB.hangImport], ['spins the CPU at import', STUB.spinImport], ['spins the CPU in decide()', STUB.spinDecide], ['hangs in decide() (a promise that never settles)', STUB.hangDecide]];
  for (const [name, stub] of slow) {
    const tree = makeTree('guard-timeout', { 'tools/lib/guard.mjs': stub });
    const run = () => runHook(tree, READ(hookIn(tree)), { env: KNOB });
    const r = run();
    denied(`a guard.mjs that ${name} is denied (guard-timeout)`, r, 'guard-timeout');
    check('... with the timeout advice in the reason', /not a refusal/.test(r.reason), brief(r));
    timing('... at the lowered deadline (1500 ms), well inside the template timeout', r, run, (x) => x.rule === 'guard-timeout' && x.ms >= 1400, 6500);
  }
  check('the hook deadline ends at least 5 s before the template timeout', hook.DEADLINE_MS > 0 && TEMPLATE_MS >= hook.DEADLINE_MS + 5000, j({ deadline: hook.DEADLINE_MS, template: TEMPLATE_MS }));
  check('HQ_GUARD_DEADLINE_MS may only lower the deadline', hook.deadlineFrom({ HQ_GUARD_DEADLINE_MS: '1500' }) === 1500
    && [String(hook.DEADLINE_MS + 1), '999999', 'abc', '0', '-5', '', undefined].every((v) => hook.deadlineFrom({ HQ_GUARD_DEADLINE_MS: v }) === hook.DEADLINE_MS));
  {
    const tree = makeTree('guard-default-deadline', { 'tools/lib/guard.mjs': STUB.spinDecide });
    const r = runHook(tree, READ(hookIn(tree)), { env: { HQ_GUARD_DEADLINE_MS: '999999' } });
    denied('a knob above the default does not raise it: a guard that spins is denied (guard-timeout)', r, 'guard-timeout');
    check('... at the default deadline, before the template timeout', r.ms >= hook.DEADLINE_MS - 1000 && r.ms < TEMPLATE_MS, `took ${r.ms} ms; deadline ${hook.DEADLINE_MS}, template ${TEMPLATE_MS}`);
  }
  const noisy = makeTree('guard-noisy', { 'tools/lib/guard.mjs': STUB.noisyAllow });
  allowed('what guard.mjs prints never reaches the hook\'s stdout (its allow stands, stdout empty)', runHook(noisy, READ(hookIn(noisy))));
  const deny = makeTree('guard-deny', { 'tools/lib/guard.mjs': STUB.deny });
  const d = runHook(deny, READ(hookIn(deny)));
  denied('a decide() deny is printed as the PreToolUse deny', d, 'stub-rule');
  check('... as "Partwise guard: <rule>: <reason> Allowed instead: <alt>", exit code 0', d.code === 0 && d.reason === 'Partwise guard: stub-rule: the stub guard denies this call. Allowed instead: ask the stub.', brief(d));
  const pause = makeTree('guard-pause', { 'tools/lib/guard.mjs': STUB.pause });
  denied('a decide() pause-seat is printed as the PreToolUse deny', runHook(pause, READ(hookIn(pause))), 'stub-hold');
}

// =====================================================================================================================
section('3. a hook crash is denied');
{
  // a copy of the hook with text put in at an anchor that appears exactly once
  function crashTree(name, anchor, add, stub = STUB.allow) {
    const n = HOOK_SRC.split(anchor).length - 1;
    if (!check(`anchor for "${name}" appears once in the hook`, n === 1, `found ${n} times: ${anchor}`)) return null;
    return makeTree(`crash-${name}`, { 'tools/lib/guard.mjs': stub, [HOOK_REL]: HOOK_SRC.replace(anchor, () => anchor + add) });
  }
  const MAIN = 'async function main() {';
  const crashes = [
    ['main throws', MAIN, " throw new Error('injected crash in main');"],
    ['a timer throws', MAIN, " setTimeout(() => { throw new Error('injected crash in a timer'); }, 0);"],
    ['an unhandled rejection', MAIN, " Promise.reject(new Error('injected rejection'));"],
    ['the answer handler throws', "w.on('message', (m) => {", " throw new Error('injected crash in the answer handler');"],
  ];
  for (const [name, anchor, add] of crashes) {
    const tree = crashTree(name, anchor, add);
    if (!tree) continue;
    const r = runHook(tree, READ(hookIn(tree)));
    denied(`a hook crash (${name}) is denied (guard-error)`, r, 'guard-error');
  }
  const outFails = crashTree('stdout fails', 'function writeAll(fd, text) {', " if (fd === 1) throw new Error('injected stdout failure');");
  if (outFails) {
    const r = runHook(outFails, '');
    check('a deny that cannot be written to stdout goes to stderr with exit code 2', r.code === 2 && r.stdout === '' && /^Partwise guard: guard-input: /.test(r.stderr.trim()), brief(r));
  }
  const denyFails = crashTree('deny path throws', 'function failClosed(rule, why, alt = FAIL_ALT, notes = null) {', " throw new Error('injected crash in the deny path');");
  if (denyFails) {
    const r = runHook(denyFails, '');
    check('a crash in the deny path itself still denies: exit code 2 with the guard reason on stderr', r.code === 2 && /^Partwise guard: guard-error: /.test(r.stderr.trim()), brief(r));
  }
}

// =====================================================================================================================
section('4. billing first');
{
  const spin = makeTree('billing-spin', { 'tools/lib/guard.mjs': STUB.spinImport });
  const run = () => runHook(spin, call('WebFetch', { url: BILL, prompt: 'read it' }));
  const r = run();
  denied('a billing page is denied while guard.mjs spins at import, default deadline (billing rule)', r, 'billing-billing-agent-app');
  check('... as a hold of the run, naming the page', /Billing hard stop/.test(r.reason) && /This run is held/.test(r.reason), brief(r));
  timing('... fast: decided before the guard worker starts (under 3 s)', r, run, (x) => x.rule === 'billing-billing-agent-app', 3000);

  const BROKEN_LISTS = { 'tools/lib/guard.mjs': STUB.throwImport, 'tools/lib/guard-lists.mjs': THROWS, 'config/guard-lists.json': '{ not json' };
  const MISSING_LISTS = { 'tools/lib/guard.mjs': null, 'tools/lib/guard-lists.mjs': null, 'config/guard-lists.json': null };
  for (const [label, changes] of [['broken', BROKEN_LISTS], ['missing', MISSING_LISTS]]) {
    const tree = makeTree(`billing-${label}`, changes);
    const cases = [
      ['WebFetch of a billing page', call('WebFetch', { url: BILL, prompt: 'p' }), 'billing-billing-agent-app'],
      ['a billing page in a shell command', call('Bash', { command: `curl -s "${BILL}"` }), 'billing-billing-agent-app'],
      ['a browser tool opening a billing page', call('mcp__playwright__browser_navigate', { url: BILL }), 'billing-billing-agent-app'],
      ['the console limits page', call('WebFetch', { url: CONSOLE_PAGE, prompt: 'p' }), 'billing-billing-agent-console'],
      ['a card payments dashboard page', call('WebFetch', { url: STRIPE_PAGE, prompt: 'p' }), 'billing-billing-stripe'],
      ['a billing host with a fullwidth dot', call('WebFetch', { url: WIDE_BILL, prompt: 'p' }), 'billing-billing-agent-app'],
      ['a billing host with a zero-width space', call('WebFetch', { url: ZW_BILL, prompt: 'p' }), 'billing-billing-agent-app'],
      ['a money command', call('Bash', { command: MONEY }), 'money-money-vercel-domain-buy'],
      ['a money command through a runner', call('PowerShell', { command: MONEY_RUNNER }), 'money-money-stripe-charge'],
    ];
    for (const [name, stdin, rule] of cases) denied(`${name} is denied with guard.mjs and the lists ${label} (${rule})`, runHook(tree, stdin), rule);
    denied(`any other call is denied with guard.mjs ${label} (guard-error)`, runHook(tree, call('WebFetch', { url: PLAIN_PAGE, prompt: 'p' })), 'guard-error');
  }
  const open = makeTree('billing-control', { 'tools/lib/guard.mjs': STUB.allow });
  allowed('control: a page that is not a billing page goes on to the guard (allowed by the stub)', runHook(open, call('WebFetch', { url: PLAIN_PAGE, prompt: 'p' })));
  allowed('control: a shell command naming no billing page or money command is allowed by the stub', runHook(open, call('Bash', { command: 'git status --short' })));
  const overlay = { version: 1, billing: { pages: [{ id: 'local-billing-example', domain: LOCAL_HOST.split('.'), sub: ['', 'www'], paths: 'any' }] } };
  const ov = makeTree('billing-overlay', { 'tools/lib/guard.mjs': STUB.allow, 'config/guard-lists.local.json': j(overlay) });
  denied('once the lists load, the local overlay\'s billing page is denied too (billingTable(loadGuardLists()))', runHook(ov, call('WebFetch', { url: LOCAL_PAGE, prompt: 'p' })), 'billing-local-billing-example');
  allowed('... and without the overlay the same page is not a billing page', runHook(open, call('WebFetch', { url: LOCAL_PAGE, prompt: 'p' })));
}

// =====================================================================================================================
section('5. no drift');
{
  const fb = j(hook.fallbackTable());
  const defaults = j(lists.billingTable(lists.loadGuardLists({ overlay: false })));
  check('the hook\'s fallback rows equal billingTable of the default lists (same rows, order and fields)', fb === defaults, `fallback ${fb.length} chars, defaults ${defaults.length} chars`);
  check('fallbackTable() gives a fresh copy each call', hook.fallbackTable() !== hook.fallbackTable() && j(hook.fallbackTable()) === fb);
  const BEGIN = '// ---- BEGIN shared billing matcher';
  const END = '// ---- END shared billing matcher ----';
  const block = (s) => { const a = s.indexOf(BEGIN); const b = s.indexOf(END); return a >= 0 && b > a ? s.slice(a, b + END.length) : null; };
  const mine = block(HOOK_SRC);
  const theirs = block(GUARD_SRC);
  check('the hook\'s shared billing matcher is a verbatim copy of guard.mjs\'s', !!mine && mine === theirs, mine ? `hook ${mine.length} chars, guard ${theirs?.length} chars` : 'no block in the hook');
  check('... and holds the whole matcher', !!mine && ['function compileTable', 'function hostsOf', 'const fold', 'function billingHit', 'function moneyIn', 'function hardStop', 'function formatGuardReason'].every((w) => mine.includes(w)));
  const imports = [...HOOK_SRC.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gm)].map((m) => m[1]);
  check('the hook imports node built-ins only', imports.length > 0 && imports.every((m) => m.startsWith('node:')), j(imports));
  check('the billing check runs before the guard worker starts', HOOK_SRC.indexOf('hardStop(tool, input, compileTable(fallbackTable()))') > 0 && HOOK_SRC.indexOf('hardStop(tool, input, compileTable(fallbackTable()))') < HOOK_SRC.indexOf('new Worker('));
  const domains = lists.billingTable(lists.loadGuardLists({ overlay: false })).billing.map((r) => r.domain);
  const named = domains.filter((d) => HOOK_SRC.toLowerCase().includes(d) || read(at(WORKER_REL)).toLowerCase().includes(d));
  check('the hook and its worker name no billing domain (the rows are built from pieces)', domains.length >= 5 && !named.length, j(named));
  check('the hook keeps the deny prefix "Partwise guard: "', hook.formatGuardReason({ rule: 'a:b', reason: 'r', alt: 'x' }) === 'Partwise guard: a-b: r Allowed instead: x');
  // one shared prefix: the hook (node built-ins only) defines GUARD_PREFIX once, and every module that writes or reads
  // the prefix imports it from the hook instead of spelling it out again
  const PREFIX_USERS = [LIB('guard.mjs'), LIB('flow/guard-end.mjs'), LIB('guard-installed.mjs')];
  const ownCopy = PREFIX_USERS.filter((rel) => { const s = lf(read(at(rel))); return !/^import \{ GUARD_PREFIX \} from '(?:\.\.\/)+hooks\/pretooluse-guard\.mjs';$/m.test(s) || /Partwise guard: '|'Partwise guard/.test(s); });
  check('one shared prefix: the hook exports GUARD_PREFIX ("Partwise guard: ") once; guard.mjs, flow/guard-end.mjs and guard-installed.mjs import it from the hook', hook.GUARD_PREFIX === 'Partwise guard: ' && HOOK_SRC.split("'Partwise guard: '").length === 2 && !ownCopy.length, j(ownCopy));
}

// =====================================================================================================================
section('6. the hook with the real modules');
{
  const real = makeTree('real');
  allowed('a Read of a file in the tree is allowed by the real guard, nothing on stdout', runHook(real, READ(hookIn(real))));
  const w = runHook(real, call('Write', { file_path: path.join(TMP, 'outside', 'x.txt'), content: 'x' }));
  denied('a write with no worktree or state folder is denied by decide (write-outside)', w, /^write-outside/);
  check('... with the "Partwise guard: " prefix and an alternative', /^Partwise guard: write-outside[a-z-]*: .+ Allowed instead: .+/.test(w.reason), brief(w));
  const brokenList = makeTree('real-broken-list', { 'config/guard-lists.json': '{ not json' });
  denied('a broken default list makes the real guard.mjs fail at import, so a plain Read is denied (guard-error)', runHook(brokenList, READ(hookIn(brokenList))), 'guard-error');
  denied('... while a billing page is still denied by the hook\'s own rows', runHook(brokenList, call('WebFetch', { url: BILL, prompt: 'p' })), 'billing-billing-agent-app');

  // the run's hook context reaches decide as ctx
  const echo = makeTree('ctx', { 'tools/lib/guard.mjs': STUB.ctxEcho });
  const state = path.join(TMP, 'state-ctx');
  const env = { HQ_SEAT: 'worker-7', HQ_TASK: '20261208-0000-abcd', HQ_PART: '2', HQ_ROLE: 'work', HQ_WORKTREE: echo, HQ_OUTPUTS: path.join(TMP, 'outputs'), HQ_ENV: state, HQ_PORTS: '7321,7322', HQ_PROJECT_ROOT: path.join(TMP, 'proj') };
  const c = runHook(echo, call('Read', { file_path: hookIn(echo) }, { cwd: echo }), { env });
  let ctx = null;
  try { ctx = JSON.parse(/ctx=(\{.*\}) end/.exec(c.reason)[1]); } catch {}
  check('decide gets the run\'s hook context: label, task, part, role, worktree, outputs, state folder, cwd, session, ports, project root hint',
    !!ctx && ctx.seat === 'worker-7' && ctx.task === '20261208-0000-abcd' && ctx.part === 2 && ctx.role === 'work' && ctx.worktree === echo && ctx.outputs === env.HQ_OUTPUTS
      && ctx.env === path.resolve(state) && ctx.cwd === echo && ctx.session === 'test-session' && ctx.ports === '7321,7322' && ctx.projectRootHint === env.HQ_PROJECT_ROOT && ctx.projectRoot === null, c.reason.slice(0, 600));
  const v = readLines(path.join(state, 'comms', 'violations.jsonl')).at(-1) || {};
  check('a deny writes one violations line: label, task, part, role, rule, tool, head, action, cmd, cwd, worktree, outputs',
    v.seat === 'worker-7' && v.task === '20261208-0000-abcd' && v.part === 2 && v.role === 'work' && v.rule === 'stub-ctx' && v.tool === 'Read' && typeof v.head === 'string' && v.action === 'deny' && typeof v.cmd === 'string' && v.cwd === echo && v.worktree === echo && v.outputs === env.HQ_OUTPUTS, j(v));
  check('... and one guard-deny event', readLines(path.join(state, 'runtime', 'events.jsonl')).some((e) => e.type === 'guard-deny' && e.seat === 'worker-7' && /stub-ctx/.test(e.text)));
  const noEnv = runHook(echo, READ(hookIn(echo)));
  let ctx2 = null;
  try { ctx2 = JSON.parse(/ctx=(\{.*\}) end/.exec(noEnv.reason)[1]); } catch {}
  check('without the hook-context variables the hook still decides, with ctx.env null', !!ctx2 && ctx2.env === null && ctx2.seat === null && ctx2.worktree === null, noEnv.reason.slice(0, 300));

  // modes from <state>/runtime/modes.json and the payload's session_id reach decide as they are, or as null
  {
    const mt = makeTree('modes', { 'tools/lib/guard.mjs': STUB.modesEcho });
    const ms = path.join(TMP, 'state-modes');
    const mf = path.join(ms, 'runtime', 'modes.json');
    fs.mkdirSync(path.dirname(mf), { recursive: true });
    const echoOf = (r) => { try { return JSON.parse(/echo=(\{.*\}) end/.exec(r.reason)[1]); } catch { return null; } };
    const echo2 = (stdin, e = { HQ_ENV: ms }) => echoOf(runHook(mt, stdin, { env: e }));
    const modes = { version: 4, focus: 'tests', parts: { 3: 'quiet' } };
    fs.writeFileSync(mf, j(modes));
    const m1 = echo2(READ(hookIn(mt)));
    check('decide gets <state>/runtime/modes.json as modes, and the payload\'s session_id as ctx.session', !!m1 && j(m1.modes) === j(modes) && m1.session === 'test-session', j(m1));
    const nulls = [['not JSON', '{ nope'], ['a JSON array', '[1,2]'], ['JSON null', 'null'], ['a JSON number', '7']].map(([name, text]) => { fs.writeFileSync(mf, text); return [name, echo2(READ(hookIn(mt)))]; });
    check('... modes null when modes.json is not JSON, an array, null or a number', nulls.every(([, e]) => !!e && e.modes === null), j(nulls));
    fs.rmSync(mf);
    const gone = [echo2(READ(hookIn(mt))), echo2(READ(hookIn(mt)), {})];
    check('... and null when modes.json is missing or the run has no state folder', gone.every((e) => !!e && e.modes === null), j(gone));
    const sessions = [42, { id: 'x' }, ['a'], null, true].map((s) => echo2(call('Read', { file_path: hookIn(mt) }, { session_id: s })));
    check('a session_id that is not a string reaches decide as null', sessions.every((e) => !!e && e.session === null), j(sessions));
  }

  const slowState = path.join(TMP, 'state-timeout');
  const spinTree = makeTree('timeout-log', { 'tools/lib/guard.mjs': STUB.spinDecide });
  runHook(spinTree, READ(hookIn(spinTree)), { env: { ...KNOB, HQ_ENV: slowState, HQ_SEAT: 'worker-7', HQ_TASK: '20261208-0000-abcd', HQ_PART: '1' } });
  const row = readLines(path.join(slowState, 'runtime', 'guard-timeouts.jsonl')).at(-1) || {};
  check('a guard-timeout writes one guard-timeouts row (label, task, part, tool, outcome denied, ms)', row.seat === 'worker-7' && row.task === '20261208-0000-abcd' && row.part === 1 && row.tool === 'Read' && row.outcome === 'denied' && Number.isFinite(row.ms), j(row));
  check('... and a high guard-error event', readLines(path.join(slowState, 'runtime', 'events.jsonl')).some((e) => e.type === 'guard-error' && e.level === 'high'));

  // events go through runtime-bounds appendEvent: time first and later than the file's last line, rotation at 5 MB
  {
    const evTree = makeTree('events', { 'tools/lib/guard.mjs': STUB.deny });
    const evState = path.join(TMP, 'state-events');
    const evFile = path.join(evState, 'runtime', 'events.jsonl');
    const evEnv = { HQ_ENV: evState, HQ_SEAT: 'worker-7' };
    fs.mkdirSync(path.dirname(evFile), { recursive: true });
    const future = new Date(Date.now() + 3600e3).toISOString();
    fs.writeFileSync(evFile, `${j({ time: future, type: 'filler', level: 'info', text: 'a line an hour ahead' })}\n`);
    runHook(evTree, READ(hookIn(evTree)), { env: evEnv });
    const last = readLines(evFile).at(-1) || {};
    check('hook events go through runtime-bounds appendEvent: time first, later than the file\'s last line', last.type === 'guard-deny' && Object.keys(last)[0] === 'time' && Date.parse(last.time) > Date.parse(future), j(last));
    const filler = `${j({ time: new Date(0).toISOString(), type: 'filler', level: 'info', text: 'x'.repeat(1000) })}\n`;
    fs.writeFileSync(evFile, filler.repeat(Math.ceil((5 * 1024 * 1024) / filler.length) + 1));
    runHook(evTree, READ(hookIn(evTree)), { env: evEnv });
    const dir = path.dirname(evFile);
    const rotated = fs.readdirSync(dir).filter((f) => /^events-\d{4}-\d{2}-\d{2}(?:-\d+)?\.jsonl$/.test(f));
    const fresh = readLines(evFile);
    check('... and an events file of 5 MB or more is rotated before the line is written', rotated.length === 1 && fs.statSync(path.join(dir, rotated[0])).size >= 5 * 1024 * 1024 && fresh.length === 1 && fresh[0].type === 'guard-deny', j({ rotated, lines: fresh.length }));
    const nbTree = makeTree('events-broken', { 'tools/lib/guard.mjs': STUB.deny, 'tools/lib/runtime-bounds.mjs': THROWS });
    const nbState = path.join(TMP, 'state-events-broken');
    const nb = runHook(nbTree, READ(hookIn(nbTree)), { env: { ...evEnv, HQ_ENV: nbState } });
    check('with runtime-bounds.mjs broken the deny stands and its event is appended as it is', nb.denied && nb.rule === 'stub-rule' && readLines(path.join(nbState, 'runtime', 'events.jsonl')).some((e) => e.type === 'guard-deny' && Object.keys(e)[0] === 'time'), brief(nb));
    const sbTree = makeTree('events-spin', { 'tools/lib/guard.mjs': STUB.deny, 'tools/lib/runtime-bounds.mjs': SPINS });
    const sbState = path.join(TMP, 'state-events-spin');
    const sbRun = () => runHook(sbTree, READ(hookIn(sbTree)), { env: { ...evEnv, HQ_ENV: sbState } });
    const sb = sbRun();
    check('with runtime-bounds.mjs spinning at load the deny stands and its event is still written', sb.denied && sb.rule === 'stub-rule' && readLines(path.join(sbState, 'runtime', 'events.jsonl')).some((e) => e.type === 'guard-deny'), brief(sb));
    timing('... within the load limit (under 6 s)', sb, sbRun, (x) => x.denied && x.rule === 'stub-rule', 6000);
  }

  // the redactor
  const keyTree = makeTree('redact', { 'tools/lib/guard.mjs': STUB.keyDeny() });
  const keyState = path.join(TMP, 'state-redact');
  const k = runHook(keyTree, call('Bash', { command: `echo ${KEY}` }), { env: { HQ_ENV: keyState, HQ_SEAT: 'worker-7' } });
  check('a key shape in a deny reason is masked in the printed reason', k.denied && k.rule === 'stub-key' && !k.stdout.includes(KEY) && !k.stdout.includes(KEY.slice(-12)), brief(k));
  const kv = read(path.join(keyState, 'comms', 'violations.jsonl'));
  check('... and in the violations line (head and cmd)', kv.length > 0 && !kv.includes(KEY) && !kv.includes(KEY.slice(-12)));
  const noRedact = makeTree('redact-broken', { 'tools/lib/guard.mjs': STUB.allow, 'tools/lib/redact.mjs': THROWS });
  const nr = runHook(noRedact, call('WebFetch', { url: BILL, prompt: 'p' }));
  denied('with redact.mjs broken a billing page is still denied', nr, 'billing-billing-agent-app');
  check('... and the call text is withheld from the reason, never printed as it is', /\[call text withheld/.test(nr.reason) && !nr.reason.includes(SETTINGS_PAGE), brief(nr));
  const spinRedact = makeTree('redact-spin', { 'tools/lib/guard.mjs': STUB.allow, 'tools/lib/redact.mjs': SPINS });
  const sr = () => runHook(spinRedact, call('WebFetch', { url: BILL, prompt: 'p' }));
  const s1 = sr();
  denied('with redact.mjs spinning at load a billing page is still denied, the call text withheld', s1, 'billing-billing-agent-app');
  timing('... within the redactor\'s time limit (under 6 s)', s1, sr, (x) => x.rule === 'billing-billing-agent-app' && /\[call text withheld/.test(x.reason), 6000);

  // the secrets rule
  const realSecrets = makeTree('secrets', { 'tools/lib/guard.mjs': STUB.allow });
  denied('a saved-password tool is blocked by the secrets rule while decide allows (credstore)', runHook(realSecrets, call('Bash', { command: CRED_LIST })), /^credstore-/);
  const noSecrets = makeTree('secrets-broken', { 'tools/lib/guard.mjs': STUB.allow, 'tools/lib/guard-secrets.mjs': THROWS });
  const ns = runHook(noSecrets, call('Bash', { command: CRED_LIST }));
  denied('with guard-secrets.mjs broken its clearest forms are still blocked (credstore-unavailable)', ns, 'credstore-unavailable');
  allowed('... and a plain command still goes through', runHook(noSecrets, call('Bash', { command: 'git status --short' })));
  const secretsThenDeny = makeTree('secrets-deny', { 'tools/lib/guard.mjs': STUB.deny });
  const sd = runHook(secretsThenDeny, call('Bash', { command: `${jn('cmd', 'key')} /list:example` }));
  check('a secrets hit and a decide block: one of the two blocks the call', sd.denied && okCode(sd), brief(sd));

  // a password typed as an argument, for a call the secrets rule hit: masked in the decision, violations and events
  {
    const red = await import(pathToFileURL(at(LIB('redact.mjs'))).href);
    const forms = [[`tool /generic:h /user:u /pass:${PASS}`, '/pass:'], [`tool /add:h /user:u -p ${PASS}`, '-p ']];
    const NESTED = { args: ['login', '-p', PASS], opts: { line: `--password=${PASS}` } };
    const spawned = [...forms.map(([c]) => c), j(NESTED), `${CK} /generic:h /user:u /pass:${PASS}`, `${CK} /add:h /user:u /pass:${PASS}`, `tool -p ${PASS}`, `tool --password ${PASS}`, `tool /user:u /pass:${PASS}`];
    const kept = spawned.filter((c) => red.redactText(c).includes(PASS) && red.redactCut(c, 4000).includes(PASS));
    check('control: the redactor alone keeps the password in every form below, so the hook\'s own mask is what hides it', kept.length === spawned.length, `${kept.length} of ${spawned.length}`);
    const hEnv = { HQ_SEAT: 'worker-7', HQ_TASK: '20261208-0000-abcd', HQ_PART: '1' };
    const lastViolation = (state) => readLines(path.join(state, 'comms', 'violations.jsonl')).at(-1) || {};

    // a credstore hold from decide, the two forms checked in the log files
    const holdTree = makeTree('cred-hold', { 'tools/lib/guard.mjs': STUB.credHold });
    const holdState = path.join(TMP, 'state-cred-hold');
    for (const [cmd, flag] of forms) {
      const r = runHook(holdTree, call('Bash', { command: cmd }), { env: { ...hEnv, HQ_ENV: holdState } });
      denied(`a credstore hold of a command with "${flag.trim()}<password>" is denied (credstore-probe)`, r, 'credstore-probe');
      check('... the password is not in the printed decision', !r.stdout.includes(PASS) && !r.stderr.includes(PASS), hidePass(brief(r)));
      const v = lastViolation(holdState);
      check('... its violations line masks it in head and cmd', v.rule === 'credstore:probe' && String(v.head).includes(`${flag}<redacted>`) && String(v.cmd).includes(`${flag}<redacted>`), hidePass(j(v)));
    }
    const nested = runHook(holdTree, call('mcp__probe__run', NESTED), { env: { ...hEnv, HQ_ENV: holdState } });
    const nv = lastViolation(holdState);
    check('a credstore hold of a tool whose input nests the password (an argv list, an object) masks it in its violations line too', nested.denied && nested.rule === 'credstore-probe' && !nested.stdout.includes(PASS)
      && nv.tool === 'mcp__probe__run' && !j(nv).includes(PASS) && String(nv.cmd).includes('<redacted>'), hidePass(j(nv)));
    const holdEvents = readLines(path.join(holdState, 'runtime', 'events.jsonl'));
    check('... the password is in no file of the state folder (violations, events), and each hold has its event', inState(holdState, PASS) === 0 && holdEvents.filter((e) => e.type === 'guard-pause-seat').length === forms.length + 1, j({ files: inState(holdState, PASS), events: holdEvents.length }));

    // the real secrets rule holds a saved-password tool given a password
    const realTree = makeTree('cred-real', { 'tools/lib/guard.mjs': STUB.allow });
    const realState = path.join(TMP, 'state-cred-real');
    const rr = runHook(realTree, call('Bash', { command: `${CK} /generic:h /user:u /pass:${PASS}` }), { env: { ...hEnv, HQ_ENV: realState } });
    denied('the real secrets rule holds a saved-password tool given a password (credstore)', rr, /^credstore-/);
    check('... with the password in neither the decision nor any file of the state folder', !rr.stdout.includes(PASS) && inState(realState, PASS) === 0 && String(lastViolation(realState).cmd).includes('/pass:<redacted>'), hidePass(j(lastViolation(realState))));
    const fbState = path.join(TMP, 'state-cred-fallback');
    const fb = runHook(noSecrets, call('Bash', { command: `${CK} /add:h /user:u /pass:${PASS}` }), { env: { ...hEnv, HQ_ENV: fbState } });
    denied('with guard-secrets.mjs broken the same call is denied (credstore-unavailable)', fb, 'credstore-unavailable');
    check('... with the password masked as well', !fb.stdout.includes(PASS) && inState(fbState, PASS) === 0 && String(lastViolation(fbState).cmd).includes('/pass:<redacted>'), hidePass(j(lastViolation(fbState))));

    // the secrets rule hit, then something else decides: the worker's early secretHit note masks it too
    const sdTree = makeTree('cred-decide', { 'tools/lib/guard.mjs': STUB.deny, 'tools/lib/guard-secrets.mjs': SECRETS_DENY });
    const sdState = path.join(TMP, 'state-cred-decide');
    const dr = runHook(sdTree, call('Bash', { command: `tool -p ${PASS}` }), { env: { ...hEnv, HQ_ENV: sdState } });
    denied('a secrets hit, then decide\'s own deny: decide\'s block stands (stub-rule)', dr, 'stub-rule');
    check('... with the password masked in the decision, violations and events', !dr.stdout.includes(PASS) && inState(sdState, PASS) === 0 && String(lastViolation(sdState).cmd).includes('-p <redacted>'), hidePass(j(lastViolation(sdState))));
    const stTree = makeTree('cred-timeout', { 'tools/lib/guard.mjs': STUB.spinDecide, 'tools/lib/guard-secrets.mjs': SECRETS_DENY });
    const stState = path.join(TMP, 'state-cred-timeout');
    const tr = runHook(stTree, call('Bash', { command: `tool --password ${PASS}` }), { env: { ...hEnv, ...KNOB, HQ_ENV: stState } });
    denied('a secrets hit, then a decide that spins: denied at the deadline (guard-timeout)', tr, 'guard-timeout');
    check('... with the password masked in its violations line and events', !tr.stdout.includes(PASS) && inState(stState, PASS) === 0 && String(lastViolation(stState).cmd).includes('--password <redacted>'), hidePass(j(lastViolation(stState))));
    const ctTree = makeTree('cred-throw', { 'tools/lib/guard.mjs': STUB.throwDecide, 'tools/lib/guard-secrets.mjs': SECRETS_DENY });
    const ctState = path.join(TMP, 'state-cred-throw');
    const ct = runHook(ctTree, call('Bash', { command: `tool /user:u /pass:${PASS}` }), { env: { ...hEnv, HQ_ENV: ctState } });
    denied('a secrets hit, then a decide that throws: the secrets hit blocks (credstore-probe-deny)', ct, 'credstore-probe-deny');
    check('... with the password masked', !ct.stdout.includes(PASS) && inState(ctState, PASS) === 0 && String(lastViolation(ctState).cmd).includes('/pass:<redacted>'), hidePass(j(lastViolation(ctState))));

    // control: no secrets hit, so the command is logged as it is and can be replayed
    const plainTree = makeTree('cred-control', { 'tools/lib/guard.mjs': STUB.deny });
    const plainState = path.join(TMP, 'state-cred-control');
    const pr = runHook(plainTree, call('Bash', { command: 'mkdir -p build-out' }), { env: { ...hEnv, HQ_ENV: plainState } });
    check('control: a deny with no secrets hit logs its command as it is', pr.denied && pr.rule === 'stub-rule' && lastViolation(plainState).cmd === 'mkdir -p build-out', j(lastViolation(plainState)));

    // the mask itself
    const cases = [
      [`/pass:${PASS}`, '/pass:<redacted>'], [`/password:${PASS}`, '/password:<redacted>'], [`-p ${PASS}`, '-p <redacted>'], [`-p=${PASS}`, '-p=<redacted>'],
      [`--password ${PASS}`, '--password <redacted>'], [`--password=${PASS}`, '--password=<redacted>'], [`-Password "${PASS} two"`, '-Password <redacted>'],
      [`-p '${PASS} two'`, '-p <redacted>'], [`-secureString ${PASS}`, '-secureString <redacted>'],
    ];
    const bad = cases.filter(([s, want]) => hook.credMask(`tool ${s} next`) !== `tool ${want} next`);
    check('credMask masks each password form and keeps the text around it', !bad.length, hidePass(j(bad.map(([s]) => hook.credMask(`tool ${s} next`)))));
    check('... and masking twice changes nothing', cases.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
    const deep = { args: ['run', `/pass:${PASS}`, '--password', PASS], opts: { env: [{ v: `-p ${PASS}` }] }, n: 3, ok: true, none: null };
    const dl = hook.credLogged(deep);
    check('credLogged masks every string at any depth, the value after a password flag in a list too, and keeps the rest', !j(dl).includes(PASS) && dl.n === 3 && dl.ok === true && dl.none === null && dl.args[0] === 'run' && dl.args[2] === '--password' && j(deep).includes(PASS), hidePass(j(dl)));
    let nest = `/pass:${PASS}`;
    for (let i = 0; i < 12; i++) nest = { x: nest };
    check('... and withholds a value nested deeper than it reads', !j(hook.credLogged(nest)).includes(PASS) && j(hook.credLogged(nest)).includes('withheld'));
  }

  // the inbox context of an allowed call
  const inboxTree = makeTree('inbox', { 'tools/lib/guard.mjs': STUB.allow });
  const inboxState = path.join(TMP, 'state-inbox');
  const box = path.join(inboxState, 'tasks', '20261208-0000-abcd', 'parts', '1', 'inbox.jsonl');
  fs.mkdirSync(path.dirname(box), { recursive: true });
  fs.writeFileSync(box, `${j({ time: new Date().toISOString(), from: 'main', to: null, text: 'please also run the lint step', kind: 'say' })}\n`);
  const ienv = { HQ_ENV: inboxState, HQ_TASK: '20261208-0000-abcd', HQ_PART: '1', HQ_ROLE: 'work', HQ_SEAT: 'worker-7' };
  const i1 = runHook(inboxTree, READ(hookIn(inboxTree)), { env: ienv });
  check('an allowed call carries the part\'s unread message as additional context, with no decision', i1.code === 0 && typeof i1.context === 'string' && /Partwise messages: .*please also run the lint step/.test(i1.context) && i1.out?.hookSpecificOutput?.permissionDecision === undefined, brief(i1));
  const i2 = runHook(inboxTree, READ(hookIn(inboxTree)), { env: ienv });
  allowed('... once: the next call prints nothing', i2);
  fs.appendFileSync(box, `${j({ time: new Date().toISOString(), from: 'main', to: null, text: 'second note', kind: 'say' })}\n`);
  allowed('a critic run gets no inbox context', runHook(inboxTree, READ(hookIn(inboxTree)), { env: { ...ienv, HQ_ROLE: 'critic' } }));

  // ctx.projectRoot from a worktree's .git file
  const main = path.join(TMP, 'repo-main');
  const wt = path.join(TMP, 'repo-wt');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt1'), { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${toSlash(path.join(main, '.git', 'worktrees', 'wt1'))}\n`);
  const half = worker.projectRootsOf(wt);
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt1', 'gitdir'), `${toSlash(path.join(wt, '.git'))}\n`);
  const full = worker.projectRootsOf(wt);
  check('projectRootsOf: the main checkout from the .git file, checked only when git\'s own record agrees', half.root === main && half.checked === null && full.root === main && full.checked === main && worker.projectRootsOf(null).root === null, j({ half, full }));
}

// =====================================================================================================================
section('7. import-safe');
{
  const importer = path.join(TMP, 'importer.mjs');
  fs.writeFileSync(importer, [
    "const s = process.stdin;",
    "const count = () => s.listenerCount('data') + s.listenerCount('end') + s.listenerCount('readable');",
    'const base = count();',
    'const m = await import(process.argv[2]);',
    "process.stderr.write(`IMPORT ${count() > base ? 'STDIN' : 'OK'} ${Object.keys(m).length}\\n`);",
    's.destroy();',
  ].join('\n'));
  for (const rel of [HOOK_REL, WORKER_REL, LIB('guard.mjs'), LIB('guard-installed.mjs')]) {
    const r = spawnSync(process.execPath, [importer, pathToFileURL(at(rel)).href], { input: '', encoding: 'utf8', env: BASE_ENV, cwd: TMP, timeout: 15000, windowsHide: true });
    check(`a plain dynamic import of ${rel} runs nothing (no stdin read, no output, no exit, no hang)`, r.status === 0 && !r.error && r.stdout === '' && /IMPORT OK \d+/.test(r.stderr), j({ code: r.status, error: r.error?.code, stdout: String(r.stdout).slice(0, 160), stderr: String(r.stderr).slice(0, 200) }));
  }
  check('in this test process the hook\'s entry check says no', hook.isEntry() === false);
  const evalCode = "const { pathToFileURL } = await import('node:url'); await import(pathToFileURL(process.argv[1]).href); process.stderr.write('EVAL OK\\n');";
  const ev = spawnSync(process.execPath, ['--input-type=module', '-e', evalCode, at(HOOK_REL)], { input: '', encoding: 'utf8', env: BASE_ENV, cwd: TMP, timeout: 15000, windowsHide: true });
  check('eval mode (node -e) with the hook\'s path as an argument runs nothing', ev.status === 0 && ev.stdout === '' && /EVAL OK/.test(ev.stderr), j({ code: ev.status, stdout: String(ev.stdout).slice(0, 160), stderr: String(ev.stderr).slice(0, 200) }));
  const tree = makeTree('entry', { 'tools/lib/guard.mjs': STUB.allow });
  // folder and file name in another case; the extension stays lower case, since node reads only ".mjs" as a module
  const upper = path.join(tree, 'TOOLS', 'HOOKS', 'PreToolUse-GUARD.mjs');
  if (fs.existsSync(upper)) denied('a spawn by a different-case path still decides (bad stdin denied)', runHook(tree, '', { file: upper }), 'guard-input');
  else note('different-case spawn skipped: this file system is case-sensitive');
  denied('a spawn by a relative path still decides', runHook(tree, '', { args: [HOOK_REL], cwd: tree }), 'guard-input');
}

// =====================================================================================================================
section('8. the template and guard-installed.mjs');
{
  inst.clearInstallCache();
  const groups = TEMPLATE.hooks?.PreToolUse;
  const h = groups?.[0]?.hooks?.[0];
  // Claude Code's documented hook schema only (type, command, timeout); the old exec-form args and
  // onFailure are gone, so the check reads the one command string instead of args
  check('the template holds only the PreToolUse guard hook, in the documented schema: type, command and timeout', j(Object.keys(TEMPLATE)) === j(['hooks']) && j(Object.keys(TEMPLATE.hooks)) === j(['PreToolUse']) && groups.length === 1 && groups[0].matcher === '*' && groups[0].hooks.length === 1
    && j(Object.keys(groups[0]).sort()) === j(['hooks', 'matcher']) && j(Object.keys(h).sort()) === j(['command', 'timeout', 'type'])
    && h.type === 'command' && h.command === 'node "<partwise-dir>/tools/hooks/pretooluse-guard.mjs"' && h.timeout === 30 && h.args === undefined && h.onFailure === undefined, j(TEMPLATE));
  check('... its timeout (s) leaves the hook\'s own deadline room: 20 s deadline, 30 s timeout, the install check\'s floor between them', hook.DEADLINE_MS === 20000 && inst.GUARD_DEADLINE_S * 1000 === hook.DEADLINE_MS && inst.MIN_TIMEOUT_S > inst.GUARD_DEADLINE_S && h.timeout >= inst.MIN_TIMEOUT_S, j({ deadline: hook.DEADLINE_MS, min: inst.MIN_TIMEOUT_S, timeout: h.timeout }));
  const strings = [];
  (function walk(v) { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(TEMPLATE);
  check('... and placeholders, never a real path', strings.every((s) => (s.match(/<[^>]*>/g) || []).every((p) => p === '<partwise-dir>') && !/^[a-z]:[\\/]|^[\\/]|\\/i.test(s)), j(strings));

  const tree = makeTree('install');
  const state = path.join(TMP, 'state-install');
  const file = inst.renderRunSettings({ root: tree, stateDir: state });
  const rendered = JSON.parse(read(file));
  check('renderRunSettings: an absolute path with forward slashes under <state>/runtime', path.isAbsolute(file) && !file.includes('\\') && file === toSlash(path.join(state, 'runtime', 'run-settings.json')), file);
  check('... the placeholder replaced by the root in forward slashes inside the quotes, nothing else left', rendered.hooks.PreToolUse[0].hooks[0].command === `node "${toSlash(tree)}/tools/hooks/pretooluse-guard.mjs"` && !read(file).includes('<') && !read(file).replace(/\\"/g, '').includes('\\'), read(file).slice(0, 300));
  const m1 = fs.statSync(file).mtimeMs;
  inst.renderRunSettings({ root: tree, stateDir: state });
  check('... written only when its text changes', fs.statSync(file).mtimeMs === m1);
  let threw = '';
  try { inst.renderRunSettings({ root: 'relative/tree', stateDir: state }); } catch (e) { threw = e.message; }
  check('... a relative root throws', /absolute/.test(threw), threw);
  threw = '';
  try { inst.renderRunSettings({ root: tree, stateDir: 'relative/state' }); } catch (e) { threw = e.message; }
  check('... a relative state folder throws', /absolute/.test(threw), threw);
  const odd = makeTree('install-placeholder');
  fs.writeFileSync(path.join(odd, 'tools', 'settings.template.json'), read(path.join(odd, 'tools', 'settings.template.json')).replace('"timeout"', '"note": "<state-dir>", "timeout"'));
  threw = '';
  try { inst.renderRunSettings({ root: odd, stateDir: path.join(TMP, 'state-odd') }); } catch (e) { threw = e.message; }
  check('... a placeholder it does not fill throws', /<state-dir>/.test(threw), threw);

  const g = inst.guardHookInstalled(rendered, tree, { stateDir: state });
  check('guardHookInstalled reads the rendered template as ok (found, probe passed)', g.ok === true && g.found === true && g.reason === '', j(g));
  const variant = (fn) => { const s = JSON.parse(j(rendered)); fn(s); return inst.guardHookInstalled(s, tree, { stateDir: state }); };
  const own = `${toSlash(tree)}/tools/hooks/pretooluse-guard.mjs`;
  const neg = [
    ['no settings', inst.guardHookInstalled(null, tree, { stateDir: state })],
    ['disableAllHooks', variant((s) => { s.disableAllHooks = true; })],
    ['a matcher that does not cover every tool', variant((s) => { s.hooks.PreToolUse[0].matcher = 'Bash'; })],
    ['a relative script path', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = 'node "tools/hooks/pretooluse-guard.mjs"'; })],
    ['a shell line around it', variant((s) => { const x = s.hooks.PreToolUse[0].hooks[0]; x.command = `${x.command} || exit 0`; })],
    ['another checkout\'s guard', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node "${toSlash(path.join(TMP, 'other'))}/tools/hooks/pretooluse-guard.mjs"`; })],
    // shapes the CLI would not run as the guard, or could end before the hook's own deadline
    ['the old exec form (command node plus args, not in the hook schema)', variant((s) => { const x = s.hooks.PreToolUse[0].hooks[0]; x.command = 'node'; x.args = [own]; })],
    ['a timeout under the hook\'s own deadline', variant((s) => { s.hooks.PreToolUse[0].hooks[0].timeout = 10; })],
    ['a timeout that is not a number', variant((s) => { s.hooks.PreToolUse[0].hooks[0].timeout = '30'; })],
    ['single quotes around the path (cmd.exe keeps them)', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node '${own}'`; })],
    ['a variable in the line', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node "$${'ZQ'}${own}"`; })],
    ['backslashes in the path', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node "${own.split('/').join('\\')}"`; })],
    ['a quote glued to a word', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node "${own}"x`; })],
    ['a second program after the path', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node "${own}" zq`; })],
  ];
  for (const [name, r] of neg) check(`guardHookInstalled: ${name} is not ok, with a reason`, r.ok === false && r.found === false && typeof r.reason === 'string' && r.reason.length > 10 && !/\n/.test(r.reason), j(r));
  const negBy = Object.fromEntries(neg);
  check('... the exec form says why: args is not in the hook schema', /uses args/.test(negBy['the old exec form (command node plus args, not in the hook schema)'].reason), negBy['the old exec form (command node plus args, not in the hook schema)'].reason);
  check('... a short timeout says why: the deadline', /timeout under 25 s/.test(negBy['a timeout under the hook\'s own deadline'].reason), negBy['a timeout under the hook\'s own deadline'].reason);
  // the exec form counted before; it no longer does: the CLI ignores args and runs node alone
  check('... one command string counts: double-quoted, bare, with no timeout (the CLI default) or a longer one', variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node ${own}`; }).ok === true
    && variant((s) => { delete s.hooks.PreToolUse[0].hooks[0].timeout; }).ok === true && variant((s) => { s.hooks.PreToolUse[0].hooks[0].timeout = 60; }).ok === true
    && variant((s) => { s.hooks.PreToolUse[0].hooks[0].command = `node.exe   "${own}"  `; }).ok === true);

  const c1 = inst.installCheck({ root: tree, stateDir: state });
  check('installCheck: ok for a tree whose template, hook and guard load', c1.ok === true && c1.reason === '', j(c1));
  check('... cached by mtimes and sizes (the same result object while nothing changed)', inst.installCheck({ root: tree, stateDir: state }) === c1);
  const args = inst.runSettingsArgs({ root: tree, stateDir: state });
  check('runSettingsArgs: --settings and the rendered file', j(args) === j(['--settings', file]), j(args));
  // a root holding a space, & and ' renders exactly inside the quotes and passes the check
  const spaced = makeTree("install root & it's");
  const spacedState = path.join(TMP, 'state-spaced');
  const spacedFile = inst.renderRunSettings({ root: spaced, stateDir: spacedState });
  const spacedHook = JSON.parse(read(spacedFile)).hooks.PreToolUse[0].hooks[0];
  check('a root holding a space, & and \' renders exactly: node "<root>/tools/hooks/pretooluse-guard.mjs"', spacedHook.command === `node "${toSlash(spaced)}/tools/hooks/pretooluse-guard.mjs"` && /[ &']/.test(toSlash(spaced)), spacedHook.command);
  const spacedCheck = inst.installCheck({ root: spaced, stateDir: spacedState });
  check('... and installCheck passes it (found, both probe calls right)', spacedCheck.ok === true, j(spacedCheck));
  for (const ch of ['%', '$', '`']) {
    let err = '';
    try { inst.renderRunSettings({ root: path.join(TMP, `zq${ch}root`), stateDir: spacedState }); } catch (e) { err = e.message; }
    check(`... a root holding ${ch} throws (a hook command cannot quote it in both cmd.exe and bash)`, /cannot quote/.test(err), err);
  }

  const fails = [
    ['a missing script', { root: makeTree('install-missing', { [HOOK_REL]: null }) }, /missing|no PreToolUse hook/],
    ['a relative root', { root: 'relative/tree' }, /absolute/],
    ['a relative script path in the template', { root: (() => { const t = makeTree('install-relative'); const f = path.join(t, 'tools', 'settings.template.json'); fs.writeFileSync(f, read(f).replace('<partwise-dir>/tools', 'tools')); return t; })() }, /one absolute path/],
    ['a broken guard.mjs', { root: makeTree('install-broken-guard', { 'tools/lib/guard.mjs': STUB.throwImport }) }, /denied its probe call|rules failed/],
    ['a hook that does not parse', { root: makeTree('install-syntax', { [HOOK_REL]: `${HOOK_SRC}\n}}}\n` }) }, /does not load/],
    // the probe proves both sides, so a hook that allows everything fails
    ['a do-nothing hook (exits 0, prints nothing)', { root: makeTree('install-noop', { [HOOK_REL]: 'process.stdin.resume();\nprocess.stdin.on(\'end\', () => process.exit(0));\n' }) }, /planted bad call/],
    ['a hook that allows every call by a JSON allow', { root: makeTree('install-allow-json', { [HOOK_REL]: 'process.stdin.resume();\nprocess.stdin.on(\'end\', () => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: \'PreToolUse\', permissionDecision: \'allow\' } })); process.exit(0); });\n' }) }, /planted bad call/],
    ['a guard.mjs that allows every call', { root: makeTree('install-allow-stub', { 'tools/lib/guard.mjs': STUB.allow }) }, /planted bad call/],
    // a template in the old exec form, or with a timeout the hook's deadline cannot beat
    ['a template in the old exec form (args)', { root: (() => { const t = makeTree('install-exec-form'); const f = path.join(t, 'tools', 'settings.template.json'); fs.writeFileSync(f, j({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node', args: ['<partwise-dir>/tools/hooks/pretooluse-guard.mjs'], timeout: 30, onFailure: 'block' }] }] } })); return t; })() }, /uses args/],
    ['a template whose timeout is under the hook\'s deadline', { root: (() => { const t = makeTree('install-short-timeout'); const f = path.join(t, 'tools', 'settings.template.json'); fs.writeFileSync(f, read(f).replace('"timeout": 30', '"timeout": 15')); return t; })() }, /timeout under/],
  ];
  for (const [name, opt, why] of fails) {
    const sd = path.join(TMP, `state-${name.replace(/\W+/g, '-')}`);
    const r = inst.installCheck({ ...opt, stateDir: sd });
    check(`installCheck fails on ${name}, with a one-line reason`, r.ok === false && why.test(r.reason) && !/\n/.test(r.reason), j(r));
    let err = null;
    try { inst.runSettingsArgs({ ...opt, stateDir: sd }); } catch (e) { err = e; }
    check(`... and runSettingsArgs throws a one-line reason`, !!err && /guard hook is not ready/.test(err.message) && !/\n/.test(err.message), err?.message || 'no throw');
  }

  const opt = inst.bypassOptIn();
  check('permissionModeFor: auto by default, because config.mjs declares no opt-in key', inst.permissionModeFor('worker-7', 'work', { task: 't', part: 1 }) === 'auto' && opt.on === false && /declares no bypassPermissions key/.test(opt.why), j(opt));
  check('bypassOptIn: on only when the key is declared and set to true', inst.bypassOptIn({ bypassPermissions: true }, { bypassPermissions: false }).on === true
    && inst.bypassOptIn({ bypassPermissions: 'yes' }, { bypassPermissions: false }).on === false && inst.bypassOptIn({ bypassPermissions: true }, {}).on === false);
  let asked = 0;
  check('permissionModeFor: opt-in off never runs the install check', inst.permissionModeFor('worker-7', 'work', {}, { optIn: false, check: () => { asked++; return { ok: true }; } }) === 'auto' && asked === 0);
  check('permissionModeFor: opt-in on and the install check ok gives bypassPermissions', inst.permissionModeFor('worker-7', 'work', {}, { optIn: true, root: tree, stateDir: state }) === 'bypassPermissions');
  const refusedState = path.join(TMP, 'state-refused');
  const broken = makeTree('install-refused', { 'tools/lib/guard.mjs': STUB.throwImport });
  const mode = inst.permissionModeFor('worker-7', 'work', { task: '20261208-0000-abcd', part: '3' }, { optIn: true, root: broken, stateDir: refusedState });
  const ev = readLines(path.join(refusedState, 'runtime', 'events.jsonl')).find((e) => e.type === 'bypass-refused');
  check('permissionModeFor: opt-in on and the install check failing gives auto and one bypass-refused event', mode === 'auto' && !!ev && ev.seat === 'worker-7' && ev.part === 3 && /running in auto mode/.test(ev.text), j({ mode, ev }));

  const ownGroups = inst.withOwnGuard(TEMPLATE.hooks.PreToolUse, tree);
  // the check moves from args to the one command string; the template itself keeps its placeholder
  check('withOwnGuard points the template\'s guard at the given checkout, as one command string', ownGroups[0].hooks[0].command === `node "${own}"` && j(Object.keys(ownGroups[0].hooks[0]).sort()) === j(['command', 'timeout', 'type'])
    && TEMPLATE.hooks.PreToolUse[0].hooks[0].command.startsWith('node "<partwise-dir>') && inst.guardHookInstalled({ hooks: { PreToolUse: ownGroups } }, tree, { stateDir: state }).ok === true, j(ownGroups));
  const execOwn = inst.withOwnGuard([{ matcher: '*', hooks: [{ type: 'command', command: 'node', args: ['<partwise-dir>/tools/hooks/pretooluse-guard.mjs'], timeout: 30, onFailure: 'block' }] }], tree);
  check('... and turns an old exec-form guard entry into the command string, without args and onFailure', execOwn[0].hooks[0].command === `node "${own}"` && execOwn[0].hooks[0].args === undefined && execOwn[0].hooks[0].onFailure === undefined, j(execOwn));
  const seat = { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node', args: [own], timeout: 10 }] }] } };
  check('... (before: a seat\'s old exec-form entry is not a working guard)', inst.guardHookInstalled(seat, tree, { stateDir: state }).ok === false);
  const changed = inst.raiseGuardHook(seat, { timeout: h.timeout, onFailure: 'block' }, tree);
  const sh = seat.hooks.PreToolUse[0].hooks[0];
  check('raiseGuardHook brings an exec-form entry to the template\'s shape: one command string, the template\'s timeout, no args, and no onFailure added', changed === true && sh.command === `node "${own}"` && sh.args === undefined && sh.timeout === h.timeout && sh.onFailure === undefined
    && inst.raiseGuardHook(seat, { timeout: h.timeout, onFailure: 'block' }, tree) === false && sh.onFailure === undefined && inst.guardHookInstalled(seat, tree, { stateDir: state }).ok === true, j(seat));
  const seat2 = { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `node "${own}"`, timeout: 10 }] }] } };
  check('raiseGuardHook raises a shorter timeout of a command-string entry and adds no onFailure', inst.raiseGuardHook(seat2, { timeout: h.timeout, onFailure: 'block' }, tree) === true && seat2.hooks.PreToolUse[0].hooks[0].timeout === h.timeout && seat2.hooks.PreToolUse[0].hooks[0].onFailure === undefined, j(seat2));
  const other = { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `node "${toSlash(path.join(TMP, 'other'))}/tools/hooks/pretooluse-guard.mjs"`, timeout: 10 }] }] } };
  check('... and leaves another checkout\'s guard alone', inst.raiseGuardHook(other, { timeout: h.timeout }, tree) === false && other.hooks.PreToolUse[0].hooks[0].timeout === 10);
}

// =====================================================================================================================
section('9. fail closed with exit code 2 on odd shapes, a crash and the deadline; passwords masked whatever rule decided');
const lastViolation = (state) => readLines(path.join(state, 'comms', 'violations.jsonl')).at(-1) || {};
{
  // exit 2 plus one "Partwise guard: <rule>:" line on stderr: the CLI reads exit 2 as a block whatever else happened
  const exit2 = (name, r, rule) => check(name, r.code === 2 && r.denied && (!rule || r.rule === rule) && /^Partwise guard: [a-z0-9-]+: /.test(r.stderr.trim()) && r.stderr.trim().split(/\r?\n/).length === 1, brief(r));
  const tree = makeTree('odd-shapes', { 'tools/lib/guard.mjs': STUB.allow });
  const rmrf = jn('rm', ' -rf ', toSlash(tree));
  const raw = (o) => JSON.stringify({ session_id: 'test-session', hook_event_name: 'PreToolUse', cwd: TMP, ...o });
  exit2('Bash with tool_input as a string (a recursive delete) is denied, exit 2 (guard-input)', runHook(tree, raw({ tool_name: 'Bash', tool_input: rmrf })), 'guard-input');
  exit2('Bash with tool_input as a list is denied, exit 2 (guard-input)', runHook(tree, raw({ tool_name: 'Bash', tool_input: [rmrf] })), 'guard-input');
  exit2('tool_input null is denied, exit 2', runHook(tree, raw({ tool_name: 'Bash', tool_input: null })), 'guard-input');
  exit2('tool_input a number is denied, exit 2', runHook(tree, raw({ tool_name: 'Read', tool_input: 7 })), 'guard-input');
  exit2('a missing tool_input is denied, exit 2 (the CLI sends {} for a call with no arguments)', runHook(tree, raw({ tool_name: 'Read' })), 'guard-input');
  exit2('tool_name "bash" (a built-in in another case) is denied, exit 2', runHook(tree, call('bash', { command: rmrf })), 'guard-input');
  exit2('tool_name "BASH" and "write" are denied too', (() => { const a = runHook(tree, call('BASH', { command: 'echo zq' })); const b = runHook(tree, call('write', { file_path: path.join(tree, 'zq.txt'), content: 'zq' })); return a.code === 2 && b.code === 2 ? a : { ...b, code: -1 }; })(), 'guard-input');
  // Monitor is a built-in the secrets rule judges as a shell, so "monitor" and
  // "MONITOR" must not reach the rules as unknown names (they did: exit 0, and the secrets rule was bypassed)
  exit2('tool_name "monitor" is denied, exit 2 (Monitor is a built-in)', runHook(tree, call('monitor', { command: 'echo zq' })), 'guard-input');
  exit2('"monitor" with a saved-password tool is denied, exit 2 (the secrets rule is not bypassed)', runHook(tree, call('monitor', { command: CRED_LIST })), 'guard-input');
  exit2('"MONITOR" with a saved-password tool is denied, exit 2', runHook(tree, call('MONITOR', { command: CRED_LIST })), 'guard-input');
  denied('control: "Monitor" with the same command is held by the secrets rule', runHook(tree, call('Monitor', { command: CRED_LIST })), /^credstore-/);
  exit2('"sendUserFile" (a path tool the secrets rule judges) is denied, exit 2', runHook(tree, call('sendUserFile', { file_path: path.join(tree, 'zq.txt') })), 'guard-input');
  exit2('"Bash " (white space) and "Ba<zero-width space>sh" are denied too, exit 2', (() => { const a = runHook(tree, call('Bash ', { command: 'echo zq' })); const b = runHook(tree, call(jn('Ba', '​', 'sh'), { command: 'echo zq' })); return a.code === 2 && b.code === 2 ? a : { ...b, code: -1 }; })(), 'guard-input');
  // the list is complete for this CLI and for the rules: every name in a real CLI run's tool list (the init line of the
  // stream-json proof, Claude Code 2.1.337) and every exact tool name guard.mjs, guard-paths.mjs and guard-secrets.mjs
  // compare against is a built-in, and each one in lower or upper case is caught
  const CLI_TOOLS = ['Task', 'Bash', 'CronCreate', 'CronDelete', 'CronList', 'DesignSync', 'Edit', 'EnterWorktree', 'ExitWorktree', 'Glob', 'Grep', 'ListAgents', 'McpTaskCheck', 'Monitor', 'NotebookEdit', 'PowerShell', 'PublishPlugin', 'PushNotification', 'Read', 'RemoteTrigger', 'ReportFindings', 'ScheduleWakeup', 'SendMessage', 'ShareOnboardingGuide', 'Skill', 'TaskStop', 'ToolSearch', 'WebSearch', 'Workflow', 'Write'];
  const missingCli = CLI_TOOLS.filter((n) => !hook.BUILTIN_TOOLS.includes(n));
  check('every tool of a real CLI run (its init tool list) is in BUILTIN_TOOLS', !missingCli.length, j(missingCli));
  const ruleNames = new Set();
  for (const f of ['guard.mjs', 'guard-paths.mjs', 'guard-secrets.mjs']) {
    const src = lf(read(at(LIB(f))));
    for (const m of src.matchAll(/\b(?:tool|name|t)\s*[!=]==\s*'([A-Z][A-Za-z]+)'/g)) ruleNames.add(m[1]);
    for (const m of src.matchAll(/\[\s*'([A-Z][A-Za-z]+)'\s*,\s*'[a-z]+'\s*\]/g)) ruleNames.add(m[1]);   // SHELL_TOOLS map keys
    for (const m of src.matchAll(/\/\^\(\?:([A-Za-z|]+)\)\$/g)) for (const n of m[1].split('|')) if (/^[A-Z]/.test(n)) ruleNames.add(n);   // /^(?:Read|Grep|...)$/
    for (const m of src.matchAll(/_TOOLS = new Set\(\[([^\]]+)\]\)/g)) for (const n of m[1].matchAll(/'([A-Z][A-Za-z]+)'/g)) ruleNames.add(n[1]);
  }
  const missingRule = [...ruleNames].filter((n) => !hook.BUILTIN_TOOLS.includes(n));
  check(`every exact tool name the rules judge (${ruleNames.size} found, Monitor among them) is in BUILTIN_TOOLS`, ruleNames.size >= 10 && ruleNames.has('Monitor') && ruleNames.has('PowerShell') && ruleNames.has('Write') && !missingRule.length, j({ missingRule, found: [...ruleNames] }));
  const notCaught = hook.BUILTIN_TOOLS.filter((n) => hook.builtinInOtherCase(n.toLowerCase()) !== n && n.toLowerCase() !== n);
  const upperMissed = hook.BUILTIN_TOOLS.filter((n) => n.toUpperCase() !== n && hook.builtinInOtherCase(n.toUpperCase()) !== n);
  check('each built-in in lower and in upper case is caught, and its own name is not', !notCaught.length && !upperMissed.length && hook.BUILTIN_TOOLS.every((n) => hook.builtinInOtherCase(n) === null), j({ notCaught, upperMissed }));
  allowed('control: the same calls in their real shape reach decide (the allow stub allows them)', runHook(tree, call('Bash', { command: 'echo zq' })));
  allowed('control: an mcp__ name is left as it is (mcp__zq__bash reaches decide)', runHook(tree, call('mcp__zq__bash', { command: 'echo zq' })));
  allowed('control: an unknown tool name that is no built-in is left as it is', runHook(tree, call('ZqTool', { q: 'zq' })));
  allowed('control: an empty tool_input object is a call with no arguments', runHook(tree, call('ExitPlanMode', {})));
  // billing first: an odd shape with a billing page or a money command still pauses
  denied('"bash" with a billing page still pauses (billing, not guard-input)', runHook(tree, call('bash', { command: `curl ${BILL}` })), /^billing-/);
  denied('"webfetch" with a billing page pauses', runHook(tree, call('webfetch', { url: BILL, prompt: 'zq' })), /^billing-/);
  denied('a string tool_input holding a billing page pauses', runHook(tree, raw({ tool_name: 'Bash', tool_input: `curl ${BILL}` })), /^billing-/);
  denied('a string tool_input holding a money command pauses', runHook(tree, raw({ tool_name: 'Bash', tool_input: MONEY })), /^money-/);
  denied('a list tool_input holding a money command pauses', runHook(tree, raw({ tool_name: 'PowerShell', tool_input: [MONEY_RUNNER] })), /^money-/);
  denied('"powershell" with a money command pauses', runHook(tree, call('powershell', { command: MONEY })), /^money-/);
  // a built-in Bash or PowerShell call whose command is missing or not a string reaches no path rule
  // (the rules read the command as text), so it is denied as an odd shape, exit 2; before this fix each was allowed
  const RF = jn('-r', 'f');
  exit2('Bash with its command a number is denied, exit 2 (guard-input)', runHook(tree, call('Bash', { command: 123 })), 'guard-input');
  exit2('Bash with its command a list (a recursive delete outside) is denied, exit 2 (guard-input)', runHook(tree, call('Bash', { command: ['rm', RF, toSlash(tree)] })), 'guard-input');
  exit2('PowerShell with its command a list is denied, exit 2 (guard-input)', runHook(tree, call('PowerShell', { command: [jn('Remove-', 'Item -Rec', 'urse -Force ', toSlash(tree))] })), 'guard-input');
  exit2('Bash with its command an object is denied, exit 2 (guard-input)', runHook(tree, call('Bash', { command: { run: 'echo zq' } })), 'guard-input');
  exit2('PowerShell with its command null is denied, exit 2 (guard-input)', runHook(tree, call('PowerShell', { command: null })), 'guard-input');
  exit2('Bash with no command is denied, exit 2 (guard-input)', runHook(tree, call('Bash', { description: 'zq' })), 'guard-input');
  exit2('"bash" (another case) with its command a list is denied, exit 2 (guard-input)', runHook(tree, call('bash', { command: ['echo', 'zq'] })), 'guard-input');
  allowed('control: PowerShell with a string command reaches decide (the allow stub allows it)', runHook(tree, call('PowerShell', { command: 'Get-ChildItem' })));
  denied('a Bash command that is a list holding a money command still pauses first (money, not guard-input)', runHook(tree, call('Bash', { command: [jn('ver', 'cel'), 'domains', jn('b', 'uy'), jn('example', '.', 'com')] })), /^money-/);
  denied('... and a PowerShell one with the whole command as one item', runHook(tree, call('PowerShell', { command: ['echo zq', MONEY] })), /^money-/);
  check('oddShape says why (a number, a list, no command) and leaves a string command and the other tools as they are',
    hook.oddShape({ tool_name: 'Bash', tool_input: { command: 7 } }) === "the Bash call's command is a number, not a string"
    && hook.oddShape({ tool_name: 'PowerShell', tool_input: { command: ['zq'] } }) === "the PowerShell call's command is a list, not a string"
    && hook.oddShape({ tool_name: 'Bash', tool_input: {} }) === 'the Bash call has no command' && hook.oddShape({ tool_name: 'Bash', tool_input: { command: 'echo zq' } }) === ''
    && hook.oddShape({ tool_name: 'Monitor', tool_input: {} }) === '' && hook.oddShape({ tool_name: 'Read', tool_input: { command: 7 } }) === '');
  // a crash, a worker error and the deadline: exit 2
  const src = HOOK_SRC;
  const anchor = 'async function main() {';
  const crashTree = makeTree('crash-exit2', { 'tools/lib/guard.mjs': STUB.allow, [HOOK_REL]: src.replace(anchor, () => `${anchor} throw new Error('zq crash');`) });
  exit2('a crash in main is denied with exit 2 (guard-error)', runHook(crashTree, READ(hookIn(crashTree))), 'guard-error');
  exit2('a guard.mjs that throws in decide is denied with exit 2 (guard-error)', runHook(makeTree('throw-exit2', { 'tools/lib/guard.mjs': STUB.throwDecide }), READ(TMP)), 'guard-error');
  exit2('a worker that ends without an answer is denied with exit 2 (guard-error)', runHook(makeTree('exit-exit2', { 'tools/lib/guard.mjs': STUB.exitDecide }), READ(TMP)), 'guard-error');
  exit2('the deadline: a spinning guard.mjs is denied with exit 2 (guard-timeout)', runHook(makeTree('spin-exit2', { 'tools/lib/guard.mjs': STUB.spinDecide }), READ(TMP), { env: KNOB }), 'guard-timeout');
  exit2('bad stdin is denied with exit 2 (guard-input)', runHook(tree, '{nope'), 'guard-input');

  // a made-up password leaves 0 copies in violations.jsonl and events.jsonl, whatever rule decided
  const realTree = makeTree('cred-any-rule');
  const outside = toSlash(path.join(TMP, 'outside-cred'));
  const forms = [
    ['-p', `zqtool -p ${PASS} > ${outside}/a.txt`],
    ['--password', `zqtool --password ${PASS} > ${outside}/a.txt`],
    ['--password=', `zqtool --password=${PASS} > ${outside}/a.txt`],
    ['-password', `zqtool -password ${PASS} > ${outside}/a.txt`],
    ['-secureString', `zqtool -secureString ${PASS} > ${outside}/a.txt`],
    ['ConvertTo-SecureString', `ConvertTo-SecureString "${PASS}" -AsPlainText -Force > ${outside}/a.txt`],
    ['/pass:', `zqtool /pass:${PASS} > ${outside}/a.txt`],
    ['curl -u user:password', `curl -u zq:${PASS} https://${LOCAL_HOST}/x > ${outside}/a.txt`],
    ['curl --user user:password', `curl --user "zq:${PASS}" https://${LOCAL_HOST}/x > ${outside}/a.txt`],
    ['net use positional password', `net use \\\\zq\\share ${PASS} /user:zq > ${outside}/a.txt`],
    ['user:password@ in a link', `git clone https://zq:${PASS}@${LOCAL_HOST}/r.git > ${outside}/a.txt`],
    // a quoted password after the colon, a value glued to -u or -p
    ['curl -u user:"password"', `curl -u zq:"${PASS}" https://${LOCAL_HOST}/x > ${outside}/a.txt`],
    ['curl -u "user":"two words"', `curl -u "zq":"${PASS} two" https://${LOCAL_HOST}/x > ${outside}/a.txt`],
    ['curl -uuser:password (glued)', `curl -uzq:${PASS} https://${LOCAL_HOST}/x > ${outside}/a.txt`],
    ['-u root -p<password> (glued)', `zqtool -u root -p${PASS} > ${outside}/a.txt`],
    ['-p"<password>" (glued, quoted)', `zqtool -uroot -p"${PASS}" > ${outside}/a.txt`],
    ['-pass pass:<password>', `zqtool enc -pass pass:${PASS} > ${outside}/a.txt`],
    // plink's -pw, smbclient's user%password, a password with an escaped quote inside bash -c
    ['plink -pw <password>', `plink -pw ${PASS} zq@${LOCAL_HOST} > ${outside}/a.txt`],
    ['smbclient -U user%password', `smbclient //${LOCAL_HOST}/share -U zq%${PASS} > ${outside}/a.txt`],
    ['bash -c with --user \\"user:password\\"', `bash -c "curl --user \\"zq:${PASS}\\" https://${LOCAL_HOST}/x" > ${outside}/a.txt`],
  ];
  for (const [form, command] of forms) {
    const st = path.join(TMP, `state-cred-${form.replace(/\W+/g, '-')}`);
    const r = runHook(realTree, call('Bash', { command }), { env: { HQ_ENV: st, HQ_SEAT: 'zq-run', HQ_WORKTREE: toSlash(realTree), HQ_OUTPUTS: toSlash(path.join(st, 'out')) } });
    const logs = ['comms/violations.jsonl', 'runtime/events.jsonl'].map((f) => path.join(st, ...f.split('/')));
    const copies = logs.map((f) => { try { return read(f).split(PASS).length - 1; } catch { return 0; } });
    // net use and user:password@ links are denied by their own password or secret rule before write-outside; either way 0 copies
    check(`${form}, denied (write-outside, or an earlier password or secret rule): 0 copies of the password in violations.jsonl and events.jsonl (and in the reason)`, r.denied && /^(write-outside|password-arg-|secret-shape-)/.test(r.rule || '') && copies[0] === 0 && copies[1] === 0 && fs.existsSync(logs[0]) && !r.stdout.includes(PASS), hidePass(j({ rule: r.rule, copies })));
  }
  const stubSt = path.join(TMP, 'state-cred-stub');
  const sr = runHook(makeTree('cred-stub-deny', { 'tools/lib/guard.mjs': STUB.deny }), call('Bash', { command: `zqtool -p ${PASS}` }), { env: { HQ_ENV: stubSt } });
  check('a deny by any other rule (a stub rule) masks it too', sr.denied && inState(stubSt, PASS) === 0 && String(lastViolation(stubSt).cmd).includes('-p <redacted>'), hidePass(j(lastViolation(stubSt))));
  const oddSt = path.join(TMP, 'state-cred-odd');
  const orr = runHook(tree, raw({ tool_name: 'Bash', tool_input: `zqtool --password ${PASS}` }), { env: { HQ_ENV: oddSt } });
  check('a fail-closed deny (a string tool_input) masks it too', orr.code === 2 && inState(oddSt, PASS) === 0 && !orr.stderr.includes(PASS), hidePass(j({ code: orr.code })));
  check('control: mkdir -p keeps its folder in the log (its -p takes no value)', hook.credMask('mkdir -p build-out') === 'mkdir -p build-out' && hook.credMask(`mkdir -p x && zqtool -p ${PASS}`) === 'mkdir -p x && zqtool -p <redacted>');
  // a guard-input deny logs the raw hook input (no tool_name, not JSON) or a string
  // tool_input as it is, so a password flag written as a list item ("--password","<pw>") is masked in that text too
  const rawForms = [
    ['no tool_name, a list with --password', raw({ tool_input: { command: ['--password', PASS] } })],
    ['no tool_name, a list with --password and a password with a space', raw({ tool_input: { command: ['--password', `${PASS} two`] } })],
    ['no tool_name, a list with -u user:password', raw({ tool_input: { command: ['curl', '-u', `zq:${PASS}`] } })],
    ['invalid JSON, a list with --password', raw({ tool_name: 'Bash', tool_input: ['--password', PASS] }).slice(0, -1)],
    ['invalid JSON, a list with net use', `${raw({ tool_input: { command: ['net', 'use', 'X:', PASS] } })}x`],
    ['a string tool_input holding ["--password","<pw>"]', raw({ tool_name: 'Bash', tool_input: j(['--password', PASS]) })],
    ['a string tool_input holding ["-p","<pw>"]', raw({ tool_name: 'Bash', tool_input: j(['zqtool', '-p', PASS]) })],
    ['a string tool_input holding ["-u","user:<pw>"]', raw({ tool_name: 'Bash', tool_input: j(['curl', '-u', `zq:${PASS}`]) })],
    ['a string tool_input with -p<pw> glued', raw({ tool_name: 'Bash', tool_input: `zqtool -u root -p${PASS}` })],
  ];
  // in the raw input JSON writes a quote as \" and a tab as \t, so each command is also tried with no
  // tool_name, as invalid JSON, and as a string tool_input holding JSON (one more level of escapes)
  for (const [form, command] of [
    ['curl --user "zq:<pw>"', `curl --user "zq:${PASS}" https://${LOCAL_HOST}/x`],
    ['curl -u "zq:<pw>"', `curl -u "zq:${PASS}" https://${LOCAL_HOST}/x`],
    ['curl -u "zq":"<pw>"', `curl -u "zq":"${PASS}" https://${LOCAL_HOST}/x`],
    ['curl -u "zq:<pw> two"', `curl -u "zq:${PASS} two" https://${LOCAL_HOST}/x`],
    ['--password<TAB><pw>', `zqtool --password\t${PASS}`],
    ['plink -pw <pw>', `plink -pw ${PASS} zq@${LOCAL_HOST}`],
    ['smbclient -U zq%<pw>', `smbclient //${LOCAL_HOST}/share -U zq%${PASS}`],
    ['bash -c with escaped quotes', `bash -c "curl --user \\"zq:${PASS}\\" https://${LOCAL_HOST}/x"`],
  ]) {
    rawForms.push([`no tool_name, ${form}`, raw({ tool_input: { command } })]);
    rawForms.push([`invalid JSON, ${form}`, raw({ tool_name: 'Bash', tool_input: { command } }).slice(0, -1)]);
    rawForms.push([`a string tool_input holding JSON, ${form}`, raw({ tool_name: 'Bash', tool_input: j({ command }) })]);
  }
  let rf = 0;
  for (const [form, stdin] of rawForms) {
    const st = path.join(TMP, `state-cred-raw-${++rf}`);
    const r = runHook(tree, stdin, { env: { HQ_ENV: st } });
    const logs = ['comms/violations.jsonl', 'runtime/events.jsonl'].map((f) => path.join(st, ...f.split('/')));
    const copies = logs.map((f) => { try { return read(f).split(PASS).length - 1; } catch { return 0; } });
    check(`${form}: exit 2 (guard-input) and 0 copies of the password in violations.jsonl and events.jsonl`, r.code === 2 && r.rule === 'guard-input' && fs.existsSync(logs[0]) && copies[0] === 0 && copies[1] === 0 && !r.stderr.includes(PASS), hidePass(j({ code: r.code, rule: r.rule, copies })));
  }
  // the glued and list forms of the mask, and what they leave alone
  const more = [
    [`-p${PASS}`, '-p<redacted>'], [`-p"${PASS} two"`, '-p<redacted>'], [`-uzq:${PASS}`, '-uzq:<redacted>'], [`-u zq:"${PASS} two"`, '-u zq:<redacted>'],
    [`--user "zq":'${PASS}'`, '--user "zq":<redacted>'], [`-pass pass:${PASS}`, '-pass <redacted>'], [`-passin ${PASS}`, '-passin <redacted>'],
    [`["--password","${PASS} two"]`, '["--password","<redacted>"]'], [`['-p', '${PASS}']`, "['-p', '<redacted>']"], [`["-u","zq:${PASS}"]`, '["-u","zq:<redacted>"]'],
  ];
  const badMore = more.filter(([s, want]) => hook.credMask(`tool ${s} next`) !== `tool ${want} next`);
  check('credMask masks the glued, quoted and list forms', !badMore.length, hidePass(j(badMore.map(([s]) => hook.credMask(`tool ${s} next`)))));
  // a list inside a JSON string: the item runs past its escaped closing quote, so the rest of that text is masked too
  const escaped = hook.credMask(`tool [\\"--password\\",\\"${PASS}\\"] next`);
  check('... and a list inside a JSON string (escaped quotes)', escaped === 'tool [\\"--password\\",\\"<redacted>', hidePass(escaped));
  check('... and masking twice changes nothing', more.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
  // the same with JSON and shell escapes, at any depth, and two more tools
  const esc = [
    [`--user \\"zq:${PASS}\\" https`, '--user \\"zq:<redacted>\\" https'], [`-u \\"zq\\":\\"${PASS}\\" https`, '-u \\"zq\\":<redacted> https'],
    [`--password\\t${PASS}`, '--password\\t<redacted>'], [`-p \\"${PASS} two\\"`, '-p <redacted>'], [`-pw ${PASS}`, '-pw <redacted>'],
    [`-U zq%${PASS}`, '-U zq%<redacted>'], [`--user=zq%${PASS}`, '--user=zq%<redacted>'], [`--password "a\\"${PASS}"`, '--password <redacted>'],
  ];
  const badEsc = esc.filter(([s, want]) => hook.credMask(`tool ${s} next`) !== `tool ${want} next`);
  check('credMask masks the escaped forms (\\" and \\t), -pw and user%password, and keeps the escapes around them', !badEsc.length, hidePass(j(badEsc.map(([s]) => hook.credMask(`tool ${s} next`)))));
  check('... and masking twice changes nothing', esc.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
  const nested = [];
  for (let levels = 1, s = `curl -u "zq:${PASS}" https://${LOCAL_HOST}/x`; levels <= 8; levels++) { s = j({ c: s }); if (hook.credMask(s).includes(PASS)) nested.push(levels); }
  check('a curl -u password nested 1 to 8 levels deep in JSON text is masked at every depth', !nested.length, j(nested));
  check('credLogged masks the part after % of the item after -U', j(hook.credLogged(['smbclient', '-U', `zq%${PASS}`])) === j(['smbclient', '-U', 'zq%<redacted>']));
  const kept = ['find . -path ./x -prune -o -print0', "perl -pe 's/a/b/' f", 'mkdir -pv build-out', 'git push -u origin main', 'sort -u f.txt', 'curl --user-agent "zq:1" https://zq.test/x', 'Get-ChildItem -Path C:\\x -Recurse', 'Invoke-WebRequest -Uri https://zq.test/x -UseBasicParsing', '-password <redacted>', 'git status -uno',
    'robocopy C:\\temp\\new D:\\x /E', 'mkdir -p C:\\temp\\new', 'echo \\"zq\\" -u', '{"command":"git push -u origin main"}'];
  const changed = kept.filter((s) => hook.credMask(s) !== s);
  check('control: options that start with -p or -u and take no password are left as they are', !changed.length, j(changed.map((s) => hook.credMask(s))));

  // ConvertTo-SecureString's string wherever the call takes it from. Before this fix a string piped in
  // ('<pw>' | ConvertTo-SecureString -AsPlainText -Force) stayed in both logs, and -String '<pw>' after a switch masked
  // the switch (-AsPlainText) and kept the password
  const CTS = 'ConvertTo-SecureString';
  const EN = String.fromCharCode(0x2013);   // the en dash, which PowerShell also reads as a parameter's dash
  const MOD_CTS = `Microsoft.PowerShell.Security\\${CTS}`;   // the module-qualified name (JSON text doubles its \)
  // PowerShell reads these as blanks too: the no-break space, the ideographic space and the line separator
  const NBSP = String.fromCharCode(0xa0);
  const IDSP = String.fromCharCode(0x3000);
  const LSEP = String.fromCharCode(0x2028);
  const PASS_Q = jn('Kq', 'x7', '"', 'Wv', '9m', 'Tz');   // a made-up password with a double quote in it (JSON writes \")
  // copies of a password in a text, escaped or not: a quote or backslash in it may follow any run of backslashes
  const copiesOf = (text, pw) => String(text).split(new RegExp([...pw].map((ch) => `${/["'\\]/.test(ch) ? '\\\\*' : ''}${ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join(''), 'g')).length - 1;
  const hideBoth = (s) => hidePass(String(s).split(PASS_Q).join('<PASS_Q>'));
  const logCopies = (st, pw) => ['comms/violations.jsonl', 'runtime/events.jsonl'].map((f) => { try { return copiesOf(read(path.join(st, ...f.split('/'))), pw); } catch { return 0; } });
  const bothLogs = (st) => fs.existsSync(path.join(st, 'comms', 'violations.jsonl')) && fs.existsSync(path.join(st, 'runtime', 'events.jsonl'));   // each deny writes a line to both
  check('the copy counter finds a password and its JSON-escaped copies', copiesOf(`a ${PASS} b`, PASS) === 1 && copiesOf(j({ c: j({ c: `'${PASS_Q}'` }) }), PASS_Q) === 1 && copiesOf(j(`x ${PASS_Q} ${PASS_Q}`), PASS_Q) === 2 && copiesOf('zq', PASS) === 0);
  const ctsOut = `> ${outside}/a.txt`;
  const ctsForms = [
    ['piped single-quoted', `'${PASS}' | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped double-quoted', `"${PASS}" | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned on the same line', `$zq = '${PASS}'; $zq | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned "<pw>", no spaces', `$zq="${PASS}";$zq|${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, a password with a quote in it', `'${PASS_Q}' | ${CTS} -AsPlainText -Force ${ctsOut}`, PASS_Q],
    ['-String first', `${CTS} -String '${PASS}' -AsPlainText -Force ${ctsOut}`],
    ['-String in the middle', `${CTS} -AsPlainText -String '${PASS}' -Force ${ctsOut}`],
    ['-String last', `${CTS} -AsPlainText -Force -String '${PASS}' ${ctsOut}`],
    ['-String last, double-quoted', `${CTS} -AsPlainText -Force -String "${PASS}" ${ctsOut}`],
    ['mixed case (convertto-securestring -asplaintext -FORCE -sTrInG)', `convertto-securestring -asplaintext -FORCE -sTrInG "${PASS}" ${ctsOut}`],
    ['-s (PowerShell finds it ambiguous; masked anyway)', `${CTS} -AsPlainText -Force -s '${PASS}' ${ctsOut}`],
    ['-st', `${CTS} -AsPlainText -Force -st '${PASS}' ${ctsOut}`],
    ['-str', `${CTS} -AsPlainText -Force -str '${PASS}' ${ctsOut}`],
    ['-stri', `${CTS} -AsPlainText -Force -stri '${PASS}' ${ctsOut}`],
    ['-strin', `${CTS} -AsPlainText -Force -strin '${PASS}' ${ctsOut}`],
    ['-STR (upper case)', `${CTS} -AsPlainText -Force -STR '${PASS}' ${ctsOut}`],
    ['-String:<pw> (glued after a colon)', `${CTS} -AsPlainText -Force -String:'${PASS}' ${ctsOut}`],
    ['-String: <pw>', `${CTS} -AsPlainText -Force -String: '${PASS}' ${ctsOut}`],
    ['<en dash>String', `${CTS} ${EN}AsPlainText ${EN}Force ${EN}String '${PASS}' ${ctsOut}`],
    ['-String $name', `$zq = '${PASS}'; ${CTS} -AsPlainText -Force -String $zq ${ctsOut}`],
    ['positional control', `${CTS} '${PASS}' -AsPlainText -Force ${ctsOut}`],
    ['positional after the switches', `${CTS} -AsPlainText -Force '${PASS}' ${ctsOut}`],
    ['positional after -ErrorAction Stop', `${CTS} -ErrorAction Stop '${PASS}' -AsPlainText -Force ${ctsOut}`],
    ['positional $name', `$zq = '${PASS}'; ${CTS} $zq -AsPlainText -Force ${ctsOut}`],
    // a line break or a line continuation around the "|", and a module-qualified name
    // in JSON text, each left the password in both logs
    ['piped, the | ends the line (LF)', `'${PASS}' |\n ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, the | ends the line (CRLF)', `'${PASS}' |\r\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped double-quoted, the | ends the line', `"${PASS}" |\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned on the same line, the | ends the line', `$zq = '${PASS}'; $zq |\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, ` and a line break before the |', `'${PASS}' \`\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, ` and CRLF before the |', `'${PASS}' \`\r\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, the | starts the next line (PowerShell 7)', `'${PASS}'\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name, the | starts the next line after CRLF, indented', `$zq = '${PASS}'\r\n$zq\r\n    | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, \\ and a line break before the | (bash)', `'${PASS}' \\\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped into the module-qualified name', `'${PASS}' | ${MOD_CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped double-quoted into the module-qualified name', `"${PASS}" | ${MOD_CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name into the module-qualified name', `$zq = '${PASS}'; $zq | ${MOD_CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped into & \'<module-qualified name>\', the | ends the line', `'${PASS}' |\n& '${MOD_CTS}' -AsPlainText -Force ${ctsOut}`],
    ['piped, no-break spaces around the | (a blank to PowerShell)', `'${PASS}'${NBSP}|${NBSP}${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped here-string', `@'\n${PASS}\n'@ | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped double-quoted here-string (CRLF), the | ends the line', `@"\r\n${PASS}\r\n"@ |\r\n${CTS} -AsPlainText -Force ${ctsOut}`],
    // a comment after the "|" that ends a line (# to the end of the line, a line that is only
    // one) and a here-string with blanks after its @' each left the password in both logs
    ['piped, a # comment after the | that ends the line', `'${PASS}' | # zq note\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, a line that is only a comment after the | (CRLF)', `'${PASS}' |\r\n# zq note\r\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned on the same line, a # comment after the |', `$zq = '${PASS}'; $zq | # zq note\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped here-string with blanks after its @\'', `@'  \n${PASS}\n'@ | ${CTS} -AsPlainText -Force ${ctsOut}`],
  ];
  let cf = 0;
  for (const [form, command, pw = PASS] of ctsForms) {
    const st = path.join(TMP, `state-cts-${++cf}`);
    const r = runHook(realTree, call('Bash', { command }), { env: { HQ_ENV: st, HQ_SEAT: 'zq-run', HQ_WORKTREE: toSlash(realTree), HQ_OUTPUTS: toSlash(path.join(st, 'out')) } });
    const copies = logCopies(st, pw);
    check(`ConvertTo-SecureString ${form}, denied by write-outside: 0 copies of the password in violations.jsonl and events.jsonl (and in the reason)`, r.denied && /^write-outside/.test(r.rule || '') && bothLogs(st) && copies[0] === 0 && copies[1] === 0 && !copiesOf(r.stdout, pw), hideBoth(j({ rule: r.rule, copies, cmd: lastViolation(st).cmd })));
    // the same command in the raw input a guard-input deny logs: no tool_name, invalid JSON, and a string tool_input
    // holding JSON (one more level of escapes)
    const bare = command.slice(0, -ctsOut.length - 1);
    for (const [shape, stdin] of [
      ['no tool_name', raw({ tool_input: { command: bare } })],
      ['invalid JSON', raw({ tool_name: 'Bash', tool_input: { command: bare } }).slice(0, -1)],
      ['a string tool_input holding JSON', raw({ tool_name: 'Bash', tool_input: j({ command: bare }) })],
    ]) {
      const rst = path.join(TMP, `state-cts-${cf}-${shape.replace(/\W+/g, '-')}`);
      const rr = runHook(tree, stdin, { env: { HQ_ENV: rst } });
      const rc = logCopies(rst, pw);
      check(`ConvertTo-SecureString ${form}, ${shape}: exit 2 (guard-input) and 0 copies in violations.jsonl and events.jsonl`, rr.code === 2 && rr.rule === 'guard-input' && bothLogs(rst) && rc[0] === 0 && rc[1] === 0 && !copiesOf(rr.stderr, pw), hideBoth(j({ code: rr.code, rule: rr.rule, copies: rc })));
    }
  }
  // exactly the string is masked: each switch and its place stay as they were
  const ctsExact = [
    [`'${PASS}' | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`"${PASS}" | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`$zq = '${PASS}'; $zq | ${CTS} -AsPlainText -Force`, `$zq = <redacted>; $zq | ${CTS} -AsPlainText -Force`],
    [`$zq="${PASS}";$zq|${CTS} -AsPlainText -Force`, `$zq=<redacted>;$zq|${CTS} -AsPlainText -Force`],
    [`$a = '${PASS}'; $b = $a; $b | ${CTS} -AsPlainText -Force`, `$a = <redacted>; $b = <redacted>; $b | ${CTS} -AsPlainText -Force`],
    [`echo ${PASS} | ${CTS} -AsPlainText -Force`, `echo <redacted> | ${CTS} -AsPlainText -Force`],
    [`'${PASS.slice(0, 7)}' + '${PASS.slice(7)}' | ${CTS} -AsPlainText -Force`, `<redacted> + <redacted> | ${CTS} -AsPlainText -Force`],
    [`'${PASS}' | & '${CTS}' -AsPlainText -Force`, `<redacted> | & '${CTS}' -AsPlainText -Force`],
    [`${CTS} -String '${PASS}' -AsPlainText -Force`, `${CTS} -String <redacted> -AsPlainText -Force`],
    [`${CTS} -AsPlainText -String '${PASS}' -Force`, `${CTS} -AsPlainText -String <redacted> -Force`],
    [`${CTS} -AsPlainText -Force -String '${PASS}'`, `${CTS} -AsPlainText -Force -String <redacted>`],
    [`convertto-securestring -asplaintext -FORCE -sTrInG "${PASS}"`, 'convertto-securestring -asplaintext -FORCE -sTrInG <redacted>'],
    ...['-s', '-st', '-str', '-stri', '-strin', '-string', '-ST', '-STRING'].map((f) => [`${CTS} -AsPlainText -Force ${f} '${PASS}'`, `${CTS} -AsPlainText -Force ${f} <redacted>`]),
    [`${CTS} -AsPlainText -Force -String:'${PASS}'`, `${CTS} -AsPlainText -Force -String:<redacted>`],
    [`${CTS} -AsPlainText -Force -String: '${PASS}'`, `${CTS} -AsPlainText -Force -String: <redacted>`],
    [`${CTS} ${EN}AsPlainText ${EN}Force ${EN}String '${PASS}'`, `${CTS} ${EN}AsPlainText ${EN}Force ${EN}String <redacted>`],
    [`${CTS} '${PASS}' -AsPlainText -Force`, `${CTS} <redacted> -AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force '${PASS}'`, `${CTS} -AsPlainText -Force <redacted>`],
    [`${CTS} -ErrorAction Stop '${PASS}' -AsPlainText -Force`, `${CTS} -ErrorAction Stop <redacted> -AsPlainText -Force`],
    [`${CTS} -ea:Stop -pv zq -AsPlainText -Force ${PASS}`, `${CTS} -ea:Stop -pv zq -AsPlainText -Force <redacted>`],
    [`${CTS} '${PASS}'-AsPlainText -Force`, `${CTS} <redacted>-AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force -- '${PASS}'`, `${CTS} -AsPlainText -Force -- <redacted>`],
    [`$zq = '${PASS}'; ${CTS} $zq -AsPlainText -Force`, `$zq = <redacted>; ${CTS} $zq -AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force '${PASS}' 2>$null`, `${CTS} -AsPlainText -Force <redacted> 2>$null`],
    [`pwsh -Command "'${PASS}' | ${CTS} -AsPlainText -Force"`, `pwsh -Command "<redacted> | ${CTS} -AsPlainText -Force"`],
    [`pwsh -Command "${CTS} -AsPlainText -Force -String '${PASS}'"`, `pwsh -Command "${CTS} -AsPlainText -Force -String <redacted>"`],
  ];
  const badExact = ctsExact.filter(([s, want]) => hook.credMask(s) !== want);
  check('credMask masks exactly ConvertTo-SecureString\'s string, piped, after -String (any place, case or short form) or positional', !badExact.length, hidePass(j(badExact.map(([s]) => hook.credMask(s)))));
  check('... and masking twice changes nothing', ctsExact.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
  // no switch word is masked in place of the string: every word that starts with a dash and a letter stays, as often
  const dashWords = (t) => t.split(/\s+/).filter((w) => /^[-\u2013\u2014][A-Za-z]/.test(w)).sort().join(' ');
  const ctsSwitches = [
    `${CTS} -AsPlainText -Force -String '${PASS}'`,
    `${CTS} -AsPlainText -Force -ErrorAction Stop -Verbose -Debug -pv zq -OutVariable zo -String '${PASS}'`,
    `${CTS} -asplaintext -force -pipelinevariable zq -progressaction SilentlyContinue -String '${PASS}'`,
    `'${PASS}' | ${CTS} -AsPlainText -Force`,
    `${CTS} -String -AsPlainText -Force`,
    `${CTS} -AsPlainText -Force`,
    `${CTS} -AsPlainText -Force -SecureKey $k '${PASS}'`,
    `${CTS} ${EN}AsPlainText ${EN}Force '${PASS}'`,
    `$x = '${PASS}' | ${CTS} -AsPlainText -Force -WarningAction Ignore`,
  ];
  const lostSwitch = ctsSwitches.filter((s) => { const m = hook.credMask(s); return dashWords(m) !== dashWords(s) || m.includes(PASS); });
  check('no switch word is masked in place of the string (each -AsPlainText, -Force, -String and common parameter stays)', !lostSwitch.length, hidePass(j(lostSwitch.map((s) => hook.credMask(s)))));
  const gluedSwitch = hook.credMask(`${CTS} '${PASS}'-AsPlainText -Force`);
  check('... and a switch glued to the closing quote stays too (PowerShell splits \'<pw>\'-AsPlainText into two words)', gluedSwitch.includes('-AsPlainText -Force') && !gluedSwitch.includes(PASS), hidePass(gluedSwitch));
  // every escape level credMask undoes: JSON text nested 1 to 8 levels, for each form
  const ctsNested = [];
  for (const [form, command, pw = PASS] of ctsForms) {
    for (let levels = 1, s = command; levels <= 8; levels++) { s = j({ command: s }); if (copiesOf(hook.credMask(s), pw)) ctsNested.push(`${form} at ${levels}`); }
  }
  check('each ConvertTo-SecureString form nested 1 to 8 levels deep in JSON text is masked at every depth', !ctsNested.length, j(ctsNested));
  // what is no string stays as it is: a call with no string, a $name or property, a command piped in, other cmdlets
  // (a credential prompt and the reverse cmdlet are probe strings the secrets rule knows: joined at run time)
  const CRED_PROMPT = jn('Get', '-Cred', 'ential');
  const FROM_SECURE = jn('ConvertFrom', '-Secure', 'String');
  const ctsKept = [`${CTS} -AsPlainText -Force`, `Read-Host -AsSecureString | ${FROM_SECURE}`, `$s = Read-Host -AsSecureString; $s | ${FROM_SECURE}`,
    `$cred.Password | ${CTS}`, `${CRED_PROMPT} | ${CTS}`, `${CTS} $enc -Key $key`, `${CTS} -String $env:ZQ_PW -AsPlainText -Force`, `Get-Command ${CTS}`,
    `Get-Help ConvertTo-SecureStringX -Full`, '{"command":"ConvertTo-SecureString -AsPlainText -Force"}'];
  const ctsChanged = ctsKept.filter((s) => hook.credMask(s) !== s);
  check('control: a call with no string in the text, a $name, a command piped in and other cmdlets are left as they are', !ctsChanged.length, j(ctsChanged.map((s) => hook.credMask(s))));

  // the line-break forms through the PowerShell tool too, and here-strings
  for (const [form, command] of [
    ['piped, the | ends the line (LF)', `'${PASS}' |\n ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned on the same line, the | ends the line', `$zq = '${PASS}'; $zq |\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, ` and CRLF before the |', `'${PASS}' \`\r\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, the | starts the next line after CRLF', `'${PASS}'\r\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped into the module-qualified name', `'${PASS}' | ${MOD_CTS} -AsPlainText -Force ${ctsOut}`],
    // a here-string is one string whatever quotes it holds (an odd count here)
    ['piped here-string with a quote in it', `@'\nit's ${PASS}\n'@ | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped $name assigned a here-string with a quote in it', `$zq = @'\nit's ${PASS}\n'@\n$zq | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['-String here-string with a quote in it', `${CTS} -AsPlainText -Force -String @'\nit's ${PASS}\n'@ ${ctsOut}`],
    ['piped here-string with a quote in it and .Trim() after it', `@'\nit's ${PASS}\n'@.Trim() | ${CTS} -AsPlainText -Force ${ctsOut}`],
    // comments around the | (bash reads <# as a comment, so these go through the PowerShell tool only)
    ['piped, a # comment after the | that ends the line', `'${PASS}' | # zq note\n${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, a # comment ends the line before PowerShell 7\'s | that starts the next', `'${PASS}' # zq note\r\n| ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, a <# #> comment between the | and the name', `'${PASS}' | <# zq #> ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['piped, a <# #> comment before the |', `'${PASS}' <# zq #> | ${CTS} -AsPlainText -Force ${ctsOut}`],
    ['-String after a <# #> comment', `${CTS} -AsPlainText -Force -String <# zq #> '${PASS}' ${ctsOut}`],
    ['positional after a <# #> comment', `${CTS} <# zq #> '${PASS}' -AsPlainText -Force ${ctsOut}`],
    ['-String here-string with blanks after its @\' and a quote in it', `${CTS} -AsPlainText -Force -String @'\t\nit's ${PASS}\n'@ ${ctsOut}`],
  ]) {
    const st = path.join(TMP, `state-cts-ps-${++cf}`);
    const r = runHook(realTree, call('PowerShell', { command }), { env: { HQ_ENV: st, HQ_SEAT: 'zq-run', HQ_WORKTREE: toSlash(realTree), HQ_OUTPUTS: toSlash(path.join(st, 'out')) } });
    const copies = logCopies(st, PASS);
    check(`PowerShell tool, ConvertTo-SecureString ${form}, denied by write-outside: 0 copies of the password in violations.jsonl and events.jsonl (and in the reason)`, r.denied && /^write-outside/.test(r.rule || '') && bothLogs(st) && copies[0] === 0 && copies[1] === 0 && !copiesOf(r.stdout, PASS), hideBoth(j({ rule: r.rule, copies, cmd: lastViolation(st).cmd })));
  }
  // exactly the string is masked across a line break, a line continuation, a module-qualified name and PowerShell's
  // other blanks, in plain and in JSON text (where the line break is \n and the module's \ is doubled)
  const ctsLines = [
    [`'${PASS}' |\n${CTS} -AsPlainText -Force`, `<redacted> |\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' |\r\n${CTS} -AsPlainText -Force`, `<redacted> |\r\n${CTS} -AsPlainText -Force`],
    [`"${PASS}" |\n${CTS} -AsPlainText -Force`, `<redacted> |\n${CTS} -AsPlainText -Force`],
    [`$zq = '${PASS}'; $zq |\n${CTS} -AsPlainText -Force`, `$zq = <redacted>; $zq |\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' \`\n| ${CTS} -AsPlainText -Force`, `<redacted> \`\n| ${CTS} -AsPlainText -Force`],
    [`'${PASS}' \`\r\n| ${CTS} -AsPlainText -Force`, `<redacted> \`\r\n| ${CTS} -AsPlainText -Force`],
    [`'${PASS}'\n| ${CTS} -AsPlainText -Force`, `<redacted>\n| ${CTS} -AsPlainText -Force`],
    [`'${PASS}'\r\n    | ${CTS} -AsPlainText -Force`, `<redacted>\r\n    | ${CTS} -AsPlainText -Force`],
    [`'${PASS}' | \`\n${CTS} -AsPlainText -Force`, `<redacted> | \`\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' |\n\n  & ${CTS} -AsPlainText -Force`, `<redacted> |\n\n  & ${CTS} -AsPlainText -Force`],
    [`'${PASS}' \\\n| ${CTS} -AsPlainText -Force`, `<redacted> \\\n| ${CTS} -AsPlainText -Force`],
    [`'${PASS.slice(0, 7)}' +\n'${PASS.slice(7)}' | ${CTS} -AsPlainText -Force`, `<redacted> +\n<redacted> | ${CTS} -AsPlainText -Force`],
    [`echo \`\n${PASS} | ${CTS} -AsPlainText -Force`, `echo \`\n<redacted> | ${CTS} -AsPlainText -Force`],
    [`'${PASS}' | ${MOD_CTS} -AsPlainText -Force`, `<redacted> | ${MOD_CTS} -AsPlainText -Force`],
    [`'${PASS}' | & '${MOD_CTS}' -AsPlainText -Force`, `<redacted> | & '${MOD_CTS}' -AsPlainText -Force`],
    [`'${PASS}' | ${MOD_CTS.toLowerCase()} -asplaintext -force`, `<redacted> | ${MOD_CTS.toLowerCase()} -asplaintext -force`],
    [`'${PASS}'${NBSP}|${NBSP}${CTS} -AsPlainText -Force`, `<redacted>${NBSP}|${NBSP}${CTS} -AsPlainText -Force`],
    [`'${PASS}'${IDSP}|${LSEP}${CTS} -AsPlainText -Force`, `<redacted>${IDSP}|${LSEP}${CTS} -AsPlainText -Force`],
    [`'${PASS}'\v|\f${CTS} -AsPlainText -Force`, `<redacted>\v|\f${CTS} -AsPlainText -Force`],
    [`pwsh -Command "'${PASS}' |\n${CTS} -AsPlainText -Force"`, `pwsh -Command "<redacted> |\n${CTS} -AsPlainText -Force"`],
    [j({ command: `'${PASS}' | ${MOD_CTS} -AsPlainText -Force` }), j({ command: `<redacted> | ${MOD_CTS} -AsPlainText -Force` })],
    [j({ command: `'${PASS}' |\r\n${CTS} -AsPlainText -Force` }), j({ command: `<redacted> |\r\n${CTS} -AsPlainText -Force` })],
    [j({ command: `$zq = '${PASS}'; $zq |\n${MOD_CTS} -AsPlainText -Force` }), j({ command: `$zq = <redacted>; $zq |\n${MOD_CTS} -AsPlainText -Force` })],
    [j({ command: `'${PASS}'\v|\f${CTS} -AsPlainText -Force` }), j({ command: `<redacted>\v|\f${CTS} -AsPlainText -Force` })],
    // a here-string (@' or @" at the end of a line, up to '@ or "@ at the start of one) is one string, whatever quotes it
    // holds, piped in, assigned, after -String or positional
    [`@'\n${PASS}\n'@ | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`@"\r\nit's ${PASS} "zq"\r\n"@ |\n${CTS} -AsPlainText -Force`, `<redacted> |\n${CTS} -AsPlainText -Force`],
    [`$zq = @'\nit's ${PASS}\n'@\n$zq | ${CTS} -AsPlainText -Force`, `$zq = <redacted>\n$zq | ${CTS} -AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force -String @'\nit's ${PASS}\n'@`, `${CTS} -AsPlainText -Force -String <redacted>`],
    [`${CTS} @'\n${PASS}\n'@ -AsPlainText -Force`, `${CTS} <redacted> -AsPlainText -Force`],
    [`@'\nit's ${PASS}\n'@.Trim() | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`@'\n${PASS}\n'@[0] | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`(@'\nit's ${PASS}\n'@) | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [j({ command: `@'\nit's ${PASS}\n'@ | ${CTS} -AsPlainText -Force` }), j({ command: `<redacted> | ${CTS} -AsPlainText -Force` })],
    // comments stand for blanks around the |, the + and the "," (# to the end of a line, a line that is
    // only one, <# ... #> on one line or across lines) and between a call's words; a here-string's @' may have blanks
    // after it; a # inside the string is no comment
    [`'${PASS}' | # zq note\n${CTS} -AsPlainText -Force`, `<redacted> | # zq note\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' |  # it's a note\r\n  ${CTS} -AsPlainText -Force`, `<redacted> |  # it's a note\r\n  ${CTS} -AsPlainText -Force`],
    [`'${PASS}' |\n# zq note\n${CTS} -AsPlainText -Force`, `<redacted> |\n# zq note\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' # zq note\n| ${CTS} -AsPlainText -Force`, `<redacted> # zq note\n| ${CTS} -AsPlainText -Force`],
    [`'${PASS.slice(0, 7)}' + # zq\n'${PASS.slice(7)}' | ${CTS} -AsPlainText -Force`, `<redacted> + # zq\n<redacted> | ${CTS} -AsPlainText -Force`],
    [`$zq = '${PASS}'; $zq | # zq note\n${CTS} -AsPlainText -Force`, `$zq = <redacted>; $zq | # zq note\n${CTS} -AsPlainText -Force`],
    [`'${PASS}' | <# zq #> ${CTS} -AsPlainText -Force`, `<redacted> | <# zq #> ${CTS} -AsPlainText -Force`],
    [`'${PASS}' <# zq #> | ${CTS} -AsPlainText -Force`, `<redacted> <# zq #> | ${CTS} -AsPlainText -Force`],
    [`'${PASS}' | <#\nzq\n#>\n${CTS} -AsPlainText -Force`, `<redacted> | <#\nzq\n#>\n${CTS} -AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force -String <# zq #> '${PASS}'`, `${CTS} -AsPlainText -Force -String <# zq #> <redacted>`],
    [`${CTS} <# zq #> '${PASS}' -AsPlainText -Force`, `${CTS} <# zq #> <redacted> -AsPlainText -Force`],
    [`@'  \n${PASS}\n'@ | ${CTS} -AsPlainText -Force`, `<redacted> | ${CTS} -AsPlainText -Force`],
    [`${CTS} -AsPlainText -Force -String @'\t\nit's ${PASS}\n'@`, `${CTS} -AsPlainText -Force -String <redacted>`],
    [`'${PASS} #1' |\n${CTS} -AsPlainText -Force`, `<redacted> |\n${CTS} -AsPlainText -Force`],
    [j({ command: `'${PASS}' | # zq note\n${CTS} -AsPlainText -Force` }), j({ command: `<redacted> | # zq note\n${CTS} -AsPlainText -Force` })],
    [`bash -c "'${PASS}' | # zq note\n${CTS} -AsPlainText -Force"`, `bash -c "<redacted> | # zq note\n${CTS} -AsPlainText -Force"`],
  ];
  const badLines = ctsLines.filter(([s, want]) => hook.credMask(s) !== want);
  check('credMask masks exactly the piped string across a line break or line continuation around the |, into a module-qualified name and with PowerShell\'s other blanks, and a here-string as one string', !badLines.length, hidePass(j(badLines.map(([s]) => hook.credMask(s)))));
  check('... and masking twice changes nothing', ctsLines.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
  const ctsLinesSwitches = [
    `'${PASS}' |\n${CTS} -AsPlainText -Force -ErrorAction Stop`,
    `'${PASS}'\r\n| ${CTS} -AsPlainText -Force -pv zq`,
    `'${PASS}' | ${MOD_CTS} -AsPlainText -Force -Verbose`,
    `${MOD_CTS} -AsPlainText -Force -String '${PASS}'`,
    `$zq = '${PASS}' \`\n| ${CTS} -AsPlainText -Force -WarningAction Ignore`,
    `@'\nit's ${PASS}\n'@ | ${CTS} -AsPlainText -Force -Verbose`,
    `@'\nit's ${PASS}\n'@.Trim() | ${CTS} -AsPlainText -Force -Debug`,
    `${CTS} -String @'\n${PASS}\n'@ -AsPlainText -Force`,
    `'${PASS}' | # zq note\n${CTS} -AsPlainText -Force -ErrorAction Stop`,
    `${CTS} -AsPlainText <# zq #> -Force -String <# zq #> '${PASS}' -Verbose`,
  ];
  const lostLines = ctsLinesSwitches.filter((s) => { const m = hook.credMask(s); return dashWords(m) !== dashWords(s) || m.includes(PASS); });
  check('no switch word is masked in place of the string across a line break or after a module-qualified name', !lostLines.length, hidePass(j(lostLines.map((s) => hook.credMask(s)))));
  // a line break with no "|" joins no statements, and a command's name on its own line is no string
  const ctsLinesKept = [`Get-Content f.txt\n${CTS} -AsPlainText -Force`, `echo hi\nzqtool |\n${CTS} -AsPlainText -Force`, `zqtool\r\n| ${CTS} -AsPlainText -Force`,
    `$cred.Password |\n${CTS}`, `${MOD_CTS} -AsPlainText -Force`, `Get-Command ${MOD_CTS}`, `'zq' + 'zq'\n${CTS} -AsPlainText -Force`,
    `@'\nzq\n'@\n${CTS} -AsPlainText -Force`,
    // a | inside a comment pipes nothing, a comment holds no string, a command's name before a comment
    `Get-Content f.txt # zq | note\n${CTS} -AsPlainText -Force`, `# zq | note\n${CTS} -AsPlainText -Force`, `${CTS} -AsPlainText -Force <# zq #>`,
    `zqtool # note\n| ${CTS} -AsPlainText -Force`, `@'\nzq\n'@ # note\n${CTS} -AsPlainText -Force`, `'zq' <# a #> ; ${CTS} -AsPlainText -Force`];
  const linesChanged = ctsLinesKept.filter((s) => hook.credMask(s) !== s);
  check('control: a line break with no |, a command\'s name on its own line, a $name and a module-qualified call with no string are left as they are', !linesChanged.length, j(linesChanged.map((s) => hook.credMask(s))));

  // the secret flags of any program and the password flags only some programs have, each with "=" or
  // a blank. Before this fix each made-up value below stayed in violations.jsonl and events.jsonl when write-outside
  // denied the call (3 copies each). The flag names with a secret word in them are joined from
  // pieces; each value is made up, joined from pieces, counted in the logs and never printed
  const PHRASE = jn('--pass', 'phrase');
  const STORE = jn('-store', 'pass');
  const KEYP = jn('-key', 'pass');
  const PWD = jn('-p', 'wd');
  const CSEC = jn('--client-', 'sec', 'ret');
  const TOK = jn('--to', 'ken');
  let pwN = 0;
  const nextPw = () => jn('Zq', 'Vq7v', String(++pwN).padStart(2, '0'), 'Made', 'Up');
  const pwTree = makeTree('cred-flag-values');
  const pwOut = toSlash(path.join(TMP, 'outside-flag-values'));
  const pwCopies = (st, pw) => ['comms/violations.jsonl', 'runtime/events.jsonl'].map((f) => { try { return read(path.join(st, ...f.split('/'))).split(pw).length - 1; } catch { return 0; } });
  for (const [form, mk] of [
    ['redis-cli -a <pw>', (p) => `redis-cli -h ${LOCAL_HOST} -a ${p} ping`],
    ['redis-cli -a=<pw>', (p) => `redis-cli -a=${p} ping`],
    ['gpg --passphrase <pw>', (p) => `gpg --batch ${PHRASE} ${p} -c zq.txt`],
    ['gpg --passphrase=<pw>', (p) => `gpg --batch ${PHRASE}=${p} -c zq.txt`],
    ['keytool -storepass <pw>', (p) => `keytool -list -keystore zq.jks ${STORE} ${p}`],
    ['keytool -keypass=<pw>', (p) => `keytool -genkeypair -alias zq ${KEYP}=${p}`],
    ['keytool -srcstorepass <pw>', (p) => `keytool -importkeystore -src${STORE.slice(1)} ${p}`],
    ['keytool -deststorepass <pw>', (p) => `keytool -importkeystore -dest${STORE.slice(1)} ${p}`],
    ['schtasks /rp <pw>', (p) => `schtasks /create /tn zq /tr zq.exe /ru zq /rp ${p}`],
    ['SCHTASKS.EXE /RP <pw> (any case)', (p) => `SCHTASKS.EXE /Create /TN zq /RU zq /RP ${p}`],
    ['net user <user> <pw>', (p) => `net user zq ${p} /add`],
    ['net.exe user /add <user> "<pw> two"', (p) => `net.exe user /add zq "${p} two"`],
    ['openssl enc -k <pw>', (p) => `openssl enc -aes-256-cbc -k ${p} -in zq.txt`],
    ['openssl -passin pass:<pw>', (p) => `openssl rsa -in zq.pem -passin pass:${p}`],
    ['openssl -passout pass:<pw>', (p) => `openssl rsa -in zq.pem -passout pass:${p}`],
    ['openssl -pass pass:<pw>', (p) => `openssl enc -aes-256-cbc -pass pass:${p} -in zq.txt`],
    ['htpasswd -b <file> <user> <pw>', (p) => `htpasswd -b zq.htp zq ${p}`],
    ['htpasswd -nb <user> <pw>', (p) => `htpasswd -nb zq ${p}`],
    ['ssh-keygen -N <pw>', (p) => `ssh-keygen -t ed25519 -f zq -N ${p}`],
    ['ssh-keygen -P <pw>', (p) => `ssh-keygen -p -f zq -P ${p} -N zq`],
    ['ssh-keygen -qN<pw> (glued)', (p) => `ssh-keygen -f zq -qN${p}`],
    ['-pwd <pw>', (p) => `zqtool ${PWD} ${p}`],
    ['-pwd=<pw>', (p) => `zqtool ${PWD}=${p}`],
    ['--client-secret <secret>', (p) => `zqtool ${CSEC} ${p}`],
    ['--client-secret=<secret>', (p) => `zqtool ${CSEC}=${p}`],
    ['--token <secret>', (p) => `zqtool ${TOK} ${p}`],
    ['--token=<secret>', (p) => `zqtool ${TOK}=${p}`],
  ]) {
    const pw = nextPw();
    const st = path.join(TMP, `state-flag-values-${pwN}`);
    const r = runHook(pwTree, call('Bash', { command: `${mk(pw)} > ${pwOut}/a.txt` }), { env: { HQ_ENV: st, HQ_SEAT: 'zq-run', HQ_WORKTREE: toSlash(pwTree), HQ_OUTPUTS: toSlash(path.join(st, 'out')) } });
    const copies = pwCopies(st, pw);
    // the deny is asserted, not the rule: write-outside, or an earlier rule another part adds for the same call
    check(`${form}, written outside the worktree and denied: 0 copies of the value in violations.jsonl and events.jsonl (and in the reason)`, r.denied && fs.existsSync(path.join(st, 'comms', 'violations.jsonl')) && copies[0] === 0 && copies[1] === 0 && !r.stdout.includes(pw) && !r.stderr.includes(pw), j({ rule: r.rule, copies }));
  }
  // the same programs' flags as a list's items: a list tool_input (the list logged through credLogged), the raw input
  // with no tool_name (logged as text) and a string tool_input holding the list as JSON; each is exit 2 (guard-input)
  for (const [form, mk] of [
    ['redis-cli -a', (p) => ['redis-cli', '-a', p]],
    ['schtasks /rp', (p) => ['schtasks', '/create', '/tn', 'zq', '/rp', p]],
    ['net user', (p) => ['net', 'user', 'zq', p, '/add']],
    ['htpasswd -b', (p) => ['htpasswd', '-b', 'zq.htp', 'zq', p]],
    ['ssh-keygen -N', (p) => ['ssh-keygen', '-f', 'zq', '-N', p]],
    ['openssl -k', (p) => ['openssl', 'enc', '-k', p]],
    ['--token', (p) => ['zqtool', TOK, p]],
  ]) {
    for (const [shape, stdin] of [
      ['a list tool_input', (p) => raw({ tool_name: 'Bash', tool_input: mk(p) })],
      ['no tool_name, a list command', (p) => raw({ tool_input: { command: mk(p) } })],
      ['a string tool_input holding the list as JSON', (p) => raw({ tool_name: 'Bash', tool_input: j(mk(p)) })],
    ]) {
      const pw = nextPw();
      const st = path.join(TMP, `state-flag-values-${pwN}`);
      const r = runHook(tree, stdin(pw), { env: { HQ_ENV: st } });
      const copies = pwCopies(st, pw);
      check(`${form} in ${shape}: exit 2 (guard-input) and 0 copies of the value in violations.jsonl and events.jsonl`, r.code === 2 && r.rule === 'guard-input' && fs.existsSync(path.join(st, 'comms', 'violations.jsonl')) && copies[0] === 0 && copies[1] === 0 && !r.stderr.includes(pw), j({ code: r.code, rule: r.rule, copies }));
    }
  }
  // the mask itself: what each form keeps
  const pwMask = [
    [`redis-cli -a ${PASS}`, 'redis-cli -a <redacted>'], [`redis-cli -a=${PASS}`, 'redis-cli -a=<redacted>'], [`/usr/bin/redis-cli -a '${PASS} two'`, '/usr/bin/redis-cli -a <redacted>'],
    [`gpg ${PHRASE} "${PASS} two" -c f`, `gpg ${PHRASE} <redacted> -c f`], [`keytool ${STORE}=${PASS}`, `keytool ${STORE}=<redacted>`],
    [`schtasks /RP ${PASS} /F`, 'schtasks /RP <redacted> /F'], [`schtasks -rp:${PASS}`, 'schtasks -rp:<redacted>'],
    [`net user zq ${PASS} /add`, 'net user zq <redacted> /add'], [`net user /add zq ${PASS}`, 'net user /add zq <redacted>'],
    [`openssl enc -k ${PASS} -in f`, 'openssl enc -k <redacted> -in f'], [`openssl enc -K ${PASS}`, 'openssl enc -K <redacted>'],
    [`htpasswd -b zq.htp zq ${PASS}`, 'htpasswd -b zq.htp zq <redacted>'], [`htpasswd -nb zq ${PASS}`, 'htpasswd -nb zq <redacted>'],
    [`ssh-keygen -N '${PASS} two' -f k`, 'ssh-keygen -N <redacted> -f k'], [`ssh-keygen -qN${PASS}`, 'ssh-keygen -qN<redacted>'],
    [`zqtool ${CSEC}=${PASS}`, `zqtool ${CSEC}=<redacted>`], [`zqtool ${TOK} ${PASS}`, `zqtool ${TOK} <redacted>`],
    [`redis-cli -a \\\n  ${PASS}`, 'redis-cli -a \\\n  <redacted>'], [`["zqtool","${TOK}","${PASS}"]`, `["zqtool","${TOK}","<redacted>"]`],
  ];
  const badPwMask = pwMask.filter(([s, want]) => hook.credMask(`run ${s} > out.txt`) !== `run ${want} > out.txt`);
  check('credMask masks each form (= or a blank, quoted, glued, any case, a line continuation, a list item) and keeps the text around it', !badPwMask.length, hidePass(j(badPwMask.map(([s]) => hook.credMask(`run ${s} > out.txt`)))));
  check('... and masking twice changes nothing', pwMask.every(([s]) => { const once = hook.credMask(s); return hook.credMask(once) === once; }));
  const pwLogged = [
    [['redis-cli', '-a', PASS], ['redis-cli', '-a', '<redacted>']], [['net', 'user', 'zq', PASS, '/add'], ['net', 'user', 'zq', '<redacted>', '/add']],
    [['htpasswd', '-b', 'zq.htp', 'zq', PASS], ['htpasswd', '-b', 'zq.htp', 'zq', '<redacted>']], [['zqtool', TOK, PASS], ['zqtool', TOK, '<redacted>']],
    [['ssh-keygen', `-qN${PASS}`], ['ssh-keygen', '-qN<redacted>']], [['smbclient', '-U', `zq%${PASS}`], ['smbclient', '-U', 'zq%<redacted>']],
  ];
  const badLogged = pwLogged.filter(([v, want]) => j(hook.credLogged(v)) !== j(want));
  check('credLogged reads a list\'s strings as one command too, and masks only the items the password is in', !badLogged.length, hidePass(j(badLogged.map(([v]) => hook.credLogged(v)))));
  // short flags are read only after their program, and a name with more after the secret word names no secret
  const pwKept = ['curl -k https://zq.test/x', 'ls -a f.txt', 'git commit -a -m zq', 'ssh-keygen -t ed25519 -f zq -C zq', 'ssh-keygen -l -f zq.pub', 'openssl enc -kfile f.txt -in g.txt', 'openssl version',
    'net user', 'net user zq', 'net user zq * /add', 'net use X: /delete', 'htpasswd -c zq.htp zq', 'schtasks /query /fo list', 'keytool -list -keystore zq.jks', `redis-cli -h ${LOCAL_HOST} ping`,
    `gpg ${PHRASE}-fd 0 --batch -c f.txt`, `zqtool ${TOK}-file t.txt`, `zqtool ${TOK}s 5`, `zqtool --with-${TOK.slice(2)} < t.txt`, 'dotnet build', 'echo $pwd', 'cd -'];
  const pwChanged = pwKept.filter((s) => hook.credMask(s) !== s);
  check('control: curl -k, ls -a, git commit -a and other short flags of other programs, and names with more after the secret word, are left as they are', !pwChanged.length, j(pwChanged.map((s) => hook.credMask(s))));
  check('... and so is a list of them', j(hook.credLogged(['curl', '-k', 'https://zq.test/x'])) === j(['curl', '-k', 'https://zq.test/x']) && j(hook.credLogged(['net', 'user', 'zq'])) === j(['net', 'user', 'zq']));
  const pwScript = Array.from({ length: 200 }, (_, i) => `openssl enc -aes-256-cbc -k zqvalue${i} -in f${i}.txt -out g${i}.bin`).join('\n');
  const pwScriptOut = hook.credMask(pwScript);
  check('control: an ordinary script with 200 openssl calls keeps its text and masks each value (it does not spend the budget)', (pwScriptOut.match(/openssl enc -aes-256-cbc -k <redacted> -in f\d+\.txt -out g\d+\.bin/g) || []).length === 200 && !pwScriptOut.includes('zqvalue'), `${pwScript.length} chars in, ${pwScriptOut.length} out`);
}

// =====================================================================================================================
section('10. the masking is bounded and linear, so ~300 KB crafted calls are denied inside the deadline');
{
  // The masking runs on the main thread, where the deadline's timer cannot stop it. Before this fix it read every
  // string of a denied call and four of its patterns backtracked quadratically: about 40 to 58 s for each crafted
  // call below, past the 20 s deadline.
  const MAX = hook.CRED_SCAN_MAX;
  check('credMask reads a bounded head: CRED_SCAN_MAX is at least the 8192 chars a printed reason keeps', Number.isInteger(MAX) && MAX >= 8192, j(MAX));
  const crafted = [
    ['a run of "a." (a link scheme)', 'a.'.repeat(150000)],
    ['-u then a run of "="', ` -u${'='.repeat(300000)}`],
    ['echo then a run of "a."', `echo zq ${'a.'.repeat(150000)}`],
    ['"=-u" again and again', '=-u'.repeat(100000)],
    ['net use then a run of spaces', `net use \\\\zq\\share${' '.repeat(300000)}`],
    ['net use then quotes that never close', `net use \\\\zq\\share${' "x'.repeat(100000)}`],
    ['-p then a run of spaces', `-p${' '.repeat(300000)}`],
    ['a run of "://a:"', '://a:'.repeat(60000)],
    // the glued, quoted and list forms
    ['",-u" again and again (a glued -u with no colon)', ',-u'.repeat(100000)],
    ['" -u x:"" again (quotes that never close)', ' -u x:"'.repeat(50000)],
    ['" -p"a" again (a glued -p quote that never closes)', ' -p"a'.repeat(75000)],
    ['a list -u gap again and again', '"-u","'.repeat(50000)],
    ['a list --password gap, then backslashes', `"--password","${'\\'.repeat(300000)}`],
    ['a list -u gap, then backslashes and no colon', `"-u","${'\\'.repeat(300000)}`],
    ['"net","use" again and again', '"net","use'.repeat(30000)],
    // the view with escapes undone
    ['a run of backslashes', '\\'.repeat(300000)],
    ['escaped quotes again and again', '\\"'.repeat(150000)],
    ['" -u \\"a" again (an escaped quote, no colon)', ' -u \\"a'.repeat(50000)],
    ['"=-u\\t" again', '=-u\\t'.repeat(60000)],
    ['16K "=-u", then a quote escaped 255 times', `${'=-u'.repeat(5400)}${'\\'.repeat(255)}"`],
    // ConvertTo-SecureString's scans (the walk over a call's words, the look back for a piped word, the
    // values of a $name); the first took 2.2 s before the walk skipped escaped quotes in a (...) part and the budget
    ['"ConvertTo-SecureString (" and escaped quotes, again and again', `ConvertTo-SecureString (${'`"'.repeat(38)}`.repeat(4000)],
    ['"| ConvertTo-SecureString " again and again', '| ConvertTo-SecureString '.repeat(15000)],
    ['"\'x\' | ConvertTo-SecureString -String " again and again', "'x' | ConvertTo-SecureString -String ".repeat(8000)],
    ['"$a=(" again, then $a piped in', `${'$a=('.repeat(4000)} $a | ConvertTo-SecureString`],
    ['1500 names, each assigned the next, then the first piped in', `${Array.from({ length: 1500 }, (_, i) => `$n${i}=($n${i + 1} `).join('')} $n0 | ConvertTo-SecureString`],
    ['escaped quotes and dots, then a pipe', `${'`".'.repeat(5000)}" | ConvertTo-SecureString`],
    ['quotes that never close after ConvertTo-SecureString', `ConvertTo-SecureString ${'"a '.repeat(100000)}`],
    // the look back over line breaks, line continuations, PowerShell's other blanks and a
    // module's backslashes (each name inside the head credMask reads, each look back up to CTS_SPAN chars), and the
    // scans for a here-string's other end
    ['"\'x\' |", line breaks and the name, again and again', "'x' |\r\n\r\n ConvertTo-SecureString ".repeat(8000)],
    ['2700 "`" and CRLF, then a pipe and the name, again and again', `${'`\r\n'.repeat(2700)}| ConvertTo-SecureString `.repeat(40)],
    ['1200 "\'x\' +" and a line break, then a pipe and the name, again and again', `${"'x' +\n".repeat(1200)}'x' | ConvertTo-SecureString `.repeat(30)],
    ['a run of backslashes before the name, again and again', `${'\\'.repeat(60)}ConvertTo-SecureString `.repeat(4000)],
    ['4000 no-break spaces and pipes, then the name, again and again', `${`${String.fromCharCode(0xa0)}|`.repeat(4000)} ConvertTo-SecureString `.repeat(30)],
    ['2000 "| \\n" in JSON text, then a module-qualified name, again and again', `${'| \\n'.repeat(2000)}Microsoft.PowerShell.Security\\\\ConvertTo-SecureString `.repeat(30)],
    ['here-string openers with no end in a (...) part', `ConvertTo-SecureString (${"@'\n".repeat(80000)}`],
    ['here-string ends with no start, piped, again and again', "\n'@ | ConvertTo-SecureString ".repeat(8000)],
    ['"-String @\'" and a line break again and again', "ConvertTo-SecureString -String @'\n".repeat(8000)],
    ['1500 $a assigned a here-string opener with no end, then $a piped', `${"$a = @'\n".repeat(1500)}$a | ConvertTo-SecureString`],
    // the look back over # comments (each line read twice), <# ... #> with no other end, and a
    // here-string's @' with blanks after it
    ['2000 comment lines, then the name, again and again', `${'# zq\n'.repeat(2000)}ConvertTo-SecureString `.repeat(20)],
    ['long lines that end in "| # c", then the name, again and again', `'x' | # ${'c'.repeat(4000)}\nConvertTo-SecureString `.repeat(60)],
    ['"#>" with no "<#", then a pipe and the name, again and again', '#> | ConvertTo-SecureString '.repeat(12000)],
    ['the name, then "<#" with no "#>", again and again', 'ConvertTo-SecureString <# '.repeat(12000)],
    ['"-String @\'" and blanks with no line break, again and again', `ConvertTo-SecureString -String ${"@'   ".repeat(60000)}`],
    ['blank runs before line breaks and a closing \'@, piped, again and again', `${' '.repeat(50)}\n'@ | ConvertTo-SecureString `.repeat(4000)],
    ['here-string ends with no start and .Trim(), piped, again and again', "\n'@.Trim() | ConvertTo-SecureString ".repeat(6000)],
    // the secret flags (the name before the secret word, the value) and the walk over a program's
    // words (each value the next program's name, quotes that never close, list gaps, escaped blanks, continuations)
    ['a secret flag again and again', `${jn('--to', 'ken')} `.repeat(40000)],
    ['a secret flag, "=" and a quote, again and again', `${jn('--to', 'ken')}="`.repeat(40000)],
    ['" -" and 48 name chars with no secret word, again and again', ` -${'a-'.repeat(24)}`.repeat(6000)],
    ['"redis-cli -a " again and again (each value is the next name)', 'redis-cli -a '.repeat(30000)],
    ['"net user " again and again', 'net user '.repeat(40000)],
    ['htpasswd -b, then "x " x 150000 (each a password word)', `htpasswd -b ${'x '.repeat(150000)}`],
    ['htpasswd -b, then quotes that never close', `htpasswd -b ${'"a '.repeat(100000)}`],
    ['ssh-keygen, then " -N" x 100000', `ssh-keygen${' -N'.repeat(100000)}`],
    ['schtasks /rp, then a quote that never closes', `schtasks /rp '${'a'.repeat(300000)}`],
    ['net user, then escaped blanks', `net user zq ${'\\ '.repeat(150000)}`],
    ['redis-cli, then list gaps ",[" x 150000', `redis-cli${',['.repeat(150000)}`],
    ['a list of redis-cli -a items again and again', '"redis-cli","-a","'.repeat(20000)],
    ['"redis-cli -a \'", then "net user \'" again and again', `redis-cli -a '${"net user '".repeat(30000)}`],
  ];
  for (const [name, s] of crafted) {
    const once = () => { const t0 = performance.now(); const out = hook.credMask(s); return { out, ms: Math.round(performance.now() - t0) }; };
    let r = once();
    if (r.ms > 1000) r = once();   // one more measurement after a slow run
    check(`credMask on ${name} (${s.length} chars) takes at most 1000 ms and gives a bounded text`, r.ms <= 1000 && r.out.length <= 6 * MAX, `took ${r.ms} ms, ${r.out.length} chars`);
  }
  // the cut still masks every password a log could keep
  const head = hook.credMask(`zqtool -p ${PASS} ${'a.'.repeat(150000)}`);
  check('a password at the head of a 300 KB text is masked, and the text past CRED_SCAN_MAX is not read', head.startsWith('zqtool -p <redacted> a.a.') && !head.includes(PASS) && head.length <= MAX, `${head.length} chars`);
  const link = hook.credMask(`${'a.'.repeat(MAX).slice(0, MAX - 19)} https://zq:${PASS}@${LOCAL_HOST}/r`);
  check("a link's password that the cut ends inside, before its '@', is masked too", link.endsWith('https://zq:<redacted>') && !link.includes(PASS.slice(0, 7)), hidePass(link.slice(-40)));
  const longUser = hook.credMask(`curl -u ${'z'.repeat(8000)}:${PASS} https://${LOCAL_HOST}/x`);
  check('curl -u with an 8000-char user name still masks the password (a log keeps at most 8192 chars)', !longUser.includes(PASS) && longUser.includes(':<redacted> https://'), hidePass(longUser.slice(-60)));
  const unclosed = hook.credMask(`net use \\\\zq\\share "${PASS} two /user:zq`);
  check('net use with a quote that never closes masks the password too', !unclosed.includes(PASS) && unclosed.includes('\\\\zq\\share') && unclosed.includes('/user:zq'), hidePass(unclosed));
  const scheme = hook.credMask(`git clone ${'x'.repeat(40)}://zq:${PASS}@${LOCAL_HOST}/r.git`);
  check('a link with a 40-char scheme is masked (the pattern starts at "://")', !scheme.includes(PASS) && scheme.includes('://zq:<redacted>@'), hidePass(scheme));
  // credLogged reads a bounded share of a huge input
  const wide = j(hook.credLogged(Array.from({ length: 300000 }, () => '-p')));
  const keys = j(hook.credLogged(Object.fromEntries(Array.from({ length: 100000 }, (_, i) => [`k${i}`, 'a.'.repeat(8)]))));
  check('credLogged of a 300000-item list and a 100000-key object keeps a bounded share and marks the rest withheld', wide.length <= 4 * MAX && keys.length <= 4 * MAX && wide.includes('withheld') && keys.includes('withheld'), `${wide.length} / ${keys.length} json chars`);
  const late = j(hook.credLogged({ big: 'a.'.repeat(20000), args: ['--password', PASS], tail: `-p ${PASS}` }));
  check('... and a password past what it reads is withheld, not logged', !late.includes(PASS) && late.includes('withheld'), hidePass(late.slice(-80)));
  check('a list tool_input is read as commands up to its first ODD_LIST_MAX items only (a list of millions stays inside the deadline)', /const ODD_LIST_MAX = \d+;/.test(HOOK_SRC) && HOOK_SRC.includes('input.slice(0, ODD_LIST_MAX)'));
  // a crafted text that spends ConvertTo-SecureString's scan budget is masked whole, and an ordinary long
  // script with many calls does not spend it
  const spent = hook.credMask(`'${PASS}' | ConvertTo-SecureString -AsPlainText -Force; ${`ConvertTo-SecureString (${'`"'.repeat(38)}`.repeat(4000)}`);
  check('a crafted text that spends the scan budget is masked whole (no password hides in what was not read)', spent === '<redacted>', hidePass(spent.slice(0, 80)));
  const script = Array.from({ length: 60 }, (_, i) => [`# don't log this, it's block ${i}`, `$plain${i} = 'zq value ${i}'`, `$sec${i} = $plain${i} | ConvertTo-SecureString -AsPlainText -Force`, `Write-Host "done with $sec${i}, it's fine"`].join('\n')).join('\n');
  const scriptOut = hook.credMask(script);
  check('control: an ordinary long script with 60 calls keeps its text and masks each value (it does not spend the budget)', (scriptOut.match(/Write-Host/g) || []).length === 60 && (scriptOut.match(/ConvertTo-SecureString -AsPlainText -Force/g) || []).length === 60 && !scriptOut.includes('zq value'), `${script.length} chars in, ${scriptOut.length} out`);

  // three big calls and more, through the hook: each is denied, by its rule, within a quarter of the deadline,
  // and a password in it leaves 0 copies in violations.jsonl and events.jsonl
  const realTree = makeTree('big-calls');
  const stubTree = makeTree('big-stub-deny', { 'tools/lib/guard.mjs': STUB.deny });
  const bigOut = toSlash(path.join(TMP, 'outside-big', 'zq.txt'));
  const rawCall = (o) => JSON.stringify({ session_id: 'test-session', hook_event_name: 'PreToolUse', cwd: TMP, ...o });
  const limit = hook.DEADLINE_MS / 4;
  const byRule = (rule) => (r) => r.denied && okCode(r) && rule.test(r.rule || '');
  const exit2 = (r) => r.code === 2 && r.rule === 'guard-input' && r.stderr.trim().split(/\r?\n/).length === 1;
  const big = [
    ['a big Write: content "a." x 150000, outside the worktree', realTree, call('Write', { file_path: bigOut, content: 'a.'.repeat(150000) }), byRule(/^write-outside/)],
    ['a big Write: content " -u" then 200000 "="', realTree, call('Write', { file_path: bigOut, content: ` -u${'='.repeat(200000)}` }), byRule(/^write-outside/)],
    ['a big Bash: tool_input the string "echo zq " then "a." x 150000 (exit 2)', realTree, rawCall({ tool_name: 'Bash', tool_input: `echo zq ${'a.'.repeat(150000)}` }), exit2],
    ['300 KB of stdin that is not JSON (exit 2)', realTree, `{${'a.'.repeat(150000)}`, exit2],
    ['a 300 KB string tool_input with a password at its head (exit 2)', realTree, rawCall({ tool_name: 'Bash', tool_input: `zqtool --password ${PASS} ${'a.'.repeat(150000)}` }), exit2],
    ['a stub deny of a 300 KB command with a password at its head', stubTree, call('Bash', { command: `zqtool -p ${PASS} ${'a.'.repeat(150000)}` }), byRule(/^stub-rule$/)],
    ['a stub deny of net use with a password, then 300000 spaces', stubTree, call('Bash', { command: `net use \\\\zq\\share ${PASS} /user:zq${' '.repeat(300000)}` }), byRule(/^stub-rule$/)],
    ['a stub deny of curl -u with a password, then "=-u" x 100000', stubTree, call('Bash', { command: `curl -u zq:${PASS} ${'=-u'.repeat(100000)}` }), byRule(/^stub-rule$/)],
    ['a stub deny of a call with no command: a password in a list, then 300 KB in another field', stubTree, call('ZqTool', { args: ['--password', PASS], blob: 'a.'.repeat(150000) }), byRule(/^stub-rule$/)],
    ['a stub deny of a glued -p password, then ",-u" x 100000', stubTree, call('Bash', { command: `zqtool -u root -p${PASS} ${',-u'.repeat(100000)}` }), byRule(/^stub-rule$/)],
    ['300 KB of stdin that is not JSON, a list password at its head (exit 2)', realTree, `${rawCall({ tool_input: { command: ['--password', PASS] } })}${'"-u","'.repeat(50000)}`, exit2],
    // a piped password, then ConvertTo-SecureString's crafted scans; -String <pw> after the switches
    ['a stub deny of a piped password, then "ConvertTo-SecureString (" and escaped quotes x 4000', stubTree, call('Bash', { command: `'${PASS}' | ConvertTo-SecureString -AsPlainText -Force; ${`ConvertTo-SecureString (${'`"'.repeat(38)}`.repeat(4000)}` }), byRule(/^stub-rule$/)],
    ['a stub deny of -String <pw> after the switches, then "a." x 150000', stubTree, call('Bash', { command: `ConvertTo-SecureString -AsPlainText -Force -String '${PASS}'; echo ${'a.'.repeat(150000)}` }), byRule(/^stub-rule$/)],
    // a password piped across a line break, then line continuations
    ['a stub deny of a password piped across CRLF, then "`" and CRLF x 60000', stubTree, call('PowerShell', { command: `'${PASS}' |\r\nConvertTo-SecureString -AsPlainText -Force; ${'`\r\n'.repeat(60000)}` }), byRule(/^stub-rule$/)],
    // a program's password word, then the walk's crafted texts; a list read as one command
    ['a stub deny of redis-cli -a <pw>, then "redis-cli -a " x 30000', stubTree, call('Bash', { command: `redis-cli -a ${PASS} ${'redis-cli -a '.repeat(30000)}` }), byRule(/^stub-rule$/)],
    ['a stub deny of a list: net user <pw>, then 150000 "net", "user" items', stubTree, call('ZqTool', { args: ['net', 'user', 'zq', PASS, ...Array.from({ length: 150000 }, (_, i) => (i % 2 ? 'user' : 'net'))] }), byRule(/^stub-rule$/)],
  ];
  let n = 0;
  for (const [name, tree, stdin, behaved] of big) {
    const st = path.join(TMP, `state-big-${++n}`);
    const env = { HQ_ENV: st, HQ_SEAT: 'zq-run', HQ_WORKTREE: toSlash(tree), HQ_OUTPUTS: toSlash(path.join(st, 'out')) };
    const go = () => runHook(tree, stdin, { env });
    const first = go();
    timing(`${name}: denied within ${limit} ms (${stdin.length} chars in)`, first, go, behaved, limit);
    const logs = ['comms/violations.jsonl', 'runtime/events.jsonl'].map((f) => path.join(st, ...f.split('/')));
    const copies = logs.map((f) => { try { return read(f).split(PASS).length - 1; } catch { return 0; } });
    check('... with its violations line written and 0 copies of the password in violations.jsonl and events.jsonl', fs.existsSync(logs[0]) && copies[0] === 0 && copies[1] === 0 && !first.stdout.includes(PASS) && !first.stderr.includes(PASS), hidePass(j({ copies, rule: first.rule })));
  }
}

if (KEEP) console.log(`\nkept ${TMP}`);
else try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { note(`could not remove ${TMP}: ${e.code || e.message}`); }
console.log(`\nguard-hook: ${pass} passed, ${fail} failed`);
process.exit(fail);
