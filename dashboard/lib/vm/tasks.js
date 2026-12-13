// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Task list and Task detail view model, params {id}.
// Sources:
// - tasks: GET /api/tasks {tasks: [listView], dispatcher} (tools/lib/dispatch.mjs listView).
// - task(id): GET /api/tasks/<id> (taskView): parts with status, critic {round, verdict, notes, seat,
//   time}, files, attempts, waiting, logTail; messages (the thread); report (report.md text).
// - notes(id): the task notes (tasks/<id>/notes.jsonl, docs/api/notes.md). The doc has no GET route
//   yet, so a failing notes is ignored and notes posted from this page are kept in the thread.
// - Decisions owed: no documented field exists, so they are the report's "NEEDS YOU: ..." lines.
// Actions: postNote (POST /api/v2/tasks/<id>/notes), unpausePart (POST /api/v2/guard/unpause
// {task, part}, docs/api/guard.md) and cancelTask (POST /api/tasks/<id>/cancel, dispatch.mjs).
// decisions also come from the thread (a seat's or the steward's "NEEDS YOU: <question>
// Took the safe default: <x>" line, owed on an open task until the user writes after it); a done task's
// delivery (merged: a done merge part, else the steward's line that says merged; pushed: the steward's
// line that says pushed). HQ has no per task pause route, so the screen draws none.
// derives what the Task detail shows from these same sources: the work and review
// spans of each part on a task clock (attempts kind work and critic), the short verdict words, the seats
// on the task, the parts each one waits on, who wrote each thread line, and the report's facts.
// priority (1 or null) and firstPriority on each list row and the detail, from the task's
// priority field (1 means first, tools/lib/priority.mjs); the screen tags those tasks First priority.
// hold on a lane whose part waits on another task's file (its waiting reason, dispatch.mjs blockText),
// and the releaseHold action (POST /api/v2/tasks/<id>/parts/<n>/release-hold {file}).
// every list row, the detail and every lane carry summary, the one scrum-style line shown first
// (./plain-summary.js summaryOf: the planner's line, summaryLine on a task and summary on a part, else the fallback from
// the title); title stays the full plain title for Details. A task's line names its project the way the Needs you lines
// do (lineOf, ./project-labels.js idLabel), so one project never reads two ways across the two pages. A part that has not started says what it waits for in plain
// words (waitingWords), never an id; one that waits on earlier parts keeps 'Starts after part 2.' (waitText).
// HQ's scheduler and strategy
// lines in the thread read in plain words (./plain-words.js schedLine; raw keeps the line as HQ wrote it) and modeText is
// the mode in plain words (MODE_WORDS), 'Split into parts across seats' for Fleet.
// A done part whose app branch is held for the user's
// go-live reads Held for the user, and one whose app branch is still in the merge queue reads Landing, never Done, from GET
// /api/tasks/<id> parts[].landing (dispatch.mjs taskView, partLanding on the live queue):
// status 'held' or 'landing', the field's plain text as its result and as its own report row, not counted in partsDone.
// Once the app item lands (or is dropped) the field is null and the lane reads Done again (appLandingOf).

import { trio as timeTrio, localTime, duration } from '../time.js';
import { projectName } from './console.js';
import { plainTitle, plainLive } from './plain-title.js';
import { summaryOf, productOf, waitingWords } from './plain-summary.js';
import { idLabel } from './project-labels.js';
import { MODE_WORDS as MODE_TEXT, schedLine } from './plain-words.js';

const STATUS_TEXT = {
  planning: 'Planning', running: 'Running', reviewing: 'In review', needs_input: 'Needs input', waiting: 'Waiting for a run slot',
  queued: 'Queued', paused: 'Paused', summarizing: 'Writing report', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
  held: 'Held for you', landing: 'Landing',   // a done part whose app branch waits for the user's go-live, or is still in the merge queue (appLandingOf)
};
// critic verdicts (information-design 2.3): Pass, Needs work, Fail, Not checked yet
const VERDICT = { PASS: ['pass', 'pass', 'Pass'], REVISE: ['fail', 'revise', 'Needs work'], FAIL: ['fail', 'fail', 'Fail'] };
const VERDICT_SHORT = { pass: 'Pass', revise: 'Needs work', fail: 'Failed' };
const ACTIVE = new Set(['running', 'reviewing']);
const CLOSED = new Set(['done', 'failed', 'cancelled']);
const NOT_STARTED = new Set(['queued', 'waiting', 'pending', 'planned']);
// the thread's speakers that are not seats; a line by 'you' (a note's by) is the user too, so it reads You as the owner's
const PEOPLE = { owner: 'You', you: 'You', steward: 'Merge reviewer', hq: 'Partwise', main: 'Lead' };

// local time text by the design rule: '17:10' today, 'Sat 21:30' on another day (time.js trio)
function trio(name, iso, now) {
  return timeTrio(name, typeof iso === 'string' && iso ? iso : null, now);
}
const str = (v) => (typeof v === 'string' ? v : '');
const oneLine = (s) => str(s).replace(/\s+/g, ' ').trim();
const listOf = (body, ...keys) => {
  if (Array.isArray(body)) return body;
  for (const k of keys) if (body && Array.isArray(body[k])) return body[k];
  return [];
};
const titleOf = (text) => { const t = oneLine(str(text).split('\n').find((l) => l.trim()) || ''); return t.length > 80 ? t.slice(0, 77) + '...' : t; };
const statusText = (s) => STATUS_TEXT[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '');

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
// priority 1 means first; anything else (missing, null, 'normal') is a normal task
const priorityOf = (t) => (t && t.priority === 1 ? { priority: 1, firstPriority: true } : { priority: null, firstPriority: false });

