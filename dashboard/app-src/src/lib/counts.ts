// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The one count (docs/api/counts.md).
// The tab bar, top nav, document title, Overview tiles and page and section headers read only useCounts; no
// component computes a badge from a list's length. The rules are pure, in dashboard/lib/live-rules.js.
//   useCounts                       GET /api/v2/counts (query key counts, every 5 s by the policy); the
//                                     documented empty shape (zeros) while loading or on a 404, so nothing shows
//                                     undefined or NaN
//   syncCount(client, field, answer)  a list hook hands its answer ({ rev, count }): the count goes into the counts
//                                     cache at once, only when the list's rev is newer, so badge and list change in
//                                     the same frame
//   keepNewerRev(prev, next)          a query's structuralSharing when its answers carry rev: an older rev never
//                                     replaces a newer one (and equal answers keep their references)
import { replaceEqualDeep, useQuery, type QueryClient } from '@tanstack/react-query';
import { call, statusOf } from './api';
import { pollInterval } from './live';
// counts.idleAlarm, the open idle-work alarm (idleAlarmOf in live-rules.js: null until counts answers,
// from an HQ without the field, or while none is open). The idle-work banner reads it (AppBanner).
import { countsOf, EMPTY_COUNTS, idleAlarmOf, mergeListCount, newerOf } from '../../../lib/live-rules.js';

export type IdleAlarm = ReturnType<typeof idleAlarmOf>;
export type Counts = ReturnType<typeof countsOf> & { idleAlarm: IdleAlarm };
export type CountField = 'needsYou' | 'ops' | 'running' | 'working' | 'freeSeats' | 'queued';
const KEY = ['counts'];
const EMPTY: Counts = { ...EMPTY_COUNTS, idleAlarm: null };

export function keepNewerRev<T>(prev: T | undefined, next: T): T {
  const kept = newerOf(prev, next) as T;
  return kept === prev ? kept : replaceEqualDeep(prev, kept);
}

const withAlarm = (a: unknown): Counts => ({ ...countsOf(a), idleAlarm: idleAlarmOf(a) });

// An HQ without the route (404) answers the empty shape: its badges read 0, never an error.
async function fetchCounts(): Promise<Counts> {
  try { return withAlarm(await call<unknown>('GET', '/api/v2/counts')); } catch (e) {
    if (statusOf(e) === 404) return withAlarm(null);
    throw e;
  }
}

export function useCounts(): Counts {
  const q = useQuery({ queryKey: KEY, queryFn: fetchCounts, refetchInterval: pollInterval('counts'), structuralSharing: keepNewerRev });
  return q.data ?? EMPTY;
}

// Writes a list's count into counts when the list is newer; true when it wrote. Before counts first answers it writes
// nothing: that answer brings every number.
export function syncCount(client: QueryClient, field: CountField, answer: { rev?: unknown; count?: unknown } | null | undefined): boolean {
  const prev = client.getQueryData<Counts>(KEY);
  if (!prev) return false;
  const next = mergeListCount(prev, field, answer);
  if (next === prev) return false;
  client.setQueryData<Counts>(KEY, next);
  return true;
}
