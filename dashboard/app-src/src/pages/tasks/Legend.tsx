// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { Disclosure } from '../../components/kit/Disclosure';
import { Glyph } from '../../components/kit/Glyph';
import { seatColor, tint } from '../../lib/colors';
import { SOURCE_WORDS, TASK_GLYPHS } from './shared';

// The Legend under the task sidebar, a disclosure that is
// closed by default and remembers its state. It explains the row glyphs, the part segment key, the ETA words and
// the source words. Shape plus word plus colour, so it reads in greyscale too.

// The part lanes key, drawn with the very looks Parts.tsx barLook gives its bars, in the order a part lives them,
// then the now line. Running and review bars take the owner's and the critic's own colour on the chart; the key shows
// them in the neutral colour a part with no owner gets, and says so in words.
const ANY = seatColor(null);
const SEGMENTS: { word: string; cls: string; style?: CSSProperties }[] = [
  { word: 'Not started yet', cls: 'border border-dashed border-line2' },
  { word: 'Working, in the owner\'s colour', cls: 'lane-run', style: { backgroundColor: ANY } },
  { word: 'In review, in the critic\'s colour', cls: '', style: { background: tint(ANY, 35), boxShadow: `inset 0 0 0 1px ${tint(ANY, 70)}` } },
  { word: 'Work done', cls: 'bg-okfill' },
  { word: 'Needs you', cls: 'bg-warnfill' },
  { word: 'Failed', cls: 'bg-bad' },
  { word: 'Paused or stopped', cls: 'bg-line2' },
];

const Head = ({ children }: { children: string }) => (
  <h3 className="mb-inline font-mono text-ramp-2xs uppercase tracking-[.12em] text-text3">{children}</h3>
);

// The desktop sidebar column is 100dvh less the top bar and the page padding (121 px); its header block, the Legend's
// 44 px row and three task rows take about 28rem of it with the body closed. So the open body is at most that rest
// (never under 120 px, never over 360 px) and scrolls by itself: the task list keeps its rows and the Legend's end
// stays reachable. On the phone the page scrolls, so the body takes its full height there.
const BODY_MAX = 'lg:max-h-[min(360px,max(120px,calc(100dvh_-_28rem)))] lg:overflow-y-auto lg:overscroll-contain';

export function Legend({ className }: { className?: string }) {
  return (
    <Disclosure id="task-legend" page="tasks" title="Legend" className={clsx('px-3', className)}>
      {/* focusable, so the keyboard can scroll the body where it has its own scroll */}
      <div role="region" aria-label="Legend" tabIndex={0} className={clsx('space-y-group rounded-[var(--radius-btn-s)] pb-4 pt-1 text-ramp-sm text-text2 outline-none focus-visible:ring-2 focus-visible:ring-you', BODY_MAX)}>
        <section>
          <Head>Task status</Head>
          <ul className="grid grid-cols-2 gap-x-group gap-y-1.5">
            {TASK_GLYPHS.map(([state, word]) => (
              <li key={word} className="flex min-w-0 items-center gap-inline"><Glyph state={state} label={word} /><span className="min-w-0 break-words">{word}</span></li>
            ))}
          </ul>
        </section>
        <section>
          <Head>Part lanes</Head>
          <ul className="space-y-1.5">
            {SEGMENTS.map((s) => (
              <li key={s.word} className="flex min-w-0 items-center gap-inline">
                <span aria-hidden className={clsx('h-2.5 w-6 shrink-0 rounded-full', s.cls)} style={s.style} />
                <span className="min-w-0 break-words">{s.word}</span>
              </li>
            ))}
            <li className="flex min-w-0 items-center gap-inline">
              <span aria-hidden className="relative h-3.5 w-6 shrink-0"><span className="absolute inset-y-0 left-1/2 w-px bg-you/70" /></span>
              <span className="min-w-0 break-words">Now</span>
            </li>
          </ul>
        </section>
        <section>
          <Head>Finish times</Head>
          <dl className="space-y-1.5">
            <div><dt className="font-mono text-text tabular">17:30 to 18:05</dt><dd className="text-text3">A finish range: done between these local time times</dd></div>
            <div><dt className="font-mono text-text tabular">~17:40</dt><dd className="text-text3">One time, only once Partwise's estimates have earned it</dd></div>
          </dl>
        </section>
        <section>
          <Head>Where it came from</Head>
          <ul className="space-y-1">
            {SOURCE_WORDS.map((w) => <li key={w}>{w.charAt(0).toUpperCase() + w.slice(1)}</li>)}
          </ul>
        </section>
      </div>
    </Disclosure>
  );
}
