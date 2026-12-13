// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import { Children, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../Button';
import { Skeleton } from '../ui';
import { Glyph } from './Glyph';

// chip-free list, for every list in HQ (Needs you, the task sidebar, the merge queue). List holds rows or
// ListSections; a ListSection has a --type-label header with its count (from the counts store) on the right.
// Row: a status glyph or seat dot on the left, a title (one line, two on Needs you) and a sub line, then meta (ETA
// or time) and at most one inline action or a chevron. Min height 48 px (40 px with a mouse from 1024 px), 12 px
// side padding, --line hairlines between rows.
// States: rest, hover (--card2), pressed (sub and meta step up to --text2, so they keep 4.5:1 on the darker mix),
// keyboard focus ring, selected (a 2 px --you bar on the left plus --card2),
// entering (.rise), leaving (fade to 0, then the height closes to 0 over --dur-leave, leaving no gap), stale
// (--stale opacity), empty (one plain sentence in --text3), error (one line plus Try again).
// useLeaving keeps a dropped item on screen while it leaves, so a page only maps its live items.
const CSS = `
.kit-list { min-width: 0; }
.kit-list__item + .kit-list__item { border-top: 1px solid var(--line); }
.kit-row {
  position: relative; display: flex; align-items: stretch; min-width: 0; min-height: 48px;
  color: var(--text); transition: background-color var(--dur-press) var(--ease-out);
}
.kit-leave > .kit-row { min-height: 0; }
.kit-row__main {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-5); box-sizing: border-box;
  padding: var(--space-3) var(--space-6); margin: 0; border: 0; border-radius: 0; background: none;
  color: inherit; font: inherit; text-align: left; text-decoration: none;
}
button.kit-row__main, a.kit-row__main { cursor: pointer; -webkit-tap-highlight-color: transparent; }
.kit-row[data-interactive]:hover, .kit-row[data-look="hover"] { background: var(--card2); }
.kit-row[data-interactive]:has(> .kit-row__main:active), .kit-row[data-look="pressed"] { background: color-mix(in oklch, var(--card2) 60%, var(--line2)); }
.kit-row[data-interactive]:has(> .kit-row__main:active) .kit-row__sub, .kit-row[data-interactive]:has(> .kit-row__main:active) .kit-row__meta,
.kit-row[data-look="pressed"] .kit-row__sub, .kit-row[data-look="pressed"] .kit-row__meta { color: var(--text2); }
.kit-row__main:focus-visible, .kit-row[data-look="focus"] > .kit-row__main { outline: 2px solid var(--you); outline-offset: -2px; border-radius: var(--radius-btn-s); }
.kit-row[data-selected] { background: var(--card2); box-shadow: inset 2px 0 0 var(--you); }
.kit-row[data-stale] > * { opacity: var(--stale); }
.kit-row__lead { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; min-width: 10px; }
.kit-row__text { flex: 1; min-width: 0; }
.kit-row__title { display: block; font: var(--type-body); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-row__title[data-lines="2"] { display: -webkit-box; white-space: normal; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-clamp: 2; }
.kit-row__sub { display: block; font: var(--type-small); color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-row__meta { flex-shrink: 0; font: var(--type-meta); color: var(--text3); font-variant-numeric: tabular-nums; white-space: nowrap; }
.kit-row__chev { width: 14px; height: 14px; flex-shrink: 0; color: var(--text3); }
.kit-row__action { flex-shrink: 0; display: flex; align-items: center; padding-right: var(--space-6); }
.kit-list__head {
  display: flex; align-items: baseline; gap: var(--space-6); padding: var(--space-6) var(--space-6) var(--space-3);
  font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3);
}
.kit-list__head > :first-child { flex: 1; min-width: 0; }
.kit-list__count { font: var(--type-meta); font-variant-numeric: tabular-nums; letter-spacing: 0; }
.kit-list__msg { display: flex; align-items: center; gap: var(--space-4); min-height: 48px; box-sizing: border-box; padding: var(--space-3) var(--space-6); font: var(--type-body); color: var(--text2); }
.kit-list__msg > span { flex: 1; min-width: 0; }
.kit-list__msg--empty { color: var(--text3); }
.kit-list__skel { display: flex; align-items: center; gap: var(--space-5); min-height: 48px; box-sizing: border-box; padding: 0 var(--space-6); }
.kit-list__skel + .kit-list__skel { border-top: 1px solid var(--line); }
@media (min-width: 1024px) and (pointer: fine) {
  .kit-row, .kit-list__msg, .kit-list__skel { min-height: 40px; }
}
@media (prefers-reduced-motion: reduce) { .kit-row { transition: none; } }
`;

export function ListStyle() {
  return <style href="hq-kit-list" precedence="default">{CSS}</style>;
}

interface StateProps {
  loading?: boolean;                 // first load only: skeleton rows in the final heights
  rows?: number;                     // how many skeleton rows (3)
  error?: ReactNode | boolean;       // true for the plain "This did not load."
  onRetry?: () => void;
  empty?: ReactNode;                 // one plain sentence when there are no rows ("Nothing needs you")
}

