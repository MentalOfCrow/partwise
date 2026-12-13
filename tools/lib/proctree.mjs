// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Process trees of seat runs. Windows only (CIM); a no-op elsewhere.
// Every seat run's whole process tree is recorded and killed when its attempt ends; trees left by an HQ process
// that is gone are killed when HQ starts; an orphan sweep every 5 minutes kills leftover node, vite, mock-claude,
// headless browser and scratch `hq.mjs serve` processes under the worktree roots and %TEMP%\hq-*.
//   listProcesses                 one PowerShell CIM Win32_Process call: [{ pid, ppid, name, commandLine, created }]
//   recordTree(key, rootPid, meta)  a run's root (meta { seat, task, part, role, worktree }) in runtime/proctrees.json;
//                                   its descendants are snapshotted every 120 s while it lives (from
//                                   the shared reading's process list, sysread.mjs, under 60 s old; no PowerShell of
//                                   its own; HQ_PROC_REFRESH_MS for tests) and right before a kill (a fresh listing),
//                                   because a dead process's children keep its pid as ParentProcessId and a tree walk
//                                   from the dead root no longer reaches them. Only what is provably the
//                                   tree's is recorded as a member, with seen, the time a listing last showed it alive;
//                                   the rest of what the spare side counts is a doubt (below)
//   endTree(key, reason)            kill what is provably the tree's (own, below: its recorded processes still
//                                   alive with the same creation time, and what was created below them while they held
//                                   their pids; then killAll, below), never what is in or below another live tree, then
//                                   drop the record
//   sameMember(p, m)                is listed process p the recorded member m (same creation time, else same name
//                                   and command line hash: the spare side's check, collect)
//   killStaleTrees                at HQ start: end every tree whose HQ process is gone (reason hq-restart)
//   sweepOrphans({ roots, servers }) one sweep over explicit roots (servers: HQ servers by port too; watchRoots:
//                                   roots for watchers only); sweepOnce is one sweep with its log line and record,
//                                   startSweep runs it every 5 min over defaultRoots, defaultWatchRoots and defaultServers
//   watcherKind(p)                  'tail', 'sleep', 'watch', 'loop' or null (kindOf(p): node, vite, browsers, servers)
//   browserRuns(procs, {trees, roots}) (resources.mjs, the browser slot): the live runs running a browser in one
//                                   listing, Map tree key -> { rec, pids, names }; isHeadlessBrowser(p) and browserKind(p)
//                                   say which count (a driver or a headed browser too,
//                                   in or below the run's own tree only)
//   peerPid(remotePort, localPort)  the pid that owns the client side of a loopback connection to this server, or
//                                   null (peer-proof.mjs, the peer-process proof); runTreeOf(pid, procs, trees) the
//                                   recorded run tree pid is in or below (treeMembers, the spare side), or null
//   killTree(pid | rec)             a process and its tree, synchronous (runner.mjs re-exports it);
//                                   through tools/lib/safe-kill.mjs (below), no bare kill
// Every kill here goes through tools/lib/safe-kill.mjs. killAll
// (endTree, the run-end pass, the sweep) hands it each listed process as its record (pid, creation time, name from the
// listing that judged it) with its tree: one fresh reading through the shared reader, then each pid that still is that
// process, and what runs below it by parent pid and creation time (safe-kill treeOf), killed by its own pid, leaves
// first; a pid another process took meanwhile is left alone with one "pid reused, not killed" line. killTree(pid) stops
// the record this process made for pid (a worker runner.mjs spawned, a claude.exe runner.mjs isClaudePid checked), else
// the pid as one fresh reading shows it (safe-kill stopPid adopt, item 7 of safe-kill.mjs "Kills that stay"), with its
// tree by the same rule.
// a member is { pid, ppid, name, cmdHash, cmdHead, created } and never holds its command line:
// cmdHash is the sha256 hex of the command line's first 500 chars,
// cmdHead its first 120 chars after redact.mjs masked them (redactCut). A member in the older form ({ commandLine }
// of 500 chars, no cmdHash) still matches by that prefix, and every write of the trees file turns each such member of
// every tree into the new form (the hash of the prefix it kept, its head masked, the command line dropped).
// A run's end must not kill processes that only hang below a pid one of its recorded members once had, after that
// member died and another process took its pid, so who belongs to a tree is asked two ways.
//   own     the kill side (endTree's first pass, the run-end pass's own set, refreshOwn's members): only what is
//             provably the tree's. Its root and recorded members still alive with the same creation time, and every
//             process created at or after its parent's creation while that parent held its pid: a live parent holds it
//             now; a dead member held it until it was last seen alive (seen: the newest creation time in a listing that
//             showed it alive, as every listed process was alive when the listing ran) and never after a live process
//             that holds its pid now was created; the root until its newest sighting: recordedAt, its seen, heldAt (a
//             refresh found this HQ holding its process handle: Windows never gives a pid away while a handle to its
//             process is open) and, for a root this HQ spawned (safe-kill.mjs spawned), now while Node holds that
//             handle and else the moment Node reported its exit, before it lets the handle go; a time from Date.now
//             counts TICK_MS earlier. No slack below a creation time. A dead member without a sighting (an older
//             record) proves nothing below it, and a root without a creation time nothing created before
//             recordTree.
//   collect the spare side (ruleCtx's keep, so the sweep and every other run's end, and treeMembers, so browserRuns
//             and the guard hook's worker): the wide walk by parent pid (collect, below), plus the tree's doubts as
//             members; it never shrinks.
// What the spare side counts and the kill side does not is a doubt: left running, logged once per process per tree
// (proc-doubt, below; rec.doubts keeps them, so a stranger the spare side counted before still anchors it as a recorded
// member did). endTree's first pass spares anything in or below another live tree, as the run-end pass does, and a
// process of its own with such a process below it (killAll takes each one's tree along): left running, one doubt line.
// Reasons: done, failed, stopped, interrupted (killed from outside), hq-restart, orphan-sweep, run-end-orphan. Every
// kill appends one line to runtime/events.jsonl: {time, type: 'proc-kill', level: 'info', seat, task, part, text, pid, name, reason, rule} (rule);
// every doubt one line {time, type: 'proc-doubt', level: 'info', seat, task, part, text, pid, name, why}.
// The sweep never kills: the live server on the default port, this process or its ancestors, anything in or below a live recorded
// tree (or naming that tree's worktree), a process a live app or session owns (its parent chain reaches anything but
// node, a shell or a console before a dead parent), or anything whose command line is outside the roots.
// Under Git Bash every command a seat runs hangs below a dead parent, so a live run's checks look orphaned. So the
// sweep kills no leftover with any process in or below it that (1) names <root>\<seat>\... while that seat has a live run (a
// recorded tree whose HQ owner is alive; its worktree field plays no part, so worktrees a run makes later count too),
// (2) names a folder a star root matches (%TEMP%\hq-2dcd-p4, %TEMP%\hq-critic-2dcd-p1) with a '-' token equal to a live
// run's 4-character task suffix, or (3) is younger than 20 minutes (HQ_PROC_SWEEP_MIN_AGE_MS, read at each sweep; no
// creation time counts as old). Each spare is logged once per process while it stays listed, not every sweep.
// Scratch servers started with a relative path (`node tools\hq.mjs serve 7331` with the cwd in a worktree) name no
// root and can outlive their parts by hours, so the live HQ folder's sweep (defaultServers) also takes every
// node.exe running `hq.mjs serve` or `hq.mjs up`, whatever path names hq.mjs, on a SCRATCH_RANGE port (tools/lib/ports.mjs; the port in
// its command line, else the one netstat -ano shows its pid listening on; none: hq.mjs serves the default port). That port and every port
// outside SCRATCH_RANGE are never matched, not under the roots either. Such a server goes by the rules above (kept in or
// below a live tree, below a live owner, while its command line or cwd names a live run's worktree, seat or task
// suffix, and while younger than 20 minutes). Windows CIM has no process cwd, and reading another process's cwd needs a
// native helper (its PEB through ReadProcessMemory), so listProcesses never fills `cwd`; a listed row that carries
// one (a test fixture) is matched by it. Without it a server whose command line names no root and no recorded worktree
// could be any run's: it is kept while a live run recorded before it was created still runs (a run cannot own a server
// older than itself), and goes once every such run has ended.
// For HQ servers the port contract takes the place of those guesses: the sweep stops an `hq.mjs serve`
// or `hq.mjs up` process only when it has a row in runtime/scratch-servers.json (lib/scratch-servers.mjs: hq.mjs serve
// writes {pid, port, task, part, worktree, startedAt} once it listens) with the same pid and port, written after the
// process was created (no PID reuse), whose part has ended or whose worktree is gone, on a port that is not protected
// (the default port, the live HQ server), outside a live run's tree and worktree. Every other HQ server is never stopped, whatever its
// age, path or cwd: one with no row (it goes by the leftover proof rule below), one whose part still runs,
// the default port. Only the live HQ folder's sweep (servers on)
// reads the rows; rows whose pid is gone are dropped there, and a stopped server's row goes with it. A leftover with
// an HQ server below it that the rule keeps is spared too.
// Watchers left by ended runs (a tail on a seat's scratch log or a task output file) go too. watcherKind: tail -f or -F, sleep, watch (watch.exe, or a shell running watch) and a bash
// or sh holding an until loop or a while loop with sleep (kindOf leaves watchers out; sweepKind takes both). Paths are
// read through winForm: Git Bash hands its own programs /tmp/... (that is %TEMP%) and /c/... paths.
// Run end: after the recorded processes, endTree takes one fresh listing and kills what is still provably below the
// root or a recorded member (started after the last snapshot; own), and every orphan (orphanedIn, as
// the sweep defines it: a dead parent chain through node, shells, consoles and watchers only) whose command line names
// the run's worktree, its scratch folder %TEMP%\hq-...-<task suffix>-<part> (or -p<part>), its part folder
// tasks\<task>\parts\<part>\, or its whole task folder tasks\<task>\ once no other run of the task lives; a place
// another live run shares is left out.
// Such an orphan must itself be node, a shell, a console, esbuild or a kind the sweep knows: never an editor, a desktop
// browser or any other app (`code <path>` or `start x.html` leave one with a dead parent, naming the run's folder).
// That catches a detached tail whose short-lived bash parent died between two snapshots. Never a process in or below
// another live tree, one naming another live run's worktree, an HQ server on the default port or a protected port, or one listening
// on or naming such a port; no minimum age (the run is over). Reason run-end-orphan (the tree's own reason for what is
// below it); when a run end killed anything (the tree's own processes too), the resources.mjs memory cache is dropped
// so the RAM gate reads after the kill.
// Sweep: a watcher orphan goes when it is older than 1 h (HQ_PROC_WATCHER_MIN_AGE_MS, read at each sweep; checked on
// the watcher only, so a loop's fresh sleep does not hold it back) and its command line names a root or, for watchers
// only, the live HQ folder's tasks or runtime folder (defaultWatchRoots; the roots for node, browsers and servers do
// not widen). Every spare rule above still applies, plus one: a process naming tasks\<id>\ of a live run is kept.
// sweepOnce, which the timer runs, logs exactly one line per sweep (`proc sweep: killed 3 (2 watchers)`, also at 0),
// writes runtime/proc-sweep.json {at, killed, watchers, runEndKilled: run-end kills since the sweep before}, which GET
// /api/v2/health returns as procSweep, and drops the memory cache as the run end does.
// Under the scratch guard (config.mjs) a tree's processes count as started by this HQ when its root does: they
// are added to runtime/scratch-pids.txt right before the kill. The sweep adds nothing: the guard decides.
// A scratch HQ server started outside its run's tree (a nohup serve, a Start-Process serve, a restart helper's up)
// outlives its run: no run end reaches it, and the port contract never stops a server without a row. One proof rule,
// leftoverVerdict(sub, ctx), shared by sweepOrphans and the run-end pass (ruleCtx builds its facts). sub is a candidate and every
// listed process below it, judged as one:
//   never     anything in or below a live tree, this process or its ancestors (keep); a parent chain that reaches a
//             live process other than node, a shell, a console, an MSYS wrapper (nohup.exe, env.exe, timeout.exe,
//             setsid.exe: Git Bash keeps one alive as the parent of what it started) or a watcher, i.e. an app or
//             session (Claude desktop, Code sessions, terminals, editors, browsers, the user's apps), or the live HQ
//             server; an HQ server on, or anything naming or listening on, NEVER_PORTS (the live HQ port and the protected
//             ports); an HQ server whose scratch-server row's part still runs
//   place     its command line names the HQ folder, hq.mjs, a worktree root, %TEMP%\hq-*, the HQ tasks folder or HQ's
//             runner line, or a scratch-range port together with an HQ server or suite (a port is never enough alone)
//   no owner  nothing in it names a live run: its worktree, its seat's folder (for a folder whose name carries no
//             task id), its scratch folder's task suffix, its task id (tasks\<id>\ or a worktree name) or a port of a
//             live HQ_PORTS lease (runtime/port-leases.json)
//   outlived  tied to runs by what it names (a worktree, a scratch folder, a task folder) or by a record (a scratch-server row, a
//             member of a recorded tree whose HQ is gone, a child of an HQ server that is gone, the run that just
//             ended): those runs have ended. Tied to no run (it names only the HQ folder, hq.mjs or a watch root):
//             created before every live run, so none of them could have started it
//   age       tied by a record: none (at any age, as at a run's end); tied by a name: 20 min; a watcher: its own
//             hour; tied to no run: UNTIED_MIN_AGE_MS, 6 h (HQ_PROC_UNTIED_MIN_AGE_MS), so a server main starts
//             by hand outlives its session
// A row-less HQ server on a scratch-range port below a dead parent is a candidate of the live folder's sweep
// (servers on); one with a row goes only by its row. The seat-folder spare holds for folders without a task id;
// a worktree named for a task (<repo>-<task id>[-p<n>]) is judged by that task. Never admin rights, never the standby
// list or any memory purge.
// Stale headless browser and app windows from seat runs (the kinds and places are tools/lib/leaks.mjs):
//   rules     the leak pass (leakRows, leakVerdict) over one listing: an orphan (its parent gone, walking up through node,
//             shells, consoles, watchers, cargo, rustc and dev builds; never through anything a live app or session
//             owns) that nothing holds (keep: live trees, this HQ and its ancestors, the live default-port server
//             and what runs below it), whatever its path: browser (leaks.mjs leakKind) at any age; dev-build in a
//             fleet place (a git worktree, %TEMP%\hq-*); cargo and rustc whose
//             command line, or a process below them, names one; next from a worktree. Every kind but browsers keeps the
//             live-run spares (a live run's worktree, seat folder, scratch folder or task folder, a live lease port) and
//             the 20-minute floor (HQ_PROC_SWEEP_MIN_AGE_MS) unless a record ties it to an ended run (the run that just
//             ended, a tree whose HQ is gone). A dev build under a main
//             checkout, or one HQ cannot place, is listed ('list only') and never killed. Never: a browser
//             with neither flag, msedgewebview2.exe as a root (it goes only below a dev build), claude.exe, an
//             installed app (Program Files, Program Files (x86), WindowsApps, %LOCALAPPDATA%\Programs) for the
//             dev-build rule, anything on or naming NEVER_PORTS (a browser's port only from
//             --remote-debugging-port or a URL: its handle switches are no ports). Below (leakOrphan): a browser is an
//             orphan by its own parent only, never by a walk up through it
//   where     only processes naming this HQ folder (leakOpts, the own-folder scope: the live folder and a scratch HQ_ENV
//             alike; nothing else on the PC is judged). sweepOrphans({ leaks }) runs the pass after its
//             own candidates (browsers and Next servers it would also take go to the pass instead);
//             startSweep turns it on, a direct call leaves it off unless asked. endTree runs it after the run-end pass
//             on that pass's own listing (its leaks option, on unless false)
//   record    every proc-kill line carries rule ('tree' for a run's own processes, 'run-end' for the run-end pass's
//             orphans, 'leftover' for the sweep's proof rule, else the leak rule) and names it in its text;
//             runtime/proc-sweep.json gains leftovers (the rows hq leaks lists after the sweep) and listOnly (those HQ
//             never ends by itself), both null when the pass did not run
//   leakReport(opts), killLeaks(report, opts)  `hq leaks` (leaks.mjs leaksCommand): the pass over one listing as the
//             live folder sees it, and the kill of what the sweep would kill now
// A run's end must not kill the headless browser of a script that still runs because a walk up from it reaches a
// dead shell above the script's live node.exe, so a browser (rule browser) is an orphan only when its own parent is
// gone. leakOrphan(p, byPid, keep, rule) asks that one parent and never walks up:
// listed alive and created at or before the browser (a missing creation time proves no reuse), the browser is no orphan
// whatever runs above that parent, as its script still runs and owns it; not listed, or listed with a later creation
// time (its pid reused), it is one. Every other rule (dev-build, cargo, next) walks up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENV, PATHS, IS_SCRATCH, REAL_ENV, DATA_ROOT, WORKTREE_ROOT, worktreeRootOf, PROJECTS_ROOT, scratchGuardInstalled } from './config.mjs';   // the data folder and the worktree root come from the user config (config.mjs)
import { redactor } from './redact.mjs';   // a member's cmdHead is masked before it is cut
import { eventsFile, rotateIfBig } from './events.mjs';
import { pruneServers, removeServer, staleServers } from './scratch-servers.mjs';   // the scratch-server rows
import { PROTECTED_PORTS, HQ_SERVER_PORT, SCRATCH_RANGE } from './ports.mjs';
import { invalidateMemory } from './resources.mjs';   // the RAM gate reads after a kill
import { reading } from './sysread.mjs';   // refreshOwn reads the shared process list
import { shared as psReader, listenRows } from './ps-reader.mjs';   // the listing in the long-lived reader
import { stop as safeStop, stopSync as safeStopSync, stopPid, onBeforeKill, recordOf } from './safe-kill.mjs';   // kill only what is still the process listed; recordOf: the root's spawn record
import { leakKind, browserFlag, exePath, placeOf, gitKindOf, memoGit, fleetNamed, scratchTie, NEVER_NAMES, BROWSER_NAMES, FLEET_PLACES } from './leaks.mjs';   // the leak rules' kinds and places

