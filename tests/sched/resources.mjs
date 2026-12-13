#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The resource guard behind the run-slot pool: tools/lib/resources.mjs on its own and through
// tools/lib/slots.mjs. dispatch.mjs is never imported here (the export contract reads it as text in
// tests/sched/scheduler-lite.mjs).
//   1. K and limits(): runSlots in the config sets K (a whole number 1 to 16, else 5); hq-config resources (minFreeGB,
//      maxCommitPct, shortRunSlots) read live; no mode, HQ_MAX_WORKERS or hq-config maxWorkers changes K; limits({ env });
//      the disk floor from diskFloorGB.
//   2. readMemory(): the scratch fake file, the cache seam, and the real counters outside scratch (a child process).
//   3. The cut names are gone (browser and desktop gates, start day, gate view, stop order, reservation).
//   4. On a fake clock with a stand-in memory reader and fake runs: the brake (59 s no, 60 s stops only the newest;
//      one reading back over keeps the window, 20 s back over restarts it) and admission (the floor, the episode, the
//      floor plus 1 GB, one start per 60 s, an ended short run paces, a stopped run does not), then a made-up
//      low-memory spell (1.5 to 1.7 GB with 4 runs, then values flapping around a 4 GB floor, then recovery).
//   5. Back-off, the run stopped longest ago, the steward order, and the 3-stop hold, in and out of an episode.
//   6. The commit gate in this build (no commit headroom here) and commitWait as a pure answer.
//   7. Fail closed: an unreadable memory reading, an error inside the check, the brake on an unreadable sample; then the
//      disk reading and gate (the floor admits, under it refuses, an unreadable reading refuses).
//   8. The shared reading (sysread.mjs with a stand-in for its PowerShell): ticks start none, pressure stops the
//      newest run 60 s after the first tick that saw it, at most one shared reading per 60 s, no cold call of its own.
//   9. The memory gate behind the slot pool: every run kind waits at the memory gate with nothing booked, one event and
//      one digest line per episode, thresholds read live, the commit figure, and 8 work runs on K 5.
//  10. The brake decision by decision with a steward merge run; then the digest's times and shape.
// Scratch: %TEMP%\hq-sched-res-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. HQ_ENV is its state
// folder and HQ_REAL_ENV this worktree, set before anything loads; HQ and the CLI's config folder variable are dropped.
// No server, no port, no network, nothing paid, nothing written in the repo.
//
//   node tests/sched/resources.mjs [--keep]
//
// Prints PASS or FAIL per check and "resources: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Before anything loads: no live state folder and no inherited seams. The CLI's config folder variable is dropped too.
const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ_RESOURCES_.*|HQ_BRAKE_.*|HQ_MAX_WORKERS)$/i.test(k) || k === CFG_VAR) delete process.env[k];
delete process.env.HQ;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('sched-res');
const STATE = path.join(SCRATCH, 'state');
const RT = path.join(STATE, 'runtime');
fs.mkdirSync(RT, { recursive: true });
process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = ROOT;
process.env.HQ_RESOURCES_CACHE_MS = '0';
const FAKE = path.join(SCRATCH, 'fake-memory.json');
const CHILD_MS = 60000;
const lib = (f) => pathToFileURL(path.join(ROOT, 'tools', 'lib', f)).href;
const R = await import(lib('resources.mjs'));
const S = await import(lib('slots.mjs'));
const SR = await import(lib('sysread.mjs'));
const NI = R._internals;

// ---------- harness ----------
let pass = 0, fail = 0;
const json = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}`); return; }
  fail++;
  console.log(`FAIL ${name}`);
  if (detail !== '') console.log(`     ${String(detail).slice(0, 800)}`);
}
async function section(name, fn) {
  console.log(`\n-- ${name}`);
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  check(`${name}: ran without error`, !err, err ? String(err?.stack || err).split('\n').slice(0, 4).join(' | ') : '');
}
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const events = (type) => readLines(path.join(RT, 'events.jsonl')).filter((e) => !type || e.type === type);
const digests = (type) => readLines(path.join(STATE, 'comms', 'main-digest.jsonl')).filter((e) => !type || e.type === type);
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const cfg = (res) => (res === null ? fs.rmSync(path.join(RT, 'hq-config.json'), { force: true }) : writeJson(path.join(RT, 'hq-config.json'), { resources: res }));
const modes = (m) => (m === null ? fs.rmSync(path.join(RT, 'modes.json'), { force: true }) : writeJson(path.join(RT, 'modes.json'), typeof m === 'string' ? { active: m } : m));
const mem = (availGB, commitPct, extra = {}) => writeJson(FAKE, { availGB, commitPct, ...extra });
const settle = () => new Promise((r) => setImmediate(r));

// ---------- 1. K and limits ----------
await section('1. K and limits(): runSlots in the config sets K; hq-config resources read live; no mode changes K', () => {
  cfg(null); modes(null); NI.setConfig(null);
  const d = R.limits();
  check('no hq-config.json, no modes.json: K 5, minFreeGB 6, maxCommitPct 80, mode day, and no browser cap key', json(d) === json({ maxWorkers: 5, minFreeGB: 6, maxCommitPct: 80, mode: 'day' }), json(d));
  check('the run cap is K, 5 by default, not one per signed-in seat: slotCount, the pool size and capOrigin agree', R.RUN_SLOTS_DEFAULT === 5 && R.RUN_SLOTS_MIN === 1 && R.RUN_SLOTS_MAX === 16 && R.slotCount() === 5 && S.poolSize() === 5 && json(R.capOrigin()) === json({ maxWorkers: 5, mode: 'day', by: 'the default', note: null }), json(R.capOrigin()));
  const good = [1, 2, 7, 16].map((v) => R.slotCount({ runSlots: v }));
  check('slotCount: runSlots 1, 2, 7 and 16 are K as given', json(good) === json([1, 2, 7, 16]), json(good));
  const bad = [0, 17, 2.5, '7', -1, null, undefined, NaN, Infinity, true, [7], {}].map((v) => R.slotCount({ runSlots: v }));
  check('slotCount: a bad runSlots (0, 17, 2.5, a string, -1, null, missing, NaN, Infinity, true, a list, an object) keeps the default 5', bad.every((v) => v === 5), json(bad));
  check('slotOrigin: runSlots in the config, the default, or the default with why', R.slotOrigin({ runSlots: 7 }) === 'runSlots in the config' && R.slotOrigin({}) === 'the default' && R.slotOrigin({ runSlots: null }) === 'the default' && R.slotOrigin({ runSlots: 0 }) === 'the default (runSlots in the config is not a whole number from 1 to 16)');
  NI.setConfig({ runSlots: 7 });
  check('runSlots 7 in the config: limits().maxWorkers, slotCount() and the pool size are 7; capOrigin names the config', R.limits().maxWorkers === 7 && R.slotCount() === 7 && S.poolSize() === 7 && json(R.capOrigin()) === json({ maxWorkers: 7, mode: 'day', by: 'runSlots in the config', note: null }), json(R.capOrigin()));
  NI.setConfig({ runSlots: 17 });
  check('runSlots 17: the default 5, and capOrigin says why', R.limits().maxWorkers === 5 && R.capOrigin().by === 'the default (runSlots in the config is not a whole number from 1 to 16)', json(R.capOrigin()));
  NI.setConfig(null);
  cfg({ minFreeGB: 3, maxCommitPct: 90 });
  check('hq-config resources are read on the next call', R.limits().minFreeGB === 3 && R.limits().maxCommitPct === 90, json(R.limits()));
  cfg({ maxWorkers: 9 });
  check('hq-config resources.maxWorkers 9 sets no cap: K stays 5', R.limits().maxWorkers === 5 && S.poolSize() === 5, json(R.limits()));
  process.env.HQ_MAX_WORKERS = '2';
  const inDay = R.limits().maxWorkers;
  modes('night');
  const inNight = R.limits().maxWorkers;
  delete process.env.HQ_MAX_WORKERS;
  check('HQ_MAX_WORKERS 2 changes nothing, in day or night mode', inDay === 5 && inNight === 5, json({ inDay, inNight }));
  check('night mode: the mode is shown and K stays 5', R.limits().mode === 'night' && R.limits().maxWorkers === 5, json(R.limits()));
  modes('vacation');
  check('vacation mode: the mode is shown and K stays 5', R.limits().mode === 'vacation' && R.limits().maxWorkers === 5, json(R.limits()));
  modes({ active: 'night', night: { maxWorkers: 2, maxBrowserParts: 3 }, vacation: { maxWorkers: 1 } });
  check('the mode keys (night.maxWorkers 2, vacation.maxWorkers 1) set no cap', R.limits().maxWorkers === 5 && R.limits().mode === 'night' && !('maxBrowserParts' in R.limits()), json(R.limits()));
  modes('weekend');
  check('an unknown mode reads as day', R.limits().mode === 'day');
  cfg({ minFreeGB: -1, maxCommitPct: 0 });
  const b1 = R.limits();
  cfg({ minFreeGB: 'x', maxCommitPct: 101 });
  const b2 = R.limits();
  check('bad values fall back to the defaults (6 and 80)', b1.minFreeGB === 6 && b1.maxCommitPct === 80 && b2.minFreeGB === 6 && b2.maxCommitPct === 80, json({ b1, b2 }));
  cfg(null); modes(null);
  const other = path.join(SCRATCH, 'other-state');
  writeJson(path.join(other, 'runtime', 'modes.json'), { active: 'vacation' });
  writeJson(path.join(other, 'runtime', 'hq-config.json'), { resources: { minFreeGB: 4, maxCommitPct: 70, maxWorkers: 9 } });
  check('limits({ env }) reads that folder\'s own runtime (vacation, 4 GB, 70%), and its cap is K, not its resources.maxWorkers 9', json(R.limits({ env: other })) === json({ maxWorkers: 5, minFreeGB: 4, maxCommitPct: 70, mode: 'vacation' }), json(R.limits({ env: other })));
  writeJson(path.join(other, 'runtime', 'modes.json'), { active: 'day' });
  check('day mode there: still K, and capOrigin({ env }) says so', R.limits({ env: other }).maxWorkers === 5 && json(R.capOrigin({ env: other })) === json({ maxWorkers: 5, mode: 'day', by: 'the default', note: null }), json(R.capOrigin({ env: other })));
  check('this state folder is unchanged by the other one', json(R.limits()) === json({ maxWorkers: 5, minFreeGB: 6, maxCommitPct: 80, mode: 'day' }), json(R.limits()));
  const shorts = [null, 0, 3, 4, '2', 1.5].map((v) => { cfg(v === null ? {} : { shortRunSlots: v }); return R.shortRunSlots(); });
  cfg(null);
  check('shortRunSlots: 1 by default, a whole number 0 to 3 from hq-config read live, anything else 1', json(shorts) === json([1, 0, 3, 1, 1, 1]), json(shorts));
  const floors = [{}, { diskFloorGB: 20 }, { diskFloorGB: 0.5 }, { diskFloorGB: 4096 }, { diskFloorGB: 0 }, { diskFloorGB: -1 }, { diskFloorGB: 5000 }, { diskFloorGB: '20' }, { diskFloorGB: NaN }].map((c) => R.diskFloorOf(c));
  check('diskFloorOf: 15 GB by default (disk-floor.mjs), diskFloorGB when a number over 0 and at most 4096', json(floors) === json([15, 20, 0.5, 4096, 15, 15, 15, 15, 15]), json(floors));
});

// ---------- 2. readMemory ----------
await section('2. readMemory(): the scratch fake file, the cache seam, the real counters outside scratch', () => {
  NI.reset(); NI.setReader(null); NI.setClock(null);
  process.env.HQ_RESOURCES_FAKE = FAKE;
  mem(7.25, 42.5);
  const a = R.readMemory();
  check('the fake file is read on each sample (cache 0 here)', a.availGB === 7.25 && a.commitPct === 42.5 && a.unreadable === '' && Number.isFinite(Date.parse(a.at)), json(a));
  mem(3, 50);
  check('a new fake value is read on the next sample', R.readMemory().availGB === 3);
  process.env.HQ_RESOURCES_CACHE_MS = '60000';
  mem(9, 10);
  check('HQ_RESOURCES_CACHE_MS: a cached reading is reused', R.readMemory().availGB === 3);
  check('maxAgeMs 0 takes a fresh sample', R.readMemory({ maxAgeMs: 0 }).availGB === 9);
  process.env.HQ_RESOURCES_CACHE_MS = '0';
  mem(20, 50);
  check('back to cache 0', R.readMemory().availGB === 20);
  // outside scratch: HQ_ENV and HQ_REAL_ENV are one folder, so the seams are off and the counters answer; kick false
  // keeps the child from asking for a shared reading (it starts no PowerShell)
  const outside = path.join(SCRATCH, 'outside-state');
  fs.mkdirSync(outside, { recursive: true });
  mem(1234, 1);
  const env = { ...process.env, HQ_ENV: outside, HQ_REAL_ENV: outside, HQ_RESOURCES_FAKE: FAKE, HQ_RESOURCES_CACHE_MS: '0' };
  const code = `const R = await import(${json(lib('resources.mjs'))}); console.log(JSON.stringify(R.readMemory({ maxAgeMs: 0, kick: false })));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, timeout: CHILD_MS, env, cwd: outside });
  let real = null; try { real = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch {}
  const free = os.freemem() / 2 ** 30;
  check('outside scratch the fake is ignored: availGB is os.freemem() / 2**30', !!real && real.availGB !== 1234 && Math.abs(real.availGB - free) < 3, `${r.stdout} ${String(r.stderr).slice(0, 300)} ${r.error?.code || ''}`);
  check('outside scratch the commit figure is null until a shared reading lands (no commit query of its own, no cold call)', !!real && real.commitPct === null && real.headroomGB === null && real.unreadable === '', json(real));
  mem(20, 50);
});

