// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A part's own tests and docs. A part whose change makes a test outside its files stale would otherwise stop to ask for
// a grant and wait at the revise limit. A part may edit,
// without a grant, the test files suite-map maps to its owned files and the docs/api page of a module it owns; a
// SECURITY suite stays grant-only, and the critic sends back any test made weaker.
//   SECURITY_SUITES                  string[] (sorted): the guard suites (every suite suite-map's TABLE maps to
//                                    tools/lib/guard.mjs, and every tests/guard*.mjs, so a new one is grant-only at once)
//   isSecuritySuite(file, opts)      true for a SECURITY suite (repo-relative or absolute inside this repo, any case)
//   ownTestsAndDocs(partFiles, opts) { tests, docs }: tests = suitesFor(partFiles) without the SECURITY suites (a core or
//                                    unknown file maps to the full list, as the part's Tests line says); docs = the
//                                    docs/api/<name>.md pages that exist for the owned tools/ modules (the module's name,
//                                    else its name up to a hyphen, and the page of its tools/lib/<folder>/), without a page a
//                                    SECURITY suite reads (docs/api/guard.md)
//   mayEditWithoutGrant(partFiles, file, opts)   true for an owned file (or one under an owned folder: the plan's own
//                                    grant) and for one of ownTestsAndDocs; false otherwise
//   ownsPath(partFiles, file, opts)  true for an owned file or one under an owned folder (the triage rule leaves those to
//                                    the rules that answer for owned files)
//   ownFilesLine(task, part)         the worker prompt line that names them ('' outside this code repo, for a part
//                                    that owns no files, or when there is nothing beyond its files)
//   CRITIC_TESTS_LINE                the critic prompt line: review every test change; REVISE a test made weaker
// opts: { root } (default this checkout). Reads only the tests folder (once, at load) and which docs/api pages exist.
// No module of this build imports this one: the run prompts come from tools/lib/strategy/run-prompt.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABLE, suitesFor, repoPath, codeRootOf } from './flow/suite-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const low = (f) => String(f ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').toLowerCase();

// Read from suite-map's TABLE and the tests folder.
export const SECURITY_SUITES = Object.freeze((() => {
  const out = new Set();
  for (const [key, suites] of TABLE) if (key === 'tools/lib/guard.mjs' && Array.isArray(suites)) for (const s of suites) out.add(s);
  let names = [];
  try { names = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs')); } catch {}
  for (const f of names) if (/^guard/i.test(f)) out.add(`tests/${f}`);
  return [...out].sort();
})());
const SECURITY = new Set(SECURITY_SUITES.map(low));
const rel = (f, root) => low(repoPath(f, { root, cwd: root }));
export const isSecuritySuite = (file, { root = ROOT } = {}) => SECURITY.has(rel(file, root));

// The docs/api pages of an owned tools/ module (or tools/lib/<folder>/): its name, else its name up to a hyphen
// (needs-you-answered -> needs-you), and its folder's page when there is one.
const FOLDER_PAGE = { sched: 'scheduler' };
function docsOf(f, root) {
  const p = low(f);
  const m = /^tools\/(?:lib\/)?(?:([\w-]+)\/)?([\w.-]+?)(?:\.(?:mjs|js|cjs))?\/?$/.exec(p);
  if (!m || !(p.endsWith('/') || /\.(mjs|js|cjs)$/.test(p))) return [];
  const [, folder, name] = m;
  const has = (n) => fs.existsSync(path.join(root, 'docs', 'api', `${n}.md`));
  const out = [];
  const parts = name.split('-');
  for (let k = parts.length; k >= 1; k--) { const n = parts.slice(0, k).join('-'); if (has(n)) { out.push(n); break; } }
  if (folder && folder !== 'api') for (const n of [folder, FOLDER_PAGE[folder]]) if (n && has(n)) out.push(n);
  return out.map((n) => `docs/api/${n}.md`);
}
const owned = (partFiles) => (Array.isArray(partFiles) ? partFiles : []).map(String).filter((f) => f.trim() && !/^released-hold:/.test(f));
export function ownTestsAndDocs(partFiles, { root = ROOT } = {}) {
  const files = owned(partFiles);
  if (!files.length) return { tests: [], docs: [] };
  const tests = suitesFor(files, { root, cwd: root }).filter((s) => !isSecuritySuite(s, { root }));
  const docs = new Set();
  for (const f of files) for (const d of docsOf(rel(f, root), root)) if (!suitesFor([d], { root, cwd: root }).some((s) => isSecuritySuite(s, { root }))) docs.add(d);
  return { tests, docs: [...docs].sort() };
}
const ownsFile = (files, p) => files.some((o) => { const k = low(o); return p === k.replace(/\/+$/, '') || (k.endsWith('/') && p.startsWith(k)); });
const ownedKeys = (partFiles, root) => owned(partFiles).map((f) => { const k = rel(f, root).replace(/\/+$/, ''); return /[\\/]$/.test(f.trim()) ? `${k}/` : k; });
// an owned file, or one under an owned folder
export const ownsPath = (partFiles, file, { root = ROOT } = {}) => { const p = rel(file, root); return !!p && ownsFile(ownedKeys(partFiles, root), p); };
export function mayEditWithoutGrant(partFiles, file, { root = ROOT } = {}) {
  const p = rel(file, root);
  const files = ownedKeys(partFiles, root);
  if (!p || !files.length) return false;
  if (ownsFile(files, p)) return true;
  const { tests, docs } = ownTestsAndDocs(partFiles, { root });
  return [...tests, ...docs].some((x) => low(x) === p);
}

// ---------- prompts (dispatch.mjs) ----------
const SECURITY_WORDS = 'the guard suites';
export function ownFilesLine(task, part) {
  if (!part || !codeRootOf(task, part)) return '';
  const files = owned(part.files);
  if (!files.length) return '';
  const mine = ownedKeys(files, ROOT);
  const { tests, docs } = ownTestsAndDocs(files);
  const extra = [...tests, ...docs].filter((x) => !ownsFile(mine, low(x)));
  const sec = suitesFor(files, { root: ROOT, cwd: ROOT }).filter((s) => isSecuritySuite(s));
  if (!extra.length && !sec.length) return '';
  const lines = [];
  if (extra.length) lines.push(`Own tests and docs: besides your files you may edit, without a grant, the tests suite-map maps to them and the docs/api pages of your modules: ${extra.join(', ')}. Change a test only where your own change made it stale and never make one weaker (an assertion removed, loosened or skipped): the critic sends that back.`);
  lines.push(`A SECURITY suite (${SECURITY_WORDS})${sec.length ? `, here ${sec.join(', ')},` : ''} still needs a grant: ask for it in a NEEDS YOU: line.`);
  return lines.join(' ');
}
export const CRITIC_TESTS_LINE = 'Test changes: review every change to a test file in this work. A test made weaker (an assertion removed, loosened or skipped, a case deleted, a check that can no longer fail) is REVISE, whatever else passes. A part may edit the tests suite-map maps to its own files without a grant, but a SECURITY suite (the guard suites) outside its files needs the user\'s grant: changed without one named in the report, it is REVISE too.';