const WIN = process.platform === 'win32';
export const REFRESH_MS = 120 * 1000;
export const REUSE_MS = 60 * 1000;      // refreshOwn reuses a shared process list younger than this
export const SWEEP_MS = 5 * 60 * 1000;
const LIST_TIMEOUT_MS = 15 * 1000;
const ROOT_SLACK_MS = 60 * 1000;      // a root is created within this of recordTree (runner records right after spawn)
// a time from Date.now counts this much earlier against creation times. Both read the same precise system
// clock here (a spawn is stamped inside the Date.now window around it, not on a clock tick); 1 ms covers the rounding to whole milliseconds
const TICK_MS = 1;
const refreshMs = () => Math.max(1000, Number(process.env.HQ_PROC_REFRESH_MS) || REFRESH_MS);   // tests set it
const ROW_SLACK_MS = 5 * 1000;        // a scratch-server row is written after its process was created (else PID reuse)
const MAX_MEMBERS = 500;
const CMD_PREFIX = 500;   // the part of a command line a member's cmdHash covers
const CMD_HEAD = 120;     // a member's cmdHead, masked, at most this long
const LIVE_PORT = HQ_SERVER_PORT;   // the default server port (tools/lib/ports.mjs)
// parents a leftover may hang under on its way to a dead parent; anything else alive (claude.exe, a terminal,
// an editor, explorer) owns the process. Git Bash's exec wrappers too (nohup.exe stays alive as the parent of
// the node it started)
const DISPOSABLE = new Set(['node.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'bash.exe', 'sh.exe', 'conhost.exe', 'esbuild.exe', 'nohup.exe', 'env.exe', 'timeout.exe', 'setsid.exe']);
const BROWSERS = new Set(['chrome.exe', 'msedge.exe', 'chrome-headless-shell.exe']);
const OWNER = { pid: process.pid, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() };

const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const sleep = (t) => new Promise((r) => setTimeout(r, t));
const norm = (s) => String(s || '').toLowerCase().replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
// Git Bash hands its own programs (tail, sleep, bash) POSIX paths. In a normalized command line, \tmp\... is
// %TEMP%\... and \c\... is c:\... (a path's first segment only: after a space, quote, '=', '(', ';' or ',')
const TMP = norm(os.tmpdir()).replace(/\\$/, '');
export const winForm = (c) => String(c || '').replace(/(^|[\s"'=(;,])\\tmp(?=[\\"'\s]|$)/g, (m, pre) => pre + TMP).replace(/(^|[\s"'=(;,])\\([a-z])(?=\\)/g, '$1$2:');
// where a process runs: its command line, and its cwd when the listing has one (never from CIM, see the top)
const at = (q) => winForm(norm(q.commandLine)) + (q.cwd ? ` "${norm(q.cwd).replace(/\\$/, '')}\\"` : '');
export function pidExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// ---------- listing ----------
// the listing and the listening ports run in ps-reader.mjs's long-lived
// PowerShell (hidden, reused; restarted once on the next run after a timeout or exit) instead of a powershell.exe and a
// netstat.exe each: the same script, the same 15 s timeout, the same rows and the same fallbacks (a listing that fails
// rejects, ports that cannot be read are an empty map). The kills spawn nothing (safe-kill reads through the same
// reader), so the sweep notes no spawns of its own.
export const PS = "$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
  + "@(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; commandLine = $_.CommandLine; created = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null } } }) | ConvertTo-Json -Compress";
// PURE: the listing's JSON -> rows (throws on JSON that does not parse, as the listing did)
export function parseListing(out) {
  const rows = JSON.parse(out || '[]');
  return [].concat(rows || []).filter((r) => r && Number.isInteger(r.pid)).map((r) => ({ pid: r.pid, ppid: Number(r.ppid) || 0, name: String(r.name || ''), commandLine: String(r.commandLine || ''), created: r.created || null }));
}
export function listProcesses() {
  if (!WIN) return Promise.resolve([]);
  return psReader().run(PS, { timeoutMs: LIST_TIMEOUT_MS }).then((r) => {
    if (r.error) throw new Error(`process listing: ${r.error}`);
    return parseListing(r.stdout);
  });
}
// A listing that starts after this call. Callers at the same time share one PowerShell run.
let inflight = null, queued = null;
function startListing() { const o = {}; o.p = listProcesses().finally(() => { if (inflight === o) inflight = null; }); inflight = o; return o.p; }
export function snapshot() {
  if (!inflight) return startListing();
  return (queued ||= inflight.p.catch(() => {}).then(() => { queued = null; return startListing(); }));
}

// ---------- the tree file ----------
const treesFile = () => path.join(PATHS.runtime, 'proctrees.json');
function readTrees() {
  try { const j = JSON.parse(fs.readFileSync(treesFile(), 'utf8')); if (j && j.trees && typeof j.trees === 'object') return j; } catch {}
  return { version: 1, trees: {} };
}
function writeJson(file, j) {
  try {
    fs.mkdirSync(PATHS.runtime, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(j, null, 1));
    try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, JSON.stringify(j, null, 1)); try { fs.unlinkSync(tmp); } catch {} }
  } catch {}
}
// a member as it is stored (the top says the form); r: one redactor for the members of one write
const cmdHashOf = (c) => crypto.createHash('sha256').update(String(c ?? '').slice(0, CMD_PREFIX)).digest('hex');
const memberOf = (p, r) => ({ pid: p.pid, ppid: p.ppid, name: p.name, cmdHash: cmdHashOf(p.commandLine), cmdHead: r.cut(String(p.commandLine ?? ''), CMD_HEAD), created: p.created });
// every member in the older form ({ commandLine }, no cmdHash) of every tree in the new form: the hash of the
// prefix it kept, its head masked, the command line dropped (anything else it carries stays)
function scrubTrees(j) {
  let r = null;
  for (const rec of Object.values(j?.trees || {})) {
    if (!Array.isArray(rec?.members)) continue;
    rec.members = rec.members.map((m) => {
      if (!m || typeof m !== 'object' || !('commandLine' in m)) return m;
      const { commandLine, ...rest } = m;
      r ||= redactor();
      return { ...rest, cmdHash: cmdHashOf(commandLine), cmdHead: r.cut(String(commandLine ?? ''), CMD_HEAD) };
    });
  }
  return j;
}
const writeTrees = (j) => writeJson(treesFile(), scrubTrees(j));
const OWN = new Set();     // keys this process recorded and has not ended
let refreshTimer = null;

export function recordTree(key, rootPid, meta = {}) {
  if (!WIN || !key || !Number.isInteger(rootPid) || rootPid <= 0) return null;
  try {
    const data = readTrees();
    data.trees[key] = { key, seat: meta.seat ?? null, task: meta.task ?? null, part: meta.part ?? null, role: meta.role ?? null, worktree: meta.worktree ?? null,
      rootPid, recordedAt: new Date().toISOString(), owner: OWNER, members: [], refreshedAt: null };
    writeTrees(data);
    OWN.add(key);
    holdRoot(key, rootPid);
    if (!refreshTimer) { refreshTimer = setInterval(() => { refreshOwn().catch(() => {}); }, refreshMs()); refreshTimer.unref?.(); }
    return key;
  } catch { return null; }
}
// the root this process spawned, as safe-kill.mjs recorded it (runner.mjs calls spawned right before
// recordTree): key -> { sk, child, exitAt }. Node holds a child's process handle until it has reported its exit (the
// 'exit' listeners run before it lets the handle go), and Windows never gives a pid away while a handle is open.
const HELD = new Map();
function holdRoot(key, rootPid) {
  try {
    const sk = recordOf(rootPid), child = sk?.child;
    if (!child || child.pid !== rootPid || typeof child.once !== 'function' || child.exitCode !== null || child.signalCode !== null) return;
    const h = { sk, child, exitAt: NaN };
    child.once('exit', () => { h.exitAt = Date.now(); });
    HELD.set(key, h);
  } catch {}
}
// the newest moment this process provably held the root's handle (now while Node holds it, else when it reported the
// exit), ms; NaN when this process did not spawn the root
function heldNow(key) {
  const h = HELD.get(key);
  if (!h) return NaN;
  return h.child.exitCode === null && h.child.signalCode === null ? Date.now() : h.exitAt;
}
// rec.heldAt: the newest moment this HQ held the root's handle, kept in the record for killStaleTrees after a restart
function stampHeld(rec) {
  const t = heldNow(rec.key);
  if (!Number.isFinite(t) || t <= ms(rec.heldAt)) return false;
  rec.heldAt = new Date(t).toISOString();
  return true;
}
// every live tree of this process: add the descendants seen in the shared reading (under 60 s old, the 60 s
// gap between PowerShell runs holds; no reading: nothing changes this round). Only what own proves, each
// member with seen (that listing's newest creation time); the doubts logged once; heldAt
export async function refreshOwn({ read = reading } = {}) {
  if (!OWN.size) { clearInterval(refreshTimer); refreshTimer = null; return false; }
  const procs = (await read({ maxAgeMs: REUSE_MS }).catch(() => null))?.procs;
  if (!Array.isArray(procs) || !procs.length) return false;
  const data = readTrees();
  const protect = selfAndAncestors(procs), at = listedAt(procs);
  let changed = false;
  for (const key of [...OWN]) {
    const rec = data.trees[key];
    if (!rec) { OWN.delete(key); continue; }
    stampHeld(rec);
    const t = own(rec, procs, protect);
    remember(rec, t.alive, at);
    noteDoubts(rec, t.doubts);
    rec.refreshedAt = new Date().toISOString();
    changed = true;
  }
  if (changed) writeTrees(data);
  return changed;
}
// the processes own proved, as members, each with seen, at (a listing's newest creation time) as ISO
function remember(rec, alive, at) {
  const by = new Map((rec.members || []).map((m) => [m.pid, m]));
  const seen = Number.isFinite(at) ? new Date(at).toISOString() : null;
  let r = null;   // one redactor per call, made only when a member is added
  for (const p of alive.values()) {
    const m = by.get(p.pid);
    if (!m || m.created !== p.created) by.set(p.pid, seen ? { ...memberOf(p, r ||= redactor()), seen } : memberOf(p, r ||= redactor()));
    else if (seen && !(ms(m.seen) >= at)) m.seen = seen;
  }
  rec.members = [...by.values()].slice(-MAX_MEMBERS);
}
// each doubt once per tree: one proc-doubt line, and kept in rec.doubts (the spare side counts them as members)
function noteDoubts(rec, doubts) {
  if (!doubts?.size) return false;
  const have = new Set((rec.doubts || []).map((d) => `${d.pid}:${d.created}`));
  const add = [];
  let r = null;
  for (const { p, why, lead } of doubts.values()) {
    const k = `${p.pid}:${p.created}`;
    if (have.has(k)) continue;
    have.add(k);
    add.push(memberOf(p, r ||= redactor()));
    procEvent(rec, p, 'proc-doubt', { why }, lead);
  }
  if (!add.length) return false;
  rec.doubts = [...(rec.doubts || []), ...add].slice(-MAX_MEMBERS);
  return true;
}

// ---------- who belongs to a tree ----------
// The same process as a recorded one: same creation time, else (no time on one side) same name and command line.
// the command line by its hash (cmdHash covers the command line's first 500 chars); a member in the older form by
// the prefix it kept. An empty command line matches nothing.
export function sameMember(p, m) {
  if (!p || !m) return false;
  if (p.created && m.created) return p.created === m.created;
  const c = String(p.commandLine ?? '');
  if (!c || p.name !== m.name) return false;
  if (typeof m.cmdHash === 'string' && m.cmdHash) return cmdHashOf(c) === m.cmdHash;
  return typeof m.commandLine === 'string' && c.slice(0, CMD_PREFIX) === m.commandLine;
}
const same = sameMember;
// The spare side (ruleCtx's keep, treeMembers): the live processes a tree may own. Its root and recorded
// members (and its doubts) still alive (PID reuse checked: sameMember), and every process below them by
// parent pid, also below a dead one (a dead parent's pid stays its children's ParentProcessId): created at most 1 s
// before that parent and, when a live process holds its pid now, before that one; else open-ended. Wide on purpose (it
// only ever spares); own below is the kill side.
function collect(rec, procs, protect) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const anchors = new Map(), alive = new Map();
  const t0 = ms(rec.recordedAt);
  const known = new Map([...(rec.doubts || []), ...(rec.members || [])].map((m) => [m.pid, m]));
  if (!known.has(rec.rootPid)) known.set(rec.rootPid, { pid: rec.rootPid, created: null, root: true });
  for (const m of known.values()) {
    const live = byPid.get(m.pid);
    const isRoot = m.root && !m.created;
    const match = live && (isRoot ? ms(live.created) >= t0 - ROOT_SLACK_MS && ms(live.created) <= t0 + 10000 : same(live, m));
    const from = isRoot ? t0 - ROOT_SLACK_MS : ms(m.created);
    if (match) { alive.set(live.pid, live); anchors.set(live.pid, { from: ms(live.created), until: Infinity }); }
    else anchors.set(m.pid, { from: Number.isFinite(from) ? from : t0 - ROOT_SLACK_MS, until: live ? ms(live.created) : Infinity });
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) {
      if (alive.has(p.pid)) continue;
      const a = anchors.get(p.ppid), c = ms(p.created);
      if (!a || !(c >= a.from - 1000 && c <= a.until)) continue;
      alive.set(p.pid, p); anchors.set(p.pid, { from: c, until: Infinity }); grew = true;
    }
  }
  for (const pid of protect) alive.delete(pid);
  return alive;
}
// when a listing ran, as a creation time: its newest one (every listed process was alive then), ms; NaN: none
function listedAt(procs) {
  let t = NaN;
  for (const p of procs) { const c = ms(p.created); if (Number.isFinite(c) && !(c <= t)) t = c; }
  return t;
}
const finiteMax = (...xs) => xs.reduce((a, x) => (Number.isFinite(x) && !(x <= a) ? x : a), NaN);
// The kill side (the top says the rule): in one listing, alive (pid -> process provably the tree's) and
// doubts (pid -> { p, why }: what collect counts and this does not); neither holds a pid of protect
function own(rec, procs, protect) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const t0 = ms(rec.recordedAt), h = HELD.get(rec.key);
  const anchors = new Map(), alive = new Map();
  const add = (pid, a) => { const l = anchors.get(pid); if (l) l.push(a); else anchors.set(pid, [a]); };
  const known = new Map((rec.members || []).map((m) => [m.pid, m]));
  if (!known.has(rec.rootPid)) known.set(rec.rootPid, { pid: rec.rootPid, created: null, root: true });
  for (const m of known.values()) {
    const isRoot = m.pid === rec.rootPid;
    const live = byPid.get(m.pid), lc = ms(live?.created);
    let created = ms(m.created);
    if (isRoot && !Number.isFinite(created) && Number.isFinite(h?.sk?.startedAt)) created = h.sk.startedAt;
    // a root without a creation time: created inside its spawn window, else before recordTree (never after it)
    const w = isRoot && !Number.isFinite(created) ? (Array.isArray(h?.sk?.window) ? h.sk.window : [t0 - ROOT_SLACK_MS, t0 + TICK_MS]) : null;
    if (Number.isFinite(lc) && (w ? lc >= w[0] && lc <= w[1] : lc === created)) { alive.set(live.pid, live); add(live.pid, { from: lc, until: Infinity }); continue; }
    // dead, or its pid is another process's now: from its creation (a root's unknown: from recordTree on) to its newest
    // sighting, and before the live process that holds its pid now; no sighting or no creation time: nothing
    const from = Number.isFinite(created) ? created : isRoot ? t0 : NaN;
    let until = ms(m.seen);
    if (isRoot) until = finiteMax(until, t0 - TICK_MS, ms(rec.heldAt) - TICK_MS, heldNow(rec.key) - TICK_MS);
    if (Number.isFinite(lc)) until = Math.min(until, lc);
    if (Number.isFinite(from) && Number.isFinite(until)) add(m.pid, { from, until, m });
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) {
      if (alive.has(p.pid)) continue;
      const c = ms(p.created);
      if (!Number.isFinite(c) || !(anchors.get(p.ppid) || []).some((a) => c >= a.from && c < a.until)) continue;
      alive.set(p.pid, p); add(p.pid, { from: c, until: Infinity }); grew = true;
    }
  }
  for (const pid of protect) alive.delete(pid);
  const wide = collect(rec, procs, protect);
  const why = (p) => {
    const m = known.get(p.ppid), par = alive.get(p.ppid);
    if (wide.has(p.ppid) && !par) return `its parent pid ${p.ppid} is left running too`;
    if (par) return `it was created before its parent pid ${p.ppid} (${par.name}), so it is a child of an earlier process with that pid`;
    if (m) {
      const name = m.name || "the run's root";
      const a = (anchors.get(p.ppid) || []).find((x) => x.m === m);
      if (!a) return `its parent pid ${p.ppid} (${name}) is gone and no listing recorded when it was last seen alive, so another process may have held that pid`;
      if (ms(p.created) < a.from) return `it was created before its parent pid ${p.ppid} (${name}) was`;
      return `it was created after its parent pid ${p.ppid} (${name}) was last seen alive (${new Date(a.until).toISOString()}), so another process may have held that pid by then`;
    }
    if (known.has(p.pid)) return 'its pid is a recorded member\'s, but its creation time is not that member\'s';
    return "it is not provably below the run's processes";
  };
  const doubts = new Map();
  for (const [pid, p] of wide) if (!alive.has(pid)) doubts.set(pid, { p, why: why(p) });
  return { alive, doubts };
}
function selfAndAncestors(procs, self = process.pid) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Set([self]);
  for (let cur = byPid.get(self), i = 0; cur && i < 64; i++) {
    const up = byPid.get(cur.ppid);
    if (!up || out.has(up.pid) || !(ms(up.created) <= ms(cur.created))) break;
    out.add(up.pid); cur = up;
  }
  return out;
}
function ownerAlive(rec, byPid) {
  const o = rec.owner || {};
  if (o.pid === process.pid) return true;
  const p = byPid.get(o.pid);
  if (!p) return false;
  const a = ms(p.created), b = ms(o.startedAt);
  return !(Number.isFinite(a) && Number.isFinite(b)) || Math.abs(a - b) < 10000;
}
// pid -> the record of the tree it is in or below, for every tree in trees (default runtime/proctrees.json), live
// or not, by the spare side (collect), doubts included (browserRuns, the sweep and the guard hook's worker read it)
export function treeMembers(procs, trees = Object.values(readTrees().trees)) {
  const out = new Map();
  for (const rec of trees || []) {
    if (!rec || !Number.isInteger(rec.rootPid)) continue;
    try { for (const pid of collect(rec, procs, new Set()).keys()) if (!out.has(pid)) out.set(pid, rec); } catch {}
  }
  return out;
}
export const readTreeRecords = () => Object.values(readTrees().trees);

