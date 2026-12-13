// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Streamer mode words route, mounted by the V2_AREAS hook in tools/hq.mjs as the area 'streamer' (handleApi with
// ctx = { port, token, log, send, env, dispatch, flag }); hq.mjs checks the page token on every /api/ path before it
// gets here.
//
//   GET /api/v2/streamer/words  -> 200 { words: KnownWords } (the shape in dashboard/lib/streamer.js), cache-control no-store
//   any other method there      -> 405 { error }
//   anything else under /api/v2/streamer/ -> false (not ours; hq.mjs answers 404)
//
// Loopback only: every path of this area answers 403 { error } with no words unless the socket address is 127.0.0.1 or
// ::1 (or ::ffff:127.0.0.1, the same client on a dual-stack socket). A client on the network never has one of those, so
// a --lan client is refused here even with the LAN token. Read-only: the route writes nothing and logs no word.
//
// The words are built at run time from your Partwise config (tools/lib/config.mjs), never from a file of words, and this
// file holds no real value. buildWords(cfg, { home, projectsRoot, stateDir }) is pure: it reads no file and no env.
//   groups.project  one entry per project in config order: its id, its name and its folder's last name, which share one
//                   label (Project A, B, C with no gap)
//   projects        the same words as one flat list
//   paths           each project's folder, the projects root, the state folder and the home folder
//   owner           your user folder's name (the home folder's own name, when it sits in a Users or home folder) and
//                   your display name (both read Owner)
// Left out on purpose: the default display name ('you') and any word under 4 characters, so plain UI text never turns
// into labels; a relative or root-only folder. Nothing comes from the worker list, the roles or any other list.
import path from 'node:path';
import { USER_CONFIG, HOME, PROJECTS_ROOT, ENV } from '../config.mjs';

export const ROUTE = '/api/v2/streamer/words';
export const AREA = '/api/v2/streamer';
export const LOOPBACK = Object.freeze(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const MIN_WORD = 4;
export const DEFAULT_NAME = 'you';
export const REFUSED = 'Streamer words are for the page on this machine only';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
// a word for a list: 4 or more characters, never the default display name
const wordOf = (v) => { const w = str(v); return w.length >= MIN_WORD && w.toLowerCase() !== DEFAULT_NAME ? w : ''; };
// an absolute folder below a drive or file system root, without its trailing separators
const folderOf = (v) => {
  const w = str(v);
  if (!w || !path.isAbsolute(w)) return '';
  const abs = path.resolve(w);
  return path.parse(abs).root === abs || abs.length < MIN_WORD ? '' : abs;
};
const lastName = (p) => (p ? path.basename(p) : '');
// the user folder's name: the home folder's own name when it sits in a Users or home folder (C:\Users\<name>,
// /Users/<name>, /home/<name>); '' for any other home folder (a test's scratch home, say), whose name is no user's
const USER_PARENTS = new Set(['users', 'home']);
const userFolderOf = (h) => (h && USER_PARENTS.has(lastName(path.dirname(h)).toLowerCase()) ? lastName(h) : '');
const pushNew = (list, w) => { if (w && !list.some((x) => x.toLowerCase() === w.toLowerCase())) list.push(w); };

/** True when the request came from this machine's own loopback. */
export function isLocal(req) {
  return LOOPBACK.includes(String(req?.socket?.remoteAddress || ''));
}

/**
 * KnownWords from a config object and its folders. cfg: { projects: [{ id, name, path }], displayName }; a project
 * path is relative to projectsRoot or absolute. Pure: no file, no env, no clock.
 * @param {{ projects?: unknown, displayName?: unknown }} cfg
 * @param {{ home?: string, projectsRoot?: string, stateDir?: string }} [dirs]
 * @returns {{ projects: string[], paths: string[], owner: string[], groups: { project: string[][] } }}
 */
export function buildWords(cfg, { home = '', projectsRoot = '', stateDir = '' } = {}) {
  const out = { projects: [], paths: [], owner: [], groups: { project: [] } };
  const root = folderOf(projectsRoot);
  const projects = isObj(cfg) && Array.isArray(cfg.projects) ? cfg.projects.filter(isObj) : [];
  for (const p of projects) {
    const rel = str(p.path);
    const dir = rel ? folderOf(path.isAbsolute(rel) ? rel : root ? path.resolve(root, rel) : '') : '';
    const entry = [];
    for (const w of [wordOf(p.id), wordOf(p.name), wordOf(lastName(dir))]) pushNew(entry, w);
    if (entry.length) out.groups.project.push(entry);
    for (const w of entry) pushNew(out.projects, w);
    pushNew(out.paths, dir);
  }
  for (const d of [root, folderOf(stateDir)]) pushNew(out.paths, d);
  const h = folderOf(home);
  pushNew(out.paths, h);
  pushNew(out.owner, wordOf(userFolderOf(h)));
  pushNew(out.owner, wordOf(isObj(cfg) ? cfg.displayName : ''));
  return out;
}

// the words of the config this server runs on: its projects, the projects root, the state folder and the home folder
export const routeWords = () => buildWords(USER_CONFIG, { home: HOME, projectsRoot: PROJECTS_ROOT, stateDir: ENV });

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
  return true;
}

export async function handleApi(req, res, body, ctx = {}) {
  const url = String(req?.url || '').split('?')[0].replace(/\/+$/, '');
  if (url !== AREA && !url.startsWith(`${AREA}/`)) return false;
  if (!isLocal(req)) return reply(res, 403, { error: REFUSED });
  if (url !== ROUTE) return false;
  if (req.method !== 'GET') return reply(res, 405, { error: `${req.method} is not allowed here: GET only` });
  try {
    return reply(res, 200, { words: routeWords() });
  } catch (e) {
    try { ctx?.log?.(`streamer words could not be built (${e && e.name ? e.name : 'error'})`); } catch { /* no log */ }
    return reply(res, 500, { error: 'Streamer words could not be built' });
  }
}
