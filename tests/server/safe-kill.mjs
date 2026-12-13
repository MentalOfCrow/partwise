#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/server/safe-kill.mjs: tools/lib/safe-kill.mjs, the
// one stop by pid that ends only the process that was started. Node 24, no packages, nothing paid. It binds no port and
// never touches a process it did not start: every stranger is a row in a fake process table (opts.table) with a fake
// kill (opts.kill); the real checks spawn their own node children (each ends by itself after 60 s) and stop only those.
//   1. reused     a record whose pid now shows another creation time, or another image, in a fake table: nothing
//                 killed, one "pid reused, not killed" line naming the pid (stop and stopSync); treeOf gives []
//   2. matching   a matching record is killed (fake kill), alone or with its tree, leaves first, against one reading;
//                 a pid not in the table is gone; never pid 0, 4 or this process; a failed read kills nothing
//   3. tree       the walk takes children by parent pid and creation time: a stranger whose parent pid is a member's
//                 but who is older than that member (its parent was an earlier process with that pid) is skipped, and so
//                 is everything below it
//   4. batched    stopSync of several records makes one read (a counting table, then real children: one powershell
//                 spawnSync for three records, no other spawn); record() calls of one tick share one read of the shared
//                 reader (a counting stand-in reader)
//   5. windows    a spawn record matches a creation time inside its spawn window and refuses one outside; a held live
//                 ChildProcess vouches for its own pid; a bare pid with no record is never killed (stopPid), adopt is
//   5b. hook      the before-kill hook (proctree.mjs lists a tree with its root for the scratch guard): one call per
//                 stop, before the kills, with each matched record and its tree; onBeforeKill sets and clears the default
//   6. real       (Windows) a child of this suite and its grandchild: recorded through the shared reader inside the spawn
//                 window, a record one ms off is refused with the child left running, then stop (async) and stopSync
//                 (sync) end the whole tree and the pids are gone
// Each check prints "PASS  <name>" or "FAIL  <name>  (<detail>)"; the last line is "safe-kill: N passed, M failed".
// Exit code 1 on any FAIL.
//
//   node tests/server/safe-kill.mjs
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import * as SK from '../../tools/lib/safe-kill.mjs';
import * as PR from '../../tools/lib/ps-reader.mjs';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (v) => JSON.stringify(v);
let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(fn, ms = 10000) { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) if (await fn()) return true; return false; }
// a fake kill and log that record what they were asked
const seam = () => { const s = { kills: [], logs: [] }; s.kill = (pid) => { s.kills.push(pid); }; s.log = (l) => { s.logs.push(l); }; return s; };

// fake processes (odd pids: never a real Windows pid, whose pids are multiples of 4)
const ROOT = { pid: 1001, ppid: 7, startedAt: 1000, image: 'node.exe' };
const KID = { pid: 1003, ppid: 1001, startedAt: 1100, image: 'node.exe' };
const GRAND = { pid: 1005, ppid: 1003, startedAt: 1200, image: 'conhost.exe' };
const STRANGER = { pid: 1007, ppid: 1001, startedAt: 900, image: 'node.exe' };       // its parent was an earlier 1001
const STRANGER_KID = { pid: 1009, ppid: 1007, startedAt: 950, image: 'chrome.exe' };
const OTHER = { pid: 1011, ppid: 7, startedAt: 1050, image: 'node.exe' };
const TABLE = [ROOT, KID, GRAND, STRANGER, STRANGER_KID, OTHER];
const rec = (r) => ({ pid: r.pid, startedAt: r.startedAt, image: r.image });

