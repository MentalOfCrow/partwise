#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Streamer mode render test. Builds the React dashboard into a scratch folder with the repo's own vite, serves it on
// 127.0.0.1 (an OS-picked port, or --port) with made-up answers for every /api/ path the kept views call, opens headless
// Edge through its own launcher (msedge.exe with a throwaway profile, driven over the DevTools protocol) and reads each
// view at 1440 px inside a requestAnimationFrame callback: Overview, Tasks, one task, Needs you, Health (More checks
// open) and Modes. The words the page loads are what tools/lib/api/streamer.mjs buildWords gives for a made-up
// config (memory only); the answers carry the made-up values of tests/fixtures/streamer/. Proves:
//   1  with streamer mode on, no planted value (the worker, persona, org, project, owner, email, host and path words of
//      tests/fixtures/streamer/words.json, plus an unknown worker id, email, url, IPv4 address, home path and key no list
//      names) shows in the body text, document.title, any title, aria-label, alt, href, value, placeholder or data-*
//      attribute, or a field's value (case-insensitive, both slash forms)
//   2  workers read Run slot N where the page shows a whole label (a task's lanes and pills, the Guard card on Health), a
//      Needs you question card reads Question from Run slot N (the inbox keeps the label whole), orgs read Org A and Org B
//      (the Guard card's spend), and no email shape shows
//   3  the counts, money figures, durations, verdicts and states the off render shows read the same with streamer mode
//      on (the page clock is held at one instant, so a running clock reads the same in both renders)
//   4  #/tasks/<id> links keep their shape
//   5  a guard hold keeps its guard-denial class through the swap the page applies (the planted answer swapped by
//      dashboard/lib/streamer.js with the served words, classed by dashboard/lib/vm/inbox.js)
//   6  with streamer mode off, every view shows its planted values and no view asks for the words; --off judges the off
//      render with the on checks, so it must exit 1 (proof the plants reach the page)
// Each view is read only after the answers that carry its plants were served and the requests went quiet (a checked
// condition), so a slow first load never passes by showing nothing. An /api/ path with no made-up answer gets an empty
// one and an INFO line. Requests to anything but this test's 127.0.0.1 port are blocked through the DevTools protocol
// and counted, and Edge resolves no host name (its resolver rules leave only 127.0.0.1 reachable). A FAIL names the view, the source and the list index, never a
// value. A scratch state folder of its own (HQ_ENV; HQ_REAL_ENV is this worktree; HQ and every other HQ_ variable
// dropped before any import). No package, no live server, no file outside the scratch folder.
//   node tests/ui/streamer-mode.mjs [--tmp <build dir>] [--app <built dir>] [--port <n>] [--off] [--keep] [--dump <dir>]
// --dump writes each read as JSON into <dir> (made-up values only), for looking at what a view shows.
// SKIP (exit 0) without Windows, dashboard/app-src/node_modules or Edge, or without 5 GB of free RAM within 10 minutes;
// a SKIP is not a pass: rerun when the machine has room. Exit code 1 on any FAIL.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP_SRC = path.join(ROOT, 'dashboard', 'app-src');
const VITE = path.join(APP_SRC, 'node_modules', 'vite', 'bin', 'vite.js');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'streamer');
const ARGS = process.argv.slice(2);
const arg = (k) => { const i = ARGS.indexOf(k); return i >= 0 && ARGS[i + 1] ? ARGS[i + 1] : null; };
const OFF = ARGS.includes('--off'), KEEP = ARGS.includes('--keep');
const REUSE = arg('--app') ? path.resolve(arg('--app')) : null;
const DUMP = arg('--dump') ? path.resolve(arg('--dump')) : null;
const PORT_ARG = Number(arg('--port') || 0);
const GB = 1024 ** 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const info = (s) => console.log(`INFO  ${s}`);
function skip(why) { console.log(`SKIP  streamer-mode  (${why})\n\nstreamer-mode: 0 passed, 0 failed, 1 skipped`); process.exit(0); }

if (process.platform !== 'win32') skip('not Windows');
if (!REUSE && !fs.existsSync(VITE)) skip('no node_modules in dashboard/app-src');
const EDGE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
  .map((b) => path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => fs.existsSync(p));
if (!EDGE) skip('no msedge.exe on this PC');

