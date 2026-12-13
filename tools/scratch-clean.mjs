#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe scratch-folder cleanup. The guard keeps Remove-Item -Recurse,
// rm -rf, rmdir /s and rd /s blocked: scratch HQ_ENVs can hold junctions into shared folders, and PowerShell 5.1 can follow
// them. This tool deletes one scratch folder without ever going through a link: it unlinks every junction and
// symlink first, never following one, then deletes the files and removes the folders bottom-up.
//
//   node tools/scratch-clean.mjs <folder>            dry run (default): list what would be unlinked and deleted
//   node tools/scratch-clean.mjs <folder> --apply    unlink the links, then delete
//
// Refuses (exit 1, one line) unless <folder>, both as given (with '..' resolved) and as its real path, is a
// %TEMP%\hq-* folder or inside one (os.tmpdir and env TEMP), or strictly inside a worktree root (the roots
// tools/worktree-clean.mjs uses: HQ_WORKTREES when set, else the ones HQ cuts worktrees in). The folder itself may not
// be a link. Under a worktree root, a folder holding a .git (a worktree or a repo) is refused: worktrees go through
// node tools/worktree-clean.mjs.
// <folder> may also be one plain file strictly inside a worktree root (a loose file a run left there): refused
// when it is a link, resolves outside every worktree root, or sits inside a git worktree or repo (a .git in any folder
// between it and the root). Under %TEMP%\hq-* only folders are accepted.
// The only deletes here are fs.unlinkSync on a link or a file and a non-recursive fs.rmdirSync on a link or an
// empty folder; nothing recursive, no shell.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { worktreeRoots } from './worktree-clean.mjs';

const LIST_MAX = 200;   // dry run: files and folders listed one per line up to this many, then a count
const USAGE = 'usage: node tools/scratch-clean.mjs <folder> [--apply] (a folder, or one file under a worktree root)';

const low = (p) => path.resolve(p).toLowerCase();
const trim = (p) => low(p).replace(/[\\/]+$/, '');
const strictlyInside = (p, root) => low(p).startsWith(`${trim(root)}${path.sep}`);
const insideOrAt = (p, root) => low(p) === trim(root) || strictlyInside(p, root);
const samePath = (a, b) => low(a) === low(b);
const isDriveRoot = (p) => path.parse(path.resolve(p)).root.toLowerCase() === low(p);
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const withReal = (list) => [...new Set([...list, ...list.map(real).filter(Boolean)].map((p) => path.resolve(p)))];

class Refused extends Error {}

export const tempRoots = () => [...new Set([os.tmpdir(), process.env.TEMP].filter(Boolean).map((p) => path.resolve(p)))];

// { kind: 'temp', name } for a %TEMP%\hq-* folder or anything in one, { kind: 'worktree' } strictly inside a
// worktree root, else null
function placeOf(p, temps, roots) {
  for (const t of temps) {
    if (!strictlyInside(p, t)) continue;
    const name = path.relative(t, p).split(/[\\/]/)[0];
    if (name.toLowerCase().startsWith('hq-')) return { kind: 'temp', name: name.toLowerCase(), top: path.join(t, name) };
  }
  for (const r of roots) if (strictlyInside(p, r)) return { kind: 'worktree', root: r };
  return null;
}

// One walk below dir that never follows a junction or symlink. links: every link (unlinked first); files: everything
// else that is not a folder; dirs: every real folder, children before parents; gits: every .git entry. A folder or
// entry that cannot be read throws: it could hold a link, so nothing may be removed.
export function scan(dir) {
  const links = [], files = [], dirs = [], gits = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    dirs.push(d);
    let names;
    try { names = fs.readdirSync(d); } catch (e) { throw new Refused(`cannot read ${d} (${e.code}), so it may hold a link: nothing changed`); }
    for (const name of names) {
      const p = path.join(d, name);
      let st;
      try { st = fs.lstatSync(p); } catch (e) { throw new Refused(`cannot inspect ${p} (${e.code}): nothing changed`); }
      if (name.toLowerCase() === '.git') gits.push(p);
      // lstat reports junctions and symlinks as links and never follows them
      if (st.isSymbolicLink()) links.push(p);
      else if (st.isDirectory()) stack.push(p);
      else files.push(p);
    }
  }
  return { links: links.sort(), files, dirs: dirs.reverse(), gits };
}

