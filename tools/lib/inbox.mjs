// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Messages at the next tool call
// and end requests with teeth. Per part, tasks/<id>/parts/<n>/inbox.jsonl is an append-only file of message lines
// and delivered marks; the PreToolUse hook (tools/hooks/pretooluse-guard.mjs) reads it after its guard decision and
// prints the unread lines as additional context, then marks them delivered with the tool call's time.
//   inboxFile(env, id, n)                  tasks/<id>/parts/<n>/inbox.jsonl
//   appendInbox(env, id, n, line)          one message line {time, from, to, text, kind: 'say'}; the line written
//   readInbox(env, id, n)                  { messages: [{...line, delivered: ISO|null}], unread: [...] }; marks applied
//   markDelivered(env, id, n, opts)        appends {kind: 'delivered', time, upto, tool}: every line before upto is read
//   readFlags(env)                         messages.hookDelivery (on), messages.endGraceMin
//                                          (10), drain.handoffAtCap (on), drain.handoffGraceMin (5), from runtime/hq-config.json
//   deliverSay(env, opts)                  hq.mjs say: the line goes to every matching live run's inbox (a run's slot,
//                                          all, task:<id>/<n>); an END: prefix also sets part.endRequested
//   requestEnd(env, id, n, opts)           part.endRequested = {at, by, reason, graceMin, action, source}, a sidecar
//                                          end-request.json, one thread line, one end-requested event
//   endRequestOf(env, id, n)               the record, from status.json or the sidecar; null when none
//   hqStopOf(p, { env, id, n })            the record when it is an HQ stop (by hq, action requeue) made
//                                          during the part's latest run, else null (dispatch.mjs onWorkDone)
//   hookContext(env, opts)               the hook's additional context: the end request first, then
//                                          "Partwise messages: ..." per unread line, marked delivered (say-delivered event);
//                                          '' when nothing to print, always '' with messages.hookDelivery off
//   endTick(opts)                          dispatch.mjs tick: graceMin after endRequested.at the run is
//                                          stopped at a safe point (at most SAFE_MAX_MS more), an automatic handoff.md is
//                                          written when the run wrote none, the part is re-queued (its session and
//                                          worktree kept) or ended as the record's action says; one end-enforced event.
//                                          Each live run's status.json is read once a call, from memory while unchanged
//                                          (STATUS_RACY_MS, below)
//   autoHandoff(env, id, n, opts)          the checkpoint handoff.md: the last 20 tool calls and the changed files
//   clockOf(iso)                           'HH:MM' in the user's zone ('--:--' for no time): the time of a message line
//   clockText(iso)                         the same with the zone's label, '23:41 UTC' or '23:41 local' ('--:--' alone)
// Flags off: hookContext prints nothing; deliverSay's END: prefix writes the thread line only (no endRequested);
// drain.handoffAtCap and drain.handoffGraceMin are read for a drain cap this build does not ship. Data files written
// while on are ignored when off.
// Node built-ins only, so the hook loads it in a few ms, but for the clock: ./local-time.mjs gives the user's zone (the
// timeZone config key, else the process zone). That import is guarded, so a copy of this file standing alone (the
// guard tests copy it without its siblings) still loads and reads the process zone, labelled 'local'. Events are
// appended straight to runtime/events.jsonl in the shared shape (docs/api/events.md); safe-point checks come from the
// caller (priority.mjs atSafePoint) or the small copy below.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const INBOX_FILE = 'inbox.jsonl';
export const END_FILE = 'end-request.json';
export const HANDOFF = 'handoff.md';
export const END_PREFIX = /^END:\s*/i;
export const SAFE_MAX_MS = 2 * 60000;        // the same cap as priority.mjs SAFE_MAX_MS (at most 2 minutes more)
export const TOOL_CALLS_IN_HANDOFF = 20;     // the automatic checkpoint lists the last 20 tool calls
export const DEFAULTS = Object.freeze({ hookDelivery: true, endGraceMin: 10, handoffAtCap: true, handoffGraceMin: 5 });
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const TASK_TARGET = /^task:(\d{8}-\d{4}-[a-z0-9]{4})\/(\d+)$/i;
const DONE = new Set(['done', 'failed', 'cancelled']);
const TEXT_MAX = 2000;
const LINE_MAX = 400;      // one printed message line
const SCAN_TASKS = 300;    // deliverSay looks at the newest task folders only

