// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The weekly reserve, server side. The owner may keep a share of the sign-in's all-models week for their own use near
// the weekly reset: while too little of the week is left, Partwise starts nothing new. The rule itself lives once in
// dashboard/lib/reserve-rule.js (the server and the dashboard load the same copy); this file reads the setting and the
// reading, answers the start gate, records what changes, asks for a fresh reading, and writes the setting and the
// one-part override.
//
// The id: Partwise runs under one sign-in, 'main' (hq.mjs SIGN_IN's own name for it), shown as "Your sign-in". Every
// run slot (slot-1 to slot-K) runs under it, so a reserve that holds holds every new start on every slot.
// The setting: runtime/hq-config.json seats.<id>.reserve (the rule's shape) and seats.<id>.lastResort (true: its slots
// are picked last). A missing or bad reserve is off and never throws. The file is read with a last good copy: a file
// that is there but cannot be read or parsed keeps the last good setting (a bad read never switches a reserve off); a
// file that is gone is no setting.
// The reading: usage.mjs readLimits(null).weekly.all, the all-models week the overview shows (pct, resetAt, asOf).
// Missing, bad (no figure or no time), older than staleMinutes or from before its reset counts as stale: a reserve that
// is on with floor rows holds until a fresh one comes.
//
// The gate (reserveGate) answers every new start: slots.mjs check (work and short runs, and any check or acquire) and
// sched/caps.mjs limitStart (critic, planner and report starts). A run already going is never touched. A part pinned to
// a slot waits with the line like any other part (dispatch.mjs's wait path) and is never moved; priority does not lift
// the reserve. Only the owner's override for one part does (part.reserveOverride, set through POST
// /api/v2/reserve/<id>/override or partwise reserve --override): it lets that part's work and critic starts through.
// Armed (armReserve, which dispatch.mjs gives "this process runs the dispatcher"), the gate also:
//   - asks usage-read.mjs for one fresh reading while the reserve is on, has rows and its reading is stale: one read at
//     a time, none again for RETRY_MS after one that failed, never while the memory gate refuses (slots.mjs asks the
//     reserve after the memory and disk gates; dispatch.mjs asks admission before limitStart). The line says it waits
//     for the reading, then why there is none when the read failed;
//   - writes reserve-hold and reserve-release on a change of state only (a hold that only waits for a read in flight
//     is no change yet: the read's answer decides). The last state is kept in
//     runtime/reserve-state.json, so a restart repeats no event.
// Unarmed (a CLI read, the API in a server that does not dispatch) it only reads.
//
//   SIGN_IN, LABELS, reserveIds()     'main', { main: 'Your sign-in' }, the ids the reserve is kept for
//   reserveNow()                      the reserve's clock in ms (Date.now; tests set it): the API's read asks it
//   EVENT_TYPES, RETRY_MS, STATE_NAME the four event types, the refresh back-off (10 min), 'reserve-state.json'
//   signInOf(slotId)                  the sign-in a run slot runs under: always 'main' here (tests may map slots to
//                                     made-up sign-ins through _internals.setSignInOf)
//   readSetting(id)                   { raw, settings (null: off), lastResort }
//   orderLast(list, idOf)             a copy of list with every item whose sign-in is picked last (lastResort) moved to
//                                     the end, in order; nothing is left out. With one sign-in it changes no order
//   readWeek(now)                     { kind: ok | missing | bad, reading: { usedPct, resetMs, readingMs } | null, why }
//   reserveView(id, { now })          the row the API, the CLI and the gate read: { id, label, on, settings,
//                                     lastResort, reading, usedPct, leftPct, resetAt, readingAt, stale, daysLeft,
//                                     floorPct, next: { at, floorPct, words } | null, held, until, line, chip }. Reads
//                                     only
//   reserveGate({ id, part, now, refresh })   null when a start may go on, else { reason, untilMs }: reason is the
//                                     line ('holds its weekly reserve: 6% left, keeps 20% until Sat 07:30'). Never
//                                     throws: an error inside holds, with its own line (fail closed)
//   armReserve(fn)                    dispatch.mjs: () => DISPATCHER.running
//   overrideOn(part, id)              whether the owner lifted the reserve for this part
//   setReserve({ id, reserve, lastResort, by, now })   the one validated writer of the setting (the API route and the
//                                     CLI): { ok: true, id, changed, row } or { ok: false, status: 400 | 404 | 503,
//                                     error }. Writes only that id's two keys (config.mjs writeSeatKeys, atomic) and one
//                                     reserve-setting event when something changed
//   overridePart({ id, task, part, by, now, store })   the one-part override: part.reserveOverride = { id, by, at } on
//                                     the part's status.json (store: the dispatcher's own loadPart and savePart in the
//                                     server, else the file itself) and one reserve-override event. { ok: true, id,
//                                     task, part, changed, override, row } or { ok: false, status: 400 | 404 | 409 |
//                                     503, error }
//   RESERVE_USAGE, reserveCli(args, io, { inRun, now })   partwise reserve (tools/lib/cli.mjs): no flag reads; a flag
//                                     writes through setReserve or overridePart straight to the state folder, no server
//                                     needed. A write or an override refuses inside a run (inRun: the run marker's name)
// Tests: _internals.setSignInOf(fn), setRefresher(fn) (a stand-in for the usage read: (id) -> Promise of { ok, reason }),
// setUsageLib(lib), setClock(fn), setIds(list), refreshOf(id), dropCache(), reset().
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, policyPath, writeSeatKeys, appendEvent } from './config.mjs';
import { localParts, localClock } from './local-time.mjs';
import * as usageLib from './usage.mjs';   // the limit reader: readLimits, limitsDir, LIMITS_FILE
import * as RULE from '../../dashboard/lib/reserve-rule.js';   // the rule, one copy for the server and the dashboard

