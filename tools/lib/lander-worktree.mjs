// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The lander worktree: a landing trial (land.mjs) reuses one persistent detached worktree per repo and slot, reset clean
// before each trial, instead of adding a fresh worktree that has to be removed again every time (an add can take up to a
// minute on a busy disk).
//   landerName(repo, slot)   'hq-lander-<the repo folder's name, lowercase, each run of other marks one hyphen>'; slot 1
//                            adds '-2'
//   landerRoot()             the system temp folder (os.tmpdir); in a scratch state folder <state>\runtime\landers, so no
//                            test leaves a lander in the real temp folder
//   landerPath(repo, { tmp, slot })   <tmp>\<landerName> (tmp: landerRoot())
//   takeLander(repo, { base, keep, owner, tmp, log })   -> { ok, wt, slot, made, why, text, addMs, resetMs, unlinked,
//                            relinked, sha, release }. The first slot of repo that no trial of this process holds (SLOTS),
//                            held until release (idempotent). A missing or broken slot is added (git worktree add -f
//                            --detach <wt> <base sha>), a broken one removed link-safe first; any other is reset to base
//                            (resetLander). The add is the only git worktree add, so a lander is made once per repo and
//                            slot. -f only lets git take back this lander's own path when an old registration of it has no
//                            folder (the temp folder was emptied); with --detach it overrides nothing else, and no prune
//                            runs, so no other worktree of the repo is ever unregistered. base: a ref or sha of repo (the
//                            target branch's tip for a landing). Never throws: ok false, why.
//   resetLander(repo, wt, sha, { keep })   every junction and symlink below wt unlinked first (never followed, so a linked
//                            node_modules keeps its target's files; a kept folder that is a real folder is not walked:
//                            git never goes there), merge --abort when one is open, reset --hard, checkout --force
//                            --detach <sha>, clean -ffdx with each keep folder excluded, then each kept node_modules
//                            link linked again to the same target. git status --ignored must show nothing but keep and
//                            HEAD must be sha, else { ok: false } (broken: takeLander removes it and adds it again).
//                            keep: folders (repo-relative) a later trial reuses, such as a linked node_modules; none by
//                            default, so every trial starts from the commit alone
//   brokenWhy(repo, wt)      '' for a usable lander, else why (missing, a link, no .git file, another repo's worktree,
//                            not in git worktree list)
//   isLanderPath(p, { tmp }) a lander directly in tmp: an hq-lander-* worktree with the lander's mark (MARK, written at
//                            its add, in its private git dir); a folder beside it with a look-alike name carries none
//   twinsOf(wt)              the folders beside it named <name>-main, <name>-env or <name>-env-<n>: [path]
//   held                     the slots in a trial now: [{ wt, owner, since }]
//   runForTest               run itself (below), for a test of its time limit
// A broken lander goes only through tools/worktree-clean.mjs (a registered worktree) or tools/scratch-clean.mjs (a folder
// git does not know), in a child process: links unlinked first, never a recursive delete through one. When neither can
// take it, takeLander says so and makes no lander.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CODE_ROOT, ENV, IS_SCRATCH } from './config.mjs';
import { killTree } from './proctree.mjs';   // run's time limit ends git's whole tree

export const PREFIX = 'hq-lander-';
export const LANDER_RE = /^hq-lander-/i;
export const SLOTS = 2;
const GIT_MS = 120000, ADD_MS = 300000;
const HELD = new Map();   // low(wt) -> { wt, owner, since, token }

const low = (p) => path.resolve(String(p)).toLowerCase();
const samePath = (a, b) => low(a) === low(b);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
const short = (sha) => String(sha || '?').slice(0, 7);
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };

