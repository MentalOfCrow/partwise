#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The partwise command end to end: bin/partwise.mjs run as child processes on a scratch state folder,
// every verb, plus two proofs: doctor opens no credential-shaped file, and stop ends only what start started. And fake
// cases for the process-table checks of start, undoStart and stop: a pid is recorded, stopped or undone only
// while its row is the Partwise server.
//
//   node tests/server/cli.mjs [--keep]
//   node tests/server/cli.mjs --fakes <port>   the fake cases alone, as the run above starts them in a child (its
//                                              HQ_ENV must be a scratch state folder under the OS temp folder)
//   node tests/server/cli.mjs --fail-early     test only (tests/server/first-run-cleanup.mjs): one forced FAIL right
//                                              after the run folder check, then the run ends, cleanup included
//
// A run makes <os.tmpdir()>/partwise-cli-XXXXXX holding state/ (HQ_ENV, made by init), home/ (HOME and USERPROFILE)
// and tools/, the helpers this file writes there:
//   fake-claude.mjs  one line that prints a made-up version: tools/lib/mock-claude.mjs prints no version line, so
//                    doctor gets this one as HQ_CLAUDE_EXE; every other call gets the mock (it spends nothing)
//   trace.mjs        a --import preload that records every path the fs module opens, reads, lists or stats in the
//                    process it runs in, and writes the list to CLI_FS_TRACE at exit
//   decoy.mjs        a node process this test starts, listening on the second port: the stranger stop must leave alone
//   read-paused.mjs  prints tools/lib/pause.mjs readPaused() for the state folder as JSON
// Every CLI call runs as `node bin/partwise.mjs <verb> ...` with the repo as cwd and an env made from this process's:
// HQ, every HQ_* variable and the CLI's config-folder variable dropped, then HQ_ENV, HQ_REAL_ENV (this repo),
// HQ_CLAUDE_EXE, HOME and USERPROFILE set, and PowerShell's module analysis cache pinned to the scratch home
// (PSModuleAnalysisCachePath, plus an AppData\Local folder there), so no PowerShell the CLI starts writes it into the
// repo. Ports: the first two free ports of the HQ_PORTS lease (a-b or a list), else
// two the OS assigns on 127.0.0.1; never one of tests/lib/free-port.mjs NEVER_PORTS. The server gets the first, the
// decoy the second.
//
// Checks, one PASS or FAIL line each, then "<n> passed, <m> failed"; the exit code is 1 on any FAIL:
//   run folder, ports         the scratch folders and two free ports
//   help, unknown verb        usage on stdout (exit 0); an unknown verb gets it on stderr (exit 1)
//   init, init again          the state folder made and config/partwise.example.json copied into it, and the closing
//                             line in the README order: "next: partwise start (partwise doctor first, if you skipped
//                             it)."; a second init leaves the edited copy alone and closes with the same line
//   repo untouched by init    git status --porcelain the same, and no config/partwise.local.json or .partwise made or
//                             changed in the repo
//   doctor                    node, git and claude version lines plus the sign-in line, exit 0
//   doctor, no CLI            HQ_CLAUDE_EXE names a file that is not there: exit 1
//   doctor fs trace           proof 1: doctor under; the trace saw its package.json read, and no path it
//                             opened, read, listed or statted has a credential, token, keychain, SSH key, settings, env
//                             file, sign-in folder or key file shape (the shapes are built from pieces at run time)
//   task, no server           one stderr line, exit 1
//   stop, nothing started     "nothing to stop", exit 0
//   the fake cases            this file again in a child, with --fakes and an HQ_ENV of its own (<run>/fake-state): it
//                             loads tools/lib/cli.mjs there and stands fakes in for every call that leaves the file
//                             (_internals.setSys: the process-table read, the kill, the spawn, the probes, the guard
//                             check), so no case reads the real table, starts a server or kills a process. Made-up pids
//                             (70011 and up), paths and command lines; one FAKE <json> line per case, each a check here:
//     table shape, Windows    parseRow on queryRow's PowerShell answer: a ROW line, NONE, no creation time, a broken one
//     table shape, POSIX      parseRow on a ps -o pid=,ppid=,lstart=,comm=,args= line (lstart local, whole seconds), a
//                             path with a space, an empty answer, a broken one
//     matcher, Windows        isOurServer: the server's command line as Start-Process and winArg write it passes, in any
//                             case, with slashes or extra blanks, and within the spawn slack or with no creation time;
//                             another script, port, extra argument or node option, no node, another program, a start
//                             before the spawn and no row fail; winArgv reads back what winArg writes
//     matcher, POSIX          the same on ps rows: a spawn inside the second ps shows passes, 2.5 s later fails; the
//                             path case counts; a comm Linux cut to 15 characters passes
//   On Windows (start and stop are Windows only) every case below has a kill spy (the fake stopSync), which must stay
//   empty unless the row is the server:
//     fake start, match recorded            the pid after /health runs node tools/hq.mjs serve <port>, created after
//                                           the spawn: exit 0, the record holds its row
//     fake start, reused pid not recorded   node running another script, then another program, on the pid: exit 1, one
//                                           line, no record, nothing killed
//     fake start, created before the spawn  the server's command line, created a minute before the spawn: the same
//     fake start, missing pid               NONE after /health: exit 1, one line, no record, three reads and no undo read
//     fake start, table unreadable          exit 1, the read-back line and undoStart's line, no record, nothing killed
//     fake undo, mismatch skipped and cleared   undoStart on a stranger: nothing killed, one line, its record cleared
//     fake undo, missing pid                NONE: the same
//     fake undo, match stopped              the server itself: the kill spy gets exactly its pid
//     fake stop, mismatch skipped and cleared   record and row agree, but neither is the server: exit 0, one line,
//                                           record cleared, nothing killed
//     fake stop, command line changed       the row's command line is not the recorded one: refused, record cleared
//     fake stop, missing pid                NONE: nothing to stop, record cleared, nothing killed
//     fake stop, match stopped              the kill spy gets exactly its pid, the record goes
//     fake stop, table unreadable           exit 1, the record stays, nothing killed
//   fake cases                the child exited 0, ran every case above for this platform and wrote nothing to stderr
//   decoy                     the decoy listens on the second port; its pid and creation time are read
//   start, guard not ready    runtime/run-settings.json made a folder, so the guard's installCheck fails: start
//                             refuses (fail closed), nothing listens, no record
//   start, port taken         the decoy's port: refused, no record
//   start                     exit 0 with the URL, its output pipes closed (nothing it started holds them), /health
//                             answers "partwise ok", the record has pid, port, creation time (the same as the process table's),
//                             node.exe and a command line of hq.mjs serve <port>
//   second start              refused, the record unchanged
//   pause, resume             readPaused flips on (by cli) and off again
//   inside a run: with any one run marker set (HQ_KIND, HQ_SEAT, HQ_TASK, HQ_PART,
//                             HQ_ROLE, HQ_WORKTREE, HQ_OUTPUTS, HQ_RUN_ENV_DIR; made-up values), pause refuses with one
//                             stderr line and exit 1 and the switch stays off; an empty marker is no run; resume with
//                             the markers (also one in lower case) leaves the pause on; stop with them leaves the server
//                             and its record as they were
//   task                      against the running server: a task id, or the server's error in one line (never a 401 or
//                             403, so the Origin and token got through); the token is in none of the output
//   task list                 exit 0, read only
//   stop                      proof 2: exit 0; the server and every process below it (read before the stop) are gone,
//                             the port is free, the record is gone
//   stop spares the decoy     the decoy still runs, same pid and creation time, still on its port
//   stop, reused pid          a record naming the decoy's pid with a wrong creation time: refused, record cleared,
//                             decoy alive
//   stop, other command line  the decoy's pid and true creation time, another command line: the same
//   stop, gone pid            a record naming an exited CLI run's pid on the decoy's port: nothing killed, record
//                             cleared, decoy alive and still on its port (no fallback to the port's listener)
//   stop, unreadable record   not JSON: exit 1, the file stays
//   decoy stopped             the test stops its decoy by its own pid (tests/lib/children.mjs killTree, which checks it
//                             is still the process this test started)
//   no leftovers              none of the server's processes, the decoy or a CLI run still runs; their pids are printed
//   token never printed, git status, cleanup
// Whatever happens, the server and the decoy are stopped first: the server by partwise stop, then by safe-kill
// stopSync on its record if it still runs; the decoy by killTree. Then the run folder is removed in a finally block,
// pass or fail (a crash in the checks too), when it sits right under os.tmpdir() with the partwise-cli- prefix; --keep
// keeps it and prints its path.
// start and stop are Windows only, as tools/lib/cli.mjs is; elsewhere start must refuse and the server checks are skipped.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnChild, killTree } from '../lib/children.mjs';
import { NEVER_PORTS } from '../lib/free-port.mjs';
import { tableScript, parseTable, treeOf, stopSync } from '../../tools/lib/safe-kill.mjs';
import { PS_EXE } from '../../tools/lib/ps-reader.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(REPO, 'bin', 'partwise.mjs');
const HQ_MJS = path.join(REPO, 'tools', 'hq.mjs');
const MOCK = path.join(REPO, 'tools', 'lib', 'mock-claude.mjs');
const EXAMPLE = path.join(REPO, 'config', 'partwise.example.json');
const PAUSE_MJS = path.join(REPO, 'tools', 'lib', 'pause.mjs');
const PREFIX = 'partwise-cli-';
const RECORD = 'partwise-server.json';
const FAKE_VERSION = '0.0.0-test (Claude Code)';
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const CLI_MS = 90 * 1000;
const START_MS = 4 * 60 * 1000;
const DECOY_MS = 15 * 60 * 1000;
const PIPE_GRACE_MS = 10 * 1000;
const WIN = process.platform === 'win32';
const SELF = fileURLToPath(import.meta.url);
const CLI_MJS = path.join(REPO, 'tools', 'lib', 'cli.mjs');
const FAKES_FLAG = '--fakes';
const KEEP = process.argv.includes('--keep');
const FAIL_EARLY = process.argv.includes('--fail-early');   // test only: tests/server/first-run-cleanup.mjs
const INIT_NEXT = 'next: partwise start (partwise doctor first, if you skipped it).';   // init's closing line
// the fake cases by name: every platform runs FAKE_PURE, Windows FAKE_WIN as well
const FAKE_PURE = ['table shape, Windows', 'table shape, POSIX', 'matcher, Windows', 'matcher, POSIX'];
const FAKE_WIN = [
  'fake start, match recorded', 'fake start, reused pid not recorded', 'fake start, created before the spawn',
  'fake start, missing pid', 'fake start, table unreadable',
  'fake undo, mismatch skipped and cleared', 'fake undo, missing pid', 'fake undo, match stopped',
  'fake stop, mismatch skipped and cleared', 'fake stop, command line changed', 'fake stop, missing pid',
  'fake stop, match stopped', 'fake stop, table unreadable',
];

