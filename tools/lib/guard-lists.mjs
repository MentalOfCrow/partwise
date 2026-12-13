// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Generic guard lists: billing and payment pages, money commands, outward commands and secret shapes, all on by
// default. Node built-ins only, synchronous, no network.
//
//   loadGuardLists({ configDir, overlay = true } = {})
//       -> { billing, money, outward, secrets, overlay: { path, loaded, added } }
//       billing = { browserTools: [{ id, word }], words: [{ id, forms }], wordRe, pages: [{ id, domain, host, path,
//                   notPath?, re: { host, path, notPath } }] }
//       money and outward = [{ id, command, args: [[word]], alone? }], an outward row also short? and items? (see
//       Command words below); secrets = [{ id, re }]
//       configDir (default: the repo's config folder) is where the overlay is looked for; overlay: false skips it.
//       wordRe tests a link's path or query on any site for a billing word part; the hook decides where to use it.
//   billingTable(lists)   -> { browserToolPatterns: [string], billing: [{ id, domain, host, path, notPath? }],
//                              money: [{ id, command, args: [[word]] }] }, the shape compileTable in ./guard.mjs checks
//   outwardRules(lists)   -> [{ id, command, args, alone?, short?, items? }]: publish, deploy, release and send commands,
//                            and a post to a web address (a webhook post: curl, wget and the
//                            PowerShell web commands with a write method, a body, a form or an upload;
//                            the httpie clients too). A row names a command and words, never a host, so it cannot spare
//                            a post to the run's own test server either.
//   secretShapes(lists)   -> [{ id, re }]: well-known token formats, private key headers and generic assignments
//   commandMatcher(rules) -> (text, { loose = false }) => the first money or outward rule a shell line hits, or null
//   buildGuardLists(base, overlay?, { overlayPath }) checks and merges parsed objects; loadGuardLists uses it
//   OVERLAY_NAME = 'guard-lists.local.json', DEFAULTS_NAME = 'guard-lists.json', CONFIG_DIR
//
// The defaults are config/guard-lists.json, always read from this repo, whatever configDir says. That file stores
// pieces only: every domain, host, path, command line and token prefix is joined here when the lists load, so the
// public file holds no address, no command line and no key-shaped string, and maps out nobody's own setup. Every
// pattern is compiled once per load.
//
// Overlay rule: <configDir>/guard-lists.local.json (git-ignored through config/*.local.json) only adds rules, and
// each of its ids starts with "local-". It cannot remove, turn off, rename or change a default: an unknown key, a
// reused id or a rule that fails the checks below makes loadGuardLists throw (fail closed), and so does a missing or
// invalid defaults file. An overlay word also widens every page whose paths are "words"; that only blocks more.
// Errors carry code GUARD_LISTS_INVALID and name the file and the rule id, never a value from the file.
//
// Command words: text is matched lower case. A word is exact, "x*" a prefix, "*x" a suffix, "*x*" anywhere, and "*"
// any word. Every group needs one word after the command; "alone" rows also match the command with no positional
// word. The command is the first word of a shell segment after VAR=value prefixes and shell keywords (if, then, do
// and the like), and a line continuation keeps two lines in one segment. After a runner (npx, sudo, a shell, python -m
// and the like) any later word may be the command, and a quoted script is read again. A runner that has a rule of
// its own is checked as a command first. loose: true reads every word as a possible command and trims punctuation,
// for scanning prose and source text.
// Each word after the command is also read in the forms a program reads it in, so a send written in
// another shape still meets the row's words:
//   - short = { values, sends } (an outward row): a word of one dash is read as a cluster of single-letter options,
//     case kept, the way the program reads -sXPOST as -s and -X with POST: a letter in sends is read as its own flag,
//     lower case (-F as -f), and a letter in values takes the rest of the word as its value, read as one more word, and
//     ends the cluster, so the f of -fsSL is never read as -F
//   - items: true (an outward row): a word that is no option is read as an httpie-style request item, by its first
//     separator: field=value, field:=json and field@file (data) as =, := and @, Header:value as : and name==value as
//     ==; a word whose text before the separator holds / ? # or & is an address and is read as nothing
//   - every row: a PowerShell type literal before a value is dropped ([WebRequestMethod]::Post reads as post, a cast
//     [T]3 as 3); a ( ) group that holds only such a value or a number is read as that value; and a parameter with its
//     value, -Name value, -Name: value or -Name:value, also reads as -name:value with a number by its value (0x3 and
//     03 as 3), for the row words that name a parameter and a value
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OVERLAY_NAME = 'guard-lists.local.json';
export const DEFAULTS_NAME = 'guard-lists.json';
export const CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'config');
const DEFAULTS_PATH = path.join(CONFIG_DIR, DEFAULTS_NAME);
const FILE_MAX = 1 << 20;
const LOCAL = 'local-';
const SECTIONS = ['browserTools', 'words', 'pages', 'money', 'outward', 'secrets'];

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LABEL_RE = /^[a-z0-9-]{1,63}$/;
const WORD_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const SEGMENT_RE = /^[a-z0-9._~-]{1,64}$/;
const COMMAND_RE = /^[a-z0-9._-]{1,64}$/;      // compileTable's command rule, with a length cap
const DOMAIN_RE = /^[a-z0-9-]+\.[a-z0-9-]+$/;  // compileTable's domain rule: the last two labels of a host
const ARG_RE = /^[^\sA-Z"'`]{1,64}$/;          // lower case, no space and no quote
const FLAGS_RE = /^(?!.*(.).*\1)[imsu]*$/;     // never g or y: the shapes are shared and must stay stateless
const SHORT_RE = /^[A-Za-z0-9]{0,62}$/;        // the letters of single-letter options, case kept

// ---- shell words ----
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun', 'uv', 'uvx', 'pipx', 'poetry', 'python',
  'python3', 'py', 'sudo', 'doas', 'env', 'time', 'nohup', 'command', 'exec', 'call', 'start', 'xargs', 'bash', 'sh',
  'zsh', 'dash', 'fish', 'pwsh', 'powershell', 'cmd', 'wsl', 'iex', 'invoke-expression']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const EXTS = ['.cmd', '.exe', '.ps1', '.bat'];
