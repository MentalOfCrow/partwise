// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useSyncExternalStore } from 'react';
import { Badge } from '../components/kit/Badge';
import { EMPTY_COPY, EmptyState } from '../components/kit/EmptyState';
import { Segmented } from '../components/kit/Segmented';
import { useCounts } from '../lib/counts';
import type { PageProps } from '../lib/route';
import TaskDetail from './tasks/Detail';
import { MainArea } from './tasks/MainArea';
import { Sidebar, TasksPage } from './tasks/Sidebar';
import { VIEW_STORE, useStored, useTasks } from './tasks/shared';

// The Tasks page (#/tasks and #/tasks/<id>).
// - Under 1024 px: a sticky control New · Tasks under the top bar (Tasks badge counts.running, neutral). New is the
//   main area (the New task card); Tasks is the open tasks with History closed under them, then the Legend. A selected
//   task shows full screen with a back arrow.
// - From 1024 px: the left column (--sidebar-w, --bg2, sticky, full height, its own scroll: tasks/Sidebar.tsx) and the
//   main area; a selected task replaces the main area with its detail (Esc goes back).
// The page runs the one task loader (useTasks) and hands vm to the sidebar and the detail. Only one layout is mounted
// at a time, so there is one composer and one sidebar on screen. useTasks is the page's one GET /api/tasks.
// With no task open the page says what it is: the h1 Tasks, then the New task card, and while there is no task at all
// (none open, none ended, once a list is in) EMPTY_COPY.tasks under the composer. On desktop the three sit in the
// composer's centred column; on phones the h1 sits above the New and Tasks switch.

type View = 'new' | 'tasks';
const VIEWS: readonly View[] = ['new', 'tasks'];
const H1 = 'text-ramp-xl font-semibold tracking-tight text-text';

const CSS = `
.b8-views .kit-seg { display: grid; width: 100%; height: var(--hit-min); }
.b8-views .kit-badge { margin-left: var(--space-3); }
`;

// one subscribe and snapshot per query, so the store never re-subscribes on a render
const MEDIA = new Map<string, { sub: (fn: () => void) => () => void; get: () => boolean }>();
function mediaOf(query: string) {
  let m = MEDIA.get(query);
  if (!m) {
    const mq = window.matchMedia(query);
    m = { sub: (fn) => { mq.addEventListener('change', fn); return () => mq.removeEventListener('change', fn); }, get: () => mq.matches };
    MEDIA.set(query, m);
  }
  return m;
}
const never = () => false;
function useMedia(query: string): boolean {
  const m = mediaOf(query);
  return useSyncExternalStore(m.sub, m.get, never);
}

export default function Tasks({ id }: PageProps) {
  const { vm, loaded, ready, reload } = useTasks(id);
  const desktop = useMedia('(min-width: 1024px)');
  const empty = loaded && vm.status !== 'error' && Array.isArray(vm.list) && vm.list.length === 0;
  return desktop
    ? <Desktop id={id} vm={vm} loaded={loaded} ready={ready} reload={reload} empty={empty} />
    : <Phone id={id} vm={vm} loaded={loaded} ready={ready} reload={reload} empty={empty} />;
}

// loaded: a list is on hand (the sidebar); ready: this task's own load has finished (the detail's skeleton until then)
type Data = Pick<ReturnType<typeof useTasks>, 'vm' | 'loaded' | 'ready' | 'reload'> & { id?: string; empty: boolean };

// no task at all yet: the page's empty state, under the composer
const NoTasks = () => <EmptyState title={EMPTY_COPY.tasks.title} body={EMPTY_COPY.tasks.body} />;

function Desktop({ id, vm, loaded, ready, reload, empty }: Data) {
  // sticky under the top bar, as tall as the window less the page's top and bottom padding
  const column = 'sticky top-[calc(var(--topbar-h-lg)_+_1px)] h-[calc(100dvh_-_var(--topbar-h-lg)_-_65px)] min-h-0 self-start';
  return (
    <div className="grid grid-cols-[var(--sidebar-w)_minmax(0,1fr)] gap-6">
      <aside aria-label="Tasks" className={`${column} overflow-hidden rounded-[var(--radius-panel)] border border-line bg-bg2`}>
        <Sidebar vm={vm} loaded={loaded} reload={reload} selectedTask={id} />
      </aside>
      <div className="min-w-0">
        {id ? <TaskDetail id={id} vm={vm} loaded={ready} reload={reload} layout="main" /> : (
          <div className="mx-auto w-full max-w-[760px] space-y-group">
            <h1 className={H1}>Tasks</h1>
            <MainArea />
            {empty && <NoTasks />}
          </div>
        )}
      </div>
    </div>
  );
}

function Phone({ id, vm, loaded, ready, reload, empty }: Data) {
  const counts = useCounts();
  const [view, setView] = useStored<View>(VIEW_STORE, 'new', VIEWS);
  if (id) return <div className="min-w-0 overflow-x-clip"><TaskDetail id={id} vm={vm} loaded={ready} reload={reload} layout="phone" /></div>;
  const options = [
    { value: 'new' as const, label: 'New' },
    { value: 'tasks' as const, label: <>Tasks<Badge count={counts.running} tone="neutral" label={`${counts.running} running`} /></> },
  ];
  return (
    <div className="min-w-0 overflow-x-clip">
      <style href="hq-b8-tasks" precedence="default">{CSS}</style>
      <h1 className={`${H1} mb-4`}>Tasks</h1>
      <div className="b8-views sticky top-[calc(var(--topbar-h)_+_1px)] z-[var(--z-bar)] -mx-4 -mt-2 mb-4 bg-bg/90 px-4 py-2 backdrop-blur-[20px] sm:-mx-6 sm:px-6">
        <Segmented<View> label="Tasks page view" options={options} value={view} onChange={setView} />
      </div>
      {view === 'new' && <div className="space-y-group"><MainArea />{empty && <NoTasks />}</div>}
      {view === 'tasks' && <TasksPage vm={vm} loaded={loaded} reload={reload} />}
    </div>
  );
}
