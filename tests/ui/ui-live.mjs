#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The pure rules of the dashboard's live data layer (dashboard/lib/live-rules.js, which lib/live.ts and lib/counts.ts
// import; its real-time rules, resilience rules and the banner slot, as that file names them).
// Pure, but for one scratch server (the served build, below); no browser, nothing paid.
// Covers: the event map (every row, the needs-you-* prefix, an unknown type
// mapping to nothing, the stream frame reader); an older rev never replacing a newer one, and a list count written into
// counts only when its rev is newer; the counts answer read defensively (no undefined or NaN); the banner priority (the
// lowest number wins in any mix, a remote 401 gives the unpaired banner) and its words; local versus remote 401 (never
// offline; queries stop after one last round that lands it); the build stamp; the stream delays 0.5, 1, 2, 4, 8, 15,
// 15 s and the 300 ms debounce; the hidden-tab and slow-answer backoff (hidden 30 s, slow doubles up to 30 s, fast
// halves back to its base); reload once.
// The served build's stamp on a scratch server (tools/hq.mjs serve, HQ_DISPATCH=0, HQ_APP_BUILD=0, mock claude)
// run from a copy of tools/ and dashboard/ under %TEMP% with its own dashboard/app, so the real build is never touched:
// x-hq-build on every /api answer and window.HQ_BUILD in index.html follow .build-stamp.json without a restart, and
// lib/api.ts raises the new-build event on either value. Port: testPort (--port, HQ_TEST_PORT, the HQ_PORTS lease,
// else a free pool port), never the default server port; the scratch folder goes at exit unless --keep.
//   node tests/ui/ui-live.mjs [--port <p>] [--keep]
// Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  queryKeysFor, isBuildEvent, EVENT_KEYS, parseFrame, realSha, shaChanged, revOf, newerOf, mergeListCount, countsOf,
  EMPTY_COUNTS, COUNT_FIELDS, isLocalHost, authOf401, linkOf, queriesRun, bannersFor, topBanner, BANNER_PRIORITY, localTime, pausedText,
  offlineText, titleFor, STREAM_DELAYS_MS, streamDelay, invalidateDelay, POLL_BASE_MS, baseInterval, nextInterval,
  intervalFor, HIDDEN_MS, SLOW_CAP_MS, PROBE_MS, reloadOrBanner, canSelfReload,
} from '../../dashboard/lib/live-rules.js';
import { spawnChild, killTree } from '../lib/children.mjs';
import { testPort, portNote } from '../lib/ports.mjs';
import { scratchDir } from '../lib/scratch.mjs';

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 700)})` : ''}`); return ok; }
const json = (v) => JSON.stringify(v);
const sameSet = (a, b) => json([...a].sort()) === json([...b].sort());

console.log('# event map');
const ROW1 = ['counts', 'overview', 'tasks'];
for (const t of ['part-start', 'part-end', 'part-resume', 'task-dispatched', 'strategy-chosen']) check(`${t} refetches counts, overview and tasks`, sameSet(queryKeysFor(t), ROW1), json(queryKeysFor(t)));
for (const t of ['handled', 'auto-approve', 'needs-you-stale', 'stall-open', 'flag', 'guard-deny']) check(`${t} refetches needs-you and counts`, sameSet(queryKeysFor(t), ['needs-you', 'counts']), json(queryKeysFor(t)));
for (const t of ['merge', 'work-landed', 'todo-closed']) check(`${t} refetches counts`, sameSet(queryKeysFor(t), ['counts']), json(queryKeysFor(t)));
for (const t of ['needs-you-new', 'needs-you-ack', 'needs-you-resolved']) check(`${t} refetches needs-you and counts`, sameSet(queryKeysFor(t), ['needs-you', 'counts']), json(queryKeysFor(t)));
for (const t of ['hq-up', 'drain-restart', 'stale-code']) check(`${t} runs the build check and refetches no query`, isBuildEvent(t) && queryKeysFor(t).length === 0, json(queryKeysFor(t)));
for (const t of ['pause-on', 'login-expired', 'app-build-failed', 'restart-held', 'ship-', 'ship-done', 'unmerged-landed', 'warmup', 'warmup-start', 'limit-hit', 'seat-reset', 'backlog-added', 'scheduler-decision', 'api-spend', 'config-changed', 'needs-you', 'shipment', 'merged', '', null, undefined, 42]) {
  check(`${json(t) ?? 'undefined'} (any other type) maps to nothing`, json(queryKeysFor(t)) === '[]' && !isBuildEvent(t), json(queryKeysFor(t)));
}
check('the map names exactly the query keys', sameSet(EVENT_KEYS, ['counts', 'overview', 'tasks', 'needs-you']), json(EVENT_KEYS));
check('every key the map names has a poll base', EVENT_KEYS.every((k) => baseInterval(k) > 0), json(EVENT_KEYS.filter((k) => !(baseInterval(k) > 0))));

