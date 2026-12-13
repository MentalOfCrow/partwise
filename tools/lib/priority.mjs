// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Priority with preemption. A task with priority 1 goes
// first: every ready job of a priority-1 task (planner, critics, report, parts) takes the next free slot ahead of every
// other task. When one of them has waited 5 minutes for a free slot (the slots full, not memory: a stop would not free
// a slot under low memory), HQ stops the newest run of a lower-priority task's part on a seat the waiting job can take
// (below) at a safe point (not inside a
// tool call; at most 2 minutes past due) through the pressure brake's path: job.paused, then the handle's kill (the
// whole process tree). victimOf: the newest run that has run FRESH_MS (15 min) or more and whose part
// this rule did not stop in the last REPEAT_MS (1 h), so a part that just resumed is not stopped again and again.
// never a run whose part HQ stopped in the last RESTOP_MS (15 min), for priority, a restart or any other
// stop that kept its session; with no other run nothing is stopped and the job waits for the next tick.
// dispatch.mjs's done handler re-queues the part with its session, worktree and results kept,
// and it resumes its session when it starts again. Steward and merge runs are never stopped. One stop per 5 minutes
// of waiting, and none while an earlier stop is still ending or the slot of the last stop is held (
// below). Each stop writes one priority-preempt event (warn;
// seat, task and part of the stopped run) and one line in each of the two task threads. The 5 minutes run on the
// dispatcher's clock, one count per task, and are kept on disk (preempt-clock.mjs, runtime/preempt.json): an HQ restart
// keeps them. A slot freed for the task starts its 5 minutes over, and so does a stop. Only a wait for a
// worker slot counts: a critic waits for the critic allowance, which no stop frees.
// A stop whose freed slot would go to another unit is no use: a stop ends with its part running, or HQ makes no stop.
//   The pick (pickVictim): only a run on a slot the waiting job can take, by dispatch's rules (seatRules below): its
//   pinned slot, its owner slot while it waits for that one, else any run slot (one sign-in), and any slot when the
//   part roams or is a land unit's first start; a planner or report run or a part with no persona
//   any slot. Then the groups above. Only when no such run is left and a seat it
//   can take is free already does any run fit (it lacks only a slot). Else no stop (no event, no thread line).
//   The hold: the stop holds the worker slot it frees for the job it was made for (the holder), kept in
//   runtime/preempt-hold.json (an HQ restart keeps it), until that job starts, it is no ready priority-1 job any more, its
//   wait is not slot-related (HOLD_WAIT), or HOLD_MS (2 min) has passed since the stop. One hold at a time, and no other
//   stop while it lasts. Every other run counts it as a taken worker slot once the stopped run has ended (holdGate), and
//   a lane wait from the scheduler's pass does not hold back the holder (heldPick, holdsSlot).
//   HOLD_MS                           2 min: a stopped run ends 0.4 to 1.3 s after its stop and a part that can
//                                     start does so 1.3 to 3.5 s after a slot frees; a memory wait lasts about 1 min
//   seatRules(rules)                  dispatch.mjs at load: { roams, sticky, idle }
//   holdGate(job, {live, max, running, now, review, short})  dispatch.mjs runJob right after the slot gate: '' or the
//                                     slot wait of a job the hold keeps out (a run that fits the short-run slot takes it)
//   heldPick(job, now, ask, today)    dispatch.mjs runJob's seat pick: for the holder ask (chooseSeat), a lane wait
//                                     giving way to today (the picks after the v1 service); null for every other job
//   holdsSlot(job, now)               true for the job the live hold is for (the planner's lane wait gives way too)
// Task field: priority 1 means first; missing means normal (no other values).
//   parsePriority(v)                  -> {value: 1|null} or {error}: 1 or '1' -> 1; null, undefined, '' or 'normal' -> null
//   priorityOf(task)                  -> 1 or null
//   byTaskPriority(a, b)              PURE comparator over jobs {task}: priority-1 tasks' jobs first (sort is stable)
//   orderJobs(jobs)                   PURE -> a new array: priority-1 tasks' jobs first, each group in its given order
//   requestPriority(id, value, by)    one request file runtime/priority-requests/<id>-<ms>-<pid>.json (no module calls it)
//   applyRequests(tasks, save)        dispatch.mjs tick: sets or clears task.priority, one thread line each, file removed
//   preemptTick({jobs, running, now}) dispatch.mjs tick, after the runs started: the 5-minute rule; the stop or null
//   priorityCommand(args, {by})       a CLI's priority <id> <1|normal>; the exit code (no CLI of this build calls it).
//                                     by: the main's name (default mainName)
// A land unit (a task by the lander with landUnit: a rebase, fix or main-red unit, priority 1; no module of this build
// writes one) takes the first free seat at its first start, ahead of the scheduler's plan and so of new backlog work:
// the scheduler's own order puts the candidate that finishes soonest first (priority only breaks ties), which would let
// a short backlog item take a freed seat before a longer fix unit. The seats the scheduler keeps
// for the user stay the user's (an Assign, or a pinned part of a task that is no backlog admission); a seat held for an
// admitted backlog item is new backlog work, which the unit goes ahead of.
//   isLandUnit(task)                  -> true for a land unit's task
//   keptSeats(held, loadTask)         PURE but loadTask: the seats of held (the scheduler service's seat -> candidate map,
//                                     service.current.held) a unit leaves alone
//   landUnitSeat(task, part, pick, o) dispatch.mjs runJob: pick(kept seats) (any free run slot) for a unit's
//                                     first start, or null (the usual choice: a pinned part, a part an
//                                     HQ restart stopped, a part that ran keeps its own seat and session)
// A stopped part must not wait behind new work: a part HQ stopped with its session kept starts again before new
// work takes a free slot, and is not stopped for priority again within RESTOP_MS of that stop (pickVictim below).
//   stoppedByHq(part)                 PURE -> true for a queued or waiting part whose last work attempt HQ ended with its
//                                     session kept (outcome paused, stopped or interrupted by a Partwise restart), or that carries
//                                     a part.restartStop it has not run since; a failed, limit-hit or cancelled run is not
//   byResumeFirst(a, b)               PURE comparator over jobs {kind, part}: such a part's work job ahead of every other
//                                     job (sort is stable); dispatch.mjs tick sorts with it after byPriority and before
//                                     byTaskPriority, so priority-1 tasks' jobs stay first
// Zero tokens, never calls anything.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, appendEvent } from './config.mjs';
import * as clock from './preempt-clock.mjs';   // the 5-minute clock on disk
// no main-name resolver in this build: main is the seat named main
const mainName = () => 'main';

