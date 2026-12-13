// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Sheet } from '../../components/Sheet';
import { actions, ErrorLine, LABELS, type Ctl, type ModeId, type ModesVm } from './kit';

const FLAG_ROWS: Record<string, [string, string, string]> = {
  outsideProject: ['Files outside project folders', 'Allowed', 'Not allowed'],
  browser: ['Browser access', 'On', 'Off'],
};
const SHEET: Record<ModeId, { title: string; ok: string }> = {
  day: { title: 'Back to Day mode now?', ok: 'Switch to Day' },
  night: { title: 'Turn on Night mode now?', ok: 'Turn on now' },
  vacation: { title: 'Switch to Away now?', ok: 'Go away' },
};

// Turning a mode on lists every rule that changes, then asks.
export function ConfirmSheet({ vm, mode, ctl, onClose }: { vm: ModesVm; mode: ModeId | null; ctl: Ctl; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Focus: the sheet hands it back to the control that opened it. When the switch took that control away (a card's own
  // "Turn on" button goes once its mode is on), it lands on the switched mode's card instead: its switch, else its title.
  const opener = useRef<HTMLElement | null>(null);
  const landOn = useRef<ModeId | null>(null);
  useLayoutEffect(() => { if (mode) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }, [mode]);
  useEffect(() => {
    const id = landOn.current;
    if (mode || !id) return;
    landOn.current = null;
    if (opener.current?.isConnected) return;
    const head = document.getElementById(`mode-${id}`);
    const sw = head?.closest('section')?.querySelector<HTMLButtonElement>('[role="switch"]');
    (sw && !sw.disabled ? sw : head)?.focus({ preventScroll: true });
  }, [mode]);
  const target = vm.modes.find((m) => m.id === mode) || null;
  const close = () => { if (busy) return; setErr(null); onClose(); };
  if (!target) return <Sheet open={false} onOpenChange={() => {}} title="">{null}</Sheet>;

  const from = vm.modes.find((m) => m.active) || null;
  const rows: { k: string; v: string }[] = [];
  if (target.id !== 'day') {
    const names = target.projects.filter((p) => p.selected).map((p) => p.name || p.id);
    rows.push({ k: 'Projects', v: names.length ? names.join(', ') : 'None picked' });
  }
  for (const f of target.flags) {
    const [k, yes, no] = FLAG_ROWS[f.key] || [f.label, 'On', 'Off'];
    rows.push({ k, v: f.on ? yes : no });
  }
  if (target.id !== 'day' && target.fableCapPct != null) rows.push({ k: 'Nightly cap', v: `${target.fableCapPct}% of the weekly Fable limit, not enforced yet` });
  if (from && from.id !== 'day' && from.id !== target.id) rows.push({ k: 'Turns off', v: `${from.label}, two modes are never on at once` });
  rows.push({ k: 'Kicks in', v: 'Right away' });
  const sched = target.auto && target.id !== 'day' ? `It is scheduled: ${target.window}. ` : '';

  const confirm = async () => {
    setBusy(true);
    setErr(null);
    const prev = from ? from.id : null;
    let r;
    try { r = await actions.activate(target.id); } catch (e) { r = { ok: false, message: (e as Error)?.message || 'Failed' }; }
    setBusy(false);
    if (!r || !r.ok) { setErr(r?.message || 'No answer'); return; }
    const done = r;
    const okText = () => `${target.label} is on.`;
    // the toast's Undo switches back to the mode that was on before
    if (prev && prev !== target.id) ctl.change(async () => done, okText, () => actions.activate(prev), `${LABELS[prev]} is on again.`);
    else ctl.change(async () => done, okText);
    landOn.current = target.id;
    onClose();
  };

  return (
    <Sheet size="md" open={!!mode} onOpenChange={(o) => { if (!o) close(); }} title={SHEET[target.id].title} sub={`${sched}Turn it on and these rules apply right away.`}>
      <div className="space-y-group">
        {/* phones stack each label over its value, so a long project list never squeezes into a sliver at 360 px */}
        <dl className="divide-y divide-line rounded-2xl border border-line">
          {rows.map((r) => (
            <div key={r.k} className="flex flex-col gap-0.5 px-4 py-2.5 text-ramp-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="shrink-0 text-text3">{r.k}</dt>
              <dd className="min-w-0 break-words text-text sm:text-right">{r.v}</dd>
            </div>
          ))}
        </dl>
        <p className="text-ramp-sm text-text3">The guard rereads the flags on every tool call, so work already running feels the switch on its next one. A manual switch holds until the next scheduled change.</p>
        {err && <ErrorLine>Did not switch: {err}</ErrorLine>}
        <div className="flex flex-wrap gap-inline">
          <Button tone="ok" disabled={busy} onClick={confirm}>{busy ? 'Switching...' : SHEET[target.id].ok}</Button>
          <Button disabled={busy} onClick={close}>Cancel</Button>
        </div>
      </div>
    </Sheet>
  );
}
