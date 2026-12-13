#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the dashboard build (dashboard/app) is not in git; the server builds it from dashboard/app-src before it serves.
//   ensureAppBuild({ root, live, buildMissing, force, log, run }) -> { ok, built, source, reason, dir, install }
//   never throws
//     fresh:     a stamp beside the build (dashboard/app/.build-stamp.json) holds a hash of the app-src sources,
//                package-lock.json and dashboard/lib (the app bundles it through the @lib alias); same hash and no
//                force = { ok: true, built: false, reason: 'fresh' }
//     live:      (live true or HQ_APP_BUILD=1) npm ci when the install is not whole or not current (installWhy: no
//                node_modules; no node_modules/.package-lock.json, the marker npm writes at every install; that marker
//                older than package-lock.json; a dependency of package.json with no package.json of its own), then
//                npm run build into a temp folder, swapped into dashboard/app only when the build succeeds.
//                A build that fails the way a broken install does (a
//                module or package not found, a file of node_modules missing, the vite command not recognized:
//                BROKEN_INSTALL_RE) gets one npm ci and one more build; a source error never does. install in the
//                result is '' or why npm ci ran. A node_modules emptied from outside HQ (the npm marker gone) counts
//                as stale even when the folder's own time is newer than the lock, so it reinstalls instead of failing
//                at the build's first import.
//                A failed build leaves the last good build in place and appends an 'app-build-failed' warn event.
//     not live:  (any other port; scratch and test servers) keeps dashboard/app, or copies the live
//                checkout's (the main worktree, from git rev-parse --git-common-dir) when it is missing. With neither:
//                buildMissing true installs and builds as live does (the server passes it for every port of a real
//                state folder, tools/hq.mjs serve, so a fresh clone started on any port gets its first build);
//                without it (scratch and test servers) nothing is installed or built, and runtime/app-last-good comes
//                back when there is one. A build already there is kept on any port that is not live, even when its
//                sources changed.
//     HQ_APP_BUILD=0 skips everything (reason 'disabled').
//   source: 'built' (a new build swapped in), 'kept' (the build on disk stays), 'copied', 'last-good' (restored from
//   runtime/app-last-good) or 'none' (no build at all).
//   run(cmd, args, { cwd, timeoutMs, env }) -> Promise<{ code, stdout, stderr }>: an injectable command runner for
//   tests; the default spawns async with shell: true on Windows (npm is npm.cmd there).
//   The env of npm ci and npm run build is buildEnv(): this process's env plus BUILD_ENV, so a build writes nothing
//   outside the clone but npm's own cache. NODE_DISABLE_COMPILE_CACHE=1: npm and vite turn Node's compile cache on,
//   and its default folder is node-compile-cache in the OS temp folder. npm_config_logs_max=0: npm's logs-max setting
//   in its env form (the arguments stay as tests/hygiene/no-remote.mjs lists them); 0 writes no debug log file for
//   the run. Both proved with real npm runs (tests/server/app-build.mjs).
// A checkout can lose dashboard/app (git removes it when it merges a commit that untracks it), so "the last good build
// stays in place" is not enough. saveLastGood copies dashboard/app to <HQ_ENV>/runtime/app-last-good (no module of
// this build calls it); a failed build that leaves no dashboard/app restores that copy when there is one (lastGood
// true, the default; false skips the restore), so /app/ does not disappear while a copy is there.
//   HQ_APP_BUILD_FAIL   tests only, honored only in a scratch HQ_ENV: '1' or 'all' fails every build here before npm
//                       runs, 'live' only a build of the HQ_ENV folder itself (the live checkout of a test repo).
//
//   node tools/lib/app-build.mjs [--force]      build now as the live server would and print the result
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CODE_ROOT, REAL_ENV, ENV, IS_SCRATCH } from './config.mjs';
import { emitEvent } from './events.mjs';
import { spawned, childRecord, stop as safeStop } from './safe-kill.mjs';   // a build's tree, stopped on a timeout

export const STAMP = '.build-stamp.json';
export const LAST_GOOD = 'app-last-good';   // <HQ_ENV>/runtime/app-last-good
const CI_MS = 10 * 60 * 1000;
const BUILD_MS = 5 * 60 * 1000;
const WIN = process.platform === 'win32';

const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const tail = (s, n = 300) => { const t = oneLine(s); return t.length > n ? `...${t.slice(-n)}` : t; };
const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a);

