// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Who answered a Needs you item, and the two answers POST /api/v2/needs-you/ack writes (the item model and its answer
// paths: the header of tools/lib/needs-you.mjs). A question is answered through the dispatcher's reply route, so only
// its reader lives here.
//
//   replyAfter(part, askedMs)      the newest reply in part.replies at or after the question was asked, or null
//   lastPauseOf(part)              the newest entry of part.pauses (a lifted or stopped pause), or null
//   answeredBy(kind, part, approval)   who answered: the reply's by, the lifted pause's by, the approval's by, or null
//   landApprovalsFile()            runtime/land-approvals.json
//   readLandApprovals(file)        { '<task>/<n>': { task, part, answer, commit, verdict, by, origin, text, at } }
//   landApprovalOf(task, n, { commit, file })   the record for that part, or null; with commit, only a record for it
//   writeLandApproval(rec, { file, now })        records one answer (one record per part, the newest wins), temp file
//                                  plus rename; records older than APPROVAL_KEEP_DAYS leave on each write
//   answerHold({ task, n, decision, by, byWords, text, now, root })   resume or stop one paused part on its status.json,
//                                  as dispatch.mjs requeuePart and cancelTask change a part (text, optional, is kept as
//                                  the pause's note): { ok: true, part } or { ok: false, status: 400 | 404 | 409, error }.
//                                  task.json is never written (the dispatcher's)
//   writeJsonAtomic(file, obj)     temp file plus rename, a rename Windows refuses for a moment retried
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';

export const APPROVAL_KEEP_DAYS = 30;
const DAY = 86400000;
const TASK_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const COMMIT_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const statKey = (f) => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } };
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };

export function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}

// a question's answer ----------
export function replyAfter(part, askedMs) {
  if (!isObj(part) || askedMs === null || askedMs === undefined) return null;
  return (Array.isArray(part.replies) ? part.replies : []).filter((r) => isObj(r) && msOf(r.time) !== null && msOf(r.time) >= askedMs).pop() || null;
}
export const lastPauseOf = (part) => (isObj(part) && Array.isArray(part.pauses) ? part.pauses.filter(isObj).pop() || null : null);
export function answeredBy(kind, part, approval = null) {
  if (kind === 'land-approval') return isObj(approval) && typeof approval.by === 'string' ? approval.by : null;
  if (kind === 'guard-hold') { const p = lastPauseOf(part); return typeof p?.by === 'string' ? p.by : null; }
  const r = (isObj(part) && Array.isArray(part.replies) ? part.replies : []).filter(isObj).pop();
  return typeof r?.by === 'string' ? r.by : null;
}

// land approvals ----------
export const landApprovalsFile = () => path.join(PATHS.runtime, 'land-approvals.json');
const APPROVALS = { file: null, key: null, value: {} };
export function readLandApprovals(file = landApprovalsFile()) {
  const k = statKey(file);
  if (APPROVALS.file === file && APPROVALS.key === k) return APPROVALS.value;
  const j = k === '-' ? null : readJson(file);
  const value = {};
  for (const [key, r] of Object.entries(isObj(j?.approvals) ? j.approvals : {})) if (isObj(r) && COMMIT_RE.test(String(r.commit || '')) && (r.answer === 'yes' || r.answer === 'no')) value[key] = r;
  Object.assign(APPROVALS, { file, key: k, value });
  return value;
}
export function landApprovalOf(task, n, { commit = null, file = landApprovalsFile() } = {}) {
  const r = readLandApprovals(file)[`${task}/${Number(n)}`] || null;
  if (!r) return null;
  return commit === null || commit === undefined || r.commit === String(commit).toLowerCase() ? { ...r } : null;
}
export function writeLandApproval(rec, { file = landApprovalsFile(), now = Date.now() } = {}) {
  const r = isObj(rec) ? rec : {};
  if (!TASK_RE.test(String(r.task || '')) || !Number.isInteger(r.part) || r.part < 1) throw new Error('an approval needs its task and part');
  if (!COMMIT_RE.test(String(r.commit || ''))) throw new Error('an approval needs the full commit');
  if (r.answer !== 'yes' && r.answer !== 'no') throw new Error('an approval is yes or no');
  const j = readJson(file);
  const keep = {};
  for (const [key, a] of Object.entries(isObj(j?.approvals) ? j.approvals : {})) if (isObj(a) && now - (msOf(a.at) ?? 0) <= APPROVAL_KEEP_DAYS * DAY) keep[key] = a;
  const out = { task: r.task, part: r.part, answer: r.answer, commit: r.commit, verdict: r.verdict ?? null, by: r.by ?? null, origin: r.origin ?? null, text: r.text || '', at: new Date(now).toISOString() };
  keep[`${r.task}/${r.part}`] = out;
  writeJsonAtomic(file, { version: 1, approvals: keep });
  APPROVALS.key = null;
  return { ...out };
}

// a guard hold's answer ----------
// resume: the part goes back in the queue (status queued, paused null, the pause kept in part.pauses with requeued and
// by), as dispatch.mjs requeuePart does; the dispatcher's next tick picks it up from its file. stop: the part is cancelled
// (status cancelled, paused null, the pause kept with stopped and by). Read fresh; a part that is no longer paused, or
// whose task ended, is 409 and nothing is written.
const ENDED = new Set(['done', 'failed', 'cancelled']);
export function answerHold({ task, n, decision, by = null, byWords = 'the user', text = '', now = Date.now(), root = PATHS.tasks } = {}) {
  if (decision !== 'resume' && decision !== 'stop') return { ok: false, status: 400, error: 'decision must be resume or stop' };
  const id = String(task || ''), k = Number(n);
  if (!TASK_RE.test(id) || !Number.isInteger(k) || k < 1) return { ok: false, status: 404, error: 'no such part' };
  const t = readJson(path.join(root, id, 'task.json'));
  const file = path.join(root, id, 'parts', String(k), 'status.json');
  const part = readJson(file);
  if (!isObj(t) || !isObj(part)) return { ok: false, status: 404, error: 'no such part' };
  if (ENDED.has(t.status)) return { ok: false, status: 409, error: `the task is ${t.status}: nothing to resume or stop` };
  if (part.status !== 'paused' || !isObj(part.paused)) return { ok: false, status: 409, error: 'the part is no longer paused' };
  const at = new Date(now).toISOString();
  const note = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const pauses = [...(Array.isArray(part.pauses) ? part.pauses : []), { ...part.paused, ...(decision === 'resume' ? { requeued: at } : { stopped: at }), by, ...(note ? { note } : {}) }];
  const next = decision === 'resume'
    ? { ...part, n: k, pauses, status: 'queued', paused: null, waiting: `re-queued by ${byWords}`, seatWaitSince: null }
    : { ...part, n: k, pauses, status: 'cancelled', paused: null, waiting: `stopped by ${byWords} after a guard hold` };
  writeJsonAtomic(file, next);
  return { ok: true, part: next };
}