const SEPARATORS = ';&|(){}`\n\r';
const CONTINUE = '\\`^';
const ASSIGN_RE = /^[a-z_][a-z0-9_]*=/;
const SPLIT_RE = /[\s;&|(){}`]/;
const EDGE_OPEN_RE = /^[([{<]+/;
const EDGE_CLOSE_RE = /[)\]}>,.:;!?]+$/;

// Segments of words. Quotes come off and a quoted part stays inside its word; a backslash, backtick or caret right
// before a line break is a line continuation, and both go; other ^ escapes are dropped; spaces and tabs end a word;
// ; & | ( ) { } ` and line breaks outside quotes end a segment.
function segments(text) {
  const segs = [];
  let words = [];
  let w = '';
  let has = false;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      has = true;
      let j = i + 1;
      let from = j;
      for (; j < n && text[j] !== c; j++) {
        if (c === '"' && text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '\\')) { w += text.slice(from, j); j++; from = j; }
      }
      w += text.slice(from, j);
      i = j;
      continue;
    }
    // a line continuation (backslash, backtick or caret before a line break) joins the two lines
    if (CONTINUE.includes(c) && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) {
      i += text[i + 1] === '\r' ? 2 : 1;
      continue;
    }
    if (c === '^') continue;
    const sep = SEPARATORS.includes(c);
    if (sep || c === ' ' || c === '\t') {
      if (has) { words.push(w); w = ''; has = false; }
      if (sep && words.length) { segs.push(words); words = []; }
      continue;
    }
    w += c;
    has = true;
  }
  if (has) words.push(w);
  if (words.length) segs.push(words);
  return segs;
}

function cmdBase(word) {
  let s = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
  const at = s.indexOf('@', 1);
  if (at > 0) s = s.slice(0, at);
  for (const x of EXTS) if (s.endsWith(x)) return s.slice(0, -x.length);
  return s;
}

// pair: a row word that names a parameter and its value (-method:post), also read from a -Name value pair
function wordPattern(p) {
  const a = p.startsWith('*');
  const z = p.length > 1 && p.endsWith('*');
  const core = p.slice(a ? 1 : 0, z ? -1 : undefined);
  return { core, a, z, pair: core.startsWith('-') && core.includes(':') };
}
const wordHit = (p, w) => (p.a && p.z ? w.includes(p.core) : p.a ? w.endsWith(p.core) : p.z ? w.startsWith(p.core) : w === p.core);

