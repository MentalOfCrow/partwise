#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Overview's "Weekly reserve" table: its row model, dashboard/app-src/src/lib/reserve.ts, loaded from its source with
// the types stripped (node:module stripTypeScriptTypes; its two runtime imports, dashboard/lib/reserve-rule.js and
// dashboard/lib/time.js, are the real files), driven through the real client (dashboard/lib/api.js createApi, its
// reserve and setReserve adapters) over a stand-in fetch that gives stubbed API answers, then the component's source.
//   A  the route's own row: in a scratch state folder, GET /api/v2/reserve (tools/lib/api/reserve.mjs, called in
//      process) gives a row with every key the stubs below carry; a fresh state is off (reserve off, no floors, pick
//      last off) and shows as a row with no weekly reading yet, three blank boxes and the words for that; a setting the
//      route saved reads back as the three boxes; the route's own refusals read as plain words
//   B  load: one GET through the reserve adapter; one row per id; the week bar (74 blue, 75 and 94 amber, 95 red), the
//      reset in the owner's own time (time.js localDay), the chip from the rule's chipWords over the numbers (never the
//      server's chip text), its tone and title, the switches, the three boxes, a row with no reading still shown
//   C  the three-box mapping: rows for 3, 2 and 1 days in any order are boxes; none are blank boxes; any other floors are
//      text with the partwise reserve command that changes them; the boxes save as those three rows, sorted
//   D  every validation message: fill in all three, whole numbers (letters, a decimal, 91, a minus), the shrink note
//      (the nearer box marked), each with no body, so that row does not save; a switch alone never sticks on floors
//      saved elsewhere; off with all boxes empty keeps none; margin and reading age go back as saved
//   E  edit, tint, save, undo, reload: a changed row is tinted; Save sends one POST per changed row that passes its
//      checks (the path, the body, nothing for a row with a note), shows "Saved" on one and the API's refusal in plain
//      words on the other, keeps the refused draft, drops the saved one, then reloads from GET; Undo puts every row back
//   F  the GET answer under streamer mode (the client's gate on, its words from the stand-in words route): every number,
//      switch and time comes through, so each row shows the same week, reset, chip and boxes as with it off; a planted
//      name in the label and the server's own line and chip text never show; a save is refused in the client (no POST
//      leaves) and the row says so in plain words
//   G  the component and its place: components/ReserveTable.tsx renders the model's words (never the answer's chip or
//      line) in the six columns, holds no copy of the rule, stacks rows as cards under 640 px, sits in the Overview
//      right after the runs card, has no Pick last column, switch or line (one sign-in), and no file of this part holds
//      a hex colour, the vendor word or a non-ASCII character
// Made-up values only; the example floors of the docs are not used here. Scratch: tests/lib/scratch.mjs (its base is
// HQ_TEST_SCRATCH_BASE when set, else the temp folder), removed at exit unless --keep; HQ_ENV is its state folder, set
// before anything loads; every other HQ variable and the CLI's config folder variable are dropped. No server, no port,
// no network, no browser, nothing paid.
//
//   node tests/ui/reserve-table.mjs [--keep]
//
// Prints PASS or FAIL per check and "reserve-table: <n> passed, <m> failed"; exit 0 only with no FAIL. Without
// stripTypeScriptTypes (Node before 22.13) it prints one SKIP line and exits 0.
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';

const SCRATCH_BASE = process.env.HQ_TEST_SCRATCH_BASE;
const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ|HQ_.*|NODE_ENV)$/i.test(k) || k === CFG_VAR) delete process.env[k];
if (SCRATCH_BASE) process.env.HQ_TEST_SCRATCH_BASE = SCRATCH_BASE;   // only where the scratch folder goes
const strip = nodeModule.stripTypeScriptTypes;
if (typeof strip !== 'function') { console.log('SKIP  reserve-table  (this Node has no stripTypeScriptTypes: Node 22.13 or later runs it)'); process.exit(0); }

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC = path.join(ROOT, 'dashboard', 'app-src', 'src');
const at = (...p) => pathToFileURL(path.join(ROOT, ...p)).href;
const { scratchDir } = await import(at('tests', 'lib', 'scratch.mjs'));
const SCRATCH = scratchDir('reserve-table');
const STATE = path.join(SCRATCH, 'state');
for (const d of ['runtime', 'tasks']) fs.mkdirSync(path.join(STATE, d), { recursive: true });
Object.assign(process.env, { HQ_ENV: STATE, HQ_REAL_ENV: ROOT, HQ_DISPATCH: '0' });

