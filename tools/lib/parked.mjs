// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Parked parts: a parked part is never merged. A reply with decision park parks a part whose question only the user
// answers (money, production, secrets) instead of dismissing it (a dismiss closes a part as done, so a later QA or
// steward part could merge its branch), and the part keeps a state of its own. Hooked into tools/lib/dispatch.mjs:
//   replyTask     park(part, text): part.parked {since, question, reason, ask}; returns the waiting line for status parked
//   collectJobs   blockOnParked(part, byN, save): a parked part never counts as done for dependsOn. A part that
//                 depends on a parked or blocked part (its dependants, and any merge or steward part after them) gets
//                 status blocked, part.blocked {since, parts}, the reason "waiting on parked part <n>", and never starts.
//   finishIfDone  settled(part): parked and blocked parts settle their task, which ends without running or merging
//                 them (HQ's final status: done when any part is done).
//   holdsFiles    settled(part): a parked or blocked part holds no files, so other tasks waiting on them start.
// The user's dismiss still closes a needs-input part as done.
// Un-park: an approve, deny or answer on a parked part (the reply route) un-parks it. replyTask calls
//   unparkable(task, part, decision)   true for approve, deny or answer on a parked part of a task not cancelled
//   unpark(part)                       status needs_input again with its question (part.parked.ask), part.parked
//                                      cleared (kept in part.unparked), so replyTask answers it as it answers any
//                                      question: the part re-queues with that answer and resumes on the next tick, and
//                                      a task that had settled because of the park runs again
//   unblockDependants(parts, save)     after the reply: each blocked part whose dependencies hold no parked or blocked
//                                      part any more goes back to queued (chains too); returns their numbers
// The Needs you card: GET /api/inbox?parked=1 (inboxView in dispatch.mjs) also lists
// each parked part of a task not cancelled, so a park leaves the
// question on the card with a Parked chip and its answer buttons, and an answer there un-parks it as above:
//   parkedAsk(part)                    the question it was parked with (part.parked.ask, else rebuilt from the line)
//   parkedRow(part)                    { parked: { since, reason } } added to that part's inbox row
// A park of its own kind (tools/lib/pause-wait.mjs parks a part whose dependency was paused over 30
// minutes as kind 'pause-wait'):
//   parkAs(part, kind, line, extra)    status parked, part.parked { since, kind, question, reason, ask: null, ...extra }
//                                      with its one line as question and reason (parkedAsk and parkedRow show it)
//   release(part, waiting)             its module ends it: status queued with one plain waiting line, part.parked
//                                      cleared (kept in part.unparked with its kind)
//   unparkable is false for any park with a kind: a reply never un-parks it (the reply route answers 409), only its
//   own module does, once what it waits on is gone.
export const PARKED = 'parked';
export const BLOCKED = 'blocked';
const UNPARK_DECISIONS = new Set(['approve', 'deny', 'answer']);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export const settled = (p) => p?.status === PARKED || p?.status === BLOCKED;

export function park(part, text, now = new Date().toISOString()) {
  const question = oneLine(part.needsInput?.question).slice(0, 300);
  part.parked = { since: now, question, reason: oneLine(text).slice(0, 600) || null, ask: part.needsInput ? { ...part.needsInput } : null };
  return `parked for the user${question ? `: ${question.slice(0, 200)}` : ''}`;
}

// byN: the task's parts by number. true when the part is blocked now (saved).
export function blockOnParked(part, byN, save, now = new Date().toISOString()) {
  const deps = (part.dependsOn || []).map((d) => byN[d]).filter(settled);
  if (!deps.length) return false;
  // the parked parts behind it: a parked dependency is its own, a blocked one carries its own list
  const roots = [...new Set(deps.flatMap((d) => (d.status === PARKED ? [d.n] : d.blocked?.parts?.length ? d.blocked.parts : [d.n])))].sort((a, b) => a - b);
  Object.assign(part, { status: BLOCKED, blocked: { since: now, parts: roots }, waiting: `waiting on parked part${roots.length > 1 ? 's' : ''} ${roots.join(', ')}` });
  save();
  return true;
}

// ---------- un-park ----------
export function unparkable(task, part, decision) {
  return !!part && part.status === PARKED && !part.parked?.kind && UNPARK_DECISIONS.has(decision) && task?.status !== 'cancelled';
}
export function parkedAsk(part, now = new Date().toISOString()) {
  const p = part?.parked || {};
  return p.ask && typeof p.ask === 'object' ? p.ask : { question: p.question || 'A parked question', blocked: [], options: [], source: 'parked', asked: p.since || now };
}
export const parkedRow = (part) => ({ parked: { since: part?.parked?.since || null, reason: part?.parked?.reason || null } });
export function unpark(part, now = new Date().toISOString()) {
  const p = part.parked || {};
  const ask = parkedAsk(part, now);
  part.unparked = [...(part.unparked || []), { since: p.since || null, until: now, reason: p.reason || null }];
  Object.assign(part, { status: 'needs_input', needsInput: { ...ask, blocked: ask.blocked || [], options: ask.options || [] }, parked: null, waiting: 'un-parked: answering' });
  return part;
}
// ---------- a park of its own kind ----------
export function parkAs(part, kind, line, extra = {}, now = new Date().toISOString()) {
  const text = oneLine(line).slice(0, 300);
  Object.assign(part, { status: PARKED, parked: { since: now, kind, question: text, reason: text, ask: null, ...extra }, waiting: text });
  return part;
}
export function release(part, waiting, now = new Date().toISOString()) {
  const p = part.parked || {};
  part.unparked = [...(part.unparked || []), { since: p.since || null, until: now, reason: p.reason || null, ...(p.kind ? { kind: p.kind } : {}) }];
  Object.assign(part, { status: 'queued', parked: null, waiting: oneLine(waiting).slice(0, 300) });
  return part;
}
export function unblockDependants(parts, save, now = new Date().toISOString()) {
  const byN = Object.fromEntries((parts || []).map((p) => [p.n, p]));
  const freed = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const p of parts || []) {
      if (p.status !== BLOCKED) continue;
      if ((p.dependsOn || []).map((d) => byN[d]).some(settled)) continue;
      const was = p.blocked?.parts || [];
      Object.assign(p, { status: 'queued', blocked: null, waiting: `unblocked: parked part${was.length > 1 ? 's' : ''} ${was.join(', ')} answered`, unblockedAt: now });
      save(p);
      freed.push(p.n);
      changed = true;
    }
  }
  return freed;
}
