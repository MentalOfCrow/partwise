#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Limit readings (tools/lib/usage.mjs and tools/statusline.mjs): stream, text and statusline parsing, the one limits
// file per sign-in, history and re-keying, rolled windows, attention thresholds, the statusline's line, its fallback on
// malformed, empty and oversize stdin, its speed, the imports, and a limit seen only on a run's stderr.
// Before any Partwise module loads, the suite drops HQ, HQ_REAL_ENV and the CLI's config folder variable and points
// HQ_ENV at a scratch state folder; every check that needs an empty file gets its own state folder under it (usage.mjs
// resolves the folder per call). No network, no server, no paid run, never a real state folder. Readings run on the
// test's own clock (NOW, passed as `at` and `now`); child processes are awaited on their exit events, and the
// statusline speed check compares it with a bare node start measured in the same rounds. Times are checked in the
// machine's own zone, and once more in two fixed zones in child processes, so the suite passes in any time zone.
//
//   node tests/sched/usage.mjs [--keep]
//
// Exit code = failures.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CFG_VAR = 'CLAUDE_CONFIG_DIR';   // the CLI's config folder variable: dropped here, and set below only to show nothing reads it
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ_TEST_(?!SCRATCH_BASE$).*)$/i.test(k) || k === CFG_VAR) delete process.env[k];   // the scratch base stays
delete process.env.HQ;
delete process.env.HQ_REAL_ENV;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('usage');
process.env.HQ_ENV = path.join(SCRATCH, 'state');
const { spawnChild } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'children.mjs')).href);
const USAGE = path.join(ROOT, 'tools', 'lib', 'usage.mjs');
const STATUSLINE = path.join(ROOT, 'tools', 'statusline.mjs');
const U = await import(pathToFileURL(USAGE).href);
const { fromStream, fromStatusline, fromText, record, readLimits, limitAttention, limitsDir, weeklyKeyOf } = U;

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); }
}
function eq(got, want, what = '') { if (got !== want) throw new Error(`${what}${what ? ': ' : ''}got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
function ok(v, what) { if (!v) throw new Error(what); }
function has(s, sub, what = '') { if (!String(s).includes(sub)) throw new Error(`${what}${what ? ': ' : ''}expected ${JSON.stringify(sub)} in ${JSON.stringify(String(s).slice(0, 400))}`); }
// a fresh, empty state folder for one check (usage.mjs resolves HQ_ENV per call)
let stateN = 0;
function freshState(tag) { const d = path.join(SCRATCH, `state-${++stateN}-${tag}`); fs.mkdirSync(d, { recursive: true }); process.env.HQ_ENV = d; return d; }
const theFile = () => path.join(limitsDir(), 'limits.json');
const raw = () => JSON.parse(fs.readFileSync(theFile(), 'utf8'));
// every file under a folder, as paths relative to it
const walk = (d, base = d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).replace(/\\/g, '/')])) : []);
const pad = (n) => String(n).padStart(2, '0');
// HH:MM and "Ddd HH:MM" of an epoch-seconds time in the machine's own zone
const localHM = (sec) => { const d = new Date(sec * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const localDayHM = (sec) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(sec * 1000).getDay()]} ${localHM(sec)}`;

const nowS = Math.floor(Date.now() / 1000);
const NOW = nowS * 1000;   // the test clock: readings stamped at NOW are read at NOW plus a set age
// (a) an allowed stream event as real runs send it
const EV_A = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: nowS + 3600, rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.07, resetsAt: nowS + 3600 } } }, uuid: 'u1', session_id: 's1' };
// (b) per-model warning
const EV_B = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.81, resetsAt: nowS + 3 * 86400 }, session_id: 's2' };
// (c) statusline stdin
const SL_C = { session_id: 's3', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 23.5, resets_at: nowS + 3600 }, seven_day: { used_percentage: 41.2, resets_at: nowS + 4 * 86400 } } };

