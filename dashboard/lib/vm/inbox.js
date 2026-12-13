// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Needs you view model (the contract docs/api/needs-you.md).
// One source: GET /api/v2/needs-you through api.request (the generic adapter). Replace, never merge: every view
// holds exactly the rows of the newest answer; an answer whose rev is lower than the newest one seen is dropped, and a
// row missing from the newest answer leaves.
//   cards       only the rows counts for the user: answer.items when present, else the rows of answer.order.
//               order: questions that block running work first (oldest first), then the other rows in
//               the order (a parked question sits here), then rows put off with Later. count is their number, the
//               answer's count and counts.needsYou.
//   ops         main's Ops lane: answer.ops (its count and sections) when present, else the forMain rows (the
//               rows counts as counts.ops) grouped by kind (OPS_KIND) into the five sections of OPS_SECTIONS.
//               Never a card, never in the cards' count. ops.open only on the #/ops route (opsOpen). 
//               ops.oldestWaitingAt is the time of its oldest row (oldestWaitingAt is the cards').
//   ops.notices the notices (open comms flags that are neither the user's nor main's): counted nowhere, kept for the
//               Ops lane's one quiet line so Resolve and Resolve all still reach them.
//   rev, at     rev = answer.rev ?? Date.parse(answer.generatedAt) (wall clock ms, the clock of the counts rev); at
//               is when HQ built the answer. staleOf(view, now): "as of HH:MM", then "Reconnecting: last list from
//               HH:MM".
//   items, counts  every row the page can act on (cards, Ops rows, notices) and their tally by kind, for the actions,
//               groupFlags and older readers. Never a number on screen: the page and the badges read useCounts.
// fields (rev, items, options, later, ops) are used when present. An HQ without the route (404:
// before, or a server with only the tasks API) falls back to GET /api/inbox?parked=1: its waiting parts become
// the user's question cards (a parked one keeps parked { since, reason } and sits after the ones that block), nothing for
// main, rev null.
// Kept from: flagPattern and groupFlags (Resolve all), resolveFlag and resolveFlags (POST
// /api/flags/resolve, one per id; a resolved flag leaves at once and for good: the gone set), and reply, approve and
// deny: a question through POST /api/tasks/<task>/reply, a decision row through POST /api/v2/needs-you/ack. A row HQ
// accepted an answer for leaves at once (the sent set) until an answer without it confirms, or SENT_KEEP_MS pass.
import { trio, toMs } from '../time.js';
import { projectName } from './console.js';
import { plainTitle, plainLive, plainSeat } from './plain-title.js';
import { pauseWaitTitle, opsTitle } from './plain-words.js';

export const OPTIONAL_MS = 4000;
export const NEEDS_YOU_PATH = '/api/v2/needs-you';
export const ACK_PATH = '/api/v2/needs-you/ack';
export const FLAGS_PATH = '/api/v2/overview?flags=1';   // read before; the needs-you answer carries the flags now
export const RESOLVE_PATH = '/api/flags/resolve';
export const NOTE_MAX = 500;   // the route keeps the first 500 characters of a note
export const LINE_MAX = 140;   // a card's one plain line; the rest is in Details
export const STALE_MS = 15000;   // 3 times the 5 s poll: "as of HH:MM"
export const RECONNECT_MS = 120000;   // 2 minutes: "Reconnecting: last list from HH:MM"
export const SENT_KEEP_MS = 30000;

