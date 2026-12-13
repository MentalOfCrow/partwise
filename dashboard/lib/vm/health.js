// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Health view model.
// Sources, one adapter each (api.js passes the documented body through unchanged):
//   health       GET /api/v2/health (docs/api/health.md): heartbeat, commits, stale code, ok
//   eventsRecent GET /api/v2/events (docs/api/events.md): the server's start time is the newest
//                  hq-up event, because health carries no start time (a startedAt in wins)
// Only health is required: when it fails the vm goes to status 'error'; any other failure is
// listed in vm.warnings and the rest still renders.
// The page derives its fields from these sources only: up since (the start
// trio plus how long), heartbeat age, when the code on disk came in (its newest stale-code event since the start),
// behind by (new disk heads in stale-code events since the start) and checks.
// checks are rows from health.checks (health.md): Task queue and Disk, then
// Guard timeouts (checks.guardTimeouts: the guard hook's timed-out checks in the last hour); what this page reads
// (the heartbeat and the event log) is in sources.
// verdictOf(vm, unused, now, more) is the page's honest verdict (see its section below);
// build adds what it reads: vm.recent (the newest history rows) and the loop's p99 and the server's memory on
// vm.server. vm.problems and vm.warnings keep their meaning.
// health.ok is false for a slow loop too, so ok false with a heartbeat at most 180 s old reads "HQ is slow: loop
// lag p99 N ms" (vm.server.slow; its heartbeat is on time); "HQ is not answering" needs an older heartbeat, or none.
// vm.server.caps is the caps in force (health.caps, capsOf below) for the HQ server card's
// Workers line. vm.server.gpu (health.gpu, gpuOf below) for its GPU line.
// The optional "Before a long run" group reads GET /api/v2/health/trip itself (tripOf, fixPanelOf and recheckTrip
// below) and shows only when that answer's enabled is true; it is not part of build or the verdict.
import { localClock, localDay, relative, duration, timeText } from '../time.js';
import { CHECKIN } from './plain-words.js';

const SIX_DAYS = 6 * 24 * 3600 * 1000;
// Disk under this much free is a problem (red, never amber: amber is for needs you only).
export const DISK_LOW_PCT = 10;
// 2263: this many guard hook timeouts in the last hour or more is a problem (tools/lib/guard-timeouts.mjs BAD_PER_HOUR)
export const GUARD_TIMEOUTS_BAD = 3;
// a heartbeat older than this (the server's HEARTBEAT_OK_SEC, tools/lib/api/overview.mjs) is HQ not answering.
export const HEARTBEAT_DEAD_SEC = 180;

// Event type prefixes that should reload this vm (the store also refreshes on its own timer).
export const reloadOn = ['hq-up', 'stale-code'];

// ---------- pure helpers ----------
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
const short = (sha) => (str(sha) ? sha.slice(0, 7) : null);
const msOf = (iso) => (str(iso) ? Date.parse(iso) : NaN);
const nowMs = (now) => (now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : Number(now));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// time trio: fooAt (ISO), fooText (localClock, or localDay when more than 6 days away), fooIn (relative).
// trio('', iso) gives the bare at, atText, atIn.
function trio(name, iso, now) {
  const t = msOf(iso);
  const ok = Number.isFinite(t);
  const at = ok ? iso : null;
  const text = ok ? (Math.abs(t - nowMs(now)) > SIX_DAYS ? localDay(iso) : localClock(iso)) : '';
  const rel = ok ? relative(iso, now) : '';
  if (!name) return { at, atText: text, atIn: rel };
  return { [`${name}At`]: at, [`${name}Text`]: text, [`${name}In`]: rel };
}

// The server's start: the own startedAt if it ever carries one, else the newest hq-up event
// for the commit the server runs (the newest hq-up of any commit when none matches).
function startedOf(h, events) {
  if (str(h.startedAt)) return h.startedAt;
  const ups = list(events).filter((e) => e && e.type === 'hq-up' && Number.isFinite(msOf(e.time)));
  const mine = ups.filter((e) => str(h.commit) && e.commit === h.commit);
  const pick = (mine.length ? mine : ups).sort((a, b) => msOf(b.time) - msOf(a.time))[0];
  return pick ? pick.time : null;
}

// Two commit ids name the same commit when one starts with the other (a ledger keeps 7 characters).
const sameCommit = (a, b) => !!(str(a) && str(b) && a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a)));

// stale-code events (events.md) since the server started: one per new disk HEAD it saw.
function staleEvents(h, events, startedAt) {
  const from = msOf(startedAt);
  return list(events).filter((e) => e && e.type === 'stale-code' && Number.isFinite(msOf(e.time)) && (!Number.isFinite(from) || msOf(e.time) >= from) && (!str(h.commit) || !str(e.commit) || sameCommit(e.commit, h.commit)));
}

