// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Dashboard view model: Modes.
// Source: GET /api/v2/modes, the mode file (version, active, since, by, paused and the three modes) plus
// scheduleProblems. Project names for the pickers come from the optional { projects } list build takes; the loader
// reads only the modes, so a picker lists the ids already picked.
// The third mode keeps its stored id 'vacation' and reads as Away everywhere a person looks (MODE_LABELS).
// Every time shows on the viewer's own clock (the browser's time zone, or the machine's for a test), formatted here.
// Writes (every one goes through the api passed to the last load):
//   activate(mode)              setActiveMode(mode)                          key 'activate:<mode>'
//   setFlag(mode, key, on)      patchMode(mode, {flags: {<key>: on}})        key 'flag:<mode>-<key>'
//   setSchedule(mode, s)        patchMode(mode, {schedule: {...}})           key 'schedule:<mode>'
//   setProjects(mode, ids)      patchMode(mode, {projects: [...]})           key 'projects:<mode>'
//   setFableCap(mode, pct)      patchMode(mode, {fableNightlyCapPct: n})     key 'fableCap:<mode>'
// This file also holds the small vm core (envelope, load, subscribe, actions), so another screen can reuse it.
import { relative } from '../time.js';
import { statusOf } from '../api.js';

const MIN_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MIN_MS;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');
const toMs = (iso) => (typeof iso === 'string' && iso ? Date.parse(iso) : NaN);

// A moment on the local clock: 'Sat 21:30', or 'Sat 13 Feb 21:30' with the date; '' for a bad time.
function localText(ms, withDate = false) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return withDate ? `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}` : `${DAYS[d.getDay()]} ${hm}`;
}
const sameLocalDay = (a, b) => {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
};

// Time trio: fooAt (ISO), fooText ('Sat 21:30', or 'Sat 13 Feb 21:30' when more than 6 days away), fooIn.
// trio('', iso) gives the bare at, atText, atIn. A missing or bad time gives null, '', ''.
export function trio(name, iso, now = Date.now()) {
  const ms = toMs(iso);
  const ok = Number.isFinite(ms);
  const p = name || 'at';
  return {
    [name ? `${name}At` : 'at']: ok ? iso : null,
    [`${p}Text`]: ok ? localText(ms, Math.abs(ms - now) > 6 * DAY_MS) : '',
    [`${p}In`]: ok ? relative(iso, now) : '',
  };
}
// The same trio with a shorter text for the lines and the chip: '21:30' on today's local day, 'Sat 21:30' on another
// day, 'Sat 13 Feb 21:30' when more than 6 days away.
function timeTrio(name, iso, now) {
  const ms = toMs(iso);
  const ok = Number.isFinite(ms);
  const text = !ok ? '' : Math.abs(ms - now) > 6 * DAY_MS ? localText(ms, true) : sameLocalDay(ms, now) ? localText(ms).slice(4) : localText(ms);
  const at = ok ? iso : null, rel = ok ? relative(iso, now) : '';
  return name ? { [`${name}At`]: at, [`${name}Text`]: text, [`${name}In`]: rel } : { at, atText: text, atIn: rel };
}

// ApiError, AuthError, NetworkError or anything thrown -> the envelope's {message, status, code}.
export function errorOf(e) {
  return {
    message: String(e?.message || e?.body?.error || e || 'Request failed'),
    status: Number.isFinite(e?.status) ? e.status : null,
    code: e?.code ?? null,
  };
}

