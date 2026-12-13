// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, CircleDashed, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { TRIP_TITLE, fixPanelOf } from '@lib/vm/health.js';
import { Button, Chip, type Tone } from '../../components/Button';
import { Skeleton } from '../../components/ui';

// ---------- the Health view model (dashboard/lib/vm/health.js) as the page reads it ----------
export type Ok = boolean | null | undefined;
export interface ActResult { ok: boolean; status?: number | null; message?: string; body?: unknown }
export interface Server {
  ok: Ok; version: string | null; stale: boolean | null; staleText: string; statusText: string;
  heartbeatAt: string | null; heartbeatAgo: string; heartbeatEverySec: number;
  startedText: string; upFor: string; workers: number | null; port: number | null;
  runningVersion: string | null; diskVersion: string | null; diskShort: string | null; newestText: string;
  behindBy: number | null;
  heartbeatAgeSec?: number | null; lagP99Ms?: number | null; rssMB?: number | null;
}
// the newest health history rows (lib/vm/health.js recentOf)
export interface RecentRow { t: number; availGB: number | null; C: number | null; G: number | null; lagP99: number | null }
export interface CheckRow { key: string; label: string; ok: Ok; value: string }
export interface HealthVm {
  status: 'loading' | 'ready' | 'error'; error: { message: string } | null; loadedAt: string | null;
  server: Server | null; checks: CheckRow[]; sources: CheckRow[]; problems: string[];
  warnings: { source: string; message: string }[];
  recent?: RecentRow[];
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const dash = (v: string | null | undefined) => (v && String(v).trim() ? v : '-');

// Fine, a problem, or not checked: a shape, not only a colour. quiet draws fine in grey.
export function Mark({ ok, quiet, className }: { ok: Ok; quiet?: boolean; className?: string }) {
  if (ok === true) return <Check className={clsx('size-3.5 shrink-0', quiet ? 'text-text3' : 'text-ok', className)} aria-hidden />;
  if (ok === false) return <X className={clsx('size-3.5 shrink-0 text-bad', className)} aria-hidden />;
  return <CircleDashed className={clsx('size-3.5 shrink-0 text-text3', className)} aria-hidden />;
}

// A health card: the title, then on the right the meta line (--type-meta), an optional state chip and one small action;
// then its body. h-full: in a grid row every card is as tall as the tallest (equal heights, no fixed heights).
// The head wraps: the title and the chip cannot shrink and a Button with busy or done keeps the width of its widest face
// ("Working..."), so when the three do not fit beside the title (the long-run card at 320 px: 90 + 82 + 100 px in a 254 px
// card) the right group drops under the title, still right-aligned,
// instead of running past the card and the viewport. On one line the meta truncates as before.
export function HCard({ title, word, tone = 'neutral', sub, meta, action, children, className, i = 0 }: {
  title: string; word?: string; tone?: Tone; sub?: ReactNode; meta?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; i?: number;
}) {
  return (
    <section
      className={clsx('glass rise flex h-full min-w-0 flex-col p-4 lg:p-5',
        tone === 'bad' && 'border-[color-mix(in_oklch,var(--bad)_30%,var(--line))]',
        tone === 'warn' && 'border-[color-mix(in_oklch,var(--warn)_26%,var(--line))]', className)}
      style={{ animationDelay: `${i * 40}ms` }}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <h2 className="shrink-0 text-[14.5px] font-semibold tracking-tight text-text">{title}</h2>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {meta != null && meta !== '' && <span className="min-w-0 truncate font-mono text-[11.5px] text-text3 tabular">{meta}</span>}
          {word && <Chip tone={tone}>{word}</Chip>}
          {action && <div className="shrink-0">{action}</div>}
        </div>
      </div>
      {sub && <div className="mt-1.5 text-[12.5px] text-text3">{sub}</div>}
      {children}
    </section>
  );
}

// One status line in a card: a shape, an optional label, the reading in one line and at most one small action;
// 44 px tall so it is a touch target. A problem reads by shape and colour (red cross), fine is a grey tick.
export function Line({ ok, label, children, action }: { ok: Ok; label?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-11 min-w-0 items-center gap-2 text-[13px]">
      <Mark ok={ok} quiet />
      {label && <span className="shrink-0 text-text">{label}</span>}
      <span className={clsx('min-w-0 flex-1 truncate', ok === false ? 'text-bad' : 'text-text2')}>{children}</span>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

// The loading state of n Lines, at their final height.
export function LineSkeletons({ n }: { n: number }) {
  return (
    <div className="mt-2 divide-y divide-line" aria-hidden>
      {Array.from({ length: n }, (_, k) => <div key={k} className="flex min-h-11 items-center"><Skeleton className="h-4 w-full" /></div>)}
    </div>
  );
}

// Key and value rows; a row that is not fine reads by shape and colour (fail: red cross, none: dashed).
export interface Row { k: string; v: ReactNode; state?: 'fail' | 'none' | null }
export function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="mt-3 divide-y divide-line">
      {rows.map((r) => (
        <div key={r.k} className="flex items-baseline justify-between gap-4 py-2 text-[13px]">
          <dt className="shrink-0 text-text3">{r.k}</dt>
          <dd className={clsx('flex min-w-0 items-center justify-end gap-1.5 text-right font-mono text-[12.5px] tabular', r.state === 'fail' ? 'text-bad' : r.state === 'none' ? 'text-text3' : 'text-text')}>
            {r.state && <Mark ok={r.state === 'fail' ? false : null} />}
            <span className="min-w-0 break-words">{r.v}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

// Runs a write, stays busy while it runs, then holds its answer for one calm line.
export function useAct<A extends unknown[]>(fn: (...a: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ActResult | null>(null);
  const running = useRef(false);
  const run = async (...a: A): Promise<ActResult | null> => {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    setRes(null);
    let r: ActResult;
    try { r = ((await fn(...a)) as ActResult) || { ok: false, message: 'No answer.' }; } catch (e) { r = { ok: false, message: (e as Error)?.message || 'Failed.' }; }
    running.current = false;
    setBusy(false);
    setRes(r);
    return r;
  };
  return { run, busy, res, clear: () => setRes(null) };
}

export function Said({ res, onlyErrors, className }: { res: ActResult | null; onlyErrors?: boolean; className?: string }) {
  if (!res || !res.message || (onlyErrors && res.ok)) return null;
  return <div role="status" className={clsx('fade-in text-[12.5px] leading-snug', res.ok ? 'text-text2' : 'text-bad', className)}>{res.message}</div>;
}

// One plain Health line (lib/health.ts HealthLine): what is wrong and for which project, what happens if it is left
// alone, and Details, which shows the verdict's own words, where any id or code stays (32 px with a mouse, --hit-min on
// touch).
export interface PlainLine { key: string; kind: 'problem' | 'warning'; text: string; ifLeft: string; project: string; details: string[] }
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
export function VerdictLine({ line }: { line: PlainLine }) {
  const [open, setOpen] = useState(false);
  const problem = line.kind === 'problem';
  return (
    <li className="min-w-0 py-2.5" data-line={line.key}>
      <div className="flex min-w-0 items-start gap-2 text-[13px]">
        <Mark ok={problem ? false : null} className="mt-[3px]" />
        <div className="min-w-0 flex-1">
          <p className={clsx('break-words', problem ? 'text-text' : 'text-text2')}>{line.text}</p>
          <p className="mt-0.5 break-words text-[12.5px] text-text3">If left alone: {lowerFirst(line.ifLeft)}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-8 px-1 text-[12px] text-text3 underline underline-offset-2 hover:text-text pointer-coarse:min-h-[var(--hit-min)]">
              {open ? 'Hide details' : 'Details'}
            </button>
          </div>
          {open && (
            <ul className="mt-1.5 space-y-0.5 font-mono text-[11.5px] text-text3">
              {line.details.map((d) => <li key={d} className="break-words">{d}</li>)}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}

// ---------- Before a long run (docs/api/health.md, GET /api/v2/health/trip) ----------
// The optional long-run lines the server cached (lib/health.ts useTripChecks, lib/vm/health.js tripOf), shown only when
// the answer's enabled is true (pages/Health.tsx): the lead ("3 of 11 need a fix", "All 11 green", "Not checked yet,
// press Recheck") and when they were read, the red lines first and the green ones behind a toggle, and Recheck (the server
// reads again in the background; the group says Checking now until the new answer). Each red line has Fix it, which only
// opens a panel (vm.fixPanelOf): the exact command, a Copy button and where to run it (as administrator when it needs
// elevation). It sends nothing and runs nothing: the user runs the command on the machine HQ runs on, then presses
// Recheck.
export interface TripLine { key: string; label: string; ok: boolean; text: string; fix: string | null; elevated: boolean }
export interface TripGroupVm {
  enabled: boolean; checked: boolean; running: boolean; stale: boolean; at: string | null; lead: string; when: string; red: number; total: number;
  lines: TripLine[]; green: TripLine[];
}
interface FixPanel { command: string; elevated: boolean; where: string; after: string }

// Copy to the clipboard; a page opened over the private network is not a secure context, so the selected text and
// execCommand('copy') are the fallback there
async function copyText(text: string, el: HTMLTextAreaElement | null): Promise<boolean> {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall back */ }
  if (!el) return false;
  el.focus();
  el.select();
  try { return document.execCommand('copy'); } catch { return false; }
}

function TripFix({ line }: { line: TripLine }) {
  const p = fixPanelOf(line) as FixPanel | null;
  const box = useRef<HTMLTextAreaElement | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!p) return null;
  return (
    <div className="mt-2 rounded-xl border border-line p-3" data-fix-panel={line.key}>
      <p className={clsx('text-[12.5px]', p.elevated ? 'text-text' : 'text-text2')}>{p.where}</p>
      <textarea ref={box} readOnly value={p.command} rows={Math.min(4, Math.max(1, Math.ceil(p.command.length / 70)))} spellCheck={false}
        aria-label="The command" onFocus={(e) => e.currentTarget.select()}
        className="mt-2 block w-full resize-none rounded-lg border border-line bg-transparent p-2 font-mono text-[12px] leading-snug text-text" />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={async () => setCopied(await copyText(p.command, box.current))}>{copied ? 'Copied' : 'Copy'}</Button>
        {copied === false && <span role="status" className="text-[12.5px] text-text2">Select the command and copy it by hand.</span>}
      </div>
      <p className="mt-1.5 text-[12.5px] text-text3">{p.after}</p>
    </div>
  );
}

function TripRow({ line }: { line: TripLine }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="min-w-0 py-2.5" data-trip-line={line.key}>
      <div className="flex min-w-0 items-start gap-2 text-[13px]">
        <Mark ok={line.ok} quiet className="mt-[3px]" />
        <div className="min-w-0 flex-1">
          <p className="break-words"><span className="text-text">{line.label}</span><span className={line.ok ? 'text-text2' : 'text-bad'}>: {line.text}</span></p>
          {!line.ok && line.fix && (
            <div className="mt-2">
              <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the command' : 'Fix it'}</Button>
              {open && <TripFix line={line} />}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function TripGroup({ trip, error, onRecheck, i = 0 }: { trip: TripGroupVm | null; error: string | null; onRecheck: () => Promise<ActResult>; i?: number }) {
  const recheck = useAct(onRecheck);
  const [all, setAll] = useState(false);
  const red = trip ? trip.red : 0;
  const word = !trip ? undefined : !trip.checked ? (trip.running ? 'Checking' : 'Not checked') : red ? `${red} to fix` : 'All green';
  const busy = recheck.busy || !!trip?.running;
  return (
    <HCard title={TRIP_TITLE} word={word} tone={red ? 'bad' : 'neutral'} meta={trip?.when} i={i}
      action={<Button size="sm" busy={busy} onClick={() => { void recheck.run(); }}>Recheck</Button>}
      sub={trip ? <span className={red ? 'text-text2' : undefined}>{trip.running && trip.checked ? `${trip.lead}. Checking again now.` : trip.lead}{trip.stale && !trip.running ? ' Older than an hour: Recheck reads it again.' : ''}</span> : null}>
      {error && !trip && <p role="alert" className="mt-2 text-[13px] text-bad">Could not read these checks: {error}</p>}
      {!trip && !error && <LineSkeletons n={3} />}
      {trip && trip.lines.length > 0 && <ul className="mt-1 divide-y divide-line">{trip.lines.map((l) => <TripRow key={l.key} line={l} />)}</ul>}
      {trip && trip.green.length > 0 && (
        <>
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mt-1 min-h-8 self-start px-0 text-[12px] text-text3 underline underline-offset-2 hover:text-text pointer-coarse:min-h-[var(--hit-min)]">
            {all ? 'Hide the green lines' : `Show the ${trip.green.length} green ${trip.green.length === 1 ? 'line' : 'lines'}`}
          </button>
          {all && <ul className="divide-y divide-line">{trip.green.map((l) => <TripRow key={l.key} line={l} />)}</ul>}
        </>
      )}
      <Said res={recheck.res} onlyErrors className="mt-1.5" />
    </HCard>
  );
}

// Key and value rows inside a confirm sheet.
export function SheetRows({ rows }: { rows: { k: string; v: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-line rounded-2xl border border-line">
      {rows.map((r) => (
        <div key={r.k} className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-[13px]">
          <dt className="shrink-0 text-text3">{r.k}</dt>
          <dd className="min-w-0 break-words text-right font-mono text-[12.5px] text-text">{r.v == null || r.v === '' ? '-' : r.v}</dd>
        </div>
      ))}
    </dl>
  );
}
