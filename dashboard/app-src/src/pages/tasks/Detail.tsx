// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { taskTitle } from '../../lib/format';
import clsx from 'clsx';
import { ArrowLeft, ChevronDown, Clock, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/kit/EmptyState';
import { LoneSection, Skeleton } from '../../components/ui';
import { md } from '../../lib/legacy';
import {
  ActLine, ErrorLine, FirstTag, MD_CLASS, SeatPill, StatusChip, cancelTask, plural, returnFocusTo, taskEta, tasksHref, useAct, useTaskChecks,
  type Detail, type Owed, type TasksVm,
} from './shared';
import { CancelSheet } from './CancelSheet';
import { Parts } from './Parts';
import { Decisions, ReportSection } from './Report';
import { Thread } from './Thread';

// one task, inside the Tasks page. The page's one useTasks(id) hands vm in, so the detail never loads by itself.
// layout 'main': the desktop main area, with "Back to tasks" and Esc (Esc does nothing while a sheet or menu is open
// or a text field has focus). layout 'phone': full screen with a back arrow. One column at main-area widths. Closing
// hands focus back to the task's sidebar row (shared.tsx returnFocusTo). No ids on the main view: they sit behind
// the Details link. A task on Quick or Thorough checks says so in the header's first line, after its mode
// (shared.tsx useTaskChecks); Regular says nothing.

const typing = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);
const overlayOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]');

function Back({ id, layout }: { id: string; layout: 'main' | 'phone' }) {
  return (
    <a href={tasksHref()} onClick={() => returnFocusTo(id)}
      className="relative inline-flex min-h-[var(--hit-min)] items-center gap-1.5 text-[13px] text-text3 transition-colors hover:text-text lg:min-h-0 lg:after:absolute lg:after:-inset-x-1 lg:after:-inset-y-3">
      <ArrowLeft aria-hidden className="size-3.5" />{layout === 'main' ? 'Back to tasks' : 'Tasks'}
    </a>
  );
}

export default function TaskDetail({ id, vm, loaded, reload, layout = 'main' }: {
  id: string; vm: TasksVm; loaded: boolean; reload: () => void; layout?: 'main' | 'phone';
}) {
  const t = vm.task && vm.task.id === id ? vm.task : null;
  // the note box lives here: a decision's Change it starts the answer in it
  const [note, setNote] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);

  // Esc goes back to the task list (desktop), never while a sheet or menu is open or a text field has focus
  useEffect(() => {
    if (layout !== 'main') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || typing(document.activeElement) || overlayOpen()) return;
      returnFocusTo(id);
      window.location.hash = tasksHref();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, layout]);

  // A task that is gone is the kit EmptyState on the card (start-aligned on phones, centred from 640 px), with its
  // id still behind Details under it, in the same column
  if (!t) {
    return (
      <div className="space-y-group">
        <Back id={id} layout={layout} />
        {!loaded ? <DetailSkeleton /> : vm.status === 'error' && vm.error ? (
          <div className="glass space-y-2 p-5 sm:p-6"><ErrorLine message={vm.error.message} onRetry={reload} /></div>
        ) : (
          <div className="glass pb-group">
            <EmptyState label="Task not found" title="This task has left the building."
              body="No task answers to this link any more. Maybe it got cleared out, maybe the link is just old. The id is under Details if you want to chase it." />
            <LoneSection as="div" className="-mt-stack px-page sm:flex sm:justify-center">
              <IdDetails rows={[['Task', id]]} />
            </LoneSection>
          </div>
        )}
      </div>
    );
  }

  const owed: Owed[] = [
    ...(t.decisions || []).map((d) => ({ ...d, kind: 'decision' as const })),
    ...(t.questions || []).map((q) => ({ ...q, kind: 'question' as const })),
  ];
  const change = (d: Owed) => {
    setNote(`Instead of ${d.defaultTaken}: `);
    requestAnimationFrame(() => {
      const box = noteRef.current;
      if (!box) return;
      box.focus();
      box.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const n = box.value.length;
      try { box.setSelectionRange(n, n); } catch { /* not a text field */ }
    });
  };

  return (
    <div className="space-y-group">
      <Back id={id} layout={layout} />
      {vm.status === 'error' && vm.error && <ErrorLine message={`${vm.error.message} Showing the last good copy.`} onRetry={reload} />}
      <Header t={t} />
      <div className="mt-section min-w-0 space-y-section">
        {owed.length > 0 && <Decisions t={t} owed={owed} onChange={change} />}
        <Parts t={t} />
        <ReportSection t={t} />
        <Thread t={t} note={note} setNote={setNote} noteRef={noteRef} />
      </div>
    </div>
  );
}

