// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Guard API. Documented in docs/api/guard.md.
//   GET  /api/v2/guard           latest violations, paused workers and parts, today's API key spend against its caps
//   POST /api/v2/guard/unpause   { seat, by?, reason? } or { task, part, by? } (a part also lifts the seat pauses of
//                                the same violation: same task, part and rule; liftSeatsWithPart)
// a seat unpause removes the seat record first (under the paused-seats
// lock, so requeuePart keeps a part's pin on the now-free seat), then re-queues every paused part whose task, part and
// rule equal that record's (matched as liftSeatsWithPart matches), from dispatch.pausedParts through
// dispatch.requeuePart(task, part, by, { followup }). The followup is the resumed session's prompt: the rule, the
// blocked call not to repeat and the allowed alternative (alternativeOf: the pause's own violations.jsonl line when the
// hook wrote one there, else RULES[family].alternative of guard.mjs, else one fixed line, LAST_ALT; guard.mjs is
// imported, never edited). The 200 answer (resumed, text) and its one guard-unpause event name the resumed parts in
// plain words ("resumed part 2 of <task title>", or "no part was resumed"). by (optional, tools/lib/actor.mjs: user,
// main or a seat; default main) is who lifts, as the event and the log name it; reason (optional, one line of at most
// 300 characters, through the shared redactor) is saved in the event and answered as liftReason. The part route takes
// by too.
// hq.mjs routes /api/v2/guard and /api/v2/guard/... here after its X-HQ-Token check:
//   handleGuardApi(req, res, body, { send, log, dispatch, port }) -> false for a path it does not own.
// It reads these files:
//   comms/violations.jsonl, runtime/paused-seats.json, runtime/api-spend.jsonl, runtime/hq-config.json, and a resumed
//   part's tasks/<id>/task.json for its title; paused parts and their re-queue come from the dispatch module
//   (pausedParts, requeuePart) when it has them.
// Writes: runtime/paused-seats.json (only under the paused-seats lock, which this build does not ship, so the stand-in
// below refuses a change) and
// one line in runtime/events.jsonl of the env it is given (runtime-bounds appendEvent: 5 MB rotation, a unique time).
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from '../config.mjs';
import { appendEvent as appendEventLine } from '../runtime-bounds.mjs';
import { byProblem, actorText } from '../actor.mjs';
import { redactText } from '../redact.mjs';
import { taskTitle } from '../pause-wait.mjs';
import { dayStartMs } from '../local-time.mjs';
// the rules' alternatives, loaded late: a copy of tools\ without them still serves this route
const GUARD = await import('../guard.mjs').catch(() => null);
const LAST_ALT = 'Pick a way the guard allows, or write a NEEDS YOU: line with what you needed and why.';
const REASON_MAX = 300;

export const VIOLATIONS_SHOWN = 50;
const DEFAULT_CAPS = { perPartUsd: 1, dailyUsdPerOrg: 10 };   // round made-up defaults; config apiCaps sets its own

const files = (env) => ({
  violations: path.join(env, 'comms', 'violations.jsonl'),
  pausedSeats: path.join(env, 'runtime', 'paused-seats.json'),
  apiSpend: path.join(env, 'runtime', 'api-spend.jsonl'),
  config: path.join(env, 'runtime', 'hq-config.json'),
  events: path.join(env, 'runtime', 'events.jsonl'),
});
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// The paused-seats lock (the one writer of runtime/paused-seats.json) is not in this build. This stand-in runs
// the change on the file as it is ({ seats: {} } when there is none: no seat is paused) and throws when the change
// would alter it, so no record is changed without that lock; a change that alters nothing answers its result.
function updatePausedSeats(env, change) {
  const j = readJson(files(env).pausedSeats);
  const rec = isObj(j) && isObj(j.seats) ? j : { seats: {} };
  const before = JSON.stringify(rec);
  const out = change(rec);
  if (JSON.stringify(rec) !== before) throw new Error('paused seats cannot be changed in this build: it has no paused-seats lock');
  return out;
}
const parseLines = (s) => s.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(isObj);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const money = (n) => Math.round(n * 10000) / 10000;

