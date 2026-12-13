#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The one sign-in runner: no third-party sign-in in a run, and the CLI's own sign-in
// passed through exactly (tools/lib/run-env.mjs, hooked into tools/lib/runner.mjs; its old file name re-exports it).
// Placeholders only: never a real provider call, never a real credential or a copy of one, no provider CLI ever runs, no
// server, no npm and no network. The CLI is tools/lib/mock-claude.mjs: runner.mjs runWorker starts it, and section 10
// asks it `auth status` directly.
// Before any Partwise module loads, the suite drops HQ, points HQ_ENV at a scratch state folder and the CLI's config
// folder variable at a scratch CLI folder, puts a scratch bin folder first on PATH and plants placeholder third-party
// sign-ins: token variables in upper, lower and mixed case (every name of the UNSET list, among them names only that list
// catches; names only TOKEN_NAME_RE or SECRET_SUFFIX_RE catch), an askpass, an agent socket (names only GIT_DROP catches)
// and an inherited GIT_CONFIG_PARAMETERS. It wraps every path-taking fs function to record the paths it is given, and
// plants look-alikes of per-person config folders (<state>\users\worker-1 and <state>\config-lookalike, each with a
// settings.json) that nothing may touch.
// 1. Modules: runner.mjs's static imports resolve, with none of the cut modules anywhere in them; runWorker, seatModel,
//    killTree and isClaudePid are exported; the old file name re-exports run-env.mjs; git-failfast.mjs loads unchanged;
//    outside a guarded scratch process run folders go to the OS temp folder; the planted names exercise every rule.
// 2. Control: a stand-in command-line tool (a node script in scratch) finds every planted sign-in and token under
//    process.env, and git asks the scratch global config's fake credential helper and gets its placeholder answer.
// 3. For every role (work, critic, planner, steward, report, warmup), the env runner.mjs workerEnv builds: it passes
//    checkRunEnv against process.env; its run folder is a fresh hq-env-<task4>-<part>-<role>-* folder in the OS temp
//    folder, outside the worktree, the repo and the state folder, holding only empty folders and zero-byte files; every
//    config variable points into it; every planted token, askpass and agent variable is unset (any case), the inherited
//    GIT_CONFIG_PARAMETERS is replaced, no name of the UNSET or GIT_DROP lists is left and no other name holds a token
//    word or ends in KEY, _PAT, DSN or WEBHOOK; HOME, USERPROFILE, APPDATA, LOCALAPPDATA, PATH (the bin folder still
//    first), TEMP, TMP, SystemRoot, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM, HQ_PORTS and the CLI's own sign-in variables
//    are as process.env has them; the hook context is the run's; the git entries (the last credential.helper entry
//    empty, so the credential.helper git uses is empty), settings and run identity are in place; the stand-in tool
//    finds no sign-in and no token and looks only in the run folder; git credential fill fails for want of credentials
//    (prompts disabled, not a config error), no credentials come back and the fake helper is never asked. Then: a
//    run's own GIT_CONFIG_COUNT=1 override still never
//    asks it (and, as a control, does once GIT_CONFIG_PARAMETERS is gone too); the run identity is the made-up example
//    identity, and commits get it, also in a folder whose conditional include names a work identity (the user's env's
//    commit there gets that one, as a control); process.env is unchanged; releaseRunEnv removes every run folder.
// 4. runWorker on the mock CLI, every role: the start line, one run-env line right after it (ok, the run folder, the
//    unset and redirected counts, git credential helper off, the CLI sign-in untouched) and the end line; the CLI ran
//    once and answered; the run folder is gone.
// 5. One run in detail: the handle, the start line (permission mode and guard check: no bypass mode while
//    guard-installed.mjs cannot load), the CLI's arguments (--settings <state>/runtime/run-settings.json, the rendered
//    guard settings, and no other settings file; --strict-mcp-config, so no claude.ai
//    connector is offered), label and hook context, its config folder variable exactly as
//    given, the placeholder key variable, no third-party token variable and no session marker (MOCK_ENV_DUMP: names
//    only); what the CLI's own child inherited (MOCK_SPAWN: the run folder, the config variables in it, the git entries
//    and reset, prompts off, the run identity); with the config folder variable unset the CLI gets it unset; a key shape
//    the CLI prints is masked in out.jsonl and in the result text.
// 6. Refusals that start no CLI: a prompt that starts with a slash command, and a run whose folder cannot be made (TEMP
//    under a file): an error that names the reason and holds no limit, the end line with code 1, and for the second one
//    run-env line with ok false and one warn event with the run's label and part; and a run whose guard install check
//    fails (runSettingsArgs throws): a guard-refused line, the one-line reason, one guard-refused event.
// 7. checkRunEnv fails on tampered envs and names each variable, never its value (token names in any case, names only
//    a list catches, the git reset cut off or overridden, a helper after the reset, the identity, the CLI's own
//    sign-in changed); refuseRun logs one warn event and removes the folder.
// 8. Secret names: isolateRunEnv on its own drops names ending in KEY, _PAT, DSN or WEBHOOK in any case, and keeps PATH,
//    CLAUDE_CODE_SESSION_ID, every HQ_* name (HQ_*_KEY and HQ_*_WEBHOOK too) and the CLI's own key
//    variable; a run env with such a name is refused, naming both variables and never a value.
// 9. In a guarded scratch process (config.mjs installScratchGuard) runner.mjs workerEnv makes its run folder under
//    <state>\runtime\run-env.
// 10. The mock CLI's `auth status`: signed in by default; MOCK_AUTH as the fields, or per run label (HQ_SEAT).
// 11. No fs call in this process touched the look-alikes or the CLI folder (the recorder saw the runner's own writes),
//    and their files are unchanged.
//
//   node tests/core/run-env.mjs [--keep]
//
// Scratch: <os temp>\hq-<task4>-<part>-<pid>-<random> inside a part, else <os temp>\hq-runenv-<pid>-<random>, removed
// at exit unless --keep. Exit code 0 only when nothing failed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIBDIR = path.join(ROOT, 'tools', 'lib');
const OLD_NAME = path.join(LIBDIR, 'seat-env.mjs');   // kept so git-failfast.mjs loads unchanged
const MOCK = path.join(LIBDIR, 'mock-claude.mjs');
const KEEP = process.argv.includes('--keep');
const ROLES = ['work', 'critic', 'planner', 'steward', 'report', 'warmup'];
const LABEL = 'worker-1';
const TASK = '20260101-0900-a1b2';
const TAG4 = TASK.slice(-4);
const FAKE = ['placeholder', crypto.randomBytes(4).toString('hex')].join('-');   // every placeholder value, made at run time; never a real credential
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The CLI's own sign-in variables, in run-env.mjs CLI_SIGN_IN order (checked in section 1)
const [CFG_VAR, KEY_VAR, ...OTHER_SIGN_IN] = ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
// Third-party sign-in placeholders. Every name of run-env.mjs UNSET (checked in section 1), among them names only that
// list catches (no token word, no KEY, _PAT, DSN or WEBHOOK ending): CLOUDFLARE_EMAIL, CF_EMAIL, AWS_PROFILE,
// AWS_DEFAULT_PROFILE, DOCKER_AUTH_CONFIG, XDG_CONFIG_DIRS and XDG_DATA_DIRS.
const LISTED = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'VERCEL_TOKEN', 'VERCEL_AUTH_TOKEN',
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CF_API_TOKEN', 'CF_API_KEY', 'CF_EMAIL', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY',
  'FIREBASE_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE',
  'NETLIFY_AUTH_TOKEN', 'RAILWAY_TOKEN', 'RAILWAY_API_TOKEN', 'STRIPE_API_KEY', 'DOCKER_AUTH_CONFIG', 'HEROKU_API_KEY', 'XDG_CONFIG_DIRS', 'XDG_DATA_DIRS'];
// Names only the name rules catch: a token word anywhere (TOKEN_NAME_RE: a PASSWD name, a mixed-case Credential name, a
// lower-case api key name), or an ending in KEY, _PAT, DSN or WEBHOOK (SECRET_SUFFIX_RE), in upper, lower and mixed case.
const GENERIC = ['HQTEST_SERVICE_SECRET', 'HQTEST_DB_PASSWORD', 'HQTEST_PASSWD', 'HQTEST_APIKEY', 'HQTEST_PRIVATE_KEY', 'Hqtest_Mixed_Credential_File', 'hqtest_lower_api_key',
  'SOME_TOOL_PASSWORD', 'OTHER_CLIENT_SECRET', 'PROJECT_C_OPS_KEY', 'FOO_OPS_KEY', 'hqtest_lower_ops_key', 'BAR_WEBHOOK', 'Bar_Mixed_Webhook', 'HQTEST_GITHUB_PAT', 'BAZ_PAT',
  'HQTEST_SENTRY_DSN', 'QUX_DSN'];
