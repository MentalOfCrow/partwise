// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';
import { pageTitle } from '@lib/vm/page-title.js';
import * as tasksVm from '@lib/vm/tasks.js';
import { api } from './lib/api';
import { useCounts } from './lib/counts';
import { lazyPage } from './lib/lazy-page';
import { useRoute, type PageProps } from './lib/route';
import { streamerOn } from './lib/streamer-dom';
import { AppBanner } from './components/AppBanner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MoreSheet, applyStoredTheme } from './components/MoreSheet';
import { TabBar } from './components/TabBar';
import { TopBar } from './components/TopBar';
import { Skeleton } from './components/ui';
import Overview from './pages/Overview';

// The app shell. On the page, in this order: the top bar, the
// banner slot (AppBanner, outside every page's boundary), the page in <main>, then the phone tab bar and its More
// sheet. Routes and redirects are lib/route.ts on dashboard/lib/routes.js. Each page sits in the ErrorBoundary
// keyed by the route, inside Suspense, so a page that throws or a lazy chunk a ship removed keeps the top bar, the
// banner and the nav on screen. lib/lazy-page.ts and lib/live.ts own the chunk reload, the link word and the 401 handling.
// One page per route, the five of routes.js ROUTES; the overview loads with the app, the rest on first visit
// (lib/lazy-page.ts: a chunk that fails while the live check reads offline waits for the server instead).
const PAGES: Record<string, ComponentType<PageProps>> = {
  overview: Overview,
  tasks: lazy(lazyPage(() => import('./pages/Tasks'))),      // id: the task
  inbox: lazy(lazyPage(() => import('./pages/Inbox'))),      // Needs you; id: the item
  health: lazy(lazyPage(() => import('./pages/Health'))),    // id 'guard': the Guard first
  modes: lazy(lazyPage(() => import('./pages/Modes'))),
};

// The document title per route (dashboard/lib/vm/page-title.js): the page's name and the Needs you count, and on a
// task page the task's title once its own load is in (never in streamer mode; the flag only changes with a reload).
const STREAMER = streamerOn();
type TaskStore = { task?: { id?: string; title?: string } | null };
const taskStore = tasksVm as unknown as { subscribe: (fn: () => void) => () => void; get: () => TaskStore };
function DocTitle({ route, id }: { route: string; id?: string }) {
  const counts = useCounts();
  const vm = useSyncExternalStore(taskStore.subscribe, taskStore.get);
  const t = route === 'tasks' && id && vm.task && vm.task.id === id ? vm.task.title || '' : '';
  const title = pageTitle({ route, id, needsYou: counts.needsYou, taskTitle: t, streamer: STREAMER });
  useEffect(() => { document.title = title; }, [title]);
  return null;
}

applyStoredTheme();   // the theme picked in the More sheet, once on load

function PageSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-56" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="glass space-y-3 p-5"><Skeleton className="h-3 w-24" /><Skeleton className="h-6 w-32" /><Skeleton className="h-3 w-40" /></div>)}</div>
      <div className="glass space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-5 w-full" />)}</div>
    </div>
  );
}

export default function App() {
  const route = useRoute();
  // the mode word and the pause state; main.tsx gives the key its poll interval
  const ov = useQuery({ queryKey: ['overview'], queryFn: api.overview });
  const [more, setMore] = useState(false);
  const Page = PAGES[route.name] || Overview;
  const key = `${route.name}/${route.params.id ?? ''}`;   // a change of only the query keeps the page (and its scroll)
  return (
    <div className="page-glow min-h-full">
      <DocTitle route={route.name} id={route.params.id} />
      <TopBar ov={ov.data} route={route.name} />
      <div className="sticky top-[calc(var(--topbar-h)_+_1px)] z-[var(--z-bar)] lg:top-[calc(var(--topbar-h-lg)_+_1px)]">
        <AppBanner />
      </div>
      {/* under 1024 px the bottom padding clears the fixed tab bar and the safe area, plus the usual 24 px */}
      <main className="mx-auto max-w-[1400px] px-4 pb-[calc(var(--tabbar-h)_+_env(safe-area-inset-bottom)_+_var(--space-10))] pt-6 sm:px-6 sm:pt-8 lg:pb-8">
        <Suspense fallback={<PageSkeleton />}>
          <ErrorBoundary resetKey={key}>
            <div key={key} className="fade-in">
              <Page id={route.params.id} />
            </div>
          </ErrorBoundary>
        </Suspense>
      </main>
      <TabBar route={route.name} onMore={() => setMore(true)} moreOpen={more} />
      <MoreSheet open={more} onOpenChange={setMore} route={route.name} />
    </div>
  );
}