const defaultEnv = () => path.resolve(process.env.HQ_ENV || path.join(HERE, '..', '..'));
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const nowIso = () => new Date().toISOString();
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const posNum = (v) => { const n = Number(v); return typeof v !== 'boolean' && v !== null && v !== '' && Number.isFinite(n) && n > 0 ? n : null; };
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
// tmp + rename, retried briefly: Windows refuses a rename onto a file a reader has open for a moment
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
const appendLine = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(obj) + '\n'); };
// ---------- the clock ----------
// The user's zone from ./local-time.mjs; null in a copy of this file standing alone, which reads the process zone.
const LT = await import('./local-time.mjs').catch(() => null);
const msOfIso = (iso) => Date.parse(iso || '');
// local clock text of an ISO time: "23:41"
export function clockOf(iso) {
  const ms = msOfIso(iso);
  if (!Number.isFinite(ms)) return '--:--';
  return LT ? LT.localClock(ms) : new Intl.DateTimeFormat('en-US', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(ms);
}
// the clock and the zone's label: "23:41 UTC", "23:41 local"; '--:--' alone for no time
export function clockText(iso) {
  const ms = msOfIso(iso);
  if (!Number.isFinite(ms)) return '--:--';
  return `${clockOf(iso)} ${(LT && LT.zoneLabel(ms)) || 'local'}`;
}

// ---------- paths ----------
const partDir = (env, id, n) => path.join(env, 'tasks', String(id), 'parts', String(n));
export const inboxFile = (env, id, n) => path.join(partDir(env, id, n), INBOX_FILE);
const statusFile = (env, id, n) => path.join(partDir(env, id, n), 'status.json');
const endFile = (env, id, n) => path.join(partDir(env, id, n), END_FILE);
const taskFile = (env, id) => path.join(env, 'tasks', String(id), 'task.json');
export const eventsFile = (env) => path.join(env, 'runtime', 'events.jsonl');
const partN = (n) => (Number.isInteger(Number(n)) ? Number(n) : n);

// ---------- events and thread lines ----------
// The time of the last event line in events.jsonl as ms (its last 16 KB), 0 when none: events.mjs keeps event times
// unique and increasing in file order (they are the SSE stream ids), so a direct append stamps a later time.
function lastEventMs(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return 0; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 16 * 1024), buf = Buffer.alloc(len);
    const rows = buf.subarray(0, fs.readSync(fd, buf, 0, len, size - len)).toString('utf8').split('\n');
    for (let i = rows.length - 1; i >= 0; i--) { try { const ms = Date.parse(JSON.parse(rows[i]).time); if (Number.isFinite(ms)) return ms; } catch {} }
  } catch {} finally { try { fs.closeSync(fd); } catch {} }
  return 0;
}
// The shared event shape, appended directly (a leaf module: no events.mjs). Never throws.
export function emit(env, { type, level = 'info', seat = null, task = null, part = null, text }) {
  try {
    const file = eventsFile(env), time = new Date(Math.max(Date.now(), lastEventMs(file) + 1)).toISOString();
    appendLine(file, { time, type, level, seat, task, part: part == null ? null : partN(part), text: oneLine(text).slice(0, 1000) });
  } catch {}
}
// One line in the task thread (task.json messages), from hq. Never throws.
function threadLine(env, id, n, text) {
  try {
    const f = taskFile(env, id), t = readJson(f);
    if (!t || !Array.isArray(t.messages)) return false;
    const time = nowIso();
    t.messages.push({ from: 'hq', part: partN(n), text: oneLine(text).slice(0, 400), time });
    t.updated = time;
    writeAtomic(f, JSON.stringify(t, null, 2));
    return true;
  } catch { return false; }
}

// ---------- flags (spec section 17, steps 3 and 4) ----------
// runtime/hq-config.json {messages: {hookDelivery, endGraceMin}, drain: {handoffAtCap, handoffGraceMin}}; a missing key
// or a bad value means its default. Only false switches a flag off; a grace is a positive number of minutes (decimals
// allowed, so a test can use seconds).
export function readFlags(env = defaultEnv()) {
  const c = readJson(path.join(env, 'runtime', 'hq-config.json')) || {};
  const m = c.messages && typeof c.messages === 'object' ? c.messages : {};
  const d = c.drain && typeof c.drain === 'object' ? c.drain : {};
  return {
    hookDelivery: m.hookDelivery !== false,
    endGraceMin: posNum(m.endGraceMin) ?? DEFAULTS.endGraceMin,
    handoffAtCap: d.handoffAtCap !== false,
    handoffGraceMin: posNum(d.handoffGraceMin) ?? DEFAULTS.handoffGraceMin,
  };
}