// ---- the forms a program reads a word in (see Command words at the top) ----
// a PowerShell type literal before a value: [WebRequestMethod]::Post, a cast [T]3 or [T]'Post'
const TYPE_PREFIX_RE = /^\[[\w.+`]+\](?:::)?/;
// a ( ) group that holds only such a value, or only a number: read as the value it holds, so the value stays in the
// segment of its parameter
const VALUE_GROUP_RE = /\(\s*(\[[\w.+`]+\]\s*(?:::\s*)?(?:'[^'\n]*'|"[^"\n]*"|[\w.+-]+)|[+-]?(?:0x[0-9a-f]+|\d+(?:\.\d+)?))\s*\)/gi;
// a PowerShell parameter word (-Name, or -Name: with the value in the next word), and one with its value glued on
const PARAM_RE = /^-[a-z][\w-]*:?$/;
const PARAM_GLUED_RE = /^(-[a-z][\w-]*):(.+)$/;
// a number PowerShell reads as one (03, +3, 0x3, 3.0): read by its value
const NUMBER_RE = /^\+?(?:0x[0-9a-f]+|\d+(?:\.0+)?)$/;
const numberOf = (v) => (NUMBER_RE.test(v) ? String(Number(v.replace(/^\+/, ''))) : v);
// httpie-style request item separators, longest first at each place
const ITEM_SEPS = [':=@', ':=', ':@', '==@', '==', '=@', '=', ':', ';', '@'];

// a cluster of single-letter options (word as written, case kept) -> the words it is read as, lower case: a letter in
// short.sends as its own flag, and the rest of the word after a letter in short.values as that option's value
function clusterOf(word, short) {
  const out = [];
  if (typeof word !== 'string' || word.length < 2 || word[0] !== '-' || word[1] === '-') return out;
  for (let i = 1; i < word.length; i++) {
    const c = word[i];
    if (short.sends.includes(c)) out.push(`-${c}`.toLowerCase());
    if (short.values.includes(c)) {
      const v = word.slice(i + 1);
      if (v) out.push(v.toLowerCase());
      break;
    }
  }
  return out;
}

// the separator of an httpie-style request item (w lower case, no option), or null for a word that is none: an
// address or a path (/ ? # or & before any separator) or a word with no separator; a backslash keeps the next
// character plain
function itemSep(w) {
  for (let i = 0; i < w.length; i++) {
    const c = w[i];
    if (c === '/' || c === '?' || c === '#' || c === '&') return null;
    if (c === '\\') { i++; continue; }
    if (c !== '=' && c !== ':' && c !== ';' && c !== '@') continue;
    for (const s of ITEM_SEPS) if (w.startsWith(s, i)) return s;
  }
  return null;
}

// the other forms of the word at q, lower case: more (read by every row word) and pairs (read only by the row words
// that name a parameter and a value)
function argForms(row, words, orig, k, q) {
  const w = words[q];
  const more = [];
  const pairs = [];
  const bare = w.startsWith('[') ? w.replace(TYPE_PREFIX_RE, '') : w;
  if (bare !== w && bare) more.push(bare);
  if (row.pairs) {
    const prev = q - 1 > k ? words[q - 1] : '';
    if (PARAM_RE.test(prev)) pairs.push(`${prev.replace(/:$/, '')}:${numberOf(bare)}`);
    const glued = PARAM_GLUED_RE.exec(w);
    if (glued) pairs.push(`${glued[1]}:${numberOf(glued[2].replace(TYPE_PREFIX_RE, ''))}`);
  }
  if (row.short) more.push(...clusterOf(orig[q], row.short));
  if (row.items && !w.startsWith('-')) { const s = itemSep(w); if (s) more.push(s); }
  return { more, pairs };
}

