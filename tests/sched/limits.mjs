#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The start hold (tools/lib/usage.mjs startHold, parseLimit, LIMIT_FALLBACK_MS): a new run waits while the user's own
// sign-in is at a limit, until the reset the CLI reported, from the CLI's own three signals only (rate_limit_event
// lines, the run's limit message, the statusline's rate_limits). Never longer, never open-ended.
//  1. A refused stream reading holds until its reset, and not one second after.
//  2. Allowed and warning readings below 100% never hold; one at 100% does.
//  3. The run's limit message, in every form fromText reads, holds until its reset; parseLimit answers as the
//     runner's local stand-in does on a table of texts (the stand-in's body is copied below as the oracle).
//  4. Statusline rate_limits at 100% with a reset hold (the script itself too); below 100% they do not.
//  5. A limit with no reset holds LIMIT_FALLBACK_MS from its reading, then clears; one whose window reported a reset
//     ahead of it takes that reset; a later window never stretches an older limit.
//  6. Readings under two labels make one hold; the later of two resets wins; every reset passed, not held.
//  7. A missing, empty or corrupt limits file: not held, no throw.
//  8. End to end: runWorker on the mock CLI (MOCK_RATE_LIMIT, then MOCK_LIMIT_TEXT) leaves startHold held until
//     the reset the mock reported.
//  9. No usage page: the two modules import only Node built-ins, fable-family.mjs and usage.mjs, and hold no
//     address, fetch, network module or child process; an fs wrap installed before the import shows every read and
//     write inside the scratch state folder (the statusline's too, with the CLI's config folder variable pointing at
//     a planted folder it never touches), besides the module loader reading the module files themselves, which are
//     listed and checked apart (exactly those files, never written).
// 10. limitsDir is config.mjs's PATHS.runtime plus limits under a scratch HQ_ENV, and follows config.mjs's stateDir
//     rule without HQ_ENV (on a scratch copy of the two modules, so no real state folder is ever read).
// Before any Partwise module loads, the suite drops HQ, HQ_REAL_ENV and the CLI's config folder variable and points
// HQ_ENV at a scratch state folder (tests/lib/scratch.mjs, removed at exit unless --keep). The only processes it
// starts are node children (the runner driver, which starts the mock CLI, the statusline and probe scripts), each
// through tests/lib/children.mjs or spawnSync, awaited on its exit. No network, no server, nothing paid.
//
//   node tests/sched/limits.mjs [--keep]
//
// Prints PASS or FAIL per check and '<n> passed, <m> failed'; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CFG_VAR = 'CLAUDE_CONFIG_DIR';   // the CLI's config folder variable: dropped here; section 9 sets it only to show nothing reads it
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ_TEST_(?!SCRATCH_BASE$).*)$/i.test(k) || k === CFG_VAR) delete process.env[k];   // the scratch base stays
delete process.env.HQ;
delete process.env.HQ_REAL_ENV;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('limits');
const BASE_STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(BASE_STATE, { recursive: true });
process.env.HQ_ENV = BASE_STATE;
const { spawnChild } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'children.mjs')).href);
const LIB = path.join(ROOT, 'tools', 'lib');
const USAGE = path.join(LIB, 'usage.mjs');
const STATUSLINE = path.join(ROOT, 'tools', 'statusline.mjs');
const MOCK = path.join(LIB, 'mock-claude.mjs');
const RUNNER = path.join(LIB, 'runner.mjs');
const U = await import(pathToFileURL(USAGE).href);
const { fromStream, fromStatusline, fromText, record, readLimits, startHold, parseLimit, LIMIT_FALLBACK_MS, limitsDir } = U;

