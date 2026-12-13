// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { ChevronRight, Search } from 'lucide-react';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Skeleton } from '../../components/ui';
import { Disclosure } from '../../components/kit/Disclosure';
import { Dropdown, type DropdownOption } from '../../components/kit/Dropdown';
import { Glyph } from '../../components/kit/Glyph';
import { List, Row, useLeaving } from '../../components/kit/List';
import { Legend } from './Legend';
import { SEARCH_STORE, focusRow, glyphOf, inFilter, rowClass, takeFocusBack, taskHref, useStored, useTaskChecks, type ListRow, type TasksVm } from './shared';

// The UI spec's house style, the Tasks page's sidebar. Sidebar is the desktop left column
// (--sidebar-w, from 1024 px; Tasks.tsx). Top to bottom:
// - a header: "Tasks";
// - Tasks (TaskSections): a disclosure, open by default (TASKS_OPEN_DEFAULT) and then remembered per browser, its
//   counts in the header ("2 running · 1 queued · 1 needs you"); only open tasks (running, planning, queued, needs
//   you), today's rows, each to #/tasks/<id>;
// - History: the ended tasks (done, failed, cancelled) with today's search and a filter (All ended, Done today, Failed
//   or stopped), closed on every visit (HISTORY_OPEN_DEFAULT; kept open over the remount a task opening does, closed
//   again by a hash change that leaves the Tasks page, or a reload);
// - the Legend.
// TasksPage is the phone Tasks view: the same Tasks section, shown open as the view's list, then History closed and the
// Legend.
const CSS = `
.chs { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; }
.chs-top { flex-shrink: 0; display: flex; flex-direction: column; gap: var(--space-5); padding: var(--space-8) var(--space-6) var(--space-4); }
.chs-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); padding: 0 var(--space-2); }
.chs-h { margin: 0; font: var(--type-strong); color: var(--text); }
.chs-search { position: relative; display: block; min-width: 0; }
.chs-search svg { position: absolute; left: var(--space-6); top: 50%; width: 14px; height: 14px; transform: translateY(-50%); color: var(--text3); pointer-events: none; }
.chs-search input {
  width: 100%; height: 36px; box-sizing: border-box; margin: 0; padding: 0 var(--space-6) 0 calc(var(--space-6) + 20px); border: 1px solid var(--line2);
  border-radius: var(--radius-btn); background: var(--bg2); color: var(--text); font: var(--type-body); outline: none;
}
.chs-search input::placeholder { color: var(--text3); }
.chs-search input:focus-visible { box-shadow: 0 0 0 2px var(--you); }
.chs-body { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; }
.chs-sec { padding: 0 var(--space-6); }
.chs-sec + .chs-sec { margin-top: var(--space-4); border-top: 1px solid var(--line); }
.chs-list { margin: 0 calc(-1 * var(--space-6)); }
.chs-words { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--type-meta); letter-spacing: 0; text-transform: none; color: var(--text3); font-variant-numeric: tabular-nums; }
.chs-tasks-h { display: flex; align-items: center; gap: var(--space-4); min-height: var(--hit-min); margin: 0; color: var(--text3); }
.chs-tasks-h > :first-child { flex: 0 0 auto; font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; }
.chs-tasks .kit-disclosure__title { flex: 0 0 auto; }
.chs-tasks .chs-words { flex: 1 1 auto; overflow: visible; white-space: normal; text-align: end; }
.chs-word { white-space: nowrap; }
.chs-hist__tools { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-2) 0 var(--space-4); }
.chs-stale { display: flex; align-items: center; gap: var(--space-4); padding: var(--space-3) var(--space-6); font: var(--type-small); color: var(--text2); }
.chs-stale > span { flex: 1; min-width: 0; }
.chs-legend { margin-top: var(--space-4); border-top: 1px solid var(--line); }
.chs-page { padding: var(--space-2) 0 0; }
.kit-row.b8-task { min-height: 56px; }
.b8-skel { min-height: 56px; }
@media (min-width: 1024px) and (pointer: fine) { .kit-row.b8-task, .b8-skel { min-height: 40px; } }
@media (pointer: coarse) { .chs-search input { height: var(--hit-min); font-size: 16px; } }
@media (max-width: 1023.98px) { .chs-search input { font-size: 16px; } }
`;
const Style = () => <style href="hq-tasks-sidebar" precedence="default">{CSS}</style>;

