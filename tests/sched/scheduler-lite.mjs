#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Scheduler-lite on the run-slot pool: tools/lib/routing.mjs, the thin layer that keeps every name
// dispatch.mjs imports from it with the same call shapes, answered by tools/lib/slots.mjs (one sign-in, K run slots
// slot-1 to slot-K), on the recorded limit states in tests/fixtures/scheduler/*.json (read only). Readings go through the
// real limit reader (its fromStream and record); the fixture labels (worker-1 to worker-3) are display-only labels on
// one sign-in's readings. What the limits suite checks of the reader on its own, and what the resources suite checks of
// K, the memory gate and the disk gate, is not checked again here.
//   A. The routing contract: the dispatch.mjs import line from routing.mjs is unchanged and every name it imports is
//      exported; seatFacts, seatPolicy, PERSONAS and limitsOf answer in slot terms; the pool reads limits
//      through the limit reader.
//   B. Picks on recorded states: on every fixture, every call form dispatch uses picks exactly as the reference (the
//      lowest free slot, prefer first when it is free; role, org, part, task, wait time and the rest change nothing), on
//      K 5 and K 2; a pick never waits, and its answer is only seat, slot and reason.
//   C. Critic picks: pickCritic answers the same way whatever the authors; the pool keeps critic runs to their cap.
//   D. unavailable: not a run slot, busy with another part, or ''; dispatch.mjs's owner wait and seat-place.mjs's busy
//      test also read the older busy words; a slot left out by busy, exclude or avoid is never picked; the old options
//      change nothing; a reading under 100% holds nothing.
//   E. Limit holds from the limit reader's readings: a refused reading holds every new run at the pool's start gate,
//      every kind and every model, until the reset it reported and not one second after; restingUntil and markResting
//      give its clear time and write nothing; a pick asks no gate; an unreadable limit file or a failing reader fails
//      closed.
// Scratch: %TEMP%\hq-sched-lite-<pid>-<hex> (tests/lib/scratch.mjs), removed at exit unless --keep. HQ_ENV is its state
// folder and HQ_REAL_ENV this worktree, set before anything loads; HQ and the CLI's config folder variable are dropped.
// The memory and disk readings are stand-ins (resources.mjs _internals), so the machine's own free memory and disk never
// refuse a start. No server, no port, no network, no child process, nothing paid, nothing written in the repo.
//
//   node tests/sched/scheduler-lite.mjs [--keep]
//
// Prints PASS or FAIL per check and "scheduler-lite: <n> passed, <m> failed"; exit 0 only with no FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Before anything loads: no live state folder and no inherited seams. The CLI's config folder variable is dropped too.
const CFG_VAR = 'CLAUDE_CONFIG_DIR';
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|MOCK_.*|HQ_RESOURCES_.*|HQ_BRAKE_.*|HQ_MAX_WORKERS|HQ_WORKER_.*)$/i.test(k) || k === CFG_VAR) delete process.env[k];
delete process.env.HQ;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'scheduler');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('sched-lite');
const STATE = path.join(SCRATCH, 'state');
const RT = (...f) => path.join(STATE, 'runtime', ...f);
fs.mkdirSync(RT(), { recursive: true });
process.env.HQ_ENV = STATE;
process.env.HQ_REAL_ENV = ROOT;
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'tools', 'lib', f)).href);
const C = await lib('config.mjs');
const U = await lib('usage.mjs');
const S = await lib('slots.mjs');
const RS = await lib('resources.mjs');
const R = await lib('routing.mjs');
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
if (!C.IS_SCRATCH || !inside(U.limitsDir(), STATE)) { console.log('refusing: the state folder is not this run\'s scratch folder'); process.exit(2); }
// stand-in readings: the memory gate and the disk gate let every start through here
RS._internals.setReader(() => ({ availGB: 20, commitPct: 50, headroomGB: null }));
RS._internals.setDisk(() => 100);

