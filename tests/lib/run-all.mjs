#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// npm test: every test folder under tests/, one file at a time.
//
//   node tests/lib/run-all.mjs          what npm test runs
//   node tests/lib/run-all.mjs --list   print the files it would run, run nothing
//
// The test folders are found at run time: every folder directly under tests/ except lib/ (the helpers the tests
// import, this file too) and fixtures/ (data). Each .mjs file in each of them runs with node from the repo root, in
// name order, one at a time, under a per-file timeout (PER_FILE_MS). Then tests/fixtures/generate.mjs runs with --check
// (never without it: without --check it rewrites the fixtures). A test file added later is picked up with no change here.
//
// Skipped by name, because they are helpers and not tests (each gets a SKIP line with this reason):
//   tests/land/harness.mjs   the shared harness the tests/land files import; run on its own it checks nothing
//
// One line per file: PASS (exit 0), SKIP (exit 0 and the file printed only SKIP lines: a test that skipped itself,
// with its first SKIP line as the reason, or a helper above, which does not run) or FAIL (any other exit code, or the
// timeout). In brackets: the exit code or the timeout, a SKIP's reason, the file's own last tally line when it printed
// one ("<n> passed, <m> failed"; "pass" and "fail" count too) and its time. After a FAIL, the last lines of its output.
// Then one totals line. The exit code is 1 when any file failed, else 0.
//
// Each file runs with this process's env minus HQ_ENV and CLAUDE_CONFIG_DIR, so a test only ever sees the scratch
// state folder it makes itself, never the caller's state or sign-in folder. HQ_PORTS stays: a test that serves takes its
// port from that lease (tests/lib/ports.mjs) or lets the OS pick one (port 0). This file opens no port, makes no network
// call and installs nothing. A file that runs past its timeout has its process tree stopped (tests/lib/children.mjs),
// so nothing it started is left running.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnChild } from './children.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TESTS = path.join(REPO, 'tests');
export const NOT_TEST_FOLDERS = Object.freeze(['lib', 'fixtures']);
export const SKIP_BY_NAME = Object.freeze({
  'tests/land/harness.mjs': 'a helper, not a test: the shared harness the tests/land files import',
});
export const FIXTURE_CHECK = Object.freeze(['tests/fixtures/generate.mjs', '--check']);
// 15 minutes: above the longest wait a test has of its own (tests/ui/streamer-mode.mjs waits up to 10 minutes for free
// RAM, then builds and renders), so a test that times itself out says why before this limit stops it
export const PER_FILE_MS = 15 * 60 * 1000;
const TAIL_LINES = 30;
const KEEP_CHARS = 64 * 1024;

// [{ file, args }] in run order: each test folder's .mjs files, then the fixture check
export function plan(root = REPO) {
  const testsDir = path.join(root, 'tests');
  const folders = fs.readdirSync(testsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !NOT_TEST_FOLDERS.includes(d.name)).map((d) => d.name).sort();
  const out = [];
  for (const f of folders) {
    const names = fs.readdirSync(path.join(testsDir, f), { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.mjs')).map((d) => d.name).sort();
    for (const n of names) out.push({ file: `tests/${f}/${n}`, args: [] });
  }
  out.push({ file: FIXTURE_CHECK[0], args: FIXTURE_CHECK.slice(1) });
  return out;
}

export function childEnv(env = process.env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (['HQ_ENV', 'CLAUDE_CONFIG_DIR'].includes(k.toUpperCase())) delete out[k];
  return out;
}

// a finished run -> PASS, SKIP or FAIL, from the exit code and the lines the file printed
export function verdictOf({ code, timedOut = false, output = '' }) {
  if (timedOut) return { word: 'FAIL', why: `timed out after ${PER_FILE_MS / 60000} min` };
  if (code !== 0) return { word: 'FAIL', why: `exit ${code}` };
  const lines = output.split(/\r?\n/).map((l) => l.trim());
  const skips = lines.filter((l) => /^SKIP\b/.test(l));
  const others = lines.filter((l) => /^(PASS|FAIL|ok)\b/.test(l));
  if (skips.length && !others.length) return { word: 'SKIP', why: skips[0].replace(/^SKIP\s*/, '').slice(0, 200) };
  return { word: 'PASS', why: '' };
}

// the file's own last tally line, as "<n> passed, <m> failed" ("<n> pass, <m> fail" read the same); null without one
export function tallyOf(output = '') {
  let last = null;
  for (const l of String(output).split(/\r?\n/)) {
    const m = /(\d+)\s+pass(?:ed)?\b.*?(\d+)\s+fail(?:ed|s)?\b/i.exec(l);
    if (m) last = `${m[1]} passed, ${m[2]} failed`;
  }
  return last;
}

function runOne({ file, args }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let output = '';
    const keep = (b) => { output = (output + b.toString('utf8')).slice(-KEEP_CHARS); };
    const child = spawnChild(process.execPath, [file, ...args], { cwd: REPO, env: childEnv(), timeout: PER_FILE_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.once('error', (e) => resolve({ code: `error ${e.code || e.message}`, timedOut: false, output, ms: Date.now() - t0 }));
    // the exit decides; its output is read until the pipes close, at most 2 s more (a leftover grandchild holding a
    // pipe open never holds the run)
    child.once('exit', (code, signal) => {
      const done = () => { clearTimeout(t); child.stdout.destroy(); child.stderr.destroy(); resolve({ code: code ?? signal, timedOut: !!child.timedOut, output, ms: Date.now() - t0 }); };
      const t = setTimeout(done, 2000);
      child.once('close', done);
    });
  });
}

async function main(argv) {
  const files = plan();
  if (argv.includes('--list')) {
    for (const f of files) console.log(`${[f.file, ...f.args].join(' ')}${SKIP_BY_NAME[f.file] ? `   (skipped: ${SKIP_BY_NAME[f.file]})` : ''}`);
    return 0;
  }
  const t0 = Date.now();
  const n = { PASS: 0, SKIP: 0, FAIL: 0 };
  for (const f of files) {
    const name = [f.file, ...f.args].join(' ');
    if (SKIP_BY_NAME[f.file]) { n.SKIP++; console.log(`SKIP  ${name}  (not run: ${SKIP_BY_NAME[f.file]})`); continue; }
    const r = await runOne(f);
    const v = verdictOf(r);
    n[v.word]++;
    const tally = tallyOf(r.output);
    const bits = [v.word === 'FAIL' ? v.why : `exit ${r.code}`, ...(v.word === 'SKIP' ? [v.why] : []), ...(tally ? [tally] : []), `${(r.ms / 1000).toFixed(1)} s`];
    console.log(`${v.word}  ${name}  (${bits.join('; ')})`);
    if (v.word === 'FAIL') for (const l of r.output.trimEnd().split(/\r?\n/).slice(-TAIL_LINES)) console.log(`      | ${l}`);
  }
  console.log(`npm test: ${files.length} files, ${n.PASS} passed, ${n.SKIP} skipped, ${n.FAIL} failed (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  return n.FAIL ? 1 : 0;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  if (!fs.existsSync(TESTS)) { console.error(`no tests folder at ${TESTS}`); process.exitCode = 1; }
  else main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack || e); process.exitCode = 1; });
}