const TOKENS = [...LISTED, ...GENERIC];
// git: an askpass, a second askpass and an agent socket (names only GIT_DROP catches); an inherited GIT_CONFIG_PARAMETERS
// is replaced, not unset
const GIT_PLANTED = ['GIT_ASKPASS', 'SSH_ASKPASS', 'SSH_AUTH_SOCK'];
const PLANTED = [...TOKENS, ...GIT_PLANTED];   // every name a run env must not have, in any case
const INHERITED_PARAMS = "'test.placeholder'='1'";
// Modules cut from the runner: none may be in its static imports
const CUT = ['sdk-runner', 'cargo-cache'];

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`-- ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
function finish() { console.log(`\n${pass} passed, ${fail} failed${KEEP ? `; kept ${SCRATCH}` : ''}`); process.exit(fail ? 1 : 0); }

// ---------- scratch, made before any Partwise module loads ----------
const TAG = (process.env.HQ_TASK && process.env.HQ_PART ? `${String(process.env.HQ_TASK).slice(-4)}-${process.env.HQ_PART}` : 'runenv').replace(/[^A-Za-z0-9._-]+/g, '-');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), `hq-${TAG}-${process.pid}-`));
const removeTree = fs.rmSync;   // the unwrapped function, for the exit cleanup
process.on('exit', () => { if (!KEEP) { try { removeTree(SCRATCH, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {} } });
const STATE = path.join(SCRATCH, 'state');            // HQ_ENV of every Partwise module here
const CLI_CFG = path.join(SCRATCH, 'cli-config');      // the user's own CLI folder (stand-in)
const USERS_LA = path.join(STATE, 'users');            // look-alike: per-person config folders
const CONFIG_LA = path.join(STATE, 'config-lookalike');     // look-alike: a second config folder
const SIGNED = path.join(SCRATCH, 'signed-in');        // placeholder sign-ins of third-party tools (process.env points here)
const LOGS = path.join(SCRATCH, 'logs');
const BIN = path.join(SCRATCH, 'bin');                 // first on PATH; nothing here is ever run by name
const WT = path.join(SCRATCH, 'work');                 // the runs' cwd and worktree, a scratch git repo
const WORK = path.join(SCRATCH, 'git', 'work');        // a folder whose conditional include names a work identity
const OUT = path.join(SCRATCH, 'out');
const MOCK_LOG = path.join(LOGS, 'mock.jsonl');
const ENV_DUMP = path.join(LOGS, 'env-dump.jsonl');
const GITCONFIG = path.join(SCRATCH, 'gitconfig');
const WORK_CONFIG = path.join(SCRATCH, 'work-identity.gitconfig');
const HELPER = path.join(BIN, 'fake-helper.cjs');
const HELPER_MARK = path.join(LOGS, 'helper-called.txt');
const FAKE_CLI = path.join(BIN, 'fake-cli.cjs');
const ROWS = path.join(BIN, 'fake-cli-rows.json');
const ADC = path.join(SIGNED, 'adc.json');
for (const d of [path.join(STATE, 'runtime'), path.join(STATE, 'comms'), CLI_CFG, path.join(USERS_LA, LABEL), CONFIG_LA, SIGNED, LOGS, BIN, WT, WORK, OUT]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(CLI_CFG, 'settings.json'), `${JSON.stringify({ placeholder: true })}\n`);
fs.writeFileSync(path.join(CLI_CFG, 'notes.txt'), 'a placeholder file in the CLI folder stand-in\n');
fs.writeFileSync(path.join(USERS_LA, LABEL, 'settings.json'), `${JSON.stringify({ model: 'mock' })}\n`);
fs.writeFileSync(path.join(CONFIG_LA, 'settings.json'), `${JSON.stringify({ model: 'mock' })}\n`);
fs.writeFileSync(ADC, `${JSON.stringify({ type: 'placeholder', note: 'not a real key' })}\n`);
// git's fake credential helper: it notes that it was asked, and answers get with placeholder credentials
fs.writeFileSync(HELPER, [
  "const op = process.argv[2] || '?';",
  `require('node:fs').appendFileSync(${JSON.stringify(HELPER_MARK)}, op + '\\n');`,
  `if (op === 'get') process.stdout.write('username=placeholder-user\\npassword=' + ${JSON.stringify(FAKE)} + '\\n');`,
  '',
].join('\n'));
const fwd = (p) => String(p).replace(/\\/g, '/');
const sq = (s) => `'${fwd(s)}'`;
// the scratch global git config: a placeholder identity, the fake helper, and a work identity for one folder, the way a
// user's global config can name one: a run commit there must not get it
const IDENT = { name: 'Placeholder User', email: 'placeholder@example.com' };
const WORK_IDENT = { name: 'Work Placeholder', email: 'work-placeholder@example.com' };
fs.writeFileSync(WORK_CONFIG, ['[user]', `\tname = ${WORK_IDENT.name}`, `\temail = ${WORK_IDENT.email}`, ''].join('\n'));
fs.writeFileSync(GITCONFIG, [
  '[user]', `\tname = ${IDENT.name}`, `\temail = ${IDENT.email}`,
  '[credential]', `\thelper = "!${sq(process.execPath)} ${sq(HELPER)}"`,
  '[init]', '\tdefaultBranch = main',
  '[core]', '\tautocrlf = false',
  '[commit]', '\tgpgsign = false',
  `[includeIf "gitdir/i:${fwd(WORK)}/**"]`, `\tpath = ${fwd(WORK_CONFIG)}`, '',
].join('\n'));
// the stand-in command-line tool: for each config variable, where it looks and whether a sign-in is there; which token
// variables it sees (names only)
fs.writeFileSync(FAKE_CLI, [
  "const fs = require('node:fs');",
  "const { rows, tokens } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  'const names = Object.keys(process.env).map((k) => k.toUpperCase());',
  'const found = {}, at = {};',
  'for (const r of rows) {',
  '  let hit = false;',
  '  const v = process.env[r.name];',
  '  at[r.name] = v ?? null;',
  "  try { const s = fs.statSync(v); hit = r.kind === 'dir' ? s.isDirectory() && fs.readdirSync(v).length > 0 : s.isFile() && s.size > 0; } catch {}",
  '  found[r.name] = hit;',
  '}',
  'process.stdout.write(JSON.stringify({ found, at, tokens: tokens.filter((n) => names.includes(n.toUpperCase())) }));',
  '',
].join('\n'));

// ---------- the env this process gives every Partwise module ----------
for (const k of Object.keys(process.env)) if (/^(GIT_TERMINAL_PROMPT|GCM_INTERACTIVE|GIT_CONFIG_PARAMETERS|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)|GIT_SSH_COMMAND|HQ_RUN_ENV_DIR|HQ_TEST_LIMIT_SEATS|HQ_TEST_ENV_DUMP|MOCK_.*)$/i.test(k)) delete process.env[k];
delete process.env.HQ;
delete process.env.HQ_REAL_ENV;
process.env.HQ_ENV = STATE;
process.env[CFG_VAR] = CLI_CFG;
process.env[KEY_VAR] = FAKE;
for (const n of OTHER_SIGN_IN) delete process.env[n];
for (const n of TOKENS) process.env[n] = FAKE;
process.env.GOOGLE_APPLICATION_CREDENTIALS = ADC;
Object.assign(process.env, {
  GIT_ASKPASS: path.join(BIN, 'no-askpass.cmd'), SSH_ASKPASS: path.join(BIN, 'no-askpass.cmd'), SSH_AUTH_SOCK: path.join(SCRATCH, 'no-agent.sock'),
  GIT_CONFIG_PARAMETERS: INHERITED_PARAMS,
  GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1',
  PATH: `${BIN}${path.delimiter}${process.env.PATH || ''}`,
  HQ_CLAUDE_EXE: MOCK, MOCK_CLAUDE_LOG: MOCK_LOG, MOCK_ENV_DUMP: ENV_DUMP,
});

// ---------- helpers ----------
const up = (k) => String(k).toUpperCase();
const keyOf = (env, name) => Object.keys(env).find((x) => up(x) === up(name));
const getI = (env, name) => { const k = keyOf(env, name); return k === undefined ? undefined : env[k]; };
const hasI = (env, name) => keyOf(env, name) !== undefined;
const minus = (env, ...names) => Object.fromEntries(Object.entries(env).filter(([k]) => !names.some((n) => up(k) === up(n))));
const norm = (p) => path.resolve(String(p)).toLowerCase();
const same = (a, b) => !!a && !!b && norm(a) === norm(b);
const inside = (dir, p) => { if (!dir || !p) return false; const r = path.relative(norm(dir), norm(p)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const within = (dir, p) => same(dir, p) || inside(dir, p);
const lines = (f) => { let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { return []; } return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); };
const entriesOf = (env) => Array.from({ length: Number(getI(env, 'GIT_CONFIG_COUNT') || 0) }, (_, i) => [getI(env, `GIT_CONFIG_KEY_${i}`), getI(env, `GIT_CONFIG_VALUE_${i}`)]);
const snapshot = () => JSON.stringify(Object.entries(process.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
// every file in a folder tree, with its size; null when the folder cannot be read
function filesIn(dir) { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push({ p, size: fs.statSync(p).size }); } }; try { walk(dir); } catch { return null; } return out; }
function listing(dir) {
  const out = [];
  const walk = (d) => { for (const f of fs.readdirSync(d).sort()) { const p = path.join(d, f); const s = fs.statSync(p); if (s.isDirectory()) walk(p); else out.push(`${path.relative(dir, p)} ${s.size} ${s.mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`); } };
  walk(dir);
  return out.join('\n');
}
const git = (args, env, opts = {}) => spawnSync('git', args, { cwd: WT, env, encoding: 'utf8', windowsHide: true, timeout: 60000, ...opts });
const CRED_INPUT = 'protocol=https\nhost=example.com\n\n';
// git credential fill under env: did it fail, did credentials come back, did git ask the fake helper
function credFill(env) {
  fs.rmSync(HELPER_MARK, { force: true });
  const r = git(['credential', 'fill'], env, { input: CRED_INPUT });
  return { status: r.status, gotCredentials: /^password=/m.test(String(r.stdout || '')), asked: fs.existsSync(HELPER_MARK), stderr: String(r.stderr || '').trim().slice(0, 300) };
}
const FOR_WANT = /terminal prompts disabled|could not read Username/i;
const CONFIG_ERROR = /bad config|missing config|bogus/i;
const FILES_BEFORE = [CLI_CFG, USERS_LA, CONFIG_LA].map(listing);

// ---------- the fs recorder: every path a path-taking fs function gets, from here on ----------
const touched = [];
let recording = false;
const FD_FIRST = /^(close|fchmod|fchown|fdatasync|fstat|fsync|ftruncate|futimes|read|readv|write|writev)(Sync)?$/;
const TWO_PATHS = /^(copyFile|cp|rename|link|symlink)(Sync)?$/;
const asPath = (a) => (typeof a === 'string' ? a : a instanceof URL ? (a.protocol === 'file:' ? fileURLToPath(a) : null) : Buffer.isBuffer(a) ? a.toString('utf8') : null);
function record(obj, label) {
  for (const k of Object.keys(obj)) {
    const orig = obj[k];
    if (typeof orig !== 'function' || /^[A-Z]/.test(k) || FD_FIRST.test(k)) continue;
    const wrapped = function (...a) {
      if (recording) for (const x of a.slice(0, TWO_PATHS.test(k) ? 2 : 1)) { const p = asPath(x); if (p && path.isAbsolute(p)) touched.push({ fn: `${label}.${k}`, p }); }
      return orig.apply(this, a);
    };
    for (const key of Reflect.ownKeys(orig)) { if (key === 'length' || key === 'name' || key === 'prototype') continue; try { Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(orig, key)); } catch {} }
    try { obj[k] = wrapped; } catch {}
  }
}
record(fs, 'fs');
record(fs.promises, 'fs.promises');
syncBuiltinESMExports();
recording = true;

// ---------- the modules ----------
const load = (file) => import(pathToFileURL(file).href);
let E, SE, R, F;
try {
  E = await load(path.join(LIBDIR, 'run-env.mjs'));
  SE = await load(OLD_NAME);
  R = await load(path.join(LIBDIR, 'runner.mjs'));
  F = await load(path.join(LIBDIR, 'git-failfast.mjs'));
} catch (e) { check('run-env.mjs, its old file name, runner.mjs and git-failfast.mjs load', false, e.stack || e.message); finish(); }
check('run-env.mjs, its old file name, runner.mjs and git-failfast.mjs load', true);
// placeholder sign-ins for every config location run-env.mjs moves; process.env points at them
for (const r of E.REDIRECTS) {
  const p = path.join(SIGNED, r.rel);
  if (r.kind === 'dir') { fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'signed-in.txt'), 'placeholder sign-in\n'); }
  else fs.writeFileSync(p, 'placeholder sign-in\n');
  process.env[r.name] = p;
}
fs.writeFileSync(ROWS, JSON.stringify({ rows: E.REDIRECTS.map(({ name, kind }) => ({ name, kind })), tokens: TOKENS }));
// MOCK_SPAWN's script: what the CLI's own child inherited, names and the values of the run folder, config and git
// variables only (never a token's), written to HQ_TEST_ENV_DUMP
const SPAWN_DUMP = path.join(BIN, 'env-dump.cjs');
const SHOW = [E.RUN_DIR_VAR, 'GH_CONFIG_DIR', 'NPM_CONFIG_USERCONFIG', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1',
  'GIT_CONFIG_KEY_2', 'GIT_CONFIG_VALUE_2', 'GIT_CONFIG_KEY_3', 'GIT_CONFIG_VALUE_3', 'GIT_CONFIG_PARAMETERS', 'GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL', 'HQ_ROLE'];
fs.writeFileSync(SPAWN_DUMP, [
  "const fs = require('node:fs');",
  `const show = ${JSON.stringify(SHOW)};`,
  'const values = {};',
  'for (const k of show) if (process.env[k] !== undefined) values[k] = process.env[k];',
  'const f = process.env.HQ_TEST_ENV_DUMP;',
  "fs.writeFileSync(f + '.part', JSON.stringify({ names: Object.keys(process.env).sort(), values }));",
  "fs.renameSync(f + '.part', f);",
  '',
].join('\n'));
const envFor = (role = 'work', extra = {}) => R.workerEnv(LABEL, { task: TASK, part: 1, role, worktree: WT, outputs: OUT, gitSafeDir: WT, ...extra });
const tool = (env) => {
  const r = spawnSync(process.execPath, [FAKE_CLI, ROWS], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try { return JSON.parse(r.stdout); } catch { return { error: String(r.stderr || r.error || r.status).slice(0, 300) }; }
};
// the user's env for git control calls: process.env with terminal prompts off and no askpass program (none exists)
const ctl = { ...minus(process.env, 'GIT_ASKPASS', 'SSH_ASKPASS'), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

await section('modules: the runner\'s imports and exports, the old file name, the planted names', async () => {
  const seen = new Map();
  const walk = (file) => {
    if (seen.has(file)) return;
    let src = null;
    try { src = fs.readFileSync(file, 'utf8'); } catch {}
    seen.set(file, src !== null);
    if (src === null) return;
    const specs = [...src.matchAll(/^\s*(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] || m[2]).filter((s) => s.startsWith('.'));
    for (const s of specs) walk(path.resolve(path.dirname(file), s));
  };
  walk(path.join(LIBDIR, 'runner.mjs'));
  const missing = [...seen].filter(([, ok]) => !ok).map(([f]) => path.relative(ROOT, f));
  const cut = [...seen.keys()].filter((f) => CUT.includes(path.basename(f).replace(/\.m?js$/i, ''))).map((f) => path.relative(ROOT, f));
  check(`runner.mjs's static imports resolve (${seen.size} modules)`, seen.size > 1 && !missing.length, missing.join(', '));
  check('none of the cut modules is among them', !cut.length, cut.join(', '));
  for (const n of ['runWorker', 'seatModel', 'killTree', 'isClaudePid']) check(`runner.mjs exports ${n}`, typeof R[n] === 'function');
  check('seatModel(label) names no model and no effort', JSON.stringify(R.seatModel(LABEL)) === JSON.stringify({ model: null, effort: null }));
  const a = Object.keys(SE).sort(), b = Object.keys(E).sort();
  check('the old file name re-exports run-env.mjs: the same names, the same values', a.length > 0 && JSON.stringify(a) === JSON.stringify(b) && a.every((k) => SE[k] === E[k]), JSON.stringify({ a, b }));
  const code = fs.readFileSync(OLD_NAME, 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('//'));
  check('the old file name holds the one export line and comments', JSON.stringify(code) === JSON.stringify(["export * from './run-env.mjs';"]), JSON.stringify(code));
  const ff = fs.readFileSync(path.join(LIBDIR, 'git-failfast.mjs'), 'utf8').split(/\r?\n/).filter((l) => /^\s*import\b/.test(l));
  check('git-failfast.mjs loads with its one import line, GIT_SET from the old file name', ff.length === 1 && ff[0] === `import { GIT_SET } from './${path.basename(OLD_NAME)}';` && typeof F.failFastEnv === 'function', JSON.stringify(ff));
  check('GIT_SET: GIT_TERMINAL_PROMPT 0 and GCM_INTERACTIVE never', JSON.stringify(SE.GIT_SET) === JSON.stringify({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }));
  check('the sign-in names this suite sets are run-env.mjs CLI_SIGN_IN', JSON.stringify(E.CLI_SIGN_IN) === JSON.stringify([CFG_VAR, KEY_VAR, ...OTHER_SIGN_IN]), JSON.stringify(E.CLI_SIGN_IN));
  check('outside a guarded scratch process run folders go to the OS temp folder', same(E.runFolderBase(), os.tmpdir()), E.runFolderBase());
  // the planted names exercise every rule, so a rule taken out shows as a failure below
  const byRule = (n) => E.TOKEN_NAME_RE.test(n) || E.SECRET_SUFFIX_RE.test(n);
  const onList = (n) => E.UNSET.some(([u]) => u === up(n));
  const notPlanted = E.UNSET.map(([n]) => n).filter((n) => !LISTED.includes(n));
  const listOnly = LISTED.filter((n) => onList(n) && !byRule(n));
  const dropOnly = GIT_PLANTED.filter((n) => E.GIT_DROP.includes(up(n)) && !onList(n) && !byRule(n));
  const ruleOnly = GENERIC.filter((n) => byRule(n) && !onList(n) && !E.GIT_DROP.includes(up(n)));
  check(`every UNSET name is planted, ${listOnly.length} of them names only that list catches (CLOUDFLARE_EMAIL, AWS_PROFILE and DOCKER_AUTH_CONFIG among them)`,
    !notPlanted.length && LISTED.every(onList) && ['CLOUDFLARE_EMAIL', 'CF_EMAIL', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'DOCKER_AUTH_CONFIG', 'XDG_CONFIG_DIRS', 'XDG_DATA_DIRS'].every((n) => listOnly.includes(n)), JSON.stringify({ notPlanted, listOnly }));
  check('every GIT_DROP name is planted, and only that list catches them (SSH_AUTH_SOCK among them)', JSON.stringify([...E.GIT_DROP].sort()) === JSON.stringify([...GIT_PLANTED].sort()) && dropOnly.length === GIT_PLANTED.length, JSON.stringify(dropOnly));
  check(`the ${GENERIC.length} other planted names are caught by the name rules alone, in upper, lower and mixed case`, ruleOnly.length === GENERIC.length && GENERIC.some((n) => n === n.toLowerCase()) && GENERIC.some((n) => n !== n.toLowerCase() && n !== n.toUpperCase()), JSON.stringify(GENERIC.filter((n) => !ruleOnly.includes(n))));
});

