// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// HQ dashboard: the API client and the live events client.
// Plain ES module, no dependencies. Node imports it in tests, so nothing here touches window, document
// or fetch at module top level: browser globals are read lazily, on each call.
//
//   import { createApi } from './api.js';
//   const api = createApi;                       // in the page: same origin, token from window.HQ_TOKEN
//   const api = createApi({ fetch: mockFetch, live: false });   // mock mode: no stream, status 'off'
//
// Auth (docs/api/README.md):
// - Local page (127.0.0.1 or localhost): HQ injects the desktop token into index.html as
//   window.HQ_TOKEN; every request sends it as the X-HQ-Token header.
// - A page on another host gets an empty token (window.HQ_TOKEN = "") and sends no token header: fetch runs
//   with credentials 'same-origin', so a cookie the server set goes along. An empty token means another host,
//   not offline.
// - Scripts: createApi({ token }) for the desktop token. token may also be a function, read on every request.
//
// Errors: a non-2xx answer rejects with ApiError {status, code, route, body}, message = the server's
// JSON error (body.error, else body.reason); 401 and 403 reject with AuthError. A GET that fails on the
// network is retried after 0.5, 1, 2 and 4 s, then rejects with NetworkError {route, attempts}.
// Writes are never retried (a retried create could double a task).
// statusOf(body): the HTTP status an object body came with (201 for a new task); null for any other
// value. View model actions report it instead of assuming 200.
//
// Adapters: one per endpoint, each resolves to the documented response body unchanged (docs/api/<doc>; "v1" = the
// route is in the HQ code, not in docs/api).
//
// | Adapter                   | Method and path                                            | Doc                                       |
// |---------------------------|------------------------------------------------------------|-------------------------------------------|
// | overview                  | GET  /api/v2/overview                                      | overview.md                               |
// | health                    | GET  /api/v2/health                                        | health.md                                 |
// | pauseState                | GET  /api/v2/overview, answers {paused: mode.paused}       | pause.md, overview.md (no GET pause route) |
// | modes                     | GET  /api/v2/modes                                         | modes.md                                  |
// | notes(taskId)             | GET  /api/v2/tasks/<id>/notes -> {task, notes}             | notes.md                                  |
// | guardFlags                | GET  /api/v2/guard                                         | guard.md                                  |
// | eventsRecent(opts)        | GET  /api/v2/events?since=&level=&limit=                   | events.md                                 |
// | tasks                     | GET  /api/tasks                                            | v1 handleTasksApi, tools/lib/dispatch.mjs |
// | task(id)                  | GET  /api/tasks/<id>                                       | v1 handleTasksApi, tools/lib/dispatch.mjs |
// | inbox({parked})           | GET  /api/inbox (parked: true adds ?parked=1)              | v1 handleTasksApi, tools/lib/dispatch.mjs |
// | templates                 | GET  /api/templates                                        | v1, tools/hq.mjs                          |
// | reserve                   | GET  /api/v2/reserve -> {now, limits, rows}                | reserve.md                                |
// | reply(questionId, text)   | POST /api/tasks/<task>/reply {decision: 'answer', text, part} | v1 replyTask, tools/lib/dispatch.mjs   |
// | approve(questionId)       | POST /api/tasks/<task>/reply {decision: 'approve', part}   | v1 replyTask, tools/lib/dispatch.mjs      |
// | deny(questionId)          | POST /api/tasks/<task>/reply {decision: 'deny', part}      | v1 replyTask, tools/lib/dispatch.mjs      |
// | pauseAll(word)            | POST /api/v2/pause {on: true, confirm: word}               | pause.md                                  |
// | resumeAll(word)           | POST /api/v2/pause {on: false} (resuming needs no word)    | pause.md                                  |
// | unpauseSeat(seat)         | POST /api/v2/guard/unpause {seat}                          | guard.md                                  |
// | unpausePart(taskId, part) | POST /api/v2/guard/unpause {task, part}                    | guard.md                                  |
// | setActiveMode(mode)       | POST /api/v2/modes {active: mode}                          | modes.md                                  |
// | patchMode(mode, patch)    | POST /api/v2/modes {mode, flags?, projects?, schedule?, fableNightlyCapPct?} | modes.md                |
// | createTask(body)          | POST /api/tasks {text, mode, project, by?, force?, budget?, allowModelHints?} -> 201 {id}; 409 duplicate brief | v1 createTask, tools/lib/dispatch.mjs |
// | postNote(taskId, text)    | POST /api/v2/tasks/<id>/notes {text}                       | notes.md                                  |
// | cancelTask(taskId)        | POST /api/tasks/<id>/cancel {} -> {ok: true}               | v1 handleTasksApi, tools/lib/dispatch.mjs |
// | setReserve(id, body)      | POST /api/v2/reserve/<id> {reserve?, lastResort?} -> {id, changed, row} | reserve.md                   |
// | events (live)             | GET  /api/v2/events/stream (fetch stream, Last-Event-ID)   | events.md                                 |
//
// questionId is "<task>/<part>" (the id overview.md gives a question in needsYou.top), a bare task id
// (the server picks the part waiting for the user), or an object {task|taskId, part}.
//
// api.events (live updates, docs/api/events.md): subscribe(fn) -> unsubscribe, fn(event) gets the shared
// event shape plus id (the stream id, the event's time); status is 'live', 'reconnecting', 'fallback' or
// 'off'; onStatus(fn) -> unsubscribe; start; stop. It reads the stream with fetch, because
// EventSource cannot send X-HQ-Token. A drop reconnects with backoff (0.5, 1, 2, 4, 8, then 15 s) and
// sends the last id as Last-Event-ID, so the server replays what was missed. While the stream is down it
// emits {type: 'refresh'} every fallbackMs (status 'fallback' from the first one), and once more when the
// stream comes back. subscribe starts the stream when it is not running. With live: false (mock mode)
// it never opens a stream and status stays 'off'.
//
// Streamer mode (the toggle and the page pass live in dashboard/app-src/src/lib/streamer-dom.ts): streamerGate(opts) is
// the one data hook both clients use, createApi's request path here and send() in dashboard/app-src/src/lib/api.ts. The
// flag is localStorage hq-streamer = 'on' (STREAMER_FLAG), read at every use inside try/catch; any other value, no key or
// no storage is off. While it is on:
// - every answer, error (message and body) and live event the client hands to the page passes through swapAnswer of
//   dashboard/lib/streamer.js, except the words route's own answer (STREAMER_WORDS_PATH), which is never swapped and
//   never waits for the words;
// - values of the task-id shape (TASK_ID_SHAPE: 20260101-0900-a1b2, or with /<part>) stay as they are: they carry no
//   names, so the Tasks list and a task's detail still open; an event's type stays when it is a plain token with no known
//   word in it, so the screens still see refresh and the other event kinds;
// - no write leaves: every method but GET and HEAD is refused in the client with STREAMER_REFUSAL (status 423, code
//   streamer-mode) before any request, so no label ever reaches the server or starts a task.
// The words load once per gate (memoized; a failed load swaps with an empty word list, so default-deny still hides every
// free string) and live in memory only. The labels' snapshot lives in sessionStorage only (STREAMER_SNAPSHOT_KEY), so
// labels stay stable across reloads within the browser session. One gate per page: streamerGate() without storage or
// session options returns the page's shared gate; with them (tests) a gate of its own. Off, answers and requests are
// untouched.

