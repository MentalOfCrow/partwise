// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// guard-end: what happens when a run stops because the guard hook said no. Asking the user to approve that call is
// pointless (the hook refuses it every time, and the part would go round in circles), so this module decides instead.
// Guard refusals are recognised by their text: "Partwise guard: <rule>: <reason> Allowed instead: <alt>", where the rule is
// kebab case without a colon and the "Allowed instead" tail may be missing. The text must carry that exact prefix,
// though a label may come first ("hook: Partwise guard: ..."). The prefix is the hook's GUARD_PREFIX, imported from
// tools/hooks/pretooluse-guard.mjs (node built-ins only, so this import loads nothing else).
//
// onGuardEnd(ctx)
//   Called by dispatch.mjs at the point where a finished run would otherwise ask the user. Returns null when no guard
//   refusal is involved, and the run goes on as usual. Otherwise it updates the part and task objects in memory, writes
//   result.md, the event and (for a failure) the flag, and returns { action, rule, guard, other }; dispatch then saves
//   and ticks. The action is one of:
//   review    The work is finished: the branch has commits beyond part.base (see committed) and there is a final
//             report (this run's text, or an earlier result.md that is not the empty-run placeholder). Applies to any
//             guard-stopped run, first or later. The refusal is recorded on the part as guardNote (the critic prompt
//             includes it) and in the thread; event guard-review at warn. The prompt, followup and guardRequeues stay
//             as they were, no flag is raised, and the refused call is not attempted again.
//   requeue   The first guard-stopped run (guardRequeues still 0). The part is queued again; its prompt and followup
//             gain the rule, the reason, an instruction not to repeat the call and the suggested alternative;
//             guardRequeues becomes 1; event guard-requeue at warn. It goes back to the same seat unless that seat is
//             resting or listed in runtime/paused-seats.json, in which case a pin to it is dropped. Paused seats are
//             never resumed from here.
//   review    (part without a worktree) Such a part cannot commit, so instead of failing it goes to its critic when
//             retroFixes.reportedPartReview in runtime/hq-config.json is not false and all of these are true: the run
//             text is a genuine report without a NEEDS YOU line, the run did not finish with isError, each guard
//             refusal belongs to the cleanup rules (CLEANUP_RULES below, with or without a sub-rule), and nothing else
//             was refused. Adds a correction note to the part, a thread line and event guard-review at warn. If any
//             condition fails, the failed path applies.
//   failed    Everything else. The part fails, one high flag names the rule, event guard-failed at high, and the
//             thread explains that the call was never put up for approval.
//   When guard refusals and other refusals mix, the guard path wins and the other calls are listed in the texts.
//   ctx = { task, part, seat, r, outFile, flag, endAttempt, writeFile, committed }. r is the runner result: text,
//   sessionId, files, isError and denials [{ tool, toolUseId, input, action, reason }]. A refusal without a reason is
//   looked up in outFile (only the latest run's lines), then in comms/violations.jsonl entries for the same seat, task,
//   part, tool and call head logged after the run began. flag(seat, severity, title, detail), endAttempt(part, kind,
//   outcome, r) and writeFile(path, text) are the caller's helpers; committed falls back to the export below.
//
// committed(part)
//   { ahead, docsOnly, files } for the part's branch measured from part.base inside part.worktree. ahead is 0 if the
//   part has no worktree or base, or git does not answer.
//
// Any refused call, reason or alternative that this module writes anywhere (status, thread, prompt, events, flag) is
// passed through redact.mjs both before and after it is shortened.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ENV, readPolicy } from '../config.mjs';
import { emitEvent } from '../events.mjs';
import { restingUntil } from '../routing.mjs';
import { redactText, redactCut } from '../redact.mjs';
import { NEEDS_YOU } from '../strategy/run-prompt.mjs';
import { GUARD_PREFIX } from '../../hooks/pretooluse-guard.mjs';

const ALT_TAIL = ' Allowed instead: ';
const MAX_GUARD_REQUEUES = 1;
const NO_TEXT = '(the worker returned no text)';   // dispatch's placeholder in result.md when a run gave no text
const DEFAULT_ALT = 'write a NEEDS YOU: line in your final report with what you needed and why, and finish the rest of the part without it.';
const CLEANUP_RULES = Object.freeze(['write-outside', 'rm-recursive', 'escape-write', 'system-change-kill']);
const READ_MAX = 8 << 20;   // how much of the tail of out.jsonl is read; the latest run fits well inside it
const DOC_RE = /(^|\/)(docs|comms|tracking)\/|\.(md|txt)$/i;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => redactCut(oneLine(s), n, { tail: '...' });