// async, never throws: { ok, code, out, err }; out keeps up to 1 MB (git worktree list of a repo with many worktrees)
function run(cmd, args, { cwd, env, timeout = GIT_MS } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, c, t = null;
    const end = (code, e) => { if (done) return; done = true; clearTimeout(t); resolve({ ok: code === 0, code, out: out.trim(), err: oneLine(err || e?.message || '') }); };
    try { c = spawn(cmd, args, { cwd, env, windowsHide: true }); } catch (e) { return end(-1, e); }
    // the time limit ends git's whole tree, proctree.mjs killTree by its pid, only while Node still holds git (no exit
    // seen, so the pid is still git's); on Windows git's children outlive a plain kill. c.kill when that stop did not end
    // git itself (a process table that could not be read)
    t = setTimeout(() => {
      let r = null;
      if (c.exitCode === null && c.signalCode === null) { try { r = killTree(c.pid); } catch {} }
      if (!r?.killed?.includes(c.pid)) { try { c.kill(); } catch {} }
      end(-1, new Error(`timed out after ${timeout / 1000} s`));
    }, timeout);
    c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
    c.stdout.on('data', (d) => { out += d; if (out.length > 1 << 20) out = out.slice(-(1 << 20)); });
    c.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    c.on('error', (e) => end(-1, e));
    c.on('close', (code) => end(code));
  });
}
export { run as runForTest };
const git = (cwd, args, timeout) => run('git', ['-C', cwd, ...args], { timeout });

export function landerName(repo, slot = 0) {
  const base = path.basename(path.resolve(String(repo))).toLowerCase().replace(/[^a-z0-9._]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'repo';
  return `${PREFIX}${base}${slot > 0 ? `-${slot + 1}` : ''}`;
}
// the system temp folder for a live state folder; a scratch one (a test) keeps its landers inside itself,
// <state>\runtime\landers, as config.mjs keeps its home and project folders there: the scratch folder's own cleanup takes
// them (runtime\ is ignored by git)
export const landerRoot = () => (IS_SCRATCH ? path.join(ENV, 'runtime', 'landers') : os.tmpdir());
export const landerPath = (repo, { tmp = landerRoot(), slot = 0 } = {}) => path.join(tmp, landerName(repo, slot));
// the lander's own mark, in its private git dir (<repo>\.git\worktrees\<name>\hq-lander: { repo, slot, at }), written at
// its add: a name alone cannot tell a lander from a folder that only looks like one
export const MARK = 'hq-lander';
function gitDirOf(wt) {
  try { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(wt, '.git'), 'utf8')); return m ? path.resolve(wt, m[1].trim()) : null; } catch { return null; }
}
export function markOf(wt) { const gd = gitDirOf(wt); if (!gd) return null; try { return JSON.parse(fs.readFileSync(path.join(gd, MARK), 'utf8')); } catch { return null; } }
function mark(wt, repo, slot) { const gd = gitDirOf(wt); if (gd) { try { fs.writeFileSync(path.join(gd, MARK), JSON.stringify({ repo: path.resolve(repo), slot, at: new Date().toISOString() }) + '\n'); } catch {} } }
export function isLanderPath(p, { tmp = landerRoot() } = {}) {
  if (!p) return false;
  const abs = path.resolve(String(p));
  return samePath(path.dirname(abs), tmp) && LANDER_RE.test(path.basename(abs)) && !!markOf(abs);
}
export function twinsOf(wt) {
  const dir = path.dirname(wt), base = path.basename(wt).toLowerCase();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => { const l = n.toLowerCase(); return l === `${base}-main` || l === `${base}-env` || (l.startsWith(`${base}-env-`) && /^\d+$/.test(l.slice(base.length + 5))); }).map((n) => path.join(dir, n));
}
export const held = () => [...HELD.values()].map(({ wt, owner, since }) => ({ wt, owner, since }));

