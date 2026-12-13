// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// v2 route for the kill switch (docs/api/pause.md), plugged in by hq.mjs's v2 glue:
//   POST /api/v2/pause  {"on": true, "confirm": "PAUSE"} pauses, {"on": false} resumes
//   -> { paused: { on, since, by }, stopped: n }
// Pausing writes paused into runtime/modes.json (lib/pause.mjs) and stops every run this server's
// dispatcher holds (stopAllRuns); the dispatcher's tick also stops runs and starts none while
// modes.json says paused, so a dispatcher in another server follows within one tick.
// handle(req, res, body, ctx) returns false for any path it does not own. hq.mjs checks the token
// before calling it. ctx = { url, query, port, log, send, getData }.
import { writePaused } from '../pause.mjs';   // the write logs nothing; this route's one event names the changes
import { emitEvent } from '../events.mjs';

export const CONFIRM = 'PAUSE';

export async function handle(req, res, body, ctx) {
  const { url, send, log } = ctx;
  if (url !== '/api/v2/pause') return false;
  if (req.method !== 'POST') return send(res, 405, { error: `${req.method} not allowed on ${url}: use POST` }), true;
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.on !== 'boolean') return send(res, 400, { error: 'on must be true or false' }), true;
  if (b.on && b.confirm !== CONFIRM) return send(res, 400, { error: `pausing needs "confirm": "${CONFIRM}"` }), true;
  const by = 'owner';
  const { paused, text: changed } = writePaused({ on: b.on, by });
  let stopped = 0;
  if (b.on) {
    // the same module instance hq.mjs loaded: JOBS holds this server's running seat runs (none when it does not dispatch)
    try { stopped = (await import('../dispatch.mjs')).stopAllRuns('paused by the user'); }
    catch (e) { log?.(`pause: could not stop runs here: ${e.message}`); }
    emitEvent({ type: 'pause-on', level: 'high', text: `Kill switch on (by ${by}): no new runs, ${stopped} running seat run(s) stopped and re-queued; ${changed}` });
  } else {
    emitEvent({ type: 'pause-off', level: 'info', text: `Kill switch off (by ${by}): dispatch resumes; ${changed}` });
  }
  log?.(`kill switch ${b.on ? 'on' : 'off'}${b.on ? `, ${stopped} run(s) stopped` : ''}`);
  return send(res, 200, { paused, stopped }), true;
}
