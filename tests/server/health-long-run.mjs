#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Health page's optional "Before a long run" group (tools/lib/health.mjs tripView, tripRecheck and handleTripApi,
// on GET and POST /api/v2/health/trip): off by default, on only when the user config key longRunChecks is true.
// In this process on a scratch state folder. A scratch folder never reads the user's config file, so USER_CONFIG holds
// the defaults, as a fresh install does, and has no longRunChecks key.
// 1. off by default: the answer carries enabled false, at null and lines [], and no read starts, however often it loads
// 2. only the boolean true turns it on: a string, a number, an object or null leaves it off
// 3. on with the key (passed as cfg, or set on USER_CONFIG in place, which is read on every call): enabled true, one
//    background read on the first load and none on later loads; with the key gone it is off again
// 4. Recheck: refused while off (409 with an error that names the key, no read started), started while on (200), and
//    a second Recheck joins the read already running
// 5. the handler: 400 for a bad body, on or off, 405 for another method; the answer keeps its five keys on and off
// 6. tools/hq.mjs still sends TRIP_ROUTE to handleTripApi
// The reads are doubles that count their calls and end when the test lets them. Node 24, no packages, nothing paid,
// no server and no port. Scratch at %TEMP%\hq-health-long-run-<pid>-<hex>, removed at the end unless --keep.
//
//   node tests/server/health-long-run.mjs [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}: ${e.message}`); }
}
function eq(got, want, what = '') { const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) throw new Error(`${what}${what ? ': ' : ''}got ${g}, want ${w}`); }
function ok(cond, what) { if (!cond) throw new Error(what); }
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

// ---------- a scratch state folder, set before any HQ module loads ----------
const UNIT = scratchDir('health-long-run');
for (const d of ['comms', 'runtime', 'tasks']) fs.mkdirSync(path.join(UNIT, d), { recursive: true });
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = UNIT;
const H = await import('../../tools/lib/health.mjs');
const C = await import('../../tools/lib/config.mjs');

// the read double: counts its calls and stays running until release()
const reads = [];
const waiting = [];
const read = (a) => { reads.push(a); return new Promise((r) => waiting.push(r)); };
const release = async () => { for (const r of waiting.splice(0)) r(null); await settle(); };
const readsNow = async () => { await settle(); return reads.length; };   // startTripRead calls the read a tick later
const fresh = async () => { await release(); H.tripInternals.reset(); reads.length = 0; logs.length = 0; };
// the handler with a send double: { status, body }
const logs = [];
function call(method, body, opts = {}) {
  let got = null;
  H.handleTripApi({ method }, {}, body, { send: (res, status, b) => { got = { status, body: b }; }, log: (l) => logs.push(l), env: UNIT, read, ...opts });
  return got;
}
const KEYS = ['enabled', 'at', 'running', 'startedAt', 'lines'];
const ON = Object.freeze({ longRunChecks: true });
const RECHECK = Object.freeze({ action: 'recheck' });

console.log(`health-long-run tests: code ${ROOT}, scratch ${UNIT}`);

