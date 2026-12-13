// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Partwise's config and state: the user config file, the state folder and every path derived from it, the one
// sign-in's folder and the policy file (runtime/hq-config.json: the model and effort per run, project switches).
// Leaf module: imports nothing from hq.mjs, so any module can import it first.
// It reads no sign-in and no credential file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { effectiveModel, effortFor } from './sched/models.mjs';   // the model switch and the effort level (called in runModel only: safe in the import cycle)
import { appendEvent as appendEventLine } from './runtime-bounds.mjs';   // the one events.jsonl appender (node built-ins only, no cycle)

// ---------- code root ----------
export const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// REAL_ENV, the live install's root: HQ_REAL_ENV, else this code's own root. Nothing reads the HQ variable.
export const REAL_ENV = path.resolve(process.env.HQ_REAL_ENV || CODE_ROOT);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// ---------- the user config ----------
// One file: config/partwise.local.json, git-ignored by the .gitignore line config/*.local.json. Without it the
// defaults below apply; config/partwise.example.json documents them, made-up values only. The keys:
//   stateDir      the state folder, relative to the code root or absolute (default .partwise, git-ignored); HQ_ENV wins
//   projectsRoot  the root folder: where a relative project path starts, and where a task with no project runs ('' =
//                 the folder that holds this repo)
//   projects      [{ id, name, path, deploysOnMain }]: the repos the queue and the dashboard watch
//   displayName   what the dashboard calls you (streamer mode swaps it, with the project names)
// Read where they are used, not default keys of the loader (each is kept as written, like any key it does not know):
//   worktreeRoot  the one folder every repo's worktrees are cut in, absolute or relative to the code root ('' or
//                 missing = <dataRoot>\worktrees); read by worktreeRootOf below
//   dataRoot      Partwise's data folder for big files (worktrees, build caches), absolute or relative to the code root
//                 ('' or missing = <home>\partwise-data); read by dataRootOf below
//   timeZone      the time zone every server time is shown in, a zone id Intl accepts ('' or missing = the machine's
//                 own zone); read by tools/lib/local-time.mjs on every call
//   longRunChecks true turns on the Health page's optional "Before a long run" group (default off); read by
//                 tools/lib/health.mjs tripView on every call
// A scratch state folder never reads the user's file, so there all four keep their defaults.
// Keys it does not know are kept as they are, so a later part reads its own key off the same object.
export const CONFIG_FILE = path.join(CODE_ROOT, 'config', 'partwise.local.json');
export const CONFIG_EXAMPLE = path.join(CODE_ROOT, 'config', 'partwise.example.json');
const sampleProject = (id, name, deploysOnMain = false) => Object.freeze({ id, name, path: id, deploysOnMain });
export const CONFIG_DEFAULTS = Object.freeze({
  stateDir: '.partwise',
  projectsRoot: '',
  displayName: 'you',
  projects: Object.freeze([sampleProject('project-a', 'Project A'), sampleProject('project-b', 'Project B'), sampleProject('project-c', 'Project C', true)]),
});
const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const cfgText = (v, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
// a project entry as given, checked: id, name and path are needed, deploysOnMain is false unless it says true
function projectEntry(p) {
  if (!plainObject(p)) return null;
  const id = cfgText(p.id, 64), name = cfgText(p.name, 120), where = cfgText(p.path, 400);
  if (!PROJECT_ID_RE.test(id) || !name || !where) return null;
  return { ...p, id, name, path: where, deploysOnMain: p.deploysOnMain === true };
}
// The config as written: the file's keys over the defaults, unknown keys kept. A known key with a bad value keeps its
// default. No file (or file null): the defaults. A file that is there but does not parse, or is no JSON object: the
// defaults, and note(why) is called once.
export function loadConfig({ file = CONFIG_FILE, note = () => {} } = {}) {
  const out = JSON.parse(JSON.stringify(CONFIG_DEFAULTS));
  let raw = null;
  if (file) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') note(`${path.basename(file)} could not be read (${String(e.message || e).slice(0, 120)}); running on the defaults`); }
  }
  if (raw !== null && !plainObject(raw)) { note(`${path.basename(file)} is not a JSON object; running on the defaults`); raw = null; }
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) if (!(k in CONFIG_DEFAULTS)) out[k] = v;
  if (cfgText(raw.stateDir)) out.stateDir = cfgText(raw.stateDir);
  if (typeof raw.projectsRoot === 'string') out.projectsRoot = raw.projectsRoot.trim();
  if (cfgText(raw.displayName, 80)) out.displayName = cfgText(raw.displayName, 80);
  if (Array.isArray(raw.projects)) out.projects = raw.projects.map(projectEntry).filter(Boolean);
  return out;
}
let NOTE = null;
// why the user's config file was not used, or null (the server logs it once at start)
export const configNote = () => NOTE;
// where relative project paths start, and the projects with their folders resolved
export const projectsRootOf = (cfg, root = CODE_ROOT) => (cfg.projectsRoot ? path.resolve(root, cfg.projectsRoot) : path.dirname(root));
export const projectsOf = (cfg, base) => cfg.projects.map((p) => ({ ...p, dir: path.resolve(base, p.path) }));
// the folder of the project whose id is id (ids match without case), or null: what `partwise task --project <id>` names.
// list: projectsOf's shape, by default this process's PROJECTS (below)
export function projectDirOf(id, list = PROJECTS) {
  const k = typeof id === 'string' ? id.trim().toLowerCase() : '';
  return (k && (list || []).find((p) => String(p?.id || '').toLowerCase() === k)?.dir) || null;
}