// ---------- 3. the cut ----------
await section('3. the cut: resources.mjs answers K, the memory gate, the disk reading and the brake, nothing else', () => {
  const want = ['RUN_SLOTS_DEFAULT', 'RUN_SLOTS_MAX', 'RUN_SLOTS_MIN', 'WAIT_BRAKE_HELD', 'WAIT_DISK', 'WAIT_MEMORY', '_internals', 'admission', 'brakeState', 'brakeTick', 'capOrigin', 'commitWait', 'diskFloorOf', 'diskGate', 'invalidateMemory', 'limits', 'readDisk', 'readMemory', 'refreshMemory', 'shortRunSlots', 'slotCount', 'slotOrigin', 'startBrake', 'stopBrake'].sort();
  const got = Object.keys(R).sort();
  check('the exports are exactly K, the memory gate, the disk reading and the brake (24 names)', json(got) === json(want), json(got));
  const cut = ['isBrowserPart', 'needsDesktop', 'partHold', 'gateState', 'stopOrder', 'noteStop', 'heldByBrake', 'reserveStart', 'releaseStart', 'nextStart', 'browsersInUse', 'TEXT_KINDS', 'DESKTOP_RE', 'DESKTOP_TOOL_RE'];
  check('none of the cut names is exported (browser and desktop gates, start day hold, gate view, stop order, reservation)', cut.every((n) => !(n in R)), json(cut.filter((n) => n in R)));
  check('the waiting texts: memory, the brake hold and disk', R.WAIT_MEMORY === 'waiting for memory' && R.WAIT_DISK === 'waiting for disk space' && R.WAIT_BRAKE_HELD === 'waiting for memory: stopped by the memory brake 3 times, resumes after memory is back');
});

// ---------- 4. brake and admission on a fake clock ----------
// A fake dispatch: jobs kept as dispatch keeps them (insertion order = start order; seat holds the slot id routing.mjs
// gave the run), each run's part status with its open attempt, and a handle whose kill() marks it.
delete process.env.HQ_RESOURCES_FAKE;
let NOW = 0, READING = { availGB: 20, commitPct: 50, headroomGB: 20 };
NI.setReader(() => READING);
const at = (ms) => new Date(ms).toISOString();
const fakeClock = (iso) => { NOW = Date.parse(iso); NI.setClock(() => NOW); };
// commit 72% sits under the 80% default, so these free-memory replays read only free memory
const reading = (availGB) => { READING = { availGB, commitPct: 72, headroomGB: 12 }; };
function fakeFleet() {
  const jobs = new Map(), parts = new Map();
  const start = (id, startedMs, slot = 'slot-1', title = `Run ${id}`) => {
    const job = { id, kind: 'work', n: 1, seat: slot, handle: { kill() { job.killedAt = NOW; } } };
    parts.set(id, { n: 1, title, attempts: [{ kind: 'work', seat: slot, started: at(startedMs) }] });
    jobs.set(`${id}/work/1`, job);
    return job;
  };
  return { jobs, start, end: (id) => jobs.delete(`${id}/work/1`), job: (id) => jobs.get(`${id}/work/1`), loadPart: (id) => parts.get(id) || null };
}
// the brake decides on these jobs, its timer off (decisions by hand); the refresh startBrake kicks off settles first
async function useFleet(f, log = () => {}) { R.startBrake({ jobs: f.jobs, loadPart: f.loadPart, log }); R.stopBrake(); await R.refreshMemory(); }
const admit = (f) => R.admission({ part: null, jobs: f.jobs, loadPart: f.loadPart });
const tickAt = (ms) => { NOW = ms; return R.brakeTick(); };

await section('4a. brake: under 2 GB for 59 s does not fire, 60 s stops only the newest run', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); modes(null); fakeClock('2026-10-15T00:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('A', t0 - 300000, 'slot-1'); f.start('B', t0 - 200000, 'slot-2'); f.start('C', t0 - 100000, 'slot-3');
  await useFleet(f);
  const k0 = events('memory-brake').length;
  reading(1.5);
  const early = [0, 10, 20, 30, 40, 50, 59].map((s) => tickAt(t0 + s * 1000));
  check('1.5 GB read at 0 to 50 s and at 59 s: no stop, no event', early.every((x) => x === null) && events('memory-brake').length === k0, json(early));
  check('the window is open: pressureSince is the first reading under 2 GB', R.brakeState().pressureSince === at(t0), json(R.brakeState()));
  const s = tickAt(t0 + 60000);
  check('60 s: the brake fires and stops the newest run (C) through the stop path (paused, then kill)', s?.id === 'C' && !!f.job('C').paused && f.job('C').killedAt === t0 + 60000 && s.slot === 'slot-3', json(s));
  check('only the newest: A and B keep running', !f.job('A').paused && !f.job('B').paused && f.job('A').killedAt === undefined && f.job('B').killedAt === undefined);
  const ev = events('memory-brake').slice(k0);
  check('one high memory-brake event: 1.5 GB under 2 GB for 60 s, run C on its slot', ev.length === 1 && ev[0].level === 'high' && ev[0].task === 'C' && ev[0].part === 1 && ev[0].slot === 'slot-3' && /1\.5 GB available, under 2 GB for 60 s; stopped task C part 1 \(slot-3\), picked as the newest run\./.test(ev[0].text), json(ev));
  check('one stop per firing: 10 s later nothing more stops', tickAt(t0 + 70000) === null && events('memory-brake').length === k0 + 1);
});

