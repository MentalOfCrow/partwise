// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The revise limit: a part whose critic still says REVISE at its last round stops there. It ends with status
// 'revise-limit', keeps its last notes and the commit the critic judged, and emits one event. Nothing else happens on
// its own: no fix task, no backlog item, no worktree, no Needs you item. The task stays open (the part is not done), so
// a person reads the notes and decides. Parts that wait on it are told so (deadEndWait).
//   STATUS, EVENT                 'revise-limit': the part's status and the event's type
//   atLimit(part)                 a REVISE at this round ends the part: part.round is at or past part.maxRounds
//   onReviseLimit({ task, part, entry, deps })   dispatch.mjs onCriticDone, on a REVISE at the last round (it set
//                                 part.status and part.waiting first). Writes part.status STATUS, part.notes (the last
//                                 notes) and part.reviseLimit { round, maxRounds, notes, evidence, head, time } (head: the
//                                 full sha the critic judged, entry.head, or null), adds one thread line to the task in
//                                 hand and emits one EVENT (deps.emit, else events.mjs emitEvent). A second call for the
//                                 same round and head writes nothing new and emits nothing. The caller saves the part
//   deadEnd(p)                    for a part stopped at the limit: where it stopped ('round 2 of 2 on abc1234'), else null
//   waitingDependents(parts, n)   the queued or waiting parts behind part n, directly or through one that waits (never
//                                 through a running or done part): [{ n, title, via }]
//   deadEndWait(part, open, byN)  dispatch.mjs collectJobs, for a queued or waiting part whose open dependencies (open)
//                                 hold or reach a part stopped at the limit: { text, wait } with wait { kind 'fix', owner
//                                 'main', fallback 'for-main' } (the wait table's words for a person's decision; the text
//                                 says "still wants changes after its last round", which the wait table reads as fix).
//                                 null when no such part is behind it, so the plain dependency wait stands
//   fixOfTask, fixWorktree, onFixPass, sweep   kept names and call shapes for dispatch.mjs; no fix task is ever made,
//                                 so each answers an honest empty value (see each line)
// Imports: events.mjs only, for the one event. Reads no file and no git; writes only through that event.
import { emitEvent } from './events.mjs';

export const STATUS = 'revise-limit';
export const EVENT = 'revise-limit';
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const short = (sha) => String(sha || '').slice(0, 7);

export const atLimit = (part) => Number.isFinite(Number(part?.round)) && Number.isFinite(Number(part?.maxRounds)) && Number(part.round) >= Number(part.maxRounds);

export function onReviseLimit({ task = null, part = null, entry = null, deps = {} } = {}) {
  if (!isObj(part)) return null;
  const e = isObj(entry) ? entry : isObj(part.critic) ? part.critic : {};
  const head = typeof e.head === 'string' && SHA_RE.test(e.head) ? e.head : null;
  const round = Number.isFinite(Number(e.round)) ? Number(e.round) : part.round ?? null;
  const record = { round, maxRounds: part.maxRounds ?? null, notes: oneLine(e.notes).slice(0, 1500), evidence: oneLine(e.evidence).slice(0, 1500), head, time: e.time || new Date().toISOString() };
  const prev = isObj(part.reviseLimit) ? part.reviseLimit : null;
  const again = part.status === STATUS && prev && prev.round === record.round && prev.head === record.head;
  part.status = STATUS;
  if (!part.waiting) part.waiting = 'critic still wants changes after the last round';
  if (again) return { status: STATUS, record: prev, emitted: false };
  part.notes = record.notes || part.notes || null;
  part.reviseLimit = record;
  const at = `round ${record.round ?? '?'} of ${record.maxRounds ?? '?'}${head ? ` on ${short(head)}` : ''}`;
  if (Array.isArray(task?.messages)) task.messages.push({ from: 'hq', part: part.n, text: `Part ${part.n} stopped at the revise limit: its critic still says REVISE after ${at}. Nothing restarts it on its own and no fix task is made; read the notes, then cancel the task or plan the fix as a new one.`, time: record.time });
  const text = oneLine(`Part ${part.n}${task?.id ? ` of task ${task.id}` : ''} stopped at the revise limit (critic REVISE at ${at})${record.notes ? `: ${record.notes}` : ''}`).slice(0, 900);
  const emit = typeof deps?.emit === 'function' ? deps.emit : emitEvent;
  try { emit({ type: EVENT, level: 'warn', seat: part.owner || null, task: task?.id || null, part: part.n ?? null, text }); } catch {}
  return { status: STATUS, record, emitted: true };
}

// ---------- the parts behind a part stopped at the limit ----------
const WAITS = new Set(['queued', 'waiting']);   // a part that has not started: dispatch collectJobs gives it its wait
export function deadEnd(p) {
  if (!isObj(p) || p.status !== STATUS) return null;
  const rl = isObj(p.reviseLimit) ? p.reviseLimit : {};
  const c = isObj(p.critic) ? p.critic : {};
  const head = rl.head || c.head;
  return `round ${rl.round ?? c.round ?? p.round ?? '?'} of ${rl.maxRounds ?? p.maxRounds ?? '?'}${SHA_RE.test(head || '') ? ` on ${short(head)}` : ''}`;
}
export function waitingDependents(parts, n) {
  const list = (Array.isArray(parts) ? parts : []).filter((p) => p && typeof p === 'object' && Number.isInteger(p.n));
  const out = [], seen = new Set([n]);
  for (let edge = [n]; edge.length;) {
    const next = [];
    for (const p of list) {
      if (seen.has(p.n) || !WAITS.has(p.status)) continue;
      const via = (Array.isArray(p.dependsOn) ? p.dependsOn : []).find((d) => edge.includes(d));
      if (via === undefined) continue;
      seen.add(p.n); next.push(p.n);
      out.push({ n: p.n, title: oneLine(p.title).slice(0, 80), via: via === n ? null : via });
    }
    edge = next;
  }
  return out.sort((a, b) => a.n - b.n);
}
export function deadEndWait(part, open = [], byN = {}) {
  const ends = new Map(), seen = new Set([part?.n]);
  const walk = (d) => {
    if (!d || typeof d !== 'object' || seen.has(d.n)) return;
    seen.add(d.n);
    const at = deadEnd(d);
    if (at) ends.set(d.n, at);
    else if (WAITS.has(d.status)) for (const m of Array.isArray(d.dependsOn) ? d.dependsOn : []) walk(byN?.[m]);
  };
  const on = (Array.isArray(open) ? open : []).filter((d) => d && typeof d === 'object');
  for (const d of on) walk(d);
  if (!ends.size) return null;
  const why = [...ends].sort((a, b) => a[0] - b[0]).map(([n, at]) => `part ${n} still wants changes after its last round (${at}) and nothing restarts it on its own`);
  return { text: `waiting for part ${on.map((d) => d.n).join(', ')}: ${why.join('; ')}, so this waits on a person`, wait: { kind: 'fix', owner: 'main', fallback: 'for-main' } };
}

// ---------- kept names, no fix tasks ----------
export const fixOfTask = (task) => null;   // no task is a fix task: the revise limit makes none
export async function fixWorktree(task, part, deps = {}) { return false; }   // no fix task, so no fix worktree to set up
export const onFixPass = ({ task, part, entry, deps } = {}) => null;   // no fix task, so a PASS never closes another part
export const sweep = ({ tasks, partsOf, deps, now } = {}) => [];   // no fix items to make or rows to resolve: nothing to sweep