// ---------- harness ----------
let pass = 0, fail = 0;
const json = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail !== '' ? `  (${String(detail).slice(0, 900)})` : ''}`);
  return !!ok;
}
async function section(name, fn) {
  console.log(`\n# ${name}`);
  try { await fn(); } catch (e) { check(`${name}: ran to its end`, false, String(e?.stack || e).split('\n').slice(0, 6).join(' | ')); }
}
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
// plain words: no key, id, path, JSON or route shape
const PLAIN = (s) => typeof s === 'string' && s.length > 0 && !/[{}[\]"<>=_]|\b[a-z]+[A-Z]\w*\b|\.json\b|\/api\//.test(s) && /^[\x20-\x7e]+$/.test(s);

// ---------- the modules ----------
const RULE = await import(at('dashboard', 'lib', 'reserve-rule.js'));
const TIME = await import(at('dashboard', 'lib', 'time.js'));
const API = await import(at('dashboard', 'lib', 'api.js'));
const C = await import(at('tools', 'lib', 'config.mjs'));
const W = await import(at('tools', 'lib', 'weekly-reserve.mjs'));
const ROUTE = await import(at('tools', 'lib', 'api', 'reserve.mjs'));
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
if (!C.IS_SCRATCH || !inside(C.policyPath(), STATE)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }

// lib/reserve.ts from its source: types stripped, its relative imports pointed at the real files
const TS_FILE = path.join(SRC, 'lib', 'reserve.ts');
let R = null;
{
  const warn = process.emitWarning;
  process.emitWarning = () => {};   // stripTypeScriptTypes may still be marked experimental
  try {
    const js = strip(fs.readFileSync(TS_FILE, 'utf8'));
    const specs = [];
    const out = js.replace(/^(\s*(?:import|export)\b[^;]*?\bfrom\s*)(['"])([^'"]+)\2/gm, (m, head, q, spec) => {
      specs.push(spec);
      if (!spec.startsWith('.')) throw new Error(`lib/reserve.ts imports ${spec} at run time; only the shared rule and the time helpers are expected`);
      return `${head}'${pathToFileURL(path.resolve(path.dirname(TS_FILE), spec)).href}'`;
    });
    if (/\bimport\s*\(|\brequire\s*\(/.test(out)) throw new Error('lib/reserve.ts has a dynamic import');
    check('lib/reserve.ts loads from its source with the types stripped; its only runtime imports are reserve-rule.js and time.js',
      specs.length === 2 && specs.some((s) => s.endsWith('/lib/reserve-rule.js')) && specs.some((s) => s.endsWith('/lib/time.js')), json(specs));
    const mod = path.join(SCRATCH, 'reserve.mjs');
    fs.writeFileSync(mod, out);
    R = await import(pathToFileURL(mod).href);
  } catch (e) { check('lib/reserve.ts loads from its source with the types stripped', false, e?.stack || e); }
  finally { process.emitWarning = warn; }
}
if (!R) { console.log(`\nreserve-table: ${pass} passed, ${fail} failed`); process.exit(1); }

// ---------- the stand-in server: stubbed answers through the real client ----------
const T0 = Date.now();
const RESET = T0 + 3 * DAY + 5 * HOUR;   // daysLeft 4: each row's floor today is its 3-day row
const READ_AT = iso(T0 - 4 * MIN);
const FL = (d3, d2, d1) => [{ daysBeforeReset: 1, keepLeftPct: d1 }, { daysBeforeReset: 2, keepLeftPct: d2 }, { daysBeforeReset: 3, keepLeftPct: d3 }];
const SET = (enabled, floors, startMarginPct = 4, staleMinutes = 45) => ({ enabled, floors, startMarginPct, staleMinutes });
// a row as GET /api/v2/reserve sends it (weekly-reserve.mjs reserveView); A checks these keys against the route's own
function stubRow(o) {
  const r = {
    id: 'seat-a', label: 'Seat A', on: false, settings: null, lastResort: false, reading: 'ok', usedPct: 40, leftPct: 60,
    resetAt: iso(RESET), readingAt: READ_AT, stale: false, daysLeft: 4, floorPct: null, next: null, held: false, until: null,
    line: '', chip: 'server chip words', ...o,
  };
  return r;
}
function answerOf(rows) { return { now: iso(T0), limits: RULE.RESERVE_LIMITS, rows }; }
// a stand-in fetch for createApi: GET /api/v2/reserve gives answer(); POST /api/v2/reserve/<id> gives post(id, body) as
// [status, body]; the words route gives words; every request is logged
function server({ answer, post = () => [200, {}], words = null }) {
  const log = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url, 'http://127.0.0.1');
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    log.push({ method, path: u.pathname, body });
    const out = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === API.STREAMER_WORDS_PATH) return out(200, { words: words || {} });
    if (method === 'GET' && u.pathname === '/api/v2/reserve') return out(200, answer());
    const m = /^\/api\/v2\/reserve\/([^/]+)$/.exec(u.pathname);
    if (method === 'POST' && m) { const [s, b] = post(decodeURIComponent(m[1]), body); return out(s, b); }
    return out(404, { error: `no route ${method} ${u.pathname}` });
  };
  return { fetch, log };
}
const storeOf = (flag) => { const m = new Map(flag ? [[API.STREAMER_FLAG, flag]] : []); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const clientOf = (srv, streamer = false) => API.createApi({ fetch: srv.fetch, token: 'made-up-token', live: false, storage: storeOf(streamer ? 'on' : null), session: storeOf(null) });
const row = (snap, id) => snap.rows.find((x) => x.base.id === id);

// =====================================================================
await section('A. the route\'s own row, its defaults and its refusals', async () => {
  W._internals.reset();
  const res = {};
  const send = (r, status, obj) => { r.status = status; r.body = obj; return true; };
  const call = async (method, url, body = null) => {
    const out = {};
    await ROUTE.handle({ method, headers: {} }, out, body, { url, query: new URLSearchParams(), port: 0, log: () => {}, send, getData: async () => ({}) });
    return out;
  };
  Object.assign(res, await call('GET', '/api/v2/reserve'));
  const real = res.body?.rows?.[0];
  check('GET /api/v2/reserve in a fresh scratch state: 200, one row', res.status === 200 && Array.isArray(res.body?.rows) && res.body.rows.length === 1, json(res));
  const stubKeys = Object.keys(stubRow({})).sort(), realKeys = Object.keys(real || {}).sort();
  check('the stubbed rows carry exactly the keys of the route\'s own row', json(stubKeys) === json(realKeys), `stub ${json(stubKeys)} route ${json(realKeys)}`);
  check('defaults are off: reserve off, no setting, pick last off, nothing held', real?.on === false && real.settings === null && real.lastResort === false && real.held === false, json(real));
  const base = R.rowBase(real);
  const st = R.rowState(base, null);
  const v = R.rowView(base);
  check('the fresh row shows: switches off, three blank boxes, nothing changed', base?.mode === 'blank' && st.view.reserveOn === false && st.view.lastResort === false && json(st.view.boxes) === json({ d3: '', d2: '', d1: '' }) && !st.changed.any, json({ base, st }));
  check('a row with no weekly reading yet still shows, with plain words for that', v.week === null && v.weekText === R.NO_READING && v.reset === R.NO_RESET && v.emptyLine === R.EMPTY_READING_LINE && v.chip.word === 'reserve off', json(v));
  check('its name is the route\'s label for the one sign-in', v.name === W.LABELS[real?.id] && typeof v.name === 'string' && v.name.length > 0, json(v.name));

  // a setting the route saved reads back as the three boxes
  const id = real.id;
  const body = R.rowState(base, { reserveOn: true, d3: '30', d2: '10', d1: '2' }).payload;
  check('turning it on with three boxes builds one body: the whole setting, margin and reading age at their defaults', json(body) === json({ reserve: { enabled: true, floors: FL(30, 10, 2), startMarginPct: RULE.RESERVE_LIMITS.marginDefault, staleMinutes: RULE.RESERVE_LIMITS.staleDefault } }), json(body));
  const saved = await call('POST', `/api/v2/reserve/${id}`, body);
  check('the route takes that body: 200, reserve changed', saved.status === 200 && json(saved.body?.changed) === json(['reserve']), json(saved));
  const again = await call('GET', '/api/v2/reserve');
  const b2 = R.rowBase(again.body.rows[0]);
  check('read back, the saved floors are the three boxes (30, 10, 2) with the reserve on', b2.mode === 'boxes' && json(b2.boxes) === json({ d3: '30', d2: '10', d1: '2' }) && b2.reserveOn === true, json(b2));
  const off = R.rowState(b2, { reserveOn: false }).payload;
  const back = await call('POST', `/api/v2/reserve/${id}`, off);
  check('the Reserve switch alone saves it off again, floors kept', back.status === 200 && back.body.row.on === false && json(back.body.row.settings.floors) === json(FL(30, 10, 2)), json(back));

  // the route's own refusals, as the client hands them to the table: each in plain words
  const cases = [
    ['an id the reserve is not kept for', 'POST', '/api/v2/reserve/seat-b', { lastResort: true }, 'Partwise keeps no weekly reserve for this sign-in'],
    ['a body that is not one object', 'POST', `/api/v2/reserve/${id}`, null, 'Partwise could not read the change'],
    ['an unknown key', 'POST', `/api/v2/reserve/${id}`, { lastResort: true, colour: 'red' }, 'Partwise could not read the change'],
    ['no key at all', 'POST', `/api/v2/reserve/${id}`, {}, 'there was nothing to save'],
    ['a lastResort that is not true or false (this page sends none: it has no Pick last switch), in general words', 'POST', `/api/v2/reserve/${id}`, { lastResort: 'yes' }, 'Partwise refused the change'],
    ['a reserve that is not an object', 'POST', `/api/v2/reserve/${id}`, { reserve: 'on' }, 'the reserve setting was not complete'],
    ['a switch that is not true or false', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: 'yes', floors: [] } }, 'the reserve switch must be on or off'],
    ['floors that are not a list', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: 'some' } }, 'the floors were not complete'],
    ['a floor row that is not an object', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [7] } }, 'the floors were not complete'],
    ['eight rows', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: Array.from({ length: 8 }, (_, i) => ({ daysBeforeReset: (i % 7) + 1, keepLeftPct: 1 })) } }, `at most ${RULE.RESERVE_LIMITS.maxRows} floor rows`],
    ['a day out of range', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [{ daysBeforeReset: 9, keepLeftPct: 1 }] } }, 'the days before the reset must be 1 to 7'],
    ['a floor out of range', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [{ daysBeforeReset: 2, keepLeftPct: 95 }] } }, 'use whole numbers from 0 to 90'],
    ['two rows for one day', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [{ daysBeforeReset: 2, keepLeftPct: 5 }, { daysBeforeReset: 2, keepLeftPct: 6 }] } }, 'two floors are for the same day'],
    ['a start margin out of range', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [], startMarginPct: 40 } }, 'the start margin must be 0 to 20 percent'],
    ['a reading age out of range', 'POST', `/api/v2/reserve/${id}`, { reserve: { enabled: true, floors: [], staleMinutes: 2 } }, 'the reading age limit must be 5 to 1440 minutes'],
  ];
  for (const [what, method, url, b, want] of cases) {
    const r = await call(method, url, b);
    const words = R.refusalWords(new API.ApiError(r.body?.error || '', { status: r.status, body: r.body }), r.status);
    check(`refusal, ${what} (${r.status}): "${words}"`, r.status >= 400 && words === want && PLAIN(words), `${r.status} -> ${words}`);
  }
  // the settings file that cannot be read: the route refuses with 503 and the table says so
  fs.writeFileSync(C.policyPath(), '{ not json');
  W._internals.dropCache();
  const r503 = await call('POST', `/api/v2/reserve/${id}`, { lastResort: true });
  const w503 = R.refusalWords(new API.ApiError(r503.body?.error || '', { status: r503.status }), r503.status);
  check(`refusal, a settings file that cannot be read (${r503.status}): "${w503}"`, r503.status === 503 && w503 === 'Partwise could not read or write its settings file, so nothing changed', `${r503.status} ${json(r503.body)}`);
  fs.rmSync(C.policyPath(), { force: true });
  W._internals.reset();
  // the access refusals and a call that never got an answer
  const other = [
    [new API.AuthError('missing or bad X-HQ-Token', { status: 401 }), 401, 'this page is no longer signed in to Partwise: reload it'],
    [new API.AuthError('bad origin', { status: 403 }), 403, 'Partwise takes this change only from its own page'],
    [new API.NetworkError('POST /api/v2/reserve/main: fetch failed', { route: 'POST /api/v2/reserve/main' }), 0, 'Partwise did not answer'],
    [new API.ApiError('the answer is not JSON', { status: 502 }), 502, 'Partwise hit a problem and saved nothing'],
    [new API.ApiError(API.STREAMER_REFUSAL, { status: API.STREAMER_REFUSAL_STATUS }), API.STREAMER_REFUSAL_STATUS, API.STREAMER_REFUSAL.replace(/\.$/, '')],
  ];
  for (const [e, s, want] of other) {
    const words = R.refusalWords(e, s);
    check(`refusal, ${e.name} ${s}: "${words}"`, words === want && PLAIN(words), words);
  }
});