await section('4b. brake: one reading back over 2 GB does not restart the window (the cause in 4f), 20 s back over does', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-15T00:10:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('A', t0 - 300000, 'slot-1'); f.start('B', t0 - 100000, 'slot-2');
  await useFleet(f);
  const series = [[0, 1.6], [10, 1.5], [20, 1.7], [30, 2.2], [40, 1.6], [50, 1.5]];
  const quiet = series.map(([s, gb]) => { reading(gb); return tickAt(t0 + s * 1000); });
  reading(1.6);
  const s = tickAt(t0 + 60000);
  check('1.6, 1.5, 1.7, 2.2, 1.6, 1.5 GB every 10 s: the 2.2 GB reading kept the window, the stop comes at 60 s', quiet.every((x) => x === null) && s?.id === 'B', json({ quiet, s }));
  NI.reset(); fakeClock('2026-10-15T00:20:00Z');
  const g = fakeFleet(), t1 = NOW;
  g.start('A', t1 - 300000, 'slot-1'); g.start('B', t1 - 100000, 'slot-2');
  await useFleet(g);
  const out = [[0, 1.6], [10, 1.6], [20, 2.3], [30, 2.3], [40, 1.6], [60, 1.6], [90, 1.6]].map(([sec, gb]) => { reading(gb); return tickAt(t1 + sec * 1000); });
  reading(1.6);
  const s2 = tickAt(t1 + 100000);
  check('back over 2 GB for 20 s (two readings): the window restarts at the next reading under, so the stop waits until 60 s after it', out.every((x) => x === null) && s2?.id === 'B', json({ out, s2 }));
});

await section('4c. admission: after a dip under the 2 GB floor, 2.9 GB stays closed, 3.1 GB admits one, a second start inside 60 s waits', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-15T01:00:00Z');
  const f = fakeFleet();
  f.start('A', NOW - 600000);
  await useFleet(f);
  const w0 = events('memory-wait').length, ok0 = events('memory-ok').length;
  reading(2.5);
  check('2.5 GB, no episode: over the floor, admitted', admit(f) === '');
  reading(1.8);
  check('1.8 GB: under the floor, waits; the episode opens with one memory-wait event', admit(f) === R.WAIT_MEMORY && events('memory-wait').length === w0 + 1 && !!R.brakeState().episode);
  const closed = [2.5, 2.9, 3.0].map((gb) => { NOW += 10000; reading(gb); return admit(f); });
  check('2.5, 2.9 and 3.0 GB: still closed (over the floor plus 1 GB, 3 GB, needed)', closed.every((v) => v === R.WAIT_MEMORY), json(closed));
  NOW += 10000; reading(3.1);
  check('3.1 GB: admits one', admit(f) === '');
  check('an admission is not a start: with no new run in jobs the next decision admits again', admit(f) === '');
  const tS = NOW;
  f.start('S1', tS, 'slot-2');
  check('started: a second start at once waits', admit(f) === R.WAIT_MEMORY);
  NOW = tS + 30000;
  f.end('S1');
  check('30 s later, already ended (a short run): still waits, the newest start seen in jobs counts', admit(f) === R.WAIT_MEMORY);
  NOW = tS + 59000;
  check('59 s later: waits', admit(f) === R.WAIT_MEMORY);
  check('no memory-ok and no second memory-wait while the episode is open', events('memory-ok').length === ok0 && events('memory-wait').length === w0 + 1);
  NOW = tS + 60000;
  check('60 s after with memory held over 3 GB: admitted, and the episode ends with one memory-ok', admit(f) === '' && events('memory-ok').length === ok0 + 1 && !R.brakeState().episode, json(events('memory-ok').slice(ok0)));
  f.start('S2', NOW, 'slot-2');
  check('episode over: normal starts are unpaced again', admit(f) === '');
});

await section('4d. admission: a dip under the floor plus 1 GB after a paced start keeps the episode open, starts stay 60 s apart', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-15T02:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  await useFleet(f);
  const ok0 = events('memory-ok').length;
  reading(1.8); admit(f);
  NOW = t0 + 10000; reading(3.2);
  check('3.2 GB: the first paced start', admit(f) === '');
  f.start('S1', NOW, 'slot-1');
  const tS = NOW;
  const v = [[20000, 2.8], [40000, 3.2], [59000, 3.3]].map(([dt, gb]) => { NOW = tS + dt; reading(gb); return admit(f); });
  check('2.8 GB (the new run ramps), then 3.2 and 3.3 GB inside 60 s: all wait', v.every((x) => x === R.WAIT_MEMORY), json(v));
  NOW = tS + 60000;
  check('60 s after: the second paced start; the episode stays open (memory came back only 20 s ago)', admit(f) === '' && !!R.brakeState().episode && events('memory-ok').length === ok0);
  f.start('S2', NOW, 'slot-2');
  NOW = tS + 100000;
  check('40 s after: waits', admit(f) === R.WAIT_MEMORY);
  NOW = tS + 120000;
  check('60 s after with memory held: the episode ends (one memory-ok) and the start is admitted', admit(f) === '' && events('memory-ok').length === ok0 + 1);
});

await section('4e. admission: a run that was stopped does not pace the next start (its memory is back)', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-15T03:00:00Z');
  const f = fakeFleet();
  f.start('A', NOW - 600000, 'slot-1');
  await useFleet(f);
  reading(1.8); admit(f);
  f.start('B', NOW - 10000, 'slot-2');
  NOW += 10000; reading(3.5);
  check('3.5 GB, B started 20 s ago and runs: waits', admit(f) === R.WAIT_MEMORY);
  f.job('B').paused = 'stopped by the memory brake'; f.end('B');
  NOW += 10000;
  check('B stopped (paused, then gone): the next start is admitted', admit(f) === '');
});

await section('4f. a made-up low-memory spell: 1.5 to 1.7 GB with 4 runs, then flapping around the 4 GB floor: one brake event, no admission flapping', async () => {
  NI.reset();
  cfg({ minFreeGB: 4, maxCommitPct: 98 });   // the replay's made-up resources: a 4 GB floor and a 98% commit line
  modes(null);
  fakeClock('2026-01-14T00:55:00.000Z');     // 00:55 on the spell's made-up clock (UTC)
  const T = NOW, f = fakeFleet();
  // the 4 runs live at 00:55 (start order = jobs order) and 3 parts waiting for a start
  [['R1', 11, 'slot-1'], ['R2', 8, 'slot-2'], ['R3', 5, 'slot-3'], ['R4', 2, 'slot-4']].forEach(([id, ago, slot]) => f.start(id, T - ago * 60000, slot));
  await useFleet(f);
  const waiting = ['W1', 'W2', 'W3'];
  const k0 = events('memory-brake').length, w0 = events('memory-wait').length, ok0 = events('memory-ok').length, g0 = digests('memory-brake').length;
  // made-up readings every 10 s: 2.9 to 2.2 GB for a minute, then 1.5 to 1.7 GB for three with one reading over 2 GB
  // 30 s into each minute (the straddle that kept resetting the old window); a run the brake stopped gives its memory
  // back (0.9 GB) once it has ended. Then values flapping around the 4 GB floor as runs end (at 01:00, at 01:03),
  // then recovery, 5.2 GB and rising.
  const P1 = [2.9, 2.7, 2.6, 2.4, 2.3, 2.2], P2 = [1.6, 1.5, 1.7, 2.2, 1.6, 1.5];
  const FLAP = [3.7, 4.1, 3.8, 4.3, 3.9, 4.4, 3.6, 4.2, 4.0, 3.8, 4.5, 3.9];
  let freed = 0;
  const series = (s) => (s < 60 ? P1[s / 10] : s < 240 ? P2[(s / 10) % 6] + 0.9 * freed : s < 840 ? FLAP[(s / 10) % FLAP.length] : Math.round((5.2 + (s - 840) / 100) * 10) / 10);
  const stops = [], starts = [], decisions = [], readings = [];
  for (let s = 0; s < 1200; s += 10) {
    NOW = T + s * 1000;
    for (const j of [...f.jobs.values()]) if (j.killedAt !== undefined && NOW - j.killedAt >= 10000) { f.end(j.id); freed++; waiting.push(j.id); }   // a stopped run's tree has ended: it re-queues
    if (s === 300) f.end('R1');
    if (s === 480) f.end('R2');
    reading(series(s));
    readings.push([s, READING.availGB]);
    const live = f.jobs.size, stop = R.brakeTick();
    if (stop) stops.push({ s, live, ...stop, paused: [...f.jobs.values()].filter((j) => j.paused).map((j) => j.id) });
    for (const id of [...waiting]) {   // dispatch asks before each start (every 1.5 s tick; every 10 s here)
      const v = R.admission({ part: null, jobs: f.jobs, loadPart: f.loadPart }), open = !!R.brakeState().episode;
      decisions.push({ s, id, ok: v === '' });
      if (v === '') { f.start(id, NOW, 'slot-5'); starts.push({ s, id, open }); waiting.splice(waiting.indexOf(id), 1); }
    }
  }
  // the old rule (any reading at or over 2 GB restarts the window) on the same 3 minutes of the spell's readings, without the brake
  let since = null, longest = 0;
  Array.from({ length: 18 }, (_, i) => P2[i % 6]).forEach((gb, i) => { since = gb < 2 ? (since ?? i * 10) : null; if (since !== null) longest = Math.max(longest, i * 10 - since); });
  check(`the spell's input reproduces the cause: under the old rule the window never reached 60 s (longest ${longest} s)`, longest < 60);
  const ev = events('memory-brake').slice(k0);
  check('exactly one brake event in the whole replay', stops.length === 1 && ev.length === 1 && digests('memory-brake').length === g0 + 1, json({ stops, ev }));
  check('it fired at 00:57:00, 60 s after the first reading under 2 GB, though a 2.2 GB reading came 30 s in', stops[0]?.s === 120 && stops[0].time === at(T + 120000), json(stops[0]));
  check('with 4 runs live it stopped only the newest, on slot-4 (a high event, part 1)', stops[0]?.live === 4 && stops[0].id === 'R4' && stops[0].slot === 'slot-4' && json(stops[0].paused) === json(['R4']) && ev[0]?.task === 'R4' && ev[0].slot === 'slot-4' && ev[0].part === 1 && ev[0].level === 'high', json({ stop: stops[0], ev: ev[0] }));
  check('no second stop: once ended its 0.9 GB came back (2.4 to 2.6 GB) and the rest of the replay stayed over 2 GB', readings.filter(([s]) => s >= 130).every(([, gb]) => gb >= 2), json(readings.filter(([s]) => s >= 120 && s < 160)));
  const crossings = readings.filter(([s]) => s >= 240 && s < 840).reduce((n, [, gb], i, a) => n + (i && (gb >= 4) !== (a[i - 1][1] >= 4) ? 1 : 0), 0);
  const before = decisions.filter((d) => d.s < 840);
  check(`values flapping around the 4 GB floor (${crossings} crossings, 00:59 to 01:09): every admission decision was a wait, none admitted`, crossings >= 8 && before.length > 0 && before.every((d) => !d.ok), json(before.filter((d) => d.ok)));
  check('one low-memory episode: one memory-wait event (2.9 GB under 4 GB at 00:55) and one memory-ok event, the last of the replay', events('memory-wait').length === w0 + 1 && /2\.9 GB available \(minimum 4 GB\)/.test(events('memory-wait').at(-1).text) && events('memory-ok').length === ok0 + 1, json({ wait: events('memory-wait').slice(w0), ok: events('memory-ok').slice(ok0) }));
  const paced = starts.filter((x) => x.open);
  check('while the episode was open: one start at 01:09:00, the first reading over 5 GB (the floor plus 1 GB), and none within 60 s of another', paced.length === 1 && paced[0].s === 840 && paced.every((x, i) => !i || x.s - paced[i - 1].s >= 60) && starts.every((x) => x.s >= 840), json(starts));
  const okAt = starts.find((x) => !x.open)?.s;
  check('the episode ended at 01:10:00, 60 s after that start with memory held over 5 GB; then the waiting parts and started unpaced', okAt === 900 && starts.filter((x) => !x.open).length === 3 && starts.filter((x) => !x.open).every((x) => x.s === 900) && waiting.length === 0, json(starts));
});