export const FIRST = 1;
export const WAIT_MS = 5 * 60000;          // a priority-1 job waits this long for a slot before a stop
export const SAFE_MAX_MS = 2 * 60000;      // a stop due waits at most this long for a safe point
export const FRESH_MS = 15 * 60000;        // a run started or resumed this recently is stopped only if no other can be
export const REPEAT_MS = 60 * 60000;       // ...and a part this rule stopped this recently only if every other was too
export const RESTOP_MS = 15 * 60000;       // a part HQ stopped this recently is never stopped again for priority
export const HOLD_MS = 2 * 60000;          // a stop holds the slot it frees for its job at most this long
const SLOT_WAIT = /^waiting for a free (worker|critic) slot$/;   // dispatch.mjs: the slots are full
// the waits that keep a hold: the slot words; the lanes' words
// while a scheduler pass gives the freed slot to another unit (every worker slot is taken, its lane is full); a pass that
// has not covered the job yet; the slot held for a waiting review; the memory-low slot wait and memory admission (no run
// of any kind starts then, so holding through it costs nothing). Any other wait (a seat, the API cap, a file hold, a
// drain) ends the hold: the freed slot is no use to the job then.
const HOLD_WAIT = /^waiting for a free worker slot$|\bwaits for a worker slot in its lane\b|\bevery worker slot is taken\b|\bits lane is full\b|^waits for the scheduler pass that covers it\b|^waiting: one worker slot held for a waiting review$|^waiting for a free slot \(|^waiting for memory\b/;
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const DONE = new Set(['done', 'failed', 'cancelled']);
const REQUEST_DAY_MS = 24 * 3600 * 1000;

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const reqDir = () => path.join(PATHS.runtime, 'priority-requests');
const taskFile = (id) => path.join(PATHS.tasks, String(id), 'task.json');
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
  }
}