await section('control: under the user\'s env the placeholder sign-ins are found and git asks the fake helper', async () => {
  const t = tool({ ...process.env });
  check('the stand-in tool finds every planted sign-in, in the scratch signed-in folder, and sees every token placeholder',
    !!t.found && Object.keys(t.found).length === E.REDIRECTS.length && Object.values(t.found).every(Boolean) && E.REDIRECTS.every((r) => within(SIGNED, t.at?.[r.name])) && t.tokens?.length === TOKENS.length, JSON.stringify({ found: t.found, tokens: t.tokens?.length, error: t.error }));
  const init = git(['init', '-q'], ctl);
  check('a scratch repo for the git checks', init.status === 0, init.stderr);
  const c = credFill(ctl);
  check('git credential fill asks the scratch global config\'s fake helper and gets its placeholder credentials', c.asked && c.status === 0 && c.gotCredentials, `${c.status} ${c.stderr}`);
});

await section('every role: the env runner.mjs workerEnv builds', async () => {
  const before = snapshot();
  const envs = {};
  for (const role of ROLES) envs[role] = envFor(role);
  check('process.env is unchanged after workerEnv for every role', snapshot() === before);
  const KEPT = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'TEMP', 'TMP', 'SystemRoot', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'HQ', 'HQ_PORTS', 'HQ_CLAUDE_EXE', 'MOCK_CLAUDE_LOG', ...E.CLI_SIGN_IN];
  for (const role of ROLES) {
    const env = envs[role];
    const dir = E.runEnvDir(env);
    const c = E.checkRunEnv(env, process.env);
    check(`${role}: checkRunEnv against process.env is ok, the CLI sign-in untouched, git credential helper off`, c.ok && c.line.ok === true && c.line.event === 'run-env' && c.line.cliSignIn === 'untouched' && c.line.gitCredentialHelper === 'off', JSON.stringify(c.failed));
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch {}
    check(`${role}: the run folder is a fresh hq-env-${TAG4}-1-${role}-* folder in the OS temp folder, outside the worktree, the repo and the state folder`,
      isDir && path.basename(dir).startsWith(`hq-env-${TAG4}-1-${role}-`) && same(path.dirname(dir), os.tmpdir()) && !within(ROOT, dir) && !within(STATE, dir) && !within(WT, dir), dir);
    const files = filesIn(dir);
    check(`${role}: the run folder holds only empty folders and zero-byte files`, !!files && files.length > 0 && files.every((f) => f.size === 0), JSON.stringify((files || []).filter((f) => f.size).map((f) => path.relative(dir, f.p))));
    const notMoved = E.REDIRECTS.filter((r) => {
      const v = getI(env, r.name);
      if (!same(v, path.join(dir, r.rel))) return true;
      let s = null;
      try { s = fs.statSync(v); } catch { return true; }
      return r.kind === 'dir' ? !s.isDirectory() || fs.readdirSync(v).length > 0 : !s.isFile() || s.size > 0;
    }).map((r) => r.name);
    check(`${role}: all ${E.REDIRECTS.length} config variables point at an empty folder or file in the run folder`, !notMoved.length, notMoved.join(', '));
    const left = PLANTED.filter((n) => hasI(env, n));
    check(`${role}: every planted token, credential, askpass and agent variable is unset, in any case (${PLANTED.length} names)`, !left.length && c.line.unset >= PLANTED.length, `${left.join(', ')} unset ${c.line.unset}`);
    check(`${role}: the inherited GIT_CONFIG_PARAMETERS is replaced by the credential.helper and core.askPass reset`, getI(process.env, 'GIT_CONFIG_PARAMETERS') === INHERITED_PARAMS && getI(env, 'GIT_CONFIG_PARAMETERS') === E.GIT_PARAMS, getI(env, 'GIT_CONFIG_PARAMETERS'));
    const listed = [...E.UNSET.map(([n]) => n), ...E.GIT_DROP].filter((n) => hasI(env, n));
    check(`${role}: no name of the UNSET or GIT_DROP lists is set`, !listed.length, listed.join(', '));
    const generic = Object.keys(env).filter((k) => (E.TOKEN_NAME_RE.test(k) || E.SECRET_SUFFIX_RE.test(k)) && !/^HQ_/i.test(k) && !E.isCliSignIn(k) && !E.REDIRECTS.some((r) => r.name === up(k)));
    check(`${role}: no other name holds a token word or ends in KEY, _PAT, DSN or WEBHOOK (HQ_* and the CLI's own sign-in aside)`, !generic.length, generic.join(', '));
    const changed = KEPT.filter((n) => getI(env, n) !== getI(process.env, n));
    check(`${role}: HOME, USERPROFILE, APPDATA, LOCALAPPDATA, PATH, TEMP, TMP, SystemRoot, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM, HQ, HQ_PORTS, HQ_CLAUDE_EXE, MOCK_CLAUDE_LOG and the CLI sign-in variables are as process.env has them`,
      !changed.length && getI(env, CFG_VAR) === CLI_CFG && getI(env, KEY_VAR) === FAKE && OTHER_SIGN_IN.every((n) => !hasI(env, n)), changed.join(', '));
    const first = String(getI(env, 'PATH') || '').split(path.delimiter)[0];
    check(`${role}: PATH is kept, so the scratch bin folder still comes first`, same(first, BIN), first);
    const want = { HQ_KIND: 'headless', HQ_SEAT: LABEL, HQ_TASK: TASK, HQ_PART: '1', HQ_ROLE: role, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
    const badCtx = Object.entries(want).filter(([k, v]) => getI(env, k) !== v).map(([k]) => k);
    const markers = Object.keys(env).filter((k) => /^(CLAUDECODE|CLAUDE_CODE_.*)$/i.test(k) && up(k) !== 'CLAUDE_CODE_DISABLE_AUTO_MEMORY');
    check(`${role}: the hook context is the run's and no session marker is left`, !badCtx.length && same(getI(env, 'HQ_ENV'), STATE) && same(getI(env, 'HQ_WORKTREE'), WT) && same(getI(env, 'HQ_OUTPUTS'), OUT) && !markers.length, [...badCtx, ...markers].join(', '));
    const ent = entriesOf(env);
    const helpers = ent.filter(([k]) => /^credential\.helper$/i.test(k));
    check(`${role}: GIT_CONFIG_* keeps safe.directory first and resets credential.helper after it (the last credential.helper entry is empty); core.askPass is empty`,
      ent[0]?.[0] === 'safe.directory' && same(ent[0]?.[1], WT) && helpers.length >= 1 && helpers[helpers.length - 1][1] === '' && ent.findIndex(([k]) => /^credential\.helper$/i.test(k)) > 0 && ent.some(([k, v]) => /^core\.askpass$/i.test(k) && v === ''), JSON.stringify(ent));
    const idOff = Object.entries(E.RUN_GIT_IDENTITY).filter(([k, v]) => getI(env, k) !== v).map(([k]) => k);
    check(`${role}: GIT_AUTHOR_* and GIT_COMMITTER_* are the run identity`, !idOff.length, idOff.join(', '));
    check(`${role}: GIT_TERMINAL_PROMPT 0, GCM_INTERACTIVE never and the no-key ssh command`, Object.entries(E.GIT_SET).every(([k, v]) => getI(env, k) === v) && getI(env, 'GIT_SSH_COMMAND') === E.sshCommand(dir) && /-F none .*IdentityAgent=none/.test(getI(env, 'GIT_SSH_COMMAND') || ''), getI(env, 'GIT_SSH_COMMAND'));
    const t = tool(env);
    check(`${role}: the stand-in tool finds no sign-in and sees no token`, !!t.found && Object.keys(t.found).length === E.REDIRECTS.length && Object.values(t.found).every((v) => v === false) && t.tokens?.length === 0, JSON.stringify({ found: t.found, tokens: t.tokens, error: t.error }));
    check(`${role}: every location the stand-in tool looks in is in the run folder`, !!t.at && E.REDIRECTS.every((r) => same(t.at[r.name], path.join(dir, r.rel))), JSON.stringify(t.at));
    const h = git(['config', '--get', 'credential.helper'], env);
    check(`${role}: the credential.helper git uses is empty`, h.status === 0 && h.stdout.trim() === '', `${h.status} ${JSON.stringify(h.stdout)}`);
    const g = credFill(env);
    check(`${role}: git credential fill fails for want of credentials (terminal prompts disabled), not on a config error, and no credentials come back`, g.status !== 0 && !g.gotCredentials && FOR_WANT.test(g.stderr) && !CONFIG_ERROR.test(g.stderr), `${g.status} ${g.stderr}`);
    check(`${role}: the fake credential helper is never asked`, !g.asked, `${g.status} ${g.stderr}`);
  }
  // a run that sets its own GIT_CONFIG_COUNT (the safe.directory habit) drops the COUNT reset; the one in
  // GIT_CONFIG_PARAMETERS still clears the helper
  const own = { ...envs.work, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' };
  const o = credFill(own);
  check('a run\'s own GIT_CONFIG_COUNT=1 safe.directory override: credential fill still fails for want of credentials, none come back, the helper is never asked', o.status !== 0 && !o.gotCredentials && !o.asked && FOR_WANT.test(o.stderr), `${o.status} ${o.stderr}`);
  const bare = credFill(minus(own, 'GIT_CONFIG_PARAMETERS'));
  check('control: with that override and no GIT_CONFIG_PARAMETERS reset either, git does ask the helper (so that reset is what clears it)', bare.asked, `${bare.status} ${bare.stderr}`);
  // the run identity: the made-up example identity, on every run commit, in any folder
  const ID = E.RUN_GIT_IDENTITY;
  const runWho = `${ID.GIT_AUTHOR_NAME}|${ID.GIT_AUTHOR_EMAIL}|${ID.GIT_COMMITTER_NAME}|${ID.GIT_COMMITTER_EMAIL}`;
  check('the run identity is the made-up example identity, the same for author and committer', ID.GIT_AUTHOR_NAME === 'example-user' && ID.GIT_AUTHOR_EMAIL === 'dev@example.com' && ID.GIT_COMMITTER_NAME === ID.GIT_AUTHOR_NAME && ID.GIT_COMMITTER_EMAIL === ID.GIT_AUTHOR_EMAIL, JSON.stringify(ID));
  const cm = git(['commit', '--allow-empty', '-q', '-m', 'scratch commit'], envs.work);
  const who = git(['log', '-1', '--format=%an|%ae|%cn|%ce'], envs.work).stdout.trim();
  check('a scratch commit under a run env gets the run identity as author and committer', cm.status === 0 && who === runWho, `${cm.stderr} ${who}`);
  const wrepo = path.join(WORK, 'repo');
  fs.mkdirSync(wrepo, { recursive: true });
  git(['init', '-q', '-b', 'main'], ctl, { cwd: wrepo });
  fs.writeFileSync(path.join(wrepo, 'w.txt'), 'work\n');
  git(['add', 'w.txt'], ctl, { cwd: wrepo });
  const pc = git(['commit', '-q', '-m', 'control commit'], ctl, { cwd: wrepo });
  const pwho = git(['log', '-1', '--format=%an|%ae|%cn|%ce'], ctl, { cwd: wrepo }).stdout.trim();
  check('control: in the work folder the user\'s env\'s commit gets the work identity its conditional include names', pc.status === 0 && pwho === `${WORK_IDENT.name}|${WORK_IDENT.email}|${WORK_IDENT.name}|${WORK_IDENT.email}`, `${pc.stderr} ${pwho}`);
  const roles = {};
  for (const role of ROLES) {
    fs.writeFileSync(path.join(wrepo, 'w.txt'), `run ${role}\n`);
    git(['add', 'w.txt'], envs[role], { cwd: wrepo });
    const sc = git(['commit', '-q', '-m', `run commit ${role}`], envs[role], { cwd: wrepo });
    roles[role] = sc.status === 0 ? git(['log', '-1', '--format=%an|%ae|%cn|%ce'], envs[role], { cwd: wrepo }).stdout.trim() : `exit ${sc.status} ${sc.stderr}`;
  }
  check('in the work folder every role\'s run commit gets the run identity, never the work one', Object.values(roles).every((w) => w === runWho), JSON.stringify(roles));
  check('process.env is unchanged after workerEnv, the stand-in tool and the git runs', snapshot() === before);
  for (const role of ROLES) {
    const dir = E.runEnvDir(envs[role]);
    check(`${role}: releaseRunEnv removes the run folder`, E.releaseRunEnv(envs[role]) === true && !fs.existsSync(dir), dir);
  }
});

// One runWorker run: its handle, result, out.jsonl lines, and the mock's new log and env-dump lines.
let FIRST_OUT = null;
let runCount = 0;
async function runOnce(label, prompt, extra = {}) {
  const outFile = path.join(SCRATCH, 'runs', `${++runCount}-${label}`, 'out.jsonl');
  const log0 = lines(MOCK_LOG).length, dump0 = lines(ENV_DUMP).length;
  const h = R.runWorker({ seat: label, prompt, cwd: WT, outFile, role: 'work', task: TASK, part: 1, worktree: WT, gitSafeDir: WT, ...extra });
  const r = await h.done;
  const out = lines(outFile);
  return { h, r, outFile, out, hqEvents: out.filter((l) => l.type === 'hq').map((l) => l.event), logs: lines(MOCK_LOG).slice(log0), dumps: lines(ENV_DUMP).slice(dump0) };
}

await section('runWorker on the mock CLI, every role', async () => {
  for (const role of ROLES) {
    const w = await runOnce(LABEL, 'Do the task.', { role });
    const rl = w.out.filter((l) => l.type === 'hq' && l.event === 'run-env');
    const line = rl[0] || {};
    check(`${role}: the start line, exactly one run-env line right after it (ok), the end line with code 0`,
      JSON.stringify(w.hqEvents) === JSON.stringify(['start', 'run-env', 'end']) && w.out[0]?.event === 'start' && w.out[1]?.event === 'run-env' && rl.length === 1 && line.ok === true && w.out.at(-1)?.code === 0, JSON.stringify({ events: w.hqEvents, line }));
    check(`${role}: the run-env line names the run folder, counts every planted name unset and every config variable plus the ssh command redirected, git credential helper off, the CLI sign-in untouched`,
      path.basename(line.dir || '').startsWith(`hq-env-${TAG4}-1-${role}-`) && Number.isInteger(line.unset) && line.unset >= PLANTED.length && line.redirected === E.REDIRECTS.length + 1 && line.gitCredentialHelper === 'off' && line.cliSignIn === 'untouched', JSON.stringify(line));
    check(`${role}: the mock CLI ran once, as this role, and answered`, w.logs.length === 1 && w.logs[0]?.role === role && w.r.code === 0 && !w.r.isError && w.r.text === 'Done.', `${w.logs.length} runs, ${w.r.text} ${w.r.stderr}`);
    check(`${role}: the run folder is gone when the run ends`, !!line.dir && !fs.existsSync(line.dir), line.dir);
  }
});

await section('one run on the mock CLI in detail', async () => {
  const w = await runOnce(LABEL, 'Do the task.');
  FIRST_OUT = w.outFile;
  check('the handle has a pid, kill and done', w.h.pid > 0 && typeof w.h.kill === 'function' && typeof w.h.done?.then === 'function');
  check('the run ends ok: code 0, no error, the CLI\'s answer', w.r.code === 0 && !w.r.isError && w.r.text === 'Done.', JSON.stringify({ code: w.r.code, isError: w.r.isError, text: w.r.text, stderr: w.r.stderr }));
  check('out.jsonl: the start line, one run-env line right after it (ok, CLI sign-in untouched), the end line with code 0',
    JSON.stringify(w.hqEvents) === JSON.stringify(['start', 'run-env', 'end']) && w.out[0]?.event === 'start' && w.out[1]?.event === 'run-env' && w.out[1].ok === true && w.out[1].cliSignIn === 'untouched' && w.out.at(-1)?.event === 'end' && w.out.at(-1).code === 0, JSON.stringify({ events: w.hqEvents, line: w.out[1] }));
  const start = w.out[0] || {};
  console.log(`note  guard check: ${start.guardCheck}; permission mode: ${start.permissionMode}`);
  check('the start line says how the guard check went; without the check, no bypass mode', start.guardCheck === 'loaded' || (start.permissionMode !== 'bypassPermissions' && /no bypass mode/.test(start.guardCheck || '')), JSON.stringify(start));
  const log = w.logs[0] || {};
  const args = log.args || [];
  check('the mock CLI ran once, with the start line\'s permission mode', w.logs.length === 1 && args.includes('--permission-mode') && args[args.indexOf('--permission-mode') + 1] === start.permissionMode, JSON.stringify(args));
  // every run gets the guard hook, so the one settings file the CLI is given is the rendered
  // run settings under the state folder (guard-installed.mjs runSettingsArgs), never a look-alike or the CLI folder
  const settingsFile = path.join(STATE, 'runtime', 'run-settings.json');
  const sAt = args.indexOf('--settings');
  let rendered = null;
  try { rendered = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch {}
  check('the CLI\'s arguments hold --settings <state>/runtime/run-settings.json once: the rendered guard settings, whose one PreToolUse hook runs this checkout\'s guard', sAt >= 0 && args.indexOf('--settings', sAt + 1) === -1 && same(args[sAt + 1], settingsFile)
    && rendered?.hooks?.PreToolUse?.[0]?.matcher === '*' && rendered.hooks.PreToolUse[0].hooks?.[0]?.command === `node "${path.join(ROOT, 'tools', 'hooks', 'pretooluse-guard.mjs').split(path.sep).join('/')}"`, JSON.stringify({ args, hook: rendered?.hooks?.PreToolUse?.[0] }));
  check('no CLI argument names a look-alike or the CLI folder', !args.some((a) => [USERS_LA, CONFIG_LA, CLI_CFG].some((d) => within(d, a))), JSON.stringify(args));
  const init = w.out.find((l) => l.type === 'system' && l.subtype === 'init') || {};
  const connector = [...(init.tools || []), ...(init.mcp_servers || []).map((s) => s?.name || '')].filter((t) => /claude[_.]ai/i.test(String(t)));
  check('the run gets --strict-mcp-config with Partwise\'s own MCP list, so the CLI offers it none of the account\'s claude.ai connectors', args.includes('--strict-mcp-config') && args.includes('--mcp-config') && Array.isArray(init.tools) && !connector.length, JSON.stringify({ connector, args }));
  const hq = log.hq || {};
  check('the CLI got the run\'s label and hook context', log.seat === LABEL && hq.HQ_SEAT === LABEL && hq.HQ_ROLE === 'work' && hq.HQ_TASK === TASK && hq.HQ_PART === '1' && same(hq.HQ_ENV, STATE) && same(hq.HQ_WORKTREE, WT) && same(hq.HQ_OUTPUTS, path.dirname(w.outFile)) && log.autoMemory === '1', JSON.stringify(log));
  const d = w.dumps[0] || {};
  const names = (d.names || []).map(up);
  check(`the CLI got ${CFG_VAR} exactly as given`, w.dumps.length === 1 && d.configDir === CLI_CFG && names.filter((n) => n === up(CFG_VAR)).length === 1, JSON.stringify({ configDir: d.configDir }));
  check(`the CLI got ${KEY_VAR} (a placeholder sign-in) and not ${OTHER_SIGN_IN.join(' or ')}, as process.env has them`, names.includes(up(KEY_VAR)) && OTHER_SIGN_IN.every((n) => !names.includes(up(n))));
  const leaked = [...PLANTED, 'CLAUDECODE'].filter((n) => names.includes(up(n)));
  check('no planted token, askpass or agent variable and no session marker reached the CLI; the run folder variable and GIT_CONFIG_PARAMETERS did', w.dumps.length === 1 && !leaked.length && names.includes(up(E.RUN_DIR_VAR)) && names.includes('GIT_CONFIG_PARAMETERS'), leaked.join(', '));
  check('the run folder is gone after the run', !!w.out[1]?.dir && !fs.existsSync(w.out[1].dir), w.out[1]?.dir);

  // what the CLI's own child inherited (MOCK_SPAWN: the mock starts the dump script, which writes and ends)
  const dumpFile = path.join(LOGS, 'spawn-dump.json');
  process.env.MOCK_SPAWN = SPAWN_DUMP;
  process.env.HQ_TEST_ENV_DUMP = dumpFile;
  let s;
  try { s = await runOnce(LABEL, 'Do the task.'); } finally { delete process.env.MOCK_SPAWN; delete process.env.HQ_TEST_ENV_DUMP; }
  for (let i = 0; i < 100 && !fs.existsSync(dumpFile); i++) await sleep(100);
  let sd = null;
  try { sd = JSON.parse(fs.readFileSync(dumpFile, 'utf8')); } catch {}
  check('MOCK_SPAWN: the run ends ok and the CLI\'s child wrote what it inherited', s.r.code === 0 && !s.r.isError && !!sd, s.r.stderr);
  if (sd) {
    const left = PLANTED.filter((n) => sd.names.some((x) => up(x) === up(n)));
    check('MOCK_SPAWN: no planted token, askpass or agent variable reached the CLI\'s child', !left.length, left.join(', '));
    const v = sd.values || {};
    const dir = v[E.RUN_DIR_VAR];
    check('MOCK_SPAWN: the CLI\'s child got the run folder, the config variables in it, the git entries (safe.directory, the run hooks folder of the state folder) and reset, prompts off, the run identity and the role',
      !!dir && same(v.GH_CONFIG_DIR, path.join(dir, 'gh')) && same(v.NPM_CONFIG_USERCONFIG, path.join(dir, 'npmrc')) && v.GIT_CONFIG_KEY_0 === 'safe.directory' && same(v.GIT_CONFIG_VALUE_0, WT)
      && v.GIT_CONFIG_KEY_1 === 'core.hooksPath' && same(v.GIT_CONFIG_VALUE_1, path.join(STATE, 'runtime', 'run-hooks'))
      && v.GIT_CONFIG_KEY_2 === 'credential.helper' && v.GIT_CONFIG_VALUE_2 === '' && v.GIT_CONFIG_KEY_3 === 'core.askPass' && v.GIT_CONFIG_VALUE_3 === '' && v.GIT_CONFIG_PARAMETERS === E.GIT_PARAMS
      && v.GIT_TERMINAL_PROMPT === '0' && v.GCM_INTERACTIVE === 'never' && v.GIT_AUTHOR_EMAIL === E.RUN_GIT_IDENTITY.GIT_AUTHOR_EMAIL && v.GIT_COMMITTER_EMAIL === E.RUN_GIT_IDENTITY.GIT_COMMITTER_EMAIL && v.HQ_ROLE === 'work', JSON.stringify(v));
    check('MOCK_SPAWN: that run folder is gone after the run', !!dir && !fs.existsSync(dir), dir);
  }

  delete process.env[CFG_VAR];
  let u;
  try { u = await runOnce('worker-2', 'Do the task.'); } finally { process.env[CFG_VAR] = CLI_CFG; }
  const du = u.dumps[0] || {};
  check(`with ${CFG_VAR} unset the run ends ok and the CLI gets it unset`, u.r.code === 0 && !u.r.isError && u.dumps.length === 1 && du.configDir === null && !(du.names || []).map(up).includes(up(CFG_VAR)) && u.out[1]?.ok === true && u.out[1]?.cliSignIn === 'untouched', JSON.stringify({ code: u.r.code, configDir: du.configDir, line: u.out[1] }));

  const SHAPE = ['sk', 'ant', `placeholder${'x'.repeat(12)}`].join('-');   // a key shape built at run time, never a real key
  const MASKED = ['sk', 'ant', '<redacted>'].join('-');
  const k = await runOnce(LABEL, `Check the notes. MOCK_QUESTION: is ${SHAPE} kept?`);
  let raw = '';
  try { raw = fs.readFileSync(k.outFile, 'utf8'); } catch {}
  check('a key shape the CLI prints is masked in out.jsonl and in the result text', k.r.code === 0 && !raw.includes(SHAPE) && raw.includes(MASKED) && !k.r.text.includes(SHAPE) && k.r.text.includes(MASKED), k.r.text);
});

await section('refusals that start no CLI', async () => {
  const s = await runOnce(LABEL, '/example-command run it');
  check('a prompt that starts with a slash command: no CLI, an error naming the command and holding no limit, the end line with code 1',
    s.h.pid === 0 && s.r.code === 1 && s.r.isError && s.r.stderr.includes('/example-command') && s.r.limit === null && s.logs.length === 0 && JSON.stringify(s.hqEvents) === JSON.stringify(['start', 'prompt-refused', 'end']) && s.out.at(-1)?.code === 1, JSON.stringify({ events: s.hqEvents, stderr: s.r.stderr }));
  const blocker = path.join(SCRATCH, 'blocker.txt');
  fs.writeFileSync(blocker, 'a file, so no folder can be made under it\n');
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  const t = '20260101-0900-c3d4';
  let f;
  process.env.TEMP = path.join(blocker, 'sub');
  process.env.TMP = path.join(blocker, 'sub');
  try { f = await runOnce(LABEL, 'Do the task.', { task: t, part: 2, role: 'steward' }); }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  const rl = f.out.filter((l) => l.type === 'hq' && l.event === 'run-env');
  check('no run folder can be made (TEMP under a file): one run-env line, the second line, with ok false, naming the folder that could not be made',
    rl.length === 1 && f.out[1]?.event === 'run-env' && f.out[1].ok === false && (f.out[1].failed || []).some((x) => /run folder could not be made/.test(x)), JSON.stringify(f.out[1]));
  check('no CLI started (the mock log has no new run, pid 0)', f.h.pid === 0 && f.logs.length === 0, `${f.logs.length} runs`);
  check('the run ends as an error whose stderr names the failed item, holding no limit', f.r.isError === true && f.r.code === 1 && /run-env check failed, so the CLI was not started: .*run folder could not be made/.test(f.r.stderr) && f.r.limit === null, JSON.stringify({ code: f.r.code, isError: f.r.isError, stderr: f.r.stderr, limit: f.r.limit }));
  check('an end line follows (code 1)', f.out.at(-1)?.event === 'end' && f.out.at(-1)?.code === 1, JSON.stringify(f.out.at(-1)));
  const ev = lines(path.join(STATE, 'runtime', 'events.jsonl')).filter((e) => e.type === 'run-env' && e.task === t);
  check('one warn run-env event for that run, with its label and part, saying the CLI was not started', ev.length === 1 && ev[0].level === 'warn' && ev[0].seat === LABEL && ev[0].part === 2 && /the CLI was not started/.test(ev[0].text), JSON.stringify(ev));

  // when runSettingsArgs throws (the guard's install check fails: here the rendered settings
  // file is a folder, so it cannot be written), runWorker starts no CLI: a failed handle with the one-line reason, the
  // guard-refused line, the end line and one guard-refused event
  const rs = path.join(STATE, 'runtime', 'run-settings.json');
  const keep = fs.readFileSync(rs, 'utf8');
  fs.rmSync(rs, { force: true });
  fs.mkdirSync(path.join(rs, 'zq'), { recursive: true });
  const gt = '20260101-0900-e5f6';
  let g;
  try { g = await runOnce(LABEL, 'Do the task.', { task: gt, part: 3, role: 'work' }); }
  finally { fs.rmSync(rs, { recursive: true, force: true }); fs.writeFileSync(rs, keep); }
  check('the guard\'s install check failing: no CLI started (pid 0, the mock log has no new run)', g.h.pid === 0 && g.logs.length === 0, `${g.logs.length} runs, pid ${g.h.pid}`);
  check('... out.jsonl: the start line, one guard-refused line with the reason, the end line with code 1', JSON.stringify(g.hqEvents) === JSON.stringify(['start', 'guard-refused', 'end']) && /guard hook is not ready/.test(g.out[1]?.reason || '') && g.out.at(-1)?.code === 1, JSON.stringify(g.out));
  check('... the run ends as an error whose stderr is the one-line reason, holding no limit', g.r.isError === true && g.r.code === 1 && /^Partwise refused this run, so the CLI was not started: the guard hook is not ready, so no run may start: /.test(g.r.stderr) && !/\n/.test(g.r.stderr) && g.r.limit === null, JSON.stringify({ code: g.r.code, stderr: g.r.stderr, limit: g.r.limit }));
  const gev = lines(path.join(STATE, 'runtime', 'events.jsonl')).filter((e) => e.task === gt);
  check('... one guard-refused event (level high) for that run, with its label and part, and no other event for it', gev.length === 1 && gev[0].type === 'guard-refused' && gev[0].level === 'high' && gev[0].seat === LABEL && gev[0].part === 3 && /refused: the guard hook is not ready/.test(gev[0].text), JSON.stringify(gev));
  const back = await runOnce(LABEL, 'Do the task.');
  check('... and once the settings file can be written again, the next run starts with --settings', back.r.code === 0 && back.logs.length === 1 && (back.logs[0]?.args || []).includes('--settings'), JSON.stringify({ code: back.r.code, stderr: back.r.stderr }));
});

await section('checkRunEnv on tampered envs, refuseRun', async () => {
  const good = envFor('work');
  const dir = E.runEnvDir(good);
  const gh = E.REDIRECTS.find((r) => r.name === 'GH_CONFIG_DIR');
  const ok = E.checkRunEnv(good, process.env);
  check('the untouched env passes, with and without the user\'s env to compare', ok.ok && ok.line.ok === true && ok.line.event === 'run-env' && E.checkRunEnv(good).ok && E.checkRunEnv(good).line.cliSignIn === 'not compared', JSON.stringify(ok.failed));
  const n = Number(getI(good, 'GIT_CONFIG_COUNT'));
  const cases = [
    ['a listed token variable put back', { ...good, GH_TOKEN: FAKE }, /^GH_TOKEN is still set$/],
    ['a token name in lower case', { ...good, gh_token: FAKE }, /^gh_token is still set$/],
    ['a lower-case credential name', { ...good, my_api_key: FAKE }, /^my_api_key is still set$/],
    ['a PASSWD name', { ...good, HQTEST_PASSWD: FAKE }, /^HQTEST_PASSWD is still set$/],
    ['a mixed-case Credential name', { ...good, Hqtest_Mixed_Credential_File: FAKE }, /^Hqtest_Mixed_Credential_File is still set$/],
    ['a name ending in KEY put back (the secret-name rule)', { ...good, PROJECT_C_OPS_KEY: FAKE }, /^PROJECT_C_OPS_KEY is still set$/],
    ['a name only the suffix rule catches', { ...good, FOO_OPS_KEY: FAKE }, /^FOO_OPS_KEY is still set$/],
    ['a lower-case name ending in key', { ...good, foo_ops_key: FAKE }, /^foo_ops_key is still set$/],
    ['a name ending in WEBHOOK', { ...good, BAR_WEBHOOK: FAKE }, /^BAR_WEBHOOK is still set$/],
    ['a mixed-case name ending in Webhook', { ...good, Bar_Mixed_Webhook: FAKE }, /^Bar_Mixed_Webhook is still set$/],
    ['a name ending in _PAT', { ...good, HQTEST_GITHUB_PAT: FAKE }, /^HQTEST_GITHUB_PAT is still set$/],
    ['a name ending in DSN', { ...good, HQTEST_SENTRY_DSN: FAKE }, /^HQTEST_SENTRY_DSN is still set$/],
    ['a name only the UNSET list catches (CLOUDFLARE_EMAIL)', { ...good, CLOUDFLARE_EMAIL: FAKE }, /^CLOUDFLARE_EMAIL is still set$/],
    ['a name only the UNSET list catches (AWS_PROFILE)', { ...good, AWS_PROFILE: FAKE }, /^AWS_PROFILE is still set$/],
    ['a name only the UNSET list catches (DOCKER_AUTH_CONFIG)', { ...good, DOCKER_AUTH_CONFIG: FAKE }, /^DOCKER_AUTH_CONFIG is still set$/],
    ['an askpass program', { ...good, GIT_ASKPASS: path.join(BIN, 'no-askpass.cmd') }, /^GIT_ASKPASS is still set$/],
    ['an agent socket (only GIT_DROP catches it)', { ...good, SSH_AUTH_SOCK: FAKE }, /^SSH_AUTH_SOCK is still set$/],
    ['a config variable pointed back at the signed-in folder', { ...good, GH_CONFIG_DIR: path.join(SIGNED, gh.rel) }, /^GH_CONFIG_DIR does not point at/],
    ['prompts back on', { ...good, GIT_TERMINAL_PROMPT: '1' }, /^GIT_TERMINAL_PROMPT is not 0$/],
    ['the credential.helper reset cut off (GIT_CONFIG_COUNT 1)', { ...good, GIT_CONFIG_COUNT: '1' }, /credential\.helper is not reset/],
    ['a helper after the reset', { ...good, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'credential.helper', [`GIT_CONFIG_VALUE_${n}`]: FAKE }, /credential\.helper is not reset/],
    ['the GIT_CONFIG_PARAMETERS reset gone', minus(good, 'GIT_CONFIG_PARAMETERS'), /^GIT_CONFIG_PARAMETERS is not the credential/],
    ['GIT_CONFIG_PARAMETERS changed', { ...good, GIT_CONFIG_PARAMETERS: "'core.editor'='true'" }, /^GIT_CONFIG_PARAMETERS is not the credential/],
    ['a work identity put back', { ...good, GIT_AUTHOR_EMAIL: WORK_IDENT.email }, /^GIT_AUTHOR_EMAIL is not the run identity/, WORK_IDENT.email],
    ['another commit name', { ...good, GIT_AUTHOR_NAME: 'someone-else' }, /^GIT_AUTHOR_NAME is not the run identity/, 'someone-else'],
    ['an ssh command that may use keys', { ...good, GIT_SSH_COMMAND: 'ssh' }, /^GIT_SSH_COMMAND is not the no-key ssh command$/],
    ['no run folder variable', minus(good, E.RUN_DIR_VAR), new RegExp(`^${E.RUN_DIR_VAR} is not set$`)],
  ];
  for (const [name, env, re, value = FAKE] of cases) {
    const c = E.checkRunEnv(env, process.env);
    check(`fails on ${name}, naming it and never a value`, !c.ok && c.line.ok === false && c.failed.some((x) => re.test(x)) && !JSON.stringify(c).includes(value) && !JSON.stringify(c).includes(FAKE), JSON.stringify(c.failed));
  }
  const signIn = [
    [`${CFG_VAR} pointed at another folder`, { ...good, [keyOf(good, CFG_VAR)]: path.join(SCRATCH, 'other-config') }, CFG_VAR],
    [`${OTHER_SIGN_IN[1]} added`, { ...good, [OTHER_SIGN_IN[1]]: FAKE }, OTHER_SIGN_IN[1]],
    [`${KEY_VAR} taken out`, minus(good, KEY_VAR), KEY_VAR],
  ];
  for (const [name, env, v] of signIn) {
    const c = E.checkRunEnv(env, process.env);
    check(`fails on ${name}: "${v} is not as the user's env has it", never a value, never "still set"`, !c.ok && c.line.cliSignIn === 'changed' && c.failed.includes(`${v} is not as the user's env has it`) && !c.failed.some((x) => x.startsWith(`${v} is still set`)) && !JSON.stringify(c).includes(FAKE), JSON.stringify(c.failed));
  }
  const planted = path.join(dir, gh.rel, 'hosts.yml');
  fs.writeFileSync(planted, 'placeholder sign-in\n');
  const ne = E.checkRunEnv(good, process.env);
  check('fails on a sign-in file put into the run folder', !ne.ok && ne.failed.some((x) => x.startsWith(`GH_CONFIG_DIR (${gh.rel}) is not an empty dir`)), JSON.stringify(ne.failed));
  fs.rmSync(planted, { force: true });
  const t = '20260101-0900-e5f6';
  const bad = { ...good, FOO_OPS_KEY: FAKE };
  const msg = E.refuseRun(bad, E.checkRunEnv(bad, process.env), { seat: LABEL, task: t, part: 2, role: 'critic' });
  const ev = lines(path.join(STATE, 'runtime', 'events.jsonl')).filter((e) => e.type === 'run-env' && e.task === t);
  check('refuseRun: the stderr text names the variable, never its value', /run-env check failed, so the CLI was not started: .*FOO_OPS_KEY is still set/.test(msg) && !msg.includes(FAKE), msg);
  check('refuseRun: one warn run-env event that names the variable, never its value', ev.length === 1 && ev[0].level === 'warn' && ev[0].seat === LABEL && ev[0].part === 2 && /FOO_OPS_KEY is still set/.test(ev[0].text) && !JSON.stringify(ev).includes(FAKE), JSON.stringify(ev));
  check('refuseRun removes the run folder', !fs.existsSync(dir), dir);
});

await section('Secret names: isolateRunEnv drops names ending in KEY, _PAT, DSN or WEBHOOK; PATH, CLAUDE_CODE_SESSION_ID, HQ_* and the CLI\'s own sign-in stay', async () => {
  const gone = ['PROJECT_C_OPS_KEY', 'FOO_OPS_KEY', 'BAR_WEBHOOK', 'foo_lower_ops_key', 'Bar_Mixed_Webhook', 'HQTEST_GITHUB_PAT', 'HQTEST_SENTRY_DSN', 'HQTESTKEY'];
  const kept = {
    GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: fwd(WT),
    CLAUDE_CODE_SESSION_ID: 'placeholder-session',
    HQ_TASK: TASK, HQ_PORTS: '7340-7343', HQ_SECENV_FAKE_KEY: FAKE, HQ_SECENV_FAKE_WEBHOOK: FAKE, hq_secenv_lower_key: FAKE,
    [KEY_VAR]: FAKE,
  };
  const base = { ...process.env, ...Object.fromEntries(gone.map((k) => [k, FAKE])), ...kept, GIT_CONFIG_COUNT: '1' };
  const env = E.isolateRunEnv(base, { task: TASK, part: 4, role: 'work' });
  const left = gone.filter((k) => hasI(env, k));
  check(`stripped, any case: ${gone.join(', ')}`, !left.length, left.join(', '));
  check('PATH stays, unchanged', !!getI(base, 'PATH') && getI(env, 'PATH') === getI(base, 'PATH'));
  const lost = Object.entries(kept).filter(([k, v]) => getI(env, k) !== v).map(([k]) => k);
  check(`GIT_CONFIG_KEY_0 (ends in KEY_0) and its value, CLAUDE_CODE_SESSION_ID, every HQ_* name (HQ_*_KEY and HQ_*_WEBHOOK too, any case) and ${KEY_VAR} stay, unchanged`, !lost.length, lost.join(', '));
  check('the isolation\'s own git entries go after the kept (GIT_CONFIG_COUNT grows)', Number(getI(env, 'GIT_CONFIG_COUNT')) > 1 && getI(env, 'GIT_CONFIG_KEY_1') === 'credential.helper' && getI(env, 'GIT_CONFIG_VALUE_1') === '', `${getI(env, 'GIT_CONFIG_COUNT')} ${getI(env, 'GIT_CONFIG_KEY_1')}`);
  check(`${KEY_VAR} stays exactly as given (the CLI's own sign-in; it is no longer emptied)`, hasI(env, KEY_VAR) && getI(env, KEY_VAR) === FAKE);
  check('the suffix match is anchored at the end of the name', E.SECRET_SUFFIX_RE.test('PROJECT_C_OPS_KEY') && E.SECRET_SUFFIX_RE.test('bar_webhook') && !E.SECRET_SUFFIX_RE.test('') && !E.SECRET_SUFFIX_RE.test('PATH') && !E.SECRET_SUFFIX_RE.test('CLAUDE_CODE_SESSION_ID'));
  const chk = E.checkRunEnv(env, base);
  check('the isolated env passes checkRunEnv; its run-env line counts the dropped names and holds no value', chk.ok && chk.line.unset >= gone.length && !JSON.stringify(chk.line).includes(FAKE), JSON.stringify(chk.failed));
  const dir = E.runEnvDir(env);
  check('the run folder is released', E.releaseRunEnv(env) === true && !fs.existsSync(dir), dir);
});

await section('Secret names: a run env with such a name is refused, and the refusal names the variable, never its value', async () => {
  const t = '20260101-0900-a7b8';
  const env = R.workerEnv(LABEL, { task: t, part: 5, role: 'work' });
  const bad = { ...env, PROJECT_C_OPS_KEY: FAKE, BAR_WEBHOOK: FAKE };
  const chk = E.checkRunEnv(bad, process.env);
  check('checkRunEnv fails and names both variables', !chk.ok && chk.line.ok === false && chk.failed.includes('PROJECT_C_OPS_KEY is still set') && chk.failed.includes('BAR_WEBHOOK is still set'), JSON.stringify(chk.failed));
  check('no failed item and no field of the run-env line holds the value', !JSON.stringify(chk).includes(FAKE));
  const stderr = E.refuseRun(bad, chk, { seat: LABEL, task: t, part: 5, role: 'work' });
  check('refuseRun\'s stderr text names the variable, never the value', /run-env check failed, so the CLI was not started: .*PROJECT_C_OPS_KEY is still set/.test(stderr) && !stderr.includes(FAKE), stderr);
  const ev = lines(path.join(STATE, 'runtime', 'events.jsonl')).filter((e) => e.type === 'run-env' && e.task === t);
  check('one warn run-env event that names the variable, never the value', ev.length === 1 && ev[0].level === 'warn' && ev[0].seat === LABEL && ev[0].part === 5 && /PROJECT_C_OPS_KEY is still set/.test(ev[0].text) && !JSON.stringify(ev).includes(FAKE), JSON.stringify(ev));
  check('the refused run\'s folder is removed', !fs.existsSync(E.runEnvDir(env)), E.runEnvDir(env));
});

await section('a guarded scratch process makes its run folder under <state>\\runtime\\run-env', async () => {
  const state2 = path.join(SCRATCH, 'state2');
  fs.mkdirSync(path.join(state2, 'runtime'), { recursive: true });
  const child = path.join(BIN, 'guarded.mjs');
  fs.writeFileSync(child, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    'const [lib, state] = process.argv.slice(2);',
    'delete process.env.HQ;',
    'delete process.env.HQ_REAL_ENV;',
    'process.env.HQ_ENV = state;',
    "const C = await import(pathToFileURL(path.join(lib, 'config.mjs')).href);",
    'const installed = C.installScratchGuard();',
    "const R = await import(pathToFileURL(path.join(lib, 'runner.mjs')).href);",
    "const E = await import(pathToFileURL(path.join(lib, 'run-env.mjs')).href);",
    `const env = R.workerEnv('${LABEL}', { task: '${TASK}', part: 3, role: 'work' });`,
    'const c = E.checkRunEnv(env, process.env);',
    'const dir = E.runEnvDir(env);',
    'const made = !!dir && fs.existsSync(dir);',
    'const released = E.releaseRunEnv(env) && !fs.existsSync(dir);',
    'process.stdout.write(JSON.stringify({ installed, guard: C.scratchGuardInstalled(), base: E.runFolderBase(), dir, made, ok: c.ok, failed: c.failed, released }));',
    '',
  ].join('\n'));
  const g = spawnSync(process.execPath, [child, LIBDIR, state2], { env: { ...process.env }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  let o = {};
  try { o = JSON.parse(g.stdout); } catch {}
  check('runner.mjs workerEnv in a guarded scratch process: the guard is on and the run folder is an hq-env-* folder made in <state>\\runtime\\run-env',
    g.status === 0 && o.installed === true && o.guard === true && same(o.base, path.join(state2, 'runtime', 'run-env')) && !!o.dir && same(path.dirname(o.dir), o.base) && path.basename(o.dir).startsWith('hq-env-') && o.made === true, `${g.status} ${g.stdout} ${String(g.stderr).slice(0, 300)}`);
  check('its self-check passes and the folder is removed when released', o.ok === true && o.released === true && !!o.dir && !fs.existsSync(o.dir), JSON.stringify(o.failed));
});

await section('the mock CLI\'s auth status: MOCK_AUTH as the fields, or per run label', async () => {
  const ask = (extra) => {
    const env = minus(process.env, 'MOCK_AUTH', 'HQ_SEAT');
    Object.assign(env, extra);
    const r = spawnSync(process.execPath, [MOCK, 'auth', 'status', '--json'], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    let o = null;
    try { o = JSON.parse(r.stdout); } catch {}
    return { status: r.status, loggedIn: o?.loggedIn };
  };
  const a = ask({});
  check('without MOCK_AUTH: signed in, exit 0', a.status === 0 && a.loggedIn === true, JSON.stringify(a));
  const b = ask({ MOCK_AUTH: JSON.stringify({ loggedIn: false }) });
  check('MOCK_AUTH as the fields ({"loggedIn":false}): not signed in, exit 1, with or without a label', b.status === 1 && b.loggedIn === false && ask({ MOCK_AUTH: JSON.stringify({ loggedIn: false }), HQ_SEAT: LABEL }).status === 1, JSON.stringify(b));
  const keyed = JSON.stringify({ [LABEL]: { loggedIn: false } });
  const c = ask({ MOCK_AUTH: keyed, HQ_SEAT: LABEL });
  const d = ask({ MOCK_AUTH: keyed, HQ_SEAT: 'worker-2' });
  const e = ask({ MOCK_AUTH: keyed });
  check('MOCK_AUTH per run label: the listed label (HQ_SEAT) is not signed in (exit 1); another label, or none, is (exit 0)', c.status === 1 && c.loggedIn === false && d.status === 0 && d.loggedIn === true && e.status === 0 && e.loggedIn === true, JSON.stringify({ c, d, e }));
});

await section('nothing in this process touched the look-alikes or the CLI folder', async () => {
  recording = false;
  const hits = touched.filter((t) => [USERS_LA, CONFIG_LA, CLI_CFG].some((d) => within(d, t.p)));
  check(`no fs call touched <state>\\users, <state>\\config-lookalike or the CLI folder (${touched.length} fs calls recorded)`, !hits.length, hits.slice(0, 5).map((t) => `${t.fn} ${t.p}`).join(' | '));
  check('the recorder saw real calls: the runner opening its out.jsonl among them', !!FIRST_OUT && touched.some((t) => same(t.p, FIRST_OUT)));
  check('the files in the CLI folder and in the look-alikes are unchanged', JSON.stringify([CLI_CFG, USERS_LA, CONFIG_LA].map(listing)) === JSON.stringify(FILES_BEFORE));
});

finish();