export const SIGN_IN = 'main';
export const LABELS = Object.freeze({ main: 'Your sign-in' });
export const EVENT_TYPES = Object.freeze({ hold: 'reserve-hold', release: 'reserve-release', setting: 'reserve-setting', override: 'reserve-override' });
export const RETRY_MS = 10 * 60 * 1000;
export const STATE_NAME = 'reserve-state.json';

let IDS = [SIGN_IN];
let USAGE = usageLib;
let clock = () => Date.now();
let slotSignIn = null;
export const reserveIds = () => [...IDS];
export const reserveNow = () => clock();
const labelOf = (id) => LABELS[id] || id;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const errWord = (e) => (e && typeof e === 'object' && (e.code || e.name)) || 'error';
const iso = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// a time in the owner's own zone (local-time.mjs): 'Sat 07:30'
function dayClock(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const wd = localParts(ms).wd, hm = localClock(ms);
  return hm && Number.isInteger(wd) ? `${DAYS[wd]} ${hm}` : '';
}
// temp file in the same folder, then a rename; a rename Windows refuses for a moment is tried again
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}

// ---------- the sign-in of a slot, and pick last ----------
export function signInOf(slotId) {
  if (!slotSignIn) return SIGN_IN;
  try { const id = slotSignIn(slotId); return typeof id === 'string' && id ? id : SIGN_IN; } catch { return SIGN_IN; }
}
export function orderLast(list, idOf = signInOf) {
  const items = Array.isArray(list) ? list : list && typeof list[Symbol.iterator] === 'function' ? [...list] : [];
  const last = new Map();
  const isLast = (x) => { const id = idOf(x); if (!last.has(id)) last.set(id, readSetting(id).lastResort); return last.get(id); };
  const first = [], after = [];
  for (const x of items) (isLast(x) ? after : first).push(x);
  return [...first, ...after];
}