// Every check before anything is touched. Returns the plan, or throws Refused with a one-line reason.
export function check(arg) {
  if (!arg) throw new Refused(USAGE);
  // 'C:' or 'C:foo' resolve against that drive's current folder, which may be any folder
  if (/^[a-z]:(?![\\/])/i.test(String(arg))) throw new Refused(`drive-relative paths are refused, give the folder's full path: ${arg}`);
  const dir = path.resolve(arg);
  if (isDriveRoot(dir)) throw new Refused(`a drive root is never a scratch folder: ${dir}`);
  const temps = tempRoots();
  const roots = worktreeRoots();
  const badRoot = [...temps, ...roots].find(isDriveRoot);
  if (badRoot) throw new Refused(`a temp folder or worktree root may not be a drive root: ${badRoot}`);
  const place = placeOf(dir, temps, roots);
  if (!place) throw new Refused(`not under %TEMP%\\hq-* (${temps.map((t) => path.join(t, 'hq-*')).join(', ')}) or a worktree root (${roots.join(', ')}): ${dir}`);
  let st;
  try { st = fs.lstatSync(dir); } catch { throw new Refused(`not found: ${dir}`); }
  if (st.isSymbolicLink()) throw new Refused(`is a junction or symlink, not a folder; nothing is deleted through a link: ${dir}`);
  if (st.isFile()) return checkFile(dir, place, roots);
  if (!st.isDirectory()) throw new Refused(`not a folder: ${dir}`);
  // a junction higher up (a scratch folder linked somewhere else) could point the path anywhere
  const realDir = real(dir);
  if (!realDir) throw new Refused(`cannot resolve the real path of ${dir}: nothing changed`);
  const rp = placeOf(realDir, withReal(temps), withReal(roots));
  const same = rp && rp.kind === place.kind && (place.kind !== 'temp' || rp.name === place.name);
  if (!same) throw new Refused(`resolves to ${realDir} through a junction or symlink, outside ${place.kind === 'temp' ? place.top : 'every worktree root'}: ${dir}`);
  const plan = scan(dir);
  if (place.kind === 'worktree' && plan.gits.length) throw new Refused(`holds a git worktree or repo (${plan.gits[0]}); remove worktrees with node tools\\worktree-clean.mjs <worktree>: ${dir}`);
  return { dir, realDir, place, ...plan };
}

// one plain file strictly inside a worktree root, never one in a worktree or repo (those go with their worktree).
function checkFile(file, place, roots) {
  if (place.kind !== 'worktree') throw new Refused(`not a folder (a single file is accepted only under a worktree root): ${file}`);
  const realFile = real(file);
  if (!realFile) throw new Refused(`cannot resolve the real path of ${file}: nothing changed`);
  const rp = placeOf(realFile, [], withReal(roots));
  if (!rp || rp.kind !== 'worktree') throw new Refused(`resolves to ${realFile} through a junction or symlink, outside every worktree root: ${file}`);
  for (let d = path.dirname(file); strictlyInside(d, place.root); d = path.dirname(d)) {
    let git = null;
    try { fs.lstatSync(path.join(d, '.git')); git = path.join(d, '.git'); } catch {}
    if (git) throw new Refused(`is inside a git worktree or repo (${git}); remove worktrees with node tools\\worktree-clean.mjs <worktree>: ${file}`);
  }
  return { dir: file, realDir: realFile, place, file: true, links: [], files: [file], dirs: [], gits: [] };
}

