// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, ArrowUpRight, Check, ChevronRight, Inbox, Play } from 'lucide-react';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { needChipsOf, needRowOf, runsTileOf } from '@lib/vm/overview.js';
import { useCounts } from '../lib/counts';
import { href } from '../lib/route';
import { Button, Chip } from './Button';
import type { RunSlots } from './RunsCard';
import { Label, Skeleton } from './ui';
import { Sheet } from './Sheet';

// The header row of the Overview, in its order: System (Partwise's status), Needs you and Runs; 1 column, 3 from 768 px.
// Every count is useCounts (lib/counts.ts, the one source the tab badge and the Needs you page read): needsYou, working
// (the runs in flight), freeSeats (the free run slots; the field keeps its old name for now) and running (the tasks
// live). The status word is the health word the page's verdict line hands down, with the overview's pause and its
// stale-code flag. Needs you opens its sheet: the top rows of GET /api/v2/overview needsYou, a kind word each. The sheet
// answers nothing itself; every row opens Needs you (#/inbox), where the full question and its choices live. Runs
// opens nothing: the runs card under the verdict line holds the detail. Times come in as ISO and read in local time.
const big = 'mt-3 text-[34px] font-semibold leading-none tracking-tight tabular';

// The overview answer's fields this row reads, typed here (lib/api.ts keeps its older Overview type; trimming it is a
// follow-up). needsYou.count is null when the server could not read the Needs you state.
export interface NeedTop { kind: string; id: string; title?: string | null; since?: string | null; task?: string | null; part?: number | null }
export interface OverviewTiles {
  needsYou?: { count: number | null; top: NeedTop[] } | null;
  mode?: { active?: string; paused?: { on?: boolean } | null } | null;
  health?: { staleCode?: boolean | null } | null;
}

// true once GET /api/v2/counts has answered; useCounts reads zeros before that
export function useCountsReady(): boolean {
  useCounts();
  return useQueryClient().getQueryData(['counts']) !== undefined;
}

// A tile that opens a sheet and holds no button of its own is a button to the keyboard too (Enter or Space), with no
// change to its look; one with a button inside (the Needs you tile's button here) leaves the keyboard to that button.
const press = (fn: () => void) => (e: KeyboardEvent<HTMLDivElement>) => {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  fn();
};

function Tile({ label, icon, onClick, keys = true, children }: { label: string; icon?: ReactNode; onClick?: () => void; keys?: boolean; children: ReactNode }) {
  const key = !!onClick && keys;
  return (
    <div
      onClick={onClick}
      role={key ? 'button' : undefined}
      tabIndex={key ? 0 : undefined}
      onKeyDown={key && onClick ? press(onClick) : undefined}
      className={clsx('glass lift rise relative flex min-h-[184px] flex-col p-5', onClick && 'cursor-pointer')}
    >
      <Label className="flex items-center gap-1.5">{icon}{label}{onClick && <ChevronRight className="ml-auto size-3.5 text-text3" />}</Label>
      {children}
    </div>
  );
}

// ---------- System: Partwise's status ----------
// The big word, first match: "Paused" while new work is paused (the overview's mode), "Update ready" while new Partwise
// code waits for a restart (the overview's health.staleCode), else the health word #/health and the More sheet show
// ("All clear", "1 problem", "Could not check"); a skeleton while that word has not answered, never a guess. A word
// other than All clear links to Health.
function SystemTile({ ov, word }: { ov: OverviewTiles; word: string | null }) {
  const stale = ov.health?.staleCode === true;
  const paused = ov.mode?.paused?.on === true;
  const clear = word === 'All clear';
  const head = paused ? 'Paused' : stale ? 'Update ready' : word;
  const warn = paused || stale || (word != null && !clear);
  return (
    <Tile label="System" icon={warn ? <AlertTriangle className="size-3 text-text3" /> : <Check className="size-3 text-text3" />}>
      {head ? <div className={clsx(big, 'text-text')}>{head}</div> : <Skeleton className="mt-3 h-[34px] w-40 max-w-full" />}
      <div className="mt-2 text-[13px] text-text3">
        {paused ? 'No new work starts until you resume'
          : stale ? 'New Partwise code is waiting for a restart'
            : word == null ? 'Checking Partwise'
              : clear ? 'Partwise is healthy and on the latest code'
                : <a href={href('health')} className="-my-3 inline-flex min-h-11 items-center gap-1 hover:text-text">See what to check on Health<ArrowUpRight className="size-3.5" /></a>}
      </div>
    </Tile>
  );
}