// ---------- the field ----------
export function parsePriority(v) {
  if (v === undefined || v === null || v === '' || v === 'normal') return { value: null };
  if (v === 1 || v === '1') return { value: FIRST };
  return { error: 'priority must be 1 or normal' };
}
export const priorityOf = (task) => (task?.priority === FIRST ? FIRST : null);

// ---------- order ----------
const rank = (job) => (priorityOf(job?.task) === FIRST ? 0 : 1);
export const byTaskPriority = (a, b) => rank(a) - rank(b);
export const orderJobs = (jobs) => [...(jobs || [])].sort(byTaskPriority);

// a part HQ stopped resumes before new work ----------
// The outcomes an HQ stop writes on the part's work attempt, its session kept: dispatch.mjs onWorkDone for a run HQ
// killed (paused: job.paused set by a priority stop, a drain, the memory brake, the kill switch or pausePart; stopped:
// killed with no reason given) and recover after a restart. Not 'stopped without a result' (killed from outside HQ).
// 'interrupted by HQ restart' is the older wording of the restart outcome, kept for attempts recorded before
const HQ_STOPS = new Set(['paused', 'stopped', 'interrupted by a Partwise restart', 'interrupted by HQ restart']);
const READY = new Set(['queued', 'waiting']);
const workAttempts = (part) => (Array.isArray(part?.attempts) ? part.attempts.filter((a) => a?.kind === 'work') : []);
export function stoppedByHq(part) {
  if (!part || !READY.has(part.status) || !part.sessionId) return false;
  const runs = workAttempts(part), last = runs.at(-1);
  if (last?.ended && HQ_STOPS.has(last.outcome)) return true;
  const s = part.restartStop;   // resume-seat.mjs markStop; current while the part has not run since (its claimSeat check)
  return isObj(s) && s.sessionId === part.sessionId && s.runs === runs.length;
}
// The stopped part's work job goes ahead of planners, critics, reports and parts that never ran; they keep their
// order behind it (a short run that loses the worker slot to it still has the short-run slot, dispatch.mjs).
const resumeRank = (job) => (job?.kind === 'work' && stoppedByHq(job.part) ? 0 : 1);
export const byResumeFirst = (a, b) => resumeRank(a) - resumeRank(b);

// land units take the first free seat ----------
export const isLandUnit = (task) => priorityOf(task) === FIRST && task?.by === 'lander' && !!task?.landUnit && typeof task.landUnit === 'object';
export function keptSeats(held = null, loadTask = () => null) {
  const out = [];
  for (const [seat, who] of Object.entries(held && typeof held === 'object' ? held : {})) {
    const w = String(who || '');
    if (!w) continue;
    if (w.startsWith('item:')) { out.push(seat); continue; }   // an Assign
    let t = null;
    try { t = loadTask(w.split('/')[0]); } catch { t = null; }
    if (!t?.source?.item) out.push(seat);   // a pinned part of a task that is no backlog admission
  }
  return out;
}
export function landUnitSeat(task, part, pick, { held = null, loadTask = () => null } = {}) {
  if (!isLandUnit(task) || !part || part.pinned || part.restartStop) return null;
  if ((part.attempts || []).some((a) => a?.kind === 'work')) return null;   // it ran: its own seat and session first
  const p = typeof pick === 'function' ? pick(keptSeats(held, loadTask)) : null;
  return p?.seat ? p : null;
}

