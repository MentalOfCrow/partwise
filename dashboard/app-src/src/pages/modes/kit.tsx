// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import * as modesVm from '@lib/vm/modes.js';

// Shapes of the modes view model (dashboard/lib/vm/modes.js build). The third mode keeps its stored id 'vacation'
// and shows as Away (LABELS).
export type ModeId = 'day' | 'night' | 'vacation';
export interface Result { ok: boolean; message: string; status?: number | null; body?: unknown }
export interface Pending { state: 'pending' | 'ok' | 'error'; message: string; at: string }
export interface Flag { key: string; label: string; on: boolean }
export interface Project { id: string; name: string; selected: boolean }
export interface Schedule { enabled: boolean; start: string | null; end: string | null; from: string | null; to: string | null; text: string }
export interface Mode {
  id: ModeId; label: string; active: boolean; flags: Flag[]; schedule: Schedule | null; projects: Project[];
  everyProject?: Project[]; fableCapPct: number | null; nowText: string; window: string; auto: boolean;
}
// byText and pausedByText: who did it in words ('you', 'main', 'the schedule' and so on), '' when nobody is named
export interface ModesVm {
  status: 'loading' | 'ready' | 'error'; error: { message: string; status: number | null } | null;
  pending: Record<string, Pending>; active: ModeId | null; activeLabel: string; sinceText: string; by: string | null; byText: string;
  paused: boolean; pausedSinceText: string; pausedBy: string | null; pausedByText: string; version: number | null;
  next: { mode: ModeId; verb: string; atText: string } | null; nextText: string; modes: Mode[];
}

// The screen's actions, straight from the view model (each one writes, then reloads the modes).
export const actions = {
  activate: (mode: ModeId) => modesVm.activate(mode) as Promise<Result>,
  setFlag: (mode: ModeId, key: string, on: boolean) => modesVm.setFlag(mode, key, on) as Promise<Result>,
  setSchedule: (mode: ModeId, s: Record<string, unknown>) => modesVm.setSchedule(mode, s) as Promise<Result>,
  setProjects: (mode: ModeId, ids: string[]) => modesVm.setProjects(mode, ids) as Promise<Result>,
  setFableCap: (mode: ModeId, pct: number) => modesVm.setFableCap(mode, pct) as Promise<Result>,
};

// What the page hands every card: one write with a toast and Undo, the pending state of a key, and a
// counter that tells switches to drop a remembered flip and show the server's value again.
export interface Ctl {
  vm: ModesVm;
  pending: (key: string) => Pending | undefined;
  change: (run: () => Promise<Result>, okText: (r: Result) => string, undo?: () => Promise<Result>, undoText?: string) => Promise<Result>;
  toast: (text: string, undo?: () => void) => void;
  openSheet: (mode: ModeId) => void;
  release: number;
}

export const LABELS: Record<ModeId, string> = { day: 'Day', night: 'Night', vacation: 'Away' };
export const FLAG_SHORT: Record<string, string> = { outsideProject: 'Files outside project folders', browser: 'Browser access' };

// Times inside a sentence ('23:00', 'Thu 07:00', 'Sat 13 Feb') go in the mono font, the words stay sans.
const TIME_RE = /((?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?(?:\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?: \d\d:\d\d)?|\d\d:\d\d))/;
export function MonoTimes({ text }: { text: string | null | undefined }) {
  const parts = String(text ?? '').split(TIME_RE);
  return (
    <>
      {parts.map((s, i) => (s === '' ? null : i % 2
        ? <span key={i} className="font-mono text-[.94em] tabular text-text">{s}</span>
        : <Fragment key={i}>{s}</Fragment>))}
    </>
  );
}

// A small switch: role switch, the knob moves only when `on` changes (the server's answer). The kit's toggle sizes
// (components/kit/Toggle.tsx): a 36 x 20 track with a 14 px knob, 44 x 24 with an 18 px knob on touch. With a mouse the
// button is the track and a before: box makes the hit area 44 px tall; on touch the button itself is the
// --hit-min square round the track, so a phone measures the target it taps, and its negative margins keep the row
// as tall as the track makes it.
export function Switch({ on, onClick, disabled, busy, label, labelledBy }: {
  on: boolean; onClick?: () => void; disabled?: boolean; busy?: boolean; label?: string; labelledBy?: string;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} aria-labelledby={labelledBy} aria-busy={busy || undefined}
      disabled={disabled} onClick={onClick}
      className={clsx(
        'group/sw relative inline-grid shrink-0 place-items-center rounded-full outline-none disabled:cursor-not-allowed disabled:opacity-45',
        'before:absolute before:-inset-x-[11px] before:-inset-y-3 before:content-[""] pointer-coarse:-my-2.5 pointer-coarse:min-h-[var(--hit-min)] pointer-coarse:min-w-[var(--hit-min)] pointer-coarse:before:inset-0',
        busy && 'animate-pulse cursor-wait',
      )}
    >
      <span
        aria-hidden
        className={clsx(
          'relative h-5 w-9 rounded-full border transition-colors duration-200 pointer-coarse:h-6 pointer-coarse:w-11',
          'group-focus-visible/sw:outline-2 group-focus-visible/sw:outline-offset-2 group-focus-visible/sw:outline-you',
          on ? 'border-transparent bg-okfill' : 'border-line2 bg-track',
        )}
      >
        <span className={clsx('absolute left-0.5 top-1/2 size-3.5 -translate-y-1/2 rounded-full shadow-sm transition-transform duration-200 ease-out pointer-coarse:size-[18px]',
          on ? 'translate-x-4 bg-card pointer-coarse:translate-x-5' : 'bg-text3')} />
      </span>
    </button>
  );
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return <p role="status" className="fade-in text-[12.5px] leading-snug text-bad">{children}</p>;
}

export function Block({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2.5 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-mono text-[10.5px] font-medium uppercase tracking-[.12em] text-text3">{title}</h3>
        {right && <div className="flex items-center gap-2 text-[12px] text-text3">{right}</div>}
      </div>
      {children}
    </div>
  );
}

// One toast at a time, with an optional Undo; it leaves after six seconds.
export function useToast() {
  const [t, setT] = useState<{ id: number; text: string; undo?: () => void } | null>(null);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => setT(null), 6000);
    return () => clearTimeout(h);
  }, [t]);
  const show = useCallback((text: string, undo?: () => void) => setT({ id: Date.now() + Math.random(), text, undo }), []);
  const node = t ? (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
      <div key={t.id} role="status" aria-live="polite" className="rise pointer-events-auto flex max-w-[560px] items-center gap-3 rounded-xl bg-[var(--btn)] py-2.5 pl-4 pr-2 text-[13px] text-[var(--onbtn)] shadow-[var(--shadow)]">
        <span className="min-w-0 flex-1 leading-snug">{t.text}</span>
        {t.undo && (
          <button type="button" className="relative shrink-0 rounded-lg px-2.5 py-1 font-semibold underline-offset-2 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:underline" onClick={() => { const u = t.undo; setT(null); u?.(); }}>Undo</button>
        )}
        <button type="button" aria-label="Dismiss" className="relative shrink-0 rounded-lg p-1 opacity-60 after:absolute after:-inset-2.5 hover:opacity-100" onClick={() => setT(null)}><X className="size-3.5" /></button>
      </div>
    </div>
  ) : null;
  return { show, node };
}
