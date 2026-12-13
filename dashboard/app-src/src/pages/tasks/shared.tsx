// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useCounts } from '../../lib/counts';
import { legacyApi, type Any } from '../../lib/legacy';
import { seatColor, tint } from '../../lib/colors';
import { pollInterval } from '../../lib/live';
import { href } from '../../lib/route';
import { etaText, minutesLeft, type PartLite } from '../../lib/tasks';
import { summaryOf } from '../../lib/format';
import { Chip, type Tone } from '../../components/Button';
import type { GlyphState } from '../../components/kit/Glyph';
import * as vm from '@lib/vm/tasks.js';
import { sharedAnswer } from '@lib/shared-answer.js';

// ---------- view model shapes (what dashboard/lib/vm/tasks.js builds) ----------

// summary is the row's one scrum-style line (vm/tasks.js summaryOf); useTasks hands the rows out with it as
// title, the line every task row shows first, and the full plain title as fullTitle (Details: the task page keeps it)
export interface ListRow {
  id: string; title: string; summary?: string; fullTitle?: string; source: string; project: string; projectName: string; mode: string; modeText: string;
  status: string; state: string; statusText: string; firstPriority: boolean; closed: boolean; needsInput: boolean; seat: string | null;
  partsDone: number; partsTotal: number; partsRunning: number; partsFailed: number; segments: string[];
  createdAt: string | null; createdText: string; createdIn: string; updatedAt: string | null; updatedText: string; elapsedText: string;
}
export interface Bar { kind: 'work' | 'review' | 'queued'; status: string; leftPct: number; widthPct: number }
export interface Lane {
  n: number; title: string; summary?: string; seat: string | null; status: string; statusText: string;   // summary, the part's one plain line
  verdict: string | null; verdictKey: string | null; verdictText: string; verdictShort: string; verdictBy: string | null; verdictNotes: string;
  reviewer: string | null; checkedText: string; workText: string; files: string[]; result: string; waitText: string;
  paused: boolean; question: string; branch: string | null; bars?: Bar[];
  checkText?: string;   // the 60-minute part check in plain words (vm/tasks.js), '' when none
}
export interface Owed {
  kind: 'decision' | 'question'; text: string; question?: string; defaultTaken?: string | null; source?: string;
  atText?: string; part?: number; seat?: string | null;
}
export interface Message { from: string; who: string; initials: string; isSeat: boolean; tag: string; text: string; kind: string; atText: string; atIn: string; part: number | null }
export interface Detail {
  id: string; title: string; summary?: string; source: string; text: string; project: string; projectName: string; mode: string; modeText: string;   // summary, the task's one plain line
  status: string; state: string; statusText: string; error: string | null; firstPriority: boolean; closed: boolean;
  createdText: string; finishedText: string; elapsedText: string; seats: string[]; partsDone: number; partsTotal: number;
  lanes: Lane[]; timeline: { ticks: { text: string; pct: number }[]; nowPct: number | null; gridPct: number } | null;
  thread: Message[]; report: { markdown: string; atText: string } | null; reportState: 'ready' | 'building' | 'none';
  delivery: { merged: Any; pushed: Any } | null;
  changes: { part: number; file: string }[]; facts: { k: string; v: string }[];
  decisions: Owed[]; questions: { part: number; seat: string | null; text: string }[];
}
// the six filter counts, from the same list answer (vm/tasks.js filterCounts)
export type FilterKey = 'open' | 'running' | 'you' | 'today' | 'stopped' | 'all';
export type FilterCounts = Record<FilterKey, number>;
export interface TasksVm {
  status: string; error: { message: string } | null; list: ListRow[]; task: Detail | null;
  counts?: FilterCounts; loadedAt?: string | null; loadedText?: string;
  loadedFor?: string;   // the task id of the last finished load ('' for the list alone); unset before any load
}
export interface ActResult { ok: boolean; message: string }

