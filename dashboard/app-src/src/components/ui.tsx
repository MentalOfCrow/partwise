// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import type { ReactNode } from 'react';
import type { SeatState } from '../lib/api';
import { clockOf } from '../lib/format';
import { Glyph } from './kit/Glyph';
import type { GlyphState } from './kit/Glyph';

// card. Plain use (children only) stays as it was. With a title, meta, action or footer it gets the kit anatomy:
// a header row (title in --type-strong, meta or one small action on the right), the body, and a footer pinned to the
// bottom; 16 px padding on the phone, 20 px from 1024 px, 12 px gaps.
// States: rest; hover lift (clickable cards only); selected; needs you (tone 'needs'); problem (tone 'problem');
// loading (`skeleton` in the card's own shape, or two lines; the header shows at once); stale (body at --stale
// opacity and "as of 09:12" in the header meta); refreshing (a 2 px --you hairline over cached content).
// look="hover" (gallery only) holds a clickable card's hover lift still through data-look (index.css).
export function Card({
  className, children, onClick, as = 'div',
  title, meta, action, footer, selected, tone, loading, skeleton, stale, asOf, refreshing, look,
}: {
  className?: string; children?: ReactNode; onClick?: () => void; as?: 'div' | 'button';
  title?: ReactNode; meta?: ReactNode; action?: ReactNode; footer?: ReactNode;
  selected?: boolean; tone?: 'needs' | 'problem'; loading?: boolean; skeleton?: ReactNode;
  stale?: boolean; asOf?: string | number | Date | null; refreshing?: boolean;
  look?: 'hover';
}) {
  const Tag = as;
  const asOfText = stale && asOf != null ? `as of ${typeof asOf === 'string' ? asOf : clockOf(new Date(asOf))}` : null;
  const metaNode = meta != null && asOfText ? <>{meta} · {asOfText}</> : meta ?? asOfText;
  const head = title != null || metaNode != null || action != null;
  const kit = head || footer != null;
  const body = loading ? (skeleton ?? (
    <div className="space-y-2" aria-hidden><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
  )) : children;
  return (
    <Tag
      onClick={onClick}
      data-look={look}
      aria-busy={loading || undefined}
      className={clsx(
        'glass text-left',
        kit && 'kit-card',
        onClick && 'lift cursor-pointer active:scale-[.99] focus-visible:outline-2 focus-visible:outline-you',
        selected && 'is-selected',
        tone === 'needs' && 'is-needs',
        tone === 'problem' && 'is-problem',
        refreshing && 'kit-refreshing',
        stale && !kit && 'is-stale',
        className,
      )}
    >
      {kit ? (
        <>
          {head && (
            <div className="kit-card__head">
              <div className={clsx('kit-card__title', stale && 'is-stale')}>{title}</div>
              {metaNode != null && <div className="kit-card__meta">{metaNode}</div>}
              {action}
            </div>
          )}
          <div className={clsx('kit-card__body', stale && 'is-stale')}>{body}</div>
          {footer != null && <div className={clsx('kit-card__foot', stale && 'is-stale')}>{footer}</div>}
        </>
      ) : body}
    </Tag>
  );
}

// Aligned cards: a card grid whose rows are all as tall as their tallest card. Columns come from className.
export function CardGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx('kit-grid-eq', className)}>{children}</div>;
}

// A fixed row slot inside a card of one kind: one line, and when the value is missing a --text3 placeholder
// ("No errors today") instead of collapsing, so cards in a grid line up row by row.
export function Slot({ value, empty, children, className }: { value: unknown; empty: ReactNode; children?: ReactNode; className?: string }) {
  const missing = value == null || value === '' || (typeof value === 'number' && !Number.isFinite(value));
  return <div className={clsx('kit-slot', missing && 'kit-slot--empty', className)}>{missing ? empty : (children ?? String(value))}</div>;
}

const SEAT_GLYPH: Record<SeatState, GlyphState> = {
  working: 'working', interactive: 'interactive', reserved: 'reserved', resting: 'resting', paused: 'paused', idle: 'idle', off: 'off',
};

// A seat's state as its status map glyph: a thin wrapper over kit Glyph, 10 px (8 px dense), the word in
// aria-label. The working shape breathes.
export function StateDot({ state, className, dense, label }: { state: SeatState; className?: string; dense?: boolean; label?: string }) {
  return <Glyph state={SEAT_GLYPH[state] || 'idle'} dense={dense} label={label} live={state === 'working'} className={clsx('shrink-0', className)} />;
}

// A thin limit bar: grey under 80 percent, bright at 80 and over, hatched when full.
export function Bar({ pct, className }: { pct: number | null | undefined; className?: string }) {
  const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div className={clsx('h-1 w-full overflow-hidden rounded-full bg-track', className)}>
      <div
        className={clsx('h-full rounded-full transition-[width] duration-500 ease-out', v >= 100 ? 'hatched' : v >= 80 ? 'bg-hi' : 'bg-bar')}
        style={{ width: `${pct == null ? 0 : Math.max(v, 2)}%` }}
      />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('skeleton', className)} />;
}

export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx('font-mono text-[10.5px] font-medium uppercase tracking-[.12em] text-text3', className)}>{children}</div>;
}

// Lone section, the layout rule: a section that stands alone on its page (an empty state, one short form, one
// card of copy) sits centred on wide screens at a reading width and takes the full width on phones; long copy in it
// stays start-aligned on phones. CSS: .kit-lone in index.css.
//   size  'read' (default) caps it at --lone-max (640 px); 'wide' at --lone-max-wide (960 px). Under 640 px: full width.
//   align 'start' (default) reads from the start everywhere; 'center' centres the copy from 640 px up only, so a short
//         title and one sentence can sit centred on desktop while phones still read from the start.
//   as    'section' (default, give it a label) or 'div' (inside something that already is a section).
// Use it as the one wrapper around a page's lone block: <LoneSection label="Tasks"><Card>...</Card></LoneSection>.
export function LoneSection({ children, className, size = 'read', align = 'start', as = 'section', label }: {
  children: ReactNode; className?: string;
  size?: 'read' | 'wide'; align?: 'start' | 'center'; as?: 'section' | 'div'; label?: string;
}) {
  const Tag = as;
  return (
    <Tag aria-label={label} className={clsx('kit-lone', size === 'wide' && 'kit-lone--wide', align === 'center' && 'kit-lone--center', className)}>
      {children}
    </Tag>
  );
}

export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-tight text-text">{title}</h2>
        {right && <div className="text-[13px] text-text3">{right}</div>}
      </div>
      {children}
    </section>
  );
}