// =====================================================================
console.log('\n# the default: a fresh config has the group off');
await t('the scratch folder is scratch for config.mjs, and its USER_CONFIG has no longRunChecks key', () => {
  ok(C.IS_SCRATCH === true, 'IS_SCRATCH false');
  ok(!Object.hasOwn(C.USER_CONFIG, 'longRunChecks'), `USER_CONFIG.longRunChecks is ${JSON.stringify(C.USER_CONFIG.longRunChecks)}`);
});
await t('the key is longRunChecks, and the route is unchanged', () => {
  eq(H.LONG_RUN_KEY, 'longRunChecks');
  eq(H.TRIP_ROUTE, '/api/v2/health/trip');
});
await t('off by default: tripView answers enabled false, at null, running false, startedAt null, lines [], in that key order', async () => {
  await fresh();
  const v = H.tripView({ env: UNIT, read });
  eq(Object.keys(v), KEYS, 'keys');
  eq(v, { enabled: false, at: null, running: false, startedAt: null, lines: [] });
  eq(H.longRunOn(), false, 'longRunOn()');
});
await t('off: no read starts, on the first load or on ten more', async () => {
  await fresh();
  for (let i = 0; i < 11; i++) H.tripView({ env: UNIT, read });
  eq(await readsNow(), 0, 'reads');
  eq(H.tripInternals.running(UNIT), null, 'a read running');
});
await t('off: GET through the handler answers 200 with enabled false and lines [], and starts no read', async () => {
  await fresh();
  const g = call('GET', null);
  eq(g.status, 200, 'status');
  eq(g.body, { enabled: false, at: null, running: false, startedAt: null, lines: [] });
  eq(await readsNow(), 0, 'reads');
});
await t('only the boolean true turns it on: "true", 1, "yes", "on", {}, [], null and false leave it off', async () => {
  await fresh();
  for (const v of ['true', 1, 'yes', 'on', {}, [], null, false]) {
    const cfg = { longRunChecks: v };
    eq(H.longRunOn({ cfg }), false, `longRunOn ${JSON.stringify(v)}`);
    eq(H.tripView({ env: UNIT, read, cfg }).enabled, false, `tripView ${JSON.stringify(v)}`);
    eq(call('POST', RECHECK, { cfg }).status, 409, `Recheck ${JSON.stringify(v)}`);
  }
  eq(H.longRunOn({ cfg: {} }), false, 'no key');
  eq(H.longRunOn({ cfg: null }), false, 'no config');
  eq(await readsNow(), 0, 'reads');
});

console.log('\n# Recheck while off is refused');
await t('POST {"action": "recheck"} answers 409 with one error field that names longRunChecks; no read starts', async () => {
  await fresh();
  const r = call('POST', RECHECK);
  eq(r.status, 409, 'status');
  eq(Object.keys(r.body), ['error'], 'body keys');
  ok(typeof r.body.error === 'string' && r.body.error.includes('"longRunChecks": true'), `error ${JSON.stringify(r.body.error)}`);
  eq(r.body.error, H.LONG_RUN_OFF, 'the error');
  eq(await readsNow(), 0, 'reads');
  eq(H.tripInternals.running(UNIT), null, 'a read running');
  ok(logs.some((l) => /Recheck refused/.test(l) && l.includes('longRunChecks')), `log ${JSON.stringify(logs)}`);
});
await t('the error says, in plain words, where the key goes and that Partwise needs a restart', () => {
  ok(/user config/.test(H.LONG_RUN_OFF) && /partwise\.local\.json/.test(H.LONG_RUN_OFF) && /restart/i.test(H.LONG_RUN_OFF), H.LONG_RUN_OFF);
});
await t('tripRecheck while off: ok false, started false, running false, the same error, and no read', async () => {
  await fresh();
  eq(H.tripRecheck({ env: UNIT, read }), { ok: false, action: 'recheck', started: false, running: false, startedAt: null, error: H.LONG_RUN_OFF });
  eq(await readsNow(), 0, 'reads');
});

