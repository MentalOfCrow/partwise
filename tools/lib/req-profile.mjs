// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Per-route and per-timer timing of the HQ server's event loop.
// One per process; the server starts it first thing (hq.mjs serve). It answers two questions: how long each route and
// each timer keeps the loop busy (stats), and which of them ran during a block (attribute), which loop-health.mjs
// records for every block over 200 ms so the next fix has a target.
//   startProfile            patches setTimeout, setInterval and setImmediate so each callback runs under its timer's
//                             label ("timer lib/dispatch.mjs:1605", the line that set it), and enables an async hook that
//                             times every callback the loop runs (timers, I/O, promise jobs) and charges the time to the
//                             label in effect (AsyncLocalStorage): a route's or a timer's awaits keep its label. A second
//                             call is a no-op. HQ_LOOP_PROFILE=0 leaves everything unpatched (the rollback).
//   profileRequest(handler)   the server's request handler, wrapped: each request runs under "<METHOD> <route>"
//                             (routeOf) and is timed from its start to the response's end
//   attribute(startMs, endMs) { by, kind, ms, share, also } for the label that kept the loop busiest in that window of
//                             performance.now ms (BUCKET_MS buckets, the last BUCKETS of them), or null when nothing ran
//   stats                   { since, routes: [{ label, n, avgMs, maxMs, syncMs, syncMaxMs }], timers: [{ label, runs,
//                             syncMs, maxMs }] }, each sorted by syncMs (busy ms) and cut to PROFILE_TOP
//   routeOf(method, url)      the route label: GET /api/tasks/?x=1 -> GET /api/tasks/:id
//   createProfiler(opts)      PURE seams for tests: { now } injected; charge, runAs, attribute and stats
//   stopProfile             tests: unpatch and disable the hook
// Time outside any label (a callback whose resource was made before the patch) counts as "(other)".
import { AsyncLocalStorage, createHook } from 'node:async_hooks';
import { promisify } from 'node:util';

export const BUCKET_MS = 100;
export const BUCKETS = 128;          // 12.8 s of history: attribute is asked right after a block
export const PROFILE_TOP = 12;
const OTHER = { label: '(other)', kind: 'other', syncMs: 0 };

const TASK_ID_RE = /\b\d{8}-\d{4}-[0-9a-f]{4}\b/g;
export function routeOf(method, url) {
  const p = String(url || '/').split('?')[0];
  if (!p.startsWith('/api/') && p !== '/data.js' && p !== '/health') return `${method} (static)`;
  const segs = p.replace(TASK_ID_RE, ':id').split('/').filter(Boolean).slice(0, 5).map((s) => (/^\d+$/.test(s) ? ':n' : s.length > 40 ? ':x' : s));
  return `${method} /${segs.join('/')}`;
}

