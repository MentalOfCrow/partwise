#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The server's own log (tools/lib/server-log.mjs). Node 24, no packages, mock claude only, nothing paid. Every file
// lives in a scratch HQ_ENV under %TEMP%\hq-server-log; HQ_SERVER_LOG points into it.
// 1. Who writes: the live port on the real folder or HQ_SERVER_LOG only; logPath() and logName(); nothing before
//    openServerLog; a scratch server without HQ_SERVER_LOG writes nothing.
// 2. Append: one line per call, sync, a stack's continuation lines indented, the "server starting" line first.
// 3. Rotation at 5 MB: a write that would pass MAX_BYTES moves the file to hq-server.log.1, one old file kept.
// 4. Never throws: odd values, a path it cannot create, a closed log.
// 5. The fatal hook (child processes, openServerLog and installExitRecord as serve calls them): an uncaught exception
//    and an unhandled rejection each leave one "fatal" line, and the exit code is the same as without the hook.
// Every death leaves its reason on disk, and the server's stderr is kept.
// Made-up keys only, built at run time; the folders of sections 6 to 10 have a space in their names, as a state folder may.
// 6. The exit record in this process: exitPath() and errLogPath(); installExitRecord only where the log is written,
//    one uncaughtExceptionMonitor hook and never an uncaughtException or unhandledRejection listener; recordExit's
//    line and hq-exit.json { code, reason, at }, redacted, one line, cut, never throwing; signalExit writes both before
//    it calls exit(130) (a stand-in exit: Windows cannot send a test process a real SIGTERM).
// 7. Children: a crash whose message holds a key (a throw, a rejection) exits as without the record, with
//    listenerCount('uncaughtException') and ('unhandledRejection') 0, hq-exit.json { code: 1, ... }, exactly one
//    redacted exit line, the trace in hq-server.err.log, no piece of the key on disk; a signal raised in a child with
//    the handler serve installs exits 130 after the same line and file.
// 8. The kept stderr: hq-server.err.log next to the log; every write still reaches the stream; lines stamped and
//    redacted, Buffers decoded, text without a newline kept until one (or a recordExit) comes; the 5 MB size rule at the
//    start and during the run (hq-server.err-<date>[-n].log, those over 14 days deleted; the date is the day the
//    rotation itself names a file with, read off a probe file, so no time zone is pinned here); a child's real stderr.
// 9. Real servers on PORT (tests/lib/ports.mjs testPort: --port, HQ_TEST_PORT, the HQ_PORTS lease, else a free pool
//    port): a scratch HQ with HQ_SERVER_LOG (and HQ_ELEVATED_FIELD=1, so it logs its rights line) logs its boot lines
//    and the task index warm-up, naming Partwise ("Partwise up on port"), with no "HQ up" or "live HQ" in them and the
//    plain rights line "rights: unknown (this build does not read them); nothing flagged"; a boot that dies (the port
//    is taken) leaves the fatal line and hq-exit.json, with the same exit code as the same boot without the log; a CLI
//    command writes no log.
// 10. hq.mjs serve on PORT with a preloaded probe: once it answers, the probe reads the listener counts, writes a line
//    with a key to stderr and raises SIGINT; serve's own handler writes hq-exit.json and the exit line, then exits 130
//    (its exit listeners still run); the line is in hq-server.err.log, redacted.
// 11. The wiring (source): serve calls openServerLog, installExitRecord and keepStderr once each, its signal handlers
//    exit through signalExit, and neither hq.mjs nor server-log.mjs adds an uncaughtException or unhandledRejection
//    listener.
// 12. The boot lines of a fresh clone's first start (tools/lib/health.mjs, in a child on a scratch folder, called as a
//    real state folder on a spare port starts them: scratch false, not the live folder, not the default port): the heartbeat
//    line names the default Partwise port, the up line says "Partwise up on port", the rights line is the plain one,
//    and no line says "HQ up" or "live HQ".
//
//   node tests/server/server-log.mjs [--port <p>] [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testPort, NEVER } from '../lib/ports.mjs';   // NEVER: the default server port

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const RUN = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const T = path.join(os.tmpdir(), 'hq-server-log', `log-${RUN}`);
const PORT = await testPort();
if (PORT === NEVER) { console.log(`FAIL  never ${NEVER} (the default server port)`); process.exit(1); }
const HQ = path.join(ROOT, 'tools', 'hq.mjs');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
const LIB = pathToFileURL(path.join(ROOT, 'tools', 'lib', 'server-log.mjs')).href;
const HEALTH_LIB = pathToFileURL(path.join(ROOT, 'tools', 'lib', 'health.mjs')).href;
// the boot lines name Partwise: these old wordings must not come back, and the rights line is the plain one
const OLD_WORDING = /\bHQ up\b|\blive HQ\b/;
const RIGHTS_LINE = 'rights: unknown (this build does not read them); nothing flagged';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const json = (v) => JSON.stringify(v);
// made-up secrets, built at run time (the guard refuses some key shapes as literals): redactText masks the first as
// TOKEN=<redacted> (an assignment) and the second as the value of a secret env variable
const FAKE_VALUE = ['fake', 'not', 'a', 'real', 'value', 'test'].join('X');
const FAKE = ['TOK', 'EN=', FAKE_VALUE].join('');
const ENV_VALUE = ['fake', 'env', 'value', 'test'].join('Y');
// true when any 8 chars in a row of the secret are in the text
const hasPiece = (text, secret = FAKE_VALUE, n = 8) => { const s = String(text ?? ''); for (let i = 0; i + n <= secret.length; i++) if (s.includes(secret.slice(i, i + n))) return true; return false; };
const exitLines = (text) => String(text || '').match(/^\[[^\]]+\] exit .*/gm) || [];
const STAMP = /^\[\d{4}-\d\d-\d\d \d\d:\d\d\] /;
const DAY = 24 * 3600 * 1000;
// the day the rotation names a file with (runtime-bounds.mjs rotateIfBig, which server-log.mjs uses), read off a 1-byte
// probe file it rotates, and a day n days from another: no time zone is pinned here
let probes = 0;
const bucket = () => { const dir = path.join(T, 'day probe'); fs.mkdirSync(dir, { recursive: true }); const p = path.join(dir, `probe${++probes}.log`); fs.writeFileSync(p, 'x'); return (path.basename(RB.rotateIfBig(p, 1) || '').match(/-(\d{4}-\d\d-\d\d)(?:-\d+)?\.log$/) || [])[1] || null; };
const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 500)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
async function waitFor(fn, ms = 10000, step = 100) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return await fn(); }
function makeEnv(name) {
  const env = path.join(T, name);
  for (const d of ['comms\\presence', 'runtime', 'tasks']) fs.mkdirSync(path.join(env, d), { recursive: true });
  return env;
}
function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
  return { ...env, ...extra };
}
// a child run with its exit code and output (async, so this process keeps serving its own sockets)
function run(args, env, ms = 60000) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, args, { env, windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    const t = setTimeout(() => spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }), ms);
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