// The design's Checks card: three rows from health.checks (health.md), each
// {key, label, ok, value}: ok true passes, false is a problem, null means HQ could not check it
// (a missing source, or a server from before the checks).
// sweep is health.procSweep, the last orphan sweep: the "Leftover processes" row after Guard timeouts,
// from its leftovers (what `hq leaks` lists after it) and listOnly (those HQ never ends by itself): "None", "N left: HQ
// ends them by itself", or "N need a look: HQ will not end them by itself", a problem only then (the Health page's
// Refresh HQ button is its action); "Not checked" before a sweep with the leak rules.
function checksOf(c, sweep = null) {
  const checks = c && typeof c === 'object' ? c : {};
  const waiting = checks.taskQueue && Number.isFinite(checks.taskQueue.waiting) ? checks.taskQueue.waiting : null;
  const free = checks.disk && Number.isFinite(checks.disk.freePct) ? checks.disk.freePct : null;
  // 2263 line 4: the guard hook's timed-out checks in the last hour (checks.guardTimeouts, tools/lib/guard-timeouts.mjs): a
  // problem from GUARD_TIMEOUTS_BAD an hour (a PC too busy for the guard), information below it
  const gt = checks.guardTimeouts && typeof checks.guardTimeouts === 'object' && Number.isInteger(checks.guardTimeouts.lastHour) && checks.guardTimeouts.lastHour >= 0 ? checks.guardTimeouts : null;
  const timeouts = gt ? gt.lastHour : null;
  const denied = gt && Number.isInteger(gt.deniedLastHour) && gt.deniedLastHour >= 0 ? gt.deniedLastHour : 0;
  const peak = gt && Number.isInteger(gt.peak) && gt.peak > timeouts ? gt.peak : null;
  const ps = sweep && typeof sweep === 'object' ? sweep : null;
  const leftN = ps && Number.isInteger(ps.leftovers) && ps.leftovers >= 0 ? ps.leftovers : null;
  const lookN = leftN === null ? null : Number.isInteger(ps.listOnly) && ps.listOnly > 0 ? Math.min(ps.listOnly, leftN) : 0;
  return [
    // a queue is information, not a problem
    { key: 'queue', label: 'Task queue', ok: waiting === null ? null : true, value: waiting === null ? 'Not checked' : waiting ? `${waiting} waiting` : 'None waiting' },
    { key: 'disk', label: 'Disk', ok: free === null ? null : free >= DISK_LOW_PCT, value: free === null ? 'Not checked' : `${free}% free`, freePct: free },
    { key: 'guard', label: 'Guard timeouts', ok: timeouts === null ? null : timeouts < GUARD_TIMEOUTS_BAD, value: timeouts === null ? 'Not checked' : guardTimeoutsText(timeouts, denied, peak), timeouts, denied },
    { key: 'leftovers', label: 'Leftover processes', ok: leftN === null ? null : lookN === 0, value: leftN === null ? 'Not checked' : lookN ? `${lookN} need a look: Partwise will not end them by itself` : leftN ? `${leftN} left: Partwise ends them by itself` : 'None', leftovers: leftN, listOnly: lookN },  
  ];
}
// "None in the last hour", "4 in the last hour, 1 call denied", plus the busiest hour of the last 24 h when it was busier
function guardTimeoutsText(n, denied, peak) {
  const head = n ? `${n} in the last hour${denied ? `, ${denied} ${denied === 1 ? 'call' : 'calls'} denied` : ''}` : 'None in the last hour';
  return peak ? `${head} (peak ${peak} an hour in the last 24 h)` : head;
}

// What this page reads, in its own section (was the Checks card before): the heartbeat and the event log;
// ok false is a problem, null for a heartbeat not written yet.
function sourcesOf(server, warnings) {
  const failed = (source) => warnings.some((w) => w.source === source);
  return [
    // a slow HQ's heartbeat is on time
    { key: 'heartbeat', label: CHECKIN, ok: server.ok === true || server.slow ? true : server.heartbeatAt ? false : null, value: server.ok === true || server.slow ? 'On time' : server.heartbeatAt ? 'Late' : 'None yet' },
    { key: 'events', label: 'Event log', ok: !failed('eventsRecent'), value: failed('eventsRecent') ? 'Could not read' : 'Readable' },
  ];
}
const CHECK_PROBLEM = { disk: (c) => `disk ${c.freePct}% free`,
  guard: (c) => `guard hook timed out ${c.timeouts} times in the last hour`,   // 2263
  leftovers: (c) => `${c.listOnly} leftover ${c.listOnly === 1 ? 'process needs' : 'processes need'} a look` };  

