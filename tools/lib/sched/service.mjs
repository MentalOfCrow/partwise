// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The scheduler service, lite: no scheduler engine, no lanes and no pass of its own. It exports exactly the
// names dispatch.mjs uses (import * as service), with lite answers; what dispatch reads from each:
//   observe(jobs, ctx)          -> undefined: no pass to trigger (dispatch reads nothing back)
//   choosePlanner(task, busy)   -> null: no lane word, so the planner waits only for a free run slot (dispatch reads
//                                  null as "as before")
//   choose(task, part, busy)    -> null: no engine decision, so dispatch's own picks follow
//   engineOf()                  -> 'lite': never 'v1', so dispatch never reads current()'s held set
//   current()                   -> null: no plan in force
//   warm()                      -> a resolved Promise: nothing to warm (dispatch adds its .catch)
//   start({ active, admit })    -> undefined: no service loop is started
// Reads and writes nothing.
export function observe(jobs, ctx) { void jobs; void ctx; return undefined; }
export function choosePlanner(task, busy) { void task; void busy; return null; }
export function choose(task, part, busy) { void task; void part; void busy; return null; }
export const engineOf = () => 'lite';
export const current = () => null;
export const warm = () => Promise.resolve();
export function start(opts) { void opts; return undefined; }