// ---------- the checks ----------
const commonDir = async (cwd) => { const r = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']); return r.ok && r.out ? path.resolve(r.out.split(/\r?\n/)[0]) : null; };
export async function brokenWhy(repo, wt) {
  const st = lstat(wt);
  if (!st) return 'missing';
  if (st.isSymbolicLink()) return 'a junction or symlink, not a folder';
  if (!st.isDirectory()) return 'not a folder';
  const dot = lstat(path.join(wt, '.git'));
  if (!dot || !dot.isFile()) return 'no .git file: not a linked worktree';
  const top = await git(wt, ['rev-parse', '--path-format=absolute', '--show-toplevel']);
  if (!top.ok || !samePath(top.out, wt)) return `not the top of a worktree${top.ok ? ` (top ${top.out})` : `: ${top.err}`}`;
  const [mine, theirs] = await Promise.all([commonDir(wt), commonDir(repo)]);
  if (!mine || !theirs || !samePath(mine, theirs)) return `a worktree of another repo (${mine || '?'})`;
  const list = await git(repo, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return `git worktree list failed: ${list.err}`;
  if (!list.out.split(/\r?\n/).some((l) => l.startsWith('worktree ') && samePath(l.slice(9).trim(), wt))) return `not in the git worktree list of ${repo}`;
  return '';
}

// ---------- the reset ----------
// every junction and symlink below wt (never followed; .git entries and kept real folders not walked) -> [path]
export function linksIn(wt, keep = []) {
  const kept = new Set(keep.map((k) => low(path.join(wt, k))));
  const out = [], stack = [wt];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { throw new Error(`cannot read ${d} (${e.code}): it may hold a link, so nothing was reset`); }
    for (const e of ents) {
      if (e.name.toLowerCase() === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {   // readdir marks every reparse point; lstat tells real junctions and symlinks apart
        const st = lstat(p);
        if (st?.isSymbolicLink()) { out.push(p); continue; }
        if (st?.isDirectory() && !kept.has(low(p))) stack.push(p);
      } else if (e.isDirectory() && !kept.has(low(p))) stack.push(p);
    }
  }
  return out.sort();
}
const targetOf = (p) => { try { return fs.readlinkSync(p).replace(/^\\\\\?\\/, ''); } catch { return null; } };
// the link entry only: unlinkSync, else a non-recursive rmdirSync (a folder junction); its target keeps every file
function unlinkOnly(p) {
  if (!lstat(p)?.isSymbolicLink()) throw new Error(`no longer a link, left alone: ${p}`);
  try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); }
}
const excludes = (keep) => keep.flatMap((k) => ['-e', `/${k.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/`]);
const keptEntry = (rel, keep) => { const r = rel.replace(/\\/g, '/').replace(/\/+$/, ''); return keep.some((k) => r === k || r.startsWith(`${k}/`)); };
export async function resetLander(repo, wt, sha, { keep = [] } = {}) {
  const t0 = Date.now();
  let links;
  try { links = linksIn(wt, keep); } catch (e) { return { ok: false, why: oneLine(e.message) }; }
  const back = [];
  for (const p of links) {
    const rel = path.relative(wt, p).replace(/\\/g, '/');
    const to = targetOf(p);
    if (path.basename(p).toLowerCase() === 'node_modules' && keep.includes(rel) && to) back.push({ p, to });
    try { unlinkOnly(p); } catch (e) { return { ok: false, why: `link not unlinked, nothing was reset: ${oneLine(e.message)}` }; }
  }
  let left;
  try { left = linksIn(wt, keep); } catch (e) { return { ok: false, why: oneLine(e.message) }; }
  if (left.length) return { ok: false, why: `links still present, git not run: ${left.slice(0, 3).join(', ')}` };
  const gd = await git(wt, ['rev-parse', '--path-format=absolute', '--git-dir']);
  if (gd.ok && fs.existsSync(path.join(gd.out, 'MERGE_HEAD'))) await git(wt, ['merge', '--abort']);
  for (const args of [['reset', '--quiet', '--hard'], ['checkout', '--quiet', '--force', '--detach', sha], ['clean', '-ffdxq', ...excludes(keep)]]) {
    const r = await git(wt, args);
    if (!r.ok) return { ok: false, why: `git ${args[0]} failed: ${r.err}` };
  }
  const head = await git(wt, ['rev-parse', 'HEAD']);
  if (!head.ok || head.out !== sha) return { ok: false, why: `HEAD is ${short(head.out)}, not ${short(sha)}` };
  const st = await git(wt, ['status', '--porcelain', '--ignored']);
  if (!st.ok) return { ok: false, why: `git status failed: ${st.err}` };
  const dirty = st.out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, '')).filter((rel) => !keptEntry(rel, keep));
  if (dirty.length) return { ok: false, why: `not clean after the reset: ${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? ` and ${dirty.length - 3} more` : ''}` };
  let relinked = 0;
  for (const { p, to } of back) {
    if (!fs.existsSync(path.dirname(p)) || lstat(p) || !fs.existsSync(to)) continue;
    try { fs.symlinkSync(to, p, 'junction'); relinked++; } catch {}
  }
  return { ok: true, ms: Date.now() - t0, unlinked: links.length, relinked };
}