// ---------- 1. unit ----------
await t('fromStream: 0.07 becomes 7, overage kept', () => {
  const o = fromStream(EV_A);
  eq(o.windows.five_hour.pct, 7, 'pct');
  eq(o.windows.five_hour.resetsAt, nowS + 3600, 'resetsAt');
  eq(o.windows.five_hour.status, 'allowed', 'status');
  eq(o.overage.status, 'rejected'); eq(o.overage.reason, 'org_level_disabled'); eq(o.overage.inUse, false);
  eq(o.source, 'stream');
});
await t('fromStream: per-model bucket lands in models.seven_day_opus', () => {
  const o = fromStream(EV_B);
  eq(o.models.seven_day_opus.pct, 81); eq(o.models.seven_day_opus.status, 'allowed_warning');
  eq(Object.keys(o.windows).length, 0, 'no session or weekly window');
});
await t('fromStream: values above 100 kept, non-limit events ignored', () => {
  eq(fromStream({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 1.04, resetsAt: nowS } } } }).windows.five_hour.pct, 104);
  eq(fromStream({ type: 'assistant', message: {} }), null);
  eq(fromStream(null), null);
  eq(fromStream({ type: 'rate_limit_event' }), null);
});
await t('fromStatusline: used_percentage and resets_at; null without rate_limits', () => {
  const o = fromStatusline(SL_C);
  eq(o.windows.five_hour.pct, 23.5); eq(o.windows.seven_day.pct, 41.2); eq(o.windows.seven_day.resetsAt, nowS + 4 * 86400);
  eq(o.model, 'claude-opus-5-5'); eq(o.source, 'statusline');
  eq(fromStatusline({ model: { id: 'x' } }), null);
  eq(fromStatusline('nope'), null);
});
await t('record + readLimits: the shape, week null when not reported, one limits.json whatever the label', () => {
  freshState('shape');
  eq(readLimits('worker-1'), null, 'no file yet: null');
  record('worker-1', { ...fromStream(EV_A), at: new Date(NOW).toISOString() });
  eq(JSON.stringify(walk(limitsDir())), JSON.stringify(['limits.json']), 'the one file, named for the sign-in, not the label');
  const r = raw();
  eq(r.v, 1); eq(r.label, 'worker-1', 'the label is kept on the reading'); eq(r.windows.five_hour.source, 'stream'); eq(r.overage.status, 'rejected');
  const L = readLimits('worker-1', NOW + 59000);
  eq(L.session.pct, 7); eq(L.session.rolled, false); eq(L.session.source, 'stream'); eq(L.session.ageMin, 0);
  eq(readLimits('worker-1', NOW + 60000).session.ageMin, 1, 'a minute later');
  eq(L.session.resetLocal, localHM(nowS + 3600), 'resetLocal in the machine\'s zone');
  eq(L.session.resetsAt, new Date((nowS + 3600) * 1000).toISOString());
  eq(L.week, null, 'week');
  ok(Array.isArray(L.models) && L.models.length === 0, 'models empty');
  eq(JSON.stringify(L.overage), JSON.stringify({ status: 'rejected', reason: 'org_level_disabled' }));
  eq(L.freshest, r.windows.five_hour.observedAt);
  eq(readLimits({ seat: 'worker-1' }).session.pct, 7, 'label object form');
  eq(readLimits('worker-2').session.pct, 7, 'another label reads the same sign-in');
  eq(readLimits().session.pct, 7, 'no label reads the same sign-in');
  // the session window holds its own fields only (usage.mjs view and readLimits), so no cut reset field is left in it
  const SESSION_KEYS = ['pct', 'resetsAt', 'resetLocal', 'ageMin', 'source', 'rolled', 'status', 'resetAt', 'windowStart', 'asOf', 'history'];
  ok(!('usageCredits' in L) && !('resets' in L) && Object.keys(L.session).every((k) => SESSION_KEYS.includes(k)), 'the cut fields are gone');
  eq(L.hold.held, false, 'an allowed 7% reading holds nothing');
});
await t('record: model bucket read back with label and weekday reset in local time', () => {
  record('worker-1', fromStream(EV_B));
  const m = readLimits('worker-1').models[0];
  eq(m.key, 'seven_day_opus'); eq(m.label, 'Opus weekly'); eq(m.pct, 81); eq(m.status, 'allowed_warning');
  ok(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) [0-9]{2}:[0-9]{2}$/.test(m.resetLocal), `resetLocal ${m.resetLocal}`);
  eq(m.resetLocal, localDayHM(nowS + 3 * 86400), 'the weekday and time in the machine\'s zone');
});
await t('record: newer reading wins per window, older one ignored, across labels', () => {
  freshState('newer');
  const T0 = Date.now();
  const at = (ms) => new Date(T0 + ms).toISOString();
  record('worker-2', { ...fromStatusline(SL_C), at: at(-60000) });
  record('worker-3', { ...fromStream(EV_A), at: at(0) });            // newer five_hour from the stream, another label
  record('worker-4', { ...fromStatusline({ rate_limits: { five_hour: { used_percentage: 99, resets_at: nowS + 3600 } } }), at: at(-120000) }); // older: ignored
  const L = readLimits('worker-2');
  eq(L.session.pct, 7, 'session from newest'); eq(L.session.source, 'stream');
  eq(L.week.pct, 41.2, 'weekly kept from the statusline'); eq(L.week.source, 'statusline');
  eq(raw().lastModel, 'claude-opus-5-5');
});
await t('readLimits: window past resetsAt rolls to pct 0, rolled true', () => {
  freshState('rolled');
  record('worker-5', { ...fromStatusline({ rate_limits: { five_hour: { used_percentage: 88, resets_at: nowS - 60 }, seven_day: { used_percentage: 50, resets_at: nowS + 86400 } } }), at: new Date(NOW).toISOString() });
  const L = readLimits('worker-5', NOW);
  eq(L.session.pct, 0); eq(L.session.rolled, true); eq(L.session.resetLocal, localHM(nowS - 60));
  eq(L.week.pct, 50); eq(L.week.rolled, false);
});
await t('record: history newest first, at most 12, an identical repeat skipped', () => {
  freshState('history');
  for (let i = 0; i < 15; i++) record('worker-6', { at: new Date(NOW + i * 60000).toISOString(), source: 'statusline', windows: { five_hour: { pct: i, resetsAt: nowS + 3600 } }, models: {} });
  record('worker-6', { at: new Date(NOW + 15 * 60000).toISOString(), source: 'statusline', windows: { five_hour: { pct: 14, resetsAt: nowS + 3600 } }, models: {} });   // a repeat of the last one
  const h = readLimits('worker-6', NOW + 16 * 60000).session.history;
  eq(h.length, 12, 'at most 12');
  eq(h[0].pct, 14, 'newest first'); eq(h[11].pct, 3, 'the oldest kept');
  ok(h.every((x, i) => i === 0 || Date.parse(x.asOf) < Date.parse(h[i - 1].asOf)), 'ordered by time');
  eq(h.filter((x) => x.pct === 14).length, 1, 'the identical repeat skipped');
});
await t('readLimits: a weekly entry keyed the old way (by the run\'s model) is re-keyed by type on read', () => {
  const d = freshState('rekey');
  const opusKey = weeklyKeyOf('seven_day_opus', null), fableKey = weeklyKeyOf('seven_day_overage_included', 'claude-opus-5-5');
  eq(weeklyKeyOf('seven_day', 'claude-opus-5-5'), 'all'); eq(weeklyKeyOf('weekly_text', 'claude-fable-5-2'), fableKey);
  const asOf = new Date(NOW).toISOString(), reset = new Date(NOW + 86400000).toISOString();
  fs.mkdirSync(path.join(d, 'runtime', 'limits'), { recursive: true });
  fs.writeFileSync(theFile(), JSON.stringify({ v: 1, weekly: {
    'claude-opus-5-5': { pct: 60, resetAt: reset, asOf, type: 'seven_day_overage_included', source: 'stream' },
    'all/seven_day_opus': { pct: 30, resetAt: reset, asOf, type: 'seven_day_opus', source: 'stream' },
  } }));
  const W = readLimits('worker-7', NOW).weekly;
  eq(JSON.stringify(Object.keys(W).sort()), JSON.stringify([fableKey, opusKey].sort()), 'keys by type');
  eq(W[fableKey].pct, 60); eq(W[fableKey].model, fableKey); eq(W[opusKey].pct, 30);
  ok(Array.isArray(W[fableKey].history) && W[fableKey].history.length === 1, 'the reading is its history');
});
await t('record: test-forced readings and null write nothing; a bad label is no path and is kept as null', () => {
  const d = freshState('forced');
  const forced = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: nowS + 3600, rateLimitType: 'five_hour' }, session_id: 'test-forced' };
  record('worker-8', fromStream(forced));
  record('worker-8', null);
  eq(walk(d).length, 0, 'nothing written for test-forced or null');
  record('../escape', fromStream(EV_A));
  record({ seat: 'a/b' }, fromStream(EV_A));
  eq(JSON.stringify(walk(d)), JSON.stringify(['runtime/limits/limits.json']), 'only the one file, inside the state folder');
  ok(!fs.existsSync(path.join(SCRATCH, 'escape.json')) && !walk(SCRATCH).some((f) => /escape/.test(f)), 'path escape');
  eq(raw().label, null, 'a bad label is kept as null');
  eq(readLimits('anything').session.pct, 7, 'the reading itself is kept');
});
await t('limitAttention: 90% and up, allowed_warning and rejected; nothing for calm or stale', () => {
  eq(limitAttention('worker-1', { session: { pct: 40, ageMin: 3 }, week: null, models: [] }).length, 0, 'calm');
  const near = limitAttention({ seat: 'worker-3' }, { session: { pct: 92, ageMin: 3, resetLocal: '10:30', source: 'statusline' }, week: null, models: [] });
  eq(near.length, 1); eq(near[0].severity, 'medium'); has(near[0].title, 'sign-in'); has(near[0].title, '92%'); has(near[0].detail, '10:30'); has(near[0].detail, 'local time');
  eq(near[0].seat, 'worker-3', 'the caller\'s label is on the item');
  freshState('attention');
  record('worker-1', fromStream(EV_B));
  const warn = limitAttention('worker-1', readLimits('worker-1'));
  eq(warn.length, 1, 'opus warning'); has(warn[0].title, 'Opus weekly');
  const refused = limitAttention('s', { session: { pct: 100, status: 'rejected', ageMin: 1, resetLocal: '11:00' }, week: null, models: [] });
  eq(refused[0].severity, 'high'); has(refused[0].detail, 'New runs wait until 11:00');
  eq(limitAttention('s', { session: { pct: 99, ageMin: 30 * 60 }, week: null, models: [] }).length, 0, 'stale ignored');
  eq(limitAttention('s', { session: { pct: 0, rolled: true, ageMin: 1 }, week: null, models: [] }).length, 0, 'rolled ignored');
  for (const a of [...near, ...warn, ...refused]) ok(a.severity && a.title && a.detail, 'item shape');
});
await t('record: 50 concurrent writers under 50 labels leave one valid file and no temp files', async () => {
  const d = freshState('race');
  const code = `const u = await import(${JSON.stringify(pathToFileURL(USAGE).href)});
const i = Number(process.argv[1]);
u.record('worker-' + i, { at: new Date(Date.now() + i).toISOString(), source: 'stream', windows: { five_hour: { pct: i, resetsAt: ${nowS + 3600} } }, models: { ['m' + i]: { pct: i, resetsAt: ${nowS + 3600} } } });`;
  const runs = Array.from({ length: 50 }, (_, i) => new Promise((resolve) => {
    const c = spawnChild(process.execPath, ['--input-type=module', '-e', code, String(i)], { env: { ...process.env, HQ_ENV: d }, stdio: 'ignore' });
    c.on('exit', resolve); c.on('error', resolve);
  }));
  await Promise.all(runs);
  const r = raw();
  ok(r.windows.five_hour && typeof r.windows.five_hour.pct === 'number', 'five_hour present');
  eq(JSON.stringify(walk(limitsDir())), JSON.stringify(['limits.json']), 'one file, no temp or lock files left');
  const kept = Object.keys(r.models).length;
  console.log(`     (${kept} of 50 model buckets merged)`);
  ok(kept >= 45, `only ${kept} of 50 merged`);
  ok(readLimits('worker-0').session.pct >= 0, 'readable');
});
await t('readLimits: resetLocal follows the machine\'s zone (two fixed zones, in child processes)', () => {
  const fixed = Date.UTC(2030, 0, 1, 10, 30) / 1000;
  const code = `const u = await import(${JSON.stringify(pathToFileURL(USAGE).href)});
u.record('worker-9', { at: '2029-12-31T23:00:00.000Z', source: 'statusline', windows: { five_hour: { pct: 5, resetsAt: ${fixed} }, seven_day: { pct: 9, resetsAt: ${fixed} } }, models: {} });
const L = u.readLimits('worker-9', Date.parse('2029-12-31T23:30:00.000Z'));
console.log(JSON.stringify([L.session.resetLocal, L.week.resetLocal]));`;
  // Etc/GMT-5 is five hours ahead of UTC, Etc/GMT+3 three hours behind (the sign is POSIX's)
  for (const [zone, want] of [['UTC', ['10:30', 'Tue 10:30']], ['Etc/GMT-5', ['15:30', 'Tue 15:30']], ['Etc/GMT+3', ['07:30', 'Tue 07:30']]]) {
    const d = freshState('zone');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HQ_ENV: d, TZ: zone }, encoding: 'utf8', timeout: 60000 });
    eq(r.stdout.trim(), JSON.stringify(want), `${zone} (${r.stderr.trim()})`);
  }
});