// ---------- a scratch folder of its own, before any Partwise import ----------
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const LIVE = [process.env.HQ_ENV, process.env.HQ ? path.join(path.dirname(process.env.HQ), '..') : null].filter(Boolean);
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'streamer-mode-'));
const ENV = path.join(SCRATCH, 'state');
if ([...LIVE, ROOT].some((e) => samePath(e, ENV))) { console.log('FAIL  the scratch state folder is a real one'); process.exit(1); }
// the CLI's own variables (its config folder variable too) and the HQ and mock seams are dropped
const DROP = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i;
for (const k of Object.keys(process.env)) if (DROP.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
fs.mkdirSync(ENV, { recursive: true });
const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const CFG = await mod('tools/lib/config.mjs');
if (!samePath(CFG.ENV, ENV) || !CFG.IS_SCRATCH) { console.log('FAIL  the modules read another state folder, not the scratch one'); process.exit(1); }
const R = await mod('tools/lib/api/streamer.mjs');
const SM = await mod('dashboard/lib/streamer.js');
const { opsSectionOf } = await mod('dashboard/lib/vm/inbox.js');

// ---------- the plants (made up; the shaped ones are built from pieces here) ----------
const DRIVE_C = ['C', ':'].join('');
const FILL = {
  winhome: [DRIVE_C, 'Users', 'twren'].join('\\'),
  posixhome: ['', 'home', 'twren'].join('/'),
  drive: ['E', ':'].join(''),
  scheme: ['https', '//'].join(':'),
};
const fill = (v) => (typeof v === 'string' ? v.replace(/\{(winhome|posixhome|drive|scheme)\}/g, (_, k) => FILL[k])
  : Array.isArray(v) ? v.map(fill) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
const read = (f) => { const o = fill(JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'))); delete o._note; return o; };
const WORDS = read('words.json');
const T = read('tasks.json');
const UNKNOWN = {
  'unknown worker': ['quillpine-relief', 'marrowfen-relief'],
  'unknown email': [['wren.alder', 'example.net'].join('@')],
  'unknown url': [[FILL.scheme + 'lanternmoss.test', 'board', '7'].join('/')],
  'unknown ipv4': [[198, 51, 100, 41].join('.')],
  'unknown home path': [[DRIVE_C, 'Users', 'quorvyn', 'Desktop'].join('\\')],
  key: [['qx', 'demo', ['Zq', 'Zq', '0193', 'Lm', 'Lm', 'Lm'].join('') + String(7 * 11 * 13)].join('_')],
};
const PLANTS = { ...WORDS, ...UNKNOWN };
const [U_EMAIL] = UNKNOWN['unknown email'], [U_URL] = UNKNOWN['unknown url'], [U_IP] = UNKNOWN['unknown ipv4'];
const [U_HOME] = UNKNOWN['unknown home path'], [U_KEY] = UNKNOWN.key;
const TASK = T.detail.id;

// the made-up config the words come from, as the route builds them (tools/lib/api/streamer.mjs buildWords): its project
// ids, names and folder names, the folders, the user folder name and the display name
const MADE_UP = {
  displayName: WORDS.owner[0],
  projects: [
    { id: 'lumenwick', name: 'Lumenwick', path: 'Quill Studio' },
    { id: 'driftcalc', name: 'Driftcalc', path: 'driftcalc' },
    { id: 'paperheron', name: 'Paperheron', path: 'paperheron' },
    { id: 'orchardine-portal', name: 'Orchardine Portal', path: 'orchardine-portal' },
    { id: 'tidewell', name: 'Tidewell Notes', path: 'tidewell-notes' },
  ],
};
const WORK = path.win32.join(FILL.winhome, 'Work Bench');
const SERVED = R.buildWords(MADE_UP, { home: FILL.winhome, projectsRoot: WORK, stateDir: path.win32.join(WORK, 'partwise-state') });

// ---------- matching ----------
const lc = (s) => String(s ?? '').toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const forms = (v) => [...new Set([v, v.replace(/\\/g, '/'), v.replace(/\//g, '\\')].map(lc))];
const PLANTED = Object.entries(PLANTS).flatMap(([cat, vals]) => vals.map((v, i) => ({ id: `${cat} #${i + 1}`, f: forms(v) })));
const hitsIn = (hay) => { const h = lc(hay); return PLANTED.filter((n) => n.f.some((x) => h.includes(x))).map((n) => n.id); };
const EMAIL_SHAPE = /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/i;

// ---------- the answers (made up; shaped after their readers in dashboard/lib/vm and dashboard/app-src/src) ----------
const NOW = '2026-01-07T18:45:00.000Z';
const CLOCK = Date.parse('2026-01-07T19:05:00.000Z');   // the page's held clock, after every planted time
const ago = (min) => new Date(CLOCK - min * 60000).toISOString();
const COMMIT = ['5f0c2a9e', '83d6b1f7', 'a4c2e9d0', 'b3a51c7e', '41b55f0c'].join('');
const W = WORDS.workers;
const [P_WIN, P_POSIX, P_DRIVE] = WORDS.paths;
// the overview answer (tools/lib/api/overview.mjs): needsYou, runs, slots, limit, mode, tasks, health and
// time, in that order; a run names its slot (slot-N), never a worker. The counts answer carries the same runs, slots and limit
const RESET = new Date(CLOCK + 85 * 60000).toISOString();
const OVERVIEW = {
  needsYou: { count: 3, top: [{ kind: 'question', id: `${TASK}/3`, title: T.detail.parts[2].title, since: ago(25), task: TASK, part: 3 }] },
  runs: [
    { task: TASK, part: 2, kind: 'work', slot: 'slot-4', title: T.detail.parts[1].title, since: ago(70) },
    { task: TASK, part: 1, kind: 'critic', slot: 'slot-2', title: T.detail.parts[0].title, since: ago(12) },
  ],
  slots: { total: 5, busy: 2, free: 3 },
  limit: { held: true, until: RESET, reason: 'the session limit was reached; new runs wait for the reset it reported', unreadable: '', reading: { session: { pct: 100, resetsAt: RESET }, week: { pct: 64, resetsAt: new Date(CLOCK + 3 * 86400000).toISOString() } } },
  mode: { active: 'night', paused: { on: false } },
  tasks: T.tasks.map((t) => ({ id: t.id, title: t.title, summary: t.summaryLine, status: t.status, parts: { total: t.counts.total, done: t.counts.done, running: t.counts.running, queued: 0, waiting: t.counts.waiting, failed: t.counts.failed }, pct: Math.round((100 * t.counts.done) / t.counts.total) })),
  health: { heartbeatAgeSec: 4, staleCode: false, commit: COMMIT, diskCommit: COMMIT, ok: true },
  time: NOW,
};
const COUNTS = { rev: 1, at: NOW, needsYou: 3, ops: 0, running: 2, waitingOnMain: 0, working: 2, freeSeats: 3, queued: 0, runs: OVERVIEW.runs, slots: OVERVIEW.slots, limit: OVERVIEW.limit, partial: [] };
const DETAIL = { ...T.detail, hint: U_KEY, messages: [...T.detail.messages, { time: ago(30), from: W[1], text: `Mailed ${U_EMAIL} about ${U_URL}`, part: 2 }] };
const card = (o) => ({ since: ago(25), ...o });
const NEEDS = {
  question: card({ id: `${TASK}/3`, kind: 'question', task: TASK, part: 3, seat: 'quillpine-relief', project: 'lumenwick', title: T.detail.parts[2].title, line: `May quillpine-relief read ${U_HOME} and mail ${U_EMAIL}?`, actions: ['answer'], options: ['Lumenwick first', 'Driftcalc first'], details: { taskId: TASK, partId: 3, question: `Tobias Wrenfield asked about ${U_URL}` } }),
  land: card({ id: `golive:${T.tasks[2].id}/1:${COMMIT.slice(0, 7)}`, kind: 'go-live', task: T.tasks[2].id, part: 1, seat: W[5], project: 'orchardine-portal', title: 'Go live: orchardine-portal', line: `Go live: orchardine-portal on ${WORDS.hosts[1]} (${U_IP}). Push it live?`, details: { taskId: T.tasks[2].id, partId: 1 } }),
  hold: card({ id: `${T.tasks[1].id}/1`, kind: 'question', task: T.tasks[1].id, part: 1, seat: W[3], project: 'paperheron', title: 'Paperheron onboarding mail held by the guard', line: `A call carrying ${U_KEY} to ${U_URL} from ${P_DRIVE}`, actions: ['approve', 'deny', 'answer'], details: { taskId: T.tasks[1].id, partId: 1, source: 'permission_denials', question: `Allow the call to ${U_URL}?`, blocked: [{ action: `curl ${U_URL}`, reason: 'outside the worktree' }] } }),
};
const NEEDS_ANSWER = { generatedAt: NOW, count: 3, needsYou: { questions: [], guardHolds: [], landApprovals: [], forMain: [] }, items: [NEEDS.question, NEEDS.land, NEEDS.hold] };
const HISTORY = Array.from({ length: 12 }, (_, i) => ({ time: new Date(CLOCK - (11 - i) * 600000).toISOString(), availGB: 9.6, commitPct: 60, workers: 3, claude: 4, node: 6, browsers: 1, freeDiskGB: 120, lagP99: 15, diskGB: { C: 120, E: 300 } }));
const HEALTH = { ok: true, staleCode: false, commit: COMMIT, diskCommit: COMMIT, time: NOW, heartbeatAgeSec: 4, eventLoopLagMs: { p99: 15 }, rssMB: 300, workers: 3, port: 4310, caps: { maxWorkers: 6, maxBrowserParts: 2, mode: 'night' }, checks: { taskQueue: { waiting: 1 }, disk: { freePct: 40 } }, history: HISTORY };
const GUARD = {
  violations: [
    { time: ago(50), seat: W[3], task: T.tasks[1].id, part: 1, role: 'worker', rule: 'outside-worktree', tool: 'Bash', head: `curl ${U_URL}`, action: 'pause-seat' },
    { time: ago(65), seat: W[6], task: TASK, part: 1, role: 'worker', rule: 'outside-worktree', tool: 'Write', head: `${P_WIN}\\notes.md`, action: 'deny' },
  ],
  pausedSeats: [{ seat: W[3], since: ago(50), rule: 'outside-worktree', task: T.tasks[1].id, part: 1, reason: `Tried to open ${U_URL} from ${P_DRIVE}` }],
  pausedParts: [{ task: TASK, part: 2, title: T.detail.parts[1].title, seat: W[0], since: ago(40), rule: 'billing', reason: `Opened a page on ${WORDS.hosts[1]} for ${U_EMAIL}` }],
  apiSpend: { since: ago(60), orgs: { [lc(WORDS.orgs[0])]: { usd: 4.1, capUsd: 20, perPartUsd: 2.5 }, [lc(WORDS.orgs[1])]: { usd: 0.85, capUsd: 20, perPartUsd: 2.5 } } },
};
const MODES = { active: 'night', since: ago(100), by: 'schedule', version: 7, paused: { on: false }, modes: {
  day: { flags: { outsideProject: false, browser: true } },
  night: { flags: { outsideProject: false, browser: false }, projects: ['lumenwick', 'orchardine-portal'], schedule: { enabled: true, start: '23:30', end: '07:30' } },
  vacation: { flags: { outsideProject: false, browser: false }, projects: ['tidewell'], schedule: { enabled: true, from: '2026-02-01', to: '2026-02-08' } },
} };
const ANSWERS = {
  '/api/v2/overview': OVERVIEW,
  '/api/v2/counts': COUNTS,
  '/api/tasks': { tasks: T.tasks },
  [`/api/tasks/${TASK}`]: DETAIL,
  [`/api/v2/tasks/${TASK}/notes`]: { notes: [{ time: ago(30), by: W[1], text: `Mailed ${U_EMAIL} about ${U_URL}` }] },
  '/api/templates': { templates: [{ id: 'tpl-1', title: 'Lumenwick weekly check', text: `Check Lumenwick on ${WORDS.hosts[1]}`, mode: 'fleet', project: 'lumenwick', persona: 'zephra', seat: W[0], note: `Ask ${WORDS.owner[0]}` }] },
  '/api/v2/needs-you': NEEDS_ANSWER,
  '/api/v2/health': HEALTH,
  '/api/v2/health?memory=1': { memory: { rows: [{ time: ago(5), usedMB: 12000, hqMB: 900, hqShare: 0.08, ws: { live: 300, seat: 200, test: 0, scratch: 0, hqOther: 100, claude: 900, apps: 2000, services: 500, kernel: 800 } }] } },
  '/api/v2/events': { events: [{ type: 'hq-up', time: ago(120), commit: COMMIT, diskCommit: COMMIT, level: 'info' }] },
  '/api/v2/guard': GUARD,
  '/api/v2/health/trip': { at: NOW, running: false, lines: [] },
  '/api/v2/modes': MODES,
};
// an answer by path and query: the exact one first, then the path alone (?lean=1, ?history=all, ?limit=500 share it)
function answer(method, p, search) {
  if (method !== 'GET' && method !== 'HEAD') return [423, { error: 'read only in this test' }];
  if (ANSWERS[p + search]) return [200, ANSWERS[p + search]];
  return ANSWERS[p] ? [200, ANSWERS[p]] : null;
}
const STREAMS = new Set(['/api/v2/events/stream']);

// ---------- the views ----------
// needs: the answers that carry a view's plants; a view is read only once each one is served and the requests are quiet
const VIEWS = [
  { key: 'overview', hash: '#/overview', needs: ['/api/v2/overview', '/api/v2/counts'] },
  { key: 'tasks', hash: '#/tasks', needs: ['/api/tasks'] },
  { key: 'task', hash: `#/tasks/${TASK}`, needs: [`/api/tasks/${TASK}`] },
  { key: 'inbox', hash: '#/inbox', needs: ['/api/v2/needs-you'] },
  { key: 'health', hash: '#/health', needs: ['/api/v2/health', '/api/v2/guard'] },
  { key: 'modes', hash: '#/modes', needs: ['/api/v2/modes'] },
];
const READ = `new Promise((done) => requestAnimationFrame(() => {
  const attrs = [], fields = [], hrefs = [];
  for (const el of document.querySelectorAll('*')) {
    if (el.closest('head')) continue;
    for (const a of el.attributes) if (/^(title|aria-label|alt|href|value|placeholder|data-.+)$/i.test(a.name)) attrs.push(a.value);
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && typeof el.value === 'string') fields.push(el.value);
    if (el.tagName === 'A' && el.hasAttribute('href')) hrefs.push(el.getAttribute('href'));
  }
  done({ app: !!document.getElementById('root')?.children.length, state: document.documentElement.getAttribute('data-streamer'), title: document.title, text: document.body.innerText + '\\n' + document.body.textContent, attrs: attrs.join('\\n'), fields: fields.join('\\n'), hrefs });
}))`;

// ---------- headless Edge, its own launcher ----------
async function launchEdge(profile) {
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', '--no-pings', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const until = Date.now() + 30000;
  let lines = null;
  while (Date.now() < until && !exited) {
    try { lines = fs.readFileSync(portFile, 'utf8').split(/\r?\n/); if (lines[0] && lines[1]) break; } catch { /* not yet */ }
    await sleep(100);
  }
  const stop = () => { if (!exited && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); };
  if (!lines?.[0] || !lines?.[1]) { stop(); throw new Error('Edge did not open its DevTools port'); }
  const ws = new WebSocket(`ws://127.0.0.1:${Number(lines[0])}${lines[1]}`);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('the DevTools socket did not open')); });
  let id = 0;
  const pending = new Map(), listeners = new Set();
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'protocol error')) : p.resolve(m.result); return; }
    if (m.method) for (const l of [...listeners]) if (l.method === m.method) { try { l.fn(m.params, m.sessionId); } catch { /* a listener error stops nothing */ } }
  };
  const cdp = {
    send(method, params = {}, sessionId) {
      const n = ++id;
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { pending.delete(n); reject(new Error(`${method} timed out`)); }, 30000);
        pending.set(n, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      });
    },
    on(method, fn) { const l = { method, fn }; listeners.add(l); return () => listeners.delete(l); },
  };
  async function close() {
    await cdp.send('Browser.close').catch(() => {});
    try { ws.close(); } catch { /* closed */ }
    const end = Date.now() + 5000;
    while (!exited && Date.now() < end) await sleep(100);
    stop();   // this test's own child, by its pid, if Browser.close did not end it
  }
  return { cdp, close };
}