// ---------- the inbox file ----------
export function appendInbox(env, id, n, { from = 'hq', to = null, text = '', kind = 'say', time = nowIso() } = {}) {
  const line = { time, from: oneLine(from).slice(0, 60) || 'hq', to: to == null ? null : oneLine(to).slice(0, 80), text: oneLine(text).slice(0, TEXT_MAX), kind };
  appendLine(inboxFile(env, id, n), line);
  return line;
}
// A delivered mark: every message line before upto (a count of message lines) was printed at time by the tool call.
export function markDelivered(env, id, n, { upto, time = nowIso(), tool = null } = {}) {
  const mark = { kind: 'delivered', time, upto: Number(upto) || 0, tool: tool ? oneLine(tool).slice(0, 60) : null };
  appendLine(inboxFile(env, id, n), mark);
  return mark;
}
// Lines parsed, marks applied: messages carry delivered (the mark's time, or null); unread are the ones after the
// last mark. A missing file is an empty inbox; a broken line is skipped.
export function readInbox(env, id, n) {
  const messages = [];
  const text = readText(inboxFile(env, id, n));
  if (text) {
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      let l = null; try { l = JSON.parse(raw); } catch { continue; }
      if (!l || typeof l !== 'object') continue;
      if (l.kind === 'delivered') { const upto = Math.min(Number(l.upto) || 0, messages.length); for (let i = 0; i < upto; i++) if (!messages[i].delivered) messages[i].delivered = l.time || null; continue; }
      if (typeof l.text !== 'string') continue;
      messages.push({ ...l, delivered: null });
    }
  }
  return { messages, unread: messages.filter((m) => !m.delivered) };
}

