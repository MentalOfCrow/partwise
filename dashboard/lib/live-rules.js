// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the pure
// rules of the dashboard's live data layer. Plain JS with no imports and no DOM, so the React app (lib/live.ts and
// lib/counts.ts import it by relative path) and the Node test (tests/ui/ui-live.mjs) use this one copy.
//   queryKeysFor(type), isBuildEvent(type), EVENT_KEYS: the query keys an event type refetches ([] for any type
//                                                        the map does not name); hq-up, drain-restart and stale-code
//                                                        run the build check instead
//   parseFrame(block)                                    one stream frame ("id: ", "event: ", "data: " lines; lines
//                                                        starting with ":" are comments) -> { id, event, data } or null
//   realSha(s), shaChanged(page, answer): a commit sha (hex; never empty, 'unknown' or a
//                                                        placeholder), and two real ones that name different commits
//   revOf(x), newerOf(prev, next): an answer with a lower rev never replaces the one
//                                                        on screen
//   mergeListCount(counts, field, answer): a list's count goes into counts only when its rev is newer
//   countsOf(answer), EMPTY_COUNTS: every counts field checked, zeros for anything missing
//   isLocalHost(host), authOf401(host), linkOf(state): a 401 on localhost or 127.0.0.1 is 'restarted', on any
//                                                        other host 'unpaired' (HQ refused the page), never 'offline'
//   queriesRun(state): a 401 stops every query, after one last round that lands it
//   bannersFor(state), topBanner(state)                  "Banner slot": the banners that apply, highest (1) first
//   idleNoteFor(state), IDLE_NOTE                        the open idle-work alarm's note on the banner that
//                                                        holds the slot instead of it; null whenever nothing changes
//   signedOutOf(answer), signedOutText(list): the counts answer's signed-out list, checked, and
//                                                        the words for it (the one sign-in needs renewing)
//   localTime, pausedText, offlineText, titleFor         the banner words and the document title; times read in the
//                                                        browser's own zone
//   streamDelay(attempt), invalidateDelay(now, last): reconnect waits; 300 ms debounce, one refetch a second
//   baseInterval(key), nextInterval(cur, ms, base),      the poll policy (bases, slow-answer backoff, hidden tab)
//     intervalFor({ base, current, hidden })
//   reloadOrBanner(now, lastReloadAt), canSelfReload: reload once and never loop; never over a draft

// ---------- one live channel, the event map ----------
// The whole table, which tests/ui/ui-live.mjs holds this map to. Every key is one a query of this dashboard asks for.
const ROWS = Object.freeze([
  { types: ['part-start', 'part-end', 'part-resume', 'task-dispatched', 'strategy-chosen'], prefixes: [], keys: ['counts', 'overview', 'tasks'] },
  { types: ['handled', 'auto-approve', 'needs-you-stale', 'stall-open', 'flag', 'guard-deny'], prefixes: [], keys: ['needs-you', 'counts'] },
  { types: ['merge', 'work-landed', 'todo-closed'], prefixes: [], keys: ['counts'] },
  { types: [], prefixes: ['needs-you-'], keys: ['needs-you', 'counts'] },
]);
const BUILD_TYPES = Object.freeze(['hq-up', 'drain-restart', 'stale-code']);
/** @type {readonly string[]} every query key the event map can name */
export const EVENT_KEYS = Object.freeze([...new Set(ROWS.flatMap((r) => r.keys))]);

/**
 * The query keys an event type refetches; [] for a type the map does not name.
 * @param {unknown} type
 * @returns {string[]}
 */
export function queryKeysFor(type) {
  const t = typeof type === 'string' ? type : '';
  const out = new Set();
  if (!t) return [];
  for (const r of ROWS) {
    if (!r.types.includes(t) && !r.prefixes.some((p) => t.length > p.length && t.startsWith(p))) continue;
    for (const k of r.keys) out.add(k);
  }
  return [...out];
}

/** @param {unknown} type @returns {boolean} the event runs the build check */
export const isBuildEvent = (type) => typeof type === 'string' && BUILD_TYPES.includes(type);

/**
 * One frame of GET /api/v2/events/stream (docs/api/events.md), without its blank line. Comments (": ping", the opening
 * line) and the retry line carry no event: null. So does a frame whose data is not one JSON object.
 * @param {string} block
 * @returns {{ id: string | null, event: string | null, data: Record<string, unknown> } | null}
 */
