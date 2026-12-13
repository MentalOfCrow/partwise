// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The one source of project labels for the dashboard's summary helpers (vm/plain-summary.js productOf, its title and
// code rules; vm/console.js projectName; the app's lib/format.ts and pages/inbox/model.ts). No product, project or folder name is written here or in the helpers
// that read it: a label comes from the user's own projects, the ones config/partwise.local.json names (projects
// [{ id, name, path }]) or registry rows ([{ id, name, root }]), else from the folder's own name at run time ('my-app'
// reads 'My app'). HQ stays Partwise's own label for its own work. Pure ESM, no import, no clock, no fetch: the view
// models, the app bundle and the Node tests load this one copy.
//   HQ_LABEL, HQ_FOLDER        'Partwise', and 'partwise': the folder value of Partwise's own repo, which reads Partwise
//   setProjects(list, source)  the projects a caller loaded, kept per source ('config', 'registry', ...): a later
//                              call for the same source replaces its list, an empty or missing list clears it. The known
//                              list is every source's in the order they were first set, each project once (the first
//                              row that shares an id, a name or a folder with an earlier one is dropped). Returns it.
//   knownProjects()            the known list, as entries
//   projectEntries(list?)      rows (any of the shapes above, or bare id strings; default: the known list) as entries
//                              { id, name, folder, label, words }: folder is the last folder of path, root, folder or
//                              dir; label the name, else folderLabel of the folder, else of the id; words the id, the
//                              name and the folder, each once, of two characters or more
//   folderName(where)          a path's last folder with a worktree's task tail off ('C:\\code\\my-app' and
//                              'my-app-20260101-0900-a1b2-p1' read 'my-app'); '' for none
//   folderLabel(where)         that folder in words: '-' and '_' read as spaces, a leading dot goes, the first letter a
//                              capital ('my-app' reads 'My app', 'notes_tool' 'Notes tool'); '' for none
//   wordSource(word)           a word as a regex source that takes a space, '_', '-' or nothing between its parts and its
//                              camelCase humps: 'My App', 'my-app' and 'myApp' all read 'my[\s_-]*app'
//   slugSource(word)           the same in lower case with no space, for a task code's tail: 'my[_-]?app'
//   projectOf(where, list?)    the entry a path, id or name names: one of its words inside where, whole (no letter or
//                              digit on either side, any case); the longest word found wins, then list order; else null
//   labelOf(where, list?)      that entry's label, '' for none
//   namesHq(where)             where names Partwise itself or no project: empty, 'Home', 'hq' or HQ_FOLDER (as a path's
//                              last folder too)
//   placeLabel(where, list?)   labelOf, else folderLabel unless namesHq; '' when it names nothing
//   idLabel(where, list?)      a project's name as the Needs you lines give it (tools/lib/needs-you-plain.mjs
//                              projectWords): labelOf, else a plain folder name (letters and digits joined by '-', '_' or
//                              a space) with a capital on every word ('my-app' reads 'My App'), else folderLabel; '' when
//                              it names Partwise itself or no project (namesHq)
//   startsWithProject(text, list?)  text opens on one of a project's words (any case) followed by no letter, digit or
//                              hyphen: a name that keeps its capital inside a sentence

export const HQ_LABEL = 'Partwise';
export const HQ_FOLDER = 'partwise';

const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MIN_WORD = 2;
// a worktree folder's task tail: '<repo>-<task id>' with its part ('-20260101-0900-a1b2-p1'); a worktree root's seat
// folder ('\worktrees\worker-8') never names a project either
const TASK_TAIL_RE = /[-_]?\d{8}-\d{4}-[0-9a-f]{4}(?:-p\d+)?$/i;
const SEAT_DIR_RE = /[\\/]worktrees[\\/][^\\/]+/gi;

/**
 * A path's last folder, with a worktree's task tail off; '' for none.
 * @param {unknown} where
 * @returns {string}
 */
export function folderName(where) {
  const steps = str(where).replace(SEAT_DIR_RE, '').split(/[\\/]+/).map((s) => s.trim()).filter(Boolean);
  const last = steps.length ? steps[steps.length - 1] : '';
  return last.replace(TASK_TAIL_RE, '') || last;
}
/**
 * A folder's name in words: 'my-app' reads 'My app'.
 * @param {unknown} where  a folder name or a path (its last folder counts)
 * @returns {string}
 */