// ---------- the store (the shape every view model keeps: status, error, loadedAt, pending) ----------
// errorInfo(e) -> { message, status, code }: an error's words, its HTTP status (null for a network error) and its code.
export function errorInfo(e) {
  const body = e && e.body && typeof e.body === 'object' ? e.body : null;
  return {
    message: (e && e.message) || (body && (body.error || body.message)) || 'request failed',
    status: e && Number.isFinite(e.status) ? e.status : null,
    code: (e && e.code) || null,
  };
}
// createVm({ fetch, build }) -> { get, load, subscribe, act }: fetch(api) resolves { raw, sourceErrors } and build(raw,
// now, params) is the pure view. load(api, params) keeps the last good view when a read fails (status 'error' with
// error). act(key, run, okMessage) runs one write through the last loaded api with pending[key] pending, then ok or
// error with the answer's words, and reads the list again: -> { ok, status, message, body }.
function createVm({ fetch, build: make }) {
  let cur = { ...make({}, Date.now(), {}), status: 'loading', error: null, loadedAt: null, pending: {}, sourceErrors: {} };
  let apiNow = null, params = {}, seq = 0;
  const subs = new Set();
  const set = (next) => { cur = next; for (const fn of [...subs]) { try { fn(cur); } catch {} } };
  async function load(api, p = {}) {
    if (api) apiNow = api;
    params = p || {};
    const mine = ++seq;
    try {
      const got = await fetch(apiNow);
      if (mine !== seq) return cur;
      set({ ...make(got.raw, Date.now(), params), status: 'ready', error: null, loadedAt: new Date().toISOString(), pending: cur.pending, sourceErrors: got.sourceErrors || {} });
    } catch (e) {
      if (mine !== seq) return cur;
      set({ ...cur, status: 'error', error: errorInfo(e) });
    }
    return cur;
  }
  async function act(key, run, okMessage) {
    const at = () => new Date().toISOString();
    set({ ...cur, pending: { ...cur.pending, [key]: { state: 'pending', message: '', at: at() } } });
    let out;
    try {
      if (!apiNow) throw Object.assign(new Error('Not connected yet; try again in a moment.'), { status: null });
      const body = await run(apiNow);
      const message = (typeof okMessage === 'function' ? okMessage(body) : okMessage) || 'Done';
      out = { ok: true, status: 200, message, body };
    } catch (e) {
      const info = errorInfo(e);
      out = { ok: false, status: info.status, message: info.message, body: (e && e.body) || null };
    }
    set({ ...cur, pending: { ...cur.pending, [key]: { state: out.ok ? 'ok' : 'error', message: out.message, at: at() } } });
    if (apiNow) load(apiNow, params).catch(() => {});
    return out;
  }
  return { get: () => cur, load, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }, act };
}

// HH:MM in local time
const zoneMs = (ms) => -new Date(ms).getTimezoneOffset() * 60000;
const hhmm = (ms) => new Date(ms + zoneMs(ms)).toISOString().slice(11, 16);