// ---------- changing it: priority <id> <1|normal> ----------
export function requestPriority(id, value, by = 'main') {
  if (!ID_RE.test(String(id || ''))) throw new Error(`not a task id: ${id}`);
  const p = parsePriority(value);
  if (p.error) throw new Error(p.error);
  const f = path.join(reqDir(), `${id}-${Date.now()}-${process.pid}.json`);
  writeAtomic(f, JSON.stringify({ task: id, priority: p.value, by: oneLine(by).slice(0, 40) || 'main', time: new Date().toISOString() }) + '\n');
  return f;
}
// One line in a task thread (task.json messages): the copy on disk, and the in-memory copy when given.
function threadLine(id, text, partN = null, mem = null) {
  const msg = { from: 'hq', ...(partN != null ? { part: partN } : {}), text: oneLine(text).slice(0, 400), time: new Date().toISOString() };
  if (Array.isArray(mem?.messages)) mem.messages.push(msg);
  try {
    const t = readJson(taskFile(id));
    if (t && Array.isArray(t.messages)) { t.messages.push(msg); t.updated = msg.time; writeAtomic(taskFile(id), JSON.stringify(t, null, 2)); }
  } catch {}
}
// tasks: the dispatcher's tick copies; save(task): its saveTask. Requests are applied oldest first; a request for a
// task that is not active stays a day (the task may be loaded later), then goes.
export function applyRequests(tasks = [], save = null) {
  let files = [];
  try { files = fs.readdirSync(reqDir()).filter((f) => f.endsWith('.json')).sort(); } catch { return 0; }
  const byId = new Map((tasks || []).map((t) => [t.id, t]));
  let n = 0;
  for (const f of files) {
    const full = path.join(reqDir(), f), r = readJson(full);
    const t = r ? byId.get(r.task) : null;
    if (!t) {
      let age = 0; try { age = Date.now() - fs.statSync(full).mtimeMs; } catch {}
      if (!r || age > REQUEST_DAY_MS) { try { fs.rmSync(full, { force: true }); } catch {} }
      continue;
    }
    const value = parsePriority(r.priority).value;
    if (value) t.priority = value; else delete t.priority;
    const msg = { from: 'hq', text: `priority set to ${value ? '1 (first: its ready parts take the next free slot)' : 'normal'} by ${oneLine(r.by) || 'main'}`, time: new Date().toISOString() };
    if (Array.isArray(t.messages)) t.messages.push(msg);
    try { if (save) save(t); else writeAtomic(taskFile(t.id), JSON.stringify(t, null, 2)); } catch { continue; }   // kept: tried again next tick
    try { fs.rmSync(full, { force: true }); } catch {}
    n++;
  }
  return n;
}

