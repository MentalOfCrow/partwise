// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Health verdict, one source for #/health, the More sheet's Health word and the Overview's verdict line.
//   useHealthVerdict  the health view model (dashboard/lib/vm/health.js through useVm, every 5 s) and the verdict's other
//                       input on the Health page's own query key, so one request serves the page, its cards and the
//                       sheet: 'guard' (10 s). It runs vm.verdictOf on them and gives { vm, verdict, word }:
//                         verdict  { problems, warnings } once the view model has a server answer, else null
//                         word     vm.verdictWord(verdict) ("1 warning", "All clear") once every input has answered
//                                  (the view model loaded or failed, each query settled); "Could not check" when the
//                                  view model failed with no answer at all; else null: no word, never a guess and never
//                                  the overview's health
//                         lines    the plain lines (vm.verdictLines) { key, kind, text, ifLeft, project, details },
//                                  problems first; the verdict counts the same lines (vm.visibleVerdict, with
//                                  vm.verdictOf's answer as its safety net)
// Mount it only where it shows: the Health page; the Overview's verdict line (pages/Overview.tsx Verdict, which leads
// with the word through vm.overviewLead, so it never says "All clear" while #/health has a problem or a warning); and
// the More sheet's rows, which kit/BottomSheet mounts only while the sheet is open, so the sheet asks HQ for these
// only then.
// The optional "Before a long run" group (docs/api/health.md, GET /api/v2/health/trip): useTripChecks reads that route
// ('health-trip'), the long-run lines the server cached and whether the group is on, every 60 s and every 3 s while a
// read runs; a page load never makes the server read the machine.
//   trip     vm.tripOf of the answer, null before the first answer; trip.enabled is true only when the answer says so
//            (the user config key longRunChecks), and pages/Health.tsx renders pages/health/parts.tsx TripGroup only then
//   recheck  POST the Recheck (vm.recheckTrip), then read the answer again
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as vm from '@lib/vm/health.js';
import { legacyApi, useVm } from './legacy';
import type { ActResult, HealthVm, TripGroupVm } from '../pages/health/parts';

export interface Verdict { problems: string[]; warnings: string[] }
export interface HealthLine { key: string; kind: 'problem' | 'warning'; text: string; ifLeft: string; project: string; details: string[] }
export interface HealthVerdict { vm: HealthVm | null; verdict: Verdict | null; word: string | null; lines: HealthLine[] }

export function useHealthVerdict(): HealthVerdict {
  const v = useVm<HealthVm>(vm, {}, 5000);
  const guard = useQuery({ queryKey: ['guard'], queryFn: () => legacyApi.guardFlags() as Promise<unknown>, refetchInterval: 10000 });
  const now = Date.now(), more = { guard: guard.data };
  const base = v?.server ? (vm.verdictOf(v, null, now, more) as Verdict) : null;
  const lines = base ? (vm.verdictLines(v, null, now, more) as HealthLine[]) : [];
  const verdict = base ? (vm.visibleVerdict(lines, [], base) as Verdict) : null;
  const answered = !!v && v.status !== 'loading' && guard.status !== 'pending';
  const word = !answered ? null : verdict ? vm.verdictWord(verdict) : v?.status === 'error' ? 'Could not check' : null;
  return { vm: v, verdict, word, lines };
}

export interface TripChecks { trip: TripGroupVm | null; error: string | null; recheck: () => Promise<ActResult> }
export function useTripChecks(): TripChecks {
  const q = useQuery({ queryKey: ['health-trip'], queryFn: () => legacyApi.request('GET', vm.TRIP_ROUTE) as Promise<unknown>,
    refetchInterval: (s) => ((vm.tripOf(s.state.data) as TripGroupVm).running ? 3000 : 60000), retry: false });
  const qc = useQueryClient();
  const trip = q.data !== undefined ? (vm.tripOf(q.data, Date.now()) as TripGroupVm) : null;
  const recheck = async (): Promise<ActResult> => {
    const r = (await vm.recheckTrip(legacyApi)) as ActResult;
    await qc.invalidateQueries({ queryKey: ['health-trip'] });
    return r;
  };
  // a server still on code from before the route answers 404 until HQ restarts on the new code
  const e = q.isError ? (q.error as { status?: number; message?: string } | null) : null;
  const error = !q.isError ? null : e?.status === 404 ? 'Partwise runs older code without this check; it shows after Partwise restarts' : e?.message || 'Partwise did not answer';
  return { trip, error, recheck };
}