// ---------- 5. back-off and the 3-stop hold, on the same fake clock ----------
// win(t0, a, b): brake ticks every 10 s from a to b seconds; the stop at b, or 'early' if one came before it
const win = (t0, a, b) => { for (let x = a; x < b; x += 10) if (tickAt(t0 + x * 1000)) return 'early'; return tickAt(t0 + b * 1000); };
// a stopped run's tree has ended and it resumes at ms: a new job with the same key on the same slot, the newest run
const resume = (f, id, ms) => { const { seat } = f.job(id), { title } = f.loadPart(id); f.end(id); NOW = ms; return f.start(id, ms, seat, title); };

await section('5a. back-off: a run the brake stopped is not its first pick again for 15 min while another run can stop; the event says which and why', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); modes(null); fakeClock('2026-10-14T18:07:00Z');
  const f = fakeFleet(), t0 = NOW, logs = [];
  f.start('Y', t0 - 500000, 'slot-1'); f.start('Z', t0 - 400000, 'slot-2'); f.start('A', t0 - 300000, 'slot-3'); f.start('B', t0 - 200000, 'slot-4');
  await useFleet(f, (line) => logs.push(line));
  check('brakeState() shows the 15 min back-off', R.brakeState().backoffMs === 900000, json(R.brakeState()));
  reading(1.5);
  const s1 = win(t0, 0, 60);
  check('60 s under 2 GB: B, the newest run, stops; why: the newest run', s1?.id === 'B' && s1.why === 'the newest run' && /; stopped task B part 1 \(slot-4\), picked as the newest run\./.test(events('memory-brake').at(-1).text), json(s1));
  resume(f, 'B', t0 + 70000);
  check('B resumed at 70 s: a new job, the newest run again', [...f.jobs.values()].at(-1) === f.job('B') && !f.job('B').paused);
  const k0 = events('memory-brake').length, g0 = digests('memory-brake').length;
  const s2 = win(t0, 70, 120);
  const ev = events('memory-brake').slice(k0);
  check('the next sustained window (120 s) stops A, not B (B was stopped 1 min ago)', s2?.id === 'A' && !!f.job('A').paused && !f.job('B').paused && f.job('B').killedAt === undefined, json(s2));
  check('one high event naming the pick and the skip: picked as the newest run not stopped in the last 15 min, skipped task B part 1 stopped 1 min ago', ev.length === 1 && ev[0].level === 'high' && ev[0].task === 'A' && ev[0].slot === 'slot-3' && /^Memory brake: 1\.5 GB available, under 2 GB for 60 s; stopped task A part 1 \(slot-3\), picked as the newest run not stopped in the last 15 min, skipped task B part 1 stopped 1 min ago\. /.test(ev[0].text), json(ev));
  check('brakeState().stops has the pick and why; the brake log and the digest line carry the same text', json(R.brakeState().stops.at(-1)) === json(s2) && s2.why === 'the newest run not stopped in the last 15 min, skipped task B part 1 stopped 1 min ago' && logs.at(-1) === ev[0].text && digests('memory-brake').length === g0 + 1 && digests('memory-brake').at(-1).text === ev[0].text, json({ stop: R.brakeState().stops.at(-1), log: logs.at(-1) }));
  // A's tree ends (it waits); the pressure goes for 20 s, so the window closes; it comes back 14 min after B's stop
  NOW = t0 + 130000; f.end('A');
  reading(5); tickAt(t0 + 130000); tickAt(t0 + 150000);
  reading(1.5);
  const s3 = win(t0, 840, 900);
  check('14 min after B\'s stop: Z stops, B (newer) is still backed off', s3?.id === 'Z' && s3.why === 'the newest run not stopped in the last 15 min, skipped task B part 1 stopped 14 min ago', json(s3));
  NOW = t0 + 905000; f.end('Z');
  const s4 = win(t0, 910, 960);
  check('15 min after B\'s stop: B is the first pick again (the newest run) while Y could still stop', s4?.id === 'B' && s4.why === 'the newest run' && !f.job('Y').paused, json(s4));
});

await section('5b. back-off: with only backed-off runs live the brake still stops one (non-steward first, then the one stopped longest ago)', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-14T19:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('B', t0 - 200000, 'slot-1');
  await useFleet(f);
  reading(1.5);
  const s1 = win(t0, 0, 60);
  resume(f, 'B', t0 + 70000);
  const s2 = win(t0, 70, 120);
  check('only B live, stopped 1 min ago, pressure holds: the brake still stops it', s1?.id === 'B' && s2?.id === 'B' && f.job('B').killedAt === t0 + 120000 && s2.why === 'the run stopped longest ago (1 min), only runs stopped in the last 15 min are left', json({ s1, s2 }));
  check('its event says why', /; stopped task B part 1 \(slot-1\), picked as the run stopped longest ago \(1 min\), only runs stopped in the last 15 min are left\./.test(events('memory-brake').at(-1).text), events('memory-brake').at(-1).text);
  resume(f, 'B', t0 + 130000); f.start('C', t0 + 130000, 'slot-2');
  const s3 = win(t0, 130, 180);
  resume(f, 'C', t0 + 190000);
  const s4 = win(t0, 190, 240);
  check('B (stopped 2 min ago) and C (newer, stopped 1 min ago) both backed off: B, the one stopped longest ago', s3?.id === 'C' && s4?.id === 'B' && s4.why === 'the run stopped longest ago (2 min), only runs stopped in the last 15 min are left' && !f.job('C').paused, json({ s3, s4 }));
  NOW = t0 + 245000; f.end('B'); f.start('S', NOW, 'slot-3', 'Steward merge');
  const s5 = win(t0, 250, 300);
  check('a steward run not backed off goes before the backed-off runs', s5?.id === 'S' && s5.why === 'the newest steward or merge run, every run that is not one was stopped in the last 15 min', json(s5));
  resume(f, 'S', t0 + 310000);
  const s6 = win(t0, 310, 360);
  resume(f, 'C', t0 + 370000);
  const s7 = win(t0, 370, 420);
  check('backed-off steward S (stopped 2 min ago) and C (stopped 1 min ago): C, non-steward first', s6?.id === 'C' && s7?.id === 'C' && !f.job('S').paused, json({ s6, s7 }));
});

// admission for part 1 of task id, as dispatch asks before a work run (task: its task id; status.json has none)
const ask = (f, id, title = `Run ${id}`) => R.admission({ part: { n: 1, title }, task: id, jobs: f.jobs, loadPart: f.loadPart });
// H, the only run, stopped at 60, 120 and 180 s (it resumes 10 s after each stop): the three stops
const stopThrice = (f, t0) => { const s = [win(t0, 0, 60)]; resume(f, 'H', t0 + 70000); s.push(win(t0, 70, 120)); resume(f, 'H', t0 + 130000); s.push(win(t0, 130, 180)); return s; };