// ---------- preemption ----------
const keyOf = (j) => `${j.task?.id}/${j.kind}/${j.kind === 'work' || j.kind === 'critic' ? j.part?.n : 0}`;
const waitingOf = (j) => (j.part || j.task?.[j.kind])?.waiting;
const isSteward = (part) => !!part && (part.kind === 'merge' || /\bsteward\b/i.test(part.title || ''));
const loadPartDefault = (id, n) => readJson(path.join(PATHS.tasks, String(id), 'parts', String(n), 'status.json'));
// Safe point: the run is not inside a tool call (its last streamed assistant or user event is not a tool_use).
export function atSafePoint(run) {
  const tail = Array.isArray(run?.tail) ? run.tail : [];
  for (let i = tail.length - 1; i >= 0; i--) {
    let ev = null; try { ev = JSON.parse(tail[i]); } catch { continue; }
    if (ev?.type === 'user') return true;
    if (ev?.type === 'assistant') return !(ev.message?.content || []).some((c) => c?.type === 'tool_use');
  }
  return true;
}
// The newest live run of a lower-priority task's part (dispatch's JOBS keeps start order), never a steward or merge run.
// never a run in a lane of its own (r.lane: a guard pause review), which holds no worker slot to free.
// So a run that has just started or restarted is not stopped again and again, the
// candidates go in four groups, newest first within each, and the first group with a run decides:
//   0 a run that has run FRESH_MS or more (its part's open work attempt started that long ago, or no start is known)
//     and whose part this rule did not stop in the last REPEAT_MS
//   1 a fresh run (started or resumed under FRESH_MS ago, or still starting: start-retry.mjs claimStart's starting job,
//     its worktree add, seat trailer or port lease under way and no work attempt yet, has run 0 min) whose part was not
//     stopped in the last REPEAT_MS. A code part's start (its worktree add under way) counts as fresh, never as "no
//     start is known", so a run still starting is not stopped ahead of a newer run that started at once
//   2 a part this rule stopped in the last REPEAT_MS: the one stopped longest ago first
//   3 a quick run (task.quick): last whatever its age
// A stop is read back from the stopped task's own thread line (threadLine below, STOP_RE), so it holds over a restart.
// a run whose part HQ stopped under RESTOP_MS ago (lastHqStop: a priority stop, a restart or drain stop,
// the brake, the kill switch) is never the pick, whatever its group; with no other candidate the answer is null.
// -> { run, why } or null; why is the event's words for the pick ('the newest lower-priority run' when it is the newest).
const STOP_RE = /^part (\d+) stopped on \S+ for priority-1 task /;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const runStart = (part) => {
  const a = [...(Array.isArray(part?.attempts) ? part.attempts : [])].reverse().find((x) => x?.kind === 'work' && !x.ended);
  const t = Date.parse(a?.started || '');
  return Number.isFinite(t) ? t : null;
};
// the time of this rule's last stop of part n within REPEAT_MS before now (thread lines are appended in time order;
// a few minutes of slack for lines written out of order), else null
function lastStop(task, n, now) {
  const msgs = Array.isArray(task?.messages) ? task.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i], t = Date.parse(m?.time || '');
    if (!Number.isFinite(t)) continue;
    if (now - t > REPEAT_MS + 5 * 60000) break;
    if (t <= now && now - t < REPEAT_MS && m.from === 'hq' && Number(m.part) === Number(n) && STOP_RE.test(String(m.text || ''))) return t;
  }
  return null;
}
// the time of part n's last HQ stop at or before now, the latest of this rule's own stop (lastStop), the
// end of its last work attempt HQ stopped with its session kept (HQ_STOPS) and part.restartStop.at; null when none. All
// of it is on disk (task.json, the part's status.json), so it holds over an HQ restart.
function lastHqStop(task, part, n, now) {
  let t = lastStop(task, n, now);
  const end = workAttempts(part).reverse().find((a) => a?.ended && HQ_STOPS.has(a.outcome))?.ended;
  for (const x of [Date.parse(end || ''), Date.parse(part?.restartStop?.at || '')]) if (Number.isFinite(x) && x <= now && (t === null || x > t)) t = x;
  return t;
}
// fit, (seat) => true for a run whose seat the waiting job can take (seatFitOf); null or missing: every
// run fits. A run on any other seat is left out before the groups; with none left the answer is null. When one was left
// out the words say "on a seat it can take" ("it": the waiting job the event and its thread line name).
function pickVictim(running, loadPart, now = Date.now(), fit = null) {
  const runs = runList(running).filter((r) => r.kind === 'work' && !r.paused && !r.lane).reverse();
  const cands = [];
  for (const r of runs) {
    const task = readJson(taskFile(r.id));
    if (priorityOf(task) === FIRST) continue;
    const part = loadPart(r.id, r.n);
    if (isSteward(part)) continue;
    const start = runStart(part), stop = lastStop(task, r.n, now), hq = lastHqStop(task, part, r.n, now);
    const fresh = r.starting === true || (start !== null && now - start < FRESH_MS);   // a run still starting has run 0 min
    const group = isObj(task?.quick) ? 3 : stop !== null ? 2 : fresh ? 1 : 0;
    cands.push({ run: r, group, stop, i: cands.length, held: hq !== null && now - hq < RESTOP_MS, fits: typeof fit !== 'function' || !!fit(r.seat) });
  }
  const open = cands.filter((c) => !c.held && c.fits);   // stopped under RESTOP_MS ago, left alone: on a seat it cannot take, too
  if (!open.length) return null;
  const pick = [...open].sort((a, b) => a.group - b.group || (a.group === 2 ? a.stop - b.stop : a.i - b.i))[0];
  const mins = (ms) => Math.round(ms / 60000);
  // i counts the runs left alone too, so 'the newest' stays true; a newer run left alone is named in groups 0 and 1, any in 3
  const held = cands.some((c) => c.held && c.fits), newer = cands.some((c) => c.held && c.fits && c.i < pick.i) ? ` or by Partwise in the last ${mins(RESTOP_MS)} min` : '';
  const out = cands.some((c) => !c.fits), on = out ? ' on a seat it can take' : '', that = out ? ' that was' : '', such = out ? ' on such a seat' : '';
  const why = pick.i === 0 ? `the newest lower-priority run${out ? `,${on}` : ''}`
    : pick.group === 0 ? `the newest lower-priority run${on} that has run ${mins(FRESH_MS)} min or more and was not stopped for priority in the last ${mins(REPEAT_MS)} min${newer}`
    : pick.group === 1 ? `the newest lower-priority run${on}${that} not stopped for priority in the last ${mins(REPEAT_MS)} min${newer}`
    : pick.group === 2 ? `the run${on}${that} stopped for priority longest ago, ${mins(now - pick.stop)} min ago (every lower-priority run${such} was stopped in the last ${mins(REPEAT_MS)} min)`
    : held ? `the newest quick run${on} (every other lower-priority run${such} is quick or was stopped in the last ${mins(RESTOP_MS)} min)`
    : `the newest quick run${on} (no other lower-priority run${such} is live)`;
  return { run: pick.run, why };
}
const victimOf = (running, loadPart, now = Date.now()) => pickVictim(running, loadPart, now)?.run || null;
const jobWords = (j) => (j.kind === 'work' ? `part ${j.part?.n}` : j.kind === 'critic' ? `the critic of part ${j.part?.n}` : j.kind === 'summary' ? 'the report' : `the ${j.kind}`);

