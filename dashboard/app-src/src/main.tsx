// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import App from './App';
import { statusOf } from './lib/api';
import { isPollPolicy, pollInterval, POLL_KEYS, startLive } from './lib/live';
import { realSha } from '../../lib/live-rules.js';
import { startStreamerDom, streamerOn } from './lib/streamer-dom';
import './index.css';

declare global {
  // the commit HQ built this page from, injected beside HQ_TOKEN (docs/api/counts.md); 'unknown' off git
  interface Window { HQ_SHA?: string }
}

// Every query keeps its last answer in localStorage, so a reload paints at once from the cache and
// refreshes in the background; the skeletons show only on the very first visit. The cache is keyed by the
// build, so a new build never paints an old shape; an empty, placeholder or 'unknown' sha (the dev
// server) uses one fixed key. Streamer mode (lib/streamer-dom.ts) has its own key, so the clean-up below drops the
// other mode's stored answers at boot: answers stored with it off never paint with it on.
const CACHE = 'hq-app-cache-';
const sha = window.HQ_SHA || '';
const cacheKey = CACHE + (realSha(sha) ? sha.trim().toLowerCase() : 'dev') + (streamerOn() ? '-streamer' : '');

const client = new QueryClient({
  defaultOptions: {
    // a 401 is never retried: HQ restarted or refused the page, and lib/live.ts stops every query
    queries: { staleTime: 4000, gcTime: 1000 * 60 * 60 * 24, retry: (n, e) => n < 1 && statusOf(e) !== 401, refetchOnWindowFocus: true },
    // a write is sent even while lib/live.ts holds the queries, so it fails with its error and keeps its form
    mutations: { networkMode: 'always' },
  },
});
// each poll key's default refetchInterval is the live.ts policy. A hidden tab keeps polling (at 30 s) only where a
// query polls on that policy; a hook with its own fixed number (overview, seats and eta until move them to
// pollInterval) keeps today's pause in a hidden tab.
for (const key of POLL_KEYS) client.setQueryDefaults([key], { refetchInterval: pollInterval(key) });
const defaulted = client.defaultQueryOptions.bind(client);
client.defaultQueryOptions = ((options) => {
  const o = defaulted(options);
  return o.refetchIntervalInBackground === undefined ? { ...o, refetchIntervalInBackground: isPollPolicy(o.refetchInterval) } : o;
}) as typeof client.defaultQueryOptions;

let storage: Storage | undefined;
try { storage = window.localStorage; storage.getItem('probe'); } catch { storage = undefined; }
// drop the caches of other builds and the old hq-app-cache-v1, so they never pile up in localStorage
try {
  for (let i = (storage?.length ?? 0) - 1; i >= 0; i--) {
    const k = storage?.key(i);
    if (k && k.startsWith(CACHE) && k !== cacheKey) storage?.removeItem(k);
  }
} catch { /* storage refused: nothing to drop */ }
const persister = createSyncStoragePersister({ storage, key: cacheKey, throttleTime: 1500 });

// the one live channel, opened here once (not in an effect), so StrictMode never opens two streams.
startLive(client);

// A lazy page chunk that does not load (a ship removed it, or the server is out of reach) is lib/lazy-page.ts's to
// handle: out of reach it keeps the app and the Offline banner and fetches the chunk again once the server is back; in
// reach it reloads once, then shows the 'New version, tap to reload' banner. Vite's vite:preloadError needs no listener.

// Streamer mode's page pass, started before the first render: with the flag on it hides the page until the words
// arrive, then swaps names in place before each paint; with it off it only listens for another tab's toggle.
startStreamerDom();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PersistQueryClientProvider client={client} persistOptions={{ persister, maxAge: 1000 * 60 * 60 * 24, buster: 'v1' }}>
      <App />
    </PersistQueryClientProvider>
  </StrictMode>,
);