await section('5c. hold: a part the brake stopped 3 times in one episode waits for memory-ok with its own waiting text, then starts with its count reset', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-14T20:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('H', t0 - 200000, 'slot-1');
  await useFleet(f);
  const ok0 = events('memory-ok').length;
  check('WAIT_BRAKE_HELD starts with "waiting for memory" and names the brake hold', R.WAIT_BRAKE_HELD.startsWith('waiting for memory') && R.WAIT_BRAKE_HELD === 'waiting for memory: stopped by the memory brake 3 times, resumes after memory is back', R.WAIT_BRAKE_HELD);
  reading(1.5);
  check('1.5 GB: N, never stopped, waits for memory and the episode opens', ask(f, 'N') === R.WAIT_MEMORY && !!R.brakeState().episode);
  const s1 = win(t0, 0, 60);
  resume(f, 'H', t0 + 70000);
  const s2 = win(t0, 70, 120);
  check('stopped twice in the episode: H is not held, it gets the normal answer', s1?.id === 'H' && s2?.id === 'H' && ask(f, 'H') === R.WAIT_MEMORY && json(R.brakeState().held) === '[]', json({ s1, s2, held: R.brakeState().held }));
  resume(f, 'H', t0 + 130000);
  const s3 = win(t0, 130, 180), ev = events('memory-brake').at(-1);
  check('the third stop holds H: brakeState().held and the event say so', s3?.id === 'H' && json(R.brakeState().held) === json(['H/1/work']) && / Stopped 3 times in this low-memory episode, it waits for memory to be back before it resumes\.$/.test(ev.text), json({ s3, held: R.brakeState().held, text: ev.text }));
  check('admission: H gets the held text, N (never stopped) the normal answer', ask(f, 'H') === R.WAIT_BRAKE_HELD && ask(f, 'N') === R.WAIT_MEMORY);
  check('the held text is only for that part: H part 2 and the critic or planner of H (no part) get the normal answer', R.admission({ part: { n: 2, title: 'x' }, task: 'H', jobs: f.jobs, loadPart: f.loadPart }) === R.WAIT_MEMORY && R.admission({ task: 'H', jobs: f.jobs, loadPart: f.loadPart }) === R.WAIT_MEMORY);
  // H's tree ends; memory comes back over the floor plus 1 GB, the brake window closes, the episode stays open 60 s
  NOW = t0 + 190000; f.end('H');
  reading(3.5); tickAt(t0 + 190000); tickAt(t0 + 210000);
  check('3.5 GB, the episode still open: N is admitted (a paced start), H stays held', ask(f, 'N') === '' && ask(f, 'H') === R.WAIT_BRAKE_HELD && !!R.brakeState().episode);
  NOW = t0 + 250000;
  check('memory held over 3 GB for 60 s: memory-ok, H is admitted again and nothing is held', ask(f, 'H') === '' && events('memory-ok').length === ok0 + 1 && !R.brakeState().episode && json(R.brakeState().held) === '[]');
  f.start('H', NOW, 'slot-1');
  reading(1.5);
  check('a new episode opens', ask(f, 'N') === R.WAIT_MEMORY && !!R.brakeState().episode);
  const s4 = win(t0, 250, 310);
  check('count reset: H stopped once in the new episode is not held (4 stops in all)', s4?.id === 'H' && ask(f, 'H') === R.WAIT_MEMORY && json(R.brakeState().held) === '[]' && !/Stopped \d+ times/.test(events('memory-brake').at(-1).text), json({ s4, held: R.brakeState().held }));
});

await section('5d. hold outside an episode: the brake opens none; the hold ends once memory holds over the floor plus 1 GB for 60 s', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-14T21:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('H', t0 - 200000, 'slot-1');
  await useFleet(f);
  const w0 = events('memory-wait').length, ok0 = events('memory-ok').length;
  reading(1.5);
  const s = stopThrice(f, t0);
  check('three stops with no admission check in between: H is held, and the brake opened no episode (no memory-wait)', s.every((x) => x?.id === 'H') && json(R.brakeState().held) === json(['H/1/work']) && !R.brakeState().episode && events('memory-wait').length === w0, json({ s, st: R.brakeState() }));
  NOW = t0 + 190000; f.end('H');
  reading(3.5);
  check('3.5 GB, no episode: N is admitted at once (unpaced), H gets the held text', ask(f, 'N') === '' && ask(f, 'H') === R.WAIT_BRAKE_HELD && !R.brakeState().episode);
  reading(2.9); tickAt(t0 + 220000);
  reading(3.5); tickAt(t0 + 230000);
  check('a dip to 2.9 GB (not over 3 GB) restarts the check: 59 s after the 3.5 GB came back H is still held', tickAt(t0 + 289000) === null && ask(f, 'H') === R.WAIT_BRAKE_HELD);
  tickAt(t0 + 290000);
  check('60 s over 3 GB: the brake timer releases H, no memory-ok (no episode was open), H is admitted', json(R.brakeState().held) === '[]' && events('memory-ok').length === ok0 && ask(f, 'H') === '', json(R.brakeState()));
});

await section('5e. admission for a part never stopped is unchanged while another part is held (the floor plus 1 GB, one start per 60 s)', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); fakeClock('2026-10-14T22:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('H', t0 - 200000, 'slot-1');
  await useFleet(f);
  reading(1.5);
  stopThrice(f, t0);
  NOW = t0 + 190000; f.end('H');
  reading(3.5);
  check('H is held', ask(f, 'H') === R.WAIT_BRAKE_HELD);
  NOW += 10000; reading(1.8);
  check('1.8 GB, under the 2 GB floor: waiting for memory, the episode opens', ask(f, 'N') === R.WAIT_MEMORY && !!R.brakeState().episode);
  const closed = [2.5, 2.9, 3.0].map((gb) => { NOW += 10000; reading(gb); return ask(f, 'N'); });
  check('2.5, 2.9 and 3.0 GB: still closed (the floor plus 1 GB)', closed.every((v) => v === R.WAIT_MEMORY), json(closed));
  NOW += 10000; reading(3.1);
  check('3.1 GB: admits one; H stays held', ask(f, 'N') === '' && ask(f, 'H') === R.WAIT_BRAKE_HELD);
  const tS = NOW;
  f.start('N', tS, 'slot-2');
  check('N started: a second start at once waits', ask(f, 'M') === R.WAIT_MEMORY);
  NOW = tS + 59000;
  check('59 s later: waits', ask(f, 'M') === R.WAIT_MEMORY && ask(f, 'H') === R.WAIT_BRAKE_HELD);
  NOW = tS + 60000;
  check('60 s after N with memory held over 3 GB: admitted and the episode ends; the hold ends with it', ask(f, 'M') === '' && !R.brakeState().episode && ask(f, 'H') === '');
});

// ---------- 6. the commit gate in this build ----------
await section('6a. the commit gate in this build: no commit headroom here, so commit over resources.maxCommitPct holds new runs as the episode\'s answer; commitWait is the pure gate', async () => {
  NI.reset(); cfg({ maxCommitPct: 85 }); modes(null); fakeClock('2026-10-20T03:00:00Z');
  const f = fakeFleet();
  await useFleet(f);
  const set = (commitPct, headroomGB, availGB = 20) => { READING = { availGB, commitPct, headroomGB }; };
  const e0 = events().length;
  const cw = R.commitWait({ commitPct: 87, headroomGB: 30 }, R.limits());
  check('commitWait (the gate with the headroom known): commit 87% over 85 names the gate and its reading', cw === 'waiting for memory: commit 87.0% is over resources.maxCommitPct 85% (commit headroom 30.0 GB); new runs wait until it is back at 85% or under, running runs finish', cw);
  check('commitWait: \'\' at or under the line or with no commit figure, and the same text for the same reading', R.commitWait({ commitPct: 84.9, headroomGB: 30 }, R.limits()) === '' && R.commitWait({ commitPct: 85, headroomGB: 30 }, R.limits()) === '' && R.commitWait({ commitPct: null, headroomGB: 30 }, R.limits()) === '' && R.commitWait({ commitPct: 87, headroomGB: 30 }, R.limits()) === cw);
  check('commitWait opens no episode and writes no event', !R.brakeState().episode && events().length === e0, json(R.brakeState()));
  const w0 = events('memory-wait').length;
  set(87, 30);
  const why = admit(f);
  check('commit 87% over 85 with a 30 GB headroom reading (unused in this build): refused with exactly "waiting for memory", a low-memory episode', why === R.WAIT_MEMORY && !!R.brakeState().episode, why);
  const ev = events('memory-wait').slice(w0);
  check('its one memory-wait event names the commit figure and the line', ev.length === 1 && /commit 87\.0% \(maximum 85%\)/.test(ev[0].text), json(ev));
  check('a part and a part-null run (critic, planner, report) get the same answer', [R.admission({ part: { n: 1, title: 'x' }, task: 'T', jobs: f.jobs, loadPart: f.loadPart }), R.admission()].every((v) => v === why), why);
  set(84.9, 30);
  check('commit 84.9% under 85: admitted (memory fine and no run started since)', admit(f) === '', admit(f));
  set(85, 30);
  check('commit exactly 85% (not over): admitted', admit(f) === '', admit(f));
  set(99, 30);
  cfg({ maxCommitPct: 100 });
  check('maxCommitPct read live: 99% under 100 admits', admit(f) === '', admit(f));
  cfg({ maxCommitPct: 85 });
  check('back to 85: 99% refused at once (the episode\'s answer)', admit(f) === R.WAIT_MEMORY, admit(f));
  set(87, null);
  check('the headroom reading missing (null) and commit 87% over 85: still gated (the episode\'s answer)', admit(f) === R.WAIT_MEMORY && !!R.brakeState().episode, admit(f));
  check('still one memory-wait event for the episode', events('memory-wait').length === w0 + 1);
  NI.reset(); fakeClock('2026-10-20T03:10:00Z'); await useFleet(f);
  const w1 = events('memory-wait').length;
  set(60, null);
  check('the headroom reading missing and commit 60%: admitted', admit(f) === '', admit(f));
  set(60, 3);
  check('commit 60% and a 3 GB headroom reading: admitted (this build has no headroom floor), no event', admit(f) === '' && events('memory-wait').length === w1, admit(f));
  NI.reset(); fakeClock('2026-10-20T03:20:00Z'); await useFleet(f);
  set(87, 30, 3);
  check('free memory under the floor and commit over: refused, the episode\'s event names the free memory figure first', admit(f) === R.WAIT_MEMORY && /3\.0 GB available \(minimum 6 GB\), commit 87\.0% \(maximum 85%\)/.test(events('memory-wait').at(-1)?.text || ''), events('memory-wait').at(-1)?.text);
  NOW += 60000; set(84, 30);
  check('20 GB free again and commit 84% under 85: admitted (the paced recovery, no run started since)', admit(f) === '', admit(f));
});