// The part statuses a list row can show from its counts (GET /api/tasks has counts, not parts): done,
// failed, needs you, running (work or review), waiting, then the rest queued.
function segmentsOf(c) {
  const total = count(c.total);
  const out = [];
  const push = (status, n) => { for (let i = 0; i < n && out.length < total; i++) out.push(status); };
  push('done', count(c.done)); push('failed', count(c.failed)); push('needs_input', count(c.needsInput));
  push('running', count(c.running)); push('waiting', count(c.waiting));
  while (out.length < total) out.push('queued');
  return out;
}

// how long a task has run: to its last update once closed, else to now
function elapsedOf(t, now, closed) {
  const a = Date.parse(t.created);
  const b = closed ? Date.parse(t.updated) : now;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

// the plain title, at most 70 characters. The rule lives in ./plain-title.js, the one copy every view uses;
// this file keeps exporting it (pages/tasks/shared.tsx reads vm.plainTitle).
export { plainTitle };

// where a task came from, as one plain word for the row's sub line and the Legend, from the task's own fields:
// source { kind, chat, by, via } (the chat and the composer stamp
// it), actor (owner or main) and by (POST /api/tasks: the name of the
// session that sent it). '' when the fields do not say. GET /api/tasks passes none of these fields
// today (dispatch.mjs listView), so rows show no source word until it does.
export const SOURCE_WORDS = Object.freeze({
  project: 'from a project chat', todo: 'from TODO', review: 'from review',
  autopilot: 'from autopilot', here: 'typed here', main: 'from the lead',
});
export function sourceOf(t = {}) {
  const src = t && t.source && typeof t.source === 'object' ? t.source : {};
  const via = str(src.via) || str(t.via);
  const by = str(t.actor) || str(src.by) || str(t.by);
  const chat = str(src.chat) || str(t.chat);
  if (via === 'main-cli' || /^main\b/i.test(by)) return SOURCE_WORDS.main;
  const kind = str(src.kind);
  if (kind === 'todo') return SOURCE_WORDS.todo;
  if (kind === 'review') return SOURCE_WORDS.review;
  if (kind === 'autopilot' || by === 'autopilot') return SOURCE_WORDS.autopilot;
  if (/^c-/.test(chat)) return SOURCE_WORDS.project;
  if (kind === 'chat' && via === 'dashboard') return SOURCE_WORDS.here;
  return '';
}

// the six filters (the Tasks sidebar's dropdown), each counted from the same list answer.
const RUNNING = new Set(['running', 'reviewing', 'planning', 'summarizing', 'starting']);
const LOCAL_DAY = (ms) => new Date(ms + zoneMs(ms)).toISOString().slice(0, 10);
export function doneToday(row, now = Date.now()) {
  const at = Date.parse(row && row.updatedAt);
  return !!row && row.status === 'done' && Number.isFinite(at) && LOCAL_DAY(at) === LOCAL_DAY(now);
}
export const FILTER_KEYS = Object.freeze(['open', 'running', 'you', 'today', 'stopped', 'all']);
export function inFilter(key, row, now = Date.now()) {
  if (!row) return false;
  if (key === 'open') return !row.closed;
  if (key === 'running') return !row.closed && !row.needsInput && RUNNING.has(row.state);
  if (key === 'you') return !row.closed && row.needsInput;
  if (key === 'today') return doneToday(row, now);
  if (key === 'stopped') return row.status === 'failed' || row.status === 'cancelled';
  return key === 'all';
}
export function filterCounts(list, now = Date.now()) {
  const out = {};
  for (const k of FILTER_KEYS) out[k] = 0;
  for (const row of Array.isArray(list) ? list : []) for (const k of FILTER_KEYS) if (inFilter(k, row, now)) out[k] += 1;
  return out;
}
// newest first: by created time, then by id (task ids carry the local minute)
const newestFirst = (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0);

// A task's one line (summaryOf), its product word in the case the Needs you lines give the same project (idLabel): a
// folder that names no project of the user's reads 'My App: ...' here as it does there, not 'My app: ...'. A product
// word of other words (a project's own name, the title's, Partwise) stays as summaryOf gave it.
function lineOf(t) {
  const line = summaryOf(t);
  const was = productOf(t), want = idLabel(t.project);
  return want && was !== want && was.toLowerCase() === want.toLowerCase() && line.startsWith(`${was}: `) ? `${want}${line.slice(was.length)}` : line;
}

function listItem(t, now) {
  const c = t.counts || {};
  const state = t.needsInput ? 'needs_input' : str(t.state) || str(t.status);
  const closed = CLOSED.has(str(t.status));
  const ms = elapsedOf(t, now, closed);
  return {
    id: str(t.id), title: plainTitle(t), summary: lineOf(t), source: sourceOf(t), project: str(t.project) || 'Home', projectName: projectName(t.project),
    mode: str(t.mode), modeText: MODE_TEXT[t.mode] || '', status: str(t.status), state, statusText: statusText(state),
    needsInput: !!t.needsInput, seat: t.seat || null, ...priorityOf(t),
    partsDone: Number.isFinite(c.done) ? c.done : 0, partsTotal: Number.isFinite(c.total) ? c.total : 0,
    partsRunning: Number.isFinite(c.running) ? c.running : 0, partsFailed: Number.isFinite(c.failed) ? c.failed : 0,
    segments: segmentsOf(c), closed, elapsedMs: ms, elapsedText: ms == null ? '' : duration(ms),
    ...trio('created', t.created, now), ...trio('updated', t.updated, now),
  };
}

// The one-line result: the question it asks, else how its run finished, else what it waits on, else its latest log line.
// always plainLive's words (a tool line reads 'Checking git history', never its command or path). A part
// that has not started says what it waits for (waitingWords: 'Waiting for a free seat'), '' while it waits on earlier
// parts, so the lane shows waitText ('Starts after part 2.'). A worker cap wait names the cap, who set it and its
// note ('Waiting: HQ is held to 4 workers right now (for a GPU render). Starts when a slot frees.') from the
// task view's cap (GET /api/tasks/<id>, dispatch.mjs taskView), 'Waiting for a free seat' when every enabled seat is busy.
function resultOf(p, parts = null, cap = null) {
  if (p.needsInput && str(p.needsInput.question)) return plainLive('Asks: ' + oneLine(p.needsInput.question));
  // logTail is the last log lines (a list; a plain string is split into lines)
  const tail = (typeof p.logTail === 'string' ? p.logTail.split(/\r?\n/) : listOf(p.logTail)).map(str).filter(Boolean);
  const fin = [...tail].reverse().find((l) => /^(finished|ERROR): /.test(l));
  if (fin) return plainLive(fin.replace(/^finished: /, ''));
  if (NOT_STARTED.has(str(p.status))) {
    const w = waitingWords(p, parts, { cap: cap && typeof cap === 'object' ? cap : null });
    return w === 'waiting for an earlier step' && waitTextOf(p, str(p.status)) ? '' : w.charAt(0).toUpperCase() + w.slice(1);
  }
  if (str(p.waiting)) return plainLive(p.waiting);
  return tail.length ? plainLive(tail[tail.length - 1]) : '';
}

function durationOf(p, now) {
  const runs = listOf(p.attempts).filter((a) => a && Number.isFinite(Date.parse(a.started)));
  if (!runs.length) return null;
  const start = Math.min(...runs.map((a) => Date.parse(a.started)));
  const ends = runs.map((a) => Date.parse(a.ended)).filter(Number.isFinite);
  const end = ACTIVE.has(p.status) ? now : ends.length ? Math.max(...ends) : null;
  return end != null && end >= start ? end - start : null;
}

// One span over some attempts: {startAt, endAt, ms, open}; an open span runs to now.
function spanOf(runs, open, now) {
  const ok = runs.filter((a) => a && Number.isFinite(Date.parse(a.started)));
  if (!ok.length) return null;
  const start = Math.min(...ok.map((a) => Date.parse(a.started)));
  const ends = ok.map((a) => Date.parse(a.ended)).filter(Number.isFinite);
  const end = open ? Math.max(now, ...ends) : ends.length ? Math.max(...ends) : null;
  if (end === null || end < start) return null;
  return { startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), ms: end - start, open: !!open };
}