// ---------- 2. statusline script ----------
// Waits for the child's exit (the 120 s bound only stops a hung run; it is not a timing check). cfg: a value for the
// CLI's config folder variable (to show the statusline takes nothing from it), or null to leave it unset.
function runSL(input, cfg, script = STATUSLINE) {
  const env = { ...process.env };
  if (cfg) env[CFG_VAR] = cfg; else delete env[CFG_VAR];
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, script === null ? ['-e', 'process.stdin.resume()'] : [script], { input, env, encoding: 'utf8', timeout: 120000 });
  return { ...r, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
}
await t('statusline: prints "5h 24% | wk 41%" and writes the one limits file, whatever the config folder is called', () => {
  const d = freshState('sl');
  const r = runSL(JSON.stringify(SL_C), path.join(SCRATCH, 'cli-config', 'worker-14'));
  eq(r.status, 0, 'exit'); eq(r.stdout.trim(), '5h 24% | wk 41%');
  eq(JSON.stringify(walk(d)), JSON.stringify(['runtime/limits/limits.json']), 'the one file, named for no folder');
  const L = readLimits();
  eq(L.session.pct, 23.5); eq(L.week.pct, 41.2); eq(L.session.source, 'statusline'); eq(L.label, 'statusline');
  ok(!fs.existsSync(path.join(SCRATCH, 'cli-config')), 'the config folder was never made');
});
await t('statusline: weekly missing prints "wk n/a"', () => {
  freshState('sl-week');
  const r = runSL(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 7.4, resets_at: nowS + 600 } } }), path.join(SCRATCH, 'cli-config', 'worker-10'));
  eq(r.stdout.trim(), '5h 7% | wk n/a');
});
await t('statusline: no rate_limits (an API key) prints the model and context, writes nothing', () => {
  const d = freshState('sl-api');
  const r = runSL(JSON.stringify({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, context_window: { used_percentage: 12 } }), path.join(SCRATCH, 'cli-config', 'project-a'));
  eq(r.status, 0); eq(r.stdout.trim(), 'Opus 5.5 | ctx 12%');
  eq(walk(d).length, 0, 'file written');
});
await t('statusline: malformed, empty and oversize stdin print a fallback and exit 0', () => {
  const d = freshState('sl-bad');
  for (const input of ['{not json', '', 'x'.repeat(70 * 1024)]) {
    const r = runSL(input, path.join(SCRATCH, 'cli-config', 'worker-18'));
    eq(r.status, 0, `exit for ${input.length} bytes`); eq(r.stdout.trim(), '5h n/a | wk n/a'); eq(r.stderr, '', 'stderr');
  }
  eq(walk(d).length, 0, 'file written');
});
await t('statusline: with or without the config folder variable, the reading lands in the same one file', () => {
  const d = freshState('sl-same');
  runSL(JSON.stringify({ ...SL_C, rate_limits: { five_hour: { used_percentage: 10, resets_at: nowS + 3600 } } }), path.join(SCRATCH, 'cli-config', 'worker-11'));
  runSL(JSON.stringify(SL_C), null);
  eq(JSON.stringify(walk(d)), JSON.stringify(['runtime/limits/limits.json']), 'one file');
  eq(readLimits().session.pct, 23.5, 'the later reading, in the same file');
  eq(readLimits().session.history.length, 2, 'both readings in one history');
});
// The statusline's own cost: its whole process minus a bare node process fed the same stdin, each the best of
// 7 runs taken in alternating order, so machine load slows both alike instead of failing a fixed budget.
await t('statusline: adds under 100 ms to a bare node start (best of 7 runs each, interleaved)', () => {
  freshState('sl-speed');
  const sl = [], bare = [];
  for (let i = 0; i < 7; i++) {
    bare.push(runSL(JSON.stringify(SL_C), null, null).ms);
    sl.push(runSL(JSON.stringify(SL_C), null).ms);
  }
  const own = Math.min(...sl) - Math.min(...bare);
  console.log(`     (statusline ms: ${sl.map((x) => x.toFixed(0)).join(', ')}; bare node ms: ${bare.map((x) => x.toFixed(0)).join(', ')}; own ${own.toFixed(0)} ms)`);
  ok(own < 100, `own ${own.toFixed(0)} ms`);
});
await t('statusline: imports only usage.mjs and node builtins (usage.mjs: builtins plus fable-family.mjs, which imports nothing)', () => {
  const importsOf = (src) => [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] || m[2]);
  const specs = importsOf(fs.readFileSync(STATUSLINE, 'utf8'));
  ok(specs.length > 0, 'no imports found');
  for (const s of specs) ok(s.startsWith('node:') || s === './lib/usage.mjs', `import ${s}`);
  const lib = importsOf(fs.readFileSync(USAGE, 'utf8'));
  for (const s of lib) ok(s.startsWith('node:') || s === './fable-family.mjs', `usage.mjs import ${s}`);
  const leaf = fs.readFileSync(path.join(path.dirname(USAGE), 'fable-family.mjs'), 'utf8');
  ok(!/^\s*import\s/m.test(leaf), 'fable-family.mjs imports nothing');
  ok(!/process\.env/.test(fs.readFileSync(STATUSLINE, 'utf8')), 'the statusline reads no environment variable');
});