// ---------- the in-process scratch env (set before the module loads) ----------
const UNIT = makeEnv('unit');
for (const k of Object.keys(process.env)) if (/^HQ_SERVER_LOG$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = UNIT;
const SL = await import('../../tools/lib/server-log.mjs');
const RB = await import('../../tools/lib/runtime-bounds.mjs');

await section('1. who writes the log, and where', async () => {
  check('logPath(): <HQ_ENV>\\runtime\\hq-server.log, or HQ_SERVER_LOG when set', path.resolve(SL.logPath()) === path.resolve(UNIT, 'runtime', 'hq-server.log') && SL.logPath({ HQ_SERVER_LOG: path.join(T, 'x.log') }) === path.resolve(T, 'x.log'), SL.logPath());
  check('writesLog: the default port on the real folder yes; the default port scratch, another port, a CLI (no port) no; HQ_SERVER_LOG yes',
    SL.writesLog({ port: NEVER, scratch: false, env: {} }) && !SL.writesLog({ port: NEVER, scratch: true, env: {} }) && !SL.writesLog({ port: PORT, scratch: false, env: {} })
    && !SL.writesLog({ scratch: false, env: {} }) && SL.writesLog({ port: PORT, scratch: true, env: { HQ_SERVER_LOG: 'x' } }));
  check('MAX_BYTES is 5 MB', SL.MAX_BYTES === 5 * 1024 * 1024);
  check('serverLog before openServerLog: false, no file', SL.serverLog('[x] early') === false && !fs.existsSync(SL.logPath()));
  check('openServerLog on a scratch port without HQ_SERVER_LOG: null, no file', SL.openServerLog({ port: PORT, env: {} }) === null && SL.serverLog('[x] still closed') === false && !fs.existsSync(SL.logPath()));
  check('logName() of the default file: runtime\\hq-server.log', SL.logName() === path.join('runtime', 'hq-server.log'), SL.logName());
});

const FILE = path.join(UNIT, 'logs', 'hq-server.log');
await section('2. append', async () => {
  // the start line opens under a made-up whole-hour zone 3 hours ahead of offset zero, set here through TZ and put back
  // right after (built from pieces; the Etc names count the other way round), so its stamp shows whose clock it reads
  const AHEAD = 3, MADE_UP = `${['Et', 'c/'].join('')}${['G', 'MT'].join('')}-${AHEAD}`;
  const tzWas = process.env.TZ;
  process.env.TZ = MADE_UP;
  const t0 = Date.now();
  const f = SL.openServerLog({ port: PORT, env: { HQ_SERVER_LOG: FILE } });
  const t1 = Date.now();
  if (tzWas === undefined) delete process.env.TZ; else process.env.TZ = tzWas;
  check('openServerLog with HQ_SERVER_LOG: the file, its folder made', f === path.resolve(FILE) && fs.existsSync(FILE), f);
  check('logName() names the open file', SL.logName() === path.join('logs', 'hq-server.log'), SL.logName());
  const first = read(FILE).split('\n')[0];
  check('the first line: "[YYYY-MM-DD HH:MM] server starting: port <port>, pid <pid>, node <version>"', new RegExp(`^\\[\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\\] server starting: port ${PORT}, pid ${process.pid}, node v\\d+`).test(first), first);
  const stampAt = (t, hours) => `[${new Date(t + hours * 3600000).toISOString().slice(0, 16).replace('T', ' ')}] `;
  check('the stamp is local time: under the made-up zone it reads that zone\'s clock (3 hours ahead), not offset zero\'s', [t0, t1].some((t) => first.startsWith(stampAt(t, AHEAD))) && ![t0, t1].some((t) => first.startsWith(stampAt(t, 0))), json({ first, want: stampAt(t0, AHEAD) }));
  check('serverLog: true per line, appended in order', SL.serverLog('[t] one') && SL.serverLog('[t] two') && read(FILE).endsWith('[t] one\n[t] two\n'), read(FILE));
  SL.serverLog('[t] error GET /x: Error: boom\n    at a (x.mjs:1:1)\nat b (y.mjs:2:2)');
  check('a multi-line entry: continuation lines indented, one entry per line start', read(FILE).endsWith('[t] error GET /x: Error: boom\n        at a (x.mjs:1:1)\n    at b (y.mjs:2:2)\n'), JSON.stringify(read(FILE).slice(-90)));
});

await section('3. rotation at 5 MB, one old file', async () => {
  fs.writeFileSync(FILE, '');
  const big = 'a'.repeat(SL.MAX_BYTES - 101);
  SL.serverLog(big);   // MAX - 100 bytes with the newline
  SL.serverLog('b'.repeat(49));   // MAX - 50: still under
  check('under 5 MB: no rotation', fs.statSync(FILE).size === SL.MAX_BYTES - 50 && !fs.existsSync(`${FILE}.1`), fs.statSync(FILE).size);
  SL.serverLog('c'.repeat(99));   // would pass MAX: the file moves first
  check('a write that would pass 5 MB: the old file is hq-server.log.1, the new line starts a fresh file', fs.statSync(`${FILE}.1`).size === SL.MAX_BYTES - 50 && read(FILE) === `${'c'.repeat(99)}\n`, `${fs.statSync(FILE).size} / ${fs.existsSync(`${FILE}.1`) && fs.statSync(`${FILE}.1`).size}`);
  SL.serverLog('d'.repeat(SL.MAX_BYTES));   // larger than MAX on its own: rotates, then lands whole
  SL.serverLog('[t] after the big one');
  const names = fs.readdirSync(path.dirname(FILE)).sort();
  check('a second rotation replaces hq-server.log.1: one old file only', JSON.stringify(names) === JSON.stringify(['hq-server.log', 'hq-server.log.1']) && read(`${FILE}.1`).startsWith('d') && read(FILE) === '[t] after the big one\n', `${names.join(', ')}; ${read(FILE)?.slice(0, 40)}`);
  fs.writeFileSync(FILE, ''); fs.rmSync(`${FILE}.1`, { force: true });
});

await section('4. never throws', async () => {
  let threw = null;
  let r = [];
  try { r = [SL.serverLog(undefined), SL.serverLog(null), SL.serverLog(42), SL.serverLog({ a: 1 }), SL.serverLog(Symbol('s')), SL.serverLog({ toString() { throw new Error('bad toString'); } })]; } catch (e) { threw = e; }
  check('odd values: no throw; written as text, a throwing toString answers false', !threw && JSON.stringify(r) === JSON.stringify([true, true, true, true, true, false]) && read(FILE) === 'undefined\nnull\n42\n[object Object]\nSymbol(s)\n', threw?.message || JSON.stringify(r));
  const blocker = path.join(UNIT, 'not-a-folder');
  fs.writeFileSync(blocker, 'x');
  let opened = 'unset';
  try { opened = SL.openServerLog({ port: PORT, env: { HQ_SERVER_LOG: path.join(blocker, 'hq-server.log') } }); } catch (e) { threw = e; }
  check('openServerLog under a path that is a file: null, no throw, the log stays as it was', !threw && opened === null && SL.serverLog('[t] still the old file') === true && read(FILE).endsWith('[t] still the old file\n'), threw?.message || opened);
  SL.closeServerLog();
  try { r = SL.serverLog('[t] closed'); } catch (e) { threw = e; }
  check('closeServerLog: serverLog answers false and writes nothing', !threw && r === false && !read(FILE).includes('[t] closed'));
  fs.chmodSync?.(FILE, 0o444);
  SL.openServerLog({ port: PORT, env: { HQ_SERVER_LOG: FILE } });
  try { r = SL.serverLog('[t] read-only file'); } catch (e) { threw = e; }
  check('a read-only file: no throw (false)', !threw && r === false, threw?.message || r);
  fs.chmodSync?.(FILE, 0o666);
  SL.closeServerLog();
});

await section('5. the fatal hook: one line, the same exit code', async () => {
  const boot = (kind, withLog) => `const m = await import(${JSON.stringify(LIB)}); ${withLog ? `m.openServerLog({ port: ${PORT} }); m.installExitRecord({ port: ${PORT} });` : ''} m.serverLog('[t] booting');`
    + (kind === 'throw' ? "setTimeout(() => { throw new Error('boom at boot'); }, 10);" : "Promise.reject(new Error('rejected at boot'));");
  for (const kind of ['throw', 'reject']) {
    const log = path.join(T, 'fatal', `${kind}.log`);
    const a = await run(['--input-type=module', '-e', boot(kind, true)], childEnv({ HQ_ENV: UNIT, HQ_SERVER_LOG: log }));
    const b = await run(['--input-type=module', '-e', boot(kind, false)], childEnv({ HQ_ENV: UNIT, HQ_SERVER_LOG: path.join(T, 'fatal', `${kind}-none.log`) }));
    const text = read(log) || '';
    const origin = kind === 'throw' ? 'uncaughtException' : 'unhandledRejection';
    const msg = kind === 'throw' ? 'boom at boot' : 'rejected at boot';
    check(`${kind}: the log holds "server starting", the line before the crash and one "fatal ${origin}: Error: ${msg}" with its stack`, /server starting: port/.test(text) && text.includes('[t] booting\n') && text.split(`fatal ${origin}: Error: ${msg}`).length === 2 && /\n {4,}at /.test(text), text.slice(0, 600));
    check(`${kind}: the process still dies, with the same exit code as without the hook (${b.code})`, a.code !== 0 && a.code === b.code && /Error: /.test(a.out), `${a.code} vs ${b.code}`);
    check(`${kind}: without openServerLog nothing is written`, !fs.existsSync(path.join(T, 'fatal', `${kind}-none.log`)));
  }
});

// ---------- the exit record ----------
const XDIR = path.join(T, 'exit record', 'runtime');
const XENV = { HQ_SERVER_LOG: path.join(XDIR, 'hq-server.log') };
const XF = path.join(XDIR, 'hq-exit.json');
const counts = () => ({ ue: process.listenerCount('uncaughtException'), ur: process.listenerCount('unhandledRejection'), uem: process.listenerCount('uncaughtExceptionMonitor') });
await section('6. the exit record: installExitRecord, recordExit, signalExit', async () => {
  const before = counts();
  check('exitPath() and errLogPath(): hq-exit.json and hq-server.err.log in the log\'s folder (runtime\\ of HQ_ENV, or HQ_SERVER_LOG\'s folder)',
    path.resolve(SL.exitPath()) === path.resolve(UNIT, 'runtime', 'hq-exit.json') && path.resolve(SL.errLogPath()) === path.resolve(UNIT, 'runtime', 'hq-server.err.log')
    && SL.exitPath(XENV) === XF && SL.errLogPath(XENV) === path.join(XDIR, 'hq-server.err.log'), `${SL.exitPath()} ${SL.errLogPath(XENV)}`);
  check('installExitRecord on a scratch port without HQ_SERVER_LOG: null, no hook, recordExit writes nothing',
    SL.installExitRecord({ port: PORT, env: {} }) === null && json(counts()) === json(before) && SL.recordExit({ code: 1, reason: 'x' }) === false && !fs.existsSync(SL.exitPath()), json(counts()));
  SL.openServerLog({ port: PORT, env: XENV });
  const xf = SL.installExitRecord({ port: PORT, env: XENV });
  const again = SL.installExitRecord({ port: PORT, env: XENV });
  const after = counts();
  check('installExitRecord with HQ_SERVER_LOG (a folder with a space): the exit file, one uncaughtExceptionMonitor hook, a second call adds none',
    xf === XF && again === XF && after.uem === before.uem + 1, json({ xf, before, after }));
  check('listenerCount(\'uncaughtException\') and listenerCount(\'unhandledRejection\') stay 0', before.ue === 0 && before.ur === 0 && after.ue === 0 && after.ur === 0, json({ before, after }));
  const t0 = Date.now();
  const ok = SL.recordExit({ code: 3, reason: `test exit\n  with ${FAKE}`, detail: '    at a (x.mjs:1:1)\n    at b (y.mjs:2:2)' });
  const j = readJson(XF);
  check('recordExit: true; hq-exit.json is { code, reason, at }: the reason on one line, the key masked, at an ISO time of now',
    ok === true && json(Object.keys(j || {})) === json(['code', 'reason', 'at']) && j.code === 3 && j.reason === 'test exit with TOKEN=<redacted>' && Date.parse(j.at) >= t0 - 1000 && Date.parse(j.at) <= Date.now() + 1000, json(j));
  const text = read(XENV.HQ_SERVER_LOG) || '';
  check('recordExit: one log entry "[time] exit <code>: <reason>", the detail (a stack) as its indented continuation lines, the key masked',
    /\] exit 3: test exit with TOKEN=<redacted>\n {8}at a \(x\.mjs:1:1\)\n {8}at b \(y\.mjs:2:2\)\n$/.test(text) && exitLines(text).length === 1 && !hasPiece(text), json(text.slice(-200)));
  SL.recordExit({ code: 4, reason: `${'x'.repeat(SL.REASON_MAX - 10)} ${FAKE} and more` });
  const jl = readJson(XF);
  check(`a long reason: at most REASON_MAX (${SL.REASON_MAX}) chars, masked before the cut, so no piece of the key is left`, jl?.code === 4 && jl.reason.length <= SL.REASON_MAX && jl.reason.startsWith('xxx') && !hasPiece(read(XF)), json(jl?.reason?.slice(-40)));
  let threw = null, r = [];
  try { r = [SL.recordExit({ code: 'x', reason: { toString() { throw new Error('bad toString'); } } }), readJson(XF), SL.recordExit(), SL.recordExit(null), SL.recordExit({ code: 2.5, reason: Symbol('s') }), readJson(XF)]; } catch (e) { threw = e; }
  check('odd values never throw: each written, a non-integer code is null, a reason that cannot be printed says so',
    !threw && json(r.filter((x) => typeof x === 'boolean')) === json([true, true, true, true]) && r[1]?.code === null && r[1].reason === 'an unprintable value' && r[5]?.code === null && r[5].reason === 'Symbol(s)', threw?.message || json(r));
  fs.chmodSync?.(XF, 0o444);
  try { r = SL.recordExit({ code: 9, reason: 'read-only' }); } catch (e) { threw = e; }
  fs.chmodSync?.(XF, 0o666);
  check('a read-only hq-exit.json: false, no throw', !threw && r === false, threw?.message || r);
  // the handler serve installs for SIGINT, SIGTERM, SIGBREAK and SIGHUP, with a stand-in exit
  let seen = null;
  const back = SL.signalExit('SIGTERM', { exit: (c) => { seen = { c, j: readJson(XF), last: exitLines(read(XENV.HQ_SERVER_LOG)).at(-1) }; return 'exited'; } });
  check('signalExit: hq-exit.json { code: 130, reason: "signal SIGTERM" } and the log line are on disk before exit(130) is called',
    back === 'exited' && seen?.c === 130 && seen.j?.code === 130 && seen.j.reason === 'signal SIGTERM' && /\] exit 130: signal SIGTERM$/.test(seen.last || ''), json(seen));
  SL.closeServerLog();
  check('closeServerLog drops the hook (the counts are back) and recordExit answers false', json(counts()) === json(before) && SL.recordExit({ code: 1, reason: 'after close' }) === false && !read(XF).includes('after close'), json(counts()));
});