// ---------- committed ----------
function gitOut(cwd, args) {
  try { return execFileSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, windowsHide: true }).trim(); }
  catch { return null; }
}
export function committed(part) {
  const none = { ahead: 0, docsOnly: false, files: [] };
  if (!part || typeof part.worktree !== 'string' || !part.worktree || typeof part.base !== 'string' || !part.base || !fs.existsSync(part.worktree)) return none;
  const ahead = Number(gitOut(part.worktree, ['rev-list', '--count', `${part.base}..HEAD`])) || 0;
  if (!ahead) return none;
  const files = (gitOut(part.worktree, ['diff', '--name-only', `${part.base}...HEAD`]) || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { ahead, docsOnly: files.length > 0 && files.every((f) => DOC_RE.test(f.replace(/\\/g, '/'))), files };
}

// ---------- reading the denials ----------
// "<tool>: <command or path>" for a refused call, built again from its input, so redaction happens ahead of the
// 300-character limit
const ACTION_KEYS = ['command', 'file_path', 'notebook_path', 'url', 'pattern', 'path', 'query', 'description'];
function actionText(d) {
  const i = d?.input && typeof d.input === 'object' ? d.input : {};
  const what = ACTION_KEYS.map((k) => i[k]).find(Boolean);
  return what ? `${d.tool || 'tool'}: ${redactCut(oneLine(what), 300)}` : redactText(String(d?.action ?? ''));
}

// { rule, reason, alt } for a text holding the prefix (any other spelling is not a guard denial), else null
function parseGuardReason(text) {
  const s = oneLine(text);
  const at = s.indexOf(GUARD_PREFIX);
  if (at < 0) return null;
  let rest = s.slice(at + GUARD_PREFIX.length);
  const colon = rest.indexOf(': ');
  let rule = colon > 0 ? rest.slice(0, colon).trim() : '';
  if (!rule || /\s/.test(rule)) rule = 'unknown';
  else rest = rest.slice(colon + 2);
  let alt = null;
  const tail = rest.indexOf(ALT_TAIL);
  if (tail >= 0) { alt = rest.slice(tail + ALT_TAIL.length).trim() || null; rest = rest.slice(0, tail); }
  else if (rest.startsWith(`${ALT_TAIL.trim()} `)) { alt = rest.slice(ALT_TAIL.trim().length).trim() || null; rest = ''; }
  return { rule, reason: rest.trim(), alt };
}

// the reason texts of the last run in out.jsonl, by tool_use_id, and that run's start time
function runTexts(outFile) {
  const byId = new Map(), add = (id, t) => { if (id && t) byId.set(id, [...(byId.get(id) || []), String(t)]); };
  let since = null;
  if (!outFile) return { byId, since };
  let raw = '';
  try {
    const fd = fs.openSync(outFile, 'r');
    try {
      const size = fs.fstatSync(fd).size, len = Math.min(size, READ_MAX), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      raw = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return { byId, since }; }
  const start = raw.lastIndexOf('{"type":"hq","event":"start"');
  for (const line of (start >= 0 ? raw.slice(start) : raw).split('\n')) {
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type === 'hq' && ev.event === 'start') { since = ev.time || since; continue; }
    if (ev?.type === 'system' && ev.subtype === 'permission_denied') add(ev.tool_use_id, ev.message || ev.decision_reason);
    if (ev?.type === 'user') {
      for (const c of ev.message?.content || []) {
        if (c?.type !== 'tool_result') continue;
        const rejected = c.is_error || (ev.tool_result_meta || []).some((m) => m?.id === c.tool_use_id && m?.permission_decision?.decision === 'reject');
        if (rejected) add(c.tool_use_id, typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x?.text || '').join(' '));
      }
    }
  }
  return { byId, since };
}

