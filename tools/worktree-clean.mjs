#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe worktree cleanup. Removes one linked git worktree
// without ever deleting through a junction or symlink: node_modules junctions point at shared
// folders (other checkouts, shared caches), and a recursive delete that follows one wipes the
// target. So the tool unlinks every link itself first, never recursing into its target, and only
// then lets git remove the worktree folder.
//
//   node tools/worktree-clean.mjs <worktree>            dry run (default): print the plan, change nothing
//   node tools/worktree-clean.mjs <worktree> --apply    unlink the links, git worktree remove --force, prune
//   --branch (with or without --apply): then its branch with git branch -d, only when it is a
//                                                       night/* or agents/* branch merged into main (deleteMergedBranch)
//
// Refuses (exit 1, one line) unless <worktree> resolves strictly inside a worktree root (or, in the CLI's default
// mode, a %TEMP%\hq-* folder: handRun below) and is the
// top of a linked worktree (a .git file, not a .git folder). Roots are the one HQ cuts worktrees in
// (WT_ROOT below: tools/lib/config.mjs WORKTREE_ROOT, which tools/lib/worktree-pool.mjs worktreeRootFor gives every
// repo), or HQ_WORKTREES when set (';'-separated).
// Drive roots, '..' paths, links, main checkouts and paths outside a root are refused. A nested git repo
// below the worktree (a .git folder or file, found without following links) is listed by the dry run,
// and --apply refuses while one is there.
// The only deletes here are fs.unlinkSync on a link and a non-recursive fs.rmdirSync on a link.
// In-process callers (tools/lib/start-retry.mjs, tests) use check(path, { roots }) and apply(plan), or
// removeWorktree(path, { roots }) for both; roots replaces the default roots for that one call. apply unlinks the
// node_modules links first, then the others.
// prune: false leaves out the repo-wide git worktree prune (git worktree remove already drops the worktree's own entry);
// the CLI keeps the prune, and tools/lib/start-retry.mjs, which passes false, prunes on its own after the removal.
// The CLI's --apply gives a worktree pool member
// (tools/lib/worktree-pool.mjs give: links unlinked first, reset, clean, detached, moved to <root>\pool\<repo>\<k>) back to
// the pool instead of removing it, while the pool has room and nothing needs it, so the cleanup of a landed part
// returns its worktree to the pool and its branch can go. A member something still needs is refused (kept); any
// other refusal of the pool (full, off, the move failed) removes it. The dry run says which it would be. A free
// slot in a pool folder named by hand is removed as asked, except a slot of the worktree root's pool (<root>\pool) in the
// CLI's default mode, which refuses it (below): name that one with HQ_WORKTREES set to that root. The in-process
// exports (check, apply, removeWorktree) never pool: a caller that pools asks worktree-pool.mjs itself.
// A locked worktree: git worktree remove --force refuses it (only a double force gets through, and this tool never uses
// one). check records git's lock as plan.lock = { reason } (reason as git reads it from the worktree's own git dir, '' for
// none given), or null; the dry run names it, and --apply leaves the lock alone, so git refuses and the error names the
// lock. Nothing here locks or unlocks a worktree.
// The CLI calls check(path, { handRun: true }).
// In its default mode, that is with HQ_WORKTREES unset (how people run it) and no roots given, handRun adds two
// rules and nothing else:
//   - it also takes a linked worktree in a %TEMP%\hq-* folder:
//     the folder directly under %TEMP% (os.tmpdir and env TEMP, as tempRoots in
//     tools/scratch-clean.mjs reads them) whose name starts with hq- in any case, or a folder at any depth inside it. The
//     path as given and its real path must both lie in that same hq-* folder: no junction or symlink leads into or out of
//     it. Every other check below still runs. plan.root is that hq-* folder and plan.temp is true; such a worktree is
//     never given to a pool, --apply removes it as asked;
//   - it refuses anything at or under the worktree root's pool folder (<root>\pool: the worktree pool), by its path
//     before any disk read, and by its real path after.
// A path inside both a worktree root and a %TEMP%\hq-* folder takes the worktree root, so plan.root and the pool paths
// stay the worktree root's. With HQ_WORKTREES set (scratch runs, tests) or roots given, handRun changes nothing: exactly
// those roots, no temp rule, no extra refusal. check, apply and removeWorktree without handRun keep only the plain rules,
// for every in-process caller.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WORKTREE_ROOT } from './lib/config.mjs';   // the one worktree root (the config key worktreeRoot, else <data folder>\worktrees)