// ---------- harness ----------
let pass = 0, fail = 0;
const json = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}`); return; }
  fail++;
  console.log(`FAIL ${name}`);
  if (detail !== '') console.log(`     ${String(detail).slice(0, 800)}`);
}
async function section(name, fn) {
  console.log(`\n-- ${name}`);
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  check(`${name}: ran without error`, !err, err ? String(err?.stack || err).split('\n').slice(0, 4).join(' | ') : '');
}
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
const show = (o) => json(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v instanceof Set ? [...v] : v])));

// ---------- slots and the reference ----------
const K = () => S.poolSize();
const slotsOf = (k) => Array.from({ length: k }, (_, i) => `slot-${i + 1}`);
const allBut = (slot, k = K()) => slotsOf(k).filter((s) => s !== slot);
// the first export, under the name dispatch.mjs imports
const pick = (o) => R.pickSeat(o);
const LINE = "import { pickSeat, pickCritic, markResting, restingUntil, seatFacts, seatPolicy, unavailable, PERSONAS } from './routing.mjs';";
const FREE = (slot) => ({ seat: slot, slot, reason: '' });
const NONE = (k) => ({ seat: null, slot: null, reason: `${S.WAIT_SLOT} (none of the ${k} is free for this run)` });
const code24 = { n: 3, estMinutes: 24, kind: 'code' };
// The reference: what one sign-in with K run slots answers for any call form. The lowest of slot-1 to slot-K that is
// neither busy, excluded nor avoided (each a Set, a list or one id); prefer first when it is one of them and not left
// out; every other option changes nothing.
const idsOf = (v) => (v == null ? [] : typeof v === 'string' ? [v] : [...v]);
function refPick({ busy = null, exclude = null, avoid = null, prefer = null } = {}) {
  const k = K(), all = slotsOf(k), out = new Set([...idsOf(busy), ...idsOf(exclude), ...idsOf(avoid)]);
  const slot = typeof prefer === 'string' && all.includes(prefer) && !out.has(prefer) ? prefer : all.find((s) => !out.has(s)) || null;
  return slot ? FREE(slot) : NONE(k);
}
// The call forms dispatch.mjs uses and its old ones (persona, anyPersona and an org, which change nothing), crossed:
// every role of the shim's list, with and without anyPersona and an org; busy
// as nothing, an empty list, one id, a list, a Set, every slot but the last and every slot; prefer a slot past slot-2,
// slot-1, a fixture label or nothing; and the rest dispatch passes (part, task, waitedMs, exclude, avoid; an old allowApi), one
// id or a role name where a slot id would go too.
function* callForms(k) {
  const busies = [null, [], 'slot-1', ['slot-2'], new Set(['slot-1', 'slot-3']), allBut(`slot-${k}`, k), new Set(slotsOf(k))];
  const extras = [
    {},
    { part: code24, task: { id: 'task-a' }, waitedMs: 0 },
    { part: { n: 1, estMinutes: 5, kind: 'write', model: 'model-b' }, task: { id: 'task-b', allowModelHints: true }, waitedMs: 3600000, allowApi: true },
    { exclude: ['slot-1'], avoid: new Set(['slot-2']) },
    { exclude: 'slot-3', avoid: ['writer'] },
  ];
  for (const persona of R.PERSONAS) for (const anyPersona of [false, true]) for (const preferOrg of [null, 'project-b']) {
    for (const busy of busies) for (const prefer of [null, 'slot-4', 'slot-1', 'worker-1']) for (const extra of extras) yield { persona, anyPersona, preferOrg, busy, prefer, ...extra };
  }
}

// ---------- recorded states ----------
// "+12m" / "-30m": minutes from now, as epoch seconds (the unit of rate_limit_event times)
function at(v, now) {
  if (typeof v === 'string') { const m = v.match(/^([+-]\d+)m$/); return m ? Math.round((now + Number(m[1]) * 60000) / 1000) : v; }
  if (Array.isArray(v)) return v.map((x) => at(x, now));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, at(x, now)]));
  return v;
}
// Writes a recorded state into the scratch state folder through the real reader (fromStream, then record): one limits
// file for the one sign-in, the readings stamped a second apart in file order, so the last one in the file is the
// newest; the state's policy goes to runtime/hq-config.json (the shim reads none of it). Returns the time it was applied
// and the state's rests, each with its clear time in ms. st: a state made up in this file instead of the fixture.
function apply(name, st = JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'))) {
  const now = Date.now();
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  writeJson(RT('hq-config.json'), st.policy || {});
  const readings = Object.entries(st.limits || {}).flatMap(([label, list]) => list.map((x) => ({ label, ...x })));
  readings.forEach(({ label, model, event }, i) => {
    const r = U.fromStream(at(event, now), { model });
    if (!r) throw new Error(`${name}: reading ${i + 1} is not a rate_limit_event`);
    U.record(label, { ...r, at: new Date(now - (readings.length - i) * 1000).toISOString() });
  });
  S._internals.setUsageLib(null);
  return { now, rests: Object.values(st.rests || {}).flat().map((x) => ({ ...x, untilMs: at(x.until, now) * 1000 })) };
}
const STATES = ['fits', 'wait', 'wait-rest', 'warm', 'none'];
// One sign-in's reading 12 minutes before its five-hour reset, at 92% (a warning, nothing held), made up here: no
// assertion reads the move-after policy or the per-worker limit windows of wait.json.
const NEAR = { limits: { run: [{ model: null, event: { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.92, resetsAt: '+12m', unifiedWindows: { five_hour: { utilization: 0.92, resetsAt: '+12m' }, seven_day: { utilization: 0.35, resetsAt: '+7822m' } } } } }] } };

// =====================================================================
await section('A. the routing contract', async () => {
  check('routing answers markResting and restingUntil itself, from the slot pool\'s limit reader; readResting is gone with rests.mjs', typeof R.markResting === 'function' && typeof R.restingUntil === 'function' && !('readResting' in R));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8');
  check('the dispatch.mjs import line from routing.mjs is unchanged', src.split(/\r?\n/).includes(LINE));
  const names = [...src.matchAll(/import \{([^}]*)\} from '\.\/routing\.mjs'/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()).filter(Boolean));
  check('every name dispatch.mjs imports from routing.mjs is exported', names.length > 0 && names.every((n) => n in R), names.filter((n) => !(n in R)).join());
  fs.rmSync(RT('limits'), { recursive: true, force: true });
  const h = S.limitHold();
  check('the slot pool reads limits through the limit reader: with no reading yet it says so (readable, not held)', !!h && !h.unreadable && h.held === false && h.reason === 'no limit reading yet', json(h));
  const facts = (k) => Object.fromEntries(slotsOf(k).map((s) => [s, { slot: s, enabled: true }]));
  const f5 = R.seatFacts();
  RS._internals.setConfig({ runSlots: 2 });
  const f2 = R.seatFacts();
  RS._internals.setConfig(null);
  check('seatFacts lists exactly the K run slots, each enabled: slot-1 to slot-5 by default, slot-1 and slot-2 with runSlots 2', json(f5) === json(facts(5)) && json(f2) === json(facts(2)), json([f5, f2]));
  check('seatPolicy is {} for any id; PERSONAS is the generic role list, frozen; no API sign-in list is exported', ['slot-1', 'worker-1', undefined].every((s) => json(R.seatPolicy(s)) === '{}') && json(R.PERSONAS) === json(['engineer', 'tester', 'researcher', 'writer', 'operator']) && Object.isFrozen(R.PERSONAS) && !('API_SEATS' in R));
  const before = R.limitsOf('slot-1');
  apply('fits');
  const l = R.limitsOf('slot-1'), l2 = R.limitsOf('worker-1');
  check('limitsOf answers the one sign-in\'s last limit reading for any id: null with none, else the newest reading (88%, from the label that recorded last)', before === null && l?.session?.pct === 88 && l.label === 'worker-2' && json(l.session) === json(l2?.session) && l.asOf === S.lastLimits()?.asOf, json({ before, pct: l?.session?.pct, label: l?.label }));
});

await section('B. picks on recorded states', async () => {
  for (const name of STATES) {
    apply(name);
    let n = 0;
    const bad = [];
    for (const k of [5, 2]) {
      RS._internals.setConfig(k === 5 ? null : { runSlots: k });
      for (const args of callForms(k)) {
        const a = pick(args), b = refPick(args);
        n++;
        if (json(a) !== json(b)) bad.push(`${show(args)}: ${json(a)} vs ${json(b)}`);
      }
    }
    RS._internals.setConfig(null);
    check(`every call form picks exactly as the reference on ${name} (${n} calls, K 5 and K 2)`, !bad.length, bad.slice(0, 2).join(' | '));
  }
  apply('near', NEAR);
  const only = pick({ persona: 'engineer', busy: allBut('slot-5') });
  check('a pick never waits for a reset: with the one sign-in\'s reset 12 min away the only free slot takes it, and the answer is only seat, slot and reason', json(only) === json(FREE('slot-5')), json(only));
  apply('fits');
  const plain = pick({ persona: 'engineer' }), small = pick({ persona: 'engineer', part: { n: 3, estMinutes: 10, kind: 'write' } });
  check('a part changes nothing: the same lowest free slot as without one, with no note', json(small) === json(plain) && plain.slot === 'slot-1' && !('note' in small), json([plain, small]));
  const busy1 = pick({ persona: 'engineer', busy: new Set(['slot-1']), part: code24 });
  check('with a part and slot-1 busy, slot-2 takes it now, with no wait', busy1.slot === 'slot-2' && !('waitFor' in busy1), json(busy1));
  const none = pick({ persona: 'engineer', busy: new Set(slotsOf(5)), part: code24 });
  check('no free slot at all: null, with the pool\'s wait reason and no reset to wait for', json(none) === json(NONE(5)) && !('waitFor' in none) && !('note' in none), json(none));
  const late = pick({ persona: 'engineer', busy: new Set(slotsOf(5)), part: code24, waitedMs: 60 * 60000 });
  check('no free slot after an hour of waiting: still null, nothing to move to', json(late) === json(NONE(5)), json(late));
  apply('none');
  const a = pick({ persona: 'engineer' }), b = pick({ persona: 'engineer', part: code24 });
  const c = pick({ persona: 'engineer', preferOrg: 'project-b' }), d = pick({ persona: 'engineer', preferOrg: 'project-b', part: code24 });
  check('with no readings at all, a part or an org changes nothing: slot-1 every time', [a, b, c, d].every((x) => json(x) === json(FREE('slot-1'))) && S.lastLimits() === null, json([a, b, c, d]));
});

await section('C. critic picks', async () => {
  apply('fits');
  const byAuthors = [null, [], ['slot-1'], ['slot-1', 'slot-2'], ['worker-1']].map((authors) => R.pickCritic({ authors }));
  check('pickCritic answers the lowest free slot whatever the authors (any slot may review, its author\'s slot too)', byAuthors.every((p) => json(p) === json(FREE('slot-1'))), json(byAuthors));
  let n = 0;
  const bad = [];
  for (const k of [5, 2]) {
    RS._internals.setConfig(k === 5 ? null : { runSlots: k });
    for (const busy of [null, [], 'slot-1', ['slot-2'], new Set(['slot-1', 'slot-3']), allBut(`slot-${k}`, k), new Set(slotsOf(k))]) {
      for (const avoid of [null, ['slot-1'], new Set(['slot-2', 'slot-3']), 'slot-4', ['tester']]) {
        for (const authors of [null, [], ['slot-1'], ['worker-1', 'worker-2']]) {
          const x = R.pickCritic({ authors, busy, avoid }), y = refPick({ busy, avoid });
          n++;
          if (json(x) !== json(y)) bad.push(`${show({ authors, busy, avoid })}: ${json(x)} vs ${json(y)}`);
        }
      }
    }
  }
  RS._internals.setConfig(null);
  check(`pickCritic leaves out busy and avoided slots exactly as the reference (${n} calls, K 5 and K 2)`, !bad.length, bad.slice(0, 2).join(' | '));
  const lone = pick({ persona: 'tester', busy: allBut('slot-3') }), loneCritic = R.pickCritic({ authors: ['slot-1'], busy: allBut('slot-3') });
  check('the only free slot takes both a work run and a critic run', lone.slot === 'slot-3' && loneCritic.slot === 'slot-3', json([lone, loneCritic]));
  const full = R.pickCritic({ authors: ['slot-1'], busy: new Set(slotsOf(5)) });
  check('every slot busy: pickCritic answers null with the pool\'s wait reason', json(full) === json(NONE(5)), json(full));
  // its successor: dispatch.mjs (part 47) asks slots.mjs acquire with kind critic, which keeps critic runs to criticCap(K)
  const now = Date.now();
  const runs = [['c1', 'critic'], ['c2', 'critic'], ['c3', 'critic'], ['w1', 'work']].map(([runId, kind]) => S.acquire({ runId, kind, now }));
  check('the pool keeps critic runs to their cap (2 on K 5): a third critic waits for a critic slot, a work run still takes slot-3', runs[0].slot === 'slot-1' && runs[1].slot === 'slot-2' && runs[2].ok === false && runs[2].gate === 'slot' && runs[2].reason === 'waiting for a free critic slot (2 of 2 in use)' && runs[3].ok === true && runs[3].slot === 'slot-3', json(runs));
  for (const id of ['c1', 'c2', 'c3', 'w1']) S.release(id);
});

await section('D. unavailable', async () => {
  apply('fits');
  const BUSY = 'busy with another part';
  check('a busy slot: unavailable says "busy with another part" (the words dispatch matches), with busy as a Set, a list or one id; a free slot answers \'\'', R.unavailable('slot-2', { busy: new Set(['slot-2']) }) === BUSY && R.unavailable('slot-2', { busy: ['slot-1', 'slot-2'] }) === BUSY && R.unavailable('slot-2', { busy: 'slot-2' }) === BUSY && R.unavailable('slot-2', { busy: ['slot-1'] }) === '' && R.unavailable('slot-2') === '');
  // a part queued before the rename may still carry the older words, which named the product before "part" (built
  // here, so the tree keeps no copy of them): dispatch.mjs's owner wait and seat-place.mjs's busy test read both
  const OLD = BUSY.replace(/ part$/, ' HQ part');
  const SP = await lib('flow/seat-place.mjs');
  const busyOffer = (why) => json(SP.candidates({ seats: ['slot-2'], why: () => why }));
  check('seat-place.mjs candidates offers a slot as busy on the new words and on the older ones, and drops one that cannot work', OLD !== BUSY && busyOffer(BUSY) === json([{ seat: 'slot-2', free: false }]) && busyOffer(OLD) === json([{ seat: 'slot-2', free: false }]) && busyOffer('not a run slot') === json([]), json({ OLD, now: busyOffer(BUSY), old: busyOffer(OLD) }));
  const ownerWait = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'dispatch.mjs'), 'utf8').match(/if \(\/(busy with another[^/]*)\/\.test\(why\)\) return \{ why: `waiting for its owner/);
  const ownerRe = ownerWait && new RegExp(ownerWait[1]);
  check('dispatch.mjs waits for a busy owner on the new words and on the older ones, not on another reason', !!ownerRe && ownerRe.test(BUSY) && ownerRe.test(OLD) && !ownerRe.test('not a run slot'), ownerWait ? ownerWait[1] : 'the owner wait line is not found');
  const odd = ['worker-1', 'main', '', null, undefined, 42, 'slot-0', 'slot-6'];
  RS._internals.setConfig({ runSlots: 2 });
  const k2 = [R.unavailable('slot-3'), R.unavailable('slot-2')];
  RS._internals.setConfig(null);
  check('an id that is not one of the K slots: "not a run slot" (a fixture label, main, empty, none, a number, slot-0, slot-6 on K 5, slot-3 on K 2)', odd.every((s) => R.unavailable(s) === 'not a run slot') && k2[0] === 'not a run slot' && k2[1] === '', json([odd.map((s) => R.unavailable(s)), k2]));
  const opts = { ignoreInteractive: true, model: 'model-a', urgent: true };
  check('the old options change nothing (ignoreInteractive, model, urgent): the same answer for a free slot and a busy one', R.unavailable('slot-1', opts) === '' && R.unavailable('slot-1', { ...opts, busy: new Set(['slot-1']) }) === BUSY);
  const X = 'slot-3';
  const leftOut = (way, also = []) => (way === 'busy' ? { busy: [X, ...also] } : way === 'exclude' ? { exclude: [X], busy: also } : { avoid: new Set([X]), busy: also });
  for (const way of ['busy', 'exclude', 'avoid']) {
    const others = allBut(X);
    const picks = [
      pick({ persona: 'researcher', ...leftOut(way) }),
      pick({ persona: 'researcher', prefer: X, ...leftOut(way) }),
      pick({ persona: 'researcher', ...leftOut(way, ['slot-1']) }),
      pick({ persona: 'engineer', anyPersona: true, ...leftOut(way, others) }),
      pick({ persona: 'engineer', anyPersona: true, part: code24, ...leftOut(way, others) }),
      pick({ persona: 'researcher', prefer: X, part: { n: 1, estMinutes: 5, kind: 'write' }, ...leftOut(way) }),
    ];
    // pickCritic takes busy and avoid (dispatch gives it no exclude)
    const critics = way === 'exclude' ? [] : [R.pickCritic({ authors: ['slot-1'], ...leftOut(way) }), R.pickCritic({ authors: ['slot-1'], ...leftOut(way, others) })];
    const all = [...picks, ...critics];
    check(`a slot left out by ${way} is never picked (pick, prefer, anyPersona, with a part${critics.length ? ', pickCritic' : ''}); with every other slot busy the answer is null`, all.every((p) => p.seat !== X && p.slot !== X) && picks[0].slot === 'slot-1' && picks[2].slot === 'slot-2' && picks[3].seat === null && picks[4].seat === null && (!critics.length || (critics[0].slot === 'slot-1' && critics[1].seat === null)), json(all.map((p) => p.seat)));
  }
  const free = [];
  for (const [name, st] of [['fits'], ['near', NEAR], ['warm']]) { apply(name, st); free.push(...slotsOf(K()).map((s) => R.unavailable(s))); }
  check('a reading under 100% holds nothing (allowed at 88%, a warning at 92%, a warning at 93% whose reset passed): every slot is available on fits, the made-up reading near its reset and warm', free.length === 15 && free.every((w) => w === ''), json([...new Set(free)]));
});

