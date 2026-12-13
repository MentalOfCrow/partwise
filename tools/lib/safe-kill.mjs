// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A stop by pid that ends only the process that was started, never a stranger that took its number:
// Windows soon hands a freed pid to a new process, so a kill by a stale pid number can end another run's
// scratch server, a suite, a run or the live HQ. A process is recorded at its start as { pid, startedAt, image }
// (startedAt: its creation time in ms since the epoch, CIM Win32_Process CreationDate; image: its exe name in lower
// case), and a stop kills it only when one fresh reading of the process table shows that pid with the same creation
// time and image.
//   REUSED                     'pid reused, not killed': the one line logged when a check fails, ': pid <n>, <why>' after it
//   record(pidOrChild, opts)   -> Promise<{ pid, startedAt, image } | null>: the pid (or a ChildProcess's pid) as the
//                              shared long-lived reader (ps-reader.mjs shared) or opts.table shows it now; the calls of
//                              one tick share one read. A ChildProcess with a spawn record (spawned) must show a creation
//                              time inside its spawn window, else its pid is another process's by now: null.
//   recordAll(list, opts)      -> Promise<[record | null]>: record for several, one read
//   spawned(child, { before }) the record of a child just spawned (before: Date.now right before spawn): at once its
//                              spawn window and the image of the file spawned, then its exact creation time through the
//                              shared reader (in the background, batched with the tick's other records); childRecord(child)
//                              gives it back (a held child without one: see the choices below)
//   stop(rec | recs, { tree, table, kill, log, timeoutMs })  -> Promise<{ killed, skipped, gone, failed, error? }>: one
//                              reading (the shared reader, or opts.table), then for each record whose pid shows the same
//                              creation time and image: that pid, with tree also every process treeOf finds below it, each
//                              killed by its own pid (kill, default process.kill: TerminateProcess), leaves first (newest
//                              first), all against that one reading. A pid that shows another creation time or image: not
//                              killed, one REUSED line (skipped). A pid not in the table: gone. A table that cannot be
//                              read: nothing killed (every pid skipped, error set, one line).
//   stopSync(recs, opts)       the same, synchronous, for process.on('exit') handlers: one batched spawnSync read of
//                              powershell.exe for all recs together, then the kills; never one PowerShell per kill
//   treeOf(table, rec)         PURE: rec's process and every process below it in table, a process joining only when its
//                              parent pid is a member's pid and its creation time is at or after that member's, so a reused
//                              pid never brings in a stranger's tree; [] when the table's row for rec.pid is not rec
//   recordOf(pid), remember(rec)  the records this process made (record, spawned, runner.mjs isClaudePid), the newest per
//                              pid; a child's goes when it exits
//   stopPid(pid, opts)         sync, for a caller that holds only a pid: its remembered record, stopped as stopSync does;
//                              none: nothing killed and one line, unless opts.adopt (only proctree.mjs killTree passes it,
//                              for a caller that holds only a pid: item 7 of "Kills that stay")
//   onBeforeKill(fn)           fn([{ pid, pids }]) runs once per stop right before its kills: each matched record's pid and
//                              the pids of what goes with it (its tree), from the stop's one reading (opts.beforeKill wins).
//                              proctree.mjs sets the scratch guard's (config.mjs): a tree goes with a root this HQ
//                              started, as taskkill /T on that root took it, so its pids are listed as this HQ's first
//   tableScript(pids), parseTable(text)  the reading: one line "<pid> <ppid> <creation ms or -1> <name>" per process
// Test seams: opts.table, an array of { pid, ppid, startedAt, image } (or a function returning one, called once per
// read, so its calls count the reads), and opts.kill, (pid) => void: no test ever has to touch a real stranger.
// Choices:
// - Record at start: right after spawn a child gets its spawn window at once and its exact creation time through the
//   shared reader (the records of one tick in one read). A stop before that record is in (or when its read failed)
//   matches the spawn window instead: a creation time from just before spawn to just after it returned, SLACK_MS
//   (50 ms) either side, because the kernel stamps a creation time from its clock tick (up to 15.6 ms behind Date.now).
//   A row outside the window is another process.
// - A child the caller still holds as a live ChildProcess (exitCode and signalCode null) passes the time check by that
//   alone, its image still checked: Windows never gives its pid to another process while Node holds its process
//   handle, which Node does until it has seen the exit. The async stop checks the child again right before the kill.
// - A matched tree is killed pid by pid, never with taskkill /T, which walks by parent pid alone and so takes a
//   stranger's older children along.
// - Never pid 0 or 4 and never this process. Off Windows there is no reader: stop and stopSync kill nothing without
//   opts.table (HQ runs on Windows; the callers keep child.kill on a held ChildProcess there).
//
// Kills that stay: what a grep for taskkill, process.kill( (a signal 0 probe excepted) and Stop-Process in tools\ and
// tests\ finds outside this module, by kind:
// 1. A suite's own child it still holds as a live ChildProcess, `taskkill /PID <c.pid> /T /F` right after a check that
//    c.exitCode is null (Windows keeps that pid while Node holds the handle).
// 2. A held ChildProcess (or a worker its runner holds) killed without that check on the line: a suite's own server or
//    timer, in a finally or an exit handler.
// 3. Bare pids of processes a suite started without holding them (a detached orphan, a fixture's pid file, a worker's
//    pid from its scratch server's status.json): a stale-pid risk until those suites record at start and stop through
//    here.
// 4. Kill attempts a guard must refuse (the check is that they fail).
// 5. Guard data and guard tests, command text the guard classifies and never runs: tools\lib\guard-paths.mjs,
//    tools\lib\config.mjs (its command check) and the tests\guard suites.
// 6. Words only (a comment, a message, a label or a source check; no kill).
// 7. A bare pid handed to a helper (no grep hit of its own): proctree.mjs killTree(pid), stopPid adopt (the root as the
//    caller checked it, its tree by treeOf); from tools\lib\dispatch.mjs recover by the record runner.mjs isClaudePid
//    remembered for the claude.exe it checked. tests\lib\children.mjs killTree({ pid }).
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { shared, PS_EXE } from './ps-reader.mjs';