await section('7. children: a crash with a key in its message, and a signal', async () => {
  for (const kind of ['throw', 'reject']) {
    const env = makeEnv(`crash ${kind}`);
    const rt = path.join(env, 'runtime');
    const msg = kind === 'throw' ? 'boom' : 'rejected';
    const origin = kind === 'throw' ? 'uncaughtException' : 'unhandledRejection';
    // the listener counts go to a file (sync): a crash can cut a pipe write short
    const boot = (record) => `const m = await import(${JSON.stringify(LIB)}); const fs = await import('node:fs');`
      + (record ? ` m.openServerLog({ port: ${PORT} }); m.installExitRecord({ port: ${PORT} }); m.keepStderr({ port: ${PORT} });`
        + ` fs.writeFileSync(${JSON.stringify(path.join(rt, 'counts.json'))}, JSON.stringify({ ue: process.listenerCount('uncaughtException'), ur: process.listenerCount('unhandledRejection'), uem: process.listenerCount('uncaughtExceptionMonitor') }));` : '')
      + " m.serverLog('[t] booting');"
      + ` setTimeout(() => { ${kind === 'throw' ? 'throw' : 'Promise.reject('} new Error(${JSON.stringify(`${msg} ${FAKE}`)})${kind === 'throw' ? '' : ')'}; }, 10);`;
    const a = await run(['--input-type=module', '-e', boot(true)], childEnv({ HQ_ENV: env, HQ_SERVER_LOG: path.join(rt, 'hq-server.log') }));
    const b = await run(['--input-type=module', '-e', boot(false)], childEnv({ HQ_ENV: env }));
    check(`${kind}: still a crash, exit ${b.code} as without the record (node's ${SL.CRASH_CODE}), node's own print on stderr`, a.code === SL.CRASH_CODE && a.code === b.code && a.out.includes(`Error: ${msg} `), `${a.code} vs ${b.code}: ${a.out.slice(-300)}`);
    const cnt = readJson(path.join(rt, 'counts.json'));
    check(`${kind}: the record adds only the uncaughtExceptionMonitor hook: listenerCount('uncaughtException') 0, ('unhandledRejection') 0`, cnt?.ue === 0 && cnt?.ur === 0 && cnt?.uem === 1, json(cnt));
    const j = readJson(path.join(rt, 'hq-exit.json'));
    check(`${kind}: runtime\\hq-exit.json { code: 1, reason: "fatal ${origin}: Error: ${msg} TOKEN=<redacted>", at }`,
      json(Object.keys(j || {})) === json(['code', 'reason', 'at']) && j.code === SL.CRASH_CODE && j.reason === `fatal ${origin}: Error: ${msg} TOKEN=<redacted>` && !Number.isNaN(Date.parse(j.at)), json(j));
    const text = read(path.join(rt, 'hq-server.log')) || '';
    const ex = exitLines(text);
    check(`${kind}: hq-server.log has exactly one exit line, redacted, its stack indented under it`, ex.length === 1 && ex[0].endsWith(`] exit 1: fatal ${origin}: Error: ${msg} TOKEN=<redacted>`) && /\n {8}at /.test(text) && text.includes('[t] booting\n'), text.slice(0, 700));
    const et = read(path.join(rt, 'hq-server.err.log')) || '';
    check(`${kind}: the trace node prints is in hq-server.err.log too, each line stamped, the key masked`, et.split(`] fatal ${origin}: Error: ${msg} TOKEN=<redacted>\n`).length === 2 && /\] {5}at /.test(et) && et.split('\n').filter(Boolean).every((l) => STAMP.test(l)), et.slice(0, 500));
    check(`${kind}: no piece of the key in hq-server.log, hq-exit.json or hq-server.err.log`, !hasPiece(text) && !hasPiece(read(path.join(rt, 'hq-exit.json'))) && !hasPiece(et));
  }
  // a signal: the handler wired as serve wires it, the signal raised in the child (process.emit)
  const env = makeEnv('signal child');
  const rt = path.join(env, 'runtime');
  const wire = `const m = await import(${JSON.stringify(LIB)}); const fs = await import('node:fs'); m.openServerLog({ port: ${PORT} }); m.installExitRecord({ port: ${PORT} });`
    + " for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) if (!process.listenerCount(sig)) process.once(sig, () => m.signalExit(sig));"
    + ` process.once('exit', (c) => fs.writeFileSync(${JSON.stringify(path.join(rt, 'exit-listener.txt'))}, String(c)));`
    + " setTimeout(() => process.emit('SIGBREAK', 'SIGBREAK'), 10); setTimeout(() => {}, 30000);";
  const s = await run(['--input-type=module', '-e', wire], childEnv({ HQ_ENV: env, HQ_SERVER_LOG: path.join(rt, 'hq-server.log') }));
  const sj = readJson(path.join(rt, 'hq-exit.json'));
  const sl = exitLines(read(path.join(rt, 'hq-server.log')));
  check('a signal (SIGBREAK raised in a child with the handler serve installs): exit 130 after hq-exit.json { code: 130, reason: "signal SIGBREAK" } and one exit line; the exit listeners still run',
    s.code === 130 && sj?.code === 130 && sj.reason === 'signal SIGBREAK' && sl.length === 1 && sl[0].endsWith('] exit 130: signal SIGBREAK') && read(path.join(rt, 'exit-listener.txt')) === '130', `${s.code} ${json(sj)} ${sl.join(' | ')} ${s.out.slice(-200)}`);
});