// What npm ci and npm run build get on top of this process's env (see the header): Node's compile cache off, and no
// npm debug log file. buildEnv(base) -> base without any key that names one of these (any case: Windows reads env
// names without case), then these.
export const BUILD_ENV = Object.freeze({ NODE_DISABLE_COMPILE_CACHE: '1', npm_config_logs_max: '0' });
export function buildEnv(base = process.env) {
  const ours = new Set(Object.keys(BUILD_ENV).map((k) => k.toUpperCase()));
  const out = {};
  for (const [k, v] of Object.entries(base || {})) if (!ours.has(k.toUpperCase())) out[k] = v;
  return { ...out, ...BUILD_ENV };
}

// Default runner: async, never throws, kills the whole tree on timeout (on Windows: the shell recorded at
// spawn and its tree stopped through tools/lib/safe-kill.mjs, each pid only while it still is that process). env: the
// child's whole env (default: this process's).
export function defaultRun(cmd, args = [], { cwd, timeoutMs = BUILD_MS, env } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, child;
    const finish = (code, extra = '') => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: err + extra }); } };
    try {
      const t0 = Date.now();
      child = WIN ? spawn([cmd, ...args].map(quote).join(' '), { cwd, env, shell: true, windowsHide: true })
        : spawn(cmd, args, { cwd, env, windowsHide: true });
      spawned(child, { before: t0 });
    } catch (e) { return resolve({ code: -1, stdout: '', stderr: e.message }); }
    const timer = setTimeout(() => {
      try { if (WIN) { if (child.exitCode === null) safeStop(childRecord(child), { tree: true }).catch(() => {}); } else child.kill('SIGKILL'); } catch {}
      finish(-1, `\ntimed out after ${Math.round(timeoutMs / 1000)} s`);
    }, timeoutMs);
    child.stdout?.on('data', (d) => { out += d; });
    child.stderr?.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(-1, `\n${e.message}`));
    child.on('close', (code) => finish(code ?? -1));
  });
}

// Every file under dir, sorted, as [relative path, absolute path]; skips node_modules and links.
function walk(dir, base = dir, acc = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of ents) {
    if (e.isSymbolicLink() || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, acc);
    else if (e.isFile()) acc.push([path.relative(base, p).split(path.sep).join('/'), p]);
  }
  return acc;
}

// The hash a build is made from: every app-src file (package-lock.json included) and dashboard/lib.
export function sourceHash(root = CODE_ROOT) {
  const h = crypto.createHash('sha256');
  let files = 0;
  for (const sub of ['app-src', 'lib']) {
    const dir = path.join(root, 'dashboard', sub);
    for (const [rel, abs] of walk(dir).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      h.update(`${sub}/${rel}\0`);
      try { h.update(fs.readFileSync(abs)); } catch {}
      h.update('\0');
      files++;
    }
  }
  return { hash: h.digest('hex'), files };
}

const readStamp = (dir) => readJson(path.join(dir, STAMP));
const hasBuild = (dir) => exists(path.join(dir, 'index.html'));

// why node_modules of src needs npm ci, '' when it looks whole and current: no folder; no node_modules/
// .package-lock.json (npm writes one at every install, so without it the folder was emptied in part or never installed
// by npm; the folder's own time says nothing, a partial sweep leaves it newer than the lock); that marker older than
// package-lock.json; a dependency or devDependency of package.json with no package.json of its own. Looked at through
// a link when node_modules is one (statSync follows it): the target's install is what the build runs.
export function installWhy(src) {
  const nm = path.join(src, 'node_modules');
  if (!exists(nm)) return 'no node_modules';
  const marker = path.join(nm, '.package-lock.json');
  if (!exists(marker)) return 'node_modules has no .package-lock.json (npm writes one at every install): emptied in part or not installed by npm';
  if (mtime(marker) < mtime(path.join(src, 'package-lock.json'))) return 'node_modules is older than package-lock.json';
  const pkg = readJson(path.join(src, 'package.json')) || {};
  for (const name of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) if (!exists(path.join(nm, name, 'package.json'))) return `${name} is missing from node_modules`;
  return '';
}
// what a build prints when node_modules is not whole (a module or package not found, a file of the install
// missing, the vite command gone), never what a source error prints (a type error, a bad import in src: vite says
// "Failed to resolve import" for those). -> the first line that says so (up to 160 characters), or ''
const BROKEN_INSTALL_RE = /Cannot find (?:module|package) ['"][^'"\n]*['"]|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|does not point to an existing file|is not recognized as an internal or external command|Failed to resolve entry for package|Missing "[^"\n]*" specifier in "[^"\n]*" package|ENOENT: no such file or directory[^\n]{0,200}node_modules/i;
export function brokenInstall(r) { const line = `${r?.stderr || ''}\n${r?.stdout || ''}`.split('\n').find((l) => BROKEN_INSTALL_RE.test(l)); return line ? oneLine(line).slice(0, 160) : ''; }

// The live checkout: the main worktree of this repo (the folder that holds the common .git), else REAL_ENV.
async function liveCheckout(root, run) {
  try {
    const r = await run('git', ['rev-parse', '--git-common-dir'], { cwd: root, timeoutMs: 30000 });
    const common = oneLine(r.stdout);
    if (r.code === 0 && common) {
      const abs = path.resolve(root, common);
      if (path.basename(abs).toLowerCase() === '.git') return path.dirname(abs);
    }
  } catch {}
  return REAL_ENV;
}

// Moves the finished temp build into dir; the old build goes aside first and is removed after. A rename that
// Windows refuses for a moment (a reader holds a file) is retried for up to 2 s.
async function swapIn(tmp, dir) {
  const old = path.join(path.dirname(dir), `.app-old-${process.pid}-${Date.now()}`);
  const had = exists(dir);
  const retry = async (fn) => { for (let i = 0; ; i++) { try { return fn(); } catch (e) { if (i >= 9 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 200)); } } };
  if (had) await retry(() => fs.renameSync(dir, old));
  try { await retry(() => fs.renameSync(tmp, dir)); }
  catch (e) { if (had) { try { fs.renameSync(old, dir); } catch {} } throw e; }
  if (had) { try { fs.rmSync(old, { recursive: true, force: true }); } catch {} }
}

