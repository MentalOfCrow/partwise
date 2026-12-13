// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The partwise command: init, doctor, start, stop, pause, resume, task, reserve and help, built on the libraries
// as they are. bin/partwise.mjs runs main(process.argv.slice(2)) and sets the exit code from what it returns.
//
//   main(argv, io)      -> Promise of the exit code: 0 done, 1 refused or failed. io: { out(line), err(line) }, by default
//                          console.log and console.error. Any verb with --help or -h prints the usage instead.
//   init(args, io)      makes the state folder (config.mjs ENV) and copies config/partwise.example.json to the user config
//                       when that file is missing; it never overwrites. With a scratch HQ_ENV both land inside that
//                       folder: the copy goes to <HQ_ENV>/config/partwise.local.json (userConfigFile), so a test never
//                       writes into the repo. (A scratch HQ_ENV runs on the defaults, so that copy is never read.)
//   doctor(args, io)    versions only, one line each: Node against engines.node of package.json (satisfies), git
//                       --version, and the Claude Code CLI's --version (findCli: HQ_CLAUDE_EXE when set, a .mjs, .js or
//                       .cjs file run with node; else config.mjs CLAUDE_EXE when that file is there; else claude on PATH).
//                       Exit 1 when one is missing or too old. Then one line on signing in with your own account. It reads
//                       package.json and looks for the CLI file, nothing else: no credential, token, settings or env file
//                       (tests/server/cli.mjs traces its fs calls).
//   start(args, io)     [--port N]: default tools/lib/ports.mjs HQ_SERVER_PORT; a scratch HQ_ENV must name another
//                       port. In this order:
//                         1. the guard entry's installCheck({ root, stateDir }) (tools/lib/guard-installed.mjs); when it
//                            fails, start refuses with its one-line reason (fail closed) and nothing starts;
//                         2. the record: a server it names that still runs refuses (one server per state folder); a stale
//                            record is cleared; a table that cannot be read refuses;
//                         3. a port that already answers refuses;
//                         4. node tools/hq.mjs serve <port> starts through PowerShell Start-Process: a hidden console
//                            window, not detached (a console-less server makes Windows build a console for every git
//                            call; the note in tools/hq.mjs start), and outside this process's job, so it outlives this
//                            command. Its stdout and stderr go to LOG_NAME and ERR_LOG_NAME in <state>/runtime/, fresh at
//                            each start. Its env is serverEnv(): on the user's own state folder it dispatches on the
//                            port it was given, not only on the default one. The time right before the spawn is kept
//                            as spawnedAt;
//                         5. GET /health must answer "partwise ok" within HEALTH_WAIT_MS, else the server it started is stopped
//                            again (undoStart) and the last log lines are shown;
//                         6. the record (RECORD_NAME in <state>/runtime/): { pid, port, startedAt, image, commandLine, ... }
//                            from one read of the process table (creation time in ms, as safe-kill.mjs reads it), and only
//                            when that row is the server this start spawned (isOurServer: node running tools/hq.mjs serve
//                            <port>, created no earlier than spawnedAt). The pid gone by then, or another process now (the
//                            server died right after /health and a stranger got its pid): no record, nothing stopped, one
//                            line, exit 1. A table that cannot be read: no record, then undoStart;
//                         7. the URL, then the run slots (slots.mjs poolSize) and the daily caps (budget.mjs spendSettings).
//                       Windows only, as safe-kill.mjs is: stop needs the process table to prove a pid is still ours.
//                       undoStart(pid, io, { port, spawnedAt }) stops that server through safe-kill only when one table
//                       read shows the pid is still it (isOurServer); a pid gone or another process now: nothing killed,
//                       one line, and a record naming that pid is cleared.
//   stop(args, io)      stops only the server the record names, with its own child processes. One table read: the pid
//                       must still show the recorded creation time, image and command line, and that row must still be
//                       the Partwise server (isOurServer: node running tools/hq.mjs serve <the recorded port>); then
//                       safe-kill.mjs stopSync with tree, which checks the creation time and image again on its own read
//                       and kills the tree leaves first, each by its own pid. No record: nothing to stop, exit 0. The pid
//                       gone, another process now or a row that is not the Partwise server: nothing touched, the stale
//                       record cleared, one line, exit 0 (nothing this state folder started is left to stop). A table
//                       that cannot be read, a record that cannot be read or a kill that fails: exit 1, and the record
//                       stays. After the kill the pid counts as gone once its row is no longer that server. Never the
//                       port's listener, never a name match.
//   pause(args, io), resume(args, io)   tools/lib/pause.mjs setPaused({ on, by: 'cli' }) on the state folder (no server
//                       needed), then readPaused and one line on what the dispatcher does with runs already going. A
//                       spend hold (budget.mjs) still holds after a resume, and resume says so.
//   Inside a run: stop, pause and resume refuse first, with one stderr line and exit 1, while any of
//                       RUN_MARKERS holds a value: the hook-context variables runner.mjs workerEnv gives every run
//                       (HQ_KIND headless, HQ_SEAT, HQ_TASK, HQ_PART, HQ_ROLE, HQ_WORKTREE, HQ_OUTPUTS) and the run
//                       folder run-env.mjs adds (HQ_RUN_ENV_DIR). The user's own shell has none of them.
//   task(args, io)      "<brief>" [--project <id>]: POST /api/tasks { text, mode: 'fleet', project } to the server the
//                       record names, with an Origin header plus the per-start
//                       X-HQ-Token from the token.<port> file the server writes in the runtime folder of the state folder.
//                       That file is read once, only from the state folder this command was pointed at, and is never
//                       printed or logged; the plain token file (no port) of a live state folder is never read. GET
//                       /health must answer "partwise ok" first. Prints the new task id. No server: one line, exit 1. An error
//                       answer: the server's error in one line, exit 1.
//                       task list (or no text): the tasks of the state folder through task-index.mjs, read only.
//   reserve(args, io)   [<id>] [--floors <days>:<percent>,...|none] [--margin N] [--stale N] [--reserve on|off] [--last-resort on|off]
//                       [--override <task>/<part>]: the weekly reserve (weekly-reserve.mjs reserveCli). No flag reads it:
//                       the setting, the week left, today's floor and the next change, held or open. A flag writes
//                       straight to the state folder's runtime/hq-config.json (only that id's reserve and lastResort keys)
//                       or, with --override, to that part's status.json; no server needed. A write refuses inside a run
//                       (RUN_MARKERS); a read does not.
//   help(args, io)      the usage text. An unknown verb gets it too, on stderr, with exit 1.
// Exported for tests: satisfies(version, range), userConfigFile(), recordFile(), readRecord(), serverEnv(env, o), RECORD_NAME, LOG_NAME,
// ERR_LOG_NAME, DEFAULT_PORT, RUN_MARKERS, and _internals: isOurServer, parseRow, winArgv, winArg, undoStart, SPAWN_SLACK_MS and the
// test seam setSys and resetSys (see "the test seam" below).
// Imports config.mjs and ports.mjs at load; every other library is loaded by the verb that needs it, so doctor and help
// load no more than those two.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CODE_ROOT, ENV, IS_SCRATCH, CONFIG_FILE, CONFIG_EXAMPLE, CLAUDE_EXE } from './config.mjs';
import { HQ_SERVER_PORT } from './ports.mjs';