// ---------- the kept stderr ----------
await section('8. the kept stderr: hq-server.err.log, stamped, redacted, the 5 MB size rule', async () => {
  const EDIR = path.join(T, 'kept stderr', 'runtime');
  const EENV = { HQ_SERVER_LOG: path.join(EDIR, 'hq-server.log') };
  const EF = path.join(EDIR, 'hq-server.err.log');
  const seen = [];
  const stream = { write(chunk, ...rest) { seen.push([chunk, ...rest]); return 'passed'; } };
  const own = stream.write;
  check('ERR_MAX_BYTES is the rotation cap (runtime-bounds.mjs ROTATE_BYTES, 5 MB)', SL.ERR_MAX_BYTES === RB.ROTATE_BYTES && SL.ERR_MAX_BYTES === 5 * 1024 * 1024);
  check('keepStderr on a scratch port without HQ_SERVER_LOG: null, the stream untouched', SL.keepStderr({ port: PORT, env: {}, stream }) === null && stream.write === own);
  const f = SL.keepStderr({ port: PORT, env: EENV, stream });
  check('keepStderr with HQ_SERVER_LOG (a folder with a space): hq-server.err.log next to the log, its folder made, the write wrapped', f === EF && fs.existsSync(EDIR) && stream.write !== own, f);
  const cb = () => {};
  const back = stream.write('line one\n', 'utf8', cb);
  check('every write still reaches the stream with its own arguments and answers its result', back === 'passed' && seen.length === 1 && seen[0][0] === 'line one\n' && seen[0][1] === 'utf8' && seen[0][2] === cb, json(seen));
  stream.write('part '); stream.write('two\nthree');
  stream.write(Buffer.from('\nbuffer line\n'));
  const e = Buffer.from('caf\u00e9 cut\n');
  const at = e.indexOf(0xc3) + 1;   // between the two bytes of the e acute
  stream.write(e.subarray(0, at)); stream.write(e.subarray(at));
  stream.write(`two lines\nin one write ${FAKE}\n`);
  process.env.TEST_FAKE_SECRET = ENV_VALUE;
  stream.write(`an env secret ${ENV_VALUE} here\n`);
  delete process.env.TEST_FAKE_SECRET;
  const lines = (read(EF) || '').split('\n').filter(Boolean);
  const bare = lines.map((l) => l.replace(STAMP, ''));
  check('each line stamped "[YYYY-MM-DD HH:MM] "', lines.length === 8 && lines.every((l) => STAMP.test(l)), lines.join(' | '));
  check('one line per newline: a line split over writes joined, Buffers decoded, a character cut between two writes whole', json(bare.slice(0, 6)) === json(['line one', 'part two', 'three', 'buffer line', 'caf\u00e9 cut', 'two lines']), json(bare));
  check('a key and the value of a secret env variable are masked (redactText); no piece of either in the file', bare[6] === 'in one write TOKEN=<redacted>' && bare[7] === 'an env secret <redacted> here' && !hasPiece(read(EF)) && !hasPiece(read(EF), ENV_VALUE), json(bare.slice(6)));
  stream.write('no newline yet');
  check('text without a newline waits for its newline', !(read(EF) || '').includes('no newline yet'));
  SL.installExitRecord({ port: PORT, env: EENV });
  SL.recordExit({ code: 7, reason: 'flush test' });
  check('a recordExit writes the waiting text first', /\] no newline yet\n$/.test(read(EF) || ''), json((read(EF) || '').slice(-60)));
  stream.write('y'.repeat(20000));
  check('text without a newline is written as it is past 16 KB', (read(EF) || '').includes(`] ${'y'.repeat(20000)}\n`));
  SL.closeServerLog();
  check('closeServerLog gives the stream its own write back; later writes reach the stream only', stream.write === own && stream.write('after close\n') === 'passed' && !(read(EF) || '').includes('after close'));

  // the size rule: at the start, and before any later line, a file at the cap becomes hq-server.err-<date>[-n].log
  const today = bucket();
  const old15 = path.join(EDIR, `hq-server.err-${shiftDay(today, -15)}.log`);
  const old13 = path.join(EDIR, `hq-server.err-${shiftDay(today, -13)}.log`);
  fs.writeFileSync(old15, 'old'); fs.writeFileSync(old13, 'old');
  fs.writeFileSync(EF, 'z'.repeat(SL.ERR_MAX_BYTES));
  const dates = [today];
  SL.keepStderr({ port: PORT, env: EENV, stream });
  dates.push(bucket());
  const rotated = (n = '') => dates.map((d) => path.join(EDIR, `hq-server.err-${d}${n}.log`)).find((p) => fs.existsSync(p)) || null;
  const r1 = rotated();
  check('at the start: a file at the cap (5 MB) becomes hq-server.err-<date>.log before the first line', !!r1 && fs.statSync(r1).size === SL.ERR_MAX_BYTES && !fs.existsSync(EF), `${r1} ${fs.existsSync(EF)}`);
  check('the rotation deletes rotated files over 14 days old and keeps a 13-day-old one', !fs.existsSync(old15) && fs.existsSync(old13));
  stream.write('after the start rotation\n');
  check('the new file starts with the next line', /^\[[^\]]+\] after the start rotation\n$/.test(read(EF) || ''), read(EF)?.slice(0, 100));
  fs.appendFileSync(EF, 'w'.repeat(SL.ERR_MAX_BYTES));
  stream.write('after the run rotation\n');
  const r2 = rotated('-2');
  check('during the run: a line that finds the file at the cap rotates it first (-2: the date is taken)', !!r2 && fs.statSync(r2).size > SL.ERR_MAX_BYTES && /^\[[^\]]+\] after the run rotation\n$/.test(read(EF) || ''), `${r2} ${read(EF)?.slice(0, 80)}`);
  SL.closeServerLog();

  // a child's real process.stderr
  const CENV = makeEnv('stderr child');
  const crt = path.join(CENV, 'runtime');
  const code = `const m = await import(${JSON.stringify(LIB)}); m.keepStderr({ port: ${PORT} });`
    + " console.error('console.error line ' + process.env.TEST_LINE); process.stderr.write('a raw write\\n'); console.warn('a console.warn line');"
    + " process.emitWarning('a process warning'); setTimeout(() => {}, 100);";
  const c = await run(['--input-type=module', '-e', code], childEnv({ HQ_ENV: CENV, HQ_SERVER_LOG: path.join(crt, 'hq-server.log'), TEST_LINE: FAKE }));
  const et = read(path.join(crt, 'hq-server.err.log')) || '';
  check('a child\'s real stderr still reaches its console (the pipe here) as written', c.code === 0 && c.out.includes(`console.error line ${FAKE}`) && c.out.includes('a raw write\n') && c.out.includes('a console.warn line') && c.out.includes('Warning: a process warning'), c.out.slice(0, 400));
  check('...and runtime\\hq-server.err.log keeps console.error, a raw write, console.warn and a process warning, stamped, the key masked',
    /\] console\.error line TOKEN=<redacted>\n/.test(et) && /\] a raw write\n/.test(et) && /\] a console\.warn line\n/.test(et) && /\] \(node:\d+\) Warning: a process warning\n/.test(et)
    && et.split('\n').filter(Boolean).every((l) => STAMP.test(l)) && !hasPiece(et), et.slice(0, 600));
});