const ENDED: Record<string, string> = { done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const WORKING = new Set(['running', 'planning', 'summarizing', 'starting']);
const TASKS_OPEN_DEFAULT = true;      // the open tasks are the column's list, so they start open
const HISTORY_OPEN_DEFAULT = false;   // History starts closed on every visit
let columnScroll = 0;   // the desktop column's scrollTop, kept over the page's remount

// the open tasks (not done, failed or cancelled) and the ended ones, each in the list's own order
const splitTasks = (list: ListRow[]) => ({ open: list.filter((t) => !t.closed), history: list.filter((t) => t.closed) });
// "2 running · 1 queued · 1 needs you" for the open tasks; '' when nothing is open
// the counts in the Tasks header, one phrase each ("2 running", "1 queued", "1 needs you"); TaskSections joins them
// with a middle dot and keeps each phrase on one line, so a narrow column wraps between phrases, never inside one
function taskWords(open: ListRow[]): string[] {
  const you = open.filter((t) => t.needsInput).length;
  const running = open.filter((t) => !t.needsInput && WORKING.has(t.state)).length;
  const queued = open.length - you - running;
  return [running ? `${running} running` : '', queued ? `${queued} queued` : '', you ? `${you} ${you === 1 ? 'needs' : 'need'} you` : ''].filter(Boolean);
}
const DOT = ` ${String.fromCharCode(0xb7)} `;   // a middle dot, as the other count lines use

function progressOf(t: ListRow): string {
  if (t.partsTotal) return `${t.partsDone} of ${t.partsTotal} done`;
  return t.closed ? '' : 'planning';
}
// a task matches the search on its title, its full title (title is the one plain line, the full title stays
// searchable), project, source or id (any case)
export const taskMatches = (t: ListRow, needle: string) => { const n = needle.trim().toLowerCase(); return !n || `${t.title} ${t.fullTitle || ''} ${t.projectName} ${t.source} ${t.id}`.toLowerCase().includes(n); };

// The task rows (glyph, plain title, "project · source · progress", "Needs you" or the done time),
// the skeleton while nothing is loaded, the error and the empty line. Tasks and History list with it. A task on
// Quick or Thorough checks says so first in its sub line (shared.tsx useTaskChecks); Regular says nothing.
export function TaskRows({ rows, waiting, failed, error, reload, selectedId, empty, label = 'Tasks' }: {
  rows: ListRow[]; waiting: boolean; failed: boolean; error?: string; reload: () => void; selectedId?: string; empty: string; label?: string;
}) {
  const checks = useTaskChecks();
  const shown = useLeaving(rows, (t) => t.id);
  const right = (t: ListRow) => {
    if (t.needsInput && !t.closed) return <span className="text-warn">Needs you</span>;
    if (t.closed) return `${ENDED[t.status] || 'Ended'} ${t.updatedText || ''}`.trim();
    return null;
  };
  if (waiting) {
    return (
      <div aria-busy className="divide-y divide-line" aria-label={`Loading ${label.toLowerCase()}`}>
        <Style />
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} aria-hidden className="b8-skel flex items-center gap-[var(--space-5)] px-[var(--space-6)] py-[var(--space-3)]">
            <Skeleton className="size-2.5 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5"><Skeleton className={clsx('h-3', i % 2 ? 'w-1/2' : 'w-2/3')} /><Skeleton className="h-2.5 w-1/3" /></div>
            <Skeleton className="h-2.5 w-14 shrink-0" />
          </div>
        ))}
      </div>
    );
  }
  // the style sits beside the List, never in it: the kit List shows its empty line only when it has no children
  return (
    <>
      <Style />
      <List label={label} error={failed && !rows.length ? error || true : undefined} onRetry={reload} empty={empty}>
        {shown.map((s) => {
          const t = s.item;
          return (
            <Row key={s.key} href={taskHref(t.id)} selected={t.id === selectedId} entering={s.entering} leaving={s.leaving} onLeft={s.left}
              className={clsx('b8-task', rowClass(t.id))}
              lead={<Glyph state={glyphOf(t.state || t.status)} live={WORKING.has(t.state)} label={t.statusText} />}
              title={t.title}
              sub={[checks.words(t.id), t.projectName || t.project, t.source, progressOf(t)].filter(Boolean).join(' · ')}
              meta={right(t)} />
          );
        })}
      </List>
    </>
  );
}