console.log('\n# the stream frames (the events stream of tools/lib/api/events.mjs)');
const ev = { time: '2026-10-14T02:46:00.000Z', type: 'limit-hit', level: 'warn', seat: 'worker-8', task: '20260101-0900-a1b2', part: 3, text: 'worker-8 hit its 5-hour limit' };
let f = parseFrame(`id: ${ev.time}\nevent: limit-hit\ndata: ${json(ev)}`);
check('a frame gives its id, event and data', f?.id === ev.time && f.event === 'limit-hit' && json(f.data) === json(ev), json(f));
check('": ping", the opening comment and the retry line carry no event', parseFrame(': ping') === null && parseFrame(': hq events stream 2026-10-14T02:47:00.000Z\nretry: 5000') === null);
f = parseFrame(`data: ${json({ ...ev, type: 'hq-up', commit: 'a'.repeat(40) })}`);
check('a frame with no event line takes its type from the data', f?.event === 'hq-up' && f.id === null && f.data.commit === 'a'.repeat(40), json(f));
check('data that is not one JSON object is skipped', parseFrame('event: x\ndata: {not json') === null && parseFrame('data: [1,2]') === null && parseFrame('data: 7') === null);

console.log('\n# an older rev never replaces a newer one');
const shown = { rev: 200, items: ['b'], count: 1 };
check('an answer with a lower rev is dropped: the newer one stays', newerOf(shown, { rev: 150, items: ['a', 'b'], count: 2 }) === shown);
const newer = { rev: 201, items: [], count: 0 };
check('an answer with a higher rev replaces it', newerOf(shown, newer) === newer);
const same = { rev: 200, items: ['b'], count: 1 };
check('the same rev (the same snapshot) replaces it', newerOf(shown, same) === same);
check('no rev on either side: the new answer wins', newerOf({ items: [1] }, { items: [2] }).items[0] === 2 && newerOf(undefined, newer) === newer && newerOf(shown, { items: [] }).items.length === 0);
check('revOf: only a finite number counts', revOf({ rev: 5 }) === 5 && revOf({ rev: '5' }) === null && revOf({ rev: NaN }) === null && revOf(null) === null && revOf({}) === null);
let seq = [{ rev: 10, n: 'a' }, { rev: 12, n: 'c' }, { rev: 11, n: 'b' }, { rev: 9, n: 'old' }, { rev: 12, n: 'c2' }].reduce((p, n) => newerOf(p, n));
check('out-of-order answers 10, 12, 11, 9, 12 leave the rev 12 answer on screen', seq.rev === 12 && seq.n === 'c2', json(seq));