export function folderLabel(where) {
  const s = folderName(where).replace(/^\.+/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

// a word's parts: its runs of letters and digits, camelCase humps split ('myApp' is my and app)
const partsOf = (w) => str(w).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/**
 * @param {unknown} word
 * @returns {string}
 */
export const wordSource = (word) => partsOf(word).map(esc).join('[\\s_-]*');
/**
 * @param {unknown} word
 * @returns {string}
 */
export const slugSource = (word) => partsOf(word).map(esc).join('[_-]?');

/**
 * @typedef {{ id: string, name: string, folder: string, label: string, words: string[] }} ProjectEntry
 */
function entryOf(row) {
  const r = typeof row === 'string' ? { id: row } : isObj(row) ? row : null;
  if (!r) return null;
  const id = str(r.id);
  const name = str(r.name);
  const folder = folderName(str(r.path) || str(r.root) || str(r.folder) || str(r.dir));
  const label = (name || folderLabel(folder) || folderLabel(id)).slice(0, 60);
  const words = [];
  for (const w of [id, name, folder]) if (w.length >= MIN_WORD && partsOf(w).length && !words.some((x) => x.toLowerCase() === w.toLowerCase())) words.push(w);
  return label && words.length ? { id, name, folder, label, words } : null;
}
/**
 * Rows of projects as entries, each project once; the known list when no list is given.
 * @param {unknown} [list]
 * @returns {ProjectEntry[]}
 */
export function projectEntries(list) {
  if (list === undefined || list === null) return KNOWN.entries;
  const rows = Array.isArray(list) ? list : isObj(list) ? Object.values(list) : [];
  const out = [];
  for (const row of rows) {
    const e = entryOf(row);
    if (!e) continue;
    const low = new Set(e.words.map((w) => w.toLowerCase()));
    if (out.some((x) => x.words.some((w) => low.has(w.toLowerCase())))) continue;
    out.push(e);
  }
  return out;
}

// ---------- the known list ----------
const KNOWN = { sources: new Map(), entries: [] };
/**
 * The projects a caller loaded, for one source; returns the known list.
 * @param {unknown} list
 * @param {string} [source]
 * @returns {ProjectEntry[]}
 */
export function setProjects(list, source = 'default') {
  const key = str(source) || 'default';
  const rows = Array.isArray(list) ? list : isObj(list) ? Object.values(list) : [];
  if (rows.length) KNOWN.sources.set(key, rows); else KNOWN.sources.delete(key);
  KNOWN.entries = projectEntries([...KNOWN.sources.values()].flat());
  return KNOWN.entries;
}
/**
 * @returns {ProjectEntry[]}
 */
export const knownProjects = () => KNOWN.entries;

// ---------- matching ----------
const WORD_RES = new WeakMap();   // entry -> [{ re, size }]
function wordRes(e) {
  let res = WORD_RES.get(e);
  if (!res) {
    res = e.words.map((w) => ({ re: new RegExp(`(?<![a-z0-9])${wordSource(w)}(?![a-z0-9])`, 'i'), size: partsOf(w).join('').length }));
    WORD_RES.set(e, res);
  }
  return res;
}
/**
 * The entry a path, id or name names, else null.
 * @param {unknown} where
 * @param {unknown} [list]
 * @returns {ProjectEntry | null}
 */
export function projectOf(where, list) {
  const s = str(where).replace(SEAT_DIR_RE, '');
  if (!s) return null;
  let best = null, size = 0;
  for (const e of projectEntries(list)) for (const w of wordRes(e)) if (w.size > size && w.re.test(s)) { best = e; size = w.size; }
  return best;
}
/**
 * @param {unknown} where
 * @param {unknown} [list]
 * @returns {string}
 */
export const labelOf = (where, list) => projectOf(where, list)?.label || '';
/**
 * @param {unknown} where
 * @returns {boolean}
 */
export function namesHq(where) {
  const s = str(where);
  if (!s) return true;
  const f = folderName(s).toLowerCase();
  return /^(?:home|hq)$/i.test(s) || f === 'hq' || f === HQ_FOLDER;
}
/**
 * @param {unknown} where
 * @param {unknown} [list]
 * @returns {string}
 */
export function placeLabel(where, list) {
  const hit = labelOf(where, list);
  if (hit) return hit;
  return namesHq(where) ? '' : folderLabel(where);
}
const PLAIN_FOLDER_RE = /^[a-z0-9]+(?:[-_ ][a-z0-9]+)*$/i;
/**
 * A project's name as the Needs you lines give it: 'my-app' reads 'My App' there, so it does here.
 * @param {unknown} where
 * @param {unknown} [list]
 * @returns {string}
 */
export function idLabel(where, list) {
  const hit = labelOf(where, list);
  if (hit) return hit;
  if (namesHq(where)) return '';
  const folder = folderName(where);
  return PLAIN_FOLDER_RE.test(folder) ? folder.split(/[-_ ]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : folderLabel(where);
}
/**
 * Whether text opens on one of a project's words, then no letter, digit or hyphen.
 * @param {unknown} text
 * @param {unknown} [list]
 * @returns {boolean}
 */
export function startsWithProject(text, list) {
  const s = str(text);
  if (!s) return false;
  return projectEntries(list).some((e) => e.words.some((w) => new RegExp(`^${wordSource(w)}(?![a-z0-9-])`, 'i').test(s)));
}
