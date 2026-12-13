// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The HQ server's own log: runtime\hq-server.log, so a boot that failed leaves its reason on disk, also when the
// server runs with --quiet.
//   openServerLog({ port })   tools/hq.mjs serve calls it before anything else: the live server (the default port on the real
//                             HQ folder) or any server with HQ_SERVER_LOG set writes the log; any other server, and
//                             every CLI command, writes nothing. Writes one "server starting" line. -> the file, or
//                             null when this process does not write
//   serverLog(line)           appends one line (sync, so a line written just before a crash survives; continuation
//                             lines of a stack are indented). true when written; false when the log is not open or
//                             the write failed. Never throws.
//   logPath                 HQ_SERVER_LOG when set (tests point it into their scratch folder), else
//                             <HQ_ENV>\runtime\hq-server.log
//   logName                 the open file (else logPath) as people read it: runtime\hq-server.log on the HQ folder
//   MAX_BYTES                 5 MB: a write that would pass it first moves the file to hq-server.log.1 (one old file,
//                             replaced each time; copy and truncate when Windows refuses the rename)
//   closeServerLog          tests: stop writing, drop the exit record's hook and give stderr back
// every death of a server that writes the log leaves its reason on disk, and
// its stderr is kept in a small file. Both files sit in the log's folder (runtime\ on the live server), and only the
// servers that write the log write them (writesLog), so a test server never touches the live folder's files.
//   installExitRecord({ port })   serve calls it once, right after openServerLog. It arms the one crash hook,
//                             process.on('uncaughtExceptionMonitor'), which only observes: no 'uncaughtException' or
//                             'unhandledRejection' listener is ever added (on Node 24 the first replaces the crash
//                             exit and the second stops the throw mode), so an uncaught exception, or an unhandled
//                             rejection (Node's throw mode makes it one), still crashes with exit code 1, as without the hook, and
//                             leaves recordExit's entry and file, its trace also in the stderr file. An exception that
//                             another listener handles is no death and is not recorded. -> the exit file, or null
//   recordExit({ code, reason, detail })   one redacted entry "exit <code>: <reason>" in the log (detail, a stack, as
//                             its indented continuation lines) and hq-exit.json { code, reason, at }: reason redacted
//                             (redact.mjs redactor), one line, at most REASON_MAX chars; at an ISO time. Both written
//                             synchronously (it runs during a crash); never throws. -> true when hq-exit.json was written
//   signalExit(sig, { exit })   serve's SIGINT, SIGTERM, SIGBREAK and SIGHUP handlers: recordExit({ code: 130, reason:
//                             'signal <sig>' }), then exit(130) (process.exit; tests pass a stand-in)
//   keepStderr({ port })      every write to process.stderr (console.error, warnings, a worker's stderr) still reaches
//                             the console and is also appended to hq-server.err.log: redacted as a whole, so a key
//                             across its lines is masked too, then each line stamped "[YYYY-MM-DD HH:MM] " (local time).
//                             The size rule (runtime-bounds.mjs rotateIfBig, ERR_MAX_BYTES): a file at the cap
//                             becomes hq-server.err-<local date>[-n].log before the start's first line and before any
//                             later one, and those over 14 days old are deleted. Only process.stderr is kept: a child
//                             with inherited stdio, or a fatal V8 error (out of memory), writes below node. -> the file
//   exitPath, errLogPath  hq-exit.json and hq-server.err.log in the folder of logPath
// The server keeps its own stderr instead of a cmd /c 2>> wrapper at launch: the wrapper would make WMI answer
// cmd.exe's pid, which a stop by that pid leaves node running behind, and cmd's redirect cannot redact.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ENV, PATHS, IS_SCRATCH } from './config.mjs';
import { redactor } from './redact.mjs';
import { ROTATE_BYTES, rotateIfBig, pruneRotated } from './runtime-bounds.mjs';
import { localStamp } from './local-time.mjs';   // 'YYYY-MM-DD HH:MM' in the user's zone (timeZone key, else the process zone)
import { HQ_SERVER_PORT } from './ports.mjs';

export const MAX_BYTES = 5 * 1024 * 1024;
export const LIVE_PORT = HQ_SERVER_PORT;   // tools/lib/ports.mjs, the default server port
export const ERR_MAX_BYTES = ROTATE_BYTES;   // the err log's cap, 5 MB
export const CRASH_CODE = 1;                 // node's exit code for an uncaught exception
export const SIGNAL_CODE = 130;
export const REASON_MAX = 500;
const PENDING_MAX = 16 * 1024;               // stderr text without a newline is kept up to this, then written as it is
let file = null;
let monitor = null;
let exitFile = null;
let err = null;                              // the kept stderr: { file, stream, write, wrapper, pending, decoder, busy }

export const logPath = (env = process.env) => (env.HQ_SERVER_LOG ? path.resolve(env.HQ_SERVER_LOG) : path.join(PATHS.runtime, 'hq-server.log'));
export const exitPath = (env = process.env) => path.join(path.dirname(logPath(env)), 'hq-exit.json');
export const errLogPath = (env = process.env) => path.join(path.dirname(logPath(env)), 'hq-server.err.log');
export const writesLog = ({ port, scratch = IS_SCRATCH, env = process.env } = {}) => !!env.HQ_SERVER_LOG || (Number(port) === LIVE_PORT && !scratch);
export function logName() {
  const f = file || logPath();
  const rel = path.relative(ENV, f);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : f;
}