let pass = 0, fail = 0;
function check(name, cond, detail = '') { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && detail ? `  (${detail})` : ''}`); }
async function section(name, fn) { try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }
const show = (o) => JSON.stringify(o);
let stateN = 0;
function freshState(tag) { const d = path.join(SCRATCH, `state-${++stateN}-${tag}`); fs.mkdirSync(d, { recursive: true }); process.env.HQ_ENV = d; return d; }
const walk = (d, base = d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).replace(/\\/g, '/')])) : []);
const inside = (dir, p) => { const r = path.relative(path.resolve(dir).toLowerCase(), path.resolve(p).toLowerCase()); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const HOLD_KEYS = ['held', 'untilMs', 'until', 'type', 'source', 'reason'];
const shapeOk = (h) => !!h && show(Object.keys(h)) === show(HOLD_KEYS) && typeof h.held === 'boolean' && typeof h.untilMs === 'number' && typeof h.reason === 'string' && h.reason.length > 0
  && (h.held ? h.until === new Date(h.untilMs).toISOString() : h.until === null && h.untilMs === 0);
// held exactly until untilMs: held a second before, not held at it or a second after
const holdsUntil = (until) => startHold(until - 1000).held === true && startHold(until - 1000).untilMs === until && startHold(until).held === false && startHold(until + 1000).held === false;

const nowS = Math.floor(Date.now() / 1000);
const NOW = nowS * 1000;   // the test clock
const atNow = (o, ms = NOW) => ({ ...o, at: new Date(ms).toISOString() });
const ev = (info) => ({ type: 'rate_limit_event', rate_limit_info: info, session_id: 's1' });
// the next hh:mm UTC after a moment (epoch ms)
const nextUTC = (h, m, after = NOW) => { const d = new Date(after); let r = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m); if (r <= after) r += 86400000; return r; };

// ---------- 1. a refused stream reading ----------
await section('a refused stream reading', () => {
  freshState('refused');
  const reset = (nowS + 3600) * 1000;
  record('worker-1', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: nowS + 3600 }))));
  const h = startHold(NOW);
  check('a rejected rate_limit_event with a reset an hour ahead holds new starts', h.held === true && h.type === 'five_hour' && h.source === 'stream', show(h));
  check('the hold has the documented shape: held, untilMs, until (ISO), type, source, reason', shapeOk(h), show(h));
  check('it holds until that reset, and not one second after', h.untilMs === reset && holdsUntil(reset), show({ h, at: startHold(reset) }));
  check('startHold() with no argument reads the clock (held now)', startHold().held === true);
  check('readLimits(...).hold is the same object startHold(now) gives', show(readLimits('worker-1', NOW).hold) === show(h) && show(readLimits('any', reset).hold) === show(startHold(reset)));
  check('the reason names the reported reset and no account or plan', /reset it reported/.test(h.reason) && !/plan|account|seat|rotat|switch/i.test(h.reason), h.reason);
  freshState('refused-model');
  const r2 = (nowS + 2 * 86400) * 1000;
  record('worker-1', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'seven_day_opus', utilization: 1.02, resetsAt: nowS + 2 * 86400 }))));
  check('a refused per-model week holds until its own reset', startHold(NOW).held && startHold(NOW).untilMs === r2 && holdsUntil(r2), show(startHold(NOW)));
});

// ---------- 2. readings below 100% ----------
await section('readings below 100%', () => {
  freshState('below');
  record('worker-1', atNow(fromStream(ev({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.07, resetsAt: nowS + 3600 } } }))));
  record('worker-2', atNow(fromStream(ev({ status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 0.81, resetsAt: nowS + 3 * 86400 })), NOW + 1000));
  record('worker-3', atNow(fromStream(ev({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.95, resetsAt: nowS + 3600 })), NOW + 2000));
  record('statusline', atNow(fromStatusline({ rate_limits: { five_hour: { used_percentage: 99.9, resets_at: nowS + 3600 }, seven_day: { used_percentage: 98, resets_at: nowS + 86400 } } }), NOW + 3000));
  const times = [NOW, NOW + 3000, NOW + 600000, NOW + 2 * 3600000];
  check('allowed and warning readings below 100% never hold (stream, per-model, statusline)', times.every((t) => startHold(t).held === false), show(times.map((t) => startHold(t))));
  check('a reading that holds nothing still answers in the documented shape', shapeOk(startHold(NOW)), show(startHold(NOW)));
  freshState('at-100');
  record('worker-1', atNow(fromStream(ev({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 1.0, resetsAt: nowS + 1200 } } }))));
  check('an allowed reading at 100% holds until its reset', startHold(NOW).held && holdsUntil((nowS + 1200) * 1000), show(startHold(NOW)));
});

// ---------- 3. the run's limit message ----------
// the runner's local stand-in (tools/lib/runner.mjs parseLimit), its body copied verbatim: the oracle
function standIn(text) {
  const t = String(text ?? '').slice(0, 2000);
  if (!/usage limit|(?:hit|reached) your (?:[\w.-]+ )?limit/i.test(t) || /context (?:window|limit|length)/i.test(t)) return null;
  const m = t.match(/\|(\d{10})\b/);
  return { resetAt: m ? Number(m[1]) * 1000 : 0 };
}
await section('the run\'s limit message', () => {
  const E = nowS + 5400;
  // [text, the reset it reports (epoch ms), type]
  const FORMS = [
    [`Claude AI usage limit reached|${E}`, E * 1000, null],
    [`You've hit your session limit|${E}`, E * 1000, 'five_hour'],
    ["You've hit your session limit · resets 3pm (UTC)", nextUTC(15, 0), 'five_hour'],
    ["You've hit your session limit · resets 12:40am (Etc/GMT-5)", nextUTC(19, 40), 'five_hour'],
    ["You've reached your weekly limit · resets Jan 5, 2031, 5:30am (UTC)", Date.UTC(2031, 0, 5, 5, 30), 'weekly_text'],
    ["You've reached your Fable limit · resets 9:30pm (Etc/GMT+3)", nextUTC(0, 30), 'weekly_text'],
    ["You've hit your Opus limit · resets 2am (UTC)", nextUTC(2, 0), 'weekly_text'],
    ['Usage limit reached. Your limit will reset at 5pm (UTC).', nextUTC(17, 0), null],
    ["You're out of extra usage · resets 4am (UTC)", nextUTC(4, 0), null],
    ['API Error: Rate limited, try again after the reset at 6:15pm (UTC)', nextUTC(18, 15), null],
    ['Limit reached · resets 11pm (UTC)', nextUTC(23, 0), null],
  ];
  for (const [text, reset, type] of FORMS) {
    for (const source of ['message', 'result', 'stderr']) {
      freshState('text');
      const o = fromText(text, { now: NOW, source, model: 'claude-opus-5-5' });
      record('worker-2', o);
      const h = startHold(NOW);
      const good = !!o && o.type === type && o.resetAt === reset && h.held && h.untilMs === reset && h.source === source && holdsUntil(reset);
      if (!good || source === 'message') check(`"${text.slice(0, 60)}" (${source}) holds until its reset${source === 'message' ? ' (and as result and stderr)' : ''}`, good, show({ type: o?.type, resetAt: o?.resetAt, want: reset, h }));
    }
  }
  check('readLimits(...).limit keeps the last limit message for the overview', (() => { const l = readLimits('x', NOW).limit; return l && l.source === 'stderr' && l.label === 'worker-2' && l.resetAt === new Date(nextUTC(23, 0)).toISOString(); })(), show(readLimits('x', NOW).limit));

  const long = 'x'.repeat(1990) + ` usage limit reached|${E}`;
  const TABLE = [
    ...FORMS.map((f) => f[0]),
    'Claude AI usage limit reached', `usage limit|${E}`, `USAGE LIMIT reached |${E}9`, `You've hit your limit|${E}`, `reached your 5-hour limit|${E}`,
    "You've hit your context limit", 'Context window limit reached', 'context length exceeded: usage limit', "You've reached your context-window limit",
    'Prompt is too long', 'Done.', '', '   ', long, 'y'.repeat(2100) + 'usage limit', `usage limit|${String(E).slice(0, 9)}`,
    null, undefined, 42, { text: 'usage limit' },
  ];
  const differ = TABLE.filter((x) => show(parseLimit(x)) !== show(standIn(x)));
  check(`parseLimit answers as the runner's stand-in on all ${TABLE.length} texts of the table`, differ.length === 0, show(differ.map((x) => [String(x).slice(0, 50), parseLimit(x), standIn(x)])));
  check('parseLimit: an epoch reset, 0 without one, null for a context text and for any other text',
    parseLimit(FORMS[0][0]).resetAt === E * 1000 && parseLimit('Claude AI usage limit reached').resetAt === 0 && parseLimit("You've hit your context limit") === null && parseLimit('Done.') === null);
  // fromText reads every limit text parseLimit reads; the one exception is a text about the context window, which
  // parseLimit's (the stand-in's) context rule misses when it is spelled with a hyphen
  const missed = TABLE.filter((x) => parseLimit(x) !== null && fromText(x) === null && !/context/i.test(String(x)));
  check('fromText reads every limit text parseLimit reads', missed.length === 0, show(missed));
  check('no context-window text is a limit reading in fromText, in any spelling', TABLE.filter((x) => /context/i.test(String(x))).every((x) => fromText(x) === null));
  const src = fs.readFileSync(RUNNER, 'utf8');
  const body = src.match(/\r?\nfunction parseLimit\(text\) \{\r?\n([\s\S]*?)\r?\n\}\r?\n/);
  const oracle = standIn.toString().match(/\{\r?\n([\s\S]*)\r?\n\}$/)[1];
  const norm = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  check('the oracle is still the runner\'s stand-in (or the runner imports parseLimit from usage.mjs)', body ? norm(body[1]) === norm(oracle) : /import\s*\{[^}]*\bparseLimit\b[^}]*\}\s*from\s*'\.\/usage\.mjs'/.test(src), body ? 'the stand-in changed' : 'no stand-in and no import');
});

