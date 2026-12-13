// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import type { ReactNode } from 'react';
import { Button } from '../Button';

export type BannerTone = 'you' | 'bad' | 'neutral';

export interface BannerProps {
  tone?: BannerTone;
  children: ReactNode;                                // one sentence
  action?: { label: string; onClick: () => void };    // at most one, a small button
  // An alarm the slot would hide behind this banner (AppBanner: idleNoteFor in dashboard/lib/live-rules.js),
  // on a line of its own under the sentence, with its own small button; title is its whole sentence on hover
  note?: { text: string; title?: string; action: { label: string; onClick: () => void } };
  className?: string;
}

// banner: a 40 px strip under the top bar, full width, the tone's tint and border, one sentence and at most one
// small action. Slides in over 200 ms (off under reduced motion). Problems are announced at once, the rest politely.
// A note adds a second line inside the same strip, which then grows to fit both; without one the strip,
// its classes and its children are exactly as before.
export function Banner({ tone = 'neutral', children, action, note, className }: BannerProps) {
  return (
    <div className={clsx('kit-banner', `kit-banner--${tone}`, note && 'flex-wrap h-auto! py-1! gap-y-1!', className)} role={tone === 'bad' ? 'alert' : 'status'}>
      <span className="kit-banner__text">{children}</span>
      {action && <Button size="sm" tone={tone} onClick={action.onClick}>{action.label}</Button>}
      {note && (
        <span className="flex min-w-0 basis-full items-center gap-3">
          <span className="kit-banner__text" title={note.title}>{note.text}</span>
          <Button size="sm" tone={tone} onClick={note.action.onClick}>{note.action.label}</Button>
        </span>
      )}
    </div>
  );
}

// The banner slot never stacks: of the banners that apply, it shows the one with the lowest priority number
// (1 is highest, see "Banner slot"). Each banner needs a stable key so a change slides the new one in.
export function BannerSlot({ banners, className }: { banners: Array<BannerProps & { key: string; priority: number }>; className?: string }) {
  const top = banners.reduce<(typeof banners)[number] | null>((a, b) => (!a || b.priority < a.priority ? b : a), null);
  if (!top) return null;
  const { key, priority: _p, ...rest } = top;
  return <Banner {...rest} key={key} className={clsx(className, rest.className)} />;
}