// ---------- state folder ----------
// HQ_ENV points the code at another state folder. A scratch folder (tests) is any HQ_ENV that is not REAL_ENV; for it
// every path below derives from HQ_ENV, it runs on the default config (never the user's file), and it never reads the
// real repos, users\, config-* or worktrees.
const SCRATCH_ENV = !!process.env.HQ_ENV && !same(process.env.HQ_ENV, REAL_ENV);
export const USER_CONFIG = loadConfig({ file: SCRATCH_ENV ? null : CONFIG_FILE, note: (why) => { NOTE = why; } });
// with HQ_ENV unset the state lives in the git-ignored .partwise folder at the code root (or the config's stateDir)
export const ENV = process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : path.resolve(CODE_ROOT, USER_CONFIG.stateDir);
export const IS_SCRATCH = !!process.env.HQ_ENV && !same(ENV, REAL_ENV);
export const HOME = IS_SCRATCH ? path.join(ENV, 'home') : os.homedir();
// the projects root: the config key projectsRoot (relative to the repo folder, or absolute), or the folder that holds
// this repo when the key is empty; in scratch mode the scratch folder's own projects folder (<state>\projects)
export const PROJECTS_ROOT = IS_SCRATCH ? path.join(ENV, 'projects') : projectsRootOf(USER_CONFIG);
export const PROJECTS = projectsOf(USER_CONFIG, PROJECTS_ROOT);
export const DISPLAY_NAME = USER_CONFIG.displayName;
export const CLAUDE_EXE = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
// ---------- the data folder and the worktree root ----------
// DATA_ROOT: Partwise's data folder for big files (worktrees, build caches). Override key: dataRoot in the user config
// (an absolute folder, or one relative to the code root); without it, <home>\partwise-data. A scratch state folder
// never reads the user's config, so its data folder is always <state>\data. No env var moves it.
// WORKTREE_ROOT: the one folder every repo's worktrees are cut in. Override key: worktreeRoot in the user config (an
// absolute folder, or one relative to the code root); without it, <DATA_ROOT>\worktrees. A scratch state folder's root
// is always <state>\data\worktrees. worktree-clean.mjs, worktree-pool.mjs, leaks.mjs and proctree.mjs read it from
// here.
// dataRootOf and worktreeRootOf answer for any state folder: { scratch: false } gives the live install's roots from
// the config this process read (a scratch process read none, so the defaults).
const LIVE_DATA_ROOT = path.join(os.homedir(), 'partwise-data');
export function dataRootOf({ env = ENV, scratch = IS_SCRATCH, cfg = USER_CONFIG } = {}) {
  if (scratch) return path.join(path.resolve(env), 'data');
  const set = cfgText(cfg?.dataRoot);
  return set ? path.resolve(CODE_ROOT, set) : LIVE_DATA_ROOT;
}
export function worktreeRootOf({ env = ENV, scratch = IS_SCRATCH, cfg = USER_CONFIG } = {}) {
  const set = scratch ? '' : cfgText(cfg?.worktreeRoot);
  return set ? path.resolve(CODE_ROOT, set) : path.join(dataRootOf({ env, scratch, cfg }), 'worktrees');
}
export const DATA_ROOT = dataRootOf();
export const WORKTREE_ROOT = worktreeRootOf();
// The page's own files come from the code being run; data files live in the env.
export const CODE_DASH = path.join(CODE_ROOT, 'dashboard');
export const PATHS = {
  comms: path.join(ENV, 'comms'),
  presence: path.join(ENV, 'comms', 'presence'),   // stays for the headless run records (hq.mjs headlessFile, readHeadless, pruneHeadless: <presence>\headless)
  live: path.join(ENV, 'comms', 'LIVE.md'),
  flags: path.join(ENV, 'comms', 'flags.jsonl'),
  dash: path.join(ENV, 'dashboard'),
  runtime: path.join(ENV, 'runtime'),
  tasks: path.join(ENV, 'tasks'),
};