// One vm instance: fetch(api, opts) -> raw, build(raw, now, opts) -> vm fields plus envelope.
export function createVm({ empty, fetch, build }) {
  let vm = { status: 'loading', error: null, loadedAt: null, pending: {}, ...empty };
  let api = null;
  let opts = {};
  let seq = 0;
  const fns = new Set();
  const set = (next) => {
    vm = next;
    for (const fn of [...fns]) { try { fn(vm); } catch { /* one bad listener never stops the rest */ } }
  };
  const setPending = (key, state, message) =>
    set({ ...vm, pending: { ...vm.pending, [key]: { state, message, at: new Date().toISOString() } } });

  async function load(a, p = {}) {
    api = a;
    opts = p || {};
    const mine = ++seq;
    let next;
    try {
      next = build(await fetch(a, opts), Date.now(), opts);
    } catch (e) {
      next = { ...vm, status: 'error', error: errorOf(e) };
    }
    if (mine === seq) set({ ...next, pending: vm.pending }); // a newer load's answer wins
    return vm;
  }

  // The action flow: pending, adapter call, ok or error with the server's answer, reload.
  async function act(key, call, okMessage) {
    if (!api) {
      const message = 'Not connected yet';
      setPending(key, 'error', message);
      return { ok: false, status: null, message, body: null };
    }
    setPending(key, 'pending', '');
    let out;
    try {
      const body = await call(api);
      const said = typeof body?.message === 'string' && body.message ? body.message : null;
      out = { ok: true, status: statusOf(body) ?? 200, message: said || (typeof okMessage === 'function' ? okMessage(body) : okMessage), body: body ?? null };
    } catch (e) {
      const err = errorOf(e);
      out = { ok: false, status: err.status, message: err.message, body: e?.body ?? null };
    }
    setPending(key, out.ok ? 'ok' : 'error', out.message);
    await load(api, opts);
    return out;
  }

  // A write the input rules out before any request: pending error with the reason, nothing sent.
  function refuse(key, message) {
    setPending(key, 'error', message);
    return { ok: false, status: null, message, body: null };
  }

  return {
    get: () => vm,
    load,
    subscribe(fn) { fns.add(fn); return () => fns.delete(fn); },
    act,
    refuse,
  };
}

// ---------- modes ----------

export const MODE_IDS = ['day', 'night', 'vacation'];
export const MODE_LABELS = { day: 'Day', night: 'Night', vacation: 'Away' };
export const FLAG_KEYS = ['outsideProject', 'browser'];
export const FLAG_LABELS = {
  outsideProject: 'Allow files outside project folders',
  browser: 'Allow browser access',
};
const DEFAULT_CAP_PCT = 30;
const DEFAULT_SCHEDULE = {
  night: { enabled: false, start: null, end: null },
  vacation: { enabled: false, from: null, to: null },
};
const SCHEDULE_KEYS = { night: ['enabled', 'start', 'end'], vacation: ['enabled', 'from', 'to'] };

// Who did it, in words. A named actor reads as itself; any other by value is the person at the dashboard (the API
// writes 'user', and the pause route and older files write another id), so it reads 'you'. '' when nobody is named.
const WHO = { main: 'main', schedule: 'the schedule', seat: 'a run', unknown: 'an unknown caller' };
export function whoText(by) {
  if (typeof by !== 'string' || !by) return '';
  return Object.hasOwn(WHO, by) ? WHO[by] : 'you';
}

// Away dates, as the server reads them: 'YYYY-MM-DD' is a whole local day, from its local midnight to the next one
// (built from the date parts, so a daylight saving day still counts as one day); a date-time with no zone is local
// time; one with a zone (Z or +hh:mm) is that instant.
const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
const LOCAL_RE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?(?:\.\d+)?$/;
const ZONE_RE = /(?:[zZ]|[+-]\d\d:?\d\d)$/;
function dateMs(v, end = false) {
  if (typeof v !== 'string' || !v) return NaN;
  let m = DATE_RE.exec(v);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0)).getTime();
  if (ZONE_RE.test(v)) return Date.parse(v);
  m = LOCAL_RE.exec(v);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime() : NaN;
}
// 'Mon 1 Feb' for a whole day, 'Sun 7 Feb 18:00' for a date-time; '' for anything else
function dateText(v) {
  const t = localText(dateMs(v), true);
  return DATE_RE.test(String(v)) ? t.replace(/ \d\d:\d\d$/, '') : t;
}
const dayOnly = (v) => dateText(v).replace(/ \d\d:\d\d$/, '');

// a night start or end the user set: HH:MM (the default has none, so the schedule reads as not set)
const clockSet = (hhmm) => /^\d\d:\d\d$/.test(String(hhmm ?? ''));
function scheduleOf(id, s) {
  if (id === 'night') {
    const { enabled, start, end } = { ...DEFAULT_SCHEDULE.night, ...s };
    const win = clockSet(start) && clockSet(end) ? `${start} to ${end}` : '';
    return { enabled: enabled === true, start: start ?? null, end: end ?? null, from: null, to: null, text: enabled === true ? (win ? `Every night ${win}` : 'Times not set') : win ? `Off (${win})` : 'Off' };
  }
  const { enabled, from, to } = { ...DEFAULT_SCHEDULE.vacation, ...s };
  const range = from && to ? `${dateText(from)} to ${dateText(to)}` : from ? `From ${dateText(from)}` : to ? `Until ${dateText(to)}` : '';
  const text = enabled === true ? range || 'Dates not set' : range ? `Off (${range})` : 'Off';
  return { enabled: enabled === true, start: null, end: null, from: from ?? null, to: to ?? null, text };
}