// ---------- the filters and the source words (the sidebar's dropdown and the Legend) ----------
const rules = vm as unknown as {
  inFilter: (key: FilterKey, row: ListRow, now?: number) => boolean;
  filterCounts: (list: ListRow[], now?: number) => FilterCounts;
  SOURCE_WORDS: Record<string, string>;
  plainTitle: (task: { title?: string; text?: string }) => string;
};
// the row title rule (vm/tasks.js plainTitle) for text that is not a task yet, such as a send that just left
export const plainTitle = (text: string) => rules.plainTitle({ text });
export const FILTERS: readonly { key: FilterKey; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'running', label: 'Running' },
  { key: 'you', label: 'Needs you' },
  { key: 'today', label: 'Done today' },
  { key: 'stopped', label: 'Failed or stopped' },
  { key: 'all', label: 'All' },
];
export const FILTER_KEYS: readonly FilterKey[] = FILTERS.map((f) => f.key);
export const inFilter = (key: FilterKey, row: ListRow, now = Date.now()) => rules.inFilter(key, row, now);
export const countsOf = (vmNow: TasksVm): FilterCounts => vmNow.counts || rules.filterCounts(Array.isArray(vmNow.list) ? vmNow.list : []);
// the source words in the Legend's order; vm/tasks.js sourceOf picks one per task, '' when the fields do not say
export const SOURCE_WORDS: readonly string[] = ['project', 'todo', 'review', 'autopilot', 'here', 'main'].map((k) => rules.SOURCE_WORDS[k]).filter(Boolean);

// ---------- data: the v2 view model, opened with an API that also keeps the raw task ----------
// The view model drops each part's estimate, so the task answer is kept here as it passes through
// (no extra request) and the parts' time left is worked out from it.
type RawPart = { n: number; status?: string; estMinutes?: number | null; dependsOn?: number[]; attempts?: { kind?: string; started?: string; ended?: string | null }[]; needsInput?: unknown };
const rawTasks = new Map<string, { parts?: RawPart[]; rigor?: unknown }>();

// (a page audit's finding: a busy chat page read GET /api/tasks 11 to 13
// times in 30 s): one GET /api/tasks answer for the Tasks page (dashboard/lib/shared-answer.js). The page's loader
// (useTasks, vm/tasks.js load) reads it on its one poll; the Checks words (useTaskChecks) follow that answer, so they
// never ask again. A read in flight is joined.
type TaskList = { tasks?: unknown[] } | null;
const taskList = sharedAnswer<TaskList>(() => legacyApi.tasks());

const api: Any = { ...legacyApi, tasks: taskList.read, task: (id: string) => legacyApi.task(id).then((b: Any) => { if (b && b.id) rawTasks.set(String(b.id), b); return b; }) };
const actions = vm as unknown as {
  load: (a: Any, p: Any) => Promise<unknown>; get: () => TasksVm; subscribe: (fn: () => void) => () => void;
  postNote: (id: string, text: string) => Promise<ActResult>; unpausePart: (id: string, n: number) => Promise<ActResult>; cancelTask: (id: string) => Promise<ActResult>;
};
export const { postNote, unpausePart, cancelTask } = actions;

// the page's one loader. vm/tasks.js keeps one store and drops an older load (S.seq), so the Tasks page calls
// useTasks(selectedId) exactly once and hands vm to the sidebar and the detail; a load with an id returns both the
// list and that task. It runs as the react-query key ['tasks', id], so lib/live.ts's task-dispatched invalidation of
// ['tasks'] refetches it within about 300 ms. It polls on the tasks base (10 s while the tab is visible, 30 s
// hidden; it was 2.5 s), and a task made from the command line, which emits no event before its dispatch, shows
// as soon as counts.running or counts.queued moves (GET /api/v2/counts, the 5 s poll every page already runs), which
// refetches the list at once. The store outlives the page, so the remount App.tsx does when a task opens keeps the last list on
// screen (no skeleton flash). The query keeps only a stamp (the query cache is persisted); the rows live in the store.
const TASKS_POLL = pollInterval('tasks');
// the rows every task list renders (Sidebar's TaskRows) read title, so they
// get the row's one plain line there, its full plain title kept as fullTitle; the detail keeps its own title
const lined = (v: TasksVm): TasksVm => (Array.isArray(v.list) && v.list.some((r) => r && r.summary)
  ? { ...v, list: v.list.map((r) => (r && r.summary ? { ...r, fullTitle: r.title, title: r.summary } : r)) }
  : v);