// ---------------------------------------------------------------------
await section('1. a reused pid is not killed', async () => {
  check('REUSED is the contract line', SK.REUSED === 'pid reused, not killed');
  const s = seam();
  const later = TABLE.map((r) => (r.pid === ROOT.pid ? { ...r, startedAt: 5000 } : r));   // 1001 now a newer process
  const r = await SK.stop(rec(ROOT), { table: later, kill: s.kill, log: s.log });
  check('stop: another creation time on the pid: nothing killed, the pid skipped', !s.kills.length && !r.killed.length && json(r.skipped) === '[1001]', json(r));
  check('...one line: "pid reused, not killed: pid 1001, created ..., recorded ..."', s.logs.length === 1 && s.logs[0].startsWith(`${SK.REUSED}: pid 1001, created `) && /recorded 1970-01-01T00:00:01\.000Z/.test(s.logs[0]), json(s.logs));
  const s2 = seam();
  const r2 = await SK.stop(rec(ROOT), { table: later, tree: true, kill: s2.kill, log: s2.log });
  check('stop with tree: the reused root brings in nobody (its children by parent pid are not walked)', !s2.kills.length && json(r2.skipped) === '[1001]' && s2.logs.length === 1, json({ r2, kills: s2.kills }));
  check('treeOf: [] when the table\'s row for the pid is another process', SK.treeOf(later, rec(ROOT)).length === 0);
  const s3 = seam();
  const img = TABLE.map((r) => (r.pid === ROOT.pid ? { ...r, image: 'msedge.exe' } : r));
  const r3 = SK.stopSync([rec(ROOT)], { table: img, tree: true, kill: s3.kill, log: s3.log });
  check('stopSync: the same creation time but another image: nothing killed, one REUSED line naming both images', !s3.kills.length && json(r3.skipped) === '[1001]' && s3.logs.length === 1 && /pid 1001, it is msedge\.exe now, recorded node\.exe/.test(s3.logs[0]), json({ r3, logs: s3.logs }));
  const s4 = seam();
  const r4 = await SK.stop({ pid: ROOT.pid, image: 'node.exe' }, { table: TABLE, kill: s4.kill, log: s4.log });
  check('a record with no creation time (and no spawn window) kills nothing and says so', !s4.kills.length && json(r4.skipped) === '[1001]' && /no creation time was recorded/.test(s4.logs[0] || ''), json({ r4, logs: s4.logs }));
});

await section('2. a matching record is killed', async () => {
  const s = seam();
  const r = await SK.stop(rec(OTHER), { table: TABLE, kill: s.kill, log: s.log });
  check('stop: the pid with the recorded creation time and image is killed, nothing else, no line', json(s.kills) === '[1011]' && json(r.killed) === '[1011]' && !r.skipped.length && !s.logs.length, json({ r, s }));
  const s2 = seam();
  const r2 = await SK.stop(rec(ROOT), { table: TABLE, tree: true, kill: s2.kill, log: s2.log });
  check('stop with tree: the root and what runs below it, leaves first (newest first)', json(s2.kills) === json([GRAND.pid, KID.pid, ROOT.pid]) && json(r2.killed) === json(s2.kills), json(s2.kills));
  const s3 = seam();
  const r3 = SK.stopSync([rec(ROOT), rec(KID)], { table: TABLE, tree: true, kill: s3.kill, log: s3.log });
  check('stopSync: two records whose trees overlap: each pid killed once', json(s3.kills) === json([GRAND.pid, KID.pid, ROOT.pid]) && !r3.skipped.length, json(s3.kills));
  const s4 = seam();
  const r4 = SK.stopSync([{ pid: 1013, startedAt: 1, image: 'node.exe' }], { table: TABLE, kill: s4.kill, log: s4.log });
  check('a pid not in the table is gone: not killed, not skipped, no line', !s4.kills.length && json(r4.gone) === '[1013]' && !r4.skipped.length && !s4.logs.length, json(r4));
  const s5 = seam();
  const self = { pid: process.pid, ppid: 1, startedAt: 10, image: 'node.exe' };
  const r5 = SK.stopSync([rec(self), { pid: 4, startedAt: 1, image: 'system' }, { pid: 0, startedAt: 1, image: 'idle' }], { table: [self, { pid: 4, ppid: 0, startedAt: 1, image: 'system' }], kill: s5.kill, log: s5.log });
  check('never this process, pid 4 or pid 0, even with a matching record', !s5.kills.length && !r5.killed.length, json({ r5, kills: s5.kills }));
  const s6 = seam();
  const r6 = await SK.stop(rec(ROOT), { table: () => { throw new Error('CIM is broken'); }, kill: s6.kill, log: s6.log });
  check('a reading that fails: nothing killed, every pid skipped, the error and one line', !s6.kills.length && json(r6.skipped) === '[1001]' && /CIM is broken/.test(r6.error || '') && s6.logs.length === 1 && /could not be read/.test(s6.logs[0]), json({ r6, logs: s6.logs }));
  const s7 = seam();
  const r7 = SK.stopSync([rec(OTHER)], { table: TABLE, kill: (pid) => { s7.kills.push(pid); throw Object.assign(new Error('gone'), { code: 'ESRCH' }); }, log: s7.log });
  check('a pid that ends between the reading and its kill (ESRCH) counts as gone, not killed', json(r7.gone) === '[1011]' && !r7.killed.length && !s7.logs.length, json(r7));
  const s8 = seam();
  const r8 = SK.stopSync([rec(OTHER)], { table: TABLE, kill: (pid) => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); }, log: s8.log });
  check('a kill the OS refuses (EPERM): failed, one line', json(r8.failed) === '[1011]' && s8.logs.length === 1 && /pid 1011 not killed \(EPERM\)/.test(s8.logs[0]), json({ r8, logs: s8.logs }));
});

