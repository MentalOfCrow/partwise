// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A ref's sha from a repo's own files, with no git process, so reading a ref needs no git timer. Leaf module: node
// built-ins only, so dispatch.mjs and land.mjs both read it without an import cycle.
//   refFromFiles(repo, ref)  the sha git resolves ref to in repo's files backend: the loose ref file, else its packed-refs
//                        line; a short name tries refs/<n>, refs/tags/<n>, refs/heads/<n>, refs/remotes/<n> and
//                        refs/remotes/<n>/HEAD in rev-parse's order (the first that exists wins, as in git). '' when there
//                        is no such ref; undefined when the files cannot tell: no .git folder (a worktree's .git file), a
//                        reftable or commondir, a $GIT_DIR/<n> file (HEAD, FETCH_HEAD and the like), a symbolic ref, a tag
//                        (git peels it), a name git might read otherwise (@{, .., a .lock), a file that does not read or
//                        is empty. Callers run git then. The sha is not checked to be a commit here.
//   headBranch(repo)     the branch .git/HEAD names ('main' for "ref: refs/heads/main"), or null (detached, a .git file,
//                        unreadable): what `git symbolic-ref --quiet --short HEAD` prints
//   steadyGraph(repo)    true when git's ancestry answers for two shas can never change there: a .git folder with no
//                        shallow file, no info/grafts and no refs/replace/ ref (loose or packed)
//   originHeadBranch(repo)   the branch origin's HEAD names, as
//                        `git symbolic-ref --short refs/remotes/origin/HEAD` minus "origin/"; '' when git fails there;
//                        undefined when the files cannot tell
//   worktreeHead(repo, gitdir)  { branch, sha } of a checkout from its HEAD file and repo's refs, as
//                        `git rev-parse --abbrev-ref HEAD` and `git rev-parse HEAD`; undefined when the files cannot tell
//   refsUnder(repo, prefixes)   Map of ref name -> sha for every ref under the prefixes, in name order, as
//                        `git for-each-ref --format='%(objectname) %(refname)' <prefixes>`; undefined when the files
//                        cannot tell
// Nothing is kept by these three: every call reads the files, so a moved ref or a branch switch shows on the next call.
// packed-refs is parsed once per identity and time of the file (ino, mtime in ns, size); a loose ref is read each call
// (git rewrites one through a lock file and a rename, so a read sees the old or the new sha, as git would).
import fs from 'node:fs';
import path from 'node:path';