// The Parts header's count and the cancel sheet's Parts open line, never "0 of 0": with parts they read
// "1 of 3 parts done" and "2 of 3"; a task with no parts yet reads Planning (the planner has not split it) and
// "None yet, still planning", and one that closed before it got any reads No parts
const countOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
/** @param {{ partsDone?: unknown, partsTotal?: unknown, closed?: unknown } | null | undefined} t */
export function partsCountText(t) {
  const total = countOf(t && t.partsTotal);
  if (!total) return t && t.closed ? 'No parts' : 'Planning';
  return `${countOf(t && t.partsDone)} of ${total} part${total === 1 ? '' : 's'} done`;
}
/** @param {unknown} open @param {unknown} total */
export function partsOpenText(open, total) {
  const n = countOf(total);
  return n ? `${countOf(open)} of ${n}` : 'None yet, still planning';
}

// critic notes as a count: one per line when there are several lines, else one per sentence
export function notesCount(notes) {
  const t = str(notes).trim();
  if (!t) return 0;
  const lines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) return lines.length;
  return t.split(/(?<=[.;!?])\s+/).filter((s) => s.trim()).length;
}

// The design's short critic column: 'Pass, 2 notes', 'worker-3 is reviewing', 'Checked when done', 'Not started'.
function verdictShortOf(status, v, notes, reviewer, skip) {
  if (v) { const n = notesCount(notes); return `${VERDICT_SHORT[v[1]]}${n ? `, ${n} note${n === 1 ? '' : 's'}` : ''}`; }
  if (status === 'reviewing') return reviewer ? `${reviewer} is reviewing` : 'In review';
  if (skip) return 'No critic for this part';
  if (['running', 'starting', 'planning', 'summarizing', 'needs_input'].includes(status)) return 'Checked when done';
  if (NOT_STARTED.has(status)) return 'Not started';
  return 'Not checked yet';
}