const target = (p) => { try { return fs.readlinkSync(p); } catch { return '?'; } };
// Removes the link entry itself; the target and everything in it stay untouched.
export function unlinkLink(p) {
  if (!fs.lstatSync(p).isSymbolicLink()) throw new Error(`no longer a link, left alone: ${p}`);
  try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); }   // a folder junction or symlink: rmdir without options never recurses
}
function removeFile(f) {
  if (fs.lstatSync(f).isSymbolicLink()) return unlinkLink(f);
  try { fs.unlinkSync(f); } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    fs.chmodSync(f, 0o666);   // read-only files (git objects) need their read-only flag off first
    fs.unlinkSync(f);
  }
}

export function apply(plan, log = console.log) {
  if (plan.file) {
    const st = fs.lstatSync(plan.dir);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`no longer a plain file, left alone: ${plan.dir}`);
    if (!samePath(real(plan.dir) || plan.dir, plan.realDir)) throw new Error(`${plan.dir} no longer resolves to ${plan.realDir}: stopped`);
    removeFile(plan.dir);
    if (fs.existsSync(plan.dir)) throw new Error(`file still on disk: ${plan.dir}`);
    log('deleted 1 file(s), removed 0 folder(s)');
    return;
  }
  for (const l of plan.links) { const to = target(l); unlinkLink(l); log(`unlinked ${l} -> ${to}`); }
  // a fresh walk after the unlinks: no link may be left, so no delete below can reach through one
  const fresh = scan(plan.dir);
  if (fresh.links.length) throw new Error(`links still present, nothing deleted: ${fresh.links.join(', ')}`);
  const parents = new Map();
  const parentInside = (p) => {
    const d = path.dirname(p);
    if (!parents.has(d)) { const r = real(d); parents.set(d, !!r && insideOrAt(r, plan.realDir)); }
    return parents.get(d);
  };
  for (const f of fresh.files) {
    if (!parentInside(f)) throw new Error(`${f} no longer resolves inside ${plan.dir}: stopped`);
    removeFile(f);
  }
  for (const d of fresh.dirs) fs.rmdirSync(d);   // children before parents; rmdir never recurses
  if (fs.existsSync(plan.dir)) throw new Error(`folder still on disk: ${plan.dir}`);
  log(`deleted ${fresh.files.length} file(s), removed ${fresh.dirs.length} folder(s)`);
}

function main(argv) {
  const doApply = argv.includes('--apply');
  const rest = argv.filter((a) => a !== '--apply');
  if (rest.length !== 1 || rest[0].startsWith('--')) throw new Refused(USAGE);
  const plan = check(rest[0]);
  if (doApply && insideOrAt(process.cwd(), plan.dir)) throw new Refused(`run it from outside the folder (current folder ${process.cwd()} is inside it)`);
  console.log(`scratch ${plan.file ? 'file' : 'folder'} ${plan.dir} (${plan.place.kind === 'temp' ? `in ${plan.place.top}` : `inside the worktree root ${plan.place.root}`})`);
  if (!doApply && plan.file) {
    console.log(`would delete 1 file:\n  file   ${plan.dir}`);
    console.log('dry run: nothing changed. Run again with --apply to do it.');
    return;
  }
  if (!doApply) {
    console.log(plan.links.length ? `would unlink ${plan.links.length} link(s) first, never touching their targets:` : 'no junctions or symlinks to unlink');
    for (const l of plan.links) console.log(`  ${l} -> ${target(l)}`);
    console.log(`then would delete ${plan.files.length} file(s) and remove ${plan.dirs.length} folder(s), children first:`);
    const all = [...plan.files.map((f) => `  file   ${f}`), ...plan.dirs.map((d) => `  folder ${d}`)];
    for (const line of all.slice(0, LIST_MAX)) console.log(line);
    if (all.length > LIST_MAX) console.log(`  ... and ${all.length - LIST_MAX} more`);
    console.log('dry run: nothing changed. Run again with --apply to do it.');
    return;
  }
  apply(plan);
  console.log(`removed ${plan.dir}`);
}

if (process.argv[1] && samePath(process.argv[1], fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e instanceof Refused ? `refused: ${e.message}` : `error: ${e.message}`); process.exitCode = 1; }
}