const SHA1_RE = /^[0-9a-f]{40}$/;
const REF_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PACKED = new Map();   // git dir -> { st, refs }
const PACKED_MAX = 200;
export const statOf = (p) => { try { const s = fs.statSync(p, { bigint: true }); return `${s.ino}:${s.mtimeNs}:${s.size}`; } catch (e) { return e?.code === 'ENOENT' ? '-' : null; } };
export const gitDirOf = (repo) => { const gd = path.join(String(repo || ''), '.git'); try { return fs.statSync(gd).isDirectory() ? gd : null; } catch { return null; } };
// packed-refs as ref -> { sha, peeled } (peeled: a ^ line follows it, an annotated tag); refs.replace: it lists a
// refs/replace/ ref; null when it does not read
function packedOf(gd) {
  const f = path.join(gd, 'packed-refs'), st = statOf(f);
  if (st === null) return null;
  const c = PACKED.get(gd);
  if (c?.st === st) return c.refs;
  const refs = new Map();
  if (st !== '-') {
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch { return null; }
    let last = null;
    for (const l of text.split(/\r?\n/)) {
      if (!l || l.startsWith('#')) continue;
      if (l.startsWith('^')) { if (last) last.peeled = true; continue; }
      last = l.length > 41 && l[40] === ' ' && SHA1_RE.test(l.slice(0, 40)) ? { sha: l.slice(0, 40), peeled: false } : null;
      if (last) refs.set(l.slice(41), last);
    }
  }
  refs.replace = [...refs.keys()].some((r) => r.startsWith('refs/replace/'));
  if (PACKED.size >= PACKED_MAX) PACKED.clear();
  PACKED.set(gd, { st, refs });
  return refs;
}
// a loose ref file's text: '' when there is none, null when it does not read or is empty (git calls that a broken ref)
function looseOf(gd, ref) {
  try { return fs.readFileSync(path.join(gd, ...ref.split('/')), 'utf8').trim() || null; }
  catch (e) { return ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e?.code) ? '' : null; }
}
export function refFromFiles(repo, ref) {
  const name = String(ref || '');
  if (!REF_NAME_RE.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock') || name.includes('@{')) return undefined;
  const gd = gitDirOf(repo);
  if (!gd || statOf(path.join(gd, 'reftable')) !== '-' || statOf(path.join(gd, 'commondir')) !== '-') return undefined;
  if (!name.startsWith('refs/') && statOf(path.join(gd, name)) !== '-') return undefined;   // HEAD, FETCH_HEAD and the like: git's first rule
  const packed = packedOf(gd);
  if (!packed) return undefined;
  for (const c of name.startsWith('refs/') ? [name] : [`refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`]) {
    const l = looseOf(gd, c);
    if (l === null) return undefined;
    const p = l ? null : packed.get(c);
    if (!l && !p) continue;
    if (c.startsWith('refs/tags/') || (l && !SHA1_RE.test(l)) || p?.peeled) return undefined;   // a tag or a symbolic ref: git decides
    return l || p.sha;
  }
  return '';
}
// true when git's shortest name for the ref `own` is `short`, whatever core.warnAmbiguousRefs says: no other
// rev-parse rule answers to short (a $GIT_DIR/<short> file in any of dirs, refs/<short>, refs/tags/<short>,
// refs/heads/<short>, refs/remotes/<short>, refs/remotes/<short>/HEAD, loose or packed). false when one does or the
// files cannot tell: the caller asks git.
function shortIs(gd, short, own, dirs = [gd]) {
  if (!REF_NAME_RE.test(short) || short.includes('..') || short.includes('//') || short.endsWith('/') || short.endsWith('.lock') || short.includes('@{')) return false;
  for (const d of dirs) if (statOf(path.join(d, ...short.split('/'))) !== '-') return false;
  const packed = packedOf(gd);
  if (!packed) return false;
  for (const c of [`refs/${short}`, `refs/tags/${short}`, `refs/heads/${short}`, `refs/remotes/${short}`, `refs/remotes/${short}/HEAD`]) {
    if (c === own) continue;
    if (looseOf(gd, c) !== '' || packed.has(c)) return false;
  }
  return true;
}
const filesBackend = (gd) => !!gd && statOf(path.join(gd, 'reftable')) === '-' && statOf(path.join(gd, 'commondir')) === '-';
// the branch origin's HEAD names, what `git symbolic-ref --short refs/remotes/origin/HEAD` prints minus its
// "origin/": 'main' for a refs/remotes/origin/HEAD file "ref: refs/remotes/origin/main"; '' when git fails there (no
// such file, or one holding a sha: not a symbolic ref); undefined when the files cannot tell (no .git folder, a
// reftable or commondir, a file that does not read, a symbolic ref to anywhere else, or a short name git would lengthen)
export function originHeadBranch(repo) {
  const gd = gitDirOf(repo);
  if (!filesBackend(gd)) return undefined;
  const l = looseOf(gd, 'refs/remotes/origin/HEAD');
  if (l === null) return undefined;
  if (l === '' || SHA1_RE.test(l)) return '';
  const m = /^ref: (refs\/remotes\/origin\/(\S+))$/.exec(l);
  return m && shortIs(gd, `origin/${m[2]}`, m[1]) ? m[2] : undefined;
}
// { branch, sha } of the checkout whose git folder is gitdir (repo's own .git, or its .git/worktrees/<name>):
// what `git rev-parse --abbrev-ref HEAD` and `git rev-parse HEAD` print there ('HEAD' and the sha when detached).
// undefined when the files cannot tell: HEAD does not read or names no refs/heads/ branch, the branch has no sha in the
// files (unborn, symbolic), or its short name is not the only rule that answers. Callers run git then, as before.
export function worktreeHead(repo, gitdir) {
  const gd = gitDirOf(repo);
  if (!filesBackend(gd) || !gitdir) return undefined;
  let t; try { t = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').trim(); } catch { return undefined; }
  if (SHA1_RE.test(t)) return { branch: 'HEAD', sha: t };
  const m = /^ref: (refs\/heads\/(\S+))$/.exec(t);
  if (!m) return undefined;
  const sha = refFromFiles(repo, m[1]);
  if (!sha || !shortIs(gd, m[2], m[1], [...new Set([gd, path.resolve(gitdir)])])) return undefined;
  return { branch: m[2], sha };
}
// every ref under the prefixes ('refs/heads/', 'refs/remotes/origin/') as a Map of ref name -> sha in ref
// name order: what `git for-each-ref --format='%(objectname) %(refname)' <prefixes>` lists. Loose ref files first (a
// symbolic one, as refs/remotes/origin/HEAD, resolves through refFromFiles), then the packed-refs lines no loose file
// covers. Nothing is kept: the files are read on every call. undefined when the files cannot tell (no .git folder, a
// reftable or commondir, a file or folder that does not read, a loose ref that is neither a sha nor a symbolic ref
// with a sha behind it, a name git would refuse): the caller runs git, as before.
export function refsUnder(repo, prefixes) {
  const gd = gitDirOf(repo);
  if (!filesBackend(gd)) return undefined;
  const packed = packedOf(gd);
  if (!packed) return undefined;
  const found = new Map();
  const walk = (rel) => {
    let ents;
    try { ents = fs.readdirSync(path.join(gd, ...rel.split('/')), { withFileTypes: true }); } catch (e) { return e?.code === 'ENOENT'; }
    for (const e of ents) {
      const name = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (!walk(name)) return false; continue; }
      if (e.name.endsWith('.lock')) continue;   // a ref being written: git lists the ref itself, old or new
      if (!e.isFile() || !REF_NAME_RE.test(name)) return false;
      const l = looseOf(gd, name);
      if (!l) { if (l === null) return false; continue; }   // gone since the listing: git would not list it either
      if (SHA1_RE.test(l)) { found.set(name, l); continue; }
      const m = /^ref: (refs\/\S+)$/.exec(l), sha = m ? refFromFiles(repo, m[1]) : undefined;
      if (!sha) return false;   // a symbolic ref with no sha behind it (git skips a dangling one, with a warning) or one the files cannot tell
      found.set(name, sha);
    }
    return true;
  };
  for (const p of prefixes) {
    const rel = String(p).replace(/\/+$/, '');
    if (!/^refs\/[A-Za-z0-9._/-]+$/.test(rel) || rel.includes('..') || !walk(rel)) return undefined;
    for (const [name, v] of packed) if (name.startsWith(`${rel}/`) && !found.has(name)) { if (v.peeled) return undefined; found.set(name, v.sha); }
  }
  return new Map([...found].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}
export function headBranch(repo) {
  const gd = gitDirOf(repo);
  if (!gd) return null;
  let t; try { t = fs.readFileSync(path.join(gd, 'HEAD'), 'utf8').trim(); } catch { return null; }
  const m = /^ref: refs\/heads\/(\S+)$/.exec(t);
  return m ? m[1] : null;
}
export function steadyGraph(repo) {
  const gd = gitDirOf(repo);
  if (!gd || statOf(path.join(gd, 'shallow')) !== '-' || statOf(path.join(gd, 'info', 'grafts')) !== '-') return false;
  try { if (fs.readdirSync(path.join(gd, 'refs', 'replace')).length) return false; } catch (e) { if (e?.code !== 'ENOENT') return false; }
  const packed = packedOf(gd);
  return !!packed && !packed.replace;
}
export const _internals = { clear: () => PACKED.clear() };