// =====================================================================
await section('B. load: the row as the table shows it', async () => {
  const floors = FL(30, 10, 2);
  const held = RULE.holdLine({ leftPct: 8, floorPct: 30, marginPct: 4, until: TIME.localClock(RESET - 2 * DAY) });
  const rows = [
    stubRow({ id: 'seat-a', label: 'Seat A', on: true, settings: SET(true, floors), usedPct: 92, leftPct: 8, floorPct: 30, held: true, until: iso(RESET - 2 * DAY), line: held, next: { at: iso(RESET - 2 * DAY), floorPct: 10, words: TIME.localClock(RESET - 2 * DAY) } }),
    stubRow({ id: 'seat-b', label: 'Seat B', usedPct: 74.4 }),
    stubRow({ id: 'seat-c', label: 'Seat C', reading: 'missing', usedPct: null, leftPct: null, resetAt: null, readingAt: null, stale: true, daysLeft: null }),
  ];
  const srv = server({ answer: () => answerOf(rows) });
  const T = R.createReserveTable(clientOf(srv));
  check('before the first answer the table is loading, with no rows', T.get().status === 'loading' && T.get().rows.length === 0);
  await T.load();
  const s = T.get();
  check('load: one GET /api/v2/reserve through the reserve adapter', srv.log.length === 1 && srv.log[0].method === 'GET' && srv.log[0].path === '/api/v2/reserve', json(srv.log));
  check('one row per id the answer lists, in its order', s.status === 'ready' && json(s.rows.map((x) => x.base.id)) === json(['seat-a', 'seat-b', 'seat-c']), json(s.rows.map((x) => x.base.id)));
  const a = row(s, 'seat-a'), b = row(s, 'seat-b'), c = row(s, 'seat-c');
  check('week used: 92 shows 92% in amber; 74.4 shows 74% in blue', a.view.weekText === '92%' && a.view.tone === 'warn' && b.view.weekText === '74%' && b.view.tone === 'you', json([a.view, b.view]));
  const tones = [74, 75, 94, 95, 100, 74.6, 94.6].map((p) => R.barTone(p));
  check('the bar: 74 blue, 75 amber, 94 amber, 95 red, 100 red; 74.6 shows 75 (amber), 94.6 shows 95 (red)', json(tones) === json(['you', 'warn', 'warn', 'bad', 'bad', 'warn', 'bad']), json(tones));
  check('the bar\'s fills are the theme\'s role tokens', json(R.BAR_CLASS) === json({ you: 'bg-you', warn: 'bg-warnfill', bad: 'bg-bad' }));
  const css = read('dashboard', 'app-src', 'src', 'index.css');
  check('those are role colours of the theme (--color-you, --color-warnfill, --color-bad)', ['--color-you: var(--you)', '--color-warnfill: var(--warnfill)', '--color-bad: var(--bad)'].every((x) => css.includes(x)));
  check('resets: weekday, date and time in the owner\'s own time, as time.js localDay writes them', a.view.reset === TIME.localDay(iso(RESET)) && /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{2}:\d{2}$/.test(a.view.reset), a.view.reset);
  check('the chip comes from the rule\'s chipWords over the numbers, never the server\'s chip text', a.view.chip.word === 'held, keeps 30%' && b.view.chip.word === 'reserve off' && !s.rows.some((x) => x.view.chip.word === 'server chip words'), json(s.rows.map((x) => x.view.chip)));
  check('a held chip is amber and its title is the hold line, capitalised', a.view.chip.tone === 'warn' && a.view.chip.title === held[0].toUpperCase() + held.slice(1), json(a.view.chip));
  check('the switches and the boxes show the saved setting', a.st.view.reserveOn === true && a.st.view.lastResort === false && a.base.mode === 'boxes' && json(a.st.view.boxes) === json({ d3: '30', d2: '10', d1: '2' }), json(a.st.view));
  check('the row with no reading still shows, with plain words', c.view.week === null && c.view.weekText === 'no reading yet' && c.view.reset === 'not known yet' && c.view.emptyLine === R.EMPTY_READING_LINE && PLAIN(c.view.emptyLine), json(c.view));
  check('a reading that cannot be used says so', R.rowView(R.rowBase(stubRow({ reading: 'bad', usedPct: null, resetAt: null }))).weekText === 'reading not usable');
  check('nothing changed after a load: no tint, no summary, nothing to undo', s.changed === 0 && s.summary === '' && !s.hasEdits && s.rows.every((x) => !x.st.changed.any));

  // the chip for every case
  const chip = (o) => R.chipOf(stubRow(o));
  const cases = [
    [{ on: true, held: true, stale: false, floorPct: 30, usedPct: 90 }, 'held, keeps 30%', 'warn'],
    [{ on: true, held: true, stale: true, floorPct: null, usedPct: null }, 'held, waiting for a reading', 'warn'],
    [{ on: true, held: false, floorPct: 10, usedPct: 40 }, 'open, keeps 10%', 'ok'],
    [{ on: true, held: false, floorPct: null, usedPct: 40 }, 'open', 'neutral'],
    [{ on: false, usedPct: 100, stale: false }, 'out this week', 'bad'],
    [{ on: true, held: false, floorPct: 0, usedPct: 100, stale: false }, 'out this week', 'bad'],
    [{ on: false, usedPct: 60 }, 'reserve off', 'neutral'],
  ];
  for (const [o, word, tone] of cases) { const x = chip(o); check(`chip: "${word}" (${tone}), with a plain title`, x.word === word && x.tone === tone && PLAIN(x.title), json(x)); }
  const stale = chip({ on: true, held: true, stale: true, floorPct: null, usedPct: null, line: 'holds its weekly reserve: no fresh usage reading (no weekly line)' });
  check('a stale hold\'s title is the server\'s line when it is a hold line', stale.title === 'Holds its weekly reserve: no fresh usage reading (no weekly line)', stale.title);

  // a failed first load, and a 404 from a server with no reserve route
  const down = R.createReserveTable({ reserve: async () => { throw new API.NetworkError('GET /api/v2/reserve: fetch failed'); }, setReserve: async () => ({}) });
  await down.load();
  check('a first load that fails: error, in plain words, no rows', down.get().status === 'error' && PLAIN(down.get().error) && !down.get().notInstalled && down.get().rows.length === 0, json(down.get()));
  const old = R.createReserveTable({ reserve: async () => { throw new API.ApiError('no route GET /api/v2/reserve', { status: 404 }); }, setReserve: async () => ({}) });
  await old.load();
  check('a 404 says this server has no weekly reserve yet and to restart it', old.get().status === 'error' && old.get().notInstalled && /restart/i.test(old.get().error) && PLAIN(old.get().error), json(old.get()));
  let n = 0;
  const flaky = R.createReserveTable({ reserve: async () => { if (n++) throw new Error('fetch failed'); return answerOf(rows); }, setReserve: async () => ({}) });
  await flaky.load(); await flaky.load();
  check('a reload that fails keeps the last rows and says the refresh failed', flaky.get().status === 'ready' && flaky.get().refreshFailed && flaky.get().rows.length === 3, json(flaky.get().status));
});