function body({ loading, rows = 3, error, onRetry, empty }: StateProps, children: ReactNode) {
  if (loading) {
    return Array.from({ length: rows }, (_, i) => (
      <div key={i} className="kit-list__skel" aria-hidden>
        <Skeleton className="size-2.5 rounded-full" />
        <Skeleton className={clsx('h-3', i % 2 ? 'w-1/2' : 'w-2/3')} />
      </div>
    ));
  }
  if (error) {
    return (
      <div className="kit-list__msg" role="alert">
        <Glyph state="failed" />
        <span>{error === true ? 'This did not load.' : error}</span>
        {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
      </div>
    );
  }
  if (empty != null && Children.toArray(children).length === 0) return <div className="kit-list__msg kit-list__msg--empty">{empty}</div>;
  return children;
}

export function List({ children, label, className, ...state }: StateProps & { children?: ReactNode; label?: string; className?: string }) {
  return (
    <div className={clsx('kit-list', className)} aria-label={label} aria-busy={state.loading || undefined}>
      <ListStyle />
      {body(state, children)}
    </div>
  );
}

export function ListSection({ title, count, right, children, className, ...state }: StateProps & {
  title: ReactNode;
  count?: number | null;     // from useCounts; hidden while unknown
  right?: ReactNode;         // optional extra before the count
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={clsx('kit-list__section', className)} aria-label={typeof title === 'string' ? title : undefined} aria-busy={state.loading || undefined}>
      <ListStyle />
      <div className="kit-list__head">
        <span>{title}</span>
        {right}
        {count != null && Number.isFinite(count) && <span className="kit-list__count">{count}</span>}
      </div>
      {body(state, children)}
    </section>
  );
}

export interface RowProps {
  lead?: ReactNode;          // a status glyph or a seat colour dot
  title: ReactNode;
  lines?: 1 | 2;             // two title lines on Needs you
  sub?: ReactNode;           // project · source · time
  meta?: ReactNode;          // ETA or time
  action?: ReactNode;        // at most one inline action, a small Button
  chevron?: boolean;
  onClick?: () => void;
  href?: string;
  selected?: boolean;
  stale?: boolean;
  entering?: boolean;        // .rise as it arrives
  leaving?: boolean;         // fade, then close the height over --dur-leave
  onLeft?: () => void;       // the leave finished: drop the item now
  look?: 'hover' | 'pressed' | 'focus';  // gallery only: force a look
  className?: string;
}

export function Row({
  lead, title, lines = 1, sub, meta, action, chevron, onClick, href, selected, stale, entering, leaving, onLeft, look, className,
}: RowProps) {
  const inner = (
    <>
      {lead && <span className="kit-row__lead">{lead}</span>}
      <span className="kit-row__text">
        <span className="kit-row__title" data-lines={lines === 2 ? 2 : undefined}>{title}</span>
        {sub && <span className="kit-row__sub">{sub}</span>}
      </span>
      {meta != null && <span className="kit-row__meta">{meta}</span>}
      {chevron && <ChevronRight className="kit-row__chev" aria-hidden />}
    </>
  );
  const main = href ? <a className="kit-row__main" href={href} aria-current={selected ? 'true' : undefined} onClick={onClick}>{inner}</a>
    : onClick ? <button type="button" className="kit-row__main" aria-current={selected ? 'true' : undefined} onClick={onClick}>{inner}</button>
    : <div className="kit-row__main">{inner}</div>;
  // The wrapper is always there, so a row that starts leaving keeps its DOM (no remount, no second .rise).
  return (
    <div
      className={clsx('kit-list__item', leaving ? 'kit-leave' : entering && 'rise')}
      inert={leaving || undefined}
      onAnimationEnd={leaving ? (e) => { if (e.target === e.currentTarget) onLeft?.(); } : undefined}
    >
      <div
        className={clsx('kit-row', className)}
        data-interactive={href || onClick ? true : undefined}
        data-selected={selected || undefined}
        data-stale={stale || undefined}
        data-look={look}
      >
        {main}
        {action && <div className="kit-row__action">{action}</div>}
      </div>
    </div>
  );
}

export interface Shown<T> {
  key: string;
  item: T;
  leaving: boolean;     // pass to Row
  entering: boolean;    // pass to Row: true for items that arrived after the first render
  left: () => void;     // pass to Row as onLeft
}

// Keeps items that dropped out of `items` on screen, in their old place, until their Row has left; marks items that
// arrive later as entering. Map the result to Rows with key={s.key}.
export function useLeaving<T>(items: readonly T[], keyOf: (item: T) => string): Shown<T>[] {
  const rendered = useRef<Array<{ key: string; item: T }>>([]);
  const initial = useRef<Set<string> | null>(null);
  const gone = useRef(new Set<string>());
  const [, bump] = useState(0);

  const live = new Set(items.map(keyOf));
  if (initial.current === null) initial.current = live;
  const out = items.map((item) => ({ key: keyOf(item), item, leaving: false }));
  const prev = rendered.current;
  prev.forEach((e, idx) => {
    if (live.has(e.key) || gone.current.has(e.key)) return;
    let at = 0;   // just after the nearest earlier row that is still shown
    for (let j = idx - 1; j >= 0; j--) {
      const k = out.findIndex((o) => o.key === prev[j].key);
      if (k >= 0) { at = k + 1; break; }
    }
    out.splice(at, 0, { key: e.key, item: e.item, leaving: true });
  });

  useLayoutEffect(() => {
    rendered.current = out.map(({ key, item }) => ({ key, item }));
    for (const k of gone.current) if (!out.some((o) => o.key === k)) gone.current.delete(k);
  });

  const first = initial.current;
  return out.map((o) => ({
    ...o,
    entering: !first.has(o.key),
    left: () => { gone.current.add(o.key); bump((n) => n + 1); },
  }));
}