// A parked part's own state (parked { since, reason } on a row: GET /api/inbox?parked=1 lists it), or null for a
// question that still blocks.
export function partParkedOf(q) {
  const p = q && typeof q.parked === 'object' && q.parked ? q.parked : null;
  if (!p) return null;
  const since = toMs(p.since);
  return {
    since: Number.isFinite(since) ? new Date(since).toISOString() : null,
    reason: typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : null,
    text: Number.isFinite(since) ? `Parked ${hhmm(since)}` : 'Parked',
  };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isoOf = (v) => { const t = toMs(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const clip = (s, max = LINE_MAX) => (s.length <= max ? s : `${s.slice(0, max - 3).replace(/\s+\S*$/, '')}...`);
const firstLine = (s, max = 160) => {
  const line = String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

// 'hq' -> 'Partwise', 'my-app-web' -> 'My app web'; a folder or a task's project as the console names it (a project the user
// has reads its name, vm/project-labels.js)
export function projectLabel(p) {
  if (!p || typeof p !== 'string') return null;
  const name = projectName(p);
  if (name && name !== p) return name;
  if (/^hq$/i.test(p)) return 'Partwise';
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p) ? `${p[0].toUpperCase()}${p.slice(1).replace(/-/g, ' ')}` : p;
}

// the line names the seat and the project first ("worker-8 on my-app-web: ..."); a card and an Ops row show them
// in their meta, so the line keeps only the ask
function askOf(row) {
  const line = oneLine(row.line);
  const heads = [row.seat && row.project ? `${row.seat} on ${row.project}` : null, row.seat, row.project].filter((h) => typeof h === 'string' && h);
  for (const h of heads) if (line.toLowerCase().startsWith(`${h.toLowerCase()}: `)) return line.slice(h.length + 2);
  // a seat field with words after the name ('worker-18 (steward, ...)') reaches the line scrubbed, so the head
  // is the bare seat name, its bracket and the project
  const seat = plainSeat(row.seat);
  const name = seat.replace(/\./g, '\\.');   // a seat name is letters, digits, '_', '-' and '.'
  const head = seat ? new RegExp(`^${name}(?:\\s*\\([^)]*\\))?(?:\\s+on\\s+[^:]+)?:\\s+`, 'i').exec(line) : null;
  return head ? line.slice(head[0].length) : line;
}

// ---------- comms flags ----------

// The title pattern of a flag: lower case, with quoted strings, F- ids, task ids, times and dates, paths,
// commit hashes and every other number replaced, so flags that differ only there share one pattern.
const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun';
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const PATTERN_STEPS = [
  [/"[^"\n]*"|`[^`\n]*`|\u201c[^\u201d\n]*\u201d|(^|[\s([{=:,])'[^'\n]*'(?=$|[\s)\]}.,;:!?])/g, (m, pre) => `${pre || ''}<q>`],
  [/\bf-[0-9a-z]+\b/g, 'f-<id>'],
  [/\b\d{8}-\d{4}-[0-9a-f]{4}\b/g, '<task>'],
  [/\b\d{4}-\d\d-\d\d(?:[t ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:z|[+-]\d\d:?\d\d)?)?\b/g, '<time>'],
  [new RegExp(`\\b(?:${DAYS})\\.?,? +\\d{1,2}:\\d\\d\\b`, 'g'), '<time>'],
  // a clock time with am or pm or a zone (utc, gmt or one of the common zone abbreviations)
  [/\b\d{1,2}:\d\d(?::\d\d)?(?: ?(?:am|pm|utc|gmt|bst|cet|cest|eet|ist|jst|aest|[ecmp][sd]t))?\b/g, '<time>'],
  [new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)? (?:${MONTHS})\\b|\\b(?:${MONTHS}) \\d{1,2}\\b`, 'g'), '<time>'],
  [/(?:[a-z]:|%[a-z_]+%|~)?[\w.@~-]*(?:[\\/][\w.@~%-]+)+[\\/]?/g, '<path>'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, '<hash>'],
  [/\d+(?:[.,]\d+)*/g, '#'],
];
export function flagPattern(title) {
  let s = String(title ?? '').toLowerCase();
  for (const [re, to] of PATTERN_STEPS) s = s.replace(re, to);
  return s.replace(/\s+/g, ' ').trim();
}

// The comms flags among items, by title pattern: [{key, pattern, count, ids, items}] for each pattern with 2 or
// more flags, in list order.
export function groupFlags(items) {
  const by = new Map();
  for (const it of items || []) {
    if (!it || it.kind !== 'flag' || it.source !== 'comms') continue;
    const p = typeof it.pattern === 'string' ? it.pattern : flagPattern(it.title);
    if (!by.has(p)) by.set(p, []);
    by.get(p).push(it);
  }
  return [...by].filter(([, rows]) => rows.length >= 2).map(([pattern, rows]) => ({ key: `group:${pattern}`, pattern, count: rows.length, ids: rows.map((x) => x.id), items: rows }));
}
// The pattern of a flag from the plain line: the line has cut a command or a path out of the title, at times with
// one of its quotes ('"git push"' reads '" a command'), so a quote up to its close or to the end of the line is one
// quoted part, as flagPattern reads a quoted title.
const linePattern = (line) => flagPattern(String(line ?? '').replace(/["“][^"”\n]*["”]?/g, '"q"'));
// flags of one pattern sit together, where the first of them is
function patternsTogether(rows) {
  const first = new Map();
  rows.forEach((it, i) => { if (it.kind === 'flag' && !first.has(it.pattern)) first.set(it.pattern, i); });
  return rows.map((it, i) => [it.kind === 'flag' ? first.get(it.pattern) : i, i, it]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

// ---------- rows ----------

const FLAG_LEVELS = { high: 'high', medium: 'warn', low: 'info' };
const parkedTopic = (text) => { const m = /^parked \(([^)]*)\)/i.exec(String(text || '')); return m ? m[1] : 'parked'; };

// One row (docs/api/needs-you.md "Row") as the page's item. lane: 'owner' (a card), 'ops' or 'notice'.
function itemOf(row, lane, raw, now) {
  const d = isObj(row.details) ? row.details : {};
  const kind = typeof row.kind === 'string' && row.kind ? row.kind : 'unknown';
  const id = String(row.id ?? '');
  const flag = kind === 'flag';
  const ask = askOf(row) || oneLine(row.title) || id;
  const blocked = list(d.blocked).filter(isObj).map((b) => ({ action: oneLine(b.action), reason: oneLine(b.reason) }));
  const parkedDecision = kind === 'decision' && d.parked === true;
  return {
    key: flag ? `flag:comms:${id}` : `${kind}:${id}`,
    kind,
    lane,
    id,
    source: flag ? 'comms' : (row.source ?? null),
    task: typeof d.taskId === 'string' && d.taskId ? d.taskId : null,
    part: Number.isInteger(d.partId) ? d.partId : null,
    // the bare seat name and plain words, so the Ops sub line reads seat · project · time and no
    // title holds a sha, task id, mq- id, branch or path (vm/plain-title.js); pattern below still reads the raw ask
    seat: plainSeat(row.seat) || null,
    project: typeof row.project === 'string' && row.project ? row.project : null,
    projectName: projectLabel(row.project),
    // a part parked on paused parts (tools/lib/pause-wait.mjs lineFor, 'Part 2 of Task
    // waits on 1 paused part: lift it or cancel the task') reads what waits and what Lift and Cancel do, and
    // HQ's own flag and stall lines read plain (no IMP id, "regressed", "baseline", "REVISE" or rule id)
    title: clip(plainLive(/^pause-wait:/.test(id) ? pauseWaitTitle(ask) : flag || kind === 'stall' ? opsTitle(ask) : ask) || (flag ? 'A flag for the lead' : 'An item for the lead')),
    text: String((flag ? d.detail : d.question || d.text) || ''),
    partTitle: oneLine(row.title) ? plainTitle(row.title) : '',
    taskText: '',
    partsTotal: null,
    files: [],
    rule: null,
    blocked,
    blockedAction: blocked.map((b) => b.action).filter(Boolean).join('; ') || null,
    options: list(row.options ?? d.options).map(oneLine).filter(Boolean),
    actions: list(row.actions).filter((a) => typeof a === 'string'),
    ...(flag ? { severity: d.severity ?? null, pattern: linePattern(ask) } : {}),
    level: flag ? FLAG_LEVELS[d.severity] || 'info' : kind === 'decision' && !parkedDecision ? 'info' : 'high',
    later: row.later === true,
    parked: parkedDecision ? parkedTopic(d.text) : null,
    defaultTaken: kind === 'decision' && !parkedDecision && d.text ? String(d.text) : null,
    partParked: partParkedOf(row),
    href: typeof d.taskId === 'string' && d.taskId ? `#/task/${encodeURIComponent(d.taskId)}` : null,
    ...trio('asked', row.at || null, now),
  };
}

// order: the questions that block running work (oldest first, a row without a time last), then every other row in
// the order (a parked question no longer blocks), then the rows put off with Later
const rankOf = (it) => (it.later ? 3 : it.kind === 'question' && !it.partParked ? 1 : 2);
const ageKey = (it) => { const t = toMs(it.askedAt); return Number.isFinite(t) ? t : Infinity; };
export function orderCards(cards) {
  return cards.map((it, i) => [it, i, rankOf(it)])
    .sort(([a, i, ra], [b, j, rb]) => ra - rb || (ra <= 1 && ageKey(a) !== ageKey(b) ? (ageKey(a) < ageKey(b) ? -1 : 1) : 0) || i - j)
    .map(([it]) => it);
}

// ---------- the Ops lane ----------

// The Ops lane's sections, in order; the ops block names the same keys.
export const OPS_SECTIONS = Object.freeze([
  { key: 'forMain', title: 'For main' },
  { key: 'shipFailures', title: 'Ship failures' },
  { key: 'guardDenials', title: 'Guard denials' },
  { key: 'flags', title: 'Technical flags' },
  { key: 'fyi', title: 'FYI' },
]);
// The section of a forMain row by its kind. A guard denial is a question the guard raised (details.source
// permission_denials, as laneOf reads it); any other land-, ship- or merge- kind is a ship failure; any other kind is FYI.
export const OPS_KIND = Object.freeze({
  board: 'forMain', question: 'forMain', decision: 'forMain',
  'land-failed': 'shipFailures', 'land-held': 'shipFailures',
  'guard-denial': 'guardDenials',
  flag: 'flags', stall: 'flags',
});
export function opsSectionOf(row) {
  const k = row?.kind === 'question' && row?.details?.source === 'permission_denials' ? 'guard-denial' : String(row?.kind ?? '');
  return Object.hasOwn(OPS_KIND, k) ? OPS_KIND[k] : /^(?:land|ship|merge)-/.test(k) ? 'shipFailures' : 'fyi';
}
// The Ops lane is closed unless the route is #/ops (the old #/inbox/ops redirects there).
export const opsOpen = (route) => /^#?\/?(?:inbox\/)?ops(?:[/?]|$)/.test(String(route ?? '').trim());

// An Ops row: its section, one action (Resolve for a flag, Open for a row with a task) and the sub line
// "seat · project · time"
function opsItem(row, section, raw, now) {
  const it = itemOf(row, section === 'notices' ? 'notice' : 'ops', raw, now);
  return {
    ...it,
    section,
    action: it.kind === 'flag' ? 'resolve' : it.href ? 'open' : null,
    sub: [it.seat, it.projectName, it.askedText].filter(Boolean).join(' · '),
  };
}

function opsOf(a, raw, now) {
  const g = isObj(a.ops) ? a.ops : null;
  const keys = new Set(OPS_SECTIONS.map((s) => s.key));
  const byKey = Object.fromEntries(OPS_SECTIONS.map((s) => [s.key, []]));
  if (g) {
    // sections as [{ key, rows }] or { key: rows }; a key this page does not know lands in FYI
    const src = Array.isArray(g.sections) ? g.sections.filter(isObj).map((s) => [s.key, s.rows ?? s.items]) : isObj(g.sections) ? Object.entries(g.sections) : [];
    for (const [key, rows] of src) {
      const k = keys.has(key) ? key : 'fyi';
      for (const r of list(isObj(rows) ? rows.rows ?? rows.items : rows)) if (isObj(r)) byKey[k].push(opsItem(r, k, raw, now));
    }
  } else {
    for (const r of list(a.needsYou?.forMain)) if (isObj(r)) { const k = opsSectionOf(r); byKey[k].push(opsItem(r, k, raw, now)); }
  }
  const sections = OPS_SECTIONS.map(({ key, title }) => ({ key, title, rows: key === 'flags' ? patternsTogether(byKey[key]) : byKey[key] }));
  const listed = new Set(sections.flatMap((s) => s.rows.map((r) => r.id)));
  const notices = patternsTogether(list(a.needsYou?.notices).filter((r) => isObj(r) && !listed.has(String(r.id))).map((r) => opsItem(r, 'notices', raw, now)));
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  return { count: g && Number.isInteger(g.count) && g.count >= 0 ? g.count : total, sections, notices, oldestWaitingAt: opsOldestOf(sections) };
}

// ---------- the answer ----------

const COUNTED = ['questions', 'guardHolds', 'landApprovals'];   // the server's lanes (tools/lib/api/needs-you.mjs)
export function revOf(a) {
  if (!isObj(a)) return null;
  if (Number.isFinite(a.rev)) return a.rev;
  const t = Date.parse(a.generatedAt || '');
  return Number.isFinite(t) ? t : null;
}
// GET /api/inbox?parked=1 (an HQ without the needs-you route) as a needs-you answer: every waiting part is the user's
function answerFromInbox(body) {
  const rows = list(body?.items).filter((q) => isObj(q) && q.taskId).map((q) => ({
    id: `${q.taskId}/${q.part}`, kind: 'question', seat: q.seat ?? null, project: q.project ?? null, title: oneLine(q.title),
    line: firstLine(q.question) || firstLine(q.title), source: 'dispatch', at: q.asked || q.time || null,
    actions: list(q.options).length ? ['answer', 'later'] : list(q.blocked).length ? ['approve', 'deny', 'later'] : ['answer', 'later'],
    parked: isObj(q.parked) ? q.parked : null,
    details: { taskId: q.taskId, partId: Number.isInteger(q.part) ? q.part : null, question: q.question || '', blocked: list(q.blocked), options: list(q.options), source: q.source ?? null },
  }));
  return { generatedAt: null, count: rows.length, order: rows.map((r) => r.id), left: [], needsYou: { questions: rows } };
}
const answerOf = (raw) => (isObj(raw.needsYou) ? raw.needsYou : isObj(raw.inbox) ? answerFromInbox(raw.inbox) : null);

// The rows counts for the user: answer.items, else the rows of answer.order looked up in the counted lanes. An
// id no lane holds still gets a card, so the cards always match the answer's count.
function cardRows(a) {
  if (Array.isArray(a.items)) return a.items.filter(isObj);
  const lanes = isObj(a.needsYou) ? a.needsYou : {};
  const byId = new Map();
  for (const l of COUNTED) for (const r of list(lanes[l])) if (isObj(r) && r.id != null && !byId.has(String(r.id))) byId.set(String(r.id), r);
  const order = Array.isArray(a.order) ? a.order.map(String) : [...byId.keys()];
  return order.map((id) => byId.get(id) || { id, kind: 'unknown', line: '' });
}

const oldestOf = (cards) => { const t = Math.min(...cards.map(ageKey)); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
// the Ops lane's own oldest row (its sections; the notices count nowhere), so #/ops never shows the cards'
// "Oldest waiting" time over rows that are days older
const opsOldestOf = (sections) => oldestOf(list(sections).flatMap((s) => list(s?.rows)));

const countsOf = (items) => {
  const n = (kind) => items.filter((it) => it.kind === kind).length;
  return { question: n('question'), flag: n('flag'), decision: n('decision'), total: items.length };
};

const FRESH = Object.freeze({ stale: false, reconnecting: false, asOf: '', text: '' });
// at now: stale after STALE_MS without a fresh answer ("as of HH:MM"), reconnecting after RECONNECT_MS
// ("Reconnecting: last list from HH:MM"). The answer's age is counted on this device's clock (loadedAt minus the
// answer's ageMs), so a phone whose clock is off still counts right.
export function staleOf(vm, now = Date.now()) {
  const loaded = toMs(vm?.loadedAt);
  if (!Number.isFinite(loaded)) return FRESH;
  const built = loaded - (Number.isFinite(vm.ageMs) && vm.ageMs > 0 ? vm.ageMs : 0);
  const age = now - built;
  if (age < STALE_MS) return FRESH;
  const asOf = hhmm(built);
  const reconnecting = age >= RECONNECT_MS;
  return { stale: true, reconnecting, asOf, text: reconnecting ? `Reconnecting: last list from ${asOf}` : `as of ${asOf}` };
}

// The view of one answer (params.route: the page's hash route, for ops.open). Pure.
export function build(raw = {}, now = Date.now(), params = {}) {
  const r = isObj(raw) ? raw : {};
  const a = answerOf(r) || { count: 0, order: [], needsYou: {} };
  const cards = orderCards(cardRows(a).map((row) => itemOf(row, 'owner', r, now)));
  const ops = opsOf(a, r, now);
  const items = [...cards, ...ops.sections.flatMap((s) => s.rows), ...ops.notices];
  return {
    source: isObj(r.needsYou) ? 'needs-you' : isObj(r.inbox) ? 'inbox' : null,
    rev: revOf(a),
    at: isoOf(a.generatedAt),
    ageMs: Number.isFinite(a.ageMs) && a.ageMs > 0 ? a.ageMs : 0,
    cards,
    count: cards.length,
    ops: { ...ops, open: opsOpen(params?.route) },
    left: list(a.left).filter(isObj),
    oldestWaitingAt: oldestOf(cards),
    handledToday: Number.isInteger(r.handled?.today) ? r.handled.today : null,
    stale: FRESH,
    items,
    counts: countsOf(items),
  };
}
// The Ops lane of a view on a route: open only on #/ops
export const opsLane = (vm, route) => ({ ...(vm?.ops || { count: 0, sections: [], notices: [], oldestWaitingAt: null }), open: opsOpen(route) });
// What the counts store takes from a view: the cards' count for needsYou, the Ops lane's for ops, never mixed
export const syncOf = (vm) => ({ needsYou: { rev: vm?.rev ?? null, count: vm?.count ?? 0 }, ops: { rev: vm?.rev ?? null, count: vm?.ops?.count ?? 0 } });

export const reloadOn = ['part-', 'task-', 'question-', 'flag', 'guard-', 'night-', 'pause-', 'needs-you-', 'handled', 'auto-approve', 'stall-', 'merge', 'ship-', 'work-landed'];

// Required: GET /api/v2/needs-you; on a 404 (no such route on this HQ) GET /api/inbox?parked=1 instead. Resolves to
// { raw: { needsYou | inbox }, sourceErrors }.
export async function fetchInbox(api) {
  const main = async () => {
    if (typeof api.request === 'function') {
      try { return { needsYou: await api.request('GET', NEEDS_YOU_PATH) }; } catch (e) {
        if (errorInfo(e).status !== 404 || typeof api.inbox !== 'function') throw e;
      }
    } else if (typeof api.inbox !== 'function') throw Object.assign(new Error('This Partwise client cannot read Needs you.'), { status: 501 });
    return { inbox: await api.inbox({ parked: true }) };
  };
  const body = await main();
  if (body.needsYou !== undefined && !isObj(body.needsYou)) throw Object.assign(new Error(`${NEEDS_YOU_PATH}: the answer is not an object`), { status: null });
  return { raw: body, sourceErrors: {} };
}

// ---------- the state: the newest answer, the gone and sent sets ----------

// an answer with a lower rev than the newest one seen is dropped (the newest raw is built again instead),
// so a slow old answer never brings back a row that left.
let newest = { rev: null, raw: null };
async function fetchNewest(api) {
  const got = await fetchInbox(api);
  const a = answerOf(got.raw);
  const rev = revOf(a);
  if (newest.raw && rev !== null && newest.rev !== null && rev < newest.rev) return { raw: newest.raw, sourceErrors: got.sourceErrors };
  newest = { rev, raw: got.raw };
  confirmSent(a);
  return got;
}

const core = createVm({ fetch: (api) => fetchNewest(api), build });

// Comms flags resolved from this page leave at once and for good (flag ids are never reused). A row the user answered
// here leaves at once; it is back when an answer still lists it after SENT_KEEP_MS (asked again, or never taken).
const gone = new Set();
const sent = new Map();
let ver = 0;
const subs = new Set();
let shown = { base: null, ver: -1, vm: null };
const hidden = (it) => !!it && ((it.kind === 'flag' && gone.has(it.id)) || sent.has(it.id));
function hide(vm) {
  const items = vm.items.filter((it) => !hidden(it));
  if (items.length === vm.items.length) return vm;
  const keep = (rows) => rows.filter((it) => !hidden(it));
  const cards = keep(vm.cards);
  const sections = vm.ops.sections.map((s) => ({ ...s, rows: keep(s.rows) }));
  const ops = { ...vm.ops, sections, notices: keep(vm.ops.notices), oldestWaitingAt: opsOldestOf(sections) };
  return { ...vm, cards, ops, items, counts: countsOf(items), oldestWaitingAt: oldestOf(cards) };
}
function view(vm) {
  if (!vm || !Array.isArray(vm.items) || (!gone.size && !sent.size)) return vm;
  if (shown.base !== vm || shown.ver !== ver) shown = { base: vm, ver, vm: hide(vm) };
  return shown.vm;
}
function publish() {
  const vm = get();
  for (const fn of [...subs]) { try { fn(vm); } catch {} }
}
function drop(id) { gone.add(id); ver++; publish(); }
function markSent(id) { sent.set(id, Date.now()); ver++; publish(); }
// the ids of an answer's Ops rows (sections, else the forMain rows), so an Ops row the page
// acted on stays out until an answer without it confirms, as a card does
const opsRowIds = (a) => {
  const g = isObj(a.ops) ? a.ops : null;
  const rowsOf = (rows) => list(isObj(rows) ? rows.rows ?? rows.items : rows);   // as opsOf reads a section
  const src = !g ? list(a.needsYou?.forMain)
    : Array.isArray(g.sections) ? g.sections.filter(isObj).flatMap((s) => rowsOf(s.rows ?? s.items))
    : isObj(g.sections) ? Object.values(g.sections).flatMap(rowsOf) : [];
  return src.filter(isObj).map((r) => String(r.id));
};
function confirmSent(a) {
  if (!sent.size || !a) return;
  const open = new Set([...cardRows(a).map((r) => String(r.id)), ...opsRowIds(a)]);
  const now = Date.now();
  let changed = false;
  for (const [id, at] of sent) if (!open.has(id) || now - at > SENT_KEEP_MS) { sent.delete(id); changed = true; }
  if (changed) ver++;
}

export const get = () => view(core.get());
export const load = (...args) => core.load(...args).then(view);
export function subscribe(fn) {
  const mine = () => fn(get());
  subs.add(mine);
  const off = core.subscribe(mine);
  return () => { subs.delete(mine); off(); };
}

// ---------- actions (id is the row id: <task>/<part> for a question) ----------

const resumeNote = (b) => (b?.status === 'done' ? 'part closed' : b?.status === 'failed' ? 'part stopped' : 'part resumes');
const partOf = (b, id) => (b?.part ? `part ${b.part}` : `question ${id}`);
// decision rows answer through the ack route; questions through the reply route
const ACK_KINDS = new Set(['decision']);
const kindOf = (id) => (core.get().items || []).find((it) => it.id === id)?.kind || null;
const VERBS = { approve: 'Approved', deny: 'Denied', answer: 'Answer sent' };
function ack(id, decision, text) {
  return core.act(`${decision === 'answer' ? 'reply' : decision}:${id}`, async (api) => {
    if (typeof api.request !== 'function') throw Object.assign(new Error('This Partwise client cannot answer this item.'), { status: 501 });
    const body = await api.request('POST', ACK_PATH, { id, decision, ...(text ? { text } : {}) });
    markSent(id);
    return body;
  }, () => VERBS[decision]);
}

export function reply(id, text) {
  if (ACK_KINDS.has(kindOf(id))) return ack(id, 'answer', text);
  return core.act(`reply:${id}`, async (api) => { const b = await api.reply(id, text); markSent(id); return b; }, (b) => `Answer sent to ${partOf(b, id)}, ${resumeNote(b)}`);
}

export function approve(id) {
  if (ACK_KINDS.has(kindOf(id))) return ack(id, 'approve', '');
  return core.act(`approve:${id}`, async (api) => { const b = await api.approve(id); markSent(id); return b; }, (b) => `Approved ${partOf(b, id)}, ${resumeNote(b)}`);
}

export function deny(id) {
  if (ACK_KINDS.has(kindOf(id))) return ack(id, 'deny');
  return core.act(`deny:${id}`, async (api) => { const b = await api.deny(id); markSent(id); return b; }, (b) => `Denied ${partOf(b, id)}, ${resumeNote(b)}`);
}

// ---------- comms flag actions (ids are F- flag ids) ----------

// a note as the route stores it: one line, at most NOTE_MAX characters, '' for none
export const cleanNote = (note) => String(note ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);

// POST /api/flags/resolve for each id in turn. A 200, or a 409 (the flag is no longer open: resolved elsewhere),
// takes the flag out of the list at once; any other answer keeps it. onEach(id, {ok, already, message}) after each.
async function resolveEach(api, ids, note, onEach) {
  let done = 0, already = 0, last = null;
  const failed = [];
  for (const id of ids) {
    let r;
    try {
      last = await api.request('POST', RESOLVE_PATH, note ? { id, note } : { id });
      r = { ok: true, already: false, message: '' };
    } catch (e) {
      const info = errorInfo(e);
      r = info.status === 409 ? { ok: true, already: true, message: info.message } : { ok: false, already: false, message: info.message, status: info.status };
    }
    if (r.ok) { done++; if (r.already) already++; drop(id); } else failed.push({ id, ...r });
    if (typeof onEach === 'function') { try { onEach(id, r); } catch {} }
  }
  return { done, already, failed, last };
}

// Resolve all: ids one after another, the same note on each. The answer: 'Resolved 3 of 3 flags', or on any
// failure an error 'Resolved 2 of 3. F-...: <the server's error>' (the failed flags stay in the list).
// opts: {key} the pending key (default resolve-all:<ids>), {onEach} as above.
/** @param {string | string[]} ids @param {string} [note] @param {{ key?: string | null, onEach?: ((id: string, r: { ok: boolean, already: boolean, message: string }) => void) | null }} [opts] */
export function resolveFlags(ids, note = '', { key = null, onEach = null } = {}) {
  const ids2 = [...new Set((Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === 'string' && id))];
  const text = cleanNote(note);
  const one = ids2.length === 1 && Array.isArray(ids) === false;
  return core.act(key || (one ? `resolve:${ids2[0]}` : `resolve-all:${ids2.join(',')}`), async (api) => {
    if (typeof api.request !== 'function') throw Object.assign(new Error('This Partwise client cannot resolve flags.'), { status: 501 });
    if (!ids2.length) throw Object.assign(new Error('No flag to resolve.'), { status: 400 });
    const { done, already, failed, last } = await resolveEach(api, ids2, text, onEach);
    const why = failed.length ? `${failed[0].id}: ${failed[0].message}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ''}` : '';
    if (one) {
      if (failed.length) throw Object.assign(new Error(failed[0].message), { status: failed[0].status ?? null });
      // the server's answer: {id, status: 'resolved'}, or the 409 error of a flag resolved elsewhere
      return { message: already ? `${ids2[0]} was not open any more, so it left the list` : `Flag ${last?.id || ids2[0]} ${last?.status || 'resolved'}${text ? ', note kept' : ''}`, ids: ids2, already };
    }
    if (failed.length) throw Object.assign(new Error(`Resolved ${done} of ${ids2.length}. ${why}`), { status: failed[0].status ?? null });
    return { message: `Resolved ${done} of ${ids2.length} flag${ids2.length === 1 ? '' : 's'}${already ? ` (${already} already resolved)` : ''}${text ? ', note kept' : ''}`, ids: ids2, already };
  }, () => 'Resolved');
}

// Resolve: one flag with an optional note. opts as resolveFlags (the pending key defaults to resolve:<id>).
/** @param {string} id @param {string} [note] @param {{ key?: string | null, onEach?: ((id: string, r: { ok: boolean, already: boolean, message: string }) => void) | null }} [opts] */
export function resolveFlag(id, note = '', opts = {}) {
  return resolveFlags(id, note, opts);
}