await section('6b. either figure over its line holds a start; with no headroom floor here the commit figure alone decides', async () => {
  NI.reset(); cfg({ maxCommitPct: 85 }); modes(null); fakeClock('2026-10-20T04:00:00Z');
  const f = fakeFleet();
  await useFleet(f);
  const set = (commitPct, headroomGB, availGB = 20) => { READING = { availGB, commitPct, headroomGB }; };
  const w0 = events('memory-wait').length;
  set(86, 30);
  const why = admit(f);
  check('commit 86% over maxCommitPct 85 with 30 GB of headroom: refused ("waiting for memory"), its event names commit 86.0% (maximum 85%)', why === R.WAIT_MEMORY && events('memory-wait').length === w0 + 1 && /commit 86\.0% \(maximum 85%\)/.test(events('memory-wait').at(-1).text), why);
  check('a part and a part-null run (critic, planner, report) are refused alike', R.admission({ part: { n: 1, title: 'x' }, task: 'T', jobs: f.jobs, loadPart: f.loadPart }) === why && R.admission() === why, why);
  set(85, 30);
  check('commit 85% (at the line, not over) with the same headroom: admitted', admit(f) === '', admit(f));
  set(60, 3);
  check('commit 60% under the line and a 3 GB headroom reading: admitted here (no headroom floor in this build)', admit(f) === '', admit(f));
  NI.reset(); fakeClock('2026-10-20T04:10:00Z'); await useFleet(f);
  set(null, 30);
  check('only the headroom known (no commit figure), 30 GB: admitted', admit(f) === '', admit(f));
  set(null, 3);
  check('only the headroom known, 3 GB: admitted here (no headroom floor in this build)', admit(f) === '', admit(f));
  NI.reset(); fakeClock('2026-10-20T04:20:00Z'); await useFleet(f);
  set(86, null);
  check('only commit known (the headroom reading missing), 86% over 85: refused by the fallback, a low-memory episode', admit(f) === R.WAIT_MEMORY && !!R.brakeState().episode, admit(f));
  NI.reset(); cfg(null);
});

// ---------- 7. fail closed, and the disk ----------
await section('7a. fail closed: an unreadable memory reading refuses every start with a plain reason and opens nothing; the brake stops nothing on it', async () => {
  NI.reset(); cfg(null); modes(null); fakeClock('2026-10-21T00:00:00Z');
  delete process.env.HQ_RESOURCES_FAKE;
  const w0 = events('memory-wait').length;
  const cannot = (s) => typeof s === 'string' && s.startsWith(`${R.WAIT_MEMORY}: the memory reading cannot be read (`) && s.endsWith('); no run starts until it can');
  NI.setReader(() => null);
  const a = R.admission();
  check('a reader that gives nothing: refused, "waiting for memory: the memory reading cannot be read (...)"', a === `${R.WAIT_MEMORY}: the memory reading cannot be read (the stand-in memory reader gave no free memory figure); no run starts until it can`, a);
  NI.setReader(() => { throw new RangeError('stand-in'); });
  const b = R.admission();
  check('a reader that throws: refused, naming the error by its kind only (no message, no path)', b === `${R.WAIT_MEMORY}: the memory reading cannot be read (the stand-in memory reader failed (RangeError)); no run starts until it can`, b);
  NI.setReader(() => ({ availGB: NaN, commitPct: 10, headroomGB: null }));
  check('a reading with no finite free memory figure: refused', cannot(R.admission()), R.admission());
  const m = R.readMemory({ maxAgeMs: 0 });
  NI.setReader(() => ({ availGB: 9, commitPct: 10, headroomGB: null }));
  const m2 = R.readMemory({ maxAgeMs: 60000 });
  check('readMemory gives availGB null and why, and an unreadable sample is never cached', m.availGB === null && m.commitPct === null && m.unreadable === 'the stand-in memory reader gave no free memory figure' && m2.availGB === 9, json({ m, m2 }));
  NI.reset(); NI.setReader(null);
  process.env.HQ_RESOURCES_FAKE = path.join(SCRATCH, 'no-such-memory-file.json');
  const c = R.admission();
  check('HQ_RESOURCES_FAKE naming a file that is not there: refused', c === `${R.WAIT_MEMORY}: the memory reading cannot be read (the HQ_RESOURCES_FAKE file cannot be read or has no availGB); no run starts until it can`, c);
  writeJson(FAKE, { commitPct: 10, diskFreeGB: 50 });
  process.env.HQ_RESOURCES_FAKE = FAKE;
  check('a fake file with no availGB: refused', cannot(R.admission()), R.admission());
  check('the unreadable readings opened no episode and wrote no memory-wait event', !R.brakeState().episode && events('memory-wait').length === w0, json(R.brakeState()));
  delete process.env.HQ_RESOURCES_FAKE;
  NI.setReader(() => READING); reading(5);
  const f = fakeFleet(), t0 = NOW;
  f.start('A', t0 - 100000, 'slot-1');
  await useFleet(f);
  const k0 = events('memory-brake').length;
  NI.setReader(() => null);
  const ticks = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 120].map((s) => tickAt(t0 + s * 1000));
  check('the brake on unreadable samples for 120 s: no stop, no event, no pressure window', ticks.every((x) => x === null) && events('memory-brake').length === k0 && R.brakeState().pressureSince === null && !f.job('A').paused, json({ ticks, st: R.brakeState() }));
  NI.setReader(() => READING); reading(1.8);
  check('1.8 GB: waits, the episode opens', admit(f) === R.WAIT_MEMORY && !!R.brakeState().episode);
  const broken = { values() { throw new TypeError('stand-in'); } };
  const e = R.admission({ jobs: broken });
  check('an error inside the check: refused, "waiting for memory: the memory check failed (TypeError)", never thrown', e === `${R.WAIT_MEMORY}: the memory check failed (TypeError); no run starts until it works`, e);
  NI.reset(); reading(20);
});

await section('7b. the disk reading: the state folder\'s volume against the floor; the floor itself admits, under it refuses, an unreadable reading refuses', () => {
  NI.setDisk(null); NI.setConfig(null); delete process.env.HQ_RESOURCES_FAKE;
  const d = R.readDisk();
  const st = fs.statfsSync(STATE), want = (Number(st.bavail) * Number(st.bsize)) / 2 ** 30;
  check('readDisk with no stand-in: the free space of the volume that holds the state folder (statfs)', d.unreadable === '' && Math.abs(d.freeGB - want) < 1, json({ d, want }));
  const deep = R.readDisk({ dir: path.join(STATE, 'not', 'there', 'yet') });
  check('a folder that does not exist yet: its nearest existing parent\'s volume is read', deep.unreadable === '' && Math.abs(deep.freeGB - want) < 1, json(deep));
  NI.setReader(() => READING);
  check('memory samples carry no disk figure now', !('diskFreeGB' in R.readMemory({ maxAgeMs: 0 })));
  NI.setDisk(() => 15);
  check('15 GB free at the 15 GB floor: admitted (the floor itself admits)', R.diskGate() === '');
  NI.setDisk(() => 14.9);
  const g = R.diskGate();
  check('14.9 GB free under the 15 GB floor: refused, naming the free space and the floor', g === 'waiting for disk space: 14.9 GB free on the volume that holds the state folder, under the 15 GB floor; new runs wait until space is freed, running runs finish', g);
  NI.setConfig({ diskFloorGB: 10 });
  const at10 = R.diskGate();
  NI.setDisk(() => 9.9);
  const under10 = R.diskGate();
  check('diskFloorGB 10 in the config: 14.9 GB admits, 9.9 GB refuses naming the 10 GB floor', at10 === '' && / under the 10 GB floor;/.test(under10), json({ at10, under10 }));
  check('a floorGB the caller gives wins (5 GB: 9.9 GB admits)', R.diskGate({ floorGB: 5 }) === '');
  NI.setConfig(null);
  NI.setDisk(() => NaN);
  const u1 = R.diskGate();
  check('a disk reader that gives no figure: refused (fail closed)', u1 === 'waiting for disk space: the free space on the volume that holds the state folder cannot be read (the stand-in disk reader gave no figure); no run starts until it can', u1);
  NI.setDisk(() => { throw new Error('stand-in'); });
  const u2 = R.diskGate();
  check('a disk reader that throws: refused, naming the error by its kind only', u2 === 'waiting for disk space: the free space on the volume that holds the state folder cannot be read (the volume could not be read (Error)); no run starts until it can', u2);
  NI.setDisk(null);
  process.env.HQ_RESOURCES_FAKE = FAKE;
  mem(20, 50, { diskFreeGB: 3 });
  check('HQ_RESOURCES_FAKE diskFreeGB 3: readDisk answers 3 and the gate refuses', R.readDisk().freeGB === 3 && R.diskGate().startsWith('waiting for disk space: 3.0 GB free'), R.diskGate());
  mem(20, 50, { diskFreeGB: 'x' });
  check('a fake diskFreeGB that is not a number: unreadable, refused', R.readDisk().unreadable === 'the HQ_RESOURCES_FAKE file has no disk figure' && R.diskGate().startsWith('waiting for disk space: the free space'), json(R.readDisk()));
  mem(20, 50);
  check('a fake file without the key: the volume answers', R.readDisk().unreadable === '' && Math.abs(R.readDisk().freeGB - want) < 1, json(R.readDisk()));
  check('no disk text names a drive letter, a seat or an account', [g, u1, u2].every((t) => !/\b[A-Za-z]:|seat|account/i.test(t)));
  delete process.env.HQ_RESOURCES_FAKE;
});

