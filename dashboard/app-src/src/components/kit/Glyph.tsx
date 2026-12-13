// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import type { ReactNode } from 'react';

// status glyph: the 14 shapes of the status map, each with its colour token and a
// word. Shape plus word plus colour, always all three, so every screen reads in greyscale. 10 px in rows, 8 px in
// dense strips. The word shows next to the shape (word) or goes in aria-label.
export type GlyphState =
  | 'working' | 'warming' | 'needs' | 'idle' | 'resting' | 'interactive' | 'reserved'
  | 'off' | 'queued' | 'review' | 'done' | 'failed' | 'blocked' | 'paused';

export const GLYPH: Record<GlyphState, { word: string; color: string; shape: string }> = {
  working: { word: 'Working', color: 'var(--ok)', shape: 'filled circle' },
  warming: { word: 'Warming up', color: 'var(--ok)', shape: 'half circle' },
  needs: { word: 'Needs you', color: 'var(--warn)', shape: 'triangle' },
  idle: { word: 'Idle', color: 'var(--text2)', shape: 'ring' },
  resting: { word: 'Resting', color: 'var(--text2)', shape: 'crescent' },
  interactive: { word: 'With you', color: 'var(--you)', shape: 'square' },
  reserved: { word: 'Reserved', color: 'var(--text2)', shape: 'diamond' },
  off: { word: 'Off', color: 'var(--text2)', shape: 'short bar' },
  queued: { word: 'Queued', color: 'var(--text3)', shape: 'dashed ring' },
  review: { word: 'In review', color: 'var(--ok)', shape: 'ring with dot' },
  done: { word: 'Done', color: 'var(--ok)', shape: 'tick' },
  failed: { word: 'Failed', color: 'var(--bad)', shape: 'cross' },
  blocked: { word: 'Blocked', color: 'var(--text2)', shape: 'hatched square' },
  paused: { word: 'Paused', color: 'var(--bad)', shape: 'two bars' },
};

// legend order: the status map's own order
export const GLYPH_STATES = Object.keys(GLYPH) as GlyphState[];

const RING = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 } as const;
const LINE = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

// every shape on a 10 x 10 box, drawn in currentColor
function Shape({ state }: { state: GlyphState }) {
  switch (state) {
    case 'working': return <circle cx="5" cy="5" r="4.5" fill="currentColor" />;
    case 'warming': return <><circle cx="5" cy="5" r="4" {...RING} /><path d="M5 1 A4 4 0 0 0 5 9 Z" fill="currentColor" /></>;
    case 'needs': return <path d="M5 0.6 L9.7 9.2 H0.3 Z" fill="currentColor" strokeLinejoin="round" />;
    case 'idle': return <circle cx="5" cy="5" r="4" {...RING} />;
    case 'resting': return <path d="M5 1.25 a2.5 2.5 0 0 0 3.75 3.75 a3.75 3.75 0 1 1 -3.75 -3.75 Z" fill="currentColor" />;
    case 'interactive': return <rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" />;
    case 'reserved': return <path d="M5 0.4 L9.6 5 L5 9.6 L0.4 5 Z" fill="currentColor" />;
    case 'off': return <rect x="1" y="4" width="8" height="2" rx="1" fill="currentColor" />;
    case 'queued': return <circle cx="5" cy="5" r="4" {...RING} strokeDasharray="2.2 1.4" />;
    case 'review': return <><circle cx="5" cy="5" r="4" {...RING} /><circle cx="5" cy="5" r="1.6" fill="currentColor" /></>;
    case 'done': return <path d="M1.4 5.4 L4 8 L8.7 2.3" {...LINE} />;
    case 'failed': return <path d="M2 2 L8 8 M8 2 L2 8" {...LINE} />;
    case 'blocked': return <><rect x="1" y="1" width="8" height="8" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M1 5 L5 1 M1 9 L9 1 M5 9 L9 5" fill="none" stroke="currentColor" strokeWidth="1" /></>;
    case 'paused': return <><rect x="1.5" y="1" width="2.6" height="8" rx="0.6" fill="currentColor" /><rect x="5.9" y="1" width="2.6" height="8" rx="0.6" fill="currentColor" /></>;
  }
}

export function Glyph({ state, dense, word, label, live, className }: {
  state: GlyphState;
  dense?: boolean;                // 8 px for dense strips, else 10 px
  word?: boolean | ReactNode;     // true shows the state word next to the shape; a node replaces it ("Back 16:10")
  label?: string;                 // the spoken word when no word shows (defaults to the state word)
  live?: boolean;                 // the working shape breathes (.pulse-dot, off under reduced motion)
  className?: string;
}) {
  const g = GLYPH[state] || GLYPH.idle;
  const px = dense ? 8 : 10;
  const shown = word === true ? g.word : word || null;
  const shape = (
    <svg className={clsx('kit-glyph__shape', live && 'pulse-dot rounded-full')} width={px} height={px} viewBox="0 0 10 10" style={{ color: g.color }} aria-hidden>
      <Shape state={state in GLYPH ? state : 'idle'} />
    </svg>
  );
  if (shown) return <span className={clsx('kit-glyph', className)} data-state={state}>{shape}<span>{shown}</span></span>;
  return <span className={clsx('kit-glyph', className)} data-state={state} role="img" aria-label={label || g.word}>{shape}</span>;
}
