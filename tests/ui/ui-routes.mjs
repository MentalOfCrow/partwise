#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dashboard's route table (dashboard/lib/routes.js, which src/lib/route.ts imports) and the shell that reads it.
// Pure: no port, no server, no browser. It imports the table and reads the shell's own source files for the static
// checks, with Node built-ins only.
// What ships is asserted, nothing else: exactly five routes (overview, tasks, inbox, health and modes) in ROUTES
// and in every nav list (the desktop nav, the tabs plus the More tab, the More rows, the aliases and the pop-up routes);
// the More sheet's Settings line opening Modes, with its exact hint, naming only what Modes shows; aliases, ids and
// query strings landing where they should; an unknown hash showing Overview with no redirect; App.tsx mapping each of
// the five routes to its own page file; every relative or @lib import under dashboard/app-src/src and dashboard/lib
// resolving to a file; and house style in the shell files.
//   node tests/ui/ui-routes.mjs
// Exit code 0 when every check passes, else 1.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as table from '../../dashboard/lib/routes.js';

const { ROUTES, ALIASES, resolveHash, hrefOf, DESKTOP_NAV, TABS, MORE, MORE_SETTINGS, navKeyOf, POPUP_ROUTES, popupRouteOf } = table;

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const json = (v) => JSON.stringify(v);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return null; } };
/** every file under a repo folder (node_modules skipped), as repo paths with forward slashes */
function filesUnder(rel) {
  const out = [];
  const walk = (r) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(ROOT, r), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = `${r}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else out.push(p);
    }
  };
  walk(rel);
  return out.sort();
}

const KEPT = ['overview', 'tasks', 'inbox', 'health', 'modes'];
const isKept = (n) => KEPT.includes(n);
const isAlias = (n) => Object.prototype.hasOwnProperty.call(ALIASES, n);
const keys = (xs) => xs.map((x) => x.key);
const labels = (xs) => xs.map((x) => x.label);
const TASK_ID = '20260101-0900-a1b2';   // a made-up task id

console.log('# the five routes');
check('ROUTES is exactly overview, tasks, inbox, health and modes, in that order', json(ROUTES) === json(KEPT), json(ROUTES));
check('ROUTES is frozen', Object.isFrozen(ROUTES));
const EXPORTS = ['ALIASES', 'DESKTOP_NAV', 'MORE', 'MORE_SETTINGS', 'POPUP_ROUTES', 'ROUTES', 'TABS', 'hrefOf', 'navKeyOf', 'popupRouteOf', 'resolveHash'];
check('routes.js exports exactly the table and its helpers', json(Object.keys(table).sort()) === json([...EXPORTS].sort()), json(Object.keys(table)));

console.log('\n# every nav list holds only the five');
check('desktop nav: Overview, Tasks, Needs you, Health, Modes', json(labels(DESKTOP_NAV)) === json(['Overview', 'Tasks', 'Needs you', 'Health', 'Modes']), json(labels(DESKTOP_NAV)));
check('desktop nav keys are the five routes, in route order', json(keys(DESKTOP_NAV)) === json(KEPT), json(keys(DESKTOP_NAV)));
check('tabs: Overview, Tasks, Needs you, More', json(labels(TABS)) === json(['Overview', 'Tasks', 'Needs you', 'More']), json(labels(TABS)));
check('every tab key is one of the five, plus the one More tab', TABS.every((t) => isKept(t.key) || t.key === 'more') && TABS.filter((t) => t.key === 'more').length === 1, json(keys(TABS)));
check('More sheet rows: Health, Modes, both routes of the five', json(labels(MORE)) === json(['Health', 'Modes']) && MORE.every((m) => isKept(m.key)), json(MORE));
check('the tabs and the More rows together are the desktop nav', json([...keys(TABS.filter((x) => x.key !== 'more')), ...keys(MORE)]) === json(keys(DESKTOP_NAV)));
check('every nav entry is { key, label, hash } and nothing more', [...DESKTOP_NAV, ...TABS, ...MORE].every((x) => json(Object.keys(x).sort()) === json(['hash', 'key', 'label'])));
check('every nav hash is #/<its key>, canonical, and shows its own route', [...DESKTOP_NAV, ...MORE, ...TABS.filter((x) => x.hash)].every((x) => { const r = resolveHash(x.hash); return x.hash === `#/${x.key}` && r.redirect === null && r.name === x.key && r.id === undefined; }));
check('the More tab has no hash (it opens the More sheet)', TABS.find((x) => x.key === 'more')?.hash === null);
check('the aliases are the empty hash, task and guard', json(Object.keys(ALIASES).sort()) === json(['', 'guard', 'task']), json(Object.keys(ALIASES)));
check('every alias lands on one of the five and is no route itself', Object.entries(ALIASES).every(([k, a]) => !isKept(k) && isKept(a.name)), json(ALIASES));
check('every pop-up route is one of the five, and an unknown kind deep-links nothing', Object.values(POPUP_ROUTES).every(isKept) && Object.keys(POPUP_ROUTES).every((k) => isKept(popupRouteOf(k))) && popupRouteOf('toString') === null && popupRouteOf(undefined) === null && popupRouteOf(42) === null, json(POPUP_ROUTES));
check('the lists, their entries and the tables are frozen', [DESKTOP_NAV, TABS, MORE, ...DESKTOP_NAV, ...TABS, ...MORE, ALIASES, POPUP_ROUTES, MORE_SETTINGS].every((x) => Object.isFrozen(x)));

console.log("\n# the More sheet's Settings line");
const SET = MORE_SETTINGS;
const setLands = resolveHash(SET.hash);
check('it reads Settings and opens #/modes, a canonical hash that shows Modes', SET.key === 'settings' && SET.label === 'Settings' && SET.hash === '#/modes' && setLands.name === 'modes' && setLands.redirect === null && setLands.id === undefined, json([SET, setLands]));
const HINT = 'On Modes: schedules, projects, flags, nightly cap';   // the shipped words: new hint words change this line too
check(`its hint reads exactly ${json(HINT)}`, SET.hint === HINT, json(SET.hint));
const MODES_SRC = ['dashboard/app-src/src/pages/Modes.tsx', ...filesUnder('dashboard/app-src/src/pages/modes'), 'dashboard/lib/vm/modes.js'].map((f) => read(f) || '').join('\n').toLowerCase();
const HINT_HEAD = 'On Modes: ';
const items = SET.hint.startsWith(HINT_HEAD) ? SET.hint.slice(HINT_HEAD.length).split(', ') : [];
const shown = (it) => MODES_SRC.includes(it) || MODES_SRC.includes(it.replace(/s$/, ''));
check('its hint is one short line that names only settings Modes shows', SET.hint.length <= 50 && items.length > 0 && items.every((it) => /^[a-z]+( [a-z]+)*$/.test(it) && shown(it)), json({ hint: SET.hint, notOnModes: items.filter((it) => !shown(it)) }));
check('it is not a page row: no route, in no nav list, and it lights nothing', !ROUTES.includes(SET.key) && ![...DESKTOP_NAV, ...TABS, ...MORE].some((x) => x.key === SET.key || x.label === SET.label) && navKeyOf(SET.key) === null && navKeyOf(SET.key, DESKTOP_NAV) === null && navKeyOf(SET.key, MORE) === null);

console.log('\n# aliases land on their routes');
// one hash -> the canonical hash it must land on, and the route shown there; the target never redirects again
const lands = (from, to, name, id) => {
  const r = resolveHash(from);
  const again = resolveHash(r.redirect);
  return check(`${json(from)} lands on ${to}`, r.redirect === to && r.name === name && r.id === id && again.redirect === null && again.name === name && again.id === id, json({ r, again }));
};
lands('', '#/overview', 'overview', undefined);
lands('#', '#/overview', 'overview', undefined);
lands('#/', '#/overview', 'overview', undefined);
lands('#/task', '#/tasks', 'tasks', undefined);
lands(`#/task/${TASK_ID}`, `#/tasks/${TASK_ID}`, 'tasks', TASK_ID);
lands('#/guard', '#/health/guard', 'health', 'guard');
lands('#/guard/x', '#/health/guard', 'health', 'guard');
check('the same without the leading #', resolveHash('/task/abc').redirect === '#/tasks/abc' && resolveHash('task').redirect === '#/tasks' && resolveHash('guard').redirect === '#/health/guard');
check('a trailing slash is the same route', resolveHash('#/task/').redirect === '#/tasks' && resolveHash('#/task/abc/').redirect === '#/tasks/abc');

console.log('\n# ids with spaces and slashes, encoded and decoded');
lands('#/task/my%20task', '#/tasks/my%20task', 'tasks', 'my task');
lands('#/task/my task', '#/tasks/my%20task', 'tasks', 'my task');
lands('#/task/a%2Fb', '#/tasks/a%2Fb', 'tasks', 'a/b');
lands('#/task/a/b', '#/tasks/a%2Fb', 'tasks', 'a/b');
lands('#/task/a%2Fb%20c', '#/tasks/a%2Fb%20c', 'tasks', 'a/b c');
check('an id that is not valid percent-encoding is kept as it is, and lands the same way twice', (() => {
  const r = resolveHash('#/task/%E0%A4%A');
  const again = resolveHash(r.redirect);
  return r.id === '%E0%A4%A' && again.id === '%E0%A4%A' && again.redirect === null;
})(), json(resolveHash('#/task/%E0%A4%A')));

console.log('\n# a query string after the path survives a redirect');
lands('#/task?tab=parts', '#/tasks?tab=parts', 'tasks', undefined);
lands('#/task/abc?tab=parts', '#/tasks/abc?tab=parts', 'tasks', 'abc');
lands('#/task?tab=parts&x=1', '#/tasks?tab=parts&x=1', 'tasks', undefined);
lands('#/guard?x=1', '#/health/guard?x=1', 'health', 'guard');
lands('#/?x=1', '#/overview?x=1', 'overview', undefined);
check('the redirect keeps the query and reads it too', json(resolveHash('#/task/abc?q=a%201').query) === json({ q: 'a 1' }) && resolveHash('#/task/abc?q=a%201').redirect === '#/tasks/abc?q=a%201');

console.log('\n# canonical hashes never redirect');
const CANON = [
  ['#/overview', 'overview', undefined], ['#/tasks', 'tasks', undefined], [`#/tasks/${TASK_ID}`, 'tasks', TASK_ID], ['#/tasks?tab=parts', 'tasks', undefined],
  ['#/inbox', 'inbox', undefined], ['#/inbox/q-123', 'inbox', 'q-123'], ['#/health', 'health', undefined],
  ['#/health/guard', 'health', 'guard'], ['#/modes', 'modes', undefined],
];
for (const [h, name, id] of CANON) {
  const r = resolveHash(h);
  check(`${h} resolves to itself with redirect null`, r.redirect === null && r.name === name && r.id === id, json(r));
}
check('hrefOf of every route, with and without an id, resolves to it with redirect null', ROUTES.every((n) => {
  const a = resolveHash(hrefOf(n)), b = resolveHash(hrefOf(n, 'x y/z'));
  return a.redirect === null && a.name === n && a.id === undefined && b.redirect === null && b.name === n && b.id === 'x y/z';
}), json(ROUTES.map((n) => [hrefOf(n), hrefOf(n, 'x y/z')])));
const OLD = ['', '#/', '#/task', '#/task/a', '#/task/a b', '#/task/a/b', '#/task?x=1', '#/guard', '#/guard/x', '#/guard?x=1'];
check('no redirect target redirects again (no loops)', OLD.every((h) => { const r = resolveHash(h); return r.redirect && resolveHash(r.redirect).redirect === null; }), json(OLD.map((h) => [h, resolveHash(h).redirect, resolveHash(resolveHash(h).redirect).redirect])));
check('#/inbox/<id> is untouched, with spaces too', ['q-1', TASK_ID, 'a-b', 'x'].every((id) => { const r = resolveHash(`#/inbox/${id}`); return r.redirect === null && r.name === 'inbox' && r.id === id; }) && resolveHash('#/inbox/a%20b').id === 'a b');

console.log('\n# query strings');
check('#/tasks?tab=parts gives tab parts', resolveHash('#/tasks?tab=parts').query.tab === 'parts' && resolveHash('#/tasks?tab=parts').name === 'tasks' && resolveHash('#/tasks?tab=parts').id === undefined);
check('#/tasks/<id>?tab=parts gives the task and the tab', resolveHash('#/tasks/abc?tab=parts').id === 'abc' && resolveHash('#/tasks/abc?tab=parts').query.tab === 'parts');
check('an encoded value is decoded; + stays a plus', resolveHash('#/tasks?q=c%2Fproject-b%20web').query.q === 'c/project-b web' && resolveHash('#/tasks?q=a+b').query.q === 'a+b');
check('no query gives an empty query', json(resolveHash('#/tasks').query) === '{}' && json(resolveHash('').query) === '{}');
check('hrefOf writes the query, skipping empty values', hrefOf('tasks', undefined, { q: 'c 1' }) === '#/tasks?q=c%201' && hrefOf('tasks', 'abc', { q: 'c1', x: '', y: null }) === '#/tasks/abc?q=c1' && hrefOf('tasks', undefined, {}) === '#/tasks');
check('hrefOf with a query round-trips through resolveHash', (() => { const r = resolveHash(hrefOf('tasks', 'a/b', { q: 'c/1 2' })); return r.id === 'a/b' && r.query.q === 'c/1 2' && r.redirect === null; })());

console.log('\n# an unknown hash shows Overview');
for (const h of ['#/nope', '#/nope/x', '#/Tasks', '#/MODES', '#/toString', '#/constructor', '#/__proto__', '#/hasOwnProperty', '#/overview2', '#/tasks-x']) {
  const r = resolveHash(h);
  check(`${h} shows Overview with no redirect`, r.name === 'overview' && r.redirect === null && r.id === undefined, json(r));
}
check('junk input never throws and shows Overview', [null, undefined, 42, {}, '#//', '#/%', '#/?'].every((h) => resolveHash(h).name === 'overview'));
const ABC = 'abcdefghijklmnopqrstuvwxyz';
const shortNames = [];
for (const a of ABC) { shortNames.push(a); for (const b of ABC) { shortNames.push(a + b); for (const c of ABC) shortNames.push(a + b + c); } }
const outsideShort = shortNames.filter((n) => !isKept(n) && !isAlias(n));
const showsOverview = (n) => { const a = resolveHash(`#/${n}`), b = resolveHash(`#/${n}/x?y=1`); return a.name === 'overview' && a.redirect === null && a.id === undefined && b.name === 'overview' && b.redirect === null && b.id === undefined; };
check(`every name of one to three letters outside the table (${outsideShort.length}) shows Overview, with or without an id`, outsideShort.length > 18000 && outsideShort.every(showsOverview), json(outsideShort.filter((n) => !showsOverview(n)).slice(0, 20)));
let seed = 20260101;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const longNames = [];
while (longNames.length < 2000) {
  const len = 4 + Math.floor(rnd() * 9);
  let s = '';
  for (let i = 0; i < len; i++) s += `${ABC}-_`[Math.floor(rnd() * 28)];
  if (!isKept(s) && !isAlias(s)) longNames.push(s);
}
check('2000 seeded made-up names of 4 to 12 characters show Overview, with or without an id', longNames.every(showsOverview), json(longNames.filter((n) => !showsOverview(n)).slice(0, 20)));

console.log('\n# hrefOf');
check("hrefOf('task', id) gives #/tasks/<id>", hrefOf('task', TASK_ID) === `#/tasks/${TASK_ID}` && hrefOf('task', 'a/b c') === '#/tasks/a%2Fb%20c', hrefOf('task', 'a/b c'));
check("hrefOf('task') gives the list, and the empty name gives Overview", hrefOf('task') === '#/tasks' && hrefOf('task', '') === '#/tasks' && hrefOf('') === '#/overview');
check("hrefOf('guard') puts the Guard first on Health", hrefOf('guard') === '#/health/guard' && hrefOf('guard', 'x') === '#/health/guard');
check('hrefOf keeps the five route names as they are', KEPT.every((n) => hrefOf(n) === `#/${n}`) && hrefOf('inbox', 'q-1') === '#/inbox/q-1' && hrefOf('health', 'guard') === '#/health/guard');
check('hrefOf of an unknown name keeps its words (the router shows Overview for it)', hrefOf('nope', 'x') === '#/nope/x' && resolveHash(hrefOf('nope', 'x')).name === 'overview');

console.log('\n# which entry a route lights up');
check('the removed queue page is no route: #/queue shows Overview with no redirect and lights nothing of its own', resolveHash('#/queue').name === 'overview' && resolveHash('#/queue').redirect === null && navKeyOf('queue') === null && navKeyOf('queue', DESKTOP_NAV) === null);
check('overview, tasks and inbox light their own tab and their own desktop link', ['overview', 'tasks', 'inbox'].every((n) => navKeyOf(n) === n && navKeyOf(n, TABS) === n && navKeyOf(n, DESKTOP_NAV) === n));
check('health and modes light More in the tab bar, and their own row in the More sheet and the desktop nav', ['health', 'modes'].every((n) => navKeyOf(n) === 'more' && navKeyOf(n, TABS) === 'more' && navKeyOf(n, MORE) === n && navKeyOf(n, DESKTOP_NAV) === n));
check('every route lights exactly one tab and one desktop link', KEPT.every((n) => {
  const t = navKeyOf(n), d = navKeyOf(n, DESKTOP_NAV);
  return TABS.filter((x) => x.key === t).length === 1 && DESKTOP_NAV.filter((x) => x.key === d).length === 1;
}), json(KEPT.map((n) => [n, navKeyOf(n), navKeyOf(n, DESKTOP_NAV)])));
check('an alias lights what its route lights', navKeyOf('task') === 'tasks' && navKeyOf('guard') === 'more' && navKeyOf('guard', MORE) === 'health' && navKeyOf('guard', DESKTOP_NAV) === 'health' && navKeyOf('', DESKTOP_NAV) === 'overview');
check('in the More sheet only its own rows light', navKeyOf('tasks', MORE) === null && navKeyOf('overview', MORE) === null && navKeyOf('inbox', MORE) === null);
check('an unknown name lights nothing', navKeyOf('nope') === null && navKeyOf('toString', DESKTOP_NAV) === null && navKeyOf('constructor', MORE) === null);
check('every canonical hash lights at most one tab', CANON.every(([h]) => { const k = navKeyOf(resolveHash(h).name); return k === null || TABS.filter((x) => x.key === k).length === 1; }));

console.log('\n# the module is pure');
const SRC = read('dashboard/lib/routes.js') || '';
check('routes.js imports nothing and touches no DOM', SRC.length > 0 && !/^\s*import\s/m.test(SRC) && !/\b(window|document|location|history|localStorage|sessionStorage|navigator)\s*[.[]/.test(SRC));

console.log('\n# the shell wiring (static)');
const APP = read('dashboard/app-src/src/App.tsx') || '';
const TOP = read('dashboard/app-src/src/components/TopBar.tsx') || '';
const TAB = read('dashboard/app-src/src/components/TabBar.tsx') || '';
const MORE_SRC = read('dashboard/app-src/src/components/MoreSheet.tsx') || '';
const ROUTE_TS = read('dashboard/app-src/src/lib/route.ts') || '';
const PAGES_BLOCK = (APP.match(/const PAGES[^=]*=\s*\{([\s\S]*?)\n\};/) || [])[1] || '';
const pageKeys = [...PAGES_BLOCK.matchAll(/^\s*([a-z]+):/gm)].map((m) => m[1]);
check('App.tsx maps exactly the five routes to pages, in route order', json(pageKeys) === json(KEPT), json(pageKeys));
// each lazy page loads through lib/lazy-page.ts (a chunk that fails while the server is out of reach waits for it)
const lazyPages = [...PAGES_BLOCK.matchAll(/lazy\(lazyPage\(\(\)\s*=>\s*import\('\.\/pages\/([A-Za-z]+)'\)\)\)/g)].map((m) => m[1]);
check('the four pages after Overview load lazily through lazyPage (lib/lazy-page.ts), each from a file under src/pages', /^import \{ lazyPage \} from '\.\/lib\/lazy-page';\s*$/m.test(APP) && lazyPages.length === KEPT.length - 1 && lazyPages.every((p) => fs.existsSync(path.join(ROOT, 'dashboard/app-src/src/pages', `${p}.tsx`))), json(lazyPages));
check('Overview loads with the app, and a route with no page shows it', /^import Overview from '\.\/pages\/Overview';\s*$/m.test(APP) && /overview:\s*Overview,/.test(PAGES_BLOCK) && /PAGES\[route\.name\]\s*\|\|\s*Overview/.test(APP));
// each route's own page file under src/pages: Overview imported with the app, the other four loaded lazily
const PAGE_OF = { overview: 'Overview', tasks: 'Tasks', inbox: 'Inbox', health: 'Health', modes: 'Modes' };
check('each of the five routes has its own page file, no two the same', json(Object.keys(PAGE_OF)) === json(KEPT) && new Set(Object.values(PAGE_OF)).size === KEPT.length);
for (const n of KEPT) {
  const page = PAGE_OF[n];
  const mapped = n === 'overview'
    ? /^\s*overview:\s*Overview,\s*$/m.test(PAGES_BLOCK) && /^import Overview from '\.\/pages\/Overview';\s*$/m.test(APP)
    : new RegExp(`^\\s*${n}:\\s*lazy\\(lazyPage\\(\\(\\)\\s*=>\\s*import\\('\\./pages/${page}'\\)\\)\\),`, 'm').test(PAGES_BLOCK);
  const entry = (PAGES_BLOCK.match(new RegExp(`^\\s*${n}:.*$`, 'm')) || ['no entry'])[0].trim();
  check(`App.tsx maps #/${n} to pages/${page}, a page file with a default export`, mapped && /^export default function\s/m.test(read(`dashboard/app-src/src/pages/${page}.tsx`) || ''), entry);
}
check('App.tsx has no reload guard, preload listener, link word or page boundary of its own', APP.length > 0 && !/vite:preloadError|reloadOncePerMinute|sessionStore|isLocalPage|\blinkOf\b|PageBoundary/.test(APP));
const BODY = APP.slice(Math.max(0, APP.indexOf('export default function App')));   // the render, not the comments
const at = (s) => BODY.indexOf(s);
check('App.tsx: TopBar, then AppBanner, then main, then TabBar and MoreSheet', at('<TopBar') > 0 && at('<TopBar') < at('<AppBanner') && at('<AppBanner') < at('<main') && at('<main') < at('<TabBar') && at('<main') < at('<MoreSheet'));
check('App.tsx wraps each page in the ErrorBoundary keyed by the route, inside main', /<ErrorBoundary\s+resetKey=/.test(APP) && at('<main') < at('<ErrorBoundary') && at('<AppBanner') < at('<ErrorBoundary'));
check('App.tsx sets the document title per route (DocTitle, dashboard/lib/vm/page-title.js), and AppBanner sets none',
  /useEffect\(\(\) => \{ document\.title = title; \}, \[title\]\)/.test(APP) && /pageTitle\(\{ route, id, needsYou: counts\.needsYou, taskTitle: t, streamer: STREAMER \}\)/.test(APP)
  && /<DocTitle route=\{route\.name\} id=\{route\.params\.id\} \/>/.test(BODY) && !/document\.title/.test(read('dashboard/app-src/src/components/AppBanner.tsx') ?? 'document.title'));
check('route.ts exports the pop-up helpers and PageProps, and redirects with replaceState', ['export function openPopup', 'export function closePopup', 'export function usePopup', 'export interface PageProps'].every((x) => ROUTE_TS.includes(x)) && ROUTE_TS.includes("history.replaceState(history.state, '', r.redirect)"));
check('the desktop nav, the tab bar and route.ts read the route table', /\bDESKTOP_NAV\b/.test(TOP) && /\bTABS\b/.test(TAB) && /from '\.\.\/\.\.\/\.\.\/lib\/routes\.js'/.test(ROUTE_TS));
check('the desktop nav and the tab bar take Needs you from useCounts().needsYou', /useCounts\(\)/.test(TOP) && /\.needsYou\b/.test(TOP) && /useCounts\(\)/.test(TAB) && /\.needsYou\b/.test(TAB));
const icons = ((TAB.match(/const ICONS[^=]*=\s*\{([^}]*)\}/) || [])[1] || '').split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
check('the tab bar has one icon per tab and no other', json(icons) === json(keys(TABS)), json(icons));
check('the tab bar is one equal column per tab', TABS.length === 4 && /\bgrid-cols-4\b/.test(TAB));
check('the top bar clock shows the local time with no zone word after it', /\{clock\}<\/span>/.test(TOP));
check("the More sheet's Health word is the Health page's verdict (lib/health.ts useHealthVerdict) in rows it mounts only while open, never the overview's health or a cache", /useHealthVerdict\(\)/.test(MORE_SRC) && /<BottomSheet[^>]*>\s*<MoreRows/.test(MORE_SRC) && !/\bov\??\.health\b|getQueryData/.test(MORE_SRC.replace(/^\s*\/\/.*$/gm, '')));
check('the More sheet imports its rows and the Settings line from the route table', /import \{[^}]*\bMORE\b[^}]*\bMORE_SETTINGS\b[^}]*\} from '\.\.\/\.\.\/\.\.\/lib\/routes\.js'/.test(MORE_SRC));
const ROWS = MORE_SRC.slice(Math.max(0, MORE_SRC.indexOf('function MoreRows')));   // the rows' render, not the comments
const inRows = (s) => ROWS.indexOf(s);
const SET_ROW = '<BottomSheetRow label={MORE_SETTINGS.label} hint={MORE_SETTINGS.hint} onClick={() => go(MORE_SETTINGS.hash)} />';
check('the Settings line is the first row under the divider, after the page rows and above the theme toggle, with no check; picking it goes to its hash', inRows(SET_ROW) > 0 && inRows('{MORE.map(') < inRows('border-t border-line') && /border-t border-line" aria-hidden \/>\s*<BottomSheetRow label=\{MORE_SETTINGS\.label\}/.test(ROWS) && inRows(SET_ROW) < inRows('<Toggle'), json([inRows('{MORE.map('), inRows('border-t border-line'), inRows(SET_ROW), inRows('<Toggle')]));

console.log('\n# every hash link the app writes is a route or an alias');
const APP_FILES = filesUnder('dashboard/app-src/src').filter((f) => /\.(tsx?|jsx?|mjs|css)$/.test(f));
const hashNames = new Map();   // name -> files
const hrefNames = new Map();
for (const f of APP_FILES) {
  const s = read(f) || '';
  for (const m of s.matchAll(/#\/([A-Za-z][\w-]*)/g)) hashNames.set(m[1], [...(hashNames.get(m[1]) || []), f]);
  for (const m of s.matchAll(/\bhref(?:Of)?\(\s*['"]([^'"]*)['"]/g)) hrefNames.set(m[1], [...(hrefNames.get(m[1]) || []), f]);
}
const offTable = (names) => [...names.entries()].filter(([n]) => !isKept(n) && !isAlias(n)).map(([n, where]) => [n, [...new Set(where)]]);
check(`every #/<name> in dashboard/app-src/src names a route or an alias (${hashNames.size} names in ${APP_FILES.length} files)`, hashNames.size > 0 && offTable(hashNames).length === 0, json(offTable(hashNames)));
check(`every href(...) and hrefOf(...) call there names a route or an alias (${hrefNames.size} names)`, offTable(hrefNames).length === 0, json(offTable(hrefNames)));

console.log('\n# every relative or @lib import resolves to a file');
const CODE = /\.(tsx?|jsx?|mjs)$/;
const EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'];
const isFile = (abs) => { try { return fs.statSync(abs).isFile(); } catch { return false; } };
/** the file an import names, or null; '.js' may name a '.ts' or '.tsx' file, as the bundler resolves it */
function resolveImport(from, spec) {
  const clean = spec.replace(/[?#].*$/, '');
  const base = clean.startsWith('@lib/') ? path.join(ROOT, 'dashboard', 'lib', clean.slice(5)) : path.join(ROOT, path.dirname(from), clean);
  for (const e of EXT) if (isFile(base + e)) return base + e;
  if (/\.js$/.test(base)) for (const e of ['.ts', '.tsx']) if (isFile(base.replace(/\.js$/, e))) return base.replace(/\.js$/, e);
  return null;
}
// from '...' (imports and re-exports), a bare import '...' (a CSS @import too) and import('...')
const SPEC = [/\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g];
for (const root of ['dashboard/app-src/src', 'dashboard/lib']) {
  let n = 0;
  const bad = [];
  for (const f of filesUnder(root).filter((x) => CODE.test(x) || /\.css$/.test(x))) {
    const lines = (read(f) || '').split(/\r?\n/);
    lines.forEach((l, i) => {
      if (/^\s*(\/\/|\/?\*)/.test(l)) return;   // a comment line, not code
      for (const rx of SPEC) {
        rx.lastIndex = 0;
        for (const m of l.matchAll(rx)) {
          const spec = m[1];
          if (!spec.startsWith('.') && !spec.startsWith('@lib/')) continue;   // a package, resolved by npm
          n++;
          if (!resolveImport(f, spec)) bad.push(`${f}:${i + 1} ${spec}`);
        }
      }
    });
  }
  check(`${root}: every relative or @lib import resolves (${n} checked)`, n > 0 && bad.length === 0, json(bad));
}

console.log('\n# house style in the shell files');
const SHELL = ['dashboard/app-src/src/App.tsx', 'dashboard/app-src/src/components/TopBar.tsx', 'dashboard/app-src/src/components/TabBar.tsx', 'dashboard/app-src/src/components/MoreSheet.tsx', 'dashboard/app-src/src/lib/route.ts', 'dashboard/lib/routes.js', 'tests/ui/ui-routes.mjs'];
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);   // en and em dash, built so this file holds neither
const HEX = /#[0-9a-fA-F]{3,8}\b/;
for (const f of SHELL) {
  const s = read(f);
  check(`${f}: no em or en dashes, no hex colours`, s !== null && !DASH.test(s) && !HEX.test(s), s === null ? 'missing' : (s.match(DASH) || s.match(HEX) || [''])[0]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
