#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dispatcher lock file protocol (tools/lib/dispatch-state.mjs lockPath, pidIsNode, reusedLock, takeLock, releaseLock
// and nextLockDelay), on its own: Node built-ins and dispatch-state.mjs only, in a scratch state folder, with child node
// processes this test spawns and stops through their handles.
// 1. take: a free lock is taken and names this pid, port and start time.
// 2. own: this process's own lock stays taken, the file unchanged.
// 3. held: a lock held by a live node child created before the lock was written is refused with a reason naming that
//    pid, and the file is unchanged.
// 4. stale: a lock whose pid is gone (a child that exited) is moved aside and taken, nothing left aside.
// 5. reused pid: a live child whose creation-time reading is later than the lock's start plus the slack is taken over
//    with one log line naming the pid, and the child keeps running.
// 6. release: removes only this process's lock.
// 7. backoff: the retry delays run 15, 30, 60, 120, 240 and then 300 s and stay there.
// Not here, with the reason:
// - the tick stops while the lock is lost, a task written meanwhile waits, and the re-take resumes it: these need the
//   dispatcher's loop running (tools/lib/dispatch.mjs checkLock and its tick, with the tasks they move), and this file
//   tests the lock file protocol on its own: it imports dispatch-state.mjs only and starts no dispatcher.
//
//   node tests/core/dispatch-lock.mjs
//
// Prints PASS or FAIL per check and '<n> passed, <m> failed'; exit 0 only with no FAIL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-lock-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
const DS = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'dispatch-state.mjs')).href);

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };
const children = [];
function child() {
  const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  children.push(c);
  return new Promise((resolve, reject) => { c.once('spawn', () => resolve(c)); c.once('error', reject); });
}
const stop = (c) => new Promise((resolve) => { if (c.exitCode !== null || c.signalCode) return resolve(); c.once('exit', () => resolve()); c.kill(); });
const alive = (c) => c.exitCode === null && !c.signalCode && DS.pidIsNode(c.pid);
const file = DS.lockPath(ENV);
const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const put = (o) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(o)); };
const asideLeft = () => fs.readdirSync(path.dirname(file)).some((f) => f.includes('.stale.'));

try {
  check('the lock path is the state folder\'s runtime/dispatcher.lock', file === path.join(ENV, 'runtime', 'dispatcher.lock'));

  // 1. take
  const before = Date.now();
  const why = DS.takeLock(file, { port: 7340 });
  const lock = JSON.parse(read() || '{}');
  check('take: a free lock is taken (no reason)', why === '');
  check('take: the lock names this pid and port', lock.pid === process.pid && lock.port === 7340);
  check('take: the lock names its start time', Date.parse(lock.started) >= before - 1000 && Date.parse(lock.started) <= Date.now() + 1000);

  // 2. own
  const own = read();
  check('own: this process\'s own lock stays taken', DS.takeLock(file, { port: 7340 }) === '' && read() === own);
  check('own: reusedLock never judges this process\'s own lock', (await DS.reusedLock(file, async () => Date.now() + 60000)) === null);

  // 3. held
  const holder = await child();
  const bornHolder = Date.now() - 5000;   // the reading: created before the lock was written
  put({ pid: holder.pid, port: 7341, started: new Date().toISOString() });
  const heldText = read();
  const reusedHeld = await DS.reusedLock(file, async (pid) => (pid === holder.pid ? bornHolder : null));
  const heldWhy = DS.takeLock(file, { port: 7340, reused: reusedHeld });
  check('held: a live node child is a node pid', DS.pidIsNode(holder.pid));
  check('held: a holder created before the lock is not judged reused', reusedHeld === null);
  check('held: the lock is refused with a reason naming the holder pid', heldWhy !== '' && heldWhy.includes(String(holder.pid)));
  check('held: the lock file is unchanged', read() === heldText);
  check('held: no reading (null) keeps the holder too', (await DS.reusedLock(file, async () => null)) === null && DS.takeLock(file, { port: 7340 }) !== '' && read() === heldText);
  await stop(holder);

  // 4. stale
  const gone = await child();
  const gonePid = gone.pid;
  await stop(gone);
  put({ pid: gonePid, port: 7341, started: new Date().toISOString() });
  check('stale: a gone pid is not judged reused (no reading needed)', (await DS.reusedLock(file, async () => { throw new Error('not asked'); })) === null);
  const staleWhy = DS.takeLock(file, { port: 7340 });
  const taken = JSON.parse(read() || '{}');
  check('stale: a lock whose pid is gone is taken', staleWhy === '' && taken.pid === process.pid && taken.port === 7340);
  check('stale: nothing is left aside', !asideLeft());

  // 5. reused pid
  const stranger = await child();
  const started = new Date(Date.now() - 2000).toISOString();
  put({ pid: stranger.pid, port: 7341, started });
  const reused = await DS.reusedLock(file, async (pid) => (pid === stranger.pid ? Date.parse(started) + DS.REUSE_SLACK_MS + 5000 : null));
  check('reused: a live child created after the lock\'s start plus the slack is judged reused', reused?.pid === stranger.pid && reused.started === started);
  const slackOnly = await DS.reusedLock(file, async () => Date.parse(started) + DS.REUSE_SLACK_MS);
  check('reused: a creation time within the slack is not', slackOnly === null);
  const logs = [];
  const reusedWhy = DS.takeLock(file, { port: 7340, reused, log: (l) => logs.push(l) });
  const over = JSON.parse(read() || '{}');
  check('reused: the lock is taken over for this pid', reusedWhy === '' && over.pid === process.pid);
  check('reused: one log line, naming the pid', logs.length === 1 && logs[0].includes(`pid ${stranger.pid}`));
  check('reused: the child keeps running', alive(stranger));
  check('reused: nothing is left aside', !asideLeft());
  // a reused answer for a lock another server wrote in between does not count
  put({ pid: stranger.pid, port: 7342, started: new Date().toISOString() });
  const between = read();
  check('reused: an answer read for an older lock does not take a newer one', DS.takeLock(file, { port: 7340, reused }) !== '' && read() === between);

  // 6. release
  DS.releaseLock(file);
  check('release: a lock naming another live pid stays', read() === between);
  await stop(stranger);
  fs.unlinkSync(file);
  DS.takeLock(file, { port: 7340 });
  DS.releaseLock(file);
  check('release: this process\'s lock is removed', read() === null);

  // 7. backoff
  const delays = [DS.LOCK_RETRY_MS];
  while (delays.length < 8) delays.push(DS.nextLockDelay(delays[delays.length - 1]));
  check('backoff: 15, 30, 60, 120, 240, then 300 s and it stays there', delays.map((d) => d / 1000).join(',') === '15,30,60,120,240,300,300,300');
} catch (e) {
  check(`no error: ${e?.message || e}`, false);
} finally {
  for (const c of children) await stop(c);
  fs.rmSync(ENV, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