import { createStreamer } from './streamer.js';

export const STREAM_PATH = '/api/v2/events/stream';
export const RETRY_WAITS_MS = [500, 1000, 2000, 4000];
export const RECONNECT_WAITS_MS = [500, 1000, 2000, 4000, 8000, 15000];

const CODES = { 400: 'bad-request', 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 405: 'method-not-allowed', 409: 'conflict', 413: 'too-large', 429: 'rate-limited', 501: 'not-implemented' };

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', route = '', body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || CODES[status] || (status >= 500 ? 'server-error' : 'error');
    this.route = route;
    this.body = body;
  }
}

// 401 (no or a bad token, a bad device token) and 403 (bad origin, bad host, local-only route)
export class AuthError extends ApiError {
  constructor(message, opts) {
    super(message, opts);
    this.name = 'AuthError';
  }
}

// status and code are extra fields so a view model can read every error the same way
export class NetworkError extends Error {
  constructor(message, { route = '', attempts = 1, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'NetworkError';
    this.route = route;
    this.attempts = attempts;
    this.status = 0;
    this.code = 'network';
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// the HTTP status of every object body request resolved to (statusOf in the header)
const STATUS = new WeakMap();
export const statusOf = (body) => (body && typeof body === 'object' && STATUS.get(body)) || null;
const enc = encodeURIComponent;

function pageToken() {
  const w = typeof window !== 'undefined' ? window : globalThis;
  const t = w && w.HQ_TOKEN;
  // an unreplaced __HQ_TOKEN__ placeholder (the file opened without HQ) counts as no token
  return typeof t === 'string' && !t.startsWith('__HQ_') ? t : '';
}

function errorFrom(status, body, text, route) {
  const message = (body && typeof body === 'object' && (body.error || body.reason || body.message)) || (text && text.trim().slice(0, 200)) || `HTTP ${status}`;
  const opts = { status, code: body && typeof body.code === 'string' ? body.code : '', route, body: body ?? (text || null) };
  return status === 401 || status === 403 ? new AuthError(String(message), opts) : new ApiError(String(message), opts);
}

function questionRef(q) {
  if (q && typeof q === 'object') return { task: String(q.task ?? q.taskId ?? ''), part: q.part ?? null };
  const s = String(q ?? '');
  const i = s.lastIndexOf('/');
  if (i > 0 && /^\d+$/.test(s.slice(i + 1))) return { task: s.slice(0, i), part: Number(s.slice(i + 1)) };
  return { task: s, part: null };
}

function query(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') q.set(k, v instanceof Date ? v.toISOString() : String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

// ---------- streamer mode (see the header) ----------
export const STREAMER_FLAG = 'hq-streamer';
export const STREAMER_WORDS_PATH = '/api/v2/streamer/words';
export const STREAMER_SNAPSHOT_KEY = 'hq-streamer-data-labels';
export const STREAMER_REFUSAL = 'Streamer mode is for showing, not acting: turn it off to do this.';
export const STREAMER_REFUSAL_STATUS = 423;
export const TASK_ID_SHAPE = /^\d{8}-\d{4}-[a-z0-9]{4}(?:\/\d{1,3})?$/;
const READS = new Set(['GET', 'HEAD']);
const EVENT_TYPE = /^[a-z][a-z0-9._:-]{0,63}$/;
const ID_MARK = -8.64e15;   // the earliest Date: a task id rides through swapAnswer as Date(ID_MARK + n), which no JSON holds

/**
 * @typedef {{
 *   on: () => boolean,
 *   refuses: (method?: string) => boolean,
 *   swap: <T>(value: T, path?: string) => Promise<T>,
 *   error: <E>(err: E, path?: string) => Promise<E>,
 *   event: <T>(ev: T) => Promise<T>,
 * }} StreamerGate
 */

/**
 * True while streamer mode is on: localStorage hq-streamer is 'on'. Read at every use; no storage or an error is off.
 * @arg {{ getItem: (k: string) => string | null } | null} [storage] the flag's store (default: globalThis.localStorage)
 * @returns {boolean}
 */
export function streamerOn(storage) {
  try {
    const s = storage !== undefined ? storage : globalThis.localStorage;
    return !!s && typeof s.getItem === 'function' && s.getItem(STREAMER_FLAG) === 'on';
  } catch { return false; }
}

const isWordsPath = (p) => String(p ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0].replace(/\/+$/, '') === STREAMER_WORDS_PATH;

// swapAnswer with every task-id shaped string kept: those ride through as marked Dates and come back as themselves
function swapKeepingIds(s, value) {
  const ids = [];
  const seen = new Map();
  const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
  const mark = (v) => {
    if (typeof v === 'string') {
      if (!TASK_ID_SHAPE.test(v)) return v;
      ids.push(v);
      return new Date(ID_MARK + ids.length - 1);
    }
    if (!v || typeof v !== 'object' || v instanceof Date) return v;
    if (seen.has(v)) return seen.get(v);
    if (Array.isArray(v)) { const a = []; seen.set(v, a); for (const x of v) a.push(mark(x)); return a; }
    const o = {};
    seen.set(v, o);
    for (const [k, x] of Object.entries(v)) put(o, k, mark(x));
    return o;
  };
  const marked = mark(value);
  const out = s.swapAnswer(ids.length ? marked : value);
  if (!ids.length) return out;
  const idOf = (v) => {
    const n = v instanceof Date ? v.getTime() - ID_MARK : -1;
    return Number.isInteger(n) && n >= 0 && n < ids.length ? ids[n] : null;
  };
  const back = new Set();
  const unmark = (v) => {
    const id = idOf(v);
    if (id !== null) return id;
    if (!v || typeof v !== 'object' || v instanceof Date || back.has(v)) return v;
    back.add(v);
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = unmark(v[i]); return v; }
    for (const k of Object.keys(v)) put(v, k, unmark(v[k]));
    return v;
  };
  return unmark(out);
}

function makeGate({ load, storage, session } = {}) {
  let loader = typeof load === 'function' ? load : null;
  /** @type {Promise<ReturnType<typeof createStreamer>> | null} */
  let ready = null;
  let saved = '';
  const on = () => streamerOn(storage);
  const sessionStore = () => {
    try {
      const s = session !== undefined ? session : globalThis.sessionStorage;
      return s && typeof s.getItem === 'function' && typeof s.setItem === 'function' ? s : null;
    } catch { return null; }
  };
  // the words, once per gate: never in a store, only inside the streamer instance
  const instance = () => (ready ||= (async () => {
    let words = {};
    try {
      const r = loader ? await loader() : null;
      if (r && typeof r === 'object' && r.words && typeof r.words === 'object' && !Array.isArray(r.words)) words = r.words;
    } catch { /* no words: default-deny still hides every free string */ }
    const s = createStreamer({ words });
    try {
      const raw = sessionStore()?.getItem(STREAMER_SNAPSHOT_KEY);
      if (raw && s.restore(JSON.parse(raw))) saved = raw;
    } catch { /* an unreadable snapshot: new labels */ }
    return s;
  })());
  const keep = (s) => {
    try {
      const raw = JSON.stringify(s.snapshot());
      if (raw === saved) return;
      sessionStore()?.setItem(STREAMER_SNAPSHOT_KEY, raw);
      saved = raw;
    } catch { /* a full or blocked session store: labels still hold for this page */ }
  };
  /** @type {StreamerGate & { use: (fn: unknown) => void }} */
  const gate = {
    on,
    refuses: (method) => on() && !READS.has(String(method || 'GET').toUpperCase()),
    async swap(value, path) {
      if (!on() || isWordsPath(path)) return value;
      const s = await instance();
      const out = swapKeepingIds(s, value);
      keep(s);
      return out;
    },
    async error(err, path) {
      if (!on() || isWordsPath(path) || !err || typeof err !== 'object') return err;
      const e = /** @type {{ message?: unknown, body?: unknown }} */ (err);
      const s = await instance();
      const out = swapKeepingIds(s, { message: String(e.message ?? ''), body: e.body === undefined ? null : e.body });
      try { e.message = out.message; } catch { /* a read-only message */ }
      if ('body' in e) { try { e.body = out.body; } catch { /* read-only */ } }
      keep(s);
      return err;
    },
    async event(ev) {
      if (!on()) return ev;
      const s = await instance();
      const out = swapKeepingIds(s, ev);
      const t = ev && typeof ev === 'object' ? /** @type {{ type?: unknown }} */ (ev).type : undefined;
      if (typeof t === 'string' && EVENT_TYPE.test(t) && s.swapText(t) === t && out && typeof out === 'object') /** @type {{ type?: unknown }} */ (out).type = t;
      keep(s);
      return out;
    },
    use(fn) { if (!loader && typeof fn === 'function') loader = /** @type {() => Promise<unknown>} */ (fn); },
  };
  return gate;
}

let pageGate = null;
/**
 * The streamer-mode gate both clients use (see the header). Without storage or session options it is the page's shared
 * gate (the first load given is the one it uses); with them, a gate of its own (tests).
 * @arg {{ load?: () => Promise<unknown>, storage?: { getItem: (k: string) => string | null } | null, session?: { getItem: (k: string) => string | null, setItem: (k: string, v: string) => void } | null }} [opts]
 * @returns {StreamerGate}
 */
export function streamerGate(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  if (o.storage !== undefined || o.session !== undefined) return makeGate(o);
  if (!pageGate) pageGate = makeGate({});
  pageGate.use(o.load);
  return pageGate;
}

export function createApi({ base = '', fetch = globalThis.fetch, token, live = true, sleep, fallbackMs = 60000, storage, session } = {}) {
  const fetchImpl = fetch;
  const wait = typeof sleep === 'function' ? sleep : defaultSleep;
  const root = String(base || '').replace(/\/+$/, '');
  // window.fetch needs the global as this; an injected fetch does not mind
  const doFetch = (url, init) => {
    if (typeof fetchImpl !== 'function') throw new TypeError('no fetch available');
    return fetchImpl.call(globalThis, url, init);
  };

  function authHeaders() {
    const h = {};
    const t = typeof token === 'function' ? token() : token;
    const tok = t === undefined || t === null ? pageToken() : String(t);
    if (tok) h['X-HQ-Token'] = tok;
    return h;
  }

  // streamer mode (see the header): the words load through request itself, whose words route is never swapped
  const gate = streamerGate({ storage, session, load: () => request('GET', STREAMER_WORDS_PATH) });
  async function request(method, path, body) {
    if (!gate.on()) return raw(method, path, body);
    const m = String(method || 'GET').toUpperCase();
    if (gate.refuses(m)) throw new ApiError(STREAMER_REFUSAL, { status: STREAMER_REFUSAL_STATUS, code: 'streamer-mode', route: `${m} ${path}` });
    let json;
    try { json = await raw(m, path, body); } catch (e) { throw await gate.error(e, path); }
    const out = await gate.swap(json, path);
    if (out !== json && out && typeof out === 'object' && STATUS.has(json)) STATUS.set(out, STATUS.get(json));
    return out;
  }

  async function raw(method, path, body) {
    const m = String(method || 'GET').toUpperCase();
    const route = `${m} ${path}`;
    const headers = { accept: 'application/json', ...authHeaders() };
    const init = { method: m, headers, credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined && m !== 'GET' && m !== 'HEAD') {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const waits = m === 'GET' ? RETRY_WAITS_MS : [];
    for (let attempt = 1; ; attempt++) {
      let res, text;
      try {
        res = await doFetch(root + path, init);
        text = await res.text();
      } catch (e) {
        if (attempt > waits.length) throw new NetworkError(`${route}: ${e && e.message ? e.message : 'network error'}`, { route, attempts: attempt, cause: e });
        await wait(waits[attempt - 1]);
        continue;
      }
      let json;
      try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
      if (!res.ok) throw errorFrom(res.status, json, text, route);
      if (json === undefined) throw new ApiError(`${route}: the answer is not JSON`, { status: res.status, code: 'bad-json', route, body: text });
      if (json && typeof json === 'object') STATUS.set(json, res.status);
      return json;
    }
  }

  const get = (path) => request('GET', path);
  const post = (path, body) => request('POST', path, body === undefined ? {} : body);
  const answer = (q, decision, text) => {
    const { task, part } = questionRef(q);
    const body = { decision };
    if (typeof text === 'string' && text.trim()) body.text = text;
    if (part !== null && part !== undefined && part !== '') body.part = part;
    return post(`/api/tasks/${enc(task)}/reply`, body);
  };

  const api = {
    request,

    // ---------- read adapters ----------
    overview: () => get('/api/v2/overview'),
    health: () => get('/api/v2/health'),
    // pause.md has no GET route (GET /api/v2/pause is 405); the state is mode.paused in the overview
    pauseState: () => get('/api/v2/overview').then((o) => ({ paused: (o && o.mode && o.mode.paused) || { on: false, since: null, by: null } })),
    modes: () => get('/api/v2/modes'),
    notes: (taskId) => get(`/api/v2/tasks/${enc(taskId)}/notes`),
    guardFlags: () => get('/api/v2/guard'),
    eventsRecent: (opts = {}) => get(`/api/v2/events${query({ since: opts.since, level: opts.level, limit: opts.limit })}`),
    tasks: () => get('/api/tasks'),
    task: (id) => get(`/api/tasks/${enc(id)}`),
    inbox: (opts = {}) => get(opts && opts.parked ? '/api/inbox?parked=1' : '/api/inbox'),   // parked parts too (the Needs you card)
    templates: () => get('/api/templates'),
    // the weekly reserve of every sign-in Partwise keeps one for (the Overview's Weekly reserve table)
    reserve: () => get('/api/v2/reserve'),

    // ---------- write adapters (never retried) ----------
    reply: (questionId, text) => answer(questionId, 'answer', text),
    approve: (questionId, text) => answer(questionId, 'approve', text),
    deny: (questionId, text) => answer(questionId, 'deny', text),
    pauseAll: (word) => post('/api/v2/pause', { on: true, confirm: word }),
    // the word is the screen's confirm step only: pause.md resumes with {on: false} and no word
    resumeAll: () => post('/api/v2/pause', { on: false }),
    unpauseSeat: (seat) => post('/api/v2/guard/unpause', { seat }),
    unpausePart: (taskId, part) => post('/api/v2/guard/unpause', { task: taskId, part }),
    setActiveMode: (mode) => post('/api/v2/modes', { active: mode }),
    // patch keys: flags, projects, schedule, fableNightlyCapPct (the server answers 400 for any other key)
    patchMode: (mode, patch = {}) => post('/api/v2/modes', { mode, ...patch }),
    createTask: (body) => post('/api/tasks', body),
    postNote: (taskId, text) => post(`/api/v2/tasks/${enc(taskId)}/notes`, { text }),
    // Task detail's Cancel task, the v1 route of dispatch.mjs handleTasksApi (answer {ok: true})
    cancelTask: (taskId) => post(`/api/tasks/${enc(taskId)}/cancel`, {}),
    // one sign-in's reserve and pick-last keys; body keys: reserve (the whole setting), lastResort, or both (the server
    // answers 400 for any other key)
    setReserve: (id, body) => post(`/api/v2/reserve/${enc(id)}`, body),
  };

  api.events = createEvents({ root, doFetch, authHeaders, live, fallbackMs, gate });
  return api;
}

// ---------- live events over a fetch stream (docs/api/events.md) ----------
function createEvents({ root, doFetch, authHeaders, live, fallbackMs, gate = null }) {
  const subs = new Set();
  const statusSubs = new Set();
  let status = 'off';
  let running = false;
  let gen = 0;              // bumps on every start and stop, so an old loop ends itself
  let ctrl = null;          // AbortController of the open stream
  let lastId = null;        // the last event id seen, sent back as Last-Event-ID
  let fallbackTimer = null;
  let waitTimer = null, waitDone = null;

  const setStatus = (s) => {
    if (s === status) return;
    status = s;
    for (const fn of [...statusSubs]) { try { fn(s); } catch { /* a listener error never stops the stream */ } }
  };
  const deliver = (ev) => {
    for (const fn of [...subs]) { try { fn(ev); } catch { /* same */ } }
  };
  // streamer mode: each event passes through the gate first, in order (a chain), and an event the gate cannot swap is
  // dropped, never shown as it came; off, events go out at once as before
  let queue = Promise.resolve();
  const emit = (ev) => {
    if (!gate || !gate.on()) return deliver(ev);
    queue = queue.then(() => gate.event(ev)).then(deliver, () => {});
  };
  const startFallback = () => {
    if (fallbackTimer || !(fallbackMs > 0)) return;
    fallbackTimer = setInterval(() => {
      if (!running) return;
      setStatus('fallback');
      emit({ type: 'refresh' });
    }, fallbackMs);
  };
  const stopFallback = () => { if (fallbackTimer) clearInterval(fallbackTimer); fallbackTimer = null; };
  // a reconnect wait that stop can cut short
  const pause = (ms) => new Promise((resolve) => {
    waitDone = resolve;
    waitTimer = setTimeout(() => { waitTimer = null; waitDone = null; resolve(); }, ms);
  });
  const cancelPause = () => { if (waitTimer) clearTimeout(waitTimer); waitTimer = null; if (waitDone) waitDone(); waitDone = null; };

  function handleBlock(block) {
    let id = null, type = null;
    const data = [];
    for (const line of block.split('\n')) {
      if (!line || line[0] === ':') continue;
      const c = line.indexOf(':');
      const field = c < 0 ? line : line.slice(0, c);
      let value = c < 0 ? '' : line.slice(c + 1);
      if (value[0] === ' ') value = value.slice(1);
      if (field === 'id') id = value;
      else if (field === 'event') type = value;
      else if (field === 'data') data.push(value);
    }
    if (!data.length) return;
    let ev;
    try { ev = JSON.parse(data.join('\n')); } catch { return; }
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return;
    if (id) lastId = id;
    emit({ ...ev, type: ev.type || type, id: id || ev.time || null });
  }

  async function read(body, my) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || my !== gen) return;
        buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          handleBlock(block);
        }
      }
    } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
    }
  }

  async function loop(my) {
    let attempt = 0;
    let wasLive = false;
    while (running && my === gen) {
      try {
        ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const headers = { accept: 'text/event-stream', ...authHeaders() };
        if (lastId) headers['Last-Event-ID'] = lastId;
        const res = await doFetch(root + STREAM_PATH, { method: 'GET', headers, credentials: 'same-origin', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
        if (my !== gen) { try { await res.body?.cancel(); } catch { /* closing anyway */ } return; }
        if (!res.ok || !res.body) { try { await res.body?.cancel(); } catch { /* same */ } throw new Error(`stream answered ${res.status}`); }
        attempt = 0;
        const back = wasLive || status === 'fallback';
        stopFallback();
        setStatus('live');
        // the stream is back: one refresh catches up whatever the replay cannot (it had no id yet)
        if (back) emit({ type: 'refresh' });
        wasLive = true;
        await read(res.body, my);
      } catch { /* a drop, a refusal or an abort: handled below */ }
      if (!running || my !== gen) return;
      if (status !== 'fallback') setStatus('reconnecting');
      startFallback();
      await pause(RECONNECT_WAITS_MS[Math.min(attempt++, RECONNECT_WAITS_MS.length - 1)]);
    }
  }

  const events = {
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      subs.add(fn);
      if (live && !running) events.start();
      return () => { subs.delete(fn); };
    },
    status: () => status,
    onStatus(fn) {
      if (typeof fn !== 'function') return () => {};
      statusSubs.add(fn);
      return () => { statusSubs.delete(fn); };
    },
    start() {
      if (!live || running) return;
      running = true;
      const my = ++gen;
      setStatus('reconnecting');
      startFallback();
      loop(my);
    },
    stop() {
      running = false;
      gen++;
      try { ctrl?.abort(); } catch { /* already closed */ }
      ctrl = null;
      stopFallback();
      cancelPause();
      setStatus('off');
    },
  };
  return events;
}
