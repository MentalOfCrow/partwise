// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A lazy page chunk's load loop, pure: app-src/src/lib/lazy-page.ts wires it to the live check, and tests/ui/ux-fixes.mjs
// drives it with made-up loaders. A load that fails (a rejection, or no module at all) asks first whether the server is
// in reach:
// - out of reach: it waits until the live check reads in reach again (whenInReach) and loads again. The app, its top bar
//   and the Offline banner stay up and the page shows its skeleton meanwhile; it never reloads while the server is
//   down, which would swap the dashboard for the browser's own error page.
// - in reach: the chunk is gone (a ship removed it), so the page reloads once (decide(now, lastReloadAt) is 'reload');
//   a second failure within 30 s of the last reload calls newBuild (the 'New version, tap to reload' banner) and
//   rejects, so the page's ErrorBoundary shows its card. A last reload time that cannot be read (NaN) never reloads.
/**
 * @template T
 * @param {() => Promise<T>} load
 * @param {{ inReach: () => Promise<boolean>, whenInReach: () => Promise<void>, lastReloadAt: () => number,
 *   decide: (now: number, last: number) => string, reload: () => void, newBuild: () => void, now?: () => number }} deps
 * @returns {() => Promise<T>}
 */
export function chunkLoader(load, deps) {
  return async () => {
    for (;;) {
      let mod;
      let error = null;
      try { mod = await load(); } catch (e) { error = e; }
      if (mod) return mod;
      if (!(await deps.inReach())) { await deps.whenInReach(); continue; }
      const last = deps.lastReloadAt();
      if (Number.isFinite(last) && deps.decide((deps.now || Date.now)(), last) === 'reload') {
        deps.reload();
        return new Promise(() => {});   // the page is reloading
      }
      deps.newBuild();
      throw error instanceof Error ? error : new Error('This page did not load: its file is gone.');
    }
  };
}