await section('E. limit holds from the limit reader\'s readings', async () => {
  const { now, rests } = apply('wait-rest');
  const resetMs = at('+6m', now) * 1000;
  const held = (why) => typeof why === 'string' && why.startsWith(`${S.WAIT_LIMIT}: the session limit was reached (from a run's stream); new runs wait for the reset it reported; clears at `);
  const ids = slotsOf(K());
  const whys = ids.flatMap((s) => [R.unavailable(s), R.unavailable(s, { model: 'model-a' }), R.unavailable(s, { model: 'model-b', ignoreInteractive: true })]);
  const untils = ids.flatMap((s) => [R.restingUntil(s), R.restingUntil(s, 'model-a'), R.restingUntil(s, 'model-b')]);
  check('a refused session reading holds every slot for every model: unavailable gives the limit gate\'s reason, restingUntil the reset it reported (in 6 min)', whys.every(held) && untils.every((u) => u === resetMs), json({ why: whys[0], untils: [...new Set(untils)], resetMs }));
  const v = S.check({ kind: 'work', now });
  check('the start gate waits for that reset: check refuses at the limit gate with its clear time', v.ok === false && v.slot === null && v.gate === 'limit' && v.untilMs === resetMs && v.until === new Date(resetMs).toISOString() && held(v.reason), json(v));
  const asks = ['work', 'critic', 'planner', 'short', 'report'].map((kind, i) => S.acquire({ runId: `h${i + 1}`, kind, now }));
  check('every run kind waits at the limit gate (the first gate) and nothing is booked', asks.every((x) => x.ok === false && x.gate === 'limit' && x.untilMs === resetMs) && S.liveRuns().length === 0 && S.freeCount() === K(), json(asks.map((x) => x.gate)));
  check('a pick asks no gate: with the limit in force it still answers slot-1 (the start gate is the one that waits)', json(pick({ persona: 'engineer', part: code24 })) === json(FREE('slot-1')) && json(R.pickCritic({ authors: ['slot-2'] })) === json(FREE('slot-1')));
  const file = path.join(U.limitsDir(), U.LIMITS_FILE), text0 = fs.readFileSync(file, 'utf8'), list0 = json(fs.readdirSync(RT()).sort());
  check('markResting answers the later of the limit reader\'s clear time and the reset it is given: the recorded rest (the same reset) gives that reset', rests.length === 1 && rests[0].untilMs === resetMs && R.markResting('slot-2', rests[0].untilMs, rests[0].reason, { type: rests[0].type, model: rests[0].model }) === resetMs, json(rests));
  const later = at('+20m', now) * 1000;
  check('a later reset wins, given in ms, epoch seconds or ISO; an earlier one gives the reader\'s clear time', R.markResting('slot-2', later) === later && R.markResting('slot-2', later / 1000) === later && R.markResting('slot-2', new Date(later).toISOString()) === later && R.markResting('slot-2', resetMs - 60000) === resetMs);
  check('markResting writes nothing: the limits file and the runtime folder are as they were', fs.readFileSync(file, 'utf8') === text0 && json(fs.readdirSync(RT()).sort()) === list0);
  const before = S.check({ kind: 'work', now: resetMs - 1000 }), after = S.acquire({ runId: 'r1', kind: 'work', now: resetMs });
  check('held one second before the reset and not one second after: at the reset a run takes slot-1', before.gate === 'limit' && after.ok === true && after.slot === 'slot-1', json({ before, after }));
  S.release('r1');
  apply('fits');
  const t0 = Date.now(), fb = R.markResting('slot-1', null), t1 = Date.now();
  check('with no limit in force and no reset given, markResting answers now plus the fallback (15 min), and restingUntil 0', fb >= t0 + S.LIMIT_FALLBACK_MS && fb <= t1 + S.LIMIT_FALLBACK_MS && S.LIMIT_FALLBACK_MS === 15 * 60000 && R.restingUntil('slot-1') === 0, json({ fb, t0, t1 }));
  fs.writeFileSync(file, '{ not json');
  const hold = S.limitHold(), why = R.unavailable('slot-1'), crit = S.check({ kind: 'critic' });
  const UNREAD = `${S.WAIT_LIMIT}: the limit reading cannot be read (the limit file is there but cannot be read), so no run starts until it can`;
  check('a limits file that is there but cannot be read fails closed: unavailable and the start gate refuse at the limit gate', hold.unreadable === 'the limit file is there but cannot be read' && why === UNREAD && crit.ok === false && crit.gate === 'limit' && crit.reason === UNREAD && crit.untilMs === null, json({ hold, why, crit }));
  const boom = () => { throw new Error('stand-in reader failure'); };
  R._setUsageLib({ readLimits: boom, startHold: boom });
  const why2 = R.unavailable('slot-1');
  R._setUsageLib(null);
  check('a limit reader that fails fails closed too (the _setUsageLib seam), and null restores the real reader', why2 === `${S.WAIT_LIMIT}: the limit reading cannot be read (the limit reader failed (Error)), so no run starts until it can` && S.limitHold().unreadable === 'the limit file is there but cannot be read', why2);
  fs.rmSync(RT('limits'), { recursive: true, force: true });
});

RS._internals.setConfig(null);
RS._internals.setReader(null);
RS._internals.setDisk(null);
S._internals.setUsageLib(null);
S._internals.reset();
console.log(`\nscheduler-lite: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