export const REUSED = 'pid reused, not killed';
export const SLACK_MS = 50;
export const READ_MS = 15 * 1000;
export const FILTER_MAX = 40;   // up to this many pids read by a -Filter; more, or a tree: the whole table
export const KNOWN_MAX = 4096;
const WIN = process.platform === 'win32';
const NEVER = new Set([0, 4]);
const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : 'unknown');
const okPid = (n) => Number.isInteger(n) && n > 0 && !NEVER.has(n);
const defaultLog = (line) => { try { console.error(line); } catch {} };
const defaultKill = (pid) => process.kill(pid);
const empty = () => ({ killed: [], skipped: [], gone: [], failed: [] });
const live = (c) => !!c && c.exitCode === null && c.signalCode === null;

// ---------- the reading ----------
export function tableScript(pids = null) {
  const ids = [...new Set([].concat(pids || []).map(Number).filter(okPid))];
  const filter = pids && ids.length && ids.length <= FILTER_MAX ? ` -Filter '${ids.map((n) => `ProcessId=${n}`).join(' OR ')}'` : '';
  return "$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'; "
    + `Get-CimInstance Win32_Process${filter} -Property ProcessId,ParentProcessId,Name,CreationDate | ForEach-Object { `
    + "$c = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { -1 }; "
    + "'{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $c, $_.Name }";
}
export function parseTable(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+) (\d+) (-?\d+) (.+)$/);
    if (!m) continue;
    const t = Number(m[3]);
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), startedAt: t >= 0 ? t : null, image: m[4].trim().toLowerCase() });
  }
  return rows;
}
const toMs = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : null) : v ? (Number.isFinite(Date.parse(v)) ? Date.parse(v) : null) : null);
const asRow = (r) => (r && Number.isInteger(Number(r.pid)) ? { pid: Number(r.pid), ppid: Number(r.ppid) || 0, startedAt: toMs(r.startedAt ?? r.created), image: String(r.image ?? r.name ?? '').toLowerCase() } : null);
const rowsOf = (t) => (Array.isArray(t) ? { rows: t.map(asRow).filter(Boolean) } : { error: 'the injected table is not an array' });
async function readRows(pids, { tree = false, table = null, reader = null, timeoutMs = READ_MS } = {}) {
  if (table) return rowsOf(typeof table === 'function' ? await table({ pids, tree }) : table);
  if (!WIN) return { error: 'no process table off Windows' };
  const r = await (reader || shared()).run(tableScript(tree ? null : pids), { timeoutMs });
  return r.error ? { error: r.error } : { rows: parseTable(r.stdout) };
}
function readRowsSync(pids, { tree = false, table = null, timeoutMs = READ_MS } = {}) {
  if (table) {
    const t = typeof table === 'function' ? table({ pids, tree }) : table;
    return t && typeof t.then === 'function' ? { error: 'stopSync needs a table, not a Promise' } : rowsOf(t);
  }
  if (!WIN) return { error: 'no process table off Windows' };
  const enc = Buffer.from(tableScript(tree ? null : pids), 'utf16le').toString('base64');
  const r = spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 64 << 20 });
  if (r.error) return { error: r.error.code === 'ETIMEDOUT' ? `the process table read timed out after ${timeoutMs} ms` : r.error.message };
  if (r.status !== 0) return { error: `powershell exited ${r.status}` };
  return { rows: parseTable(r.stdout) };
}
// the record calls of one tick: one read through the shared reader
let pending = null;
function batchRead(pids) {
  if (!pending) {
    const b = { pids: new Set() };
    b.done = new Promise((resolve) => setImmediate(() => {
      if (pending === b) pending = null;
      readRows([...b.pids]).then(resolve, (e) => resolve({ error: e?.message || String(e) }));
    }));
    pending = b;
  }
  for (const p of pids) pending.pids.add(p);
  return pending.done;
}