// =====================================================================
await section('C. the three-box mapping', async () => {
  const base = (settings) => R.rowBase(stubRow({ on: !!settings?.enabled, settings }));
  const b1 = base(SET(true, FL(30, 10, 2)));
  check('rows for 3, 2 and 1 days are the three boxes: 3+ days, 2 days, last day', b1.mode === 'boxes' && json(b1.boxes) === json({ d3: '30', d2: '10', d1: '2' }), json(b1));
  const b2 = base(SET(true, [{ daysBeforeReset: 2, keepLeftPct: 10 }, { daysBeforeReset: 3, keepLeftPct: 30 }, { daysBeforeReset: 1, keepLeftPct: 2 }]));
  check('in any order they are the same boxes', b2.mode === 'boxes' && json(b2.boxes) === json(b1.boxes), json(b2));
  const b3 = base(null);
  check('no setting: three blank boxes, reserve off, the setting\'s own defaults for margin and reading age', b3.mode === 'blank' && json(b3.boxes) === json({ d3: '', d2: '', d1: '' }) && !b3.reserveOn && b3.startMarginPct === RULE.RESERVE_LIMITS.marginDefault && b3.staleMinutes === RULE.RESERVE_LIMITS.staleDefault, json(b3));
  check('a setting with no floors: blank boxes too', base(SET(false, [])).mode === 'blank');
  const four = SET(true, [{ daysBeforeReset: 4, keepLeftPct: 35 }, { daysBeforeReset: 2, keepLeftPct: 10 }, { daysBeforeReset: 1, keepLeftPct: 2 }]);
  const b4 = base(four);
  const v4 = R.rowView(b4);
  check('other floors show as text, most days first, with the command that changes them', b4.mode === 'text' && v4.floorsText === '4 days 35%, 2 days 10%, last day 2%' && v4.command === 'partwise reserve seat-a --floors 4:35,2:10,1:2', json(v4));
  const mainText = R.rowView(R.rowBase(stubRow({ id: R.DEFAULT_ID, on: true, settings: SET(true, [{ daysBeforeReset: 5, keepLeftPct: 25 }]) })));
  check('for the default sign-in the command needs no id', mainText.command === 'partwise reserve --floors 5:25', mainText.command);
  check('the command is what partwise reserve takes (its usage line names --floors)', /--floors\b/.test(W.RESERVE_USAGE) && /\[<id>\]/.test(W.RESERVE_USAGE));
  const bad = base({ enabled: true, floors: [{ daysBeforeReset: 3, keepLeftPct: 99 }] });
  check('a bad saved setting reads as off with blank boxes (the rule\'s reserveSettings)', bad.mode === 'blank' && !bad.reserveOn, json(bad));
  const st = R.rowState(b3, { reserveOn: true, d3: '30', d2: '10', d1: '2' });
  check('the boxes save as those three rows, sorted by days before the reset', json(st.payload?.reserve?.floors) === json(FL(30, 10, 2)), json(st.payload));
  const st2 = R.rowState(b1, { d3: ' 035', d2: '10', d1: '2' });
  check('a box read as a number: " 035" is 35', json(st2.payload?.reserve?.floors) === json(FL(35, 10, 2)), json(st2.payload));
  const same = R.rowState(b1, { d3: '030' });
  check('"030" over a saved 30 is no change', !same.changed.any && same.payload === null, json(same.changed));
  const t4 = R.rowState(b4, { d3: '50' });
  check('text floors have no boxes to edit: a box draft changes nothing', !t4.changed.any, json(t4));
});