// ---------- the build and the server ----------
const until = Date.now() + 10 * 60 * 1000;
while (os.freemem() < 5 * GB) { if (Date.now() > until) skip(`${(os.freemem() / GB).toFixed(1)} GB of RAM free after 10 minutes, under 5 GB`); await sleep(5000); }
let APP = REUSE;
if (REUSE) {
  if (!fs.existsSync(path.join(REUSE, 'index.html'))) { console.log('FAIL  --app: no index.html there'); process.exit(1); }
} else {
  const out = arg('--tmp') ? path.resolve(arg('--tmp')) : path.join(SCRATCH, 'app');
  const rel = path.relative(ROOT, out);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.log('FAIL  --tmp must be outside the repo, never dashboard/app'); process.exit(2); }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [VITE, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: APP_SRC, encoding: 'utf8', windowsHide: true, timeout: 170000 });
  if (r.status !== 0 || !fs.existsSync(path.join(out, 'index.html'))) { console.log(`FAIL  build: vite exited ${r.status}`); process.exit(1); }
  APP = out;
  info(`built the dashboard in ${Math.round((Date.now() - t0) / 1000)} s`);
}

const TOKEN = ['made', 'up', 'token', process.pid].join('-');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
const stats = {};
let cur = 'boot';
const st = () => (stats[cur] ||= { api: 0, words: 0, missing: new Set(), served: new Set(), inflight: 0, last: Date.now(), blocked: 0 });
const open = new Set();
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  if (p.startsWith('/api/')) {
    const s = st();
    s.api++; s.last = Date.now();
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (p === R.ROUTE) { s.words++; return json(200, { words: SERVED }); }
    if (STREAMS.has(p)) { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': ok\n\n'); open.add(res); res.on('close', () => open.delete(res)); return; }
    s.inflight++;
    res.on('close', () => { s.inflight--; s.last = Date.now(); });
    const a = answer(req.method, p, url.search);
    if (!a) { s.missing.add(p); return json(200, {}); }
    s.served.add(p);
    return json(a[0], a[1]);
  }
  const rel = p === '/app/' || p === '/app/index.html' ? 'index.html' : decodeURIComponent(p.replace(/^\/app\//, ''));
  const file = path.join(APP, rel);
  if (!file.startsWith(APP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  if (rel === 'index.html') { res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(file, 'utf8').replace('__HQ_TOKEN__', TOKEN)); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT_ARG, '127.0.0.1', r));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}/`;

async function render(edge, on) {
  const { targetId } = await edge.cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await edge.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => edge.cdp.send(m, p, sessionId);
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('page script failed');
    return r.result.value;
  };
  const waitFor = async (expr, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expr).catch(() => false)) return true; await sleep(100); } return false; };
  const offPause = edge.cdp.on('Fetch.requestPaused', (p, sid) => {
    if (sid !== sessionId) return;
    let local = false;
    try { const u = new URL(p.request.url); local = u.hostname === '127.0.0.1' && u.port === String(PORT); } catch { /* not a url */ }
    if (local) send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    else { st().blocked++; send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {}); }
  });
  const out = {};
  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    // a clean store per view, the flag before the app runs, every remembered disclosure open (the kit Disclosure's
    // 'hq-disclosure:' keys, so Health's More checks shows Guard, Resources and Disk), and the page clock held at CLOCK
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.clear(); sessionStorage.clear(); ${on ? "localStorage.setItem('hq-streamer', 'on');" : ''}
      const D = Date, T = ${CLOCK};
      globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (k) { return typeof k === 'string' && k.startsWith('hq-disclosure:') ? '1' : get.call(this, k); };
    } catch (e) {}` });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    for (const v of VIEWS) {
      cur = `${on ? 'on' : 'off'}:${v.key}`;
      const s = st();
      await new Promise((resolve) => {
        const t = setTimeout(() => { offLoad(); resolve(); }, 20000);
        const offLoad = edge.cdp.on('Page.loadEventFired', (_p, sid) => { if (sid === sessionId) { clearTimeout(t); offLoad(); resolve(); } });
        send('Page.navigate', { url: `${BASE}app/?view=${v.key}${v.hash}` }).catch(() => {});
      });
      if (on) await waitFor(`document.documentElement.getAttribute('data-streamer') !== 'loading'`, 10000);
      const unserved = () => v.needs.filter((p) => !s.served.has(p));
      const end = Date.now() + 15000;
      while (Date.now() < end && !(!unserved().length && s.inflight === 0 && Date.now() - s.last >= 800)) await sleep(100);
      await sleep(400);
      out[v.key] = { ...(await ev(READ)), needs: v.needs.length, unserved: unserved() };
    }
  } finally {
    offPause();
    await edge.cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
  return out;
}