// the worktree root HQ cuts every repo's worktrees in (tools/lib/worktree-pool.mjs worktreeRootFor)
export const WT_ROOT = WORKTREE_ROOT;
const DEFAULT_ROOTS = [WT_ROOT];
export const worktreeRoots = () => (process.env.HQ_WORKTREES
  ? process.env.HQ_WORKTREES.split(path.delimiter).map((s) => s.trim()).filter(Boolean)
  : DEFAULT_ROOTS).map((r) => path.resolve(r));

const low = (p) => path.resolve(p).toLowerCase();
const isDriveRoot = (p) => path.parse(path.resolve(p)).root.toLowerCase() === low(p);
const strictlyInside = (p, root) => { const a = low(p), r = low(root); return a.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
const samePath = (a, b) => low(a) === low(b);
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// the CLI's default mode (check's handRun). %TEMP% as tools/scratch-clean.mjs tempRoots reads it (a copy, since
// scratch-clean.mjs imports this module); the folders of WT_ROOT that mode never takes
const tempRoots = () => [...new Set([os.tmpdir(), process.env.TEMP].filter(Boolean).map((p) => path.resolve(p)))];
const HAND_KEPT = Object.freeze(['pool']);
const atOrInside = (p, dir) => samePath(p, dir) || strictlyInside(p, dir);
// the worktree root's pool folder when p is at or under it (bases: WT_ROOT, and its real path for a
// real path), else null; a string test, no disk read
const keptDir = (p, bases = [WT_ROOT]) => { for (const b of bases) for (const g of HAND_KEPT) { const d = path.join(b, g); if (atOrInside(p, d)) return d; } return null; };
// the %TEMP%\hq-* folder p is at or inside, { top, temp } (top: that folder; temp: the %TEMP% it sits directly under),
// else null; a string test, no disk read
function hqTempOf(p, temps) {
  for (const t of temps) {
    if (!strictlyInside(p, t)) continue;
    const name = path.resolve(p).slice(path.resolve(t).length + 1).split(/[\\/]/)[0];
    if (/^hq-/i.test(name)) return { top: path.join(t, name), temp: t };
  }
  return null;
}

class Refused extends Error {}

function git(cwd, args, safe = [cwd]) {
  const r = spawnSync('git', [...safe.flatMap((d) => ['-c', `safe.directory=${d.replace(/\\/g, '/')}`]), '-C', cwd, ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || r.error?.message || '').trim().split('\n')[0] };
}
const showCmd = (cwd, args) => `git -C "${cwd}" ${args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ')}`;

// Every check before anything is touched. Returns the plan, or throws Refused with a one-line reason.
export function check(arg, { roots: only = null, prune = true, handRun = false } = {}) {
  if (!arg) throw new Refused('usage: node tools/worktree-clean.mjs <worktree> [--apply]');
  if (String(arg).split(/[\\/]+/).includes('..')) throw new Refused(`'..' paths are refused, give the worktree's full path: ${arg}`);
  // a letter and a colon with no slash after it resolves against that drive's current folder, which may be any folder
  if (/^[a-z]:(?![\\/])/i.test(String(arg))) throw new Refused(`drive-relative paths are refused, give the worktree's full path: ${arg}`);
  const wt = path.resolve(arg);
  if (isDriveRoot(wt)) throw new Refused(`a drive root is never a worktree: ${wt}`);
  // the CLI's default mode only (its handRun, no roots given, HQ_WORKTREES unset); the worktree root's pool goes first,
  // by the path alone
  const hand = handRun === true && !only && !process.env.HQ_WORKTREES;
  const kept = hand ? keptDir(wt) : null;
  if (kept) throw new Refused(`under ${kept}, which this tool never takes with HQ_WORKTREES unset (the worktree pool): ${wt}`);
  const roots = only ? only.map((r) => path.resolve(r)) : worktreeRoots();
  if (!roots.length) throw new Refused(`no worktree root given: ${wt}`);
  const bad = roots.find(isDriveRoot);
  if (bad) throw new Refused(`worktree root may not be a drive root: ${bad}`);
  const temps = hand ? tempRoots().filter((t) => !isDriveRoot(t)) : [];
  const inRoot = roots.find((r) => strictlyInside(wt, r));
  const temp = inRoot ? null : hqTempOf(wt, temps);   // a worktree root wins over a %TEMP%\hq-* folder
  const root = inRoot || temp?.top;
  if (!root) throw new Refused(`not inside a worktree root (${[...roots, ...temps.map((t) => path.join(t, 'hq-*'))].join(', ')}): ${wt}`);
  let st; try { st = fs.lstatSync(wt); } catch { throw new Refused(`not found: ${wt}`); }
  if (st.isSymbolicLink()) throw new Refused(`is a junction or symlink, not a worktree folder: ${wt}`);
  if (!st.isDirectory()) throw new Refused(`not a folder: ${wt}`);
  // a junction higher up (for example a parent folder that is itself a link) could point the path somewhere else
  const realWt = real(wt);
  if (temp) {
    // the hq-* folder's real path is that same name right under %TEMP%'s real path (the folder is no link), and
    // the worktree's real path lies at or inside it: no junction or symlink leads into or out of that folder
    const realTop = real(temp.top), realTemp = real(temp.temp);
    if (!realWt || !realTop || !realTemp || !samePath(realTop, path.join(realTemp, path.basename(temp.top))) || !atOrInside(realWt, realTop)) throw new Refused(`resolves outside the %TEMP%\\hq-* folder ${temp.top} through a link: ${wt}`);
  } else {
    const realRoot = real(root);
    if (!realWt || !realRoot || !strictlyInside(realWt, realRoot)) throw new Refused(`resolves outside the worktree root ${root} through a link: ${wt}`);
  }
  const keptReal = hand ? keptDir(realWt, [WT_ROOT, real(WT_ROOT)].filter(Boolean)) : null;   // a link into them
  if (keptReal) throw new Refused(`resolves to ${realWt} under ${keptReal}, which this tool never takes with HQ_WORKTREES unset: ${wt}`);
  let dot; try { dot = fs.lstatSync(path.join(wt, '.git')); } catch { throw new Refused(`no .git here, not the top of a git worktree: ${wt}`); }
  if (dot.isDirectory()) throw new Refused(`.git is a folder, this is a main checkout, not a linked worktree: ${wt}`);
  if (!dot.isFile()) throw new Refused(`.git is not a plain file: ${wt}`);
  const rp = git(wt, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  if (!rp.ok) throw new Refused(`git rev-parse failed in ${wt}: ${rp.err}`);
  const [top, gitDir, commonDir] = rp.out.split(/\r?\n/).map((s) => path.resolve(s));
  if (!samePath(top, wt)) throw new Refused(`not the top of its worktree (top is ${top}): ${wt}`);
  if (samePath(gitDir, commonDir)) throw new Refused(`git dir is the common dir, this is a main checkout: ${wt}`);
  const main = path.basename(commonDir).toLowerCase() === '.git' ? path.dirname(commonDir) : commonDir;
  if (samePath(main, wt) || strictlyInside(main, wt)) throw new Refused(`main checkout ${main} is inside the worktree: ${wt}`);
  const safe = [main, wt];
  const list = git(main, ['worktree', 'list', '--porcelain'], safe);
  if (!list.ok) throw new Refused(`git worktree list failed in ${main}: ${list.err}`);
  const entries = list.out.split(/\r?\n\r?\n/).map((b) => Object.fromEntries(b.split(/\r?\n/).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])));
  const idx = entries.findIndex((e) => e.worktree && samePath(path.resolve(e.worktree), wt));
  if (idx < 0) throw new Refused(`not registered as a worktree of ${main}: ${wt}`);
  if (idx === 0) throw new Refused(`is the main worktree of ${main}: ${wt}`);
  const branch = (entries[idx].branch || '').replace(/^refs\/heads\//, '') || '(detached)';
  const dirty = git(wt, ['--no-optional-locks', 'status', '--porcelain'], safe); // no index refresh: a dry run writes nothing
  const changes = dirty.ok ? dirty.out.split(/\r?\n/).filter(Boolean).length : null;
  const cmds = [['worktree', 'remove', '--force', wt], ...(prune ? [['worktree', 'prune']] : [])];
  const { links, nested } = scanTree(wt);
  const reason = lockReasonOf(gitDir);   // git's lock on it ('' for one with no reason), or null
  return { wt, root, main, branch, changes, safe, cmds, links, nested, lock: reason === null ? null : { reason }, ...(temp ? { temp: true } : {}) };
}
// git's lock on a linked worktree, from its own git dir (<repo>\.git\worktrees\<name>\locked) as git reads it, trimmed:
// '' for a lock with no reason, null when it is not locked
function lockReasonOf(gitDir) {
  try { return fs.readFileSync(path.join(gitDir, 'locked'), 'utf8').trim(); } catch { return null; }
}

// One walk below dir that never follows a junction or symlink:
// links: every junction or symlink; nested: every folder below dir holding its own .git (a folder, or a
// file such as a submodule's or another worktree's), which git worktree remove --force would delete
// with its history. dir's own .git is skipped, and no .git is walked into. A folder that cannot be read
// throws: an unread folder could hold a link or a repo, so nothing may be removed.
export function scanTree(dir) {
  const links = [], nested = [], stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { throw new Refused(`cannot read ${d} (${e.code}), so it may hold a link or a nested repo: nothing changed`); }
    for (const e of ents) {
      if (e.name.toLowerCase() === '.git') { if (d !== dir) nested.push(d); continue; }
      const p = path.join(d, e.name);
      // readdir marks every reparse point as a link; lstat tells real junctions and symlinks apart
      if (e.isSymbolicLink()) {
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink()) { links.push(p); continue; }
        if (st.isDirectory()) stack.push(p);
      } else if (e.isDirectory()) stack.push(p);
    }
  }
  return { links: links.sort(), nested: nested.sort() };
}
export const findLinks = (dir) => scanTree(dir).links;
export const findNestedRepos = (dir) => scanTree(dir).nested;
const nestedRefusal = (plan) => `${plan.nested.length} nested git repo(s) under the worktree, which git worktree remove --force would delete with their history: ${plan.nested.join(', ')}. Move or remove them by hand first (never recursively through a link), then run again`;
const target = (p) => { try { return fs.readlinkSync(p); } catch { return '?'; } };