// ---------- 4. the statusline ----------
await section('statusline readings', () => {
  freshState('sl-100');
  const reset = (nowS + 1800) * 1000;
  record('statusline', atNow(fromStatusline({ rate_limits: { five_hour: { used_percentage: 100, resets_at: nowS + 1800 }, seven_day: { used_percentage: 40, resets_at: nowS + 86400 } } })));
  check('statusline rate_limits at 100% with a reset hold until that reset', startHold(NOW).held && startHold(NOW).source === 'statusline' && holdsUntil(reset), show(startHold(NOW)));
  freshState('sl-week-100');
  record('statusline', atNow(fromStatusline({ rate_limits: { five_hour: { used_percentage: 30, resets_at: nowS + 1800 }, seven_day: { used_percentage: 100, resets_at: nowS + 3 * 86400 } } })));
  check('a statusline week at 100% holds until the week\'s reset', startHold(NOW).held && holdsUntil((nowS + 3 * 86400) * 1000), show(startHold(NOW)));
  freshState('sl-below');
  record('statusline', atNow(fromStatusline({ rate_limits: { five_hour: { used_percentage: 99, resets_at: nowS + 1800 }, seven_day: { used_percentage: 99.9, resets_at: nowS + 86400 } } })));
  check('statusline rate_limits below 100% do not hold', startHold(NOW).held === false && startHold(NOW + 60000).held === false, show(startHold(NOW)));
  freshState('sl-script');
  const r = spawnSync(process.execPath, [STATUSLINE], { input: show({ rate_limits: { five_hour: { used_percentage: 100, resets_at: nowS + 2400 } } }), env: { ...process.env }, encoding: 'utf8', timeout: 60000 });
  const h = startHold();
  check('the statusline script itself: "5h 100% | wk n/a", exit 0, and the next start is held until the reset', r.status === 0 && r.stdout.trim() === '5h 100% | wk n/a' && h.held && h.untilMs === (nowS + 2400) * 1000, show({ status: r.status, out: r.stdout, err: r.stderr, h }));
});