// The last lines of a JSONL file that keeps growing: only its tail is read.
function tailLines(p, bytes = 256 << 10) {
  let fd;
  try {
    fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let s = buf.toString('utf8');
    if (start > 0) s = s.slice(s.indexOf('\n') + 1);   // drop the cut first line
    return parseLines(s);
  } catch { return []; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

// The API spend window is the local day (the user's zone, local-time.mjs): it starts at the local midnight at or before
// now. { zone } overrides the zone (tests).
export function spendWindowStart(now = Date.now(), { zone } = {}) {
  return new Date(dayStartMs(now, { zone }));
}

function caps(cfg) {
  const c = isObj(cfg?.apiCaps) ? cfg.apiCaps : {};
  const pick = (k) => (typeof c[k] === 'number' && Number.isFinite(c[k]) && c[k] > 0 ? c[k] : DEFAULT_CAPS[k]);
  return { perPartUsd: pick('perPartUsd'), dailyUsdPerOrg: pick('dailyUsdPerOrg') };
}

function readPausedFile(env) {
  const j = readJson(files(env).pausedSeats);
  return isObj(j) && isObj(j.seats) ? j : { seats: {} };
}

// The GET body. dispatch is the dispatch module (or a stand-in); now is ms since the epoch.
export function guardState({ env = ENV, dispatch = null, now = Date.now(), log = null } = {}) {
  const f = files(env);
  const violations = tailLines(f.violations).slice(-VIOLATIONS_SHOWN).reverse();
  const pausedSeats = Object.entries(readPausedFile(env).seats).filter(([, r]) => isObj(r))
    .map(([seat, r]) => ({ seat, since: r.since ?? null, rule: r.rule ?? null, task: r.task ?? null, part: r.part ?? null, reason: r.reason ?? null }))
    .sort((a, b) => String(b.since || '').localeCompare(String(a.since || '')));
  let pausedParts = [];
  if (typeof dispatch?.pausedParts === 'function') {
    try { const p = dispatch.pausedParts(); pausedParts = Array.isArray(p) ? p : []; }
    catch (e) { log?.(`guard: pausedParts failed: ${e.message}`); }
  }
  const cfg = readJson(f.config);
  const { perPartUsd, dailyUsdPerOrg } = caps(cfg);
  const since = spendWindowStart(now);
  const usd = {};   // the spend in the window, by each row's own org value
  for (const r of parseLines(readText(f.apiSpend))) {
    const t = Date.parse(r.time);
    const cost = Number(r.costUsd);
    if (!Number.isFinite(t) || t < since.getTime() || !Number.isFinite(cost)) continue;
    const org = typeof r.org === 'string' && r.org ? r.org : '';   // a row's own key; a run label is never parsed for one
    if (!org) continue;
    usd[org] = (usd[org] || 0) + cost;
  }
  const orgs = Object.fromEntries(Object.entries(usd).map(([o, v]) => [o, { usd: money(v), capUsd: dailyUsdPerOrg, perPartUsd }]));
  return { violations, pausedSeats, pausedParts, apiSpend: { since: since.toISOString(), orgs } };
}

// through runtime-bounds appendEvent, which never throws: a line it could not write is logged, and the unpause
// (already saved in paused-seats.json) still answers 200.
function appendEvent(env, ev) {
  const p = files(env).events;
  if (!appendEventLine(p, { level: 'info', seat: null, task: null, part: null, ...ev })) console.error(`guard: ${ev.type} event not saved in ${p}`);
}

// the allowed alternative a resumed part's prompt gives, first match wins: the alt (or alternative) on the
// pause's own violations.jsonl line (same seat, task, part and rule, action pause-seat, not after the pause; the hook
// writes none in this build), RULES[family].alternative of guard.mjs, else LAST_ALT
export function alternativeOf(rec, { env = ENV } = {}) {
  const at = Date.parse(rec?.since || '');
  const own = tailLines(files(env).violations).filter((v) => v.seat === rec.seat && v.task === rec.task && Number(v.part) === Number(rec.part)
    && v.rule === rec.rule && v.action === 'pause-seat' && !(Number.isFinite(at) && Date.parse(v.time) > at + 60000)).pop();
  const fromLine = oneLine(typeof own?.alt === 'string' && own.alt ? own.alt : own?.alternative);
  if (fromLine) return fromLine;
  const rule = GUARD?.RULES?.[String(rec?.rule || '').split(':')[0]]?.alternative;
  if (typeof rule === 'string' && rule) return oneLine(rule.replaceAll('<seat>', rec.seat || '<seat>'));
  return LAST_ALT;
}
// The resumed session's next prompt: the rule, the blocked call not to repeat, the allowed alternative
function followupOf(rec, alt, by, liftReason) {
  const call = rec.reason ? redactText(oneLine(rec.reason)).slice(0, REASON_MAX) : '';
  return [
    `Partwise lifted the guard pause on seat ${rec.seat} (rule ${rec.rule}) and re-queued this part: ${actorText(by)} lifted it${liftReason ? ` (${liftReason})` : ''}.`,
    `Do not repeat the blocked call${call ? ` (${call})` : ''}: the guard holds it again and pauses the seat.`,
    `Allowed instead: ${alt}`,
    'Continue the part from where you stopped, then give your final report.',
  ].join('\n');
}
const readTask = (env, id) => readJson(path.join(env, 'tasks', String(id), 'task.json'));
const resumedWords = (resumed) => (resumed.length ? `resumed ${resumed.map((r) => `part ${r.part} of ${r.title}`).join(' and ')}` : 'no part was resumed');

// Remove one seat from runtime/paused-seats.json and re-queue the parts its pause stopped (dispatch: the
// dispatch module or a stand-in; none re-queues nothing). Read and written only under the paused-seats lock, so a
// pause written at the same moment is never lost (this build has none: updatePausedSeats refuses a change); the record goes first, so
// requeuePart keeps a part's pin on the now-free seat. One guard-unpause event names the resumed parts.
// -> { unpaused: { seat, since, rule, task, part, reason, by, liftReason }, resumed: [{ task, part, title }], text,
//    words }, or null when the seat was not paused. requeuePart is synchronous in dispatch.mjs: a part counts as resumed
// when it answers true.
export function liftSeat(seat, { env = ENV, by = 'main', liftReason = null, dispatch = null, log = null } = {}) {
  const r = updatePausedSeats(env, (j) => {
    if (!Object.hasOwn(j.seats, seat)) return null;
    const was = isObj(j.seats[seat]) ? j.seats[seat] : {};
    delete j.seats[seat];
    return was;
  });
  if (!r) return null;
  const rec = { seat, since: r.since ?? null, rule: r.rule ?? null, task: r.task ?? null, part: r.part ?? null, reason: r.reason ?? null };
  const why = liftReason ? oneLine(liftReason) : null;
  const resumed = [];
  let matches = [];
  if (rec.rule && rec.task && typeof dispatch?.pausedParts === 'function' && typeof dispatch?.requeuePart === 'function') {
    try { matches = (dispatch.pausedParts() || []).filter((p) => isObj(p) && p.task === rec.task && Number(p.part) === Number(rec.part) && p.rule === rec.rule); }
    catch (e) { log?.(`guard: pausedParts failed: ${e.message}`); }
  }
  if (matches.length) {
    const followup = followupOf(rec, alternativeOf(rec, { env }), by, why);
    for (const m of matches) {
      let ok = false;
      try { ok = dispatch.requeuePart(m.task, Number(m.part), by, { followup }) === true; } catch (e) { log?.(`guard: requeuePart ${m.task}/${m.part} failed: ${e.message}`); }
      if (ok) resumed.push({ task: m.task, part: Number(m.part), title: taskTitle(readTask(env, m.task)) || oneLine(m.title) || 'a Partwise task' });
    }
  }
  const words = resumedWords(resumed);
  appendEvent(env, { type: 'guard-unpause', seat, task: rec.task, part: rec.part, by, liftReason: why, resumed,
    text: oneLine(`seat ${seat} unpaused by ${actorText(by)} through the guard API (paused since ${rec.since || '?'} for ${rec.rule || 'an unknown rule'})${why ? `, reason: ${why}` : ''}; ${words}`) });
  const last = resumed.at(-1)?.title || '';
  return { unpaused: { ...rec, by, liftReason: why }, resumed, words, text: `Seat ${seat} unpaused by ${actorText(by)}; ${words}${/[.!?]$/.test(last) && resumed.length ? '' : '.'}` };
}
// The seat's record, or null when it was not paused (liftSeat's unpaused; with dispatch its paused parts resume too)
export function unpauseSeat(seat, opts = {}) { return liftSeat(seat, opts)?.unpaused ?? null; }

// One violation can pause a seat and the part its run was on, with the same task, part
// and rule. Unpausing that part lifts those seat pauses too: every record of runtime/paused-seats.json with this task,
// part and rule (under the paused-seats lock), each with one guard-unpause event. A seat paused for another task, part
// or rule stays paused, and so does every seat when the part's rule is not known. Returns the lifted records.
export function liftSeatsWithPart(task, part, rule, { env = ENV, by = 'main' } = {}) {
  if (!rule) return [];
  const lifted = updatePausedSeats(env, (j) => {
    const out = [];
    for (const [seat, r] of Object.entries(j.seats)) {
      if (!isObj(r) || r.task !== task || Number(r.part) !== part || r.rule !== rule) continue;
      out.push({ seat, since: r.since ?? null, rule: r.rule ?? null, task: r.task ?? null, part: r.part ?? null, reason: r.reason ?? null });
      delete j.seats[seat];
    }
    return out;
  });
  for (const rec of lifted) appendEvent(env, { type: 'guard-unpause', seat: rec.seat, task, part, text: oneLine(`seat ${rec.seat} lifted together with part ${task}/${part} (same violation, rule ${rule}) by ${by} through the guard API (paused since ${rec.since || '?'})`) });
  return lifted;
}
// The newest comms\violations.jsonl line with scope
// part for this task, part and rule (the hook held a call whose risky words sat only in data, so only the part was
// paused), or null
export function dataLineOf(env, task, part, rule) {
  if (!rule) return null;
  return tailLines(files(env).violations).filter((v) => isObj(v) && v.scope === 'part' && v.action === 'pause-seat' && v.task === task && Number(v.part) === Number(part) && v.rule === rule).pop() || null;
}
export const DATA_ALT = 'if the part needs that text, build such strings from pieces at run time inside a test file, and never run, source, copy, move, link or schedule a file that holds a deploy, purchase or plan command.';
function dataFollowup(line, by, liftReason) {
  const call = redactText(oneLine(line.head)).slice(0, REASON_MAX);
  return [
    `Partwise re-queued this part after the guard held one of its calls (rule ${line.rule}) whose risky words sat only in text written to a file or a search pattern, so only this part was paused: ${actorText(by)} re-queued it${liftReason ? ` (${liftReason})` : ''}.`,
    `Do not repeat the held call${call ? ` (${call})` : ''}: the guard holds it again and pauses this part.`,
    `Allowed instead: ${DATA_ALT}`,
    'Continue the part from where you stopped, then give your final report.',
  ].join('\n');
}
// A paused part's record from dispatch.pausedParts ([{task, part, seat, rule, ...}]): the record, null when the part is
// not among them, undefined when the dispatcher cannot say (no pausedParts, or it failed).
function pausedPartOf(dispatch, task, part, log) {
  if (typeof dispatch?.pausedParts !== 'function') return undefined;
  try { return (dispatch.pausedParts() || []).find((x) => isObj(x) && x.task === task && Number(x.part) === part) || null; }
  catch (e) { log?.(`guard: pausedParts failed: ${e.message}`); return undefined; }
}

const SEAT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const TASK_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
// { seat } or { task, part } -> { seat } | { task, part } | { error }
function unpauseTarget(body) {
  if (!isObj(body)) return { error: 'body must be a JSON object: { "seat" } or { "task", "part" }' };
  const hasSeat = body.seat !== undefined, hasPart = body.task !== undefined || body.part !== undefined;
  if (hasSeat && hasPart) return { error: 'give either seat, or task and part, not both' };
  if (hasSeat) return typeof body.seat === 'string' && SEAT_RE.test(body.seat) ? { seat: body.seat } : { error: 'seat must be a seat name like worker-14' };
  if (!hasPart) return { error: 'give seat, or task and part' };
  if (typeof body.task !== 'string' || !TASK_RE.test(body.task)) return { error: 'task must be a task id' };
  const n = typeof body.part === 'string' && /^\d+$/.test(body.part) ? Number(body.part) : body.part;
  if (!Number.isInteger(n) || n < 1 || n > 999) return { error: 'part must be a part number (1 or more)' };
  return { task: body.task, part: n };
}

// the lift's reason (optional): one line of at most REASON_MAX characters, through the shared redactor.
// -> { reason } (null when none) or { error }
function liftReasonOf(body) {
  const v = isObj(body) ? body.reason : undefined;
  if (v === undefined || v === null) return { reason: null };
  if (typeof v !== 'string' || /[\r\n]/.test(v) || v.trim().length > REASON_MAX) return { error: `reason must be one line of text, at most ${REASON_MAX} characters` };
  return { reason: redactText(oneLine(v)) || null };
}

const sendJson = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(body)); };

