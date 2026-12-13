// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One sign-in per person, and no third-party sign-in in a run, by construction. Every headless run (runner.mjs runWorker,
// any role) gets an env in which third-party command-line tools find no sign-in: their config and credential locations
// point into a fresh, empty folder made for that run and removed when it ends, their token variables are unset, and git
// has no credential helper, no askpass and no SSH key, so a fetch of public data works and a push that needs
// credentials fails. The CLI's own sign-in is left exactly as the user's env has it (CLI_SIGN_IN: set, empty or unset):
// nothing here reads, copies, writes or names a sign-in file, and nothing here sets a token. process.env is never
// changed: the server and the user's own shell keep their access.
//   isolateRunEnv(env, ctx)       a new env: env (the copy of process.env runner.mjs workerEnv built) isolated for one
//                                 run. Makes <os temp>\hq-env-<task4>-<part>-<role>-<random>\ (ctx: { task, part, role }),
//                                 or <state>\runtime\run-env\hq-env-...\ in a scratch process whose write guard is on
//                                 (runFolderBase). Never throws: a folder that cannot be made is recorded, and
//                                 checkRunEnv fails on it.
//   checkRunEnv(env, base)        { ok, failed: [item...], line }: the self-check runWorker runs before the CLI starts.
//                                 With base (the env the run env was built from), every CLI_SIGN_IN variable must be
//                                 exactly as base has it. line is the run's out.jsonl line { type: 'hq', event:
//                                 'run-env', time, ok, dir, unset, redirected, gitCredentialHelper, cliSignIn, failed? }
//   refuseRun(env, check, who)    for a failed check: one warn run-env event in runtime\events.jsonl, the folder
//                                 removed; returns the run's stderr text, which names the failed items (never a value)
//   releaseRunEnv(env)            removes the run folder (runner.mjs, when the run ends); a folder still there when the
//                                 process exits (a direct workerEnv call, a folder in use) is removed then
//   runEnvDir(env)                the run folder of an env, or null
//   runFolderBase()               where run folders are made (see isolateRunEnv)
// Tables: REDIRECTS, UNSET, TOKEN_NAME_RE, SECRET_SUFFIX_RE, GIT_DROP, GIT_SET, GIT_ENTRIES, GIT_PARAMS,
// RUN_GIT_IDENTITY, RUN_DIR_VAR, CLI_SIGN_IN.
// Never changed: HOME, USERPROFILE, APPDATA, LOCALAPPDATA, PATH, TEMP, GIT_CONFIG_GLOBAL, the CLI_SIGN_IN variables and
// every HQ_* variable (the CLI's own sign-in, node, npm and npx, Partwise's own commands and git's own settings rely on
// them). This module's old file name re-exports it, so git-failfast.mjs loads unchanged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitEvent } from './events.mjs';
import { PATHS, scratchGuardInstalled } from './config.mjs';

export const RUN_DIR_VAR = 'HQ_RUN_ENV_DIR';
const PREFIX = 'hq-env-';
// Where run folders go: the OS temp folder; in a scratch process whose write guard (config.mjs installScratchGuard: a
// test's server) refuses every write outside its state folder, <state>\runtime\run-env instead (git-ignored, removed
// with the scratch folder).
export const runFolderBase = () => (scratchGuardInstalled() ? path.join(PATHS.runtime, 'run-env') : os.tmpdir());