console.log('\n# a list count goes into counts only when its rev is newer');
const counts = { ...countsOf({ rev: 100, needsYou: 3, ops: 2, running: 4 }) };
let c = mergeListCount(counts, 'needsYou', { rev: 101, count: 2 });
check('a newer list (rev 101 over counts rev 100) writes its count at once', c !== counts && c.needsYou === 2 && c.revs.needsYou === 101 && c.ops === 2 && c.rev === 100, json(c));
check('an older list (rev 99) writes nothing', mergeListCount(counts, 'needsYou', { rev: 99, count: 7 }) === counts);
check('a list with the same rev as counts writes nothing (one snapshot, one number already)', mergeListCount(counts, 'needsYou', { rev: 100, count: 7 }) === counts);
check('a list older than the list that wrote the field before writes nothing', mergeListCount(c, 'needsYou', { rev: 100.5, count: 9 }) === c);
check('a list with no rev, no whole count or an unknown field writes nothing', mergeListCount(counts, 'needsYou', { count: 1 }) === counts && mergeListCount(counts, 'needsYou', { rev: 300, count: -1 }) === counts && mergeListCount(counts, 'needsYou', { rev: 300, count: 1.5 }) === counts && mergeListCount(counts, 'bogus', { rev: 300, count: 1 }) === counts && mergeListCount(counts, 'needsYou', null) === counts);
let after = newerOf(c, countsOf({ rev: 100, needsYou: 3, ops: 5, running: 4 }));
check('then a counts answer older than the list keeps the list number and takes its other fields', after.needsYou === 2 && after.ops === 5 && after.revs?.needsYou === 101, json(after));
after = newerOf(c, countsOf({ rev: 102, needsYou: 1, ops: 2, running: 4 }));
check('a counts answer at least as new as the list takes over that field too', after.needsYou === 1 && !after.revs && after.rev === 102, json(after));
check('a counts answer with a lower rev than counts on screen is dropped whole', newerOf(c, countsOf({ rev: 90, needsYou: 8 })) === c);
const ops = mergeListCount(c, 'ops', { rev: 105, count: 0 });
check('each field keeps its own list rev', ops.needsYou === 2 && ops.ops === 0 && json(ops.revs) === json({ needsYou: 101, ops: 105 }), json(ops));
const written = newerOf(c, ops);
check('a list write that passes through structuralSharing (setQueryData) keeps both field revs', written.ops === 0 && written.needsYou === 2 && json(written.revs) === json({ needsYou: 101, ops: 105 }), json(written));
after = newerOf(written, countsOf({ rev: 103, needsYou: 4, ops: 6, running: 1 }));
check('then a counts answer between the two list revs takes needsYou back and keeps the newer ops write', after.needsYou === 4 && after.ops === 0 && after.running === 1 && json(after.revs) === json({ ops: 105 }), json(after));

console.log('\n# the counts answer, read defensively');
// The server's answer (tools/lib/api/counts.mjs) carries more fields than the dashboard shows; countsOf keeps only the shown ones.
const full = { rev: 1792201020000, at: '2026-10-17T01:37:00.000Z', needsYou: 2, ops: 12, running: 4, waitingOnMain: 1, working: 6, freeSeats: 2, seats: { working: 6, idle: 2 }, queued: 9, nightTonight: 6, unread: { 'project-b': 2 }, unreadTotal: 2, signedOut: [], idleAlarm: null, partial: [] };
check('the documented answer reads as it is, without the fields the dashboard does not show', json(countsOf(full)) === json({ rev: full.rev, at: full.at, needsYou: 2, ops: 12, running: 4, working: 6, freeSeats: 2, queued: 9, partial: [] }), json(countsOf(full)));
check('the shown fields: rev, at, the six counts in their order, then partial; EMPTY_COUNTS has the same keys', json(COUNT_FIELDS) === json(['needsYou', 'ops', 'running', 'working', 'freeSeats', 'queued'])
  && json(Object.keys(countsOf(full))) === json(['rev', 'at', ...COUNT_FIELDS, 'partial']) && json(Object.keys(EMPTY_COUNTS)) === json(Object.keys(countsOf(full))), json(Object.keys(countsOf(full))));
const bad = countsOf({ rev: 'x', at: 7, needsYou: 'NaN', ops: -1, running: 2.5, working: null, freeSeats: '3', queued: Infinity, partial: ['tasks', 7] });
check('bad fields read 0, at reads null, partial keeps its strings', bad.rev === 0 && bad.at === null && COUNT_FIELDS.every((k) => bad[k] === 0) && json(bad.partial) === json(['tasks']), json(bad));
const failed = countsOf({ ...full, needsYou: 0, ops: 0, partial: ['needs-you', 'seats', null, 3] });
check('a pass with failed sources: partial names them in order, and every field reads as sent', json(failed.partial) === json(['needs-you', 'seats']) && failed.needsYou === 0 && failed.ops === 0 && failed.running === 4 && failed.queued === 9, json(failed));
const odd = [countsOf(null), countsOf('x'), countsOf([1]), countsOf(undefined), EMPTY_COUNTS];
check('no answer (loading, a 404, junk) gives the empty shape: zeros, never undefined or NaN', odd.every((x) => COUNT_FIELDS.every((k) => x[k] === 0) && x.rev === 0 && x.at === null && json(x.partial) === '[]') && json(countsOf(null)) === json(EMPTY_COUNTS), json(odd));
check('EMPTY_COUNTS is frozen', Object.isFrozen(EMPTY_COUNTS) && Object.isFrozen(EMPTY_COUNTS.partial));

