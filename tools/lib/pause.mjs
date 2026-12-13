// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The pause and stop switch: the paused key of runtime/modes.json (the shared mode file of tools/lib/modes.mjs), a
// second record of it in runtime/pause-hold.json, plus the daily spend caps of budget.mjs.
// Fail closed: the switch is on while either record says on. A modes.json that exists but
// cannot be read (not JSON, not an object; a read error other than a missing file, after a short retry for a file a
// writer is renaming) reads as on, and so does a pause-hold.json that cannot be read; a resume rewrites both. A missing
// modes.json, or one whose paused.on is not true, does not lift a pause that pause-hold.json still holds, and a
// missing pause-hold.json does not lift one this process wrote (its own copy in memory, below). A fresh state folder
// with neither file reads off, as does a missing or false key. Only writePaused({ on: false }) clears the hold, in both
// files and in memory. A pause-hold.json that reads off decides over memory, because the CLI resumes in its own process
// while the server runs; so a run that rewrote both files to off would lift it as that resume does (the two cannot be
// told apart here): the guard's path fence keeps every file in runtime/ out of a run's reach.
//   readPaused()                      { on, since, by }, plus reason while a pause that gave one is on (an unreadable
//                                     record gives the reason that names the file). While the switch is off and the
//                                     spend caps hold (budget.mjs spendHold) it reports { on: true, since, by:
//                                     'spend-cap', reason }: a resume does not lift a spend hold; the next local day,
//                                     a higher cap or the missing price does.
//   writePaused({ on, by, reason })   re-reads modes.json, fills in the defaults of tools/lib/modes.mjs, keeps every
//                                     other field, sets paused (a re-pause keeps the first since, also one only the
//                                     hold file still had), bumps version, writes it atomically; writes the same
//                                     paused object to pause-hold.json (first when it turns on, last when it turns
//                                     off, so a write that fails halfway leaves it on) and keeps it in memory; returns
//                                     { paused, changes, text } and logs nothing: for a caller that writes the one
//                                     event itself once its own work is done (the pause route counts the runs it
//                                     stopped)
//   setPaused({ on, by, reason })     writePaused plus its one event; returns paused
//   holdFile()                        runtime/pause-hold.json of the state folder
// reason is optional. A pause that gives one stores it as paused.reason; a pause without one, and every resume, leaves
// no reason key. Each setPaused write is logged by exactly one pause-on or pause-off event naming the actor and the
// changed keys (paused.on, paused.since, paused.by, paused.reason, old -> new); a writer that names no actor is
// recorded as 'unknown'.
// The dispatcher reads it on every tick (tools/lib/dispatch.mjs), so a pause written by any writer, or a spend hold,
// means nothing new starts and the runs in flight stop and re-queue with their sessions.
// Imports config.mjs, events.mjs, modes.mjs and budget.mjs, none of which imports this module.
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from './config.mjs';
import { emitEvent } from './events.mjs';
import { defaultModes as modesDefaults } from './modes.mjs';
import { spendHold } from './budget.mjs';

export const modesFile = () => path.join(ENV, 'runtime', 'modes.json');
export const holdFile = () => path.join(ENV, 'runtime', 'pause-hold.json');
// The whole shared-contract object with every default (what a missing file means): the one tools/lib/modes.mjs
// keeps, so a write here brings back no key that module dropped.
export function defaultModes() { return modesDefaults(); }

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
// cur with every key of dflt it lacks filled in (nested objects too); cur's own values and extra keys win.
function fill(cur, dflt) {
  if (!isObj(cur)) return dflt;
  const out = { ...cur };
  for (const [k, v] of Object.entries(dflt)) out[k] = k in cur ? (isObj(v) && isObj(cur[k]) ? fill(cur[k], v) : cur[k]) : v;
  return out;
}
// One JSON object file: { state: 'missing' } (no file), { state: 'ok', value } or { state: 'bad' } (any other read
// error, not JSON, not an object). A busy file (a writer's rename on Windows) or text that does not parse is read again
// a few times over about 100 ms first, so a write in progress does not read as bad.
function readObject(file) {
  for (let n = 0; ; n++) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return isObj(j) ? { state: 'ok', value: j } : { state: 'bad' };
    } catch (e) {
      if (e?.code === 'ENOENT') return { state: 'missing' };
      if (n >= 20 || !(e instanceof SyntaxError || ['EBUSY', 'EPERM', 'EACCES'].includes(e?.code))) return { state: 'bad' };
      sleepSync(5);
    }
  }
}
function readModes() { const r = readObject(modesFile()); return r.state === 'ok' ? r.value : null; }