// The CLI's own sign-in: its config folder and its sign-in variables pass through exactly as the user's env has them.
// The isolation never drops, blanks or sets them, the check never refuses them, and with a base it checks they are
// unchanged. Names only: the runner never reads a value or a file behind them.
export const CLI_SIGN_IN = Object.freeze(['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);

// Third-party config and credential locations, each pointed at a fresh empty folder (dir) or a zero-byte file (file)
// inside the run folder. Taken from each tool's documented config variables (GitHub CLI, Vercel CLI, Firebase CLI,
// wrangler, Google Cloud CLI, Docker, kubectl, AWS and Azure).
export const REDIRECTS = Object.freeze([
  { name: 'GH_CONFIG_DIR', kind: 'dir', rel: 'gh', tool: 'GitHub CLI' },
  { name: 'XDG_CONFIG_HOME', kind: 'dir', rel: 'xdg-config', tool: 'Firebase CLI and other configstore CLIs, wrangler, Stripe CLI' },
  { name: 'XDG_DATA_HOME', kind: 'dir', rel: 'xdg-data', tool: 'Vercel CLI' },
  { name: 'NPM_CONFIG_USERCONFIG', kind: 'file', rel: 'npmrc', tool: 'npm, pnpm, yarn 1' },
  { name: 'NPM_CONFIG_GLOBALCONFIG', kind: 'file', rel: 'npmrc-global', tool: 'npm, pnpm' },
  { name: 'CLOUDSDK_CONFIG', kind: 'dir', rel: 'gcloud', tool: 'Google Cloud CLI' },
  { name: 'AZURE_CONFIG_DIR', kind: 'dir', rel: 'azure', tool: 'Azure CLI' },
  { name: 'AWS_CONFIG_FILE', kind: 'file', rel: 'aws-config', tool: 'AWS CLI and SDKs' },
  { name: 'AWS_SHARED_CREDENTIALS_FILE', kind: 'file', rel: 'aws-credentials', tool: 'AWS CLI and SDKs' },
  { name: 'DOCKER_CONFIG', kind: 'dir', rel: 'docker', tool: 'Docker CLI' },
  { name: 'KUBECONFIG', kind: 'file', rel: 'kubeconfig', tool: 'kubectl' },
]);
// Third-party token and sign-in variables, unset by name (any case).
export const UNSET = Object.freeze([
  ['GH_TOKEN', 'GitHub CLI'], ['GITHUB_TOKEN', 'GitHub CLI'], ['GH_ENTERPRISE_TOKEN', 'GitHub CLI'], ['GITHUB_ENTERPRISE_TOKEN', 'GitHub CLI'],
  ['NPM_TOKEN', 'npm'], ['NODE_AUTH_TOKEN', 'npm'],
  ['VERCEL_TOKEN', 'Vercel CLI'], ['VERCEL_AUTH_TOKEN', 'Vercel CLI'],
  ['CLOUDFLARE_API_TOKEN', 'wrangler'], ['CLOUDFLARE_API_KEY', 'wrangler'], ['CLOUDFLARE_EMAIL', 'wrangler'], ['CF_API_TOKEN', 'wrangler'], ['CF_API_KEY', 'wrangler'], ['CF_EMAIL', 'wrangler'],
  ['SUPABASE_ACCESS_TOKEN', 'Supabase CLI'], ['SUPABASE_SERVICE_ROLE_KEY', 'Supabase'],
  ['FIREBASE_TOKEN', 'Firebase CLI'],
  ['GOOGLE_APPLICATION_CREDENTIALS', 'Google Cloud CLI and client libraries'],
  ['AWS_ACCESS_KEY_ID', 'AWS'], ['AWS_SECRET_ACCESS_KEY', 'AWS'], ['AWS_SESSION_TOKEN', 'AWS'], ['AWS_PROFILE', 'AWS'], ['AWS_DEFAULT_PROFILE', 'AWS'],
  ['NETLIFY_AUTH_TOKEN', 'Netlify CLI'],
  ['RAILWAY_TOKEN', 'Railway CLI'], ['RAILWAY_API_TOKEN', 'Railway CLI'],
  ['STRIPE_API_KEY', 'Stripe CLI'],
  ['DOCKER_AUTH_CONFIG', 'Docker CLI'],
  ['HEROKU_API_KEY', 'Heroku CLI'],
  ['XDG_CONFIG_DIRS', 'xdg-app-paths (Vercel CLI, wrangler)'], ['XDG_DATA_DIRS', 'xdg-app-paths (Vercel CLI, wrangler)'],
]);
// Every other inherited variable whose name holds one of these words goes too (any case), except HQ_* and CLI_SIGN_IN.
export const TOKEN_NAME_RE = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL/i;
// So does every name that ends in KEY, _PAT, DSN or WEBHOOK (any case), with the same exceptions: a service key such as
// SERVICE_OPS_KEY holds none of the words above. Anchored at the end of the name: GIT_CONFIG_KEY_0 ends in KEY_0 and
// stays.
export const SECRET_SUFFIX_RE = /(?:KEY|_PAT|DSN|WEBHOOK)$/i;
// git: these are dropped, these set, and these command-line config entries appended after any there already (the
// safe.directory one first): an empty credential.helper clears every helper that system, global and repo config named;
// an empty core.askPass means no askpass program; with GIT_TERMINAL_PROMPT=0 a credential prompt fails at once. The same
// reset goes into GIT_CONFIG_PARAMETERS (an inherited value is replaced): git reads it after the GIT_CONFIG_COUNT
// entries, so a run that sets its own GIT_CONFIG_COUNT (GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory, a common
// habit) still cannot bring a helper back.
export const GIT_DROP = Object.freeze(['GIT_ASKPASS', 'SSH_ASKPASS', 'SSH_AUTH_SOCK']);
export const GIT_SET = Object.freeze({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
export const GIT_ENTRIES = Object.freeze([['credential.helper', ''], ['core.askPass', '']]);
export const GIT_PARAMS = "'credential.helper'='' 'core.askpass'=''";
// The git identity of every run commit, in any folder: GIT_AUTHOR_* and GIT_COMMITTER_* win over user.name and
// user.email from every config file, so a conditional include of the user's global git config never names a run
// commit; GIT_CONFIG_GLOBAL stays as it is.
export const RUN_GIT_IDENTITY = Object.freeze({ GIT_AUTHOR_NAME: 'example-user', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'example-user', GIT_COMMITTER_EMAIL: 'dev@example.com' });
// git over SSH: no key file, no agent and no user ssh config, never a prompt (the user's own SSH keys stay out)
export function sshCommand(dir) {
  const key = path.join(dir, 'no-ssh-key').replace(/\\/g, '/').replace(/'/g, "'\\''");
  return `ssh -F none -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o 'IdentityFile=${key}'`;
}

const UNSET_NAMES = new Set(UNSET.map(([n]) => n));
const REDIRECT_NAMES = new Set(REDIRECTS.map((r) => r.name));
const SIGN_IN_NAMES = new Set(CLI_SIGN_IN);
const KEEP_RE = /^HQ_/i;
const up = (k) => String(k).toUpperCase();
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (dir, p) => { const r = path.relative(path.resolve(dir).toLowerCase(), path.resolve(p).toLowerCase()); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
// env keys keep their case on Windows, where names are not case sensitive: look up, set and drop without case
const keysOf = (env, name) => Object.keys(env).filter((k) => up(k) === up(name));
const get = (env, name) => { const k = keysOf(env, name)[0]; return k === undefined ? undefined : env[k]; };
function setVar(env, name, value) { for (const k of keysOf(env, name)) delete env[k]; env[name] = value; }
// a name the isolation keeps whatever it holds: Partwise's own HQ_* variables and the CLI's own sign-in
const kept = (k) => KEEP_RE.test(k) || SIGN_IN_NAMES.has(up(k));
// a name the isolation removes and the check refuses (after the kept and redirect exceptions)
const dropName = (k) => { const u = up(k); return UNSET_NAMES.has(u) || GIT_DROP.includes(u) || TOKEN_NAME_RE.test(k) || SECRET_SUFFIX_RE.test(k); };
export const isCliSignIn = (name) => SIGN_IN_NAMES.has(up(name));

// The run folders this process made (removed when their run ends, or at exit) and what isolation did per folder.
const MADE = new Set();
const STATS = new Map();   // lower-case folder -> { unset: [names], error }
process.on('exit', () => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

// XDG_CONFIG_HOME also moves git's default global ignore and attributes files (git/ignore and git/attributes under it).
// A file the user keeps there stays in use through a command-line entry, unless git already names a file for that key.
// Asked of git once per 10 minutes (one short git config read, outside any repo).
const GIT_XDG_KEEP = [['ignore', 'core.excludesFile'], ['attributes', 'core.attributesFile']];
const KEEP_TTL_MS = 10 * 60 * 1000;
let keepCache = { key: null, at: 0, entries: [] };
function gitKeepEntries(base) {
  if (scratchGuardInstalled()) return [];   // a guarded scratch process: no git outside its state folder
  const home = get(base, 'HOME') || get(base, 'USERPROFILE') || os.homedir();
  const xdg = get(base, 'XDG_CONFIG_HOME') || path.join(home, '.config');
  const key = JSON.stringify([xdg, get(base, 'GIT_CONFIG_GLOBAL') || '', home]);
  if (keepCache.key === key && Date.now() - keepCache.at < KEEP_TTL_MS) return keepCache.entries;
  const entries = [];
  for (const [file, name] of GIT_XDG_KEEP) {
    const p = path.join(xdg, 'git', file);
    if (!fs.existsSync(p)) continue;
    const r = spawnSync('git', ['config', '--get', name], { cwd: os.tmpdir(), env: base, encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (r.status === 1) entries.push([name, p.replace(/\\/g, '/')]);   // 1: no value anywhere, so git used the XDG file
  }
  keepCache = { key, at: Date.now(), entries };
  return entries;
}

// Appends command-line config entries after the ones env has (GIT_CONFIG_COUNT renumbered, no entry replaced).
function appendGitConfig(env, entries) {
  const n0 = Number.parseInt(get(env, 'GIT_CONFIG_COUNT') ?? '0', 10);
  let n = Number.isInteger(n0) && n0 > 0 ? n0 : 0;
  for (const [k, v] of entries) { setVar(env, `GIT_CONFIG_KEY_${n}`, k); setVar(env, `GIT_CONFIG_VALUE_${n}`, v); n++; }
  setVar(env, 'GIT_CONFIG_COUNT', String(n));
}
// [[key, value]] of env's command-line config, or { error }
function gitEntriesOf(env) {
  const raw = get(env, 'GIT_CONFIG_COUNT');
  if (raw === undefined) return { entries: [] };
  if (!/^\d+$/.test(String(raw))) return { entries: [], error: `GIT_CONFIG_COUNT is not a number (${raw})` };
  const entries = [];
  for (let i = 0; i < Number(raw); i++) {
    const k = get(env, `GIT_CONFIG_KEY_${i}`), v = get(env, `GIT_CONFIG_VALUE_${i}`);
    if (k === undefined || v === undefined) return { entries, error: `GIT_CONFIG_KEY_${i} or GIT_CONFIG_VALUE_${i} is missing` };
    entries.push([k, v]);
  }
  return { entries };
}
const lastOf = (entries, key) => { const xs = entries.filter(([k]) => k.toLowerCase() === key.toLowerCase()); return xs.length ? xs[xs.length - 1][1] : undefined; };

const clean = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12) || 'x';
export function isolateRunEnv(base, { task = null, part = null, role = null } = {}) {
  const env = { ...base };
  const unset = [];
  for (const k of Object.keys(env)) {
    if (kept(k)) continue;
    if (REDIRECT_NAMES.has(up(k))) { delete env[k]; continue; }   // replaced below
    if (dropName(k)) { unset.push(k); delete env[k]; }
  }
  const tag = [String(task || '').slice(-4) || 'none', part == null || part === '' ? 'x' : part, role || 'run'].map(clean).join('-');
  const where = runFolderBase();
  let dir = path.join(where, `${PREFIX}${tag}-`), error = null;
  try {
    fs.mkdirSync(where, { recursive: true });
    dir = fs.mkdtempSync(dir);
    MADE.add(dir);
    for (const r of REDIRECTS) {
      if (r.kind === 'dir') fs.mkdirSync(path.join(dir, r.rel));
      else fs.writeFileSync(path.join(dir, r.rel), '');
    }
  } catch (e) { error = `${e.code || 'error'}: ${String(e.message || e).split('\n')[0]}`; }
  for (const r of REDIRECTS) setVar(env, r.name, path.join(dir, r.rel));
  for (const [k, v] of Object.entries(GIT_SET)) setVar(env, k, v);
  setVar(env, 'GIT_SSH_COMMAND', sshCommand(dir));
  setVar(env, 'GIT_CONFIG_PARAMETERS', GIT_PARAMS);
  for (const [k, v] of Object.entries(RUN_GIT_IDENTITY)) setVar(env, k, v);
  appendGitConfig(env, [...GIT_ENTRIES, ...gitKeepEntries(base)]);
  setVar(env, RUN_DIR_VAR, dir);
  STATS.set(dir.toLowerCase(), { unset, error });
  return env;
}

export const runEnvDir = (env) => (env && get(env, RUN_DIR_VAR)) || null;

// The self-check: no token variable left, every config location inside the run folder (made, empty, outside every
// worktree), the git entries and settings in place, and with base the CLI's own sign-in unchanged. Pure apart from a
// few stat calls in the run folder.
export function checkRunEnv(env, base = null) {
  const failed = [];
  const dir = runEnvDir(env);
  const st = dir ? STATS.get(String(dir).toLowerCase()) : null;
  let redirected = 0;
  if (!dir) failed.push(`${RUN_DIR_VAR} is not set`);
  else if (st?.error) failed.push(`the run folder could not be made (${st.error})`);
  else {
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch {}
    if (!isDir) failed.push(`the run folder ${dir} is missing`);
    const where = runFolderBase();
    if (!path.basename(dir).startsWith(PREFIX) || !same(path.dirname(dir), where)) failed.push(`the run folder ${dir} is not an ${PREFIX}* folder in ${where}`);
    // outside the run's worktree, and outside the state folder unless a guarded scratch process put it there
    for (const name of scratchGuardInstalled() ? ['HQ_WORKTREE'] : ['HQ_WORKTREE', 'HQ_ENV']) { const w = get(env, name); if (w && (same(w, dir) || inside(w, dir))) failed.push(`the run folder is inside ${name}`); }
  }
  for (const r of REDIRECTS) {
    const v = get(env, r.name);
    const want = dir ? path.join(dir, r.rel) : null;
    if (!v || !want || !same(v, want)) { failed.push(`${r.name} does not point at ${r.rel} in the run folder`); continue; }
    if (dir && !st?.error) {
      let s = null;
      try { s = fs.statSync(v); } catch {}
      const empty = r.kind === 'dir' ? s?.isDirectory() && fs.readdirSync(v).length === 0 : s?.isFile() && s.size === 0;
      if (!empty) { failed.push(`${r.name} (${r.rel}) is not an empty ${r.kind}`); continue; }
    }
    redirected++;
  }
  for (const k of Object.keys(env)) {
    if (kept(k) || REDIRECT_NAMES.has(up(k))) continue;
    if (dropName(k)) failed.push(`${k} is still set`);   // the name only, never the value
  }
  let cliSignIn = 'not compared';
  if (base) {
    // the name only, never the value: present in one and not the other, or not the same
    const changed = CLI_SIGN_IN.filter((n) => get(env, n) !== get(base, n));
    for (const n of changed) failed.push(`${n} is not as the user's env has it`);
    cliSignIn = changed.length ? 'changed' : 'untouched';
  }
  for (const [k, v] of Object.entries(GIT_SET)) if (get(env, k) !== v) failed.push(`${k} is not ${v}`);
  if (!dir || get(env, 'GIT_SSH_COMMAND') !== sshCommand(dir)) failed.push('GIT_SSH_COMMAND is not the no-key ssh command');
  else redirected++;
  if (get(env, 'GIT_CONFIG_PARAMETERS') !== GIT_PARAMS) failed.push('GIT_CONFIG_PARAMETERS is not the credential.helper and core.askPass reset');
  for (const [k, v] of Object.entries(RUN_GIT_IDENTITY)) if (get(env, k) !== v) failed.push(`${k} is not the run identity (${v})`);
  const git = gitEntriesOf(env);
  if (git.error) failed.push(git.error);
  const helperOff = lastOf(git.entries, 'credential.helper') === '';
  if (!helperOff) failed.push('git credential.helper is not reset (the last credential.helper entry must be empty)');
  if (lastOf(git.entries, 'core.askPass') !== '') failed.push('git core.askPass is not empty');
  const ok = failed.length === 0;
  const line = { type: 'hq', event: 'run-env', time: new Date().toISOString(), ok, dir: dir || null, unset: st?.unset?.length ?? 0, redirected, gitCredentialHelper: helperOff ? 'off' : 'on', cliSignIn };
  if (!ok) line.failed = failed.slice(0, 20);
  return { ok, failed, line };
}

// A run the check refused: one warn event, the folder removed, the run's stderr (names the failed items).
// who.seat is the run's label (runner.mjs opts.seat), kept in the event's seat field.
export function refuseRun(env, check, { seat = null, task = null, part = null, role = null } = {}) {
  const all = check?.failed?.length ? check.failed : ['the run-env check failed'];
  const items = all.slice(0, 5).join('; ') + (all.length > 5 ? `; and ${all.length - 5} more` : '');   // runner keeps the last 800 chars of stderr
  emitEvent({ type: 'run-env', level: 'warn', seat, task, part, text: `run-env check failed for the ${role || 'work'} run${seat ? ` ${seat}` : ''}, the CLI was not started: ${items}` });
  releaseRunEnv(env);
  return `Partwise run-env check failed, so the CLI was not started: ${items}`;
}

export function releaseRunEnv(env) {
  const dir = runEnvDir(env);
  if (!dir) return false;
  STATS.delete(String(dir).toLowerCase());
  if (!MADE.has(dir)) return false;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); MADE.delete(dir); return true; } catch { return false; }   // a folder in use stays in MADE: removed at exit
}
