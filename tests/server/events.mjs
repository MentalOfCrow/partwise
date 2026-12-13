#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Event log tests for tools/lib/events.mjs and tools/lib/api/events.mjs.
// Node 24, no packages. Runs against a fresh scratch HQ_ENV under %TEMP%\hq-events, set before
// any HQ module loads, so the real HQ folder, its runtime\ and the default server port are never touched. The API
// checks run handle() behind a real node:http server on an ephemeral 127.0.0.1 port, with the ctx
// built the way hq.mjs's v2 glue builds it.
//
//   node tests/server/events.mjs [--keep]
//
// Checks: the contract shape (keys in order, defaults, one plain line, never throws, null on bad
// input or a failed write, strictly increasing times); rotation with a small injected limit (the
// rotation's date name, read off a probe file runtime-bounds.mjs rotates, so no time zone is pinned here; -2 when taken,
// emitEvent rotates first) and the 5 MB default; since and level filters
// across a rotated file, limit, bad lines skipped; onEvents sees a line appended directly with
// fs.appendFileSync, waits for a half-written line, survives rotation, stops on unsubscribe; the
// list route, its 400s and 405, the SSE stream (opening comment, an event emitted after connect,
// replay from Last-Event-ID and ?since=, level filter, a ping after 25 s, unsubscribe on close),
// false for foreign paths. Writes in one millisecond (another writer's line, emitEvent, hqEvent)
// get unique, increasing ids and replay from each returns the next; hqEvent rotates at 5 MB.
// Takes about 40 s (one stream stays open past the 25 s ping).
// Exit code = number of failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KEEP = process.argv.includes('--keep');
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIVE_ENV = path.resolve(process.env.HQ_ENV || REPO);
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- scratch state folder, set before any HQ module loads ----------
const BASE = path.join(os.tmpdir(), 'hq-events');
fs.mkdirSync(BASE, { recursive: true });
const TMP = fs.mkdtempSync(path.join(BASE, 'events-'));
if (same(TMP, LIVE_ENV) || same(TMP, REPO)) { console.log('refusing: scratch HQ_ENV resolved to a real HQ folder'); process.exit(2); }
process.env.HQ_ENV = TMP;
delete process.env.CLAUDE_CONFIG_DIR;
const RT = path.join(TMP, 'runtime');