// first: no earlier word had this command name; lastWord: the index of the last word that is not a flag; words are
// lower case, orig the same words as written
function rowHit(row, words, orig, k, loose, first, lastWord) {
  if (row.alone && !loose && lastWord <= k) return true;
  // the groups need words after the command, and a later word with the same name has fewer words after it, so the
  // groups can only hit at the first one; a bare command (an alone row) can still be a later word, as when a runner
  // names its package before the command
  if (!first) return false;
  const forms = new Map();
  for (const g of row.groups) {
    let found = false;
    for (let q = k + 1; q < words.length && !found; q++) {
      for (const p of g) if (wordHit(p, words[q])) { found = true; break; }
      if (found) break;
      let f = forms.get(q);
      if (!f) { f = argForms(row, words, orig, k, q); forms.set(q, f); }
      if (!f.more.length && !f.pairs.length) continue;
      for (const p of g) if (f.more.some((x) => wordHit(p, x)) || (p.pair && f.pairs.some((x) => wordHit(p, x)))) { found = true; break; }
    }
    if (!found) return false;
  }
  return true;
}

function scanWords(words, orig, T, depth, loose) {
  let at = 0;
  let free = loose;
  const tried = new Set();
  let lastWord = words.length - 1;
  while (lastWord >= 0 && words[lastWord].startsWith('-')) lastWord--;
  for (let k = 0; k < words.length; k++) {
    if (!free && k !== at) break;
    const w = words[k];
    if (!free && (ASSIGN_RE.test(w) || KEYWORDS.has(w))) { at = k + 1; continue; }
    const name = cmdBase(w);
    const rows = T.get(name);
    if (rows) {
      const first = !tried.has(name);
      tried.add(name);
      for (const row of rows) if (rowHit(row, words, orig, k, loose, first, lastWord)) return row;
    }
    if (RUNNERS.has(name)) { free = true; continue; }
    if (depth < 3 && SPLIT_RE.test(w)) { const r = scanText(orig[k], T, depth + 1, loose); if (r) return r; }
  }
  return null;
}

const trimEdges = (w) => w.replace(EDGE_OPEN_RE, '').replace(EDGE_CLOSE_RE, '');
// a value group as one word, the spaces after the type and around :: dropped ([T] :: Post reads as [T]::Post)
const valueWord = (m, v) => ` ${v.replace(/^(\[[^\]]*\])\s*(::)?\s*/, '$1$2')} `;
// text as written: the words are matched lower case, and the cluster reading keeps their case
function scanText(text, T, depth, loose) {
  const src = text.includes('(') ? text.replace(VALUE_GROUP_RE, valueWord) : text;
  for (const seg of segments(src)) {
    const orig = loose ? seg.map(trimEdges).filter(Boolean) : seg;
    const words = orig.map((w) => w.toLowerCase());
    const hit = scanWords(words, orig, T, depth, loose);
    if (hit) return hit;
  }
  return null;
}

export function commandMatcher(rules) {
  if (!Array.isArray(rules)) throw new TypeError('commandMatcher: rules must be a list');
  const T = new Map();
  for (const rule of rules) {
    if (!rule || typeof rule.command !== 'string' || !Array.isArray(rule.args)) throw new TypeError('commandMatcher: every rule needs a command and args');
    const short = rule.short === undefined ? null : rule.short;
    if (short !== null && (!isObj(short) || typeof short.values !== 'string' || typeof short.sends !== 'string')) throw new TypeError('commandMatcher: short must be { values, sends }');
    if (!T.has(rule.command)) T.set(rule.command, []);
    const groups = rule.args.map((g) => g.map(wordPattern));
    T.get(rule.command).push({ rule, alone: rule.alone === true, groups, short, items: rule.items === true, pairs: groups.some((g) => g.some((p) => p.pair)) });
  }
  return (text, { loose = false } = {}) => {
    const hit = scanText(String(text ?? ''), T, 0, loose === true);
    return hit ? hit.rule : null;
  };
}