// ---------- killing ----------
// a record ({ pid, startedAt, image }) is stopped as it is; a pid by the record this process made for it, else as
// one fresh reading shows it (the caller's own check stands for it: the top says which callers). Synchronous, one read.
export function killTree(pid, opts = {}) {
  if (!pid) return null;
  if (typeof pid === 'object') return safeStopSync([pid], { tree: true, ...opts });
  return stopPid(pid, { tree: true, adopt: true, ...opts });
}
// scratch guard: the tree's processes count as this HQ's own when its root does
function adopt(rec, pids) {
  if (!scratchGuardInstalled() || !pids.length) return;
  try {
    const f = path.join(PATHS.runtime, 'scratch-pids.txt');
    if (!fs.readFileSync(f, 'utf8').split(/\s+/).includes(String(rec.rootPid))) return;
    fs.appendFileSync(f, pids.map((p) => `${p}\n`).join(''));
  } catch {}
}
// the same rule for every safe-kill stop in this process (registered once, below). The guard allows a kill only of
// a pid in runtime/scratch-pids.txt; the old tree kill of a listed root took its whole tree along, safe-kill kills pid
// by pid, so right before the kills each tree whose root is listed has its pids (the same reading's) listed too. Off
// the guard: nothing.
function guardTrees(groups) {
  if (!scratchGuardInstalled()) return;
  try {
    const f = path.join(PATHS.runtime, 'scratch-pids.txt');
    const listed = new Set(fs.readFileSync(f, 'utf8').split(/\s+/).filter(Boolean));
    const add = [...new Set(groups.filter((g) => listed.has(String(g.pid))).flatMap((g) => g.pids))].filter((p) => !listed.has(String(p)));
    if (add.length) fs.appendFileSync(f, add.map((p) => `${p}\n`).join(''));
  } catch {}
}
onBeforeKill(guardTrees);
// the listed processes, each as its record (pid, creation time and name from the listing that judged it), and
// what runs below them now, through one safe-kill stop (the top says how); returns the processes now gone.
const recOf = (p) => ({ pid: p.pid, startedAt: Number.isFinite(ms(p.created)) ? ms(p.created) : null, image: String(p.name || '').toLowerCase() });
async function killAll(procs) {
  const live = procs.filter((p) => pidExists(p.pid));
  if (live.length) { try { await safeStop(live.map(recOf), { tree: true }); } catch {} }
  for (let i = 0; i < 30 && procs.some((p) => pidExists(p.pid)); i++) await sleep(100);   // TerminateProcess returns before the end
  return procs.filter((p) => !pidExists(p.pid));
}
const REASON = { done: 'run done', failed: 'run failed', stopped: 'run stopped', interrupted: 'run interrupted', 'hq-restart': 'left from before a Partwise restart', 'orphan-sweep': 'orphan sweep', 'run-end-orphan': 'left behind by its run', 'hq-leaks': 'hq leaks --kill' };
const WATCHER_WORDS = { tail: 'tail -f', sleep: 'sleep', watch: 'watch', loop: 'shell loop' };
function what(p) {
  const c = String(p.commandLine || '');
  const s = hqServer(c);
  if (s) return `hq.mjs ${s.verb}${s.port ? ` ${s.port}` : ''}`;
  if (BROWSERS.has(p.name.toLowerCase())) return 'headless';
  const w = watcherKind(p);
  if (w) return WATCHER_WORDS[w];
  return c.match(/([^\\/"\s]+\.(?:mjs|cjs|js))(?=["\s]|$)/i)?.[1] || '';
}
let lastMs = 0;
// one line in runtime/events.jsonl about listed process p: 'proc-kill' (extra { reason, rule }: the rule that
// took it, named in the text too) or 'proc-doubt' (extra { why }: left running, not provably the run's own;
// lead: the text's own words before the why, when they differ)
function procEvent(meta, p, type, extra, lead = "left running, not provably the run's own") {
  try {
    lastMs = Math.max(Date.now(), lastMs + 1);
    const part = meta.part === null || meta.part === undefined || meta.part === '' ? NaN : Number(meta.part);
    const w = what(p);
    const by = [meta.seat, meta.role && `${meta.role} run`, meta.task && `task ${meta.task}`, Number.isInteger(part) && `part ${part}`].filter(Boolean).join(' ');
    const head = `${p.name || 'process'} pid ${p.pid}${w ? ` (${w})` : ''}`;
    const text = type === 'proc-kill' ? `${head} killed: ${REASON[extra.reason] || extra.reason}${extra.rule ? `, rule ${extra.rule}` : ''}${by ? ` (${by})` : ''}` : `${head} ${lead}: ${extra.why}${by ? ` (${by})` : ''}`;
    fs.mkdirSync(path.dirname(eventsFile()), { recursive: true });
    rotateIfBig();
    fs.appendFileSync(eventsFile(), JSON.stringify({ time: new Date(lastMs).toISOString(), type, level: 'info', seat: meta.seat || null, task: meta.task ? String(meta.task) : null, part: Number.isInteger(part) ? part : null, text, pid: p.pid, name: p.name || null, ...extra }) + '\n');
  } catch {}
}
// rule 'tree' (a run's own processes), 'run-end' (the run-end pass's orphans), 'leftover' (the sweep's proof
// rule) or a leak rule (leaks.mjs RULES)
function procKill(meta, p, reason, rule = 'leftover') { procEvent(meta, p, 'proc-kill', { reason, rule }); }

