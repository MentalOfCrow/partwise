#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Streamer mode, the swap core and the words route: dashboard/lib/streamer.js (createStreamer, ENUM_FIELDS, isKeptValue,
// isPlainValue), the gate both clients use (dashboard/lib/api.js streamerGate) and tools/lib/api/streamer.mjs (buildWords
// and handleApi, called in this process with made-up requests and responses). No server, no port, no browser, nothing
// paid. A scratch state folder of its own (HQ_ENV; HQ_REAL_ENV is this worktree; HQ and every other HQ_ variable dropped
// before any import). The fixtures in tests/fixtures/streamer/ hold invented values only; the folder paths, the link, the
// IPv4 address and the key-shaped plant are built here from pieces at run time. This file never prints a planted value:
// a failure names its list and index.
// Proves:
//   1  every planted worker, persona, org, project, owner, email, host and path value (and unknown ones no list names)
//      is gone from swapAnswer and swapText output, case-insensitive, and from snapshot(); also inside file names and
//      dotted tokens (quillpine-zephra.md reads Run slot 1.md, never Org A-zephra.md)
//   2  workers read Run slot 1 to Run slot 10, orgs Org A and Org B, personas Role A to Role E, projects Project A to Project
//      E, the owner Owner and every email "email hidden"; no label reads Seat or Worker
//   3  every number, boolean and null, and every duration, timestamp, verdict, status, landing state and money figure is
//      unchanged; every other string is exactly one neutral label, so unknown free text gets a neutral label; a known
//      word wins over an enum list; a Needs you row keeps its section (opsSectionOf), so a guard hold stays a guard denial
//   4  labels are stable across two calls, survive snapshot and restore, and reset starts over; a second pass changes
//      nothing; the input is never changed; snapshot() leaves known words out and salts its hashes per instance, and a
//      restore onto a changed word list never gives two values one label; a snapshot saved while workers read Worker N
//      is refused whole and changes nothing, so the page starts with new labels
//   5  the module's contract: createStreamer (label, swapAnswer, swapText, snapshot, restore, reset), ENUM_FIELDS,
//      isKeptValue and isPlainValue, no imports at all (so no node: import), no DOM or network
//   6  no file this part owns has an em or en dash
//   7  plain words (the app's own words stay, a line of them shows with its known words swapped), alias groups and their
//      order, the flat-list fallback
//   8  the gate: on only with hq-streamer = on; it refuses every write, swaps answers, errors and events, keeps task ids
//      (so #/tasks/<id> links work), never swaps the words route's own answer, loads the words once and keeps the labels
//      in the session store only; off it changes nothing; with no words it still hides every name
//   9  the words route: buildWords lists exactly the config's project ids, names and folder names, the project folders,
//      the projects root, the state folder, the home folder, the user folder name and the display name (no worker, org,
//      persona, host, email or HQ word; the default "you" and words under 4 characters left out); handleApi answers only
//      loopback clients (by the socket address, never a header): 403 with no words to any other, 405 to a write, false
//      for any other path; tools/hq.mjs mounts it
//   node tests/ui/streamer-swap.mjs [--keep]
// Exit code 1 on any FAIL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const LIVE = [process.env.HQ_ENV, process.env.HQ ? path.join(path.dirname(process.env.HQ), '..') : null].filter(Boolean);
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'streamer-swap-'));
const ENV = path.join(SCRATCH, 'state');
if ([...LIVE, ROOT].some((e) => samePath(e, ENV))) { console.log('FAIL  the scratch state folder is a real one'); process.exit(1); }
// the CLI's own variables (its config folder variable too) and the HQ and mock seams are dropped
const DROP = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i;
for (const k of Object.keys(process.env)) if (DROP.test(k)) delete process.env[k];
process.env.HQ_ENV = ENV;
process.env.HQ_REAL_ENV = ROOT;
fs.mkdirSync(ENV, { recursive: true });