// =====================================================================
await section('D. every validation message, and a row with one does not save', async () => {
  const b = R.rowBase(stubRow({ on: true, settings: SET(true, FL(30, 10, 2)) }));
  const blank = R.rowBase(stubRow({}));
  const NOTE = (st) => st.note;
  const cases = [
    ['an empty box', b, { d2: '' }, R.NOTE_FILL, { d3: false, d2: true, d1: false }],
    ['the reserve on with no floors', blank, { reserveOn: true }, R.NOTE_FILL, { d3: true, d2: true, d1: true }],
    ['two of three filled', blank, { reserveOn: true, d3: '30', d2: '10' }, R.NOTE_FILL, { d3: false, d2: false, d1: true }],
    ['letters', b, { d2: 'ten' }, R.NOTE_WHOLE, { d3: false, d2: true, d1: false }],
    ['a decimal', b, { d1: '2.5' }, R.NOTE_WHOLE, { d3: false, d2: false, d1: true }],
    ['91', b, { d3: '91' }, R.NOTE_WHOLE, { d3: true, d2: false, d1: false }],
    ['a minus', b, { d1: '-1' }, R.NOTE_WHOLE, { d3: false, d2: false, d1: true }],
    ['a nearer floor above a further one', b, { d2: '40' }, RULE.SHRINK_NOTE, { d3: false, d2: true, d1: false }],
    ['the last day above 2 days', b, { d1: '15' }, RULE.SHRINK_NOTE, { d3: false, d2: false, d1: true }],
  ];
  check('the notes: fill in all three floors, use whole numbers from 0 to 90, and the rule\'s own shrink note', R.NOTE_FILL === 'fill in all three floors' && R.NOTE_WHOLE === 'use whole numbers from 0 to 90' && R.NOTE_SHRINK === RULE.SHRINK_NOTE && RULE.SHRINK_NOTE === 'floors should shrink toward the reset');
  for (const [what, base, draft, want, bad] of cases) {
    const st = R.rowState(base, draft);
    check(`${what}: "${want}", the right box marked, no body`, st.changed.any && NOTE(st) === want && json(st.bad) === json(bad) && st.payload === null, json(st));
  }
  const ok = R.rowState(b, { d3: '45', d2: '12', d1: '0' });
  check('a good edit has no note and one body: the reserve as shown, margin and reading age as saved', ok.note === null && json(ok.payload) === json({ reserve: { enabled: true, floors: FL(45, 12, 0), startMarginPct: 4, staleMinutes: 45 } }), json(ok));
  const equal = R.rowState(b, { d3: '10', d2: '10', d1: '10' });
  check('equal floors do not grow toward the reset: they save', equal.note === null && !!equal.payload, json(equal));
  const offEmpty = R.rowState(b, { reserveOn: false, d3: '', d2: '', d1: '' });
  check('switched off with every box empty: it saves off with no floors', offEmpty.note === null && json(offEmpty.payload) === json({ reserve: { enabled: false, floors: [], startMarginPct: 4, staleMinutes: 45 } }), json(offEmpty));
  const grows = R.rowBase(stubRow({ on: true, settings: SET(true, FL(5, 10, 20)) }));
  const sw = R.rowState(grows, { reserveOn: false });
  check('floors saved elsewhere that grow toward the reset: the switch alone still saves (only an edit is held to the note)', sw.note === null && json(sw.payload) === json({ reserve: { enabled: false, floors: FL(5, 10, 20), startMarginPct: 4, staleMinutes: 45 } }), json(sw));
  const pick = R.rowState(b, { lastResort: true });
  check('Pick last alone sends lastResort only', json(pick.payload) === json({ lastResort: true }), json(pick.payload));
  const both = R.rowState(b, { lastResort: true, d1: '9', d2: '1' });
  check('a row with a note sends nothing, Pick last included', both.note === RULE.SHRINK_NOTE && both.payload === null, json(both));
  check('the checks call the shared rule: reserve.ts names checkReserve, floorsFromBoxes, threeBoxes and shrinkNote, and holds no limit number of its own',
    ['checkReserve', 'floorsFromBoxes', 'threeBoxes', 'shrinkNote'].every((f) => new RegExp(`RULE\\.${f}\\(`).test(read('dashboard', 'app-src', 'src', 'lib', 'reserve.ts'))) && !/\b(?:90|1440)\b/.test(read('dashboard', 'app-src', 'src', 'lib', 'reserve.ts')));
});