// ---- checks ----
function fail(where, what) {
  const e = new Error(`guard lists: ${where}: ${what}`);
  e.code = 'GUARD_LISTS_INVALID';
  throw e;
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function only(v, keys, where) {
  if (!isObj(v)) fail(where, 'must be an object');
  for (const k of Object.keys(v)) if (!keys.includes(k)) fail(where, `unknown key ${JSON.stringify(String(k).slice(0, 40))}`);
}
const ruleName = (r, i) => (isObj(r) && typeof r.id === 'string' && r.id.length <= 64 && ID_RE.test(r.id) ? r.id : `#${i + 1}`);
function list(v, where, required, parse) {
  if (v === undefined && !required) return [];
  if (!Array.isArray(v)) fail(where, 'must be a list');
  if (required && !v.length) fail(where, 'must hold at least one rule');
  return v.map((r, i) => parse(r, `${where} rule ${ruleName(r, i)}`));
}
function head(r, keys, where) {
  only(r, keys, where);
  if (typeof r.id !== 'string' || r.id.length > 64 || !ID_RE.test(r.id)) fail(where, 'id must be lower-case words joined by hyphens');
  if (r.about !== undefined && (typeof r.about !== 'string' || r.about.length > 300)) fail(where, 'about must be a short text');
  return r.id;
}
function strings(v, re, where, what) {
  if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && re.test(x))) fail(where, what);
  return [...v];
}
function partLists(v, where, what) {
  if (!Array.isArray(v) || !v.length) fail(where, what);
  return v.map((p) => strings(p, SEGMENT_RE, where, what));
}

function parseTool(r, where) {
  const id = head(r, ['id', 'word', 'about'], where);
  if (typeof r.word !== 'string' || !WORD_RE.test(r.word)) fail(where, 'word must be one lower-case word');
  return { id, word: r.word };
}
function parseWord(r, where) {
  const id = head(r, ['id', 'forms', 'about'], where);
  return { id, forms: strings(r.forms, WORD_RE, where, 'forms must be a list of lower-case words') };
}
function parsePage(r, where) {
  const id = head(r, ['id', 'domain', 'sub', 'paths', 'moreWords', 'notPaths', 'about'], where);
  const domain = strings(r.domain, LABEL_RE, where, 'domain must be two lower-case labels');
  if (domain.length !== 2) fail(where, 'domain must be two lower-case labels');
  if (!Array.isArray(r.sub) || !r.sub.length) fail(where, 'sub must list at least one host label');
  const sub = r.sub.map((s) => {
    if (s === '' || s === '*') return s;
    if (typeof s === 'string' && LABEL_RE.test(s)) return [s];
    if (Array.isArray(s) && s.length && s.every((x) => typeof x === 'string' && LABEL_RE.test(x))) return [...s];
    return fail(where, 'each sub entry is "", "*", a lower-case label or a list of labels');
  });
  const paths = r.paths === 'any' || r.paths === 'words' ? r.paths : partLists(r.paths, where, 'paths must be "any", "words" or a list of path part lists');
  const moreWords = r.moreWords === undefined ? [] : strings(r.moreWords, WORD_RE, where, 'moreWords must be a list of lower-case words');
  if (moreWords.length && paths !== 'words') fail(where, 'moreWords needs paths "words"');
  const notPaths = r.notPaths === undefined ? null : partLists(r.notPaths, where, 'notPaths must be a list of path part lists');
  return { id, domain, sub, paths, moreWords, notPaths };
}
function parseCommand(r, where, outward) {
  const id = head(r, outward ? ['id', 'command', 'args', 'alone', 'short', 'items', 'about'] : ['id', 'command', 'args', 'about'], where);
  if (typeof r.command !== 'string' || !COMMAND_RE.test(r.command)) fail(where, 'command must be one lower-case command name');
  // the billing table's matcher reads a runner as a prefix, never as the command, so such a money row could not hit
  if (!outward && RUNNERS.has(r.command)) fail(where, 'a money command cannot be a runner such as npx, npm or a shell');
  if (!Array.isArray(r.args) || !r.args.length || !r.args.every((g) => Array.isArray(g) && g.length && g.every((a) => typeof a === 'string' && ARG_RE.test(a)))) {
    fail(where, 'args must be a list of word lists, lower case, with no spaces or quotes');
  }
  if (r.alone !== undefined && r.alone !== true) fail(where, 'alone can only be true');
  if (r.short !== undefined) {
    only(r.short, ['values', 'sends'], `${where} short`);
    const { values, sends } = r.short;
    if (typeof values !== 'string' || typeof sends !== 'string' || !SHORT_RE.test(values) || !SHORT_RE.test(sends) || !(values + sends)) {
      fail(where, 'short must be { values, sends }, each a run of option letters, case kept');
    }
  }
  if (r.items !== undefined && r.items !== true) fail(where, 'items can only be true');
  const rule = { id, command: r.command, args: r.args.map((g) => [...g]) };
  if (r.alone === true) rule.alone = true;
  if (r.short !== undefined) rule.short = { values: r.short.values, sends: r.short.sends };
  if (r.items === true) rule.items = true;
  return rule;
}
function parseShape(r, where) {
  const id = head(r, ['id', 're', 'flags', 'about'], where);
  const pieces = typeof r.re === 'string' ? [r.re] : r.re;
  if (!Array.isArray(pieces) || !pieces.length || !pieces.every((p) => typeof p === 'string')) fail(where, 're must be a pattern or a list of pattern pieces');
  const source = pieces.join('');
  if (!source || source.length > 2000) fail(where, 're must be 1 to 2000 characters');
  const flags = r.flags === undefined ? '' : r.flags;
  if (typeof flags !== 'string' || !FLAGS_RE.test(flags)) fail(where, 'flags may hold i, m, s and u, each once');
  let re;
  try { re = new RegExp(source, flags); } catch { fail(where, 're does not compile'); }
  if (re.test('')) fail(where, 're matches an empty string');
  return { id, re };
}