export function openServerLog({ port, scratch = IS_SCRATCH, env = process.env } = {}) {
  try {
    if (!writesLog({ port, scratch, env })) return null;
    const f = logPath(env);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    file = f;
    serverLog(`[${localStamp()}] server starting: port ${port}, pid ${process.pid}, node ${process.version}`);
    return file;
  } catch { return null; }
}

export function closeServerLog() {
  if (monitor) process.off('uncaughtExceptionMonitor', monitor);
  monitor = null;
  exitFile = null;
  if (err && err.stream.write === err.wrapper) err.stream.write = err.write;
  err = null;
  file = null;
}

// the file before a write that would pass MAX_BYTES becomes hq-server.log.1
function rotate(f, add) {
  let size = 0;
  try { size = fs.statSync(f).size; } catch { return; }
  if (size === 0 || size + add <= MAX_BYTES) return;
  try { fs.renameSync(f, `${f}.1`); return; } catch {}
  try { fs.copyFileSync(f, `${f}.1`); fs.truncateSync(f, 0); } catch {}
}

export function serverLog(line) {
  const f = file;
  if (!f) return false;
  try {
    const text = `${String(line).replace(/\r?\n/g, '\n    ')}\n`;
    rotate(f, Buffer.byteLength(text));
    fs.appendFileSync(f, text);
    return true;
  } catch { return false; }
}

// ---------- the exit record ----------
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();
function textOf(v) { try { return String(v); } catch { return 'an unprintable value'; } }
// the error as node prints it (its stack, else the value), and its "at" lines alone
function stackOf(e) { try { return String(e?.stack || e); } catch { return textOf(e); } }
function framesOf(e) { const s = stackOf(e); const i = s.search(/\n\s+at /); return i >= 0 ? s.slice(i + 1) : ''; }
// an uncaught exception that a listener or a capture callback (a domain) takes is no crash: the process goes on
const handledElsewhere = () => process.listenerCount('uncaughtException') > 0 || process.hasUncaughtExceptionCaptureCallback();

function onFatal(e, origin) {
  try {
    if (handledElsewhere()) return;
    const reason = `fatal ${origin}: ${textOf(e)}`;
    flushErr();
    if (err) appendErr(err, `fatal ${origin}: ${stackOf(e)}`);
    recordExit({ code: CRASH_CODE, reason, detail: framesOf(e) });
  } catch {}
}

export function installExitRecord(opts) {
  try {
    const { port, scratch = IS_SCRATCH, env = process.env } = opts || {};
    if (!writesLog({ port, scratch, env })) return null;
    const f = exitPath(env);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    exitFile = f;
    if (!monitor) { monitor = onFatal; process.on('uncaughtExceptionMonitor', monitor); }
    return f;
  } catch { return null; }
}

export function recordExit(opts) {
  const f = exitFile;
  if (!f) return false;
  try {
    const { code = null, reason = '', detail = '' } = opts || {};
    flushErr();
    const r = redactor();
    const why = oneLine(textOf(reason ?? ''));
    const c = Number.isInteger(code) ? code : null;
    serverLog(`[${localStamp()}] exit ${c ?? 'unknown'}: ${r(detail ? `${why}\n${textOf(detail)}` : why)}`);
    fs.writeFileSync(f, `${JSON.stringify({ code: c, reason: r.cut(why, REASON_MAX), at: new Date().toISOString() }, null, 2)}\n`);
    return true;
  } catch { return false; }
}

export function signalExit(sig, opts) {
  recordExit({ code: SIGNAL_CODE, reason: `signal ${textOf(sig)}` });
  const exit = typeof opts?.exit === 'function' ? opts.exit : (code) => process.exit(code);
  return exit(SIGNAL_CODE);
}

// ---------- the kept stderr ----------
export function keepStderr(opts) {
  try {
    if (err) return err.file;
    const { port, scratch = IS_SCRATCH, env = process.env, stream = process.stderr } = opts || {};
    if (!writesLog({ port, scratch, env })) return null;
    const f = errLogPath(env);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (rotateIfBig(f, ERR_MAX_BYTES)) pruneRotated(f);
    const s = { file: f, stream, write: stream.write, wrapper: null, pending: '', decoder: new StringDecoder('utf8'), busy: false };
    s.wrapper = function write(chunk, ...rest) {
      take(s, chunk);
      return s.write.call(this, chunk, ...rest);
    };
    stream.write = s.wrapper;
    err = s;
    return f;
  } catch { return null; }
}

// a write's text joins what is pending; every complete line goes to the file, the rest waits for its newline
function take(s, chunk) {
  if (s.busy || err !== s) return;
  s.busy = true;
  try {
    s.pending += typeof chunk === 'string' ? chunk : ArrayBuffer.isView(chunk) ? s.decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)) : textOf(chunk);
    const end = s.pending.lastIndexOf('\n');
    if (end >= 0) { appendErr(s, s.pending.slice(0, end)); s.pending = s.pending.slice(end + 1); }
    if (s.pending.length > PENDING_MAX) { appendErr(s, s.pending); s.pending = ''; }
  } catch {} finally { s.busy = false; }
}

function appendErr(s, text) {
  try {
    const at = localStamp();
    const out = redactor()(text).split('\n').map((l) => `[${at}] ${l.replace(/\r$/, '')}\n`).join('');
    if (rotateIfBig(s.file, ERR_MAX_BYTES)) pruneRotated(s.file);
    fs.appendFileSync(s.file, out);
    return true;
  } catch { return false; }
}

function flushErr() {
  const s = err;
  if (!s || !s.pending) return;
  const text = s.pending;
  s.pending = '';
  appendErr(s, text);
}