// the seat fit and the slot hold ----------
const runList = (running) => [...(typeof running?.values === 'function' ? running.values() : running || [])];
// The seats a stop may free for the waiting job, by dispatch's own rules: dispatch.mjs hands its helpers in at load,
// seatRules({ roams, sticky, idle }) (roams(part), sticky(part), idle(busy): the run slots free now with busy left
// out). Without them (a tool, a fresh process) every
// seat fits, as before.
let SEATS = null;
export function seatRules(rules = null) { SEATS = isObj(rules) ? rules : null; }
// -> (seat) => true for a seat the job can take, or null when every run fits (no rules, a part with no persona)
function seatFitOf(job, running, now) {
  const R = SEATS;
  if (!R || !job) return null;
  const part = job.kind === 'work' ? job.part : null, task = job.task || {};
  if (job.kind === 'work' && !part?.persona) return null;   // a part with no persona takes any seat
  const busy = new Set(runList(running).map((r) => r?.seat).filter(Boolean));
  let can;
  if (!part) can = () => true;   // a planner or report run: any run slot
  else {
    const owner = part.sessionSeat || part.owner;
    const firstUnit = isLandUnit(task) && !part.pinned && !part.restartStop && !workAttempts(part).length;
    if (firstUnit || R.roams?.(part)) can = () => true;   // any slot: a land unit's first start or a part that roams
    else if (part.pinned) can = (s) => s === part.pinned;   // its pinned seat only
    else if (owner && workAttempts(part).length && R.sticky?.(part) && busy.has(owner)) can = (s) => s === owner;   // it waits for its owner seat
    else can = () => true;   // one sign-in: any run slot takes a part of any persona
  }
  return can;
}
// true when a worker the job can take (can, from seatFitOf) is free now: it lacks only a slot
function seatFree(can, running) {
  if (!SEATS || typeof can !== 'function') return false;
  try { return (SEATS.idle?.(new Set(runList(running).map((r) => r?.seat).filter(Boolean))) || []).some(can); } catch { return false; }
}
// The hold: {for: the job's key (keyOf), task, kind, n, stopped: {key, task, n, seat}, at: the stop's time on the
// dispatcher's clock}; one at a time, in runtime/preempt-hold.json (missing or unreadable: none).
const holdFile = () => path.join(PATHS.runtime, 'preempt-hold.json');
let HOLD;   // undefined until read from disk
function hold() {
  if (HOLD === undefined) { const h = readJson(holdFile()); HOLD = isObj(h) && typeof h.for === 'string' && Number.isFinite(Date.parse(h.at || '')) ? h : null; }
  return HOLD;
}
function setHold(h) {
  HOLD = isObj(h) ? h : null;
  try { if (HOLD) writeAtomic(holdFile(), JSON.stringify(HOLD, null, 2) + '\n'); else fs.rmSync(holdFile(), { force: true }); }
  catch (e) { console.error('Partwise priority: could not write runtime/preempt-hold.json:', e.message); }
}
// the hold while it lasts by the clock (made at or before now, under HOLD_MS ago), else null
function liveHold(now) {
  const h = hold(), at = Date.parse(h?.at || '');
  return h && Number.isFinite(at) && at <= now && now - at < HOLD_MS ? h : null;
}
const holderRun = (running, h) => (typeof running?.has === 'function' && running.has(h.for)) || runList(running).some((r) => r?.id === h.task && r.kind === h.kind && Number(r.n ?? 0) === Number(h.n ?? 0));
export const holdsSlot = (job, now = Date.now()) => !!job?.task && liveHold(now)?.for === keyOf(job);
// The worker slots the live hold keeps from this job: 0 for its holder, 0 while the stopped run is still ending (it counts
// itself) and once the holder runs (so does its run), else 1.
function heldSlots(job, running, now) {
  const h = liveHold(now);
  if (!h || !job?.task || h.for === keyOf(job)) return 0;
  if (holderRun(running, h) || runList(running).some((r) => r?.preemptedFor === h.for)) return 0;
  return 1;
}
export function holdGate(job, { live = 0, max = Infinity, running = new Map(), now = Date.now(), review = false, short = null } = {}) {
  if (!job || job.kind === 'critic' || review || short?.taken) return '';   // no worker slot: a critic, a guard pause review, a run in the short-run slot
  const n = heldSlots(job, running, now), cap = Number.isFinite(Number(max)) ? Number(max) : Infinity;
  if (!n || (Number(live) || 0) + n < cap) return '';
  if (isObj(short)) { short.taken = true; return ''; }   // a run that fits the short-run slot takes it, as the slot gate does when the worker slots are in use
  return 'waiting for a free worker slot';
}
export function heldPick(job, now, ask, today) {
  if (!holdsSlot(job, now) || typeof ask !== 'function') return null;
  const c = ask();
  return c && !c.seat && c.lane && typeof today === 'function' ? today() : c;
}
// The hold's upkeep, once a tick before any stop: it ends when its job started (this tick, or its run is live), is no
// ready priority-1 job any more, waits for something other than a slot, or HOLD_MS has passed. -> true while it lasts.
function keepHold(jobs, running, now) {
  const h = hold();
  if (!h) return false;
  const j = jobs.find((x) => keyOf(x) === h.for), w = j ? oneLine(waitingOf(j)) : '';
  if (liveHold(now) && j && !j.started && !holderRun(running, h) && priorityOf(j.task) === FIRST && (!w || HOLD_WAIT.test(w))) return true;
  setHold(null);
  return false;
}