export function parseFrame(block) {
  let id = null, event = null;
  const data = [];
  for (const line of String(block || '').split('\n')) {
    if (!line || line[0] === ':') continue;
    const c = line.indexOf(':');
    const field = c < 0 ? line : line.slice(0, c);
    let value = c < 0 ? '' : line.slice(c + 1);
    if (value[0] === ' ') value = value.slice(1);
    if (field === 'id') id = value;
    else if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (!data.length) return null;
  let obj;
  try { obj = JSON.parse(data.join('\n')); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return { id: id || null, event: event || (typeof obj.type === 'string' ? obj.type : null), data: obj };
}

// ---------- the build stamp ----------
const SHA = /^[0-9a-f]{7,64}$/i;
/** @param {unknown} s @returns {boolean} a commit sha: not empty, not 'unknown', not an unreplaced placeholder */
export const realSha = (s) => typeof s === 'string' && SHA.test(s.trim());

/**
 * Both are real shas and they name different commits (a short sha matches the full one it starts).
 * @param {unknown} page    window.HQ_SHA, the build this page came from
 * @param {unknown} answer  an answer's x-hq-sha, or the commit an hq-up event names
 * @returns {boolean}
 */
export function shaChanged(page, answer) {
  if (!realSha(page) || !realSha(answer)) return false;
  const a = String(page).trim().toLowerCase(), b = String(answer).trim().toLowerCase();
  return !a.startsWith(b) && !b.startsWith(a);
}

// ---------- revisions ----------
/** @param {unknown} x @returns {number | null} the answer's rev, when it is a finite number */
export function revOf(x) {
  const r = x && typeof x === 'object' ? /** @type {{ rev?: unknown }} */ (x).rev : undefined;
  return typeof r === 'number' && Number.isFinite(r) ? r : null;
}

/**
 * The answer to keep: prev when next carries a lower rev (a slow old answer), else next. A field a newer list wrote
 * into prev (prev.revs, see mergeListCount) keeps its number until an answer at least that new arrives, unless next
 * carries a newer write of its own (next.revs). Usable as a query's structuralSharing: an older rev never replaces a
 * newer one.
 * @template T
 * @param {T} prev
 * @param {T} next
 * @returns {T}
 */
export function newerOf(prev, next) {
  const p = revOf(prev), n = revOf(next);
  if (p !== null && n !== null && n < p) return prev;
  const pr = prev && typeof prev === 'object' && prev.revs && typeof prev.revs === 'object' ? prev.revs : null;
  if (!pr || !next || typeof next !== 'object') return next;
  const nr = next.revs && typeof next.revs === 'object' ? next.revs : {};
  let out = null;
  for (const [f, r] of Object.entries(pr)) {
    if (typeof r !== 'number' || (n !== null && r <= n) || (typeof nr[f] === 'number' && nr[f] >= r)) continue;
    out = out || { ...next, revs: { ...nr } };
    out[f] = prev[f];
    out.revs[f] = r;
  }
  return out || next;
}

/** The number fields of GET /api/v2/counts (docs/api/counts.md), in its order. */
export const COUNT_FIELDS = Object.freeze(['needsYou', 'ops', 'running', 'working', 'freeSeats', 'queued']);
const whole = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * a list answer ({ rev, count }, for example the Needs you list for 'needsYou') writes its count into
 * counts[field] only when its rev is newer than the counts answer's and than any list that wrote that field before.
 * The field's rev goes into counts.revs, so a counts answer older than the list never brings the old number back
 * (newerOf). Anything else answers counts itself, unchanged.
 * @template C
 * @param {C} counts
 * @param {string} field
 * @param {unknown} answer
 * @returns {C}
 */
export function mergeListCount(counts, field, answer) {
  const lr = revOf(answer), n = whole(answer && typeof answer === 'object' ? answer.count : undefined);
  if (!counts || typeof counts !== 'object' || lr === null || n === null || !COUNT_FIELDS.includes(field)) return counts;
  const revs = counts.revs && typeof counts.revs === 'object' ? counts.revs : {};
  const fr = typeof revs[field] === 'number' ? revs[field] : -Infinity;
  if (lr <= Math.max(revOf(counts) ?? -Infinity, fr)) return counts;
  return { ...counts, [field]: n, revs: { ...revs, [field]: lr } };
}

/**
 * @typedef {{ rev: number, at: string | null, needsYou: number, ops: number, running: number, working: number,
 *   freeSeats: number, queued: number, partial: string[], revs?: Record<string, number> }} Counts
 */

/**
 * The documented empty shape: zeros while loading or on a 404, so nothing shows undefined or NaN.
 * @type {Readonly<Counts>}
 */
export const EMPTY_COUNTS = Object.freeze({
  rev: 0, at: null, needsYou: 0, ops: 0, running: 0, working: 0, freeSeats: 0, queued: 0, partial: Object.freeze([]),
});

/**
 * GET /api/v2/counts with every field checked: a count that is not a whole number of 0 or more reads 0; partial
 * keeps its strings. Fields the dashboard does not show are left out.
 * @param {unknown} a
 * @returns {Counts}
 */
export function countsOf(a) {
  const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  const n = (f) => whole(o[f]) ?? 0;
  const partial = Array.isArray(o.partial) ? o.partial.filter((s) => typeof s === 'string') : [];
  return {
    rev: revOf(o) ?? 0, at: typeof o.at === 'string' ? o.at : null,
    needsYou: n('needsYou'), ops: n('ops'), running: n('running'), working: n('working'), freeSeats: n('freeSeats'),
    queued: n('queued'), partial,
  };
}

// ---------- a 401, local or remote ----------
/** @param {unknown} host @returns {boolean} only localhost and 127.0.0.1 count as local */
export const isLocalHost = (host) => {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1';
};
/** @param {unknown} host @returns {'restarted' | 'unpaired'} a local 401: HQ restarted with a new token; a remote one: HQ refused the page */
export const authOf401 = (host) => (isLocalHost(host) ? 'restarted' : 'unpaired');

/**
 * The top bar word. A 401 always wins over offline: once seen it stays until a reload (or a probe answers 200).
 * @param {{ auth?: string, offline?: boolean }} s
 * @returns {'live' | 'offline' | 'restarted' | 'unpaired'}
 */
export function linkOf(s) {
  if (s.auth === 'restarted' || s.auth === 'unpaired') return s.auth;
  return s.offline ? 'offline' : 'live';
}

/**
 * Whether queries may fetch (lib/live.ts sets TanStack's onlineManager from it): while the browser is online and HQ
 * takes this page's token. A 401 stops them after one last round, so every active query lands its own 401
 * first and a page that reads its query's error (App.tsx's top bar) shows the restart, not frozen data.
 * @param {{ browserOnline?: boolean, auth?: string, lastRound?: boolean }} [s]
 * @returns {boolean}
 */
export const queriesRun = ({ browserOnline = true, auth = 'ok', lastRound = false } = {}) => browserOnline !== false && (auth === 'ok' || lastRound === true);

// ---------- the banner slot ----------
export const BANNER_PRIORITY = Object.freeze({ restarted: 1, unpaired: 1, 'new-build': 2, paused: 3, offline: 4, 'idle-work': 7 });

/**
 * Every banner that applies, highest first (1 is the highest; the slot shows only the first). 'restarted' and
 * 'unpaired' are the local and remote faces of banner 1 (HQ refused the page's token).
 * 'idle-work' (7) while idleAlarm is true: counts.idleAlarm holds the open idle-work alarm (run slots
 * free beside work, nothing started for keepBusy.alarm.minutes), read through idleAlarmOf. It never shows while HQ is paused
 * (the paused banner says why nothing starts). While another banner holds the slot, idleNoteFor gives that
 * banner the alarm's note; this list stays as it is.
 * @param {{ auth?: string, newBuild?: boolean, paused?: boolean, offline?: boolean, idleAlarm?: boolean }} s
 * @returns {Array<{ kind: 'restarted' | 'unpaired' | 'new-build' | 'paused' | 'offline' | 'idle-work', priority: number }>}
 */
export function bannersFor(s) {
  const kinds = [];
  const denied = s.auth === 'restarted' || s.auth === 'unpaired';
  if (denied) kinds.push(s.auth);
  if (s.newBuild) kinds.push('new-build');
  if (s.paused) kinds.push('paused');
  if (s.offline && !denied) kinds.push('offline');
  if (s.idleAlarm === true && !s.paused) kinds.push('idle-work');
  return kinds.map((kind) => ({ kind, priority: BANNER_PRIORITY[kind] })).sort((a, b) => a.priority - b.priority);
}

/**
 * the counts answer's open idle-work alarm, read as defensively as every other counts field: its words
 * (text, one short sentence with the cause in its first 50 characters: "6 seats free, nothing started for 15 min. Why:
 * 2 of 2 ready: no free Engineering seat") and its whole cause alone; null
 * from an HQ without the field, while no alarm is open, or for anything malformed.
 * @param {unknown} a
 * @returns {{ text: string, cause: string } | null}
 */
export function idleAlarmOf(a) {
  const v = /** @type {{ idleAlarm?: unknown } | null} */ (a && typeof a === 'object' ? a : null)?.idleAlarm;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = /** @type {{ text?: unknown, cause?: unknown }} */ (v);
  const text = typeof o.text === 'string' ? o.text.trim() : '';
  if (!text) return null;
  return { text, cause: typeof o.cause === 'string' ? o.cause.trim() : '' };
}
/** @param {Parameters<typeof bannersFor>[0]} s */
export const topBanner = (s) => bannersFor(s)[0] || null;

// The note's words, its button and where the button goes (the idle-work banner's own Open Overview)
export const IDLE_NOTE = Object.freeze({ text: 'Run slots sit idle beside work', action: 'Open Overview', hash: '#/overview' });
/**
 * The slot shows one banner, so a new version hides the idle-work
 * banner (7, the last), often exactly while run slots sit idle. While the alarm is open and another banner holds the
 * slot, that banner carries this note on a line of its own: the words and the idle-work banner's own button. null, so every banner is exactly as before, when no alarm is
 * open (or the alarm is off: counts then carries none), when idle-work is the top banner itself (it says so whole),
 * while HQ is paused (the paused banner says why nothing starts), while the page is offline, and while HQ refuses the
 * page's token (restarted, unpaired: what it last read may be stale, and the banner asks for a reload). Takes
 * the state bannersFor takes; bannersFor's answer is unchanged.
 * @param {Parameters<typeof bannersFor>[0]} s
 * @returns {{ on: ReturnType<typeof bannersFor>[number]['kind'], text: string, action: string, hash: string } | null}
 *   on: the kind of the banner that carries it (the top one)
 */
export function idleNoteFor(s) {
  const st = s && typeof s === 'object' ? s : {};
  if (st.idleAlarm !== true || st.paused || st.offline || st.auth === 'restarted' || st.auth === 'unpaired') return null;
  const top = topBanner(st);
  return top && top.kind !== 'idle-work' ? { on: top.kind, ...IDLE_NOTE } : null;
}

/**
 * the counts answer's signed-out list, read as defensively as every other counts field: each entry's name and
 * state; [] from an HQ without the field or for anything malformed.
 * @param {unknown} a
 * @returns {Array<{ name: string, state: 'signed-out' | 'wrong-account' }>}
 */
export function signedOutOf(a) {
  const list = /** @type {{ signedOut?: unknown } | null} */ (a && typeof a === 'object' ? a : null)?.signedOut;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && typeof s === 'object' && typeof s.name === 'string' && s.name.trim())
    .map((s) => ({ name: String(s.name).trim(), state: s.state === 'wrong-account' ? /** @type {const} */ ('wrong-account') : /** @type {const} */ ('signed-out') }));
}
/**
 * The words for a signed-out list: there is one sign-in, so one line says it needs renewing. 'Signed out: sign in
 * again so work can start'; 'Signed in to another account: sign in with yours so work can start' when any entry is on
 * the wrong account; '' for none.
 * @param {Array<{ name: string, state: string }>} list
 */
export function signedOutText(list) {
  const l = Array.isArray(list) ? list : [];
  if (!l.length) return '';
  return l.some((s) => s && s.state === 'wrong-account')
    ? 'Signed in to another account: sign in with yours so work can start'
    : 'Signed out: sign in again so work can start';
}

const zoneMs = (ms) => -new Date(ms).getTimezoneOffset() * 60000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/**
 * House style rule 4: '17:10' today, 'Sat 21:30' on other days, in the browser's own zone, whatever it is; '' for no time.
 * @param {unknown} iso
 * @param {number} [now]
 */
export function localTime(iso, now = Date.now()) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + zoneMs(t)), hm = d.toISOString().slice(11, 16);
  return d.toISOString().slice(0, 10) === new Date(now + zoneMs(now)).toISOString().slice(0, 10) ? hm : `${DAYS[d.getUTCDay()]} ${hm}`;
}
/** @param {unknown} by @param {unknown} since @param {number} [now] 'Paused by you at 09:31'; plain 'Paused' without both */
export function pausedText(by, since, now = Date.now()) {
  const who = typeof by === 'string' ? by.trim() : '', at = localTime(since, now);
  return who && at ? `Paused by ${who} at ${at}` : 'Paused';
}
/** @param {number | null | undefined} sec 'Offline, retrying in 8 s'; 'Offline, retrying now' at 0 */
export function offlineText(sec) {
  const s = typeof sec === 'number' && Number.isFinite(sec) ? Math.max(0, Math.ceil(sec)) : 0;
  return s > 0 ? `Offline, retrying in ${s} s` : 'Offline, retrying now';
}
/** @param {unknown} needsYou @returns {string} '(2) Partwise' while needsYou is above 0, else 'Partwise' */
export const titleFor = (needsYou) => (typeof needsYou === 'number' && Number.isFinite(needsYou) && needsYou >= 1 ? `(${Math.floor(needsYou)}) Partwise` : 'Partwise');