// the caps in force (health.caps, health.md: resources.mjs limits on the server), so the
// card shows the cap HQ runs with, not resources.maxWorkers: { maxWorkers, maxBrowserParts, mode, text } with text
// "Workers: 4 (vacation cap)", "Workers: 9 (night cap)" or "Workers: 5" in day mode; null when the heartbeat carries
// none (a scratch server, or an older one).
const CAP_WORDS = { night: 'night cap', vacation: 'vacation cap' };
export function capsOf(c) {
  if (!c || typeof c !== 'object' || !Number.isInteger(c.maxWorkers) || c.maxWorkers < 1) return null;
  const mode = c.mode === 'night' || c.mode === 'vacation' ? c.mode : 'day';
  return {
    maxWorkers: c.maxWorkers,
    maxBrowserParts: Number.isInteger(c.maxBrowserParts) && c.maxBrowserParts >= 0 ? c.maxBrowserParts : null,
    mode,
    text: `Run slots: ${c.maxWorkers}${CAP_WORDS[mode] ? ` (${CAP_WORDS[mode]})` : ''}`,
  };
}

// health.gpu, the live server's GPU reader (its last nvidia-smi
// line, one a minute), for the HQ server card's GPU line: { ok: true, tempC, hot, text } with text "GPU 60 °C · load 30%
// · memory 4.0 of 8.0 GB" and hot over GPU_HOT_C (85 °C, the ops lane's gpu-hot line), or { ok: false, tempC: null,
// hot: false, text: 'GPU: no reading (<why>)' }; null when the answer has no gpu (a scratch server, or older code).
export const GPU_HOT_C = 85;
export function gpuOf(g) {
  if (!g || typeof g !== 'object') return null;
  if (g.ok !== true || typeof g.tempC !== 'number' || !Number.isFinite(g.tempC)) return { ok: false, tempC: null, hot: false, text: `GPU: no reading${str(g.why) ? ` (${g.why})` : ''}` };
  const gb = (mb) => (typeof mb === 'number' && Number.isFinite(mb) ? (mb / 1024).toFixed(1) : null);
  const bits = [`GPU ${Math.round(g.tempC)} °C`, typeof g.loadPct === 'number' && Number.isFinite(g.loadPct) ? `load ${Math.round(g.loadPct)}%` : '',
    gb(g.memUsedMB) && gb(g.memTotalMB) ? `memory ${gb(g.memUsedMB)} of ${gb(g.memTotalMB)} GB` : ''];
  return { ok: true, tempC: g.tempC, hot: g.tempC > GPU_HOT_C, text: bits.filter(Boolean).join(' · ') };
}

// raw = {health, eventsRecent}: each the documented response body (missing when it failed).
export function build(raw = {}, now = Date.now(), params = {}) {
  const h = raw.health && typeof raw.health === 'object' ? raw.health : {};
  const ok = typeof h.ok === 'boolean' ? h.ok : null;
  const stale = typeof h.staleCode === 'boolean' ? h.staleCode : null;
  const heartbeat = trio('heartbeat', h.time, now);
  let staleText = '';
  if (stale) {
    staleText = short(h.commit) && short(h.diskCommit)
      ? `Partwise runs ${short(h.commit)} but the code on disk is at ${short(h.diskCommit)}: restart Partwise to run it`
      : 'New code is on disk: restart Partwise to run it';
  }
  // ok is false for a slow loop too (lagOk), so ok alone never says HQ is not answering: that is a heartbeat
  // older than HEARTBEAT_DEAD_SEC, or none. ok false with a fresh heartbeat is a slow HQ, with the loop's p99 when known.
  const ageSec = num(h.heartbeatAgeSec);
  const lagP99Ms = num(h.eventLoopLagMs && h.eventLoopLagMs.p99);
  const slowText = ok === false && ageSec !== null && ageSec <= HEARTBEAT_DEAD_SEC ? `Partwise is slow${lagP99Ms !== null ? `: server delay ${Math.round(lagP99Ms)} ms` : ''}` : '';
  const statusText = ok === true ? 'Running'
    : slowText ? slowText
    : heartbeat.heartbeatAt ? `Not responding: last check-in ${heartbeat.heartbeatIn}`
    : 'No server check-in yet';
  const events = raw.eventsRecent && raw.eventsRecent.events;
  const started = trio('started', startedOf(h, events), now);
  const heads = stale ? staleEvents(h, events, started.startedAt) : [];
  const newest = heads.filter((e) => sameCommit(e.diskCommit, h.diskCommit)).sort((a, b) => msOf(b.time) - msOf(a.time))[0];
  const behind = new Set(heads.map((e) => e.diskCommit).filter(str)).size;
  const server = {
    ok,
    version: short(h.commit),
    stale,
    staleText,
    elevated: typeof h.elevated === 'boolean' ? h.elevated : null,   // the heartbeat's own-rights reading (null: a server from before, or unknown)
    ...heartbeat,
    ...started,
    statusText,
    slow: !!slowText,
    heartbeatAgeSec: typeof h.heartbeatAgeSec === 'number' ? h.heartbeatAgeSec : null,
    commit: str(h.commit),
    diskCommit: str(h.diskCommit),
    workers: typeof h.workers === 'number' ? h.workers : null,
    port: typeof h.port === 'number' ? h.port : null,
    // "6 h 37 min" since the start, "3 s ago" from the heartbeat age
    upFor: started.startedAt ? duration(Math.max(0, nowMs(now) - msOf(started.startedAt))) : '',
    heartbeatAgo: typeof h.heartbeatAgeSec === 'number' ? `${duration(h.heartbeatAgeSec * 1000)} ago` : heartbeat.heartbeatIn,
    heartbeatEverySec: 60, // health.md: the server rewrites every 60 seconds
    diskShort: short(h.diskCommit),
    ...trio('newest', newest ? newest.time : null, now),
    behindBy: stale && behind ? behind : null,
    // the loop's p99 in ms and the server's memory in MB (health.md "Loop health"), null without the loop fields
    lagP99Ms,
    rssMB: num(h.rssMB),
    caps: capsOf(h.caps),   // the caps in force, for the Workers line
    gpu: gpuOf(h.gpu),   // the GPU's temperature, load and memory, for the GPU line
  };
  const warnings = list(raw.warnings);
  const checks = checksOf(h.checks, h.procSweep);
  const sources = sourcesOf(server, warnings);
  // the header line: what is wrong, in plain words, or all clear
  const problems = [ok === false ? slowText || 'Partwise is not answering' : null, stale ? 'old code is running' : null,
    ...checks.filter((c) => c.ok === false).map((c) => CHECK_PROBLEM[c.key](c)),
    ...sources.filter((c) => c.ok === false && c.key !== 'heartbeat').map((c) => `${c.label.toLowerCase()} unreadable`)].filter(Boolean);
  return {
    status: 'ready',
    error: null,
    loadedAt: new Date(nowMs(now)).toISOString(),
    pending: {},
    warnings,
    server,
    checks,
    sources,
    problems,
    recent: recentOf(h.history),
  };
}

