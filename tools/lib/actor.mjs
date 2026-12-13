// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Who did it: the actor a hold release records, so the events and the log name who
// acted instead of saying the user did everything.
//   ACTORS                      the names a caller may give itself: owner (the user) and main
//   isActor(by)                 one of ACTORS
//   actorOf({ body, headers })  body.by when isActor; else an X-HQ-Actor header when isActor (a caller that names
//                               itself: owner or main); else modes.mjs requestActor: user for a request with an
//                               Origin header (as a dashboard page sends), else unknown, never silently the owner. A body.by that is not an actor is the route's 400 (byProblem), not this.
//   byProblem(body)             why a body's by is refused, or '' (absent is fine: actorOf works it out)
//   actorText(by)               the actor in log and event wording: The user, main, an unknown caller;
//                               any other recorded value as it is
//   OWNER                       the user's id as an actor and as a Needs you lane: 'owner'
// Leaf module: modes.mjs only.
import { requestActor } from './modes.mjs';

export const OWNER = 'owner';
export const ACTORS = Object.freeze(['owner', 'main']);
export const UNKNOWN = 'unknown';
const TEXT = { owner: 'the user', main: 'main', [UNKNOWN]: 'an unknown caller' };

export const isActor = (by) => typeof by === 'string' && ACTORS.includes(by);

export function byProblem(body) {
  const by = body && typeof body === 'object' ? body.by : undefined;
  return by === undefined || isActor(by) ? '' : `by must be ${ACTORS.join(' or ')}`;
}

// headers: Node's lower-cased request headers (or none, for a call that is not an HTTP request)
export function actorOf({ body = null, headers = null } = {}) {
  const by = body && typeof body === 'object' ? body.by : undefined;
  if (isActor(by)) return by;
  const h = headers && typeof headers === 'object' ? headers : {};
  const named = Array.isArray(h['x-hq-actor']) ? h['x-hq-actor'][0] : h['x-hq-actor'];
  if (isActor(named)) return named;
  return requestActor(h);
}

export function actorText(by) {
  if (typeof by !== 'string' || !by) return TEXT[UNKNOWN];
  return TEXT[by] || by;
}