const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return !!ok; };
const info = (text) => console.log(`INFO ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jn = (...p) => p.join('');
const CFG_DIR_VAR = 'CLAUDE_CONFIG_DIR';   // the CLI's config-folder variable, dropped from every child env
// absolute paths out of what a check prints: the run folder, the repo and the home folder become placeholders
const scrub = (s) => { let t = String(s ?? ''); for (const [p, name] of [[S.run, '<run>'], [REPO, '<repo>'], [os.homedir(), '<home>']]) if (p) t = t.split(p).join(name); return t; };
const short = (s, n = 160) => scrub(s).replace(/\s+/g, ' ').trim().slice(0, n);
const first = (r) => short(r.errLines[0] || r.outLines[0] || '(no output)');
function inside(parent, p) {
  const rel = path.relative(parent, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// ---------- the shapes doctor must never touch (built from pieces, so this file names none of them literally) ----------
const SEP = '[\\\\/]';
const SHAPES = [
  ['credential', new RegExp(jn('cred', 'ential'), 'i')],
  ['token', new RegExp(jn('to', 'ken'), 'i')],
  ['keychain', new RegExp(jn('key', 'chain', '|', 'key', 'ring'), 'i')],
  ['ssh key', new RegExp(jn(SEP, '\\.', 'ss', 'h', '(?:', SEP, '|$)', '|', SEP, 'id_', '(?:rsa|dsa|ecdsa|ed25519)'), 'i')],
  ['settings', new RegExp(jn('sett', 'ings'), 'i')],
  ['env file', new RegExp(jn('(?:^|', SEP, ')\\.', 'en', 'v(?:$|\\.)', '|\\.', 'en', 'v$'), 'i')],
  ['sign-in folder', new RegExp(jn(SEP, '\\.', 'clau', 'de', '(?:', SEP, '|\\.json|$)'), 'i')],
  ['netrc or git sign-in', new RegExp(jn(SEP, '[._]', 'net', 'rc$', '|', SEP, '\\.git-', 'cred'), 'i')],
  ['key file', new RegExp(jn('\\.(?:pem|p12|pfx|', 'key)$'), 'i')],
];

// ---------- helper files, written into the run's tools/ ----------
const HELPERS = {
  'fake-claude.mjs': `console.log(${JSON.stringify(FAKE_VERSION)});\n`,
  'trace.mjs': [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { fileURLToPath } from 'node:url';",
    'const OUT = process.env.CLI_FS_TRACE;',
    'const write = fs.writeFileSync;',
    'const seen = [];',
    "const asPath = (p) => { try { if (p instanceof URL) return fileURLToPath(p); if (Buffer.isBuffer(p)) return p.toString(); if (typeof p === 'number') return `fd:${p}`; return String(p); } catch { return String(p); } };",
    'const wrap = (obj, name, kind) => {',
    "  const f = obj?.[name];",
    "  if (typeof f !== 'function') return;",
    '  obj[name] = function traced(p, ...rest) { seen.push({ kind, call: name, path: asPath(p) }); return f.call(this, p, ...rest); };',
    '};',
    "for (const n of ['openSync', 'open', 'readFileSync', 'readFile', 'createReadStream', 'readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(fs, n, 'read');",
    "for (const n of ['statSync', 'lstatSync', 'stat', 'lstat', 'existsSync', 'accessSync', 'access']) wrap(fs, n, 'look');",
    "for (const n of ['open', 'readFile', 'readdir', 'opendir']) wrap(fs.promises, n, 'read');",
    "for (const n of ['stat', 'lstat', 'access']) wrap(fs.promises, n, 'look');",
    'syncBuiltinESMExports();',
    "process.on('exit', () => { try { write(OUT, JSON.stringify(seen)); } catch {} });",
    '',
  ].join('\n'),
  'decoy.mjs': [
    "import net from 'node:net';",
    'const srv = net.createServer((s) => s.end());',
    "srv.listen(Number(process.argv[2]), '127.0.0.1');",
    `setTimeout(() => process.exit(0), ${DECOY_MS});`,
    '',
  ].join('\n'),
  'read-paused.mjs': [
    'const { readPaused } = await import(process.argv[2]);',
    'process.stdout.write(JSON.stringify(readPaused()));',
    '',
  ].join('\n'),
};

// ---------- ports ----------
function leasePorts(spec) {
  const out = [];
  for (const part of String(spec || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    for (let p = Math.min(a, b); p <= Math.max(a, b) && out.length < 64; p++) out.push(p);
  }
  return out.filter((p) => p >= 1 && p <= 65535 && !NEVER_PORTS.includes(p));
}
function osPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
// true when nothing listens on 127.0.0.1:port now (a listen there succeeds)
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
function portAnswers(port, ms = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
async function pickPorts(n) {
  const lease = leasePorts(process.env.HQ_PORTS);
  const got = [];
  if (lease.length) {
    for (const p of lease) { if (got.length === n) break; if (await portFree(p)) got.push(p); }
    return { ports: got, from: 'the HQ_PORTS lease' };
  }
  for (let i = 0; got.length < n && i < 20; i++) { const p = await osPort(); if (!NEVER_PORTS.includes(p) && !got.includes(p)) got.push(p); }
  return { ports: got, from: 'the OS, no HQ_PORTS lease set' };
}
function health(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', agent: false, timeout: 3000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));
  });
}

// ---------- the run ----------
const S = {};                  // run, state, home, tools, runtime, recordFile
const CLI_RUNS = [];           // every CLI ChildProcess
const OUTPUT = [];             // everything the CLI printed, for the token check
let server = null;             // { pid, startedAt, image } of the server partwise start started
let serverPort = 0;            // its port, for the token check at the end
let serverTree = [];           // it and every process below it, read right before the stop
let decoy = null, decoyRow = null;

function childEnv(claude, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = k.toUpperCase();
    if (K === 'HQ' || K.startsWith('HQ_') || K === CFG_DIR_VAR || K === 'CLI_FS_TRACE') continue;
    env[k] = v;
  }
  return Object.assign(env, { HQ_ENV: S.state, HQ_REAL_ENV: REPO, HQ_CLAUDE_EXE: claude, HOME: S.home, USERPROFILE: S.home, PSModuleAnalysisCachePath: path.join(S.home, 'ModuleAnalysisCache') }, extra);
}

// one CLI call: { code, out, err, outLines, errLines, pipeHeld, timedOut, pid }
async function cli(args, { claude = MOCK, nodeArgs = [], extra = {}, timeout = CLI_MS } = {}) {
  const child = spawnChild(process.execPath, [...nodeArgs, BIN, ...args], { cwd: REPO, env: childEnv(claude, extra), stdio: ['ignore', 'pipe', 'pipe'], timeout });
  CLI_RUNS.push(child);
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const r = await new Promise((resolve) => {
    let timer = null;
    child.once('error', (e) => { clearTimeout(timer); resolve({ code: null, spawnError: e.message }); });
    // the output pipes must close with the exit: a child of the CLI that kept them would hold every caller's pipe open
    child.once('exit', (code, signal) => { timer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve({ code: code ?? signal, pipeHeld: true }); }, PIPE_GRACE_MS); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code: code ?? signal, pipeHeld: false }); });
  });
  OUTPUT.push(out, err);
  const lines = (s) => s.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  return { ...r, out, err, outLines: lines(out), errLines: lines(err), timedOut: !!child.timedOut, pid: child.pid };
}

function readTable() {
  if (!WIN) return null;
  const enc = Buffer.from(tableScript(null), 'utf16le').toString('base64');
  const r = spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 64 << 20 });
  if (r.error || r.status !== 0) return null;
  const rows = parseTable(r.stdout);
  return rows.length ? rows : null;
}
const present = (rows, m) => !!rows && !!m && rows.some((r) => r.pid === m.pid && r.startedAt === m.startedAt);
const held = (c) => !!c && c.exitCode === null && c.signalCode === null;
function waitExit(child, ms) {
  if (!held(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(!held(child)), ms);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}
function readRecord() {
  try { return JSON.parse(fs.readFileSync(S.recordFile, 'utf8')); } catch { return null; }
}
function writeRecord(rec) {
  fs.mkdirSync(S.runtime, { recursive: true });
  fs.writeFileSync(S.recordFile, `${JSON.stringify(rec, null, 2)}\n`);
}
function readPausedNow() {
  const r = spawnSync(process.execPath, [path.join(S.tools, 'read-paused.mjs'), pathToFileURL(PAUSE_MJS).href], { cwd: REPO, env: childEnv(MOCK), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try { return JSON.parse(r.stdout); } catch { return null; }
}
function gitStatus() {
  const r = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return r.status === 0 ? r.stdout : null;
}
const statSig = (p) => { try { const s = fs.statSync(p); return `${s.isDirectory() ? 'dir' : 'file'}:${s.size}:${s.mtimeMs}`; } catch { return null; } };
function repoSnap() {
  return { git: gitStatus(), localConfig: statSig(path.join(REPO, 'config', 'partwise.local.json')), stateDir: statSig(path.join(REPO, '.partwise')) };
}
const sameSnap = (a, b) => a.git !== null && a.git === b.git && a.localConfig === b.localConfig && a.stateDir === b.stateDir;
const decoyAlive = (rows) => held(decoy) && present(rows, decoyRow);

async function main() {
  // ---------- run folder ----------
  const tmp = path.resolve(os.tmpdir());
  if (inside(REPO, tmp)) { check('run folder', false, 'the OS temp folder is inside the repo; set TEMP and TMP to a folder outside it'); return; }
  S.run = fs.mkdtempSync(path.join(tmp, PREFIX));
  S.state = path.join(S.run, 'state');
  S.home = path.join(S.run, 'home');
  S.tools = path.join(S.run, 'tools');
  S.runtime = path.join(S.state, 'runtime');
  S.recordFile = path.join(S.runtime, RECORD);
  fs.mkdirSync(S.home);
  // a profile PowerShell can resolve: with USERPROFILE on the scratch home and no AppData\Local in it, the PowerShell the
  // CLI starts writes its module analysis cache relative to its cwd, which is the repo
  fs.mkdirSync(path.join(S.home, 'AppData', 'Local'), { recursive: true });
  fs.mkdirSync(S.tools);
  for (const [name, text] of Object.entries(HELPERS)) fs.writeFileSync(path.join(S.tools, name), text);
  const FAKE = path.join(S.tools, 'fake-claude.mjs');
  check('run folder', !fs.existsSync(S.state), `${path.basename(S.run)} under the OS temp folder, with home and tools folders; no state folder yet`);
  if (FAIL_EARLY) { check('forced early failure', false, '--fail-early, the test-only switch: the run ends here and its folder still goes'); return; }

  // ---------- ports ----------
  const { ports, from } = await pickPorts(2);
  if (!check('ports', ports.length === 2, ports.length === 2 ? `${ports.join(' and ')} from ${from}, both free` : `two free ports wanted from ${from}, got ${ports.length}`)) return;
  const [P1, P2] = ports;
  const repoBefore = repoSnap();
  if (repoBefore.git === null) info('git status did not answer; the repo checks will fail');

  // ---------- help ----------
  let r = await cli(['help']);
  const gonePid = r.pid;
  const verbs = ['init', 'doctor', 'start', 'stop', 'pause', 'resume', 'task'];
  check('help', r.code === 0 && r.out.includes('usage: partwise') && verbs.every((v) => new RegExp(`^\\s+${v}\\b`, 'm').test(r.out)), `exit ${r.code}, the usage names every verb`);
  r = await cli(['frobnicate']);
  check('unknown verb', r.code === 1 && r.err.includes('usage: partwise') && !r.out.trim(), `exit ${r.code}, the usage on stderr`);

  // ---------- init ----------
  r = await cli(['init']);
  const cfg = path.join(S.state, 'config', 'partwise.local.json');
  const example = fs.readFileSync(EXAMPLE, 'utf8');
  const copied = (() => { try { return fs.readFileSync(cfg, 'utf8'); } catch { return null; } })();
  const closing = (x) => x.outLines[x.outLines.length - 1] || '';
  check('init', r.code === 0 && fs.existsSync(S.runtime) && copied === example && closing(r) === INIT_NEXT,
    `exit ${r.code}; state folder made, the example config copied into it byte for byte; closing line ${closing(r) === INIT_NEXT ? 'in the README order (start, doctor first if skipped)' : `"${short(closing(r), 80)}", not "${INIT_NEXT}"`}${r.code ? `; ${first(r)}` : ''}`);
  const mine = '{ "displayName": "tester" }\n';
  fs.writeFileSync(cfg, mine);
  r = await cli(['init']);
  check('init again', r.code === 0 && fs.readFileSync(cfg, 'utf8') === mine && /already there/.test(r.out) && closing(r) === INIT_NEXT, `exit ${r.code}; the edited config left alone; closing line ${closing(r) === INIT_NEXT ? 'the same' : `"${short(closing(r), 80)}"`}`);
  check('repo untouched by init', sameSnap(repoBefore, repoSnap()), 'git status unchanged; no config/partwise.local.json or .partwise made or changed in the repo');

  // ---------- doctor ----------
  r = await cli(['doctor'], { claude: FAKE });
  const lineOf = (re) => r.outLines.find((l) => re.test(l)) || '';
  const okLines = [lineOf(/^node\s/), lineOf(/^git\s/), lineOf(/^claude\s/)];
  check('doctor', r.code === 0 && okLines.every((l) => /\bok\b/.test(l)) && okLines[2].includes(FAKE_VERSION) && /own account/.test(r.out), `exit ${r.code}; ${okLines.map((l) => short(l.split(/\s+ok\b/)[0], 50)).join(' | ')}; sign-in line shown`);
  r = await cli(['doctor'], { claude: path.join(S.tools, 'no-such-cli.exe') });
  check('doctor, no CLI', r.code === 1 && /^claude missing/m.test(r.out), `exit ${r.code}; ${short(r.outLines.find((l) => l.startsWith('claude')) || '(no claude line)', 70)}`);

  // proof 1: doctor under the fs trace
  const traceOut = path.join(S.tools, 'trace.json');
  r = await cli(['doctor'], { claude: FAKE, nodeArgs: ['--import', pathToFileURL(path.join(S.tools, 'trace.mjs')).href], extra: { CLI_FS_TRACE: traceOut } });
  let seen = null;
  try { seen = JSON.parse(fs.readFileSync(traceOut, 'utf8')); } catch {}
  const pkg = path.join(REPO, 'package.json').toLowerCase();
  const sawPkg = Array.isArray(seen) && seen.some((e) => e.kind === 'read' && path.resolve(String(e.path)).toLowerCase() === pkg);
  const hits = (seen || []).flatMap((e) => SHAPES.filter(([, re]) => re.test(String(e.path))).map(([id]) => `${id} (${e.call} ${path.basename(String(e.path))})`));
  const reads = (seen || []).filter((e) => e.kind === 'read').length;
  check('doctor fs trace', r.code === 0 && sawPkg && hits.length === 0,
    !Array.isArray(seen) ? 'no trace was written' : `${seen.length} fs calls traced (${reads} opens or reads, ${seen.length - reads} stats); package.json read ${sawPkg ? 'seen' : 'NOT seen'}; ${hits.length ? `credential-shaped: ${hits.slice(0, 6).join(', ')}` : '0 credential, token, keychain, SSH key, settings, env, sign-in folder or key file shapes'}`);

  // ---------- no server yet ----------
  r = await cli(['task', 'Synthetic brief: say hello in the sample readme']);
  check('task, no server', r.code === 1 && r.errLines.length === 1 && /^no server/.test(r.errLines[0]) && !r.out.trim(), `exit ${r.code}; ${first(r)}`);
  r = await cli(['stop']);
  check('stop, nothing started', r.code === 0 && /nothing to stop/.test(r.out), `exit ${r.code}; ${first(r)}`);

  // ---------- the fake cases: the process-table checks of start, undoStart and stop ----------
  await runFakes(P1);

  if (!WIN) {
    r = await cli(['start', '--port', String(P1)]);
    check('start off Windows', r.code === 1 && /Windows only/.test(r.err), `exit ${r.code}; ${first(r)}`);
    info('start and stop are Windows only; the server checks are skipped here');
    return;
  }

  // ---------- the decoy: a stranger on the second port ----------
  decoy = spawnChild(process.execPath, [path.join(S.tools, 'decoy.mjs'), String(P2)], { cwd: S.tools, env: childEnv(MOCK), stdio: 'ignore', timeout: DECOY_MS });
  for (let i = 0; i < 60 && !(await portAnswers(P2)); i++) await sleep(250);
  decoyRow = readTable()?.find((x) => x.pid === decoy.pid) || null;
  if (!check('decoy', held(decoy) && decoyRow && decoyRow.image === 'node.exe' && await portAnswers(P2), decoyRow ? `pid ${decoy.pid} listens on ${P2}` : `pid ${decoy.pid} not up or not read`)) return;

  // ---------- start: fail closed, a taken port, then for real ----------
  const rs = path.join(S.runtime, 'run-settings.json');
  fs.mkdirSync(rs, { recursive: true });   // a folder where the guard renders its settings file: installCheck fails
  r = await cli(['start', '--port', String(P1)], { timeout: START_MS });
  const freeAfterRefusal = await portFree(P1);
  check('start, guard not ready', r.code === 1 && /guard/.test(r.err) && /fail closed/.test(r.err) && freeAfterRefusal && !fs.existsSync(S.recordFile), `exit ${r.code}; ${short(r.errLines[0], 110)}`);
  if (inside(S.run, rs)) fs.rmSync(rs, { recursive: true, force: true });

  r = await cli(['start', '--port', String(P2)], { timeout: START_MS });
  check('start, port taken', r.code === 1 && /already answers/.test(r.err) && !fs.existsSync(S.recordFile) && held(decoy), `exit ${r.code}; ${first(r)}`);

  r = await cli(['start', '--port', String(P1)], { timeout: START_MS });
  const rec = readRecord();
  if (rec && Number.isInteger(rec.pid) && Number.isFinite(rec.startedAt)) { server = { pid: rec.pid, startedAt: rec.startedAt, image: rec.image }; serverPort = P1; }
  const h = await health(P1);
  const up = r.code === 0 && !r.pipeHeld && r.out.includes(`http://localhost:${P1}/`) && h?.status === 200 && h.text.startsWith('partwise ok');
  if (!check('start', up, `exit ${r.code}${r.pipeHeld ? ', its output pipes stayed open after it exited' : ''}; /health ${h ? `${h.status} ${short(h.text, 20)}` : 'no answer'}; ${first(r)}`)) {
    for (const l of r.errLines.slice(0, 20)) info(`start said: ${short(l, 200)}`);
    return;
  }
  for (const l of r.outLines) info(`start said: ${short(l, 200)}`);
  let rows = readTable();
  const row = rec ? rows?.find((x) => x.pid === rec.pid) : null;
  const recOk = !!rec && rec.port === P1 && rec.image === 'node.exe' && !!row && row.startedAt === rec.startedAt && /hq\.mjs/.test(String(rec.commandLine)) && new RegExp(`\\sserve ${P1}\\s*$`).test(String(rec.commandLine));
  check('start record', recOk, !rec ? 'no readable record' : `pid ${rec.pid}, port ${rec.port}, created ${Number.isFinite(rec.startedAt) ? new Date(rec.startedAt).toISOString() : 'unknown'} (${row && row.startedAt === rec.startedAt ? 'matches' : 'does NOT match'} the process table), ${rec.image}, command line ${/hq\.mjs/.test(String(rec.commandLine)) && new RegExp(`\\sserve ${P1}\\s*$`).test(String(rec.commandLine)) ? `runs hq.mjs serve ${P1}` : 'is NOT hq.mjs serve on the port'}`);
  if (!server) return;

  const recText = fs.readFileSync(S.recordFile, 'utf8');
  r = await cli(['start', '--port', String(P1)], { timeout: START_MS });
  check('second start', r.code === 1 && /already up/.test(r.err) && fs.readFileSync(S.recordFile, 'utf8') === recText, `exit ${r.code}; ${first(r)}`);

  // ---------- pause and resume ----------
  const p0 = readPausedNow();
  r = await cli(['pause']);
  const p1 = readPausedNow();
  check('pause', r.code === 0 && p0?.on === false && p1?.on === true && p1?.by === 'cli' && /queue/.test(r.out), `exit ${r.code}; readPaused on ${p0?.on} -> ${p1?.on}, by ${p1?.by}`);
  r = await cli(['resume']);
  const p2 = readPausedNow();
  check('resume', r.code === 0 && p2?.on === false && p2?.by === 'cli', `exit ${r.code}; readPaused on ${p1?.on} -> ${p2?.on}, by ${p2?.by}`);

  // ---------- inside a run: stop, pause and resume refuse; outside a run they work (above) ----------
  const runDir = path.join(S.run, 'zq-run-env');
  const marks = { HQ_KIND: 'headless', HQ_SEAT: 'zq-run-1', HQ_TASK: 'zq-task-1', HQ_PART: '7', HQ_ROLE: 'work', HQ_WORKTREE: path.join(S.run, 'zq-wt'), HQ_OUTPUTS: path.join(S.run, 'zq-out'), HQ_RUN_ENV_DIR: runDir };
  const refusedLine = (x, verb) => x.code === 1 && x.errLines.length === 1 && new RegExp(`^${verb} refused: this runs inside a Partwise run \\(HQ_[A-Z_]+ is set\\)`).test(x.errLines[0]) && !x.out.trim();
  for (const [name, value] of Object.entries(marks)) {
    r = await cli(['pause'], { extra: { [name]: value } });
    const pr = readPausedNow();
    check(`pause, inside a run (${name} alone)`, refusedLine(r, 'pause') && r.errLines[0].includes(`(${name} is set)`) && pr?.on === false, `exit ${r.code}; readPaused on ${pr?.on}; ${first(r)}`);
  }
  r = await cli(['pause'], { extra: { HQ_ROLE: '' } });
  check('pause, an empty marker is no run', r.code === 0 && readPausedNow()?.on === true, `exit ${r.code}; ${first(r)}`);
  r = await cli(['resume'], { extra: marks });
  const p3 = readPausedNow();
  check('resume, inside a run: refused, the pause stays on', refusedLine(r, 'resume') && p3?.on === true && p3?.by === 'cli', `exit ${r.code}; readPaused on ${p3?.on}, by ${p3?.by}; ${first(r)}`);
  r = await cli(['resume'], { extra: { hq_task: 'zq-task-1' } });
  check('resume, inside a run (a marker in lower case)', refusedLine(r, 'resume') && readPausedNow()?.on === true, `exit ${r.code}; ${first(r)}`);
  r = await cli(['resume']);
  check('resume, outside a run again', r.code === 0 && readPausedNow()?.on === false, `exit ${r.code}; ${first(r)}`);
  const recBefore = fs.readFileSync(S.recordFile, 'utf8');
  r = await cli(['stop'], { extra: marks });
  const stillUp = await health(P1);
  check('stop, inside a run: refused, the server and its record stay', refusedLine(r, 'stop') && fs.readFileSync(S.recordFile, 'utf8') === recBefore && stillUp?.status === 200 && stillUp.text.startsWith('partwise ok'), `exit ${r.code}; /health ${stillUp ? stillUp.status : 'no answer'}; ${first(r)}`);

  // ---------- task against the running server ----------
  let token = '';
  try { token = fs.readFileSync(path.join(S.runtime, `token.${P1}`), 'utf8').trim(); } catch {}
  r = await cli(['task', 'Synthetic brief: add a hello line to the sample readme', '--project', 'project-a']);
  const newId = r.code === 0 ? (r.out.match(/\btask (\S+) is in\b/)?.[1] || '') : '';
  const gotId = r.code === 0 && ID_RE.test(newId);
  const oneErr = r.code === 1 && r.errLines.length === 1 && /^task not sent: the server said \d{3}\b/.test(r.errLines[0]) && !/said 40[13]\b/.test(r.errLines[0]);
  check('task', !!token && (gotId || oneErr), gotId ? `exit 0, task id ${newId}` : `exit ${r.code}; ${oneErr ? 'the server error in one line: ' : ''}${first(r)}`);
  r = await cli(['task', 'list']);
  check('task list', r.code === 0 && (gotId ? r.out.includes(newId) : /no tasks yet|task\(s\)/.test(r.out)), `exit ${r.code}; ${short(r.outLines[r.outLines.length - 1], 80)}`);

  // ---------- proof 2: stop ends only what start started ----------
  rows = readTable();
  serverTree = rows ? treeOf(rows, server) : [];
  info(`server pid ${server.pid} with ${Math.max(0, serverTree.length - 1)} process(es) below it${serverTree.length > 1 ? ` (${serverTree.slice(1).map((m) => m.pid).join(', ')})` : ''}; decoy pid ${decoy.pid}`);
  r = await cli(['stop']);
  let left = [];
  let after = null;
  for (let i = 0; i < 20; i++) { after = readTable(); left = serverTree.filter((m) => present(after, m)); if (after && !left.length) break; await sleep(500); }
  const p1Quiet = !(await portAnswers(P1));
  check('stop', r.code === 0 && /^stopped: pid/m.test(r.out) && serverTree.length > 0 && after && !left.length && p1Quiet && !fs.existsSync(S.recordFile),
    `exit ${r.code}; ${left.length ? `still running: ${left.map((m) => m.pid).join(', ')}` : `the server and the ${serverTree.length - 1} process(es) below it are gone`}; port ${P1} ${p1Quiet ? 'quiet' : 'STILL ANSWERS'}; record ${fs.existsSync(S.recordFile) ? 'still there' : 'gone'}; ${first(r)}`);
  check('stop spares the decoy', decoyAlive(after) && await portAnswers(P2), `pid ${decoy.pid} still runs, same creation time, still on ${P2}`);

  writeRecord({ v: 1, pid: decoy.pid, port: P2, startedAt: decoyRow.startedAt - 3600000, image: 'node.exe', commandLine: `"${process.execPath}" ${HQ_MJS} serve ${P2}`, at: new Date().toISOString() });
  r = await cli(['stop']);
  check('stop, reused pid', r.code === 0 && /^refused/m.test(r.out) && !fs.existsSync(S.recordFile) && decoyAlive(readTable()), `exit ${r.code}; record cleared; decoy alive; ${first(r)}`);

  writeRecord({ v: 1, pid: decoy.pid, port: P2, startedAt: decoyRow.startedAt, image: 'node.exe', commandLine: `"${process.execPath}" ${HQ_MJS} serve ${P2}`, at: new Date().toISOString() });
  r = await cli(['stop']);
  check('stop, other command line', r.code === 0 && /^refused/m.test(r.out) && /command line/.test(r.out) && !fs.existsSync(S.recordFile) && decoyAlive(readTable()), `exit ${r.code}; record cleared; decoy alive; ${first(r)}`);

  writeRecord({ v: 1, pid: gonePid, port: P2, startedAt: Date.now() - 3600000, image: 'node.exe', commandLine: `"${process.execPath}" ${HQ_MJS} serve ${P2}`, at: new Date().toISOString() });
  r = await cli(['stop']);
  check('stop, gone pid', r.code === 0 && /already gone|^refused/m.test(r.out) && !fs.existsSync(S.recordFile) && decoyAlive(readTable()) && await portAnswers(P2), `exit ${r.code}; nothing killed, the decoy still on ${P2}; ${first(r)}`);

  fs.writeFileSync(S.recordFile, 'not a record\n');
  r = await cli(['stop']);
  check('stop, unreadable record', r.code === 1 && /no record stop can read/.test(r.err) && fs.existsSync(S.recordFile) && decoyAlive(readTable()), `exit ${r.code}; the file stays; ${first(r)}`);
  fs.rmSync(S.recordFile, { force: true });

  // the test's own decoy, by its own pid
  killTree(decoy);
  const decoyGone = await waitExit(decoy, 15000);
  check('decoy stopped', decoyGone, `pid ${decoy.pid}, by this test through tests/lib/children.mjs killTree`);
}

