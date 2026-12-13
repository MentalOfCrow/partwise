#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Health history and the disk warning:
// 1. In this process on a scratch state folder (tools/lib/health.mjs): the constants, the scratch-only
//    seams (HQ_HEALTH_HISTORY_MS, HQ_RESOURCES_FAKE ignored for the real HQ folder), one real
//    PowerShell CIM reading, startHeartbeat starting the sampler, the exact 8-key row, rotation at
//    5 MB keeping one old file, readHistory's 24 h window across both files, one disk-low per episode,
//    disk-ok on recovery, and the episode carried over a restart. The readings come from the shared reading
//    (tools/lib/sysread.mjs; a stand-in PowerShell on a fake clock: one run per minute, counts and C: from its rows).
//    This build has no commit headroom reader (sysread.mjs takes CIM_COMMAND and parseCim from the empty-state
//    stand-ins in tools/lib/empty-state.mjs), so a reading has no commit percent and no C: free space: the two checks
//    that read them expect nulls while sysread.mjs takes them from there, and the full numbers once it does not.
// 2. A real scratch server (tools/hq.mjs serve, mock claude, HQ_HEALTH_HISTORY_MS=250,
//    HQ_RESOURCES_FAKE): the heartbeat starts the sampler, rows land on the short cadence, a planted
//    5 MB file rotates, GET /api/v2/health keeps every field and returns the last 24 h as history,
//    and a low disk gives one disk-low and one disk-ok over many ticks.
// Node 24, no packages, nothing paid. Never the default server port or the live HQ folder. Scratch under
// %TEMP%\hq-health-history\run-<time>, removed at the end unless --keep. Every child has a timeout and
// its whole tree is killed on exit.
//
//   node tests/server/health-history.mjs [--port <p>] [--keep]
//
// --port: the scratch server's port; without it tests/lib/ports.mjs testPort picks one (HQ_TEST_PORT, the HQ_PORTS
// lease, else a free pool port) and freshPort looks again right before the server starts. Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testPort, freshPort, NEVER } from '../lib/ports.mjs';   // NEVER: the default server port

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const PORT_ENV = { ...process.env };   // the port's inputs, kept: the HQ_* names are cleared below
let PORT = await testPort({ env: PORT_ENV });
if (PORT === NEVER) { console.log(`FAIL  never ${NEVER} (the default server port)`); process.exit(1); }
const HQ = path.join(ROOT, 'tools', 'hq.mjs');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
const RUN = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const T = path.join(os.tmpdir(), 'hq-health-history', `run-${RUN}`);
const LIVE_ENV = path.resolve(process.env.HQ_ENV || ROOT);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60 * 1000, HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}: ${e.message}`); }
}
function eq(got, want, what = '') { const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) throw new Error(`${what}${what ? ': ' : ''}got ${g}, want ${w}`); }
function ok(cond, what) { if (!cond) throw new Error(what); }
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const readJsonl = (p) => { try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { return []; } };
const KEYS = ['time', 'availGB', 'commitPct', 'workers', 'claude', 'node', 'browsers', 'freeDiskGB'];
const CONTRACT = ['time', 'type', 'level', 'seat', 'task', 'part', 'text'];
const row = (ms, o = {}) => ({ time: iso(ms), availGB: 20.5, commitPct: 55.1, workers: 1, claude: 3, node: 9, browsers: 0, freeDiskGB: 50, ...o });
const line = (r) => JSON.stringify(r) + '\n';

// ---------- the children: every one has a timeout and its whole tree dies with this process ----------
const children = new Set();
const killTree = (c) => { if (c.exitCode === null && c.pid) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }); };
process.on('exit', () => { for (const c of children) killTree(c); });
const SAFETY = setTimeout(() => { console.log('FAIL  the suite ran over 240 s: stopping'); for (const c of children) killTree(c); process.exit(99); }, 240000);
SAFETY.unref();

// ---------- scratch state folders, set before any HQ module loads ----------
fs.mkdirSync(T, { recursive: true });
function makeEnv(name) {
  const env = path.join(T, name);
  if (same(env, LIVE_ENV) || same(env, ROOT)) { console.log('refusing: scratch HQ_ENV resolved to a real HQ folder'); process.exit(2); }
  for (const d of ['comms', 'runtime', 'tasks']) fs.mkdirSync(path.join(env, d), { recursive: true });
  return env;
}
const UNIT = makeEnv('unit');
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = UNIT;
const H = await import('../../tools/lib/health.mjs');
const config = await import('../../tools/lib/config.mjs');
const URT = path.join(UNIT, 'runtime');
const HIST = path.join(URT, 'health-history.jsonl'), HIST1 = path.join(URT, 'health-history.1.jsonl');
const UEVENTS = path.join(URT, 'events.jsonl');
const diskEvents = (env) => readJsonl(path.join(env, 'runtime', 'events.jsonl')).filter((e) => e.type === 'disk-low' || e.type === 'disk-ok');
const FAKE = path.join(UNIT, 'fake-resources.json');
const setFake = (o, file = FAKE) => write(file, o);

console.log(`health-history tests: code ${ROOT}, scratch ${T}, port ${PORT}`);

// =====================================================================
console.log('\n# constants and the scratch-only seams');
await t('the scratch folder is scratch for config.mjs', () => ok(config.IS_SCRATCH === true, 'IS_SCRATCH false'));
await t('60 s tick, 5 MB rotation, 15 GB disk floor, 24 h window, 15 s CIM timeout, the exact 8 row keys', () => {
  eq([H.HISTORY_MS, H.HISTORY_MAX_BYTES, H.DISK_LOW_GB, H.HISTORY_HOURS, H.CIM_TIMEOUT_MS], [60000, 5 * 1024 * 1024, 15, 24, 15000]);
  eq(H.HISTORY_KEYS, KEYS);
  eq([H.historyFile(), H.historyFile(true)], [HIST, HIST1], 'the two files in runtime');
});
await t('HQ_HEALTH_HISTORY_MS sets the tick in a scratch HQ_ENV only; bad values mean 60 s', () => {
  eq(H.historyEveryMs({ HQ_HEALTH_HISTORY_MS: '250' }, true), 250, 'scratch');
  eq(H.historyEveryMs({ HQ_HEALTH_HISTORY_MS: '250' }, false), 60000, 'the real HQ folder ignores it');
  eq(H.historyEveryMs({}, true), 60000, 'unset');
  for (const v of ['0', '-5', 'soon', '']) eq(H.historyEveryMs({ HQ_HEALTH_HISTORY_MS: v }, true), 60000, JSON.stringify(v));
  eq(H.historyEveryMs(), 60000, 'this process has no override');
});
await t('HQ_RESOURCES_FAKE is read in a scratch HQ_ENV only, re-read on every call; an unreadable file reads as {}', () => {
  setFake({ availGB: 3.5, commitPct: 81, freeDiskGB: 14 });
  eq(H.fakeResources({ HQ_RESOURCES_FAKE: FAKE }, false), null, 'the real HQ folder ignores it');
  eq(H.fakeResources({}, true), null, 'unset');
  eq(H.fakeResources({ HQ_RESOURCES_FAKE: FAKE }, true), { availGB: 3.5, commitPct: 81, freeDiskGB: 14 });
  setFake({ availGB: 9 });
  eq(H.fakeResources({ HQ_RESOURCES_FAKE: FAKE }, true), { availGB: 9 }, 'after the file changed');
  eq(H.fakeResources({ HQ_RESOURCES_FAKE: path.join(UNIT, 'missing.json') }, true), {}, 'missing file');
});

console.log('\n# readings');
// true while tools/lib/sysread.mjs takes CIM_COMMAND from the empty-state stand-ins and that command is empty
const NO_CIM = (await import('../../tools/lib/empty-state.mjs')).CIM_COMMAND === ''
  && /import \{[^}]*\bCIM_COMMAND\b[^}]*\} from '\.\/empty-state\.mjs'/.test(fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'sysread.mjs'), 'utf8'));
if (NO_CIM) console.log('note  no commit headroom reader in this build: a reading has no commit percent and no C: free space');
await t(`real readings: one PowerShell CIM run inside its 15 s timeout gives sane numbers${NO_CIM ? ' (commit percent and C: null in this build)' : ''}`, async () => {
  const t0 = Date.now();
  const r = await H.readResources({ env: {}, scratch: true });
  const ms = Date.now() - t0;
  eq(Object.keys(r), ['availGB', 'commitPct', 'claude', 'node', 'browsers', 'freeDiskGB']);
  ok(ms < 15500, `took ${ms} ms`);
  ok(r.availGB > 0 && r.availGB <= os.totalmem() / 2 ** 30 + 0.01, `availGB ${r.availGB}`);
  ok(Math.abs(r.availGB - os.freemem() / 2 ** 30) < 2, `availGB ${r.availGB} is not os.freemem()`);
  if (NO_CIM) eq([r.commitPct, r.freeDiskGB], [null, null], 'commit percent and C: free space without the commit headroom reader');
  else {
    ok(r.commitPct > 0 && r.commitPct < 100, `commitPct ${r.commitPct}`);
    ok(r.freeDiskGB > 0, `freeDiskGB ${r.freeDiskGB}`);
  }
  for (const k of ['claude', 'node', 'browsers']) ok(Number.isInteger(r[k]) && r[k] >= 0, `${k} ${r[k]}`);
  ok(r.node >= 1, `node ${r.node}: this test is a node process`);
  console.log(`note  real reading in ${ms} ms: ${JSON.stringify(r)}`);
});
await t('readResources reads the shared reading (sysread.mjs): one PowerShell per minute, counts and C: from its rows', async () => {
  const SR = await import('../../tools/lib/sysread.mjs');
  let now = Date.now();
  const runs = [];
  const procs = [{ pid: 8, name: 'claude.exe', commandLine: 'claude' }, { pid: 12, name: 'node.exe', commandLine: 'node a' }, { pid: 16, name: 'Node.exe', commandLine: 'node b' },
    { pid: 20, name: 'chrome-headless-shell.exe', commandLine: 'x' }, { pid: 24, name: 'chrome.exe', commandLine: 'chrome --headless=new' }, { pid: 28, name: 'chrome.exe', commandLine: 'chrome' }, { pid: 32, name: 'msedge.exe', commandLine: 'msedge --HEADLESS' }];
  SR._internals.reset(); SR._internals.setClock(() => now);
  SR._internals.setRunner(async () => { runs.push(now); return { error: null, stdout: JSON.stringify({ at: new Date(now).toISOString(), cim: '1000 250\ndisk C 21474836480', procs, unreadable: [] }) }; });
  try {
    const a = await H.readResources({ env: {}, scratch: true });
    eq(Object.keys(a), ['availGB', 'commitPct', 'claude', 'node', 'browsers', 'freeDiskGB'], 'the six readings, names unchanged');
    eq([a.commitPct, a.claude, a.node, a.browsers, a.freeDiskGB], [75, 1, 2, 3, NO_CIM ? null : 20], `commit %, counts, C: GB${NO_CIM ? ' (no C: without the commit headroom reader)' : ''}`);
    now += 30000; await H.readResources({ env: {}, scratch: true });
    eq(runs.length, 1, 'a second row 30 s later reuses the reading');
    now += 30000; await H.readResources({ env: {}, scratch: true });
    eq(runs.length, 2, 'a row 60 s after the first: a new one');
    eq(H.READING_MAX_AGE_MS, 55000);
    SR._internals.reset(); SR._internals.setRunner(async () => ({ error: 'timed out', stdout: '' }));
    const b = await H.readResources({ env: {}, scratch: true });
    eq([b.commitPct, b.claude, b.node, b.browsers, b.freeDiskGB], [null, null, null, null, null], 'a failed reading: nulls');
  } finally { SR._internals.setRunner(null); SR._internals.setClock(null); SR._internals.reset(); }
});
await t('fake readings: the file values, no PowerShell; availGB falls back to os.freemem(); missing values are null', async () => {
  setFake({ availGB: 1.75, commitPct: 92.5, freeDiskGB: 12.25, claude: 2, node: 7, browsers: 1 });
  let t0 = Date.now();
  let r = await H.readResources({ env: { HQ_RESOURCES_FAKE: FAKE }, scratch: true });
  ok(Date.now() - t0 < 400, `took ${Date.now() - t0} ms: PowerShell ran?`);
  eq(r, { availGB: 1.75, commitPct: 92.5, claude: 2, node: 7, browsers: 1, freeDiskGB: 12.25 });
  setFake({ commitPct: 50 });
  r = await H.readResources({ env: { HQ_RESOURCES_FAKE: FAKE }, scratch: true });
  ok(r.availGB > 0, `availGB ${r.availGB}`);
  eq([r.commitPct, r.claude, r.node, r.browsers, r.freeDiskGB], [50, null, null, null, null]);
});

console.log('\n# startHeartbeat starts the sampler');
await t('real timers: the sampler starts with the heartbeat at 60 s and stops with it; injected timers: no sampler', () => {
  const hb = H.startHeartbeat({ port: PORT, commit: null, workers: () => 0 });
  ok(hb.history && typeof hb.history.tick === 'function', 'no sampler');
  eq(hb.history.everyMs, 60000, 'cadence');
  hb.stop();
  const timers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
  const hb2 = H.startHeartbeat({ port: PORT, commit: null, timers });
  eq(hb2.history, null, 'injected timers');
  hb2.stop();
  ok(!fs.existsSync(HIST), 'a row was written at start: the first one is due after one tick');
});

console.log('\n# rows, rotation and the 24 h window');
await t('a tick appends one row with exactly the 8 keys in order, workers from the callback', async () => {
  for (const f of [HIST, HIST1]) fs.rmSync(f, { force: true });
  process.env.HQ_RESOURCES_FAKE = FAKE;
  setFake({ availGB: 4.25, commitPct: 77.7, freeDiskGB: 40, claude: 5, node: 11, browsers: 2 });
  const s = H.startHistory({ workers: () => 3, everyMs: HOUR });
  const before = Date.now();
  const r = await s.tick();
  s.stop();
  const rows = readJsonl(HIST);
  eq(rows.length, 1, 'rows');
  eq(Object.keys(rows[0]), KEYS, 'keys');
  eq({ ...rows[0], time: null }, { time: null, availGB: 4.25, commitPct: 77.7, workers: 3, claude: 5, node: 11, browsers: 2, freeDiskGB: 40 });
  ok(iso(Date.parse(rows[0].time)) === rows[0].time && Date.parse(rows[0].time) >= before - 5 && Date.parse(rows[0].time) <= Date.now(), rows[0].time);
  eq(r, rows[0], 'tick returns the row');
});
await t('rotation at 5 MB: a file under 5 MB grows, one at 5 MB becomes health-history.1.jsonl, the older .1 is dropped', () => {
  const now = Date.now();
  write(HIST1, line(row(now - 50 * HOUR, { node: 101 })));
  let text = '', i = 0;
  const target = H.HISTORY_MAX_BYTES - 1;
  while (text.length < target - 400) text += line(row(now - 48 * HOUR + i++ * 1000, { node: 202 }));
  text += ' '.repeat(target - text.length - 1) + '\n';
  eq(Buffer.byteLength(text), target, 'planted size');
  write(HIST, text);
  H.appendHistory(row(now - 2 * MIN, { node: 303 }));
  ok(fs.statSync(HIST).size > H.HISTORY_MAX_BYTES, 'under 5 MB: no rotation, the row is appended');
  eq(readJsonl(HIST1).map((r) => r.node), [101], 'the old file is untouched');
  const full = fs.statSync(HIST).size;
  H.appendHistory(row(now - MIN, { node: 404 }));
  eq(fs.statSync(HIST1).size, full, 'the 5 MB file is now health-history.1.jsonl');
  eq(readJsonl(HIST).map((r) => r.node), [404], 'the new file holds the new row only');
  ok(!readJsonl(HIST1).some((r) => r.node === 101), 'the older .1 is gone (one old file kept)');
  eq(readJsonl(HIST1).at(-1).node, 303, 'the last row before the rotation');
  ok(!fs.readdirSync(URT).some((f) => /^health-history\.(2|.*tmp)/.test(f)), `extra files: ${fs.readdirSync(URT)}`);
});
await t('readHistory: the last 24 h across both files, oldest first; bad, blank and timeless lines skipped; 8 keys each', () => {
  const now = Date.now();
  write(HIST1, [line(row(now - 30 * HOUR, { node: 1 })), line(row(now - 24 * HOUR - 1000, { node: 2 })), line(row(now - 23 * HOUR - 59 * MIN, { node: 3 }))].join(''));
  write(HIST, [line(row(now - HOUR, { node: 4, extra: 'dropped' })), '{"time": "broken\n', '\n', '[1, 2]\n', line({ node: 99 }), line({ time: 'yesterday', node: 98 }), line({ time: iso(now - MIN), node: 5 })].join('\r\n'));
  const h = H.readHistory({ now });
  eq(h.map((r) => r.node), [3, 4, 5]);
  for (const r of h) eq(Object.keys(r), KEYS, 'keys');
  eq(h[2], { time: iso(now - MIN), availGB: null, commitPct: null, workers: null, claude: null, node: 5, browsers: null, freeDiskGB: null }, 'a missing key reads null');
  eq(H.readHistory({ now, hours: 2 }).map((r) => r.node), [4, 5], 'hours: 2');
  eq(H.readHistory({ now: now - 6 * HOUR }).map((r) => r.node), [1, 2, 3], 'a window ending 6 h ago: nothing newer than its end');
  for (const f of [HIST, HIST1]) fs.rmSync(f, { force: true });
  eq(H.readHistory(), [], 'no files: []');
});

console.log('\n# the disk warning');
await t('one disk-low (warn) per episode under 15 GB, one disk-ok (info) when it recovers, not one per tick', async () => {
  for (const f of [HIST, HIST1, UEVENTS]) fs.rmSync(f, { force: true });
  const s = H.startHistory({ workers: () => 0, everyMs: HOUR });
  const steps = [[40, []], [12, ['disk-low']], [11, []], [14.9, []], [null, []], [9, []], [15, ['disk-ok']], [30, []], [16, []], [null, []], [7.5, ['disk-low']], [8, []]];
  let seen = 0;
  for (const [gb, want] of steps) {
    setFake({ availGB: 10, commitPct: 50, freeDiskGB: gb });
    await s.tick();
    const ev = diskEvents(UNIT);
    eq(ev.slice(seen).map((e) => e.type), want, `${gb} GB`);
    seen = ev.length;
  }
  s.stop();
  const ev = diskEvents(UNIT);
  eq(ev.map((e) => e.type), ['disk-low', 'disk-ok', 'disk-low'], 'over 12 ticks');
  eq(readJsonl(HIST).length, steps.length, 'one row per tick');
  for (const e of ev) {
    eq(Object.keys(e), CONTRACT, 'the shared event contract, nothing extra');
    eq([e.seat, e.task, e.part], [null, null, null]);
    ok(iso(Date.parse(e.time)) === e.time, e.time);
  }
  eq([ev[0].level, ev[1].level, ev[2].level], ['warn', 'info', 'warn']);
  ok(/12 GB free, under 15 GB/.test(ev[0].text) && /page file/.test(ev[0].text), ev[0].text);
  ok(/back to 15 GB free/.test(ev[1].text), ev[1].text);
  ok(/7\.5 GB free/.test(ev[2].text), ev[2].text);
});
await t('the episode carries over a restart: a low last row means no second disk-low, then disk-ok', async () => {
  // the last row on disk is 8 GB (from the test above): a new sampler is already in the episode
  const s = H.startHistory({ workers: () => 0, everyMs: HOUR });
  setFake({ freeDiskGB: 6 });
  await s.tick();
  eq(diskEvents(UNIT).length, 3, 'no new disk-low after the restart');
  setFake({ freeDiskGB: 100 });
  await s.tick();
  s.stop();
  eq(diskEvents(UNIT).slice(3).map((e) => e.type), ['disk-ok']);
  fs.rmSync(HIST, { force: true });
  const s2 = H.startHistory({ workers: () => 0, everyMs: HOUR });
  setFake({ freeDiskGB: 3 });
  await s2.tick();
  s2.stop();
  eq(diskEvents(UNIT).slice(4).map((e) => e.type), ['disk-low'], 'no history at start: not in an episode');
  delete process.env.HQ_RESOURCES_FAKE;
});

// =====================================================================
console.log('\n# scratch server: tools/hq.mjs serve with the short tick and fake readings');
const SRV = makeEnv('server');
PORT = await freshPort(PORT, { env: PORT_ENV });
if (PORT === NEVER) { console.log(`FAIL  never ${NEVER} (the default server port)`); process.exit(1); }
const SRT = path.join(SRV, 'runtime');
const SHIST = path.join(SRT, 'health-history.jsonl'), SHIST1 = path.join(SRT, 'health-history.1.jsonl');
const SFAKE = path.join(SRV, 'fake-resources.json');
setFake({ availGB: 6.5, commitPct: 70.5, freeDiskGB: 40, claude: 4, node: 12, browsers: 1 }, SFAKE);
// planted before the start: an older .1 (dropped by the rotation) and a 5 MB file of rows one second
// apart starting 49 h ago (about 40 000 rows, so all older than 24 h), ending with three rows of the last 3 h
const NOW0 = Date.now();
write(SHIST1, line(row(NOW0 - 3 * HOUR, { node: 777 })));
let big = '';
for (let i = 0; big.length < H.HISTORY_MAX_BYTES; i++) big += line(row(NOW0 - 49 * HOUR + i * 1000, { node: 500 }));
if (NOW0 - 49 * HOUR + big.split('\n').length * 1000 > NOW0 - 25 * HOUR) { console.log('FAIL  the planted rows reach into the last 24 h: fix the fixture'); process.exit(1); }
big += [line(row(NOW0 - 3 * HOUR, { node: 601 })), line(row(NOW0 - 2 * HOUR, { node: 602 })), line(row(NOW0 - HOUR, { node: 603 }))].join('');
write(SHIST, big);
const BIG = Buffer.byteLength(big);

const LOG = path.join(SRV, `serve-${PORT}.log`);
const srvLog = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch { return ''; } };
function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
  return { ...env, ...extra };
}
const probe = (p) => new Promise((r) => { const q = http.get({ host: '127.0.0.1', port: p, path: '/health', timeout: 600 }, (res) => { res.resume(); r(true); }); q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); }); });
function req(method, p, { token } = {}) {
  const headers = { host: `127.0.0.1:${PORT}` };
  if (token) headers['x-hq-token'] = token;
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers, timeout: 30000 }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, text, json }); });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e) => resolve({ status: 0, text: e.message, json: null }));
    r.end();
  });
}
async function until(fn, ms = 8000) { for (let i = 0; i < ms / 100; i++) { if (await fn()) return true; await sleep(100); } return false; }

let srv = null;
if (await probe(PORT)) { fail++; console.log(`FAIL  port ${PORT} is in use: the server tests did not run`); }
else {
  srv = spawn(process.execPath, [HQ, 'serve', String(PORT)], {
    env: childEnv({ HQ_ENV: SRV, HQ_CLAUDE_EXE: MOCK, MOCK_CLAUDE_LOG: path.join(SRV, 'mock.log'), HQ_HEALTH_HISTORY_MS: '250', HQ_RESOURCES_FAKE: SFAKE }),
    stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')], windowsHide: true, timeout: 200000,
  });
  children.add(srv);
  try {
    let up = false;
    for (let i = 0; i < 120 && !up; i++) { up = (await req('GET', '/health')).status === 200; if (!up) await sleep(250); }
    let TOKEN = '';
    await until(() => { try { TOKEN = fs.readFileSync(path.join(SRT, `token.${PORT}`), 'utf8').trim(); } catch {} return !!TOKEN; }, 5000);
    await t('the server starts on the scratch env with the mock claude', () => ok(up && TOKEN, `server did not start: ${srvLog().slice(-400)}`));
    await t('the first tick rotates the planted 5 MB file to health-history.1.jsonl and starts a new file', async () => {
      ok(await until(() => fs.existsSync(SHIST1) && fs.statSync(SHIST1).size === BIG), `no rotation: .1 is ${fs.existsSync(SHIST1) ? fs.statSync(SHIST1).size : 'missing'} bytes, want ${BIG}`);
      ok(!readJsonl(SHIST1).some((r) => r.node === 777), 'the older .1 is still there');
      ok(await until(() => readJsonl(SHIST).length >= 1), 'no row in the new file');
      ok(fs.statSync(SHIST).size < 10000, `new file ${fs.statSync(SHIST).size} bytes`);
    });
    await t('rows land on the HQ_HEALTH_HISTORY_MS cadence with the 8 keys, the fake readings and workers 0', async () => {
      ok(await until(() => readJsonl(SHIST).length >= 8, 10000), `${readJsonl(SHIST).length} rows`);
      const rows = readJsonl(SHIST);
      for (const r of rows) eq(Object.keys(r), KEYS, 'keys');
      eq({ ...rows[0], time: null }, { time: null, availGB: 6.5, commitPct: 70.5, workers: 0, claude: 4, node: 12, browsers: 1, freeDiskGB: 40 });
      const gaps = rows.slice(1).map((r, i) => Date.parse(r.time) - Date.parse(rows[i].time)).sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)];
      ok(median >= 200 && median <= 1000, `median gap ${median} ms, want about 250 (gaps ${gaps})`);
    });
    await t('GET /api/v2/health keeps every field and returns history: the last 24 h, oldest first, across both files', async () => {
      eq((await req('GET', '/api/v2/health')).status, 401, 'without the token');
      const rowsBefore = readJsonl(SHIST).length;
      const r = await req('GET', '/api/v2/health', { token: TOKEN });
      const rowsAfter = readJsonl(SHIST).length;
      eq(r.status, 200);
      eq(Object.keys(r.json), ['time', 'pid', 'port', 'commit', 'diskCommit', 'workers', 'staleCode', 'disk', 'heartbeatAgeSec', 'ok', 'history', 'checks']);   // disk, checks: the later fields
      eq([r.json.port, r.json.ok], [PORT, true], 'heartbeat fields');
      const h = r.json.history;
      ok(Array.isArray(h) && h.length >= 11, `history length ${h?.length}`);
      eq(h.slice(0, 3).map((x) => x.node), [601, 602, 603], 'the planted rows of the last 3 h first');
      ok(h.slice(3).every((x) => x.node === 12), 'then the server rows');
      ok(!h.some((x) => x.node === 500 || x.node === 777), 'rows older than 24 h or from the dropped file');
      const times = h.map((x) => Date.parse(x.time));
      ok(times.every((x, i) => i === 0 || x >= times[i - 1]), 'oldest first');
      ok(times[0] >= Date.now() - 24 * HOUR, 'nothing older than 24 h');
      for (const x of h) eq(Object.keys(x), KEYS, 'keys');
      ok(h.length - 3 >= rowsBefore && h.length - 3 <= rowsAfter, `every row of the new file: ${h.length - 3} in history, ${rowsBefore} to ${rowsAfter} on disk`);
    });
    await t('C: under 15 GB on the server: one disk-low over many ticks, one disk-ok on recovery', async () => {
      eq(diskEvents(SRV).length, 0, 'none at 40 GB');
      setFake({ availGB: 6.5, commitPct: 70.5, freeDiskGB: 11.5 }, SFAKE);
      ok(await until(() => diskEvents(SRV).length === 1), 'no disk-low');
      const n = readJsonl(SHIST).length;
      ok(await until(() => readJsonl(SHIST).length >= n + 8, 10000), 'ticks stopped');
      eq(diskEvents(SRV).map((e) => e.type), ['disk-low'], 'after 8 more low ticks');
      setFake({ availGB: 6.5, commitPct: 70.5, freeDiskGB: 22 }, SFAKE);
      ok(await until(() => diskEvents(SRV).length === 2), 'no disk-ok');
      const m = readJsonl(SHIST).length;
      ok(await until(() => readJsonl(SHIST).length >= m + 8, 10000), 'ticks stopped');
      const ev = diskEvents(SRV);
      eq(ev.map((e) => [e.type, e.level]), [['disk-low', 'warn'], ['disk-ok', 'info']]);
      for (const e of ev) eq([Object.keys(e), e.seat, e.task, e.part], [CONTRACT, null, null, null]);
      ok(/11\.5 GB free/.test(ev[0].text) && /22 GB free/.test(ev[1].text), JSON.stringify(ev.map((e) => e.text)));
      ok(/disk low: C: 11\.5 GB free/.test(srvLog()) && /disk ok: C: 22 GB free/.test(srvLog()), 'server log lines');
    });
  } finally {
    killTree(srv);
    children.delete(srv);
  }
}

await sleep(500);
if (!KEEP) { try { fs.rmSync(T, { recursive: true, force: true }); } catch (e) { console.log(`note  scratch left at ${T}: ${e.message}`); } }
else console.log(`kept scratch ${T}`);
console.log(`\nhealth-history: ${pass} pass, ${fail} fail`);
process.exit(fail);