// The next time the local clock reads 'HH:MM' after now (ISO), or null. Built from local date parts: today's
// reading, else tomorrow's, so a daylight saving night never shifts it by an hour.
function nextClock(hhmm, now) {
  const m = /^(\d\d):(\d\d)$/.exec(String(hhmm || ''));
  if (!m) return null;
  const d = new Date(now);
  const on = (k) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, Number(m[1]), Number(m[2])).getTime();
  const at = on(0) > now ? on(0) : on(1);
  return new Date(at).toISOString();
}

// The line under each mode's name, its schedule window and the header's next change, from the file's schedules.
// Times follow the server's schedule rules (tools/lib/modes.mjs), nothing beyond them.
function timeline(body, active, now) {
  const m = body.modes || {};
  const night = { ...DEFAULT_SCHEDULE.night, ...(m.night?.schedule || {}) };
  const away = { ...DEFAULT_SCHEDULE.vacation, ...(m.vacation?.schedule || {}) };
  const since = timeTrio('since', body.since, now);
  const who = whoText(body.by);
  const nightSet = clockSet(night.start) && clockSet(night.end);
  const nightOn = night.enabled === true && nightSet;
  const awayFrom = away.enabled === true ? dateMs(away.from) : NaN;
  const awayTo = away.enabled === true ? dateMs(away.to, true) : NaN;
  const nightStart = nightOn ? timeTrio('', nextClock(night.start, now), now) : null;
  const nightEnd = nightOn ? timeTrio('', nextClock(night.end, now), now) : null;
  const awayStart = Number.isFinite(awayFrom) && awayFrom > now ? timeTrio('', new Date(awayFrom).toISOString(), now) : null;
  // the next scheduled start while Day is on: the sooner of the night window and the away dates
  const starts = [nightStart && { mode: 'night', t: nightStart }, awayStart && { mode: 'vacation', t: awayStart }]
    .filter(Boolean).sort((a, b) => Date.parse(a.t.at) - Date.parse(b.t.at));
  const soon = starts[0] || null;
  const onSince = since.sinceText ? `On since ${since.sinceText}${who ? `, turned on by ${who}` : ''}.` : 'On now.';
  const range = away.from && away.to ? `${dayOnly(away.from)} to ${dayOnly(away.to)}` : '';
  // the away end in one wording for the header and the card: a whole last day ends at the next local midnight, so
  // 'through Sun 7 Feb'; a date-time 'until Sun 7 Feb 18:00'. '' when the schedule ends nothing.
  const awayEnd = Number.isFinite(awayTo) && awayTo > now ? (DATE_RE.test(String(away.to)) ? `through ${dayOnly(away.to)}` : `until ${dateText(away.to)}`) : '';
  const lines = {
    day: active === 'day'
      ? (soon ? `On now. Ends ${soon.t.atText} by schedule, ${soon.t.atIn}.` : since.sinceText ? `On since ${since.sinceText}${who ? `, by ${who}` : ''}.` : 'On now.')
      : `Off. ${MODE_LABELS[active]} took over${since.sinceText ? ` at ${since.sinceText}` : ''}.`,
    night: active === 'night'
      ? `${onSince}${nightEnd ? ` Ends ${nightEnd.atText} by schedule, ${nightEnd.atIn}.` : ' Stays on until you switch.'}`
      : active === 'vacation' ? `Off. ${MODE_LABELS.vacation} is on.`
      : nightStart ? `Off. Starts ${nightStart.atText} by schedule, ${nightStart.atIn}.` : night.enabled === true && !nightSet ? 'Off. No times set yet.' : 'Off. Auto is off, so it waits for you.',
    vacation: active === 'vacation'
      ? `${onSince}${awayEnd ? ` Runs ${awayEnd}.` : ''}`
      : away.enabled === true && range ? (Number.isFinite(awayTo) && awayTo <= now ? `Off. The dates ${range} have passed.` : `Off. Scheduled for ${range}.`)
      : range ? `Off. Dates set for ${range}, Auto is off.` : 'Off. No dates set yet.',
  };
  const windows = {
    day: nightOn ? `Every day, ${night.end} to ${night.start}` : `Whenever ${MODE_LABELS.night} and ${MODE_LABELS.vacation} are off`,
    night: nightSet ? `Every day, ${night.start} to ${night.end}` : 'No times set yet',
    vacation: away.from && away.to ? `${dateText(away.from)} to ${dateText(away.to)}` : away.from ? `From ${dateText(away.from)}` : away.to ? `Until ${dateText(away.to)}` : 'No dates set yet',
  };
  const next = active === 'day' ? (soon ? { mode: soon.mode, verb: 'starts', ...soon.t } : null)
    : active === 'night' ? (nightEnd ? { mode: 'night', verb: 'ends', ...nightEnd } : null)
    : awayEnd ? { mode: 'vacation', verb: 'ends', ...timeTrio('', new Date(awayTo).toISOString(), now) } : null;
  const nextText = !next ? '' : next.mode === 'vacation' && next.verb === 'ends' ? `${MODE_LABELS.vacation} runs ${awayEnd}.` : `${MODE_LABELS[next.mode]} ${next.verb} ${next.atText} by schedule.`;
  return { lines, windows, next, nextText, dayAuto: nightOn };
}