// ---------- 5. no reset reported ----------
await section('a limit with no reset', () => {
  check('LIMIT_FALLBACK_MS is 15 minutes', LIMIT_FALLBACK_MS === 15 * 60 * 1000, String(LIMIT_FALLBACK_MS));
  freshState('fallback-text');
  record('worker-3', fromText('Claude AI usage limit reached', { now: NOW, source: 'result' }));
  const h = startHold(NOW);
  check('a limit message with no reset holds LIMIT_FALLBACK_MS from its reading', h.held && h.untilMs === NOW + LIMIT_FALLBACK_MS && /no reset reported/.test(h.reason), show(h));
  check('then it clears: held a second before, not held at the end or after', holdsUntil(NOW + LIMIT_FALLBACK_MS) && startHold(NOW + 2 * LIMIT_FALLBACK_MS).held === false);
  freshState('fallback-stream');
  record('worker-3', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'five_hour' }))));
  check('a refused stream reading with no reset and none known holds LIMIT_FALLBACK_MS too', startHold(NOW).held && holdsUntil(NOW + LIMIT_FALLBACK_MS), show(startHold(NOW)));
  freshState('fallback-week');
  record('worker-3', fromText("You've reached your Fable limit.", { now: NOW, source: 'message' }));
  check('a weekly limit message with no reset and no week reading: LIMIT_FALLBACK_MS, never open-ended', startHold(NOW).held && holdsUntil(NOW + LIMIT_FALLBACK_MS), show(startHold(NOW)));
  freshState('window-reset');
  const wr = (nowS + 7200) * 1000;
  record('worker-3', atNow(fromStream(ev({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: nowS + 7200 } } }))));
  record('worker-4', fromText("You've hit your session limit", { now: NOW + 60000, source: 'message' }));
  check('a limit with no reset of its own takes its window\'s last reported reset when that is still ahead', startHold(NOW + 60000).held && holdsUntil(wr), show(startHold(NOW + 60000)));
  freshState('window-reset-week');
  const wk = (nowS + 3 * 86400) * 1000;
  record('worker-3', atNow(fromStream(ev({ status: 'allowed_warning', rateLimitType: 'seven_day_overage_included', utilization: 0.97, resetsAt: nowS + 3 * 86400 }))));
  record('worker-4', fromText("You've reached your Fable limit.", { now: NOW + 60000, source: 'result', model: 'claude-fable-5-2' }));
  check('a weekly limit message with no reset takes the reset its week reported', startHold(NOW + 60000).held && holdsUntil(wk), show(startHold(NOW + 60000)));
  freshState('window-past');
  record('worker-3', atNow(fromStream(ev({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: nowS - 60 } } })), NOW - 120000));
  record('worker-4', fromText("You've hit your session limit", { now: NOW, source: 'message' }));
  check('a window reset already past at the reading is not taken: LIMIT_FALLBACK_MS from the reading', startHold(NOW).held && holdsUntil(NOW + LIMIT_FALLBACK_MS), show(startHold(NOW)));
  freshState('no-stretch');
  record('worker-3', fromText("You've hit your session limit", { now: NOW, source: 'message' }));
  record('worker-4', atNow(fromStream(ev({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.05, resetsAt: nowS + 5 * 3600 } } })), NOW + 120000));
  check('a later window reading never stretches an older limit message\'s hold', holdsUntil(NOW + LIMIT_FALLBACK_MS), show(startHold(NOW + 120000)));
});