// ---------- runs and the one sign-in ----------
// Neutral labels only: a run Partwise starts (worker) and you (main).
export const ROLES = {
  worker: { name: 'Worker', short: 'Worker', slot: 1 },
  main: { name: 'You', short: 'You', slot: 3 },
};
// The one sign-in: Partwise runs under your own Claude Code sign-in, one per person, and every run takes a run slot
// (slot-1 to slot-K, slots.mjs), never a sign-in of its own. signInDir: the CLI's own config folder, CLAUDE_CONFIG_DIR
// when set, else <home>\.claude (a scratch state folder: always its own <state>\home\.claude).
export function signInDir(env = process.env) {
  const d = IS_SCRATCH ? '' : String(env?.CLAUDE_CONFIG_DIR || '').trim();
  return d ? path.resolve(d) : path.join(HOME, '.claude');
}
// true when p is the sign-in folder or inside it (no case, either slash): a project, a worktree or a run never works there
export function inSignInDir(p, dir = signInDir()) {
  if (typeof p !== 'string' || !p.trim() || typeof dir !== 'string' || !dir.trim()) return false;
  const a = path.resolve(p).toLowerCase(), r = path.resolve(dir).toLowerCase().replace(/[\\/]+$/, '');
  return a === r || a.startsWith(r + '\\') || a.startsWith(r + '/');
}

// ---------- scratch guard ----------
// In a scratch HQ_ENV the HQ process refuses, instead of doing:
//   - a file write, rename or delete outside the scratch folder;
//   - a git command on a folder or path outside it (reads included: never the real repo), and a git
//     write whose repository data (git common dir) lives outside it (a worktree of the real repo);
//   - a child process started in a folder outside it (a worker would edit the real project);
//   - killing a process it did not start (taskkill, process.kill, Stop-Process).
// A refused command runs a stand-in that exits 87 with "Partwise scratch guard: ..." on stderr, so every
// caller sees an ordinary failed command; a refused file call throws EHQSCRATCH. Every refusal is
// appended to <HQ_ENV>\runtime\scratch-guard.log. Extra allowed folders: HQ_SCRATCH_ALLOW (a;b); the scratch data
// folder (<HQ_ENV>\data) is inside the scratch folder already. hq.mjs installs it for its CLI, hooks and server.
const require = createRequire(import.meta.url);
let GUARD = null;
function physical(p) {
  const abs = path.resolve(String(p));
  const rest = [];
  let cur = abs;
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return abs;
    rest.unshift(path.basename(cur));
    cur = up;
  }
}
const under = (p, root) => { const a = p.toLowerCase(), r = root.toLowerCase().replace(/[\\/]+$/, ''); return a === r || a.startsWith(r + '\\') || a.startsWith(r + '/'); };
export function scratchRoots() {
  if (!IS_SCRATCH) return [];
  const extra = String(process.env.HQ_SCRATCH_ALLOW || '').split(';').map((s) => s.trim()).filter(Boolean);
  return [ENV, ...extra].map(physical);
}
// true when p is inside the scratch folder (always true outside scratch mode)
export function insideScratch(p, roots = GUARD?.roots || scratchRoots()) {
  if (!IS_SCRATCH) return true;
  const ph = physical(p);
  return roots.some((r) => under(ph, r));
}
const guardError = (what) => Object.assign(new Error(`Partwise scratch guard: refused ${what} (outside HQ_ENV ${ENV})`), { code: 'EHQSCRATCH' });
export function assertInsideScratch(p, what = 'write') { if (!insideScratch(p)) { guardLog(`${what} ${p}`); throw guardError(`${what} ${p}`); } }
function guardLog(line) {
  if (!GUARD) return;
  try { GUARD.orig.mkdirSync(PATHS.runtime, { recursive: true }); GUARD.orig.appendFileSync(path.join(PATHS.runtime, 'scratch-guard.log'), `${new Date().toISOString()} ${line}\n`); } catch {}
}
export function scratchGuardInstalled() { return !!GUARD; }

