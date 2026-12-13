// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Overview's "Weekly reserve" table, data side (components/ReserveTable.tsx renders it): one row per id that
// GET /api/v2/reserve lists (docs/api/reserve.md; today one, the owner's sign-in), the owner's edits on top of the
// server's view, field by field, and the save. No JSX and no React, so tests/ui/reserve-table.mjs loads this file from
// its source with the types stripped. Its runtime imports are the shared reserve rule (dashboard/lib/reserve-rule.js, the
// one copy the server and the CLI use too: every check here goes through it, none is written again here) and the
// dashboard's time helpers (dashboard/lib/time.js). The API comes in as an argument: in the page, lib/legacy.ts
// legacyApi (dashboard/lib/api.js createApi), whose reserve and setReserve adapters call the two routes.
//   weekShown(pct), barTone(pct), BAR_CLASS   the week used as shown (a whole percent from 0 to 100, or null without a
//                                    reading) and its bar: blue under 75, amber 75 to 94, red 95 and up (theme role tokens)
//   resetWords(row)                  the weekly reset in the owner's own time, the way the dashboard writes a day
//                                    ('Mon 14 Dec 07:30', time.js localDay), or plain words when there is none
//   chipOf(row)                      the status chip: RULE.chipWords over the row's switches and numbers ('held, keeps
//                                    30%', 'open, keeps 10%', 'out this week'), never the server's own chip text, so
//                                    streamer mode's swap leaves it whole; its tone, and its title: the server's hold line
//                                    when it is one, else the same kind of line built here from the numbers
//   rowBase(row)                     the server's view of one row (its setting checked again by RULE.reserveSettings), or
//                                    null for a row with no id. mode: 'boxes' (the saved floors are exactly the rows for
//                                    3, 2 and 1 days, RULE.threeBoxes), 'blank' (no saved floors) or 'text' (other floors:
//                                    shown as text with the partwise reserve command that changes them)
//   rowState(base, draft)            the row as shown, what changed, why it does not save (its note and its bad boxes)
//                                    and the body it saves: RULE.floorsFromBoxes, RULE.checkReserve and RULE.shrinkNote
//   rowView(base, st)                the words one row shows: its name, week, reset, chip, floors and the empty reading line
//   refusalWords(error, status)      a refusal of the save route (or a failed call) in plain words, no keys or ids
//   createReserveTable(api)          the model the table renders: load (GET), edit, undo, save (one POST per changed row
//                                    that passes its checks, a result per row, then a reload from GET), subscribe, get
// Streamer mode: both routes pass through the client's gate (dashboard/lib/api.js), which swaps every free string of
// the answer. What a row shows is built here from the answer's numbers, switches and times, which the swap keeps; the
// sign-in's label is the one server string shown, and it reads as a neutral label then. A save is refused in the client
// and shows that refusal on the row.
import * as ruleLib from '../../../lib/reserve-rule.js';   // relative, not @lib: Node suites load this file without Vite's alias
import * as timeLib from '../../../lib/time.js';

// ---------- the answer (docs/api/reserve.md) ----------
export interface ReserveFloor { daysBeforeReset: number; keepLeftPct: number }
export interface ReserveSettings { enabled: boolean; floors: ReserveFloor[]; startMarginPct: number; staleMinutes: number }
export interface ReserveRow {
  id: string;
  label: string;
  on: boolean;                        // the setting is valid and switched on
  settings: ReserveSettings | null;   // floors sorted by days before the reset; null: none set, or a bad one (off)
  lastResort: boolean;
  reading: string;                    // ok, missing or bad
  usedPct: number | null;
  leftPct: number | null;
  resetAt: string | null;
  readingAt: string | null;
  stale: boolean;
  daysLeft: number | null;
  floorPct: number | null;            // today's floor
  next: { at: string; floorPct: number; words: string } | null;
  held: boolean;
  until: string | null;
  line: string;                       // why it holds, '' when open
  chip: string;
}
export interface ReserveAnswer { now: string; rows: ReserveRow[] }
export interface ReserveBody { reserve?: ReserveSettings; lastResort?: boolean }
export interface ReserveApi {
  reserve: () => Promise<unknown>;
  setReserve: (id: string, body: ReserveBody) => Promise<unknown>;
}