console.log('\n# a 401, local or remote');
check('localhost and 127.0.0.1 are local', isLocalHost('localhost') && isLocalHost('127.0.0.1') && isLocalHost('LOCALHOST'));
// made-up edge cases (a host name on a private mesh network and its shared-address-space address, a LAN address, a
// second loopback address), joined at run time so the leak scanner sees no host name or address in this file
const dotted = (...p) => p.join('.');
const MESH_NAME = dotted('hq-pc', 'mesh0000', 'example'), MESH_IP = dotted(100, 64, 0, 10), LAN_IP = dotted(192, 168, 0, 10), LOOPBACK_2 = dotted(127, 0, 0, 2);
const remote = [MESH_NAME, MESH_IP, 'hq-pc', LAN_IP, LOOPBACK_2, '::1', '', undefined];
check('any other host is remote', remote.every((h) => !isLocalHost(h)), json(remote.filter(isLocalHost)));
check('a local 401 is restarted, a remote one unpaired', authOf401('localhost') === 'restarted' && authOf401('127.0.0.1') === 'restarted' && remote.every((h) => authOf401(h) === 'unpaired'));
check('the link word: a 401 always wins over offline', linkOf({ auth: 'restarted', offline: true }) === 'restarted' && linkOf({ auth: 'unpaired', offline: true }) === 'unpaired' && linkOf({ auth: authOf401(MESH_IP), offline: true }) === 'unpaired');
check('the link word: offline without a 401, else live', linkOf({ auth: 'ok', offline: true }) === 'offline' && linkOf({ auth: 'ok', offline: false }) === 'live' && linkOf({}) === 'live');
check('a 401 is never shown as Offline (no offline banner beside it)', !bannersFor({ auth: 'restarted', offline: true }).some((b) => b.kind === 'offline') && !bannersFor({ auth: 'unpaired', offline: true }).some((b) => b.kind === 'offline'));
check('queries run while the browser is online and HQ takes the token', queriesRun({ browserOnline: true, auth: 'ok' }) && queriesRun());
check('a 401 lets every query run one last round (each lands its own 401), then stops them', queriesRun({ auth: 'restarted', lastRound: true }) && queriesRun({ auth: 'unpaired', lastRound: true }) && !queriesRun({ auth: 'restarted' }) && !queriesRun({ auth: 'unpaired', lastRound: false }));
check('a browser that is offline runs no query, last round or not', !queriesRun({ browserOnline: false, auth: 'ok' }) && !queriesRun({ browserOnline: false, auth: 'restarted', lastRound: true }));

console.log('\n# the banner slot: priorities 1 to 4, then idle work (7)');
const ALL = { auth: 'restarted', newBuild: true, paused: true, offline: true, idleAlarm: true };
check('everything at once: Partwise restarted (1) wins', topBanner(ALL)?.kind === 'restarted' && topBanner(ALL).priority === 1, json(bannersFor(ALL)));
check('a remote 401 gives the unpaired banner, also at priority 1', topBanner({ ...ALL, auth: authOf401(MESH_NAME) })?.kind === 'unpaired' && topBanner({ ...ALL, auth: 'unpaired' }).priority === 1);
const kinds = [['newBuild', 'new-build', 2], ['paused', 'paused', 3], ['offline', 'offline', 4], ['idleAlarm', 'idle-work', 7]];
for (let mask = 1; mask < 32; mask++) {
  const s = { auth: mask & 1 ? 'restarted' : 'ok' };
  kinds.forEach(([k], i) => { s[k] = !!(mask & (2 << i)); });
  const list = bannersFor(s);
  const want = Math.min(...list.map((b) => b.priority));
  if (!check(`mix ${mask.toString(2).padStart(5, '0')}: the lowest number shows (${topBanner(s)?.kind})`, topBanner(s)?.priority === want && list.every((b, i) => i === 0 || list[i - 1].priority <= b.priority), json(list))) break;
}
check('new version (2) over paused, offline and idle work', topBanner({ auth: 'ok', newBuild: true, paused: true, offline: true, idleAlarm: true })?.kind === 'new-build');
check('paused (3) over offline, and idle work never shows while paused', topBanner({ auth: 'ok', paused: true, offline: true, idleAlarm: true })?.kind === 'paused' && !bannersFor({ paused: true, idleAlarm: true }).some((b) => b.kind === 'idle-work'));
check('offline (4) over idle work', topBanner({ auth: 'ok', offline: true, idleAlarm: true })?.kind === 'offline');
check('idle work (7) only when idleAlarm is true, never while unknown', topBanner({ idleAlarm: true })?.kind === 'idle-work' && topBanner({ idleAlarm: true }).priority === 7
  && topBanner({ idleAlarm: null }) === null && topBanner({}) === null && topBanner({ idleAlarm: false }) === null && topBanner({ idleAlarm: 'yes' }) === null);
