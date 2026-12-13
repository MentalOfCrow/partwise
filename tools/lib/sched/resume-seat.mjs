// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Resume after a stop, lite: one sign-in and K equal run slots, so a stopped part's session resumes on
// whichever slot is free; no slot is kept for it and there is no slot to give back. It exports exactly the names
// dispatch.mjs uses (import * as resumeSeat), with lite answers; what dispatch reads from each:
//   markStop(part, { seat, why, restart, now }) -> null: nothing is recorded (dispatch reads nothing back)
//   heldSeats(jobs, opts)        -> an empty Map: no slot is held for a stopped part (dispatch passes it on as keep)
//   holdersFirst(jobs, keep)     -> jobs, in their own order: no holder goes first
//   release(keep, job)           -> undefined: nothing held, nothing to release
//   busyFor(busy, keep, job)     -> busy itself (the fresh Set dispatch passed): no held slot is added
//   ownSeat(part, opts)          -> null: no own slot to take back, so dispatch goes on to its other picks
// Reads and writes nothing.
export function markStop(part, opts) { void part; void opts; return null; }
export function heldSeats(jobs, opts) { void jobs; void opts; return new Map(); }
export function holdersFirst(jobs, keep) { void keep; return jobs; }
export function release(keep, job) { void keep; void job; return undefined; }
export function busyFor(busy, keep, job) { void keep; void job; return busy; }
export function ownSeat(part, opts) { void part; void opts; return null; }