// ---------- Needs you: the count, and a sheet of the top rows ----------
// Chips per kind in the top rows (dashboard/lib/vm/overview.js needChipsOf: questions, guard holds, ready to land),
// then "+N more" when the count is larger. Each sheet row is a link to Needs you, at least 44 px tall.
function NeedsTile({ ov, n }: { ov: OverviewTiles; n: number }) {
  const [open, setOpen] = useState(false);
  const top: NeedTop[] = ov.needsYou && Array.isArray(ov.needsYou.top) ? ov.needsYou.top : [];
  const chips = needChipsOf(top, n);
  const now = Date.now();
  return (
    <>
      <Tile label="Needs you" icon={<Inbox className="size-3 text-text3" />} onClick={n > 0 ? () => setOpen(true) : undefined} keys={false}>
        <div className={clsx(big, 'text-text')}>{n}</div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {n === 0 && <span className="text-[13px] text-text3">Nothing waiting on you</span>}
          {n > 0 && chips.map((c) => <Chip key={c.key}>{c.text}</Chip>)}
        </div>
        {n > 0 && <div className="mt-auto pt-4" onClick={(e) => e.stopPropagation()}><Button size="sm" icon={<ChevronRight />} onClick={() => setOpen(true)}>Take a look</Button></div>}
      </Tile>
      <Sheet open={open} onOpenChange={setOpen} title={`Needs you · ${n}`} sub="Only the stuff that needs your call. Open one to answer it on Needs you.">
        <div className="grid gap-3 md:grid-cols-2">
          {top.map((x, i) => {
            const r = needRowOf(x, now);
            return (
              <a key={`${r.key}#${i}`} href={href('inbox')} className="rise block min-h-11 rounded-2xl border border-line bg-bg2/60 p-4 text-text no-underline transition-colors hover:border-line2">
                <span className="flex items-center gap-2 text-[12px]">
                  <Chip tone={x.kind === 'question' ? 'warn' : 'neutral'}>{r.kindWord}</Chip>
                  {r.since && <span className="ml-auto text-text3">{r.since}</span>}
                </span>
                <span className="mt-2.5 block text-[13.5px] leading-snug wrap-anywhere">{r.title}</span>
              </a>
            );
          })}
          {!top.length && <p className="m-0 py-6 text-[13px] text-text3 md:col-span-2">The details haven't landed here yet. Needs you has the whole list.</p>}
          <a href={href('inbox')} className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-line py-3 text-[13px] text-text3 transition-colors hover:text-text md:col-span-2">Open Needs you<ArrowUpRight className="size-3.5" /></a>
        </div>
      </Sheet>
    </>
  );
}

// ---------- Runs: how many runs are going, and the slot pool ----------
// The big number is counts.working (the runs in flight). The bar is the slot pool from the overview's slots (one bar per
// slot, the busy ones lit, at most 16), and the chips read the free slots (counts.freeSeats, else slots.free) and the
// tasks live (counts.running). Nothing here names a slot or a worker; the runs card lists the runs.
const MAX_BARS = 16;
function RunsTile({ working, freeSeats, running, slots }: { working: number; freeSeats: number; running: number; slots?: RunSlots }) {
  const t = runsTileOf({ working, freeSeats, running }, slots);
  const bars = t.total ? Math.min(t.total, MAX_BARS) : 0;
  const lit = Math.min(t.busy ?? 0, bars);
  return (
    <Tile label="Runs" icon={<Play className="size-3 text-text3" />}>
      <div className={clsx(big, 'text-text')}>{t.running}</div>
      {bars > 0 && (
        <div className="mt-3 flex gap-1" aria-hidden>
          {Array.from({ length: bars }, (_, i) => <span key={i} className="h-1.5 flex-1 rounded-full" style={{ background: i < lit ? 'var(--ok)' : 'var(--track)' }} />)}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Chip>{t.free} free</Chip>
        <Chip>{t.tasksLive} {t.tasksLive === 1 ? 'task' : 'tasks'} live</Chip>
      </div>
    </Tile>
  );
}

// ov is the page's ['overview'] answer, slots its run slots, word the health word (null until it answers). Tile
// skeletons in their final size until both overview and counts have answered.
const ROW = 'ov-status grid grid-cols-1 gap-3 md:grid-cols-3';
export function StatusCards({ ov, slots, word }: { ov?: OverviewTiles; slots?: RunSlots; word: string | null }) {
  const counts = useCounts();
  const ready = useCountsReady();
  if (!ov || !ready) {
    return (
      <div className={ROW} aria-busy>
        {[0, 1, 2].map((i) => <div key={i} className="glass min-h-[184px] p-5"><Skeleton className="h-3 w-20" /><Skeleton className="mt-4 h-8 w-24" /><Skeleton className="mt-3 h-3 w-32" /></div>)}
      </div>
    );
  }
  return (
    <div className={ROW}>
      <SystemTile ov={ov} word={word} />
      <NeedsTile ov={ov} n={counts.needsYou} />
      <RunsTile working={counts.working} freeSeats={counts.freeSeats} running={counts.running} slots={slots} />
    </div>
  );
}

export default StatusCards;