const ENDING = new Map();
// Kill what is left of a tree and drop its record. opts.list: a fresh listing to use; after (tests): the listing
// for the run-end pass (else a new one, taken after the kill), listening, pid -> ports (else netstat). Never throws;
// the processes killed: what own proves, minus anything in or below another live tree (ruleCtx's keep, as
// the run-end pass); a doubt is left running and logged once. leaks (default on; false: off; an object: leakOpts
// for tests) runs the leak rules after the run-end pass on its listing.
export function endTree(key, reason, { list = null, after = null, listening = null, leaks = true } = {}) {
  if (!key || !WIN) return Promise.resolve([]);
  if (ENDING.has(key)) return ENDING.get(key);
  const p = (async () => {
    if (!readTrees().trees[key]) return [];
    let procs = list;
    try { procs ||= await snapshot().catch(() => snapshot()); }
    catch { keepHeld(key); OWN.delete(key); return []; }   // no listing: the record stays for killStaleTrees after the next restart (with heldAt)
    const trees = readTrees().trees, rec = trees[key];
    if (!rec) return [];
    stampHeld(rec);
    const ctx = ruleCtx({ procs, trees: Object.values(trees).filter((r) => r && r.key !== key) });
    const t = own(rec, procs, ctx.keep);
    for (const x of [...t.alive.values()]) {   // killAll takes each one's tree: never with a kept process below it
      const k = belowIn(x, procs).find((q) => ctx.keep.has(q.pid));
      if (k) { t.alive.delete(x.pid); t.doubts.set(x.pid, { p: x, why: `pid ${k.pid} (${k.name}) runs below it and is another live run's, so ending it would end that one too`, lead: 'left running' }); }
    }
    remember(rec, t.alive, listedAt(procs));   // in memory: the run-end pass reads these sightings
    noteDoubts(rec, t.doubts);
    const alive = [...t.alive.values()];
    adopt(rec, alive.filter((x) => !alive.some((y) => y.pid === x.ppid)).map((x) => x.pid));
    const gone = alive.length ? await killAll(alive) : [];
    for (const g of gone) procKill(rec, g, reason, 'tree');
    const data = readTrees();
    delete data.trees[key];
    writeTrees(data);
    OWN.delete(key);
    const left = await runEnd(rec, reason, { list: after, listening, skip: new Set(gone.map((g) => g.pid)), leaks });   // then what the snapshots missed, then the leak rules
    if (gone.length || left.length) { try { invalidateMemory(); } catch {} }   // the RAM gate reads after the kill
    return [...gone, ...left];
  })().catch(() => []).finally(() => { ENDING.delete(key); HELD.delete(key); });
  ENDING.set(key, p);
  return p;
}
// an end without a listing leaves its record to killStaleTrees after a restart, with this HQ's last hold of
// its root (heldAt)
function keepHeld(key) {
  try { const data = readTrees(), rec = data.trees[key]; if (rec && stampHeld(rec)) writeTrees(data); } catch {}
}