await section('3. the tree walk skips a stranger\'s older child', async () => {
  const t = SK.treeOf(TABLE, rec(ROOT)).map((r) => r.pid);
  check('treeOf: the root, its child and grandchild', json(t) === json([ROOT.pid, KID.pid, GRAND.pid]), json(t));
  check('...not the stranger whose parent pid is the root\'s but who is older than the root, nor its child', !t.includes(STRANGER.pid) && !t.includes(STRANGER_KID.pid), json(t));
  check('...nor an unrelated process', !t.includes(OTHER.pid));
  const s = seam();
  await SK.stop(rec(ROOT), { table: TABLE, tree: true, kill: s.kill, log: s.log });
  check('stop with tree never kills the stranger or its child', !s.kills.includes(STRANGER.pid) && !s.kills.includes(STRANGER_KID.pid), json(s.kills));
  const same = [ROOT, { ...KID, startedAt: ROOT.startedAt }];
  check('a child created in the same ms as its parent joins (at or after)', json(SK.treeOf(same, rec(ROOT)).map((r) => r.pid)) === json([ROOT.pid, KID.pid]));
  const noTime = [ROOT, { ...KID, startedAt: null }];
  check('a child with no creation time never joins', json(SK.treeOf(noTime, rec(ROOT)).map((r) => r.pid)) === json([ROOT.pid]));
  // a member's pid reused below the tree: the newer process under that pid is not the member's child unless created after it
  const deep = [ROOT, KID, { pid: 1015, ppid: KID.pid, startedAt: 1050, image: 'node.exe' }];
  check('a process whose parent pid is a member\'s but which is older than that member is skipped at any depth', json(SK.treeOf(deep, rec(ROOT)).map((r) => r.pid)) === json([ROOT.pid, KID.pid]));
});