const E = await import(pathToFileURL(path.join(REPO, 'tools', 'lib', 'events.mjs')).href);
const A = await import(pathToFileURL(path.join(REPO, 'tools', 'lib', 'api', 'events.mjs')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  return ok;
}
const FILE = path.join(RT, 'events.jsonl');
const lines = (f = FILE) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const resetRuntime = () => { fs.rmSync(RT, { recursive: true, force: true }); fs.mkdirSync(RT, { recursive: true }); };
// the day the rotation names a file with (runtime-bounds.mjs rotateIfBig, which events.mjs uses), read off a 1-byte probe
// file it rotates in the scratch folder (outside runtime\): no time zone is pinned here
const RB = await import(pathToFileURL(path.join(REPO, 'tools', 'lib', 'runtime-bounds.mjs')).href);
let probes = 0;
const rotationDay = () => { const dir = path.join(TMP, 'day probe'); fs.mkdirSync(dir, { recursive: true }); const p = path.join(dir, `probe${++probes}.log`); fs.writeFileSync(p, 'x'); return (path.basename(RB.rotateIfBig(p, 1) || '').match(/-(\d{4}-\d\d-\d\d)(?:-\d+)?\.log$/) || [])[1] || null; };
async function until(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return !!fn(); }

// ---------- 1. contract shape ----------
resetRuntime();
check('eventsFile() is <HQ_ENV>\\runtime\\events.jsonl', same(E.eventsFile(), FILE), E.eventsFile());
const KEYS = ['time', 'type', 'level', 'seat', 'task', 'part', 'text'];
const ev1 = E.emitEvent({ type: 'part-start', seat: 'worker-8', task: '20260101-0900-a1b2', part: 3, text: 'part 3 started\n  on   worker-8 ' });
check('emitEvent returns the event with keys in contract order', ev1 && JSON.stringify(Object.keys(ev1)) === JSON.stringify(KEYS), JSON.stringify(ev1 && Object.keys(ev1)));
check('the file line is exactly the returned event, keys in order', lines().length === 1 && lines()[0] === JSON.stringify(ev1), lines()[0]);
check('time is ISO and close to now', ev1 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(ev1.time) && Math.abs(Date.parse(ev1.time) - Date.now()) < 5000, ev1?.time);
check('text is one plain line', ev1?.text === 'part 3 started on worker-8', ev1?.text);
check('values kept: type, level info by default, seat, task, part number', ev1?.type === 'part-start' && ev1.level === 'info' && ev1.seat === 'worker-8' && ev1.task === '20260101-0900-a1b2' && ev1.part === 3);
const ev2 = E.emitEvent({ type: 'hq-up', text: 'HQ up' });
check('seat, task and part default to null', ev2 && ev2.seat === null && ev2.task === null && ev2.part === null && ev2.level === 'info');
const ev3 = E.emitEvent({ type: 'limit-hit', level: 'warn', part: '4', text: 'x' });
check('part given as a numeric string becomes a number', ev3?.part === 4);
check('times strictly increase within the process', Date.parse(ev1.time) < Date.parse(ev2.time) && Date.parse(ev2.time) < Date.parse(ev3.time));
let threw = false, bad = [];
try {
  bad = [E.emitEvent(), E.emitEvent(null), E.emitEvent({ text: 'no type' }), E.emitEvent({ type: 'Not Kebab', text: 'x' }), E.emitEvent({ type: 'ok-type', level: 'error', text: 'x' }), E.emitEvent({ type: 'ok-type', text: 'x' }, null)];
} catch { threw = true; }
check('emitEvent never throws; null for missing or bad type and bad level', !threw && bad.slice(0, 5).every((x) => x === null) && bad[5]?.type === 'ok-type', JSON.stringify(bad));
check('level null means info', E.emitEvent({ type: 'ok-type', level: null, text: 'x' })?.level === 'info');
// a failed write: events.jsonl is a directory
resetRuntime();
fs.mkdirSync(FILE);
let failed;
try { failed = E.emitEvent({ type: 'flag', level: 'high', text: 'cannot write' }); } catch { failed = 'threw'; }
check('a failed write returns null and does not throw', failed === null, String(failed));
fs.rmdirSync(FILE);
check('LEVELS is info, warn, high', JSON.stringify(E.LEVELS) === '["info","warn","high"]');

// ---------- 2. rotation ----------
resetRuntime();
check('the default rotation limit is 5 MB', E.ROTATE_BYTES === 5 * 1024 * 1024, String(E.ROTATE_BYTES));
check('rotateIfBig: no file -> null', E.rotateIfBig(10) === null);
E.emitEvent({ type: 'part-end', text: 'small' });
check('rotateIfBig: below the limit -> null, file kept', E.rotateIfBig(1 << 20) === null && fs.existsSync(FILE));
check('rotateIfBig() with the default 5 MB leaves a small file alone', E.rotateIfBig() === null && fs.existsSync(FILE));
for (let i = 0; i < 5; i++) E.emitEvent({ type: 'part-end', text: `line ${i}` });
const before = lines();
const r1 = E.rotateIfBig(100);
const want1 = path.join(RT, `events-${rotationDay()}.jsonl`);
check('rotateIfBig(100) renames to events-<date>.jsonl and returns the path', r1 && same(r1, want1), String(r1));
check('the rotated file holds every line; events.jsonl is gone', JSON.stringify(lines(want1)) === JSON.stringify(before) && !fs.existsSync(FILE));
for (let i = 0; i < 5; i++) E.emitEvent({ type: 'part-end', text: `second ${i}` });
const r2 = E.rotateIfBig(100);
check('a taken name gets -2', r2 && same(r2, path.join(RT, `events-${rotationDay()}-2.jsonl`)) && lines(want1).length === before.length, String(r2));
// emitEvent rotates first when the file is at the limit
for (let i = 0; i < 5; i++) E.emitEvent({ type: 'part-end', text: `third ${i}` });
const third = lines();
const big = fs.statSync(FILE).size;
const evR = E.emitEvent({ type: 'part-resume', text: 'after rotation' }, { maxBytes: big });
check('emitEvent with an injected limit rotates first, then writes into a fresh file',
  evR && lines().length === 1 && lines()[0] === JSON.stringify(evR) && JSON.stringify(lines(path.join(RT, `events-${rotationDay()}-3.jsonl`))) === JSON.stringify(third));
check('emitEvent below the limit does not rotate', E.emitEvent({ type: 'part-end', text: 'x' }, { maxBytes: 1 << 20 }) && lines().length === 2 && E.rotatedFiles().length === 3);
check('rotatedFiles() lists oldest first by date and suffix', E.rotatedFiles().map((f) => path.basename(f)).join(',') === [`events-${rotationDay()}.jsonl`, `events-${rotationDay()}-2.jsonl`, `events-${rotationDay()}-3.jsonl`].join(','));

// ---------- 3. readEvents across a rotated file ----------
resetRuntime();
// an older rotated file that must not be read (only the newest rotated file is)
fs.writeFileSync(path.join(RT, 'events-2026-01-01.jsonl'), JSON.stringify({ time: '2026-01-01T00:00:00.000Z', type: 'old', level: 'high', seat: null, task: null, part: null, text: 'too old' }) + '\n');
const a = E.emitEvent({ type: 'task-dispatched', text: 'A' });
const b = E.emitEvent({ type: 'limit-hit', level: 'warn', text: 'B' });
const c = E.emitEvent({ type: 'login-expired', level: 'high', text: 'C' });
E.rotateIfBig(1);
// another writer appends directly, with an extra key after text, plus bad lines that are skipped
const d = { time: new Date(Date.now() + 5).toISOString(), type: 'batch-start', level: 'info', seat: null, task: null, part: null, text: 'D', extra: 1 };
fs.appendFileSync(FILE, JSON.stringify(d) + '\nnot json\n[1,2]\n{"type":"no-time"}\n{"time":"never","type":"bad-time"}\n\n');
await sleep(10);
const e = E.emitEvent({ type: 'pause-on', level: 'high', text: 'E' });
const texts = (list) => list.map((x) => x.text).join('');
check('readEvents() reads the newest rotated file too, oldest first, bad lines skipped', texts(E.readEvents()) === 'ABCDE', texts(E.readEvents()));
check('events from other writers keep their extra keys', E.readEvents().find((x) => x.text === 'D')?.extra === 1);
check('since older than the current file: B C D E', texts(E.readEvents({ since: a.time })) === 'BCDE', texts(E.readEvents({ since: a.time })));
check('since inside the rotated file: only after it', texts(E.readEvents({ since: b.time })) === 'CDE', texts(E.readEvents({ since: b.time })));
check('since inside the current file: E only', texts(E.readEvents({ since: d.time })) === 'E', texts(E.readEvents({ since: d.time })));
check('since after the last event: nothing', E.readEvents({ since: e.time }).length === 0);
check('level warn: B C E (at or above)', texts(E.readEvents({ level: 'warn' })) === 'BCE', texts(E.readEvents({ level: 'warn' })));
check('level high with since: C E', texts(E.readEvents({ level: 'high', since: a.time })) === 'CE', texts(E.readEvents({ level: 'high', since: a.time })));
check('level info: everything', texts(E.readEvents({ level: 'info' })) === 'ABCDE');
check('limit without since: the last n', texts(E.readEvents({ limit: 2 })) === 'DE', texts(E.readEvents({ limit: 2 })));
check('limit with since: the first n after since (page forward)', texts(E.readEvents({ since: a.time, limit: 2 })) === 'BC', texts(E.readEvents({ since: a.time, limit: 2 })));
check('no events file at all: []', (() => { fs.renameSync(FILE, FILE + '.x'); const r = E.readEvents({ since: e.time }); fs.renameSync(FILE + '.x', FILE); return Array.isArray(r) && r.length === 0; })());
check('parseSince: ISO with a zone ok; date only, words, no zone rejected',
  Number.isFinite(E.parseSince('2026-10-14T02:30:00.000Z')) && Number.isFinite(E.parseSince('2026-10-14T08:00:00+02:00')) &&
  [null, '', 'yesterday', '2026-10-14', '2026-10-14T02:30:00', '2026-13-45T99:00:00Z'].every((v) => !Number.isFinite(E.parseSince(v))));

// ---------- 4. onEvents ----------
resetRuntime();
E.emitEvent({ type: 'hq-up', text: 'before subscribe' });
const got = [];
const unsub = E.onEvents((x) => got.push(x));
check('onEvents returns an unsubscribe function', typeof unsub === 'function' && E.subscriberCount() === 1);
const direct = { time: new Date().toISOString(), type: 'other-writer-event', level: 'warn', seat: 'worker-14', task: null, part: null, text: 'appended directly' };
fs.appendFileSync(FILE, JSON.stringify(direct) + '\n');
check('onEvents sees a line appended directly with fs.appendFileSync', await until(() => got.some((x) => x.text === 'appended directly')), JSON.stringify(got));
check('lines written before subscribing are not delivered', !got.some((x) => x.text === 'before subscribe'));
const viaEmit = E.emitEvent({ type: 'merge', text: 'via emitEvent' });
check('onEvents sees emitEvent lines', await until(() => got.some((x) => x.time === viaEmit.time)));
// a half-written line waits until it is complete
const half = JSON.stringify({ time: new Date().toISOString(), type: 'half-line', level: 'info', seat: null, task: null, part: null, text: 'half' });
fs.appendFileSync(FILE, half.slice(0, 30));
await sleep(E.POLL_MS * 1.6);
check('a half-written line is not delivered yet', !got.some((x) => x.type === 'half-line'));
fs.appendFileSync(FILE, half.slice(30) + '\n');
check('it is delivered once complete', await until(() => got.some((x) => x.type === 'half-line')));
// rotation between two polls: the tail of the old file and the new file both arrive, in order
await sleep(E.POLL_MS * 1.2);
const n0 = got.length;
fs.appendFileSync(FILE, JSON.stringify({ ...direct, time: new Date().toISOString(), text: 'last line before rotation' }) + '\n');
const rot = E.rotateIfBig(1);
fs.appendFileSync(FILE, JSON.stringify({ ...direct, time: new Date().toISOString(), text: 'first line after rotation' }) + '\n');
check('rotation happened between polls', !!rot);
check('onEvents survives rotation: old tail, then the new file', await until(() => got.length >= n0 + 2) && got.slice(n0).map((x) => x.text).join('|') === 'last line before rotation|first line after rotation', got.slice(n0).map((x) => x.text).join('|'));
const got2 = [];
const unsub2 = E.onEvents((x) => got2.push(x));
E.emitEvent({ type: 'part-end', text: 'two subscribers' });
check('two subscribers both get a new line', await until(() => got.some((x) => x.text === 'two subscribers') && got2.some((x) => x.text === 'two subscribers')));
unsub();
unsub2();
check('unsubscribe removes the subscriber', E.subscriberCount() === 0);
const n1 = got.length;
E.emitEvent({ type: 'part-end', text: 'after unsubscribe' });
await sleep(E.POLL_MS * 1.6);
check('no delivery after unsubscribe', got.length === n1);
check('a throwing subscriber does not stop the others', await (async () => {
  const seen = [];
  const u1 = E.onEvents(() => { throw new Error('boom'); });
  const u2 = E.onEvents((x) => seen.push(x));
  E.emitEvent({ type: 'part-end', text: 'throw test' });
  const ok = await until(() => seen.some((x) => x.text === 'throw test'));
  u1(); u2();
  return ok;
})());

// ---------- 4b. unique ids across writers, and hqEvent rotates ----------
// The SSE id is the event's time. Another writer's line and an emitEvent (or hqEvent) in the same millisecond
// must still get two ids, the later one after the earlier, so replay from the first id returns the second.
resetRuntime();
const H = await import(pathToFileURL(path.join(REPO, 'tools', 'hq.mjs')).href);
await sleep(50);
const realNow = Date.now;
const X = realNow() + 5;                       // past anything this process wrote, so only the file says X is taken
try {
  Date.now = () => X;                          // every write below happens in the same millisecond
  const other = { time: new Date(X).toISOString(), type: 'effort-refused', level: 'warn', seat: null, task: null, part: null, text: 'another writer, same ms' };
  fs.appendFileSync(FILE, JSON.stringify(other) + '\n');
  const s1 = E.emitEvent({ type: 'part-start', text: 'emitted in the same ms' });
  const s2 = H.hqEvent({ type: 'merge', text: 'hqEvent in the same ms', sha: 'abc1234' });
  const s3 = E.emitEvent({ type: 'part-end', text: 'emitted again in the same ms' });
  const ids = [other.time, s1?.time, s2?.time, s3?.time];
  check('same millisecond: four writes, four different ids, strictly increasing in file order', new Set(ids).size === 4 && ids.every((t, i) => i === 0 || Date.parse(t) > Date.parse(ids[i - 1])) && JSON.stringify(lines().map((l) => JSON.parse(l).time)) === JSON.stringify(ids), ids.join(' '));
  check('replay from the other writer\'s id returns the event written after it in the same ms', texts(E.readEvents({ since: other.time })) === [s1, s2, s3].map((x) => x?.text).join(''), texts(E.readEvents({ since: other.time })));
  check('replay from the first emitted id returns the hqEvent and the next one', texts(E.readEvents({ since: s1.time })) === s2.text + s3.text, texts(E.readEvents({ since: s1.time })));
  check('hqEvent keeps the contract order and its extra keys after text', JSON.stringify(Object.keys(s2 || {})) === JSON.stringify([...KEYS, 'sha']) && s2.sha === 'abc1234' && lines()[2] === JSON.stringify(s2), JSON.stringify(s2));
} finally { Date.now = realNow; }
check('an old id (plain ISO ms, as before) still replays', texts(E.readEvents({ since: new Date(X - 1).toISOString() })).startsWith('another writer, same ms'));
// hqEvent goes through the rotating writer: at the default 5 MB it rotates first
resetRuntime();
fs.writeFileSync(FILE, JSON.stringify({ time: new Date().toISOString(), type: 'filler', level: 'info', seat: null, task: null, part: null, text: 'x'.repeat(E.ROTATE_BYTES) }) + '\n');
const bigSize = fs.statSync(FILE).size;
const hv = H.hqEvent({ type: 'flag', level: 'high', text: 'FLAG F-TEST [high] after 5 MB', id: 'F-TEST', severity: 'high' });
const rotatedTo = path.join(RT, `events-${rotationDay()}.jsonl`);
check('hqEvent at the 5 MB limit rotates events.jsonl first (the old file kept whole under its date)', fs.existsSync(rotatedTo) && fs.statSync(rotatedTo).size === bigSize, String(fs.existsSync(rotatedTo) && fs.statSync(rotatedTo).size));
check('then writes its event into a fresh events.jsonl', lines().length === 1 && lines()[0] === JSON.stringify(hv) && hv.id === 'F-TEST', lines()[0]?.slice(0, 200));
check('hqEvent below the limit does not rotate again', H.hqEvent({ type: 'merge', text: 'small' }) && lines().length === 2 && E.rotatedFiles().length === 1);

// ---------- 5. the API behind a real http server ----------
resetRuntime();
// send() and ctx exactly as hq.mjs's serve() builds them for the v2 glue
const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const logs = [];
let port = 0;
const server = http.createServer(async (req, res) => {
  try {
    let url;
    try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch { return send(res, 400, { error: 'bad url' }); }
    const body = req.method === 'POST' ? {} : null;
    if (url.startsWith('/api/v2/')) {
      const ctx = { url, query: new URLSearchParams(String(req.url || '').split('?')[1] || ''), port, log: (m) => logs.push(m), send, getData: async () => ({}), remote: null };
      if ((await A.handle(req, res, body, ctx)) !== false) return;
    }
    send(res, 404, { error: `no route ${req.method} ${url}` });
  } catch (err) { if (!res.headersSent) send(res, 500, { error: err.message }); else res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
port = server.address().port;
function request(method, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => (s += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch {} resolve({ status: res.statusCode, headers: res.headers, text: s, json }); });
    });
    req.on('error', reject); req.end();
  });
}
// an SSE client that collects frames until closed
function sse(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const client = { raw: '', frames: [], status: 0, headers: {}, close: null };
    const req = http.get({ host: '127.0.0.1', port, path: p, headers: { accept: 'text/event-stream', ...headers } }, (res) => {
      client.status = res.statusCode; client.headers = res.headers;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        client.raw += chunk;
        const blocks = client.raw.split('\n\n');
        client.raw = blocks.pop();
        for (const blk of blocks) {
          const f = { comments: [], id: null, event: null, data: null, retry: null };
          for (const line of blk.split('\n')) {
            if (line.startsWith(':')) f.comments.push(line);
            else if (line.startsWith('id: ')) f.id = line.slice(4);
            else if (line.startsWith('event: ')) f.event = line.slice(7);
            else if (line.startsWith('data: ')) f.data = JSON.parse(line.slice(6));
            else if (line.startsWith('retry: ')) f.retry = Number(line.slice(7));
          }
          client.frames.push(f);
        }
      });
      res.on('error', () => {});
      resolve(client);
    });
    client.close = () => req.destroy();
    req.on('error', (err) => { if (!client.status) reject(err); });
  });
}
const evFrames = (cl) => cl.frames.filter((f) => f.data);
// held open through the whole API section, checked for a ": ping" comment at the end (after 25 s)
const pinger = await sse('/api/v2/events/stream');
const pingerAt = Date.now();
await until(() => E.subscriberCount() === 1);
const base = E.subscriberCount();

