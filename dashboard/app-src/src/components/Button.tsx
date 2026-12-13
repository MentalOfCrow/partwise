// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'you';

const DONE_MS = 1500;

// The done word shows for 1.5 s each time `done` turns from empty to a word (a new success), then the button rests.
function useDoneFlash(word: string | false | null | undefined) {
  const [flash, setFlash] = useState<string | null>(null);
  const prev = useRef(word);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const was = prev.current;
    prev.current = word;
    if (!word || was) return;
    setFlash(word);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), DONE_MS);
  }, [word]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return flash;
}

// Tinted-glass buttons: a transparent tint of the tone with a soft border, a one-shot diagonal shine
// on hover, a 1 px lift with a gentle glow, and a press-down scale. No solid slabs of colour.
// States: rest, hover, press, focus ring, disabled (40%, `reason` goes in the title), busy (spinner plus
// "Working...") and done (tick plus the past-tense word for 1.5 s). Pass busy={m.isPending} and
// done={m.isSuccess && 'Saved'}. With either prop set, all faces share one cell, so the width never jumps.
// look (gallery only) holds the hover, press or focus face still through data-look (index.css).
export function Button({
  tone = 'neutral', size = 'md', icon, children, className, href, busy, done, reason, title, onClick, look, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: Tone; size?: 'sm' | 'md'; icon?: ReactNode; href?: string;
  busy?: boolean; done?: string | false | null; reason?: string;
  look?: 'hover' | 'press' | 'focus';
}) {
  const flash = useDoneFlash(done);
  const lastDone = useRef<string | null>(null);
  if (flash) lastDone.current = flash;
  const phase = busy ? 'busy' : flash ? 'done' : 'rest';
  const cls = clsx('hq-btn', `hq-btn--${tone}`, size === 'sm' && 'hq-btn--sm', phase === 'busy' && 'hq-btn--busy', phase === 'done' && 'hq-btn--done', className);
  const restFace = (<>{icon}<span>{children}</span></>);
  const face = (p: typeof phase) => ({ 'data-off': phase !== p || undefined, 'aria-hidden': phase !== p || undefined });
  const inner = busy === undefined && done === undefined ? restFace : (
    <span className="hq-btn__stack">
      <span className="hq-btn__face" {...face('rest')}>{restFace}</span>
      <span className="hq-btn__face" {...face('busy')}><LoaderCircle className="kit-spin" aria-hidden /><span>Working...</span></span>
      {lastDone.current && <span className="hq-btn__face" {...face('done')}><Check aria-hidden /><span>{flash || lastDone.current}</span></span>}
    </span>
  );
  if (href) return <a href={href} className={cls} title={title} data-look={look}>{inner}</a>;
  return (
    <button
      className={cls}
      data-look={look}
      title={rest.disabled && reason ? reason : title}
      aria-busy={phase === 'busy' || undefined}
      aria-disabled={phase !== 'rest' || undefined}
      onClick={phase === 'rest' ? onClick : (e) => e.preventDefault()}
      {...rest}
    >
      {inner}
    </button>
  );
}

export function Chip({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={clsx('hq-chip', `hq-chip--${tone}`, className)}>
      <span className="hq-chip__dot" aria-hidden />
      {children}
    </span>
  );
}