// ---------- the setting (a last good copy per file) ----------
const FILES = new Map();   // file -> { key, value }
function cachedJson(file) {
  let st;
  try { st = fs.statSync(file); }
  catch (e) { if (e && e.code === 'ENOENT') { FILES.delete(file); return null; } return FILES.get(file)?.value ?? null; }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = FILES.get(file);
  if (hit && hit.key === key) return hit.value;
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return hit ? hit.value : null; }
  FILES.set(file, { key, value });
  return value;
}
export function readSetting(id = SIGN_IN) {
  const pol = cachedJson(policyPath());
  const e = isObj(pol) && isObj(pol.seats) && isObj(pol.seats[id]) ? pol.seats[id] : {};
  return { raw: e.reserve, settings: RULE.reserveSettings(e.reserve), lastResort: e.lastResort === true };
}

// ---------- the reading ----------
export function readWeek(now = clock()) {
  let lim = null;
  try { lim = USAGE.readLimits(null, now); } catch { lim = null; }
  if (!isObj(lim)) {
    let there = false;
    try { there = fs.existsSync(path.join(USAGE.limitsDir(), USAGE.LIMITS_FILE)); } catch {}
    return there ? { kind: 'bad', reading: null, why: 'the usage file cannot be read' } : { kind: 'missing', reading: null, why: 'no usage reading yet' };
  }
  const w = isObj(lim.weekly) ? lim.weekly.all : null;
  if (!isObj(w)) return { kind: 'missing', reading: null, why: 'no weekly reading yet' };
  const pct = typeof w.pct === 'number' && Number.isFinite(w.pct) && w.pct >= 0 ? w.pct : null;
  const readingMs = Date.parse(typeof w.asOf === 'string' ? w.asOf : '');
  if (pct === null || !Number.isFinite(readingMs)) return { kind: 'bad', reading: null, why: 'the weekly reading has no figure or no time' };
  const resetMs = typeof w.resetAt === 'string' ? Date.parse(w.resetAt) : NaN;
  return { kind: 'ok', reading: { usedPct: pct, resetMs: Number.isFinite(resetMs) ? resetMs : null, readingMs }, why: '' };
}

// ---------- the row ----------
const REFRESH = new Map();   // id -> { running: Promise | null, failed: why | null, failedAt: ms }
export function reserveView(id = SIGN_IN, { now = clock() } = {}) {
  const set = readSetting(id);
  const wk = readWeek(now);
  const st = RULE.reserveState({ settings: set.settings, reading: wk.reading, nowMs: now });
  const r = REFRESH.get(id);
  let line = '';
  if (st.held) {
    line = st.stale ? RULE.staleLine(r && !r.running && r.failed ? r.failed : '')
      : RULE.holdLine({ leftPct: st.leftPct, floorPct: st.floorPct, marginPct: set.settings.startMarginPct, until: dayClock(st.untilMs) });
  }
  const row = {
    id, label: labelOf(id), on: st.on, settings: set.settings, lastResort: set.lastResort,
    reading: wk.kind, usedPct: st.usedPct, leftPct: st.leftPct, resetAt: iso(st.resetMs), readingAt: iso(st.readingMs), stale: st.stale,
    daysLeft: st.daysLeft, floorPct: st.floorPct,
    next: st.next ? { at: iso(st.next.atMs), floorPct: st.next.floorPct, words: dayClock(st.next.atMs) } : null,
    held: st.held, until: iso(st.untilMs), line,
  };
  row.chip = RULE.chipWords(row);
  return row;
}

// ---------- a fresh reading: one read at a time, a back-off after one that failed ----------
let refresher = null;
async function readFresh(id) {
  if (refresher) return refresher(id);
  const UR = await import('./usage-read.mjs');   // loaded on the first read, never at import
  return UR.readUsage();
}
function kick(id) {
  const now = clock();
  const r = REFRESH.get(id) || { running: null, failed: null, failedAt: 0 };
  REFRESH.set(id, r);
  if (r.running || (r.failedAt && now - r.failedAt < RETRY_MS)) return false;
  r.running = Promise.resolve().then(() => readFresh(id)).then((res) => {
    if (res && res.ok) {
      // a read that gave no fresh weekly reading counts as failed too, so the gate does not ask again every tick
      if (reserveView(id, { now: clock() }).stale) { r.failed = 'the usage read gave no fresh weekly reading'; r.failedAt = clock(); }
      else { r.failed = null; r.failedAt = 0; }
    } else { r.failed = oneLine(res && res.reason).slice(0, 160) || 'the usage read gave no answer'; r.failedAt = clock(); }
  }, (e) => { r.failed = oneLine(e && (e.message || e)).slice(0, 160) || 'the usage read failed'; r.failedAt = clock(); })
    .finally(() => { r.running = null; });
  return true;
}