// ---------- timing ----------
/** reconnect waits after a drop or a refused connection: 0.5, 1, 2, 4, 8, then 15 s (dashboard/lib/api.js) */
export const STREAM_DELAYS_MS = Object.freeze([500, 1000, 2000, 4000, 8000, 15000]);
/** @param {number} attempt 0 for the first retry @returns {number} */
export const streamDelay = (attempt) => STREAM_DELAYS_MS[Math.min(Math.max(0, Math.floor(Number(attempt) || 0)), STREAM_DELAYS_MS.length - 1)];
export const DEBOUNCE_MS = 300, MIN_GAP_MS = 1000;
/**
 * How long until an event's refetch of a key runs: 300 ms after the event (later events in that window join it), and
 * never sooner than 1 s after that key's last refetch.
 * @param {number} now
 * @param {number} lastRunAt  -Infinity when the key never ran
 */
export const invalidateDelay = (now, lastRunAt) => Math.max(DEBOUNCE_MS, Number.isFinite(lastRunAt) ? lastRunAt + MIN_GAP_MS - now : 0);

// ---------- polls ----------
/**
 * the visible-tab interval of each query key this dashboard polls.
 */
export const POLL_BASE_MS = Object.freeze({
  counts: 5000, overview: 5000, 'needs-you': 5000, tasks: 10000, health: 5000, modes: 30000, templates: 600000,
});
export const HIDDEN_MS = 30000, SLOW_MS = 2000, SLOW_CAP_MS = 30000, PROBE_MS = 10000;

