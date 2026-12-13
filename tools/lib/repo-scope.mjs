// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Repo scope. Why: a task filed on one repo whose request also names pages of a second repo can cut a worktree of that
// second repo in a later part, and the guard denies its writes outside the task's repo and pauses it. The rule "code in
// a second repo is a task of its own" was one line of PLANNER_SYSTEM, and
// nothing checked the request, the plan or the part for another repo. This module finds the other registered repos a
// request names. dispatch.mjs then tells the planner to plan only the task's own repo and put the rest in the plan's notes
// for main, gives main one thread line and one info event, and tells every part that may commit that its own repo is the
// only repo it changes.
//
//   reposNamed(text, ownRoot, registry)  PURE (reads no file, runs no git) -> { own, others }. registry: [{ id, name, root,
//                              rel }], root absolute, rel the registry's root as written (relative to <home>
//                              unless absolute). own: the entry whose root equals or contains ownRoot (any case, either
//                              slash; the deepest root when two do), else null. others: the other entries the text names,
//                              in registry order, each once; [] when own is null (a folder no registry entry holds). A
//                              repo counts as named when the text holds one of these, in any case, as a whole word or
//                              phrase (no letter or digit right before or after it):
//                              (a) its registry id, when the id has 4 or more characters (so "hq", which nearly every
//                                  brief says, never counts alone);
//                              (b) its folder name, the last folder of its root ("Project E portal"); a folder name under
//                                  4 characters (Project C's "web") counts only after its parent folder:
//                                  "Project C web", "Project C/web" or "Project C\web";
//                              (c) a path inside it: its absolute root or its rel, written with either slash, followed by
//                                  a slash or a backslash.
//                              A space in a name matches any run of white space, and a slash in a path either slash.
//   registryRepos(env = ENV)   -> [{ id, name, root, rel }]: every project of <env>\context\projects.json with repo true,
//                              its root resolved through flow/projects.mjs resolveProject(id, env) (a relative root resolves
//                              against config.mjs PROJECTS_ROOT, the real projects root, whatever env is); name falls
//                              back to the id; an entry without an id or a root is left out, and so is a second entry
//                              with an id already taken. [] when the registry is missing or unreadable; never throws
//   repoScopeOf(text, cwd, { env } = {})  -> null or { own: { id, name }, others: [{ id, name }] }: registryRepos, then
//                              reposNamed; null when others is empty or anything throws
//   plannerLine(scope)         the planner system line: plan only the task's own repo, the rest in the plan's notes
//   mainLine(scope)            the task's thread line for main ("For main: ...")
//   eventText(taskId, scope)   the text of the repo-scope info event
//                              The three name the repos by their registry display names (name); a list reads "A",
//                              "A and B" or "A, B and C". Each gives '' for a scope with no own repo or no others
//   PART_REPO_LINE             the part line: the task's own repo is the only repo a part changes
//   NOTES_PREFIX               "Planner notes for main: ", the start of the thread line for a plan's notes
// dispatch.mjs hooks in (a line or two each): createTask (fleet tasks only: task.repoScope, one "For main:" thread line,
// one repo-scope info event once the task folder exists), plannerSystem (the planner line after today's lines),
// SCHEMA_PLAN and startPlan (a plan's optional notes, one line of at most 1500 characters, in plan.json and one thread
// line) and workerSystem (the part line for every part that is not read-only). Imports node:fs, node:path, config.mjs and
// flow/projects.mjs (the registry lookup), never dispatch.mjs. Importing it runs nothing; nothing here writes a
// file or runs git.
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from './config.mjs';
import { resolveProject } from './flow/projects.mjs';

export const PART_REPO_LINE = 'The task\'s own repo is the only repo this part changes, in its own worktree: cut no worktree in any other repo, and put a change another repo needs in your final report as a task for main (the repo, the files and the change).';
export const NOTES_PREFIX = 'Planner notes for main: ';

