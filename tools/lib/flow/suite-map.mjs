// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Which test suites cover a changed file, from a path table. own-files.mjs reads it twice: the tests a part may edit
// without a grant are the suites its own files map to, and the suites the table gives tools/lib/guard.mjs are SECURITY
// suites, which stay grant-only.
//   TABLE                       frozen [key, suites] rows. key: a repo-relative path, or a folder ending in '/' that
//                               covers every path under it. suites: tests/<folder>/<name>.mjs paths, or FULL (not a
//                               list) for a core file. The table only narrows where a module has suites of its own; a
//                               file it does not name runs the full list, the safe side.
//   suitesFor(files, { root, cwd })   the suites to run, no repeats, sorted as in the full list. Each file brings the
//                               suites of every row whose key fits it; a changed test file brings itself; notes at the
//                               top level (*.md, *.txt) bring nothing. A core file, or one the table does not know,
//                               brings the full list on top of what the rest bring. Empty input, or input that maps
//                               to nothing, gives [].
//   repoPath(f, { root, cwd })  the form of a path that the table keys use: relative to the repo, with forward slashes,
//                               without ./ or a leading slash. Absolute paths under root (or cwd) become relative;
//                               anything outside both is kept absolute and therefore matches no key.
//   codeRootOf(task, part)      the Partwise checkout a part works in (the repo of its folder, else its worktree), or
//                               null.
// The full list is every .mjs file in every folder under tests/ but lib/ (helpers) and fixtures/ (data): the files npm
// test runs (tests/lib/run-all.mjs), read once at load. Reads that folder once and, in codeRootOf, whether a folder holds
// .git, tools/hq.mjs, tools/lib/dispatch.mjs and tests/; writes nothing; starts no process.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const t = (...names) => names.map((n) => `tests/${n}.mjs`);
const FULL = Symbol('full');
const NOT_SUITES = new Set(['lib', 'fixtures']);

function listSuites(root) {
  const out = [];
  let folders = [];
  try { folders = fs.readdirSync(path.join(root, 'tests'), { withFileTypes: true }).filter((d) => d.isDirectory() && !NOT_SUITES.has(d.name)).map((d) => d.name).sort(); } catch { return out; }
  for (const f of folders) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, 'tests', f), { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.mjs')).map((d) => d.name).sort(); } catch { continue; }
    for (const n of names) out.push(`tests/${f}/${n}`);
  }
  return out;
}
const FULL_SUITES = Object.freeze(listSuites(ROOT));

// every tests/guard suite, read at load so a new guard suite can never be left out (it went stale three times)
const GUARD = Object.freeze(t(...fs.readdirSync(path.join(ROOT, 'tests', 'guard')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `guard/${f.slice(0, -4)}`)));
const LAND = t('land/drop-ins', 'land/gate', 'land/held-part', 'land/target', 'land/trial');
const UI = t('ui/markdown', 'ui/streamer-mode', 'ui/streamer-swap', 'ui/ui-live', 'ui/ui-polish', 'ui/ui-routes', 'ui/ui-vendor-names');

export const TABLE = Object.freeze([
  // core: everything leans on these, so a change runs the full list
  ['tools/hq.mjs', FULL], ['tools/lib/config.mjs', FULL], ['tools/lib/routing.mjs', FULL], ['tools/lib/dispatch.mjs', FULL],
  ['tools/lib/runner.mjs', FULL], ['tools/lib/mock-claude.mjs', FULL], ['tools/settings.template.json', FULL],
  ['bin/partwise.mjs', FULL], ['package.json', FULL], ['tests/lib/', FULL],
  // the guard: these suites are the SECURITY suites own-files.mjs reads; guard-end reads the hook's denial text
  ['tools/lib/guard.mjs', [...GUARD, ...t('flow/guard-end')]], ['tools/hooks/', [...GUARD, ...t('flow/guard-end')]],
  ['tools/lib/guard-lists.mjs', t('guard/guard-lists', 'guard/guard-hook')],
  ['tools/lib/guard-paths.mjs', t('guard/guard-paths', 'guard/guard-secret-paths', 'guard/guard-hook')],
  ['tools/lib/guard-secrets.mjs', t('guard/guard-secrets', 'guard/guard-secret-paths', 'guard/guard-hook')],
  ['tools/lib/guard-timeouts.mjs', t('guard/guard-timeouts', 'guard/guard-hook')],
  // landing
  ['tools/lib/land.mjs', LAND], ['tools/lib/lander-worktree.mjs', LAND], ['tests/land/harness.mjs', LAND],
  // the run flow modules, each with its own suite
  ['tools/lib/flow/claim-check.mjs', t('flow/claim-check')], ['tools/lib/run-hooks.mjs', t('core/run-hooks')],
  ['tools/lib/flow/guard-end.mjs', t('flow/guard-end')], ['tools/lib/flow/projects.mjs', t('flow/projects')],
  ['tools/lib/flow/seat-place.mjs', t('flow/seat-place')],
  ['tools/lib/flow/steward-drop.mjs', t('flow/steward-drop')],
  ['tools/lib/flow/suite-map.mjs', t('flow/suite-map')],
  // single modules with a suite of their own
  ['tools/lib/critic-class.mjs', t('core/critic-class')], ['tools/lib/critic-verdict.mjs', t('core/critic-verdict')],
  ['tools/lib/revise-limit.mjs', t('core/revise-limit')], ['tools/lib/strategy/run-prompt.mjs', t('core/run-prompt')],
  ['tools/lib/strategy/choose.mjs', t('core/strategy-choose')], ['tools/lib/notify.mjs', t('notify/notify')],
  ['tools/lib/budget.mjs', t('sched/budget')], ['tools/lib/safe-kill.mjs', t('server/safe-kill', 'server/cli')],
  ['tools/lib/git-failfast.mjs', t('server/git-failfast')], ['tools/lib/server-log.mjs', t('server/server-log')],
  ['tools/scratch-clean.mjs', t('server/scratch-clean')],
  // the dashboard and the docs
  ['dashboard/', UI], ['docs/', t('hygiene/doc-claims')],
]);