const x1 = E.emitEvent({ type: 'task-dispatched', seat: 'worker-8', task: 'T1', text: 'x1' });
const x2 = E.emitEvent({ type: 'limit-hit', level: 'warn', seat: 'worker-8', task: 'T1', part: 2, text: 'x2' });
const x3 = E.emitEvent({ type: 'login-expired', level: 'high', seat: 'worker-14', text: 'x3' });
let r = await request('GET', '/api/v2/events');
check('GET /api/v2/events -> 200 { events, now }', r.status === 200 && Array.isArray(r.json?.events) && Number.isFinite(Date.parse(r.json?.now)) && r.headers['content-type'] === 'application/json', r.text.slice(0, 200));
check('the list holds the events, oldest first, exactly as written', JSON.stringify(r.json?.events) === JSON.stringify([x1, x2, x3]));
r = await request('GET', `/api/v2/events?since=${encodeURIComponent(x1.time)}`);
check('since filter: after x1', texts(r.json?.events || []) === 'x2x3', r.text.slice(0, 200));
r = await request('GET', '/api/v2/events?level=high');
check('level filter: high only', texts(r.json?.events || []) === 'x3');
r = await request('GET', `/api/v2/events?level=warn&since=${encodeURIComponent(x1.time)}&limit=1`);
check('since + level + limit together', r.status === 200 && texts(r.json?.events || []) === 'x2', r.text.slice(0, 200));
r = await request('GET', '/api/v2/events?limit=5000');
check('limit above 1000 is capped, not refused', r.status === 200 && r.json?.events?.length === 3);
r = await request('GET', '/api/v2/events?since=&level=');
check('empty since and level are the same as absent', r.status === 200 && r.json?.events?.length === 3);
for (const [q, what] of [['since=yesterday', 'since'], ['since=2026-10-14', 'since'], ['since=2026-10-14T10:00:00', 'since'], ['since=2026-99-99T10:00:00Z', 'since'], ['level=debug', 'level'], ['level=HIGH', 'level'], ['limit=abc', 'limit'], ['limit=0', 'limit'], ['limit=-5', 'limit']]) {
  r = await request('GET', `/api/v2/events?${q}`);
  check(`400 on ${q}`, r.status === 400 && typeof r.json?.error === 'string' && r.json.error.includes(what), `${r.status} ${r.text}`);
}
r = await request('GET', '/api/v2/events/stream?level=loud');
check('the stream answers 400 on a bad level too', r.status === 400 && r.json?.error?.includes('level'));
r = await request('POST', '/api/v2/events');
check('POST on the events route -> 405', r.status === 405);
for (const p of ['/api/v2/pause', '/api/v2/eventsx', '/api/v2/events/streams', '/api/v2/events/', '/api/v2/overview']) {
  r = await request('GET', p);
  check(`handle() returns false for ${p} (the glue answers 404)`, r.status === 404, String(r.status));
}
const fakeRes = { writeHead() { throw new Error('wrote'); }, end() { throw new Error('wrote'); } };
check('handle() returns false directly for a foreign path without touching res', (await A.handle({ method: 'GET', headers: {} }, fakeRes, null, { url: '/api/v2/devices', query: new URLSearchParams(), send }) ) === false);
check('the ping interval is 25 s', A.PING_MS === 25000);