export function build(raw = {}, now = Date.now(), opts = {}) {
  const body = raw.modes && typeof raw.modes === 'object' ? raw.modes : {};
  const active = MODE_IDS.includes(body.active) ? body.active : 'day';
  const line = timeline(body, active, now);
  const known = (Array.isArray(raw.todos?.projects) ? raw.todos.projects : [])
    .filter((p) => p && p.id)
    .map((p) => ({ id: String(p.id), name: String(p.name || p.id) }));
  const modes = MODE_IDS.map((id) => {
    const m = body.modes?.[id] && typeof body.modes[id] === 'object' ? body.modes[id] : {};
    const flags = FLAG_KEYS.map((key) => ({ key, label: FLAG_LABELS[key], on: m.flags?.[key] === true }));
    // Day has no project list in the mode file: it covers every project, shown read-only
    if (id === 'day') return { id, label: MODE_LABELS[id], active: active === id, flags, schedule: null, projects: [], everyProject: known.map((p) => ({ ...p, selected: true })), fableCapPct: null, nowText: line.lines.day, window: line.windows.day, auto: line.dayAuto };
    const picked = Array.isArray(m.projects) ? m.projects.map(String) : [];
    const ids = new Set(known.map((p) => p.id));
    const projects = [
      ...known.map((p) => ({ ...p, selected: picked.includes(p.id) })),
      ...picked.filter((p) => !ids.has(p)).map((p) => ({ id: p, name: p, selected: true })),
    ];
    return {
      id,
      label: MODE_LABELS[id],
      active: active === id,
      flags,
      schedule: scheduleOf(id, m.schedule && typeof m.schedule === 'object' ? m.schedule : {}),
      projects,
      fableCapPct: Number.isFinite(m.fableNightlyCapPct) ? m.fableNightlyCapPct : DEFAULT_CAP_PCT,
      nowText: line.lines[id],
      window: line.windows[id],
      auto: m.schedule?.enabled === true,
    };
  });
  const pausedOn = body.paused?.on === true;
  return {
    status: 'ready',
    error: null,
    loadedAt: new Date(now).toISOString(),
    pending: {},
    active,
    activeLabel: MODE_LABELS[active],
    ...trio('since', body.since, now),
    by: body.by ?? null,
    byText: whoText(body.by),
    paused: pausedOn,
    ...timeTrio('pausedSince', pausedOn ? body.paused.since : null, now),
    pausedBy: pausedOn ? body.paused.by ?? null : null,
    pausedByText: pausedOn ? whoText(body.paused.by) : '',
    version: Number.isFinite(body.version) ? body.version : null,
    next: line.next,
    nextText: line.nextText,
    modes,
  };
}

// mode-changed (every switch of active) and pause-on/pause-off (the paused key of the same file).
export const reloadOn = ['mode-', 'pause-'];

// ---------- the shell's read of the mode file ----------
// The kill switch and the mode chip show on every screen, so the shell reads GET /api/v2/modes itself
// (modesFeed) and draws through these two, never through a screen's view model.

// true or false from a GET /api/v2/modes answer (its paused key); null when there is no answer yet.
export function pausedOf(body) {
  if (!body || typeof body !== 'object') return null;
  return body.paused?.on === true;
}