const MIN_CHARS = 4;   // rules (a) and (b): an id or a folder name shorter than this never counts alone
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const chars = (s) => Array.from(s).length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEP = '[\\\\/]';
// a name or a path as a pattern: each run of white space matches any run, each run of slashes either slash (one or
// more), the rest is literal
const pat = (s) => s.split(/([\\/]+|\s+)/).map((t, i) => (i % 2 ? (/^\s/.test(t) ? '\\s+' : `${SEP}+`) : esc(t))).join('');
const BEFORE = '(?<![\\p{L}\\p{N}])', AFTER = '(?![\\p{L}\\p{N}])';   // no letter or digit right before or after
// a path for comparing: either slash, no trailing slash, lower case (string work only: no file, no process folder)
const norm = (p) => { const s = str(p); return s ? path.win32.normalize(s).replace(/\\+$/, '').toLowerCase() : ''; };
const folders = (p) => str(p).split(/[\\/]+/).filter(Boolean);
const nameOf = (e) => str(e?.name) || str(e?.id);
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// the patterns that name one registry entry: (a) its id, (b) its folder name, (c) a path inside its root or rel
function namesOf(e) {
  const out = [];
  const id = str(e.id);
  if (chars(id) >= MIN_CHARS) out.push(new RegExp(`${BEFORE}${esc(id)}${AFTER}`, 'iu'));
  const dirs = folders(e.root), last = dirs.at(-1) || '';
  if (chars(last) >= MIN_CHARS) out.push(new RegExp(`${BEFORE}${pat(last)}${AFTER}`, 'iu'));
  else if (last && dirs.length >= 2) out.push(new RegExp(`${BEFORE}${pat(dirs.at(-2))}(?:\\s+|${SEP}+)${pat(last)}${AFTER}`, 'iu'));
  const paths = [...new Set([str(e.root), str(e.rel)].map((p) => p.replace(/[\\/]+$/, '')).filter(Boolean))];
  if (paths.length) out.push(new RegExp(`${BEFORE}(?:${paths.map(pat).join('|')})${SEP}`, 'iu'));
  return out;
}

// PURE: no file read, no git, no process folder
export function reposNamed(text, ownRoot, registry) {
  const entries = (Array.isArray(registry) ? registry : []).filter((e) => isObj(e) && norm(e.root));
  const want = norm(ownRoot);
  let own = null, depth = -1;
  if (want) for (const e of entries) {
    const r = norm(e.root);
    if ((want === r || want.startsWith(r + '\\')) && r.length > depth) { own = e; depth = r.length; }
  }
  if (!own) return { own: null, others: [] };
  const words = typeof text === 'string' ? text : '';
  const seen = new Set([norm(own.root)]), ids = new Set([str(own.id).toLowerCase()].filter(Boolean)), others = [];
  for (const e of entries) {
    const r = norm(e.root), id = str(e.id).toLowerCase();
    if (seen.has(r) || (id && ids.has(id))) continue;
    if (!words || !namesOf(e).some((re) => re.test(words))) continue;
    seen.add(r); if (id) ids.add(id);
    others.push(e);
  }
  return { own, others };
}

export function registryRepos(env = ENV) {
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(env, 'context', 'projects.json'), 'utf8'));
    const out = [];
    for (const p of Array.isArray(reg?.projects) ? reg.projects : []) {
      if (!isObj(p) || p.repo !== true) continue;
      const id = str(p.id), rel = str(p.root);
      if (!id || !rel || out.some((o) => o.id.toLowerCase() === id.toLowerCase())) continue;
      let found = null;
      try { found = resolveProject(id, env); } catch {}
      if (!found?.project || !found.root || str(found.project.root) !== rel) continue;
      out.push({ id, name: str(p.name) || id, root: found.root, rel });
    }
    return out;
  } catch { return []; }
}

export function repoScopeOf(text, cwd, opts = {}) {
  try {
    const env = isObj(opts) && opts.env ? opts.env : ENV;
    const { own, others } = reposNamed(text, cwd, registryRepos(env));
    if (!own || !others.length) return null;
    const one = (e) => ({ id: str(e.id), name: nameOf(e) });
    return { own: one(own), others: others.map(one) };
  } catch { return null; }
}

// the display names of a scope: { own, others } ('' and [] when it has no own repo or no others)
function namesIn(scope) {
  const own = isObj(scope) ? nameOf(scope.own) : '';
  const others = own && Array.isArray(scope.others) ? scope.others.map(nameOf).filter(Boolean) : [];
  return { own, others: list(others) };
}
export function plannerLine(scope) {
  const { own, others } = namesIn(scope);
  return own && others ? `This request also names ${others} besides this task's own repo, ${own}: plan parts that change only ${own}, and list the work any other repo needs in the plan's notes for main, as a task of its own on that repo.` : '';
}
export function mainLine(scope) {
  const { own, others } = namesIn(scope);
  return own && others ? `For main: this request also names ${others}. Partwise plans this task in ${own} only; each change another repo needs is a task of its own for main to file on that repo (the planner's notes say what, if it found any).` : '';
}
export function eventText(taskId, scope) {
  const { own, others } = namesIn(scope);
  return own && others ? `Task ${String(taskId ?? '')} also names ${others}: its planner plans only ${own}, and main has one line to file the rest` : '';
}