// ---------- end requests ----------
// The record on the part: {at, by, reason, graceMin, action: 'requeue'|'end', source}. action from the words when the
// caller gives none: a reason that starts with cancel, stop for good, end the part or drop ends the part; anything
// else re-queues it (drain: re-queue; a cap: re-queue as the next link resumes from handoff.md).
const END_WORDS = /^(cancel|cancelled|cancelling|drop|dropped|end the part|end it|stop for good|abort)\b/i;
export const actionOf = (reason, action = null) => (action === 'end' || action === 'requeue' ? action : END_WORDS.test(oneLine(reason)) ? 'end' : 'requeue');
// The start of the part's latest work attempt (epoch ms), NaN without one.
const lastStart = (p) => Date.parse((Array.isArray(p?.attempts) ? p.attempts.filter((a) => a?.kind === 'work').at(-1) : null)?.started || '');
// A request is for the run that was live when it was made: one made before the part's latest work attempt started
// (the run ended or was stopped and the part resumed) is stale and reads as none; endTick clears it from disk.
const stale = (p, r) => { const s = lastStart(p), at = Date.parse(r?.at || ''); return Number.isFinite(s) && Number.isFinite(at) && s > at; };
export function endRequestOf(env, id, n) { return requestIn(env, id, n, readJson(statusFile(env, id, n))); }
// the end request of an HQ stop made during the part's latest run, or null:
// by hq with action requeue (the scheduler lanes, a drain or safe restart, a maintenance window; never main's or a
// seat's END: say, nor a quick task's end). A worker that obeys it writes handoff.md and ends its run itself before
// endTick stops it; dispatch.mjs onWorkDone then re-queues the part with its session, as endTick's stop does, instead
// of handing it to its critic while it has committed nothing (a critic round on such a part finds nothing built and
// moves it toward the revise limit). p: the part's status.json record;
// with env, id and n the sidecar counts too (endRequestOf's read).
export function hqStopOf(p, { env = null, id = null, n = null } = {}) {
  const r = env && id ? requestIn(env, id, n, p) : p?.endRequested && typeof p.endRequested === 'object' && Number.isFinite(Date.parse(p.endRequested.at || '')) && !stale(p, p.endRequested) ? p.endRequested : null;
  return r && oneLine(r.by).toLowerCase() === 'hq' && actionOf(r.reason, r.action) === 'requeue' ? r : null;
}
// the record of the part whose status.json reads p (endTick reads that file once per run and tick); the sidecar only
// when it is there (a stat, not a failed open, for the usual part with none)
function requestIn(env, id, n, p) {
  const ef = endFile(env, id, n);
  const r = p?.endRequested && typeof p.endRequested === 'object' ? p.endRequested : fs.existsSync(ef) ? readJson(ef) : null;
  return r && typeof r === 'object' && Number.isFinite(Date.parse(r.at || '')) && !stale(p, r) ? r : null;
}
// endTick's status.json reads (one per live work run, every dispatch tick) come from memory
// while the file's mtime and size are those of the last read and that read came STATUS_RACY_MS or more after its mtime
// (the server's read cache keeps no file written within 3 s, and a running part's status.json is written every 3 s, so
// each tick read every one from disk: most of endTick, a quarter of the tick). Each call parses the text again, so
// nothing a caller changes reaches the next one; a write by anyone shows at the next read (mtime and size); only the
// files of the runs the last call saw are kept. Every other read of the file goes to disk as before.
export const STATUS_RACY_MS = 200;
const STATUS_TEXT = new Map();   // lower-cased path -> { key, settled, text }
let STATUS_READS = 0;             // tests: the reads that went to disk
function liveStatus(f, seen) {
  const k = path.resolve(f).toLowerCase();
  seen.add(k);
  let st = null;
  try { st = fs.statSync(f, { throwIfNoEntry: false }) || null; } catch {}
  if (!st || !st.isFile()) { STATUS_TEXT.delete(k); return null; }
  const key = `${st.mtimeMs}:${st.size}`, e = STATUS_TEXT.get(k);
  let text = e && e.settled && e.key === key ? e.text : null;
  if (text === null) {
    const at = Date.now();
    text = readText(f);
    STATUS_READS++;
    if (text === null) { STATUS_TEXT.delete(k); return null; }
    STATUS_TEXT.set(k, { key, settled: at - st.mtimeMs > STATUS_RACY_MS, text });
  }
  try { return JSON.parse(text); } catch { return null; }
}
// Sets the record (status.json endRequested and the sidecar), one thread line, one end-requested event. A part that is
// not running (queued, done, paused), or already asked, is left as it is ({ ok: false, why }). hookDelivery off: the
// thread line only, unless force (a caller that sets its request regardless; none in this build).
export function requestEnd(env, id, n, { by = 'hq', reason = '', graceMin = null, action = null, source = 'say', force = false, now = Date.now() } = {}) {
  const f = statusFile(env, id, n), p = readJson(f);
  if (!p || typeof p !== 'object') return { ok: false, why: 'no such part' };
  if (p.status !== 'running') return { ok: false, why: `part is ${p.status || 'not running'}` };
  const flags = readFlags(env);
  const why = oneLine(reason).slice(0, 300) || 'end requested';
  const grace = posNum(graceMin) ?? flags.endGraceMin;
  const who = oneLine(by).slice(0, 40) || 'hq';
  if (!flags.hookDelivery && !force) {
    threadLine(env, id, n, `${who} asks part ${n} to end: ${why} (messages.hookDelivery is off: a thread line only, nothing is enforced)`);
    return { ok: false, why: 'messages.hookDelivery is off: thread line only', threadOnly: true };
  }
  if (p.endRequested && typeof p.endRequested === 'object' && Number.isFinite(Date.parse(p.endRequested.at || '')) && !stale(p, p.endRequested)) return { ok: false, why: 'already asked', record: p.endRequested };
  const record = { at: new Date(now).toISOString(), by: who, reason: why, graceMin: grace, action: actionOf(why, action), source: oneLine(source).slice(0, 40) || 'say' };
  p.endRequested = record;
  writeAtomic(f, JSON.stringify(p, null, 2));
  try { writeAtomic(endFile(env, id, n), JSON.stringify(record, null, 2) + '\n'); } catch {}
  threadLine(env, id, n, `${who} asks part ${n} to end: write ${HANDOFF} and stop within ${grace} min (${why}); after that Partwise stops it at a safe point and ${record.action === 'end' ? 'ends the part' : 're-queues it with its session kept'}.`);
  emit(env, { type: 'end-requested', level: 'info', seat: p.owner || p.sessionSeat || null, task: id, part: n, text: `End requested by ${who} for task ${id} part ${n} (${why}): write ${HANDOFF} and stop within ${grace} min, then Partwise ${record.action === 'end' ? 'ends the part' : 'stops it at a safe point and re-queues it'}` });
  return { ok: true, record };
}
// The line the hook prints first at every tool call.
export const endLine = (r) => `Partwise asks you to end: write ${HANDOFF} (Done, Next, Files) in your outputs folder and stop within ${posNum(r?.graceMin) ?? DEFAULTS.endGraceMin} minutes (${oneLine(r?.reason) || 'end requested'}; asked by ${r?.by || 'hq'} at ${clockText(r?.at)}).`;