// ---------- the shared rule, typed for this file ----------
interface Limits {
  daysMin: number; daysMax: number; keepMin: number; keepMax: number; marginMin: number; marginMax: number;
  marginDefault: number; staleMin: number; staleMax: number; staleDefault: number; maxRows: number;
}
interface ChipState { on?: unknown; held?: unknown; stale?: unknown; floorPct?: unknown; usedPct?: unknown }
const RULE = ruleLib as unknown as {
  RESERVE_LIMITS: Limits;
  checkReserve: (raw: unknown) => { settings?: ReserveSettings; error?: string };
  reserveSettings: (raw: unknown) => ReserveSettings | null;
  threeBoxes: (floors: unknown) => { d3: number; d2: number; d1: number } | null;
  floorsFromBoxes: (boxes: { d3?: unknown; d2?: unknown; d1?: unknown }) => { daysBeforeReset: number; keepLeftPct: unknown }[];
  SHRINK_NOTE: string;
  shrinkNote: (floors: unknown) => string;
  chipWords: (state: ChipState) => string;
  holdLine: (o: { leftPct?: number | null; floorPct?: number | null; marginPct?: number; until?: string }) => string;
  staleLine: (why?: string) => string;
  isReserveLine: (text: unknown) => boolean;
  pctWords: (v: unknown) => string;
};
const TIME = timeLib as unknown as { localDay: (v: unknown) => string; localClock: (v: unknown) => string };
export const LIMITS: Limits = RULE.RESERVE_LIMITS;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const str = (x: unknown) => (typeof x === 'string' ? x : '');

// ---------- the week bar ----------
export type BarTone = 'you' | 'warn' | 'bad';
// the theme's role tokens (tokens.css through index.css @theme): blue, amber and red fills, no new colours
export const BAR_CLASS: Readonly<Record<BarTone, string>> = Object.freeze({ you: 'bg-you', warn: 'bg-warnfill', bad: 'bg-bad' });
// the week used as the table shows it: a whole percent from 0 to 100; null without a reading
export function weekShown(pct: unknown): number | null {
  return isNum(pct) ? Math.min(100, Math.max(0, Math.round(pct))) : null;
}
// the bar's tone from the shown percent, so the colour always matches the number beside it
export function barTone(pct: unknown): BarTone {
  const p = weekShown(pct) ?? 0;
  return p >= 95 ? 'bad' : p >= 75 ? 'warn' : 'you';
}

// ---------- the reset ----------
export const NO_READING = 'no reading yet';
export const BAD_READING = 'reading not usable';
export const NO_RESET = 'not known yet';
// the reset in the owner's own time ('Mon 14 Dec 07:30'), else 'not known yet' (no reading, or one with no reset time)
export function resetWords(row: Pick<ReserveRow, 'resetAt'> | null | undefined): string {
  return TIME.localDay(str(row?.resetAt)) || NO_RESET;
}