// =====================================================================
await section('E. edit, tint, save with one refusal, undo, reload', async () => {
  let rows = [
    stubRow({ id: 'seat-a', label: 'Seat A', on: true, settings: SET(true, FL(30, 10, 2)), floorPct: 30, usedPct: 40, leftPct: 60 }),
    stubRow({ id: 'seat-b', label: 'Seat B', usedPct: 55, leftPct: 45 }),
    stubRow({ id: 'seat-c', label: 'Seat C', usedPct: 20, leftPct: 80 }),
  ];
  const srv = server({
    answer: () => answerOf(rows),
    post: (id, body) => {
      if (id === 'seat-b') return [400, { error: 'reserve.floors row 2: keepLeftPct must be a whole number from 0 to 90' }];
      const i = rows.findIndex((r) => r.id === id);
      const set = body.reserve ? RULE.checkReserve(body.reserve).settings : rows[i].settings;
      rows = rows.map((r, k) => (k === i ? { ...r, settings: set, on: !!set?.enabled, lastResort: body.lastResort ?? r.lastResort, chip: 'changed server chip' } : r));
      return [200, { id, changed: Object.keys(body), row: rows[i] }];
    },
  });
  const T = R.createReserveTable(clientOf(srv));
  await T.load();
  let seen = 0;
  const un = T.subscribe(() => { seen++; });
  T.edit('seat-a', { lastResort: true });
  T.edit('seat-b', { reserveOn: true, d3: '25', d2: '8', d1: '1' });
  T.edit('seat-c', { reserveOn: true, d3: '5', d2: '9', d1: '1' });
  let s = T.get();
  check('each edit tells the subscribers', seen === 3, seen);
  check('three changed rows are tinted (changed), one needs a fix (the shrink note)', s.changed === 3 && s.ready === 2 && s.blocked === 1 && s.rows.every((x) => x.st.changed.any) && row(s, 'seat-c').st.note === RULE.SHRINK_NOTE, json(s.rows.map((x) => [x.base.id, x.st.changed, x.st.note])));
  check('the summary counts them in plain words', s.summary === '3 rows changed, not saved yet; 1 needs a fix first' && s.hasEdits, s.summary);
  const results = await T.save();
  const posts = srv.log.filter((x) => x.method === 'POST');
  check('Save: one POST per changed row that passes its checks, none for the row with a note', posts.length === 2 && json(posts.map((p) => p.path)) === json(['/api/v2/reserve/seat-a', '/api/v2/reserve/seat-b']), json(posts));
  check('the bodies: Pick last alone for seat-a; for seat-b (no setting yet) the whole reserve, margin and reading age at the setting\'s defaults',
    json(posts[0].body) === json({ lastResort: true }) && json(posts[1].body) === json({ reserve: { enabled: true, floors: FL(25, 8, 1), startMarginPct: RULE.RESERVE_LIMITS.marginDefault, staleMinutes: RULE.RESERVE_LIMITS.staleDefault } }), json(posts.map((p) => p.body)));
  check('a result per row: seat-a saved, seat-b refused in plain words', json(results.map((r) => [r.id, r.ok, r.words])) === json([['seat-a', true, 'Saved'], ['seat-b', false, 'use whole numbers from 0 to 90']]), json(results));
  s = T.get();
  check('the rows show "Saved" and "Not saved: <plain words>"', row(s, 'seat-a').msg?.text === 'Saved' && !row(s, 'seat-a').msg.bad && row(s, 'seat-b').msg?.text === 'Not saved: use whole numbers from 0 to 90' && row(s, 'seat-b').msg.bad, json(s.rows.map((x) => x.msg)));
  const gets = srv.log.filter((x) => x.method === 'GET' && x.path === '/api/v2/reserve');
  check('after the save the table reloads from GET', gets.length === 2 && srv.log[srv.log.length - 1].method === 'GET', json(srv.log.map((x) => `${x.method} ${x.path}`)));
  check('the saved row dropped its draft and shows the server\'s view (pick last on, no tint)', row(s, 'seat-a').st.view.lastResort === true && !row(s, 'seat-a').st.changed.any && row(s, 'seat-a').base.lastResort === true, json(row(s, 'seat-a').st));
  check('the refused row and the row with a note keep their drafts, still tinted', row(s, 'seat-b').st.changed.any && json(row(s, 'seat-b').st.view.boxes) === json({ d3: '25', d2: '8', d1: '1' }) && row(s, 'seat-c').st.changed.any && row(s, 'seat-c').st.note === RULE.SHRINK_NOTE, json([row(s, 'seat-b').st, row(s, 'seat-c').st]));
  check('the chips stay the page\'s own words after the reload', !s.rows.some((x) => /server chip/.test(x.view.chip.word)));
  T.edit('seat-b', { d2: '7' });
  check('an edit clears that row\'s words', row(T.get(), 'seat-b').msg === null && row(T.get(), 'seat-a').msg?.text === 'Saved');
  T.undo();
  s = T.get();
  check('Undo puts every row back and clears the words: nothing changed, nothing to undo', s.changed === 0 && !s.hasEdits && s.rows.every((x) => !x.st.changed.any && x.msg === null) && json(row(s, 'seat-b').st.view.boxes) === json({ d3: '', d2: '', d1: '' }), json(s.rows.map((x) => x.st)));
  const before = srv.log.length;
  check('Save with nothing to save sends nothing', (await T.save()).length === 0 && srv.log.length === before);
  // a save the server answers with no change: still saved, in words that say so
  T.edit('seat-c', { lastResort: true });
  const sameSrv = server({ answer: () => answerOf(rows), post: (id) => [200, { id, changed: [], row: rows.find((r) => r.id === id) }] });
  const T2 = R.createReserveTable(clientOf(sameSrv));
  await T2.load();
  T2.edit('seat-c', { lastResort: true });
  const r2 = await T2.save();
  check('a save the server found already set: "Saved: it was already set that way"', r2.length === 1 && r2[0].ok && row(T2.get(), 'seat-c').msg?.text === R.SAVED_SAME, json(r2));
  // while a save runs, the switches and boxes take no edit
  let release;
  const slow = R.createReserveTable({ reserve: async () => answerOf(rows), setReserve: () => new Promise((res) => { release = () => res({ id: 'seat-a', changed: ['lastResort'], row: rows[0] }); }) });
  await slow.load();
  slow.edit('seat-a', { lastResort: false });
  const p = slow.save();
  await new Promise((r) => setTimeout(r, 10));
  check('while saving: saving is shown and an edit or Undo changes nothing', slow.get().saving === true && (slow.edit('seat-b', { lastResort: true }), !row(slow.get(), 'seat-b').st.changed.any) && (slow.undo(), slow.get().hasEdits));
  release();
  await p;
  check('then saving ends', slow.get().saving === false);
  un();
});