// The line that set a timer, as "lib/dispatch.mjs:1605" (the path under tools/), from a captured stack.
const SELF = /req-profile\.mjs/;
export function siteOf(stack) {
  for (const line of String(stack || '').split('\n').slice(1)) {
    if (SELF.test(line) || /\(node:|at node:|\[native code\]/.test(line)) continue;
    const m = line.match(/([^\s(]+?):(\d+):\d+\)?\s*$/);
    if (!m) continue;
    const file = m[1].replace(/\\/g, '/').replace(/^file:\/\/\//, '');
    const i = file.lastIndexOf('/tools/');
    return `${i >= 0 ? file.slice(i + 7) : file.split('/').slice(-2).join('/')}:${m[2]}`;
  }
  return '?';
}

export function createProfiler({ now = () => performance.now(), bucketMs = BUCKET_MS, buckets = BUCKETS } = {}) {
  const ring = Array.from({ length: buckets }, () => ({ i: -1, by: new Map() }));
  const labels = new Map();   // label -> { label, kind, n, totalMs, maxMs, syncMs, syncMaxMs, runs }
  const since = Date.now();
  let cur = null, curAt = 0;
  const stack = [];
  const statOf = (s) => { let x = labels.get(s.label); if (!x) labels.set(s.label, x = { label: s.label, kind: s.kind, n: 0, totalMs: 0, maxMs: 0, syncMs: 0, syncMaxMs: 0 }); return x; };
  // a stretch of busy time [a, b) for one label: its total, its request's or run's own sum, and the buckets it spans
  function charge(s, a, b) {
    const ms = b - a;
    if (!(ms > 0) || !s) return;
    statOf(s).syncMs += ms;
    s.syncMs = (s.syncMs || 0) + ms;
    for (let i = Math.floor(a / bucketMs), last = Math.floor(b / bucketMs); i <= last; i++) {
      const slot = ring[((i % buckets) + buckets) % buckets];
      if (slot.i !== i) { slot.i = i; slot.by.clear(); }
      const part = Math.min(b, (i + 1) * bucketMs) - Math.max(a, i * bucketMs);
      if (part > 0) slot.by.set(s, (slot.by.get(s) || 0) + part);
    }
  }
  // the async hook: a callback starts (nested ones keep a stack) and ends
  const before = (s) => { const t = now(); if (cur) charge(cur, curAt, t); stack.push(cur); cur = s || OTHER; curAt = t; };
  const after = () => { const t = now(); if (cur) charge(cur, curAt, t); cur = stack.length ? stack.pop() : null; curAt = t; };
  // fn under s from here on (a timer's callback, a request handler): charged to s, not to the resource that ran it
  function runAs(s, fn) {
    const t = now();
    if (cur) charge(cur, curAt, t);
    const outer = cur;
    cur = s; curAt = t;
    try { return fn(); } finally { const t2 = now(); charge(cur, curAt, t2); cur = outer; curAt = t2; }
  }
  function attribute(startMs, endMs) {
    const sum = new Map();
    for (let i = Math.floor(startMs / bucketMs), last = Math.floor(endMs / bucketMs); i <= last; i++) {
      const slot = ring[((i % buckets) + buckets) % buckets];
      if (slot.i !== i) continue;
      for (const [s, ms] of slot.by) { const k = s.label; const x = sum.get(k) || { kind: s.kind, ms: 0 }; x.ms += ms; sum.set(k, x); }
    }
    const rows = [...sum].sort((a, b) => b[1].ms - a[1].ms);
    if (!rows.length) return null;
    const span = Math.max(1, endMs - startMs);
    const [[by, top], ...rest] = rows;
    return { by, kind: top.kind, ms: Math.round(top.ms), share: Math.min(1, Math.round((top.ms / span) * 100) / 100), also: rest.slice(0, 2).map(([k, v]) => ({ by: k, ms: Math.round(v.ms) })) };
  }
  // a request or a timer run that ended: n, its time from start to end (routes) and its own busy time
  function done(s, totalMs = null) {
    const x = statOf(s);
    x.n++;
    if (Number.isFinite(totalMs)) { x.totalMs += totalMs; x.maxMs = Math.max(x.maxMs, totalMs); }
    x.syncMaxMs = Math.max(x.syncMaxMs, s.syncMs || 0);
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  function stats({ top = PROFILE_TOP } = {}) {
    const all = [...labels.values()].sort((a, b) => b.syncMs - a.syncMs);
    return {
      since: new Date(since).toISOString(),
      routes: all.filter((x) => x.kind === 'route').slice(0, top).map((x) => ({ label: x.label, n: x.n, avgMs: x.n ? r1(x.totalMs / x.n) : null, maxMs: r1(x.maxMs), syncMs: Math.round(x.syncMs), syncMaxMs: r1(x.syncMaxMs) })),
      timers: all.filter((x) => x.kind !== 'route').slice(0, top).map((x) => ({ label: x.label, runs: x.n, syncMs: Math.round(x.syncMs), maxMs: r1(x.syncMaxMs) })),
    };
  }
  return { charge, before, after, runAs, attribute, done, stats, current: () => cur };
}

// ---------- the server's profiler ----------
const als = new AsyncLocalStorage();
let prof = null, hook = null;
const saved = {};
export const profileOn = () => process.env.HQ_LOOP_PROFILE !== '0';
function wrapTimer(name) {
  const orig = globalThis[name];
  saved[name] = orig;
  const wrapped = function (fn, ...rest) {
    if (typeof fn !== 'function' || !prof) return orig.call(this, fn, ...rest);
    const holder = {};
    const lim = Error.stackTraceLimit;
    Error.stackTraceLimit = 4;
    Error.captureStackTrace(holder, wrapped);
    Error.stackTraceLimit = lim;
    const label = `timer ${siteOf(holder.stack)}`;
    const p = prof;
    const run = function (...args) {
      const s = { label, kind: 'timer', syncMs: 0 };
      try { return p.runAs(s, () => als.run(s, () => fn.apply(this, args))); } finally { p.done(s); }
    };
    return orig.call(this, run, ...rest);
  };
  const custom = orig[promisify.custom];
  if (custom) Object.defineProperty(wrapped, promisify.custom, { value: custom });
  globalThis[name] = wrapped;
}
export function startProfile() {
  if (prof || !profileOn()) return prof;
  prof = createProfiler();
  for (const name of ['setTimeout', 'setInterval', 'setImmediate']) wrapTimer(name);
  // an error thrown in an async hook ends the process: none gets out
  hook = createHook({ before() { try { prof?.before(als.getStore()); } catch {} }, after() { try { prof?.after(); } catch {} } }).enable();
  return prof;
}
export function stopProfile() {
  hook?.disable(); hook = null;
  for (const [name, fn] of Object.entries(saved)) globalThis[name] = fn;
  prof = null;
}
export function profileRequest(handler) {
  return function (req, res, ...rest) {
    if (!prof) return handler.call(this, req, res, ...rest);
    const s = { label: routeOf(req.method, req.url), kind: 'route', syncMs: 0 };
    const t0 = performance.now();
    const p = prof;
    let ended = false;
    const end = () => { if (!ended) { ended = true; p.done(s, performance.now() - t0); } };
    // a response that is no stream (a caller's own object, a test's fake listener): timed to the handler's end
    const stream = typeof res?.once === 'function';
    if (stream) { res.once('finish', end); res.once('close', end); }
    const r = p.runAs(s, () => als.run(s, () => handler.call(this, req, res, ...rest)));
    if (!stream) Promise.resolve(r).then(end, end);
    return r;
  };
}
export const attribute = (startMs, endMs) => prof?.attribute(startMs, endMs) ?? null;
export const stats = (opts) => prof?.stats(opts) ?? null;