// jobs: this tick's jobs (dispatch.mjs, job.started set on the ones that started); running: dispatch's JOBS.
export function preemptTick({ jobs = [], running = new Map(), now = Date.now(), loadPart = loadPartDefault } = {}) {
  const waiting = new Map(), started = new Set();   // task id -> its first job waiting for a worker slot; tasks with a job that started this tick
  for (const j of jobs) {
    if (priorityOf(j.task) !== FIRST) continue;
    if (j.started) started.add(j.task.id);
    else if (j.kind !== 'critic' && SLOT_WAIT.test(String(waitingOf(j) || '')) && !waiting.has(j.task.id)) waiting.set(j.task.id, j);   // a critic waits for the critic allowance, which no stop frees
  }
  clock.sync([...waiting.keys()], { now, restart: started });   // on disk; a task with no slot wait any more is cleared
  if (keepHold(jobs, running, now)) return null;   // the slot of the last stop is still held for its job
  let due = null;
  for (const [id, j] of waiting) if (now - clock.since(id) >= WAIT_MS && (!due || clock.since(id) < clock.since(due.task.id))) due = j;
  if (!due) return null;
  const runs = runList(running);
  if (runs.some((r) => r.preemptedFor)) return null;       // the last stop is still ending
  // a run on a seat the job can take; with none, and a seat it can take free already, it lacks only a slot
  // and any run's slot serves
  const can = seatFitOf(due, running, now);
  const pick = pickVictim(running, loadPart, now, can) || (can && seatFree(can, running) ? pickVictim(running, loadPart, now) : null);
  if (!pick) return null;     // too, and (no run on a seat it can take): no event, no thread line, the clock runs on; the next tick asks again
  const victim = pick.run;
  const dueKey = keyOf(due);
  if (!atSafePoint(victim) && now - clock.since(due.task.id) < WAIT_MS + SAFE_MAX_MS) return null;
  clock.restart(due.task.id, now);    // the next stop needs another 5 minutes of waiting
  const mins = Math.round(WAIT_MS / 60000), holdMin = Math.round(HOLD_MS / 60000);
  const wanted = `priority-1 task ${due.task.id} ${jobWords(due)}`;
  victim.preemptedFor = dueKey;
  victim.paused = `stopped for ${wanted} (no slot freed in ${mins} min); re-queued, it resumes its session with its results kept`;
  try { victim.handle.kill(); } catch {}
  setHold({ for: dueKey, task: due.task.id, kind: due.kind, n: due.part?.n ?? null, stopped: { key: `${victim.id}/work/${victim.n}`, task: victim.id ?? null, n: victim.n ?? null, seat: victim.seat || null }, at: new Date(now).toISOString() });
  appendEvent({ type: 'priority-preempt', level: 'warn', seat: victim.seat || null, task: victim.id || null, part: victim.n ?? null, text: `Priority: no slot freed in ${mins} min for ${wanted}; stopped ${pick.why}, task ${victim.id} part ${victim.n} on ${victim.seat}. It re-queues and resumes its session with its results kept. The slot it frees is held for ${jobWords(due)} for up to ${holdMin} min.` });
  threadLine(victim.id, `part ${victim.n} stopped on ${victim.seat} for ${wanted} (no slot freed in ${mins} min); re-queued, it resumes its session with its results kept.`, victim.n);   // STOP_RE reads this line back (pickVictim)
  threadLine(due.task.id, `no slot freed in ${mins} min for ${jobWords(due)}: Partwise stopped task ${victim.id} part ${victim.n} on ${victim.seat} (${pick.why}) to free one, held for it for up to ${holdMin} min.`, due.part?.n ?? null, due.task);
  return { time: new Date().toISOString(), for: { task: due.task.id, kind: due.kind, n: due.part?.n ?? null }, stopped: { task: victim.id, n: victim.n, seat: victim.seat } };
}