// ---------- the status chip ----------
export type ChipTone = 'warn' | 'ok' | 'bad' | 'neutral';
export interface ChipView { word: string; tone: ChipTone; title: string }
const chipState = (row: Partial<ReserveRow>): ChipState => ({
  on: row.on === true, held: row.held === true, stale: row.stale === true,
  floorPct: isNum(row.floorPct) ? row.floorPct : null, usedPct: isNum(row.usedPct) ? row.usedPct : null,
});
// the line a held row waits with: the server's own when the answer carries one (streamer mode swaps it into a label,
// which is no hold line, so then this builds the same line from the numbers and the until time, in the owner's time)
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export function holdWords(row: Partial<ReserveRow>): string {
  if (row.held !== true) return '';
  if (RULE.isReserveLine(row.line)) return cap(str(row.line));
  if (row.stale === true || !isNum(row.floorPct)) return cap(RULE.staleLine());
  const margin = isObj(row.settings) && isNum(row.settings.startMarginPct) ? row.settings.startMarginPct : undefined;
  return cap(RULE.holdLine({ leftPct: isNum(row.leftPct) ? row.leftPct : null, floorPct: row.floorPct, marginPct: margin, until: TIME.localClock(str(row.until)) }));
}
// from the server's view only (never the draft): the words are RULE.chipWords over the row's switches and numbers
export function chipOf(row: Partial<ReserveRow> | null | undefined): ChipView {
  const r = row || {};
  const word = RULE.chipWords(chipState(r));
  const floor = RULE.pctWords(r.floorPct);
  if (word === 'out this week') return { word, tone: 'bad', title: 'The whole week is used: nothing new starts until the reset' };
  if (word.startsWith('held')) return { word, tone: 'warn', title: holdWords(r) || 'Nothing new starts for now' };
  if (word.startsWith('open, keeps')) return { word, tone: 'ok', title: `New parts start, and ${floor}% of the week stays yours today` };
  if (word === 'open') return { word, tone: 'neutral', title: 'The reserve keeps no floor today' };
  return { word, tone: 'neutral', title: 'The reserve is off: Partwise may use the whole week' };
}

// ---------- the floors ----------
// the three boxes in the order the table shows them: 3 or more days, 2 days, the last day before the reset
export type BoxKey = 'd3' | 'd2' | 'd1';
export interface BoxSpec { key: BoxKey; days: number; short: string; long: string }
export const BOXES: readonly BoxSpec[] = Object.freeze([
  { key: 'd3', days: 3, short: '3+ days', long: '3 or more days' },
  { key: 'd2', days: 2, short: '2 days', long: '2 days' },
  { key: 'd1', days: 1, short: 'last day', long: 'the last day' },
]);
export type Boxes = Record<BoxKey, string>;
const BLANK: Boxes = Object.freeze({ d3: '', d2: '', d1: '' });
const boxOfDays = (days: unknown): BoxKey | null => BOXES.find((b) => b.days === days)?.key ?? null;
const dayLabel = (d: number) => (d === 1 ? 'last day' : `${d} days`);
// saved floors that are not the three rows, most days first: "4 days 30%, 2 days 10%, last day 2%"
export function floorsWords(floors: readonly ReserveFloor[]): string {
  const rows = [...floors].sort((a, b) => b.daysBeforeReset - a.daysBeforeReset);
  return rows.length ? rows.map((f) => `${dayLabel(f.daysBeforeReset)} ${f.keepLeftPct}%`).join(', ') : 'no floors';
}
// the command that changes them, with the floors as they are now ("partwise reserve --floors 4:30,2:10,1:2"); the id is
// left out for the default sign-in, which the command uses when none is given
export const DEFAULT_ID = 'main';
export function floorsCommand(id: string, floors: readonly ReserveFloor[]): string {
  const rows = [...floors].sort((a, b) => b.daysBeforeReset - a.daysBeforeReset).map((f) => `${f.daysBeforeReset}:${f.keepLeftPct}`);
  return `partwise reserve${id && id !== DEFAULT_ID ? ` ${id}` : ''} --floors ${rows.length ? rows.join(',') : 'none'}`;
}

// ---------- one row: the server's view, the draft, the checks and the body ----------
export interface RowBase {
  id: string;
  row: ReserveRow;
  reserveOn: boolean;            // the valid setting's enabled (off when there is none)
  lastResort: boolean;
  mode: 'boxes' | 'blank' | 'text';
  boxes: Boxes;                  // the saved three rows as text; blank otherwise
  floors: ReserveFloor[];        // the saved floors, sorted ascending ([] when none)
  startMarginPct: number;        // as saved, else the setting's defaults: a save never moves them
  staleMinutes: number;
}
export interface RowDraft { reserveOn?: boolean; lastResort?: boolean; d3?: string; d2?: string; d1?: string }