// ---------- hq.mjs say ----------
// Live runs on disk: the newest SCAN_TASKS task folders, open tasks, parts whose status is running (the part's own
// run) with their owner seat. [{id, n, seat, status}]
export function liveParts(env = defaultEnv()) {
  let ids = [];
  try { ids = fs.readdirSync(path.join(env, 'tasks')).filter((d) => ID_RE.test(d)).sort().slice(-SCAN_TASKS); } catch { return []; }
  const out = [];
  for (const id of ids) {
    const t = readJson(taskFile(env, id));
    if (!t || DONE.has(t.status)) continue;
    let ns = [];
    try { ns = fs.readdirSync(path.join(env, 'tasks', id, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch { continue; }
    for (const n of ns) {
      const p = readJson(statusFile(env, id, n));
      if (p?.status === 'running' && typeof p.owner === 'string' && p.owner) out.push({ id, n, seat: p.owner, status: p.status });
    }
  }
  return out;
}
// Who a target names: 'all' every live run; task:<id>/<n> that one part (live or not, as long as it exists and is not
// done); else a run's slot label (slot-1 to slot-K).
export function matchTarget(env, to, { parts = null } = {}) {
  const t = oneLine(to).toLowerCase();
  const m = t.match(TASK_TARGET);
  if (m) {
    const task = readJson(taskFile(env, m[1])), p = readJson(statusFile(env, m[1], Number(m[2])));
    return task && !DONE.has(task.status) && p && !DONE.has(p.status) ? [{ id: m[1], n: Number(m[2]), seat: p.owner || null, status: p.status }] : [];
  }
  const live = parts || liveParts(env);
  if (t === 'all') return live;
  return live.filter((p) => p.seat.toLowerCase() === t);
}
// The say line to every matching inbox; END: <reason> also sets the end request on each.
// -> { parts: [{id, n, seat}], end: boolean, reason }
export function deliverSay(env, { from = 'main', to, text = '', now = Date.now() } = {}) {
  const parts = matchTarget(env, to);
  const end = END_PREFIX.test(oneLine(text));
  const reason = end ? oneLine(text).replace(END_PREFIX, '') : null;
  const out = { parts: [], end, reason, ended: [] };
  for (const p of parts) {
    appendInbox(env, p.id, p.n, { from, to, text, kind: end ? 'end' : 'say', time: new Date(now).toISOString() });
    out.parts.push({ id: p.id, n: p.n, seat: p.seat });
    if (end) { const r = requestEnd(env, p.id, p.n, { by: from, reason, source: 'say', now }); if (r.ok) out.ended.push({ id: p.id, n: p.n }); }
  }
  return out;
}

// ---------- the hook's context ----------
// task, part: the run (HQ_TASK, HQ_PART); role: HQ_ROLE (a critic run gets nothing: the inbox is the part's own run's);
// tool and time: the tool call. The end request is printed first, at every call, never marked; each unread line is
// printed once ("Partwise messages: [23:41 main] text") and marked delivered with the call's time (one say-delivered event).
// messages.hookDelivery off: '' and nothing marked. Never throws.
export function hookContext(env, { task, part, role = null, seat = null, tool = null, time = nowIso() } = {}) {
  try {
    if (!task || part == null || part === '' || role === 'critic') return '';
    if (!readFlags(env).hookDelivery) return '';
    const n = partN(part);
    const lines = [];
    const end = endRequestOf(env, task, n);
    if (end) lines.push(endLine(end));
    const { messages, unread } = readInbox(env, task, n);
    if (unread.length) {
      lines.push(`Partwise messages: ${unread.map((m) => `[${clockOf(m.time)} ${m.from}] ${m.text.slice(0, LINE_MAX)}`).join(' | ')}`);
      markDelivered(env, task, n, { upto: messages.length, time, tool });
      emit(env, { type: 'say-delivered', level: 'info', seat, task, part: n, text: `Delivered ${unread.length} message(s) to task ${task} part ${n}${seat ? ` on ${seat}` : ''} at its ${tool || 'tool'} call: ${unread.map((m) => `[${clockOf(m.time)} ${m.from}] ${m.text.slice(0, 120)}`).join(' | ')}` });
    }
    return lines.join('\n');
  } catch { return ''; }
}

// ---------- the checkpoint handoff ----------
// The last TOOL_CALLS_IN_HANDOFF tool calls streamed to out.jsonl (its last 256 KB), oldest first: "Tool: what".
export function recentToolCalls(env, id, n, limit = TOOL_CALLS_IN_HANDOFF) {
  const f = path.join(partDir(env, id, n), 'out.jsonl');
  let text = '';
  try {
    const size = fs.statSync(f).size, from = Math.max(0, size - 256 * 1024);
    const fd = fs.openSync(f, 'r');
    try { const b = Buffer.alloc(size - from); fs.readSync(fd, b, 0, b.length, from); text = b.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return []; }
  const calls = [];
  for (const raw of text.split(/\r?\n/)) {
    let ev = null; try { ev = JSON.parse(raw); } catch { continue; }
    if (ev?.type !== 'assistant') continue;
    for (const c of ev.message?.content || []) {
      if (c?.type !== 'tool_use') continue;
      const i = c.input || {};
      const what = i.command || i.file_path || i.pattern || i.path || i.description || i.url || i.query || '';
      calls.push(`${c.name}${what ? `: ${oneLine(what).slice(0, 160)}` : ''}`);
    }
  }
  return calls.slice(-limit);
}
// handoff.md written by HQ when the run wrote none: Done (the last tool calls), Next (resume and check), Files (the
// part's changed files). -> the path, or null when the run's own file exists (never overwritten) or it cannot be written.
export function autoHandoff(env, id, n, { reason = '', by = 'hq', files = [], now = Date.now() } = {}) {
  const f = path.join(partDir(env, id, n), HANDOFF);
  if (fs.existsSync(f)) return null;
  const p = readJson(statusFile(env, id, n)) || {};
  const calls = recentToolCalls(env, id, n);
  const changed = [...new Set([...(Array.isArray(p.filesChanged) ? p.filesChanged : []), ...(files || [])].map((x) => oneLine(x)).filter(Boolean))];
  const text = [
    `# Handoff for task ${id} part ${n} (written by Partwise)`,
    '',
    `Written by Partwise at ${new Date(now).toISOString()} because the run wrote no ${HANDOFF} before it was stopped at an end request by ${by}${reason ? ` (${reason})` : ''}. It is a checkpoint, not a report: the session and worktree are kept, so the next run of this part resumes from them.`,
    '',
    '## Done',
    ...(calls.length ? calls.map((c) => `- ${c}`) : ['- (no tool calls were streamed before the stop)']),
    '',
    '## Next',
    `- Resume this part: Partwise stopped the run ${reason ? `(${reason})` : 'at an end request'}; check the files below, then carry on from the brief and the task thread.`,
    '',
    '## Files',
    ...(changed.length ? changed.map((c) => `- ${c}`) : ['- (none recorded)']),
    '',
  ].join('\n');
  try { writeAtomic(f, text); return f; } catch { return null; }
}

// ---------- the dispatcher's end enforcement ----------
// Safe point (a copy of priority.mjs atSafePoint for callers that pass none): the run's last streamed assistant or
// user event is not a tool_use.
export function atSafePoint(run) {
  const tail = Array.isArray(run?.tail) ? run.tail : [];
  for (let i = tail.length - 1; i >= 0; i--) {
    let ev = null; try { ev = JSON.parse(tail[i]); } catch { continue; }
    if (ev?.type === 'user') return true;
    if (ev?.type === 'assistant') return !(ev.message?.content || []).some((c) => c?.type === 'tool_use');
  }
  return true;
}
// dispatch: { liveRuns -> [{id, kind, n, seat}], stopRun(id, kind, n, why, ready) } (dispatch.mjs, or drain's fake);
// safe(job): the safe-point check; now: the clock. For each live work run whose part carries endRequested and whose
// grace (the record's graceMin, else messages.endGraceMin) is over: the automatic handoff.md when the run wrote none,
// the part marked (endRequested cleared, endEnforced set, status cancelled for action end), then stopRun at a safe
// point or SAFE_MAX_MS past the grace anyway; the done handler in dispatch.mjs re-queues a killed run with its session
// and worktree kept, or keeps a cancelled part cancelled. One end-enforced event per stop. -> [{id, n, seat, action, how}]
export function endTick({ env = defaultEnv(), dispatch, now = Date.now(), safe = atSafePoint } = {}) {
  const stopped = [];
  if (typeof dispatch?.stopRun !== 'function' || typeof dispatch?.liveRuns !== 'function') return stopped;
  const flags = readFlags(env), seen = new Set();
  for (const j of dispatch.liveRuns()) {
    if (j.kind !== 'work') continue;   // a critic run has no handoff to write; the drain and the kill switch cover it
    // status.json read once per run, from memory while unchanged (liveStatus; twice from disk)
    const f = statusFile(env, j.id, j.n), p = liveStatus(f, seen);
    const r = requestIn(env, j.id, j.n, p);
    if (!r) {
      // a stale record (made before this run started) is cleared from disk, so the hook stops printing it
      if (p?.endRequested && typeof p.endRequested === 'object') { p.endRequested = null; try { writeAtomic(f, JSON.stringify(p, null, 2)); } catch {} }
      if (fs.existsSync(endFile(env, j.id, j.n))) { try { fs.rmSync(endFile(env, j.id, j.n), { force: true }); } catch {} }
      continue;
    }
    const grace = posNum(r.graceMin) ?? flags.endGraceMin;
    const dueAt = Date.parse(r.at) + grace * 60000;
    if (now < dueAt) continue;
    const action = actionOf(r.reason, r.action);
    const whyWords = `end request by ${r.by || 'hq'} (${r.reason || 'end requested'}) not answered in ${grace} min`;
    const why = action === 'end' ? `stopped by Partwise: ${whyWords}; the part ends` : `stopped by Partwise: ${whyWords}; re-queued, it resumes its session with its results kept`;
    let how = 'at a safe point', handoff = 'none';
    // ready runs inside stopRun, right before the kill: the checkpoint and the marks go on disk here, so the done
    // handler (which loads the part after the kill) sees them
    const ready = (job) => {
      if (!safe(job)) { if (now - dueAt < SAFE_MAX_MS) return false; how = `${SAFE_MAX_MS / 60000} min after the grace, inside a tool call (no safe point came)`; }
      const f = statusFile(env, j.id, j.n), p = readJson(f);
      if (!p) return false;
      const file = autoHandoff(env, j.id, j.n, { reason: r.reason, by: r.by, files: [...(p.filesChanged || []), ...(job?.files ? [...job.files] : [])], now });
      handoff = file ? 'hq' : fs.existsSync(path.join(partDir(env, j.id, j.n), HANDOFF)) ? 'run' : 'none';
      p.endEnforced = { at: new Date(now).toISOString(), by: r.by || 'hq', reason: r.reason || '', action, requestedAt: r.at, handoff };
      p.endRequested = null;
      if (action === 'end') p.status = 'cancelled';
      writeAtomic(f, JSON.stringify(p, null, 2));
      try { fs.rmSync(endFile(env, j.id, j.n), { force: true }); } catch {}
      return true;
    };
    if (!dispatch.stopRun(j.id, 'work', j.n, why, ready)) continue;
    const after = action === 'end' ? 'The part is ended (cancelled); its session, worktree and outputs are kept.' : 'It is re-queued with its session, worktree and outputs kept and resumes that session.';
    const hand = handoff === 'hq' ? `Partwise wrote ${HANDOFF} (the run wrote none)` : handoff === 'run' ? `the run's own ${HANDOFF} is kept` : `no ${HANDOFF} could be written`;
    emit(env, { type: 'end-enforced', level: 'warn', seat: j.seat || null, task: j.id, part: j.n, text: `End enforced: stopped part ${j.n} of task ${j.id} on ${j.seat} ${how}, ${grace} min after the end request by ${r.by || 'hq'} (${r.reason || 'end requested'}); ${hand}. ${after}` });
    threadLine(env, j.id, j.n, `part ${j.n} stopped on ${j.seat} ${how}: ${whyWords}; ${hand}. ${after}`);
    stopped.push({ id: j.id, n: j.n, seat: j.seat || null, action, how, handoff });
  }
  for (const k of STATUS_TEXT.keys()) if (!seen.has(k)) STATUS_TEXT.delete(k);
  return stopped;
}

export const _internals = { threadLine, liveParts, writeAtomic, partDir, statusFile, endFile, taskFile, statusReads: () => STATUS_READS };