// SSE: live event after connect
const live = await sse('/api/v2/events/stream');
check('stream: 200 text/event-stream, no-store', live.status === 200 && /^text\/event-stream/.test(live.headers['content-type'] || '') && live.headers['cache-control'] === 'no-store', JSON.stringify(live.headers));
check('stream: an opening comment first', await until(() => live.frames.length >= 1) && live.frames[0].comments.length >= 1 && !live.frames[0].data, JSON.stringify(live.frames[0]));
check('stream: no replay without Last-Event-ID or since', (await sleep(300), evFrames(live).length === 0), JSON.stringify(evFrames(live)));
check('stream: one subscriber per connected client', base === 1 && E.subscriberCount() === base + 1, String(E.subscriberCount()));
const y1 = E.emitEvent({ type: 'part-start', seat: 'worker-8', task: 'T1', part: 1, text: 'emitted after connect' });
check('stream: an event emitted after connect arrives as id / event / data', await until(() => evFrames(live).length >= 1) && evFrames(live)[0].id === y1.time && evFrames(live)[0].event === 'part-start' && JSON.stringify(evFrames(live)[0].data) === JSON.stringify(y1), JSON.stringify(evFrames(live)));
const directLine = { time: new Date(Date.now() + 2).toISOString(), type: 'batch-report', level: 'info', seat: null, task: null, part: null, text: 'from another writer' };
await sleep(5);
fs.appendFileSync(FILE, JSON.stringify(directLine) + '\n');
check('stream: a line another writer appends directly arrives too', await until(() => evFrames(live).some((f) => f.event === 'batch-report')));
live.close();
check('stream: the server unsubscribes when the client closes', await until(() => E.subscriberCount() === base), String(E.subscriberCount()));