await section('4. one batched read', async () => {
  let reads = 0;
  const table = () => { reads++; return TABLE; };
  const s = seam();
  const r = SK.stopSync([rec(ROOT), rec(OTHER), rec(KID)], { table, tree: true, kill: s.kill, log: s.log });
  check('stopSync of three records: one read, then the kills', reads === 1 && json(r.killed.sort()) === json([ROOT.pid, KID.pid, GRAND.pid, OTHER.pid].sort()), json({ reads, r }));
  reads = 0;
  await SK.stop([rec(ROOT), rec(OTHER)], { table, kill: s.kill, log: s.log });
  check('stop of two records: one read', reads === 1, String(reads));
  // record(): the calls of one tick share one read of the shared reader (a counting stand-in)
  const runs = [];
  const fake = { run: async (script) => { runs.push(script); return { error: null, stdout: '2001 7 4000 node.exe\n2003 7 4100 node.exe\n2005 7 -1 system idle\n' }; }, close() {}, stats: () => ({}) };
  PR._internals.setShared(fake);
  try {
    const [a, b, c, d] = await Promise.all([SK.record(2001), SK.record(2003), SK.record(2005), SK.record(2007)]);
    check('four record() calls in one tick: one read through the shared reader, filtered by their pids', runs.length === 1 && /ProcessId=2001 OR ProcessId=2003 OR ProcessId=2005 OR ProcessId=2007/.test(runs[0]), json(runs));
    check('...each its own row: { pid, startedAt, image }; no creation time or no row: null', json(a) === json({ pid: 2001, startedAt: 4000, image: 'node.exe' }) && b?.startedAt === 4100 && c === null && d === null, json([a, b, c, d]));
    check('...and remembered for a caller that holds only the pid (recordOf)', SK.recordOf(2001)?.startedAt === 4000);
    const all = await SK.recordAll([2001, 2003]);
    check('recordAll: one more read for both', runs.length === 2 && all.every(Boolean), json(runs.length));
  } finally { PR._internals.setShared(null); SK._internals.forget(); }
  check('tableScript: a filter for a few pids, the whole table for a tree or many pids', /-Filter 'ProcessId=5 OR ProcessId=9'/.test(SK.tableScript([5, 9])) && !/-Filter/.test(SK.tableScript(null)) && !/-Filter/.test(SK.tableScript(Array.from({ length: SK.FILTER_MAX + 1 }, (_, i) => i + 10))));
  check('parseTable: pid, ppid, creation ms (-1: none), the name in lower case with its spaces', json(SK.parseTable('12 4 1792629009084 Node.EXE\r\n16 12 -1 Some App.exe\nnoise\n')) === json([{ pid: 12, ppid: 4, startedAt: 1792629009084, image: 'node.exe' }, { pid: 16, ppid: 12, startedAt: null, image: 'some app.exe' }]));
});

