// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The pure route table of the dashboard. Plain JS with no imports and no DOM, so the app (lib/route.ts imports it by
// relative path) and the Node test (tests/ui/ui-routes.mjs) use this one copy.
//   ROUTES                       the five pages: overview, tasks, inbox (Needs you), health (Guard and Resources) and
//                                modes
//   ALIASES                      the short names and where they land: task -> tasks (its id kept), guard -> health/guard
//                                (the Guard section first on Health; Needs you rows link #/guard), '' -> overview
//   resolveHash(hash)            -> { name, id?, query, redirect }: redirect is the canonical hash for an alias (its id
//                                and its query string kept), else null. A canonical name never redirects, so a redirect
//                                target never redirects again; an unknown name is overview, no redirect
//   hrefOf(name, id?, query?)    the canonical hash; an alias maps to its route (hrefOf('task', id) is #/tasks/<id>)
//   DESKTOP_NAV, TABS, MORE      the nav entries { key, label, hash } in their exact order; the More tab has no hash
//                                (it opens the More sheet)
//   navKeyOf(name, items?)       the key of the entry a route lights up in TABS (the default), DESKTOP_NAV or MORE:
//                                health and modes light More in TABS
//   MORE_SETTINGS                the More sheet's Settings line { key, label, hint, hash }: there is no Settings page and
//                                the settings live on Modes, so the line opens #/modes. It is not a page row: no route, in
//                                no nav, it lights nothing; the sheet shows it under its divider, above the theme toggle
//   POPUP_ROUTES, popupRouteOf   a pop-up kind and the route whose id deep-links it; no pop-up deep-links today

/** @typedef {'overview' | 'tasks' | 'inbox' | 'health' | 'modes'} RouteName */
/** @typedef {{ name: RouteName, id?: string, query: Record<string, string>, redirect: string | null }} Resolved */
/** @typedef {{ key: string, label: string, hash: string }} NavItem */
/** @typedef {{ key: string, label: string, hash: string | null }} TabItem */

/** @type {readonly RouteName[]} */
export const ROUTES = Object.freeze(['overview', 'tasks', 'inbox', 'health', 'modes']);

// alias -> { name, id }: id 'keep' carries the alias's id over, 'drop' leaves it, any other string is the new id
/** @type {Readonly<Record<string, { name: RouteName, id: string }>>} */
export const ALIASES = Object.freeze({
  '': { name: 'overview', id: 'drop' },
  task: { name: 'tasks', id: 'keep' },
  guard: { name: 'health', id: 'guard' },    // the Guard section first on Health (pages/Health.tsx reads id 'guard')
});

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isRoute = (n) => typeof n === 'string' && ROUTES.includes(/** @type {RouteName} */ (n));

/** @param {string} s @returns {string} decoded, or as it is when it is not valid percent-encoding */
function decode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * The query string after the path ('x=1&y=2', no '?') as one plain object; a key without '=' reads ''. '+' stays a
 * plus (hrefOf encodes with encodeURIComponent, so this is its exact reverse).
 * @param {string} qs
 * @returns {Record<string, string>}
 */
function parseQuery(qs) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of qs.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = decode(eq < 0 ? part : part.slice(0, eq));
    if (k) out[k] = decode(eq < 0 ? '' : part.slice(eq + 1));
  }
  return out;
}

/**
 * @param {Record<string, unknown> | string | null | undefined} query
 * @returns {string} '?a=1&b=2', or '' when nothing is set (empty, null and undefined values are left out)
 */