export const DEFAULT_PORT = HQ_SERVER_PORT;
export const RECORD_NAME = 'partwise-server.json';
export const LOG_NAME = 'partwise-server.log';
export const ERR_LOG_NAME = 'partwise-server.err.log';
const HANDOFF_NAME = 'partwise-start.txt';
export const HEALTH_WAIT_MS = 90 * 1000;
export const STOP_WAIT_MS = 15 * 1000;
const VERSION_MS = 20 * 1000;
const PS_MS = 60 * 1000;
const HQ_MJS = path.join(CODE_ROOT, 'tools', 'hq.mjs');
// the server's arguments after node: start spawns them, isOurServer looks for them
const serverArgs = (port, entry = HQ_MJS) => [entry, 'serve', String(port)];
// safe-kill.mjs SLACK_MS: the kernel stamps a creation time from its clock tick, up to 15.6 ms behind Date.now
const SPAWN_SLACK_MS = 50;
const WIN = process.platform === 'win32';
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const okPid = (n) => Number.isInteger(n) && n > 4;
const okPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : 'unknown');
const runtimeDir = () => path.join(ENV, 'runtime');
const rel = (p) => path.relative(ENV, p).split(path.sep).join('/');
export const recordFile = () => path.join(runtimeDir(), RECORD_NAME);
// the user config: config/partwise.local.json next to the code, or inside a scratch HQ_ENV
export const userConfigFile = () => (IS_SCRATCH ? path.join(ENV, 'config', path.basename(CONFIG_FILE)) : CONFIG_FILE);
const defaultIo = { out: (s) => console.log(s), err: (s) => console.error(s) };

// ---------- arguments ----------
// { pos, opts, errors }: --name value or --name=value for the names in values; "--" ends the options
function parseArgs(args, values = []) {
  const pos = [], opts = {}, errors = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--') { pos.push(...args.slice(i + 1).map(String)); break; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (!values.includes(name)) { errors.push(`${name} is not an option here`); continue; }
    const v = eq > 0 ? a.slice(eq + 1) : args[++i];
    if (v === undefined || String(v) === '') { errors.push(`${name} needs a value`); continue; }
    opts[name.slice(2)] = String(v);
  }
  return { pos, opts, errors };
}

// ---------- versions ----------
const VER_RE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/;
const parseVer = (s) => { const m = String(s ?? '').trim().match(VER_RE); return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null; };
const cmpVer = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
// true or false when version meets an engines range (sets joined by ||, comparators >=, >, <=, <, =, ^ and ~ on x.y.z);
// null when either cannot be read
export function satisfies(version, range) {
  const v = parseVer(version);
  if (!v || typeof range !== 'string' || !range.trim()) return null;
  let any = false;
  for (const set of range.split('||')) {
    const comps = set.trim().split(/\s+/).filter(Boolean);
    if (!comps.length) return null;
    let all = true;
    for (const c of comps) {
      const m = c.match(/^(>=|<=|>|<|=|\^|~)?(v?\d+(?:\.\d+){0,2})$/);
      if (!m) return null;
      const op = m[1] || '=', w = parseVer(m[2]), d = cmpVer(v, w);
      let pass;
      if (op === '>=') pass = d >= 0;
      else if (op === '>') pass = d > 0;
      else if (op === '<=') pass = d <= 0;
      else if (op === '<') pass = d < 0;
      else if (op === '^') pass = d >= 0 && (w[0] > 0 ? v[0] === w[0] : w[1] > 0 ? v[0] === 0 && v[1] === w[1] : v[0] === 0 && v[1] === 0 && v[2] === w[2]);
      else if (op === '~') pass = d >= 0 && v[0] === w[0] && v[1] === w[1];
      else pass = d === 0;
      if (!pass) { all = false; break; }
    }
    if (all) any = true;
  }
  return any;
}

