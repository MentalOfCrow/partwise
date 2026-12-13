// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Empty-state stand-ins for what the server start, its dashboard build and the overview route call from modules that
// are not in this build. Each one answers what an empty setup really has, so the server starts on an empty state folder
// and the overview route answers; none of them reads, writes, spawns or schedules anything.
//   localDay(t)          the day of t (epoch ms, a Date or a date string; default now) in the machine's own time zone,
//                        as YYYY-MM-DD, or '' for a time that cannot be read. The build's day buckets use it.
//   seatParts(tasks)     no part is tied to a seat in this build: {} (each seat's list reads empty)
//   allParts(tasks)      no parts to list: []
//   mapBusyState(state)  no run to map a busy state to: the state is returned as it came, unchanged
//   liveTail(file, n)    no live channel lines are read: []
//   claudeAliveIn(procs) no session is tracked in this build, so nothing counts as alive: a check that answers false
//                        for every pid
// tools/hq.mjs imports these six from here, localDay under the name machineDay.
//
// For the overview route and the lanes of Needs you (api/overview.mjs, needs-you-lane.mjs), in place of the router,
// which is not in this build either:
//   routeOf(item, src)   no router, so no row can be confirmed as one only the user decides: every row goes to main's
//                        lane, the router's own answer for a row off the user's list ({ to: 'main', reason, card: null })
//   foldKeyOf(item, src) no cause to fold rows by: null (each row keeps its own line)
//   NOT_PLAIN            the marker of a row whose card is not plain; no row gets it here, since no row is routed to the user
//
// For the shared reading and the memory gates (sysread.mjs, resources.mjs), in place of the commit headroom reader:
//   CIM_COMMAND            no commit and disk query: '' (the shared reading lists CIM_COMMAND as unreadable, and
//                          resources.mjs starts no PowerShell of its own for it)
//   parseCim(text)         nothing to parse: null (no headroom input and no C: free space, so the disk floor admits)
//   computeHeadroom()      not reached without an input: { headroomGB: null }
//   headroomFromCim()      the headroom is unknown: null
//   headroomLow()          the headroom is unknown: null, so the gates use their commit percent rule instead
//   minHeadroomGB(), BRAKE_MIN_HEADROOM_GB   no headroom floor: null

const two = (n) => String(n).padStart(2, '0');

export function localDay(t = Date.now()) {
  const d = t instanceof Date ? t : new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function seatParts() {
  return {};
}

export function allParts() {
  return [];
}

export function mapBusyState(state) {
  return state;
}

export function liveTail() {
  return [];
}

export function claudeAliveIn() {
  return () => false;
}

export function routeOf() {
  return { to: 'main', reason: 'no-router', card: null };
}

export function foldKeyOf() {
  return null;
}

export const NOT_PLAIN = '[not plain]';

export const CIM_COMMAND = '';

export function parseCim() {
  return null;
}

export function computeHeadroom() {
  return { headroomGB: null };
}

export function headroomFromCim() {
  return null;
}

export function headroomLow() {
  return null;
}

export function minHeadroomGB() {
  return null;
}

export const BRAKE_MIN_HEADROOM_GB = null;