// A part waiting on another task's file: its waiting reason reads "file <f> is held by task <id> part <n> (<seat>)"
// (dispatch.mjs blockText; the older form "held by HQ <id>" still reads). {file, task, part, seat}, else null; a hold within its own task is not released here.
const HOLD_RE = /^file (.+) is held by (?:task|HQ) (\S+) part (\d+)(?: \(([^()]+)\))?$/;
export function holdOf(p, taskId) {
  if (!p || !['queued', 'waiting'].includes(p.status) || p.needsInput) return null;
  const m = HOLD_RE.exec(oneLine(p.waiting));
  if (!m || m[2] === String(taskId)) return null;
  return { file: m[1], task: m[2], part: Number(m[3]), seat: m[4] || null };
}

// : { state: 'held' | 'landing', text } for a done part whose taskView landing says its
// app branch is held for the user or still in the merge queue (plain words, no ids), else null
const APP_LANDING = new Set(['held', 'landing']);
export function appLandingOf(p) {
  const l = p && p.landing;
  if (!p || p.status !== 'done' || !l || typeof l !== 'object' || !APP_LANDING.has(l.state) || !oneLine(l.text)) return null;
  return { state: l.state, text: oneLine(l.text) };
}

// 'Starts after part 2.' or 'Starts after parts 2 and 4.' for a part that has not started
function waitTextOf(p, status) {
  const deps = listOf(p.dependsOn).filter(Number.isFinite);
  if (!NOT_STARTED.has(status) || !deps.length) return '';
  return deps.length === 1 ? `Starts after part ${deps[0]}.` : `Starts after parts ${deps.slice(0, -1).join(', ')} and ${deps[deps.length - 1]}.`;
}

function lane(p, task, now) {
  const c = p.critic && typeof p.critic === 'object' ? p.critic : null;
  const v = c && VERDICT[String(c.verdict).toUpperCase()];
  const ms = durationOf(p, now);
  const landing = appLandingOf(p);
  const status = p.needsInput ? 'needs_input' : landing ? landing.state : str(p.status);
  const attempts = listOf(p.attempts).filter((a) => a && typeof a === 'object');
  const work = spanOf(attempts.filter((a) => a.kind !== 'critic'), ['running', 'needs_input'].includes(status), now);
  const review = spanOf(attempts.filter((a) => a.kind === 'critic'), status === 'reviewing', now);
  const open = status === 'reviewing' ? attempts.filter((a) => a.kind === 'critic' && !a.ended && a.seat).pop() : null;
  const reviewer = open ? str(open.seat) : '';
  return {
    n: p.n, title: str(p.title).trim() ? plainTitle(p) : `Part ${p.n}`, summary: summaryOf(p, task), seat: p.owner || (task.mode !== 'fleet' ? task.seat || null : null),
    status, statusText: statusText(status),
    verdict: v ? v[0] : null, verdictKey: v ? v[1] : null,
    verdictText: v ? `${v[2]}${c.round ? ` (round ${c.round})` : ''}` : p.skipCritic ? 'No critic for this part' : 'Not checked yet',
    verdictBy: c ? c.seat || null : null, verdictNotes: c ? str(c.notes) : '',
    verdictShort: verdictShortOf(status, v, c ? c.notes : '', reviewer, !!p.skipCritic), notesCount: c ? notesCount(c.notes) : 0,
    reviewer: reviewer || null, ...trio('checked', c ? c.time : null, now),
    durationMs: ms, durationText: ms == null ? '' : duration(ms),
    workSpan: work, reviewSpan: review, workMs: work ? work.ms : null, workText: work ? duration(work.ms) : '',
    seats: [...new Set([p.owner, ...attempts.map((a) => a.seat), c && c.seat].map(str).filter(Boolean))],
    files: listOf(p.files).map(str).filter(Boolean),
    result: landing ? landing.text : resultOf(p, listOf(task.parts), task.cap), landing,
    dependsOn: listOf(p.dependsOn).filter(Number.isFinite), waitText: waitTextOf(p, status),
    checkText: str(p.check),   // the 60-minute part check in plain words (GET /api/tasks/<id> parts[].check), '' when none
    paused: p.status === 'paused', waiting: str(p.waiting), hold: holdOf(p, task.id),
    question: p.needsInput ? str(p.needsInput.question) : '',
    branch: p.branch || null,
  };
}

// The task clock: half-hour (or wider) ticks in local time from the first start to the last end (to now while
// open, plus one step when parts wait), the now line, and each lane's bars as percentages of it.
const MIN = 60000;
const zoneMs = (ms) => -new Date(ms).getTimezoneOffset() * MIN;
const STEPS = [15, 30, 60, 120, 240, 480, 720, 1440].map((m) => m * MIN);
const floorTo = (ms, step) => Math.floor((ms + zoneMs(ms)) / step) * step - zoneMs(ms);
const ceilTo = (ms, step) => Math.ceil((ms + zoneMs(ms)) / step) * step - zoneMs(ms);
const BAR_STATUS = { running: 'running', needs_input: 'needs-you', failed: 'failed', paused: 'blocked', cancelled: 'blocked', stopped: 'blocked', blocked: 'blocked' };

