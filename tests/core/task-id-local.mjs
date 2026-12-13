#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Task ids follow the user's local time (tools/lib/dispatch.mjs newId, built on tools/lib/local-time.mjs taskIdStamp),
// and an old id still reads. No port, no server, nothing paid; every process works on a scratch state folder of its own.
// This file runs itself again as a child once per case below, each child with TZ set to a made-up whole-hour zone (an
// Etc id built from pieces at run time) and, in one case, the timeZone config key set in the child's own process. Each
// child imports tools/lib/dispatch.mjs, makes ids for one fixed instant and prints them as one JSON line.
//   zones    under two made-up zones (5 h behind and 9 h ahead of zero) the id dispatch makes for one instant carries
//            each zone's own local date and clock, hand-written below; it is that process's own Date local time, not
//            the offset-zero time; the two differ; both match ID_RE, end in 4 random hex digits and keep the shape
//   key      the timeZone config key wins over TZ: a child under the zone ahead with the key set to the zone behind
//            makes the zone behind's id, and the zone ahead's again once the key is removed
//   now      newId() with no instant stamps the current minute (taskIdStamp of now)
//   old ids  ids made before this change (any zone, which an id never says) still match ID_RE and parse through
//            taskIdWindow: the window runs from the id's clock digits minus 14 h to plus 12 h, so it holds the instant
//            the id stood for in every whole-hour zone from 12 h behind to 14 h ahead, and the id each zone made above
//            holds the instant it was made for; strings that are no id parse to null
//   source   dispatch.mjs imports no stamp helper from hq.mjs, makes ids with taskIdStamp, and neither it nor
//            tools/lib/health.mjs holds a fixed zone: none of the shapes tests/hygiene/no-fixed-zone.mjs checks (a named
//            zone id, a zone short name after a clock time, a fixed offset) and none of its zone names (a call or a
//            capitals word the runtime's zone data reads as a zone of a place)
//
//   node tests/core/task-id-local.mjs
//
// Prints PASS or FAIL per check and "task-id-local: <n> passed, <m> failed"; exit 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const CHILD = '--child';
const H = 3600 * 1000, MIN = 60 * 1000;
const jn = (...p) => p.join('');
// a made-up whole-hour zone, 'hours' ahead of zero (negative: behind); an Etc id counts the other way round
const etc = (hours) => jn('Etc', '/', 'GMT', hours > 0 ? '-' : '+', String(Math.abs(hours)));
const BEHIND = etc(-5), AHEAD = etc(9);
// one instant for every case: 2027-01-16 21:10 at offset zero, a Saturday
const INSTANT = Date.UTC(2027, 0, 16, 21, 10);

// a scratch state folder for this process, set before any HQ module loads
function scratchEnv(tag) {
  const env = scratchDir(tag);
  for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
  process.env.HQ_ENV = env;
  process.env.HQ_REAL_ENV = ROOT;
  return env;
}
const load = (rel) => import(pathToFileURL(path.join(ROOT, ...rel.split('/'))).href);

// ---------- the child: one case, one JSON line ----------
if (process.argv[2] === CHILD) {
  const keyZone = process.argv[3] || '';
  scratchEnv('task-id-local-child');
  const D = await load('tools/lib/dispatch.mjs');
  const LT = await load('tools/lib/local-time.mjs');
  const C = await load('tools/lib/config.mjs');
  if (keyZone) C.USER_CONFIG.timeZone = keyZone;   // the config key, set in this process only
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date(INSTANT);
  const before = LT.taskIdStamp(Date.now());
  const fresh = D.newId();
  const after = LT.taskIdStamp(Date.now());
  const out = {
    tz: process.env.TZ || '',
    ids: Array.from({ length: 20 }, () => D.newId(INSTANT)),
    dateLocal: `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`,
    zoneOf: LT.zoneOf(),
    fresh, nowStamps: [before, after],
    idRe: String(D.ID_RE),
  };
  if (keyZone) { delete C.USER_CONFIG.timeZone; out.afterKey = D.newId(INSTANT); }
  console.log(`RESULT ${JSON.stringify(out)}`);
  process.exit(0);
}

