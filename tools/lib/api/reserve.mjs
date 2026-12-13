// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// v2 routes for the weekly reserve (tools/lib/weekly-reserve.mjs, one sign-in: main, "Your sign-in"), plugged in by
// hq.mjs's v2 glue (V2_MODULES):
//   GET  /api/v2/reserve                -> 200 { now, limits, rows: [row] }, one row per id the reserve is kept for.
//        row (weekly-reserve.mjs reserveView): { id, label, on, settings, lastResort, reading, usedPct, leftPct,
//        resetAt, readingAt, stale, daysLeft, floorPct, next: { at, floorPct, words } | null, held, until, line, chip }.
//        on: the reserve is on; floorPct: today's floor (null with no reading or no rows); next: the next floor change
//        and its time; leftPct: the week left; held: nothing new starts (line says why, chip in a few words).
//        limits: reserve-rule.js RESERVE_LIMITS, the bounds a form checks before it sends. A read asks for no fresh
//        reading and writes nothing.
//   POST /api/v2/reserve/<id>           {"reserve": {...}, "lastResort": true | false}, either or both
//        -> 200 { id, changed, row }: changed names the keys written ([] when both were already so: nothing written,
//        no event). reserve: { enabled, floors: [{ daysBeforeReset, keepLeftPct }], startMarginPct, staleMinutes },
//        checked whole by reserve-rule.js checkReserve and stored as it returns it (floors sorted, defaults filled).
//        Only seats.<id>.reserve and seats.<id>.lastResort of runtime/hq-config.json change, in one atomic write
//        (config.mjs writeSeatKeys); every other key and entry stays as it was. One reserve-setting event per write.
//        400: a body that is not one JSON object, a key other than those two, or a value the rule refuses (its own
//        words). 404: an id the reserve is not kept for. 503: the file could not be read or written; nothing changed.
//   POST /api/v2/reserve/<id>/override  {"task": "<task id>", "part": <n>}
//        -> 200 { id, task, part, changed, override: { id, by, at }, row }: the owner lets that one part start while
//        the reserve holds (part.reserveOverride, saved through the dispatcher's own part store so its copy stays
//        current; one reserve-override event, none when it was set already). 400 a bad task id or part number or an
//        unknown key, 404 an unknown id or no such part, 409 a part that has ended, 503 the part could not be written.
//   Any other method on these paths: 405. Any other path under /api/v2/reserve/: 404.
// handle(req, res, body, ctx) returns false for any path it does not own. hq.mjs checks the token before calling
// it. ctx = { url, query, port, log, send, getData }.
import { reserveIds, reserveNow, reserveView, setReserve, overridePart, FILE_STORE } from '../weekly-reserve.mjs';
import { RESERVE_LIMITS } from '../../../dashboard/lib/reserve-rule.js';

const ROOT = '/api/v2/reserve';
const ROUTE = /^\/api\/v2\/reserve(?:\/([^/]+)(\/override)?)?\/?$/;
const SET_KEYS = ['reserve', 'lastResort'];
const OVERRIDE_KEYS = ['task', 'part'];
const BY = 'owner';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const idOf = (seg) => { try { return decodeURIComponent(seg); } catch { return seg; } };

// the first key a body may not carry, or null
const strayKey = (body, keys) => Object.keys(body).find((k) => !keys.includes(k)) ?? null;

// the dispatcher's part store when this server loaded it, else the files themselves
async function partStore() {
  try { const d = await import('../dispatch.mjs'); if (d?.holdStore?.loadPart && d.holdStore.savePart) return d.holdStore; } catch {}
  return FILE_STORE;
}

export function readAll(now = reserveNow()) {
  return { now: new Date(now).toISOString(), limits: RESERVE_LIMITS, rows: reserveIds().map((id) => reserveView(id, { now })) };
}

export async function handle(req, res, body, ctx) {
  const { url, send, log } = ctx;
  if (url !== ROOT && !url.startsWith(`${ROOT}/`)) return false;
  const m = ROUTE.exec(url);
  if (!m) return send(res, 404, { error: `no route ${req.method} ${url}` }), true;
  const [, seg, override] = m;
  if (!seg) {
    if (req.method !== 'GET') return send(res, 405, { error: `${req.method} not allowed on ${ROOT}: use GET` }), true;
    return send(res, 200, readAll()), true;
  }
  if (req.method !== 'POST') return send(res, 405, { error: `${req.method} not allowed on ${url}: use POST` }), true;
  const id = idOf(seg);
  if (!isObj(body)) return send(res, 400, { error: override ? 'the body must be one JSON object: {"task": "<task id>", "part": <n>}' : 'the body must be one JSON object: {"reserve": {...}, "lastResort": true or false}' }), true;
  if (override) {
    const stray = strayKey(body, OVERRIDE_KEYS);
    if (stray !== null) return send(res, 400, { error: `unknown key "${oneLine(stray).slice(0, 40)}": send task and part` }), true;
    const r = overridePart({ id, task: body.task, part: body.part, by: BY, store: await partStore() });
    if (!r.ok) return send(res, r.status, { error: r.error }), true;
    if (r.changed) log?.(`weekly reserve: override for part ${r.part} of task ${r.task} (${r.id})`);
    return send(res, 200, { id: r.id, task: r.task, part: r.part, changed: r.changed, override: r.override, row: r.row }), true;
  }
  const stray = strayKey(body, SET_KEYS);
  if (stray !== null) return send(res, 400, { error: `unknown key "${oneLine(stray).slice(0, 40)}": send reserve, lastResort or both` }), true;
  const r = setReserve({ id, reserve: body.reserve, lastResort: body.lastResort, by: BY });
  if (!r.ok) return send(res, r.status, { error: r.error }), true;
  if (r.changed.length) log?.(`weekly reserve: ${r.id} ${r.changed.join(' and ')} changed`);
  return send(res, 200, { id: r.id, changed: r.changed, row: r.row }), true;
}