// ---------- add and remove ----------
async function removeBroken(wt) {
  const st = lstat(wt);
  if (!st) return '';
  if (st.isSymbolicLink() || !st.isDirectory()) { try { unlinkOnly(wt); } catch { try { fs.unlinkSync(wt); } catch (e) { return oneLine(e.message); } } return ''; }
  const env = { ...process.env, HQ_WORKTREES: path.dirname(wt) };
  const w = await run(process.execPath, [path.join(CODE_ROOT, 'tools', 'worktree-clean.mjs'), wt, '--apply'], { env, timeout: ADD_MS });
  if (w.ok && !fs.existsSync(wt)) return '';
  // worktree-clean refused it (git knows no worktree there): its .git file points nowhere, so that one plain file goes
  // first (no link, no data) and scratch-clean, which takes no folder holding a .git under a worktree root, takes the rest
  try { const dot = path.join(wt, '.git'); if (lstat(dot)?.isFile()) fs.unlinkSync(dot); } catch {}
  const s = await run(process.execPath, [path.join(CODE_ROOT, 'tools', 'scratch-clean.mjs'), wt, '--apply'], { env, timeout: ADD_MS });
  return fs.existsSync(wt) ? oneLine(`${w.out} ${w.err} ${s.out} ${s.err}`) || 'still on disk' : '';
}

export async function takeLander(repo, { base = 'main', keep = [], owner = '', tmp = landerRoot(), log = () => {} } = {}) {
  let slot = -1, wt = null;
  for (let k = 0; k < SLOTS && slot < 0; k++) { const p = landerPath(repo, { tmp, slot: k }); if (!HELD.has(low(p))) { slot = k; wt = p; } }
  if (slot < 0) return { ok: false, why: `every lander slot of ${repo} is in a trial (${held().map((h) => h.owner || h.wt).join(', ')})`, release: () => {} };
  const token = {};
  HELD.set(low(wt), { wt, owner, since: new Date().toISOString(), token });
  const release = () => { if (HELD.get(low(wt))?.token === token) HELD.delete(low(wt)); };
  const out = { ok: false, wt, slot, made: false, why: '', text: '', addMs: null, resetMs: null, unlinked: 0, relinked: 0, sha: null, release };
  try {
    const b = await git(repo, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
    if (!b.ok || !/^[0-9a-f]{40}$/.test(b.out)) { release(); return { ...out, why: `no ${base} in ${repo}` }; }
    out.sha = b.out;
    let why = await brokenWhy(repo, wt);
    if (!why) {
      const r = await resetLander(repo, wt, out.sha, { keep });
      if (r.ok && !markOf(wt)) mark(wt, repo, slot);
      if (r.ok) return { ...out, ok: true, resetMs: r.ms, unlinked: r.unlinked, relinked: r.relinked, text: `lander ${wt} reset to ${base} ${short(out.sha)} in ${secs(r.ms)}${r.unlinked ? ` (${r.unlinked} link(s) unlinked first${r.relinked ? `, ${r.relinked} node_modules link(s) back` : ''})` : ''}; no new worktree` };
      why = `the reset failed: ${r.why}`;
    }
    if (why !== 'missing') {
      log(`lander: ${wt} is broken (${why}): removed link-safe and added again`);
      const left = await removeBroken(wt);
      if (left) { release(); return { ...out, why: `broken lander ${wt} (${why}) not removed: ${left}` }; }
    }
    // a lander folder something else deleted is still registered: -f takes that path back (and nothing else, with
    // --detach); no prune, so the repo's other worktrees keep their registrations whatever their folders read
    fs.mkdirSync(tmp, { recursive: true });
    const t0 = Date.now();
    const add = await git(repo, ['worktree', 'add', '-f', '--detach', wt, out.sha], ADD_MS);
    if (!add.ok) { release(); return { ...out, why: `lander worktree not made: ${add.err}` }; }
    out.addMs = Date.now() - t0;
    mark(wt, repo, slot);
    return { ...out, ok: true, made: true, text: `lander ${wt} added at ${base} ${short(out.sha)} (git worktree add ${secs(out.addMs)}${why === 'missing' ? ', the first trial here' : `: it was broken, ${why}`}); later trials reset it` };
  } catch (e) { release(); return { ...out, why: `lander error: ${oneLine(e?.message || e)}` }; }
}