const GIT_WRITES = new Set(['add', 'am', 'apply', 'branch', 'checkout', 'cherry-pick', 'clean', 'clone', 'commit', 'fetch', 'gc', 'init', 'merge', 'mv', 'prune', 'pull', 'push', 'rebase', 'reset', 'restore', 'revert', 'rm', 'stash', 'switch', 'tag', 'update-ref', 'worktree']);
// forms of those that only read: "git branch", "git branch --list ...", "git worktree list", "git stash list"
const GIT_READS = {
  branch: (r) => r.includes('--list') || r.includes('-l') || r.every((a) => a.startsWith('-') && !/^(-[dDmMcCf]|--(delete|move|copy|force|set-upstream|unset-upstream|edit-description))/.test(a)),
  worktree: (r) => r[0] === 'list',
  stash: (r) => r[0] === 'list',
};
function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree') { i++; continue; }
    if (a.startsWith('-')) continue;
    return { sub: a, rest: args.slice(i + 1).map(String) };
  }
  return { sub: '', rest: [] };
}
function gitIsWrite(args) {
  const { sub, rest } = gitSubcommand(args);
  return GIT_WRITES.has(sub) && !GIT_READS[sub]?.(rest);
}
const absArg = (a) => /^[a-z]:[\\/]/i.test(String(a)) || /^\\\\/.test(String(a));
// why a command must not run here, or ''
function commandVerdict(file, args, opts) {
  const base = path.basename(String(file)).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const cwd = opts?.cwd ? String(opts.cwd) : null;
  if (base === 'git') {
    const ci = args.findIndex((a) => a === '-C');
    const dir = ci >= 0 ? String(args[ci + 1]) : (cwd || process.cwd());
    if (!insideScratch(dir)) return `git in ${dir}`;
    const outside = args.filter((a, i) => absArg(a) && args[i - 1] !== '-c' && !insideScratch(a));
    if (outside.length) return `git with path ${outside[0]}`;
    if (gitIsWrite(args)) {
      let common = '';
      try { common = String(GUARD.orig.execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })).trim(); } catch {}
      if (common && !insideScratch(common)) return `git ${gitSubcommand(args).sub} on a repository stored at ${common}`;
    }
    return '';
  }
  if (base === 'taskkill') {
    const pi = args.findIndex((a) => /^\/pid$/i.test(String(a)));
    const pid = pi >= 0 ? Number(args[pi + 1]) : NaN;
    return ownedPid(pid) ? '' : `taskkill of pid ${args[pi + 1]} (not started by this Partwise process)`;
  }
  if ((base === 'powershell' || base === 'pwsh') && args.some((a) => /\bStop-Process\b/i.test(String(a)))) return 'Stop-Process';
  if (cwd && !insideScratch(cwd)) return `${base} in ${cwd}`;
  return '';
}
function ownedPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (GUARD.owned.has(pid)) return true;
  try { return GUARD.orig.readFileSync(path.join(PATHS.runtime, 'scratch-pids.txt'), 'utf8').split(/\s+/).includes(String(pid)); } catch { return false; }
}
function rememberPid(child) {
  const pid = child?.pid;
  if (!Number.isInteger(pid)) return;
  GUARD.owned.add(pid);
  try { GUARD.orig.mkdirSync(PATHS.runtime, { recursive: true }); GUARD.orig.appendFileSync(path.join(PATHS.runtime, 'scratch-pids.txt'), `${pid}\n`); } catch {}
}
const stand = (why) => [process.execPath, ['-e', `process.stderr.write(${JSON.stringify(`Partwise scratch guard: refused ${why}\n`)});process.exit(87)`]];

