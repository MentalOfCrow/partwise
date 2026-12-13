// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Project registry lookup: a registered project id, or a folder, to the registry entry and its root folder.
//   resolveProject(arg, env)   { project, root } for a registry id (any case) or for a folder that is the root of a
//                              registry entry; { project: null, root } for any other folder that exists; null when
//                              arg is empty, unknown and not a folder.
// The registry is <env>/context/projects.json, { projects: [{ id, name, root }] }. A relative root is read against
// config.mjs PROJECTS_ROOT (the projects root), whatever env is, so a scratch state folder still finds real roots.
// Reads that one file and the folder's existence; writes nothing; a missing or broken registry means no entries.
import fs from 'node:fs';
import path from 'node:path';
import { ENV, PROJECTS_ROOT } from '../config.mjs';

const str = (v) => (typeof v === 'string' ? v : '');
const lower = (p) => path.resolve(p).toLowerCase();

function entries(env) {
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(env, 'context', 'projects.json'), 'utf8')); } catch { reg = null; }
  return Array.isArray(reg?.projects) ? reg.projects.filter((p) => p && typeof p === 'object' && !Array.isArray(p)) : [];
}
const rootOf = (p) => {
  const r = str(p.root);
  return path.resolve(path.isAbsolute(r) ? r : path.join(PROJECTS_ROOT, r));
};

export function resolveProject(arg, env = ENV) {
  const key = str(arg).trim();
  if (!key) return null;
  const projects = entries(env);
  const byId = projects.find((p) => str(p.id).toLowerCase() === key.toLowerCase());
  if (byId) return { project: byId, root: rootOf(byId) };
  const want = lower(key);
  const byRoot = projects.find((p) => str(p.root) && lower(rootOf(p)) === want);
  if (byRoot) return { project: byRoot, root: rootOf(byRoot) };
  try { if (fs.statSync(key).isDirectory()) return { project: null, root: path.resolve(key) }; } catch { /* not a folder */ }
  return null;
}