export interface SidebarProps {
  vm: TasksVm;
  loaded: boolean;
  reload: () => void;
  selectedTask?: string;               // the task the detail shows: its row is selected
}

export function Sidebar({ vm, loaded, reload, selectedTask }: SidebarProps) {
  // the column keeps its scroll over the remount App.tsx does when a task opens or closes
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    el.scrollTop = columnScroll;
    const row = selectedTask ? el.querySelector<HTMLElement>(`.${rowClass(selectedTask)}`) : null;
    row?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="chs">
      <Style />
      <div className="chs-top">
        <div className="chs-head"><h2 className="chs-h">Tasks</h2></div>
      </div>
      <div ref={body} className="chs-body" onScroll={(e) => { columnScroll = e.currentTarget.scrollTop; }}>
        <TaskSections vm={vm} loaded={loaded} reload={reload} selectedTask={selectedTask} layout="sidebar" />
        <div className="chs-legend"><Legend /></div>
      </div>
    </div>
  );
}

// The phone Tasks view (Tasks.tsx): the same Tasks section, shown open as the view's list, then History and the Legend
export function TasksPage({ vm, loaded, reload }: { vm: TasksVm; loaded: boolean; reload: () => void }) {
  return (
    <div className="space-y-group">
      <div className="glass chs-page overflow-hidden"><TaskSections vm={vm} loaded={loaded} reload={reload} layout="page" /></div>
      <div className="glass overflow-hidden"><Legend /></div>
    </div>
  );
}

// Tasks (only open tasks, today's rows) and History (the ended ones) from the page's one task list. layout 'sidebar':
// Tasks is a disclosure, open until the user closes it (remembered); 'page': the phone Tasks view, where the open
// tasks are the view's list.
export function TaskSections({ vm, loaded, reload, selectedTask, layout }: {
  vm: TasksVm; loaded: boolean; reload: () => void; selectedTask?: string; layout: 'sidebar' | 'page';
}) {
  const list = useMemo(() => (Array.isArray(vm.list) ? vm.list : []), [vm.list]);
  const { open, history } = useMemo(() => splitTasks(list), [list]);
  const words = taskWords(open);
  const waiting = !loaded && !list.length;
  const failed = vm.status === 'error' && !!vm.error;

  // a closed detail hands focus back to its row once the rows are on screen
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current || waiting) return;
    tried.current = true;
    const id = takeFocusBack();
    if (id) requestAnimationFrame(() => { if (!focusRow(id)) document.querySelector<HTMLElement>('.chs-tasks .kit-disclosure__head')?.focus(); });
  }, [waiting]);

  const rows = <TaskRows rows={open} waiting={waiting} failed={failed && !list.length} error={vm.error?.message} reload={reload} selectedId={selectedTask}
    label="Open tasks" empty="Nothing running. Quiet day." />;   // ui-polish: ok the kit List's own empty line, one row in a list
  const counts = !waiting && words.length ? (
    <span className="chs-words">{words.map((w, i) => <Fragment key={w}>{i > 0 && DOT}<span className="chs-word">{w}</span></Fragment>)}</span>
  ) : undefined;
  return (
    <>
      <Style />
      {failed && list.length > 0 && (
        <div role="alert" className="chs-stale">
          <span>Could not refresh: showing the last list.</span>
          <Button size="sm" onClick={reload}>Try again</Button>
        </div>
      )}
      <div className="chs-sec">
        {layout === 'sidebar' ? (
          <Disclosure id="open-tasks" page="tasks" title="Tasks" right={counts} defaultOpen={TASKS_OPEN_DEFAULT} className="chs-tasks">
            <div className="chs-list">{rows}</div>
          </Disclosure>
        ) : (
          <section className="chs-tasks" aria-label="Tasks">
            <h2 className="chs-tasks-h"><span>Tasks</span>{counts}</h2>
            <div className="chs-list">{rows}</div>
          </section>
        )}
      </div>
      <div className="chs-sec">
        <History rows={history} waiting={waiting} reload={reload} selectedTask={selectedTask} />
      </div>
    </>
  );
}

