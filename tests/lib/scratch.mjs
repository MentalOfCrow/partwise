// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Per-run scratch folders for the test suites. Suites that used one fixed name under %TEMP% let two runs at the same
// time (a worker's run and a trial) wipe and fill one folder together. Now each run gets its own folder, removed when
// it exits.
//
//   scratchDir(tag, { port, keep })   <base>\hq-<tag>-<pid>-<port, or 6 random hex chars>, created empty; base is
//                                     HQ_TEST_SCRATCH_BASE or os.tmpdir(). Removed at process exit unless keep
//                                     (a boolean, or a function asked at exit; default: --keep among the arguments).
//
// The hq- prefix keeps it a test scratch folder for the guard, tools/scratch-clean.mjs and the process sweep.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const made = new Map();    // folder -> keep
function removeAll() {
  for (const [dir, keep] of made) {
    let kept = false;
    try { kept = typeof keep === 'function' ? keep() : keep; } catch {}    // a suite that died before its counters: remove
    if (kept) continue;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (e) { console.log(`note  scratch left at ${dir}: ${e.message}`); }
  }
}
export function scratchDir(tag, { port, keep = () => process.argv.includes('--keep') } = {}) {
  const name = String(tag ?? '').replace(/[^A-Za-z0-9._-]+/g, '-');
  if (!name) throw new Error('scratchDir: a tag is needed');
  const suffix = port != null && port !== '' ? String(port) : crypto.randomBytes(3).toString('hex');
  const dir = path.resolve(process.env.HQ_TEST_SCRATCH_BASE || os.tmpdir(), `hq-${name}-${process.pid}-${suffix}`);
  fs.rmSync(dir, { recursive: true, force: true });    // left by an earlier process with the same pid and port
  fs.mkdirSync(dir, { recursive: true });
  if (!made.size) process.on('exit', removeAll);
  made.set(dir, keep);
  return dir;
}