// ---------- 8. the shared reading (tools/lib/sysread.mjs) on the same fake clock ----------
// The real path: no stand-in reader and no fake file; os.freemem() through setFreeMem, the commit figure from a stand-in
// for the shared PowerShell (sysread _internals.setRunner) that records when it ran, on the same clock.
const shared = (cim) => ({ error: null, stdout: JSON.stringify({ at: at(NOW), cim, procs: [], perf: {}, listening: null, unreadable: [] }) });
await section('8a. brake: a 10 s tick starts no PowerShell; pressure still stops the newest run 60 s after the first tick that sees it; one shared reading per 60 s at most', async () => {
  NI.reset(); cfg({ minFreeGB: 2 }); modes(null); fakeClock('2026-10-20T00:00:00Z');
  delete process.env.HQ_RESOURCES_FAKE;
  NI.setReader(null);
  let freeGB = 20;
  NI.setFreeMem(() => freeGB * 2 ** 30);
  const runs = [];
  SR._internals.reset(); SR._internals.setClock(() => NOW);
  SR._internals.setRunner(async () => { runs.push(NOW); return shared('66924600 25876912'); });
  try {
    const f = fakeFleet(), t0 = NOW;
    f.start('A', t0 - 300000, 'slot-1'); f.start('B', t0 - 200000, 'slot-2'); f.start('C', t0 - 100000, 'slot-3');
    await useFleet(f);
    check('startBrake takes the first shared reading: one PowerShell', runs.length === 1, json(runs));
    const k0 = events('memory-brake').length;
    for (let s = 10; s <= 600; s += 10) { NOW = t0 + s * 1000; NI.onBrakeTimer(); await settle(); }
    check('10 min of brake ticks (60) with 20 GB free: no PowerShell started, no stop', runs.length === 1 && events('memory-brake').length === k0 && !f.job('C').paused, json({ runs: runs.length }));
    const m = R.readMemory({ maxAgeMs: 0, kick: false });
    check('a sample carries os.freemem() now and the shared reading\'s commit figure', m.availGB === 20 && Math.abs(m.commitPct - (100 * (66924600 - 25876912)) / 66924600) < 1e-9, json(m));
    check('and no disk figure: the disk gate reads the state folder\'s volume itself', !('diskFreeGB' in m), json(m));
    freeGB = 1.5;
    const hot = t0 + 610000;
    let stop = null;
    for (let s = 610; s <= 700 && !stop; s += 10) { NOW = t0 + s * 1000; NI.onBrakeTimer(); await settle(); stop = R.brakeState().stops.at(-1) || null; }
    check('1.5 GB from 610 s: the newest run (C) stops at 670 s, 60 s after the first tick that saw it', stop?.id === 'C' && Date.parse(stop.time) - hot === 60000 && f.job('C').killedAt === hot + 60000 && !f.job('B').paused, json(stop));
    check('under pressure the tick asks for early shared readings: at most one per 60 s', runs.length >= 2 && runs.slice(1).every((x, i) => x - runs[i] >= 60000), json(runs.map((x) => (x - t0) / 1000)));
    check('one high memory-brake event', events('memory-brake').length === k0 + 1 && events('memory-brake').at(-1).level === 'high');
  } finally {
    NI.setFreeMem(null); SR._internals.setRunner(null); SR._internals.setClock(null); SR._internals.reset();
    NI.reset(); cfg(null); modes(null);
  }
});

await section('8b. admission in this build: no cold call of its own; the first sample asks for the shared reading at once, then one per 60 s at most, and the next sample uses it', async () => {
  NI.reset(); fakeClock('2026-10-20T01:00:00Z');
  delete process.env.HQ_RESOURCES_FAKE; NI.setReader(null);
  const runs = [];
  SR._internals.reset(); SR._internals.setClock(() => NOW);
  SR._internals.setRunner(async () => { runs.push(NOW); return shared(runs.length === 1 ? '1000 400' : '1000 250'); });
  try {
    const a = R.readMemory({ maxAgeMs: 0 });
    await settle(); await settle();
    check('the first sample of a process makes no call of its own: its commit figure is null and one shared reading is asked for in the background', a.commitPct === null && Number.isFinite(a.availGB) && runs.length === 1 && SR._internals.stats().spawns === 1, json({ a, runs, s: SR._internals.stats() }));
    NOW += 30000;
    const b = R.readMemory({ maxAgeMs: 0 });
    await settle(); await settle();
    check('30 s later: no second shared reading (the 60 s gap), and the sample uses the first one (commit 60%)', runs.length === 1 && b.commitPct === 60, json({ runs, b }));
    NOW += 30000;
    R.readMemory({ maxAgeMs: 0 });
    await settle(); await settle();
    const c = R.readMemory({ maxAgeMs: 0, kick: false });
    check('60 s later: one more shared reading, and the next sample uses it (commit 75%)', runs.length === 2 && c.commitPct === 75, json({ runs, c }));
  } finally {
    SR._internals.setRunner(null); SR._internals.setClock(null); SR._internals.reset();
    NI.reset();
  }
});

await section('8c. while the brake is armed a sample makes no cold call; the commit figure stays null until the shared reading lands', async () => {
  NI.reset(); fakeClock('2026-10-20T02:00:00Z');
  delete process.env.HQ_RESOURCES_FAKE; NI.setReader(null);
  const runs = [];
  let failing = true;
  SR._internals.reset(); SR._internals.setClock(() => NOW);
  SR._internals.setRunner(async () => { runs.push(NOW); return failing ? { error: new Error('stand-in: no reading'), stdout: '' } : shared('1000 400'); });
  try {
    R.startBrake({ jobs: new Map(), loadPart: () => null, everyMs: 3600000 });
    await settle(); await settle();
    check('startBrake asks for the first shared reading; it fails here, so there is none', runs.length === 1 && SR.peek() === null && !SR._internals.stats().inflight, json({ runs, s: SR._internals.stats() }));
    NOW += 60000; failing = false;
    const a = R.readMemory({ maxAgeMs: 0 }), s = SR._internals.stats();
    await settle(); await settle();
    check('the brake armed, no reading, none on its way and the 60 s gap over: no cold call; availGB read now, the commit figure null, a shared reading asked for in the background', a.commitPct === null && a.headroomGB === null && Number.isFinite(a.availGB) && s.inflight && s.spawns === 2 && runs.length === 2, json({ a, s, runs }));
    check('the shared reading lands: the next sample has its commit figure', R.readMemory({ maxAgeMs: 0, kick: false }).commitPct === 60, json(R.readMemory({ maxAgeMs: 0, kick: false })));
  } finally {
    R.stopBrake(); SR._internals.setRunner(null); SR._internals.setClock(null); SR._internals.reset();
    NI.reset();
  }
});
NI.setReader(() => READING);

// ---------- 9. the memory gate behind the slot pool ----------
const memWait = (v) => !!v && v.ok === false && v.slot === null && v.gate === 'memory' && v.reason === R.WAIT_MEMORY && v.untilMs === null && v.until === null;
await section('9a. the memory gate behind the slot pool: every run kind waits at the memory gate with nothing booked; one event and one digest line per episode; thresholds read live', async () => {
  NI.reset(); S._internals.reset(); cfg(null); modes(null); fakeClock('2026-10-22T00:00:00Z');
  S._internals.setClock(() => NOW);
  NI.setDisk(() => 100);
  READING = { availGB: 1.2, commitPct: 50, headroomGB: null };
  const w0 = events('memory-wait').length, g0 = digests('memory-wait').length, ok0 = events('memory-ok').length;
  const asks = ['work', 'short', 'planner', 'critic'].map((kind, i) => S.acquire({ runId: `M${i + 1}`, kind }));
  check('1.2 GB free under the 6 GB floor: a work run waits at the memory gate with exactly "waiting for memory", no slot', memWait(asks[0]), json(asks[0]));
  check('a short run waits for memory too', memWait(asks[1]), json(asks[1]));
  check('a planner (or report) run waits for memory, not started', memWait(asks[2]) && memWait(S.acquire({ runId: 'M5', kind: 'report' })), json(asks[2]));
  check('a critic run waits for memory too', memWait(asks[3]), json(asks[3]));
  check('nothing was booked: no live run, every slot free', S.liveRuns().length === 0 && S.freeCount() === 5, json(S.snapshot()));
  const ev = events('memory-wait').slice(w0);
  check('exactly one memory-wait event (warn) for the episode, naming the reading and the floor', ev.length === 1 && ev[0].level === 'warn' && ev[0].text === 'Memory low: 1.2 GB available (minimum 6 GB). Partwise starts no new run until it recovers; waiting parts show "waiting for memory".', json(ev));
  check('the event has the shared shape {time, type, level, seat, task, part, text}', ev.length === 1 && json(Object.keys(ev[0])) === json(['time', 'type', 'level', 'seat', 'task', 'part', 'text']) && Number.isFinite(Date.parse(ev[0].time)), json(ev[0]));
  const dg = digests('memory-wait');
  check('exactly one digest line for the episode, unread', dg.length === g0 + 1 && dg.at(-1).read === false && dg.at(-1).level === 'warn' && dg.at(-1).text === ev[0].text, json(dg.at(-1)));
  for (let i = 1; i <= 5; i++) { NOW += 10000; S.acquire({ runId: 'M9', kind: 'work' }); S.check({ kind: 'critic' }); }
  check('more asks in the same episode add no event or digest line', events('memory-wait').length === w0 + 1 && digests('memory-wait').length === g0 + 1);
  cfg({ minFreeGB: 1 });
  READING = { availGB: 5, commitPct: 50, headroomGB: null };
  const first = S.acquire({ runId: 'M1', kind: 'work' });
  check('minFreeGB 1 in hq-config, read live, and 5 GB free (over the floor plus 1 GB): the work run gets slot-1 at once (a paced start in the open episode)', first.ok && first.slot === 'slot-1' && !!R.brakeState().episode, json(first));
  const second = S.acquire({ runId: 'M2', kind: 'short' });
  check('a second start inside 60 s waits for memory (paced by the pool\'s own start times)', memWait(second), json(second));
  NOW += 60000;
  const rest = [['M2', 'short'], ['M3', 'planner'], ['M4', 'critic']].map(([runId, kind]) => S.acquire({ runId, kind }));
  check('60 s later with memory held: the short, planner and critic runs all get slots (slot-2 to slot-4)', rest.every((v) => v.ok) && json(rest.map((v) => v.slot)) === json(['slot-2', 'slot-3', 'slot-4']), json(rest));
  const ok = events('memory-ok').slice(ok0);
  check('one memory-ok event (info) when the episode ended', ok.length === 1 && ok[0].level === 'info' && !R.brakeState().episode, json(ok));
  for (const id of ['M1', 'M2', 'M3', 'M4']) S.release(id);
  cfg(null);
});