// ---------- real servers ----------
function health() {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method: 'GET', path: '/health', headers: { host: `127.0.0.1:${PORT}` }, timeout: 5000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', () => resolve(0));
    r.end();
  });
}
const servers = [];
process.on('exit', () => { for (const c of servers) if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); });

await section(`9. real servers on ${PORT}: boot lines, the task index line, a boot that dies, a CLI`, async () => {
  if (await health()) { check(`port ${PORT} is free`, false, `something answers on ${PORT}; server tests skipped`); return; }
  const SRV = makeEnv('srv');
  const LOG = path.join(SRV, 'logs', 'hq-server.log');
  const base = { HQ_ENV: SRV, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: MOCK };
  const c = spawn(process.execPath, [HQ, 'serve', String(PORT), '--quiet'], { env: childEnv({ ...base, HQ_SERVER_LOG: LOG, HQ_ELEVATED_FIELD: '1' }), windowsHide: true });
  servers.push(c);
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  try {
    if (!check(`a scratch HQ with HQ_SERVER_LOG answers on ${PORT}`, !!(await waitFor(async () => (await health()) === 200, 60000, 250)), out.slice(-400))) return;
    const text = await waitFor(() => { const t = read(LOG) || ''; return /Partwise up on port/.test(t) && /\] task index: /.test(t) && /\] rights: /.test(t) ? t : null; }, 20000, 250) || read(LOG) || '';
    check('boot lines in the log, also with --quiet: "server starting: port <port>" first, then "Partwise up on port <port>"', new RegExp(`^\\[[^\\]]+\\] server starting: port ${PORT}, pid ${c.pid}`).test(text) && new RegExp(`\\] Partwise up on port ${PORT} at `).test(text), text.slice(0, 600));
    check('the boot lines say Partwise: no "HQ up" and no "live HQ" in the log', !OLD_WORDING.test(text), (text.split('\n').find((l) => OLD_WORDING.test(l)) || '').slice(0, 300));
    const rights = text.split(/\r?\n/).filter((l) => /^\[[^\]]+\] rights: /.test(l)).map((l) => l.replace(/^\[[^\]]+\] /, ''));
    check(`the rights line is the plain one: "${RIGHTS_LINE}"`, rights.length === 1 && rights[0] === RIGHTS_LINE, json(rights));
    check('the task index warm-up in the log: "task index: 0 task folder(s), 0 open" (an empty state folder)', /\] task index: 0 task folder\(s\), 0 open, /.test(text), text.slice(0, 900));
    check('--quiet printed no log line on the console', !/server starting|Partwise up on port|rights: /.test(out), out.slice(0, 300));
    check('the scratch folder\'s own runtime\\hq-server.log is not written (only HQ_SERVER_LOG)', !fs.existsSync(path.join(SRV, 'runtime', 'hq-server.log')));
  } finally {
    if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => (await health()) === 0, 15000, 250);
  }

  // a boot that dies: the port is already taken (listen EADDRINUSE is an uncaught error in serve)
  const holder = http.createServer((q, s) => { s.writeHead(503); s.end(); });
  await new Promise((resolve, reject) => { holder.once('error', reject); holder.listen(PORT, '127.0.0.1', resolve); });
  try {
    const DEAD = makeEnv('dead');
    const DLOG = path.join(DEAD, 'logs', 'hq-server.log');
    const a = await run([HQ, 'serve', String(PORT), '--quiet'], childEnv({ ...base, HQ_ENV: DEAD, HQ_SERVER_LOG: DLOG }));
    const NOLOG = makeEnv('dead-nolog');
    const b = await run([HQ, 'serve', String(PORT), '--quiet'], childEnv({ ...base, HQ_ENV: NOLOG }));
    const text = read(DLOG) || '';
    check('a boot that dies (port taken): "server starting" and one "fatal uncaughtException: Error: listen EADDRINUSE" line in the log', /server starting: port/.test(text) && text.split('fatal uncaughtException: Error: listen EADDRINUSE').length === 2, text.slice(0, 600) || a.out.slice(-300));
    check(`it still exits the way it did before the log (code ${b.code})`, a.code !== 0 && a.code === b.code, `${a.code} vs ${b.code}`);
    check('the same boot without HQ_SERVER_LOG on a scratch folder writes no log anywhere in it', !fs.existsSync(path.join(NOLOG, 'runtime', 'hq-server.log')) && !fs.existsSync(path.join(NOLOG, 'logs')));
    const dj = readJson(path.join(DEAD, 'logs', 'hq-exit.json'));
    check('the boot that died left hq-exit.json next to its log, code 1 and the EADDRINUSE reason, and one exit line', dj?.code === 1 && /^fatal uncaughtException: Error: listen EADDRINUSE/.test(dj.reason || '') && !Number.isNaN(Date.parse(dj.at)) && exitLines(text).length === 1, json(dj));
    check('the boot without HQ_SERVER_LOG wrote no hq-exit.json and no hq-server.err.log', !fs.existsSync(path.join(NOLOG, 'runtime', 'hq-exit.json')) && !fs.existsSync(path.join(NOLOG, 'runtime', 'hq-server.err.log')));
  } finally { await new Promise((r) => holder.close(r)); }

  const CLI = makeEnv('cli');
  const CLOG = path.join(CLI, 'logs', 'hq-server.log');
  const r = await run([HQ, 'queue'], childEnv({ HQ_ENV: CLI, HQ_SERVER_LOG: CLOG }));
  check('a CLI command (queue) with HQ_SERVER_LOG set writes no server log', r.code === 0 && !fs.existsSync(CLOG) && !fs.existsSync(path.join(CLI, 'runtime', 'hq-server.log')), `${r.code} ${r.out.slice(0, 200)}`);
  check('...and no hq-exit.json or hq-server.err.log', !fs.existsSync(path.join(CLI, 'logs')) && !fs.existsSync(path.join(CLI, 'runtime', 'hq-exit.json')) && !fs.existsSync(path.join(CLI, 'runtime', 'hq-server.err.log')));
});