// the same short call head the hook writes to violations.jsonl: a single line of at most 120 characters, redacted on
// both sides of the cut
function headOf(input) {
  const i = input && typeof input === 'object' ? input : {};
  const h = [i.command, i.url, i.file_path, i.notebook_path, i.path, i.pattern].find((v) => typeof v === 'string' && v);
  return redactCut(oneLine(h ?? JSON.stringify(input ?? null)), 120);
}
function violationsSince({ seat, task, part, since }) {
  const t0 = Date.parse(since || '');
  if (!Number.isFinite(t0)) return [];
  let text = '';
  try { text = fs.readFileSync(path.join(ENV, 'comms', 'violations.jsonl'), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    let v; try { v = JSON.parse(line); } catch { continue; }
    if (!v || v.seat !== seat || String(v.task ?? '') !== String(task ?? '') || String(v.part ?? '') !== String(part ?? '')) continue;
    if (!(Date.parse(v.time) >= t0)) continue;
    out.push(v);
  }
  return out;
}

// a run's denials split into guard and other ones
function guardDenials(r, { seat = null, task = null, part = null, outFile = null, since = null } = {}) {
  const denials = Array.isArray(r?.denials) ? r.denials : [];
  const guard = [], other = [], bare = [];
  if (!denials.length) return { guard, other };
  const run = runTexts(outFile);
  for (const d of denials) {
    const texts = [...(run.byId.get(d?.toolUseId) || []), d?.reason].filter((t) => oneLine(t));
    const hit = texts.map(parseGuardReason).find(Boolean);
    if (hit) guard.push({ action: actionText(d), tool: d.tool, rule: hit.rule, reason: redactText(hit.reason), alt: hit.alt === null ? null : redactText(hit.alt) });
    else if (texts.length) other.push(d);
    else bare.push(d);
  }
  // when the run's output gives no reason at all, fall back to what the hook logged for that call
  if (bare.length) {
    const lines = violationsSince({ seat, task, part, since: run.since || since });
    for (const d of bare) {
      const head = headOf(d?.input);
      const v = lines.find((x) => (!x.tool || x.tool === d?.tool) && oneLine(x.head) === head);
      if (v) guard.push({ action: actionText(d), tool: d.tool, rule: String(v.rule || 'unknown').replace(/:/g, '-'), reason: `the guard ${v.action === 'pause-seat' ? 'paused the seat' : 'denied it'} (logged in comms\\violations.jsonl)`, alt: null });
      else other.push(d);
    }
  }
  return { guard, other };
}

// text added to the prompt when the part is queued again
function guardNote(guard) {
  const lines = ['## Guard: a call of the last run was denied', 'The last run of this part ended after the guard hook denied a tool call. The hook denies it again every time and nobody can approve it, so do not retry that call.'];
  for (const g of guard) lines.push(`- Rule ${g.rule}: ${g.action}. Reason: ${String(g.reason || 'not given').replace(/[.\s]+$/, '')}. Allowed instead: ${g.alt || DEFAULT_ALT}`);
  return lines.join('\n');
}

const pausedSeat = (seat) => {
  try { return !!JSON.parse(fs.readFileSync(path.join(ENV, 'runtime', 'paused-seats.json'), 'utf8'))?.seats?.[seat]; } catch { return false; }
};
const lastWorkStart = (part) => [...(Array.isArray(part.attempts) ? part.attempts : [])].reverse().find((a) => a?.kind === 'work' && !a.ended)?.started || null;
const isReport = (t) => { const s = String(t ?? '').trim(); return !!s && s !== NO_TEXT; };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const asksUser = (t) => String(t ?? '').split(/\r?\n/).some((l) => l.trim().startsWith(NEEDS_YOU));
const isCleanup = (rule) => CLEANUP_RULES.some((c) => rule === c || String(rule).startsWith(`${c}-`));

// the switch, read at each call (on unless the policy file says false)
function reportedPartReviewOn() {
  try { return readPolicy()?.retroFixes?.reportedPartReview !== false; } catch { return true; }
}
// the worktree-less exception: a finished report, only cleanup refusals, and every other condition true
function reportedPart({ part, r, guard, other }) {
  if (!part || (typeof part.worktree === 'string' && part.worktree)) return false;
  if (!r || r.isError === true || r.isError === undefined && r.code !== undefined && r.code !== 0) return false;
  if (!isReport(r.text) || asksUser(r.text)) return false;
  if (!guard.length || other.length) return false;
  return guard.every((g) => isCleanup(g.rule));
}

export function onGuardEnd({ task, part, seat, r, outFile, flag, endAttempt, writeFile, committed: isCommitted = committed }) {
  if (!task || !part || !r) return null;
  const { guard, other } = guardDenials(r, { seat, task: task.id, part: part.n, outFile, since: lastWorkStart(part) });
  if (!guard.length) return null;
  if (!Array.isArray(task.messages)) task.messages = [];
  const now = new Date().toISOString();
  const n = part.n, rules = [...new Set(guard.map((g) => g.rule))], rule = rules.join(', ');
  const others = other.length ? `; other blocked calls: ${other.map(actionText).join('; ')}` : '';
  const calls = guard.map((g) => g.action).join('; ');
  // the reasons are redacted already, so a long one is cut before the join and the second redacting cut
  const denied = () => clip(guard.map((g) => `${g.action} (${String(g.reason || g.rule).slice(0, 700)})`).join('; '), 600);
  const resultFile = outFile ? path.join(path.dirname(outFile), 'result.md') : null;
  let ahead = 0;
  try { ahead = Number(isCommitted(part)?.ahead) || 0; } catch { ahead = 0; }
  const done = ahead > 0 && (isReport(r.text) || (!!resultFile && isReport(readText(resultFile))));
  if (resultFile && (!done || isReport(r.text))) writeFile(resultFile, r.text || NO_TEXT);
  part.sessionId = r.sessionId || part.sessionId;
  part.filesChanged = [...new Set([...(Array.isArray(part.filesChanged) ? part.filesChanged : []), ...(Array.isArray(r.files) ? r.files : [])])];
  const many = guard.length === 1 ? 'a call' : `${guard.length} calls`;
  const review = (note, text) => {
    endAttempt(part, 'work', `finished; guard denied a cleanup call (${rule})`, r);
    part.guardNote = note;
    task.messages.push({ from: 'hq', part: n, text: `${text}.`, time: now });
    emitEvent({ type: 'guard-review', level: 'warn', seat, task: task.id, part: n, text });
    return { action: 'review', rule, guard, other };
  };
  if (done) {
    return review(
      `The run ended after the guard denied ${many} (rule ${rule}): ${denied()}${others}. The work was already committed on the branch and reported; the denied call was not retried.`,
      `Part ${n} on ${seat} finished its work, then a guard denial (${rule}) ended the run: ${calls}${others}; it goes to its critic, and the denied call is not retried`,
    );
  }
  if ((part.guardRequeues || 0) < MAX_GUARD_REQUEUES) {
    endAttempt(part, 'work', `guard denied (${rule}); re-queued`, r);
    const note = guardNote(guard);
    part.guardRequeues = (part.guardRequeues || 0) + 1;
    part.prompt = `${part.prompt || ''}\n\n${note}`.trim();
    Object.assign(part, { status: 'queued', followup: `${note}\n\nContinue the part from where you stopped without that call, then give your final report.`, notes: null, needsInput: null, waiting: `re-queued after a guard denial (${rule})`, seatWaitSince: null });
    if (part.sessionSeat && !restingUntil(part.sessionSeat) && !pausedSeat(part.sessionSeat)) part.pinned = part.sessionSeat;
    else if (part.pinned && pausedSeat(part.pinned)) part.pinned = null;
    const text = `Part ${n} on ${seat} ended after a guard denial (${rule}): ${calls}; re-queued once with the rule and the allowed alternative in its prompt${others}`;
    task.messages.push({ from: 'hq', part: n, text: `${text}.`, time: now });
    emitEvent({ type: 'guard-requeue', level: 'warn', seat, task: task.id, part: n, text });
    return { action: 'requeue', rule, guard, other };
  }
  // the run that would fail: a reported part with no worktree goes to its critic when every fact holds
  if (reportedPartReviewOn() && reportedPart({ part, r, guard, other })) {
    return review(
      `Correction for this part: it had no worktree, so nothing was committed; its report in result.md is the work. A second run ended after the guard denied ${many} (rule ${rule}): ${denied()}. The denied call was not retried.`,
      `Part ${n} on ${seat} had finished its report (no worktree, so nothing to commit), then a second run ended after a guard denial (${rule}) of a cleanup call: ${calls}; it goes to its critic, and the denied call is not retried`,
    );
  }
  endAttempt(part, 'work', `guard denied again (${rule}); failed`, r);
  Object.assign(part, { status: 'failed', followup: null, needsInput: null, waiting: '' });
  const text = `Part ${n} on ${seat} failed: a second run ended after a guard denial (${rule}): ${calls}${others}`;
  task.messages.push({ from: 'hq', part: n, text: `${text}. Not offered for approval: the hook would deny it again.`, time: now });
  flag(seat, 'high', `Task ${task.id} part ${n} failed: guard rule ${rule} denied it twice`, `${clip(part.title, 120)}: ${denied()}${others}`);
  emitEvent({ type: 'guard-failed', level: 'high', seat, task: task.id, part: n, text });
  return { action: 'failed', rule, guard, other };
}
