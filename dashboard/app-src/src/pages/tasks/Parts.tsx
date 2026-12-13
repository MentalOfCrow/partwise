// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, CircleDashed, Play, RotateCcw, X } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/kit/EmptyState';
import { seatColor, tint } from '../../lib/colors';
import { partTitle } from '../../lib/format';
import { fileLabel } from '@lib/vm/plain-words.js';
import { partsCountText } from '@lib/vm/tasks.js';
import { etaText } from '../../lib/tasks';
import { ReleaseHold, holdKey, type HoldLane } from './ReleaseHold';
import { ActLine, SeatPill, StatusChip, partEta, plural, unpausePart, useAct, type Bar, type Detail, type Lane } from './shared';

// Parts as lanes on the task clock: what each part is and who owns it, its work and review spans in
// time with the now line, then its live status, the critic's verdict and the time left on its estimate.
// A part that waits on another task's file has Release hold (ReleaseHold.tsx).
// a part HQ checked at 60 minutes of work (or split, or split off) has one plain line under its result (checkText).
// Polish: the kit's spacing roles and type ramp, the kit EmptyState for a task with no parts (start-aligned on phones,
// centred from 640 px), a "Critic" word before each verdict so it reads without the column heads (hidden under 768 px),
// and bars at least 4 px wide so a short span still shows. Legend.tsx draws the same bar looks as barLook below.
// The header count is vm/tasks.js partsCountText: "1 of 3 parts done", or Planning while the task has no parts yet
// (No parts once it closed without any), never "0 of 0 parts done".
const COLS = 'md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_200px]';
// the clock column is about 190 px wide at 1440 px, room for four time labels: past four ticks only every second (or
// third) one is labelled, so they never run into each other; every tick keeps its grid line
const tickStride = (n: number) => Math.max(1, Math.ceil(n / 4));
const NOT_STARTED = new Set(['queued', 'waiting', 'pending', 'planned']);