export function timelineOf(t, lanes, now, closed) {
  const times = [Date.parse(t.created)];
  for (const l of lanes) for (const s of [l.workSpan, l.reviewSpan]) if (s) times.push(Date.parse(s.startAt), Date.parse(s.endAt));
  if (!closed) times.push(now);
  const ok = times.filter(Number.isFinite);
  if (!ok.length) return null;
  const lo = Math.min(...ok), hi = Math.max(...ok);
  const waits = !closed && lanes.some((l) => !l.workSpan && !CLOSED.has(l.status));
  let step = STEPS[STEPS.length - 1];
  for (const s of STEPS) if ((ceilTo(hi, s) + (waits ? s : 0) - floorTo(lo, s)) / s <= 6) { step = s; break; }
  const start = floorTo(lo, step);
  const end = Math.max(ceilTo(hi, step) + (waits ? step : 0), start + step);
  const pct = (ms) => Math.round(Math.max(0, Math.min(1, (ms - start) / (end - start))) * 10000) / 100;
  const ticks = [];
  for (let x = start; x < end; x += step) ticks.push({ at: new Date(x).toISOString(), text: localTime(x), pct: pct(x) });
  const nowPct = closed || now < start || now > end ? null : pct(now);
  const bar = (kind, status, s) => ({ kind, status, startAt: s.startAt, endAt: s.endAt, leftPct: pct(Date.parse(s.startAt)), widthPct: Math.max(0.6, Math.round((pct(Date.parse(s.endAt)) - pct(Date.parse(s.startAt))) * 100) / 100) });
  const gridPct = Math.round((step / (end - start)) * 10000) / 100;
  for (const l of lanes) {
    l.bars = [];
    if (l.workSpan) l.bars.push(bar('work', BAR_STATUS[l.status] || 'done', l.workSpan));
    if (l.reviewSpan) l.bars.push(bar('review', 'review', l.reviewSpan));
    // a part that has not started: a dashed placeholder half a step wide, just after now
    if (!l.workSpan && !closed && !CLOSED.has(l.status)) {
      const left = Math.min(nowPct === null ? 0 : nowPct + 1, Math.max(0, 100 - gridPct / 2));
      l.bars.push({ kind: 'queued', status: BAR_STATUS[l.status] || 'queued', startAt: null, endAt: null, leftPct: Math.round(left * 100) / 100, widthPct: Math.round((gridPct / 2) * 100) / 100 });
    }
  }
  return { startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), stepMin: step / MIN, gridPct, ticks, nowPct };
}

// 'Parts 2 to 5', 'Parts 2, 4 and 5', 'Part 3'
function partsWords(ns) {
  if (ns.length === 1) return `Part ${ns[0]}`;
  const run = ns.every((n, i) => !i || n === ns[i - 1] + 1);
  return run ? `Parts ${ns[0]} to ${ns[ns.length - 1]}` : `Parts ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`;
}

// The report card's rows: while the task runs, each finished part and the parts still open; once it is
// done, what changed, when it merged and pushed (deliveryOf), and how review went. Only facts the data carries.
function factsOf(t, lanes, closed, delivery = null) {
  const done = lanes.filter((l) => l.status === 'done');
  if (!closed) {
    // the time a part was done: its critic's verdict, else the end of its work
    const rows = done.map((l) => {
      const at = l.checkedText || (l.workSpan ? localTime(l.workSpan.endAt) : '');
      return { k: `Part ${l.n}, done${at ? ` ${at}` : ''}`, v: l.result || l.title };
    });
    // a part held for the user or still landing has its own row, with its plain text
    for (const l of lanes.filter((x) => x.landing)) rows.push({ k: `Part ${l.n}, ${l.landing.state === 'held' ? 'held for you' : 'landing'}`, v: l.landing.text });
    const open = lanes.filter((l) => l.status !== 'done' && !l.landing).map((l) => l.n);
    if (open.length) rows.push({ k: partsWords(open), v: 'Not done yet' });
    return rows;
  }
  const files = lanes.reduce((n, l) => n + l.files.length, 0);
  const checked = lanes.filter((l) => l.verdict);
  const passed = lanes.filter((l) => l.verdict === 'pass').length;
  const notes = lanes.reduce((n, l) => n + l.notesCount, 0);
  const rows = [];
  if (files) rows.push({ k: 'Changed', v: `${files} file${files === 1 ? '' : 's'} in ${projectName(t.project)}` });
  const d = delivery || {};
  if (d.merged) rows.push({ k: 'Merged', v: `${d.merged.atText}, by ${d.merged.by}` });
  if (d.pushed) rows.push({ k: 'Pushed', v: d.pushed.atText });
  if (checked.length) rows.push({ k: 'Review', v: `${passed} of ${lanes.length} part${lanes.length === 1 ? '' : 's'} passed${notes ? `, ${notes} note${notes === 1 ? '' : 's'}` : ''}` });
  for (const l of lanes.filter((x) => x.landing)) rows.push({ k: `Part ${l.n}`, v: l.landing.text });
  return rows;
}

