// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the app's one
// live channel and its link state. The rules themselves are pure, in dashboard/lib/live-rules.js (tests/ui/ui-live.mjs).
// - startLive(client) opens the one fetch stream on GET /api/v2/events/stream (EventSource cannot send X-HQ-Token),
//   sends the last id as Last-Event-ID on a reconnect (waits 0.5, 1, 2, 4, 8, then 15 s) and turns each event into
//   invalidations of the query keys: 300 ms after the event, at most one refetch per key a second, and a running
//   fetch is joined, never cancelled (one request in flight per key).
// - A 401 (lib/api.ts raises hq:401, or the stream or the probe answers one): on localhost or 127.0.0.1 HQ restarted
//   with a new token ('restarted'), on any other host HQ refused the page ('unpaired'). The stream closes and
//   every active query runs one last round, so each lands its own 401 (a page that reads its query's error, like
//   App.tsx's top bar until, shows it instead of frozen data); then every query stops (TanStack's onlineManager goes
//   offline, so no request leaves; cached data stays) and one probe runs every 10 s; a 200 clears it. A 401 always
//   wins over offline.
// - Offline is a probe that could not reach HQ. A stream that cannot connect, a query's network error or the browser
//   going offline start a probe; while offline one runs every 10 s too, so a server that comes back with a new token
//   turns an open local tab to 'restarted' within 10 s, never leaving it on 'offline'. Nothing is wiped.
// - A new build: an answer's x-hq-sha (lib/api.ts raises hq:sha) or an hq-up event naming another sha than
//   window.HQ_SHA; hq-up, drain-restart and stale-code run a build check. The page then reloads by itself when the tab
//   is hidden or at the next hash route change, never while an input, textarea or contenteditable has focus or a
//   textarea holds text, and never within 30 s of its last reload. reloadPage raises hq:before-reload on window
//   first (the composer saves drafts on it).
// Exports: startLive(client) -> stop; useLink (the top bar word); useLive (the banner inputs); pollInterval(key)
// for a page hook's refetchInterval and isPollPolicy; POLL_KEYS; retryNow; markNewBuild; reloadPage;
// RELOAD_AT_KEY; inReach and whenInReach (lib/lazy-page.ts).
import { useSyncExternalStore } from 'react';
import { onlineManager, type QueryCacheNotifyEvent, type QueryClient } from '@tanstack/react-query';
import { send, statusOf } from './api';
import {
  authOf401, baseInterval, canSelfReload, EVENT_KEYS, intervalFor, invalidateDelay, isBuildEvent, linkOf, nextInterval,
  parseFrame, POLL_BASE_MS, PROBE_MS, queriesRun, queryKeysFor, reloadOrBanner, shaChanged, streamDelay,
} from '../../../lib/live-rules.js';

export type Link = 'live' | 'offline' | 'restarted' | 'unpaired';
export interface LiveState {
  link: Link;
  auth: 'ok' | 'restarted' | 'unpaired';   // set by a 401, cleared only by a probe's 200 (or a reload)
  offline: boolean;                        // the last probe could not reach HQ
  retryAt: number | null;                  // while offline: when the next try runs ("retrying in N s")
  newBuild: boolean;                       // HQ runs another build than this page
}

const STREAM_PATH = '/api/v2/events/stream';
const PROBE_PATH = '/api/v2/counts';   // the cheapest route that checks the token (docs/api/counts.md)
const BUILD_CHECK_MS = 300;
// sessionStorage: when the app last reloaded itself. The loop guard in lib/lazy-page.ts reads it, so a reload this
// module makes also counts against a second chunk failure within 30 s.
export const RELOAD_AT_KEY = 'hq-app-reloaded-at';
// the query keys; main.tsx gives each one pollInterval(key) as its default refetchInterval
export const POLL_KEYS: readonly string[] = Object.keys(POLL_BASE_MS);

// ---------- the store (useSyncExternalStore) ----------
let state: LiveState = { link: 'live', auth: 'ok', offline: false, retryAt: null, newBuild: false };
const subs = new Set<() => void>();
let browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
let lastRound = false;   // a 401's last round runs (see denied)
// queries run only while the browser is online and HQ takes this page's token, and through a 401's last round
const syncOnline = () => onlineManager.setOnline(queriesRun({ browserOnline, auth: state.auth, lastRound }));