// The top bar's mode chip: {mode, label, paused, next ('Night 23:00', from an enabled schedule, else ''),
// pausedSinceText}; null when there is no answer yet. Next names the mode that follows and its time.
export function modeChipOf(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return null;
  const mode = MODE_IDS.includes(body.active) ? body.active : 'day';
  const n = timeline(body, mode, now).next;
  const after = !n ? null : n.verb === 'starts' ? n.mode : 'day';
  const paused = pausedOf(body);
  return { mode, label: MODE_LABELS[mode], paused, next: n && n.atText ? `${MODE_LABELS[after]} ${n.atText}` : '', pausedSinceText: paused ? timeTrio('since', body.paused.since || null, now).sinceText : '' };
}

// modesFeed(api): {get, refresh, subscribe, stop}. Reads once on refresh, again on every mode- or pause-
// event and on refresh events (the live stream's catch-up and its one-minute fallback). A failed read
// keeps the last answer (the kill switch's own unreachable state comes from the overview).
export function modesFeed(api) {
  const subs = new Set();
  let body = null;
  let seq = 0;
  async function refresh() {
    if (!api || typeof api.modes !== 'function') return body;
    const mine = ++seq;
    try {
      const b = await api.modes();
      if (mine === seq && b && typeof b === 'object') { body = b; for (const fn of [...subs]) { try { fn(body); } catch { /* one bad listener never stops the rest */ } } }
    } catch { /* keep the last answer */ }
    return body;
  }
  const wants = (ev) => { const t = ev && typeof ev.type === 'string' ? ev.type : ''; return t === 'refresh' || reloadOn.some((p) => t.startsWith(p)); };
  const off = api && api.events && typeof api.events.subscribe === 'function' ? api.events.subscribe((ev) => { if (wants(ev)) refresh(); }) : null;
  return {
    get: () => body,
    refresh,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    stop() { if (typeof off === 'function') off(); subs.clear(); },
  };
}

const vm = createVm({
  empty: { active: null, activeLabel: '', sinceAt: null, sinceText: '', sinceIn: '', by: null, byText: '', paused: false, pausedSinceAt: null, pausedSinceText: '', pausedSinceIn: '', pausedBy: null, pausedByText: '', version: null, next: null, nextText: '', modes: [] },
  fetch: async (api) => ({ modes: await api.modes() }),
  build,
});

export const get = vm.get;
export const load = vm.load;
export const subscribe = vm.subscribe;

const label = (mode) => MODE_LABELS[mode] || String(mode);

export function activate(mode) {
  return vm.act(`activate:${mode}`, (api) => api.setActiveMode(mode), `${label(mode)} is on`);
}

export function setFlag(mode, key, on) {
  return vm.act(`flag:${mode}-${key}`, (api) => api.patchMode(mode, { flags: { [key]: on === true } }),
    `${FLAG_LABELS[key] || key}: ${on === true ? 'on' : 'off'} (${label(mode)})`);
}

// Sends only the schedule keys that mode has (night: enabled, start, end; away: enabled, from, to),
// so the vm's own schedule object (with text and the other mode's nulls) can be passed back edited.
// Day has no schedule (the server answers 400): refused here and nothing is sent, as is a patch with none
// of the mode's keys.
export function setSchedule(mode, schedule = {}) {
  const key = `schedule:${mode}`;
  const keys = SCHEDULE_KEYS[mode];
  if (!keys) return vm.refuse(key, `${label(mode)} has no schedule`);
  const s = schedule && typeof schedule === 'object' ? schedule : {};
  const patch = Object.fromEntries(keys.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
  if (!Object.keys(patch).length) return vm.refuse(key, `Nothing to save in the ${label(mode)} schedule`);
  return vm.act(key, (api) => api.patchMode(mode, { schedule: patch }), `${label(mode)} schedule saved`);
}

export function setProjects(mode, ids = []) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(String);
  return vm.act(`projects:${mode}`, (api) => api.patchMode(mode, { projects: list }), `${label(mode)} projects saved`);
}

// pct: a number from 0 to 100 (the server refuses anything else, null too), or a string holding one. Blank,
// non-numeric or out-of-range input is refused here and nothing is sent (Number('') would send 0).
export function setFableCap(mode, pct) {
  const key = `fableCap:${mode}`;
  const n = typeof pct === 'number' ? pct : typeof pct === 'string' && pct.trim() ? Number(pct) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 100) return vm.refuse(key, 'Enter a number from 0 to 100');
  return vm.act(key, (api) => api.patchMode(mode, { fableNightlyCapPct: n }), `Nightly cap set to ${n}% (${label(mode)})`);
}