// ---------- 6. one sign-in, several holds ----------
await section('one sign-in, several holds', () => {
  const d = freshState('labels');
  const r1 = (nowS + 3600) * 1000, r2 = (nowS + 3 * 3600) * 1000;
  record('worker-1', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: nowS + 3600 }))));
  record('worker-2', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'seven_day_opus', utilization: 1, resetsAt: nowS + 3 * 3600 })), NOW + 1000));
  check('readings under two labels are one file', show(walk(d)) === show(['runtime/limits/limits.json']), show(walk(d)));
  const h = startHold(NOW + 1000);
  check('two labels give one hold, until the later of the two resets', h.held && h.untilMs === r2 && h.type === 'seven_day_opus', show(h));
  check('past the earlier reset it is still held (by the later one); past the later, not held', startHold(r1).held && startHold(r1).untilMs === r2 && holdsUntil(r2), show(startHold(r1)));
  freshState('labels-reverse');
  record('worker-2', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'seven_day_opus', utilization: 1, resetsAt: nowS + 3 * 3600 }))));
  record('worker-1', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: nowS + 3600 })), NOW + 1000));
  check('the later reset wins whatever order the readings came in', startHold(NOW + 1000).untilMs === r2, show(startHold(NOW + 1000)));
  freshState('all-past');
  record('worker-1', atNow(fromStream(ev({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: nowS - 60 })), NOW - 600000));
  record('worker-2', fromText(`Claude AI usage limit reached|${nowS - 30}`, { now: NOW - 300000, source: 'message' }));
  const p = startHold(NOW);
  check('once every reset has passed: not held, and readLimits shows the window rolled', p.held === false && readLimits('x', NOW).session.rolled === true, show(p));
});

// ---------- 7. missing or corrupt file ----------
await section('missing or corrupt file', () => {
  const d = freshState('corrupt');
  let threw = null, results = [];
  const file = path.join(d, 'runtime', 'limits', 'limits.json');
  const run = (what) => { try { const h = startHold(NOW); results.push([what, h.held, shapeOk(h), readLimits('x', NOW)]); } catch (e) { threw = `${what}: ${e.message}`; } };
  run('missing');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const [what, text] of [['empty', ''], ['not JSON', '{not json'], ['an array', '[]'], ['null', 'null'], ['wrong shapes', show({ windows: 5, models: 'x', weekly: [1, null], limit: 7, session: 'y' })], ['bad values', show({ windows: { five_hour: { status: 'rejected', resetsAt: 'soon' } }, limit: { resetAt: 'never' } })]]) {
    fs.writeFileSync(file, text);
    run(what);
  }
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file);
  run('a folder in its place');
  try { startHold('not a time'); startHold(null); startHold(NaN); } catch (e) { threw = `odd now: ${e.message}`; }
  check('a missing, empty or corrupt limits file: no throw', threw === null, threw);
  const held = results.filter((r) => r[1] !== false || !r[2]);
  check('a missing, empty or corrupt limits file: not held, in the documented shape', results.length === 8 && held.length === 0, show(held));
  check('readLimits on a missing or unreadable file gives null, never a throw', results.filter((r) => ['missing', 'empty', 'not JSON', 'an array', 'null', 'a folder in its place'].includes(r[0])).every((r) => r[3] === null), show(results.map((r) => [r[0], r[3] === null])));
  const odd = results.find((r) => r[0] === 'bad values');
  check('a refused reading whose reset cannot be read and that has no reading time holds nothing (never open-ended)', odd && odd[1] === false, show(odd));
});