function patch(p: Partial<LiveState>) {
  const next = { ...state, ...p };
  next.link = linkOf(next);
  if ((Object.keys(next) as (keyof LiveState)[]).every((k) => next[k] === state[k])) return;
  state = next;
  syncOnline();
  for (const fn of [...subs]) fn();
}
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };
const snapshot = () => state;
const linkSnapshot = () => state.link;
export const useLive = (): LiveState => useSyncExternalStore(subscribe, snapshot, snapshot);
export const useLink = (): Link => useSyncExternalStore(subscribe, linkSnapshot, linkSnapshot);

// ---------- the stream ----------
let client: QueryClient | null = null;
let streamGen = 0;                        // bumps on every start and stop, so an old loop ends itself
let ctrl: AbortController | null = null;
let lastId = '';                          // the last event id seen, sent back as Last-Event-ID
let streamAt: number | null = null;       // when the next connect runs
let wake: (() => void) | null = null;     // cuts a reconnect wait short

// the page's token, with api.ts's placeholder rule (a remote page has none)
const token = () => { const t = window.HQ_TOKEN || ''; return t && !t.includes('HQ_TOKEN') ? t : ''; };
const drop = (res: Response) => { res.body?.cancel().catch(() => { /* closing anyway */ }); };

function startStream() { void loop(++streamGen); }
function stopStream() {
  streamGen++;
  try { ctrl?.abort(); } catch { /* closed already */ }
  ctrl = null;
  wakeUp();
}
function wakeUp() { const w = wake; wake = null; w?.(); }
function wait(ms: number) {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(id); if (wake === done) wake = null; streamAt = null; retryAtNow(); resolve(); };
    const id = window.setTimeout(done, ms);
    wake = done;
    streamAt = Date.now() + ms;
    retryAtNow();
  });
}

async function loop(my: number) {
  let attempt = 0, seen = false;
  while (my === streamGen && client && state.auth === 'ok') {
    let opened = false;
    try {
      ctrl = new AbortController();
      const headers: Record<string, string> = { accept: 'text/event-stream' };
      const t = token();
      if (t) headers['X-HQ-Token'] = t;
      if (lastId) headers['Last-Event-ID'] = lastId;
      const res = await fetch(STREAM_PATH, { headers, credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal });
      if (my !== streamGen) { drop(res); return; }
      if (shaChanged(window.HQ_SHA, res.headers.get('x-hq-sha'))) markNewBuild();
      if (res.status === 401) { drop(res); denied(); return; }
      if (res.ok && res.body) {
        opened = true;
        attempt = 0;
        reachable();
        if (seen) EVENT_KEYS.forEach(refetchSoon);   // back after a drop: catch up what a replay cannot (no id yet)
        seen = true;
        await read(res.body, my);
      } else drop(res);   // HQ answered without a stream (a 5xx while it restarts): try again, not offline
    } catch {
      if (my !== streamGen) return;                    // stopped
      if (!opened && !state.offline) void probe();     // could not connect: the probe tells offline from a 401
    }
    if (my !== streamGen || state.auth !== 'ok') return;
    await wait(streamDelay(attempt++));
  }
}

async function read(body: ReadableStream<Uint8Array>, my: number) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || my !== streamGen) return;
      buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const frame = parseFrame(buf.slice(0, i));
        buf = buf.slice(i + 2);
        if (frame) onEvent(frame);
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* released already */ }
  }
}

function onEvent(f: { id: string | null; event: string | null; data: Record<string, unknown> }) {
  if (f.id) lastId = f.id;
  for (const key of queryKeysFor(f.event)) refetchSoon(key);
  if (!isBuildEvent(f.event)) return;
  if (f.event === 'hq-up' && shaChanged(window.HQ_SHA, f.data.commit)) markNewBuild();
  buildCheckSoon();
}

// 300 ms after the first event (later ones join it), never sooner than 1 s after the key's last refetch
const timers = new Map<string, number>();
const lastRun = new Map<string, number>();
function refetchSoon(key: string) {
  if (!client || timers.has(key)) return;
  timers.set(key, window.setTimeout(() => {
    timers.delete(key);
    lastRun.set(key, Date.now());
    void client?.invalidateQueries({ queryKey: [key] }, { cancelRefetch: false });
  }, invalidateDelay(Date.now(), lastRun.get(key) ?? -Infinity)));
}