// =====================================================================
await section('F. the GET answer under streamer mode', async () => {
  const PLANT = { name: 'Wren Alder', free: 'quillpine-relief', why: 'holds its weekly reserve: no fresh usage reading (quillpine-relief signed out)' };
  const floors = FL(30, 10, 2);
  const until = RESET - 2 * DAY;
  const line = RULE.holdLine({ leftPct: 8, floorPct: 30, marginPct: 4, until: TIME.localClock(until) });
  const rows = [
    stubRow({ id: 'main', label: PLANT.name, on: true, settings: SET(true, floors), usedPct: 92, leftPct: 8, floorPct: 30, held: true, until: iso(until), line, chip: `${PLANT.free} chip`, next: { at: iso(until), floorPct: 10, words: TIME.localClock(until) } }),
    stubRow({ id: 'seat-b', label: PLANT.free, on: true, settings: SET(true, [{ daysBeforeReset: 4, keepLeftPct: 35 }]), usedPct: null, leftPct: null, reading: 'missing', resetAt: null, readingAt: null, stale: true, held: true, line: PLANT.why }),
    stubRow({ id: 'seat-c', label: 'Seat C', usedPct: 100, leftPct: 0, lastResort: true }),
  ];
  const words = { owner: [PLANT.name] };
  const off = server({ answer: () => answerOf(rows), words });
  const on = server({ answer: () => answerOf(rows), words, post: () => [200, {}] });
  const A = R.createReserveTable(clientOf(off));
  const B = R.createReserveTable(clientOf(on, true));
  await A.load(); await B.load();
  const sa = A.get(), sb = B.get();
  check('streamer mode on: the words route was asked, the reserve answer came through the swap', on.log.some((x) => x.path === API.STREAMER_WORDS_PATH) && !off.log.some((x) => x.path === API.STREAMER_WORDS_PATH) && sb.status === 'ready');
  const ids = sb.rows.map((x) => x.base.id);
  check('the same three rows in the same order; the id main (one of the app\'s own words) stays, any other id reads as a neutral label',
    sb.rows.length === 3 && ids[0] === 'main' && ids.slice(1).every((x) => /^Text \d+$/.test(x)) && new Set(ids).size === 3, json(ids));
  // everything but the title (the server's line is swapped: the next check) and the command's id (the neutral label)
  const shown = (x) => ({ week: x.view.week, weekText: x.view.weekText, tone: x.view.tone, reset: x.view.reset, chip: [x.view.chip.word, x.view.chip.tone], floorsText: x.view.floorsText, floors: x.view.command.replace(/^.* --floors /, ''), emptyLine: x.view.emptyLine, st: x.st, mode: x.base.mode });
  for (let i = 0; i < 3; i++) {
    const a = shown(sa.rows[i]), b = shown(sb.rows[i]);
    check(`row ${i + 1}: week, bar, reset, chip, switches, boxes and floors read the same with streamer mode on`, json(a) === json(b), `${json(a)} vs ${json(b)}`);
  }
  check('the text floors\' command names the floors as saved', sb.rows[1].view.command === `partwise reserve ${ids[1]} --floors 4:35` && sa.rows[1].view.command === 'partwise reserve seat-b --floors 4:35', json([sa.rows[1].view.command, sb.rows[1].view.command]));
  const texts = sb.rows.flatMap((x) => [x.view.name, x.view.weekText, x.view.reset, x.view.chip.word, x.view.chip.title, x.view.floorsText, x.view.command, x.view.emptyLine]).join('\n').toLowerCase();
  check('no planted value shows: the owner\'s name, an unknown name, the server\'s chip and its why line', ![PLANT.name, PLANT.free, 'signed out'].some((p) => texts.includes(p.toLowerCase())), texts);
  check('the label reads as a neutral label (the owner\'s name as Owner)', sb.rows[0].view.name === 'Owner' && /^Text \d+$/.test(sb.rows[1].view.name), json(sb.rows.map((x) => x.view.name)));
  check('a held row\'s title is built from the numbers when the server line is swapped', sb.rows[0].view.chip.title === line[0].toUpperCase() + line.slice(1) && sb.rows[1].view.chip.title === 'Holds its weekly reserve: waiting for a fresh usage reading', json(sb.rows.map((x) => x.view.chip.title)));
  B.edit('main', { lastResort: true });
  const res = await B.save();
  check('a save under streamer mode is refused in the client: no POST leaves', !on.log.some((x) => x.method === 'POST') && res.length === 1 && !res[0].ok && res[0].status === API.STREAMER_REFUSAL_STATUS, json({ log: on.log, res }));
  check('and the row says so in plain words, keeping its draft', row(B.get(), 'main').msg?.text === `Not saved: ${API.STREAMER_REFUSAL.replace(/\.$/, '')}` && row(B.get(), 'main').st.changed.any, json(row(B.get(), 'main').msg));
});