// ---------- the parent ----------
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `: ${String(detail).slice(0, 600)}` : ''}`); return !!ok; };
function child(tz, keyZone = '') {
  const env = { ...process.env, TZ: tz };
  const r = spawnSync(process.execPath, [SELF, CHILD, keyZone], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  let res = null;
  try { res = line ? JSON.parse(line.slice(7)) : null; } catch {}
  if (!res) console.log(`note  the child under a made-up zone exited ${r.status ?? r.error?.code ?? '?'}: ${String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 400)}`);
  return res;
}

scratchEnv('task-id-local');
const D = await load('tools/lib/dispatch.mjs');
const LT = await load('tools/lib/local-time.mjs');
const head = (id) => String(id || '').slice(0, 13);
const tail = (id) => String(id || '').slice(14);

console.log('# zones: the id dispatch makes follows the local time of the zone it runs in');
const behind = child(BEHIND), ahead = child(AHEAD);
check('both children ran under their made-up zones', !!behind && !!ahead && behind.tz === BEHIND && ahead.tz === AHEAD && behind.zoneOf === BEHIND && ahead.zoneOf === AHEAD, JSON.stringify([behind?.zoneOf, ahead?.zoneOf]));
const WANT = { behind: '20270116-1610', ahead: '20270117-0610' };   // the instant's wall clock 5 h behind and 9 h ahead
check('5 h behind: the id carries that zone\'s local date and clock (Jan 16, 16:10)', !!behind && behind.ids.every((id) => head(id) === WANT.behind), behind?.ids[0]);
check('9 h ahead: the id carries that zone\'s local date and clock (Jan 17, 06:10)', !!ahead && ahead.ids.every((id) => head(id) === WANT.ahead), ahead?.ids[0]);
check('each id is that process\'s own Date local time, not the offset-zero time', !!behind && !!ahead && head(behind.ids[0]) === behind.dateLocal && head(ahead.ids[0]) === ahead.dateLocal && ![behind, ahead].some((c) => head(c.ids[0]) === '20270116-2030'), JSON.stringify([behind?.dateLocal, ahead?.dateLocal]));
check('the two zones give two different ids for the one instant', !!behind && !!ahead && head(behind.ids[0]) !== head(ahead.ids[0]));
check('every id matches ID_RE and ends in 4 hex digits; ID_RE is unchanged', [behind, ahead].every((c) => c && c.ids.every((id) => D.ID_RE.test(id) && /^[0-9a-f]{4}$/.test(tail(id))) && c.idRe === String(/^\d{8}-\d{4}-[a-z0-9]{4}$/)) && String(D.ID_RE) === String(/^\d{8}-\d{4}-[a-z0-9]{4}$/));
check('the 4 digits are random: 20 ids for one instant do not all share them', [behind, ahead].every((c) => c && new Set(c.ids.map(tail)).size > 1));

console.log('# key: the timeZone config key wins over TZ');
const keyed = child(AHEAD, BEHIND);
check('under the zone ahead, the key set to the zone behind gives the zone behind\'s id', !!keyed && keyed.tz === AHEAD && keyed.ids.every((id) => head(id) === WANT.behind), keyed?.ids?.[0]);
check('with the key removed, the same process gives the zone ahead\'s id again', !!keyed && head(keyed.afterKey) === WANT.ahead, keyed?.afterKey);

console.log('# now: newId() with no instant stamps the current minute');
check('newId() carries taskIdStamp of now, in each zone', [behind, ahead, keyed].every((c) => c && c.nowStamps.includes(head(c.fresh)) && D.ID_RE.test(c.fresh)), JSON.stringify([behind?.fresh, behind?.nowStamps]));

console.log('# old ids: an id made before this change still reads, and parsing assumes no zone');
const OLD = ['20250602-0932-0cec', '20261126-0930-ab12', '20261209-2359-9f0e', '20240229-0000-0a1b'];
for (const id of OLD) {
  const w = LT.taskIdWindow(id);
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(id).slice(1).map(Number);
  const wall = Date.UTC(m[0], m[1] - 1, m[2], m[3], m[4]);
  const zonesHeld = Array.from({ length: 27 }, (_, i) => i - 12).every((x) => { const t = wall - x * H; return t >= w.earliest && t <= w.latest; });
  check(`${id}: matches ID_RE and parses to its clock digits minus 14 h to plus 12 h`, D.ID_RE.test(id) && !!w && w.wall === wall && w.earliest === wall - 14 * H && w.latest === wall + 12 * H, JSON.stringify(w));
  check(`${id}: the window holds what the id stood for in every whole-hour zone, 12 h behind to 14 h ahead, and no more`, !!w && zonesHeld && !(wall - 14 * H - MIN >= w.earliest) && !(wall + 12 * H + MIN <= w.latest));
}
check('the id each made-up zone made holds the instant it was made for', [behind, ahead].every((c) => { const w = c && LT.taskIdWindow(c.ids[0]); return !!w && INSTANT >= w.earliest && INSTANT <= w.latest; }));
check('strings that are no id parse to null and fail ID_RE', ['', 'x', '20261209-0930', '20261209-0930-ab1', '2026129-0930-ab12', null].every((s) => LT.taskIdWindow(s) === null && !D.ID_RE.test(String(s ?? ''))));

console.log('# source: no stamp helper from hq.mjs, ids from taskIdStamp, no fixed zone');
const DISPATCH = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
const HEALTH = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'health.mjs'), 'utf8');
// the zone shapes and zone names of tests/hygiene/no-fixed-zone.mjs, read through the runtime's own zone data
const Z = await import(pathToFileURL(path.join(ROOT, 'tests', 'hygiene', 'no-fixed-zone.mjs')).href);
const fromHq = (src) => [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/hq\.mjs'/g)].map((m) => m[1]).join(',');
const hqNames = (src) => fromHq(src).split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean);
check('dispatch.mjs and health.mjs import no helper named after a zone from hq.mjs', ![DISPATCH, HEALTH].some((src) => hqNames(src).some(Z.namedAfterZone)), fromHq(DISPATCH) + ' | ' + fromHq(HEALTH));
const newIdBody = (() => { const a = DISPATCH.indexOf('function newId('); const b = a < 0 ? -1 : DISPATCH.indexOf('\n}', a); return a < 0 || b < 0 ? '' : DISPATCH.slice(a, b); })();
check('dispatch.mjs makes ids with taskIdStamp from local-time.mjs, and nothing else stamps them', /import\s*\{[^}]*\btaskIdStamp\b[^}]*\}\s*from\s*'\.\/local-time\.mjs'/.test(DISPATCH) && /return `\$\{taskIdStamp\(at\)\}-/.test(newIdBody) && !/toLocale|getHours|getUTC|Date\.UTC/.test(newIdBody), newIdBody.slice(0, 200));
for (const [name, src] of [['dispatch.mjs', DISPATCH], ['health.mjs', HEALTH]]) {
  const rel = `tools/lib/${name}`;
  const hits = [...Z.scanText(src, rel).map((h) => `line ${h.line} ${h.rule}`), ...Z.zoneNames(src, rel).map((h) => `line ${h.line} zone name`)];
  check(`${name} holds no fixed zone: no named zone id, zone short name, fixed offset or zone-named helper`, !hits.length, hits.join(', '));
}

console.log(`task-id-local: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