await section('5. spawn windows, held children, bare pids', async () => {
  const win = { pid: 1011, startedAt: null, image: 'node.exe', window: [1000, 1100] };
  const s = seam();
  SK.stopSync([win], { table: TABLE, kill: s.kill, log: s.log });
  check('a spawn record matches a creation time inside its window (1050 in 1000 to 1100)', json(s.kills) === '[1011]', json(s));
  const s2 = seam();
  const r2 = SK.stopSync([{ ...win, window: [1060, 1100] }], { table: TABLE, kill: s2.kill, log: s2.log });
  check('...and refuses one outside it: REUSED, nothing killed', !s2.kills.length && json(r2.skipped) === '[1011]' && /outside its spawn window/.test(s2.logs[0] || ''), json(s2.logs));
  const fakeChild = { pid: 1011, exitCode: null, signalCode: null, spawnfile: 'C:\\Program Files\\nodejs\\node.exe', kill() {} };
  const held = SK.childRecord(fakeChild);
  const s3 = seam();
  SK.stopSync([held], { table: TABLE, kill: s3.kill, log: s3.log });
  check('a live held ChildProcess without a spawn record vouches for its pid (image still checked)', json(s3.kills) === '[1011]' && held.image === 'node.exe' && !Object.keys(held).includes('child'), json({ held, kills: s3.kills }));
  const s4 = seam();
  SK.stopSync([held], { table: TABLE.map((r) => (r.pid === 1011 ? { ...r, image: 'chrome.exe' } : r)), kill: s4.kill, log: s4.log });
  check('...but not under another image', !s4.kills.length && s4.logs.length === 1);
  const ended = SK.childRecord({ ...fakeChild, exitCode: 0 });
  const s5 = seam();
  SK.stopSync([ended], { table: TABLE, kill: s5.kill, log: s5.log });
  check('a held child that has exited vouches for nothing: no kill', !s5.kills.length, json(s5));
  check('imageOf: node.exe, git.exe for "git", cmd.exe for ComSpec, null for a .cmd', SK.imageOf(process.execPath) === 'node.exe' && SK.imageOf('git') === 'git.exe' && SK.imageOf('C:\\WINDOWS\\system32\\cmd.exe') === 'cmd.exe' && SK.imageOf('npm.cmd') === null);
  const s6 = seam();
  const r6 = SK.stopPid(1011, { table: TABLE, kill: s6.kill, log: s6.log });
  check('stopPid: a bare pid with no record in this process is never killed (one line)', !s6.kills.length && json(r6.skipped) === '[1011]' && /no record of its start/.test(s6.logs[0] || ''), json({ r6, logs: s6.logs }));
  SK.remember(rec(OTHER));
  const s7 = seam();
  SK.stopPid(1011, { table: TABLE, kill: s7.kill, log: s7.log });
  check('...with a remembered record it is stopped by that record', json(s7.kills) === '[1011]');
  SK.remember({ ...rec(OTHER), startedAt: 1 });
  const s8 = seam();
  SK.stopPid(1011, { table: TABLE, kill: s8.kill, log: s8.log });
  check('...and a remembered record the pid no longer matches stops nothing (REUSED)', !s8.kills.length && s8.logs[0]?.startsWith(SK.REUSED));
  SK._internals.forget();
  const s9 = seam();
  SK.stopPid(ROOT.pid, { adopt: true, tree: true, table: TABLE, kill: s9.kill, log: s9.log });
  check('stopPid adopt (proctree.mjs killTree for its outside callers): the pid as the reading shows it, its tree by creation time, never the stranger', json(s9.kills) === json([GRAND.pid, KID.pid, ROOT.pid]), json(s9.kills));
});

await section('5b. the before-kill hook (the scratch guard lists a tree with its root)', async () => {
  const calls = [], order = [];
  const s = seam();
  const kill = (pid) => { order.push(`kill ${pid}`); s.kill(pid); };
  const later = TABLE.map((r) => (r.pid === OTHER.pid ? { ...r, startedAt: 9999 } : r));   // OTHER's pid reused
  SK.stopSync([rec(ROOT), rec(OTHER)], { table: later, tree: true, kill, log: s.log, beforeKill: (g) => { calls.push(g); order.push('hook'); } });
  check('one call per stop, before any kill, with each matched record\'s pid and its tree\'s pids (the reused one left out)', calls.length === 1 && order[0] === 'hook' && json(calls[0]) === json([{ pid: ROOT.pid, pids: [ROOT.pid, KID.pid, GRAND.pid] }]), json({ calls, order }));
  const seen = [];
  SK.onBeforeKill((g) => seen.push(g));
  try {
    SK.stopSync([rec(OTHER)], { table: TABLE, kill: s.kill, log: s.log });
    SK.stopSync([{ ...rec(OTHER), startedAt: 1 }], { table: TABLE, kill: s.kill, log: s.log });
    SK.stopSync([rec(OTHER)], { table: TABLE, kill: s.kill, log: s.log, beforeKill: null });
  } finally { SK.onBeforeKill(null); }
  check('onBeforeKill sets the default: called for a stop that kills, not for one that matched nothing, not when opts.beforeKill is null', seen.length === 1 && json(seen[0]) === json([{ pid: OTHER.pid, pids: [OTHER.pid] }]), json(seen));
  check('...and onBeforeKill(null) clears it', SK._internals.beforeKill() === null);
  const s2 = seam();
  SK.stopSync([rec(OTHER)], { table: TABLE, kill: s2.kill, log: s2.log, beforeKill: () => { throw new Error('hook broke'); } });
  check('a hook that throws does not stop the kills', json(s2.kills) === '[1011]', json(s2.kills));
});