export function useTasks(id?: string) {
  const [, force] = useState(0);
  useEffect(() => actions.subscribe(() => force((n) => n + 1)), []);
  const q = useQuery({
    queryKey: ['tasks', id || ''],
    queryFn: () => actions.load(api, id ? { id } : {}).then(() => ({ at: Date.now() })),
    refetchInterval: TASKS_POLL,
  });
  const raw = actions.get();
  const now = useMemo(() => lined(raw), [raw]);
  // loaded: some list is on hand (any finished load carries one), for the sidebar. ready: a load with this very id
  // has finished, so the detail shows its skeleton until then instead of the gone-task state from the list's load.
  // Neither reads the query's own state, so a stamp the persisted cache brings back never counts as loaded.
  const loaded = !!now.loadedAt || typeof now.loadedFor === 'string';
  const ready = now.loadedFor === (id || '');
  const { refetch } = q;
  const reload = useCallback(() => { void refetch(); }, [refetch]);
  // counts.running or counts.queued moved (a task made, started or ended anywhere; a new task queues first while
  // every worker is busy): the list now, joining a read in flight. Only real counts answers count (rev 0 is the empty
  // shape before the first one).
  const counts = useCounts();
  const moved = counts.rev ? `${counts.running}/${counts.queued}` : null;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (moved === null) return;
    if (seen.current !== null && seen.current !== moved) void refetch({ cancelRefetch: false });
    seen.current = moved;
  }, [moved, refetch]);
  return { vm: now, loaded, ready, reload };
}

// ---------- page state kept over the remount (filter, search, phone view) ----------
// localStorage for the filter and the phone view, sessionStorage for the search; a value not in allowed falls back.
const storeOf = (session: boolean): Storage | null => { try { return session ? window.sessionStorage : window.localStorage; } catch { return null; } };
export function useStored<T extends string>(key: string, initial: T, allowed?: readonly T[], session = false): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    let got: string | null = null;
    try { got = storeOf(session)?.getItem(key) ?? null; } catch { /* storage off */ }
    return got !== null && (!allowed || (allowed as readonly string[]).includes(got)) ? (got as T) : initial;
  });
  const set = useCallback((next: T) => {
    setV(next);
    try { storeOf(session)?.setItem(key, next); } catch { /* private window: kept in memory only */ }
  }, [key, session]);
  return [v, set];
}
export const FILTER_STORE = 'hq-task-filter';
export const SEARCH_STORE = 'hq-task-search';
export const VIEW_STORE = 'hq-tasks-view';

// Estimates: each part's own time left, and the task's, along the chain of parts each one waits on.
const CLOSED = new Set(['done', 'failed', 'cancelled']);
const startOf = (p: RawPart) => (p.attempts || []).find((a) => a && a.kind !== 'critic' && a.started)?.started || null;
export function partEta(taskId: string, n: number, now = Date.now()): { left: number | null; est: number | null } {
  const p = rawTasks.get(taskId)?.parts?.find((x) => x && x.n === n);
  const est = p && Number.isFinite(p.estMinutes) ? Number(p.estMinutes) : null;
  if (!p || est == null) return { left: null, est: null };
  const started = startOf(p);
  // the part's attempts and status, so minutesLeft counts only work-attempt time (part-clock.js)
  return { left: started ? minutesLeft({ est, started, status: p.status || '', attempts: p.attempts || [] } as PartLite, now) : est, est };
}
export function taskEta(taskId: string, now = Date.now()): { text: string; partial: boolean } | null {
  const parts = (rawTasks.get(taskId)?.parts || []).filter((p) => p && Number.isFinite(p.n));
  const open = parts.filter((p) => !CLOSED.has(String(p.status)));
  if (!open.length || !open.some((p) => Number.isFinite(p.estMinutes))) return null;
  const by = new Map(parts.map((p) => [p.n, p]));
  const memo = new Map<number, number>();
  let partial = false;
  const finish = (n: number, seen: Set<number>): number => {
    const p = by.get(n);
    if (!p || CLOSED.has(String(p.status)) || seen.has(n)) return 0;
    if (memo.has(n)) return memo.get(n)!;
    seen.add(n);
    const e = partEta(taskId, n, now);
    if (e.est == null) partial = true;
    const after = Math.max(0, ...(p.dependsOn || []).map((d) => finish(d, seen)));
    const v = after + Math.max(0, e.left ?? 0);
    seen.delete(n);
    memo.set(n, v);
    return v;
  };
  const left = Math.max(...open.map((p) => finish(p.n, new Set())));
  return { text: left > 0 ? etaText(left).replace(/^~/, 'about ') : 'due now', partial };
}

