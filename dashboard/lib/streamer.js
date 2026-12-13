// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Streamer mode swap core: neutral labels for the names in the app's answers and on its pages, so you can show the
// dashboard on a stream or in a screenshot. Pure ESM with no imports, no DOM and no network, so Node tests and the app
// (through the @lib alias) run the same code.
//
//   import { createStreamer, ENUM_FIELDS, isKeptValue } from './streamer.js';
//   const s = createStreamer({ words });   // words: KnownWords, built at run time by the words route, never a file
//   s.swapAnswer(body)                     // deep copy, default-deny: what the app may show while streamer mode is on
//   s.swapText('ashgrove-cli took 185 min')   // -> 'Project A took 185 min'
//   s.label('worker', 'worker-7')          // -> 'Run slot 1'
//   const keep = s.snapshot(); s.restore(keep); s.reset();
//
// Labels (stable within one instance: same input, same label; numbered in the order of opts.words, then first seen):
//   worker 'Run slot 1', org 'Org A', persona 'Role A', project 'Project A', task title 'Task 1', host 'host-1', path
//   'folder-1', url 'link-1', any other free text 'Text 1', you (your display name and user folder name) 'Owner', and every
//   email 'email hidden'. Letters run A to Z, then AA. Swapped text reads like normal text: no blur boxes.
//
// The words. The flat lists (workers, orgs, personas, projects, hosts, paths, owner, emails) give one label per word,
// numbered in list order. One more key, groups, comes on top:
//   groups  { <kind>: entry[] } for worker, org, persona, project, host and path: one label per entry, numbered in entry
//           order before that kind's flat words; an entry is a word or an array of words that are the same thing (a
//           project's id, name and folder name), so they share one label. The words route lists the projects in config
//           order, so a full list reads Project A, B, C with no gap.
// The kinds go in the flat lists' order (workers, orgs, personas, projects, hosts, paths, then owner and emails): the
// first kind a word is on wins.
//
// swapAnswer(value), default-deny: a string that is a known word always gets its kind's label (even when it equals an
// enum value: privacy wins over a field the app reads). Any other string is swapped unless (a) its key is in the enum
// fields and its value is on that key's list (case-insensitive), (b) the whole value is one of the app's own words
// (PLAIN_WORDS: every enum list value, plus schedule, main, auto, on and off), under any key, (c) isKeptValue says it is a
// count, duration, timestamp, percentage or money figure (a kept value still gets swapText, so a known word inside it
// never shows), or (d) its key gives no kind, does not hold text people or workers write (FREE_TEXT: titles, text,
// messages, questions, reasons, notes, summaries) and the value is made only of the app's own words, a few glue words,
// kept tokens, this instance's labels and known words: it is shown with swapText. Rules (b) and (d) need the words: an
// instance with none (a failed load) keeps only (a) and (c), since it cannot tell the app's own words from a name made of
// them. Numbers, booleans and null pass unchanged. A string shaped like an email, url, path or host gets that kind's
// label; else the key or the row picks the kind (worker, org, persona, project, title, host, path, email, url keys; the
// id, name and root of a row of a projects list are a project); else 'Text N'. So a value missing from every list never
// shows. Object keys that are known words or emails are swapped too (Run slot 3, email hidden 2 on a clash), and so are the
// keys of a map under orgs, seats or workers (an object there, not a list: the Guard card's spend by org id, an answer's
// entries by worker id), which the words route never names, unless a key is one of the app's own words; other keys stay
// so the app can still read its fields. A label this instance issued passes through, so a second pass changes nothing.
//
// swapText(str): known words longest-first, case-insensitive and whole-word (a known path also takes the path that
// continues it), plus email, url, Windows, UNC and POSIX path, IPv4 and host name patterns. A dotted name.ext or host
// token is read whole before any known word inside it, and a known word may end before a dot, so a project-named file
// (<project>-cli.md) reads 'Project A.md'. File names (streamer.js, README.md) are not hosts; the known words inside them
// are still swapped. Numbers, durations, verdicts and money stay as they are.
//
// snapshot() is JSON-safe and holds no real value: each table maps a salted hash of a first-seen value (a task title,
// free text, an unknown worker) to its label, and the instance's random salt. Known words are left out entirely: they
// are the short, guessable names, and opts.words gives them the same labels on every load. Anyone holding a snapshot can
// still test a guess against its salted hashes, so it belongs in the browser session only (sessionStorage), never in a
// file, a log or a request. restore(state) takes it back on an instance built from the same words (labels must have
// their kind's shape, so a changed state cannot inject text; an entry whose label a known word now holds is dropped, so
// two values never share a label); it answers false and changes nothing for a state it cannot read, or of another
// version. A snapshot saved while workers read 'Worker N' holds labels of another shape, so it is one of those: the page
// keeps its new labels and its next swap writes its own snapshot over the old one (dashboard/lib/api.js keep).
// reset() starts over with a new salt.
//
// ENUM_FIELDS: status, verdict, mode and kind, plus state, tone and source, filled from the values the dashboard's views
// compare (dashboard/lib/vm/*.js and dashboard/app-src/src). source holds the ask sources a Needs you card carries in
// details.source (a guard hold is a question whose source is permission_denials). opts.enumFields adds keys or values
// (never removes one).