// the first line of a --version answer that holds a version (a JSON line is no version line)
function runVersion({ cmd, args, shell = false }) {
  let r;
  try { r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: VERSION_MS, shell, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 20 }); }
  catch (e) { return { ok: false, why: oneLine(e?.code || e?.message || e) }; }
  if (r.error) return { ok: false, why: r.error.code === 'ENOENT' ? 'not found' : r.error.code === 'ETIMEDOUT' ? `no answer within ${VERSION_MS / 1000} s` : oneLine(r.error.code || r.error.message) };
  const lines = `${r.stdout || ''}\n${r.stderr || ''}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => !l.startsWith('{') && /\d+\.\d+/.test(l));
  if (!line) return { ok: false, why: r.status === 0 ? 'it answered, but with no version line' : `it exited ${r.status ?? r.signal} with no version line` };
  return { ok: true, version: oneLine(line).slice(0, 100) };
}

// how to run a CLI file's --version: a script with node, a .cmd or .bat through the shell, anything else as it is
function versionRun(file) {
  const ext = path.extname(file).toLowerCase();
  if (['.mjs', '.js', '.cjs'].includes(ext)) return { cmd: process.execPath, args: [file, '--version'] };
  if (WIN && ['.cmd', '.bat'].includes(ext)) return { cmd: `"${file}" --version`, args: [], shell: true };
  return { cmd: file, args: ['--version'] };
}
function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function onPath(name, env = process.env) {
  const dirs = String(env.PATH || '').split(path.delimiter).map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const exts = WIN ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  for (const d of dirs) for (const e of exts) { const f = path.join(d, name + e); if (isFile(f)) return f; }
  return null;
}
// { file, from } or { missing }
function findCli(env = process.env) {
  const set = String(env.HQ_CLAUDE_EXE || '').trim();
  if (set) return isFile(set) ? { file: path.resolve(set), from: 'HQ_CLAUDE_EXE' } : { missing: `HQ_CLAUDE_EXE names ${set}, and there is no file there` };
  if (isFile(CLAUDE_EXE)) return { file: CLAUDE_EXE, from: 'the default install folder' };
  const p = onPath('claude', env);
  return p ? { file: p, from: 'PATH' } : { missing: 'not in the default install folder and not on PATH' };
}

// ---------- the process table (Windows) ----------
let psExe = null;
async function powershell() {
  if (!psExe) psExe = (await import('./ps-reader.mjs')).PS_EXE;
  return psExe;
}
// a PowerShell single-quoted string (the curly single quotes, U+2018 to U+201B, count as quotes there too)
const PS_QUOTES = new RegExp(`['${String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b)}]`, 'g');
const psq = (s) => `'${String(s).replace(PS_QUOTES, (q) => q + q)}'`;
const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');
// one Windows command-line argument, quoted the way node.exe reads its argv back
function winArg(a) {
  const s = String(a);
  if (s !== '' && !/[\s"]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}
// the one-pid read behind readRow (sys.queryRow): { text }, PowerShell's answer ('ROW <json>' or 'NONE', see parseRow),
// or { error }. The creation time is the expression tools/lib/safe-kill.mjs tableScript uses, so both reads give the
// same milliseconds.
async function queryRow(pid) {
  const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    + `$x = @(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine); `
    + "if ($x.Count -eq 0) { 'NONE' } else { $p = $x[0]; $c = if ($p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } else { -1 }; "
    + "'ROW ' + (@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; name = [string]$p.Name; created = [long]$c; cmd = [string]$p.CommandLine } | ConvertTo-Json -Compress) }";
  const r = spawnSync(await powershell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)], { encoding: 'utf8', windowsHide: true, timeout: PS_MS, maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) return { error: r.error.code === 'ETIMEDOUT' ? `the process table read took over ${PS_MS / 1000} s` : oneLine(r.error.code || r.error.message) };
  if (r.status !== 0) return { error: `the process table read failed (powershell exit ${r.status})` };
  return { text: String(r.stdout || '') };
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// one process-table answer for one pid -> { row: { pid, ppid, startedAt, image, commandLine } }, { row: null } when the
// pid is not there, or { error }. PURE.
//   'win32'          queryRow's PowerShell answer: a line 'ROW <json>' ({ pid, ppid, name, created, cmd }, created -1
//                    when unknown) or 'NONE'; the image in lower case
//   any other value  ps -o pid=,ppid=,lstart=,comm=,args= -p <pid> under LC_ALL=C: no line when the pid is not there,
//                    else "<pid> <ppid> <weekday> <month> <day> <hh:mm:ss> <year> <comm> <args>"; lstart is local time
//                    in whole seconds, comm one word (Linux). start and stop never read this shape: they are Windows only
function parseRow(text, platform = process.platform) {
  const out = String(text ?? '');
  if (platform === 'win32') {
    if (/^NONE\s*$/m.test(out)) return { row: null };
    const m = out.match(/^ROW (.+)$/m);
    if (!m) return { error: 'the process table read gave no answer' };
    try {
      const j = JSON.parse(m[1]);
      return { row: { pid: j.pid, ppid: j.ppid, startedAt: Number.isFinite(j.created) && j.created >= 0 ? j.created : null, image: String(j.name || '').toLowerCase(), commandLine: String(j.cmd || '') } };
    } catch { return { error: 'the process table read gave an answer that does not parse' }; }
  }
  const line = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return { row: null };
  const m = line.match(/^(\d+)\s+(\d+)\s+[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s+(\S+)(?:\s+(.*))?$/);
  const mon = m ? MONTHS.indexOf(m[3]) : -1;
  if (mon < 0) return { error: 'the process table read gave an answer that does not parse' };
  const t = new Date(Number(m[8]), mon, Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7])).getTime();
  return { row: { pid: Number(m[1]), ppid: Number(m[2]), startedAt: Number.isFinite(t) ? t : null, image: m[9], commandLine: (m[10] || '').trim() } };
}
// { row: { pid, ppid, startedAt, image, commandLine } | null } or { error }: one read of one pid (sys.queryRow, then
// parseRow on its Windows shape)
async function readRow(pid) {
  if (!okPid(pid)) return { error: `not a pid: ${pid}` };
  let got;
  try { got = await sys.queryRow(pid); } catch (e) { got = { error: oneLine(e?.message || e) || 'the process table read failed' }; }
  if (got?.error) return { error: oneLine(got.error) };
  return parseRow(got?.text, 'win32');
}
// a Windows command line split into its arguments as node.exe reads them back, the rules winArg writes for. PURE. The
// program name runs to the first space or tab outside quotes, its quotes dropped, no escapes. After it: 2n backslashes
// and a quote give n backslashes and open or close a quoted part, 2n+1 backslashes and a quote give n backslashes and a
// quote, two quotes inside a quoted part give one quote, any other backslash stays as it is.
function winArgv(line) {
  const s = String(line ?? '');
  const blank = (c) => c === ' ' || c === '\t';
  const out = [];
  let i = 0;
  while (i < s.length && blank(s[i])) i++;
  if (i >= s.length) return out;
  let a = '', q = false;
  for (; i < s.length && (q || !blank(s[i])); i++) { if (s[i] === '"') q = !q; else a += s[i]; }
  out.push(a);
  for (;;) {
    while (i < s.length && blank(s[i])) i++;
    if (i >= s.length) return out;
    a = '';
    q = false;
    while (i < s.length && (q || !blank(s[i]))) {
      if (s[i] === '\\') {
        let n = 0;
        while (s[i] === '\\') { n++; i++; }
        if (s[i] !== '"') a += '\\'.repeat(n);
        else { a += '\\'.repeat(n >> 1); if (n % 2) { a += '"'; i++; } }
      } else if (s[i] === '"') {
        if (q && s[i + 1] === '"') { a += '"'; i += 2; } else { q = !q; i++; }
      } else a += s[i++];
    }
    out.push(a);
  }
}
// '' when row is the Partwise server this code starts on port, else why not, in a few plain words. PURE. Ours: the
// image is node (the file name of process.execPath; any case on Windows); the command line is node, then the server
// entry (HQ_MJS), serve and the port, and nothing more (on Windows split by winArgv, so the quotes winArg adds, a slash
// for a backslash and the case of a path do not matter; elsewhere the ps args text, which holds no quotes); and when
// row.startedAt and spawnedAt are both numbers, a creation time no earlier than spawnedAt less SPAWN_SLACK_MS (and one
// second less again off Windows, where ps counts whole seconds). opts: { port, spawnedAt, platform, entry, node }; entry
// and node default to HQ_MJS and process.execPath (tests pass made-up ones).
function isOurServer(row, { port, spawnedAt = null, platform = process.platform, entry = HQ_MJS, node = process.execPath } = {}) {
  if (!row) return 'it is gone';
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const fold = (s) => (win ? String(s).toLowerCase() : String(s));
  const nodeName = P.basename(String(node));
  const image = P.basename(String(row.image || ''));
  // Linux cuts a comm to 15 characters
  const sameImage = !!image && (fold(image) === fold(nodeName) || (!win && image.length === 15 && nodeName.startsWith(image)));
  if (!sameImage) return `it runs ${row.image || 'no image'}, not ${nodeName}`;
  const want = serverArgs(port, String(entry));
  const line = String(row.commandLine ?? '').trim();
  let same;
  if (win) {
    const a = winArgv(line);
    same = a.length === want.length + 1 && fold(P.basename(a[0])) === fold(nodeName)
      && fold(P.normalize(a[1])) === fold(P.normalize(want[0])) && want.slice(1).every((w, k) => a[k + 2] === w);
  } else {
    const tail = ` ${want.join(' ')}`;
    same = line.endsWith(tail) && P.basename(line.slice(0, -tail.length).trim()) === nodeName;
  }
  if (!same) return `its command line is not node tools/hq.mjs serve ${port}`;
  if (Number.isFinite(row.startedAt) && Number.isFinite(spawnedAt) && row.startedAt < spawnedAt - SPAWN_SLACK_MS - (win ? 0 : 1000)) {
    return `it started at ${iso(row.startedAt)}, before this start spawned the server at ${iso(spawnedAt)}`;
  }
  return '';
}
// '' when row is the process the record names, else why not
function differs(row, rec) {
  if (row.startedAt !== rec.startedAt) return `created ${iso(row.startedAt)}, the record says ${iso(rec.startedAt)}`;
  if (row.image !== String(rec.image).toLowerCase()) return `it runs ${row.image || 'no image'}, the record says ${rec.image}`;
  if (row.commandLine.trim() !== String(rec.commandLine).trim()) return 'its command line is not the one recorded';
  return '';
}
// { state: 'ours' | 'gone' | 'other' | 'unknown', why, row }: 'ours' when the row is the one the record names (differs)
async function checkRecord(rec) {
  const got = await readRow(rec.pid);
  if (got.error) return { state: 'unknown', why: got.error, row: null };
  if (!got.row) return { state: 'gone', why: `pid ${rec.pid} is gone`, row: null };
  const why = differs(got.row, rec);
  return why ? { state: 'other', why: `pid ${rec.pid} is another process now: ${why}`, row: got.row } : { state: 'ours', why: '', row: got.row };
}
// signal 0 only checks that some process holds the pid; it ends nothing
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

// ---------- the record ----------
// { record } (null when there is none) or { bad: why }
export function readRecord(file = recordFile()) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? { record: null } : { bad: oneLine(e?.code || e?.message) }; }
  let j;
  try { j = JSON.parse(text); } catch { return { bad: 'it is not JSON' }; }
  if (!isObj(j) || !okPid(j.pid) || !okPort(j.port) || !Number.isFinite(j.startedAt) || typeof j.image !== 'string' || !j.image || typeof j.commandLine !== 'string' || !j.commandLine) return { bad: 'it lacks the pid, port, startedAt, image or commandLine a record has' };
  return { record: j };
}
function writeRecord(rec) {
  const file = recordFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (n >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
  }
}
const clearRecord = () => { try { fs.rmSync(recordFile(), { force: true }); } catch {} };

// ---------- HTTP on 127.0.0.1 ----------
function portAnswers(port, ms = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
// { up, status, partwise } from GET /health; partwise: it answered 200 "partwise ok ..."
function health(port, ms = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', agent: false, timeout: ms }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 400) body += c; });
      res.on('end', () => resolve({ up: true, status: res.statusCode, partwise: res.statusCode === 200 && body.startsWith('partwise ok') }));
      res.on('error', () => {});
      res.on('close', () => resolve({ up: true, status: res.statusCode, partwise: false }));   // cut off before the end
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ up: false, status: null, partwise: false }));
  });
}
// { status, json } or { error }
function postJson(port, url, body, headers) {
  const data = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', agent: false, timeout: 30000, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (text.length < 20000) text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json }); });
      res.on('error', () => {});
      res.on('close', () => resolve({ status: res.statusCode, json: null }));   // cut off before the end
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('no answer within 30 s'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => resolve({ error: e?.code === 'ECONNREFUSED' ? `nothing answers on port ${port}` : oneLine(e?.code || e?.message) }));
    req.end(data);
  });
}