// ---------- 8. end to end on the mock CLI ----------
// runWorker in a child on its own scratch state folder, under a made-up label; the driver and its output are in scratch
const DRIVER = path.join(SCRATCH, 'run-driver.mjs');
fs.writeFileSync(DRIVER, [
  'const R = await import(process.argv[2]);',
  "const h = R.runWorker({ seat: process.argv[3], prompt: 'Do the task.', cwd: process.argv[4], outFile: process.argv[5], role: 'work', task: '20260101-0900-a1b2', part: 1 });",
  'const r = await h.done;',
  'console.log(JSON.stringify({ code: r.code, limit: r.limit, text: r.text }));',
].join('\n') + '\n');
async function runOnMock(tag, mockEnv) {
  const d = freshState(tag);
  const env = { ...process.env, HQ_ENV: d, HQ_CLAUDE_EXE: MOCK, ...mockEnv };
  for (const k of Object.keys(env)) if (/^HQ_/i.test(k) && !['HQ_ENV', 'HQ_CLAUDE_EXE'].includes(k)) delete env[k];   // no outer run context
  const c = spawnChild(process.execPath, [DRIVER, pathToFileURL(RUNNER).href, 'worker-5', d, path.join(SCRATCH, 'runs', tag, 'out.jsonl')], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000, windowsHide: true });
  let out = '', err = '';
  c.stdout.on('data', (b) => { out += b; }); c.stderr.on('data', (b) => { err += b; });
  const code = await new Promise((resolve) => { c.on('exit', (x) => resolve(x)); c.on('error', () => resolve(-1)); });
  let r = null; try { r = JSON.parse(out.trim().split(/\r?\n/).pop()); } catch {}
  return { d, code, r, raw: `${out}${err}`.slice(-600) };
}
await section('end to end: runWorker on the mock CLI', async () => {
  const reset = nowS + 4000;
  const a = await runOnMock('e2e-stream', { MOCK_RATE_LIMIT: show({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: reset }) });
  const h = startHold();
  check('MOCK_RATE_LIMIT (rejected): the run ends and reports the limit with the mock\'s reset', a.code === 0 && a.r?.limit?.resetAt === reset * 1000 && a.r.limit.source === 'stream', show(a.r) + a.raw);
  check('MOCK_RATE_LIMIT (rejected): startHold is held until the reset the mock reported', h.held && h.untilMs === reset * 1000 && h.source === 'stream' && holdsUntil(reset * 1000), show(h));
  check('the reading is in the one limits file, not a file named for the label', show(walk(path.join(a.d, 'runtime', 'limits'))) === show(['limits.json']) && readLimits().label === 'worker-5', show(walk(a.d)));
  const reset2 = nowS + 6000;
  const b = await runOnMock('e2e-text', { MOCK_LIMIT_TEXT: `Claude AI usage limit reached|${reset2}` });
  const h2 = startHold();
  check('MOCK_LIMIT_TEXT: the run reports the limit with the reset in its text', b.r?.limit?.resetAt === reset2 * 1000, show(b.r) + b.raw);
  check('MOCK_LIMIT_TEXT: startHold is held until the reset the mock reported', h2.held && h2.untilMs === reset2 * 1000 && ['message', 'result'].includes(h2.source) && holdsUntil(reset2 * 1000), show(h2));
  const c = await runOnMock('e2e-allowed', { MOCK_RATE_LIMIT: show({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: reset } } }) });
  check('MOCK_RATE_LIMIT (allowed, 20%): a reading is kept and nothing is held', c.code === 0 && c.r?.limit === null && readLimits()?.session?.pct === 20 && startHold().held === false, show({ r: c.r, hold: startHold() }) + c.raw);
});

