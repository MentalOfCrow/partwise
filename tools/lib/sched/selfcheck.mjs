// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The self-check, lite: it reads which waits are past their deadline and applies no fallback. It never
// stops, moves or re-queues a run and writes nothing. It exports exactly the name dispatch.mjs uses (import * as
// selfcheck), with a lite answer:
//   tick({ tasks, partsOf, running, now, idle, moveAfterMs, savePart, saveTask, stopRun, thread })
//       -> { at, due: [{ task, part, kind, deadline, text }] }: every part, planner or report whose wait deadline is at
//       or before now (sched/waits.mjs dueWaits), oldest deadline first; part is the part number, or 'planner' or
//       'report'. dispatch.mjs calls it once a tick and reads nothing back; savePart, saveTask, stopRun and thread are
//       never called. Never throws.
import { dueWaits } from './waits.mjs';

const list = (v) => (v instanceof Map ? [...v.values()] : Array.isArray(v) ? v : []);
export function tick({ tasks = [], partsOf = null, running = null, now = Date.now(), idle = null, moveAfterMs = null, savePart = null, saveTask = null, stopRun = null, thread = null } = {}) {
  void running; void idle; void moveAfterMs; void savePart; void saveTask; void stopRun; void thread;
  const t = Number.isFinite(now) ? now : Date.now();
  try {
    const rows = [];
    for (const task of list(tasks)) {
      if (!task || typeof task !== 'object') continue;
      const parts = partsOf instanceof Map ? list(partsOf.get(task.id)) : [];
      for (const p of parts) if (p && typeof p === 'object') rows.push({ task: task.id ?? null, part: p.n ?? null, wait: p.wait });
      if (task.planner && typeof task.planner === 'object') rows.push({ task: task.id ?? null, part: 'planner', wait: task.planner.wait });
      if (task.summary && typeof task.summary === 'object') rows.push({ task: task.id ?? null, part: 'report', wait: task.summary.wait });
    }
    const due = dueWaits(rows, t).map(({ part: r, wait }) => ({ task: r.task, part: r.part, kind: wait.kind ?? null, deadline: wait.deadline ?? null, text: wait.text ?? '' }));
    return { at: new Date(t).toISOString(), due };
  } catch {
    return { at: new Date(t).toISOString(), due: [] };
  }
}