// ---------- the fake cases ----------
// the parent's side: this file again with --fakes <port>, in a child whose HQ_ENV is a scratch state folder of its own,
// so tools/lib/cli.mjs loads there and nothing the cases write lands in the run's state folder; each FAKE <json> line
// the child prints becomes one check
async function runFakes(port) {
  const state = path.join(S.run, 'fake-state');
  fs.mkdirSync(state);
  const child = spawnChild(process.execPath, [SELF, FAKES_FLAG, String(port)], { cwd: REPO, env: childEnv(MOCK, { HQ_ENV: state }), stdio: ['ignore', 'pipe', 'pipe'], timeout: CLI_MS });
  CLI_RUNS.push(child);
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((resolve) => {
    child.once('error', (e) => resolve(`a spawn error (${e.code || e.message})`));
    child.once('close', (c, signal) => resolve(c ?? signal));
  });
  OUTPUT.push(out, err);
  const cases = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith('FAKE ')) continue;
    try { cases.push(JSON.parse(line.slice(5))); } catch { cases.push({ name: 'fake line', ok: false, detail: `not JSON: ${short(line, 80)}` }); }
  }
  for (const c of cases) check(String(c.name), c.ok === true, String(c.detail ?? ''));
  const want = [...FAKE_PURE, ...(WIN ? FAKE_WIN : [])];
  const missing = want.filter((n) => !cases.some((c) => c.name === n));
  check('fake cases', code === 0 && !child.timedOut && !missing.length && cases.length === want.length && !err.trim(),
    `${cases.length} of ${want.length} ran in a child on its own scratch state folder, exit ${code}${child.timedOut ? ' (timed out)' : ''}${missing.length ? `; missing: ${missing.join(', ')}` : ''}${err.trim() ? `; stderr: ${short(err, 160)}` : ''}`);
}