// ---------- 9. no usage page ----------
const ALLOWED_IMPORTS = { [USAGE]: ['node:fs', 'node:path', './fable-family.mjs'], [STATUSLINE]: ['./lib/usage.mjs'], [path.join(LIB, 'fable-family.mjs')]: [] };
await section('reads no usage page', async () => {
  const importsOf = (src) => [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\bimport\s*\(\s*([^)]*)\)/gm)].map((m) => m[1] || m[2] || `dynamic:${m[3]}`);
  // a network or process module, a fetch, an address with a scheme, a URL object, a raw request
  const NET = /\bnode:(?:https?|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|inspector)\b|['"](?:https?|http2|net|tls|dgram|dns|child_process|undici)['"]|\bfetch\s*\(|:\/\/|\bURL\b|\burl\b|XMLHttpRequest|WebSocket|EventSource|\brequire\s*\(|\bspawn\w*\s*\(|(?<!\.)\bexec(?:File)?(?:Sync)?\s*\(|\bfork\s*\(/i;   // a RegExp's .exec( is no process
  for (const [file, allowed] of Object.entries(ALLOWED_IMPORTS)) {
    const src = fs.readFileSync(file, 'utf8');
    const specs = importsOf(src);
    const bad = specs.filter((s) => !(s.startsWith('node:') ? allowed.includes(s) || ['node:fs', 'node:path'].includes(s) : allowed.includes(s)));
    const name = path.relative(ROOT, file).replace(/\\/g, '/');
    check(`${name}: ${allowed.length ? `imports only ${allowed.join(', ')}` : 'imports nothing'}`, bad.length === 0 && (allowed.length === 0 ? specs.length === 0 : true), show(specs));
    const lines = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => NET.test(l)).map(([n]) => n);
    check(`${name}: no address, fetch, URL, network module or child process anywhere in it`, lines.length === 0, `lines ${lines.join(', ')}`);
  }
  check('the statusline reads no environment variable', !/process\.env/.test(fs.readFileSync(STATUSLINE, 'utf8')));

  // the fs wrap: every path-taking fs function records the paths it gets; the log goes out through the unwrapped
  // writer at exit, to a file the parent names
  const WRAP = path.join(SCRATCH, 'fs-wrap.mjs');
  fs.writeFileSync(WRAP, [
    "import fs from 'node:fs';",
    "import { fileURLToPath } from 'node:url';",
    'const LOG = process.env.FS_WRAP_LOG;',
    'const write = fs.writeFileSync.bind(fs);',
    'const seen = [];',
    "const asPath = (p) => (typeof p === 'string' ? p : Buffer.isBuffer(p) ? p.toString() : p instanceof URL ? fileURLToPath(p) : null);",
    '// the path arguments: the first one, and the second too for the functions that take two paths',
    'const TWO = /^(?:rename|copyFile|cp|link|symlink)(?:Sync)?$/;',
    'const wrap = (obj, where) => { for (const k of Object.keys(obj)) { const f = obj[k]; if (typeof f !== \'function\' || /^[A-Z]/.test(k)) continue;',
    '  obj[k] = function (...a) { for (const x of a.slice(0, TWO.test(k) ? 2 : 1)) { const p = asPath(x); if (p) seen.push([where + k, p]); } return f.apply(this, a); }; } };',
    "wrap(fs, ''); wrap(fs.promises, 'promises.');",
    "process.on('exit', () => { try { write(LOG, JSON.stringify(seen)); } catch {} });",
  ].join('\n') + '\n');
  const readLog = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  // Node's module loader goes through the same fs functions to load the module files themselves; those reads are
  // split off and must be exactly the files the process loads, read only (never a write function)
  const lower = (p) => path.resolve(p).toLowerCase();
  const WRITES = /^(?:promises\.)?(?:write|append|rename|rm|unlink|mkdir|copy|cp|truncate|utimes|chmod|chown|link|symlink|mkdtemp)/i;
  const split = (seen, state, modules) => {
    const mods = new Set(modules.map(lower));
    const loads = seen.filter(([, p]) => mods.has(lower(p)));
    return { outside: seen.filter(([, p]) => !inside(state, p) && !mods.has(lower(p))), loaded: [...new Set(loads.map(([, p]) => lower(p)))].sort(), loadWrites: loads.filter(([k]) => WRITES.test(k)) };
  };

  // usage.mjs in a child: the wrap first, then the import, then every entry point
  const d = freshState('fs-usage');
  const probe = path.join(SCRATCH, 'fs-probe.mjs');
  fs.writeFileSync(probe, [
    `await import(${show(pathToFileURL(WRAP).href)});`,
    `const u = await import(${show(pathToFileURL(USAGE).href)});`,
    "u.limitsDir(); u.parseLimit('usage limit reached'); u.startHold();",
    "u.record('worker-6', u.fromStream({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 600 } }));",
    "u.record('worker-6', u.fromText('Claude AI usage limit reached', { source: 'result' }));",
    "u.record('statusline', u.fromStatusline({ rate_limits: { five_hour: { used_percentage: 100, resets_at: Math.floor(Date.now() / 1000) + 600 } } }));",
    "const L = u.readLimits('worker-6'); const h = u.startHold();",
    'console.log(JSON.stringify({ held: h.held, hasLimits: !!L }));',
  ].join('\n') + '\n');
  const log1 = path.join(SCRATCH, 'fs-usage.json');
  const r1 = spawnSync(process.execPath, [probe], { env: { ...process.env, HQ_ENV: d, FS_WRAP_LOG: log1 }, encoding: 'utf8', timeout: 60000 });
  const seen1 = readLog(log1);
  const mods1 = [USAGE, path.join(LIB, 'fable-family.mjs')];
  const s1 = seen1 ? split(seen1, d, mods1) : null;
  check('usage.mjs under an fs wrap installed before its import: every read and write is inside the scratch state folder',
    r1.status === 0 && /"held":true/.test(r1.stdout) && Array.isArray(seen1) && seen1.some(([, p]) => p.endsWith('limits.json')) && s1.outside.length === 0,
    show({ status: r1.status, out: r1.stdout.trim(), err: r1.stderr.slice(-300), outside: s1?.outside.slice(0, 10), n: seen1?.length }));
  check('  and the only other files it touched are its own two module files, read by the loader, never written', s1 && show(s1.loaded) === show(mods1.map(lower).sort()) && s1.loadWrites.length === 0, show(s1 && { loaded: s1.loaded.length, writes: s1.loadWrites.length }));

  // the statusline in a child, the wrap preloaded, the CLI's config folder variable at a planted folder it must not touch
  const d2 = freshState('fs-statusline');
  const planted = path.join(SCRATCH, 'cli-home', 'worker-6');
  fs.mkdirSync(planted, { recursive: true });
  fs.writeFileSync(path.join(planted, 'settings.json'), '{}\n');
  const log2 = path.join(SCRATCH, 'fs-statusline.json');
  const r2 = spawnSync(process.execPath, ['--import', pathToFileURL(WRAP).href, STATUSLINE], { input: show({ rate_limits: { five_hour: { used_percentage: 100, resets_at: nowS + 900 } } }), env: { ...process.env, HQ_ENV: d2, FS_WRAP_LOG: log2, [CFG_VAR]: planted }, encoding: 'utf8', timeout: 60000 });
  const seen2 = readLog(log2);
  const mods2 = [STATUSLINE, ...mods1];
  const s2 = seen2 ? split(seen2, d2, mods2) : null;
  check('the statusline under the same wrap: every read and write inside the scratch state folder, the planted config folder never touched',
    r2.status === 0 && r2.stdout.trim() === '5h 100% | wk n/a' && Array.isArray(seen2) && seen2.some(([, p]) => p.endsWith('limits.json')) && s2.outside.length === 0 && !seen2.some(([, p]) => inside(planted, p)) && startHold().held,
    show({ status: r2.status, out: r2.stdout.trim(), outside: s2?.outside.slice(0, 10), n: seen2?.length }));
  check('  and the only other files it touched are its three module files, read by the loader, never written', s2 && show(s2.loaded) === show(mods2.map(lower).sort()) && s2.loadWrites.length === 0, show(s2 && { loaded: s2.loaded.length, writes: s2.loadWrites.length }));
  check('the planted config folder is as it was', show(walk(path.join(SCRATCH, 'cli-home'))) === show(['worker-6/settings.json']));
});

