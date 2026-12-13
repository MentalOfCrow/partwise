// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { chunkLoader } from '@lib/vm/chunk-retry.js';
import { inReach, markNewBuild, RELOAD_AT_KEY, reloadPage, whenInReach } from './live';
import { reloadOrBanner } from '../../../lib/live-rules.js';

// A lazy page's chunk loader (App.tsx PAGES: lazy(lazyPage(() => import('./pages/X')))), the loop in
// dashboard/lib/vm/chunk-retry.js on the live check: a chunk that fails while the server is out of reach (lib/live.ts
// inReach, which turns the Offline banner on when it cannot reach it) waits until it is back (whenInReach) and loads
// again, with the app and the Offline banner still up; a chunk that fails while the server answers is gone, so the
// page reloads once (reloadPage saves drafts first), then shows the 'New version, tap to reload' banner.
const lastReloadAt = (): number => {
  try { return Number(window.sessionStorage.getItem(RELOAD_AT_KEY) || 0); } catch { return NaN; }   // no storage: no loop guard, no reload
};

export function lazyPage<T>(load: () => Promise<T>): () => Promise<T> {
  return chunkLoader(load, { inReach, whenInReach, lastReloadAt, decide: reloadOrBanner, reload: reloadPage, newBuild: markNewBuild });
}