// ---------- the checks ----------
const sources = (r) => [['text', r.text], ['title', r.title], ['attributes', r.attrs], ['fields', r.fields]];
const TASK_HREF = /^#\/tasks\/\d{8}-\d{4}-[0-9a-f]{4}(\/\d+)?([?#].*)?$/;
const WORKER_LABEL = /\bRun slot \d+(?!\d)/;
// where the page shows a worker as a whole label: a task's lanes and pills, the Guard card's rows. A Needs you card
// names its worker through dashboard/lib/vm/plain-title.js plainSeat, which keeps a Run slot label whole, so the card reads
// "Question from Run slot N" there (checked on its own below)
const WORKER_VIEWS = ['task', 'health'];
function onChecks(Rd, mode) {
  for (const v of VIEWS) {
    const r = Rd[v.key];
    check(`${v.key}: the app drew the view`, r.app, (`${r.title}\n${r.text}`.match(/ERR_[A-Z_]+/) || ['no app'])[0]);
    check(`${v.key}: html[data-streamer="on"] (the words loaded)`, r.state === 'on', `data-streamer is ${r.state}`);
    check(`${v.key}: its ${r.needs} answer(s) were served before the read`, !r.unserved.length, `not served: ${r.unserved.join(' ')}`);
    for (const [src, hay] of sources(r)) {
      const hits = hitsIn(hay);
      check(`${v.key}: no planted value in ${src}`, !hits.length, hits.join(', '));
    }
    const em = sources(r).filter(([, h]) => EMAIL_SHAPE.test(h)).map(([s]) => s);
    check(`${v.key}: no email shape`, !em.length, `in ${em.join(', ')}`);
    const links = r.hrefs.filter((h) => h.startsWith('#/tasks/'));
    if (links.length) check(`${v.key}: ${links.length} #/tasks/<id> link(s) keep their shape`, links.every((h) => TASK_HREF.test(h)), `${links.filter((h) => !TASK_HREF.test(h)).length} changed`);
  }
  for (const key of WORKER_VIEWS) check(`${key}: workers read Run slot N`, WORKER_LABEL.test(`${Rd[key].text}\n${Rd[key].attrs}`), `${mode} render`);
  check('inbox: the question card names its worker by the whole label (Question from Run slot N)', /\bQuestion from Run slot \d+(?!\d)/.test(Rd.inbox.text), `${mode} render`);
  check('health: the orgs of the Guard card\'s spend read Org A and Org B', /\bOrg A\b/.test(Rd.health.text) && /\bOrg B\b/.test(Rd.health.text), `${mode} render`);
  check(`tasks: #/tasks/${TASK} opens the planted task`, Rd.tasks.hrefs.includes(`#/tasks/${TASK}`), `${mode} render`);
}
// a kept value as a whole token: never the tail of a larger number or of a running clock
const seen = (r, x) => new RegExp(`(?<![\\d.,:])${esc(x)}(?![\\d])`).test(`${r.text}\n${r.attrs}`);
// what the answers carry that must read the same in both renders, by kind (the values these answers put on the page at
// 1440 px); a kind passes when the off render shows at least one and the on render shows each one the off render shows,
// on the same view
const KEPT = {
  money: ['$4.10', '$0.85', '$20.00', '$2.50'],
  duration: ['47 min'],
  verdict: ['Pass', 'Needs work', 'Fail', '(round 1)', '(round 2)'],
  count: ['1 of 3', '3 parts', '9.6 GB', '12 items', '3 need you', '1 change'],
  state: ['Landing', 'Landed', 'Queued', 'Failed', 'Running', 'Done', 'Night'],
};
function keptChecks(onR, offR) {
  for (const [kind, vals] of Object.entries(KEPT)) {
    let shown = 0;
    const lost = [];
    for (const v of VIEWS) vals.forEach((x, i) => { if (seen(offR[v.key], x)) { shown++; if (!seen(onR[v.key], x)) lost.push(`${v.key} ${kind} #${i + 1}`); } });
    check(`${kind}: the ${shown} planted ${kind} value(s) the off render shows read the same with streamer mode on`, shown > 0 && !lost.length, shown ? `changed: ${lost.join(', ')}` : 'none reached the page');
  }
}
function offChecks(offR) {
  for (const v of VIEWS) {
    const r = offR[v.key], s = stats[`off:${v.key}`];
    check(`${v.key} off: the app drew the view`, r.app, (`${r.title}\n${r.text}`.match(/ERR_[A-Z_]+/) || ['no app'])[0]);
    const shown = hitsIn(`${r.text}\n${r.attrs}`).length;
    check(`${v.key} off: planted values show (${shown}) and no data-streamer`, shown > 0 && r.state === null, `data-streamer ${r.state}`);
    check(`${v.key} off: no words request`, s.words === 0, `${s.words} request(s)`);
  }
  for (const key of [...WORKER_VIEWS, 'inbox']) check(`${key} off: a planted worker id shows where the on render shows a Run slot label`, PLANTED.filter((n) => /^(?:workers|unknown worker) /.test(n.id)).some((n) => n.f.some((x) => lc(`${offR[key].text}\n${offR[key].attrs}`).includes(x))));
  check('health off: the planted org ids show on the Guard card', WORDS.orgs.every((o) => lc(offR.health.text).includes(lc(o))));
}
// the guard hold is a question the guard raised (details.source permission_denials): the page classes it by that field
// (dashboard/lib/vm/inbox.js opsSectionOf), so the swap the page applies to the answer must keep it
function guardClass() {
  const before = opsSectionOf(NEEDS.hold);
  const swapped = SM.createStreamer({ words: SERVED }).swapAnswer(NEEDS_ANSWER);
  const after = opsSectionOf(swapped?.items?.[2]);
  check(`inbox: the guard hold keeps its class (${before}) through the swap the page applies`, before === 'guardDenials' && after === before, `class after the swap: ${after}`);
}

