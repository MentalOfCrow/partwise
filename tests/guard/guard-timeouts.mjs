#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Health screen's Guard timeouts line. tools/lib/guard-timeouts.mjs
// guardTimeoutsOf counts the guard hook's runtime/guard-timeouts.jsonl rows per hour (the last hour, the calls denied in
// it, 24 hourly counts, the peak), and dashboard/lib/vm/health.js turns checks.guardTimeouts into the Checks card row
// "Guard timeouts" and, from GUARD_TIMEOUTS_BAD an hour, a problem with its plain Health line. The hook's own rows are
// checked in tests/guard/guard-hook.mjs.
// Node 24, no packages, no server, no port, no paid runs. Scratch under %TEMP%\hq-guard-timeouts\<run>, removed at the
// end (--keep keeps it). Never touches the live HQ folder.
//
//   node tests/guard/guard-timeouts.mjs [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const TMP = path.join(os.tmpdir(), 'hq-guard-timeouts', `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });

const G = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'guard-timeouts.mjs')).href);
const vm = await import(pathToFileURL(path.join(ROOT, 'dashboard', 'lib', 'vm', 'health.js')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); return ok; }
const j = (v) => JSON.stringify(v);
const NOW = Date.parse('2026-01-15T10:10:00.000Z');   // a made-up fixed instant, 10:10 at offset zero
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const row = (min, outcome = 'retried', more = {}) => ({ time: ago(min), seat: 'worker-10', task: '20260115-0900-abcd', part: 1, role: 'work', tool: 'Write', attempt: outcome === 'denied' ? 2 : 1, outcome, ms: 10012, ...more });
const write = (file, rows) => fs.writeFileSync(file, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');

// ---------- the reader ----------
{
  const file = path.join(TMP, 'none.jsonl');
  const g = G.guardTimeoutsOf({ file, now: NOW });
  check('no file: no timeouts, 24 zero hours, since 24 h before now', j(g) === j({ lastHour: 0, deniedLastHour: 0, perHour: Array(24).fill(0), peak: 0, since: new Date(NOW - 24 * 3600000).toISOString() }), j(g));
  check('env finds runtime/guard-timeouts.jsonl (FILE_NAME)', G.FILE_NAME === 'guard-timeouts.jsonl' && j(G.guardTimeoutsOf({ env: TMP, now: NOW })) === j(g));
}
{
  const file = path.join(TMP, 'rows.jsonl');
  // made-up rows: a busy hour, an hour before it, one row a day old and noise
  write(file, [
    row(1), row(2), row(2, 'denied'), row(30), row(59.9),   // the last hour: 5 timed-out checks, 1 call denied
    row(61), row(70), row(80, 'denied'), row(90), row(100), row(110), row(119),   // the hour before: 7
    row(23 * 60 + 30),   // the first hour of the 24
    row(24 * 60 + 1), row(-1),   // older than 24 h, in the future: not counted
    'not json', '[1,2]', j({ time: 'yesterday', outcome: 'denied' }), '',
  ]);
  const g = G.guardTimeoutsOf({ file, now: NOW });
  check('the last hour: 5 timed-out checks, 1 call denied', g.lastHour === 5 && g.deniedLastHour === 1, j(g));
  check('per hour, oldest first: the hour before 7, the first hour 1, the rest 0; peak 7', g.perHour.length === 24 && g.perHour[23] === 5 && g.perHour[22] === 7 && g.perHour[0] === 1 && g.perHour.reduce((a, b) => a + b, 0) === 13 && g.peak === 7, j(g.perHour));
  check('denied rows of an older hour are not in deniedLastHour', g.deniedLastHour === 1);
  check('a Date as now works too', j(G.guardTimeoutsOf({ file, now: new Date(NOW) })) === j(g));
}
{
  const file = path.join(TMP, 'big.jsonl');
  // over the 1 MB read window: old rows first, the newest at the end; the cut first line is no row
  const old = Array.from({ length: 6000 }, () => j(row(24 * 60 + 30, 'retried', { pad: 'x'.repeat(100) })));
  write(file, [...old, row(3), row(4, 'denied')]);
  const g = G.guardTimeoutsOf({ file, now: NOW });
  check(`a file over 1 MB (${(fs.statSync(file).size / 1048576).toFixed(1)} MB): its newest rows are counted`, g.lastHour === 2 && g.deniedLastHour === 1, j(g));
}
{
  const dir = path.join(TMP, 'folder.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  check('a folder where the file should be: null (could not check)', G.guardTimeoutsOf({ file: dir, now: NOW }) === null);
}
check('the problem threshold is the same number in the reader and the view model (3 an hour)', G.BAD_PER_HOUR === 3 && vm.GUARD_TIMEOUTS_BAD === G.BAD_PER_HOUR);

// ---------- the view model: the Checks card row, the problem and its plain line ----------
const health = (guardTimeouts) => ({ ok: true, time: new Date(NOW).toISOString(), heartbeatAgeSec: 5, commit: 'a'.repeat(40), diskCommit: 'a'.repeat(40), staleCode: false, checks: guardTimeouts === undefined ? {} : { guardTimeouts } });
const rowOf = (gt) => vm.build({ health: health(gt) }, NOW).checks.find((c) => c.key === 'guard');
const gt = (lastHour, deniedLastHour = 0, peak = lastHour) => ({ lastHour, deniedLastHour, perHour: [...Array(23).fill(0), lastHour], peak, since: ago(24 * 60) });
{
  const r = rowOf(gt(0));
  check('the Checks card has a Guard timeouts row: "None in the last hour", ok', r && r.label === 'Guard timeouts' && r.value === 'None in the last hour' && r.ok === true, j(r));
  const two = rowOf(gt(2));
  check('2 in the last hour: information, not a problem', two.value === '2 in the last hour' && two.ok === true, j(two));
  const busy = rowOf(gt(4, 1, 13));
  check('4 in the last hour, 1 call denied, a busier hour in the last 24 h: the value says all three, a problem', busy.value === '4 in the last hour, 1 call denied (peak 13 an hour in the last 24 h)' && busy.ok === false && busy.timeouts === 4 && busy.denied === 1, j(busy));
  check('2 calls denied reads "calls"', rowOf(gt(5, 2)).value === '5 in the last hour, 2 calls denied');
  const old = rowOf(undefined);
  check('a server without checks.guardTimeouts: "Not checked", no verdict either way', old.value === 'Not checked' && old.ok === null, j(old));
  for (const bad of [null, { lastHour: -1 }, { lastHour: '4' }, { lastHour: 1.5 }]) {
    const b = rowOf(bad);
    check(`a malformed guardTimeouts (${j(bad)}) is Not checked`, b.value === 'Not checked' && b.ok === null, j(b));
  }
  const card = vm.build({ health: health(gt(0)) }, NOW).checks;
  check('the row comes after the rows that were there (Task queue, Disk), and Leftover processes after it', j(card.map((c) => c.key)) === j(['queue', 'disk', 'guard', 'leftovers']), j(card.map((c) => c.key)));
}
{
  const v = vm.build({ health: health(gt(4, 1)) }, NOW);
  check('3 or more an hour: one problem in the header line', v.problems.includes('guard hook timed out 4 times in the last hour'), j(v.problems));
  const verdict = vm.verdictOf(v, null, NOW);
  check('... in the verdict too', verdict.problems.includes('Guard hook timed out 4 times in the last hour'), j(verdict));
  const lines = vm.verdictLines(v, null, NOW);
  const l = lines.find((x) => x.key === 'check:guard');
  check('... and its plain Health line, for This PC, with what happens if it is left, and no fix or ask field', l && l.kind === 'problem' && l.text === 'The safety guard timed out 4 times in the last hour.' && l.project === 'This PC' && /too busy for the guard/.test(l.ifLeft) && !('fix' in l) && !('ask' in l), j(l));
  const calm = vm.build({ health: health(gt(2)) }, NOW);
  check('under 3 an hour: no problem, no Health line', !calm.problems.some((p) => /guard hook/.test(p)) && !vm.verdictLines(calm, null, NOW).some((x) => x.key === 'check:guard'), j(calm.problems));
}

// ---------- the hook at its deadline: exit 2, one Partwise guard line on stderr, one row the reader counts
// Claude Code lets a call through on any exit code but 2 and when the hook outlives its timeout, so the hook denies on
// its own timer, well inside the template's timeout. A temp tree holds the hook, its worker and the modules they load,
// with a guard.mjs whose decide() spins; HQ_GUARD_DEADLINE_MS lowers the deadline for the test.
{
  const H = await import(pathToFileURL(path.join(ROOT, 'tools', 'hooks', 'pretooluse-guard.mjs')).href);
  const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'settings.template.json'), 'utf8'));
  const tplTimeoutS = tpl.hooks?.PreToolUse?.[0]?.hooks?.[0]?.timeout;
  check('the hook\'s own deadline is 20 s and the template gives it 30 s, so the deadline comes first by at least 5 s', H.DEADLINE_MS === 20000 && tplTimeoutS === 30 && H.DEADLINE_MS / 1000 + 5 <= tplTimeoutS, j({ deadline: H.DEADLINE_MS, timeout: tplTimeoutS }));
  check('HQ_GUARD_DEADLINE_MS only lowers the deadline (999999, 0, -5 and garbage keep 20 s; 1500 lowers it)', H.deadlineFrom({ HQ_GUARD_DEADLINE_MS: '1500' }) === 1500 && ['999999', '0', '-5', 'zq', undefined].every((v) => H.deadlineFrom({ HQ_GUARD_DEADLINE_MS: v }) === 20000));
  const tree = path.join(TMP, 'tree');
  const rels = ['tools/hooks/pretooluse-guard.mjs', 'tools/hooks/guard-worker.mjs', ...['guard-paths.mjs', 'guard-lists.mjs', 'guard-secrets.mjs', 'redact.mjs', 'inbox.mjs', 'runtime-bounds.mjs'].map((f) => `tools/lib/${f}`), 'config/guard-lists.json'];
  for (const rel of rels) { const to = path.join(tree, ...rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); try { fs.copyFileSync(path.join(ROOT, ...rel.split('/')), to); } catch {} }
  fs.writeFileSync(path.join(tree, 'tools', 'lib', 'guard.mjs'), 'export function decide() { for (;;) {} }\n');
  const state = path.join(TMP, 'state-hook');
  fs.mkdirSync(state, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i.test(k)));
  Object.assign(env, { HQ_ENV: state, HQ_SEAT: 'zq-run', HQ_TASK: 't1', HQ_PART: '1', HQ_ROLE: 'work', HQ_WORKTREE: tree, HQ_OUTPUTS: path.join(state, 'out'), HQ_GUARD_DEADLINE_MS: '1500' });
  const input = j({ session_id: 'zq', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(tree, 'tools', 'lib', 'guard.mjs') }, cwd: tree });
  const { spawnSync } = await import('node:child_process');
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [path.join(tree, 'tools', 'hooks', 'pretooluse-guard.mjs')], { input, env, cwd: tree, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const ms = Math.round(performance.now() - t0);
  const err = String(r.stderr || '').trim();
  check('a guard that spins: the hook ends at its deadline with exit code 2 and one "Partwise guard: guard-timeout:" line on stderr, nothing on stdout', r.status === 2 && /^Partwise guard: guard-timeout: /.test(err) && err.split(/\r?\n/).length === 1 && String(r.stdout || '') === '', j({ code: r.status, stdout: String(r.stdout).slice(0, 160), stderr: err.slice(0, 200) }));
  check('... within the lowered deadline plus start-up room (under 10 s), far inside the template\'s timeout', ms < 10000 && ms < tplTimeoutS * 1000, `took ${ms} ms`);
  const rows = (() => { try { return fs.readFileSync(path.join(state, 'runtime', G.FILE_NAME), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
  check('... one guard-timeouts.jsonl row, outcome denied, under the run\'s label', rows.length === 1 && rows[0].outcome === 'denied' && rows[0].seat === 'zq-run' && rows[0].tool === 'Read', j(rows));
  const g = G.guardTimeoutsOf({ env: state, now: Date.now() + 1000 });
  check('... which the reader counts as a denied call in the last hour', g && g.lastHour === 1 && g.deniedLastHour === 1, j(g));
}

if (!KEEP) try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
else console.log(`kept ${TMP}`);
console.log(`\nguard-timeouts: ${pass} pass, ${fail} fail`);
process.exit(fail);