export function rowBase(raw: unknown): RowBase | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const row = raw as unknown as ReserveRow;
  const s = RULE.reserveSettings(row.settings);
  const floors = s ? s.floors.map((f) => ({ daysBeforeReset: f.daysBeforeReset, keepLeftPct: f.keepLeftPct })) : [];
  const three = RULE.threeBoxes(floors);
  return {
    id: row.id,
    row,
    reserveOn: s?.enabled === true,
    lastResort: row.lastResort === true,
    mode: !floors.length ? 'blank' : three ? 'boxes' : 'text',
    boxes: three ? { d3: String(three.d3), d2: String(three.d2), d1: String(three.d1) } : { ...BLANK },
    floors,
    startMarginPct: s ? s.startMarginPct : LIMITS.marginDefault,
    staleMinutes: s ? s.staleMinutes : LIMITS.staleDefault,
  };
}

// The notes of a changed row that does not save (lower case; the table capitalises the first letter)
export const NOTE_FILL = 'fill in all three floors';
export const NOTE_WHOLE = `use whole numbers from ${LIMITS.keepMin} to ${LIMITS.keepMax}`;
export const NOTE_SHRINK = RULE.SHRINK_NOTE;

export interface RowState {
  view: { reserveOn: boolean; lastResort: boolean; boxes: Boxes };
  changed: { reserve: boolean; lastResort: boolean; any: boolean };
  note: string | null;              // why a changed row does not save, else null
  bad: Record<BoxKey, boolean>;      // the boxes the note is about
  payload: ReserveBody | null;       // the body it saves: null when nothing changed or the row does not save
}

// a box's text as compared with the saved one: '07' and ' 7' are 7
const boxKey = (s: unknown) => { const t = String(s ?? '').trim(); return /^\d+$/.test(t) ? String(Number(t)) : t; };

export function rowState(base: RowBase, draft: RowDraft | null | undefined = null): RowState {
  const d = draft || {};
  const boxes: Boxes = base.mode === 'text' ? { ...base.boxes } : { d3: d.d3 ?? base.boxes.d3, d2: d.d2 ?? base.boxes.d2, d1: d.d1 ?? base.boxes.d1 };
  const view = { reserveOn: d.reserveOn ?? base.reserveOn, lastResort: d.lastResort ?? base.lastResort, boxes };
  const floorsChanged = base.mode !== 'text' && BOXES.some((b) => boxKey(boxes[b.key]) !== boxKey(base.boxes[b.key]));
  const changed = { reserve: view.reserveOn !== base.reserveOn || floorsChanged, lastResort: view.lastResort !== base.lastResort, any: false };
  changed.any = changed.reserve || changed.lastResort;
  const bad: Record<BoxKey, boolean> = { d3: false, d2: false, d1: false };
  if (!changed.any) return { view, changed, note: null, bad, payload: null };

  let reserve: ReserveSettings | null = null;
  let note: string | null = null;
  if (changed.reserve) {
    let floors: unknown[] | null = base.floors;
    if (base.mode !== 'text') {
      const vals = BOXES.map((b) => String(boxes[b.key] ?? '').trim());
      const blanks = vals.filter((v) => !v).length;
      if (blanks === BOXES.length && !view.reserveOn) floors = [];   // switched off with no floors: it keeps none
      else if (blanks) { note = NOTE_FILL; BOXES.forEach((b, i) => { bad[b.key] = !vals[i]; }); floors = null; }
      else floors = RULE.floorsFromBoxes({ d3: vals[0], d2: vals[1], d1: vals[2] });
    }
    if (floors) {
      // the whole setting, as the save route checks it: the switch and floors as shown, the margin and reading age as saved
      const c = RULE.checkReserve({ enabled: view.reserveOn, floors, startMarginPct: base.startMarginPct, staleMinutes: base.staleMinutes });
      if (c.error || !c.settings) {
        note = plainWords(c.error || '') || NOTE_WHOLE;
        const m = /\brow (\d+)\b/.exec(c.error || '');
        const row = m ? floors[Number(m[1]) - 1] : null;
        const key = isObj(row) ? boxOfDays(row.daysBeforeReset) : null;
        if (key) bad[key] = true;
      } else if (floorsChanged && RULE.shrinkNote(c.settings.floors)) {
        // only the owner's own floor edit is held to it, so a switch alone never sticks on floors saved elsewhere
        note = NOTE_SHRINK;
        const f = c.settings.floors;   // sorted by days: the nearer row of each pair that grows toward the reset is bad
        for (let i = 1; i < f.length; i++) if (RULE.shrinkNote([f[i - 1], f[i]])) { const key = boxOfDays(f[i - 1].daysBeforeReset); if (key) bad[key] = true; }
      } else reserve = c.settings;
    }
  }
  if (note) return { view, changed, note, bad, payload: null };
  const payload: ReserveBody = {};
  if (changed.reserve && reserve) payload.reserve = reserve;
  if (changed.lastResort) payload.lastResort = view.lastResort;
  return { view, changed, note: null, bad, payload };
}

