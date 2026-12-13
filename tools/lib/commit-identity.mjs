// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Commit identity on the landing path. With land.authors set in the user config (a list of email addresses), every
// commit a branch would bring to its target (base..head, merges included) must carry one of them as both its author and
// its committer, or land.mjs holds the part before its trial. The default empty list turns the check off, and the result
// says so.
//   allowedAuthors(config)            land.authors of the user config (default config.mjs USER_CONFIG), trimmed, lowercase,
//                                     no repeats; [] when unset (the check is off)
//   allowedEmail(email, list)         is email on list (default allowedAuthors()), case-insensitive; with an empty list
//                                     (the check off) every address is
//   rangeIdentity(repo, base, head, { authors })   -> { ok, bad: [{ sha, field: 'author'|'committer', email }], base,
//                                     head, commits, error, off, note }: git log --format %H %ae %ce over base..head,
//                                     merges included, emails as recorded (no mailmap, no replace refs), compared
//                                     case-insensitively with authors (default allowedAuthors()). A range git cannot read is
//                                     not ok (error set, bad empty), so the part waits. With no authors listed no git runs:
//                                     { ok: true, off: true, note: OFF_NOTE }
//   identityWhy(result)               '' when ok, else one line for a hold reason or a log line: the range and each failing
//                                     commit by short sha and field; it never repeats an address
//
// Importing this file runs no git.
import { spawnSync } from 'node:child_process';
import { USER_CONFIG } from './config.mjs';

export const OFF_NOTE = 'commit identity check off: land.authors is empty';
const LISTED = 5;   // commits named in identityWhy's line; the rest are counted

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const slash = (p) => String(p).replace(/\\/g, '/');
const short = (s) => (/^[0-9a-f]{40}$/i.test(String(s)) ? String(s).slice(0, 7) : String(s));
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clean = (list) => [...new Set(list.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().toLowerCase()))];

export function allowedAuthors(config = USER_CONFIG) {
  return clean(isObj(config) && isObj(config.land) && Array.isArray(config.land.authors) ? config.land.authors : []);
}
const listOf = (authors) => (Array.isArray(authors) ? clean(authors) : allowedAuthors());
export function allowedEmail(email, list) {
  const l = listOf(list);
  return !l.length || l.includes(String(email || '').trim().toLowerCase());
}

export function rangeIdentity(repo, base, head, { authors } = {}) {
  const list = listOf(authors);
  const out = { ok: false, bad: [], base: String(base || ''), head: String(head || ''), commits: 0, error: null, off: false, note: '' };
  if (!list.length) return { ...out, ok: true, off: true, note: OFF_NOTE };
  if (!out.base || !out.head || /^-/.test(out.base) || /^-/.test(out.head)) return { ...out, error: 'a base and a head are needed' };
  const allowed = new Set(list);
  const ok = (email) => allowed.has(String(email || '').trim().toLowerCase());
  // --no-replace-objects: the commits that would land, never a replacement git would show instead
  const r = spawnSync('git', ['--no-replace-objects', '-c', `safe.directory=${slash(repo)}`, '-C', repo, 'log', '--format=%H%x09%ae%x09%ce', `${out.base}..${out.head}`, '--'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 64 << 20 });
  if (r.status !== 0) return { ...out, error: oneLine(r.stderr || r.error?.message || `git log exit ${r.status}`).slice(0, 200) };
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (!line) continue;
    const [sha, author = '', committer = ''] = line.split('\t');
    out.commits++;
    if (!ok(author)) out.bad.push({ sha, field: 'author', email: author.trim() });
    if (!ok(committer)) out.bad.push({ sha, field: 'committer', email: committer.trim() });
  }
  return { ...out, ok: out.bad.length === 0 };
}

export function identityWhy(result) {
  if (!result || result.ok) return '';
  const range = `${short(result.base)}..${short(result.head)}`;
  if (result.error) return `commit identity: cannot read ${range} (${result.error}); it does not land until the range reads`;
  const shas = [...new Set(result.bad.map((b) => b.sha))];
  const named = result.bad.filter((b) => shas.indexOf(b.sha) < LISTED).map((b) => `${short(b.sha)} ${b.field}`);
  const more = shas.length > LISTED ? `, and ${shas.length - LISTED} more commit(s)` : '';
  return `commit identity: ${shas.length} commit(s) in ${range} carry an address outside land.authors (${named.join(', ')}${more}); fix them on the branch before it lands`;
}
