// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Reviews do not block. A part whose work is done and
// whose only pending step is its critic review (status reviewing) counts as done for the parts that depend on it when
//   - its commits are already on its base branch: it has commits of its own (its branch moved past where it was
//     created) and git merge-base --is-ancestor <its branch> <its base> (or the local branch of an origin/<name>
//     base), with its worktree clean (no uncommitted work left behind), or
//   - its task has a later QA or merge part (kind qa or merge, or a steward part), not finished and not the dependent
//     itself, that depends on it directly or through other parts, and so will recheck it.
// The critic still runs, and a REVISE still re-opens the part (dispatch.mjs): dependents that have
// not started yet wait for it again.
//   reviewPending(dep)                                 -> true when the part's work is done and its review is not
//   recheckedLater({dep, dependent, parts})            PURE -> the n of the later QA or merge part, or null
//   merged(dep)                                        -> true when its commits are on its base (git, cached 30 s)
//   doneForDependents({dep, dependent, parts, merged}) -> true when dep is done, or review-pending and merged or rechecked
// dispatch.mjs collectJobs calls doneForDependents for every dependency of a queued or waiting part.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CACHE_MS = 30000;
const GIT_MS = 15000;
const RECHECK_KINDS = new Set(['qa', 'merge']);
const FINISHED = new Set(['done', 'failed', 'cancelled']);

export const reviewPending = (dep) => dep?.status === 'reviewing';
const rechecks = (p) => RECHECK_KINDS.has(p?.kind) || /\bsteward\b/i.test(p?.title || '');

// PURE. parts: every part of the task.
export function recheckedLater({ dep, dependent = null, parts = [] } = {}) {
  if (!dep) return null;
  const byN = new Map((parts || []).map((p) => [p.n, p]));
  const reaches = (p, seen = new Set()) => (p?.dependsOn || []).some((d) => {
    if (d === dep.n) return true;
    if (seen.has(d)) return false;
    seen.add(d);
    return reaches(byN.get(d), seen);
  });
  const q = (parts || []).find((p) => p.n > dep.n && p.n !== dependent?.n && rechecks(p) && !FINISHED.has(p.status) && reaches(p));
  return q ? q.n : null;
}

const CACHE = new Map();    // `${root}|${branch}|${base}|${worktree}` -> {at, value}
function git(cwd, args) {
  const r = spawnSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: GIT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: String(r.stdout || '').trim() };
}
export function merged(dep, { now = Date.now() } = {}) {
  const root = dep?.repoRoot, branch = dep?.branch, base = dep?.base;
  if (!root || !branch || !base || !fs.existsSync(root)) return false;
  const key = `${root}|${branch}|${base}|${dep.worktree || ''}`;
  const hit = CACHE.get(key);
  if (hit && now - hit.at < CACHE_MS && now >= hit.at) return hit.value;
  let value = false;
  try {
    // commits of its own: the branch moved past where it was created (its reflog's first entry); a branch with none
    // has nothing on the base yet (its work may be uncommitted or not done), so it does not count as merged
    const tip = git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).out;
    const created = git(root, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]).out.split(/\r?\n/).filter(Boolean).at(-1);
    const own = !!tip && (created ? tip !== created : (dep.filesChanged || []).length > 0);
    const bases = [base, ...(base.startsWith('origin/') ? [base.slice('origin/'.length)] : [])];
    const onBase = own && bases.some((b) => git(root, ['merge-base', '--is-ancestor', branch, b]).code === 0);
    const clean = !dep.worktree || !fs.existsSync(path.resolve(dep.worktree)) || (() => { const s = git(dep.worktree, ['status', '--porcelain']); return s.code === 0 && !s.out; })();
    value = onBase && clean;
  } catch { value = false; }
  CACHE.set(key, { at: now, value });
  return value;
}

// dep: the part depended on; dependent: the part waiting; parts: every part of the task. merged: the check above
// (tests may pass their own).
export function doneForDependents({ dep, dependent = null, parts = [], merged: isMerged = merged } = {}) {
  if (dep?.status === 'done') return true;
  if (!reviewPending(dep)) return false;
  if (recheckedLater({ dep, dependent, parts }) !== null) return true;
  return !!isMerged(dep);
}

export function _reset() { CACHE.clear(); }