// the child's side (--fakes <port>): every case calls tools/lib/cli.mjs with fakes stood in through _internals.setSys,
// on made-up pids, paths and command lines; one FAKE <json> line per case
async function fakeMain(portArg) {
  const say = (name, ok, detail = '') => console.log(`FAKE ${JSON.stringify({ name, ok: !!ok, detail: short(detail, 600) })}`);
  const port = Number(portArg);
  const tmp = path.resolve(os.tmpdir());
  const state = process.env.HQ_ENV ? path.resolve(process.env.HQ_ENV) : '';
  if (!state || state === tmp || !inside(tmp, state) || !Number.isInteger(port) || port < 1 || port > 65535) {
    say('fake setup', false, 'HQ_ENV must name a scratch state folder under the OS temp folder, and a port must follow --fakes');
    return 1;
  }
  const cli = await import(pathToFileURL(CLI_MJS).href);
  const T = cli._internals;
  const recFile = cli.recordFile();
  if (!inside(state, recFile)) { say('fake setup', false, 'the record file is not inside the scratch state folder'); return 1; }
  try {
    fakePure(T, say);
    if (WIN) await fakeWin(cli, T, say, port, recFile);
  } finally {
    T.resetSys();
  }
  return 0;
}

// the table shapes and the matcher: pure, every platform
function fakePure(T, say) {
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const NODE_Q = '"C:\\Program Files\\nodejs\\node.exe"';
  const winCmd = `${NODE_Q} "C:\\Partwise Code\\tools\\hq.mjs" serve 7333`;
  const rowLine = (o) => `ROW ${JSON.stringify(o)}`;

  // ---------- the Windows shape: queryRow's PowerShell answer ----------
  const w = T.parseRow(`\r\n${rowLine({ pid: 70041, ppid: 70040, name: 'Node.EXE', created: 1765249441123, cmd: winCmd })}\r\n`, 'win32');
  const wNone = T.parseRow('NONE\r\n', 'win32');
  const wNoTime = T.parseRow(rowLine({ pid: 70042, ppid: 70040, name: 'node.exe', created: -1, cmd: winCmd }), 'win32');
  const wBad = [T.parseRow('', 'win32'), T.parseRow('ROW {"pid": 70043,', 'win32')];
  say('table shape, Windows',
    w.row?.pid === 70041 && w.row.ppid === 70040 && w.row.startedAt === 1765249441123 && w.row.image === 'node.exe' && w.row.commandLine === winCmd
      && wNone.row === null && !wNone.error && wNoTime.row?.startedAt === null && wBad.every((b) => !!b.error && !('row' in b)),
    `ROW line: pid ${w.row?.pid}, ppid ${w.row?.ppid}, ${w.row?.image}, created ${w.row?.startedAt}, command line ${w.row?.commandLine === winCmd ? 'kept' : 'CHANGED'}; NONE: ${wNone.row === null ? 'no row' : 'a row'}; created -1: ${wNoTime.row?.startedAt}; an empty and a cut-off answer: ${wBad.map((b) => (b.error ? 'error' : 'no error')).join(', ')}`);

  // ---------- the POSIX shape: ps -o pid=,ppid=,lstart=,comm=,args= ----------
  const t0 = new Date(2026, 11, 9, 2, 54, 1);   // local time, as ps prints lstart
  const lstart = `${DAYS[t0.getDay()]} ${MONS[t0.getMonth()]} ${String(t0.getDate()).padStart(2, ' ')} 02:54:01 ${t0.getFullYear()}`;
  const posixCmd = '/usr/local/bin/node /opt/partwise/tools/hq.mjs serve 7333';
  const spacedCmd = '/usr/local/bin/node /opt/my partwise/tools/hq.mjs serve 7333';
  const p = T.parseRow(`  70051   70050 ${lstart} node            ${posixCmd}\n`, 'linux');
  const pSpace = T.parseRow(`70052 1 ${lstart} node ${spacedCmd}`, 'linux');
  const pNone = T.parseRow('', 'linux');
  const pBad = T.parseRow('70053 1 yesterday node /usr/local/bin/node', 'linux');
  say('table shape, POSIX',
    p.row?.pid === 70051 && p.row.ppid === 70050 && p.row.startedAt === t0.getTime() && p.row.image === 'node' && p.row.commandLine === posixCmd
      && pSpace.row?.commandLine === spacedCmd && pNone.row === null && !pNone.error && !!pBad.error,
    `ps line: pid ${p.row?.pid}, ppid ${p.row?.ppid}, ${p.row?.image}, lstart ${p.row?.startedAt === t0.getTime() ? 'read as local time' : `read as ${p.row?.startedAt}`}, args ${p.row?.commandLine === posixCmd ? 'kept' : 'CHANGED'}; a path with a space ${pSpace.row?.commandLine === spacedCmd ? 'kept' : 'LOST'}; empty: ${pNone.row === null ? 'no row' : 'a row'}; broken: ${pBad.error ? 'error' : 'no error'}`);

  // ---------- the matcher on Windows rows ----------
  const wo = { port: 7333, platform: 'win32', entry: 'C:\\Partwise Code\\tools\\hq.mjs', node: 'C:\\Program Files\\nodejs\\node.exe', spawnedAt: 1765249441000 };
  const wRow = (commandLine, extra = {}) => ({ pid: 70061, ppid: 70060, image: 'node.exe', startedAt: wo.spawnedAt + 800, commandLine, ...extra });
  const wPass = [
    ['as Start-Process writes it', wRow(winCmd)],
    ['any case', wRow('"c:\\program files\\nodejs\\NODE.EXE" "c:\\partwise code\\TOOLS\\HQ.MJS" serve 7333')],
    ['slashes and blanks', wRow(`${NODE_Q}   "C:/Partwise Code/tools/hq.mjs"  serve   7333 `)],
    ['inside the slack', wRow(winCmd, { startedAt: wo.spawnedAt - T.SPAWN_SLACK_MS + 20 })],
    ['no creation time', wRow(winCmd, { startedAt: null })],
  ].map(([label, r]) => ({ label, why: T.isOurServer(r, wo) }));
  const wFail = [
    ['another script', wRow(`${NODE_Q} "C:\\Partwise Code\\tools\\other.mjs" serve 7333`), /command line/],
    ['another port', wRow(`${NODE_Q} "C:\\Partwise Code\\tools\\hq.mjs" serve 7334`), /command line/],
    ['an extra argument', wRow(`${winCmd} --inspect`), /command line/],
    ['a node option', wRow(`${NODE_Q} --inspect "C:\\Partwise Code\\tools\\hq.mjs" serve 7333`), /command line/],
    ['no node', wRow('"C:\\Partwise Code\\tools\\hq.mjs" serve 7333'), /command line/],
    ['another program', wRow(winCmd, { image: 'made-up-tool.exe' }), /runs made-up-tool\.exe/],
    ['created before the spawn', wRow(winCmd, { startedAt: wo.spawnedAt - 60000 }), /before this start spawned/],
    ['no row', null, /gone/],
  ].map(([label, r, re]) => { const why = T.isOurServer(r, wo); return { label, why, ok: re.test(why) }; });
  const args = ['C:\\Partwise Code\\tools\\hq.mjs', 'plain', 'say "hi"', 'C:\\dir with a space\\', 'a\\\\"b', ''];
  const back = T.winArgv(`${NODE_Q} ${args.map(T.winArg).join(' ')}`).slice(1);
  const round = JSON.stringify(back) === JSON.stringify(args);
  say('matcher, Windows', wPass.every((x) => x.why === '') && wFail.every((x) => x.ok) && round,
    `ours: ${wPass.map((x) => `${x.label} ${x.why ? `NO (${x.why})` : 'yes'}`).join(', ')}; not ours: ${wFail.map((x) => `${x.label} ${x.ok ? 'no' : `WRONG (${x.why || 'it passed'})`}`).join(', ')}; winArgv reads back what winArg writes ${round ? 'exactly' : `WRONG: ${JSON.stringify(back)}`}`);

  // ---------- the matcher on POSIX rows ----------
  const po = { port: 7333, platform: 'linux', entry: '/opt/partwise/tools/hq.mjs', node: '/usr/local/bin/node' };
  const pr = p.row || {};
  const t = t0.getTime();
  const pPass = [
    ['spawned inside the second ps shows', T.isOurServer(pr, { ...po, spawnedAt: t + 400 })],
    ['a path with a space', T.isOurServer(pSpace.row, { ...po, entry: '/opt/my partwise/tools/hq.mjs', spawnedAt: t })],
    ['a comm cut to 15 characters', T.isOurServer({ ...pr, image: 'node-made-up-bu', commandLine: '/opt/bin/node-made-up-build /opt/partwise/tools/hq.mjs serve 7333' }, { ...po, node: '/opt/bin/node-made-up-build' })],
  ].map(([label, why]) => ({ label, why }));
  const pFail = [
    ['spawned 2.5 s later', T.isOurServer(pr, { ...po, spawnedAt: t + 2500 }), /before this start spawned/],
    ['another script', T.isOurServer({ ...pr, commandLine: '/usr/local/bin/node /opt/partwise/tools/worker.mjs serve 7333' }, po), /command line/],
    ['another path case', T.isOurServer({ ...pr, commandLine: '/usr/local/bin/node /opt/Partwise/tools/hq.mjs serve 7333' }, po), /command line/],
    ['a node option', T.isOurServer({ ...pr, commandLine: '/usr/local/bin/node --inspect /opt/partwise/tools/hq.mjs serve 7333' }, po), /command line/],
    ['another program', T.isOurServer({ ...pr, image: 'python3' }, po), /runs python3/],
  ].map(([label, why, re]) => ({ label, why, ok: re.test(why) }));
  say('matcher, POSIX', pPass.every((x) => x.why === '') && pFail.every((x) => x.ok),
    `ours: ${pPass.map((x) => `${x.label} ${x.why ? `NO (${x.why})` : 'yes'}`).join(', ')}; not ours: ${pFail.map((x) => `${x.label} ${x.ok ? 'no' : `WRONG (${x.why || 'it passed'})`}`).join(', ')}`);
}