// ---------- the last state (runtime/reserve-state.json): hold and release are events on a change only ----------
const STATE = { loaded: false, ids: {} };
const stateFile = () => path.join(PATHS.runtime, STATE_NAME);
function loadState() {
  if (STATE.loaded) return;
  STATE.loaded = true;
  let j = null;
  try { j = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch {}
  STATE.ids = isObj(j) && isObj(j.ids) ? { ...j.ids } : {};
}
function noteState(id, row, now) {
  loadState();
  const was = STATE.ids[id]?.held === true;
  if (was === row.held) return;
  const label = labelOf(id);
  if (row.held) {
    STATE.ids[id] = { held: true, since: iso(now), line: row.line };
    appendEvent({ type: EVENT_TYPES.hold, level: 'info', text: `${label}: nothing new starts, it ${row.line}`, signIn: id, line: row.line, floorPct: row.floorPct, leftPct: row.leftPct }, now);
  } else {
    delete STATE.ids[id];
    const why = !row.on ? 'the weekly reserve is off' : row.floorPct === null ? 'the weekly reserve keeps no floor now'
      : `${RULE.pctWords(row.leftPct)}% of the week is left and it keeps ${RULE.pctWords(row.floorPct)}%`;
    appendEvent({ type: EVENT_TYPES.release, level: 'info', text: `${label}: new parts start again, ${why}`, signIn: id, floorPct: row.floorPct, leftPct: row.leftPct }, now);
  }
  try { writeAtomic(stateFile(), { v: 1, ids: STATE.ids }); } catch {}
}

// ---------- the gate ----------
let armed = () => false;
export function armReserve(fn) { armed = typeof fn === 'function' ? fn : () => fn === true; }
const isArmed = () => { try { return armed() === true; } catch { return false; } };
export const overrideOn = (part, id = SIGN_IN) => isObj(part) && isObj(part.reserveOverride) && part.reserveOverride.id === id;
export function reserveGate({ id = SIGN_IN, part = null, now = clock(), refresh = true } = {}) {
  try {
    const live = isArmed();
    let row = reserveView(id, { now });
    if (row.held && row.stale && refresh && live && kick(id)) row = { ...row, line: RULE.staleLine() };   // asked now: it waits for that reading
    // a hold that only waits for a read in flight is no change yet: the read's answer decides (no hold and release pair
    // each time a reading goes stale)
    if (live && !(row.held && row.stale && REFRESH.get(id)?.running)) noteState(id, row, now);
    if (!row.held || overrideOn(part, id)) return null;
    const until = Date.parse(row.until || '');
    return { reason: row.line, untilMs: Number.isFinite(until) ? until : null };
  } catch (e) {
    return { reason: `${RULE.LINE_HEAD}: its check failed (${errWord(e)}), so nothing new starts until it works`, untilMs: null };
  }
}

// ---------- the setting's one writer ----------
const floorsWords = (s) => (s.floors.length ? s.floors.slice().reverse().map((r) => `${r.daysBeforeReset}:${r.keepLeftPct}`).join(', ') : 'none');
function settingWords(key, v) {
  if (key === 'lastResort') return v ? 'picked last' : 'picked as usual';
  return `reserve ${v.enabled ? 'on' : 'off'}, floors ${floorsWords(v)}, start margin ${RULE.pctWords(v.startMarginPct)}%, fresh within ${v.staleMinutes} min`;
}
const short = (v) => oneLine(v).slice(0, 60);
export function setReserve({ id, reserve, lastResort, by = 'owner', now = clock() } = {}) {
  const k = typeof id === 'string' ? id.trim() : '';
  if (!IDS.includes(k)) return { ok: false, status: 404, error: `no sign-in "${short(id)}" here: the reserve is kept for ${IDS.join(', ')}` };
  if (reserve === undefined && lastResort === undefined) return { ok: false, status: 400, error: 'send reserve, lastResort or both' };
  const values = {};
  if (reserve !== undefined) { const c = RULE.checkReserve(reserve); if (c.error) return { ok: false, status: 400, error: c.error }; values.reserve = c.settings; }
  if (lastResort !== undefined) { if (typeof lastResort !== 'boolean') return { ok: false, status: 400, error: 'lastResort must be true or false' }; values.lastResort = lastResort; }
  const who = short(by) || 'owner';
  let w;
  try { w = writeSeatKeys(k, values); }
  catch (e) { return { ok: false, status: e?.status === 400 ? 400 : 503, error: e?.status ? oneLine(e.message).slice(0, 200) : `runtime/hq-config.json could not be written (${errWord(e)}); nothing changed` }; }
  FILES.delete(policyPath());
  if (w.changed.length) {
    const words = w.changed.map((key) => settingWords(key, values[key])).join('; ');
    appendEvent({ type: EVENT_TYPES.setting, level: 'info', text: `${labelOf(k)}: weekly reserve changed by ${who}: ${words}`, signIn: k, by: who, changed: w.changed, ...Object.fromEntries(w.changed.map((key) => [key, values[key]])) }, now);
  }
  return { ok: true, id: k, changed: w.changed, row: reserveView(k, { now }) };
}

// ---------- the one-part override ----------
const TASK_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const ENDED = new Set(['done', 'failed', 'cancelled']);
const partFile = (task, n) => path.join(PATHS.tasks, task, 'parts', String(n), 'status.json');
export const FILE_STORE = Object.freeze({
  loadPart: (task, n) => { try { const j = JSON.parse(fs.readFileSync(partFile(task, n), 'utf8')); return isObj(j) ? j : null; } catch { return null; } },
  savePart: (task, p) => writeAtomic(partFile(task, p.n), p),
});
export function overridePart({ id = SIGN_IN, task, part, by = 'owner', now = clock(), store = FILE_STORE } = {}) {
  const k = typeof id === 'string' ? id.trim() : '';
  if (!IDS.includes(k)) return { ok: false, status: 404, error: `no sign-in "${short(id)}" here: the reserve is kept for ${IDS.join(', ')}` };
  const t = typeof task === 'string' ? task.trim() : '';
  if (!TASK_RE.test(t)) return { ok: false, status: 400, error: 'task must be a task id (YYYYMMDD-HHMM-xxxx)' };
  const n = typeof part === 'string' && /^\d+$/.test(part.trim()) ? Number(part.trim()) : part;
  if (!Number.isInteger(n) || n < 1 || n > 999) return { ok: false, status: 400, error: 'part must be a part number (1 or more)' };
  const s = store && typeof store.loadPart === 'function' && typeof store.savePart === 'function' ? store : FILE_STORE;
  let p;
  try { p = s.loadPart(t, n); } catch { p = null; }
  if (!isObj(p)) return { ok: false, status: 404, error: `no part ${n} in task ${t}` };
  if (ENDED.has(p.status)) return { ok: false, status: 409, error: `part ${n} of task ${t} is ${p.status}: an override is for a part that still starts` };
  const who = short(by) || 'owner';
  if (overrideOn(p, k)) return { ok: true, id: k, task: t, part: n, changed: false, override: p.reserveOverride, row: reserveView(k, { now }) };
  const rec = { id: k, by: who, at: iso(now) };
  try { s.savePart(t, { ...p, n: p.n ?? n, reserveOverride: rec }); }
  catch (e) { return { ok: false, status: 503, error: `part ${n} of task ${t} could not be written (${errWord(e)}); nothing changed` }; }
  const row = reserveView(k, { now });
  appendEvent({ type: EVENT_TYPES.override, level: 'warn', task: t, part: n, text: `Override by ${who}: part ${n} of task ${t} may start while the weekly reserve of ${labelOf(k)} holds${row.held ? ' (it holds now)' : ''}`, signIn: k, by: who }, now);
  return { ok: true, id: k, task: t, part: n, changed: true, override: rec, row };
}

// ---------- partwise reserve ----------
export const RESERVE_USAGE = 'usage: partwise reserve [<id>] [--floors <days>:<percent>,...|none] [--margin <0 to 20>] [--stale <5 to 1440>] [--reserve on|off] [--last-resort on|off] [--override <task>/<part>]';
const CLI_BY = 'owner (CLI)';   // who the events name for a write from partwise reserve
const FLAGS = ['--floors', '--margin', '--stale', '--reserve', '--last-resort', '--override'];
const ONOFF = { on: true, off: false };
function parseReserveArgs(args) {
  const list = (Array.isArray(args) ? args : []).map((a) => String(a ?? ''));
  const pos = [], got = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const f = eq > 0 ? a.slice(0, eq) : a;
    if (!FLAGS.includes(f)) return { error: `${f} is not an option here` };
    const v = eq > 0 ? a.slice(eq + 1) : list[++i];
    if (v === undefined || v.trim() === '' || (eq < 0 && v.startsWith('--'))) return { error: `${f} needs a value` };
    if (f in got) return { error: `${f} is given twice` };
    got[f] = v.trim();
  }
  if (pos.length > 1) return { error: `one id at most (got ${short(pos.join(' '))})` };
  return { id: pos[0] ? pos[0].trim() : SIGN_IN, got };
}
function onOff(got, f) {
  if (!(f in got)) return undefined;
  const b = ONOFF[got[f].toLowerCase()];
  return b === undefined ? { bad: `${f} must be on or off` } : b;
}
// the reserve the settings flags make, over the current valid one (else the defaults; a new one is on unless --reserve
// off), or { bad }
function reserveFromFlags(id, got) {
  const on = onOff(got, '--reserve');
  if (isObj(on)) return on;
  let floors;
  if ('--floors' in got) {
    floors = [];
    if (got['--floors'].toLowerCase() !== 'none') {
      for (const item of got['--floors'].split(',').map((x) => x.trim())) {
        const m = /^(\d{1,3}):(\d{1,3})$/.exec(item);
        if (!m) return { bad: `--floors: "${short(item)}" is not <days before the reset>:<percent to keep>` };
        floors.push({ daysBeforeReset: Number(m[1]), keepLeftPct: Number(m[2]) });
      }
    }
  }
  const numOf = (f) => { if (!(f in got)) return undefined; const n = Number(got[f]); return Number.isFinite(n) ? n : { bad: `${f} must be a number` }; };
  const margin = numOf('--margin'), stale = numOf('--stale');
  for (const v of [margin, stale]) if (isObj(v)) return v;
  const base = readSetting(id).settings;
  return {
    enabled: on ?? base?.enabled ?? true,
    floors: floors ?? (base ? base.floors.map((r) => ({ ...r })) : []),
    startMarginPct: margin ?? base?.startMarginPct ?? RULE.RESERVE_LIMITS.marginDefault,
    staleMinutes: stale ?? base?.staleMinutes ?? RULE.RESERVE_LIMITS.staleDefault,
  };
}
// the read, a few plain lines
function viewLines(row) {
  const s = row.settings;
  const set = s ? `reserve ${s.enabled ? 'on' : 'off'}, floors ${floorsWords(s)}, start margin ${RULE.pctWords(s.startMarginPct)}%, fresh within ${s.staleMinutes} min` : 'reserve off (none set)';
  const out = [`${row.id} (${row.label}): ${set}; pick last ${row.lastResort ? 'on' : 'off'}`];
  if (row.usedPct === null) out.push(`week: no reading (${row.reading === 'bad' ? 'the reading there cannot be used' : 'none yet'})`);
  else out.push(`week: ${RULE.pctWords(row.usedPct)}% used, ${RULE.pctWords(row.leftPct)}% left${row.resetAt ? `, resets ${dayClock(Date.parse(row.resetAt))}` : ', no reset time'}${row.stale ? ', the reading is stale' : ''}`);
  if (row.on && row.floorPct !== null) out.push(`today: keeps ${RULE.pctWords(row.floorPct)}%${row.next ? `; ${RULE.pctWords(row.next.floorPct)}% from ${row.next.words}` : ''}`);
  out.push(`now: ${row.chip}${row.held ? `. ${row.line}` : ''}`);
  return out;
}
export function reserveCli(args = [], io = { out: (s) => console.log(s), err: (s) => console.error(s) }, { inRun = null, now = clock() } = {}) {
  const q = parseReserveArgs(args);
  if (q.error) { io.err(`reserve refused: ${q.error}`); io.err(RESERVE_USAGE); return 1; }
  if (!IDS.includes(q.id)) { io.err(`reserve refused: no sign-in "${short(q.id)}" here; the reserve is kept for ${IDS.join(', ')}`); return 1; }
  const got = q.got, writes = Object.keys(got);
  if (!writes.length) { for (const l of viewLines(reserveView(q.id, { now }))) io.out(l); return 0; }
  if (inRun) { io.err(`reserve refused: this runs inside a Partwise run (${inRun} is set), and a run never changes the weekly reserve. Ask the user in a NEEDS YOU: line instead.`); return 1; }
  if ('--override' in got) {
    if (writes.length > 1) { io.err('reserve refused: --override goes alone'); return 1; }
    const m = /^(\d{8}-\d{4}-[a-z0-9]{4})\/(\d+)$/.exec(got['--override']);
    if (!m) { io.err(`reserve refused: --override takes <task>/<part>, like 20270101-0900-a1b2/2 (got ${short(got['--override'])})`); return 1; }
    const r = overridePart({ id: q.id, task: m[1], part: Number(m[2]), by: CLI_BY, now });
    if (!r.ok) { io.err(`reserve refused: ${r.error}`); return 1; }
    io.out(r.changed ? `override saved: part ${r.part} of task ${r.task} may start while the reserve holds` : `nothing changed: part ${r.part} of task ${r.task} has the override already`);
    for (const l of viewLines(r.row)) io.out(l);
    return 0;
  }
  const lastResort = onOff(got, '--last-resort');
  if (isObj(lastResort)) { io.err(`reserve refused: ${lastResort.bad}`); return 1; }
  let reserve;
  if (['--floors', '--margin', '--stale', '--reserve'].some((f) => f in got)) {
    reserve = reserveFromFlags(q.id, got);
    if (isObj(reserve) && reserve.bad) { io.err(`reserve refused: ${reserve.bad}`); return 1; }
  }
  const r = setReserve({ id: q.id, reserve, lastResort, by: CLI_BY, now });
  if (!r.ok) { io.err(`reserve refused: ${r.error}`); return 1; }
  io.out(r.changed.length ? `saved: ${r.changed.join(' and ')} changed` : 'nothing changed: already set that way');
  const s = r.row.settings;
  if (s && s.enabled && !s.floors.length) io.out('heads up: the reserve is on with no floors, so it holds nothing');
  if (s && RULE.shrinkNote(s.floors)) io.out(`heads up: ${RULE.shrinkNote(s.floors)}`);
  for (const l of viewLines(r.row)) io.out(l);
  return 0;
}

export const _internals = {
  setSignInOf: (fn) => { slotSignIn = typeof fn === 'function' ? fn : null; },
  setRefresher: (fn) => { refresher = typeof fn === 'function' ? fn : null; REFRESH.clear(); },
  setUsageLib: (lib) => { USAGE = lib && typeof lib === 'object' ? lib : usageLib; },
  setClock: (fn) => { clock = typeof fn === 'function' ? fn : () => Date.now(); },
  setIds: (list) => { IDS = Array.isArray(list) && list.length ? list.map(String) : [SIGN_IN]; },
  refreshOf: (id = SIGN_IN) => REFRESH.get(id)?.running || null,
  dropCache: () => { FILES.clear(); },
  reset: () => { REFRESH.clear(); FILES.clear(); STATE.loaded = false; STATE.ids = {}; armed = () => false; },
};
