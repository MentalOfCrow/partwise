// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A small worktree pool per repo. A part takes a
// finished part's worktree, reset to the default branch, instead of HQ adding a worktree for every part and removing it
// after; git worktree add runs only when the pool has no free worktree. The free (idle) worktrees of a repo sit in
// <worktree root>\pool\<repo key>\<k> (the root is worktreeRootFor's below), detached and clean.
// A taken one is moved (git worktree move) to the part's own path (<root>\<seat>\<repo>-<task>-p<n>, quick\<task id>), so
// every rule that reads part paths reads it as a part's own worktree, and it is moved back when given. A worktree is a pool member while
// its own git dir (<repo>\.git\worktrees\<name>) holds MARKER; a fresh add becomes one while the repo has fewer members
// than the cap.
//   poolConfig(env, { repo, workers })   runtime\hq-config.json worktreePool: { on (default true), cap (default
//                              DEFAULT_CAP, 4 per repo; 0 to 16) }, read on every call where HQ reads its other flags; never
//                              written here. For the HQ repo the cap is the worker cap in force (workers, which
//                              dispatch.mjs passes from resources.mjs limits.maxWorkers, else workerCap(env)), at most
//                              MAX_CAP; on false or cap 0 still turns the pool off for every repo
//   repoKey(repo), poolDir(wtRoot, repo), isPoolPath(p, roots)   <root>\pool\<repo folder name>-<6 hex of its path>
//   commonDirOf(repo), adminOf(wt)   the repo's .git folder; a linked worktree's { repo, admin } read from its .git file
//   members(repo)              [{ wt, admin }] from git's own records (.git\worktrees\*\gitdir) with MARKER, no git child
//   idleSlots(repo, wtRoot)    the members on disk under poolDir, in slot order; never a locked one
//   poolMembers(repo, wtRoot)  the members a cap counts (start-retry.mjs joinPool): under wtRoot, never a locked one
//   markMember(wt), isMember(wt)   MARKER in the worktree's git dir (it moves with the worktree)
//   takeIdle({ root, wt, branch, base, wtRoot, git, limitMs })   async (start-retry.mjs addFlow, its git: gitAsync off the
//                              event loop): the first idle slot that moves to wt (the empty folder planWorktree made goes
//                              first, a plain rmdir), then RESET: every junction and symlink unlinked (node_modules first,
//                              the targets untouched), git reset --hard, git clean -fdx, the branch (checkout -B <branch>
//                              <base>; a branch with commits past its base is checked out as it is, never reset), and the
//                              check that nothing is left (status --porcelain --ignored empty, index clean). -> { slot } or
//                              null when the repo has no idle slot; a failure throws (the caller cleans wt and adds)
//   give(wt, { roots, env, log, config })   sync (worktree-clean.mjs --apply): a member goes back to the pool of the worktree root it sits under when the
//                              pool has room and nothing needs it: links unlinked first, reset --hard, clean -fdx,
//                              detached, then moved to the first free slot. A locked member is never pooled or removed
//                              here. -> { pooled, slot, why, keep }: keep true means it is still needed (or would lose
//                              commits) and nothing may remove it either; pooled false without keep: the caller removes it
//   neededBy(wt, branch, { env })   why a worktree may not be given or handed out: a part that has not ended names it or
//                              its branch, or a later link of its part's chain has not ended, or a part
//                              split off its part at the 60-minute check has not ended, started or not; null when nothing
//                              needs it. A branch waiting to land needs the branch only, which give never changes (queuedItem)
//   worktreeRootFor(repo, { scratch, worktrees, env })   pure, the root dispatch.mjs cuts a repo's worktrees in, the same
//                              for every repo: WT_ROOT (config.mjs WORKTREE_ROOT: the config key worktreeRoot, else
//                              <data folder>\worktrees; the root worktree-clean.mjs reads).
//                              In a scratch HQ folder the root comes from HQ_WORKTREES (';'-separated, the roots
//                              worktree-clean.mjs reads): its second entry when it names two or more, else its first;
//                              with HQ_WORKTREES unset, that folder's own <HQ_ENV>\data\worktrees (config.mjs
//                              worktreeRootOf), never the real root
//   isHqRepo(repo)             the repo's main checkout is the HQ folder (named as REAL_ENV)
//   workerCap(env)             resources.mjs limits({ env }).maxWorkers (night and vacation modes, HQ_MAX_WORKERS) in a
//                              node child: resources.mjs loads a large graph with a top-level await, so neither a sync
//                              import nor its load cost in give's light CLI children; null when it cannot be read (the
//                              worktreePool cap then applies)
// Never removes a folder: only git moves worktrees here, and only junctions and symlinks are unlinked (worktree-clean's
// unlinkLink). Pool folders are never cleanup candidates (worktree-clean.mjs HAND_KEPT: its default mode never takes them).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ENV, REAL_ENV, IS_SCRATCH, PATHS, worktreeRootOf } from './config.mjs';
import { scanTree, nmFirst, unlinkLink, worktreeRoots, WT_ROOT } from '../worktree-clean.mjs';