function parseFile(raw, where, required) {
  only(raw, ['version', 'about', 'billing', 'money', 'outward', 'secrets'], where);
  if (raw.version !== undefined && raw.version !== 1) fail(where, 'version must be 1');
  if (raw.about !== undefined && !(Array.isArray(raw.about) && raw.about.every((t) => typeof t === 'string'))) fail(where, 'about must be a list of texts');
  if (required) for (const k of ['billing', 'money', 'outward', 'secrets']) if (raw[k] === undefined) fail(where, `${k} is missing`);
  const b = raw.billing === undefined ? {} : raw.billing;
  only(b, ['browserTools', 'words', 'pages'], `${where} billing`);
  return {
    browserTools: list(b.browserTools, `${where} billing.browserTools`, required, parseTool),
    words: list(b.words, `${where} billing.words`, required, parseWord),
    pages: list(b.pages, `${where} billing.pages`, required, parsePage),
    money: list(raw.money, `${where} money`, required, (r, w) => parseCommand(r, w, false)),
    outward: list(raw.outward, `${where} outward`, required, (r, w) => parseCommand(r, w, true)),
    secrets: list(raw.secrets, `${where} secrets`, required, parseShape),
  };
}

function checkIds(base, extra) {
  const seen = new Set();
  for (const k of SECTIONS) for (const { id } of base[k]) {
    if (id.startsWith(LOCAL)) fail(DEFAULTS_NAME, `rule ${id}: ids that start with "local-" belong to the overlay`);
    if (seen.has(id)) fail(DEFAULTS_NAME, `rule ${id}: the id is used twice`);
    seen.add(id);
  }
  if (!extra) return;
  for (const k of SECTIONS) for (const { id } of extra[k]) {
    if (!id.startsWith(LOCAL)) fail(OVERLAY_NAME, `rule ${id}: overlay ids start with "local-", so they can never replace a default`);
    if (seen.has(id)) fail(OVERLAY_NAME, `rule ${id}: the id is used twice`);
    seen.add(id);
  }
}

// ---- building ----
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// a path part, or the value after ? & = #, that is exactly one of the alternatives (each already escaped)
const pathSource = (alts) => `(?:^|[/?&=#])(?:${alts.join('|')})(?:[/?#.;&=]|$)`;
function hostSource(sub, domain) {
  const d = escapeRe(domain);
  if (sub.includes('*')) return `^(?:[a-z0-9-]+\\.)*${d}$`;
  const labels = sub.filter(Array.isArray).map((s) => s.map(escapeRe).join('\\.'));
  if (!labels.length) return `^${d}$`;
  const alt = `(?:${labels.join('|')})\\.`;
  return sub.includes('') ? `^(?:${alt})?${d}$` : `^${alt}${d}$`;
}
function buildPage(p, forms) {
  const domain = p.domain.join('.');
  if (!DOMAIN_RE.test(domain)) fail(p.id, 'domain must be two lower-case labels');
  const host = hostSource(p.sub, domain);
  const joinParts = (lists) => lists.map((parts) => parts.map(escapeRe).join('/'));
  const pathSrc = p.paths === 'any' ? '^/' : pathSource(p.paths === 'words' ? [...forms, ...p.moreWords].map(escapeRe) : joinParts(p.paths));
  const notPath = p.notPaths ? pathSource(joinParts(p.notPaths)) : null;
  const page = { id: p.id, domain, host, path: pathSrc };
  if (notPath) page.notPath = notPath;
  page.re = { host: new RegExp(host, 'i'), path: new RegExp(pathSrc, 'i'), notPath: notPath ? new RegExp(notPath, 'i') : null };
  return page;
}

