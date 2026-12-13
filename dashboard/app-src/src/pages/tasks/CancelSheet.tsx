// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { Button } from '../../components/Button';
import { Sheet } from '../../components/Sheet';
import { partsOpenText } from '@lib/vm/tasks.js';

// The one confirm before a task is cancelled (POST /api/tasks/<id>/cancel, dispatch.mjs cancelTask): the Task page's
// Cancel task (Detail.tsx) and, the Cancel task of a Needs you card for a part waiting on paused parts
// (inbox/ItemCard.tsx). It names the task and, where the caller knows them, how many of its parts are still open; Yes,
// cancel it sends (busy while it goes), Keep it running closes it, and a failure shows HQ's answer under the buttons.
export function CancelSheet({ title, partsOpen = null, partsTotal = null, open, onOpenChange, busy, error, onConfirm }: {
  title: string; partsOpen?: number | null; partsTotal?: number | null;
  open: boolean; onOpenChange: (o: boolean) => void; busy: boolean; error: string; onConfirm: () => void;
}) {
  return (
    <Sheet size="md" open={open} onOpenChange={onOpenChange} title="Cancel this task?" sub="The parts still open stop now and do not start again. Finished parts and their work stay.">
      <dl className="space-y-3 text-[13.5px]">
        <div><dt className="text-[12px] text-text3">Task</dt><dd className="mt-0.5 text-text">{title || 'Partwise task'}</dd></div>
        {partsOpen != null && <div><dt className="text-[12px] text-text3">Parts open</dt><dd className="mt-0.5 font-mono text-text tabular">{partsOpenText(partsOpen, partsTotal)}</dd></div>}
      </dl>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button tone="bad" disabled={busy} onClick={onConfirm}>{busy ? 'Cancelling...' : 'Yes, cancel it'}</Button>
        <Button tone="neutral" disabled={busy} onClick={() => onOpenChange(false)}>Keep it running</Button>
      </div>
      {error && <p role="alert" className="mt-3 text-[13px] text-bad">{error}</p>}
    </Sheet>
  );
}