// ---------- the verdict ----------
// verdictOf(vm, unused, now, more) -> { problems, warnings }: one plain line per item, problems first; the page says
// "All clear" only when both are empty. PURE: any input may be null, missing or malformed, and it never throws.
//   vm         build's view model; its problems are kept, except 'old code is running', which is a warning here
//   unused     the second argument reads nothing; it stays so every caller keeps its argument order
//   more       { guard }: GET /api/v2/guard, when the page has it
// Problems: a heartbeat older than 60 s, loop lag p99 over 2 s for 2 min (the lagP99 rows), memory available under
// 3 GB, under 15 GB free on a drive the readings carry, then the vm's own (failing checks, unreadable sources).
// Warnings: old code running, a guard pause. Each only where its data exists: a missing field
// adds nothing.
// verdictWord(verdict) is its lead words, the one wording #/health, the More sheet's Health row and the Overview's
// verdict line show, all through useHealthVerdict in dashboard/app-src/src/lib/health.ts; overviewLead puts that word in the Overview's line.
export const ELEVATED_LINE = 'Partwise is running with admin rights: restart it from a terminal without admin rights';   // the one Health line (no vendor word: tests/ui/ui-vendor-names.mjs)
export const HEARTBEAT_LATE_SEC = 60;
export const MEM_LOW_GB = 3;
export const DISK_LOW_GB = 15;
export const LAG_BAD_MS = 2000;
const LAG_FOR_MS = 2 * 60 * 1000;
const ROW_MS = 60 * 1000;            // the history writes one row a minute
const FRESH_MS = 10 * ROW_MS;        // an older row is not a reading of now
const RECENT_ROWS = 10;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const OLD_CODE = 'old code is running';
const NOT_ANSWERING = 'Partwise is not answering';
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// GB with at most one decimal, MB under 1 GB
const memText = (gb) => (gb >= 1 ? `${Math.round(gb * 10) / 10} GB` : `${Math.round(gb * 1024)} MB`);

// The newest history rows (health.md "A history row"; newer rows add lagP99 and diskGB, free GB per drive letter), oldest
// first, as {t, availGB, lagP99, C, <letter>...}, null for a reading the row lacks; C falls back to freeDiskGB (C: free
// space), and every other drive is a letter key the row's diskGB carries.
const DRIVE_RE = /^[A-Z]$/;
function recentOf(history) {
  return list(history).filter(isObj).map((r) => {
    const d = isObj(r.diskGB) ? r.diskGB : {};
    const drives = Object.fromEntries(Object.keys(d).filter((k) => DRIVE_RE.test(k) && k !== 'C').map((k) => [k, num(d[k])]));
    return { t: msOf(r.time), availGB: num(r.availGB), C: num(d.C) ?? num(r.freeDiskGB), ...drives, lagP99: num(r.lagP99) };
  }).filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t).slice(-RECENT_ROWS);
}

// The newest fresh reading of one key, or null.
function newest(rows, key, at) {
  for (let i = rows.length - 1; i >= 0; i--) if (at - rows[i].t <= FRESH_MS && typeof rows[i][key] === 'number') return rows[i][key];
  return null;
}