// ---------- the test seam ----------
// Everything start, stop and undoStart do outside this file goes through sys, so a test can stand fakes in for it and
// never read the real process table, spawn a server, probe a port or kill a process. _internals.setSys({ ... }) swaps
// the functions it names (a name that is not one of these throws; the rest stay real); _internals.resetSys() puts every
// real one back.
//   queryRow(pid)         one pid's process-table read: { text } (the Windows shape of parseRow) or { error }
//   stopSync(recs, opts)  tools/lib/safe-kill.mjs stopSync, loaded on first use: the only kill in this file
//   spawnServer(o)        step 4 of start: { pid } or { why }; o: { port, outLog, errLog, handoff, env }
//   health(port), portAnswers(port), alive(pid)   the probes above
//   guardCheck()          tools/lib/guard-installed.mjs installCheck for this checkout and state folder
const REAL_SYS = Object.freeze({
  queryRow,
  stopSync: async (recs, opts) => (await import('./safe-kill.mjs')).stopSync(recs, opts),
  spawnServer,
  health,
  portAnswers,
  alive,
  guardCheck: async () => (await import('./guard-installed.mjs')).installCheck({ root: CODE_ROOT, stateDir: ENV }),
});
let sys = REAL_SYS;
function setSys(over = {}) {
  for (const [k, f] of Object.entries(over)) if (!Object.hasOwn(REAL_SYS, k) || typeof f !== 'function') throw new Error(`setSys: ${k} is not a seam function`);
  sys = Object.freeze({ ...REAL_SYS, ...over });
}
const resetSys = () => { sys = REAL_SYS; };

