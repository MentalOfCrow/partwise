// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { ArrowUpRight, LockOpen } from 'lucide-react';
import { useState } from 'react';
import * as tasksVm from '@lib/vm/tasks.js';
import { Button } from '../../components/Button';
import { Sheet } from '../../components/Sheet';
import { SeatPill, taskHref, type ActResult, type ActState, type Lane, type TasksVm } from './shared';

// Release hold: a part that waits on another task's file. The lane's hold is
// holdOf(part, taskId) from dashboard/lib/vm/tasks.js (null on a running part and on a wait within the same task),
// so the button shows only where the route can release it. Two steps: the button, then the confirm sheet
// that names the file and the holder. The view model reloads the parts after the answer. Tailwind skips
// gitignored files (the root rule tasks/ matches this folder), so this file uses only classes other pages use too.

export interface Hold { file: string; task: string; part: number; seat: string | null }
export type HoldLane = Lane & { hold?: Hold | null };
type Act = { st: Record<string, ActState>; run: (key: string, fn: () => Promise<ActResult>) => Promise<ActResult>; busy: (k: string) => boolean };

const release = (tasksVm as unknown as { releaseHold: (id: string, n: number, file: string) => Promise<ActResult> }).releaseHold;
const getVm = (tasksVm as unknown as { get: () => TasksVm }).get;
export const holdKey = (taskId: string, n: number) => `release-hold:${taskId}-${n}`;

function HolderLink({ h }: { h: Hold }) {
  return (
    <a href={taskHref(h.task)} className="inline-flex items-center gap-1 font-mono text-you hover:brightness-110">
      task {h.task} part {h.part}<ArrowUpRight className="size-3" />
    </a>
  );
}

export function ReleaseHold({ taskId, l, act }: { taskId: string; l: HoldLane; act: Act }) {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const h = l.hold;
  if (!h) return null;
  const key = holdKey(taskId, l.n);
  const busy = act.busy(key);
  const close = () => { if (!busy) { setOpen(false); setErr(null); } };

  const confirm = async () => {
    setErr(null);
    const r = await act.run(key, () => release(taskId, l.n, h.file));
    if (r.ok) { setOpen(false); return; }
    // the error stays in the sheet while the part still waits on that hold; else the lane shows it
    const lane = (getVm()?.task?.lanes || []).find((x) => x.n === l.n) as HoldLane | undefined;
    if (lane?.hold && lane.hold.file === h.file) setErr(r.message);
    else setOpen(false);
  };

  return (
    <div className="space-y-2">
      <p className="text-[12px] text-text3">
        Waits on <span className="break-words font-mono text-text2">{h.file}</span>, held by <HolderLink h={h} />{h.seat ? ` (${h.seat})` : ''}
      </p>
      <Button size="sm" tone="warn" icon={<LockOpen />} disabled={busy} aria-haspopup="dialog" onClick={() => { setErr(null); setOpen(true); }}
        title={`Releases ${h.file} from task ${h.task} part ${h.part}, so part ${l.n} can start`}>
        {busy ? 'Releasing...' : 'Release hold'}
      </Button>

      <Sheet size="md" open={open} onOpenChange={(o) => { if (!o) close(); }} title={`Release the hold on ${h.file}?`}
        sub={`Part ${l.n} of this task waits for this file. Releasing lets it start on the next tick.`}>
        <div className="space-y-5">
          <dl className="divide-y divide-line rounded-2xl border border-line">
            <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-[13px]">
              <dt className="shrink-0 text-text3">File</dt>
              <dd className="min-w-0 break-words text-right font-mono text-[12.5px] text-text">{h.file}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-[13px]">
              <dt className="shrink-0 text-text3">Held by</dt>
              <dd className="text-right"><HolderLink h={h} /></dd>
            </div>
            <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-[13px]">
              <dt className="shrink-0 text-text3">Held by</dt>
              <dd className="text-right">{h.seat ? <SeatPill seat={h.seat} /> : <span className="text-text3">None</span>}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-[13px]">
              <dt className="shrink-0 text-text3">Waiting part</dt>
              <dd className="text-right text-text">Part {l.n} of {taskId}</dd>
            </div>
          </dl>
          <p className="text-[12.5px] leading-relaxed text-text3">
            The holder keeps running. Its claim is dropped and a note is kept for the merge reviewer, so both
            parts may change this file and the merge reviewer checks the merge.
          </p>
          {err && <p role="alert" className="text-[13px] text-bad">Not released: {err}</p>}
          <div className="flex flex-wrap gap-2">
            <Button tone="warn" icon={<LockOpen />} disabled={busy} aria-busy={busy} onClick={confirm}>{busy ? 'Releasing...' : 'Yes, release it'}</Button>
            <Button disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
