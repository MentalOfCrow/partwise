#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Notify hook test: tools/lib/notify.mjs sends nothing by default, sends exactly event, taskId and title (plus text
// only when the config opts in), hands a command the payload on stdin and never in its arguments, gives up on a stuck
// target in about TIMEOUT_MS, and never throws or rejects.
//
//   node tests/notify/notify.mjs
//
// Before it imports the module it points HQ_ENV at a new scratch folder (tests/lib/scratch.mjs; HQ_TEST_SCRATCH_BASE
// moves its base), sets HQ_REAL_ENV to this repo's root and drops HQ, so config.mjs runs on its defaults and never
// reads a local config. It starts one receiver on 127.0.0.1, port 0, and a second one only to learn a closed port;
// every command it hands the module is node running a small script it writes into its scratch folder. It stops only
// what it started: its own servers, and a sleeping child still there at the end, by that child's own pid.
//
// Checks, each printed PASS or FAIL, then "<n> passed, <m> failed"; the exit code is the failure count:
//   exports         EVENTS is the four names (frozen), TIMEOUT_MS is 5000, the three functions are there
//   settings        the example's notify block is off with no target; an empty config and the default config are
//                   off; each bad value turns its own field off and nothing throws
//   off             with notify off, an event left out, or no target, the receiver gets 0 requests and the command
//                   never runs
//   payload         for each of the 4 events the receiver gets a JSON POST of exactly event, taskId and title with
//                   the right values; with includeText it also gets text, and only then
//   command         the command reads the payload on stdin as one JSON line; no argument and no environment value
//                   holds the title or the text, with includeText off or on; with a webhook too, both get it
//   timeout         a receiver that never answers and a command that sleeps 30 s, run in parallel, each settle in 4.5
//                   to 7 s with one "timed out" error entry, and the sleeping child is gone afterwards
//   failures        a closed port, a missing program, a command that exits 3, file and ftp addresses, a string
//                   command and an unknown event each resolve with a reason; a 302 is not followed; odd inputs and a
//                   log function that throws never make emit throw or reject
//   quiet           no log line and no result holds the address, the title, the task id or the text
// Imports: Node built-ins and tests/lib/scratch.mjs, then tools/lib/notify.mjs (the module under test).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), '..', '..');
const NOTIFY = path.join(REPO, 'tools', 'lib', 'notify.mjs');
const EXAMPLE = path.join(REPO, 'config', 'partwise.example.json');
const FOUR = ['needs-you', 'part-landed', 'task-done', 'guard-hold'];

const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return !!ok; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// made-up values only; the title and the text carry shell signs so a shell, if one ran, would show it
const TASK = 'task-sample';
const TITLE_MARK = 'Sample title for a made-up part';
const TEXT_MARK = 'Made-up task text for the notify test';
const TITLE = `${TITLE_MARK} "quoted" $(not-run) & | ; < >`;
const TEXT = `${TEXT_MARK}: \`backticks\`, \${braces} and 'single quotes'.\nA second line.`;
const MARKS = [TITLE_MARK, TEXT_MARK];

// ---------- scratch, env, then the module ----------
const SCRATCH = scratchDir('notify');
const STATE = path.join(SCRATCH, 'state');
fs.mkdirSync(STATE, { recursive: true });
process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = REPO;
delete process.env.HQ;

// a script node runs as the command; it lives in its own folder under the scratch folder
function script(name, body) {
  const dir = path.join(SCRATCH, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'run.mjs');
  fs.writeFileSync(file, body);
  return { dir, argv: [process.execPath, file], calls: () => { try { return fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } } };
}
const HEAD = "import fs from 'node:fs';\nimport path from 'node:path';\nimport { fileURLToPath } from 'node:url';\nconst here = path.dirname(fileURLToPath(import.meta.url));\n";
// records its arguments and stdin, and how many environment values hold a marker (never the environment itself)
const RECORDER = `${HEAD}const marks = ${JSON.stringify(MARKS)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const envHits = Object.values(process.env).filter((v) => marks.some((m) => String(v).includes(m))).length;
  fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ argv: process.argv, stdin: input, envHits }) + '\\n');
});
`;
const SLEEPER = `${HEAD}fs.writeFileSync(path.join(here, 'pid.txt'), String(process.pid));\nsetTimeout(() => {}, 30000);\n`;
const EXIT3 = `${HEAD}fs.appendFileSync(path.join(here, 'calls.jsonl'), '{}\\n');\nprocess.exit(3);\n`;