/**
 * @param {string} key  the first part of the query key
 * @returns {number | null} null for a key the policy does not poll
 */
export function baseInterval(key) {
  return Object.hasOwn(POLL_BASE_MS, key) ? POLL_BASE_MS[key] : null;
}

/**
 * The key's interval after an answer that took ms: slower than 2 s doubles it (up to 30 s, or the base when that is
 * longer), any faster answer halves it back towards its base.
 * @param {number} current
 * @param {number} ms
 * @param {number} base
 * @returns {number}
 */
export function nextInterval(current, ms, base) {
  if (!(base > 0)) return current;
  const cur = current > 0 ? current : base;
  if (ms > SLOW_MS) return Math.min(cur * 2, Math.max(SLOW_CAP_MS, base));
  return Math.max(base, Math.round(cur / 2));
}

/**
 * The wait before the key's next poll: a hidden tab backs off to 30 s (it keeps polling; a key slower than that keeps
 * its own interval).
 * @param {{ base: number, current?: number, hidden?: boolean }} p
 * @returns {number}
 */
export function intervalFor({ base, current, hidden }) {
  const cur = current && current > 0 ? current : base;
  return hidden ? Math.max(HIDDEN_MS, cur) : cur;
}

// ---------- reloads ----------
export const RELOAD_GUARD_MS = 30000;
/**
 * a missing chunk reloads ('reload') unless the app reloaded less than 30 s ago: then 'banner' (the New version
 * banner instead), so it never loops.
 * @param {number} now
 * @param {number} lastReloadAt  0 or NaN for never
 * @returns {'reload' | 'banner'}
 */
export const reloadOrBanner = (now, lastReloadAt) => (Number.isFinite(lastReloadAt) && lastReloadAt > 0 && now - lastReloadAt < RELOAD_GUARD_MS ? 'banner' : 'reload');

/**
 * the app reloads by itself only when no input, textarea or contenteditable has focus and no textarea holds text.
 * @param {{ activeTag?: string, activeEditable?: boolean, textareaHasText?: boolean }} [focus]
 * @returns {boolean}
 */
export function canSelfReload({ activeTag = '', activeEditable = false, textareaHasText = false } = {}) {
  const tag = String(activeTag).toUpperCase();
  return !(tag === 'INPUT' || tag === 'TEXTAREA' || activeEditable || textareaHasText);
}