// ---------- records ----------
const KNOWN = new Map();          // pid -> the newest record this process made for it
const CHILDREN = new WeakMap();   // ChildProcess -> its spawn record
export function remember(rec) {
  if (!rec || !okPid(rec.pid)) return rec;
  KNOWN.delete(rec.pid);
  KNOWN.set(rec.pid, rec);
  if (KNOWN.size > KNOWN_MAX) KNOWN.delete(KNOWN.keys().next().value);
  return rec;
}
export const recordOf = (pid) => KNOWN.get(Number(pid)) || null;
const forget = (rec) => { if (rec && KNOWN.get(rec.pid) === rec) KNOWN.delete(rec.pid); };
// a spawned file's image: node.exe for process.execPath, git.exe for 'git', cmd.exe for shell: true (its spawnfile is
// ComSpec); null when unknown (a .cmd or .bat runs inside cmd.exe)
export function imageOf(file) {
  const b = path.basename(String(file || '')).toLowerCase();
  if (!b) return null;
  const ext = path.extname(b);
  return !ext ? `${b}.exe` : ext === '.exe' ? b : null;
}
// rows for these items from one read: Map pid -> row, or { error }
async function rowsFor(items, opts) {
  const pids = [...new Set(items.map((i) => i.pid).filter(okPid))];
  if (!pids.length) return { rows: [] };
  return opts.table ? readRows(pids, opts) : batchRead(pids);
}
const inWindow = (t, w) => Array.isArray(w) && Number.isFinite(t) && t >= w[0] && t <= w[1];
export async function recordAll(list, opts = {}) {
  const items = [].concat(list ?? []).map((x) => { const child = x && typeof x === 'object' ? x : null; return { child, pid: Number(child ? child.pid : x) }; });
  const got = await rowsFor(items, opts);
  if (!got.rows) return items.map(() => null);
  const byPid = new Map(got.rows.map((r) => [r.pid, r]));
  return items.map(({ child, pid }) => {
    const row = okPid(pid) ? byPid.get(pid) : null;
    if (!row || !Number.isFinite(row.startedAt)) return null;
    const w = (child && CHILDREN.get(child)?.window) || opts.window || null;
    if (w && !inWindow(row.startedAt, w)) return null;   // the pid is another process's by now
    return remember({ pid, startedAt: row.startedAt, image: row.image });
  });
}
export async function record(pidOrChild, opts = {}) { return (await recordAll([pidOrChild], opts))[0]; }
export function spawned(child, { before = null, image = null, read = true } = {}) {
  if (!child || !okPid(child.pid)) return null;
  const after = Date.now(), t0 = Number.isFinite(before) ? before : after;
  const rec = { pid: child.pid, startedAt: null, image: image || imageOf(child.spawnfile), window: [t0 - SLACK_MS, after + SLACK_MS] };
  Object.defineProperty(rec, 'child', { value: child, enumerable: false });
  CHILDREN.set(child, rec);
  remember(rec);
  try { child.once?.('exit', () => forget(rec)); } catch {}
  if (read && WIN) {
    rowsFor([{ pid: rec.pid }], {}).then((got) => {
      const row = got.rows?.find((r) => r.pid === rec.pid);
      if (row && inWindow(row.startedAt, rec.window) && (!rec.image || row.image === rec.image)) { rec.startedAt = row.startedAt; rec.image = row.image; }
    }, () => {});
  }
  return rec;
}
export function childRecord(child) {
  if (!child || !okPid(child.pid)) return null;
  const rec = CHILDREN.get(child);
  if (rec) return rec;
  const held = { pid: child.pid, startedAt: null, image: imageOf(child.spawnfile), window: null };
  Object.defineProperty(held, 'child', { value: child, enumerable: false });
  return held;
}