let edge = null, code = 0;
try {
  check(`the served words come from buildWords on the made-up config (${SERVED.projects.length} project words, ${SERVED.paths.length} folders, ${SERVED.owner.length} owner words, no other list)`,
    Object.keys(SERVED).join() === 'projects,paths,owner,groups' && SERVED.groups.project.length === MADE_UP.projects.length && SERVED.owner.length === 2);
  edge = await launchEdge(path.join(SCRATCH, 'profile'));
  const version = (await edge.cdp.send('Browser.getVersion'))?.product || 'unknown';
  info(`${version}, server on 127.0.0.1:${PORT}`);
  const onR = OFF ? null : await render(edge, true);
  const offR = await render(edge, false);
  if (DUMP) { fs.mkdirSync(DUMP, { recursive: true }); fs.writeFileSync(path.join(DUMP, 'reads.json'), JSON.stringify({ on: onR, off: offR }, null, 1)); info('wrote the reads to --dump'); }
  if (OFF) info('--off: the off render is judged with the on checks; it must fail');
  onChecks(OFF ? offR : onR, OFF ? 'off' : 'on');
  if (!OFF) { keptChecks(onR, offR); offChecks(offR); guardClass(); }
  for (const [k, s] of Object.entries(stats)) if (k !== 'boot') info(`${k}: ${s.served.size} /api/ path(s) served, ${s.missing.size} with no made-up answer (${[...s.missing].join(' ') || 'none'}), ${s.blocked} outside request(s) blocked`);
} catch (e) {
  check('the suite ran to its end', false, e?.message || e);
} finally {
  for (const r of open) { try { r.destroy(); } catch { /* gone */ } }
  if (edge) await edge.close().catch(() => {});
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  if (KEEP) info('kept the scratch folder');
  else for (let i = 0; i < 5; i++) { try { fs.rmSync(SCRATCH, { recursive: true, force: true }); break; } catch { await sleep(500); } }
  code = fail ? 1 : 0;
}
console.log(`\nstreamer-mode: ${pass} passed, ${fail} failed`);
process.exit(code);