// ---------- help ----------
const USAGE = [
  'partwise: your Claude Code tasks, cut into parts. a worktree each, a fail-closed guard, a critic before anything lands.',
  '',
  'usage: partwise <verb> [options]',
  '  init                              make the state folder and your config (never overwrites a thing)',
  '  doctor                            check node, git and claude --version. never opens your sign-in',
  `  start [--port N]                  start the local server in the background (port ${DEFAULT_PORT} unless you say so)`,
  '  stop                              stop the server partwise start started. that one, nothing else',
  '  pause                             pause runs: the ones going stop and re-queue, nothing new starts',
  '  resume                            lift the pause',
  '  task "<brief>" [--project <id>]   hand the running server a task',
  '  task list                         list the tasks in the state folder (read only)',
  '  reserve [<id>]                    show the weekly reserve of your sign-in (id main): held or open, and why',
  '  reserve [<id>] [--floors <days>:<percent>,...|none] [--margin 3] [--stale 60] [--reserve on|off] [--last-resort on|off]',
  '                                    set it: days before the reset:percent to keep, straight to the state folder',
  '  reserve [<id>] --override <task>/<part>',
  '                                    let that one part start while the reserve holds',
  '  help                              this, again',
];
export function help(args = [], io = defaultIo, { to = 'out' } = {}) {
  const say = to === 'err' ? io.err : io.out;
  for (const l of USAGE) say(l);
  say('');
  say(`state folder: ${ENV}${IS_SCRATCH ? ' (scratch, from HQ_ENV)' : ''}`);
  return 0;
}

// ---------- init ----------
export async function init(args = [], io = defaultIo) {
  if (args.length) { io.err(`init takes no arguments (got ${oneLine(args.join(' ')).slice(0, 80)}).`); return 1; }
  let made = false;
  try {
    if (fs.existsSync(ENV)) { if (!fs.statSync(ENV).isDirectory()) { io.err(`init failed: the state folder path is a file, not a folder: ${ENV}`); return 1; } }
    else { fs.mkdirSync(ENV, { recursive: true }); made = true; }
    fs.mkdirSync(runtimeDir(), { recursive: true });
  } catch (e) { io.err(`init failed: the state folder could not be made (${oneLine(e?.code || e?.message)}): ${ENV}`); return 1; }
  io.out(`state folder ${made ? 'made' : 'already there'}: ${ENV}`);
  const dest = userConfigFile();
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(CONFIG_EXAMPLE, dest, fs.constants.COPYFILE_EXCL);
    io.out(`config copied from config/partwise.example.json: ${dest} (made-up values; make them yours)`);
  } catch (e) {
    if (e?.code !== 'EEXIST') { io.err(`config not copied (${oneLine(e?.code || e?.message)}): ${dest}`); return 1; }
    io.out(`config already there, left alone: ${dest}`);
  }
  if (IS_SCRATCH) io.out('heads up: a scratch HQ_ENV runs on the defaults, so that config copy is decorative.');
  io.out('next: partwise start (partwise doctor first, if you skipped it).');   // the README and setup prompt order: doctor, init, start
  return 0;
}

