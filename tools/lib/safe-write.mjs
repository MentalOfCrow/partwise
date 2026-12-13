// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe writes: a write that a crash, a kill or a full disk cuts short never leaves a partial file behind.
//   atomicWriteSync(target, data, { retries })   temp, fsync, close, rename: <target>.<pid>.<6 hex>.tmp beside the target
//                       ('wx'), every byte written, fsyncSync, closeSync, then renameSync over the target (EPERM, EBUSY and
//                       EACCES at the rename retried RETRIES (5) times, RETRY_MS (100 ms) apart). The target is the old
//                       file or the new one, never a part of either. A failure removes the temp file and throws
//   writeFileSafe(target, data, { retries })   the file writer: the parent folder made (recursive), then
//                       atomicWriteSync. -> { ok: true }; a failure throws
//   appendLineSafe(file, line)   a log line: the parent folder made, then open 'a', write, fsync, close on every call;
//                       never a handle kept open. -> { ok: true }; a failure throws
//   _internals          setHook(fn | null): fn(step, target) at each step of atomicWriteSync (opened, written, synced,
//                       closed) and appendLineSafe (opened, written, synced), a throw there is that step's error; reset
//                       clears it
// Node built-ins only: cheap to load in any CLI child.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const RETRIES = 5;
export const RETRY_MS = 100;
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
let hook = null;
const at = (step, file) => { if (hook) hook(step, file); };

// ---------- the atomic write ----------
export function atomicWriteSync(target, data, { retries = RETRIES } = {}) {
  const abs = path.resolve(String(target));
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8');
  const tmp = `${abs}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  let fd = null, made = false;
  try {
    fd = fs.openSync(tmp, 'wx');
    made = true;
    at('opened', abs);
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    at('written', abs);
    fs.fsyncSync(fd);
    at('synced', abs);
    fs.closeSync(fd); fd = null;
    at('closed', abs);
    for (let k = 0; ; k++) {
      try { fs.renameSync(tmp, abs); break; }
      catch (e) { if (k >= retries || !RETRY_CODES.has(e?.code)) throw e; sleepSync(RETRY_MS); }
    }
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    if (made) { try { fs.rmSync(tmp, { force: true }); } catch {} }
    throw e;
  }
}

// ---------- the writers ----------
export function writeFileSafe(target, data, opts = {}) {
  const { retries = RETRIES } = isObj(opts) ? opts : {};
  const abs = path.resolve(String(target));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  atomicWriteSync(abs, data, { retries });
  return { ok: true };
}

export function appendLineSafe(file, line) {
  const abs = path.resolve(String(file));
  const text = String(line ?? '').replace(/\r?\n$/, '') + '\n';
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const fd = fs.openSync(abs, 'a');
  try { at('opened', abs); fs.writeSync(fd, text); at('written', abs); fs.fsyncSync(fd); at('synced', abs); } finally { fs.closeSync(fd); }
  return { ok: true };
}

export const _internals = Object.freeze({
  setHook(fn) { hook = typeof fn === 'function' ? fn : null; },
  reset() { hook = null; },
});
