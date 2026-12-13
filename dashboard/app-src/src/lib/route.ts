// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useSyncExternalStore } from 'react';
import { hrefOf, POPUP_ROUTES, popupRouteOf, resolveHash } from '../../../lib/routes.js';

// The hash router and the pop-up store. The
// route table is pure, in dashboard/lib/routes.js (tests/ui/ui-routes.mjs).
// Routes: #/overview, #/tasks, #/tasks/<task id>, #/inbox (Needs you), #/inbox/<id>, #/health (Guard and Resources;
// #/health/guard puts the Guard first) and #/modes. Old ones redirect: '' and #/ to #/overview; #/task to #/tasks and
// #/task/<id> to #/tasks/<id>; #/guard to #/health/guard (the Guard section). A query string after the path survives the redirect. An unknown name shows Overview, no redirect.
//   useRoute       -> { name, params: { id? }, query }: one store on hashchange and popstate. An old route redirects
//                    with history.replaceState(history.state, '', canonical): the old hash leaves history, so Back never
//                    bounces into it, and the hqSheet and hqBottom stamps (Sheet.tsx, kit/BottomSheet.tsx) survive.
//                    Another name or id scrolls to the top and closes every pop-up; a change of only the query keeps
//                    the scroll position.
//   href(name, id?)  the canonical hash, alias-aware: href('task', id) gives #/tasks/<id>, so old page links land on
//                    the new routes with no page edits
//   PageProps        what App.tsx hands each page: id (the path after the name)
// Pop-ups, a tiny useSyncExternalStore store:
//   openPopup(kind, value), closePopup(kind?) (no kind closes every pop-up), usePopup(kind): string | null
// - Each open pop-up has exactly one history entry, so one Back press closes it. Opening never changes the hash and
//   never pushes an entry of its own: Sheet.tsx and kit/BottomSheet.tsx already push the back-gesture entry, so the
//   pop-up renders open={usePopup(kind) !== null} and its onOpenChange(false) calls closePopup(kind).
// - A deep link opens its pop-up by itself when routes.js POPUP_ROUTES maps its kind to a route (none does today): on
//   #/<route>/<id> usePopup(kind) is that id. Closing it shows it closed at once and replaces the hash with #/<route>
//   (replaceState, keeping the scroll): at once when Back closed it, else once the pop-up's own entry has popped
//   (Sheet.tsx and kit/BottomSheet.tsx pop it with history.back), so the entry under it changes and Back from there
//   leaves the route instead of reopening the pop-up.

export interface PageProps { id?: string }
export interface Route { name: ReturnType<typeof resolveHash>['name']; params: { id?: string }; query: Record<string, string> }

export const href = (name: string, id?: string) => hrefOf(name, id);

// ---------- the store: the route and the open pop-ups ----------
function read(): Route {
  const r = resolveHash(location.hash);
  if (r.redirect !== null) {
    try { history.replaceState(history.state, '', r.redirect); } catch { /* sandboxed frame: show the route anyway */ }
  }
  const params: Route['params'] = {};
  if (r.id !== undefined) params.id = r.id;
  return { name: r.name, params, query: r.query };
}
const same = (a: Route, b: Route) => a.name === b.name && a.params.id === b.params.id && JSON.stringify(a.query) === JSON.stringify(b.query);

let route = read();                                 // at load: an old route redirects before the first paint
let routeHash = location.hash;                      // the hash the route was read from, after its redirect
let popups: ReadonlyMap<string, string> = new Map(); // kind -> value, opened with openPopup
let leaving: string | null = null;                  // a deep-link hash whose pop-up was closed, until the hash moves on
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };
const notify = () => { for (const fn of [...subs]) fn(); };

function sync(keepScroll = false) {
  const next = read();
  routeHash = location.hash;
  const left = leaving !== null && leaving !== routeHash;
  if (left) leaving = null;
  if (same(route, next)) { if (left) notify(); return; }
  const moved = route.name !== next.name || route.params.id !== next.params.id;
  route = next;
  if (moved) popups = new Map();
  notify();
  if (moved && !keepScroll) window.scrollTo({ top: 0 });
}
const onNav = () => sync();
window.addEventListener('hashchange', onNav);
window.addEventListener('popstate', onNav);   // a Back press between two entries of the same hash brings no hashchange

const routeSnapshot = () => route;
export const useRoute = (): Route => useSyncExternalStore(subscribe, routeSnapshot, routeSnapshot);

// ---------- pop-ups ----------
const deepLinked = (kind: string) => popupRouteOf(kind) === route.name && route.params.id !== undefined;

function popupOf(kind: string): string | null {
  const v = popups.get(kind);
  if (v) return v;
  return deepLinked(kind) && leaving !== routeHash ? route.params.id ?? null : null;
}
export function usePopup(kind: string): string | null {
  const get = () => popupOf(kind);
  return useSyncExternalStore(subscribe, get, get);
}

export function openPopup(kind: string, value: string) {
  if (!kind || !value || popups.get(kind) === value) return;
  popups = new Map(popups).set(kind, value);
  notify();
}

export function closePopup(kind?: string) {
  const next = new Map(popups);
  if (kind) next.delete(kind); else next.clear();
  popups = next;
  // the deep link of a closed kind goes back to its route (#/<route>/<id> -> #/<route>); no kind: any deep link
  const base = kind ? (deepLinked(kind) ? popupRouteOf(kind) : null) : (Object.values(POPUP_ROUTES).find((n) => n === route.name && route.params.id !== undefined) ?? null);
  if (base) leaving = routeHash;
  notify();
  if (base) leaveDeepLink(routeHash, hrefOf(base));
}

// While the pop-up's own entry (a hqSheet or hqBottom stamp) is the current one, its close is about to pop it: the
// hash changes on the entry under it, after that popstate. A hash that moved on meanwhile is left alone.
function leaveDeepLink(from: string, to: string) {
  const stamped = () => {
    const s = history.state as { hqSheet?: unknown; hqBottom?: unknown } | null;
    return !!s && (!!s.hqSheet || !!s.hqBottom);
  };
  const run = () => {
    if (location.hash !== from) return;
    if (stamped()) { window.addEventListener('popstate', run, { once: true }); return; }
    try { history.replaceState(history.state, '', to); } catch { /* sandboxed frame */ }
    sync(true);
  };
  run();
}