// ---------- doctor ----------
export async function doctor(args = [], io = defaultIo) {
  if (args.length) { io.err(`doctor takes no arguments (got ${oneLine(args.join(' ')).slice(0, 80)}).`); return 1; }
  let bad = 0;
  let range = null;
  try { range = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8'))?.engines?.node ?? null; } catch {}
  const nodeV = `v${process.versions.node}`;
  const fits = satisfies(nodeV, range);
  if (fits === null) io.out(`node   ${nodeV}  ok (no engines floor to check it against in package.json)`);
  else if (fits) io.out(`node   ${nodeV}  ok (package.json wants ${range})`);
  else { bad++; io.out(`node   ${nodeV}  too old: package.json wants ${range}. upgrade time.`); }
  const g = runVersion({ cmd: 'git', args: ['--version'] });
  if (g.ok) io.out(`git    ${g.version}  ok`);
  else { bad++; io.out(`git    missing (${g.why}). Partwise runs on git worktrees, so without git it is just vibes.`); }
  const c = findCli();
  if (c.missing) { bad++; io.out(`claude missing: ${c.missing}. install Claude Code, then run doctor again.`); }
  else {
    const v = runVersion(versionRun(c.file));
    if (v.ok) io.out(`claude ${v.version}  ok (from ${c.from})`);
    else { bad++; io.out(`claude no version from ${c.from} (${v.why}): ${c.file}`); }
  }
  io.out('sign-in: your own account, inside Claude Code itself (run claude once and log in). one person, one sign-in. doctor checked versions only and opened no sign-in file.');
  io.out(bad ? `${bad} thing(s) to fix above, then run partwise doctor again.` : 'all green. partwise start when you are ready.');
  return bad ? 1 : 0;
}

// ---------- start ----------
function logTail(file, n = 8) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-n).map((l) => `  | ${l.slice(0, 300)}`);
}
// a record that names pid, cleared: nothing is left pointing at a pid start gave up on
function dropRecordOf(pid) {
  const have = readRecord();
  if (have.record && have.record.pid === pid) clearRecord();
}
// stops a server this start made, when it never came up properly: through safe-kill, and only when one table read shows
// the pid is still that server (isOurServer with ctx: { port, spawnedAt }). The pid gone, or another process now:
// nothing is killed, one line, and a record naming that pid is cleared. A table that cannot be read: nothing is
// killed, one line.
async function undoStart(pid, io, ctx = {}) {
  const got = await readRow(pid);
  if (got.error) { io.err(`the server this start made (pid ${pid}) could not be checked (${got.error}); nothing was stopped, so end pid ${pid} yourself if it is still the Partwise server.`); return; }
  const why = got.row ? isOurServer(got.row, ctx) : '';
  if (!got.row || why) {
    dropRecordOf(pid);
    io.err(got.row ? `nothing stopped: pid ${pid} is no longer the server this start made (${why}).` : `nothing stopped: the server this start made (pid ${pid}) is gone.`);
    return;
  }
  const r = await sys.stopSync([{ pid, startedAt: got.row.startedAt, image: got.row.image }], { tree: true, log: () => {} });
  const stopped = !!r?.killed?.includes(pid);
  if (stopped) dropRecordOf(pid);
  io.err(stopped ? `stopped the server this start made (pid ${pid}) again.` : `the server this start made (pid ${pid}) could not be stopped; partwise stop cannot see it either, so end pid ${pid} yourself.`);
}
// The env of the server start spawns: env, plus HQ_DISPATCH=1 on the user's own state folder, so that server dispatches
// on the port it was given (tools/hq.mjs serve and dispatch.mjs startDispatcher dispatch on the default port or with HQ_DISPATCH=1,
// and the dispatcher lock keeps it to one per state folder). An HQ_DISPATCH that env already has (any case) stays as it
// is, so HQ_DISPATCH=0 still keeps dispatch off; a scratch HQ_ENV gets env unchanged. env itself is never changed.
export function serverEnv(env = process.env, { scratch = IS_SCRATCH } = {}) {
  const out = { ...env };
  if (scratch || Object.keys(out).some((k) => k.toUpperCase() === 'HQ_DISPATCH')) return out;
  out.HQ_DISPATCH = '1';
  return out;
}
// step 4 of start (sys.spawnServer): node tools/hq.mjs serve <port> through PowerShell Start-Process, a hidden console
// window outside this process's job, with env (start passes serverEnv()); { pid } from the handoff file, or { why }
async function spawnServer({ port, outLog, errLog, handoff, env = process.env }) {
  const argLine = serverArgs(port).map(winArg).join(' ');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$f = ${psq(handoff)}`,
    'try {',
    `  $p = Start-Process -FilePath ${psq(process.execPath)} -ArgumentList ${psq(argLine)} -WorkingDirectory ${psq(CODE_ROOT)} -WindowStyle Hidden -RedirectStandardOutput ${psq(outLog)} -RedirectStandardError ${psq(errLog)} -PassThru`,
    "  [IO.File]::WriteAllText($f, 'PID ' + $p.Id)",
    '} catch {',
    "  [IO.File]::WriteAllText($f, 'ERR ' + ($_.Exception.Message -replace '\\s+', ' '))",
    '  exit 1',
    '}',
  ].join('\n');
  // stdio ignored, not piped: the server inherits PowerShell's handles, and a pipe it held would keep this call waiting
  const ps = spawnSync(await powershell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)], { stdio: 'ignore', windowsHide: true, timeout: PS_MS, cwd: CODE_ROOT, env });
  let said = '';
  try { said = fs.readFileSync(handoff, 'utf8').trim(); } catch {}
  try { fs.rmSync(handoff, { force: true }); } catch {}
  const pid = Number(said.match(/^PID (\d+)$/)?.[1]);
  if (okPid(pid)) return { pid };
  return { why: said.startsWith('ERR ') ? said.slice(4) : ps.error ? (ps.error.code || ps.error.message) : `powershell exit ${ps.status} and no answer` };
}
export async function start(args = [], io = defaultIo) {
  const a = parseArgs(args, ['--port']);
  if (a.errors.length || a.pos.length) { io.err(`start: ${[...a.errors, ...a.pos.map((p) => `unexpected "${p.slice(0, 40)}"`)].join('; ')}. usage: partwise start [--port N]`); return 1; }
  let port = DEFAULT_PORT;
  if (a.opts.port !== undefined) {
    port = /^\d+$/.test(a.opts.port) ? Number(a.opts.port) : NaN;
    if (!okPort(port)) { io.err(`start: --port wants a whole number from 1 to 65535, not "${a.opts.port.slice(0, 20)}".`); return 1; }
  }
  if (IS_SCRATCH && port === HQ_SERVER_PORT) { io.err(`start refused: port ${HQ_SERVER_PORT} is the default for a real state folder. a scratch HQ_ENV serves on another port, so pass --port.`); return 1; }
  if (!WIN) { io.err('start refused: Windows only for now. stop has to prove a pid is still the server it started, and that check reads the Windows process table.'); return 1; }

  // 1. the guard first: no hook, no server
  let g;
  try { g = await sys.guardCheck(); } catch (e) { g = { ok: false, reason: oneLine(e?.message || e) }; }
  if (!g?.ok) { io.err(`start refused: the guard hook is not ready, and nothing starts without it (fail closed): ${oneLine(g?.reason) || 'no reason given'}`); return 1; }

  // 2. one server per state folder
  const have = readRecord();
  if (have.bad) { io.err(`start refused: ${rel(recordFile())} is no record start can read (${have.bad}). look at it, end that server yourself if it runs, then delete the file.`); return 1; }
  if (have.record) {
    const r = have.record;
    const v = await checkRecord(r);
    if (v.state === 'ours') { io.err(`start refused: already up (pid ${r.pid}, http://localhost:${r.port}/). one server per state folder, so partwise stop first.`); return 1; }
    if (v.state === 'unknown') { io.err(`start refused: cannot tell whether pid ${r.pid} is still the server this folder started (${v.why}); nothing started.`); return 1; }
    clearRecord();
    io.out(`old record cleared: ${v.why}.`);
  }

  // 3. the port
  if (await sys.portAnswers(port)) {
    const h = await sys.health(port);
    io.err(`start refused: port ${port} already answers${h.partwise ? ' (a Partwise server, just not one this state folder started)' : ''}. pick another with --port.`);
    return 1;
  }

  // 4. the server, through Start-Process (spawnServer): hidden console window, outside this process's job
  const rt = runtimeDir();
  const outLog = path.join(rt, LOG_NAME), errLog = path.join(rt, ERR_LOG_NAME), handoff = path.join(rt, HANDOFF_NAME);
  try { fs.mkdirSync(rt, { recursive: true }); fs.rmSync(handoff, { force: true }); }
  catch (e) { io.err(`start failed: ${rel(rt)} is not writable (${oneLine(e?.code || e?.message)}).`); return 1; }
  const spawnedAt = Date.now();   // right before the spawn: the server's creation time is no earlier (isOurServer)
  const sp = await sys.spawnServer({ port, outLog, errLog, handoff, env: serverEnv() });
  const pid = Number(sp?.pid);
  if (!okPid(pid)) { io.err(`start failed: the server did not start (${oneLine(sp?.why || 'no pid came back').slice(0, 300)}).`); return 1; }
  const ctx = { port, spawnedAt };

  // 5. up means /health answers "partwise ok"
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < HEALTH_WAIT_MS) {
    if ((await sys.health(port)).partwise) { up = !!(await sys.alive(pid)); break; }
    if (!(await sys.alive(pid))) break;
    await sleep(250);
  }
  if (!up) {
    const gone = !(await sys.alive(pid));
    io.err(gone ? `start failed: the server (pid ${pid}) exited before it answered on port ${port}.` : `start failed: no answer from /health on port ${port} within ${HEALTH_WAIT_MS / 1000} s.`);
    for (const l of [...logTail(errLog), ...logTail(outLog)]) io.err(l);
    if (!gone) await undoStart(pid, io, ctx);
    return 1;
  }

  // 6. the record: pid, port, creation time, image and command line from one table read, and only when that row is
  // the server this start spawned. The pid gone, or another process now: no record, nothing stopped, one line.
  let got = null;
  for (let n = 0; n < 3 && !got?.row; n++) { got = await readRow(pid); if (!got.row) await sleep(300); }
  if (got.error) {
    io.err(`start failed: the server answers, but its process could not be read back (${got.error}), so stop could never prove it is ours.`);
    await undoStart(pid, io, ctx);   // it reads again, and stops only a row that is still this server
    return 1;
  }
  if (!got.row) { io.err(`start failed: the server did not stay up; pid ${pid} is gone. nothing was recorded.`); return 1; }
  const notOurs = isOurServer(got.row, ctx);
  if (notOurs) { io.err(`start failed: the server did not stay up; pid ${pid} is not the Partwise server now (${notOurs}). nothing was recorded or stopped.`); return 1; }
  const row = got.row;
  writeRecord({ v: 1, pid, port, startedAt: row.startedAt, image: row.image, commandLine: row.commandLine, url: `http://localhost:${port}/`, log: rel(outLog), errLog: rel(errLog), at: new Date().toISOString() });

  // 7. what you got
  io.out(`up: http://localhost:${port}/ (pid ${pid}). logs in ${rel(outLog)} and ${rel(errLog)}.`);
  try {
    const k = (await import('./slots.mjs')).poolSize();
    const s = (await import('./budget.mjs')).spendSettings();
    const caps = [s.dailyTokens !== null ? `${s.dailyTokens} tokens` : null, s.dailyDollars !== null ? `$${s.dailyDollars} estimated` : null].filter(Boolean);
    io.out(`run slots: ${k}. daily caps: ${caps.length ? caps.join(', ') : 'off (set them under "spend" in config/partwise.local.json)'}.`);
  } catch {}
  io.out('stop it with partwise stop. it only ever stops this one.');
  return 0;
}