/**
 * @typedef {{ workers?: string[], orgs?: string[], personas?: string[], projects?: string[], hosts?: string[],
 *   paths?: string[], owner?: string[], emails?: string[], groups?: Record<string, (string | string[])[]> }} KnownWords
 * @typedef {{ v: 1, salt: string, tables: Record<string, [string, string][]>, counters: Record<string, number> }} StreamerState
 * @typedef {{
 *   label: (kind: string, value: unknown) => string,
 *   swapAnswer: <T>(value: T) => T,
 *   swapText: (str: string) => string,
 *   snapshot: () => StreamerState,
 *   restore: (state: unknown) => boolean,
 *   reset: () => void,
 * }} Streamer
 */

export const EMAIL_LABEL = 'email hidden';
export const OWNER_LABEL = 'Owner';

const list = (...v) => Object.freeze(v);
export const ENUM_FIELDS = Object.freeze({
  status: list('planning', 'running', 'reviewing', 'needs_input', 'waiting', 'queued', 'paused', 'summarizing', 'done',
    'failed', 'cancelled', 'held', 'landing', 'landed', 'open', 'blocked', 'pending', 'planned', 'missing', 'resolved',
    'taken', 'parked', 'ready', 'loading', 'error', 'fallback', 'stale', 'changes-asked', 'not-landed', 'needs-you',
    'working', 'idle', 'cut', 'ok', 'success'),
  verdict: list('pass', 'fail', 'revise', 'hold', 'go', 'no-go', 'none', 'safe', 'ask_once', 'down'),
  mode: list('fleet', 'direct', 'auto', 'day', 'night', 'vacation'),
  kind: list('project', 'folder', 'activity', 'ask', 'task', 'plan', 'assign', 'free', 'held', 'starting', 'here',
    'problem', 'warning', 'question', 'stall', 'flag', 'decision', 'go-live', 'board', 'unknown', 'stopping', 'running',
    'off', 'none', 'work', 'critic', 'memory', 'hold', 'reset', 'ask-once', 'restarted', 'idle-work', 'change', 'api',
    'code', 'server', 'part', 'terminal', 'paused', 'lane', 'disk', 'path', 'browser', 'review', 'limit', 'dependency',
    'held-for', 'cap', 'persona', 'seat', 'night', 'todo', 'landed', 'waiting', 'needs', 'nightly', 'archive', 'fix',
    'rebase', 'timing', 'open', 'done', 'session', 'weekly', 'full', 'autopilot', 'queued', 'note', 'reply', 'merge',
    'product', 'land-failed', 'land-held', 'guard-denial', 'hq-docs', 'hq-code'),
  state: list('working', 'interactive', 'off', 'on', 'paused', 'resting', 'reserved', 'idle', 'ready', 'held',
    'signed-in', 'signed-out', 'wrong-account', 'unknown', 'ok', 'refused', 'not-answering', 'disconnected', 'fresh',
    'stale', 'none', 'future', 'sent', 'routed', 'answered', 'failed', 'pending', 'error', 'loading', 'gone', 'open',
    'running', 'done', 'reviewing', 'planning', 'summarizing', 'landed', 'trial', 'landing', 'bounced', 'queued',
    'checking', 'rerunning', 'waiting-critic', 'cut', 'asked', 'finishing', 'split', 'no-reply', 'fail', 'stopped',
    'dropped', 'cancelled'),
  tone: list('ok', 'warn', 'bad', 'muted', 'neutral', 'amber', 'red', 'none', 'problem', 'plain', 'needs'),
  source: list('permission_denials', 'auto_mode_unavailable', 'budget', 'marker', 'heuristic', 'stopped'),
});

// ---------- isKeptValue: counts, durations, timestamps, percentages and money ----------

