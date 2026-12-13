// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Ellipsis, LayoutGrid, ListChecks, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useCounts } from '../lib/counts';
import { navKeyOf, TABS } from '../../../lib/routes.js';
import { Badge } from './kit/Badge';

// The phone tab bar, under 1024 px only (the
// desktop nav is in TopBar.tsx). Fixed at the bottom, --tabbar-h plus the safe area, --bg2 with a --line hairline on
// top, z-index --z-bar. Four equal columns from TABS (Overview, Tasks, Needs you, More), icon over word, every
// target the full column (at least 44 px), so nothing scrolls sideways at 360 px. The active tab has its icon and word
// in --text and aria-current="page", the others --text3; navKeyOf decides: health and modes light More. The one badge
// takes its number only from useCounts: Needs you is counts.needsYou (--warnfill) when above 0. More opens the More sheet.
const needLabel = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;   // the badge's spoken words
const ICONS: Record<string, LucideIcon> = { overview: LayoutGrid, tasks: ListChecks, inbox: TriangleAlert, more: Ellipsis };

export function TabBar({ route, onMore, moreOpen }: { route: string; onMore: () => void; moreOpen: boolean }) {
  const counts = useCounts();
  const active = navKeyOf(route);
  return (
    <nav aria-label="Pages" className="fixed inset-x-0 bottom-0 z-[var(--z-bar)] border-t border-line bg-bg2 pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="grid h-[var(--tabbar-h)] grid-cols-4">
        {TABS.map((t) => {
          const Icon = ICONS[t.key] || Ellipsis;
          const on = t.key === active;
          const badge = t.key === 'inbox'
            ? <Badge count={counts.needsYou} tone="needs" label={needLabel(counts.needsYou)} className="absolute -top-1.5 left-[calc(100%_-_6px)]" />
            : null;
          const body = (
            <>
              <span className="relative flex">
                <Icon className="size-5" aria-hidden />
                {badge}
              </span>
              <span className="max-w-full truncate px-0.5 text-[11px] font-medium leading-tight">{t.label}</span>
            </>
          );
          const cls = clsx(
            'flex size-full min-h-[var(--hit-min)] min-w-0 flex-col items-center justify-center gap-1 transition-colors [-webkit-tap-highlight-color:transparent]',
            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-you',
            on ? 'text-text' : 'text-text3',
          );
          return (
            <li key={t.key} className="min-w-0">
              {t.hash ? (
                <a href={t.hash} aria-current={on ? 'page' : undefined} className={cls}>{body}</a>
              ) : (
                <button type="button" onClick={onMore} aria-haspopup="dialog" aria-expanded={moreOpen} aria-current={on ? 'page' : undefined} className={cls}>{body}</button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