// ---------- plain words for the rule's and the route's refusals ----------
// The rule and the route name keys ('reserve.floors row 2: keepLeftPct must be ...'); the table shows what they mean.
// First match wins: the whole-request refusals first (their messages name keys too), then the setting's, then each field
const WORDS: readonly [RegExp, string][] = [
  [/body must be one JSON object|unknown key|an id and the keys/i, 'Partwise could not read the change'],
  [/send reserve, lastResort or both/i, 'there was nothing to save'],
  [/no sign-in .* here/i, 'Partwise keeps no weekly reserve for this sign-in'],
  [/hq-config\.json|could not be (?:read|written)/i, 'Partwise could not read or write its settings file, so nothing changed'],
  [/reserve must be an object/i, 'the reserve setting was not complete'],
  [/floors must be a list|must have daysBeforeReset/i, 'the floors were not complete'],
  [/floors has \d+ rows/i, `at most ${LIMITS.maxRows} floor rows`],
  [/already in another row/i, 'two floors are for the same day'],
  [/keepLeftPct/i, NOTE_WHOLE],
  [/daysBeforeReset/i, `the days before the reset must be ${LIMITS.daysMin} to ${LIMITS.daysMax}`],
  [/startMarginPct/i, `the start margin must be ${LIMITS.marginMin} to ${LIMITS.marginMax} percent`],
  [/staleMinutes/i, `the reading age limit must be ${LIMITS.staleMin} to ${LIMITS.staleMax} minutes`],
  [/reserve\.enabled/i, 'the reserve switch must be on or off'],
  [/X-HQ-Token|CSRF/i, 'this page is no longer signed in to Partwise: reload it'],
  [/bad origin|bad host|loopback/i, 'Partwise takes this change only from its own page'],
  [/failed to fetch|networkerror|load failed|fetch failed|network error/i, 'Partwise did not answer'],
];
function plainWords(msg: string): string {
  for (const [re, words] of WORDS) if (re.test(msg)) return words;
  return '';
}
const TECH = /[{}[\]"<>=_]|\b[a-z]+[A-Z]\w*\b|\.json\b|\b\w+\.\w+\b|\/api\//;
// the HTTP status a failed call carries (dashboard/lib/api.js ApiError, 0 for its NetworkError), else null
const statusOfError = (e: unknown): number | null => {
  const s = isObj(e) ? e.status : undefined;
  return isNum(s) ? s : null;
};
// A refusal of the save in plain words: the rule's and the route's words mapped above; then by status (a server error's
// own text is never shown); then a refusal already in plain words (streamer mode's) as it came; else a short general line
export function refusalWords(error: unknown, status: number | null = null): string {
  const msg = String((isObj(error) ? error.message : error) ?? '').replace(/\s+/g, ' ').trim();
  const words = plainWords(msg);
  if (words) return words;
  if (status === 0) return 'Partwise did not answer';
  if (status === 401) return 'this page is no longer signed in to Partwise: reload it';
  if (status === 403) return 'Partwise takes this change only from its own page';
  if (status === 404) return 'Partwise keeps no weekly reserve for this sign-in';
  if (status === 503) return 'Partwise could not read or write its settings file, so nothing changed';
  if (status !== null && status >= 500) return 'Partwise hit a problem and saved nothing';
  if (msg && msg.length <= 160 && !TECH.test(msg) && !/^\d{3}\b/.test(msg)) return msg.replace(/[.\s]+$/, '');
  return 'Partwise refused the change';
}

// ---------- the words one row shows ----------
export interface RowView {
  name: string;
  week: number | null;           // the whole percent, null without a reading
  weekText: string;              // '94%' or why there is none
  tone: BarTone;
  reset: string;
  chip: ChipView;
  floorsText: string;            // mode 'text': the saved floors in words
  command: string;               // mode 'text': the command that changes them
  emptyLine: string;             // a row with no weekly reading yet: what that means for the reserve, else ''
}
export const EMPTY_READING_LINE = 'No weekly reading yet. You can set the reserve now; while it is on, new parts wait until Partwise has a reading.';
export function rowView(base: RowBase): RowView {
  const r = base.row;
  const week = weekShown(r.usedPct);
  return {
    name: str(r.label) || base.id,
    week,
    weekText: week === null ? (r.reading === 'bad' ? BAD_READING : NO_READING) : `${week}%`,
    tone: barTone(r.usedPct),
    reset: resetWords(r),
    chip: chipOf(r),
    floorsText: base.mode === 'text' ? floorsWords(base.floors) : '',
    command: base.mode === 'text' ? floorsCommand(base.id, base.floors) : '',
    emptyLine: week === null ? EMPTY_READING_LINE : '',
  };
}

// ---------- the model the table renders ----------
export interface Msg { text: string; bad: boolean }
export interface TableRow { base: RowBase; st: RowState; msg: Msg | null; view: RowView }
export interface SaveResult { id: string; ok: boolean; changed: string[]; status: number | null; words: string }
export interface TableSnap {
  status: 'loading' | 'ready' | 'error';
  error: string;                // the GET failed with nothing to show: why, in plain words
  notInstalled: boolean;        // the GET answered 404: this server has no reserve route yet
  refreshFailed: boolean;       // a reload failed: the rows are the last answer
  rows: TableRow[];
  saving: boolean;
  changed: number;              // rows that differ from the server
  ready: number;                // of those, the rows that pass their checks and would save
  blocked: number;              // of those, the rows that need a fix first
  hasEdits: boolean;            // anything to undo (an edit, or a save's words)
  summary: string;              // '1 row changed, not saved yet', '' when nothing changed
}
export const SAVED = 'Saved';
export const SAVED_SAME = 'Saved: it was already set that way';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function answerOf(a: unknown): ReserveAnswer {
  const o = isObj(a) ? a : {};
  return { now: str(o.now), rows: Array.isArray(o.rows) ? (o.rows as ReserveRow[]) : [] };
}

export function createReserveTable(api: ReserveApi) {
  let answer: ReserveAnswer | null = null;
  let status: TableSnap['status'] = 'loading';
  let error = '';
  let notInstalled = false;
  let refreshFailed = false;
  let saving = false;
  let drafts: Record<string, RowDraft> = {};
  let msgs: Record<string, Msg> = {};
  let seq = 0;
  const subs = new Set<() => void>();

  function build(): TableSnap {
    const rows: TableRow[] = [];
    for (const raw of answer ? answer.rows : []) {
      const base = rowBase(raw);
      if (!base || rows.some((x) => x.base.id === base.id)) continue;
      rows.push({ base, st: rowState(base, drafts[base.id]), msg: msgs[base.id] || null, view: rowView(base) });
    }
    const changed = rows.filter((x) => x.st.changed.any);
    const ready = changed.filter((x) => x.st.payload).length;
    const blocked = changed.length - ready;
    const summary = !changed.length ? ''
      : `${plural(changed.length, 'row')} changed, not saved yet${blocked ? `; ${blocked} ${blocked === 1 ? 'needs' : 'need'} a fix first` : ''}`;
    return {
      status, error, notInstalled, refreshFailed, rows, saving,
      changed: changed.length, ready, blocked,
      hasEdits: Object.keys(drafts).length > 0 || Object.keys(msgs).length > 0,
      summary,
    };
  }
  let snap = build();
  const emit = () => { snap = build(); for (const fn of [...subs]) { try { fn(); } catch { /* a listener error stops nothing */ } } };

  // GET /api/v2/reserve: the server's view; the drafts stay on top of it, field by field
  async function load(): Promise<void> {
    const my = ++seq;
    try {
      const a = await api.reserve();
      if (my !== seq) return;   // a later load started: its answer wins
      answer = answerOf(a);
      status = 'ready'; error = ''; notInstalled = false; refreshFailed = false;
    } catch (e) {
      if (my !== seq) return;
      if (answer) refreshFailed = true;
      else {
        status = 'error';
        notInstalled = statusOfError(e) === 404;
        error = notInstalled ? 'This Partwise server has no weekly reserve yet. Restart it after the update and it shows here.'
          : 'The weekly reserve did not load. Probably a blip, give it another go.';
      }
    }
    emit();
  }

  function edit(id: string, patch: RowDraft): void {
    if (saving) return;
    if (id in msgs) { msgs = { ...msgs }; delete msgs[id]; }
    drafts = { ...drafts, [id]: { ...drafts[id], ...patch } };
    emit();
  }
  function undo(): void {
    if (saving) return;
    drafts = {}; msgs = {};
    emit();
  }

  // One POST /api/v2/reserve/<id> per changed row that passes its checks, one after another (each rewrites the settings
  // file); a refusal or a failed call is that row's result, never a throw. A saved row takes the answer's row at once and
  // drops its draft (unless it was edited again while the save ran); a refused row keeps its draft and shows why. Then
  // the table reloads from GET, so the chips show the server's view.
  async function save(): Promise<SaveResult[]> {
    if (saving) return [];
    const todo = snap.rows.filter((x) => x.st.payload);
    if (!todo.length) return [];
    saving = true;
    emit();
    const results: SaveResult[] = [];
    const sent = new Map(todo.map((x) => [x.base.id, drafts[x.base.id]]));
    for (const x of todo) {
      const id = x.base.id;
      try {
        const r = await api.setReserve(id, x.st.payload as ReserveBody);
        const changed = isObj(r) && Array.isArray(r.changed) ? (r.changed as unknown[]).map(String) : [];
        results.push({ id, ok: true, changed, status: null, words: changed.length ? SAVED : SAVED_SAME });
        if (answer && isObj(r) && rowBase(r.row)) answer = { ...answer, rows: answer.rows.map((row) => (row.id === id ? (r.row as ReserveRow) : row)) };
      } catch (e) {
        const st = statusOfError(e);
        results.push({ id, ok: false, changed: [], status: st, words: refusalWords(e, st) });
      }
    }
    const nd = { ...drafts };
    for (const x of results) if (x.ok && nd[x.id] === sent.get(x.id)) delete nd[x.id];
    drafts = nd;
    msgs = { ...msgs, ...Object.fromEntries(results.map((x) => [x.id, x.ok ? { text: x.words, bad: false } : { text: `Not saved: ${x.words}`, bad: true }])) };
    saving = false;
    emit();
    await load();
    return results;
  }

  return {
    load, edit, undo, save,
    get: (): TableSnap => snap,
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}
export type ReserveTableModel = ReturnType<typeof createReserveTable>;