// ---------- the receiver ----------
const hits = [];
let BASE = '';
const server = http.createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    hits.push({ path: req.url, method: req.method, type: String(req.headers['content-type'] || ''), body });
    if (req.url === '/stuck') return;    // never answers
    if (req.url === '/redirect') { res.writeHead(302, { location: `${BASE}/target` }); res.end(); return; }
    res.writeHead(204);
    res.end();
  });
});
const count = (p) => hits.filter((h) => h.path === p).length;
const logs = [];
const log = (line) => { logs.push(String(line)); };
const allResults = [];
let sleeperPid = null;

// calls fn and reports how it ended: a value, a sync throw or a rejection, and how long it took
async function settle(fn) {
  const t0 = Date.now();
  let p;
  try { p = fn(); } catch (e) { return { threw: true, why: String(e?.message || e).slice(0, 120), ms: Date.now() - t0 }; }
  if (!p || typeof p.then !== 'function') return { notPromise: true, ms: Date.now() - t0 };
  try { const value = await p; allResults.push(value); return { value, ms: Date.now() - t0 }; }
  catch (e) { return { rejected: true, why: String(e?.message || e).slice(0, 120), ms: Date.now() - t0 }; }
}
const resolved = (r) => !!r && !r.threw && !r.rejected && !r.notPromise && !!r.value && typeof r.value === 'object';
const shape = (v) => !!v && typeof v === 'object' && Array.isArray(v.sent) && Array.isArray(v.errors) && 'skipped' in v && 'event' in v;
const how = (r) => (r.threw ? `threw: ${r.why}` : r.rejected ? `rejected: ${r.why}` : r.notPromise ? 'not a promise' : `sent ${JSON.stringify(r.value.sent)}, skipped ${JSON.stringify(r.value.skipped)}, ${r.value.errors.length} error(s)${r.value.errors.length ? ` (${r.value.errors.join('; ')})` : ''}`);

