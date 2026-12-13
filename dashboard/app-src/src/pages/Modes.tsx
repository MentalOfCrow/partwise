// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import { Button, Chip } from '../components/Button';
import { EmptyState, EMPTY_COPY } from '../components/kit/EmptyState';
import { Skeleton } from '../components/ui';
import { api } from '../lib/api';
import { legacyApi, useVm, type VmModule } from '../lib/legacy';
import * as modesVm from '@lib/vm/modes.js';
import { ConfirmSheet } from './modes/ConfirmSheet';
import { ICONS, ModeCard, ModeCardSkeleton } from './modes/ModeCard';
import { MonoTimes, useToast, type Ctl, type ModeId, type ModesVm, type Result } from './modes/kit';

// Modes (#/modes): Day, Night and Away with their switch, schedule (Auto), projects, flags and the nightly cap.
// Turning a mode on opens a sheet listing every rule that changes; flags, projects, the cap and Auto apply at once,
// each with a toast and Undo (the reverse write). Pause lives in the top bar (POST /api/v2/pause); this page shows
// its state. Every time on the page is local time.
const reload = () => { modesVm.load(legacyApi, {}).catch(() => {}); };
const failed = (e: unknown): Result => ({ ok: false, message: (e as Error)?.message || 'Failed' });

export default function Modes(_props: { id?: string }) {
  const vm = useVm<ModesVm>(modesVm as unknown as VmModule, {}, 15000);
  const ov = useQuery({ queryKey: ['overview'], queryFn: api.overview, refetchInterval: 5000 });
  const { show: toast, node: toastNode } = useToast();
  const [sheet, setSheet] = useState<ModeId | null>(null);
  const [release, setRelease] = useState(0);

  const reverse = async (undo: () => Promise<Result>, undoText: string) => {
    setRelease((n) => n + 1);
    let r: Result | undefined;
    try { r = await undo(); } catch (e) { r = failed(e); }
    toast(r?.ok ? undoText : `Undo did not go through: ${r?.message || 'no answer'}`);
  };

  const change: Ctl['change'] = async (run, okText, undo, undoText) => {
    let r: Result | undefined;
    try { r = await run(); } catch (e) { r = failed(e); }
    // ui-polish: ok, the reason a failed write gives, not an empty state
    const out = r || { ok: false, message: 'No answer' };
    if (out.ok) toast(okText(out), undo ? () => { reverse(undo, undoText || 'Undone.'); } : undefined);
    return out;
  };

  if (!vm || (vm.status === 'loading' && !vm.modes.length)) return <ModesSkeleton />;

  const ctl: Ctl = {
    vm,
    pending: (key) => vm.pending?.[key],
    change,
    toast,
    openSheet: (mode) => setSheet((s) => s ?? mode),
    release,
  };
  const closeSheet = () => { setSheet(null); setRelease((n) => n + 1); };

  const live = ov.data?.mode?.paused?.on;
  const paused = typeof live === 'boolean' ? live : !!vm.paused;

  return (
    <>
      <div className="space-y-section">
        <header className="flex flex-wrap items-end justify-between gap-group">
          <div className="min-w-0 space-y-2">
            <h1 className="text-ramp-2xl font-semibold tracking-tight text-text">Modes</h1>
            <p className="max-w-[760px] text-ramp-base text-text2">
              <b className="font-semibold text-text">{vm.activeLabel || vm.active || '-'}</b> is on.
              {vm.sinceText && <> Since <span className="font-mono text-[.94em] tabular text-text">{vm.sinceText}</span>{vm.byText ? `, by ${vm.byText}` : ''}.</>}
              {vm.nextText && <> <MonoTimes text={vm.nextText} /></>}
              {' '}Times are local. Changes land right away, no restart needed.
            </p>
            {!paused && <p className="text-ramp-sm text-text3">Not paused. Hold to pause in the top bar pauses all work.</p>}
          </div>
          {vm.modes.length > 0 && (
            <div role="group" aria-label="Switch mode" className="inline-flex rounded-xl border border-line bg-bg2/70 p-1">
              {vm.modes.map((m) => {
                const I = ICONS[m.id];
                return (
                  <button
                    key={m.id} type="button" aria-pressed={m.active} onClick={() => { if (!m.active) ctl.openSheet(m.id); }}
                    className={clsx('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] transition-colors duration-200 max-sm:min-h-[var(--hit-min)] max-sm:px-3.5 pointer-coarse:min-h-[var(--hit-min)]',
                      m.active ? 'bg-card2 font-medium text-text shadow-sm' : 'text-text3 hover:text-text')}
                  >
                    <I className={clsx('size-3.5', m.active && 'text-ok')} aria-hidden />{m.label}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        {paused && <PausedLine since={vm.pausedSinceText} who={vm.pausedByText} />}

        {vm.status === 'error' && (
          <p role="alert" className="fade-in flex flex-wrap items-center gap-2 text-[13px] text-bad">
            Modes did not load: {vm.error?.message || 'no answer'}.
            <Button size="sm" icon={<RotateCw />} onClick={reload}>Try again</Button>
          </p>
        )}

        {vm.modes.length
          ? <div className="grid grid-cols-1 gap-group lg:grid-cols-3">{vm.modes.map((m, i) => <ModeCard key={m.id} m={m} ctl={ctl} i={i} />)}</div>
          : vm.status !== 'error' && <EmptyState title={EMPTY_COPY.modes.title} body={EMPTY_COPY.modes.body} label="Modes" action={{ label: 'Reload', onClick: reload }} />}
      </div>
      <ConfirmSheet vm={vm} mode={sheet} ctl={ctl} onClose={closeSheet} />
      {toastNode}
    </>
  );
}

// The kill switch's paused state, as the pause route wrote it (the top bar holds pause and resume). who: 'you' for
// the person at the dashboard, a named actor otherwise, '' when the file names nobody.
function PausedLine({ since, who }: { since: string; who: string }) {
  return (
    <div role="status" className="rise flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warnbd bg-warnbg px-4 py-2.5 text-ramp-sm">
      <Chip tone="warn">{since ? `Paused since ${since}` : 'Paused'}</Chip>
      <span className="text-text2">
        {who === 'you' ? 'You paused all work. ' : who ? `All work is paused by ${who}. ` : 'All work is paused. '}Mode and flag changes still save; nothing new starts until you resume from the top bar.
      </span>
    </div>
  );
}

function ModesSkeleton() {
  return (
    <div className="space-y-section">
      <div className="flex flex-wrap items-end justify-between gap-group">
        <div className="space-y-2"><Skeleton className="h-7 w-32" /><Skeleton className="h-4 w-96 max-w-full" /></div>
        <Skeleton className="h-9 w-72 rounded-xl" />
      </div>
      <div className="grid grid-cols-1 gap-group lg:grid-cols-3">{[0, 1, 2].map((i) => <ModeCardSkeleton key={i} />)}</div>
    </div>
  );
}
