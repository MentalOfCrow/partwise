#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dashboard usability fixes: a link to a task that is not there, the lone Health server card, the sidebar Tasks
// header, the Tasks page h1 and empty state, the document title per route, one word for the run slot, and a page chunk
// that fails while the server is out of reach. Pure: no port, no server, no browser, nothing paid. It imports
// dashboard/lib/vm/tasks.js, dashboard/lib/vm/page-title.js and dashboard/lib/vm/chunk-retry.js and reads the app's
// source files.
// Covers:
//   1 unknown  tasks.js load() with an id the server answers 404 for (its "no such task"): status ready, no task, the
//              list still built, loadedFor the id; a 500 on the same call is still an error and keeps the last list; a
//              known id opens its task; Detail.tsx shows the Task not found empty state for a loaded view with no task
//              and no error
//   2 health   Health.tsx puts the server card and the long-run group each in a LoneSection (centred on wide screens,
//              full width and start-aligned on phones), never the old left-hand max-w-3xl box
//   3 sidebar  the Tasks label in the sidebar header never shrinks (flex 0 0 auto in both layouts) and the counts wrap
//              between phrases, each phrase kept on one line
//   4 tasks    Tasks.tsx shows the h1 Tasks in both layouts and EMPTY_COPY.tasks under the composer while there is no
//              task at all (none open, none ended, once a list is in)
//   5 title    page-title.js pageTitle per route, with the Needs you count, a task's own title, and in streamer mode
//              never a task title or a project name; App.tsx sets document.title from it, AppBanner no longer does
//   6 words    the old seat and worker phrases are gone from the UI copy (comments, identifiers and the regexes that
//              read older words aside); run slot reads in their place
//   7 chunk    chunk-retry.js: a load that fails out of reach waits for the server and loads again, never reloading;
//              in reach it reloads once, then shows the new build banner and rejects; lazy-page.ts wires it, App.tsx
//              wraps the four lazy pages, main.tsx no longer reloads on vite:preloadError
//   8 role     the Guard rows on Health print critic run for a critic and run for any other role, never the raw role
//              (the demo seeds 'worker'); streamer mode's seat label is Run slot N and plainSeat keeps it whole
//   9 planning a task with no parts reads Planning in its Parts header (No parts once closed) and "None yet, still
//              planning" in the cancel sheet, never "0 of 0"; with parts, "N of M parts done" (vm/tasks.js
//              partsCountText and partsOpenText, used by Parts.tsx and CancelSheet.tsx), and no page prints a count of
//              parts over "partsTotal || 0"
//   style      the new files hold no em or en dash and no character outside ASCII
//   node tests/ui/ux-fixes.mjs
// Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };
const src = (rel) => read(`dashboard/app-src/src/${rel}`);
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const json = (v) => JSON.stringify(v);
// comments out (block, then line comments that do not follow a colon or a quote) and regex literals out (they read the
// server's older words on purpose), so only code and copy are left
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  .replace(/([(,=:[!&|?{};]\s*|\breturn\s+)\/(?![*/])((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/[dgimsuy]*/g, '$1/re/');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

try {
  // ---------- 1: a task id the server does not know ----------
  console.log('# 1 a link to a task that is not there');
  const T = await load('dashboard/lib/vm/tasks.js');
  const RAW = { id: '20991231-0900-abcd', title: 'Write the release notes', status: 'running', project: 'project-a', parts: [] };
  const err = (status, message) => Object.assign(new Error(message), { status, code: status === 404 ? 'not-found' : 'server-error' });
  const apiWith = (task) => ({ tasks: async () => ({ tasks: [RAW] }), task, notes: async () => ({ notes: [] }) });
  for (const id of ['20991231-0900-dead', 'not-a-task-id']) {
    const vm = await T.load(apiWith(async () => { throw err(404, 'no such task'); }), { id });
    check(`404 for ${id}: ready, no task, the list still built, loaded for that id`, vm.status === 'ready' && vm.task === null && !vm.error && Array.isArray(vm.list) && vm.list.length === 1 && vm.list[0].id === RAW.id && vm.loadedFor === id,
      json({ status: vm.status, task: !!vm.task, error: vm.error, list: vm.list && vm.list.length, loadedFor: vm.loadedFor }));
  }
  const failed = await T.load(apiWith(async () => { throw err(500, 'server error'); }), { id: RAW.id });
  check('a 500 on the task is still an error, and the last list stays', failed.status === 'error' && failed.error && failed.error.status === 500 && failed.list.length === 1, json({ status: failed.status, error: failed.error }));
  const known = await T.load(apiWith(async () => RAW), { id: RAW.id });
  check('a known id still opens its task', known.status === 'ready' && known.task && known.task.id === RAW.id, json({ status: known.status, task: known.task && known.task.id }));
  const DETAIL = src('pages/tasks/Detail.tsx');
  check('Detail.tsx: a loaded view with no task and no error shows the Task not found empty state', /\{!loaded \? <DetailSkeleton \/> : vm\.status === 'error' && vm\.error \? \(/.test(DETAIL) && /<EmptyState label="Task not found"/.test(DETAIL));
  check('Detail.tsx: the back link says Back to tasks', />\{layout === 'main' \? 'Back to tasks' : 'Tasks'\}/.test(DETAIL));

  // ---------- 2: the Health server card ----------
  console.log('# 2 the Health server card in the lone section');
  const HEALTH = src('pages/Health.tsx');
  check('Health.tsx imports LoneSection', /^import \{ LoneSection \} from '\.\.\/components\/ui';$/m.test(HEALTH));
  check('the server card sits alone in a LoneSection', /<LoneSection as="div" size="wide" className="min-w-0">\s*<ServerCard\b/.test(HEALTH) && !/max-w-3xl[^>]*>\s*<ServerCard\b/.test(HEALTH));
  check('the long-run group sits in a LoneSection too', /\{tc\.trip\?\.enabled === true && <LoneSection as="div" size="wide"><TripGroup\b/.test(HEALTH));
  const CSS = read('dashboard/app-src/src/index.css');
  check('the lone section is centred on wide screens and start-aligned under 640 px', /\.kit-lone \{[^}]*margin-inline: auto;[^}]*text-align: start;/.test(CSS) && /@media \(max-width: 639\.98px\) \{\s*\.kit-lone, \.kit-lone--wide \{ max-width: none; text-align: start; \}/.test(CSS));

  // ---------- 3: the sidebar Tasks header ----------
  console.log('# 3 the sidebar Tasks label and its counts');
  const SIDE = src('pages/tasks/Sidebar.tsx');
  check('the label never shrinks in the sidebar (the kit disclosure title) or on phones (the section head)', /\.chs-tasks \.kit-disclosure__title \{ flex: 0 0 auto; \}/.test(SIDE) && /\.chs-tasks-h > :first-child \{ flex: 0 0 auto;/.test(SIDE));
  check('the counts take the rest and wrap between phrases, each phrase on one line', /\.chs-tasks \.chs-words \{ flex: 1 1 auto; overflow: visible; white-space: normal; text-align: end; \}/.test(SIDE) && /\.chs-word \{ white-space: nowrap; \}/.test(SIDE) && /className="chs-word"/.test(SIDE));
  check('taskWords hands the phrases over one by one', /function taskWords\(open: ListRow\[\]\): string\[\]/.test(SIDE) && /\.filter\(Boolean\);\n\}/.test(SIDE));

  // ---------- 4: the Tasks page says what it is ----------
  console.log('# 4 the Tasks page h1 and its empty state');
  const TASKS = src('pages/Tasks.tsx');
  const EMPTY = src('components/kit/EmptyState.tsx');
  check('the h1 Tasks shows on desktop and on phones', (TASKS.match(/<h1 className=\{[^}]*\}>Tasks<\/h1>/g) || []).length === 2 || ((TASKS.match(/>Tasks<\/h1>/g) || []).length === 2), json(TASKS.match(/<h1[^>]*>[^<]*<\/h1>/g)));
  check('EMPTY_COPY.tasks shows under the composer in both layouts', /const NoTasks = \(\) => <EmptyState title=\{EMPTY_COPY\.tasks\.title\} body=\{EMPTY_COPY\.tasks\.body\} \/>;/.test(TASKS) && (TASKS.match(/<MainArea \/>\s*\{empty && <NoTasks \/>\}/g) || []).length === 2);
  check('only while there is no task at all, once a list is in', /const empty = loaded && vm\.status !== 'error' && Array\.isArray\(vm\.list\) && vm\.list\.length === 0;/.test(TASKS));
  check('EMPTY_COPY.tasks exists and says run slots', /tasks: \{\s*title: 'No tasks\. Bold strategy\.',\s*body: 'Write one in the box and it gets split into parts for the run slots\. You get to watch\.',/.test(EMPTY));

  // ---------- 5: the document title ----------
  console.log('# 5 the document title per route');
  const P = await load('dashboard/lib/vm/page-title.js');
  const cases = [
    [{ route: 'inbox', needsYou: 3 }, 'Needs you (3) - Partwise'],
    [{ route: 'inbox', needsYou: 0 }, 'Needs you - Partwise'],
    [{ route: 'overview' }, 'Overview - Partwise'],
    [{ route: 'overview', needsYou: 2 }, '(2) Overview - Partwise'],
    [{ route: 'tasks', needsYou: 1 }, '(1) Tasks - Partwise'],
    [{ route: 'health', id: 'guard' }, 'Health - Partwise'],
    [{ route: 'modes', needsYou: NaN }, 'Modes - Partwise'],
    [{ route: 'nowhere', needsYou: -4 }, 'Overview - Partwise'],
    [{ route: 'tasks', id: RAW.id, taskTitle: 'Write the release notes' }, 'Write the release notes - Partwise'],
    [{ route: 'tasks', id: RAW.id, taskTitle: 'Write the release notes', needsYou: 3 }, '(3) Write the release notes - Partwise'],
    [{ route: 'tasks', id: RAW.id, taskTitle: '' }, 'Task - Partwise'],
    [{ route: 'tasks', id: RAW.id, taskTitle: 'Fix the project-a sign in for Lumen Wick', streamer: true, needsYou: 3 }, '(3) Task - Partwise'],
  ];
  for (const [o, want] of cases) check(`pageTitle(${json(o)}) is "${want}"`, P.pageTitle(o) === want, P.pageTitle(o));
  const long = P.pageTitle({ route: 'tasks', id: 'x', taskTitle: `Move ${'the very long words '.repeat(8)}into one place` });
  check('a long task title is cut at a word, at most TITLE_MAX characters, with three dots', long.endsWith('... - Partwise') && long.length <= P.TITLE_MAX + ' - Partwise'.length && !/\s\.\.\./.test(long), long);
  check('every title is plain ASCII with hyphens only', cases.every(([o]) => /^[\x20-\x7e]+$/.test(P.pageTitle(o))) && /^[\x20-\x7e]+$/.test(long));
  const APP = src('App.tsx');
  check('App.tsx sets document.title from pageTitle with the streamer flag', /const STREAMER = streamerOn\(\);/.test(APP) && /pageTitle\(\{ route, id, needsYou: counts\.needsYou, taskTitle: t, streamer: STREAMER \}\)/.test(APP) && /useEffect\(\(\) => \{ document\.title = title; \}, \[title\]\);/.test(APP));
  check('App.tsx takes a task title only for the task the route opens', /const t = route === 'tasks' && id && vm\.task && vm\.task\.id === id \? vm\.task\.title \|\| '' : '';/.test(APP));
  check('AppBanner no longer sets the title', !/document\.title/.test(code(src('components/AppBanner.tsx'))) && !/titleFor/.test(code(src('components/AppBanner.tsx'))));

  // ---------- 6: one word for the run slot ----------
  console.log('# 6 run slot in the UI copy');
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.(tsx?|js)$/.test(e.name)) files.push(p); } };
  walk('dashboard/app-src/src');
  walk('dashboard/lib/vm');
  const body = files.map((f) => [f, code(read(f))]);
  const OLD = [
    'across seats', 'named seat', 'free seat', 'Message the seats', 'the seats on this task', 'paused seat', 'Unpause seat', 'Paused the seat', 'Seat paused',
    'Ask a seat', 'A seat will', 'pause every seat', 'Seats work', 'One seat', 'one seat', 'second seat', 'several seats', 'better seat', 'the seat picked',
    'the seat reaches', 'No free seat', 'no seat can', 'No seat ', 'simple seat order', "|| 'a seat'", "each seat's", 'any seat used', 'no seat has used',
    'seats use these', 'Waiting for a seat', 'a seat to check', 'the seat it is held', "a seat's usage", 'a seat frees', 'a seat in its share', '} seat`',
    'seat command', 'seat work', 'The seat says', 'the seat answered', 'Holder seat', "'Seat'", 'Seat runs', 'Seat sessions', "name: 'Seats'",
    "'worker')", 'a worker', 'the workers', 'Worker cap', 'worker cap', 'worker${n', 'held to ${n} worker',
    "'slot' : 'slots'", 'one slot is free', 'holds a slot', 'a slot frees', 'a slot is kept',
  ].map((s) => new RegExp(esc(s))).concat([/\bWorkers: /, /(?<!run )\bslots are free/, /(?<!run )\bslots busy/]);
  const left = [];
  for (const [f, s] of body) for (const o of OLD) if (o.test(s)) left.push(`${f}: ${o.source}`);
  check(`none of the ${OLD.length} old seat, worker and slot phrases is left in the UI copy`, left.length === 0, left.join(' | '));
  const all = body.map(([, s]) => s).join('\n');
  const NEW = [
    'Split into parts across run slots', 'One part on a named run slot', 'One part on any free run slot', 'Message the run slots on this task',
    'A paused run slot gets no new runs', 'Unpause run slot', 'Waiting for a run slot', "plural(t.seats.length, 'run slot')} on it",
    "'waiting for a free run slot'", 'Run slots: ${c.maxWorkers}', 'Run slot cap: not reported yet', "'run slot' : 'run slots'",
    'Partwise is held to ${n} run slot', 'Press and hold to pause every run slot', 'Starts when a run slot frees',
  ];
  const missing = NEW.filter((n) => !all.includes(n));
  check(`the ${NEW.length} run slot lines are in place`, missing.length === 0, missing.join(' | '));
  const OV = await load('dashboard/lib/vm/overview.js');
  check('the runs card line counts run slots', OV.slotsLineOf({ total: 5, busy: 4 }) === '4 of 5 run slots busy' && OV.slotsLineOf({ total: 1, busy: 0 }) === 'The one run slot is free' && OV.slotsLineOf({ total: 3, busy: 0 }) === 'All 3 run slots are free', json([OV.slotsLineOf({ total: 5, busy: 4 }), OV.slotsLineOf({ total: 1, busy: 0 })]));
  const PW = await load('dashboard/lib/vm/plain-words.js');
  check('the mode words and the Modes count say run slot', PW.MODE_WORDS.fleet === 'Split into parts across run slots' && PW.seatsUsing(9, 12) === '9 of 12 run slots use these settings' && PW.capSoFar(null) === '' && PW.capSoFar({ pct: 0 }) === 'no run slot has used any so far');

  // ---------- 7: a page chunk while the server is out of reach ----------
  console.log('# 7 a chunk that fails while the server is out of reach');
  const { chunkLoader } = await load('dashboard/lib/vm/chunk-retry.js');
  const MOD = { default: () => null };
  const run = (script, opts = {}) => {
    const log = [];
    let reach = opts.reach ?? [];
    let n = 0;
    const deps = {
      inReach: async () => { const r = reach.length ? reach.shift() : true; log.push(`inReach ${r}`); return r; },
      whenInReach: async () => { log.push('wait'); },
      lastReloadAt: () => opts.last ?? 0,
      decide: (now, last) => (now - last < 30000 && last <= now ? 'banner' : 'reload'),
      reload: () => log.push('reload'),
      newBuild: () => log.push('banner'),
      now: () => 100000,
    };
    const loader = chunkLoader(async () => { const step = script[Math.min(n++, script.length - 1)]; log.push(`load ${step}`); if (step === 'fail') throw new Error('Failed to fetch dynamically imported module'); return step === 'none' ? undefined : MOD; }, deps);
    return { log, loader };
  };
  {
    const { log, loader } = run(['fail', 'none', 'ok'], { reach: [false, false] });
    const got = await loader();
    check('out of reach: it waits for the server and loads again, never a reload, until the module comes', got === MOD && json(log) === json(['load fail', 'inReach false', 'wait', 'load none', 'inReach false', 'wait', 'load ok']), json(log));
  }
  {
    const { log, loader } = run(['fail'], { reach: [true], last: 0 });
    let settled = false;
    loader().then(() => { settled = true; }, () => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    check('in reach, a first failure: the page reloads once and the load waits for the reload', !settled && json(log) === json(['load fail', 'inReach true', 'reload']), json(log));
  }
  {
    const { log, loader } = run(['fail'], { reach: [true], last: 100000 - 1000 });
    let error = null;
    try { await loader(); } catch (e) { error = e; }
    check('in reach, a second failure within 30 s: the new build banner and a rejection for the ErrorBoundary, no reload', error instanceof Error && json(log) === json(['load fail', 'inReach true', 'banner']), json(log));
  }
  {
    const { log, loader } = run(['fail'], { reach: [true], last: NaN });
    let error = null;
    try { await loader(); } catch (e) { error = e; }
    check('no readable last reload (no storage): never a reload, the banner instead', error instanceof Error && !log.includes('reload') && log.includes('banner'), json(log));
  }
  const LAZY = src('lib/lazy-page.ts');
  check('lazy-page.ts wires the loop to the live check', /chunkLoader\(load, \{ inReach, whenInReach, lastReloadAt, decide: reloadOrBanner, reload: reloadPage, newBuild: markNewBuild \}\)/.test(LAZY));
  const LIVE = src('lib/live.ts');
  check('live.ts exports inReach (a probe now) and whenInReach', /export async function inReach\(\): Promise<boolean> \{\s*if \(!probing\) await probe\(\);/.test(LIVE) && /export function whenInReach\(\): Promise<void> \{\s*if \(!state\.offline\) return Promise\.resolve\(\);/.test(LIVE));
  check('App.tsx loads each of the four lazy pages through lazyPage', (APP.match(/lazy\(lazyPage\(\(\) => import\('\.\/pages\/[A-Za-z]+'\)\)\)/g) || []).length === 4);
  const MAIN = code(src('main.tsx'));
  check('main.tsx no longer reloads on vite:preloadError', !/vite:preloadError/.test(MAIN) && !/reloadPage\(/.test(MAIN));

  // ---------- 8: the Guard rows name the run, never its raw role ----------
  console.log('# 8 the Guard rows say run or critic run, never the raw role');
  const GUARD = code(src('pages/health/Guard.tsx'));
  check("Guard.tsx prints critic run for a critic and run for any other role (the demo's 'worker' never shows)", GUARD.includes("{v.role === 'critic' ? 'critic run' : 'run'}{v.part ? `, part ${v.part}` : ''}"));
  check('Guard.tsx prints no raw role anywhere', !/\{\s*v\.role\s*(?:\|\||\?\?|\})/.test(GUARD) && (GUARD.match(/v\.role/g) || []).length === 1, (GUARD.match(/.{0,40}v\.role.{0,40}/g) || []).join(' | '));
  const PT = await load('dashboard/lib/vm/plain-title.js');
  const SW = await load('dashboard/lib/streamer.js');
  const slot = SW.createStreamer({ words: { workers: ['quillpine-zephra'] } }).label('worker', 'quillpine-zephra');
  check('streamer mode labels a seat Run slot N, and plainSeat keeps that label whole (Question from Run slot 1)', slot === 'Run slot 1' && PT.plainSeat(slot) === slot && PT.plainSeat(`${slot} (critic, part 2)`) === slot && PT.plainSeat('worker-18 (steward, QA)') === 'worker-18', json([slot, PT.plainSeat(slot)]));

  // ---------- 9: a task with no parts never reads 0 of 0 ----------
  console.log('# 9 a task with no parts reads Planning, never 0 of 0');
  check('partsCountText: Planning with no parts yet, No parts once closed, N of M parts done with parts', T.partsCountText({ partsDone: 0, partsTotal: 0, closed: false }) === 'Planning' && T.partsCountText({ partsTotal: 0, closed: true }) === 'No parts'
    && T.partsCountText({}) === 'Planning' && T.partsCountText(null) === 'Planning' && T.partsCountText({ partsDone: 1, partsTotal: 3 }) === '1 of 3 parts done' && T.partsCountText({ partsDone: 1, partsTotal: 1 }) === '1 of 1 part done'
    && T.partsCountText({ partsDone: 0, partsTotal: 3 }) === '0 of 3 parts done', json([T.partsCountText({ partsTotal: 0 }), T.partsCountText({ partsDone: 1, partsTotal: 3 })]));
  check('partsOpenText: N of M with parts, None yet, still planning with none', T.partsOpenText(2, 3) === '2 of 3' && T.partsOpenText(0, 0) === 'None yet, still planning' && T.partsOpenText(0, null) === 'None yet, still planning', json([T.partsOpenText(0, 0), T.partsOpenText(2, 3)]));
  const QRAW = { id: '20991231-0900-abce', title: 'Queued with no parts', status: 'queued', project: 'project-a', parts: [], created: '2099-12-31T09:00:00Z', updated: '2099-12-31T09:00:00Z' };
  const qt = T.build({ tasks: [QRAW], task: QRAW, notes: [] }, Date.parse('2099-12-31T10:00:00Z'), { id: QRAW.id }).task;
  check('a queued task built with no parts reads Planning in the Parts header', !!qt && qt.partsTotal === 0 && !qt.closed && T.partsCountText(qt) === 'Planning', json({ partsTotal: qt && qt.partsTotal, text: qt && T.partsCountText(qt) }));
  const PARTS = code(src('pages/tasks/Parts.tsx'));
  check('Parts.tsx takes its header count from partsCountText', /<span className="font-mono text-ramp-xs text-text3 tabular">\{partsCountText\(t\)\}<\/span>/.test(PARTS) && /import \{ partsCountText \} from '@lib\/vm\/tasks\.js';/.test(PARTS));
  check('CancelSheet.tsx takes its Parts open line from partsOpenText', /\{partsOpenText\(partsOpen, partsTotal\)\}/.test(code(src('pages/tasks/CancelSheet.tsx'))));
  const zero = [];
  for (const [f, s] of body) if (/\|\|\s*0\)?\s*\}?\s*of\s*\{?\s*(?:plural\()?[\w.]*partsTotal\s*\|\|\s*0/.test(s) || /\{[\w.]*parts(?:Open|Done)\}\s*of\s*\{[\w.]*partsTotal\s*\|\|\s*0\}/.test(s)) zero.push(f);
  check('no page prints "<n> of <parts total or 0>", which reads 0 of 0 for a task with no parts', zero.length === 0, zero.join(', '));

  // ---------- style ----------
  console.log('# style: hyphens only, ASCII only');
  const NEW_FILES = ['dashboard/lib/vm/page-title.js', 'dashboard/lib/vm/chunk-retry.js', 'dashboard/app-src/src/lib/lazy-page.ts', 'tests/ui/ux-fixes.mjs'];
  const bad = NEW_FILES.filter((f) => !/^[\x09\x0a\x0d\x20-\x7e]*$/.test(read(f)));
  check(`the ${NEW_FILES.length} new files hold only ASCII (so no em or en dash)`, bad.length === 0, bad.join(', '));
} catch (e) {
  check('the suite ran to its end', false, e && e.stack ? e.stack : e);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