// ---------- a task's checks ----------
// "Quick checks" or "Thorough checks" (checksWord), '' for Regular, for every task card: the open Tasks rows
// (Sidebar.tsx TaskRows) and the detail's header (Detail.tsx). the rows of the page's one GET /api/tasks answer
// (the loader's, above), which carry rigor, so
// a new task's words come with the list (lib/live.ts's refetch of ['tasks'] on task-dispatched) and no request of its own
// is made; only the Quick and Thorough rows are kept. A task the list leaves out (it holds the newest 100) reads its own
// answer's rigor once its detail loaded.
//   words(task)  the task's checks words, '' for Regular or unknown
//   open         the open tasks on Quick or Thorough checks, newest first: { id, words, title }
export interface TaskCheck { id: string; words: string; title: string; open: boolean }
// a task's rigor ('quick', 'regular' or 'thorough') as the words its card shows; '' for Regular or anything unknown
export const checksWord = (rigor: unknown): string => {
  const r = typeof rigor === 'string' ? rigor.trim().toLowerCase() : '';
  return r === 'quick' ? 'Quick checks' : r === 'thorough' ? 'Thorough checks' : '';
};
type TaskRigorRow = { id?: unknown; rigor?: unknown; text?: unknown; status?: unknown; summaryLine?: unknown; project?: unknown };
const strOf = (v: unknown) => (typeof v === 'string' ? v : '');
// a check row's title is the task's one plain line (lib/format.ts summaryOf)
const checkRows = (tasks: unknown): TaskCheck[] => (Array.isArray(tasks) ? tasks as TaskRigorRow[] : [])
  .filter((t) => !!t && typeof t.id === 'string' && !!checksWord(t.rigor))
  .map((t) => ({ id: String(t.id), words: checksWord(t.rigor), title: summaryOf({ text: strOf(t.text), summaryLine: strOf(t.summaryLine) || null, project: strOf(t.project) || null }), open: !CLOSED.has(String(t.status)) }));
export function useTaskChecks(): { words: (task: string) => string; open: TaskCheck[] } {
  const answer = useSyncExternalStore(taskList.subscribe, taskList.get, taskList.get);
  return useMemo(() => {
    const rows = checkRows(answer?.body?.tasks);
    const words = new Map(rows.map((t) => [t.id, t.words]));
    return { words: (task: string) => words.get(task) || checksWord(rawTasks.get(task)?.rigor), open: rows.filter((t) => t.open) };
  }, [answer]);
}

// ---------- small shared pieces ----------