export const POOL_DIR = 'pool';
export const MARKER = 'hq-pool';
export const DEFAULT_CAP = 4;
export const MAX_CAP = 16;
const FINAL = new Set(['done', 'failed', 'cancelled']);
const QUEUE_DONE = new Set(['landed', 'failed', 'dropped', 'cancelled']);
const TASK_RE = /^\d{8}-\d{4}-[0-9a-z]{4}$/i;
const low = (p) => path.resolve(String(p)).toLowerCase().replace(/[\\/]+$/, '');
const inside = (p, root) => { const a = low(p), r = low(root); return a === r || a.startsWith(`${r}${path.sep}`); };
const strictly = (p, root) => low(p).startsWith(`${low(root)}${path.sep}`);
const lstatOf = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const readdir = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
function git(cwd, args, timeout = 120000) {
  const r = spawnSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: oneLine(r.stderr || r.error?.message || '').slice(0, 300) };
}

// ---------- config ----------
export function poolConfig(env = ENV, { repo = null, workers = null } = {}) {
  const c = readJson(path.join(env, 'runtime', 'hq-config.json'))?.worktreePool;
  const o = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  const cap = Number.isInteger(o.cap) && o.cap >= 0 && o.cap <= MAX_CAP ? o.cap : DEFAULT_CAP;
  const on = o.on !== false && cap > 0;
  if (!on || !repo || !isHqRepo(repo)) return { on, cap };
  // the HQ repo's pool follows the worker cap in force (one HQ worktree per worker slot), at most MAX_CAP
  const n = Number.isInteger(workers) && workers >= 1 ? workers : workerCap(env);
  return n ? { on, cap: Math.min(n, MAX_CAP), workers: n } : { on, cap, workers: null };
}
// see the header. The child inherits this env (HQ_MAX_WORKERS) and runs in the HQ folder (a scratch guard allows it)
const CAP_JS = `const { limits } = await import(${JSON.stringify(new URL('./resources.mjs', import.meta.url).href)}); process.stdout.write(String(limits({ env: process.argv[1] }).maxWorkers));`;
export function workerCap(env = ENV) {
  const dir = path.resolve(env);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CAP_JS, dir], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const n = Number(String(r.stdout || '').trim());
  return r.status === 0 && Number.isInteger(n) && n >= 1 ? n : null;
}