// ---------- the check and the tree ----------
// '' when row is the process rec recorded; held: true when only the live ChildProcess vouches for the time
function check(row, rec) {
  const img = rec.image ? String(rec.image).toLowerCase() : '';
  if (img && row.image !== img) return { why: `it is ${row.image || 'a process with no name'} now, recorded ${img}` };
  if (Number.isFinite(rec.startedAt)) return row.startedAt === rec.startedAt ? { why: '' } : { why: `created ${iso(row.startedAt)}, recorded ${iso(rec.startedAt)}` };
  if (inWindow(row.startedAt, rec.window)) return { why: '' };
  if (live(rec.child)) return { why: '', held: true };
  if (Array.isArray(rec.window)) return { why: `created ${iso(row.startedAt)}, outside its spawn window ${iso(rec.window[0])} to ${iso(rec.window[1])}` };
  return { why: 'no creation time was recorded for it' };
}
export function treeOf(table, rec) {
  const rows = (Array.isArray(table) ? table : []).map(asRow).filter(Boolean);
  const root = rec ? rows.find((r) => r.pid === Number(rec.pid)) : null;
  if (!root || check(root, rec).why || !Number.isFinite(root.startedAt)) return [];
  const out = [root], seen = new Set([root.pid]);
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    for (const q of rows) {
      if (seen.has(q.pid) || q.ppid !== m.pid || !Number.isFinite(q.startedAt) || q.startedAt < m.startedAt) continue;
      seen.add(q.pid);
      out.push(q);
    }
  }
  return out;
}