// ---------- inside a run ----------
// The variables every Partwise run has (the header says which); a value in any one means this command runs inside a run.
export const RUN_MARKERS = Object.freeze(['HQ_KIND', 'HQ_SEAT', 'HQ_TASK', 'HQ_PART', 'HQ_ROLE', 'HQ_WORKTREE', 'HQ_OUTPUTS', 'HQ_RUN_ENV_DIR']);
function runMarker(env = process.env) {
  for (const name of RUN_MARKERS) for (const k of Object.keys(env)) if (k.toUpperCase() === name && String(env[k] ?? '').trim()) return name;
  return null;
}
// true (and one stderr line) when verb must refuse because this is a run
function refusedInRun(verb, io) {
  const m = runMarker();
  if (!m) return false;
  io.err(`${verb} refused: this runs inside a Partwise run (${m} is set), and a run never stops, pauses or resumes Partwise. Ask the user in a NEEDS YOU: line instead.`);
  return true;
}

// ---------- stop ----------
export async function stop(args = [], io = defaultIo) {
  if (refusedInRun('stop', io)) return 1;
  if (args.length) { io.err(`stop takes no arguments (got ${oneLine(args.join(' ')).slice(0, 80)}). it stops what partwise start started, nothing you can point it at.`); return 1; }
  const have = readRecord();
  if (have.bad) { io.err(`stop refused: ${rel(recordFile())} is no record stop can read (${have.bad}), so nothing is touched and the file stays.`); return 1; }
  if (!have.record) { io.out('nothing to stop: this state folder has no record of a server partwise start started.'); return 0; }
  const r = have.record;
  if (!WIN) { io.err('stop refused: Windows only for now; the check that a pid is still ours reads the Windows process table.'); return 1; }
  const v = await checkRecord(r);
  if (v.state === 'unknown') { io.err(`stop refused: ${v.why}, so nothing is touched and the record stays.`); return 1; }
  if (v.state === 'gone') { clearRecord(); io.out(`nothing to stop: the server it started (pid ${r.pid}) is already gone. stale record cleared.`); return 0; }
  if (v.state === 'other') { clearRecord(); io.out(`refused: ${v.why}. not ours, so hands off; nothing was touched. stale record cleared.`); return 0; }
  const notServer = isOurServer(v.row, { port: r.port });
  if (notServer) { clearRecord(); io.out(`nothing to stop: pid ${r.pid} is not the Partwise server (${notServer}), so it counts as gone; nothing was touched. stale record cleared.`); return 0; }

  const notes = [];
  const res = await sys.stopSync([{ pid: r.pid, startedAt: r.startedAt, image: r.image }], { tree: true, log: (l) => notes.push(oneLine(l)) });
  if (res.error) { io.err(`stop failed: the process table could not be read (${oneLine(res.error)}); nothing was killed and the record stays.`); return 1; }
  if (res.skipped.includes(r.pid)) { clearRecord(); io.out(`refused: pid ${r.pid} turned into another process between two reads; hands off. stale record cleared.`); return 0; }
  if (res.gone.includes(r.pid)) { clearRecord(); io.out(`nothing to stop: the server (pid ${r.pid}) exited on its own just now. record cleared.`); return 0; }
  if (res.failed.length) { io.err(`stop failed: pid(s) ${res.failed.join(', ')} did not end (${notes.slice(-1)[0] || 'no reason given'}); the record stays.`); return 1; }
  const end = Date.now() + STOP_WAIT_MS;
  let gone = false;
  for (;;) {
    if (!(await sys.alive(r.pid))) { gone = true; break; }
    const w = await readRow(r.pid);
    // gone once the pid is no longer this server: no row, not the recorded process, or not the server's command line
    if (!w.error && (!w.row || differs(w.row, r) || isOurServer(w.row, { port: r.port }))) { gone = true; break; }
    if (Date.now() >= end) break;
    await sleep(250);
  }
  if (!gone) { io.err(`stop failed: pid ${r.pid} is still there ${STOP_WAIT_MS / 1000} s after the kill; the record stays.`); return 1; }
  clearRecord();
  const kids = res.killed.filter((p) => p !== r.pid).length;
  io.out(`stopped: pid ${r.pid} on port ${r.port}${kids ? `, plus ${kids} child process(es) of its own` : ''}. nobody else got touched.`);
  return 0;
}