const UNIT = '(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|mos|months?|y|yrs?|years?|k|b|kb|mb|gb|tb|bytes?|x|%|st|nd|rd|th|am|pm)';
const NUM = '\\d[\\d,]*(?:\\.\\d+)?';
const MONEY = '(?:[$\\u20b9\\u20ac\\u00a3]|us\\$|rs\\.?|inr|usd|eur|gbp)';
const NUM_TOKEN = new RegExp(`^[-+]?${MONEY}?${NUM}${UNIT}?(?:-${MONEY}?${NUM}${UNIT}?)?$`);
const CLOCK_TOKEN = /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:am|pm)?(?:-\d{1,2}:\d{2}(?:am|pm)?)?$/;
const ISO_TOKEN = /^\d{4}-\d{2}(?:-\d{2})?(?:t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?$/;
const PUNCT_TOKEN = /^[-.:+=*#%]+$/;
const KEPT_WORDS = new Set([
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'january', 'february', 'march',
  'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'mon', 'tue', 'tues', 'wed', 'thu',
  'thur', 'thurs', 'fri', 'sat', 'sun', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'utc', 'gmt', 'z', 'am', 'pm', 'today', 'yesterday', 'tomorrow', 'tonight',
  'ms', 's', 'sec', 'secs', 'second', 'seconds', 'm', 'min', 'mins', 'minute', 'minutes', 'h', 'hr', 'hrs', 'hour', 'hours',
  'd', 'day', 'days', 'w', 'wk', 'wks', 'week', 'weeks', 'mo', 'mos', 'month', 'months', 'y', 'yr', 'yrs', 'year', 'years',
  'k', 'kb', 'mb', 'gb', 'tb', 'byte', 'bytes', 'percent', 'pct', 'x',
  '$', 'us$', 'usd', 'inr', 'eur', 'gbp', 'rs', 'rs.', '₹', '€', '£', 'rupee', 'rupees', 'dollar', 'dollars',
  'euro', 'euros', 'pound', 'pounds',
  'a', 'an', 'ago', 'in', 'left', 'of', 'per', 'each', 'to', 'and', 'since', 'at', 'from', 'until', 'about', 'over', 'under',
  'token', 'tokens', 'run', 'runs', 'part', 'parts', 'task', 'tasks', 'worker', 'workers', 'slot', 'slots', 'item', 'items',
  'problem', 'problems', 'warning', 'warnings', 'message', 'messages', 'image', 'images', 'file', 'files', 'line', 'lines',
]);
const IPV4_WHOLE = /^(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?$/;
const LONG_DIGITS = /^\+?[\d\s().-]+$/;   // with 9 or more digits: a phone, card or account number, never kept

/**
 * True for a string that is only a count, duration, timestamp, percentage or money figure: "185 min", "3m 20s", "$1,000",
 * "EUR 19", "9%", "Sat 21:30", an ISO date or time, "12 Nov, 2 days left", or a string with no letter at all. False for
 * anything with another word in it, an IPv4 address, or a run of 9 or more digits that reads like a phone, card or
 * account number.
 * @param {unknown} str
 * @returns {boolean}
 */
export function isKeptValue(str) {
  if (typeof str !== 'string') return false;
  const s = str.trim();
  if (!s || s.length > 160) return false;
  if (IPV4_WHOLE.test(s)) return false;
  if (LONG_DIGITS.test(s) && (s.match(/\d/g) || []).length >= 9) return false;
  if (!/\p{L}/u.test(s)) return true;
  if (!/\d/.test(s)) return false;
  const low = s.toLowerCase();
  if (ISO_TOKEN.test(low)) return true;
  const tokens = low.split(/[\s,;()[\]{}/|~]+/).map((t) => (t === 'rs.' ? t : t.replace(/[.:!?]+$/, ''))).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => KEPT_WORDS.has(t) || NUM_TOKEN.test(t) || CLOCK_TOKEN.test(t) || ISO_TOKEN.test(t) || PUNCT_TOKEN.test(t));
}

// ---------- the app's own words ----------
// Its plain words: every enum list value (the mode ids, whose labels Day, Night and Vacation are the same words, the
// status, state, kind, verdict, tone and source words) plus a few the app writes under other keys (by: schedule or main,
// Auto, on and off). Lower case. A whole value that is one of them is kept under any key (a known word still wins).
const EXTRA_PLAIN = ['schedule', 'main', 'auto', 'on', 'off'];
export const PLAIN_WORDS = Object.freeze([...new Set([...Object.values(ENUM_FIELDS).flat(), ...EXTRA_PLAIN].map((w) => w.toLowerCase()))]);
const PLAIN_SET = new Set(PLAIN_WORDS);
// the glue words the app's own short lines use around them ("On now", "Needs work", "by schedule"); never a whole value
// alone under rule (b), only inside a line of rule (d)
const GLUE = ['now', 'by', 'is', 'are', 'was', 'the', 'you', 'not', 'no', 'yet', 'all', 'for', 'with', 'up', 'out', 'new',
  'next', 'last', 'still', 'only', 'or', 'round', 'work', 'needs'];
const VOCAB = new Set([...PLAIN_WORDS, ...GLUE]);
const DIGIT_RUN = /\d(?:[\s().-]*\d){8,}/;   // 9 or more digits in a row (a phone, card or account number): never plain
const tokensOf = (s) => s.toLowerCase().split(/[\s,;()[\]{}/|~]+/).map((t) => (t === 'rs.' ? t : t.replace(/[.:!?]+$/, ''))).filter(Boolean);
const keptToken = (t) => KEPT_WORDS.has(t) || NUM_TOKEN.test(t) || CLOCK_TOKEN.test(t) || ISO_TOKEN.test(t) || PUNCT_TOKEN.test(t);
const plainTokens = (s, vocab) => {
  if (DIGIT_RUN.test(s)) return false;
  const tokens = tokensOf(s);
  return tokens.length > 0 && tokens.every((t) => vocab.has(t) || keptToken(t));
};

/**
 * True for a string made only of the app's own words (PLAIN_WORDS), the glue words around them and the tokens
 * isKeptValue keeps (counts, durations, times, dates, money, the small words around them): "On now", "night", "Session",
 * "Needs work". False for anything with another word in it, a run of 9 or more digits, or more than 200 characters.
 * Known words and labels are an instance's own (swapAnswer's rule d reads them too); this pure check knows neither.
 * @param {unknown} str
 * @returns {boolean}
 */
export function isPlainValue(str) {
  if (typeof str !== 'string') return false;
  const s = str.trim();
  return !!s && s.length <= 200 && plainTokens(s, VOCAB);
}

// ---------- shapes ----------

const EMAIL = '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,24}';
const URL_RE = "(?:https?|wss?|ftp|file):\\/\\/[^\\s\"'<>]+";
const WIN = "(?<![\\p{L}\\p{N}_])[A-Za-z]:[\\\\/](?:[^\\\\/\\r\\n\"'<>|*?:]+[\\\\/])*[^\\\\/\\s\"'<>|*?:,;]*";
const UNC = "\\\\\\\\[^\\s\\\\/\"'<>|*?:]+(?:\\\\(?:[^\\\\/\\r\\n\"'<>|*?:]+\\\\)*[^\\\\/\\s\"'<>|*?:,;]*)?";
const POSIX = "(?<![\\p{L}\\p{N}_.~:/\\\\-])(?:~\\/|\\.{1,2}\\/|\\/)[^\\s\\/\\\\\"'<>|]+(?:\\/[^\\s\\/\\\\\"'<>|]*)*";
const IPV4 = '(?<![\\p{N}.])(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{2,5})?(?![\\p{N}]|\\.\\p{N})';
const HOST = '(?<![\\p{L}\\p{N}_@.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?::\\d{2,5})?(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])';
const whole = (p, flags = 'u') => new RegExp(`^(?:${p})$`, flags);
const EMAIL_WHOLE = whole(EMAIL);
const URL_WHOLE = whole(URL_RE);
const PATH_WHOLE = [whole(WIN), whole(UNC), /^(?:~\/|\.{1,2}\/|\/)[^\s/]+(?:\/[^\s/]*)+$/u, /^~\/[^\s/]+$/u];
const IPV4_SHAPE = whole('(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{2,5})?');
const HOST_WHOLE = whole('(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?::\\d{2,5})?');
// a name.ext that is a file, never a host (real TLDs such as app, dev, ai and io stay hosts)
const FILE_EXT = new Set(('js mjs cjs ts tsx jsx md mdx json jsonl html htm css scss txt log csv tsv png jpg jpeg gif webp svg ' +
  'ico exe dll msi msix msixbundle appx zip gz tgz rar tar pdf doc docx xls xlsx ppt pptx yml yaml toml ini cfg conf env lock ' +
  'rs py rb go java kt swift cpp hpp cs sh ps1 psm1 bat cmd mp4 mov mp3 wav onnx bin gguf safetensors pt db sqlite map wasm ' +
  'vue svelte').split(' '));
const tldOf = (host) => host.replace(/:\d+$/, '').split('.').pop() || '';
const isFileName = (host) => FILE_EXT.has(tldOf(host).toLowerCase()) || /[A-Z]/.test(tldOf(host));
const TRAIL = /[.,;:!?)\]'"]+$/;

// ---------- labels ----------

const KINDS = Object.freeze({
  worker: { prefix: 'Run slot ', alpha: false },   // a seat or worker id reads as the run slot it is (Run slot 1)
  org: { prefix: 'Org ', alpha: true },
  persona: { prefix: 'Role ', alpha: true },
  project: { prefix: 'Project ', alpha: true },
  task: { prefix: 'Task ', alpha: false },
  host: { prefix: 'host-', alpha: false },
  path: { prefix: 'folder-', alpha: false },
  link: { prefix: 'link-', alpha: false },
  text: { prefix: 'Text ', alpha: false },
  owner: { fixed: OWNER_LABEL },
  email: { fixed: EMAIL_LABEL },
});
const TABLE_KINDS = Object.keys(KINDS).filter((k) => !KINDS[k].fixed);
const KIND_ALIAS = Object.freeze({ workers: 'worker', seat: 'worker', seats: 'worker', orgs: 'org', personas: 'persona',
  role: 'persona', projects: 'project', tasks: 'task', title: 'task', hosts: 'host', hostname: 'host', paths: 'path',
  folder: 'path', emails: 'email', url: 'link', links: 'link' });
// the kinds in numbering order, each with its flat lists of opts.words (the first kind a word is on wins); a kind's
// opts.words.groups entries (a word or an array of words that share one label) number before its flat words
const KIND_ORDER = [['worker', ['workers']], ['org', ['orgs']], ['persona', ['personas']], ['project', ['projects']],
  ['host', ['hosts']], ['path', ['paths']], ['owner', ['owner']], ['email', ['emails']]];
// the keys that hold text people or workers wrote: rule (d) never applies under one, so such text reads as one label
// unless it is one of the app's own words as a whole value
const FREE_TEXT = /^(?:title|titles|parttitle|tasktitle|text|texts|message|messages|msg|question|questions|reason|reasons|note|notes|body|summary|partsummary|summaryline|line|description|prompt|answer|reply|comment|comments|raw|brief)$/i;
// a row of a list: an object in an array under one of these keys; those of its keys are that kind (an unknown project
// id, name or root reads Project N, never Text N)
const ROW_OF = Object.freeze({ projects: 'project' });
const ROW_KEYS = Object.freeze({ project: /^(?:id|name|root)$/i });
// a map: an object (never a list or a list's item) under one of these keys is keyed by that kind's values
const MAP_OF = Object.freeze({ orgs: 'org', seats: 'worker', workers: 'worker' });
// the kind an unknown string gets from its key (a part's owner is the worker that ran it)
const HINTS = [
  [/^(?:worker|workers|workerid|seat|seats|seatname|splitseat|verdictby|reviewer|owner)$/i, 'worker'],
  [/^(?:org|orgs|orgname|organization)$/i, 'org'],
  [/^(?:persona|personas|role)$/i, 'persona'],
  [/^(?:project|projects|projectname|projectid|projectlabel|product|products|repo|repos|fullname)$/i, 'project'],
  [/^(?:title|titles|parttitle|tasktitle)$/i, 'task'],
  [/^(?:host|hosts|hostname|domain|origin)$/i, 'host'],
  [/^(?:path|paths|cwd|dir|folder|worktree|file|filepath)$/i, 'path'],
  [/^(?:email|emails|mail)$/i, 'email'],
  [/^(?:url|urls|href|link|src)$/i, 'link'],
];

function letters(n) {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}
function indexOfLabel(kind, lab) {
  const spec = KINDS[kind];
  if (!spec || spec.fixed || typeof lab !== 'string' || !lab.startsWith(spec.prefix)) return 0;
  const tail = lab.slice(spec.prefix.length);
  if (spec.alpha) return /^[A-Z]{1,3}$/.test(tail) ? [...tail].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) : 0;
  return /^[1-9]\d{0,6}$/.test(tail) ? Number(tail) : 0;
}
const norm = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
const pathKey = (s) => norm(s).replace(/\\/g, '/').replace(/\/+$/, '');
// a random salt per instance (Web Crypto where there is one: browsers and Node 19 and up, no import), 21 base-36 chars
function newSalt() {
  const c = globalThis.crypto;
  const words = c && typeof c.getRandomValues === 'function' ? Array.from(c.getRandomValues(new Uint32Array(3)))
    : Array.from({ length: 3 }, () => Math.floor(Math.random() * 4294967296));
  return words.map((n) => n.toString(36).padStart(7, '0')).join('');
}
const SALT_RE = /^[0-9a-z]{8,64}$/;
// the snapshot's version: a snapshot of any other version is never restored
const SNAPSHOT_V = 1;
// cyrb53: a 53-bit string hash, so a snapshot carries no real value
function hashOf(s) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const spaced = (x) => x.split(/\s+/).map(esc).join('\\s+');
const pathPattern = (w) => w.replace(/[\\/]+$/, '').split(/[\\/]+/).map(spaced).join('[\\\\/]+');
const isObj = (v) => !!v && typeof v === 'object';

