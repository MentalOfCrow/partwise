// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BannerSlot, type BannerProps } from './kit/Banner';
import { api } from '../lib/api';
import { useCounts } from '../lib/counts';
import { reloadPage, retryNow, useLive } from '../lib/live';
import { bannersFor, idleNoteFor, offlineText, pausedText } from '../../../lib/live-rules.js';

// The banner slot: one banner at a time under the top bar, the highest
// that applies (priority 1 first; bannersFor in dashboard/lib/live-rules.js, BannerSlot shows the lowest number).
//   1 Partwise restarted, reload (a local 401); from another host, Partwise refused this page, reload
//   2 New version, tap to reload   3 Paused by <who> at <local time>, with Resume   4 Offline, retrying in N s
//   7: N run slots free, nothing started for 15 min. Why: <the short cause>, with Open Overview,
//     while counts.idleAlarm holds the open idle-work alarm; it goes by itself once work starts, the run slots fill or the
//     work goes (never while HQ is paused)
// The slot shows one banner, so 7 hides behind any other. While the alarm
// is open and another banner holds the slot, that banner carries a second line, "Run slots sit idle beside work", with Open
// Overview (idleNoteFor in live-rules.js decides, from the same state as bannersFor; never while HQ is paused, the page
// is offline or HQ refuses the page). With no open alarm, or the alarm off, every banner is exactly as before.
// The document title is App.tsx's DocTitle (dashboard/lib/vm/page-title.js), per route. The app shell mounts the slot
// under the top bar, outside every page's ErrorBoundary.

// the overview's pause state (docs/api/overview.md mode.paused: on, since, by), read defensively
type Paused = { on?: unknown; by?: unknown; since?: unknown };

// a clock that ticks each second while on (the offline countdown)
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return now;
}

export function AppBanner() {
  const live = useLive();
  const counts = useCounts();
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ['overview'], queryFn: api.overview });
  const resume = useMutation({ mutationFn: api.resumeAll, onSettled: () => qc.invalidateQueries({ queryKey: ['overview'] }) });
  const now = useNow(live.offline);

  const paused = (ov.data?.mode?.paused ?? null) as Paused | null;
  const slot = { auth: live.auth, newBuild: live.newBuild, paused: paused?.on === true, offline: live.offline, idleAlarm: counts.idleAlarm !== null };
  const banners = bannersFor(slot);
  const idle = idleNoteFor(slot);
  const note: BannerProps['note'] = idle ? { text: idle.text, title: counts.idleAlarm?.text, action: { label: idle.action, onClick: () => { window.location.hash = idle.hash; } } } : undefined;
  const view: Record<(typeof banners)[number]['kind'], BannerProps> = {
    restarted: { tone: 'you', children: 'Partwise restarted, reload', action: { label: 'Reload', onClick: reloadPage } },
    unpaired: { tone: 'you', children: 'Partwise refused this page, reload', action: { label: 'Reload', onClick: reloadPage } },
    'new-build': { tone: 'you', children: 'New version, tap to reload', action: { label: 'Reload', onClick: reloadPage } },
    paused: { tone: 'bad', children: pausedText(paused?.by, paused?.since), action: { label: 'Resume', onClick: () => { if (!resume.isPending) resume.mutate(); } } },
    offline: { tone: 'neutral', children: offlineText(live.retryAt === null ? null : (live.retryAt - now) / 1000), action: { label: 'Retry now', onClick: retryNow } },
    'idle-work': { tone: 'bad', children: counts.idleAlarm?.text ?? '', action: { label: 'Open Overview', onClick: () => { window.location.hash = '#/overview'; } } },
  };
  return <BannerSlot banners={banners.map((b) => ({ ...view[b.kind], ...(note && b.kind === idle?.on ? { note } : {}), key: b.kind, priority: b.priority }))} />;
}
