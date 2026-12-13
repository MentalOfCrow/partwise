// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The user (or main, a seat) releases another task's hold on a waiting part's file,
// plugged in by hq.mjs's v2 glue (V2_MODULES):
//   POST /api/v2/tasks/<id>/parts/<n>/release-hold  {"file": "<f>", "by": "<actor>" (optional)}
//   -> 200 { task, part, file, holder: { task, part, seat, claim }, claimDropped: true, at }
// file is one of the waiting part's claims: the <f> of its waiting reason "file <f> is held by HQ <id> part
// <n> (<seat>)" (dispatch.mjs blockText). The holder comes from the dispatcher's own rule (fileHolders and
// fileHolder over the running tasks on disk, through dispatch.mjs holdStore). The claim is dropped
// from the holder part's files on its status.json (a claim renamed released-hold:<claim> holds nothing:
// holds.mjs isReleasedClaim), and { file, for: { task, part }, by, at } goes on its holdReleasesByHand list, a note for the
// steward who merges both parts. Then one hq line in each task's thread, one hold-released event (level warn),
// the waiting part's hold stall item goes, and the waiting part starts on the next dispatcher tick.
// by (until always user): lib/actor.mjs actorOf over the body and the request
// headers: an explicit by (user or main), else an X-HQ-Actor header naming one, else user for
// a request with an Origin header (a label, not a proof of a page), else unknown. The note, both thread lines, the event and
// the server log line name it ("main released the hold ...", "An unknown caller released ...", log "... by main").
// 400: no file, or a by that is no actor. 404: no such task or part. 409: the task is not running, the part is not queued or waiting,
// it does not claim the file, or no other task's part holds it (free, or held within its own task).
// Everything after the dispatcher import runs synchronously, so no tick can save a part in between.
// handle(req, res, body, ctx) returns false for any path it does not own. hq.mjs checks the token before
// calling it. ctx = { url, query, port, log, send, getData }.
import { ENV } from '../config.mjs';
import { emitEvent } from '../events.mjs';
import { dropStalls, RELEASED_TAG } from '../holds.mjs';
import { actorOf, actorText, byProblem } from '../actor.mjs';
import * as taskIndex from '../task-index.mjs';   // the running tasks from the open-task index