// ---------- pause and resume ----------
async function setSwitch(on, args, io) {
  const verb = on ? 'pause' : 'resume';
  if (refusedInRun(verb, io)) return 1;
  if (args.length) { io.err(`${verb} takes no arguments (got ${oneLine(args.join(' ')).slice(0, 80)}).`); return 1; }
  const P = await import('./pause.mjs');
  const before = P.readPaused();
  try { P.setPaused({ on, by: 'cli' }); } catch (e) { io.err(`${verb} failed: ${oneLine(e?.code || e?.message)} (the switch lives in ${rel(P.modesFile())}).`); return 1; }
  const now = P.readPaused();
  if (on) {
    io.out(`${before.on && before.by !== 'spend-cap' ? 'still paused' : 'paused'}: since ${now.since}, by ${now.by}.`);
    io.out('runs already going stop at the next dispatcher tick and go back in the queue with their sessions; nothing new starts until partwise resume.');
  } else if (now.on) {
    io.out(`switch off, but the spend cap still holds: ${oneLine(now.reason) || 'a daily cap is reached'}. a resume does not lift that; the next local day, a higher cap or the missing price does.`);
  } else {
    io.out(`resumed${before.on ? '' : ' (it was not paused, but sure)'}: by ${now.by ?? 'cli'}.`);
    io.out('queued runs, the ones the pause stopped included, start again at the next dispatcher tick as slots free up.');
  }
  return 0;
}
export const pause = (args = [], io = defaultIo) => setSwitch(true, args, io);
export const resume = (args = [], io = defaultIo) => setSwitch(false, args, io);

// ---------- reserve ----------
export async function reserve(args = [], io = defaultIo) {
  const { reserveCli } = await import('./weekly-reserve.mjs');
  return reserveCli(args, io, { inRun: runMarker() });
}

// ---------- task ----------
async function listTasks(io) {
  const T = await import('./task-index.mjs');
  const known = T.knownTasks({ env: ENV });
  const open = new Map(T.openTasks({ env: ENV }).map((t) => [t.id, t.task]));
  if (!known.size) { io.out('no tasks yet. suspiciously clean. partwise task "<brief>" makes one (the server has to be up).'); return 0; }
  for (const id of [...known.keys()].sort()) {
    const k = known.get(id);
    const t = open.get(id) || k.slim || {};
    const title = oneLine(typeof t.title === 'string' && t.title ? t.title : String(t.text || '').split(/\r?\n/)[0]) || '(no title)';
    io.out(`${id}  ${k.status || 'unknown'}  ${title.slice(0, 100)}`);
  }
  io.out(`${known.size} task(s), ${open.size} open.`);
  return 0;
}
export async function task(args = [], io = defaultIo) {
  const a = parseArgs(args, ['--project']);
  if (a.errors.length) { io.err(`task: ${a.errors.join('; ')}. usage: partwise task "<brief>" [--project <id>] | partwise task list`); return 1; }
  const text = a.pos.join(' ').trim();
  if (!text || (a.pos.length === 1 && a.pos[0] === 'list')) {
    if (a.opts.project !== undefined) { io.err('task list takes no --project; it lists every task in the state folder.'); return 1; }
    return listTasks(io);
  }
  const project = a.opts.project;
  if (project !== undefined && !PROJECT_RE.test(project)) { io.err(`task: --project wants a project id (letters, digits, dot, dash, underscore), not "${project.slice(0, 40)}".`); return 1; }
  const have = readRecord();
  if (have.bad || !have.record) { io.err('no server: nothing in this state folder says partwise start started one. partwise start first.'); return 1; }
  const port = have.record.port;
  if (!(await health(port)).partwise) { io.err(`no server: nothing Partwise answers on port ${port}. partwise start, then try again.`); return 1; }
  let token = '';
  try { token = fs.readFileSync(path.join(runtimeDir(), `token.${port}`), 'utf8').trim(); } catch {}
  if (!token) { io.err(`no server token for port ${port} in this state folder, so the server would refuse the call. partwise stop, then partwise start.`); return 1; }
  const body = { text, mode: 'fleet', ...(project !== undefined ? { project } : {}) };
  const r = await postJson(port, '/api/tasks', body, { 'X-HQ-Token': token, Origin: `http://localhost:${port}`, 'X-HQ-Actor': 'cli' });
  token = '';
  if (r.error) { io.err(`task not sent: ${r.error}.`); return 1; }
  const id = r.json?.id;
  if (r.status === 201 && typeof id === 'string' && /^\d{8}-\d{4}-[a-z0-9]{4}$/.test(id)) { io.out(`task ${id} is in. watch it at http://localhost:${port}/`); return 0; }
  const why = oneLine(r.json?.error ?? '').slice(0, 200);
  io.err(`task not sent: the server said ${r.status}${why ? ` (${why})` : ''}.`);
  return 1;
}

// ---------- main ----------
const VERBS = { init, doctor, start, stop, pause, resume, task, reserve, help };
export async function main(argv = [], io = {}) {
  const o = { ...defaultIo, ...io };
  const [verb = 'help', ...rest] = (Array.isArray(argv) ? argv : []).map(String);
  const name = verb.toLowerCase();
  if (name === '--help' || name === '-h') return help([], o);
  const fn = Object.hasOwn(VERBS, name) ? VERBS[name] : null;
  if (!fn) { o.err(`"${verb.slice(0, 40)}" is not a verb here. the ones that are:`); help([], o, { to: 'err' }); return 1; }
  if (rest.includes('--help') || rest.includes('-h')) return help([], o);
  try { return await fn(rest, o); }
  catch (e) { o.err(`partwise ${name} failed: ${oneLine(e?.message || e).slice(0, 300)}`); return 1; }
}

// ---------- for tests (tests/server/cli.mjs) ----------
export const _internals = Object.freeze({ isOurServer, parseRow, winArgv, winArg, undoStart, SPAWN_SLACK_MS, setSys, resetSys });