// ---------- the CLI command: priority <id> <1|normal> (no CLI of this build calls it) ----------
// The request goes in a file the dispatcher applies on its next tick (about 1.5 s); waits up to 10 s to confirm.
export async function priorityCommand(args = [], { timeoutMs = 10000, by = mainName() } = {}) {
  const [id, value] = args;
  const p = parsePriority(value);
  if (!ID_RE.test(String(id || '')) || value === undefined || p.error) { console.log('Usage: priority <task id> <1|normal>'); return 1; }
  const t = readJson(taskFile(id));
  if (!t) { console.log(`no such task: ${id}`); return 1; }
  if (DONE.has(t.status)) { console.log(`task ${id} is ${t.status}: priority not changed`); return 1; }
  try { requestPriority(id, value, by); } catch (e) { console.log(`could not request it: ${e.message}`); return 1; }
  const want = p.value;
  for (const t0 = Date.now(); Date.now() - t0 < timeoutMs; await new Promise((r) => setTimeout(r, 250))) {
    if (priorityOf(readJson(taskFile(id))) === want) { console.log(`task ${id} priority ${want ? '1' : 'normal'}`); return 0; }
  }
  console.log(`requested: task ${id} priority ${want ? '1' : 'normal'}; Partwise applies it on its next dispatcher tick (not applied yet)`);
  return 0;
}

// ---------- test seams ----------
export function _reset() { clock._reset(); setHold(null); }
// hold the hold now (null: none), setHold(h), loadHold re-reads it from disk (what an HQ restart does)
export const _internals = { SLOT_WAIT, keyOf, victimOf, pickVictim, lastHqStop, clock, HOLD_WAIT, seatFitOf, seatFree, heldSlots,hold: () => hold(), setHold, loadHold: () => { HOLD = undefined; return hold(); }, holdFile };
