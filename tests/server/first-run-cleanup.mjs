#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Test runs leave no run folder behind in the temp folder, pass or fail: tests/server/cli.mjs (partwise-cli-XXXXXX)
// and tests/server/overview.mjs (partwise-overview-test-XXXXXX) remove theirs in a finally block. Node 24, no packages,
// nothing paid, no port. Each file runs as a child with TEMP, TMP and TMPDIR pointed at a scratch folder of this run
// and --fail-early, the test-only switch that makes one early check fail; the real temp folder is only the parent of
// that scratch folder (tests/lib/scratch.mjs, removed at exit unless --keep), nothing in it is read or touched.
// Per file:
//   - with --fail-early: exit 1, the forced FAIL line, its run folder made inside the scratch temp folder (named in
//     its output) and gone afterwards, and no partwise-cli-* or partwise-overview-test* name left there;
//   - with --fail-early --keep: the run folder stays, as asked (this file then removes it).
//
//   node tests/server/first-run-cleanup.mjs [--keep]
//
// One PASS or FAIL line per check, then "<n> passed, <m> failed". Exit code 1 on any failure.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnChild } from '../lib/children.mjs';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const T = scratchDir('first-run-cleanup');
const LEFT_RE = /^partwise-(?:cli-|overview-test)/i;   // the names the two files give their run folders
const RUN_MS = 3 * 60 * 1000;

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e?.stack || e?.message || e); } }
const inside = (parent, p) => { const rel = path.relative(parent, p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
const leftovers = (dir) => { try { return fs.readdirSync(dir).filter((n) => LEFT_RE.test(n)); } catch { return []; } };

// one test file as a child: its temp folder is tmp (TEMP, TMP and TMPDIR), its HQ_ENV and CLI config folder dropped
// (as tests/lib/run-all.mjs does), the repo as cwd
function runFile(file, args, tmp) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(HQ_ENV|CLAUDE_CONFIG_DIR|TEMP|TMP|TMPDIR)$/i.test(k)) delete env[k];
    Object.assign(env, { TEMP: tmp, TMP: tmp, TMPDIR: tmp });
    const c = spawnChild(process.execPath, [path.join(ROOT, file), ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_MS });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out, timedOut: !!c.timedOut }));
  });
}

// how each file names its run folder in its output, and its forced FAIL line
const FILES = [
  { file: 'tests/server/cli.mjs', folderOf: (out, tmp) => { const m = out.match(/\b(partwise-cli-[A-Za-z0-9]{6})\b/); return m ? path.join(tmp, m[1]) : null; }, failRe: /^FAIL forced early failure\b/m },
  { file: 'tests/server/overview.mjs', folderOf: (out) => { const m = out.match(/^scratch state folder (.+?), server on /m); return m ? path.dirname(m[1]) : null; }, failRe: /^FAIL the run stopped early: --fail-early\b/m },
];

for (const f of FILES) {
  await section(`${f.file} --fail-early: the run folder goes, pass or fail`, async () => {
    const tmp = path.join(T, `${path.basename(f.file, '.mjs')}-temp`);
    fs.mkdirSync(tmp, { recursive: true });
    const r = await runFile(f.file, ['--fail-early'], tmp);
    const folder = f.folderOf(r.out, tmp);
    check('the run failed (exit 1) with the forced FAIL line', r.code === 1 && !r.timedOut && f.failRe.test(r.out), `exit ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${r.out.slice(-600)}`);
    check('its run folder was made in the scratch temp folder (TEMP and TMP were honoured)', !!folder && inside(tmp, folder) && LEFT_RE.test(path.basename(folder)), `${folder}; ${r.out.slice(0, 400)}`);
    check('...and is gone: no partwise-cli-* or partwise-overview-test* left in the temp folder', !!folder && !fs.existsSync(folder) && leftovers(tmp).length === 0, `left: ${leftovers(tmp).join(', ') || 'none'}`);
  });
  await section(`${f.file} --fail-early --keep: the run folder stays, as asked`, async () => {
    const tmp = path.join(T, `${path.basename(f.file, '.mjs')}-keep-temp`);
    fs.mkdirSync(tmp, { recursive: true });
    const r = await runFile(f.file, ['--fail-early', '--keep'], tmp);
    const folder = f.folderOf(r.out, tmp);
    check('with --keep the run folder is still there (and named in the output)', r.code === 1 && !!folder && inside(tmp, folder) && fs.existsSync(folder) && r.out.includes(folder), `exit ${r.code}; ${folder}; ${r.out.slice(-400)}`);
    if (folder && inside(tmp, folder)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