export async function handleGuardApi(req, res, body, { send = sendJson, log = null, dispatch = null, env = ENV, now = null } = {}) {
  let url;
  try { url = decodeURIComponent(String(req.url || '/').split('?')[0]); } catch { return false; }
  if (req.method === 'GET' && url === '/api/v2/guard') return send(res, 200, guardState({ env, dispatch, now: now ?? Date.now(), log }));
  if (req.method === 'POST' && url === '/api/v2/guard/unpause') {
    const t = unpauseTarget(body);
    if (t.error) return send(res, 400, { error: t.error });
    const badBy = byProblem(body);   // who lifts (tools/lib/actor.mjs); without by, main
    if (badBy) return send(res, 400, { error: badBy });
    const by = body.by === undefined ? 'main' : body.by;
    if (t.seat) {
      const lr = liftReasonOf(body);
      if (lr.error) return send(res, 400, { error: lr.error });
      const out = liftSeat(t.seat, { env, by, liftReason: lr.reason, dispatch, log });
      if (!out) return send(res, 404, { error: `seat ${t.seat} is not paused` });
      log?.(`guard: seat ${t.seat} unpaused by ${actorText(by)}; ${out.words}`);
      return send(res, 200, { ok: true, unpaused: out.unpaused, resumed: out.resumed, text: out.text });
    }
    if (typeof dispatch?.requeuePart !== 'function') return send(res, 501, { error: 'the dispatcher has no requeuePart yet' });
    const pp = pausedPartOf(dispatch, t.task, t.part, log);   // read before the re-queue clears part.paused
    const rule = typeof pp?.rule === 'string' && pp.rule ? pp.rule : null;   // the rule the part was paused under, or null
    // a part the guard paused for risky words only in data (a scope part line of this task, part and rule)
    // resumes with a followup: the rule, the held call not to repeat, the data alternative and the lift's reason (one line,
    // as for a seat; a bad one is left out, so a part request answers as it would without it)
    const data = dataLineOf(env, t.task, t.part, rule);
    const lr = data ? liftReasonOf(body) : { reason: null };
    const followup = data ? dataFollowup(data, by, lr.error ? null : lr.reason) : null;
    if (!(await (followup ? dispatch.requeuePart(t.task, t.part, by, { followup }) : dispatch.requeuePart(t.task, t.part, by)))) return send(res, 404, { error: `part ${t.task}/${t.part} is not paused` });
    // the seats paused with the part under its rule are lifted with it
    let liftedSeats = [], liftError = null;
    try { liftedSeats = liftSeatsWithPart(t.task, t.part, rule, { env, by }); }
    catch (e) { liftError = `seat pauses not lifted: ${oneLine(e.message)}`; }
    log?.(`guard: part ${t.task}/${t.part} re-queued${liftedSeats.length ? `; seat ${liftedSeats.map((s) => s.seat).join(', ')} lifted with it (rule ${rule})` : ''}${liftError ? `; ${liftError}` : ''}`);
    return send(res, 200, { ok: true, unpaused: { task: t.task, part: t.part }, liftedSeats, ...(liftError ? { liftError } : {}) });
  }
  return false;
}