export const TAG = RELEASED_TAG;   // the legacy rename, kept for readers of old status.json files
const ROUTE = /^\/api\/v2\/tasks\/([^/]+)\/parts\/([^/]+)\/release-hold\/?$/;
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const WAITING = new Set(['queued', 'waiting']);
const FILE_MAX = 400;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// a claim as the waiting reason names it: slashes either way, no trailing slash, any case (fileKey lowercases)
const norm = (f) => String(f ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// The running tasks with their parts, oldest first: the ones the scheduler works out holds for, from the
// open-task index (tools/lib/task-index.mjs), never a listing of tasks with a file per task.
export function runningTasks() {
  return taskIndex.openTasks({ env: ENV }).filter((e) => e.task.status === 'running')
    .sort((a, b) => String(a.task.created).localeCompare(String(b.task.created)) || a.task.id.localeCompare(b.task.id));
}

// [status, body, by]. headers: the request's; an in-process call passes none, so only its body.by names the actor
// (else unknown).
export function releaseHold(store, id, n, body, headers = null) {
  const file = body && typeof body === 'object' ? body.file : undefined;
  if (typeof file !== 'string' || !file.trim()) return [400, { error: 'file must be the waiting part\'s claim, as its waiting reason names it' }];
  if (file.length > FILE_MAX) return [400, { error: `file is longer than ${FILE_MAX} characters` }];
  const badBy = byProblem(body);
  if (badBy) return [400, { error: badBy }];
  const task = ID_RE.test(id) ? store.loadTask(id) : null;
  if (!task) return [404, { error: 'no such task' }];
  const part = Number.isInteger(n) && n >= 1 ? store.loadPart(id, n) : null;
  if (!part) return [404, { error: `task ${id} has no part ${n}` }];
  if (task.status !== 'running') return [409, { error: `task ${id} is ${task.status}, not running: no part of it waits on a hold` }];
  if (!WAITING.has(part.status)) return [409, { error: `part ${n} is ${part.status}, not queued or waiting` }];
  const claim = (part.files || []).find((f) => norm(f) === norm(file));
  if (!claim) return [409, { error: `part ${n} does not claim ${oneLine(file)}` }];
  const running = runningTasks();
  const tasks = running.map((e) => e.task);
  const partsOf = new Map(running.map((e) => [e.task.id, e.parts]));
  const b = store.fileHolder(task, { ...part, files: [claim] }, store.fileHolders(tasks, partsOf));
  if (!b) return [409, { error: `file ${claim} is not held: part ${n} starts when a seat is free` }];
  const h = b.h;
  if (h.id === id) return [409, { error: `file ${claim} is held within its own task by part ${h.n}: release hold is only for another task's hold` }];
  const holder = store.loadPart(h.id, h.n);
  const i = holder && Array.isArray(holder.files) ? holder.files.indexOf(h.f) : -1;
  if (i < 0) return [409, { error: `Task ${h.id} part ${h.n} no longer claims ${h.f}` }];

  const at = new Date().toISOString();
  const seat = h.seat || null;
  const by = actorOf({ body, headers });
  const Who = actorText(by).replace(/^an /, 'An ');   // a line starts with it: "The user", "main", a seat, "An unknown caller"
  holder.files = holder.files.filter((_, k) => k !== i);
  holder.holdReleasesByHand = [...(Array.isArray(holder.holdReleasesByHand) ? holder.holdReleasesByHand : []), { file: h.f, for: { task: id, part: n }, by, at }];
  store.savePart(h.id, holder);
  Object.assign(part, { waiting: `${Who} released the hold on ${claim}; starts on the next tick`, holdSince: null });
  store.savePart(id, part);
  store.hqLine(id, n, `${Who} released the hold of task ${h.id} part ${h.n} (${seat || 'no seat'}) on file ${claim} for part ${n}: that claim is dropped from the holder, a note for the steward stays; part ${n} starts on the next tick`);
  store.hqLine(h.id, h.n, `${Who} released part ${h.n}'s claim on ${h.f} for task ${id} part ${n}, which waited on it: the claim is dropped and blocks nothing; steward, both parts may change ${h.f}, check the merge`);
  emitEvent({ type: 'hold-released', level: 'warn', seat: part.owner || null, task: id, part: n,
    text: `${Who} released the hold of task ${h.id} part ${h.n} (${seat || 'no seat'}) on file ${claim} for task ${id} part ${n}: claim dropped from the holder, a note for the steward stays` });
  dropStalls(id, n);
  return [200, { task: id, part: n, file: claim, holder: { task: h.id, part: h.n, seat, claim: h.f }, claimDropped: true, at }, by];
}

export async function handle(req, res, body, ctx) {
  const { url, send, log } = ctx;
  const m = ROUTE.exec(url);
  if (!m) return false;
  if (req.method !== 'POST') return send(res, 405, { error: `${req.method} not allowed on ${url}: use POST` }), true;
  // the same module instance hq.mjs loaded: its helpers read and write the parts the scheduler reads
  let store = null;
  try { store = (await import('../dispatch.mjs')).holdStore || null; } catch (e) { log?.(`release-hold: dispatcher not loaded: ${e.message}`); }
  if (!store) return send(res, 501, { error: 'dispatcher not installed yet' }), true;
  const n = /^\d+$/.test(m[2]) ? Number(m[2]) : NaN;
  const [status, out, by] = releaseHold(store, m[1], n, body, req.headers || {});
  if (status === 200) log?.(`release-hold: ${out.holder.task} part ${out.holder.part} let go of ${out.holder.claim} for ${out.task} part ${out.part} by ${by}`);
  return send(res, status, out), true;
}