// ---------- 3. limit text, and a run that shows it only on stderr ----------
const LIMIT_TEXT = "You've hit your session limit · resets 12:40am (UTC)";
await t('fromText: source stderr and result are kept, anything else is message', () => {
  eq(fromText(LIMIT_TEXT, { source: 'stderr' })?.source, 'stderr');
  eq(fromText(LIMIT_TEXT, { source: 'result' })?.source, 'result');
  eq(fromText(LIMIT_TEXT, { source: 'other' })?.source, 'message');
  eq(fromText(LIMIT_TEXT)?.source, 'message');
  eq(fromText(LIMIT_TEXT).type, 'five_hour');
  const at12 = Date.UTC(2030, 0, 1, 23, 0);
  eq(fromText(LIMIT_TEXT, { now: at12 }).resetAt, Date.UTC(2030, 0, 2, 0, 40), 'the next 00:40 in UTC');
  eq(fromText('You have hit your context limit'), null, 'a context text is no limit');
});
await t('runner: a limit only on a run\'s stderr is recorded with source stderr in the one limits file, and holds the next start', async () => {
  // the real runner.mjs in a child on a scratch state folder, under a made-up label; the CLI stand-in (a scratch file)
  // streams nothing and prints the limit message on stderr, as the CLI does when it stops before any stream-json line
  const d = freshState('runner');
  const label = 'worker-8';
  const exe = path.join(SCRATCH, 'cli-stderr-limit.mjs');
  fs.writeFileSync(exe, `process.stdin.resume();\nprocess.stderr.write(${JSON.stringify(LIMIT_TEXT + '\n')});\nsetTimeout(() => process.exit(1), 100);\n`);
  // the text's reset is the next 00:40 UTC after the run read it
  const next0040 = (ms) => { const x = new Date(ms); let r = Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate(), 0, 40); if (r <= ms) r += 86400000; return r; };
  const before = Date.now();
  const driver = path.join(SCRATCH, 'stderr-driver.mjs');
  fs.writeFileSync(driver, `const R = await import(process.argv[2]);\nconst r = await R.runWorker({ seat: process.argv[3], prompt: 'Say done.', cwd: process.argv[4], outFile: process.argv[5], role: 'work', task: '20260101-0900-a1b2', part: 1 }).done;\nconsole.log(JSON.stringify({ code: r.code, limit: r.limit }));\n`);
  const env = { ...process.env, HQ_ENV: d, HQ_CLAUDE_EXE: exe };
  for (const k of Object.keys(env)) if (/^HQ_/i.test(k) && !['HQ_ENV', 'HQ_CLAUDE_EXE'].includes(k)) delete env[k];   // no outer run context
  const c = spawnChild(process.execPath, [driver, pathToFileURL(path.join(ROOT, 'tools', 'lib', 'runner.mjs')).href, label, d, path.join(SCRATCH, 'runs', 'stderr.jsonl')], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, windowsHide: true });
  let stdout = '', stderr = '';
  c.stdout.on('data', (b) => { stdout += b; }); c.stderr.on('data', (b) => { stderr += b; });
  await new Promise((resolve) => { c.on('exit', resolve); c.on('error', resolve); });
  let out = null; try { out = JSON.parse(stdout.trim().split(/\r?\n/).pop()); } catch {}
  ok(out, `driver output: ${stdout}${stderr}`);
  ok(out.limit, `the run reports a limit: ${JSON.stringify(out)}`);
  const resets = [next0040(before), next0040(Date.now())];
  ok(resets.includes(out.limit.resetAt), `the run's limit carries the text's reset: ${out.limit.resetAt} not in ${resets}`);
  eq(JSON.stringify(walk(path.join(d, 'runtime', 'limits'))), JSON.stringify(['limits.json']), 'the one limits file, not one named for the label');
  const L = readLimits();
  eq(L?.session?.source, 'stderr', 'limits file: the session reading source');
  eq(L.limit?.source, 'stderr', 'the limit message reading: source stderr');
  eq(L.limit.label, label, 'the label is kept on it');
  eq(L.hold.held, true, 'the next start is held'); eq(L.hold.untilMs, out.limit.resetAt, 'until the reported reset'); eq(L.hold.source, 'stderr');
});

// ---------- 4. credential guard ----------
await t('credential grep: no credential file, auth field or config folder variable named in the two modules', () => {
  const files = ['tools/statusline.mjs', 'tools/lib/usage.mjs'];
  // built from pieces so this suite does not itself name what it looks for
  const re = new RegExp([['creden', 'tials'], ['oa', 'uth'], ['author', 'ization'], ['access', 'Token'], ['CLAUDE', '_CONFIG'], ['.claude', '.json']].map((p) => p.join('').replace(/\./g, '\\.')).join('|'), 'i');
  for (const f of files) {
    fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').forEach((line, i) => { if (re.test(line)) throw new Error(`${f}:${i + 1}: ${line.trim()}`); });
  }
});

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail);