// start, undoStart and stop against a fake world (Windows only, as they are)
async function fakeWin(cli, T, say, port, recFile) {
  const NODE = process.execPath;
  const IMAGE = path.basename(NODE).toLowerCase();
  const ENTRY = path.join(REPO, 'tools', 'hq.mjs');   // the server entry tools/lib/cli.mjs builds (its HQ_MJS)
  const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
  const serverCmd = `"${NODE}" ${q(ENTRY)} serve ${port}`;   // the server's command line, as Start-Process writes it
  const strangerCmd = `"${NODE}" C:\\made-up\\worker.mjs --listen ${port}`;
  const winText = (r) => (r ? `ROW ${JSON.stringify({ pid: r.pid, ppid: 70000, name: r.image, created: Number.isFinite(r.startedAt) ? r.startedAt : -1, cmd: r.commandLine })}\r\n` : 'NONE\r\n');
  const readRec = () => { try { return JSON.parse(fs.readFileSync(recFile, 'utf8')); } catch { return null; } };
  const hasRecord = () => fs.existsSync(recFile);
  const putRecord = (pid, extra = {}) => {
    fs.mkdirSync(path.dirname(recFile), { recursive: true });
    fs.writeFileSync(recFile, `${JSON.stringify({ v: 1, pid, port, startedAt: Date.now() - 600000, image: IMAGE, commandLine: serverCmd, url: `http://localhost:${port}/`, at: new Date().toISOString(), ...extra }, null, 2)}\n`);
  };
  const dropRecord = () => fs.rmSync(recFile, { force: true });
  const ioOf = () => { const io = { outs: [], errs: [] }; io.out = (s) => io.outs.push(String(s)); io.err = (s) => io.errs.push(String(s)); io.all = () => [...io.outs, ...io.errs]; return io; };
  const said = (io) => io.all().join(' | ') || '(no output)';
  const kills = (w) => (w.kills.length ? `KILLS ASKED: ${w.kills.join(', ')}` : 'nothing killed');
  const recNow = () => (hasRecord() ? 'a record' : 'no record');
  // one fake world per case, through the seam: table maps a pid to a row, null (NONE), { error }, or a function giving
  // one of those at read time; a pid not in it reads NONE. Spies: every read, every kill asked for, the spawn time.
  const world = (table = {}, spawnPid = 0) => {
    const w = { table, reads: [], kills: [], spawnedAt: null };
    T.setSys({
      queryRow: (pid) => { w.reads.push(pid); const e = typeof w.table[pid] === 'function' ? w.table[pid]() : w.table[pid]; return e?.error ? { error: e.error } : { text: winText(e || null) }; },
      stopSync: (recs) => { const pids = recs.map((x) => x.pid); w.kills.push(...pids); return { killed: pids, skipped: [], gone: [], failed: [] }; },
      spawnServer: () => { w.spawnedAt = Date.now(); return spawnPid ? { pid: spawnPid } : { why: 'no spawn in this case' }; },
      health: async () => ({ up: true, status: 200, partwise: true }),
      portAnswers: async () => false,
      alive: (pid) => !w.kills.includes(pid),
      guardCheck: async () => ({ ok: true, reason: '' }),
    });
    return w;
  };
  const startArgs = ['--port', String(port)];

  // ---------- start ----------
  {
    dropRecord();
    const w = world({}, 70011);
    w.table[70011] = () => ({ pid: 70011, image: IMAGE, commandLine: serverCmd, startedAt: w.spawnedAt + 40 });
    const io = ioOf();
    const rc = await cli.start(startArgs, io);
    const rec = readRec();
    say('fake start, match recorded',
      rc === 0 && rec?.pid === 70011 && rec.port === port && rec.image === IMAGE && rec.commandLine === serverCmd && rec.startedAt === w.spawnedAt + 40 && !w.kills.length && !io.errs.length,
      `exit ${rc}; record: ${rec ? `pid ${rec.pid}, port ${rec.port}, ${rec.image}, created ${rec.startedAt === w.spawnedAt + 40 ? 'as the row says' : 'NOT as the row says'}, command line ${rec.commandLine === serverCmd ? 'the server\'s' : 'ANOTHER'}` : 'none'}; ${kills(w)}; ${io.outs[0] || said(io)}`);
  }
  {
    const runs = [];
    for (const [label, image, commandLine] of [['node on another script', IMAGE, strangerCmd], ['another program', 'made-up-tool.exe', '"C:\\made-up\\made-up-tool.exe" --serve']]) {
      dropRecord();
      const w = world({}, 70012);
      w.table[70012] = () => ({ pid: 70012, image, commandLine, startedAt: w.spawnedAt + 900 });
      const io = ioOf();
      const rc = await cli.start(startArgs, io);
      runs.push({ label, rc, w, rec: recNow(), line: said(io),
        ok: rc === 1 && io.all().length === 1 && /^start failed: the server did not stay up; pid 70012 is not the Partwise server now \(/.test(io.errs[0] || '') && !hasRecord() && !w.kills.length });
    }
    say('fake start, reused pid not recorded', runs.every((x) => x.ok), runs.map((x) => `${x.label}: exit ${x.rc}, ${x.rec}, ${kills(x.w)}, ${x.line}`).join(' || '));
  }
  {
    dropRecord();
    const w = world({}, 70013);
    w.table[70013] = () => ({ pid: 70013, image: IMAGE, commandLine: serverCmd, startedAt: w.spawnedAt - 60000 });
    const io = ioOf();
    const rc = await cli.start(startArgs, io);
    say('fake start, created before the spawn',
      rc === 1 && io.all().length === 1 && /^start failed: the server did not stay up; pid 70013 is not the Partwise server now \(it started at .* before this start spawned/.test(io.errs[0] || '') && !hasRecord() && !w.kills.length,
      `exit ${rc}; ${recNow()}; ${kills(w)}; ${said(io)}`);
  }
  {
    dropRecord();
    const w = world({}, 70014);   // 70014 reads NONE
    const io = ioOf();
    const rc = await cli.start(startArgs, io);
    say('fake start, missing pid',
      rc === 1 && io.all().length === 1 && /^start failed: the server did not stay up; pid 70014 is gone\./.test(io.errs[0] || '') && !hasRecord() && !w.kills.length && w.reads.length === 3,
      `exit ${rc}; ${recNow()}; ${w.reads.length} reads (three tries, no undo read); ${kills(w)}; ${said(io)}`);
  }
  {
    dropRecord();
    const w = world({ 70015: { error: 'a made-up read failure' } }, 70015);
    const io = ioOf();
    const rc = await cli.start(startArgs, io);
    say('fake start, table unreadable',
      rc === 1 && io.all().length === 2 && /could not be read back \(a made-up read failure\)/.test(io.errs[0] || '') && /could not be checked .*nothing was stopped/.test(io.errs[1] || '') && !hasRecord() && !w.kills.length && w.reads.length === 4,
      `exit ${rc}; ${recNow()}; ${w.reads.length} reads (three tries, one undo read); ${kills(w)}; ${said(io)}`);
  }

  // ---------- undoStart ----------
  const spawnedAt = Date.now() - 5000;
  {
    putRecord(70021);
    const w = world({ 70021: { pid: 70021, image: IMAGE, commandLine: strangerCmd, startedAt: spawnedAt + 2000 } });
    const io = ioOf();
    await T.undoStart(70021, io, { port, spawnedAt });
    say('fake undo, mismatch skipped and cleared',
      !w.kills.length && io.all().length === 1 && /^nothing stopped: pid 70021 is no longer the server this start made \(its command line/.test(io.errs[0] || '') && !hasRecord(),
      `${kills(w)}; record ${hasRecord() ? 'STILL THERE' : 'cleared'}; ${said(io)}`);
  }
  {
    putRecord(70023);
    const w = world({});
    const io = ioOf();
    await T.undoStart(70023, io, { port, spawnedAt });
    say('fake undo, missing pid',
      !w.kills.length && io.all().length === 1 && /^nothing stopped: the server this start made \(pid 70023\) is gone/.test(io.errs[0] || '') && !hasRecord(),
      `${kills(w)}; record ${hasRecord() ? 'STILL THERE' : 'cleared'}; ${said(io)}`);
  }
  {
    dropRecord();
    const w = world({ 70022: { pid: 70022, image: IMAGE, commandLine: serverCmd, startedAt: spawnedAt + 300 } });
    const io = ioOf();
    await T.undoStart(70022, io, { port, spawnedAt });
    say('fake undo, match stopped',
      w.kills.join(',') === '70022' && io.all().length === 1 && /^stopped the server this start made \(pid 70022\) again/.test(io.errs[0] || ''),
      `kills asked: ${w.kills.join(', ') || 'none'}; ${said(io)}`);
  }

  // ---------- stop ----------
  const t = Date.now() - 600000;
  {
    putRecord(70031, { startedAt: t, commandLine: strangerCmd });   // the record and the row agree, but neither is the server
    const w = world({ 70031: { pid: 70031, image: IMAGE, commandLine: strangerCmd, startedAt: t } });
    const io = ioOf();
    const rc = await cli.stop([], io);
    say('fake stop, mismatch skipped and cleared',
      rc === 0 && io.all().length === 1 && /^nothing to stop: pid 70031 is not the Partwise server \(its command line/.test(io.outs[0] || '') && !hasRecord() && !w.kills.length,
      `exit ${rc}; ${kills(w)}; record ${hasRecord() ? 'STILL THERE' : 'cleared'}; ${said(io)}`);
  }
  {
    putRecord(70032, { startedAt: t });   // the server's command line on record, another one on the row
    const w = world({ 70032: { pid: 70032, image: IMAGE, commandLine: strangerCmd, startedAt: t } });
    const io = ioOf();
    const rc = await cli.stop([], io);
    say('fake stop, command line changed',
      rc === 0 && io.all().length === 1 && /^refused: pid 70032 is another process now: its command line is not the one recorded/.test(io.outs[0] || '') && !hasRecord() && !w.kills.length,
      `exit ${rc}; ${kills(w)}; record ${hasRecord() ? 'STILL THERE' : 'cleared'}; ${said(io)}`);
  }
  {
    putRecord(70033);
    const w = world({});
    const io = ioOf();
    const rc = await cli.stop([], io);
    say('fake stop, missing pid',
      rc === 0 && io.all().length === 1 && /^nothing to stop: the server it started \(pid 70033\) is already gone/.test(io.outs[0] || '') && !hasRecord() && !w.kills.length,
      `exit ${rc}; ${kills(w)}; record ${hasRecord() ? 'STILL THERE' : 'cleared'}; ${said(io)}`);
  }
  {
    putRecord(70034, { startedAt: t });
    const w = world({ 70034: { pid: 70034, image: IMAGE, commandLine: serverCmd, startedAt: t } });
    const io = ioOf();
    const rc = await cli.stop([], io);
    say('fake stop, match stopped',
      rc === 0 && w.kills.join(',') === '70034' && io.all().length === 1 && /^stopped: pid 70034 on port \d+\./.test(io.outs[0] || '') && !hasRecord(),
      `exit ${rc}; kills asked: ${w.kills.join(', ') || 'none'}; record ${hasRecord() ? 'STILL THERE' : 'gone'}; ${said(io)}`);
  }
  {
    putRecord(70035);
    const w = world({ 70035: { error: 'a made-up read failure' } });
    const io = ioOf();
    const rc = await cli.stop([], io);
    say('fake stop, table unreadable',
      rc === 1 && io.all().length === 1 && /^stop refused: a made-up read failure/.test(io.errs[0] || '') && hasRecord() && !w.kills.length,
      `exit ${rc}; ${kills(w)}; record ${hasRecord() ? 'stays' : 'GONE'}; ${said(io)}`);
    dropRecord();
  }
}

// the server and the decoy never outlive the run
async function safetyNet() {
  if (WIN && server) {
    const rec = readRecord();
    if (rec && rec.pid === server.pid && rec.startedAt === server.startedAt) { try { await cli(['stop']); } catch {} }
    const rows = readTable();
    if (rows && present(rows, server)) {
      const res = stopSync([server], { tree: true });
      info(`safety net: the server tree was still up; stopped ${res.killed.join(', ') || 'nothing'}`);
    }
  }
  if (held(decoy)) { killTree(decoy); await waitExit(decoy, 15000); }
}

// the run folder goes at the end of every run, pass or fail, once the server and the decoy are stopped; --keep keeps it
function removeRunFolder() {
  if (!S.run) return;
  const safe = path.dirname(S.run) === path.resolve(os.tmpdir()) && path.basename(S.run).startsWith(PREFIX);
  if (KEEP || !safe) { info(`run folder kept${KEEP ? ' (--keep)' : ' (not a partwise-cli- folder right under the OS temp folder)'}: ${S.run}`); return; }
  let err = null;
  try { fs.rmSync(S.run, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { err = e; }
  check('cleanup', !err && !fs.existsSync(S.run), err ? `the run folder could not be removed: ${short(err.message)}` : 'the run folder is removed');
}

async function run() {
  const repoAtStart = repoSnap();
  try {
    try { await main(); } catch (e) { check('no crash', false, short(e?.stack || e, 400)); }
    try { await safetyNet(); } catch (e) { check('safety net', false, short(e?.message || e)); }
    if (S.run && WIN && (server || decoy)) {
      const end = readTable();
      const watched = [...serverTree, server, decoyRow].filter(Boolean);
      const leftover = end ? [...new Map(watched.filter((m) => present(end, m)).map((m) => [m.pid, m])).keys()] : null;
      const cliLeft = CLI_RUNS.filter(held).map((c) => c.pid);
      check('no leftovers', end && !leftover.length && !cliLeft.length && !held(decoy),
        `watched: server ${server?.pid ?? 'none'}${serverTree.length > 1 ? ` and ${serverTree.slice(1).map((m) => m.pid).join(', ')} below it` : ''}, decoy ${decoy?.pid ?? 'none'}, ${CLI_RUNS.length} CLI runs; ${end ? `still running: ${[...(leftover || []), ...cliLeft].join(', ') || 'none'}` : 'the process table could not be read'}`);
    }
    if (S.run && WIN && serverPort) {
      let token = '';
      try { token = fs.readFileSync(path.join(S.runtime, `token.${serverPort}`), 'utf8').trim(); } catch {}
      check('token never printed', !token || !OUTPUT.some((o) => o.includes(token)), token ? `the per-start token is in none of the ${CLI_RUNS.length} CLI runs' output` : 'no token file left to compare (the server removed it)');
    }
    if (S.run) check('git status', sameSnap(repoAtStart, repoSnap()), 'the repo is as it was before the run');
  } catch (e) {
    check('end checks ran', false, short(e?.stack || e, 400));
  } finally {
    removeRunFolder();   // after safetyNet above, which never throws out of its try: the server and the decoy stop first
  }
  const bad = results.filter((x) => !x).length;
  console.log(`${results.length - bad} passed, ${bad} failed`);
  return bad || !results.length ? 1 : 0;
}

if (process.argv[2] === FAKES_FLAG) {
  fakeMain(process.argv[3]).then((code) => { process.exitCode = code; }, (e) => { console.log(`FAKE ${JSON.stringify({ name: 'fake crash', ok: false, detail: short(e?.stack || e, 400) })}`); process.exitCode = 1; });
} else {
  run().then((code) => { process.exitCode = code; }, (e) => { console.log(`FAIL cli test: ${short(e?.stack || e, 400)}`); console.log('0 passed, 1 failed'); process.exitCode = 1; });
}