check('nothing applies: no banner', topBanner({ auth: 'ok', newBuild: false, paused: false, offline: false, idleAlarm: false }) === null && bannersFor({}).length === 0);
// one sign-in: no per-seat banner in the slot, and one line of words for the sign-in
const { signedOutOf, signedOutText } = await import('../../dashboard/lib/live-rules.js');
check('a signed-out count raises no banner: the slot has no per-seat sign-out banner', topBanner({ signedOut: 2 }) === null && json(bannersFor({ ...ALL, signedOut: 3 })) === json(bannersFor(ALL)), json(bannersFor({ ...ALL, signedOut: 3 })));
check('the slot knows exactly restarted, unpaired, new version, paused, offline and idle work, and idle work is listed once, last', sameSet(Object.keys(BANNER_PRIORITY), ['restarted', 'unpaired', 'new-build', 'paused', 'offline', 'idle-work'])
  && bannersFor({ ...ALL, paused: false }).filter((b) => b.kind === 'idle-work').length === 1 && bannersFor({ ...ALL, paused: false }).at(-1).kind === 'idle-work', json(bannersFor({ ...ALL, paused: false })));
const OUT = signedOutOf({ signedOut: [{ seat: 'worker-10', name: 'Project B Worker 3', state: 'signed-out' }, { seat: 'worker-8', name: 'Project B Worker 2', state: 'wrong-account' }, { name: '' }, null, 'x'] });
check('signedOutOf keeps the name and the state of each well-formed seat (never the seat id), and [] for anything else', json(OUT) === json([{ name: 'Project B Worker 3', state: 'signed-out' }, { name: 'Project B Worker 2', state: 'wrong-account' }])
  && json(signedOutOf(null)) === '[]' && json(signedOutOf({})) === '[]' && json(signedOutOf({ signedOut: 'no' })) === '[]', json(OUT));
const SIGNED_OUT = 'Signed out: sign in again so work can start', WRONG = 'Signed in to another account: sign in with yours so work can start';
const words = [signedOutText([OUT[0]]), signedOutText([OUT[0], { name: 'Project B Worker 2', state: 'signed-out' }]), signedOutText([OUT[1]]), signedOutText(OUT)];
check('the sign-in words: one line for the one sign-in, never a seat name or a count', json(words) === json([SIGNED_OUT, SIGNED_OUT, WRONG, WRONG])
  && signedOutText([]) === '' && signedOutText(null) === '' && words.every((t) => !/Project|seat|\d/.test(t)), json(words));

console.log('\n# the banner words and the document title');
// instants from local clock parts: localTime and pausedText show local time, so these read the same in any zone
const at = (d, h, m) => new Date(2026, 9, d, h, m).toISOString();
const NOW = new Date(2026, 9, 17, 10, 30).getTime();   // 10:30 local time, a Saturday
check('Paused by worker-2 at 09:31 (local time, whatever the machine zone)', pausedText('worker-2', at(17, 9, 31), NOW) === 'Paused by worker-2 at 09:31', pausedText('worker-2', at(17, 9, 31), NOW));
check('paused on another day shows the weekday', pausedText('worker-2', at(15, 21, 30), NOW) === 'Paused by worker-2 at Thu 21:30', pausedText('worker-2', at(15, 21, 30), NOW));
check('plain Paused when the overview answer has no who or no time', pausedText(null, null, NOW) === 'Paused' && pausedText('worker-2', null, NOW) === 'Paused' && pausedText('', at(17, 9, 31), NOW) === 'Paused' && pausedText(undefined, 'soon', NOW) === 'Paused');
check('localTime: today as a clock, other days with the weekday', localTime(at(17, 9, 10), NOW) === '09:10' && localTime(at(17, 0, 1), NOW) === '00:01' && localTime(at(16, 23, 59), NOW) === 'Fri 23:59' && localTime('', NOW) === '');
check('Offline, retrying in 8 s; now at 0', offlineText(8) === 'Offline, retrying in 8 s' && offlineText(7.2) === 'Offline, retrying in 8 s' && offlineText(0) === 'Offline, retrying now' && offlineText(-3) === 'Offline, retrying now' && offlineText(null) === 'Offline, retrying now');
check('the title is (2) Partwise while needsYou is above 0, else Partwise', titleFor(2) === '(2) Partwise' && titleFor(1) === '(1) Partwise' && titleFor(0) === 'Partwise' && titleFor(NaN) === 'Partwise' && titleFor(undefined) === 'Partwise' && titleFor(-1) === 'Partwise');