// Removes the link entry itself; the target and everything in it stay untouched.
export function unlinkLink(p) {
  if (!fs.lstatSync(p).isSymbolicLink()) throw new Error(`no longer a link, left alone: ${p}`);
  try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); } // rmdir without options never recurses
}

// node_modules links go first (the junction a git worktree remove would empty), then the rest in path order;
// exported with scanTree for tools/lib/worktree-pool.mjs, which unlinks in the same order
export const nmFirst = (links) => [...links].sort((a, b) => (path.basename(b).toLowerCase() === 'node_modules') - (path.basename(a).toLowerCase() === 'node_modules') || a.localeCompare(b));
export function apply(plan, log = console.log) {
  if (plan.nested?.length) throw new Refused(nestedRefusal(plan));
  for (const l of nmFirst(plan.links)) { const to = target(l); unlinkLink(l); log(`unlinked ${l} -> ${to}`); }
  const left = findLinks(plan.wt);
  if (left.length) throw new Error(`links still present, git not run: ${left.join(', ')}`);
  for (const args of plan.cmds) {
    const r = git(plan.main, args, plan.safe);
    log(`${r.ok ? 'ran' : 'FAILED'} ${showCmd(plan.main, args)}${r.ok ? '' : `: ${r.err}`}`);
    if (!r.ok) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${r.err}`);
  }
  if (fs.existsSync(plan.wt)) throw new Error(`folder still on disk after git worktree remove: ${plan.wt} (remove leftovers by hand, links first)`);
  const list = git(plan.main, ['worktree', 'list', '--porcelain'], [plan.main]);
  if (list.out.split(/\r?\n/).some((l) => l.startsWith('worktree ') && samePath(path.resolve(l.slice(9)), plan.wt))) throw new Error(`still in git worktree list: ${plan.wt}`);
}
// check then apply, as `node tools/worktree-clean.mjs <worktree> --apply` does (the cwd rule included); returns the plan
export function removeWorktree(wt, { roots = null, prune = true, log = () => {} } = {}) {
  const plan = check(wt, { roots, prune });
  if (samePath(process.cwd(), plan.wt) || strictlyInside(process.cwd(), plan.wt)) throw new Refused(`run it from outside the worktree (current folder ${process.cwd()} is inside it)`);
  apply(plan, log);
  return plan;
}

// the safe branch delete. A night/* or agents/* branch whose head is on target (main) by ancestry goes with
// git branch -d (never -D: git refuses anything not merged); a branch that is not merged, the main checkout's branch or
// one a worktree has checked out (except: the worktree about to go) is kept. branchPlan only reads ({ ok, why });
// deleteMergedBranch deletes when the plan says ok ({ deleted, why }). why is one line either way.
const BRANCH_NAME_RE = /^(night|agents)\/[A-Za-z0-9][A-Za-z0-9._\/-]*$/;
export function branchPlan(repo, branch, { target: base = 'main', except = null } = {}) {
  const name = String(branch || '').replace(/^refs\/heads\//, '');
  if (!BRANCH_NAME_RE.test(name) || name.split('/').includes('..') || name.endsWith('.lock')) return { ok: false, why: `not a night/* or agents/* branch name: ${branch || '(none)'}` };
  if (name === base) return { ok: false, why: `${name} is the target itself` };
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`]);
  if (!tip.ok || !/^[0-9a-f]{40}$/.test(tip.out)) return { ok: false, why: `no branch ${name}` };
  if (!git(repo, ['merge-base', '--is-ancestor', tip.out, `refs/heads/${base}`]).ok) return { ok: false, why: `${name} at ${tip.out.slice(0, 7)} is not merged into ${base}: kept (git branch -d only)` };
  const list = git(repo, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return { ok: false, why: `git worktree list failed: ${list.err}` };
  const holder = list.out.split(/\r?\n\r?\n/).map((b) => Object.fromEntries(b.split(/\r?\n/).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])))
    .find((e) => e.worktree && e.branch === `refs/heads/${name}` && !(except && samePath(path.resolve(e.worktree), except)));
  if (holder) return { ok: false, why: `worktree ${path.resolve(holder.worktree)} has ${name} checked out: kept` };
  return { ok: true, why: `${name} at ${tip.out.slice(0, 7)} is merged into ${base}`, name, tip: tip.out };
}
export function deleteMergedBranch(repo, branch, { target: base = 'main' } = {}) {
  const p = branchPlan(repo, branch, { target: base });
  if (!p.ok) return { deleted: false, why: p.why };
  const del = git(repo, ['branch', '-d', p.name]);
  return del.ok ? { deleted: true, why: `deleted ${p.name} at ${p.tip.slice(0, 7)}: merged into ${base} (git branch -d)` } : { deleted: false, why: `git branch -d ${p.name} failed: ${del.err}` };
}

async function main(argv) {
  const doApply = argv.includes('--apply');
  const withBranch = argv.includes('--branch');   // then the worktree's branch, when merged into main (git branch -d)
  const rest = argv.filter((a) => a !== '--apply' && a !== '--branch');
  if (rest.length > 1 || rest.some((a) => a.startsWith('--'))) throw new Refused('usage: node tools/worktree-clean.mjs <worktree> [--branch] [--apply]');
  let plan = check(rest[0], { handRun: true });   // with HQ_WORKTREES unset, also %TEMP%\hq-*, never <root>\pool
  if (doApply && (samePath(process.cwd(), plan.wt) || strictlyInside(process.cwd(), plan.wt))) throw new Refused(`run it from outside the worktree (current folder ${process.cwd()} is inside it)`);
  if (doApply && plan.nested.length) throw new Refused(nestedRefusal(plan));
  console.log(`worktree ${plan.wt} (branch ${plan.branch}), main checkout ${plan.main}`);
  if (plan.temp) console.log(`in the %TEMP%\\hq-* folder ${plan.root}, outside the worktree roots: --apply removes it as asked, never into a pool`);
  if (plan.changes) console.log(`note: ${plan.changes} uncommitted change(s) in the worktree are discarded by --apply`);
  const bp = withBranch && plan.branch !== '(detached)' ? branchPlan(plan.main, plan.branch, { except: plan.wt }) : null;
  const pool = await import('./lib/worktree-pool.mjs');   // loaded here only: the in-process exports never pool
  if (!plan.temp && pool.isMember(plan.wt) && !pool.isPoolPath(plan.wt, [plan.root])) {   // a free slot named by hand is removed as asked; a %TEMP%\hq-* one never pools
    if (!doApply) console.log(`pool member: --apply returns it to the pool (${pool.poolDir(plan.root, plan.main)}) while the pool has room and nothing needs it, else removes it as below`);
    else {
      const g = pool.give(plan.wt, { roots: [plan.root], log: console.log });
      if (g.pooled) {
        console.log(`returned to the pool: ${g.slot}`);
        if (bp) { const d = deleteMergedBranch(plan.main, plan.branch); console.log(d.deleted ? d.why : `branch: ${d.why}`); }
        return;
      }
      if (g.keep) throw new Refused(`kept, not pooled and not removed: ${g.why}`);
      console.log(`not pooled (${g.why}): removing it`);
      plan = check(plan.wt, { handRun: true });   // its links may be gone already
    }
  }
  if (!doApply) {
    if (plan.nested.length) {
      console.log(`nested git repo(s) found: ${plan.nested.length}; --apply refuses until they are moved or removed by hand:`);
      for (const n of plan.nested) console.log(`  ${n}`);
    }
    console.log(plan.links.length ? `would unlink ${plan.links.length} link(s), never touching their targets:` : 'no junctions or symlinks to unlink');
    for (const l of plan.links) console.log(`  ${l} -> ${target(l)}`);
    console.log('then would run:');
    for (const args of plan.cmds) console.log(`  ${showCmd(plan.main, args)}`);
    if (plan.lock) console.log(`locked by someone else (${oneLine(plan.lock.reason) || 'no reason given'}): --apply fails; unlock it by hand first`);
    if (withBranch) console.log(!bp ? 'branch: none (detached HEAD), nothing to delete' : bp.ok ? `  ${showCmd(plan.main, ['branch', '-d', plan.branch])}   (${bp.why})` : `branch: ${bp.why}`);
    console.log('dry run: nothing changed. Run again with --apply to do it.');
    return;
  }
  apply(plan);
  console.log(`removed ${plan.wt}`);
  if (bp) { const d = deleteMergedBranch(plan.main, plan.branch); console.log(d.deleted ? d.why : `branch: ${d.why}`); }
}

// no top-level await: worktree-pool.mjs imports this module, so main's import of it waits for this module to finish
if (process.argv[1] && samePath(process.argv[1], fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((e) => { console.error(e instanceof Refused ? `refused: ${e.message}` : `error: ${e.message}`); process.exitCode = 1; });
}