// SSE: replay from Last-Event-ID, then live, no duplicates
const replay = await sse('/api/v2/events/stream', { 'last-event-id': x1.time });
check('replay with Last-Event-ID: every event after that id, in order', await until(() => evFrames(replay).length >= 4) && evFrames(replay).slice(0, 4).map((f) => f.data.text).join('|') === 'x2|x3|emitted after connect|from another writer', evFrames(replay).map((f) => f.data.text).join('|'));
check('replay ids are the event times', evFrames(replay)[0]?.id === x2.time && evFrames(replay)[1]?.id === x3.time);
const y2 = E.emitEvent({ type: 'part-end', level: 'info', seat: 'worker-8', task: 'T1', part: 1, text: 'live after replay' });
check('replay then live: the next event arrives once', await until(() => evFrames(replay).some((f) => f.id === y2.time)) && (await sleep(E.POLL_MS * 1.5), evFrames(replay).length === 5), evFrames(replay).map((f) => f.data.text).join('|'));
replay.close();
const viaQuery = await sse(`/api/v2/events/stream?since=${encodeURIComponent(x3.time)}&level=info`);
check('replay with ?since=', await until(() => evFrames(viaQuery).length >= 3) && evFrames(viaQuery)[0].data.text === 'emitted after connect', evFrames(viaQuery).map((f) => f.data.text).join('|'));
viaQuery.close();
const both = await sse(`/api/v2/events/stream?since=${encodeURIComponent(x1.time)}`, { 'last-event-id': y1.time });
check('Last-Event-ID wins over ?since=', await until(() => evFrames(both).length >= 2) && evFrames(both)[0].data.text === 'from another writer', evFrames(both).map((f) => f.data.text).join('|'));
both.close();
const badHeader = await sse(`/api/v2/events/stream?since=${encodeURIComponent(x2.time)}`, { 'last-event-id': 'garbage' });
check('a bad Last-Event-ID is ignored (falls back to ?since=)', badHeader.status === 200 && await until(() => evFrames(badHeader).length >= 1) && evFrames(badHeader)[0].data.text === 'x3', evFrames(badHeader).map((f) => f.data.text).join('|'));
badHeader.close();
const high = await sse(`/api/v2/events/stream?level=high&since=${encodeURIComponent(x1.time)}`);
await until(() => evFrames(high).length >= 1);
E.emitEvent({ type: 'pause-on', level: 'high', text: 'kill switch on' });
E.emitEvent({ type: 'part-start', level: 'info', text: 'not high' });
check('stream level filter: replay and live keep only high', await until(() => evFrames(high).length >= 2) && (await sleep(E.POLL_MS * 1.5), evFrames(high).map((f) => f.data.text).join('|') === 'x3|kill switch on'), evFrames(high).map((f) => f.data.text).join('|'));
high.close();
await sleep(Math.max(0, pingerAt + A.PING_MS + 1500 - Date.now()));
check('stream: a ": ping" comment after 25 s', pinger.frames.some((f) => f.comments.includes(': ping')), JSON.stringify(pinger.frames.map((f) => f.comments)));
pinger.close();
check('every stream unsubscribed after its client closed', await until(() => E.subscriberCount() === 0), String(E.subscriberCount()));

await new Promise((r2) => server.close(r2));
if (!KEEP) fs.rmSync(TMP, { recursive: true, force: true });
else console.log(`kept ${TMP}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail);