await section('9b. the commit figure behind the slot pool, then 8 work runs on K 5', async () => {
  NI.reset(); S._internals.reset(); fakeClock('2026-10-22T01:00:00Z'); cfg({ maxCommitPct: 70 });
  S._internals.setClock(() => NOW);
  NI.setDisk(() => 100);
  READING = { availGB: 20, commitPct: 75, headroomGB: null };
  const w1 = events('memory-wait').length, g1 = digests('memory-wait').length, ok1 = events('memory-ok').length;
  const c1 = S.acquire({ runId: 'C1', kind: 'work' });
  check('commit 75% over maxCommitPct 70 (read live): the work run waits at the memory gate, no slot, nothing booked', memWait(c1) && S.liveRuns().length === 0, json(c1));
  check('one new memory-wait event naming the commit figure and the line', events('memory-wait').length === w1 + 1 && /commit 75\.0% \(maximum 70%\)/.test(events('memory-wait').at(-1).text), json(events('memory-wait').at(-1)));
  check('one new digest line', digests('memory-wait').length === g1 + 1);
  READING = { availGB: 20, commitPct: 60, headroomGB: null };
  const c2 = S.acquire({ runId: 'C1', kind: 'work' });
  check('commit back under the line: the run gets a slot (a paced start)', c2.ok && c2.slot === 'slot-1', json(c2));
  NOW += 60000;
  const c3 = S.acquire({ runId: 'C2', kind: 'work' });
  check('60 s later with commit held under the line: the next run gets a slot and the episode ends with one more memory-ok', c3.ok && c3.slot === 'slot-2' && events('memory-ok').length === ok1 + 1 && !R.brakeState().episode, json(c3));
  NI.reset(); S._internals.reset(); cfg(null); fakeClock('2026-10-22T02:00:00Z');
  READING = { availGB: 20, commitPct: 50, headroomGB: null };
  const eight = Array.from({ length: 8 }, (_, i) => S.acquire({ runId: `P${i + 1}`, kind: 'work' }));
  check('8 ready work runs on K 5: exactly 5 get slots (slot-1 to slot-5) and 3 wait for a free run slot', json(eight.filter((v) => v.ok).map((v) => v.slot)) === json(['slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5']) && eight.slice(5).every((v) => v.ok === false && v.gate === 'slot' && v.reason === 'waiting for a free run slot (5 of 5 in use)'), json(eight.slice(4)));
  S._internals.reset(); S._internals.setClock(null); NI.setDisk(null);
});

// ---------- 10. the brake decision by decision, then the digest ----------
await section('10. the brake decision by decision: newest first, the steward merge run only when nothing else can stop, one stop per window, a high event and a digest line each', async () => {
  NI.reset(); cfg(null); modes(null); fakeClock('2026-10-23T00:00:00Z');
  const f = fakeFleet(), t0 = NOW;
  f.start('C', t0 - 300000, 'slot-1'); f.start('D', t0 - 200000, 'slot-2'); f.start('E', t0 - 100000, 'slot-3', 'Steward merge of the night branch');
  R.startBrake({ jobs: f.jobs, loadPart: f.loadPart });
  const armed = R.brakeState();
  check('startBrake arms the brake: an unref timer every 10 s with the 60 s sustain', armed.armed === true && armed.everyMs === 10000 && armed.sustainMs === 60000, json(armed));
  R.stopBrake();
  check('the brake timer can be stopped for decision-by-decision checks', !R.brakeState().armed && R.brakeState().sustainMs === 60000, json(R.brakeState()));
  await R.refreshMemory();
  check('setup check (the fake fleet, no code under test): runs in start order, C, D, then the steward merge E', [...f.jobs.values()].map((j) => j.id).join() === 'C,D,E');
  const k0 = events('memory-brake').length, g0 = digests('memory-brake').length;
  // the brake's commit rule with the headroom unknown: commit at 90% is no pressure, over 90% is; 20 GB stays available
  READING = { availGB: 20, commitPct: 90, headroomGB: null };
  check('commit 90.0% with 20 GB available and no headroom figure: no pressure, the window stays shut', tickAt(t0 - 10000) === null && R.brakeState().pressureSince === null, json(R.brakeState()));
  READING = { availGB: 20, commitPct: 93, headroomGB: null };   // commit over 90%
  check('pressure seen (commit 93%, over 90%): the window opens, nothing stops yet', tickAt(t0) === null && R.brakeState().pressureSince === at(t0), json(R.brakeState()));
  check('59 s of pressure: still nothing', [10, 20, 30, 40, 50, 59].every((s) => tickAt(t0 + s * 1000) === null));
  const s1 = tickAt(t0 + 60000);
  check('60 s: the newest run that is not a steward run stops (D, a work run; the steward E is newer)', s1?.id === 'D' && s1.kind === 'work' && s1.why === 'the newest run that is not a steward or merge run' && !!f.job('D').paused && !f.job('E').paused, json(s1));
  check('10 s later: no second stop in the same window', tickAt(t0 + 70000) === null);
  // a stopped run stays listed (paused) as dispatch keeps it until its tree ends: D, C and E stay in the fleet through
  // this section, so each pick below has to skip the runs already stopping (victim() in resources.mjs)
  const s2 = win(t0, 80, 120);
  check('the next full window: the next newest non-steward run stops (C)', s2?.id === 'C' && !f.job('E').paused, json(s2));
  const s3 = win(t0, 130, 180);
  check('only the steward run is left: it stops last', s3?.id === 'E' && s3.why === 'the newest run, only steward or merge runs are left', json(s3));
  const listed = [...f.jobs.values()].map((j) => `${j.id}:${j.paused ? 'paused' : 'live'}`).join();
  const s4 = win(t0, 190, 240);
  check('nothing left to stop: D, C and E are stopped but still listed (paused), and the next full window stops none of them', listed === 'C:paused,D:paused,E:paused' && s4 === null, json({ listed, s4 }));
  const ev = events('memory-brake').slice(k0);
  check('three high memory-brake events, one per stop, in order D, C, E, each naming its slot and the commit pressure', ev.length === 3 && ev.every((e) => e.level === 'high') && ev.map((e) => `${e.task}:${e.slot}`).join() === 'D:slot-2,C:slot-1,E:slot-3' && /commit 93\.0%, over 90%/.test(ev[0].text) && ev.every((e) => /^Memory brake: commit 93\.0%, over 90% for /.test(e.text)), json(ev.map((e) => e.text)));
  const dg = digests('memory-brake').slice(g0);
  check('three digest lines, one per stop, each level high with its event\'s text', dg.length === 3 && dg.every((x, i) => x.level === 'high' && x.text === ev[i]?.text), json(dg.map((x) => ({ level: x.level, text: x.text }))));
  READING = { availGB: 20, commitPct: 50, headroomGB: null };   // commit back under
  tickAt(t0 + 250000); tickAt(t0 + 270000);
  check('pressure gone (commit back to 50%): the window closes', R.brakeState().pressureSince === null && tickAt(t0 + 280000) === null, json(R.brakeState()));
  f.end('D'); f.end('C'); f.end('E');   // the stopped runs' trees end only now, after every check of this section
});

const times = digests().map((x) => Date.parse(x.time));
check('main-digest.jsonl times strictly increase', times.length > 0 && times.every((t, i) => i === 0 || t > times[i - 1]), json(digests().map((x) => x.time)));
check('every digest line has {time, type, level, text, read: false}', digests().length > 0 && digests().every((x) => x.time && x.type && x.level && x.text && x.read === false));

// ---------- done ----------
R.stopBrake();
NI.reset(); NI.setClock(null); NI.setReader(null); NI.setDisk(null); NI.setConfig(null); NI.setFreeMem(null);
S._internals.reset(); S._internals.setClock(null);
console.log(`\nresources: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