// =====================================================================
await section('G. the component and its place', async () => {
  const TABLE = read('dashboard', 'app-src', 'src', 'components', 'ReserveTable.tsx');
  const OV = read('dashboard', 'app-src', 'src', 'pages', 'Overview.tsx');
  const code = TABLE.replace(/^\s*\/\/.*$/gm, '');   // the code without its comments
  check('ReserveTable renders the model of lib/reserve.ts over the client\'s reserve and setReserve adapters (lib/legacy.ts)', /createReserveTable\(legacyApi\)/.test(code) && /from '\.\.\/lib\/reserve'/.test(code) && /from '\.\.\/lib\/legacy'/.test(code));
  check('it is a lone section named Weekly reserve, wide, with its own heading', /<LoneSection size="wide" label="Weekly reserve"/.test(code) && />Weekly reserve</.test(code));
  check('the Overview mounts it once, right after the runs card', (OV.match(/<ReserveTable\b/g) || []).length === 1 && /<RunsCard\b[^\n]*\/>\s*\n\s*<ReserveTable\b/.test(OV), OV.slice(OV.indexOf('<RunsCard'), OV.indexOf('<RunsCard') + 200));
  const heads = [...code.matchAll(/<span className=\{(?:HEAD|clsx\(HEAD, 'text-center'\))\}>([^<\s][^<]*)</g)].map((m) => m[1]);
  check('the columns: Sign-in, Week used, Resets, Status, Reserve, Keep left (3+ days, 2 days, last day)', json(heads) === json(['Sign-in', 'Week used', 'Resets', 'Status', 'Reserve']) && /Keep left/.test(code) && /\{b\.short\}/.test(code), json(heads));
  // zone abbreviations and fixed offsets, built from pieces so this file names none
  const ZONE = new RegExp(`\\b(?:${[['I', 'ST'], ['U', 'TC'], ['G', 'MT']].map((p) => p.join('')).join('|')})\\b|[+-]\\d{2}:\\d{2}\\b`);
  check('the reset names no zone: the owner\'s own time, as the rest of the dashboard writes it', !ZONE.test(TABLE) && /\{view\.reset\}/.test(code));
  check('a changed row is tinted (data-changed, the you tint) and the bar takes BAR_CLASS', /data-changed=\{changed \|\| undefined\}/.test(code) && /bg-youbg/.test(code) && /BAR_CLASS\[view\.tone\]/.test(code));
  check('under 640 px a row is a stacked card; from 640 px one table line (sm: grid) that scrolls inside its own box', /sm:grid-cols-\[/.test(code) && /sm:overflow-x-auto/.test(code) && /hidden[^"]*sm:grid/.test(code) && /rounded-xl border p-3/.test(code));
  check('it shows the page\'s words, never the answer\'s chip or line', !/\.row\.(?:chip|line)\b|\brow\.(?:chip|line)\b/.test(code) && /view\.chip\.word/.test(code) && /view\.chip\.title/.test(code));
  check('it holds no copy of the rule: no check, no bound, no floor row of its own', !/checkReserve|floorsFromBoxes|threeBoxes|keepLeftPct|daysBeforeReset|\b90\b/.test(code));
  check('a row with no weekly reading shows its line; other floors show as text with the command that changes them', /\{view\.emptyLine\}/.test(code) && /\{view\.floorsText\}/.test(code) && /<code[^>]*>\{view\.command\}<\/code>/.test(code));
  check('no Pick last column, switch or line: one sign-in has no other sign-in to pick first', !/Pick last|Pick \$\{name\} last|lastResort/.test(code), (TABLE.match(/Pick[^<]*last[^<]*/) || [''])[0]);
  check('Save changes, Undo edits, and the three floor boxes disabled while the reserve is off', />\s*Save changes\s*</.test(code) && />\s*Undo edits\s*</.test(code) && /disabled=\{!st\.view\.reserveOn \|\| busy\}/.test(code));
  check('each row shows "Saved", the refusal or its note from the model, and the switches and boxes wait while it saves', /\{line\.text\}/.test(code) && /disabled=\{busy\}/.test(code) && /busy=\{snap\.saving\}/.test(code));
  check('no box shows an example floor as a hint (defaults are off; the example floors live in the docs only)', !/placeholder=/.test(code));
  const FILES = ['dashboard/app-src/src/components/ReserveTable.tsx', 'dashboard/app-src/src/lib/reserve.ts', 'tests/ui/reserve-table.mjs'];
  const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
  const VENDOR = new RegExp(['Clau', 'de'].join(''));
  for (const f of FILES) {
    const s = read(...f.split('/'));
    check(`${f}: ASCII only, no em or en dash, no hex colour, no vendor word`, /^[\x09\x0a\x0d\x20-\x7e]*$/.test(s) && !DASH.test(s) && !/#[0-9a-fA-F]{3,8}\b(?![\w-])/.test(s.replace(/#\s/g, '')) && !VENDOR.test(s), f);
  }
});

console.log(`\nreserve-table: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
