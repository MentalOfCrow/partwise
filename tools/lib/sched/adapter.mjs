// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The smart scheduler's adapter, lite: this build has no smart scheduler, so it plans nothing and picks
// nothing. It exports exactly the names dispatch.mjs uses (import * as sched), with lite answers:
//   planTick(jobs, ctx)       -> undefined: no plan is made. dispatch.mjs calls it once a tick and reads nothing back.
//   choose(task, part, busy)  -> null: no smart pick. dispatch.mjs reads null as "go on to its own pick" (routing.mjs,
//                                which answers a free run slot).
// Reads and writes nothing.
export function planTick(jobs, ctx) { void jobs; void ctx; return undefined; }
export function choose(task, part, busy) { void task; void part; void busy; return null; }