export function installScratchGuard() {
  if (!IS_SCRATCH || GUARD) return !!GUARD;
  const real = path.resolve(REAL_ENV).toLowerCase();
  const env = path.resolve(ENV).toLowerCase();
  if (real.startsWith(env + '\\') || env.startsWith(real + '\\')) throw new Error(`HQ_ENV ${ENV} overlaps the live install at ${REAL_ENV}; refusing to run`);
  const fsm = require('node:fs');
  const cp = require('node:child_process');
  GUARD = { roots: scratchRoots(), owned: new Set([process.pid]), orig: { ...fsm, ...cp, kill: process.kill.bind(process) } };

  // files: [argument positions that are written]
  const WRITES = { writeFile: [0], appendFile: [0], mkdir: [0], rename: [0, 1], unlink: [0], rm: [0], rmdir: [0], copyFile: [1], cp: [1], symlink: [1], link: [1], truncate: [0], mkdtemp: [0], utimes: [0], chmod: [0], lchmod: [0], lutimes: [0] };
  const writeFlags = (f) => (typeof f === 'number' ? (f & 3) !== 0 || (f & 0x40) !== 0 : /[wa+]/.test(String(f || 'r')));
  const pathOf = (v) => (typeof v === 'number' ? null : v instanceof URL ? fileURLToPath(v) : Buffer.isBuffer(v) ? v.toString() : typeof v === 'string' ? v : null);
  const refused = (name, a, idx) => { for (const i of idx) { const p = pathOf(a[i]); if (p !== null && !insideScratch(p)) { guardLog(`fs.${name} ${p}`); return guardError(`${name} ${p}`); } } return null; };
  for (const [name, idx] of Object.entries(WRITES)) {
    if (typeof fsm[name + 'Sync'] === 'function') {
      const o = fsm[name + 'Sync'];
      fsm[name + 'Sync'] = function (...a) { const e = refused(name + 'Sync', a, idx); if (e) throw e; return o.apply(this, a); };
    }
    if (typeof fsm[name] === 'function') {
      const o = fsm[name];
      fsm[name] = function (...a) { const e = refused(name, a, idx); if (!e) return o.apply(this, a); const cb = a.findLast((x) => typeof x === 'function'); if (cb) return void process.nextTick(cb, e); throw e; };
    }
    if (typeof fsm.promises[name] === 'function') {
      const o = fsm.promises[name];
      fsm.promises[name] = function (...a) { const e = refused(name, a, idx); return e ? Promise.reject(e) : o.apply(this, a); };
    }
  }
  const oOpenSync = fsm.openSync, oOpen = fsm.open, oPOpen = fsm.promises.open, oStream = fsm.createWriteStream;
  fsm.openSync = function (p, flags, ...r) { if (writeFlags(flags)) { const e = refused('openSync', [p], [0]); if (e) throw e; } return oOpenSync.call(this, p, flags, ...r); };
  fsm.open = function (p, flags, ...r) { if (typeof flags !== 'function' && writeFlags(flags)) { const e = refused('open', [p], [0]); if (e) { const cb = r.findLast((x) => typeof x === 'function'); if (cb) return void process.nextTick(cb, e); throw e; } } return oOpen.call(this, p, flags, ...r); };
  fsm.promises.open = function (p, flags, ...r) { if (writeFlags(flags)) { const e = refused('open', [p], [0]); if (e) return Promise.reject(e); } return oPOpen.call(this, p, flags, ...r); };
  fsm.createWriteStream = function (p, ...r) { const e = refused('createWriteStream', [p], [0]); if (e) throw e; return oStream.call(this, p, ...r); };

  // processes
  const norm = (a) => { const args = Array.isArray(a[1]) ? a[1].map(String) : []; const opts = Array.isArray(a[1]) ? a[2] : (a[1] && typeof a[1] === 'object' ? a[1] : null); return { file: a[0], args, opts }; };
  const swap = (a, why) => {
    const { opts } = norm(a);
    const [f, args] = stand(why);
    const o = opts && typeof opts === 'object' ? { ...opts, shell: false, cwd: ENV } : { cwd: ENV };
    const cb = a.findLast((x) => typeof x === 'function');
    return cb ? [f, args, o, cb] : [f, args, o];
  };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const o = cp[name];
    cp[name] = function (...a) {
      const { file, args, opts } = norm(a);
      const why = commandVerdict(file, args, opts);
      if (why) guardLog(`${name} ${why}`);
      const child = o.apply(this, why ? swap(a, why) : a);
      if (!why && (name === 'spawn' || name === 'execFile')) rememberPid(child);
      return child;
    };
  }
  for (const name of ['exec', 'execSync']) {
    const o = cp[name];
    cp[name] = function (cmd, ...r) {
      const m = String(cmd).match(/^\s*"?([^"\s]+)"?\s*(.*)$/s);
      const why = m ? commandVerdict(m[1], m[2].split(/\s+/).filter(Boolean), r.find((x) => x && typeof x === 'object')) : '';
      if (why) { guardLog(`${name} ${why}`); cmd = `"${process.execPath}" -e "process.exit(87)"`; }
      return o.call(this, cmd, ...r);
    };
  }
  process.kill = function (pid, sig) {
    if (sig !== 0 && !ownedPid(Number(pid))) { guardLog(`kill ${pid}`); throw guardError(`kill of pid ${pid}`); }
    return GUARD.orig.kill(pid, sig);
  };
  syncBuiltinESMExports();
  return true;
}