function noteItems(body) {
  return listOf(body, 'notes', 'items').filter((x) => x && str(x.text)).map((x) => ({ time: str(x.time), from: str(x.by) || 'main', text: str(x.text), kind: 'note', part: null }));
}

// Who wrote a thread line, for people: 'You' for the user, 'Merge reviewer', 'Partwise', 'Lead', else the seat name;
// initials for the avatar; tag 'Critic' for a critic seat's line, 'Question', 'Reply' or 'Note' by kind.
const TAGS = { question: 'Question', reply: 'Reply', note: 'Note', decision: 'Decision' };
const DECISION_RE = /^\s*(?:\**needs you\**\s*:\**|decision taken\b\s*:?)\s*/i;
function speaker(from, kind, text, critics) {
  const person = Object.prototype.hasOwnProperty.call(PEOPLE, from) ? PEOPLE[from] : null;
  const who = person || from;
  const initials = person === 'You' ? 'You' : person === PEOPLE.hq ? 'PW' : who.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '-';
  const decision = person !== 'You' && DECISION_RE.test(text);
  const tag = TAGS[kind] || (decision ? 'Decision' : !person && (critics.has(from) || /^Critic on part \d+/.test(text)) ? 'Critic' : '');
  // the tag says Decision, so a NEEDS YOU: line shows without its prefix
  return { who, initials, isSeat: !person, tag, text: decision && /^\s*\**needs you/i.test(text) ? text.replace(DECISION_RE, '') : text };
}

// the brief is the first message whose text is the task's text; the thread shows it as one plain line ('Brief
// sent: <plain title>', brief true) and never its text, which stays behind Read the brief (Detail.tsx) and in Details.
const sameText = (a, b) => { const x = oneLine(a), y = oneLine(b); return !!x && !!y && (x === y || (x.length >= 200 && y.startsWith(x)) || (y.length >= 200 && x.startsWith(y))); };
function threadOf(task, notesBody, now, critics = new Set()) {
  const msgs = listOf(task.messages).filter((m) => m && str(m.text)).map((m) => ({ time: str(m.time), from: str(m.from) || 'hq', text: str(m.text), kind: str(m.kind) || 'message', part: Number.isFinite(m.part) ? m.part : null }));
  const b = msgs.findIndex((m) => sameText(m.text, task.text));
  if (b >= 0) msgs[b] = { ...msgs[b], text: `Brief sent: ${plainTitle(task)}`, brief: true };
  const seen = new Set();
  return [...msgs, ...noteItems(notesBody)]
    .filter((m) => { const k = `${m.time}|${m.from}|${m.text}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((m, i) => ({ m, i }))
    .sort((a, b) => (Date.parse(a.m.time) || 0) - (Date.parse(b.m.time) || 0) || a.i - b.i)
    .map(({ m }) => {
      // HQ's scheduler and strategy lines read in plain words; raw keeps what HQ wrote
      const text = m.from === 'hq' && !m.brief ? schedLine(m.text) : m.text;
      return { ...trio('', m.time, now), from: m.from, text, kind: m.kind, part: m.part, ...speaker(m.from, m.kind, text, critics), raw: m.text, brief: !!m.brief };
    });
}

// Decisions a seat or the steward wrote into the thread as "NEEDS YOU: <question> Took the safe
// default: <x>": owed on an open task until the user writes after it (a reply, a note or the user's own line).
const TOOK_RE = /\b(?:took the safe default|safe default(?: taken)?|default taken|took|went with)\b/i;
function threadDecisions(thread, closed) {
  if (closed) return [];
  const answered = (i) => thread.slice(i + 1).some((m) => m.from === 'owner' || m.kind === 'note' || m.kind === 'reply');
  return thread.map((m, i) => ({ m, i })).filter(({ m, i }) => m.who !== 'You' && /^\s*\**needs you\**\s*:/i.test(m.raw) && !answered(i)).flatMap(({ m }) => {
    const [d] = decisionsOf(m.raw);
    if (!d) return [];
    const took = d.text.search(TOOK_RE);
    // the default is its first sentence ('comma' of 'comma. Change it any time')
    const taken = d.defaultTaken ? d.defaultTaken.split(/[.;](?:\s|$)/)[0].trim() : null;
    return [{ ...d, defaultTaken: taken, question: (took > 0 ? d.text.slice(0, took) : d.text).trim(), from: m.from, part: m.part, at: m.at, atText: m.atText, atIn: m.atIn, source: 'thread' }];
  });
}

// What happened after the parts finished: merged (a done merge part, else the steward's line that
// says merged) and pushed (the steward's line that says pushed). Each null when the data has none.
const STEWARD = new Set(['steward', 'hq']);
function deliveryOf(t, now) {
  const lineAt = (re) => {
    const m = [...listOf(t.messages)].reverse().find((x) => x && STEWARD.has(str(x.from)) && re.test(str(x.text)));
    return m ? str(m.time) : '';
  };
  const mergePart = listOf(t.parts).find((p) => p && p.kind === 'merge' && p.status === 'done');
  const mergeEnd = mergePart ? listOf(mergePart.attempts).map((a) => Date.parse(a && a.ended)).filter(Number.isFinite) : [];
  const mergedAt = mergeEnd.length ? new Date(Math.max(...mergeEnd)).toISOString() : lineAt(/\bmerged\b/i);
  const pushedAt = lineAt(/\bpushed\b/i);
  return {
    merged: mergedAt ? { ...trio('', mergedAt, now), by: 'the merge reviewer' } : null,
    pushed: pushedAt ? trio('', pushedAt, now) : null,
  };
}

function reportOf(task, now) {
  const md = str(task.report);
  if (!md.trim()) return null;
  const ready = [...listOf(task.messages)].reverse().find((m) => m && m.text === 'Report ready.');
  return { markdown: md, ...trio('', (ready && ready.time) || task.updated, now) };
}

// "NEEDS YOU: <question>" lines (tools write the marker at the line start, bold or not, maybe after a list bullet),
// and the list items under a "NEEDS YOU" heading. defaultTaken is
// the text after "took", "safe default" or "default:" (null when the line names none).
const NONE_RE = /^(items?\s*[:\-]?\s*)?(none|nothing|no items?|n\/?a)\b/i;
export function decisionsOf(markdown) {
  const out = [], seen = new Set();
  const add = (raw) => {
    const text = oneLine(str(raw).replace(/\*\*|__|`/g, '')).replace(/^[:\-\s]+/, '');
    if (!text || NONE_RE.test(text) || seen.has(text.toLowerCase())) return;
    seen.add(text.toLowerCase());
    const d = text.match(/\b(?:took the safe default|safe default(?: taken)?|default taken|took|went with)\s*[:,]?\s*(.+)$/i) || text.match(/\bdefault:\s*(.+)$/i);
    out.push({ text, defaultTaken: d ? d[1].replace(/[.;]\s*$/, '') : null });
  };
  let section = false;
  for (const line of str(markdown).split(/\r?\n/)) {
    if (/^\s*#{1,6}\s.*\bneeds you\b/i.test(line)) { section = true; continue; }
    const m = line.match(/^\s*(?:[-*+]\s+)?\**needs you\**\s*:\**\s*(.*)$/i);
    if (m) { section = false; add(m[1]); continue; }
    if (section && /^\s*#/.test(line)) section = false;
    else if (section && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) add(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''));
  }
  return out;
}

