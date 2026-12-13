// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The React side of Needs you, and the only place a page reads the Needs you view model (dashboard/lib/vm/inbox.js;
// the page calls its actions directly).
//   useNeedsYou   the view: the user's cards, oldestWaitingAt and stale. Query key
//                   needs-you: lib/live.ts refetches it about 300 ms after a resolving event (handled, auto-approve,
//                   needs-you-*, stall-open, flag, guard-deny) and it polls every 5 s as the fallback.
//                   Every change of the view model (an answer, a row the user answered, a resolved flag) goes into the
//                   query cache together with its count: syncCount for needsYou (it writes only when the
//                   answer's rev is newer than the counts store's) in the same notify batch as the list, so the badge
//                   and the list change in the same frame. stale is worked out at the time of the render: "as of
//                   HH:MM" after 15 s without a fresh answer, "Reconnecting: last list from HH:MM" after 2 minutes.
//   cardAct(it, act, { text })   a card button the view model does not carry (it answers questions and acks approve,
//                   deny and answer on decision rows): Dismiss (ack seen), Ask a seat to fix (POST /api/tasks) and
//                   Cancel task on a part waiting on paused parts (POST /api/tasks/<id>/cancel, sent only from its
//                   confirm, ItemCard).
//                   -> { ok, status, message }
//   refreshNeedsYou(qc)   the list, the counts and the overview read again (after a card button)
import { notifyManager, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import * as inboxVm from '@lib/vm/inbox.js';
import { send, statusOf } from './api';
import { syncCount } from './counts';
import { legacyApi, type Any } from './legacy';
import { pollInterval } from './live';
import type { CardAct, InboxItem, NeedsYouView, StaleState } from '../pages/inbox/model';

export const NEEDS_YOU_KEY = ['needs-you'];
const POLL = pollInterval('needs-you');
// the view model is plain JS: its inferred types are narrower than the view it builds
const vm = inboxVm as Any;

// the cards' count into counts.needsYou, only when this answer's rev is newer than the counts store's (syncCount
// checks it; a second call with the same rev writes nothing)
function syncCounts(qc: QueryClient, view: NeedsYouView) {
  if (view.rev == null) return;
  syncCount(qc, 'needsYou', { rev: view.rev, count: view.count });
}
// One view into the cache: the counts first, then the list, in one notify batch
function publish(qc: QueryClient, view: NeedsYouView) {
  notifyManager.batch(() => {
    syncCounts(qc, view);
    qc.setQueryData(NEEDS_YOU_KEY, view);
  });
}

// One subscription to the view model per query client, while any page uses it
let bridge: { qc: QueryClient; off: () => void; users: number } | null = null;
function useBridge(qc: QueryClient) {
  useEffect(() => {
    if (!bridge || bridge.qc !== qc) {
      bridge?.off();
      bridge = { qc, off: vm.subscribe((v: NeedsYouView) => publish(qc, v)), users: 0 };
    }
    bridge.users++;
    return () => {
      if (!bridge || bridge.qc !== qc) return;
      if (--bridge.users <= 0) { bridge.off(); bridge = null; }
    };
  }, [qc]);
}

// the clock the stale state reads, every 5 s
function useNow(ms = 5000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(t); }, [ms]);
  return now;
}

// ---------- the card buttons the view model does not carry ----------
const ACK = '/api/v2/needs-you/ack';
export interface CardResult { ok: boolean; status: number | null; message: string }
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e || 'request failed'));
export async function cardAct(it: InboxItem, act: CardAct, { text = '' }: { text?: string } = {}): Promise<CardResult> {
  try {
    if (act === 'dismiss') { await send('POST', ACK, { id: it.id, decision: 'seen' }); return { ok: true, status: 200, message: 'Dismissed.' }; }
    if (act === 'fix') {
      const brief = `Fix this stuck work and report what you did.\n\n${it.title}\n\n${it.text || ''}`.trim();
      await send('POST', '/api/tasks', { text: brief, mode: 'fleet' });
      return { ok: true, status: 201, message: 'A run slot will look at it.' };
    }
    if (act === 'cancel-task') {   // after the card's confirm; the open parts stop, finished work stays
      if (!it.task) return { ok: false, status: null, message: 'This card names no task.' };
      await send('POST', `/api/tasks/${encodeURIComponent(it.task)}/cancel`, {});
      return { ok: true, status: 200, message: 'Task cancelled: its open parts stop.' };
    }
    return { ok: false, status: null, message: 'This button does nothing here.' };
  } catch (e) {
    return { ok: false, status: statusOf(e), message: errText(e) };
  }
}
export function refreshNeedsYou(qc: QueryClient) {
  for (const k of [NEEDS_YOU_KEY, ['counts'], ['overview']]) qc.invalidateQueries({ queryKey: k });
}

export function useNeedsYou(): NeedsYouView {
  const qc = useQueryClient();
  useBridge(qc);
  const q = useQuery({
    queryKey: NEEDS_YOU_KEY,
    // the bridge publishes every answer; the sync here only covers an answer that came before it subscribed
    queryFn: async () => { await vm.load(legacyApi, {}); const v = vm.get() as NeedsYouView; syncCounts(qc, v); return v; },
    refetchInterval: POLL,
  });
  const now = useNow();
  const v = (q.data ?? vm.get()) as NeedsYouView;
  const stale: StaleState = inboxVm.staleOf(v, now);
  return { ...v, stale };
}