// History: closed on every visit. Its open state lives here, not in storage, so a reload closes it; it survives the
// remount a task opening or closing does (the same visit). A hash change that leaves the Tasks page (#/tasks,
// #/tasks/<id>) closes it for the next visit, mounted or not.
type HistoryKey = 'ended' | 'today' | 'stopped';
const HISTORY: readonly { key: HistoryKey; label: string; empty: string }[] = [
  { key: 'ended', label: 'All ended', empty: 'Nothing has ended yet' },   // ui-polish: ok the kit List's own empty line
  { key: 'today', label: 'Done today', empty: 'Nothing done today' },   // ui-polish: ok the kit List's own empty line
  { key: 'stopped', label: 'Failed or stopped', empty: 'Nothing failed or stopped' },   // ui-polish: ok the kit List's own empty line
];
let historyOpen = HISTORY_OPEN_DEFAULT;
window.addEventListener('hashchange', () => { if (!/^#\/tasks(\/|\?|$)/.test(location.hash || '')) historyOpen = HISTORY_OPEN_DEFAULT; });

function History({ rows, waiting, reload, selectedTask }: { rows: ListRow[]; waiting: boolean; reload: () => void; selectedTask?: string }) {
  const [open, setOpenState] = useState(historyOpen);
  const setOpen = (v: boolean) => { historyOpen = v; setOpenState(v); };
  const [filter, setFilter] = useState<HistoryKey>('ended');
  const [q, setQ] = useStored<string>(SEARCH_STORE, '', undefined, true);   // today's task search, kept for the session
  const bodyId = useId();
  const searchId = useId();
  const shown = useMemo(() => rows.filter((t) => filter === 'ended' || inFilter(filter, t)).filter((t) => taskMatches(t, q)), [rows, filter, q]);
  const options: DropdownOption<HistoryKey>[] = HISTORY.map((h) => ({ value: h.key, label: h.label }));
  return (
    <section className="chs-hist" aria-label="History">
      <button type="button" className="kit-disclosure__head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        <span className="kit-disclosure__title">History</span>
        {!waiting && rows.length > 0 && <span className="kit-disclosure__count">{rows.length}</span>}
        <ChevronRight className="kit-chevron" aria-hidden />
      </button>
      <div id={bodyId} hidden={!open}>
        {open && (
          <>
            <div className="chs-hist__tools">
              <label className="chs-search" htmlFor={searchId}>
                <span className="sr-only">Search ended tasks</span>
                <Search aria-hidden />
                <input id={searchId} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ended tasks" autoComplete="off" />
              </label>
              <Dropdown<HistoryKey> label="Show ended tasks" caption="none" value={filter} onChange={setFilter} options={options} />
            </div>
            <div className="chs-list">
              <TaskRows rows={shown} waiting={waiting} failed={false} reload={reload} selectedId={selectedTask} label="Ended tasks"
                empty={q.trim() ? 'No ended task matches' : HISTORY.find((h) => h.key === filter)?.empty || 'Nothing here'} />{/* ui-polish: ok the kit List's own empty line */}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