// Pure: raw = {tasks: GET /api/tasks body, task: GET /api/tasks/<id> body, notes: notes body}.
export function build(raw = {}, now = Date.now(), params = {}) {
  const list = listOf(raw.tasks, 'tasks').filter((t) => t && t.id).map((t) => listItem(t, now)).sort(newestFirst);
  const t = raw.task && raw.task.id ? raw.task : null;
  return { status: 'ready', error: null, ...trio('loaded', new Date(now).toISOString(), now), pending: {}, list, counts: filterCounts(list, now), task: t && (!params.id || params.id === t.id) ? detail(t, raw.notes, now) : null };
}

function detail(t, notes, now) {
  const closed = CLOSED.has(str(t.status));
  const lanes = listOf(t.parts).filter((p) => p && Number.isFinite(p.n)).map((p) => lane(p, t, now));
  const critics = new Set(lanes.flatMap((l) => [l.verdictBy, l.reviewer]).filter(Boolean));
  for (const p of listOf(t.parts)) for (const a of listOf(p && p.attempts)) if (a && a.kind === 'critic' && str(a.seat)) critics.add(a.seat);
  const ms = elapsedOf(t, now, closed);
  const seats = [...new Set([t.seat, ...lanes.flatMap((l) => l.seats)].map(str).filter(Boolean))];
  const report = reportOf(t, now);
  const thread = threadOf(t, notes, now, critics);
  const delivery = closed ? deliveryOf(t, now) : null;
  return {
    id: t.id, title: plainTitle(t), summary: lineOf(t), source: sourceOf(t), text: str(t.text), project: str(t.project) || 'Home', projectName: projectName(t.project),
    mode: str(t.mode), modeText: MODE_TEXT[t.mode] || '', status: str(t.status), statusText: statusText(t.needsInput ? 'needs_input' : t.status),
    state: t.needsInput ? 'needs_input' : str(t.status),
    needsInput: !!t.needsInput, seat: t.seat || null, error: t.error || null, ...priorityOf(t),
    ...trio('created', t.created, now), ...trio('updated', t.updated, now), ...trio('finished', closed ? t.updated : null, now),
    closed, elapsedMs: ms, elapsedText: ms == null ? '' : duration(ms),
    seats, seatsCount: seats.length,
    partsDone: lanes.filter((l) => l.status === 'done').length, partsTotal: lanes.length,
    lanes,
    timeline: timelineOf(t, lanes, now, closed),
    thread,
    report,
    reportState: report ? 'ready' : closed ? 'none' : 'building',
    delivery,
    changes: lanes.flatMap((l) => l.files.map((file) => ({ part: l.n, file }))),
    facts: factsOf(t, lanes, closed, delivery),
    decisions: [...decisionsOf(t.report), ...threadDecisions(thread, closed)],
    questions: lanes.filter((l) => l.question).map((l) => ({ part: l.n, seat: l.seat, text: l.question })),
  };
}