// ---------- run end ----------
let runEndKilled = 0;   // what run-end passes killed since the last sweep record (proc-sweep.json runEndKilled)
// the command line (at) names this folder: the folder itself or a path inside it
function folderTest(dir) {
  const r = norm(path.resolve(dir)).replace(/\\$/, '');
  return (c) => c.includes(r + '\\') || c.endsWith(r) || c.includes(r + '"') || c.includes(r + "'") || c.includes(r + ' ');
}
// a folder that cannot stand for one run: a drive, or a folder holding the HQ folder, the projects root, the data
// folder, home, %TEMP% or the worktree root (config.mjs DATA_ROOT and WORKTREE_ROOT)
function tooBroad(dir) {
  const a = path.resolve(dir).toLowerCase().replace(/\\$/, '');
  if (path.parse(a).root.toLowerCase().replace(/\\$/, '') === a) return true;
  return [ENV, REAL_ENV, PROJECTS_ROOT, DATA_ROOT, WORKTREE_ROOT, os.homedir(), os.tmpdir(), PATHS.tasks]
    .some((s) => { const b = path.resolve(s).toLowerCase(); return b === a || b.startsWith(a + '\\'); });
}
// %TEMP%\hq-<...>-<t4>-<part> or -p<part> (hq-8f23-3, hq-critic-b9dd-p1): a '-' token equal to the
// task suffix, the next one the part
function scratchTest(t4, part) {
  const pre = TMP + '\\hq-';
  return (c) => {
    for (let i = c.indexOf(pre); i >= 0; i = c.indexOf(pre, i + 1)) {
      const toks = c.slice(i + TMP.length + 1).split(/[\\"'\s]/)[0].split('-');
      for (let k = 1; k + 1 < toks.length; k++) if (toks[k] === t4 && (toks[k + 1] === String(part) || toks[k + 1] === `p${part}`)) return true;
    }
    return false;
  };
}
// what names the run's own folders in a command line: its worktree, its scratch folder, its part folder, and its whole
// task folder once no other run of the task lives (others: the other live trees); a place another live run shares is
// left out. null: nothing to match.
function runPlaces(rec, others) {
  const tests = [];
  if (rec.worktree && !tooBroad(rec.worktree)) tests.push(folderTest(rec.worktree));
  const task = String(rec.task || ''), part = rec.part === null || rec.part === undefined || rec.part === '' ? NaN : Number(rec.part);
  if (/^[\w.-]+$/.test(task) && !/^\.+$/.test(task)) {
    const t4 = task.slice(-4).toLowerCase(), sameTask = others.filter((r) => String(r.task || '') === task);
    if (Number.isInteger(part) && !sameTask.some((r) => Number(r.part) === part)) tests.push(folderTest(path.join(PATHS.tasks, task, 'parts', String(part))));
    if (Number.isInteger(part) && /^[a-z0-9]{4}$/.test(t4) && !others.some((r) => String(r.task || '').slice(-4).toLowerCase() === t4 && Number(r.part) === part)) tests.push(scratchTest(t4, part));
    if (!sameTask.length) tests.push(folderTest(path.join(PATHS.tasks, task)));
  }
  return tests.length ? (c) => tests.some((t) => t(c)) : null;
}
// After a tree's recorded processes are killed: one fresh listing (list: a test's), then what is still provably below its
// root or a recorded member (own; its doubts logged once), and every orphan naming the run's folders that
// is itself node, a shell, a console, esbuild or a kind the sweep knows (headless browser, mock claude, HQ server,
// watcher): never an editor, a desktop browser or any other app, whatever it names and however it lost its parent
// (`code <path>` and `start x.html` leave such apps orphaned).
// Never a process in or below another live tree, one naming another live run's worktree, an HQ server on the default port or a
// protected port, one listening on (listening, else netstat) or naming such a port, or one a live app owns
// (orphanedIn). skip: pids the first pass killed. Never throws.
// each candidate is judged by leftoverVerdict with the ended run as its record tie (ctx.ended): the same never
// rules, then it goes at any age.
// then the leak rules on the same listing (leaks: leakOpts; what the leak pass ties to the ended run goes as
// run-end-orphan, the rest as orphan-sweep).
const runEndKind = (p) => DISPOSABLE.has(String(p.name || '').toLowerCase()) || !!sweepKind(p);
async function runEnd(rec, reason, { list = null, listening = null, skip = new Set(), leaks = true } = {}) {
  try {
    const procs = list || await snapshot();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const trees = Object.values(readTrees().trees).filter((r) => r && r.key !== rec.key);
    const ctx = ruleCtx({ procs, trees });
    const others = ctx.liveRuns, keep = ctx.keep;
    const t = own(rec, procs, keep);   // still provably below the root or a member: started after the last snapshot
    noteDoubts(rec, t.doubts);
    const mine = t.alive;
    const names = runPlaces(rec, others);
    ctx.ended = { rec, mine, names: names || (() => false) };
    const lk = leakOpts(leaks);
    const cands = procs.filter((p) => !skip.has(p.pid) && !keep.has(p.pid) && (mine.has(p.pid) || (!!names && runEndKind(p) && names(at(p)) && orphanedIn(p, byPid, keep))))
      .sort((a, b) => (ms(a.created) || 0) - (ms(b.created) || 0));
    const ports = async () => (ctx.listening ||= listening ? new Map(listening) : await listeningPorts());
    const killed = [], done = new Set(skip);
    if (cands.length) await ports();
    for (const p of cands) {
      if (done.has(p.pid)) continue;
      const sub = belowIn(p, procs);
      for (const q of sub) done.add(q.pid);
      if (leftoverVerdict(sub, ctx).why) continue;
      adopt(rec, sub.filter((q) => mine.has(q.pid)).map((q) => q.pid));   // the tree's own, as above; orphans: the guard decides
      for (const g of await killAll(sub)) { const ofRun = mine.has(g.pid); procKill(rec, g, ofRun ? reason : 'run-end-orphan', ofRun ? 'tree' : 'run-end'); killed.push(g); }
    }
    if (lk) {
      const gone = new Set([...skip, ...killed.map((g) => g.pid)]);
      if (anyLeak(procs, ctx, lk, gone)) await ports();
      const rows = leakRows(procs, ctx, { ...lk, done: gone });
      killed.push(...await killLeakRows(rows, (r) => (r.endedRun ? 'run-end-orphan' : 'orphan-sweep')));
    }
    runEndKilled += killed.length;
    return killed;
  } catch { return []; }
}
// At HQ start: every tree whose HQ process is gone (an HQ restart, a crashed test) is killed.
export async function killStaleTrees({ log = () => {}, list = null } = {}) {
  try {
    if (!WIN) return [];
    const recs = Object.values(readTrees().trees).filter((r) => r.owner?.pid !== process.pid);
    if (!recs.length) return [];
    const procs = list || await snapshot();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const out = [];
    for (const rec of recs) if (!ownerAlive(rec, byPid)) out.push(...await endTree(rec.key, 'hq-restart', { list: procs }));
    if (out.length) log(`proc trees: killed ${out.length} process(es) left from before the restart`);
    return out;
  } catch (e) { log(`proc trees: stale check failed: ${e.message}`); return []; }
}

// ---------- orphan sweep ----------
const servePort = (c) => { const m = String(c || '').match(/hq\.mjs"?\s+(?:serve\b|up\b(?=.*\s--no-open\b))(.*)$/i); if (!m) return null; const n = m[1].trim().split(/\s+/).find((a) => /^\d+$/.test(a)); return n ? Number(n) : LIVE_PORT; };
export function kindOf(p) {
  const n = String(p.name || '').toLowerCase(), c = String(p.commandLine || '');
  if (BROWSERS.has(n)) return /--headless\b/i.test(c) ? 'browser' : null;
  if (n !== 'node.exe') return null;
  if (/mock-claude\.mjs/i.test(c)) return 'mock-claude';
  if (servePort(c) !== null) return 'hq-serve';
  return /\bvite\b/i.test(c) ? 'vite' : 'node';
}
// the processes a run leaves watching a log or waiting on a file: tail with -f, -F or --follow ('tail'), sleep.exe
// ('sleep'), watch.exe or a bash or sh running watch ('watch'), and a bash or sh holding an until loop or a while loop
// with sleep ('loop'); null for anything else
const TAIL_FOLLOW = /(?:^|\s)(?:-[a-z0-9]*f[a-z0-9]*|--follow(?:=\S*)?)(?=\s|$)/i;
const AT_WORD = String.raw`(?:^|[\s;&|({\x60"'])`;
const UNTIL = new RegExp(`${AT_WORD}until\\s`), WHILE = new RegExp(`${AT_WORD}while\\s`), SLEEP = new RegExp(`${AT_WORD}sleep(?:\\.exe)?\\s`);
const DO = /(?:^|[\s;&|("'])do(?=[\s;"']|$)/, WATCH = /(?:^|[;&|({\x60"']|\bdo|\bthen)\s*watch(?:\.exe)?\s/;
export function watcherKind(p) {
  const n = String(p?.name || '').toLowerCase(), c = String(p?.commandLine || '');
  if (n === 'tail.exe') return TAIL_FOLLOW.test(c) ? 'tail' : null;
  if (n === 'sleep.exe') return 'sleep';
  if (n === 'watch.exe') return 'watch';
  if (n !== 'bash.exe' && n !== 'sh.exe') return null;
  if (DO.test(c) && (UNTIL.test(c) || (WHILE.test(c) && SLEEP.test(c)))) return 'loop';
  return WATCH.test(c) ? 'watch' : null;
}
const sweepKind = (p) => kindOf(p) || watcherKind(p);
// A leftover hangs under node, shells, consoles and watchers only, up to a dead parent (or one whose pid was reused
// later). keep: pids that are never leftovers (this process and its ancestors, the live trees).
function orphanedIn(p, byPid, keep) {
  for (let cur = p, i = 0; i < 64; i++) {
    if (keep.has(cur.pid)) return false;
    const up = byPid.get(cur.ppid);
    if (!up) return true;
    const a = ms(up.created), b = ms(cur.created);
    if (Number.isFinite(a) && Number.isFinite(b) && a > b) return true;
    if (keep.has(up.pid) || (!DISPOSABLE.has(up.name.toLowerCase()) && !sweepKind(up))) return false;
    cur = up;
  }
  return false;
}
// p and every listed process below it (each created after its parent)
function belowIn(p, procs) {
  const out = [p];
  for (let i = 0; i < out.length; i++) for (const q of procs) if (q.ppid === out[i].pid && ms(q.created) >= ms(out[i].created) && !out.includes(q)) out.push(q);
  return out;
}
// A root is a folder (its command line names a path inside it) or a prefix ending in * (%TEMP%\hq-*).
function rootTest(root) {
  const star = root.endsWith('*');
  const r = norm(path.resolve(star ? root.slice(0, -1) : root)).replace(/\\$/, '');
  if (star) return (c) => c.includes(r);
  return (c) => c.includes(r + '\\') || c.endsWith(r) || c.includes(r + '"') || c.includes(r + ' ');
}
// The roots this HQ sweeps: the live HQ folder sweeps its worktree root (config.mjs WORKTREE_ROOT, as leaks.mjs
// liveRoots) and %TEMP%\hq-*; a scratch HQ_ENV only itself and its own worktree roots (never a folder holding other
// seats' work, such as the live install's worktree root, worktreeRootOf({ scratch: false })); any other folder nothing.
export function defaultRoots() {
  const lc = (p) => path.resolve(p).toLowerCase();
  const inside = (p, root) => { const a = lc(p), r = lc(root).replace(/\\$/, ''); return a === r || a.startsWith(r + '\\'); };
  if (IS_SCRATCH) {
    // its own: inside HQ_ENV or another %TEMP%\hq-* folder, and never a folder that holds other seats' work
    const shared = [worktreeRootOf({ scratch: false }), REAL_ENV, os.tmpdir(), os.homedir()];
    const scratchy = (p) => inside(p, ENV) || (inside(p, os.tmpdir()) && /^hq-/i.test(path.relative(os.tmpdir(), p).split(/[\\/]/)[0] || ''));
    return [...new Set([ENV, process.env.HQ_WORKTREES, WORKTREE_ROOT].filter(Boolean).map((p) => path.resolve(p))
      .filter((r) => scratchy(r) && path.parse(r).root.toLowerCase() !== r.toLowerCase() && !shared.some((s) => inside(s, r))))];
  }
  if (lc(ENV) !== lc(REAL_ENV)) return [];
  return [WORKTREE_ROOT, path.join(os.tmpdir(), 'hq-*')];
}
// the folders a watcher's command line may name besides the roots: the live HQ folder's tasks folder (part
// outputs and scratch logs) and runtime folder, for watchers only. A scratch HQ_ENV has its own folders in
// defaultRoots already and adds none; any other folder none.
export function defaultWatchRoots() {
  return !IS_SCRATCH && path.resolve(ENV).toLowerCase() === path.resolve(REAL_ENV).toLowerCase() ? [PATHS.tasks, PATHS.runtime] : [];
}
// only the live HQ folder's sweep also takes HQ servers by port, whatever their path; a scratch HQ_ENV never does
// (other seats' scratch servers are none of its business), nor any other folder.
export function defaultServers() {
  return !IS_SCRATCH && path.resolve(ENV).toLowerCase() === path.resolve(REAL_ENV).toLowerCase();
}
// An HQ server's command line, whatever path names hq.mjs (absolute, relative, forward slashes, quoted): `hq.mjs serve
// [port]`, or `hq.mjs up [port]` (with --no-open it serves in that process; without, it is the launcher waiting for one).
// port: the first number after the verb, null when there is none (hq.mjs then serves the default port).
export function hqServer(c) {
  const m = String(c || '').match(/hq\.mjs"?\s+(serve|up)\b(.*)$/i);
  if (!m) return null;
  const n = m[2].trim().split(/\s+/).find((a) => /^\d+$/.test(a));
  return { verb: m[1].toLowerCase(), port: n ? Number(n) : null };
}
export const SERVER_PORTS = [SCRATCH_RANGE.from, SCRATCH_RANGE.to];   // the scratch HQ server ports the sweep matches (never the default port)
// pid -> the TCP ports it listens on (netstat's rows, IPv4 and IPv6; a listening row's foreign address ends in :0); an
// empty map when they cannot be read. The rows come from Get-NetTCPConnection in the reader (ps-reader.mjs
// listenRows, netstat -ano's row format), not from a netstat.exe.
export function parseNetstat(out) {
  const by = new Map();
  for (const line of String(out || '').split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);   // TCP  127.0.0.1:7331  0.0.0.0:0  LISTENING  1234
    if (f[0] !== 'TCP' || f.length < 5 || !/:0$/.test(f[2])) continue;
    const port = Number(f[1].slice(f[1].lastIndexOf(':') + 1)), pid = Number(f[4]);
    if (Number.isInteger(port) && Number.isInteger(pid)) by.set(pid, [...(by.get(pid) || []), port]);
  }
  return by;
}
export function listeningPorts() {
  if (!WIN) return Promise.resolve(new Map());
  return psReader().run(listenRows(), { timeoutMs: LIST_TIMEOUT_MS }).then((r) => (r.error ? new Map() : parseNetstat(r.stdout)), () => new Map());
}
// The sender of a loopback request (peer-proof.mjs): the request came from local port remotePort to this server's
// localPort, so the client's own row has the two the other way round. One Get-NetTCPConnection in the shared reader;
// null when it cannot be read, when no one process holds such an open connection, or elsewhere than Windows.
export const peerRows = (remotePort, localPort) => `@(Get-NetTCPConnection -LocalPort ${Number(remotePort)} -RemotePort ${Number(localPort)} -State Established -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }) -join ' '`;
export function peerPid(remotePort, localPort) {
  if (!WIN || !Number.isInteger(remotePort) || !Number.isInteger(localPort)) return Promise.resolve(null);
  return psReader().run(peerRows(remotePort, localPort), { timeoutMs: LIST_TIMEOUT_MS }).then((r) => {
    const pids = [...new Set(String(r.stdout || '').trim().split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    return r.error || pids.length !== 1 ? null : pids[0];
  }, () => null);
}
// PURE: the recorded run tree pid is in or below (treeMembers: the spare side, its doubts count), or null
export const runTreeOf = (pid, procs, trees) => treeMembers(procs, trees).get(pid) || null;
// run slot, task and part from a worktree path in the command line (<root>\<slot>\<repo>-<task id>-p<n>)
function partOf(c, roots) {
  for (const root of roots) {
    if (root.endsWith('*')) continue;
    const r = norm(path.resolve(root)).replace(/\\$/, '') + '\\';
    const i = c.indexOf(r);
    if (i < 0) continue;
    const [seat, name = ''] = c.slice(i + r.length).split(/[\\"\s]/);
    const m = name.match(/-(\d{8}-\d{4}-[a-z0-9]{4})-p(\d+)$/);
    return { seat: /^slot-\d+$/.test(seat) ? seat : null, task: m?.[1] || null, part: m ? Number(m[2]) : null };
  }
  return { seat: null, task: null, part: null };
}
// the '-' tokens of 4 letters or digits in every folder a star root matches in the command line (<dir>\hq-2dcd-p4: 2dcd)
function suffixesIn(c, roots) {
  const out = new Set();
  for (const root of roots) {
    if (!root.endsWith('*')) continue;
    const pre = norm(path.resolve(root.slice(0, -1)));
    const dir = pre.slice(0, pre.lastIndexOf('\\') + 1);
    for (let i = c.indexOf(pre); i >= 0; i = c.indexOf(pre, i + 1)) {
      for (const t of c.slice(i + dir.length).split(/[\\"\s]/)[0].split('-')) if (/^[a-z0-9]{4}$/.test(t)) out.add(t);
    }
  }
  return out;
}
// the task ids a tasks\<id>\ path in the command line names, with the part of tasks\<id>\parts\<n> when it has one
const TASK_PATH = /(?:^|[\\\s"'=])tasks\\(\d{8}-\d{4}-[a-z0-9]{4})(?:\\parts\\(\d+))?(?![a-z0-9])/g;
const tasksIn = (c) => [...c.matchAll(TASK_PATH)].map((m) => ({ task: m[1], part: m[2] ? Number(m[2]) : null }));
export const SWEEP_MIN_AGE_MS = 20 * 60 * 1000;
export const WATCHER_MIN_AGE_MS = 60 * 60 * 1000;   // a watcher orphan goes only after an hour
const msEnv = (name, dflt) => {
  const v = process.env[name], n = Number(v);
  return v !== undefined && String(v).trim() !== '' && Number.isFinite(n) && n >= 0 ? n : dflt;
};
const sweepMinAge = () => msEnv('HQ_PROC_SWEEP_MIN_AGE_MS', SWEEP_MIN_AGE_MS);
const watcherMinAge = () => msEnv('HQ_PROC_WATCHER_MIN_AGE_MS', WATCHER_MIN_AGE_MS);
const ageText = (t) => (t % 60000 ? `${Math.ceil(t / 1000)} s` : `${t / 60000} min`);
// ---------- the leftover proof rule (the header says the rule) ----------
export const NEVER_PORTS = Object.freeze([...new Set([LIVE_PORT, ...PROTECTED_PORTS])]);   // the default port and the protected ports (ports.mjs)
const NEVER_SET = new Set(NEVER_PORTS);
const NEVER_WORD = new RegExp(`(?:^|[\\s:="'])(?:${NEVER_PORTS.join('|')})(?![0-9])`);   // :7310, --port 7310, =7310
export const UNTIED_MIN_AGE_MS = 6 * 3600 * 1000;
const untiedMinAge = () => msEnv('HQ_PROC_UNTIED_MIN_AGE_MS', UNTIED_MIN_AGE_MS);
const TASK_ID_RE = /\d{8}-\d{4}-[a-z0-9]{4}/;
const TASK_WT_G = /-(\d{8}-\d{4}-[a-z0-9]{4})-p(\d+)(?=[\\/"'\s]|$)/g;   // <repo>-<task id>-p<n>, an HQ task worktree anywhere
const TEST_LINE = /(^|[\\/"\s])tests[\\/][^"\s]+\.mjs\b/i;
const RUNNER_LINE = (c) => /(^|\s)-p(\s|$)/.test(c) && /--output-format\s+stream-json/i.test(c) && /--permission-prompts\s+none/i.test(c);
const inScratchRange = (n) => n >= SERVER_PORTS[0] && n <= SERVER_PORTS[1];
// the 4-to-5-digit numbers a command line names as ports (after a space, ':', '=' or a quote)
const portsNamed = (c) => [...String(c).matchAll(/(?:^|[\s:="'])(\d{4,5})(?![0-9])/g)].map((m) => Number(m[1]));
// <root>\<folder>\<name> under each non-star root: [{ folder, name }]
function worktreeFolders(c, roots) {
  const out = [];
  for (const root of roots) {
    if (root.endsWith('*')) continue;
    const r = norm(path.resolve(root)).replace(/\\$/, '') + '\\';
    for (let i = c.indexOf(r); i >= 0; i = c.indexOf(r, i + 1)) {
      const [folder = '', name = ''] = c.slice(i + r.length).split(/[\\"'\s]/);
      out.push({ folder, name });
    }
  }
  return out;
}
// the task ids a command line ties it to by worktree name: a task id in a worktree folder's name under a root, and
// every <repo>-<task id>-p<n> anywhere
function worktreeTasks(c, roots) {
  const out = new Set();
  for (const { name } of worktreeFolders(c, roots)) { const m = name.match(TASK_ID_RE); if (m) out.add(m[0]); }
  for (const m of c.matchAll(TASK_WT_G)) out.add(m[1]);
  return out;
}
// the run slots whose folder a command line names, only where the worktree name carries no task id (a worktree named
// for a task decides by itself, so a server in a slot's folder is not tied to whatever that slot runs now)
function seatFoldersIn(c, roots) {
  const out = new Set();
  for (const { folder, name } of worktreeFolders(c, roots)) if (/^slot-\d+$/.test(folder) && !TASK_ID_RE.test(name)) out.add(folder);
  return out;
}
// The facts leftoverVerdict reads, from one listing. trees: the tree records (the live ones are the listed runs; all
// give the recorded worktrees); roots: the sweep's roots (non-star: worktree roots; star: %TEMP%\hq-*); hqDirs: more
// folders that are HQ places (the tasks folder, the HQ folder); leases: [{ key, from, to }] of live HQ_PORTS leases;
// rowOf(q), rowEnded(q): the scratch-server rows (none: no rows); dead(q): a record tie found by the caller ('' for
// none: dead tree members and children of a gone HQ server); selfPid: the sweeping server (it and its ancestors are kept; so is
// a live HQ server on the default port and everything below it).
export function ruleCtx({ procs = [], trees = [], roots = [], hqDirs = [], leases = [], listening = null, rowOf = () => null, rowEnded = () => false, dead = () => '', now = Date.now(), selfPid = process.pid } = {}) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const keep = selfAndAncestors(procs, selfPid);
  const liveRuns = [], liveWt = [], allWt = [], liveSeats = new Map(), liveTasks = new Map(), liveIds = new Map();
  const t4 = (rec) => String(rec.task || '').slice(-4).toLowerCase();
  for (const rec of trees) {
    if (!rec) continue;
    if (rec.worktree) allWt.push(norm(path.resolve(rec.worktree)));
    if (!ownerAlive(rec, byPid)) continue;
    liveRuns.push(rec);
    for (const pid of collect(rec, procs, new Set()).keys()) keep.add(pid);
    if (rec.worktree) liveWt.push(norm(path.resolve(rec.worktree)));
    const seat = String(rec.seat || '').toLowerCase(), id = String(rec.task || '').toLowerCase();
    if (seat && !liveSeats.has(seat)) liveSeats.set(seat, rec);
    if (/^[a-z0-9]{4}$/.test(t4(rec)) && !liveTasks.has(t4(rec))) liveTasks.set(t4(rec), rec);
    if (id && !liveIds.has(id)) liveIds.set(id, rec);
  }
  // the HQ servers listed (node.exe): the port its command line names, null when none
  const hq = new Map();
  for (const p of procs) { const s = String(p.name || '').toLowerCase() === 'node.exe' && hqServer(p.commandLine); if (s) hq.set(p.pid, s.port); }
  return {
    procs, byPid, keep, liveRuns, liveWt, allWt, liveSeats, liveTasks, liveIds, hq, roots, tests: roots.map(rootTest),
    hqDirs: hqDirs.filter(Boolean).map((d) => norm(path.resolve(d)).replace(/\\$/, '')), leases, listening, rowOf, rowEnded, dead, now, ended: null,
    minAge: sweepMinAge(), wAge: watcherMinAge(), untiedAge: untiedMinAge(), t4, trees: trees.filter(Boolean),
  };
}
// what HQ place q names ("place"), '' for none
function hqPlace(q, ctx) {
  const c = at(q), raw = String(q.commandLine || '');
  if (ctx.tests.some((t) => t(c)) || ctx.allWt.some((w) => c.includes(w))) return 'a worktree or scratch folder';
  if (worktreeTasks(c, ctx.roots).size || tasksIn(c).length) return 'a Partwise task folder';
  if (ctx.hqDirs.some((d) => c.includes(d + '\\') || c.endsWith(d))) return 'the state folder';
  if (hqServer(raw)) return 'hq.mjs';
  if (/claude/i.test(c) && RUNNER_LINE(raw)) return "Partwise's runner line";
  if ((TEST_LINE.test(c) || /mock-claude\.mjs/i.test(c)) && portsNamed(c).some(inScratchRange)) return 'a Partwise suite on a scratch port';
  return '';
}
// a port of NEVER_PORTS q serves, names or listens on, else 0
function neverPortOf(q, ctx) {
  const s = ctx.hq.has(q.pid) ? (ctx.hq.get(q.pid) ?? LIVE_PORT) : null;
  if (s !== null && NEVER_SET.has(s)) return s;
  const c = at(q);
  if (NEVER_WORD.test(c)) return portsNamed(c).find((n) => NEVER_SET.has(n)) || LIVE_PORT;
  return (ctx.listening?.get(q.pid) || []).find((n) => NEVER_SET.has(n)) || 0;
}
// the live run q names (its seat's folder without a task id, its scratch folder's suffix, tasks\<id>\, a task id in
// a worktree name), else null
function liveRunOf(q, ctx) {
  const c = at(q);
  for (const s of seatFoldersIn(c, ctx.roots)) if (ctx.liveSeats.has(s)) return ctx.liveSeats.get(s);
  for (const t of suffixesIn(c, ctx.roots)) if (ctx.liveTasks.has(t)) return ctx.liveTasks.get(t);
  for (const { task } of tasksIn(c)) if (ctx.liveIds.has(task)) return ctx.liveIds.get(task);
  for (const task of worktreeTasks(c, ctx.roots)) if (ctx.liveIds.has(task)) return ctx.liveIds.get(task);
  return null;
}
// a headless browser process, never the user's own windows: chrome-headless-shell or headless_shell, or chrome,
// msedge, chromium or firefox started with --headless (-headless for firefox)
const HEADLESS_SHELLS = new Set(['chrome-headless-shell.exe', 'headless_shell.exe']);
const HEADLESS_FLAG = new Set(['chrome.exe', 'msedge.exe', 'chromium.exe', 'firefox.exe']);
export function isHeadlessBrowser(p) {
  const n = String(p?.name || '').toLowerCase();
  return HEADLESS_SHELLS.has(n) || (HEADLESS_FLAG.has(n) && /(?:^|[\s"'])--?headless\b/i.test(String(p?.commandLine || '')));
}
// Task: any browser process, headless or not, or a browser driver: browserKind(p) is 'browser'
// (chrome, chromium, chrome-headless-shell, headless_shell, msedge or firefox), 'driver' (chromedriver, msedgedriver,
// geckodriver, or node running Playwright's driver or browser server: run-driver, run-server, launch-server) or null.
// A command line that only names playwright, puppeteer or screenshots is no browser; puppeteer and Playwright for node
// start the browser themselves, and that process counts. browserRuns counts one that is not headless only in or below a
// run's own tree, so the user's windows never count.
const SLOT_BROWSERS = new Set(['chrome.exe', 'chromium.exe', 'chrome-headless-shell.exe', 'headless_shell.exe', 'msedge.exe', 'firefox.exe']);
const SLOT_DRIVERS = new Set(['chromedriver.exe', 'msedgedriver.exe', 'geckodriver.exe']);
const PW_SERVER = /(?:^|[\s"'])(?:run-driver|run-server|launch-server)(?=[\s"']|$)/i;
export function browserKind(p) {
  const n = String(p?.name || '').toLowerCase();
  if (SLOT_BROWSERS.has(n)) return 'browser';
  if (SLOT_DRIVERS.has(n)) return 'driver';
  const c = String(p?.commandLine || '');
  return n === 'node.exe' && /playwright/i.test(c) && PW_SERVER.test(c) ? 'driver' : null;
}
// The live runs running a
// browser now, from one listing: Map tree key -> { rec, pids, names } (names: the process names, lower case). A headless
// browser counts for the live run whose tree it is in or below; else, walking up its live ancestors (itself first), for
// the first one in or below a live tree or naming a live run (liveRunOf: its seat's folder, its scratch folder's suffix,
// tasks\<id>\, a task id in a worktree name), as under Git Bash a run's browser can hang below a dead parent. A
// driver or a browser that is not headless (browserKind) counts only in or below a live run's tree, never by a name.
// A browser tied to no live run counts for none: an orphan, the sweep's to take.
export function browserRuns(procs, { trees = readTreeRecords(), roots = defaultRoots() } = {}) {
  const out = new Map();
  const list = Array.isArray(procs) ? procs : [];
  const browsers = list.filter((p) => isHeadlessBrowser(p) || browserKind(p));
  if (!browsers.length) return out;
  const ctx = ruleCtx({ procs: list, trees, roots });
  const inTree = treeMembers(list, ctx.liveRuns);
  for (const p of browsers) {
    // a driver or a headed browser counts by its own place in a tree only (collect checks the creation times, so a pid
    // reused under the user's long-lived Chrome never ties it to a run); a headless one by its ancestors and names too
    let rec = inTree.get(p.pid) || null;
    if (!rec && isHeadlessBrowser(p)) {
      for (let q = p, seen = new Set(); q && !seen.has(q.pid) && seen.size < 32; q = ctx.byPid.get(q.ppid)) {
        seen.add(q.pid);
        rec = inTree.get(q.pid) || liveRunOf(q, ctx);
        if (rec) break;
      }
    }
    if (!rec) continue;
    const e = out.get(rec.key) || { rec, pids: [], names: [] };
    e.pids.push(p.pid);
    const name = String(p.name || '').toLowerCase();
    if (!e.names.includes(name)) e.names.push(name);
    out.set(rec.key, e);
  }
  return out;
}
// a live lease that q's server port, command line or listening ports fall in: { port, key }, else null
function leaseOf(q, ctx) {
  if (!ctx.leases?.length) return null;
  const ports = new Set(portsNamed(at(q)));
  if (ctx.hq.has(q.pid) && ctx.hq.get(q.pid)) ports.add(ctx.hq.get(q.pid));
  for (const n of ctx.listening?.get(q.pid) || []) ports.add(n);
  for (const n of ports) for (const l of ctx.leases) if (n >= l.from && n <= l.to) return { port: n, key: l.key };
  return null;
}
// tied to a run by what it names (a worktree or scratch root, a recorded worktree, a task folder, an HQ task worktree)
const namesRun = (q, ctx) => { const c = at(q); return ctx.tests.some((t) => t(c)) || ctx.allWt.some((w) => c.includes(w)) || tasksIn(c).length > 0 || worktreeTasks(c, ctx.roots).size > 0; };
// the newest live run recorded before q was created (no creation time: any live run): it could have started q
function startedBefore(q, ctx) {
  const c = ms(q.created);
  let best = null;
  for (const rec of ctx.liveRuns) {
    const r = ms(rec.recordedAt);
    if (Number.isFinite(c) && Number.isFinite(r) && r - ROOT_SLACK_MS > c) continue;
    if (!best || (r || 0) > (ms(best.recordedAt) || 0)) best = rec;
  }
  return best;
}
// The verdict on sub (a candidate first, then everything listed below it, judged as one): { proof } to kill it,
// { why } to spare it. The candidate's own parent chain is the caller's check (orphanedIn).
export function leftoverVerdict(sub, ctx) {
  const p = sub[0], age = (q) => ctx.now - ms(q.created);
  if (sub.some((q) => ctx.keep.has(q.pid))) return { why: 'a live process is below it' };
  for (const q of sub) { const n = neverPortOf(q, ctx); if (n) return { why: `port ${n} is never swept` }; }
  if (sub.some((q) => ctx.liveWt.some((w) => at(q).includes(w)))) return { why: 'it names a live run\'s worktree' };
  // the run that just ended (its run end): what is below it or names its places goes at any age
  if (ctx.ended && sub.some((q) => ctx.ended.mine.has(q.pid) || ctx.ended.names(at(q)))) return { proof: 'left behind by its run' };
  // an HQ server with its row goes by the row; while its part runs it holds everything above it
  for (const q of sub) if (ctx.hq.has(q.pid) && ctx.rowOf(q) && !ctx.rowEnded(q)) return { why: `Partwise server pid ${q.pid} (port ${ctx.hq.get(q.pid) ?? LIVE_PORT}) below it: its row's part still runs` };
  if (ctx.hq.has(p.pid) && ctx.rowOf(p) && ctx.rowEnded(p)) return { proof: 'its scratch-server row names a part that ended or a worktree that is gone' };
  if (!sub.some((q) => hqPlace(q, ctx) || ctx.dead(q))) return { why: 'no proof: it names no Partwise place' };
  for (const q of sub) { const rec = liveRunOf(q, ctx); if (rec) return { why: `live run ${rec.seat || '?'}/${ctx.t4(rec) || '?'}` }; }
  for (const q of sub) { const l = leaseOf(q, ctx); if (l) return { why: `port ${l.port} is leased to ${l.key}` }; }
  const record = sub.map((q) => ctx.dead(q)).find(Boolean);
  if (record) return { proof: record };
  const tied = sub.some((q) => namesRun(q, ctx));
  const watcher = !kindOf(p) && !!watcherKind(p);
  if (!tied) {
    for (const q of sub) { const rec = startedBefore(q, ctx); if (rec) return { why: `live run ${rec.seat || '?'}/${ctx.t4(rec) || '?'} may own it (no path or cwd names its part)` }; }
    if (watcher) return ctx.wAge > 0 && age(p) < ctx.wAge ? { why: `younger than ${ageText(ctx.wAge)}` } : { proof: `a watcher tied to no run, older than every live run and ${ageText(ctx.wAge)}` };
    if (ctx.untiedAge > 0 && sub.some((q) => !(age(q) >= ctx.untiedAge))) return { why: `no proof yet: tied to no run and younger than ${ageText(ctx.untiedAge)}` };
    return { proof: `tied to no run, older than every live run and ${ageText(ctx.untiedAge)}` };
  }
  // a watcher by its own age only (what runs below it, a loop's sleep of a few seconds, does not hold it back)
  if (watcher) return ctx.wAge > 0 && age(p) < ctx.wAge ? { why: `younger than ${ageText(ctx.wAge)}` } : { proof: `a watcher: ${tieText(sub, ctx)}` };
  if (ctx.minAge > 0 && sub.some((q) => age(q) < ctx.minAge)) return { why: `younger than ${ageText(ctx.minAge)}` };
  return { proof: tieText(sub, ctx) };
}
// what a tied sub names, for its proof
function tieText(sub, ctx) {
  for (const q of sub) { const t = [...worktreeTasks(at(q), ctx.roots)][0]; if (t) return `its command line names a Partwise task worktree (task ${t}) whose run ended`; }
  for (const q of sub) { const t = tasksIn(at(q))[0]; if (t) return `its command line names tasks\\${t.task}\\, which has no live run`; }
  return 'its command line names a worktree or scratch folder whose run ended';
}
// live HQ_PORTS leases of this HQ folder (runtime/port-leases.json rows whose pid lives): [{ key, from, to }]
export function liveLeases(file = path.join(PATHS.runtime, 'port-leases.json')) {
  try { return (JSON.parse(fs.readFileSync(file, 'utf8'))?.leases || []).filter((l) => l && Number.isInteger(l.from) && Number.isInteger(l.to) && pidExists(Number(l.pid))).map((l) => ({ key: String(l.key || '?'), from: l.from, to: l.to })); } catch { return []; }
}
// ---------- the leak rules (the header says the rules, leaks.mjs has the kinds and places) ----------
const LEAK_FIRST = new Set(['browser', 'next']);   // kinds the sweep's own candidates would take too: the pass judges them
const WALK_KINDS = new Set(['dev-build']);
const CARGO_NAMES = new Set(['cargo.exe', 'rustc.exe']);
const BROWSER_LIKE = new Set([...BROWSER_NAMES, 'msedgewebview2.exe']);
// leaks: false or undefined -> null (off); true -> this HQ folder's own scope (only processes naming it, the live
// folder too); an object { own, gitKind } (tests)
function leakOpts(leaks) {
  if (!leaks) return null;
  const o = leaks === true ? {} : leaks;
  return { own: o.own || ENV, gitKind: typeof o.gitKind === 'function' ? o.gitKind : gitKindOf };
}
const inScope = (sub, lk) => { const t = folderTest(lk.own || ENV); return sub.some((q) => t(at(q))); };
// what a leftover may hang under on its way up to a dead parent: node, shells, consoles, watchers (orphanedIn) and
// cargo, rustc and dev builds
const walkable = (q) => { const n = String(q.name || '').toLowerCase(); return DISPOSABLE.has(n) || CARGO_NAMES.has(n) || !!sweepKind(q) || WALK_KINDS.has(leakKind(q)); };
// Is p an orphan the leak pass may take (rule: leakRows's rule for p; none or any other rule: the walk below).
// Rule 'browser' asks p's own parent only (the header): gone when it is not listed or was created after p
function leakOrphan(p, byPid, keep, rule = null) {
  if (rule === 'browser') {
    if (keep.has(p.pid)) return false;
    const up = byPid.get(p.ppid);
    if (!up) return true;
    const a = ms(up.created), b = ms(p.created);
    return Number.isFinite(a) && Number.isFinite(b) && a > b;
  }
  for (let cur = p, i = 0; i < 64; i++) {
    if (keep.has(cur.pid)) return false;
    const up = byPid.get(cur.ppid);
    if (!up) return true;
    const a = ms(up.created), b = ms(cur.created);
    if (Number.isFinite(a) && Number.isFinite(b) && a > b) return true;
    if (keep.has(up.pid) || !walkable(up)) return false;
    cur = up;
  }
  return false;
}
// a process the pass may take (cheap; the listening ports are read only when one exists)
const anyLeak = (procs, ctx, lk, done = new Set()) => procs.some((p) => !done.has(p.pid) && !ctx.keep.has(p.pid) && !!leakKind(p));
// a port of NEVER_PORTS q serves, names or listens on, else 0; a browser's only from --remote-debugging-port or a URL
// (its --mojo-platform-channel-handle=<n> and other handle switches are no ports)
const BROWSER_PORT_RE = /--remote-debugging-port=(\d{2,5})(?![0-9])|:\/\/[^\s"'/]*:(\d{2,5})(?![0-9])/gi;
function leakNeverPort(q, ctx) {
  const s = ctx.hq.has(q.pid) ? (ctx.hq.get(q.pid) ?? LIVE_PORT) : null;
  if (s !== null && NEVER_SET.has(s)) return s;
  if (BROWSER_LIKE.has(String(q.name || '').toLowerCase())) {
    for (const m of String(q.commandLine || '').matchAll(BROWSER_PORT_RE)) { const n = Number(m[1] || m[2]); if (NEVER_SET.has(n)) return n; }
  } else {
    const c = at(q);
    if (NEVER_WORD.test(c)) return portsNamed(c).find((n) => NEVER_SET.has(n)) || LIVE_PORT;
  }
  return (ctx.listening?.get(q.pid) || []).find((n) => NEVER_SET.has(n)) || 0;
}
const endedTie = (sub, ctx) => !!ctx.ended && sub.some((q) => ctx.ended.mine.has(q.pid) || ctx.ended.names(at(q)));
const killNow = (reason, more = {}) => ({ action: 'kill', now: true, reason, ...more });
const heldFor = (reason, hold) => ({ action: 'kill', now: false, reason, hold });
const listOnly = (reason) => ({ action: 'list', now: false, reason });
function browserWords(p) {
  const f = browserFlag(p);
  return f === 'a headless shell' ? `a headless browser shell (${p.name})` : /debugging/i.test(f) ? `a browser with a debugging port (${p.name} ${f})` : `a headless browser (${p.name} ${f})`;
}
function listWords(rule, pl) {
  const it = 'a dev build';
  if (pl.kind === 'main') return `${it} under the main checkout ${pl.root}: Partwise lists it and never ends it`;
  if (pl.kind === 'no-path') return `${it} with no full path in its command line: Partwise cannot tell whose it is`;
  return `${it} in ${pl.where}: Partwise cannot tell whose it is`;
}
// The verdict on an orphan p of a leak rule (sub: p and what runs below it, judged as one): null (not this rule's: a
// cargo or Next server naming no fleet place), { never } (not listed), or { action 'kill' | 'list', now, reason, hold?,
// endedRun? } (the header says the rules). o: { gk (memoGit'd gitKind), deadTree, memberAll }
function leakVerdict(p, sub, rule, ctx, o) {
  for (const q of sub) { const n = leakNeverPort(q, ctx); if (n) return { never: `port ${n} is never swept` }; }
  const kept = sub.find((q) => ctx.keep.has(q.pid));
  const keptWhy = kept ? `pid ${kept.pid} (${kept.name}) below it is a live run's` : '';
  if (rule === 'browser') return kept ? heldFor(`${browserWords(p)} whose parent is gone`, keptWhy) : killNow(`${browserWords(p)} whose parent is gone`, { endedRun: endedTie(sub, ctx) });
  let reason;
  if (rule === 'dev-build') {
    const pl = placeOf(exePath(p), rule, { gitKind: o.gk });
    if (pl.kind === 'installed') return { never: 'an installed app' };
    if (!FLEET_PLACES.has(pl.kind)) return listOnly(listWords(rule, pl));
    reason = `a dev build in ${pl.where} whose parent is gone`;
  } else {
    const f = sub.map((q) => fleetNamed(q, { roots: ctx.roots, allWt: ctx.allWt, gitKind: o.gk })).find(Boolean);
    if (!f) return null;
    reason = rule === 'cargo' ? `${p.name === 'rustc.exe' ? 'rustc' : 'cargo'} building in ${f} whose parent is gone` : `a Next.js server from ${f} whose parent is gone`;
  }
  // every kind but browsers: the live-run spares, then the 20-minute floor unless a record ties it to an ended run
  if (kept) return heldFor(reason, keptWhy);
  if (sub.some((q) => ctx.liveWt.some((w) => at(q).includes(w)))) return heldFor(reason, "it names a live run's worktree; it goes at that run's end");
  for (const q of sub) { const rec = liveRunOf(q, ctx); if (rec) return heldFor(reason, `it names live run ${rec.seat || '?'}/${ctx.t4(rec) || '?'}'s folders; it goes at that run's end`); }
  for (const q of sub) { const l = leaseOf(q, ctx); if (l) return heldFor(reason, `port ${l.port} is leased to ${l.key}`); }
  if (endedTie(sub, ctx)) return killNow(`${reason}; its run ended`, { endedRun: true });
  const d = sub.find((q) => o.deadTree().has(q.pid));
  if (d) return killNow(`${reason}; pid ${d.pid} is in a run whose Partwise server is gone`);
  if (ctx.minAge > 0 && sub.some((q) => ctx.now - ms(q.created) < ctx.minAge)) return heldFor(reason, `younger than ${ageText(ctx.minAge)}`);
  return killNow(reason);
}
// the run a row is tied to, when known: { seat, task, part } (or { t4, part } from a scratch folder alone)
function leakTie(sub, ctx, o) {
  const meta = (rec, part = rec?.part) => {
    const n = part === null || part === undefined || part === '' ? NaN : Number(part);
    return { seat: rec?.seat || null, task: typeof rec?.task === 'string' && rec.task && rec.task !== 'none' ? rec.task : null, part: Number.isInteger(n) ? n : null };
  };
  if (endedTie(sub, ctx)) return { ...meta(ctx.ended.rec), role: ctx.ended.rec.role || null };
  for (const q of sub) { const rec = o.memberAll().get(q.pid); if (rec) return meta(rec); }
  for (const q of sub) { const rec = liveRunOf(q, ctx); if (rec) return meta(rec); }
  for (const q of sub) { const t = partOf(at(q), ctx.roots); if (t.task) return t; }
  for (const q of sub) { const t = tasksIn(at(q))[0]; if (t) return { seat: null, task: t.task, part: t.part }; }
  for (const q of sub) {
    const s = scratchTie(at(q));
    if (!s) continue;
    const rec = ctx.trees.find((r) => ctx.t4(r) === s.t4);
    return rec ? { ...meta(rec), part: s.part } : { seat: null, task: null, t4: s.t4, part: s.part };
  }
  return null;
}
// The pass over one listing: one row per orphan a leak rule matches, oldest first, what runs below a row taken with it:
// { p, sub, rule, action, now, reason, hold, endedRun, tie }. done: pids already taken (killed this sweep).
function leakRows(procs, ctx, { own = ENV, gitKind = gitKindOf, done = new Set() } = {}) {
  const lk = { own };
  const o = { gk: memoGit(gitKind) };
  let dt = null, ma = null;
  o.deadTree = () => (dt ||= treeMembers(procs, ctx.trees.filter((r) => !ownerAlive(r, ctx.byPid))));
  o.memberAll = () => (ma ||= treeMembers(procs, ctx.trees));
  const seen = new Set(done), rows = [];
  for (const p of [...procs].sort((a, b) => (ms(a.created) || 0) - (ms(b.created) || 0))) {
    if (seen.has(p.pid) || ctx.keep.has(p.pid)) continue;
    const rule = leakKind(p);
    if (!rule || NEVER_NAMES.has(String(p.name || '').toLowerCase())) continue;
    if (!leakOrphan(p, ctx.byPid, ctx.keep, rule)) continue;
    const sub = belowIn(p, procs).filter((q) => !seen.has(q.pid));
    if (!inScope(sub, lk)) continue;
    const v = leakVerdict(p, sub, rule, ctx, o);
    if (!v) continue;   // not this rule's: what runs below it is judged on its own
    for (const q of sub) seen.add(q.pid);
    if (v.never) continue;
    rows.push({ p, sub, rule, ...v, tie: leakTie(sub, ctx, o) });
  }
  return rows;
}
// Kill the rows the pass would kill now, each with what runs below it (killAll), one proc-kill line each (events: false,
// none) with reasonOf(row) and the row's rule. Each such row gets gone (its process is no longer there). -> the
// processes now gone that this call ended
async function killLeakRows(rows, reasonOf, { events = true } = {}) {
  const now = rows.filter((r) => r.now);
  const killed = [];
  for (const r of now) for (const g of await killAll(r.sub)) { if (events) procKill(r.tie || {}, g, reasonOf(r), r.rule); killed.push(g); }
  for (const r of now) r.gone = !pidExists(r.p.pid);
  return killed;
}
// `hq leaks` (leaks.mjs leaksCommand): the pass over one listing (list: a test's) on the processes that name own (this
// HQ folder's own scope; trees, leases and roots as the caller read them), the live HQ server on the default port (or with no port) and
// what runs below it kept. -> { rows, procs }
export async function leakReport({ list = null, trees = [], leases = [], listening = null, roots = [], gitKind = gitKindOf, own = ENV, now = Date.now(), selfPid = process.pid } = {}) {
  const procs = list || await snapshot();
  const ctx = ruleCtx({ procs, trees, roots, leases, now, selfPid });
  for (const [pid, port] of ctx.hq) if (port === null || port === LIVE_PORT) ctx.keep.add(pid);
  const lk = { own, gitKind };
  if (anyLeak(procs, ctx, lk)) ctx.listening = listening ? new Map(listening) : await listeningPorts();
  return { rows: leakRows(procs, ctx, lk), procs };
}
// what the sweep would kill now of a leakReport, through safe-kill (killAll); reason 'hq-leaks' -> the processes gone
export const killLeaks = (report, { reason = 'hq-leaks', events = true } = {}) => killLeakRows(Array.isArray(report?.rows) ? report.rows : [], () => reason, { events });

const SPARED = new Set();   // `${pid}:${created}` of every process the sweep spared and logged, while it stays listed
// One sweep. roots is required: tests pass their own scratch folder; HQ passes defaultRoots (startSweep).
// servers: also HQ servers on SERVER_PORTS outside the roots (HQ passes defaultServers); listening: pid -> ports
// (tests; else netstat, run only when a server's command line names no port). rows: the scratch-server rows (tests;
// else runtime/scratch-servers.json, pruned), and stale(row), true when its part ended or its worktree is gone (tests;
// else scratch-servers.mjs staleServers). watchRoots: more roots for watchers only (HQ passes defaultWatchRoots).
// leases, the live HQ_PORTS leases (tests; else runtime/port-leases.json); every candidate goes through
// leftoverVerdict, and a row-less HQ server on SERVER_PORTS below a dead parent is a candidate too (servers on).
// leaks (false: off, the default of a direct call; true: leakOpts for this HQ folder; an object for tests) runs
// the leak rules after the candidates above on the same listing, and a browser or a Next server the pass judges is
// left to it; report: an object that gets leaks, the pass's rows.
export async function sweepOrphans({ roots, watchRoots = [], log = () => {}, list = null, servers = false, listening = null, rows = null, stale = null, leases = null, leaks = false, report = null } = {}) {
  if (!Array.isArray(roots) || !roots.length) throw new Error('sweepOrphans needs explicit roots');
  if (!WIN) return [];
  const procs = list || await snapshot();
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const tests = roots.map(rootTest), wtests = [...roots, ...(Array.isArray(watchRoots) ? watchRoots : [])].map(rootTest);
  // the port of every HQ server listed (node.exe): its command line's; else from netstat the default port when its pid
  // listens there, else its in-range port; else the default port (hq.mjs serves that when it is given none)
  const inRange = inScratchRange;
  const hq = new Map();
  for (const p of procs) { const s = String(p.name || '').toLowerCase() === 'node.exe' && hqServer(p.commandLine); if (s) hq.set(p.pid, s.port); }
  let ports = listening ? new Map(listening) : null;
  if (servers && [...hq.values()].includes(null)) {
    ports ||= await listeningPorts();
    for (const [pid, n] of hq) if (n === null) { const ls = ports.get(pid) || []; hq.set(pid, ls.includes(LIVE_PORT) ? LIVE_PORT : ls.find(inRange) ?? null); }
  }
  for (const [pid, n] of hq) if (n === null) hq.set(pid, LIVE_PORT);
  // an HQ server with a row goes by its row: same pid and port, written after the process was created, its
  // part ended or its worktree gone, the port not protected, not a live run's worktree; servers off: no HQ server goes
  const fromFile = rows === null;
  const recs = !servers ? [] : fromFile ? pruneServers() : rows;
  const isStale = stale || ((r) => staleServers({ rows: [r] }).length > 0);
  const rowOf = (q) => {
    const r = recs.find((x) => x && x.pid === q.pid && Number(x.port) === hq.get(q.pid));
    const c = ms(q.created), s = ms(r?.startedAt);
    return r && !(Number.isFinite(c) && Number.isFinite(s) && c > s + ROW_SLACK_MS) ? r : null;
  };
  // the watch roots (the live HQ folder's tasks and runtime folders) are HQ places too: a watcher naming only them is
  // tied to no run (older than every live run)
  const ctx = ruleCtx({ procs, trees: Object.values(readTrees().trees), roots, hqDirs: Array.isArray(watchRoots) ? watchRoots : [], leases: leases ?? liveLeases(), listening: ports, rowOf });
  ctx.hq = hq;
  // a live HQ server on the default port owns what runs below it, as this process does
  for (const [pid, port] of hq) if (port === LIVE_PORT) ctx.keep.add(pid);
  const keep = ctx.keep, liveWt = ctx.liveWt;
  const endedServer = (q) => {
    const r = hq.has(q.pid) && rowOf(q), port = hq.get(q.pid);
    if (!r || NEVER_SET.has(port)) return false;
    if (r.worktree && liveWt.includes(norm(path.resolve(r.worktree)))) return false;
    return isStale(r);
  };
  ctx.rowEnded = endedServer;
  const listed = new Set(procs.map((p) => `${p.pid}:${p.created}`));
  for (const k of SPARED) if (!listed.has(k)) SPARED.delete(k);
  const lk = leakOpts(leaks);
  const toPass = (p) => !!lk && LEAK_FIRST.has(leakKind(p)) && inScope(belowIn(p, procs), lk);   // to the leak pass
  // under the roots; a watcher under the roots or the watch roots; an HQ server on SERVER_PORTS, wherever it runs:
  // with a row by the row, without one below a dead parent; the default port and every port outside SERVER_PORTS or in
  // NEVER_PORTS never
  const orphans = procs.filter((p) => {
    if (toPass(p)) return false;
    const port = hq.get(p.pid);
    if (port !== undefined) {
      if (!servers || !inRange(port) || NEVER_SET.has(port) || keep.has(p.pid)) return false;
      return rowOf(p) ? endedServer(p) : orphanedIn(p, byPid, keep);
    }
    if (kindOf(p)) { if (!tests.some((t) => t(norm(p.commandLine)))) return false; }
    else if (!watcherKind(p) || !wtests.some((t) => t(at(p)))) return false;
    return !liveWt.some((w) => at(p).includes(w)) && orphanedIn(p, byPid, keep);
  }).sort((a, b) => (ms(a.created) || 0) - (ms(b.created) || 0));
  const killed = [], done = new Set();
  for (const p of orphans) {
    if (done.has(p.pid)) continue;
    const sub = belowIn(p, procs);
    const v = leftoverVerdict(sub, ctx);
    if (v.why) {
      for (const q of sub) done.add(q.pid);   // nothing below a spared leftover goes on its own either
      const k = `${p.pid}:${p.created}`;
      if (!SPARED.has(k)) { SPARED.add(k); log(`proc sweep: spared pid ${p.pid}, ${v.why}`); }
      continue;
    }
    const row = hq.has(p.pid) ? rowOf(p) : null;   // a recorded server's event names its row's task and part
    const meta = row ? { ...partOf(at(p), roots), task: row.task, part: row.part } : partOf(at(p), roots);
    if (!meta.task) { const t = tasksIn(at(p))[0]; if (t) Object.assign(meta, t); }   // a watcher on tasks\<id>\parts\<n>
    if (!meta.task) { const t = [...worktreeTasks(at(p), roots)][0]; if (t) meta.task = t; }   // a task id in a worktree folder's name
    for (const g of await killAll(sub)) if (!done.has(g.pid)) { done.add(g.pid); procKill(meta, g, 'orphan-sweep', 'leftover'); killed.push(g); }
    if (pidExists(p.pid)) log(`proc sweep: pid ${p.pid} (${what(p) || p.name}) not killed${scratchGuardInstalled() ? ' (scratch guard)' : ''}`);
    else if (row && fromFile) { try { removeServer(p.pid); } catch {} }   // killed from outside: its exit hook never ran
  }
  if (lk) {   // the leak rules on the same listing
    const gone = new Set(killed.map((g) => g.pid));
    if (anyLeak(procs, ctx, lk, gone)) { ports ||= await listeningPorts(); ctx.listening = ports; }
    const out = leakRows(procs, ctx, { ...lk, done: gone });
    killed.push(...await killLeakRows(out, () => 'orphan-sweep'));
    for (const r of out) if (r.now && pidExists(r.p.pid)) log(`proc sweep: pid ${r.p.pid} (${r.p.name}, rule ${r.rule}) not killed${scratchGuardInstalled() ? ' (scratch guard)' : ''}`);
    if (report && typeof report === 'object') report.leaks = out;
  }
  return killed;
}
// one sweep as the timer runs it (options as sweepOrphans): exactly one log line with its count, also at 0
// (`proc sweep: killed 3 (2 watchers)`), its result in runtime/proc-sweep.json {at, killed, watchers, runEndKilled}
// (GET /api/v2/health procSweep; runEndKilled: what run ends killed since the sweep before), then the memory cache
// dropped, so the RAM gate's next reading comes after the sweep. Throws what sweepOrphans throws.
// the record adds leftovers, the leak pass's rows the sweep did not end (what hq leaks lists after it: held for
// now, list only, or a kill that did not take), and listOnly, those of them HQ never ends by itself; both null when the
// sweep ran without the leak rules (opts.leaks off).
const sweepFile = () => path.join(PATHS.runtime, 'proc-sweep.json');
export async function sweepOnce(opts = {}) {
  const report = {};
  const killed = await sweepOrphans({ ...opts, report });
  const watchers = killed.filter((p) => watcherKind(p)).length;
  const gone = new Set(killed.map((p) => p.pid));
  const left = Array.isArray(report.leaks) ? report.leaks.filter((r) => !gone.has(r.p.pid) && !r.gone) : null;
  const rec = { at: new Date().toISOString(), killed: killed.length, watchers, runEndKilled, leftovers: left ? left.length : null, listOnly: left ? left.filter((r) => r.action === 'list').length : null };
  runEndKilled = 0;
  (opts.log || (() => {}))(`proc sweep: killed ${killed.length} (${watchers} watcher${watchers === 1 ? '' : 's'})`);
  writeJson(sweepFile(), rec);
  try { invalidateMemory(); } catch {}
  return rec;
}
let sweepTimer = null, sweeping = false;
// The sweep every 5 minutes (HQ_PROC_SWEEP_MS: tests), unref'd. Started once by hq.mjs serve, with the leak
// rules (leaks, default on: only the processes naming this HQ folder, the live one too).
export function startSweep({ log = () => {}, roots = defaultRoots(), watchRoots = defaultWatchRoots(), servers = defaultServers(), leaks = true, intervalMs = Number(process.env.HQ_PROC_SWEEP_MS) || SWEEP_MS } = {}) {
  if (!WIN || sweepTimer) return sweepTimer;
  if (!roots.length) { log('proc sweep: off (no roots for this state folder)'); return null; }
  log(`proc sweep: every ${Math.round(Math.max(1000, intervalMs) / 1000)} s over ${roots.join(' | ')}`);
  if (servers) log(`proc sweep: also hq.mjs serve and up on ports ${SERVER_PORTS[0]} to ${SERVER_PORTS[1]} with a scratch-server row whose part ended or worktree is gone, and row-less ones below a dead parent by the leftover proof rule: tied to an ended run, or tied to none, older than every live run and ${ageText(untiedMinAge())}`);
  log(`proc sweep: watchers (tail -f, sleep, watch, until and while-sleep loops) go after ${ageText(watcherMinAge())}, under the roots${watchRoots.length ? ` and ${watchRoots.join(' | ')}` : ''}`);
  const lk = leakOpts(leaks);
  if (lk) log(`proc sweep: leak rules only on processes naming ${lk.own}: orphaned headless browsers at any age; dev builds, cargo and rustc and Next servers of the fleet after ${ageText(sweepMinAge())}`);
  sweepTimer = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try { await sweepOnce({ roots, watchRoots, log, servers, leaks }); }
    catch (e) { log(`proc sweep failed: ${e.message}`); }
    finally { sweeping = false; }
  }, Math.max(1000, intervalMs));
  sweepTimer.unref?.();
  return sweepTimer;
}
export function stopSweep() { if (sweepTimer) clearInterval(sweepTimer); sweepTimer = null; }