let pass = 0, fail = 0;
/** @type {{ where: string, v: string }[]} every planted value, longest first, so a failure line can name it instead */
let PLANTED = [];
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hide = (text) => PLANTED.reduce((t, p) => t.replace(new RegExp(escRe(p.v), 'gi'), `<${p.where}>`), String(text)).replace(/[^ -~]/g, '?');
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${hide(name)}${!ok && detail ? `  (${hide(detail).slice(0, 500)})` : ''}`);
  return ok;
}

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
try {
  const CFG = await mod('tools/lib/config.mjs');
  if (!samePath(CFG.ENV, ENV) || !CFG.IS_SCRATCH) throw new Error('the modules read another state folder, not the scratch one');
  const SM = await mod('dashboard/lib/streamer.js');
  const API = await mod('dashboard/lib/api.js');
  const { MODE_IDS } = await mod('dashboard/lib/vm/modes.js');
  const { opsSectionOf } = await mod('dashboard/lib/vm/inbox.js');
  const R = await mod('tools/lib/api/streamer.mjs');
  const { createStreamer, ENUM_FIELDS, isKeptValue, isPlainValue, PLAIN_WORDS, EMAIL_LABEL, OWNER_LABEL } = SM;

  // ---------- the fixtures, with the shaped values built here ----------
  const FIX = path.join(ROOT, 'tests', 'fixtures', 'streamer');
  const DRIVE_C = ['C', ':'].join('');
  const FILL = {
    winhome: [DRIVE_C, 'Users', 'twren'].join('\\'),
    posixhome: ['', 'home', 'twren'].join('/'),
    drive: ['E', ':'].join(''),
    scheme: ['https', '//'].join(':'),
    ip: ['203', '0', '113', '7'].join('.'),
  };
  const fill = (v) => (typeof v === 'string' ? v.replace(/\{(winhome|posixhome|drive|scheme|ip)\}/g, (_, k) => FILL[k])
    : Array.isArray(v) ? v.map(fill) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
  const load = (name) => fill(JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8')));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const words = load('words.json');
  delete words._note;
  const tasks = load('tasks.json');
  delete tasks._note;
  const ui = load('ui-text.json');

  // the key-shaped plant, built from pieces so no file holds it whole
  const fakeKey = ['qx', 'demo', ['Zq', 'Zq', '0193', 'Lm', 'Lm', 'Lm'].join('') + String(7 * 11 * 13)].join('_');
  tasks.detail.hint = fakeKey;
  // a seat list style answer, built from the words so the fixture holds each worker once: the 10 known workers and
  // one id no list names, maps keyed by worker id (eta.seats) and org id (spend.orgs), keys that are emails (readBy), and
  // the key-shaped plant in a note
  const STATES = ['working', 'idle', 'paused', 'resting', 'working', 'off', 'interactive', 'idle', 'reserved', 'working', 'idle'];
  const workersAnswer = {
    seats: [...words.workers, 'marrowfen-relief'].map((w, i) => ({
      seat: w, org: w.split('-')[0], persona: i < 10 ? w.split('-')[1] : 'zephra', state: STATES[i],
      task: i < 2 ? tasks.detail.id : null, part: i < 2 ? i + 1 : null, partTitle: i === 0 ? tasks.detail.parts[1].title : null,
      lastActivity: '2026-01-07T18:41:09.000Z', since: 'Sat 21:30 UTC', workedText: '3 h 10 min', guardPause: null,
    })),
    eta: { seats: { [words.workers[0]]: { etaAt: '2026-01-07T20:10:00.000Z', left: '2 d 5 h' }, [words.workers[6]]: { etaAt: '2026-01-07T21:00:00.000Z', left: '45 min' } } },
    spend: { orgs: { [words.orgs[0].toLowerCase()]: { usd: 4.1, capUsd: 20 }, [words.orgs[1].toLowerCase()]: { usd: 0.85, capUsd: 20 } } },
    readBy: { [words.emails[0]]: '2026-01-07T18:00:00.000Z', [words.emails[1]]: '2026-01-07T18:05:00.000Z' },
    note: `key ${fakeKey} on file`,
  };
  const answers = { workers: workersAnswer, tasks };

  // what must never show: every list of words, plus values no list names (an unknown worker id, a user folder name, the
  // parts of an unknown path, a host's inner name, an IPv4 address) and the key-shaped plant
  const LISTS = ['workers', 'personas', 'orgs', 'projects', 'owner', 'emails', 'hosts', 'paths'];
  const planted = [];
  for (const name of LISTS) (words[name] || []).forEach((v, i) => planted.push({ where: `${name}[${i}]`, v }));
  ['quillpine-relief', 'marrowfen-relief', 'Night Owl', 'twren', 'Work Bench', 'Quill Studio', 'mesh0f3c', 'Builds', FILL.ip]
    .forEach((v, i) => planted.push({ where: `unlisted[${i}]`, v }));
  planted.push({ where: 'key-shaped plant', v: fakeKey });
  PLANTED = [...planted].sort((a, b) => b.v.length - a.v.length);

  // every key and string in a value, one per line, lowercased
  const strings = (v, out = []) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
    return out;
  };
  const leaks = (v) => { const hay = strings(v).join('\n').toLowerCase(); return planted.filter((p) => hay.includes(p.v.toLowerCase())).map((p) => p.where); };

  const LABEL_RE = /^(?:Run slot \d+|Org [A-Z]+|Role [A-Z]+|Project [A-Z]+|Task \d+|host-\d+|folder-\d+|link-\d+|Text \d+|Owner|email hidden)$/;
  const before = clone(answers);
  const s = createStreamer({ words });
  const out = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, s.swapAnswer(v)]));

  check('the fixtures load with every shaped value built (no placeholder left)', !/\{(?:winhome|posixhome|drive|scheme|ip)\}/.test(JSON.stringify([words, tasks, ui])));

  // ---------- 5: the contract ----------
  console.log('# 5 the module contract (dashboard/lib/streamer.js)');
  const SRC = fs.readFileSync(path.join(ROOT, 'dashboard', 'lib', 'streamer.js'), 'utf8');
  const code = SRC.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*\*)/.test(l)).join('\n');
  check('5: createStreamer, isKeptValue and isPlainValue are functions', [createStreamer, isKeptValue, isPlainValue].every((f) => typeof f === 'function'));
  check('5: the streamer has label, swapAnswer, swapText, snapshot, restore and reset', ['label', 'swapAnswer', 'swapText', 'snapshot', 'restore', 'reset'].every((k) => typeof s[k] === 'function'));
  check('5: the fixed labels are Owner and "email hidden", and no other fixed label is exported', OWNER_LABEL === 'Owner' && EMAIL_LABEL === 'email hidden' && Object.keys(SM).filter((k) => /_LABEL$/.test(k)).sort().join() === 'EMAIL_LABEL,OWNER_LABEL', Object.keys(SM).join(', '));
  check('5: ENUM_FIELDS has status, verdict, mode and kind, each a non-empty list of strings', ['status', 'verdict', 'mode', 'kind'].every((k) => Array.isArray(ENUM_FIELDS[k]) && ENUM_FIELDS[k].length > 0 && ENUM_FIELDS[k].every((x) => typeof x === 'string')));
  check('5: ENUM_FIELDS is frozen, lists too', Object.isFrozen(ENUM_FIELDS) && Object.values(ENUM_FIELDS).every((l) => Object.isFrozen(l)));
  check('5: ENUM_FIELDS.mode holds every mode id of vm/modes.js and the task modes fleet and direct', [...MODE_IDS, 'fleet', 'direct'].every((m) => ENUM_FIELDS.mode.includes(m)));
  check('5: ENUM_FIELDS.verdict holds the critic verdicts (pass, revise, fail)', ['pass', 'revise', 'fail'].every((v) => ENUM_FIELDS.verdict.includes(v)));
  check('5: ENUM_FIELDS.status holds the task statuses the Tasks page words', ['planning', 'running', 'reviewing', 'needs_input', 'waiting', 'queued', 'paused', 'summarizing', 'done', 'failed', 'cancelled', 'held', 'landing'].every((v) => ENUM_FIELDS.status.includes(v)));
  check('5: ENUM_FIELDS.state holds the merge queue states and the landing states', ['queued', 'waiting-critic', 'checking', 'trial', 'landing', 'bounced', 'held', 'landed', 'failed', 'dropped'].every((v) => ENUM_FIELDS.state.includes(v)));
  check('5: ENUM_FIELDS.kind holds the Needs you, Ops and merge queue kinds the views compare', ['question', 'go-live', 'stall', 'flag', 'board', 'decision', 'terminal', 'land-failed', 'land-held', 'guard-denial', 'work', 'critic', 'product', 'night', 'hq-docs', 'hq-code'].every((v) => ENUM_FIELDS.kind.includes(v)));
  check('5: ENUM_FIELDS.source holds permission_denials (a guard hold)', ENUM_FIELDS.source.includes('permission_denials'));
  check('5: no import or require at all (so no node: import)', !/^\s*import\s/m.test(code) && !/\bimport\s*\(/.test(code) && !/\brequire\s*\(/.test(code) && !/['"]node:/.test(code));
  check('5: no DOM and no network (document, window, fetch, XMLHttpRequest, WebSocket)', !/\b(?:document|window|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b|\bfetch\s*\(/.test(code));

  // ---------- 1: nothing planted reaches the output ----------
  console.log('# 1 no planted value reaches the output');
  const inInput = leaks([answers, ui.lines.map((l) => l.text)]);
  check(`1: control: all ${planted.length} planted values are in the raw fixtures, so the leak check can fail`, inInput.length === planted.length, `${planted.length - inInput.length} not planted`);
  for (const [name, v] of Object.entries(out)) {
    const hit = leaks(v);
    check(`1: swapAnswer(${name}) shows none of the ${planted.length} planted values`, hit.length === 0, hit.join(', '));
  }
  const texts = ui.lines.map((l) => s.swapText(l.text));
  check(`1: swapText shows none of the planted values in ${texts.length} UI lines`, leaks(texts).length === 0, leaks(texts).join(', '));
  for (const [name, list] of [['workers', words.workers], ['emails', words.emails], ['hosts', words.hosts], ['paths', words.paths]]) {
    const got = list.map((w) => s.swapText(`see ${w} now`));
    check(`1: swapText swaps each of the ${list.length} ${name} on its own`, leaks(got).length === 0 && got.every((g) => /^see .+ now$/.test(g)), leaks(got).join(', '));
  }
  // a shorter known word must never cut into a worker-named file (quillpine-zephra.md must not read "Org A-zephra.md")
  const allWords = LISTS.flatMap((name) => (words[name] || []).map((w, i) => ({ where: `${name}[${i}]`, w })));
  const fileForms = allWords.flatMap(({ w }) => ui.fileNames.map((f) => s.swapText(f.split('{w}').join(w))));
  check(`1: swapText hides every planted word inside ${ui.fileNames.length} file name and dotted forms (${fileForms.length} strings)`, leaks(fileForms).length === 0, leaks(fileForms).join(', '));
  const workerFiles = words.workers.map((w) => s.swapText(`${w}.md`));
  check('1: a worker-named file reads as that worker (Run slot N.md), not its org and persona', workerFiles.every((x, i) => x === `Run slot ${i + 1}.md`), workerFiles.filter((x, i) => x !== `Run slot ${i + 1}.md`).join(' | '));
  const zw = { workers: ['acme-zoral'], personas: ['zoral'], orgs: ['acme'], owner: ['Zoral'] };
  const sz = createStreamer({ words: zw });
  const zOut = ['see acme-zoral.md', 'notes\\acme-zoral.md', 'acme-zoral.md and zoral.md', 'Zoral wrote acme-zoral.log'].map((t) => sz.swapText(t));
  check('1: a persona that is also the owner\'s name: "see acme-zoral.md" reads "see Run slot 1.md" and no word shows', zOut[0] === 'see Run slot 1.md' && !/acme|zoral/i.test(zOut.join('\n')), zOut.join(' | '));
  const snap = s.snapshot();
  check('1: snapshot() holds no planted value (hashes only)', leaks(snap).length === 0, leaks(snap).join(', '));
  const knownLabels = new Set(allWords.map(({ w }) => s.label('text', w)));
  const snapLabels = Object.values(snap.tables).flat().map((r) => r[1]);
  check('1: snapshot() leaves every known word out (no Run slot 1 to 10, Org, Role or known Project label in it)', snapLabels.length > 0 && snapLabels.every((l) => !knownLabels.has(l)), snapLabels.filter((l) => knownLabels.has(l)).join(', '));
  check('1: snapshot() keeps first-seen values (the two unknown workers as Run slot 11 and up)', snap.tables.worker.length === 2 && snap.tables.worker.every((r) => Number(r[1].slice(9)) > 10), JSON.stringify(snap.tables.worker.map((r) => r[1])));
  check('1: snapshot() is JSON-safe', same(JSON.parse(JSON.stringify(snap)), snap));

  // ---------- 2: the labels ----------
  console.log('# 2 workers, orgs, personas, projects, the owner and emails');
  const rows = out.workers.seats;
  check('2: the 10 workers read Run slot 1 to Run slot 10 in order', same(rows.slice(0, 10).map((x) => x.seat), Array.from({ length: 10 }, (_, i) => `Run slot ${i + 1}`)), rows.map((x) => x.seat).join(', '));
  check('2: label("worker", ...) gives Run slot 1 to Run slot 10 by the order of opts.words, and label("seat", ...) the same', words.workers.every((w, i) => s.label('worker', w) === `Run slot ${i + 1}` && s.label('seat', w) === `Run slot ${i + 1}`));
  check('2: orgs read Org A and Org B', same(rows.slice(0, 10).map((x) => x.org), [...Array(5).fill('Org A'), ...Array(5).fill('Org B')]));
  check('2: personas read Role A to Role E', same([...new Set(rows.map((x) => x.persona))], ['Role A', 'Role B', 'Role C', 'Role D', 'Role E']));
  check('2: projects read Project A to Project E in list order', words.projects.every((w, i) => s.label('project', w) === `Project ${'ABCDE'[i]}`) && out.tasks.tasks[0].project === 'Project A' && out.tasks.tasks[1].project === 'Project E');
  check('2: hosts read host-1 to host-3, paths folder-1 to folder-3', words.hosts.every((w, i) => s.label('host', w) === `host-${i + 1}`) && words.paths.every((w, i) => s.label('path', w) === `folder-${i + 1}`));
  check('2: the owner reads Owner everywhere, also under an owner key (a known word wins over the worker hint)', words.owner.every((w) => s.label('owner', w) === OWNER_LABEL) && s.swapText('ask twrenfield') === 'ask Owner' && s.swapAnswer({ owner: 'Tobias Wrenfield' }).owner === OWNER_LABEL);
  check("2: a part's owner key holding a worker id reads a worker label (Run slot N)", /^Run slot \d+$/.test(out.tasks.detail.parts[0].owner) && out.tasks.detail.parts[0].owner === s.label('worker', 'quillpine-kolbe'));
  check('2: every email is hidden as "email hidden" (no blur box)', words.emails.every((w) => s.label('email', w) === EMAIL_LABEL && s.swapText(w) === EMAIL_LABEL) && s.label('email', 'someone@example.com') === EMAIL_LABEL && s.swapText('mail x.y@example.org') === `mail ${EMAIL_LABEL}`);
  check('2: keys that are worker names or emails are swapped (Run slot N, email hidden, email hidden 2)', same(Object.keys(out.workers.eta.seats), ['Run slot 1', 'Run slot 7']) && same(Object.keys(out.workers.spend.orgs), ['Org A', 'Org B']) && same(Object.keys(out.workers.readBy), [EMAIL_LABEL, `${EMAIL_LABEL} 2`]));
  const maps = createStreamer().swapAnswer({ apiSpend: { orgs: { quillpine: { usd: 4.1 }, marrowfen: { usd: 0.5 } } }, eta: { seats: { 'quillpine-zephra': { left: '45 min' } } }, counts: { seats: { working: 6, idle: 2 } }, rows: { seats: [{ seat: 'marrowfen-kolbe', state: 'idle' }] } });
  check("2: the keys of a map under orgs or seats read that kind's labels even with no words (the Guard card's spend by org); the app's own words and a list's rows keep their keys", same(Object.keys(maps.apiSpend.orgs), ['Org A', 'Org B']) && maps.apiSpend.orgs['Org A'].usd === 4.1 && same(Object.keys(maps.eta.seats), ['Run slot 1']) && same(Object.keys(maps.counts.seats), ['working', 'idle']) && same(Object.keys(maps.rows.seats[0]), ['seat', 'state']) && /^Run slot \d+$/.test(maps.rows.seats[0].seat), JSON.stringify(maps));
  check('2: other keys stay, so the app can still read its fields', same(Object.keys(out.workers.seats[0]), Object.keys(answers.workers.seats[0])) && same(Object.keys(out.tasks.detail), Object.keys(answers.tasks.detail)) && same(Object.keys(out.tasks.detail.parts[0]), Object.keys(answers.tasks.detail.parts[0])));
  check('2: no label reads Seat or Worker (the copy says run slot)', !/\b(?:Seat|Worker) \d/.test(JSON.stringify([out, texts])));
  for (const e of ui.exact) check(`2: swapText reads like normal text: "${e.want}"`, s.swapText(e.text) === e.want, s.swapText(e.text).slice(0, 200));

  // ---------- 3: numbers, durations, verdicts, statuses and money stay; the rest is a neutral label ----------
  console.log('# 3 what stays and what is labelled');
  const tally = { numbers: 0, kept: 0, enums: 0, plain: 0, labels: 0, bad: [] };
  // a line made only of the app's own words, glue words, kept tokens and known words (isPlainValue once the fixture's
  // words are set aside) is shown with its known words swapped, not as one label
  const fixtureWords = LISTS.flatMap((name) => words[name] || []).sort((x, y) => y.length - x.length);
  const setAside = (a) => fixtureWords.reduce((t, w) => t.split(new RegExp(`(?<![\\p{L}\\p{N}_])${escRe(w)}(?![\\p{L}\\p{N}_])`, 'giu')).join(' '), a);
  const walk = (a, b, key, where) => {
    if (a === null || typeof a === 'number' || typeof a === 'boolean') { tally.numbers++; if (a !== b) tally.bad.push(`${where}: changed`); return; }
    if (typeof a === 'string') {
      const lst = ENUM_FIELDS[key];
      if (lst && lst.includes(a.toLowerCase())) { tally.enums++; if (a !== b) tally.bad.push(`${where}: enum changed`); return; }
      if (isKeptValue(a)) { tally.kept++; if (a !== b) tally.bad.push(`${where}: kept value changed`); return; }
      const rest = setAside(a);
      if (/\p{L}/u.test(a) && (isPlainValue(rest) || (rest !== a && !/[\p{L}\p{N}]/u.test(rest)))) { tally.plain++; if (b !== s.swapText(a)) tally.bad.push(`${where}: plain line not shown with swapText`); return; }
      tally.labels++;
      if (!(typeof b === 'string' && LABEL_RE.test(b) && b !== a)) tally.bad.push(`${where}: not one neutral label`);
      return;
    }
    if (Array.isArray(a)) { if (!Array.isArray(b) || a.length !== b.length) { tally.bad.push(`${where}: array shape`); return; } a.forEach((x, i) => walk(x, b[i], key, `${where}[${i}]`)); return; }
    const ea = Object.entries(a), eb = Object.entries(b || {});
    if (ea.length !== eb.length) { tally.bad.push(`${where}: key count`); return; }
    ea.forEach(([, x], i) => walk(x, eb[i][1], ea[i][0], `${where}.${eb[i][0]}`));
  };
  for (const [name, v] of Object.entries(answers)) walk(v, out[name], '', name);
  check(`3: every number, boolean and null is unchanged (${tally.numbers})`, !tally.bad.some((b) => / changed$/.test(b) && !/enum|kept/.test(b)), tally.bad.slice(0, 5).join('; '));
  check(`3: every enum value on its key's list is unchanged (${tally.enums})`, tally.enums > 0 && !tally.bad.some((b) => /enum changed/.test(b)), tally.bad.slice(0, 5).join('; '));
  check(`3: every duration, timestamp, count and money string is unchanged (${tally.kept})`, tally.kept > 0 && !tally.bad.some((b) => /kept value changed/.test(b)), tally.bad.slice(0, 5).join('; '));
  check(`3: every line of the app's own words (with known words in it) is shown with its known words swapped (${tally.plain})`, tally.plain > 0 && !tally.bad.some((b) => /plain line/.test(b)), tally.bad.slice(0, 5).join('; '));
  check(`3: every other string is exactly one neutral label (${tally.labels})`, tally.labels > 0 && !tally.bad.some((b) => /neutral label|shape|key count/.test(b)), tally.bad.slice(0, 5).join('; '));
  const w0 = out.workers.seats[0];
  check('3: worker numbers stay (part numbers, nulls)', w0.part === 1 && out.workers.seats[1].part === 2 && out.workers.seats[5].task === null && w0.guardPause === null);
  check('3: worker timings stay (Sat 21:30 UTC, 3 h 10 min, 2 d 5 h, 45 min, ISO times)', w0.since === 'Sat 21:30 UTC' && w0.workedText === '3 h 10 min' && out.workers.eta.seats['Run slot 1'].left === '2 d 5 h' && out.workers.eta.seats['Run slot 7'].left === '45 min' && out.workers.spend.orgs['Org A'].usd === 4.1 && w0.lastActivity === '2026-01-07T18:41:09.000Z');
  check('3: worker states stay (working, idle, paused, resting, off, interactive, reserved)', same(out.workers.seats.map((x) => x.state), answers.workers.seats.map((x) => x.state)));
  const d = out.tasks.detail, dp = d.parts;
  check('3: a money figure stays ($12.50 of $40)', d.costText === '$12.50 of $40');
  check('3: verdicts stay (PASS, REVISE, FAIL)', dp[0].critic.verdict === 'PASS' && dp[1].critic.verdict === 'REVISE' && dp[2].critic.verdict === 'FAIL');
  check('3: the landing state stays (landing), its line gets a label', dp[0].landing.state === 'landing' && /^Text \d+$/.test(dp[0].landing.text));
  check('3: statuses, modes and kinds stay (running, needs_input, done, reviewing, queued, fleet, direct, night, task, work, critic)', same(out.tasks.tasks.slice(0, 3).map((t) => t.status), ['running', 'needs_input', 'done']) && same(dp.map((p) => p.status), ['done', 'reviewing', 'queued']) && same(out.tasks.tasks.map((t) => t.mode), ['fleet', 'direct', 'fleet', 'night']) && d.kind === 'task' && same(dp[0].attempts.map((x) => x.kind), ['work', 'critic']));
  check('3: durations stay (1 h 42 min, 47 min, 3m 20s) and minute counts stay', d.took === '1 h 42 min' && dp[0].took === '47 min' && dp[1].took === '3m 20s' && dp[1].workedMin === 64 && dp[1].overrun.leftMin === 15 && dp[1].overrun.state === 'asked');
  check('3: task titles get a Task label, stable for the same title', out.tasks.tasks.every((t) => /^Task \d+$/.test(t.title)) && d.title === out.tasks.tasks[0].title && w0.partTitle === dp[1].title);
  check('3: free text gets a Text label (a summary line, critic notes, a message, a report)', /^Text \d+$/.test(out.tasks.tasks[0].summaryLine) && /^Text \d+$/.test(dp[0].critic.notes) && /^Text \d+$/.test(d.messages[0].text) && /^Text \d+$/.test(d.report));
  check('3: ids get a neutral label, urls a link label, a repo path a folder label', /^Text \d+$/.test(d.id) && /^link-\d+$/.test(d.url) && d.repo === 'folder-1');
  check('3: a value missing from an enum list never shows (status "<org>-special" is labelled)', /^Text \d+$/.test(out.tasks.tasks[3].status));
  check('3: an unknown worker under a worker key gets a worker label past the 10 (Run slot 11 and up), the same value the same label', [out.workers.seats[10].seat, dp[2].owner].every((x) => /^Run slot (\d+)$/.test(x) && Number(x.slice(9)) > 10) && dp[2].owner === s.label('worker', 'quillpine-relief') && out.workers.seats[10].seat !== dp[2].owner);
  check('3: the key-shaped plant is labelled wherever it sits', /^Text \d+$/.test(d.hint) && /^Text \d+$/.test(out.workers.note));
  for (const l of ui.lines) {
    const got = s.swapText(l.text);
    const missing = l.keep.filter((k) => !got.includes(k));
    check(`3: swapText keeps ${l.keep.map((k) => `"${k}"`).join(', ')}`, missing.length === 0, `missing ${missing.length}`);
  }
  const changed = ui.unchanged.filter((t) => s.swapText(t) !== t);
  check(`3: swapText leaves ${ui.unchanged.length} number, verdict, money, file name and plain strings as they are`, changed.length === 0, changed.join(' | '));
  const keptYes = ['185 min', '3m 20s', '$42.50', 'EUR 19', '€19', '€7.25/month', '£7.25', '9%', '9.5 %', '2026-01-07', '2026-01-07T19:03:39.859Z', 'Sat 21:30 UTC', '12 Nov, 2 days left', '$12.50 a day', '4 min ago', '6 workers', '42', '-'];
  const keptNo = ['quillpine-zephra', 'Ship it 3 times', 'resets 1 Jan (24 days)', FILL.ip, ['+1', '202', '555', '0143'].join(' '), '20260105-0412-9c1d', 'PASS', '', null, 42];
  check(`3: isKeptValue says yes to ${keptYes.length} counts, durations, timestamps, percentages and money figures`, keptYes.every((v) => isKeptValue(v) === true), keptYes.filter((v) => !isKeptValue(v)).join(' | '));
  check(`3: isKeptValue says no to ${keptNo.length} names, sentences, addresses, phone-like runs, ids and non-strings`, keptNo.every((v) => isKeptValue(v) === false));
  const se = createStreamer({ words: { personas: ['fleet'], orgs: ['done'] } }).swapAnswer({ mode: 'fleet', status: 'done', kind: 'task', verdict: 'PASS' });
  check('3: a known word wins over an enum list (persona "fleet", org "done"); other enum values stay', se.mode === 'Role A' && se.status === 'Org A' && se.kind === 'task' && se.verdict === 'PASS', JSON.stringify(se));
  const sw = createStreamer({ words });
  const srcOut = sw.swapAnswer({ details: { source: 'permission_denials' }, ask: { source: 'marker' }, lines: { source: 'From the console as of 09:30 today, plus 3 runs since' } });
  check('3: source keeps permission_denials and the ask sources; any other source text gets a label', srcOut.details.source === 'permission_denials' && srcOut.ask.source === 'marker' && /^Text \d+$/.test(srcOut.lines.source), JSON.stringify(srcOut));
  check('3: a source that is a known word still gets its label', createStreamer({ words: { orgs: ['marker'] } }).swapAnswer({ source: 'marker' }).source === 'Org A');
  check('3: whole words only: a known word inside a longer word is left alone', s.swapText('kolbeish zephrany') === 'kolbeish zephrany' && s.swapText('the kolbe team') === 'the Role B team');
  // the Needs you page classes a row by its kind and details.source (dashboard/lib/vm/inbox.js opsSectionOf): the swap
  // must keep both, so a guard hold (a question the guard raised) stays a guard denial
  const opsRows = [
    { kind: 'question', title: 'May quillpine-zephra open the Lumenwick repo?', seat: 'quillpine-zephra', details: { source: 'permission_denials', tool: 'Bash', question: 'Allow a call to relay.marrowfen.example?' } },
    { kind: 'question', title: 'Which Driftcalc build?', details: { source: 'marker' } },
    { kind: 'land-failed', title: 'Tidewell Notes did not land', project: 'Tidewell Notes' },
    { kind: 'land-held', title: 'orchardine-portal is held' },
    { kind: 'flag', title: 'Paperheron flag' }, { kind: 'stall', title: 'A stalled part' }, { kind: 'board', title: 'A board note' },
    { kind: 'decision', title: 'A decision' }, { kind: 'guard-denial', title: 'A guard denial' },
  ];
  const opsOut = opsRows.map((r) => opsSectionOf(sw.swapAnswer(r)));
  check(`3: ${opsRows.length} Needs you rows keep their section through the swap (a guard hold stays a guard denial)`, same(opsOut, opsRows.map(opsSectionOf)) && opsOut[0] === 'guardDenials' && opsOut[2] === 'shipFailures', JSON.stringify(opsOut));

  // ---------- 4: stability ----------
  console.log('# 4 stable labels, snapshot and restore, reset');
  const KEYS = Object.keys(answers);
  check('4: two calls give the same answer', KEYS.every((k) => same(s.swapAnswer(answers[k]), out[k])));
  check('4: label() agrees with swapAnswer for the same value', s.label('task', answers.tasks.tasks[1].title) === out.tasks.tasks[1].title && s.label('text', answers.tasks.detail.parts[0].critic.notes) === out.tasks.detail.parts[0].critic.notes);
  check('4: a second pass changes nothing (labels pass through)', KEYS.every((k) => same(s.swapAnswer(out[k]), out[k])) && texts.every((t) => s.swapText(t) === t));
  check('4: the input is never changed', same(answers, before));
  const notPath = ['type', '/foo'].join(':');
  check('4: a drive letter inside a word is not a path ("type:/foo")', s.swapText(notPath) === notPath);
  const s2 = createStreamer({ words });
  check('4: restore(snapshot) answers true', s2.restore(JSON.parse(JSON.stringify(snap))) === true);
  check('4: labels survive snapshot and restore', KEYS.every((k) => same(s2.swapAnswer(answers[k]), out[k])));
  check('4: after restore a new value gets the next free label in both', s.label('task', 'A brand new task') === s2.label('task', 'A brand new task') && /^Task \d+$/.test(s2.label('task', 'A brand new task')));
  const lab1 = s2.label('task', answers.tasks.tasks[1].title);
  const SALT = 'a1b2c3d4e5f6';
  const bad = [null, 7, {}, { v: 2, salt: SALT, tables: {} }, { v: 1, tables: {} }, { v: 1, salt: 'not a salt!', tables: {} }, { v: 1, salt: SALT, tables: { task: 'x' } },
    { v: 1, salt: SALT, tables: { task: [['abc', 'Tobias Wrenfield']] } }, { v: 1, salt: SALT, tables: { worker: [['abc', 'Run slot 11'], ['abd', 'Run slot 11']] } },
    { v: 1, salt: SALT, tables: { worker: [['ABC', 'Run slot 11']] } }, { v: 1, salt: SALT, tables: { worker: [['abc', 'Seat 11']] } }];
  check(`4: restore refuses ${bad.length} unreadable, other-version or changed states and keeps its labels`, bad.every((b) => s2.restore(b) === false) && s2.label('task', answers.tasks.tasks[1].title) === lab1);
  // a snapshot a page saved while workers read 'Worker N': its worker label has another shape, so restore refuses the
  // whole state (its task row too) and the page keeps new labels; its next swap writes a snapshot over the old one
  const oldShape = { v: 1, salt: SALT, tables: { worker: [['abc', 'Worker 11']], task: [['abd', 'Task 3']] }, counters: { worker: 11, task: 3 } };
  const sOld = createStreamer({ words });
  check('4: a snapshot saved under the old Worker prefix is refused and resets cleanly (Run slot 1 to 10, then Task 1)', sOld.restore(oldShape) === false && words.workers.every((w, i) => sOld.label('worker', w) === `Run slot ${i + 1}`) && sOld.label('task', 'A new task') === 'Task 1' && sOld.snapshot().tables.worker.length === 0);
  const sA = createStreamer({ words });
  const sB = createStreamer({ words });
  sA.swapAnswer(answers.tasks);
  sB.swapAnswer(answers.tasks);
  const [snA, snB] = [sA.snapshot(), sB.snapshot()];
  const rowsOf = (sn) => Object.values(sn.tables).flat();
  check('4: hashes are salted per instance: same values, same labels, different salts and hashes', snA.salt !== snB.salt && same(rowsOf(snA).map((r) => r[1]), rowsOf(snB).map((r) => r[1])) && rowsOf(snA).every((r, i) => r[0] !== rowsOf(snB)[i][0]));
  const moreWorkers = [...words.workers, 'quillpine-extra-one', 'quillpine-extra-two'];
  const sX = createStreamer({ words: { ...words, workers: moreWorkers } });
  check('4: restore onto a longer worker list answers true', sX.restore(JSON.parse(JSON.stringify(snap))) === true);
  const xLabels = [...moreWorkers, 'marrowfen-relief', 'quillpine-relief'].map((w) => sX.label('worker', w));
  check('4: ...and no two values share a label (the unknown workers move past the new ones)', new Set(xLabels).size === xLabels.length && xLabels.slice(0, 12).every((l, i) => l === `Run slot ${i + 1}`), xLabels.join(', '));
  check('4: ...while restored first-seen labels that do not clash survive', sX.label('task', answers.tasks.tasks[1].title) === out.tasks.tasks[1].title);
  const s3 = createStreamer({ words });
  const first = s3.label('task', 'Some task');
  s3.label('task', 'Another task');
  s3.reset();
  check('4: reset() starts over: numbering restarts, workers are Run slot 1 to Run slot 10 again', first === 'Task 1' && s3.label('task', 'Another task') === 'Task 1' && words.workers.every((w, i) => s3.label('worker', w) === `Run slot ${i + 1}`));
  const s4 = createStreamer();
  const winPath = [DRIVE_C, 'x', 'y'].join('\\');
  check('4: a streamer with no words still swaps by shape and default-deny', s4.swapText(`mail a@example.com from ${winPath}`) === `mail ${EMAIL_LABEL} from folder-1` && s4.swapAnswer({ status: 'done', title: 'x y', n: 3 }).title === 'Task 1');
  check('4: opts.enumFields only adds values', createStreamer({ words, enumFields: { source: ['heartbeat'] } }).swapAnswer({ source: 'heartbeat', status: 'nope' }).source === 'heartbeat' && createStreamer({ words, enumFields: { status: [] } }).swapAnswer({ status: 'done' }).status === 'done');

  // ---------- 7: plain words, alias groups, the flat-list fallback ----------
  console.log('# 7 plain words, alias groups and their order, the flat-list fallback');
  {
    const sp = createStreamer({ words });
    const kept = { by: 'schedule', active: 'night', modeWord: 'Vacation', when: 'Day', who: 'main', auto: 'Auto', sw: 'on', sw2: 'OFF', st: 'paused', tone2: 'amber', src: 'permission_denials' };
    check("7: the app's own words stay under keys no list names (schedule, night, Vacation, Day, main, Auto, on, OFF, paused, amber, permission_denials)", same(sp.swapAnswer(kept), kept), JSON.stringify(sp.swapAnswer(kept)));
    check('7: PLAIN_WORDS holds every enum value and schedule, main, auto, on, off', Object.values(ENUM_FIELDS).flat().every((w) => PLAIN_WORDS.includes(w.toLowerCase())) && ['schedule', 'main', 'auto', 'on', 'off'].every((w) => PLAIN_WORDS.includes(w)));
    const won = createStreamer({ words: { orgs: ['schedule'], personas: ['Vacation'] } }).swapAnswer({ by: 'schedule', modeWord: 'vacation' });
    check('7: a known word still wins over a plain word (an org named schedule, a persona named Vacation)', won.by === 'Org A' && won.modeWord === 'Role A', JSON.stringify(won));
    const lines = sp.swapAnswer({ label: 'Weekly reset', hint: 'On now', line2: 'Needs work (round 2)', who: 'night run by quillpine-zephra', act2: 'Open Tidewell Notes' });
    check('7: a line of the app\'s words (and known words) is shown with its known words swapped, not as one label', lines.label === 'Weekly reset' && lines.hint === 'On now' && lines.line2 === 'Needs work (round 2)' && lines.who === 'night run by Run slot 1' && lines.act2 === 'Open Project E', JSON.stringify(lines));
    const one = sp.swapAnswer({ hint: 'On now for Brindlecove', label: 'Weekly reset at Fennimarsh', who: 'night run by quillpine-zephra and Quorvyn' });
    check('7: a line holding any token the app does not know is still one label', Object.values(one).every((v) => /^Text \d+$/.test(v)), JSON.stringify(one));
    const free = sp.swapAnswer({ title: 'Night run', text: 'On now', message: 'Weekly reset', question: 'night run by quillpine-zephra', reason: 'Needs work' });
    check('7: text people or workers write is still one label (title, text, message, question, reason)', /^Task \d+$/.test(free.title) && ['text', 'message', 'question', 'reason'].every((k) => /^Text \d+$/.test(free[k])), JSON.stringify(free));
    const hinted = sp.swapAnswer({ project: 'Night Fix', seat: 'main seat', org: 'Night Crew' });
    check("7: under a key that names a kind a line of the app's words still gets that kind's label", /^Project [A-Z]+$/.test(hinted.project) && /^Run slot \d+$/.test(hinted.seat) && /^Org [A-Z]+$/.test(hinted.org), JSON.stringify(hinted));
    const bare = createStreamer().swapAnswer({ by: 'schedule', hint: 'On now' });
    check('7: with no words (a failed load) plain words are labelled too: default-deny', /^Text \d+$/.test(bare.by) && /^Text \d+$/.test(bare.hint), JSON.stringify(bare));
    const digits = ['202', '555', '0143'].join(' ');
    check('7: isPlainValue: yes to the app\'s lines, no to a name or a phone-like run', ['Weekly reset', 'On now', 'Session', 'night', 'Needs work (round 2)'].every(isPlainValue) && !['Brindlecove', `night ${digits}`, '', 7].some(isPlainValue));
    const row = sp.swapAnswer({ projects: [{ id: 'tarnfold-web', name: 'Tarnfold Web', root: 'Tarnfold/site' }] });
    check("7: an unknown project's id, name and root in a projects list read Project labels, never Text N", ['id', 'name', 'root'].every((k) => /^Project [A-Z]+$/.test(row.projects[0][k])), JSON.stringify(row.projects));
  }
  {
    // alias groups: one label per entry, in entry order, before the kind's flat words; an earlier kind's word takes no letter
    const gw = { orgs: ['Quillpine'], groups: { project: [['alder-app', 'Alder App', 'AlderFolder'], ['birch-web', 'Birch Web'], 'cedar-solo', ['Quillpine', 'quill-tools']], persona: [['zephra', 'Zephra Desk Role']] }, projects: ['alder-app', 'Birch Web', 'dogwood-flat'], personas: ['kolbe'] };
    const sg = createStreamer({ words: gw });
    const pl = (w) => sg.label('project', w);
    check('7: an alias group shares one label (id, name and folder read Project A)', ['alder-app', 'Alder App', 'AlderFolder'].every((w) => pl(w) === 'Project A'));
    check('7: groups number in entry order, then the flat words, with no gap', pl('birch-web') === 'Project B' && pl('Birch Web') === 'Project B' && pl('cedar-solo') === 'Project C' && pl('quill-tools') === 'Project D' && pl('dogwood-flat') === 'Project E', ['birch-web', 'cedar-solo', 'quill-tools', 'dogwood-flat'].map(pl).join(', '));
    check('7: a word an earlier kind holds keeps that kind (Quillpine reads Org A) and takes no project letter', sg.label('org', 'Quillpine') === 'Org A' && sg.swapText('Quillpine') === 'Org A');
    check('7: persona groups share a label too, before the flat personas', sg.label('persona', 'zephra') === 'Role A' && sg.label('persona', 'Zephra Desk Role') === 'Role A' && sg.label('persona', 'kolbe') === 'Role B');
    check("7: swapText reads every alias as its group's label", sg.swapText('AlderFolder and Birch Web') === 'Project A and Project B', sg.swapText('AlderFolder and Birch Web'));
    // two swappers from the same words (the data swap and the page pass) agree whichever value each sees first
    const g1 = createStreamer({ words: gw }), g2 = createStreamer({ words: gw });
    const order1 = ['dogwood-flat', 'Alder App', 'cedar-solo'].map((w) => g1.swapText(w));
    const order2 = ['cedar-solo', 'dogwood-flat', 'Alder App'].map((w) => g2.swapText(w));
    check('7: two swappers from the same words agree, whatever each saw first (numbered from the words)', same(order1, ['Project E', 'Project A', 'Project C']) && same(order2, ['Project C', 'Project E', 'Project A']));
    const sn = sg.snapshot();
    check('7: the snapshot is version 1, and a snapshot of another version is not restored', sn.v === 1 && createStreamer({ words: gw }).restore({ ...sn, v: 2 }) === false && createStreamer({ words: gw }).restore(JSON.parse(JSON.stringify(sn))) === true);
    // the flat-list fallback: an answer with no groups, or groups of a shape the swapper cannot read
    const flatOnly = createStreamer({ words: { ...words, groups: 'not groups', extra: 7 } });
    check('7: the flat lists alone still number one label per word, bad extra keys ignored', words.projects.every((w, i) => flatOnly.label('project', w) === `Project ${'ABCDE'[i]}`) && words.workers.every((w, i) => flatOnly.label('worker', w) === `Run slot ${i + 1}`));
    const odd = createStreamer({ words: { groups: { project: [['elm-id', 7, null, 'Elm Name'], 5, null, ['fir-id']] } } });
    check('7: non-string items in a group are skipped, the rest still share a label', odd.label('project', 'elm-id') === 'Project A' && odd.label('project', 'Elm Name') === 'Project A' && odd.label('project', 'fir-id') === 'Project B');
  }

  // ---------- 8: the gate (dashboard/lib/api.js streamerGate) ----------
  console.log('# 8 the gate both clients use');
  {
    const mem = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
    const flagOn = { getItem: (k) => (k === API.STREAMER_FLAG ? 'on' : null) };
    const flagOff = { getItem: () => null };
    let loads = 0;
    const session = mem();
    const g = API.streamerGate({ storage: flagOn, session, load: async () => { loads++; return { words }; } });
    check('8: on only with hq-streamer = on; off with no key, another value, no storage or a storage that throws', g.on() && API.STREAMER_FLAG === 'hq-streamer' && !API.streamerOn(flagOff) && !API.streamerOn({ getItem: () => 'yes' }) && !API.streamerOn(null) && !API.streamerOn({ getItem: () => { throw new Error('blocked'); } }));
    check('8: on, it refuses every write (POST, PUT, PATCH, DELETE) with status 423 and lets GET and HEAD through', ['POST', 'PUT', 'PATCH', 'DELETE'].every((m) => g.refuses(m)) && !g.refuses('GET') && !g.refuses('HEAD') && API.STREAMER_REFUSAL_STATUS === 423);
    const body = clone(answers.tasks);
    const shown = await g.swap(body, '/api/tasks');
    check('8: an answer goes through the swap: no planted value shows', leaks(shown).length === 0, leaks(shown).join(', '));
    check('8: task ids keep their shape (so #/tasks/<id> links still work), a part id too', same(shown.tasks.map((t) => t.id), answers.tasks.tasks.map((t) => t.id)) && shown.detail.id === answers.tasks.detail.id && (await g.swap({ ref: '20260105-0412-9c1d/2' }, '/api/v2/needs-you')).ref === '20260105-0412-9c1d/2');
    check('8: ...while the rest of the answer reads labels (titles Task N, workers Run slot N)', /^Task \d+$/.test(shown.detail.title) && /^Run slot \d+$/.test(shown.detail.parts[0].owner) && shown.detail.parts[0].critic.verdict === 'PASS');
    const wordsAnswer = { words };
    check('8: the words route\'s own answer is never swapped', (await g.swap(wordsAnswer, API.STREAMER_WORDS_PATH)) === wordsAnswer && API.STREAMER_WORDS_PATH === R.ROUTE);
    check('8: the words load once per gate', loads === 1, `${loads} loads`);
    const saved = session.m.get(API.STREAMER_SNAPSHOT_KEY);
    check('8: the labels snapshot is kept in the session store only, version 1, and holds no planted value', typeof saved === 'string' && JSON.parse(saved).v === 1 && leaks(JSON.parse(saved)).length === 0);
    const gNext = API.streamerGate({ storage: flagOn, session, load: async () => ({ words }) });
    check('8: a new gate on the same session gives the same labels (a reload keeps Task N)', same(await gNext.swap(clone(answers.tasks), '/api/tasks'), shown));
    const err = await g.error(Object.assign(new Error('Tidewell Notes failed on relay.marrowfen.example'), { status: 409, body: { error: 'twrenfield asked', where: words.paths[0] } }), '/api/tasks');
    check('8: an error\'s message and body go through the swap, its status stays', leaks([err.message, err.body]).length === 0 && err.status === 409, leaks([err.message, err.body]).join(', '));
    const ev = await g.event({ type: 'needs-you', data: { id: tasks.detail.id, title: tasks.detail.title, seat: words.workers[0] } });
    check('8: an event keeps its type and task id; the rest is swapped', ev.type === 'needs-you' && ev.data.id === tasks.detail.id && ev.data.seat === 'Run slot 1' && /^Task \d+$/.test(ev.data.title), JSON.stringify(ev));
    const gOff = API.streamerGate({ storage: flagOff, session: mem(), load: async () => { throw new Error('never asked'); } });
    check('8: off, the gate changes nothing and refuses nothing', (await gOff.swap(body, '/api/tasks')) === body && !gOff.refuses('POST') && !gOff.on());
    const gFail = API.streamerGate({ storage: flagOn, session: mem(), load: async () => { throw new Error('the words route is down'); } });
    const failed = await gFail.swap(clone(answers.tasks), '/api/tasks');
    const failedW = await gFail.swap(clone(answers.workers), '/api/v2/overview');
    check('8: with no words (the load failed) every name is still hidden: default-deny', leaks([failed, failedW]).length === 0 && failed.detail.parts[0].critic.verdict === 'PASS', leaks([failed, failedW]).join(', '));
  }

  // ---------- 9: the words route (tools/lib/api/streamer.mjs) ----------
  console.log('# 9 the words route and its mount');
  {
    const DIR_ROOT = path.parse(ROOT).root;   // the root of the drive or file system this test runs on
    const HOME_DIR = path.join(DIR_ROOT, 'Users', 'twren');
    const PROJECTS_ROOT = path.join(HOME_DIR, 'Work Bench');
    const STATE_DIR = path.join(PROJECTS_ROOT, 'partwise-state');
    const ELSEWHERE = path.join(DIR_ROOT, 'Builds', 'orchardine');
    const cfg = {
      displayName: 'Tobias Wrenfield',
      projects: [
        { id: 'lumenwick', name: 'Lumenwick Desk', path: 'lumenwick-app' },
        { id: 'orchardine-portal', name: 'Orchardine Portal', path: ELSEWHERE },
        { id: 'tidewell', name: 'Tidewell Notes', path: 'tidewell-notes' },
        { id: 'quillsite', name: 'Quillsite', path: 'quillsite' },
        { id: 'ab', name: 'Xy', path: 'ab' },
      ],
      // lists the route must never read: what a config or a state folder may hold next to the projects
      workers: words.workers, seats: words.workers, orgs: words.orgs, personas: words.personas, hosts: words.hosts, emails: words.emails, notify: { to: words.emails[0] },
    };
    const dirs = { home: HOME_DIR, projectsRoot: PROJECTS_ROOT, stateDir: STATE_DIR };
    const cfgBefore = clone(cfg);
    const w9 = R.buildWords(cfg, dirs);
    const under = (rel) => path.join(PROJECTS_ROOT, rel);
    const groups = [['lumenwick', 'Lumenwick Desk', 'lumenwick-app'], ['orchardine-portal', 'Orchardine Portal', 'orchardine'], ['tidewell', 'Tidewell Notes', 'tidewell-notes'], ['quillsite']];
    const want = { projects: groups.flat(), paths: [under('lumenwick-app'), ELSEWHERE, under('tidewell-notes'), under('quillsite'), under('ab'), PROJECTS_ROOT, STATE_DIR, HOME_DIR], owner: ['twren', 'Tobias Wrenfield'], groups: { project: groups } };
    check('9: buildWords on a made-up config lists exactly each project\'s id, name and folder name (one group each, in config order), the folders, the user folder name and the display name', same(w9, want), JSON.stringify(w9));
    check('9: its keys are projects, paths, owner and groups.project only (no worker, org, persona, host or email list)', same(Object.keys(w9), ['projects', 'paths', 'owner', 'groups']) && same(Object.keys(w9.groups), ['project']));
    const other = [...words.workers, ...words.orgs, ...words.personas, ...words.hosts, ...words.emails];
    const flat = JSON.stringify(w9).toLowerCase();
    check(`9: none of the ${other.length} worker, org, persona, host and email words the config also holds is listed`, other.every((v) => !flat.includes(v.toLowerCase())));
    check('9: no word is a worker, seat or HQ word', [...w9.projects, ...w9.owner, ...w9.paths.map((p) => path.basename(p))].every((x) => !/^(?:hq|seats?|workers?|main)$/i.test(x)));
    check('9: words under 4 characters are left out (id ab, name Xy), their folder is still listed', !w9.projects.some((x) => /^(?:ab|xy)$/i.test(x)) && w9.paths.includes(under('ab')));
    check('9: buildWords is pure (the same answer twice, the config unchanged)', same(R.buildWords(cfg, dirs), w9) && same(cfg, cfgBefore));
    check('9: the default display name "you" (any case) is left out', same(R.buildWords({ displayName: 'you' }, { home: HOME_DIR }).owner, ['twren']) && same(R.buildWords({ displayName: 'YOU' }, { home: HOME_DIR }).owner, ['twren']) && R.DEFAULT_NAME === 'you' && R.MIN_WORD === 4);
    check('9: a home folder outside a Users or home folder gives no user folder word', same(R.buildWords({ displayName: 'Tobias Wrenfield' }, { home: path.join(DIR_ROOT, 'srv', 'box') }).owner, ['Tobias Wrenfield']));
    const empty = { projects: [], paths: [], owner: [], groups: { project: [] } };
    check('9: no config (null, a string, projects not a list) gives empty lists', [null, 'cfg', 7, { projects: 'lumenwick' }].every((c) => same(R.buildWords(c), empty)));
    const rel = R.buildWords({ projects: [{ id: 'lumenwick', name: 'Lumenwick', path: 'lumenwick' }] }, { projectsRoot: 'relative-root', stateDir: DIR_ROOT });
    check('9: a relative projects root and a root-only folder are left out; the project words stay', same(rel.paths, []) && same(rel.projects, ['lumenwick']));

    const fakeRes = () => ({ status: 0, headers: null, body: '', writeHead(st, h) { this.status = st; this.headers = h; return this; }, end(b) { this.body = String(b ?? ''); } });
    const OUTSIDE = ['198', '51', '100', '23'].join('.');   // a documentation-range address
    const ask = async (url, addr, method = 'GET', headers = {}) => {
      const res = fakeRes();
      const req = { method, url, headers, socket: addr === undefined ? undefined : { remoteAddress: addr } };
      const handled = await R.handleApi(req, res, undefined, { log: () => {} });
      let json = null;
      try { json = res.body ? JSON.parse(res.body) : null; } catch { json = 'not json'; }
      return { handled, res, json };
    };
    const served = R.routeWords();
    const refused = [await ask(R.ROUTE, OUTSIDE), await ask(R.ROUTE, `::ffff:${OUTSIDE}`), await ask(R.ROUTE, undefined), await ask(R.ROUTE, ''), await ask(`${R.AREA}/other`, OUTSIDE)];
    check(`9: a client that is not on loopback gets 403 and no words (${refused.length} cases: an address, its mapped form, no socket, an empty address, another path of the area)`, refused.every((r) => r.handled === true && r.res.status === 403 && r.json?.error === R.REFUSED && !('words' in (r.json || {}))), JSON.stringify(refused.map((r) => r.res.status)));
    const spoof = await ask(R.ROUTE, OUTSIDE, 'GET', { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1', host: '127.0.0.1' });
    check('9: headers that claim loopback change nothing: the socket address decides', spoof.res.status === 403 && !('words' in (spoof.json || {})));
    const local = await Promise.all(R.LOOPBACK.map((a) => ask(R.ROUTE, a)));
    check(`9: each of the ${R.LOOPBACK.length} loopback addresses gets 200 and the words`, local.every((r) => r.handled === true && r.res.status === 200 && same(r.json?.words, served)), JSON.stringify(local.map((r) => r.res.status)));
    const h = local[0].res.headers || {};
    check('9: the answer is JSON and never cached (content-type json, cache-control no-store, nosniff)', /application\/json/.test(h['content-type']) && h['cache-control'] === 'no-store' && h['x-content-type-options'] === 'nosniff');
    const fromCfg = R.buildWords(CFG.USER_CONFIG, { home: CFG.HOME, projectsRoot: CFG.PROJECTS_ROOT, stateDir: CFG.ENV });
    const ids = CFG.USER_CONFIG.projects.flatMap((p) => [p.id, p.name]);
    check('9: the served words are built only from the config this server runs on (its projects and folders)', same(served, fromCfg) && served.projects.every((w) => ids.includes(w)) && served.groups.project.length === CFG.USER_CONFIG.projects.length && served.owner.length === 0 && served.paths.every((p) => samePath(p, ENV) || path.resolve(p).toLowerCase().startsWith(path.resolve(ENV).toLowerCase() + path.sep)), JSON.stringify({ projects: served.projects.length, paths: served.paths.length, owner: served.owner.length }));
    const post = await ask(R.ROUTE, '127.0.0.1', 'POST');
    check('9: a write from loopback gets 405 and no words', post.res.status === 405 && !('words' in (post.json || {})));
    const q = await ask(`${R.ROUTE}?fresh=1`, '127.0.0.1'), slash = await ask(`${R.ROUTE}/`, '127.0.0.1');
    check('9: a query string or a trailing slash still reaches the route', q.res.status === 200 && slash.res.status === 200);
    const notOurs = [await ask(`${R.AREA}/other`, '127.0.0.1'), await ask('/api/v2/modes', '127.0.0.1'), await ask('/api/v2/modes', OUTSIDE), await ask('/api/v2/streamerx', OUTSIDE)];
    check('9: any other path is not ours (false, nothing written): another path of the area from loopback, other areas from anywhere', notOurs.every((r) => r.handled === false && r.res.status === 0 && r.res.body === ''));
    const HQ_SRC = fs.readFileSync(path.join(ROOT, 'tools', 'hq.mjs'), 'utf8');
    check("9: tools/hq.mjs mounts the area (V2_AREAS holds 'streamer')", /const V2_AREAS = \[[^\]]*'streamer'[^\]]*\]/.test(HQ_SRC) && R.AREA === '/api/v2/streamer' && typeof R.handleApi === 'function');
  }

  // ---------- 6: no em or en dash ----------
  console.log('# 6 no em or en dash in the files this part owns');
  const DASH = new RegExp('[\\u2013\\u2014]');
  const owned = ['dashboard/lib/streamer.js', 'dashboard/lib/api.js', 'dashboard/app-src/src/lib/streamer-dom.ts', 'dashboard/app-src/src/lib/api.ts',
    'dashboard/app-src/src/components/TopBar.tsx', 'dashboard/app-src/src/main.tsx', 'dashboard/app-src/package.json', 'dashboard/app-src/package-lock.json',
    'tools/lib/api/streamer.mjs', 'tools/hq.mjs', 'tests/ui/streamer-swap.mjs', 'tests/ui/streamer-mode.mjs', ...fs.readdirSync(FIX).map((f) => `tests/fixtures/streamer/${f}`)];
  const dashed = owned.filter((f) => DASH.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  check(`6: none of the ${owned.length} owned files has an em or en dash`, dashed.length === 0, dashed.join(', '));
} catch (e) {
  check('the suite ran to its end', false, e?.stack || e);
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (process.argv.includes('--keep')) console.log('kept the scratch folder');
  else { try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* already gone */ } }
  process.exitCode = fail ? 1 : 0;
}