// ids, paths and branch names, only behind this link
function IdDetails({ rows }: { rows: [string, string][] }) {
  const [open, setOpen] = useState(false);
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return null;
  return (
    <div className="text-left">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="relative inline-flex min-h-[var(--hit-min)] items-center gap-1 text-[12.5px] text-text3 transition-colors hover:text-text lg:min-h-0 lg:after:absolute lg:after:-inset-x-1 lg:after:-inset-y-3">
        Details<ChevronDown aria-hidden className={clsx('size-3.5 transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && (
        <dl className="fade-in mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12px]">
          {shown.map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-text3">{k}</dt><dd className="break-all font-mono text-text2">{v}</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}

function Header({ t }: { t: Detail }) {
  const [brief, setBrief] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const act = useAct();
  const checks = useTaskChecks().words(t.id);
  const eta = !t.closed ? taskEta(t.id) : null;
  const facts = [
    `Started ${t.createdText || '-'}`,
    t.closed && t.finishedText ? `Finished ${t.finishedText}` : '',
    t.elapsedText ? (t.closed ? `took ${t.elapsedText}` : `${t.elapsedText} so far`) : '',
    t.partsTotal ? `${t.partsDone} of ${plural(t.partsTotal, 'part')} done` : '',
  ].filter(Boolean);
  const key = `cancel:${t.id}`;
  const branches = [...new Set((t.lanes || []).map((l) => l.branch).filter((b): b is string => !!b))];

  return (
    <header className="glass rise space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 grow basis-64 space-y-2.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px] text-text3">
            <StatusChip status={t.state || t.status} text={t.statusText} />
            <span>{t.projectName || t.project}</span>
            {t.source && <><span aria-hidden>·</span><span>{t.source}</span></>}
            {t.modeText && <><span aria-hidden>·</span><span>{t.modeText}</span></>}
            {checks && <><span aria-hidden>·</span><span>{checks}</span></>}
            {t.firstPriority && <FirstTag />}
          </div>
          <h1 className="break-words text-[22px] font-semibold leading-snug tracking-tight text-text sm:text-[24px]">{t.title || taskTitle(t.text || '') || 'Partwise task'}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-text3 tabular">
            {facts.map((f, i) => <span key={i}>{f}</span>)}
            {eta && (
              <span className="inline-flex items-center gap-1 text-text2" title="From the parts' estimates, along the parts each one waits on">
                <Clock aria-hidden className="size-3.5" />{eta.partial ? `at least ${eta.text.replace(/^about /, '')}` : eta.text}
              </span>
            )}
          </div>
        </div>
        {!t.closed && (
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <Button tone="neutral" icon={<X />} aria-haspopup="dialog" onClick={() => setConfirm(true)}>Cancel task</Button>
            <ActLine s={act.st[key]} />
          </div>
        )}
        {t.closed && act.st[key] && <ActLine s={act.st[key]} />}
      </div>

      {t.error && <p className="break-words rounded-xl border border-badbd bg-badbg px-3 py-2 text-[13px] text-bad">{t.error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ramp-xs text-text3">{t.seats.length ? `${plural(t.seats.length, 'run slot')} on it` : t.closed ? 'Closed before a run slot picked it up' : 'Waiting for a run slot'}</span>
        {t.seats.map((s) => <SeatPill key={s} seat={s} />)}
        {t.text && (
          <button type="button" onClick={() => setBrief(!brief)} aria-expanded={brief}
            className="relative ml-auto inline-flex min-h-[var(--hit-min)] items-center gap-1 text-[12.5px] text-text3 transition-colors hover:text-text lg:min-h-0 lg:after:absolute lg:after:-inset-x-1 lg:after:-inset-y-3">
            {brief ? 'Hide the brief' : 'Read the brief'}<ChevronDown aria-hidden className={clsx('size-3.5 transition-transform duration-200', brief && 'rotate-180')} />
          </button>
        )}
      </div>
      {brief && (
        <div className={clsx('fade-in max-h-[420px] overflow-y-auto rounded-xl border border-line bg-bg2/50 px-4 py-2', MD_CLASS)} dangerouslySetInnerHTML={{ __html: md(t.text) }} />
      )}
      <IdDetails rows={[['Task', t.id], ['Project', t.project], ['Mode', t.mode], ['Branches', branches.join(', ')]]} />

      {/* the confirm the Needs you card's Cancel task shares */}
      <CancelSheet title={t.title} partsOpen={(t.lanes || []).filter((l) => !['done', 'failed', 'cancelled'].includes(l.status)).length} partsTotal={t.partsTotal || 0}
        open={confirm} onOpenChange={setConfirm} busy={act.busy(key)} error={act.st[key]?.state === 'error' ? act.st[key].message : ''}
        onConfirm={async () => { const r = await act.run(key, () => cancelTask(t.id)); if (r.ok) setConfirm(false); }} />
    </header>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6" aria-busy aria-label="Loading the task">
      <div className="glass space-y-3 p-6"><Skeleton className="h-3 w-48" /><Skeleton className="h-7 w-2/3" /><Skeleton className="h-3 w-80 max-w-full" /></div>
      <div className="glass space-y-4 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
      <div className="glass space-y-4 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
    </div>
  );
}