// any answer carries x-hq-sha, and lib/api.ts raises hq:sha when it names another build
let buildTimer = 0;
function buildCheckSoon() {
  if (buildTimer) return;
  buildTimer = window.setTimeout(() => {
    buildTimer = 0;
    send('GET', PROBE_PATH).catch(() => { /* a 401 or a network error has its own handling */ });
  }, BUILD_CHECK_MS);
}

// ---------- the probe: offline or a 401, settled every 10 s ----------
let probing = false;
let probeTimer = 0;
let probeAt: number | null = null;

function probeLater() {
  window.clearTimeout(probeTimer);
  probeAt = Date.now() + PROBE_MS;
  probeTimer = window.setTimeout(probe, PROBE_MS);
  retryAtNow();
}
async function probe() {
  if (probing || !client) return;
  probing = true;
  window.clearTimeout(probeTimer);
  probeTimer = 0;
  probeAt = null;
  let status: number | null;
  try { status = (await send('GET', PROBE_PATH)).status; } catch (e) { status = statusOf(e); }
  probing = false;
  if (!client) return;
  if (status === 401) denied();
  else if (status === null || !Number.isFinite(status)) { if (state.auth === 'ok') patch({ offline: true }); }
  else if (status >= 200 && status < 300) cleared();
  else reachable();   // HQ answered (a 5xx while it restarts): not offline, and only a 200 clears a 401
  if (state.auth !== 'ok' || state.offline) probeLater();
  retryAtNow();
}

let roundGen = 0;
function denied() {
  if (state.auth !== 'ok') return;
  stopStream();
  const my = ++roundGen;
  const end = () => { if (my === roundGen) { roundGen++; lastRound = false; syncOnline(); } };
  lastRound = true;
  patch({ auth: authOf401(window.location.hostname), offline: false });
  // the last round: every active query asks once more and lands its own 401 (never retried), then every query stops;
  // an answer that never comes holds them at most one probe interval
  window.setTimeout(end, PROBE_MS);
  void client?.refetchQueries({ type: 'active' }).finally(end);
  probeLater();
}
function cleared() {
  const was = state.auth;
  patch({ auth: 'ok', offline: false });
  if (was !== 'ok') startStream();   // the token works again: the stream and every query come back
  else wakeUp();                     // connect now instead of finishing the wait
}
function reachable() {
  if (!state.offline) return;
  patch({ offline: false });
  wakeUp();
}
function retryAtNow() {
  const next = [probeAt, streamAt].filter((x): x is number => x !== null);
  patch({ retryAt: state.offline && next.length ? Math.min(...next) : null });
}

// "Retry now" on the Offline banner: probe at once and connect the stream without waiting
export function retryNow() { void probe(); wakeUp(); }

// For lib/lazy-page.ts. inReach: can the page reach the server now? It probes at once (or waits up to 3 s for the probe
// in flight), so the Offline banner shows as soon as it cannot; a 401 counts as in reach (the server is up).
// whenInReach: resolves once the live check reads in reach again (at once when it already does).
export async function inReach(): Promise<boolean> {
  if (!probing) await probe();
  else await new Promise<void>((done) => { const off = subscribe(() => { off(); done(); }); window.setTimeout(() => { off(); done(); }, 3000); });
  return !state.offline;
}
export function whenInReach(): Promise<void> {
  if (!state.offline) return Promise.resolve();
  return new Promise((done) => { const off = subscribe(() => { if (!state.offline) { off(); done(); } }); });
}

// ---------- a new build ----------
export function markNewBuild() {
  if (state.newBuild) return;
  patch({ newBuild: true });
  if (document.visibilityState === 'hidden') selfReload();
}
function selfReload() {
  if (!state.newBuild) return;
  // never twice within 30 s: a build whose chunks are missing would otherwise reload a hidden tab in a loop
  let last = NaN;
  try { last = Number(window.sessionStorage.getItem(RELOAD_AT_KEY) || 0); } catch { return; }
  if (reloadOrBanner(Date.now(), last) === 'banner') return;
  const a = document.activeElement as HTMLElement | null;
  const typed = Array.from(document.querySelectorAll('textarea')).some((t) => t.value.trim() !== '');
  if (canSelfReload({ activeTag: a?.tagName, activeEditable: !!a?.isContentEditable, textareaHasText: typed })) reloadPage();
}
// Every reload the app makes: note the time (the loop guard), let drafts save on hq:before-reload, then reload.
export function reloadPage() {
  try { window.sessionStorage.setItem(RELOAD_AT_KEY, String(Date.now())); } catch { /* storage off: the reload still runs */ }
  window.dispatchEvent(new Event('hq:before-reload'));
  window.location.reload();
}