// This process's own copy of the hold, by file: what it last wrote, or last read from a hold file it could read. It
// stands in for a hold file that is gone, so deleting the file does not lift a pause this process knows of.
const HOLD = new Map();
const pausedOf = (p) => {
  const out = { on: true, since: p.since ?? null, by: p.by ?? null };
  if (typeof p.reason === 'string' && p.reason) out.reason = p.reason;
  return out;
};
const badRecord = (file) => ({ on: true, since: null, by: null, reason: `Pause switch: ${path.basename(file)} in the runtime folder could not be read, so the pause holds (fail closed). A resume rewrites it.` });

// On while either record says on: modes.json's paused.on true, pause-hold.json's on true (or this process's copy when
// that file is gone), or either file there but unreadable. Only on: true pauses; anything else (false, missing, a
// string) is off. A switch that is off gives way to a spend hold.
export function readPaused() {
  const m = readObject(modesFile());
  const hf = holdFile();
  const h = readObject(hf);
  if (h.state === 'ok') HOLD.set(hf, h.value.on === true ? pausedOf(h.value) : { on: false });
  if (m.state === 'bad') return badRecord(modesFile());
  const p = m.state === 'ok' ? m.value.paused : null;
  if (isObj(p) && p.on === true) return pausedOf(p);
  if (h.state === 'bad') return badRecord(hf);
  const held = HOLD.get(hf);
  if (held?.on === true) return { ...held };
  const out = isObj(p) ? { on: false, since: p.since ?? null, by: p.by ?? null } : { on: false, since: null, by: null };
  let s = null;
  try { s = spendHold(); } catch {}
  return s?.held ? { on: true, since: s.since, by: s.by, reason: s.reason } : out;
}

// tmp + rename; Windows refuses a rename onto a file a reader has open for a moment, so retry briefly
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}

// "paused.on false -> true; paused.since null -> "2027-..."" (as modes.mjs changesText), or "no key changed"
const pausedChanges = (was, now) => ['on', 'since', 'by', 'reason'].filter((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(now[k] ?? null)).map((k) => ({ key: `paused.${k}`, from: was[k] ?? null, to: now[k] ?? null }));
const changesLine = (list) => list.map((c) => `${c.key} ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`).join('; ') || 'no key changed';

export function writePaused({ on, by = 'unknown', reason = null } = {}) {
  if (typeof on !== 'boolean') throw new TypeError('on must be true or false');
  const cur = readModes();
  const next = fill(cur, defaultModes());
  const version = Number.isInteger(cur?.version) ? cur.version : 1;
  next.version = version + 1;
  // re-pausing while paused keeps the first since (when the pause began), also when only the hold still had it; by
  // and version update as usual
  const hf = holdFile();
  const h = readObject(hf);
  const kept = h.state === 'ok' ? h.value : HOLD.get(hf);
  const sinceOf = (p) => (isObj(p) && p.on === true && typeof p.since === 'string' && p.since ? p.since : null);
  const was = sinceOf(cur?.paused) || sinceOf(kept);
  const before = isObj(cur?.paused) ? cur.paused : { on: false, since: null, by: null };
  const why = on && reason != null ? String(reason).trim() : '';
  next.paused = { on, since: (on && was) || new Date().toISOString(), by: String(by || 'unknown'), ...(why ? { reason: why } : {}) };
  const holdText = JSON.stringify(next.paused, null, 2) + '\n';
  // a pause: memory and the hold file first; a resume: the hold goes last, once modes.json says off
  if (on) { HOLD.set(hf, pausedOf(next.paused)); writeAtomic(hf, holdText); }
  writeAtomic(modesFile(), JSON.stringify(next, null, 2) + '\n');
  if (!on) { writeAtomic(hf, holdText); HOLD.set(hf, { on: false }); }
  const changes = pausedChanges(before, next.paused);
  return { paused: { ...next.paused }, changes, text: `${changesLine(changes)} (version ${next.version})` };
}

export function setPaused({ on, by = 'unknown', reason = null } = {}) {
  const w = writePaused({ on, by, reason });
  const who = w.paused.by;
  emitEvent(on ? { type: 'pause-on', level: 'high', text: `Kill switch on (by ${who}): ${w.text}` } : { type: 'pause-off', level: 'info', text: `Kill switch off (by ${who}): ${w.text}` });
  return w.paused;
}