function freeze(v) {
  if (Array.isArray(v) || (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype)) {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
}

// base: the parsed defaults file; overlay: the parsed overlay file, or undefined for none (null is an invalid overlay)
export function buildGuardLists(base, overlay, { overlayPath = null } = {}) {
  const d = parseFile(base, DEFAULTS_NAME, true);
  const o = overlay === undefined ? null : parseFile(overlay, OVERLAY_NAME, false);
  checkIds(d, o);
  const pick = (k) => (o ? [...d[k], ...o[k]] : [...d[k]]);
  const words = pick('words');
  const forms = [...new Set(words.flatMap((w) => w.forms))];
  return freeze({
    billing: {
      browserTools: pick('browserTools'),
      words,
      wordRe: new RegExp(pathSource(forms.map(escapeRe)), 'i'),
      pages: pick('pages').map((p) => buildPage(p, forms)),
    },
    money: pick('money'),
    outward: pick('outward'),
    secrets: pick('secrets'),
    overlay: { path: overlayPath, loaded: !!o, added: o ? SECTIONS.reduce((n, k) => n + o[k].length, 0) : 0 },
  });
}

// the parsed file, or undefined when an optional file is not there
function readJsonFile(file, name, required) {
  let st;
  try { st = fs.statSync(file); } catch (e) {
    if (!required && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return undefined;
    fail(name, e.code === 'ENOENT' ? 'is missing' : 'cannot be read');
  }
  if (!st.isFile()) fail(name, 'is not a file');
  if (st.size > FILE_MAX) fail(name, 'is larger than 1 MB');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { fail(name, 'cannot be read'); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch (e) {
    // the position only: the parser's own message can quote the file
    const m = /position (\d+)/.exec(String(e && e.message));
    let at = '';
    if (m) {
      const before = text.slice(0, Number(m[1])).split('\n');
      at = ` (line ${before.length}, column ${before[before.length - 1].length + 1})`;
    }
    return fail(name, `is not valid JSON${at}`);
  }
}

export function loadGuardLists({ configDir = CONFIG_DIR, overlay = true } = {}) {
  if (typeof configDir !== 'string' || !configDir) fail('loadGuardLists', 'configDir must be a folder path');
  const overlayPath = path.resolve(configDir, OVERLAY_NAME);
  const base = readJsonFile(DEFAULTS_PATH, DEFAULTS_NAME, true);
  const extra = overlay ? readJsonFile(overlayPath, OVERLAY_NAME, false) : undefined;
  return buildGuardLists(base, extra, { overlayPath });
}

function needLists(lists, name) {
  if (!lists || !isObj(lists.billing) || !Array.isArray(lists.billing.pages) || !Array.isArray(lists.billing.browserTools)
    || !Array.isArray(lists.money) || !Array.isArray(lists.outward) || !Array.isArray(lists.secrets)) {
    throw new TypeError(`${name}: pass the result of loadGuardLists`);
  }
}

export function billingTable(lists) {
  needLists(lists, 'billingTable');
  return {
    browserToolPatterns: lists.billing.browserTools.map((t) => t.word),
    billing: lists.billing.pages.map((p) => {
      const row = { id: p.id, domain: p.domain, host: p.host, path: p.path };
      if (p.notPath) row.notPath = p.notPath;
      return row;
    }),
    money: lists.money.map((r) => ({ id: r.id, command: r.command, args: r.args.map((g) => [...g]) })),
  };
}

export function outwardRules(lists) {
  needLists(lists, 'outwardRules');
  return lists.outward.map((r) => {
    const row = { id: r.id, command: r.command, args: r.args.map((g) => [...g]) };
    if (r.alone) row.alone = true;
    if (r.short) row.short = { values: r.short.values, sends: r.short.sends };
    if (r.items) row.items = true;
    return row;
  });
}

export function secretShapes(lists) {
  needLists(lists, 'secretShapes');
  return lists.secrets.map((s) => ({ id: s.id, re: s.re }));
}