// ---------- the stop ----------
let BEFORE = null;
export const onBeforeKill = (fn) => { BEFORE = typeof fn === 'function' ? fn : null; };
function apply(list, got, { tree = false, kill = defaultKill, log = defaultLog, beforeKill } = {}) {
  const out = empty();
  if (!got.rows) {
    out.skipped = list.map((r) => r.pid);
    out.error = got.error || 'no reading';
    log(`safe-kill: the process table could not be read (${out.error}); nothing killed (pid ${out.skipped.join(', ')})`);
    return out;
  }
  const byPid = new Map(got.rows.map((r) => [r.pid, r]));
  const doomed = new Map();   // pid -> { row, child }: child when only that live ChildProcess vouched for it
  const groups = [];          // the before-kill hook's: each matched record's pid and the pids that go with it
  for (const rec of list) {
    const row = byPid.get(rec.pid);
    if (!row) { out.gone.push(rec.pid); continue; }
    const c = check(row, rec);
    if (c.why) { out.skipped.push(rec.pid); log(`${REUSED}: pid ${rec.pid}, ${c.why}`); continue; }
    const members = tree ? treeOf(got.rows, rec) : [row];
    const take = members.length ? members : [row];
    groups.push({ pid: rec.pid, pids: take.map((m) => m.pid) });
    for (const m of take) if (!doomed.has(m.pid)) doomed.set(m.pid, { row: m, child: m.pid === rec.pid && c.held ? rec.child : null });
  }
  const hook = beforeKill === undefined ? BEFORE : beforeKill;
  if (hook && groups.length) { try { hook(groups); } catch {} }
  // leaves first: a child is never created before its parent, so the newest go first
  const order = [...doomed.values()].sort((a, b) => (b.row.startedAt ?? 0) - (a.row.startedAt ?? 0));
  for (const { row, child } of order) {
    if (!okPid(row.pid) || row.pid === process.pid) continue;
    if (child && !live(child)) { out.gone.push(row.pid); continue; }   // the child exited while the table was read
    try { kill(row.pid); out.killed.push(row.pid); }
    catch (e) {
      if (e?.code === 'ESRCH') out.gone.push(row.pid);
      else { out.failed.push(row.pid); log(`safe-kill: pid ${row.pid} not killed (${e?.code || e?.message || e})`); }
    }
  }
  return out;
}
const listOf = (recs) => [].concat(recs ?? []).filter((r) => r && okPid(Number(r.pid))).map((r) => (r.pid === Number(r.pid) ? r : { ...r, pid: Number(r.pid) }));
export async function stop(recs, opts = {}) {
  const list = listOf(recs);
  if (!list.length) return empty();
  let got;
  try { got = await readRows(list.map((r) => r.pid), opts); } catch (e) { got = { error: e?.message || String(e) }; }
  return apply(list, got, opts);
}
export function stopSync(recs, opts = {}) {
  const list = listOf(recs);
  if (!list.length) return empty();
  let got;
  try { got = readRowsSync(list.map((r) => r.pid), opts); } catch (e) { got = { error: e?.message || String(e) }; }
  return apply(list, got, opts);
}
export function stopPid(pid, { adopt = false, ...opts } = {}) {
  const n = Number(pid);
  if (!okPid(n)) return empty();
  const rec = recordOf(n);
  if (rec) return stopSync([rec], opts);
  if (!adopt) {
    (opts.log || defaultLog)(`safe-kill: pid ${n} has no record of its start in this process, not killed`);
    return { ...empty(), skipped: [n] };
  }
  // adopt: the caller's own check (made on its own reading a moment before) stands for the pid; what runs below it goes
  // by treeOf on the same reading
  let got;
  try { got = readRowsSync([n], opts); } catch (e) { got = { error: e?.message || String(e) }; }
  const row = got.rows?.find((r) => r.pid === n);
  if (got.rows && !row) return { ...empty(), gone: [n] };
  return apply([row ? { pid: n, startedAt: row.startedAt, image: row.image } : { pid: n }], got, opts);
}

export const _internals = { KNOWN, forget: () => KNOWN.clear(), check, pendingRead: () => !!pending, beforeKill: () => BEFORE };