try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  BASE = `http://127.0.0.1:${server.address().port}`;
  const N = await import(pathToFileURL(NOTIFY).href);

  // ---------- exports ----------
  check('exports EVENTS', same(N.EVENTS, FOUR) && Object.isFrozen(N.EVENTS), `${JSON.stringify(N.EVENTS)}, frozen ${Object.isFrozen(N.EVENTS)}`);
  check('exports TIMEOUT_MS', N.TIMEOUT_MS === 5000, String(N.TIMEOUT_MS));
  check('exports functions', ['notifySettings', 'buildPayload', 'emit'].every((f) => typeof N[f] === 'function'), 'notifySettings, buildPayload, emit');

  // ---------- settings ----------
  const OFF = { on: false, webhook: '', command: [], includeText: false, events: FOUR };
  const raw = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  check('settings example block', same(raw.notify, OFF), 'the example writes notify off, with no webhook, no command, no text and the four events');
  check('settings example', same(N.notifySettings(raw), OFF), JSON.stringify(N.notifySettings(raw)));
  check('settings empty config', same(N.notifySettings({}), OFF), 'an empty config is off with all four events');
  check('settings default config', same(N.notifySettings(), OFF), 'the default config (scratch mode, no local file) is off');
  const hook = `${BASE}/ok`;
  const bad = [
    ['on "true"', { on: 'true' }, (s) => s.on === false],
    ['on 1', { on: 1 }, (s) => s.on === false],
    ['webhook ftp', { webhook: ['ftp', '://127.0.0.1/x'].join('') }, (s) => s.webhook === ''],
    ['webhook file', { webhook: ['file', ':', '//', '/x'].join('') }, (s) => s.webhook === ''],
    ['webhook no scheme', { webhook: 'not an address' }, (s) => s.webhook === ''],
    ['webhook user and password', { webhook: ['http', '://u:p@127.0.0.1/x'].join('') }, (s) => s.webhook === ''],
    ['webhook a number', { webhook: 5 }, (s) => s.webhook === ''],
    ['command a string', { command: `${process.execPath} x` }, (s) => same(s.command, [])],
    ['command numbers', { command: [1, 2] }, (s) => same(s.command, [])],
    ['command empty program', { command: [''] }, (s) => same(s.command, [])],
    ['command mixed', { command: ['x', 2] }, (s) => same(s.command, [])],
    ['includeText "yes"', { includeText: 'yes' }, (s) => s.includeText === false],
    ['events unknown dropped', { events: ['task-done', 'made-up-event'] }, (s) => same(s.events, ['task-done'])],
    ['events a string', { events: 'task-done' }, (s) => same(s.events, [])],
    ['events null', { events: null }, (s) => same(s.events, [])],
    ['notify an array', [], (s) => same(s, OFF)],
  ];
  const badMiss = [];
  for (const [name, notify, ok] of bad) { try { if (!ok(N.notifySettings({ notify }))) badMiss.push(name); } catch { badMiss.push(`${name} (threw)`); } }
  check('settings bad values', !badMiss.length, badMiss.length ? `wrong for ${badMiss.join(', ')}` : `${bad.length} bad values, each field off`);
  const good = N.notifySettings({ notify: { on: true, webhook: hook, command: ['x', '--flag'], includeText: true, events: ['guard-hold'] } });
  check('settings good values', good.on === true && good.webhook.startsWith(BASE) && same(good.command, ['x', '--flag']) && good.includeText === true && same(good.events, ['guard-hold']), 'on, webhook, command, includeText and events kept');
  const odd = [];
  const isOff = (g) => same(g, OFF);
  const oddCases = [
    ['null', () => null, isOff],
    ['a string', () => 'x', isOff],
    ['a throwing getter', () => ({ get notify() { throw new Error('boom'); } }), isOff],
    ['a throwing field', () => ({ notify: { get on() { throw new Error('boom'); } } }), isOff],
    ['a proxy list that throws', () => ({ notify: { on: true, events: new Proxy([], { get() { throw new Error('boom'); } }) } }), (g) => g.on === true && same(g.events, [])],
  ];
  for (const [name, make, ok] of oddCases) {
    try { if (!ok(N.notifySettings(make()))) odd.push(name); } catch { odd.push(`${name} (threw)`); }
  }
  check('settings odd configs', !odd.length, odd.length ? `wrong for ${odd.join(', ')}` : 'null, a string and throwing getters: off, a throwing events list: no events, no throw');

  // ---------- off ----------
  const rec = script('cmd-off', RECORDER);
  const offRuns = [];
  for (const ev of FOUR) {
    offRuns.push(await settle(() => N.emit(ev, { taskId: TASK, title: TITLE, text: TEXT }, { settings: { ...raw.notify, webhook: hook, command: rec.argv, includeText: true }, log })));
    offRuns.push(await settle(() => N.emit(ev, { taskId: TASK, title: TITLE, text: TEXT }, { settings: raw.notify, log })));
    offRuns.push(await settle(() => N.emit(ev, { taskId: TASK, title: TITLE, text: TEXT }, { log })));
    offRuns.push(await settle(() => N.emit(ev, { taskId: TASK, title: TITLE, text: TEXT }, { settings: N.notifySettings({}), log })));
  }
  const offOk = offRuns.every((r) => resolved(r) && r.value.skipped === 'notify is off' && !r.value.sent.length);
  check('off by default', offOk && hits.length === 0 && rec.calls().length === 0, `${offRuns.length} emits: ${offOk ? 'each skipped as off' : 'not all skipped as off'}; receiver got ${hits.length}, the command ran ${rec.calls().length} time(s)`);
  const leftOut = await settle(() => N.emit('needs-you', { taskId: TASK, title: TITLE }, { settings: { on: true, webhook: hook, command: rec.argv, events: ['task-done'] }, log }));
  check('off event left out', resolved(leftOut) && leftOut.value.skipped === 'event not in the events list' && !leftOut.value.sent.length && hits.length === 0 && rec.calls().length === 0, resolved(leftOut) ? how(leftOut) : how(leftOut));
  const noTarget = await settle(() => N.emit('task-done', { taskId: TASK, title: TITLE }, { settings: { on: true }, log }));
  check('off no target', resolved(noTarget) && noTarget.value.skipped === 'no webhook or command set' && !noTarget.value.sent.length && hits.length === 0, how(noTarget));

  // ---------- payload ----------
  const plainMiss = [], textMiss = [];
  for (const [i, ev] of FOUR.entries()) {
    for (const includeText of [false, true]) {
      const before = hits.length;
      const id = `${TASK}-${i + 1}${includeText ? '-text' : ''}`;
      const r = await settle(() => N.emit(ev, { taskId: id, title: TITLE, text: TEXT, extra: 'never sent' }, { settings: { on: true, webhook: hook, includeText }, log }));
      const h = hits[hits.length - 1];
      let body = null;
      try { body = JSON.parse(h?.body); } catch {}
      const want = includeText ? { event: ev, taskId: id, title: TITLE, text: TEXT } : { event: ev, taskId: id, title: TITLE };
      const ok = resolved(r) && same(r.value.sent, ['webhook']) && !r.value.errors.length && hits.length === before + 1 && h?.path === '/ok' && h?.method === 'POST'
        && String(h?.type).toLowerCase().startsWith('application/json') && !!body && same(Object.keys(body).sort(), Object.keys(want).sort()) && same(body, want);
      if (!ok) (includeText ? textMiss : plainMiss).push(`${ev} (${resolved(r) ? how(r) : how(r)}; got keys ${body ? Object.keys(body).join(',') : 'none'})`);
    }
  }
  check('payload default', !plainMiss.length, plainMiss.length ? plainMiss.join(' | ') : '4 events: a JSON POST of exactly event, taskId and title, right values');
  check('payload includeText', !textMiss.length, textMiss.length ? textMiss.join(' | ') : '4 events: event, taskId, title and text, right values');
  const bp = N.buildPayload('task-done', { taskId: TASK, title: TITLE, text: TEXT, prompt: 'never sent' }, { includeText: false });
  const bpText = N.buildPayload('task-done', { taskId: TASK, title: TITLE, text: TEXT }, { includeText: true });
  const bpNone = N.buildPayload('task-done', { taskId: TASK, title: TITLE, text: TEXT });
  check('payload buildPayload', same(bp, { event: 'task-done', taskId: TASK, title: TITLE }) && same(bpText, { event: 'task-done', taskId: TASK, title: TITLE, text: TEXT }) && same(bpNone, bp),
    'exactly event, taskId and title; text only with includeText true; no settings means no text');

  // ---------- command ----------
  const cmd = script('cmd-rec', RECORDER);
  const argvClean = (c) => c.argv.every((a) => !MARKS.some((m) => String(a).includes(m)) && !String(a).includes(TASK));
  for (const includeText of [false, true]) {
    const r = await settle(() => N.emit('part-landed', { taskId: TASK, title: TITLE, text: TEXT }, { settings: { on: true, command: cmd.argv, includeText }, log }));
    const calls = cmd.calls();
    const c = calls[calls.length - 1];
    let body = null;
    try { body = JSON.parse(c?.stdin); } catch {}
    const want = includeText ? { event: 'part-landed', taskId: TASK, title: TITLE, text: TEXT } : { event: 'part-landed', taskId: TASK, title: TITLE };
    const label = includeText ? 'command includeText' : 'command default';
    check(`${label} stdin`, resolved(r) && same(r.value.sent, ['command']) && calls.length === (includeText ? 2 : 1) && same(body, want) && /^[^\n]*\n$/.test(c.stdin),
      resolved(r) ? `${how(r)}; stdin ${same(body, want) ? 'holds the payload as one JSON line' : 'is not the payload'}` : how(r));
    check(`${label} argv and env`, !!c && same(c.argv.length, 2) && argvClean(c) && c.envHits === 0, c ? `${c.argv.length} arguments, none with the title, text or task id; ${c.envHits} environment value(s) with them` : 'no call recorded');
  }
  const beforeBoth = hits.length;
  const both = await settle(() => N.emit('guard-hold', { taskId: TASK, title: TITLE }, { settings: { on: true, webhook: hook, command: cmd.argv }, log }));
  check('command and webhook both', resolved(both) && same([...both.value.sent].sort(), ['command', 'webhook']) && hits.length === beforeBoth + 1 && cmd.calls().length === 3, how(both));

  // ---------- timeout ----------
  const sleeper = script('cmd-sleep', SLEEPER);
  const [stuckWeb, stuckCmd] = await Promise.all([
    settle(() => N.emit('needs-you', { taskId: TASK, title: TITLE }, { settings: { on: true, webhook: `${BASE}/stuck` }, log })),
    settle(() => N.emit('needs-you', { taskId: TASK, title: TITLE }, { settings: { on: true, command: sleeper.argv }, log })),
  ]);
  try { sleeperPid = Number(fs.readFileSync(path.join(sleeper.dir, 'pid.txt'), 'utf8')) || null; } catch {}
  const inWindow = (r) => resolved(r) && r.ms >= 4500 && r.ms <= 7000 && !r.value.sent.length && r.value.errors.length === 1 && r.value.errors[0].includes('timed out');
  check('timeout webhook', inWindow(stuckWeb) && count('/stuck') === 1, `${stuckWeb.ms} ms; ${how(stuckWeb)}; the receiver got ${count('/stuck')} request(s) and never answered`);
  check('timeout command', inWindow(stuckCmd), `${stuckCmd.ms} ms; ${how(stuckCmd)}`);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  let gone = false;
  for (let i = 0; i < 20 && sleeperPid; i++) { if (!alive(sleeperPid)) { gone = true; break; } await wait(100); }
  check('timeout child gone', !!sleeperPid && gone, sleeperPid ? (gone ? 'the sleeping child is gone' : 'the sleeping child still runs') : 'the sleeping child wrote no pid');
  if (gone) sleeperPid = null;

  // ---------- failures ----------
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const closedPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  const fail = async (name, ev, settings, ok, extra = () => true) => {
    const hitsBefore = hits.length, callsBefore = cmd.calls().length;
    const r = await settle(() => N.emit(ev, { taskId: TASK, title: TITLE, text: TEXT }, { settings, log }));
    check(`failures ${name}`, resolved(r) && !r.value.sent.length && ok(r.value) && hits.length === hitsBefore && cmd.calls().length === callsBefore && extra(), how(r));
  };
  const withError = (v) => v.errors.length >= 1;
  await fail('closed port', 'task-done', { on: true, webhook: `http://127.0.0.1:${closedPort}/ok` }, (v) => v.skipped === null && withError(v));
  await fail('missing program', 'task-done', { on: true, command: [`partwise-missing-program-${crypto.randomBytes(4).toString('hex')}`] }, (v) => v.skipped === null && withError(v) && v.errors.some((e) => e.includes('did not start')));
  const exit3 = script('cmd-exit3', EXIT3);
  await fail('command exits 3', 'task-done', { on: true, command: exit3.argv }, (v) => v.skipped === null && v.errors.some((e) => e.includes('exited 3')), () => exit3.calls().length === 1);
  await fail('file address', 'task-done', { on: true, webhook: ['file', ':', '//', '/nothing-here'].join('') }, (v) => v.skipped === 'no webhook or command set' && v.errors.some((e) => e.startsWith('webhook refused')));
  await fail('ftp address', 'task-done', { on: true, webhook: ['ftp', '://127.0.0.1:', String(server.address().port), '/ok'].join('') }, (v) => v.skipped === 'no webhook or command set' && v.errors.some((e) => e.startsWith('webhook refused')));
  await fail('string command', 'task-done', { on: true, command: `"${cmd.argv[0]}" "${cmd.argv[1]}"` }, (v) => v.skipped === 'no webhook or command set' && v.errors.some((e) => e.startsWith('command refused')));
  await fail('unknown event', 'made-up-event', { on: true, webhook: hook, command: cmd.argv }, (v) => v.skipped === 'unknown event');
  const redirect = await settle(() => N.emit('task-done', { taskId: TASK, title: TITLE }, { settings: { on: true, webhook: `${BASE}/redirect` }, log }));
  await wait(300);
  check('failures 302 not followed', resolved(redirect) && !redirect.value.sent.length && redirect.value.errors.some((e) => e.includes('302')) && count('/redirect') === 1 && count('/target') === 0,
    `${how(redirect)}; the redirect target got ${count('/target')} request(s)`);
  const oddRuns = await Promise.all([
    settle(() => N.emit()),
    settle(() => N.emit(undefined, null, null)),
    settle(() => N.emit('task-done', null, { settings: null })),
    settle(() => N.emit('task-done', 'not an object', 'not an object')),
    settle(() => N.emit({ toString() { throw new Error('boom'); } }, {}, { settings: { on: true, webhook: hook } })),
    settle(() => N.emit('task-done', { get title() { throw new Error('boom'); } }, { settings: { on: true, webhook: hook }, log: () => { throw new Error('boom'); } })),
    settle(() => N.emit('task-done', { taskId: TASK }, { settings: { get on() { throw new Error('boom'); } } })),
  ]);
  check('failures odd inputs', oddRuns.every((r) => resolved(r) && shape(r.value)), oddRuns.map((r) => (resolved(r) ? 'resolved' : how(r))).join(', '));

  // ---------- quiet ----------
  const loud = (s) => s.includes('127.0.0.1') || s.includes('://') || MARKS.some((m) => s.includes(m)) || s.includes(TASK) || s.includes(BASE);
  const loudLogs = logs.filter(loud).length;
  check('quiet logs', logs.length > 0 && loudLogs === 0, `${logs.length} log lines, ${loudLogs} with an address, the title, a task id or the text`);
  const loudResults = allResults.filter((v) => { try { return loud(JSON.stringify(v)); } catch { return true; } }).length;
  check('quiet results', allResults.length > 0 && loudResults === 0, `${allResults.length} results, ${loudResults} with an address, the title, a task id or the text`);
} catch (e) {
  check('run', false, String(e?.stack || e).split(/\r?\n/).slice(0, 3).join(' | '));
} finally {
  // stop only what this run started: its receiver, and the sleeping child if it is still there
  try { server.closeAllConnections?.(); server.close(); } catch {}
  if (sleeperPid) { try { process.kill(sleeperPid); } catch {} }
  const failed = results.filter((x) => !x).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed;
  setTimeout(() => process.exit(failed), 3000).unref();
}