function warn(reason, log, restored = false) {
  emitEvent({ type: 'app-build-failed', level: 'warn', text: `dashboard build failed, serving the last good build${restored ? ' (restored from runtime/app-last-good)' : ''}: ${reason}` });
  log(`app build failed: ${reason}${restored ? '; restored runtime/app-last-good' : ''}`);
}

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const lastGoodDir = (env = ENV) => path.join(env, 'runtime', LAST_GOOD);
// dashboard/app of root -> <env>/runtime/app-last-good (replaced whole). -> { ok, saved, reason }, never throws.
export function saveLastGood({ root = CODE_ROOT, env = ENV } = {}) {
  const dir = path.join(root, 'dashboard', 'app'), dest = lastGoodDir(env);
  try {
    if (!hasBuild(dir)) return { ok: true, saved: false, reason: 'no dashboard/app to keep' };
    const next = `${dest}.next-${process.pid}`;
    fs.rmSync(next, { recursive: true, force: true });
    fs.cpSync(dir, next, { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(next, dest);
    return { ok: true, saved: true, reason: `dashboard/app kept in ${dest}` };
  } catch (e) { return { ok: false, saved: false, reason: `last good build not kept: ${oneLine(e?.message || e)}` }; }
}
// a dashboard/app with no index.html gets <env>/runtime/app-last-good back. -> true when it restored one.
export function restoreLastGood({ root = CODE_ROOT, env = ENV } = {}) {
  const dir = path.join(root, 'dashboard', 'app'), from = lastGoodDir(env);
  try {
    if (hasBuild(dir) || !hasBuild(from)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(from, dir, { recursive: true });
    return hasBuild(dir);
  } catch { return false; }
}
// HQ_APP_BUILD_FAIL (tests only, a scratch HQ_ENV only): the reason a build of root is made to fail, or ''
export function forcedFailure(root) {
  if (!IS_SCRATCH) return '';
  const v = String(process.env.HQ_APP_BUILD_FAIL || '');
  return v === '1' || v === 'all' || (v === 'live' && same(root, ENV)) ? `forced build failure (HQ_APP_BUILD_FAIL=${v}, scratch HQ_ENV only)` : '';
}

export async function ensureAppBuild({ root = CODE_ROOT, live = false, buildMissing = false, force = false, log = console.log, run, env = ENV, lastGood = true } = {}) {
  const dir = path.join(root, 'dashboard', 'app');
  const src = path.join(root, 'dashboard', 'app-src');
  const say = (m) => { try { log(m); } catch {} };
  const exec = run || defaultRun;
  // any failure that leaves no dashboard/app brings the last good build back (not with lastGood false)
  const restore = () => lastGood && restoreLastGood({ root, env });
  const sourceOf = (restored) => (restored ? 'last-good' : hasBuild(dir) ? 'kept' : 'none');
  let tmp = null;
  try {
    const mode = process.env.HQ_APP_BUILD;
    if (mode === '0') return { ok: true, built: false, source: hasBuild(dir) ? 'kept' : 'none', reason: 'disabled', dir };
    if (!(live || mode === '1')) {
      if (hasBuild(dir)) return { ok: true, built: false, source: 'kept', reason: 'kept', dir };
      const from = path.join(await liveCheckout(root, exec), 'dashboard', 'app');
      const none = path.resolve(from).toLowerCase() === path.resolve(dir).toLowerCase() || !hasBuild(from);
      if (none && !buildMissing) {
        const restored = restore();
        return { ok: restored, built: false, source: sourceOf(restored), reason: `no dashboard/app here and none to copy at ${from}${restored ? '; restored runtime/app-last-good' : ''}`, dir };
      }
      if (!none) {
        fs.cpSync(from, dir, { recursive: true });
        say(`app build: copied ${from}`);
        return { ok: true, built: false, source: 'copied', reason: 'copied from the live checkout', dir };
      }
      // a real state folder on any port, and no build here or to copy (a fresh clone): the first build, below
      say('app build: no dashboard/app here and none to copy, so this start builds it');
    }

    const fail = (reason) => { const restored = restore(); if (lastGood) warn(reason, say, restored); else say(`app build failed: ${reason}`); return { ok: false, built: false, source: sourceOf(restored), reason, dir }; };
    const { hash, files } = sourceHash(root);
    if (!files || !exists(path.join(src, 'package.json'))) { const restored = restore(); return { ok: false, built: false, source: sourceOf(restored), reason: 'no dashboard/app-src to build', dir }; }
    if (!force && hasBuild(dir) && readStamp(dir)?.hash === hash) return { ok: true, built: false, source: 'kept', reason: 'fresh', dir };
    const forced = forcedFailure(root);
    if (forced) return fail(forced);

    // the install's own state decides (installWhy), never the folder's time
    const nm = path.join(src, 'node_modules');
    let install = installWhy(src);   // '' when whole and current, else why npm ci runs (kept in the result)
    // a worktree's node_modules can be a junction to another checkout's: npm ci would empty the target
    const linked = (() => { try { return fs.lstatSync(nm).isSymbolicLink(); } catch { return false; } })();
    const npmEnv = buildEnv();   // Node's compile cache off, no npm debug log file (BUILD_ENV)
    const ci = async (why) => {
      if (linked) return `dashboard/app-src/node_modules is a link (${why}); not running npm ci through it`;
      say(`app build: npm ci in dashboard/app-src (${why})`);
      const r = await exec('npm', ['ci', '--no-audit', '--no-fund'], { cwd: src, timeoutMs: CI_MS, env: npmEnv });
      return r?.code === 0 ? '' : `npm ci exited ${r?.code} (${why}): ${tail(r?.stderr || r?.stdout)}`;
    };
    if (install) { const bad = await ci(install); if (bad) return fail(bad); }

    const prior = hasBuild(dir);
    const name = `.app-next-${process.pid}-${Date.now()}`;
    tmp = path.join(root, 'dashboard', name);
    // relative to app-src, so the shell never sees the spaces in the HQ folder's path
    const build = () => { say('app build: npm run build'); return exec('npm', ['run', 'build', '--', '--outDir', `../${name}`, '--emptyOutDir'], { cwd: src, timeoutMs: BUILD_MS, env: npmEnv }); };
    let r = await build();
    // a build that fails the way a broken install does (a file deeper in node_modules gone) gets one npm ci and
    // one more build; never after an install this call made (that second failure is the result); a source error never
    const broken = r?.code !== 0 && !install ? brokenInstall(r) : '';
    if (broken) {
      install = `the build failed as a broken install does (${broken})`;
      const bad = await ci(install);
      if (bad) return fail(bad);
      r = await build();
    }
    if (r?.code !== 0) return fail(`npm run build exited ${r?.code}${install ? ` (after npm ci: ${install})` : ''}: ${tail(r?.stderr || r?.stdout)}`);
    if (!hasBuild(tmp)) return fail('npm run build wrote no index.html');
    fs.writeFileSync(path.join(tmp, STAMP), JSON.stringify({ hash, files, builtAt: new Date().toISOString() }, null, 2));
    await swapIn(tmp, dir);
    tmp = null;
    say(`app build: built dashboard/app (${files} source files)${install ? `; npm ci first: ${install}` : ''}`);
    return { ok: true, built: true, source: 'built', reason: force ? 'forced' : prior ? 'changed' : 'missing', dir, install };
  } catch (e) {
    const reason = `app build error: ${oneLine(e?.message || e)}`;
    const restored = restore();
    try { if (lastGood) warn(reason, say, restored); } catch {}
    return { ok: false, built: false, source: sourceOf(restored), reason, dir };
  } finally {
    if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await ensureAppBuild({ live: true, force: process.argv.includes('--force') });
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}
