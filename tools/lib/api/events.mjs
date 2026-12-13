// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// v2 routes for the event log (docs/api/events.md), plugged in by hq.mjs's v2 glue:
//   GET /api/v2/events?since=<iso>&level=<info|warn|high>&limit=<n>  -> { events, now }
//   GET /api/v2/events/stream  server-sent events, replay from Last-Event-ID or ?since=, ping every 25 s
// handle(req, res, body, ctx) returns false for any path it does not own. hq.mjs checks the token
// before calling it. ctx = { url, query, port, log, send, getData }.
import { readEvents, onEvents, parseSince, parseLevel } from '../events.mjs';

export const PING_MS = 25 * 1000;
export const LIMIT_MAX = 1000;
const REPLAY_PAGES = 20;                  // a replay sends at most REPLAY_PAGES * LIMIT_MAX events
const STREAM_BUFFER_MAX = 1 << 20;        // a client this far behind is dropped; it reconnects with Last-Event-ID

// The shared query of both routes: { since, level, limit } or { error }.
function parseQuery(query) {
  const since = query.get('since') || null;
  const level = query.get('level') || null;
  const limitRaw = query.get('limit');
  if (since !== null && !Number.isFinite(parseSince(since))) return { error: `bad since "${since.slice(0, 40)}": use an ISO date-time with a zone, for example 2026-10-14T02:30:00.000Z` };
  if (level !== null && !parseLevel(level)) return { error: `bad level "${level.slice(0, 20)}": use info, warn or high` };
  let limit = 200;
  if (limitRaw !== null && limitRaw !== '') {
    if (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1) return { error: `bad limit "${limitRaw.slice(0, 20)}": use a whole number from 1 to ${LIMIT_MAX}` };
    limit = Math.min(Number(limitRaw), LIMIT_MAX);
  }
  return { since, level, limit };
}

const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ');
const frame = (e) => `id: ${clean(e.time)}\nevent: ${clean(e.type)}\ndata: ${JSON.stringify(e)}\n\n`;

function stream(req, res, q) {
  // EventSource sends Last-Event-ID on reconnect; it wins over ?since=. A bad header is ignored.
  const lastId = req.headers['last-event-id'];
  const since = typeof lastId === 'string' && Number.isFinite(parseSince(lastId.trim())) ? lastId.trim() : q.since;
  const minRank = { info: 0, warn: 1, high: 2 }[q.level || 'info'];
  const wanted = (e) => ({ info: 0, warn: 1, high: 2 }[e.level] ?? 0) >= minRank;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
  let open = true;
  const write = (s) => {
    if (!open) return;
    res.write(s);
    if (res.writableLength > STREAM_BUFFER_MAX) close();
  };
  // subscribe before the replay so nothing falls between them; events the replay already sent are skipped
  const held = [];
  let replaying = true;
  const sent = new Set();
  const deliver = (e) => {
    if (!wanted(e)) return;
    const key = JSON.stringify(e);
    if (sent.has(key)) return;
    write(frame(e));
  };
  const unsubscribe = onEvents((e) => (replaying ? held.push(e) : deliver(e)));
  const ping = setInterval(() => write(': ping\n\n'), PING_MS);
  function close() {
    if (!open) return;
    open = false;
    clearInterval(ping);
    unsubscribe();
    res.end();
  }
  // res, not req: a request's 'close' can fire once its (empty) body is read, long before the client goes
  res.on('close', close);
  res.on('error', close);
  write(`: hq events stream ${new Date().toISOString()}\nretry: 5000\n\n`);
  if (since) {
    let cursor = since;
    for (let page = 0; page < REPLAY_PAGES && open; page++) {
      const list = readEvents({ since: cursor, level: q.level, limit: LIMIT_MAX });
      for (const e of list) { sent.add(JSON.stringify(e)); write(frame(e)); }
      if (list.length < LIMIT_MAX) break;
      cursor = list.at(-1).time;
    }
  }
  replaying = false;
  for (const e of held.splice(0)) deliver(e);
}

export async function handle(req, res, body, ctx) {
  const { url, query, send } = ctx;
  if (url !== '/api/v2/events' && url !== '/api/v2/events/stream') return false;
  if (req.method !== 'GET') return send(res, 405, { error: `${req.method} not allowed on ${url}: use GET` }), true;
  const q = parseQuery(query || new URLSearchParams());
  if (q.error) return send(res, 400, { error: q.error }), true;
  if (url === '/api/v2/events') return send(res, 200, { events: readEvents(q), now: new Date().toISOString() }), true;
  stream(req, res, q);
  return true;
}