/**
 * A streamer: neutral labels per kind, stable within this instance (and across a snapshot and restore).
 * @param {{ words?: KnownWords, enumFields?: Record<string, string[]> }} [opts]
 * @returns {Streamer}
 */
export function createStreamer(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const words = isObj(o.words) ? o.words : {};

  // the enum lists, lowercased; opts.enumFields only adds
  /** @type {Map<string, Set<string>>} */
  const enums = new Map(Object.entries(ENUM_FIELDS).map(([k, v]) => [k, new Set(v.map((x) => x.toLowerCase()))]));
  if (isObj(o.enumFields)) {
    for (const [k, v] of Object.entries(o.enumFields)) {
      if (!Array.isArray(v)) continue;
      const set = enums.get(k) || new Set();
      for (const x of v) if (typeof x === 'string' && x.trim()) set.add(x.trim().toLowerCase());
      enums.set(k, set);
    }
  }

  // the app's own words (rule b): PLAIN_WORDS and every value opts.enumFields adds; rule (d)'s vocabulary adds the glue
  const plain = new Set([...PLAIN_SET, ...[...enums.values()].flatMap((set) => [...set])]);
  const vocab = new Set([...plain, ...GLUE]);

  // the known words: value -> kind, and the entries preassign numbers in order, [words, kind]: one label per entry
  /** @type {Map<string, string>} */
  const known = new Map();
  /** @type {[string[], string][]} */
  const ordered = [];
  /** @type {[string, string][]} every known word swapText matches */
  const textWords = [];
  const wordOf = (raw) => {
    if (typeof raw !== 'string') return null;
    const w = raw.trim();
    return w.length < 2 || !/\p{L}/u.test(w) ? null : w;   // a one-letter or number-only word would swap numbers
  };
  const keyFor = (w, kind) => (kind === 'path' ? pathKey(w) : norm(w));
  const isKnownWord = (w, kind) => known.has(keyFor(w, kind)) || known.has(norm(w));
  const claim = (w, kind) => {
    known.set(keyFor(w, kind), kind);
    if (kind === 'path') known.set(norm(w), kind);
    textWords.push([w, kind]);
  };
  // one entry (a word, or an array of words that are the same thing): its words no earlier entry took share one label
  const addEntry = (entry, kind) => {
    /** @type {string[]} */
    const ws = [];
    for (const raw of Array.isArray(entry) ? entry : [entry]) {
      const w = wordOf(raw);
      if (w && !isKnownWord(w, kind) && !ws.some((x) => keyFor(x, kind) === keyFor(w, kind))) ws.push(w);
    }
    if (!ws.length) return;
    for (const w of ws) claim(w, kind);
    ordered.push([ws, kind]);
  };
  const groups = isObj(words.groups) && !Array.isArray(words.groups) ? words.groups : {};
  const groupOf = (kind) => { const g = groups[kind] ?? groups[`${kind}s`]; return Array.isArray(g) ? g : []; };
  const flatOf = (name) => (Array.isArray(words[name]) ? words[name] : []);
  for (const [kind, names] of KIND_ORDER) {
    for (const entry of groupOf(kind)) addEntry(entry, kind);
    for (const name of names) for (const raw of flatOf(name)) addEntry(raw, kind);
  }
  const lookupKnown = (s) => known.get(norm(s)) || known.get(pathKey(s)) || null;
  // rules (b) and (d) need the words: without them (a failed load) the app cannot tell its own words from a name made
  // of them, so only the enum lists and kept values stay
  const hasWords = known.size > 0;

  // swapText's one-pass pattern: at each place the first alternative that fits wins, so a label is never matched again.
  // A dotted token (a host or a name.ext) comes before the known words, so a shorter known word never cuts into it; the
  // host branch then labels a host whole, or swaps the known words inside a file name (swapLoose). A known word may end
  // before a dot, for the dotted tokens the host pattern does not take (ashgrove.v2).
  const byLength = (a, b) => b[0].length - a[0].length;
  const pathWords = textWords.filter(([, k]) => k === 'path').sort(byLength).map(([w]) => pathPattern(w));
  const otherWords = textWords.filter(([, k]) => k !== 'path').sort(byLength).map(([w]) => spaced(w));
  const B = '(?<![\\p{L}\\p{N}_])';
  const KNOWN = otherWords.length ? `${B}(?:${otherWords.join('|')})(?![\\p{L}\\p{N}_])` : '';
  const KPATH = pathWords.length ? `${B}(?:${pathWords.join('|')})(?:[\\\\/][^\\s\\\\/"'<>|*?]*)*` : '';
  const parts = [`(?<email>${EMAIL})`, `(?<url>${URL_RE})`];
  if (KPATH) parts.push(`(?<kpath>${KPATH})`);
  parts.push(`(?<host>${HOST})`);
  if (KNOWN) parts.push(`(?<known>${KNOWN})`);
  parts.push(`(?<win>${WIN})`, `(?<unc>${UNC})`, `(?<posix>${POSIX})`, `(?<ip>${IPV4})`);
  const TEXT_RE = new RegExp(parts.join('|'), 'giu');
  const LOOSE_RE = KNOWN ? new RegExp(KNOWN, 'giu') : null;
  // rule (d)'s check: the known words and known paths it sets aside, and the label shapes (set aside when this instance
  // issued them)
  const KNOWN_ANY = KPATH || KNOWN ? new RegExp([KPATH, KNOWN].filter(Boolean).join('|'), 'giu') : null;
  const LABEL_ANY = new RegExp(`${B}(?:${Object.values(KINDS).map((s) => (s.fixed ? esc(s.fixed) : `${esc(s.prefix)}${s.alpha ? '[A-Z]{1,3}' : '[1-9]\\d{0,6}'}`)).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');

  /** @type {Record<string, Map<string, string>>} */
  let tables = {};
  /** @type {Record<string, number>} */
  let counters = {};
  /** @type {Set<string>} */
  let issued = new Set();
  /** @type {Set<string>} */
  let knownKeys = new Set();
  let salt = newSalt();

  function empty() {
    tables = Object.fromEntries(TABLE_KINDS.map((k) => [k, new Map()]));
    counters = Object.fromEntries(TABLE_KINDS.map((k) => [k, 0]));
    issued = new Set([OWNER_LABEL, EMAIL_LABEL]);
    knownKeys = new Set();
  }
  const keyOf = (k, value) => hashOf(`${salt}\u0001${k === 'path' ? pathKey(value) : norm(value)}`);
  function assign(kind, value) {
    const k = KINDS[kind] ? kind : 'text';
    const spec = KINDS[k];
    if (spec.fixed) return spec.fixed;
    const h = keyOf(k, value);
    const t = tables[k];
    let lab = t.get(h);
    if (!lab) {
      counters[k] += 1;
      lab = spec.prefix + (spec.alpha ? letters(counters[k]) : String(counters[k]));
      t.set(h, lab);
      issued.add(lab);
    }
    return lab;
  }
  // numbers the known words in opts.words order, one label per entry (its first word's; the other words of the entry
  // take the same label), and notes their table keys, which snapshot() leaves out
  function preassign() {
    for (const [ws, kind] of ordered) {
      const lab = assign(kind, ws[0]);
      if (KINDS[kind].fixed) continue;
      for (const w of ws) {
        const h = keyOf(kind, w);
        tables[kind].set(h, lab);
        knownKeys.add(`${kind}:${h}`);
      }
    }
  }

  function label(kind, value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    if (!s.trim()) return s;
    const hit = lookupKnown(s);
    if (hit) return assign(hit, s);
    const k = KIND_ALIAS[kind] || kind;
    return assign(KINDS[k] ? k : 'text', s);
  }

  function shapeOf(s) {
    const t = s.trim();
    if (EMAIL_WHOLE.test(t)) return 'email';
    if (URL_WHOLE.test(t)) return 'link';
    if (PATH_WHOLE.some((re) => re.test(t))) return 'path';
    if (IPV4_SHAPE.test(t)) return 'host';
    if (HOST_WHOLE.test(t) && !isFileName(t)) return 'host';
    return null;
  }
  function hintOf(key) {
    if (!key) return null;
    const hit = HINTS.find(([re]) => re.test(key));
    return hit ? hit[1] : null;
  }

  function swapLoose(s) { return LOOSE_RE ? s.replace(LOOSE_RE, (m) => assign(lookupKnown(m) || 'text', m)) : s; }
  function swapText(str) {
    if (typeof str !== 'string' || !str) return str;
    return str.replace(TEXT_RE, (...args) => {
      const m = args[0];
      const g = args[args.length - 1];
      if (g.email) return EMAIL_LABEL;
      if (g.known) return assign(lookupKnown(m) || 'text', m);
      const trail = (m.match(TRAIL) || [''])[0];
      const body = trail ? m.slice(0, m.length - trail.length) : m;
      if (!body) return m;
      if (g.url) return assign('link', body) + trail;
      if (g.kpath || g.win || g.unc) return assign('path', body) + trail;
      if (g.posix) {
        const deep = body.startsWith('~/') || body.startsWith('./') || body.startsWith('../') || (body.match(/\//g) || []).length >= 2;
        return deep ? assign(lookupKnown(body) || 'path', body) + trail : swapLoose(m);
      }
      if (g.ip) return assign('host', body) + trail;
      if (g.host) {
        const hit = lookupKnown(body) || lookupKnown(body.replace(/:\d+$/, ''));
        if (hit) return assign(hit, body.replace(/:\d+$/, '')) + body.slice(body.replace(/:\d+$/, '').length) + trail;
        return isFileName(body) ? swapLoose(m) : assign('host', body) + trail;
      }
      return m;
    });
  }

  // rule (d): made only of the app's own words, glue words, kept tokens, known words and this instance's labels
  function plainLine(v) {
    const t = v.trim();
    if (!t || t.length > 200 || !/\p{L}/u.test(t)) return false;
    let rest = KNOWN_ANY ? t.replace(KNOWN_ANY, ' ') : t;
    rest = rest.replace(LABEL_ANY, (m) => (issued.has(m) ? ' ' : m));
    if (!/[\p{L}\p{N}]/u.test(rest)) return true;   // known words and labels only
    return plainTokens(rest, vocab);
  }
  // rowKind: the kind the string's row gives it (the id, name or root of a projects list row)
  function swapString(v, key, rowKind = null) {
    if (!v.trim()) return v;
    const hit = lookupKnown(v);
    if (hit) return assign(hit, v);   // before the enum lists: a known word that equals an enum value never shows
    const kind = rowKind || hintOf(key);
    const set = key ? enums.get(key) : null;
    if (set && set.has(v.trim().toLowerCase())) return v;
    if (issued.has(v)) return v;
    if (hasWords && plain.has(v.trim().toLowerCase())) return v;   // rule (b): one of the app's own words, under any key
    if (isKeptValue(v)) return swapText(v);
    if (hasWords && !kind && !FREE_TEXT.test(key || '') && plainLine(v)) return swapText(v);   // rule (d)
    return assign(shapeOf(v) || kind || 'text', v);
  }
  // mapKind: the kind of the map this key is in (MAP_OF), whose keys are values of that kind unless they are the app's
  // own words (a map of states, say) or a label already
  function swapKey(k, out, mapKind = null) {
    let hit = lookupKnown(k) || (EMAIL_WHOLE.test(k.trim()) ? 'email' : null);
    if (!hit && mapKind && k.trim() && !plain.has(k.trim().toLowerCase()) && !issued.has(k)) hit = mapKind;
    if (!hit) return k;
    const base = assign(hit, k);
    let nk = base;
    for (let n = 2; Object.prototype.hasOwnProperty.call(out, nk); n++) nk = `${base} ${n}`;
    return nk;
  }
  // ctx: for a string, the kind its row gives it; for an object, the kind of row it is (an item of a projects list);
  // item: v is an item of a list (so never a map, whatever the list's key)
  function swapAny(v, key, seen, ctx = null, item = false) {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return v;
    if (typeof v === 'string') return swapString(v, key, ctx);
    if (typeof v !== 'object') return undefined;   // a function or symbol is never shown
    if (seen.has(v)) return seen.get(v);
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) {
      const arr = [];
      seen.set(v, arr);
      const row = Object.prototype.hasOwnProperty.call(ROW_OF, String(key).toLowerCase()) ? ROW_OF[String(key).toLowerCase()] : null;
      for (const x of v) arr.push(swapAny(x, key, seen, row, true));   // items keep the array's key (workers: [...] are workers)
      return arr;
    }
    /** @type {Record<string, unknown>} */
    const out = {};
    seen.set(v, out);
    const rowKeys = ctx && ROW_KEYS[ctx] ? ROW_KEYS[ctx] : null;
    const lk = String(key).toLowerCase();
    const mapKind = !item && Object.prototype.hasOwnProperty.call(MAP_OF, lk) ? MAP_OF[lk] : null;
    for (const [k, x] of Object.entries(v)) {
      const nk = swapKey(k, out, mapKind);
      const val = swapAny(x, k, seen, rowKeys && rowKeys.test(k) ? ctx : null);
      Object.defineProperty(out, nk, { value: val, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  function swapAnswer(value) { return swapAny(value, '', new WeakMap()); }

  // the first-seen values only: a known word's entry never leaves the instance
  function snapshot() {
    /** @type {Record<string, [string, string][]>} */
    const t = {};
    for (const k of TABLE_KINDS) t[k] = [...tables[k].entries()].filter(([h]) => !knownKeys.has(`${k}:${h}`));
    return { v: SNAPSHOT_V, salt, tables: t, counters: { ...counters } };
  }
  function restore(state) {
    if (!isObj(state) || state.v !== SNAPSHOT_V || typeof state.salt !== 'string' || !SALT_RE.test(state.salt) || !isObj(state.tables)) return false;
    /** @type {Record<string, [string, string][]>} */
    const rowsOf = {};
    /** @type {Record<string, number>} */
    const counted = {};
    for (const k of TABLE_KINDS) {
      const rows = state.tables[k] === undefined ? [] : state.tables[k];
      if (!Array.isArray(rows)) return false;
      const used = new Set();
      rowsOf[k] = [];
      counted[k] = 0;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !/^[0-9a-z]{1,12}$/.test(row[0])) return false;
        const n = indexOfLabel(k, row[1]);
        if (!n || used.has(row[1])) return false;   // a label of another shape, or one label twice
        used.add(row[1]);
        rowsOf[k].push([row[0], row[1]]);
        counted[k] = Math.max(counted[k], n);
      }
      const c = isObj(state.counters) ? state.counters[k] : 0;
      if (Number.isInteger(c) && c > counted[k] && c < 1e7) counted[k] = c;
    }
    salt = state.salt;
    empty();
    preassign();   // the known words first, numbered from opts.words as on every load
    for (const k of TABLE_KINDS) {
      for (const [h, lab] of rowsOf[k]) {
        if (tables[k].has(h) || issued.has(lab)) continue;   // now a known word, or its label is a known word's: relabel when seen
        tables[k].set(h, lab);
        issued.add(lab);
      }
      counters[k] = Math.max(counters[k], counted[k]);
    }
    return true;
  }
  function reset() { salt = newSalt(); empty(); preassign(); }

  reset();
  return { label, swapAnswer, swapText, snapshot, restore, reset };
}