export const reloadOn = ['task-', 'part-', 'limit-hit', 'pause-', 'guard-', 'hq-up'];

// ---------- state, load, subscribe ----------
const S = { vm: { ...build({}), status: 'loading', loadedAt: null, loadedText: '', loadedIn: '' }, api: null, params: {}, pending: {}, posted: {}, subs: new Set(), seq: 0 };

export function get() { return S.vm; }

export function subscribe(fn) {
  S.subs.add(fn);
  return () => S.subs.delete(fn);
}

function notify() {
  S.vm = { ...S.vm, pending: { ...S.pending } };
  for (const fn of [...S.subs]) { try { fn(S.vm); } catch {} }
}

function errorOf(e) {
  return { message: messageOf(e), status: e && Number.isFinite(e.status) ? e.status : null, code: (e && (e.code || e.name)) || null };
}
function messageOf(e) { return str(e && e.message) || str(e && e.body && e.body.error) || 'Something went wrong'; }
// a 404 on GET /api/tasks/<id> is the server's "no such task" (a made-up id or one that is gone): no task, not an
// error, so the list still builds and the detail shows its Task not found state. Any other failure stays an error.
const gone = (e) => !!e && e.status === 404;
const taskOrNone = (api, id) => Promise.resolve().then(() => api.task(id)).catch((e) => { if (gone(e)) return null; throw e; });

export async function load(api, params = {}) {
  S.api = api;
  S.params = params || {};
  const id = S.params.id ? String(S.params.id) : '';
  const seq = ++S.seq;
  try {
    const [tasks, task, notes] = await Promise.all([
      api.tasks(),
      id ? taskOrNone(api, id) : null,
      id && typeof api.notes === 'function' ? Promise.resolve().then(() => api.notes(id)).catch(() => null) : null,
    ]);
    if (seq !== S.seq) return S.vm;
    const mine = id ? S.posted[id] || [] : [];
    // loadedFor: the task id this answer was loaded with ('' for the list alone), so a screen waits for its own load
    S.vm = { ...build({ tasks, task, notes: [...noteItemsRaw(notes), ...mine] }, Date.now(), S.params), loadedFor: id };
  } catch (e) {
    if (seq !== S.seq) return S.vm;
    const base = S.vm.loadedAt ? S.vm : { ...build({}, Date.now(), S.params), loadedAt: null, loadedText: '', loadedIn: '' };
    S.vm = { ...base, status: 'error', error: errorOf(e), loadedFor: id };
  }
  notify();
  return S.vm;
}
function noteItemsRaw(body) { return listOf(body, 'notes', 'items').filter((x) => x && str(x.text)); }

async function act(key, call, okMessage) {
  S.pending[key] = { state: 'pending', message: '', at: new Date().toISOString() };
  notify();
  const api = S.api;
  let out;
  try {
    if (!api) throw Object.assign(new Error('Not connected yet; try again in a moment'), { status: null, code: 'not-loaded' });
    const body = await call(api);
    const message = str(body && body.message) || okMessage(body);
    S.pending[key] = { state: 'ok', message, at: new Date().toISOString() };
    out = { ok: true, status: 200, message, body };
  } catch (e) {
    const message = messageOf(e);
    S.pending[key] = { state: 'error', message, at: new Date().toISOString() };
    out = { ok: false, status: e && Number.isFinite(e.status) ? e.status : null, message, body: (e && e.body) || null };
  }
  notify();
  if (api) await load(api, S.params);
  return out;
}

// Answer 200 {ok, note: {time, by, text}, deliveredTo: [seat]}.
export function postNote(taskId, text) {
  const id = String(taskId);
  return act(`note:${id}`, async (api) => {
    const body = await api.postNote(id, text);
    if (body && body.note && str(body.note.text)) (S.posted[id] = S.posted[id] || []).push(body.note);
    return body;
  }, (b) => {
    const to = b && Array.isArray(b.deliveredTo) ? b.deliveredTo : [];
    return to.length ? `Note added; sent live to ${to.join(', ')}` : 'Note added; parts that start later get it';
  });
}

// Answer 200 {ok, unpaused: {task, part}}.
export function unpausePart(taskId, part) {
  const id = String(taskId), n = Number(part);
  return act(`unpause:${id}-${part}`, (api) => api.unpausePart(id, n), () => `Part ${n} re-queued`);
}

// Answer 200 {task, part, file, holder: {task, part, seat, claim}, claimDropped, at} (tools/lib/api/holds.mjs).
export function releaseHold(taskId, part, file) {
  const id = String(taskId), n = Number(part);
  return act(`release-hold:${id}-${n}`, (api) => api.request('POST', `/api/v2/tasks/${encodeURIComponent(id)}/parts/${n}/release-hold`, { file }),
    (b) => (b && b.holder ? `Hold released: task ${b.holder.task} part ${b.holder.part} dropped its claim on ${b.holder.claim}; part ${n} starts on the next tick` : `Hold on ${file} released`));
}

// Answer 200 {ok: true} (dispatch.mjs cancelTask: the open parts stop, finished parts stay done).
export function cancelTask(taskId) {
  const id = String(taskId);
  return act(`cancel:${id}`, (api) => api.cancelTask(id), () => `Task ${id} cancelled`);
}