await section('6. real: a child of this suite, recorded, refused when off by 1 ms, then stopped (Windows)', async () => {
  if (!WIN) return check('skipped: Windows only (the reader is PowerShell CIM)', true);
  // a node child holding a node grandchild; both end by themselves after 60 s
  const CODE = "const g=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore',windowsHide:true});console.log(g.pid);setTimeout(()=>{},60000)";
  const start = async () => {
    const t0 = Date.now();
    const c = cp.spawn(process.execPath, ['-e', CODE], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const sr = SK.spawned(c, { before: t0 });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    await until(() => /\d+/.test(out), 15000);
    return { c, sr, g: Number(out.trim()), t0 };
  };
  const A = await start();
  try {
    const r = await SK.record(A.c);
    check('record(child) through the shared reader: node.exe, a creation time inside the spawn window', r?.pid === A.c.pid && r.image === 'node.exe' && r.startedAt >= A.sr.window[0] && r.startedAt <= A.sr.window[1], json({ r, window: A.sr.window }));
    await until(() => Number.isFinite(A.sr.startedAt), 5000);
    check('spawned(): the spawn record got the same exact creation time in the background', A.sr.startedAt === r?.startedAt, json(A.sr));
    const g = await SK.record(A.g);
    check('the grandchild reads as node.exe, created after the child', g?.image === 'node.exe' && g.startedAt >= r.startedAt, json(g));
    const lines = [];
    const off = await SK.stop({ ...r, startedAt: r.startedAt - 1 }, { tree: true, log: (l) => lines.push(l) });
    check('a record 1 ms off (the real reading): nothing killed, one REUSED line, the child and grandchild still run', !off.killed.length && json(off.skipped) === json([A.c.pid]) && lines.length === 1 && lines[0].startsWith(`${SK.REUSED}: pid ${A.c.pid}`) && alive(A.c.pid) && alive(A.g) && A.c.exitCode === null, json({ off, lines }));
    const st = await SK.stop(r, { tree: true });
    check('stop (async, tree): the child and its grandchild killed, leaves first', st.killed.includes(A.c.pid) && st.killed.includes(A.g) && st.killed.indexOf(A.g) < st.killed.indexOf(A.c.pid), json(st));
    check('...both gone', await until(() => !alive(A.g) && A.c.exitCode !== null, 10000), `child ${A.c.exitCode}, grandchild alive ${alive(A.g)}`);
  } finally { if (A.c.exitCode === null) A.c.kill(); }
  // three children, one stopSync: one powershell read (spawnSync), no other spawn
  const kids = [await start(), await start(), await start()];
  const seen = [];
  const orig = cp.spawnSync, origSpawn = cp.spawn, origExecFile = cp.execFile;
  cp.spawnSync = function (...a) { seen.push(`spawnSync ${a[0]}`); return orig.apply(this, a); };
  cp.spawn = function (...a) { seen.push(`spawn ${a[0]}`); return origSpawn.apply(this, a); };
  cp.execFile = function (...a) { seen.push(`execFile ${a[0]}`); return origExecFile.apply(this, a); };
  syncBuiltinESMExports();
  let res;
  try { res = SK.stopSync(kids.map((k) => SK.childRecord(k.c)), { tree: true }); }
  finally { cp.spawnSync = orig; cp.spawn = origSpawn; cp.execFile = origExecFile; syncBuiltinESMExports(); }
  check('stopSync of three real children: one spawnSync of powershell.exe, no other process started', seen.length === 1 && /^spawnSync .*powershell\.exe$/i.test(seen[0]), json(seen));
  const all = kids.flatMap((k) => [k.c.pid, k.g]);
  check('...all three trees killed (six pids)', all.every((p) => res.killed.includes(p)), json({ res, all }));
  check('...and gone', await until(() => all.every((p) => !alive(p)), 10000), json(all.filter(alive)));
  for (const k of kids) if (k.c.exitCode === null) k.c.kill();
});

console.log(`\nsafe-kill: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