console.log('\n# on with the key');
await t('cfg with longRunChecks true: enabled true, at null and lines [] while nothing is cached, same five keys', async () => {
  await fresh();
  const v = H.tripView({ env: UNIT, read, cfg: ON });
  eq(Object.keys(v), KEYS, 'keys');
  eq([v.enabled, v.at, v.lines], [true, null, []]);
  eq(H.longRunOn({ cfg: ON }), true, 'longRunOn');
});
await t('on: the first load starts one read in the background (not forced), later loads start none', async () => {
  await fresh();
  const v1 = H.tripView({ env: UNIT, read, cfg: ON });
  eq([v1.running, typeof v1.startedAt], [true, 'string'], 'first load');
  for (let i = 0; i < 5; i++) H.tripView({ env: UNIT, read, cfg: ON });
  eq(await readsNow(), 1, 'reads while it runs');
  eq(reads[0].force, false, 'not forced');
  await release();
  const v2 = H.tripView({ env: UNIT, read, cfg: ON });
  eq([v2.running, v2.startedAt], [false, null], 'after the read ended');
  eq(await readsNow(), 1, 'a read that left no cache does not start another');
});
await t('USER_CONFIG set in place is read on every call: on with the key, off again once it goes', async () => {
  await fresh();
  C.USER_CONFIG.longRunChecks = true;
  try {
    eq(H.longRunOn(), true, 'longRunOn()');
    eq(H.tripView({ env: UNIT, read }).enabled, true, 'tripView');
    const g = call('GET', null);
    eq([g.status, g.body.enabled], [200, true], 'GET');
    eq(await readsNow(), 1, 'one read on the first load');
  } finally { delete C.USER_CONFIG.longRunChecks; }
  eq(H.tripView({ env: UNIT, read }).enabled, false, 'tripView after the key went');
  eq(call('POST', RECHECK).status, 409, 'Recheck after the key went');
  eq(await readsNow(), 1, 'reads');
});
await t('Recheck while on: 200 { ok, action, started, running, startedAt } and one forced read; a second Recheck joins it', async () => {
  await fresh();
  const r1 = call('POST', RECHECK, { cfg: ON });
  eq(r1.status, 200, 'status');
  eq(Object.keys(r1.body), ['ok', 'action', 'started', 'running', 'startedAt'], 'keys');
  eq([r1.body.ok, r1.body.action, r1.body.started, r1.body.running], [true, 'recheck', true, true]);
  eq(await readsNow(), 1, 'reads');
  eq(reads[0].force, true, 'forced');
  const r2 = call('POST', RECHECK, { cfg: ON });
  eq([r2.status, r2.body.started, r2.body.startedAt], [200, false, r1.body.startedAt], 'the second Recheck');
  eq(await readsNow(), 1, 'reads after the second Recheck');
  await release();
});
await t('turned off while a read runs: enabled false and lines [], the running read still shown, Recheck refused', async () => {
  await fresh();
  const r = call('POST', RECHECK, { cfg: ON });
  const v = H.tripView({ env: UNIT, read });
  eq([v.enabled, v.at, v.running, v.startedAt, v.lines], [false, null, true, r.body.startedAt, []]);
  eq(call('POST', RECHECK).status, 409, 'Recheck');
  eq(await readsNow(), 1, 'reads');
  await release();
  eq(H.tripView({ env: UNIT, read }).running, false, 'after the read ended');
});

console.log('\n# the handler');
await t('a bad body answers 400, on or off, and starts no read', async () => {
  await fresh();
  for (const body of [null, {}, { action: 'fix' }, { action: 'recheck', extra: 1 }, ['recheck'], 'recheck']) {
    for (const cfg of [{}, ON]) {
      const r = call('POST', body, { cfg });
      eq(r.status, 400, `${JSON.stringify(body)} ${cfg.longRunChecks ? 'on' : 'off'}`);
    }
  }
  eq(await readsNow(), 0, 'reads');
});
await t('another method answers 405, on or off', async () => {
  await fresh();
  for (const m of ['PUT', 'DELETE', 'PATCH']) for (const cfg of [{}, ON]) eq(call(m, null, { cfg }).status, 405, m);
  eq(await readsNow(), 0, 'reads');
});
await t('tools/hq.mjs still sends TRIP_ROUTE to handleTripApi', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'hq.mjs'), 'utf8');
  ok(/url === health\.TRIP_ROUTE\)\s*return health\.handleTripApi\(req, res, body, \{ send, log \}\)/.test(src), 'no TRIP_ROUTE line in hq.mjs');
});

await release();
console.log(`\nhealth-long-run: ${pass} passed, ${fail} failed`);
process.exit(fail);