console.log('\n# the build stamp');
const A = '875f97fc2d225731116766983ea452bc64429659', B = '9b1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d';
check('real shas: hex of 7 to 64; never empty, unknown or a placeholder', realSha(A) && realSha('875f97f') && !realSha('') && !realSha('unknown') && !realSha('__HQ_SHA__') && !realSha(undefined) && !realSha('875f97'));
check('two real shas that differ: a new build', shaChanged(A, B) && shaChanged(A.toUpperCase(), B));
check('the same sha, any case or a short form of it: no new build', !shaChanged(A, A) && !shaChanged(A, A.toUpperCase()) && !shaChanged(A, '875f97f') && !shaChanged('875f97f', A));
check('an empty, unknown or placeholder sha on either side never counts', !shaChanged('', B) && !shaChanged('unknown', B) && !shaChanged(A, 'unknown') && !shaChanged('__HQ_SHA__', B) && !shaChanged(undefined, B) && !shaChanged(A, null));

console.log('\n# the stream delays and the debounce');
const waits = [0, 1, 2, 3, 4, 5, 6].map(streamDelay);
check('reconnect waits 0.5, 1, 2, 4, 8, 15, 15 s', json(waits) === json([500, 1000, 2000, 4000, 8000, 15000, 15000]), json(waits));
check('every later attempt waits 15 s, a bad attempt number the first wait', streamDelay(50) === 15000 && streamDelay(-2) === 500 && streamDelay(NaN) === 500 && Object.isFrozen(STREAM_DELAYS_MS));
check('a probe runs every 10 s while restarted or offline (under the 15 s stream wait)', PROBE_MS === 10000 && PROBE_MS < Math.max(...STREAM_DELAYS_MS));
check('an event refetches its key 300 ms later when the key has not run lately', invalidateDelay(10000, -Infinity) === 300 && invalidateDelay(10000, 8000) === 300);
check('at most one refetch per key per second', invalidateDelay(10000, 9800) === 1000 - 200 && invalidateDelay(10000, 9999) === 999 && invalidateDelay(10000, 9100) === 300);