// a test file under tests/<folder>/ (not a helper or data) covers itself
const OWN_TEST = /^tests\/(?!lib\/|fixtures\/)[\w.-]+\/[\w.-]+\.mjs$/;
// a top-level note: no suite
const ROOT_NOTE = /^[^/]+\.(md|txt)$/i;

export function repoPath(f, { root = ROOT, cwd = process.cwd() } = {}) {
  let s = String(f ?? '').trim().replace(/^["']|["']$/g, '');
  if (!s) return '';
  if (path.isAbsolute(s)) {
    for (const base of [root, cwd]) {
      if (!base) continue;
      const rel = path.relative(path.resolve(base), path.resolve(s));
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { s = rel; break; }
    }
  }
  return s.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
}

const ORDER = (() => {
  const extra = [...new Set(TABLE.flatMap(([, s]) => (s === FULL ? [] : s)))].filter((s) => !FULL_SUITES.includes(s)).sort();
  return [...FULL_SUITES, ...extra];
})();
const ordered = (set) => [...set].sort((a, b) => (ORDER.indexOf(a) + 1 || 1e6) - (ORDER.indexOf(b) + 1 || 1e6) || a.localeCompare(b));

// the suites of one repo-relative path: a Set, FULL, or null when nothing knows it
function suitesOfPath(p) {
  if (!p || path.isAbsolute(p) || p.startsWith('../') || /^[a-z]:/i.test(p)) return null;
  const low = p.toLowerCase();
  let hit = false;
  const out = new Set();
  for (const [key, suites] of TABLE) {
    const k = key.toLowerCase();
    if (!(k.endsWith('/') ? low.startsWith(k) : low === k)) continue;
    if (suites === FULL) return FULL;
    hit = true;
    for (const s of suites) out.add(s);
  }
  if (OWN_TEST.test(p)) { hit = true; out.add(p); }
  if (ROOT_NOTE.test(p)) hit = true;
  return hit ? out : null;
}

export function suitesFor(files = [], opts = {}) {
  const out = new Set();
  let full = false;
  for (const f of Array.isArray(files) ? files : []) {
    const p = repoPath(f, opts);
    if (!p) continue;
    const s = suitesOfPath(p);
    if (s === null || s === FULL) { full = true; continue; }
    for (const x of s) out.add(x);
  }
  if (full) for (const x of FULL_SUITES) out.add(x);
  return ordered(out);
}

// walk up from dir until a .git entry turns up (folder in a clone, file in a linked worktree); null at the drive root
function repoRootOf(dir) {
  let cur = dir ? path.resolve(dir) : null;
  while (cur) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const up = path.dirname(cur);
    cur = up === cur ? null : up;
  }
  return null;
}
const isCodeRepo = (root) => !!root && ['tools/hq.mjs', 'tools/lib/dispatch.mjs', 'tests'].every((p) => fs.existsSync(path.join(root, p)));

export function codeRootOf(task, part) {
  if (!part || typeof part !== 'object') return null;
  const root = repoRootOf(part.cwd || task?.cwd || '');
  if (isCodeRepo(root)) return root;
  return typeof part.worktree === 'string' && part.worktree && isCodeRepo(part.worktree) ? path.resolve(part.worktree) : null;
}