// ---------- the poll policy ----------
// What refetchInterval hands the function: only the fields it reads.
interface PollQuery { queryHash: string; state: { fetchStatus: string; dataUpdatedAt: number; errorUpdatedAt: number } }
const started = new Map<string, number>();                            // queryHash -> when its fetch started
const current = new Map<string, { base: number; interval: number }>();  // queryHash -> its interval now
const policies = new WeakSet<object>();                               // every function pollInterval made

// true for a refetchInterval made by pollInterval: main.tsx turns refetchIntervalInBackground on for those queries only
export const isPollPolicy = (refetchInterval: unknown): boolean => typeof refetchInterval === 'function' && policies.has(refetchInterval);

// A page hook's refetchInterval: the key's base (opts.base overrides it), one
// doubling per answer slower than 2 s up to 30 s, one halving per fast answer back to the base, 30 s in a hidden tab.
// false for a key the policy does not poll. The hidden tab keeps polling: main.tsx sets refetchIntervalInBackground
// for every query on the policy (isPollPolicy), while a hook with its own fixed number keeps today's hidden-tab pause.
export function pollInterval(key: string, opts: { base?: number } = {}) {
  const policy = (query: PollQuery): number | false => {
    const base = opts.base ?? baseInterval(key);
    if (!base) return false;
    const h = query.queryHash;
    let c = current.get(h);
    if (!c || c.base !== base) c = { base, interval: base };
    const s = started.get(h), end = Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt);
    if (s !== undefined && query.state.fetchStatus === 'idle' && end >= s) {
      started.delete(h);
      c = { base, interval: nextInterval(c.interval, end - s, base) };
    }
    current.set(h, c);
    return intervalFor({ base, current: c.interval, hidden: document.visibilityState === 'hidden' });
  };
  policies.add(policy);
  return policy;
}

function onCache(e: QueryCacheNotifyEvent) {
  const h = e.query.queryHash;
  if (e.type === 'removed') { started.delete(h); current.delete(h); return; }
  if (e.type !== 'updated') return;
  const a = e.action;
  if (a.type === 'fetch' || a.type === 'continue') started.set(h, Date.now());
  else if (a.type === 'pause') started.delete(h);   // time spent paused is not the answer's time
  else if ((a.type === 'failed' || a.type === 'error') && a.error instanceof TypeError && statusOf(a.error) === null) {
    if (!state.offline) void probe();   // a network failure: is HQ still there? (while offline the 10 s probe runs)
  } else if (a.type === 'success' && !a.manual) reachable();
}

// ---------- start and stop ----------
let stopCurrent: (() => void) | null = null;

// Opens the stream and starts watching; call it once, at module level (main.tsx), so StrictMode never opens two.
export function startLive(qc: QueryClient): () => void {
  stopCurrent?.();
  client = qc;
  const offCache = qc.getQueryCache().subscribe(onCache);
  const on401 = () => denied();
  const onSha = () => markNewBuild();
  const onVisibility = () => { if (document.visibilityState === 'hidden') selfReload(); };
  const onRoute = () => selfReload();
  window.addEventListener('hq:401', on401);
  window.addEventListener('hq:sha', onSha);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('hashchange', onRoute);
  // the browser's own online and offline events still count, and each one starts a probe
  onlineManager.setEventListener(() => {
    const on = () => { browserOnline = navigator.onLine !== false; syncOnline(); void probe(); };
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  });
  syncOnline();
  startStream();
  const stop = () => {
    if (stopCurrent !== stop) return;
    stopCurrent = null;
    client = null;
    stopStream();
    offCache();
    window.removeEventListener('hq:401', on401);
    window.removeEventListener('hq:sha', onSha);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('hashchange', onRoute);
    for (const id of timers.values()) clearTimeout(id);
    timers.clear();
    window.clearTimeout(probeTimer);
    window.clearTimeout(buildTimer);
    probeTimer = buildTimer = 0;
    probeAt = null;
    roundGen++;
    lastRound = false;
  };
  stopCurrent = stop;
  return stop;
}