function queryString(query) {
  if (typeof query === 'string') { const q = query.replace(/^\?/, ''); return q ? `?${q}` : ''; }
  if (!query || typeof query !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/**
 * Where a name and id land: the canonical name and id, and whether that is a move (an alias).
 * @param {string} name
 * @param {string | undefined} id
 * @returns {{ name: RouteName | null, id: string | undefined, moved: boolean }} name null for an unknown name
 */
function landing(name, id) {
  if (isRoute(name)) return { name: /** @type {RouteName} */ (name), id, moved: false };
  if (!has(ALIASES, name)) return { name: null, id: undefined, moved: false };
  const a = ALIASES[name];
  return { name: a.name, id: a.id === 'keep' ? id : a.id === 'drop' ? undefined : a.id, moved: true };
}

/**
 * The canonical hash of a route; an alias maps to its route. The id is encoded (slashes and spaces included), so
 * resolveHash gives it back as it was.
 * @param {string} name
 * @param {string | number | null} [id]
 * @param {Record<string, unknown> | string | null} [query]
 * @returns {string}
 */
export function hrefOf(name, id, query) {
  const raw = id === undefined || id === null || id === '' ? undefined : String(id);
  const l = landing(String(name ?? ''), raw);
  // an unknown name keeps its own words (the router shows Overview for it)
  const n = l.name ?? String(name ?? '');
  const i = l.name ? l.id : raw;
  return `#/${n}${i !== undefined ? `/${encodeURIComponent(i)}` : ''}${queryString(query)}`;
}

/**
 * One hash ('#/tasks/abc?x=1', with or without '#' and the first '/') -> the route to show. The path splits on '/';
 * the first part is the name, the rest is the id (decoded, so '#/tasks/a%2Fb' and '#/tasks/a/b' are both id 'a/b').
 * An alias ('' or '#/' included) gives its canonical hash in redirect, with the query string after the path kept as it
 * was; every other hash gives redirect null. An unknown name shows Overview, no redirect.
 * @param {unknown} hash
 * @returns {Resolved}
 */
export function resolveHash(hash) {
  const h = String(hash ?? '').replace(/^#/, '').replace(/^\//, '');
  const q = h.indexOf('?');
  const path = q < 0 ? h : h.slice(0, q);
  const qs = q < 0 ? '' : h.slice(q + 1);
  const query = parseQuery(qs);
  const [first = '', ...rest] = path.split('/').filter(Boolean);
  const name = decode(first);
  const id = rest.length ? decode(rest.join('/')) : undefined;
  const l = landing(name, id);
  if (!l.name) return { name: 'overview', query, redirect: null };
  /** @type {Resolved} */
  const out = { name: l.name, query, redirect: l.moved ? hrefOf(l.name, l.id) + (qs ? `?${qs}` : '') : null };
  if (l.id !== undefined) out.id = l.id;
  return out;
}

// ---------- the nav ----------
/** @type {readonly NavItem[]} desktop top bar, in exactly this order: Overview and Tasks first */
export const DESKTOP_NAV = Object.freeze([
  { key: 'overview', label: 'Overview', hash: '#/overview' },
  { key: 'tasks', label: 'Tasks', hash: '#/tasks' },
  { key: 'inbox', label: 'Needs you', hash: '#/inbox' },
  { key: 'health', label: 'Health', hash: '#/health' },
  { key: 'modes', label: 'Modes', hash: '#/modes' },
].map((x) => Object.freeze(x)));

/** @type {readonly TabItem[]} the phone tab bar, four equal columns; More opens the More sheet (no hash) */
export const TABS = Object.freeze([
  { key: 'overview', label: 'Overview', hash: '#/overview' },
  { key: 'tasks', label: 'Tasks', hash: '#/tasks' },
  { key: 'inbox', label: 'Needs you', hash: '#/inbox' },
  { key: 'more', label: 'More', hash: null },
].map((x) => Object.freeze(x)));

/** @type {readonly NavItem[]} the More sheet's page rows, in this order (the Settings line and the theme toggle follow) */
export const MORE = Object.freeze([
  { key: 'health', label: 'Health', hash: '#/health' },
  { key: 'modes', label: 'Modes', hash: '#/modes' },
].map((x) => Object.freeze(x)));

/** @type {Readonly<NavItem & { hint: string }>} the More sheet's Settings line: no Settings page, so it opens Modes */
export const MORE_SETTINGS = Object.freeze({ key: 'settings', label: 'Settings', hint: 'On Modes: schedules, projects, flags, nightly cap', hash: '#/modes' });

// the nav entry each route belongs to
/** @type {Readonly<Record<string, string | null>>} */
const NAV_KEY = Object.freeze({ overview: 'overview', tasks: 'tasks', inbox: 'inbox', health: 'health', modes: 'modes' });

/**
 * The key of the entry a route lights up in `items` (TABS by default, or DESKTOP_NAV, or MORE), or null. An alias
 * lights what its route lights. A route under More lights the More tab when `items` has one.
 * @param {string} name
 * @param {ReadonlyArray<{ key: string }>} [items]
 * @returns {string | null}
 */
export function navKeyOf(name, items = TABS) {
  const n = String(name ?? '');
  const l = landing(n, undefined);
  const key = l.name && has(NAV_KEY, l.name) ? NAV_KEY[l.name] : null;
  if (!key) return null;
  if (items.some((x) => x.key === key)) return key;
  if (items.some((x) => x.key === 'more') && MORE.some((x) => x.key === key)) return 'more';
  return null;
}

// ---------- pop-ups ----------
// A pop-up kind and the route whose id deep-links it; closing a deep-linked one goes back to the route without its id.
// lib/route.ts holds the pop-up store. No pop-up deep-links today.
/** @type {Readonly<Record<string, RouteName>>} */
export const POPUP_ROUTES = Object.freeze({});

/** @param {unknown} kind @returns {RouteName | null} the route whose id deep-links a pop-up of this kind, or null */
export const popupRouteOf = (kind) => (typeof kind === 'string' && has(POPUP_ROUTES, kind) ? POPUP_ROUTES[kind] : null);