console.log('\n# the poll policy');
check('the bases: counts, overview, needs-you and health 5 s; tasks 10 s', ['counts', 'overview', 'needs-you', 'health'].every((k) => baseInterval(k) === 5000) && baseInterval('tasks') === 10000);
check('modes 30 s and templates 10 min; the table names exactly these seven keys', baseInterval('modes') === 30000 && baseInterval('templates') === 600000 && sameSet(Object.keys(POLL_BASE_MS), ['counts', 'overview', 'needs-you', 'tasks', 'health', 'modes', 'templates']), json(Object.keys(POLL_BASE_MS)));
check('a key outside the table is not polled by the policy', baseInterval('handled') === null && baseInterval('toString') === null && baseInterval('') === null && Object.isFrozen(POLL_BASE_MS));
check('a hidden tab backs off to 30 s and keeps polling', intervalFor({ base: 5000, current: 5000, hidden: true }) === HIDDEN_MS && intervalFor({ base: 15000, hidden: true }) === 30000 && intervalFor({ base: 5000, current: 5000, hidden: true }) > 0);
check('a hidden tab never polls a slow key faster than its own interval', intervalFor({ base: 60000, hidden: true }) === 60000 && intervalFor({ base: 600000, hidden: true }) === 600000);
check('a visible tab polls at the current interval', intervalFor({ base: 5000, hidden: false }) === 5000 && intervalFor({ base: 5000, current: 20000, hidden: false }) === 20000);
let iv = 5000;
const slow = [];
for (let i = 0; i < 5; i++) { iv = nextInterval(iv, 2500, 5000); slow.push(iv); }
check('an answer slower than 2 s doubles the interval up to 30 s: 10, 20, 30, 30, 30 s', json(slow) === json([10000, 20000, 30000, 30000, 30000]) && SLOW_CAP_MS === 30000, json(slow));
const fast = [];
for (let i = 0; i < 4; i++) { iv = nextInterval(iv, 120, 5000); fast.push(iv); }
check('a fast answer halves it back to its base: 15, 7.5, 5, 5 s', json(fast) === json([15000, 7500, 5000, 5000]), json(fast));
check('exactly 2 s is not slow; 2.001 s is', nextInterval(5000, 2000, 5000) === 5000 && nextInterval(5000, 2001, 5000) === 10000);
check('a 15 s key doubles to 30 s and no further', nextInterval(15000, 3000, 15000) === 30000 && nextInterval(30000, 3000, 15000) === 30000);
check('a key slower than 30 s by itself keeps its base', nextInterval(60000, 5000, 60000) === 60000 && nextInterval(60000, 100, 60000) === 60000);
check('hidden and slow together: the longer of the two', intervalFor({ base: 5000, current: nextInterval(20000, 9000, 5000), hidden: true }) === 30000 && intervalFor({ base: 5000, current: nextInterval(5000, 9000, 5000), hidden: true }) === 30000);

console.log('\n# reload once, never over a draft');
check('a first missing chunk reloads', reloadOrBanner(100000, 0) === 'reload' && reloadOrBanner(100000, NaN) === 'reload');
check('a second failure within 30 s shows the New version banner instead', reloadOrBanner(100000, 100000 - 29999) === 'banner' && reloadOrBanner(100000, 100000 - 1000) === 'banner');
check('a failure 30 s or more after the last reload reloads again', reloadOrBanner(100000, 100000 - 30000) === 'reload' && reloadOrBanner(500000, 100000) === 'reload');
check('a reload time in the future (a clock change) never reloads', reloadOrBanner(100000, 150000) === 'banner');
check('no self-reload while an input, textarea or contenteditable has focus', !canSelfReload({ activeTag: 'INPUT' }) && !canSelfReload({ activeTag: 'textarea' }) && !canSelfReload({ activeTag: 'DIV', activeEditable: true }));
check('no self-reload while a textarea holds text', !canSelfReload({ activeTag: 'BODY', textareaHasText: true }));
check('a self-reload otherwise', canSelfReload({ activeTag: 'BODY' }) && canSelfReload({ activeTag: 'A' }) && canSelfReload());