export function verdictOf(vm, unused, now = Date.now(), more = {}) {
  const items = collect(vm, now, more);
  const of = (kind) => [...new Set(items.filter((i) => i.kind === kind).map((i) => i.raw))];
  return { problems: of('problem'), warnings: of('warning') };
}

// The verdict's items in order, each { kind: 'problem' | 'warning', raw (the verdict's line), src, ...what it needs }:
// verdictOf gives their raw lines, verdictLines the plain lines. One source, so the two never disagree.
function collect(vm, now, more) {
  const v = isObj(vm) ? vm : {};
  const s = isObj(v.server) ? v.server : null;
  const t = nowMs(now);
  const at = Number.isFinite(t) && t > 0 ? t : Date.now();
  const m = isObj(more) ? more : {};
  const items = [];
  const problems = { push: (raw, src = 'other', extra = {}) => items.push({ kind: 'problem', raw, src, ...extra }) };
  const warnings = { push: (raw, src = 'other', extra = {}) => items.push({ kind: 'warning', raw, src, ...extra }) };

  // the heartbeat: its age in the last answer, grown by the time since that answer while HQ does not answer
  let late = false;
  if (s && typeof s.heartbeatAgeSec === 'number' && Number.isFinite(s.heartbeatAgeSec)) {
    const since = v.status === 'error' && Number.isFinite(msOf(v.loadedAt)) ? Math.max(0, (at - msOf(v.loadedAt)) / 1000) : 0;
    const age = s.heartbeatAgeSec + since;
    if (age > HEARTBEAT_LATE_SEC) {
      late = true;
      problems.push(`No server check-in for ${age < 120 ? `${Math.round(age)} s` : duration(age * 1000)}`, 'heartbeat', { ageText: age < 120 ? `${Math.round(age)} seconds` : duration(age * 1000) });
    }
  }

  // the rows: the loop's p99 over 2 s in every row of the last 2 minutes (each row covers the minute before it)
  const rows = list(v.recent).filter((r) => isObj(r) && Number.isFinite(r.t));
  const lag = rows.filter((r) => typeof r.lagP99 === 'number' && at - r.t <= LAG_FOR_MS + ROW_MS);
  if (lag.length >= 2 && lag.every((r) => r.lagP99 > LAG_BAD_MS)) {
    problems.push(`Partwise slow to answer for 2 min: server delay ${Math.round(Math.min(...lag.map((r) => r.lagP99)) / 100) / 10} s`, 'lag');
  }
  const avail = newest(rows, 'availGB', at);
  if (avail !== null && avail < MEM_LOW_GB) problems.push(`Memory low: ${memText(avail)} available`, 'memory', { amount: memText(avail) });
  for (const drive of [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => DRIVE_RE.test(k))))].sort()) {
    const free = newest(rows, drive, at);
    if (free !== null && free < DISK_LOW_GB) problems.push(`${drive}: ${memText(free)} free, under ${DISK_LOW_GB} GB`, 'drive', { drive, amount: memText(free) });
  }

  // the vm's own problems (checks, sources), each as its own line
  const failing = list(v.checks).filter((c) => isObj(c) && c.ok === false && CHECK_PROBLEM[c.key]);
  for (const p of list(v.problems)) {
    if (!str(p) || p === OLD_CODE || (p === NOT_ANSWERING && late)) continue;
    const check = failing.find((c) => CHECK_PROBLEM[c.key](c) === p);
    const src = check ? `check:${check.key}` : p === NOT_ANSWERING || /^(?:HQ|Partwise) is slow\b/.test(p) ? 'answer'
      : / unreadable$/.test(p) ? 'source' : 'other';
    problems.push(cap(p), src, check ? { check } : {});
  }

  // the server read its own rights at start (health.md `elevated`): admin rights are a problem, with the one line
  if (s && s.elevated === true) problems.push(ELEVATED_LINE, 'elevated');

  if (s && (s.stale === true || list(v.problems).includes(OLD_CODE))) warnings.push('Old code is running', 'stale');
  const g = isObj(m.guard) ? m.guard : null;
  if (g) {
    const seats = list(g.pausedSeats).filter(isObj).map((p) => str(p.seat)).filter(Boolean);
    const parts = list(g.pausedParts).filter(isObj).length;
    if (seats.length === 1 && !parts) warnings.push(`Guard paused ${seats[0]}`, 'guard', { seats: 1, parts: 0 });
    else if (seats.length || parts) warnings.push(`Guard paused ${[seats.length ? `${seats.length} ${seats.length === 1 ? 'run slot' : 'run slots'}` : '', parts ? `${parts} ${parts === 1 ? 'part' : 'parts'}` : ''].filter(Boolean).join(' and ')}`, 'guard', { seats: seats.length, parts });
  }

  return items;
}

