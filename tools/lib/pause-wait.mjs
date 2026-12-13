// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A part that waits on a part the guard paused does not wait in silence: once that part has been paused for over
// WAIT_MIN minutes, the waiting part is parked with one Needs you line, so the user hears about it. Hooked into
// tools/lib/dispatch.mjs:
//   collectJobs   parkOnPaused({ task, part, byN, now, save, emit, thread }): a queued or waiting part whose dependsOn
//                 names a part paused (status paused) for over WAIT_MIN minutes, measured from that part's paused.since
//                 against the dispatcher's clock, is parked through parked.mjs (parkAs, kind KIND) instead of waiting:
//                 status parked, part.parked { since, kind, question, reason, ask: null, paused: [n], waitedOn: [n] }
//                 (paused: the parts paused now; waitedOn: every part this park waited on) with its one Needs you line
//                 as question ("Part 4 of <task title> waits on 3 paused parts: lift them or cancel the task";
//                 one paused part: "waits on 1 paused part: lift it or cancel the task"), one part-parked event and one
//                 thread line. At WAIT_MIN minutes or less it waits as before. Its dependants are blocked as for any
//                 park (parked.mjs blockOnParked).
//   collectJobs   recheck({ task, parts, now, save, emit, thread }) on every pass, and requeuePart right after its
//                 re-queue: a park of this kind none of whose dependencies is paused any more goes back to queued with
//                 one plain waiting line (parked.mjs release), one part-unparked event and one thread line, and its
//                 blocked dependants are freed (unblockDependants). A lift is any re-queue of the paused part (the user
//                 or the guard lifting it); a paused part that ended (cancelled too) is no longer paused either. From
//                 there the usual dependency rules apply: a cancelled dependency still cancels it. A park still waiting
//                 on some paused part keeps its since, with its line and list brought up to date when that set changed.
//                 Cancelling the whole task ends it as before (cancelTask cancels every open part).
// A reply never un-parks it: parked.mjs unparkable is false for a park with a kind, so an answer on its question card
// (the reply route) is refused and the park ends only with a lift or a cancel. Its Needs you row (GET /api/v2/needs-you,
// tools/lib/api/needs-you.mjs) is one decision row in the user's lane with no answer buttons.
//   taskTitle(task, max)   the task in plain words: its first line, its first sentence, at most max characters (80):
//                          the "<task title>" of the Needs you line and of the guard API's "resumed part 2 of <task title>"
//   partWords(n, task)     "part 2 of <task title>"
//   isPauseWait(part)      a part parked by this module
// Leaf module: parked.mjs only.
import * as parkedLib from './parked.mjs';

export const KIND = 'pause-wait';
export const WAIT_MIN = 30;
const LINE_MAX = 140;   // the Needs you card shows 140 characters (dashboard/lib/vm/inbox.js): the line ends with what to do

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const msOf = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const isoOf = (ms) => new Date(ms).toISOString();
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(1, n - 3)).trimEnd()}...` : s);
const numbers = (ns) => (ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}` : String(ns[0] ?? ''));

export const isPauseWait = (p) => p?.status === parkedLib.PARKED && p.parked?.kind === KIND;

export function taskTitle(task, max = 80) {
  const first = String(task?.title || task?.text || '').split(/\r?\n/).map(oneLine).find(Boolean) || '';
  const t = first.replace(/^#+\s*/, '');
  const head = (t.split(/(?<=[.!?])\s/)[0] || t).replace(/[\s.!?:;,]+$/, '');
  return head ? clip(head, max) : null;
}
export const partWords = (n, task) => `part ${n} of ${taskTitle(task) || 'a task'}`;

// The one Needs you line; the title is cut so the whole line fits LINE_MAX
export function lineFor(n, task, count) {
  const tail = ` waits on ${count} paused part${count === 1 ? '' : 's'}: lift ${count === 1 ? 'it' : 'them'} or cancel the task`;
  const head = `Part ${n} of `;
  return `${head}${taskTitle(task, Math.min(80, Math.max(20, LINE_MAX - head.length - tail.length))) || 'a task'}${tail}`;
}

// the numbers of the parts it depends on that are paused now, in order
const pausedDeps = (part, byN) => (part.dependsOn || []).map((d) => byN[d]).filter((d) => d?.status === 'paused').map((d) => d.n).sort((a, b) => a - b);
const pausedOver = (d, now) => { const t = msOf(d?.paused?.since); return t !== null && now - t > WAIT_MIN * 60000; };

// a queued or waiting part: true when it is parked now (saved)
export function parkOnPaused({ task, part, byN, now, save, emit = null, thread = null }) {
  if (!(part.dependsOn || []).some((d) => byN[d]?.status === 'paused' && pausedOver(byN[d], now))) return false;
  const paused = pausedDeps(part, byN);
  const line = lineFor(part.n, task, paused.length);
  parkedLib.parkAs(part, KIND, line, { paused, waitedOn: paused }, isoOf(now));
  save(part);
  try { emit?.({ type: 'part-parked', level: 'warn', seat: null, task: task.id, part: part.n, text: `${line} (part${paused.length > 1 ? 's' : ''} ${numbers(paused)} paused over ${WAIT_MIN} min)` }); } catch {}
  try { thread?.(part.n, `part ${part.n} parked: ${line}`); } catch {}
  return true;
}

// every park of this kind in the task: freed when none of its dependencies is paused, else its line kept up to date.
// parts: the task's parts (changed in place); save(p) saves one. -> the numbers of the parts freed
export function recheck({ task, parts, now, save, emit = null, thread = null }) {
  const list = Array.isArray(parts) ? parts : [];
  const byN = Object.fromEntries(list.map((p) => [p.n, p]));
  const freed = [];
  for (const part of list) {
    if (!isPauseWait(part)) continue;
    const paused = pausedDeps(part, byN), now0 = Array.isArray(part.parked.paused) ? part.parked.paused : [];
    const was = [...new Set([...(Array.isArray(part.parked.waitedOn) ? part.parked.waitedOn : now0), ...paused])].sort((a, b) => a - b);   // every part this park waited on
    if (paused.length) {
      if (paused.join() !== now0.join()) {
        const line = lineFor(part.n, task, paused.length);
        Object.assign(part.parked, { paused, waitedOn: was, question: line, reason: line });
        part.waiting = line;
        save(part);
      }
      continue;
    }
    const words = was.length ? `part${was.length > 1 ? 's' : ''} ${numbers(was)} ${was.length > 1 ? 'are' : 'is'} no longer paused` : 'no part it depends on is paused any more';
    parkedLib.release(part, `un-parked: ${words}`, isoOf(now));
    save(part);
    freed.push(part.n);
    try { emit?.({ type: 'part-unparked', level: 'info', seat: null, task: task.id, part: part.n, text: `Part ${part.n} of ${taskTitle(task) || 'a task'} is queued again: ${words}` }); } catch {}
    try { thread?.(part.n, `part ${part.n} un-parked: ${words}`); } catch {}
  }
  if (freed.length) parkedLib.unblockDependants(list, save, isoOf(now));
  return freed;
}