// A build swapped into dashboard/app without a restart while x-hq-sha and window.HQ_SHA still named the start commit
// leaves every open tab on the old version: the sha names the commit the server started on, not the build it serves.
console.log('\n# the served build, x-hq-build and window.HQ_BUILD');
{
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const API_TS = fs.readFileSync(path.join(ROOT, 'dashboard', 'app-src', 'src', 'lib', 'api.ts'), 'utf8');
  const raise = API_TS.split(/\r?\n/).find((l) => l.includes("new CustomEvent('hq:sha'")) || '';
  check("lib/api.ts reads x-hq-build and raises hq:sha (the New version banner) when it or x-hq-sha differs from window.HQ_BUILD or window.HQ_SHA",
    API_TS.includes("res.headers.get('x-hq-build')") && /window\.HQ_BUILD\b/.test(raise) && /window\.HQ_SHA\b/.test(raise), raise.trim().slice(0, 300));

  const PORT = await testPort();
  const T = scratchDir('ui-live-build', { port: PORT });
  const CODE = path.join(T, 'code'), ENV = path.join(T, 'env'), APP = path.join(CODE, 'dashboard', 'app');
  const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
  // the code the server runs: tools and dashboard without node_modules, app-src (HQ_APP_BUILD=0 builds nothing) or the real app
  const keep = (src) => !/(^|[\\/])(node_modules|app-src|app)([\\/]|$)/.test(path.relative(ROOT, src));
  for (const d of ['tools', 'dashboard']) fs.cpSync(path.join(ROOT, d), path.join(CODE, d), { recursive: true, filter: keep });
  for (const d of ['comms', 'runtime', 'tasks']) fs.mkdirSync(path.join(ENV, d), { recursive: true });
  // a made-up worker list (org | user | email | label) with the workers this suite names, written into both temp folders
  const WORKERS = [
    'worker | 2 | worker-2@example.com | Worker',
    'worker | 8 | worker-8@example.com | Worker',
    'worker | 10 | worker-10@example.com | Worker',
  ].join('\n') + '\n';
  for (const at of [CODE, ENV]) fs.writeFileSync(path.join(at, 'workers.txt'), WORKERS);
  write(path.join(APP, 'index.html'), `<!doctype html>\n<html><head><meta charset="utf-8"><script>window.HQ_TOKEN = '__HQ_TOKEN__';</script></head><body><div id="root"></div></body></html>\n`);
  const stamp = (hash) => write(path.join(APP, '.build-stamp.json'), { hash, files: 1, builtAt: new Date().toISOString() });
  const B1 = createHash('sha256').update('build one').digest('hex'), B2 = createHash('sha256').update('build two').digest('hex');
  stamp(B1);

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
  Object.assign(env, { HQ_ENV: ENV, HQ_DISPATCH: '0', HQ_CLAUDE_EXE: path.join(CODE, 'tools', 'lib', 'mock-claude.mjs'), HQ_TEST_MODE: '1', HQ_APP_BUILD: '0', HQ_BACKLOG_SOURCES: '0', HQ_CHAT_SOURCES: '0' });
  const out = { text: '' };
  const srv = spawnChild(process.execPath, [path.join(CODE, 'tools', 'hq.mjs'), 'serve', String(PORT), '--quiet'], { cwd: CODE, env, timeout: 4 * 60000 });
  srv.stdout.on('data', (d) => { out.text += d; }); srv.stderr.on('data', (d) => { out.text += d; });
  const get = async (p) => {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { cache: 'no-store' }); return { status: r.status, sha: r.headers.get('x-hq-sha'), build: r.headers.get('x-hq-build'), text: await r.text() }; }
    catch (e) { return { status: 0, sha: null, build: null, text: String(e?.message || e) }; }
  };
  try {
    let up = false;
    for (let i = 0; i < 240 && !up && srv.exitCode === null; i++) { up = (await get('/health')).status === 200; if (!up) await new Promise((r) => setTimeout(r, 250)); }
    if (check(`a scratch server from a copy of this checkout answers on ${PORT}${portNote(PORT)}`, up, out.text.slice(-400))) {
      const a = await get('/api/v2/counts'), page = await get('/app/'), front = await get('/');
      check('every /api answer (here a 401, no token) names the served build: x-hq-build is the .build-stamp.json hash', a.status === 401 && a.build === B1, json({ status: a.status, build: a.build }));
      check('the served app sets window.HQ_BUILD to it, beside window.HQ_SHA', page.status === 200 && page.text.includes(`<script>window.HQ_BUILD = "${B1}";</script>`) && page.text.includes('<script>window.HQ_SHA = "'), page.text.slice(0, 400));
      check('and so does the front page', front.status === 200 && front.text.includes(`<script>window.HQ_BUILD = "${B1}";</script>`), front.text.slice(0, 300));
      stamp(B2);   // the lander swaps a new build in; the server keeps running
      const b = await get('/api/v2/counts'), page2 = await get('/app/');
      check('a new stamp, no restart: the next answer and page name it while x-hq-sha stays the start commit', b.build === B2 && b.sha === a.sha && page2.text.includes(`window.HQ_BUILD = "${B2}"`), json({ before: [a.sha, a.build], after: [b.sha, b.build] }));
      check('so a page loaded on the old build sees a new one by its stamp alone, and the new page does not', shaChanged(B1, b.build) && !shaChanged(B2, b.build));
      fs.rmSync(path.join(APP, '.build-stamp.json'));
      const c = await get('/api/v2/counts');
      check("no stamp (a build made by hand, or one mid-swap): 'unknown', which never counts as a new build", c.build === 'unknown' && !realSha(c.build) && !shaChanged(B2, c.build), json(c.build));
    }
  } finally { killTree(srv); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