await section(`10. hq.mjs serve on ${PORT} (a folder with a space): the listener counts, a stderr line kept, SIGINT through serve's own handler`, async () => {
  if (await health()) { check(`port ${PORT} is free`, false, `something answers on ${PORT}; server test skipped`); return; }
  const SRV = makeEnv('srv exit record');
  const rt = path.join(SRV, 'runtime');
  const PD = path.join(SRV, 'probe files');   // inside HQ_ENV: serve's scratch guard refuses writes outside it
  fs.mkdirSync(PD, { recursive: true });
  const probe = path.join(PD, 'probe.mjs'), go = path.join(PD, 'go'), out = path.join(PD, 'counts.json');
  fs.writeFileSync(probe, [
    "import fs from 'node:fs';",
    "import { isMainThread } from 'node:worker_threads';",
    '// preloaded into hq.mjs serve (--import): when the test says go, it reads the listener counts, writes one stderr line and raises SIGINT;',
    "// serve's worker threads load it too (they inherit --import), so only the main thread acts",
    'const t = isMainThread && setInterval(() => {',
    '  if (!fs.existsSync(process.env.TEST_PROBE_GO)) return;',
    '  clearInterval(t);',
    "  fs.writeFileSync(process.env.TEST_PROBE_OUT, JSON.stringify({ ue: process.listenerCount('uncaughtException'), ur: process.listenerCount('unhandledRejection'), uem: process.listenerCount('uncaughtExceptionMonitor'), sigint: process.listenerCount('SIGINT') }));",
    "  console.error('probe stderr line ' + process.env.TEST_PROBE_LINE);",
    "  setTimeout(() => process.emit('SIGINT', 'SIGINT'), 100);",
    '}, 100);',
    'if (t) t.unref();',
  ].join('\n'));
  const env = childEnv({ HQ_ENV: SRV, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: MOCK, HQ_SERVER_LOG: path.join(rt, 'hq-server.log'), TEST_PROBE_GO: go, TEST_PROBE_OUT: out, TEST_PROBE_LINE: FAKE });
  const c = spawn(process.execPath, ['--import', pathToFileURL(probe).href, HQ, 'serve', String(PORT), '--quiet'], { env, windowsHide: true });
  servers.push(c);
  let text = '';
  c.stdout.on('data', (d) => { text += d; }); c.stderr.on('data', (d) => { text += d; });
  const closed = new Promise((r) => c.on('close', (code) => r(code)));
  try {
    if (!check(`the scratch HQ answers on ${PORT}`, !!(await waitFor(async () => (await health()) === 200, 60000, 250)), text.slice(-400))) return;
    const tokenFile = path.join(rt, `token.${PORT}`);
    const hadToken = !!(await waitFor(() => fs.existsSync(tokenFile), 10000, 100));
    fs.writeFileSync(go, 'go');
    const code = await Promise.race([closed, sleep(30000).then(() => 'still running after 30 s')]);
    const cnt = readJson(out);
    check('in the real serve: listenerCount(\'uncaughtException\') 0, (\'unhandledRejection\') 0, one uncaughtExceptionMonitor hook, a SIGINT handler', cnt?.ue === 0 && cnt?.ur === 0 && cnt?.uem === 1 && cnt?.sigint >= 1, json(cnt));
    const j = readJson(path.join(rt, 'hq-exit.json'));
    const log = read(path.join(rt, 'hq-server.log')) || '';
    const ex = exitLines(log);
    check('SIGINT: serve exits 130 after runtime\\hq-exit.json { code: 130, reason: "signal SIGINT", at } and one exit line in runtime\\hq-server.log',
      code === 130 && j?.code === 130 && j.reason === 'signal SIGINT' && !Number.isNaN(Date.parse(j.at)) && ex.length === 1 && ex[0].endsWith('] exit 130: signal SIGINT') && /\] Partwise up on port /.test(log), `${code} ${json(j)} ${ex.join(' | ')} ${text.slice(-300)}`);
    check('serve\'s exit listeners still ran (its per-port server token file in the state folder is gone)', hadToken && !fs.existsSync(tokenFile), `${hadToken} ${fs.existsSync(tokenFile)}`);
    const et = read(path.join(rt, 'hq-server.err.log')) || '';
    check('the stderr line is in runtime\\hq-server.err.log once, stamped, the key masked; no piece of the key in the three files', /^\[\d{4}-\d\d-\d\d \d\d:\d\d\] probe stderr line TOKEN=<redacted>$/m.test(et) && et.split('probe stderr line').length === 2 && !hasPiece(et) && !hasPiece(log) && !hasPiece(read(path.join(rt, 'hq-exit.json'))), et.slice(0, 400));
  } finally {
    if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await waitFor(async () => (await health()) === 0, 15000, 250);
  }
});