// ---------- 10. where the file lives ----------
await section('limitsDir', async () => {
  process.env.HQ_ENV = BASE_STATE;
  const C = await import(pathToFileURL(path.join(LIB, 'config.mjs')).href);
  check('limitsDir equals config.mjs\'s PATHS.runtime plus limits under a scratch HQ_ENV', limitsDir() === path.join(C.PATHS.runtime, 'limits') && inside(SCRATCH, limitsDir()), show({ usage: limitsDir(), config: path.join(C.PATHS.runtime, 'limits') }));
  check('the limits file is limits.json in that folder', U.LIMITS_FILE === 'limits.json');
  // without HQ_ENV: a scratch copy of the two modules under a scratch code root, so nothing real is read
  const code = path.join(SCRATCH, 'code');
  fs.mkdirSync(path.join(code, 'tools', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(code, 'config'), { recursive: true });
  for (const f of ['usage.mjs', 'fable-family.mjs']) fs.copyFileSync(path.join(LIB, f), path.join(code, 'tools', 'lib', f));
  const cfgFile = path.join(code, 'config', 'partwise.local.json');
  const ask = path.join(SCRATCH, 'dir-probe.mjs');
  fs.writeFileSync(ask, `const u = await import(${show(pathToFileURL(path.join(code, 'tools', 'lib', 'usage.mjs')).href)});\nconsole.log(JSON.stringify(u.limitsDir()));\n`);
  const env = { ...process.env }; delete env.HQ_ENV;
  const absState = path.join(SCRATCH, 'abs-state');
  const cases = [['no config file', null], ['stateDir "my-state"', show({ stateDir: 'my-state' })], ['an absolute stateDir', show({ stateDir: absState })], ['stateDir blank', show({ stateDir: '   ' })], ['not JSON', '{oops'], ['not an object', '["x"]']];
  const bad = [];
  for (const [what, text] of cases) {
    fs.rmSync(cfgFile, { force: true });
    if (text !== null) fs.writeFileSync(cfgFile, text);
    const r = spawnSync(process.execPath, [ask], { env, encoding: 'utf8', timeout: 60000 });
    let got = null; try { got = JSON.parse(r.stdout.trim()); } catch {}
    // config.mjs's own rule on the same file: loadConfig, then ENV = the code root plus stateDir
    const want = path.join(path.resolve(code, C.loadConfig({ file: text === null ? null : cfgFile }).stateDir), 'runtime', 'limits');
    if (got !== want) bad.push({ what, got, want, err: r.stderr.slice(-200) });
  }
  check(`without HQ_ENV, limitsDir follows config.mjs's stateDir rule (${cases.length} config files: none, relative, absolute, blank, not JSON, not an object)`, bad.length === 0, show(bad));
  check('without HQ_ENV and with no config file it is <code root>/.partwise/runtime/limits', (() => { fs.rmSync(cfgFile, { force: true }); const r = spawnSync(process.execPath, [ask], { env, encoding: 'utf8', timeout: 60000 }); return r.stdout.trim() === show(path.join(code, '.partwise', 'runtime', 'limits')); })());
  check('nothing was written outside the scratch folder by these probes', !fs.existsSync(path.join(code, '.partwise')) && !fs.existsSync(path.join(code, 'my-state')) && !fs.existsSync(absState));
});

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