// ---------- the root ----------
const HQ_NAME = path.basename(REAL_ENV).toLowerCase();
const nameOf = (repo) => path.basename(mainOf(repo)).toLowerCase();
export const isHqRepo = (repo) => nameOf(repo) === HQ_NAME;
export { WT_ROOT };
export function worktreeRootFor(repo, { scratch = IS_SCRATCH, worktrees = process.env.HQ_WORKTREES, env = ENV } = {}) {
  if (!scratch) return WT_ROOT;
  const w = String(worktrees || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  return path.resolve(w[1] || w[0] || worktreeRootOf({ env, scratch: true }));
}

// ---------- where things are ----------
export function commonDirOf(repo) {
  const dot = path.join(repo, '.git'), st = lstatOf(dot);
  if (st?.isDirectory()) return path.resolve(dot);
  if (!st?.isFile()) return null;
  const a = adminOf(repo);
  return a ? path.join(a.repo, '.git') : null;
}
// a linked worktree's main checkout and its own git dir, from its .git file (no git child): { repo, admin } or null
export function adminOf(wt) {
  const m = /^gitdir:\s*(.+)$/m.exec(readText(path.join(wt, '.git')) || '');
  if (!m) return null;
  const admin = path.resolve(wt, m[1].trim());
  const cd = readText(path.join(admin, 'commondir'));
  const common = cd ? path.resolve(admin, cd.trim()) : path.dirname(path.dirname(admin));
  return path.basename(common).toLowerCase() === '.git' ? { repo: path.dirname(common), admin } : null;
}
const mainOf = (repo) => { const c = commonDirOf(repo); return c ? path.dirname(c) : path.resolve(repo); };
export const repoKey = (repo) => { const m = mainOf(repo); return `${path.basename(m).replace(/[^A-Za-z0-9._-]+/g, '-')}-${crypto.createHash('sha1').update(low(m)).digest('hex').slice(0, 6)}`; };
export const poolDir = (wtRoot, repo) => path.join(path.resolve(wtRoot), POOL_DIR, repoKey(repo));
export const isPoolPath = (p, roots = worktreeRoots()) => roots.some((r) => inside(p, path.join(path.resolve(r), POOL_DIR)));
export const isMember = (wt) => { const a = adminOf(wt); return !!a && !!lstatOf(path.join(a.admin, MARKER))?.isFile(); };
export function markMember(wt) {
  const a = adminOf(wt);
  if (!a) return false;
  fs.writeFileSync(path.join(a.admin, MARKER), `${repoKey(a.repo)}\n`);
  return true;
}
// every member of repo: its admin folder holds MARKER; wt from the admin's gitdir file (<wt>\.git)
export function members(repo) {
  const common = commonDirOf(repo);
  if (!common) return [];
  const out = [];
  for (const n of readdir(path.join(common, 'worktrees'))) {
    const admin = path.join(common, 'worktrees', n);
    if (!lstatOf(path.join(admin, MARKER))?.isFile()) continue;
    const g = readText(path.join(admin, 'gitdir'));
    if (g) out.push({ wt: path.dirname(path.resolve(g.trim())), admin });
  }
  return out;
}
const slotNo = (p) => Number(path.basename(p)) || 0;
// git's lock on a linked worktree (<admin>\locked): its reason ('' for none), or null when it is not locked
const lockOf = (admin) => { const t = readText(path.join(admin, 'locked')); return t === null ? null : oneLine(t); };
export function idleSlots(repo, wtRoot) {
  const dir = poolDir(wtRoot, repo);
  return members(repo).filter((m) => strictly(m.wt, dir) && lockOf(m.admin) === null && lstatOf(path.join(m.wt, '.git'))?.isFile()).map((m) => m.wt).sort((a, b) => slotNo(a) - slotNo(b) || a.localeCompare(b));
}
// the members a cap counts: those under the repo's current root (every one without wtRoot), never a locked one
export const poolMembers = (repo, wtRoot = null) => members(repo).filter((m) => (!wtRoot || strictly(m.wt, wtRoot)) && lockOf(m.admin) === null);
function nextSlot(dir) {
  for (let k = 1; k <= 4 * MAX_CAP; k++) { const p = path.join(dir, String(k)); if (!lstatOf(p)) return p; }
  return null;
}

// ---------- what still needs a worktree ----------
// the real HQ folder's tasks and queue file whichever folder the code runs from (tasksRootOf, queueFileOf);
// a scratch HQ folder's own, or the env a caller names
const own = (env) => !!env && low(env) !== low(ENV);
const tasksRootOf = (env) => (own(env) ? path.join(env, 'tasks') : IS_SCRATCH ? PATHS.tasks : path.join(REAL_ENV, 'tasks'));
const queueFileOf = (env) => path.join(own(env) ? env : IS_SCRATCH ? ENV : REAL_ENV, 'runtime', 'merge-queue.json');
export function neededBy(wt, branch, { env = ENV, repo = null } = {}) {
  const root = tasksRootOf(env);
  let ids;
  try { ids = fs.readdirSync(root).filter((d) => TASK_RE.test(d)); } catch { return 'the task list cannot be read, so the parts that use it are unknown'; }
  const owners = [], open = [];
  for (const id of ids) {
    const t = readJson(path.join(root, id, 'task.json'));
    if (!t || FINAL.has(t.status)) continue;
    const parts = readdir(path.join(root, id, 'parts')).map((n) => readJson(path.join(root, id, 'parts', n, 'status.json'))).filter((p) => p && typeof p === 'object');
    for (const p of parts) {
      const names = ['worktree', 'workdir'].some((k) => p[k] && (inside(p[k], wt) || inside(wt, p[k])));
      if (names) owners.push({ id, p });
      if (!FINAL.has(p.status)) open.push({ id, p, names });
    }
  }
  for (const { id, p, names } of open) {
    if (names) return `part ${p.n} of task ${id} (${p.status}) uses it`;
    if (branch && p.branch === branch) return `part ${p.n} of task ${id} (${p.status}) works on its branch ${branch}`;
  }
  for (const { id, p } of owners) {
    const c = p.chain;
    const later = c?.id && open.find((o) => o.id === id && o.p.chain?.id === c.id && Number(o.p.chain.link) > Number(c.link));
    if (later) return `link ${later.p.chain.link} of its chain (part ${later.p.n} of task ${id}, ${later.p.status}) continues on it`;
    // a part split off it at its 60-minute check takes this worktree and branch at its start (long-part.mjs
    // splitWorktree), so it needs them before it has started too
    const split = open.find((o) => o.id === id && Number(o.p.splitFrom?.part) === Number(p.n));
    if (split) return `part ${split.p.n} of task ${id} (${split.p.status}), split off part ${p.n}, continues on it`;
  }
  return null;
}
// A branch waiting to land needs the branch, never the worktree (the lander's trial merges the ref in a worktree of its
// own), and give only detaches HEAD: the branch ref and its commits stay. So a queued branch never keeps its worktree
// out of the pool (a quick task's worktree goes back at its end while its branch waits to land).
// queuedItem(branch, ...) names an open item for that branch in runtime/merge-queue.json, for give's answer; null when
// there is none (no module of this build writes that file, so it answers null).
export function queuedItem(branch, { env = ENV, repo = null } = {}) {
  if (!branch) return null;
  let items = [];
  try { items = JSON.parse(fs.readFileSync(queueFileOf(env), 'utf8'))?.items || []; } catch { return null; }
  const r = repo ? low(repo) : null;
  return (Array.isArray(items) ? items : []).find((x) => x?.branch === branch && !QUEUE_DONE.has(x.state) && (!r || low(x.repo || '') === r)) || null;
}

// ---------- give (sync) ----------
const target = (p) => { try { return fs.readlinkSync(p); } catch { return '?'; } };
function unlinkAll(wt, log) {
  const { links, nested } = scanTree(wt);
  for (const l of nmFirst(links)) { const to = target(l); unlinkLink(l); log(`unlinked ${l} -> ${to}`); }
  return nested;
}
// config: { on, cap } a caller passes in; none (no caller passes one): poolConfig(env), the HQ repo's cap read only when
// the cap check comes (workerCap)
export function give(wt, { roots = worktreeRoots(), env = ENV, log = () => {}, config = null } = {}) {
  const no = (why, keep = false) => ({ pooled: false, slot: null, why, keep });
  const abs = path.resolve(wt);
  const a = adminOf(abs);
  if (!a) return no('not a linked worktree (no .git file naming a git dir)');
  if (!lstatOf(path.join(a.admin, MARKER))?.isFile()) return no('not a pool member');
  if (!(config || poolConfig(env)).on) return no('the worktree pool is off (worktreePool in runtime\\hq-config.json)');
  const root = roots.map((r) => path.resolve(r)).find((r) => strictly(abs, r));
  if (!root) return no(`not inside a worktree root (${roots.join(', ')})`);
  const lock = lockOf(a.admin);
  if (lock !== null) return no(`it is locked (git worktree lock${lock ? `: ${lock}` : ''}): never given into the pool, and not removed here`, true);
  const dir = poolDir(root, a.repo);
  if (strictly(abs, dir)) return { pooled: true, slot: abs, why: 'already in the pool', keep: false };
  const br = git(abs, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = br.ok ? br.out : null;
  const need = neededBy(abs, branch, { env, repo: a.repo });   // first: a worktree something needs is kept even when the pool is full
  if (need) return no(need, true);
  const pc = config || poolConfig(env, { repo: a.repo });   // the HQ repo's cap is the worker cap in force
  if (isHqRepo(a.repo) && !config && pc.workers === null) log(`the worker cap could not be read: the Partwise pool keeps worktreePool's cap ${pc.cap}`);
  const idle = idleSlots(a.repo, root);
  if (idle.length >= pc.cap) return no(`the pool of ${a.repo} is full (${idle.length} of ${pc.cap} free)`);
  if (!branch) {   // a detached HEAD: only when a branch or the default branch has its commit, so nothing is lost
    const sha = git(abs, ['rev-parse', '--verify', '--quiet', 'HEAD']).out;
    if (sha && !git(a.repo, ['for-each-ref', '--count=1', '--contains', sha, '--format=%(refname)', 'refs/heads/', 'refs/remotes/']).out) return no(`its detached HEAD ${sha.slice(0, 7)} holds commits no branch has: kept`, true);
  }
  let nested;
  try { nested = unlinkAll(abs, log); } catch (e) { return no(`links not unlinked: ${oneLine(e.message)}`, true); }
  if (nested.length) return no(`${nested.length} nested git repo(s) under it (${nested.join(', ')}): kept`, true);
  for (const args of [['reset', '--hard', '--quiet'], ['clean', '-fdx', '--quiet'], ['checkout', '--quiet', '--detach']]) {
    const r = git(abs, args);
    log(`${r.ok ? 'ran' : 'FAILED'} git -C "${abs}" ${args.join(' ')}${r.ok ? '' : `: ${r.err}`}`);
    if (!r.ok) return no(`git ${args[0]} failed: ${r.err}`);
  }
  const left = git(abs, ['status', '--porcelain', '--ignored', '--untracked-files=all']);
  if (!left.ok || left.out) return no(`files left after the reset: ${oneLine(left.out || left.err).slice(0, 160)}`);
  const slot = nextSlot(dir);
  if (!slot) return no(`no free slot name in ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  return moved(abs, slot, a, branch, env, log);
}
// the move into the pool slot and its answer (give's last step)
function moved(abs, slot, a, branch, env, log) {
  const mv = git(a.repo, ['worktree', 'move', abs, slot]);
  log(`${mv.ok ? 'ran' : 'FAILED'} git -C "${a.repo}" worktree move "${abs}" "${slot}"${mv.ok ? '' : `: ${mv.err}`}`);
  if (!mv.ok || !lstatOf(path.join(slot, '.git'))?.isFile()) return { pooled: false, slot: null, why: `git worktree move failed: ${mv.err || 'the slot has no .git file'}`, keep: false };
  const q = queuedItem(branch, { env, repo: a.repo });
  return { pooled: true, slot, why: `back in the pool as ${slot}${branch ? ` (was on ${branch}${q ? `, which merge queue item ${q.id} still holds as a branch` : ''})` : ''}`, keep: false };
}

// ---------- take (async, through the caller's git) ----------
const rmEmpty = (dir) => { try { fs.rmdirSync(dir); } catch {} };   // not recursive: a folder with anything in it stays
// RESET in wt for branch from base (see the header); run(args) -> stdout, throws with git's reason
export async function resetSlot(wt, { root, branch, base, run, log = () => {} }) {
  for (const l of nmFirst(scanTree(wt).links)) { const to = target(l); unlinkLink(l); log(`unlinked ${l} -> ${to}`); }
  await run(wt, ['reset', '--hard', '--quiet']);
  await run(wt, ['clean', '-fdx', '--quiet']);
  const has = await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(Boolean, () => false);
  const ahead = has ? Number(await run(root, ['rev-list', '--count', `${base}..refs/heads/${branch}`]).catch(() => '0')) || 0 : 0;
  await run(wt, ahead > 0 ? ['checkout', '--quiet', branch] : ['checkout', '--quiet', '-B', branch, base]);
  const left = await run(wt, ['status', '--porcelain', '--ignored', '--untracked-files=all']);
  if (left) throw new Error(`files left after the reset of ${wt}: ${oneLine(left).slice(0, 160)}`);
  await run(wt, ['diff', '--cached', '--quiet']);
  return { reused: true, kept: ahead > 0 };
}
export async function takeIdle({ root, wt, branch, base, wtRoot, git: run, limitMs = 60000, log = () => {} }) {
  const exec = (cwd, args) => run(cwd, args, limitMs);
  for (const slot of idleSlots(root, wtRoot)) {
    if (lstatOf(wt)) rmEmpty(wt);
    if (lstatOf(wt)) return null;   // something is in the planned folder: the add path decides
    try { await exec(mainOf(root), ['worktree', 'move', slot, wt]); }
    catch (e) { log(`pool: ${slot} not taken: ${oneLine(e.message)}`); if (!lstatOf(wt)) try { fs.mkdirSync(wt); } catch {} continue; }
    const r = await resetSlot(wt, { root, branch, base, run: exec, log });
    return { slot, ...r };
  }
  return null;
}