export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
// #/tasks/<id> through lib/route.ts (the route table), and #/tasks for the page itself
export const taskHref = (id: string) => href('task', id);
export const tasksHref = () => href('tasks');
// the sidebar row's class, so a closed detail can hand focus back to its row
export const rowClass = (id: string) => `task-row--${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
// Focus goes back to the task's sidebar row when its detail closes. App.tsx remounts the page on the way out, so the
// detail leaves the id here and the sidebar takes it once its rows are on screen.
let focusBack: string | null = null;
export const returnFocusTo = (id: string | null) => { focusBack = id; };
export function takeFocusBack(): string | null { const id = focusBack; focusBack = null; return id; }
export function focusRow(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`.${rowClass(id)} .kit-row__main`);
  if (!el) return false;
  el.focus({ preventScroll: false });
  return true;
}

// the row glyph: shape plus word plus colour, from the row's state
export const TASK_GLYPHS: readonly [GlyphState, string][] = [
  ['working', 'Running'], ['review', 'In review'], ['needs', 'Needs you'], ['queued', 'Queued or waiting'],
  ['paused', 'Paused'], ['done', 'Done'], ['failed', 'Failed'], ['off', 'Cancelled'],
];
export function glyphOf(state: string): GlyphState {
  if (state === 'needs_input') return 'needs';
  if (state === 'reviewing') return 'review';
  if (['running', 'planning', 'summarizing', 'starting'].includes(state)) return 'working';
  if (state === 'paused') return 'paused';
  if (state === 'done') return 'done';
  if (state === 'failed') return 'failed';
  if (state === 'cancelled') return 'off';
  return 'queued';
}

// held: a done part whose app branch waits for the user's go-live (vm/tasks.js appLandingOf), warn like the other waits on the user
export function toneOf(status: string): Tone {
  if (['needs_input', 'paused', 'held'].includes(status)) return 'warn';
  if (status === 'failed') return 'bad';
  if (['done', 'running', 'reviewing', 'planning', 'summarizing', 'starting'].includes(status)) return 'ok';
  return 'neutral';
}
const WORD: Record<string, string> = { needs_input: 'Needs you', waiting: 'Waiting', queued: 'Queued', reviewing: 'In review' };
export function StatusChip({ status, text, className }: { status: string; text?: string; className?: string }) {
  return <Chip tone={toneOf(status)} className={className}>{text || WORD[status] || (status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' ') : '-')}</Chip>;
}

export function FirstTag() {
  return <span title="First priority" className="rounded-md border border-warnbd bg-warnbg px-1.5 py-px font-mono text-[10.5px] font-medium text-warn">P1</span>;
}

// An agent in its own colour.
export function SeatPill({ seat }: { seat: string }) {
  const color = seatColor(seat);
  const cls = 'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px]';
  const style = { color, borderColor: tint(color, 45), background: tint(color, 10) };
  return <span className={cls} style={style}><span className="size-1.5 rounded-full" style={{ background: color }} />{seat}</span>;
}

// One action's pending and result state, keyed, with the answer shown in one calm line.
export type ActState = { state: 'pending' | 'ok' | 'error'; message: string };
export function useAct() {
  const [st, setSt] = useState<Record<string, ActState>>({});
  const run = async (key: string, fn: () => Promise<ActResult>) => {
    setSt((s) => ({ ...s, [key]: { state: 'pending', message: '' } }));
    const r = await fn().catch((e: Any) => ({ ok: false, message: String((e && e.message) || 'Something went wrong') }));
    setSt((s) => ({ ...s, [key]: { state: r.ok ? 'ok' : 'error', message: r.message || (r.ok ? 'Done' : 'Something went wrong') } }));
    return r;
  };
  return { st, run, busy: (k: string) => st[k]?.state === 'pending' };
}
export function ActLine({ s, className }: { s?: ActState; className?: string }) {
  if (!s || s.state === 'pending' || !s.message) return null;
  return <p role={s.state === 'error' ? 'alert' : 'status'} className={clsx('fade-in text-[12.5px]', s.state === 'error' ? 'text-bad' : 'text-ok', className)}>{s.message}</p>;
}

export function ErrorLine({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <p role="alert" className="fade-in text-[13px] text-bad">
      Could not load. {message}
      {onRetry && <button type="button" onClick={onRetry} className="ml-2 text-text2 underline underline-offset-2 hover:text-text">Try again</button>}
    </p>
  );
}

// Markdown output (md) styled in place: headings, lists, code, tables and links.
export const MD_CLASS = clsx(
  'break-words text-[13.5px] leading-relaxed text-text2',
  '[&_p]:my-2 [&_strong]:font-semibold [&_strong]:text-text [&_em]:italic',
  '[&_h4]:mb-2 [&_h4]:mt-5 [&_h4]:text-[14px] [&_h4]:font-semibold [&_h4]:text-text [&_h5]:mb-1.5 [&_h5]:mt-4 [&_h5]:text-[13px] [&_h5]:font-semibold [&_h5]:text-text',
  '[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5',
  '[&_code]:rounded [&_code]:bg-card2 [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[12px] [&_code]:text-text',
  '[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-line [&_pre]:bg-bg2 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_a]:text-you [&_a]:underline [&_a]:underline-offset-2 [&_hr]:my-4 [&_hr]:border-line',
  '[&_.md-tbl]:my-3 [&_.md-tbl]:overflow-x-auto [&_table]:w-full [&_table]:text-[12.5px] [&_th]:border-b [&_th]:border-line [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-text [&_td]:border-b [&_td]:border-line/60 [&_td]:px-2 [&_td]:py-1.5',
);