// ---------- the plain lines ----------
// verdictLines(vm, unused, now, more) -> [{ key, kind, text, ifLeft, project, details }], one per verdict item in its
// order (a "Project repos" item is one line per repo and issue): text says what is wrong and for which project in plain
// words, ifLeft what happens if it is left alone; details (behind the page's Details toggle) keep the verdict's own words
// and any id or code. key names the line (stable while the cause lasts). PURE: any input may be missing or malformed; it
// never throws.
const projectWords = (id) => { const s = String(id || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
const HQ_WORDS = 'Partwise';
function plainOf(it) {
  const P = (key, text, ifLeft, project = HQ_WORDS) => ({ key, kind: it.kind, text, ifLeft, project, details: [it.raw] });
  switch (it.src) {
    case 'heartbeat': return P('heartbeat', `Partwise has not checked in for ${it.ageText}.`, 'Work may stall with nobody told.');
    case 'lag': return P('lag', 'Partwise is answering slowly.', 'Pages and work get slow; it may need a restart.');
    case 'memory': return P('memory', `This PC is low on memory: ${it.amount} free.`, 'New work waits, and Partwise may crash.', 'This PC');
    case 'drive': return P(`drive:${it.drive}`, `Drive ${it.drive} is nearly full: ${it.amount} free.`, 'Builds and work start failing when it fills up.', 'This PC');
    case 'answer': return P('answer', /^(?:HQ|Partwise) is slow/i.test(it.raw) ? 'Partwise is answering slowly.' : 'Partwise is not answering.', 'No work runs until Partwise is back.');
    case 'source': return P('source:events', 'Partwise could not read its event log.', 'This page may show old information.');
    case 'stale': return P('stale', 'Partwise runs older code than what is on disk.', 'The newest fixes do not run until Partwise restarts.');
    case 'elevated': return P('elevated', `${ELEVATED_LINE}.`, 'Every command in a run slot runs with admin rights too, with only the guard in the way.');  
    case 'guard': return P('guard', `The safety guard paused ${it.seats ? `${it.seats} ${it.seats === 1 ? 'run slot' : 'run slots'}` : ''}${it.seats && it.parts ? ' and ' : ''}${it.parts ? `${it.parts} ${it.parts === 1 ? 'piece' : 'pieces'} of work` : ''}.`, 'That work waits until someone looks.');
    default: break;
  }
  const c = it.check;
  if (c && c.key === 'disk') return P('check:disk', `This PC's disk is nearly full: ${c.freePct}% free.`, 'Builds and work start failing when it fills up.', 'This PC');
  if (c && c.key === 'guard') return P('check:guard', `The safety guard timed out ${c.timeouts} ${c.timeouts === 1 ? 'time' : 'times'} in the last hour.`, 'This PC is too busy for the guard, so work in the run slots slows down and some calls are denied.', 'This PC');   // 2263
  if (c && c.key === 'leftovers') return P('check:leftovers', `${c.listOnly} leftover ${c.listOnly === 1 ? 'process needs' : 'processes need'} a look: Partwise will not end ${c.listOnly === 1 ? 'it' : 'them'} by itself.`, 'They keep using memory on this PC until someone ends them.', 'This PC');  
  return P(`other:${it.raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'line'}`, it.raw, 'It stays until someone looks.');
}
export function verdictLines(vm, unused, now = Date.now(), more = {}) {
  const seen = new Set();
  const out = [];
  for (const it of collect(vm, now, more)) {
    for (const l of [plainOf(it)]) {
      if (seen.has(l.key)) continue;
      seen.add(l.key);
      out.push(l);
    }
  }
  return [...out.filter((l) => l.kind === 'problem'), ...out.filter((l) => l.kind !== 'problem')];   // problems first, as the verdict
}

// The verdict of the lines not hidden (hidden: a list of line keys, none on the page today): what #/health, the
// More sheet and the Overview count, so the three agree with the lines the page shows. -> { problems, warnings, hidden }
// base (verdictOf's answer for the same inputs) is a safety net: every verdict item is at least one line, so a kind
// with fewer lines than base items means a line went missing, and base's own lines count instead (the word never says
// less than verdictOf; hidden lines still leave it).
/**
 * @param {unknown} lines
 * @param {unknown} [hidden]
 * @param {unknown} [base]
 * @returns {{ problems: string[], warnings: string[], hidden: number }}
 */
export function visibleVerdict(lines, hidden = [], base = null) {
  const off = new Set(list(hidden).map((h) => (isObj(h) ? h.key : h)).filter(str));
  const all = list(lines).filter(isObj);
  const shown = all.filter((l) => !off.has(l.key));
  const out = { problems: shown.filter((l) => l.kind === 'problem').map((l) => l.text), warnings: shown.filter((l) => l.kind === 'warning').map((l) => l.text), hidden: all.length - shown.length };
  if (isObj(base)) {
    for (const [k, kind] of [['problems', 'problem'], ['warnings', 'warning']]) {
      const items = list(base[k]).filter(str);
      if (items.length > all.filter((l) => l.kind === kind).length) out[k] = items;
    }
  }
  return out;
}

/**
 * The verdict's lead words: problems first, then warnings ("1 problem, 1 warning", "2 warnings"), else "All
 * clear". #/health leads with them (plus "checked 09:12") and the More sheet's Health row shows them, so the two read
 * one word. It is null for anything that is not verdictOf's { problems, warnings }, so a
 * caller without a verdict shows no word, never "All clear".
 * @param {unknown} verdict
 * @returns {string | null}
 */
export function verdictWord(verdict) {
  if (!isObj(verdict) || !Array.isArray(verdict.problems) || !Array.isArray(verdict.warnings)) return null;
  const n = (k, one) => `${k} ${k === 1 ? one : `${one}s`}`;
  const words = [verdict.problems.length ? n(verdict.problems.length, 'problem') : '', verdict.warnings.length ? n(verdict.warnings.length, 'warning') : ''].filter(Boolean);
  return words.length ? words.join(', ') : 'All clear';
}

/**
 * The Overview's lead (it read "All clear" while #/health and the More sheet read "1
 * problem, 1 warning"): the verdict line's parts before its working and free numbers. Its health word is the one
 * #/health and the More sheet show (verdictWord over verdictOf, through useHealthVerdict), never a word of its own. In
 * this order, each only when it applies:
 *   paused  "Paused" (bad) while HQ is paused
 *   need    "2 need you" (warn, a link to #/inbox) when Needs you is above 0
 *   health  the health word when it is not "All clear" (a link to #/health): bad with a problem, and for "Could not
 *           check" as #/health shows it; warn with warnings only
 * "All clear" (plain) only when HQ is not paused, Needs you is 0 and the word is "All clear". While the word is null
 * (an input has not answered) or Needs you is not a whole number, pending is true and no part claims all clear: the
 * page shows a skeleton after the parts it has. PURE: any input may be null, missing or malformed, and it never throws.
 * @param {{ paused?: unknown, needsYou?: unknown, word?: unknown }} input
 * @returns {{ parts: { key: 'paused' | 'need' | 'health' | 'clear', text: string, tone: 'bad' | 'warn' | 'plain', href: 'inbox' | 'health' | null, count: number | null }[], pending: boolean }}
 */
export function overviewLead(input) {
  const o = isObj(input) ? input : {};
  const need = Number.isInteger(o.needsYou) && o.needsYou >= 0 ? o.needsYou : null;
  const word = str(o.word) ? o.word.trim() : null;
  const parts = [];
  if (o.paused === true) parts.push({ key: 'paused', text: 'Paused', tone: 'bad', href: null, count: null });
  if (need) parts.push({ key: 'need', text: `${need} ${need === 1 ? 'needs you' : 'need you'}`, tone: 'warn', href: 'inbox', count: need });
  if (word && word !== 'All clear') parts.push({ key: 'health', text: word, tone: /^\d+ warnings?$/.test(word) ? 'warn' : 'bad', href: 'health', count: null });
  const pending = word === null || need === null;
  if (!parts.length && !pending) parts.push({ key: 'clear', text: 'All clear', tone: 'plain', href: null, count: null });
  return { parts, pending };
}

// ---------- state, load and subscribe ----------
let current = { status: 'loading', error: null, loadedAt: null, pending: {}, warnings: [], server: null, checks: [], sources: [], problems: [], recent: [] };
let apiNow = null;   // the api of the last load: recheckTrip writes through it
const subs = new Set();
let loadSeq = 0;

function set(next) {
  current = next;
  for (const fn of [...subs]) { try { fn(current); } catch { /* a subscriber's error never breaks the vm */ } }
}
const errInfo = (e) => ({
  message: (e && (e.message || (e.body && (e.body.error || e.body.reason)))) || 'request failed',
  status: e && typeof e.status === 'number' ? e.status : null,
  code: (e && e.code) || null,
});

export function get() { return current; }

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

const SOURCES = { health: (api) => api.health(), eventsRecent: (api) => api.eventsRecent({ limit: 500 }) };

export async function load(api, params = {}) {
  apiNow = api;
  const seq = ++loadSeq;
  const keys = Object.keys(SOURCES);
  const settled = await Promise.all(keys.map(async (k) => {
    try { return { k, ok: true, body: await SOURCES[k](api) }; } catch (e) { return { k, ok: false, e }; }
  }));
  if (seq !== loadSeq) return current; // a newer load started meanwhile; it wins
  const raw = {};
  const warnings = [];
  for (const r of settled) {
    if (r.ok) raw[r.k] = r.body;
    else warnings.push({ source: r.k, ...errInfo(r.e) });
  }
  const primary = settled.find((r) => r.k === 'health');
  if (!primary.ok) {
    set({ ...current, status: 'error', error: errInfo(primary.e), warnings });
    return current;
  }
  try {
    set({ ...build({ ...raw, warnings }, Date.now(), params), pending: current.pending, warnings });
  } catch (e) {
    set({ ...current, status: 'error', error: errInfo(e), warnings });
  }
  return current;
}

// ---------- Before a long run (docs/api/health.md, GET and POST /api/v2/health/trip) ----------
// The Health page's optional "Before a long run" group: read-only checks of the machine HQ runs on that a long unattended
// run depends on, as the server last cached them. Off unless the user turns it on: the server answers enabled true only
// when the user config key longRunChecks is true, and the page renders the group only then. GET TRIP_ROUTE answers from
// the cache only, so a page load never starts a read; Recheck POSTs TRIP_RECHECK and the server reads again in the
// background while the page reads the answer again.
//   tripOf(answer, now)  -> { enabled, checked, running, stale, at, lead, when, red, total, lines, green }: enabled true
//                           only when the answer's enabled is true (missing, false or anything else is false); lead "Not
//                           checked yet, press Recheck" (nothing cached; "Not checked yet, checking now" while the
//                           server's first read runs), "3 of 11 need a fix" or "All 11 green"; when "checked 14:05
//                           local time · 3 h ago"; stale once the cache is over TRIP_STALE_MS old; lines the red ones (first) and
//                           green the rest, each { key, label, ok, text, fix, elevated } in the server's order, text
//                           without the elevation words at its end (TRIP_ELEVATED_WORDS; elevated says it). PURE, never throws.
//   fixPanelOf(line)     -> { command, elevated, where, after } for a red line with a command, else null: what Fix it opens
//                           (the exact command to copy, and where to run it). PURE: it sends nothing and runs nothing.
//   recheckTrip(api)     POST TRIP_RECHECK to TRIP_ROUTE through api.request (the token header, no retry on a write)
export const TRIP_ROUTE = '/api/v2/health/trip';
export const TRIP_TITLE = 'Before a long run';
export const TRIP_NOT_CHECKED = 'Not checked yet, press Recheck';
export const TRIP_RECHECK = Object.freeze({ action: 'recheck' });
export const TRIP_STALE_MS = 60 * 60 * 1000;   // the server cache's age limit
// the words the server puts after a red line whose fix needs elevation (tools/lib/health.mjs TRIP_ELEVATED)
const TRIP_ELEVATED_WORDS = ' (fix in an elevated PowerShell)';
export function tripOf(answer, now = Date.now()) {
  const a = isObj(answer) ? answer : {};
  const at = Number.isFinite(msOf(a.at)) ? a.at : null;
  const rows = list(a.lines).filter((l) => isObj(l) && str(l.key) && typeof l.ok === 'boolean' && typeof l.text === 'string').map((l) => {
    const elevated = l.ok ? false : typeof l.elevated === 'boolean' ? l.elevated : l.text.endsWith(TRIP_ELEVATED_WORDS);
    return { key: l.key, label: str(l.label) || l.key.replace(/^trip:/, ''), ok: l.ok, text: l.text.endsWith(TRIP_ELEVATED_WORDS) ? l.text.slice(0, -TRIP_ELEVATED_WORDS.length) : l.text, fix: l.ok ? null : str(l.fix), elevated };
  });
  const enabled = a.enabled === true;
  const checked = !!at;
  const running = a.running === true;
  const red = rows.filter((l) => !l.ok).length;
  const total = rows.length;
  const lead = !checked ? (running ? 'Not checked yet, checking now' : TRIP_NOT_CHECKED) : red ? `${red} of ${total} need${red === 1 ? 's' : ''} a fix` : `All ${total} green`;
  const when = checked ? [`checked ${timeText(at, now)}`, relative(at, now)].filter(Boolean).join(' · ') : '';
  const age = checked ? nowMs(now) - msOf(at) : NaN;
  return { enabled, checked, running, stale: Number.isFinite(age) && age > TRIP_STALE_MS, at, lead, when, red, total, lines: rows.filter((l) => !l.ok), green: rows.filter((l) => l.ok) };
}
export function fixPanelOf(line) {
  if (!isObj(line) || line.ok !== false || !str(line.fix)) return null;
  const elevated = line.elevated === true;
  return {
    command: line.fix,
    elevated,
    where: elevated ? 'Run this in a terminal opened as administrator on the machine Partwise runs on.' : 'Run this in a terminal on the machine Partwise runs on.',
    after: 'Partwise never runs it for you. When it is done, press Recheck.',
  };
}
const notConnected = { ok: false, status: null, message: 'Not connected yet; try again in a moment.', body: null };
export async function recheckTrip(api = apiNow) {
  if (!api || typeof api.request !== 'function') return notConnected;
  const body = await api.request('POST', TRIP_ROUTE, { ...TRIP_RECHECK });
  const ok = !!(body && body.ok);
  return { ok, status: 200, message: ok ? (body.started ? 'Checking again now.' : 'A check is running already.') : (body && body.error) || 'Not started. Try again.', body };
}