// ---------- seat settings and HQ policy ----------
const runtime = () => PATHS.runtime;
const policyFile = () => path.join(runtime(), 'hq-config.json');
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_RE = /^[a-z0-9][a-z0-9.\-\[\]]{1,63}$/i;

function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
// Atomic: a temp file in the same folder, then a rename. Windows refuses the rename for a moment while a reader has
// the target open (every dispatch tick reads hq-config.json): retry briefly, then give up and leave the old file whole.
function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
const fail = (status, error) => Object.assign(new Error(error), { status });


export function readPolicy() { return readJson(policyFile(), { seats: {} }); }

// ---------- project switch: projects.<id>.enabled ----------
// The one reader of a project's switch. The first boolean found decides: the dotted
// top-level key "projects.<id>.enabled", then projects.<id>.enabled, then the registry entry's enabled
// (context/projects.json, matched without case). Nothing found is enabled, so nothing changes until the user unticks a
// project. pol: the parsed hq-config.json (default: read now); env: another HQ folder whose runtime/hq-config.json
// to read instead of this process's; registry: the project list (default: not consulted).
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function projectEnabled(id, { pol = null, registry = null, env = null } = {}) {
  let p = pol;
  if (!isPlain(p)) { try { p = env ? readJson(path.join(path.resolve(env), 'runtime', 'hq-config.json'), null) : readPolicy(); } catch { p = null; } }
  if (!isPlain(p)) p = {};
  const k = String(id || '');
  const dotted = p[`projects.${k}.enabled`];
  if (typeof dotted === 'boolean') return dotted;
  const nested = isPlain(p.projects) && isPlain(p.projects[k]) ? p.projects[k].enabled : undefined;
  if (typeof nested === 'boolean') return nested;
  const entry = Array.isArray(registry) ? registry.find((r) => String(r?.id || '').toLowerCase() === k.toLowerCase()) : null;
  return entry?.enabled !== false;
}
// The user's checkbox: projects.<id>.enabled in runtime/hq-config.json, written atomically (writeJson), plus exactly one
// project-switch event naming the actor and the new value. A dotted key for the project is folded into the nested
// one so the value written is the value read. Nothing running is touched: the switch only stops new work.
// -> { id, enabled, previous, by }. Throws { status: 400 } on a bad id, a non-boolean enabled or a missing by.
export function setProjectEnabled(id, enabled, { by } = {}) {
  const k = typeof id === 'string' ? id.trim() : '';
  if (!k || k.length > 120 || /[\\/]/.test(k)) throw fail(400, 'a project id is required');
  if (typeof enabled !== 'boolean') throw fail(400, 'enabled must be true or false');
  const who = typeof by === 'string' ? by.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  if (!who) throw fail(400, 'by is required (who switched the project)');
  let pol = readPolicy();
  if (!isPlain(pol)) pol = {};
  const previous = projectEnabled(k, { pol });
  delete pol[`projects.${k}.enabled`];
  if (!isPlain(pol.projects)) pol.projects = {};
  pol.projects[k] = { ...(isPlain(pol.projects[k]) ? pol.projects[k] : {}), enabled };
  writeJson(policyFile(), pol);
  appendEvent({ type: 'project-switch', level: 'info', text: `Project ${k} switched ${enabled ? 'on' : 'off'} by ${who}`, project: k, enabled, by: who });
  return { id: k, enabled, previous, by: who };
}
// (the per-worker model switch): the one writer of
// seats.<seat>.model in runtime/hq-config.json, atomic (writeJson). It sets that key alone: the seat's other keys, the
// other seats, defaults, apiCaps, budgets and limits are written back as read. A file that is there but does not parse
// (read while another writer renames it in) is read again for a moment, then refused (status 503), never replaced by a
// file that holds only this key. The caller checks the seat and the model and writes the event.
// -> the seat's own model before the write (null when it had none).
export function writeSeatModel(seat, model) {
  const k = typeof seat === 'string' ? seat.trim() : '';
  if (!k || !MODEL_RE.test(String(model || ''))) throw fail(400, 'a seat and a model id are required');
  const pol = policyForWrite();
  if (!isPlain(pol.seats)) pol.seats = {};
  const cur = isPlain(pol.seats[k]) ? pol.seats[k] : {};
  const previous = typeof cur.model === 'string' && cur.model ? cur.model : null;
  pol.seats[k] = { ...cur, model };
  writeJson(policyFile(), pol);
  return previous;
}
// The policy file as a writer reads it: a file that is there but does not parse (read while another writer renames it
// in) is read again for a moment, then refused (status 503), never replaced; no file yet is {}.
function policyForWrite() {
  let pol = null;
  for (let n = 0; n < 40 && pol === null; n++) {
    let text;
    try { text = fs.readFileSync(policyFile(), 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') { pol = {}; break; } }
    if (text !== undefined) { try { const j = JSON.parse(text); pol = isPlain(j) ? j : null; } catch {} }
    if (pol === null) sleepSync(5);
  }
  if (pol === null) throw fail(503, 'runtime/hq-config.json could not be read; nothing was written');
  return pol;
}
// runtime/hq-config.json, for a reader that keeps its own last good copy (weekly-reserve.mjs)
export const policyPath = () => policyFile();
// The one writer of a few keys of one sign-in's entry, seats.<id>.<key> (weekly-reserve.mjs: reserve and lastResort),
// atomic (writeJson). Every other key of the entry and every other entry are written back as read; a key given as
// undefined is left as it is. Nothing is written when no value changes. The caller checks the values and writes the
// events. -> { previous: { key: the value before, undefined when absent }, changed: [the keys whose value changed] }.
// Throws { status: 400 } on a bad id or keys, { status: 503 } when the file cannot be read.
const ENTRY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function writeSeatKeys(id, keys) {
  const k = typeof id === 'string' ? id.trim() : '';
  if (!ENTRY_RE.test(k) || !isPlain(keys)) throw fail(400, 'an id and the keys to write are required');
  const pol = policyForWrite();
  if (!isPlain(pol.seats)) pol.seats = {};
  const cur = isPlain(pol.seats[k]) ? pol.seats[k] : {};
  const previous = {}, changed = [];
  for (const [key, v] of Object.entries(keys)) {
    if (v === undefined) continue;
    previous[key] = cur[key];
    if (JSON.stringify(cur[key]) !== JSON.stringify(v)) changed.push(key);
  }
  if (changed.length) {
    pol.seats[k] = { ...cur, ...Object.fromEntries(changed.map((key) => [key, keys[key]])) };
    writeJson(policyFile(), pol);
  }
  return { previous, changed };
}

// Limit holds an older state folder may still list in runtime/resting.json, as a flat view {id: {until, reason}}.
// Nothing in this build writes that file (the limit hold lives in slots.mjs), so a fresh state folder gives {}. An
// entry is either {until, reason, since} or {all: {until, reason, since} | null, models: {...}}; only all counts here.
export function readResting() {
  const now = Date.now();
  const out = {};
  for (const [seat, v] of Object.entries(readJson(path.join(runtime(), 'resting.json'), {}) || {})) {
    const r = v && typeof v === 'object' && ('all' in v || 'models' in v) ? v.all : v;
    if (r && Date.parse(r.until) > now) out[seat] = { until: r.until, reason: r.reason || null };
  }
  return out;
}

// ---------- explicit model and effort per run ----------
// HQ passes --model and --effort on every seat run, so a seat's settings.json model (interactive use)
// never decides what a headless run uses. runtime/hq-config.json: seats.<seat>.model, defaults.model,
// defaults.effort.
const BUILTIN_MODEL = 'claude-opus-5-5';
const BUILTIN_EFFORT = 'xhigh';
const WARMUP_MODEL = 'claude-haiku-5-5';
const EFFORT_FLOOR = ['xhigh', 'max'];
const modelOk = (m) => typeof m === 'string' && MODEL_RE.test(m);
// { model, source: seat|defaults|builtin } (the model switch's view reads the source here)
export function configuredFrom(seat, pol = readPolicy() || {}) {
  if (modelOk(pol.seats?.[seat]?.model)) return { model: pol.seats[seat].model, source: 'seat' };
  if (modelOk(pol.defaults?.model)) return { model: pol.defaults.model, source: 'defaults' };
  return { model: BUILTIN_MODEL, source: 'builtin' };
}
// The seat's default model for HQ runs: seats.<seat>.model, then defaults.model, then claude-opus-5-5.
export function configuredModel(seat) { return configuredFrom(seat).model; }
// the model a seat's interactive sessions (its settings.json) are meant to use when that is not its HQ model:
// seats.<seat>.interactiveModel, else null (no module of this build calls it).
export function interactiveModel(seat, pol = readPolicy() || {}) { const m = pol.seats?.[seat]?.interactiveModel; return modelOk(m) ? m : null; }

// One line in runtime/events.jsonl (shared event log format). Extra keys (project, enabled, by) go after text,
// as the format allows. Written through runtime-bounds.mjs appendEvent, so it rotates at 5 MB and gets a unique time (its
// fs calls are the ones the scratch guard watches).
export function appendEvent({ type, level = 'info', seat = null, task = null, part = null, text = '', ...extra }, now = Date.now()) {
  try {
    appendEventLine(path.join(runtime(), 'events.jsonl'), { type, level, seat, task, part, text: String(text).replace(/\s+/g, ' ').trim(), ...extra }, { now: new Date(now).getTime() });
  } catch {}
}

// The model and effort one run of a seat gets. model: task.model, else HQ_WORKER_MODEL (tests), else
// configuredModel(seat); a part's modelHint goes on top in dispatch.mjs (budget.mjs modelHintFor, only with
// task.allowModelHints). effort: task.effort
// or HQ_WORKER_EFFORT (explicit, any level), else defaults.effort, else xhigh; a configured effort
// below xhigh is refused (xhigh used, one effort-refused event per seat, task, part and value).
const refusedSeen = new Set();
export function runModel(seat, { task, part, role = 'work' } = {}) {
  if (role === 'warmup') return { model: WARMUP_MODEL, effort: null, source: 'warmup' };
  task = task || {}; part = part || {};
  const pol = readPolicy() || {};
  let model, source;
  if (modelOk(task.model)) [model, source] = [task.model, 'task'];
  else if (modelOk(process.env.HQ_WORKER_MODEL)) [model, source] = [process.env.HQ_WORKER_MODEL, 'env'];
  else ({ model, source } = configuredFrom(seat, pol));
  // a configured model whose usage reading is at its cap runs the fallback model instead (sched/models.mjs
  // effectiveModel); the effort level by sched/models.mjs effortFor, where
  // ultracode runs as --effort max with ultracode: true; models.on false: no switch and no effort level (sched/models.mjs).
  if (source !== 'task' && source !== 'env') { const eff = effectiveModel(seat, { pol, estMinutes: role === 'work' ? part.estMinutes : undefined }); if (eff.model !== model) [model, source] = [eff.model, 'switched']; }   // a work part's estimate for the start rule
  const level = pol.models?.on === false ? null : effortFor({ task, part, pol });
  const sb9 = level === 'ultracode' ? { ultracode: true } : {};
  const explicit = [task.effort, process.env.HQ_WORKER_EFFORT].find((e) => EFFORTS.includes(e));
  if (explicit) return { model, effort: explicit, source };
  const conf = pol.defaults?.effort;
  if (conf === undefined || conf === null || EFFORT_FLOOR.includes(conf)) return { model, effort: (level && (level === 'xhigh' ? 'xhigh' : 'max')) || conf || BUILTIN_EFFORT, source, ...sb9 };
  const key = [seat, task.id, part.n, role, conf].join('|');
  if (!refusedSeen.has(key)) {
    refusedSeen.add(key);
    appendEvent({ type: 'effort-refused', level: 'warn', seat, task: task.id || null, part: part.n ?? null, text: `configured effort ${String(conf).slice(0, 40)} refused (below xhigh); ${seat} runs at xhigh` });
  }
  return { model, effort: (level && (level === 'xhigh' ? 'xhigh' : 'max')) || BUILTIN_EFFORT, source, ...sb9 };
}