await section('11. the wiring in tools/hq.mjs and tools/lib/server-log.mjs (source)', async () => {
  const hq = fs.readFileSync(HQ, 'utf8');
  const sl = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'server-log.mjs'), 'utf8');
  const serve = hq.slice(hq.indexOf('async function serve(port'), hq.indexOf('server.listen(port, net.host'));
  const once = (s, x) => s.split(x).length === 2;
  const calls = ['serverLog.openServerLog({ port });', 'serverLog.installExitRecord({ port });', 'serverLog.keepStderr({ port });'];
  check('serve calls openServerLog, installExitRecord and keepStderr once each, in that order (no other call in hq.mjs)', serve.length > 0 && hq.indexOf('server.listen(port, net.host') > hq.indexOf('async function serve(port') && calls.every((x) => once(hq, x) && serve.includes(x)) && serve.indexOf(calls[0]) < serve.indexOf(calls[1]) && serve.indexOf(calls[1]) < serve.indexOf(calls[2]));
  const sig = "for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) if (!process.listenerCount(sig)) process.once(sig, () => serverLog.signalExit(sig));";
  const imp = serve.indexOf("await import('./lib/server-log.mjs')");
  check('the signal handlers exit through serverLog.signalExit (the line and the file, then exit 130), the module loaded before them', once(hq, sig) && imp >= 0 && imp < serve.indexOf(sig) && !/process\.exit\(130\)/.test(serve));
  const code = (s) => s.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');   // comment lines left out
  const LISTENER_RE = /\.(?:on|once|addListener|prependListener|prependOnceListener)\(\s*['"`](?:uncaughtException|unhandledRejection)['"`]/;
  check('no uncaughtException or unhandledRejection listener in tools/hq.mjs or tools/lib/server-log.mjs', !LISTENER_RE.test(code(hq)) && !LISTENER_RE.test(code(sl)));
  check('server-log.mjs adds one process listener: process.on(\'uncaughtExceptionMonitor\')', (code(sl).match(/process\.(?:on|once|addListener|prependListener|prependOnceListener)\(/g) || []).length === 1 && code(sl).includes("process.on('uncaughtExceptionMonitor', monitor)"));
  for (const f of ['tools/lib/server-log.mjs', 'tests/server/server-log.mjs']) check(`no em or en dashes in ${f}`, !/[\u2013\u2014]/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
});

await section('12. the boot lines of a fresh clone\'s first start (tools/lib/health.mjs as a real state folder on a spare port)', async () => {
  const env = makeEnv('fresh clone lines');
  // in a child: startHeartbeat and bootSelfCheck as serve calls them on a real state folder off the default port
  // (scratch false, not the live folder), with stand-in timers so no beat repeats, and stand-in flag calls that throw,
  // so no flag is raised or resolved; the lines they log come back as JSON on stdout
  const code = `const H = await import(${JSON.stringify(HEALTH_LIB)}); const lines = []; const log = (m) => lines.push(String(m));`
    + ` const timers = { setInterval: () => ({ unref() {} }), clearInterval() {} };`
    + ` H.startHeartbeat({ port: ${PORT}, scratch: false, log, timers, history: false }).stop();`
    + " const no = () => { throw new Error('no flag in this test'); };"
    + ` await H.bootSelfCheck({ port: ${PORT}, commit: 'abcdef0123456789', log, liveFolder: false, scratch: false, raise: no, resolve: no });`
    + ' console.log(JSON.stringify(lines));';
  const r = await run(['--input-type=module', '-e', code], childEnv({ HQ_ENV: env, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: MOCK }));
  let lines = null;
  try { lines = JSON.parse(r.out.trim().split(/\r?\n/).filter((l) => l.startsWith('[')).at(-1)); } catch {}
  if (!check('the child ran and logged its lines', r.code === 0 && Array.isArray(lines) && lines.length >= 3, `${r.code}: ${r.out.slice(-500)}`)) return;
  const beat = lines.find((l) => l.startsWith('heartbeat: '));
  check(`the heartbeat line names the default Partwise port: "heartbeat: port ${PORT} is not the default Partwise port ${NEVER} and <state> is not a scratch HQ_ENV, so runtime/health.json is left alone"`,
    beat === `heartbeat: port ${PORT} is not the default Partwise port ${NEVER} and ${path.resolve(env)} is not a scratch HQ_ENV, so runtime/health.json is left alone`, beat);
  check(`the up line: "Partwise up on port ${PORT} at abcdef0: down unknown (no earlier heartbeat), resumed 0 part(s)"`, lines.includes(`Partwise up on port ${PORT} at abcdef0: down unknown (no earlier heartbeat), resumed 0 part(s)`), json(lines));
  check(`the rights line is the plain one: "${RIGHTS_LINE}"`, lines.filter((l) => l.startsWith('rights: ')).length === 1 && lines.includes(RIGHTS_LINE), json(lines));
  check('no line says "HQ up" or "live HQ"', !lines.some((l) => OLD_WORDING.test(l)), json(lines.filter((l) => OLD_WORDING.test(l))));
});

if (!KEEP) { try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`note  could not remove ${T}: ${e.message}`); } }
else console.log(`kept ${T}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail);