export function Parts({ t }: { t: Detail }) {
  const act = useAct();
  const lanes = Array.isArray(t.lanes) ? t.lanes : [];
  const tl = t.timeline;
  return (
    <section className="space-y-stack">
      <div className="flex items-baseline justify-between gap-stack">
        <h2 className="text-ramp-md font-semibold tracking-tight text-text">Parts</h2>
        <span className="font-mono text-ramp-xs text-text3 tabular">{partsCountText(t)}</span>
      </div>
      <div className="glass overflow-hidden">
        {!lanes.length ? (t.closed ? (
          <EmptyState title="Closed before it got any parts."
            body="Nothing was split out, so there is no lane to draw. The report and the thread below hold whatever story there is." />
        ) : (
          <EmptyState title="No parts yet. Still cooking the plan."
            body="The task gets split into parts first. Each one lands here with its owner, its spot on the clock and the critic's verdict." />
        )) : (
          <>
            <div className={clsx('hidden border-b border-line px-5 py-2.5 font-mono text-ramp-2xs uppercase tracking-[.12em] text-text3 md:grid md:gap-5', COLS)} aria-hidden>
              <span>Part and result</span>
              <span className="relative h-4">
                {(tl?.ticks || []).map((k, i, all) => (i % tickStride(all.length) ? null : (
                  <span key={i} className={clsx('absolute top-0 whitespace-nowrap normal-case tracking-normal tabular', i && '-translate-x-1/2')} style={{ left: `${k.pct}%` }}>{k.text}</span>
                )))}
              </span>
              <span>Status and critic</span>
            </div>
            <ol className="divide-y divide-line">
              {lanes.map((l, i) => <LaneRow key={l.n} t={t} l={l} i={i} act={act} />)}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}

// a lane shows only the plain title and the plain live line (vm/tasks.js runs the part title through plainTitle
// and the live line through plainLive); a title with nothing plain left reads 'Part <n>', never the raw title.
function LaneRow({ t, l, i, act }: { t: Detail; l: Lane; i: number; act: ReturnType<typeof useAct> }) {
  const files = Array.isArray(l.files) ? l.files : [];
  const result = l.result || l.waitText;
  const key = `unpause:${t.id}-${l.n}`;
  const e = partEta(t.id, l.n);
  const eta = ['running', 'needs_input'].includes(l.status) && e.left != null
    ? { text: etaText(e.left), over: e.left < 0 }
    : NOT_STARTED.has(l.status) && e.est ? { text: `estimate ${e.est} min`, over: false } : null;
  return (
    <li className={clsx('rise grid grid-cols-1 gap-x-5 gap-y-stack px-5 py-4', COLS)} style={{ animationDelay: `${Math.min(i, 10) * 25}ms` }}>
      <div className="min-w-0 space-y-1.5">
        <div className="flex min-w-0 items-baseline gap-inline">
          <span className="min-w-[14px] shrink-0 font-mono text-ramp-xs text-text3 tabular">{l.n}</span>
          <span className="min-w-0 break-words text-ramp-base text-text">{partTitle(l.title) || `Part ${l.n}`}</span>
        </div>
        {result && <p className="break-words pl-[22px] text-ramp-sm text-text3 md:line-clamp-2" title={result}>{result}</p>}
        {l.checkText && <p className="break-words pl-[22px] text-ramp-sm text-warn">{l.checkText}</p>}
        <div className="flex flex-wrap items-center gap-x-stack gap-y-1.5 pl-[22px] text-ramp-xs text-text3">
          {l.seat ? <SeatPill seat={l.seat} /> : <span>Not assigned</span>}
          {l.workText && <span className="font-mono tabular">{l.status === 'running' ? 'working' : 'worked'} {l.workText}</span>}
          {files.length > 0 && (
            <details className="group">
              <summary className="-my-2.5 flex min-h-10 cursor-pointer list-none items-center font-mono transition-colors hover:text-text2 pointer-coarse:-my-3 pointer-coarse:min-h-[var(--hit-min)]">{plural(files.length, 'file')}</summary>
              <ul className="fade-in mt-1.5 space-y-0.5">{files.map((f) => <li key={f} title={f} className="break-all font-mono text-ramp-xs text-text2">{fileLabel(f)}</li>)}</ul>
            </details>
          )}
          {l.verdictNotes && (
            <details className="group basis-full">
              <summary className="-my-2.5 flex min-h-10 cursor-pointer list-none items-center transition-colors hover:text-text2 pointer-coarse:-my-3 pointer-coarse:min-h-[var(--hit-min)]">Critic notes{l.verdictBy ? ` from ${l.verdictBy}` : ''}</summary>
              <p className="fade-in mt-1.5 whitespace-pre-wrap rounded-lg border border-line bg-bg2/50 px-3 py-2 text-ramp-sm text-text2">{l.verdictText}. {l.verdictNotes}</p>
            </details>
          )}
        </div>
      </div>

      <Track t={t} l={l} />

      <div className="flex flex-wrap items-center gap-x-stack gap-y-1.5 md:flex-col md:items-start">
        <StatusChip status={l.status} text={l.statusText} />
        <p className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ramp-sm text-text2" title={l.verdictText}>
          <span className="text-text3">Critic</span>
          <Verdict k={l.verdictKey} />{l.verdictShort || l.verdictText}
          {l.checkedText && l.verdict && <span className="font-mono text-ramp-xs text-text3 tabular">{l.checkedText}</span>}
        </p>
        {eta && <p className={clsx('font-mono text-ramp-xs tabular', eta.over ? 'text-warn' : 'text-text3')}>{eta.text}</p>}
        {l.paused && (
          <div className="space-y-1">
            <Button size="sm" tone="warn" icon={<Play />} disabled={act.busy(key)} onClick={() => act.run(key, () => unpausePart(t.id, l.n))}>
              {act.busy(key) ? 'Unpausing...' : 'Unpause part'}
            </Button>
          </div>
        )}
        <ActLine s={act.st[key]} />
        <ReleaseHold taskId={t.id} l={l as HoldLane} act={act} />
        <ActLine s={act.st[holdKey(t.id, l.n)]} />
      </div>
    </li>
  );
}

function Verdict({ k }: { k: string | null }) {
  if (k === 'pass') return <Check aria-hidden className="size-3.5 shrink-0 text-ok" />;
  if (k === 'fail') return <X aria-hidden className="size-3.5 shrink-0 text-bad" />;
  if (k === 'revise') return <RotateCcw aria-hidden className="size-3.5 shrink-0 text-warn" />;
  return <CircleDashed aria-hidden className="size-3.5 shrink-0 text-text3" />;   // not judged yet: a dashed ring, never a mark that reads as a dash
}

// The part's spans on the task clock. Work is drawn in the owner's colour while it runs and green once
// done; review in the critic's colour; a part not started yet is a dashed block just after now. The now line is
// the accent colour. Every look here has its own row in Legend.tsx, in the same words.
function Track({ t, l }: { t: Detail; l: Lane }) {
  const tl = t.timeline;
  if (!tl) return <div className="hidden md:block" />;
  return (
    <div className="relative hidden min-h-[36px] md:block" aria-hidden
      style={{ backgroundImage: 'linear-gradient(to right, var(--line) 1px, transparent 1px)', backgroundSize: `${tl.gridPct}% 100%` }}>
      {(l.bars || []).map((b, i) => {
        const s = barLook(b, l);
        return <span key={i} title={s.title} className={clsx('absolute top-1/2 h-2.5 min-w-1 -translate-y-1/2 rounded-full transition-[left,width] duration-500', s.cls)} style={{ left: `${b.leftPct}%`, width: `${b.widthPct}%`, ...s.style }} />;
      })}
      {tl.nowPct != null && <span title="Now" className="absolute inset-y-0 w-px bg-you/70" style={{ left: `${tl.nowPct}%` }} />}
    </div>
  );
}

function barLook(b: Bar, l: Lane): { cls: string; style: CSSProperties; title: string } {
  if (b.kind === 'queued') return { cls: 'border border-dashed border-line2', style: {}, title: l.waitText || 'Not started yet' };
  if (b.kind === 'review') {
    const who = l.reviewer || l.verdictBy;
    const c = seatColor(who);
    return { cls: l.status === 'reviewing' ? 'lane-run' : '', style: { background: tint(c, 35), boxShadow: `inset 0 0 0 1px ${tint(c, 70)}` }, title: `Review${who ? ` by ${who}` : ''}` };
  }
  const title = `Work${l.seat ? ` by ${l.seat}` : ''}${l.workText ? `, ${l.workText}` : ''}`;
  if (b.status === 'running') return { cls: 'lane-run', style: { backgroundColor: seatColor(l.seat) }, title };
  if (b.status === 'needs-you') return { cls: 'bg-warnfill', style: {}, title: `${title}, needs you` };
  if (b.status === 'failed') return { cls: 'bg-bad', style: {}, title: `${title}, failed` };
  if (b.status === 'blocked') return { cls: 'bg-line2', style: {}, title: `${title}, paused or stopped` };
  return { cls: 'bg-okfill', style: {}, title: `${title}, done` };
}
