// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { legacyApi } from '../lib/legacy';
import { BAR_CLASS, BOXES, createReserveTable, type BoxKey, type Msg, type RowDraft, type TableRow } from '../lib/reserve';
import { Button } from './Button';
import { Glyph } from './kit/Glyph';
import { LoneSection, Skeleton } from './ui';

// The Overview's "Weekly reserve" section (pages/Overview.tsx, right under the runs card): one row per id that
// GET /api/v2/reserve lists (docs/api/reserve.md; today one, the owner's sign-in), with the sign-in, the week used and a
// thin bar (blue under 75, amber 75 to 94, red 95 and up), the reset in the owner's own time, the status chip in plain
// words, the Reserve switch and the three floor boxes (3 or more days, 2 days, the last day; off while
// that row's reserve is off). Saved floors that are not those three rows show as text with the partwise reserve command
// that changes them. A row with no weekly reading still shows, with a line that says what that means.
// The data side is lib/reserve.ts createReserveTable over the client's reserve and setReserve adapters (lib/legacy.ts):
// edits are a draft per row on top of the server's view, checked only through the shared rule; a changed row is tinted.
// "Save changes" saves each changed row that passes its checks with one POST and shows "Saved" or the refusal in plain
// words on that row, then the table reloads from GET; "Undo edits" puts every row back. It reloads every minute too.
// A lone section, wide: centred on wide screens, full width and start-aligned on phones. Under 640 px each row is a small
// stacked card; from 640 px one table line, scrolling inside its own box when the screen is narrower than the table, so
// the page never scrolls sideways.
// Streamer mode: every word here is built by lib/reserve.ts from the answer's numbers, switches and times, never the
// answer's chip or line; the sign-in's label is the one server string shown, and it reads as a neutral label then. No
// attribute holds a value from the answer but that label (in the switches' and boxes' names).
const CSS = `
.rt-card { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; padding: var(--space-6) var(--space-6) var(--space-5); }
.rt-title { margin: 0; font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.rt-cmd { font-family: var(--font-mono); font-size: 12px; color: var(--text); overflow-wrap: anywhere; user-select: all; }
@media (min-width: 1024px) { .rt-card { padding: var(--space-8) var(--space-8) var(--space-7); } }
`;
const GRID = 'sm:grid-cols-[minmax(7rem,1.3fr)_minmax(5.5rem,1fr)_minmax(7.5rem,1fr)_minmax(8.5rem,1.2fr)_3.5rem_minmax(9.5rem,1.1fr)]';
const HEAD = 'font-mono text-[10.5px] font-medium uppercase tracking-[.12em] text-text3';
const CHIP_TONE = { warn: 'hq-chip--warn', ok: 'hq-chip--ok', bad: 'hq-chip--bad', neutral: 'hq-chip--neutral' } as const;
const RELOAD_MS = 60 * 1000;

export function ReserveTable() {
  const [model] = useState(() => createReserveTable(legacyApi));
  const snap = useSyncExternalStore(model.subscribe, model.get, model.get);
  useEffect(() => {
    void model.load();
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!model.get().saving) void model.load();
    }, RELOAD_MS);
    return () => clearInterval(t);
  }, [model]);
  const loading = snap.status === 'loading';
  const shown = snap.status === 'ready' && snap.rows.length > 0;

  return (
    <LoneSection size="wide" label="Weekly reserve">
      <style href="reserve-table" precedence="default">{CSS}</style>
      <div className="glass rt-card" aria-busy={loading || snap.saving || undefined}>
        <h2 className="rt-title">Weekly reserve</h2>
        <p className="text-[12.5px] text-text2">
          Keep part of your week for yourself. The floors say how much of the week to keep left as the reset gets close;
          near a floor Partwise starts nothing new, and work already running finishes.
        </p>
        {snap.status === 'error' ? (
          <p className="flex min-w-0 flex-wrap items-center gap-3 text-[12.5px] text-text2" role="alert">
            <Glyph state="failed" />
            <span className="min-w-0 flex-1">{snap.error}</span>
            <Button size="sm" onClick={() => { void model.load(); }}>Try again</Button>
          </p>
        ) : loading ? (
          <div className="space-y-2" aria-hidden><Skeleton className="h-14 w-full rounded-xl" /></div>
        ) : !shown ? (
          <p className="text-[12.5px] text-text3">Partwise has no sign-in to keep a reserve for yet.</p>
        ) : (
          <div className="sm:overflow-x-auto" data-reserve-table>
            <div className="sm:min-w-[50rem]">
              <div className={clsx('hidden items-end gap-x-3 px-3 pb-2 sm:grid', GRID)} aria-hidden>
                <span className={HEAD}>Sign-in</span>
                <span className={HEAD}>Week used</span>
                <span className={HEAD}>Resets</span>
                <span className={HEAD}>Status</span>
                <span className={clsx(HEAD, 'text-center')}>Reserve</span>
                <span className={HEAD}>
                  <span className="block">Keep left</span>
                  <span className="mt-1 grid grid-cols-3 gap-1.5 text-center">{BOXES.map((b) => <span key={b.key}>{b.short}</span>)}</span>
                </span>
              </div>
              <ul className="space-y-2 sm:space-y-0" aria-label="Weekly reserve by sign-in">
                {snap.rows.map((r) => (
                  <ReserveRow key={r.base.id} r={r} busy={snap.saving} onEdit={(p) => model.edit(r.base.id, p)} />
                ))}
              </ul>
            </div>
          </div>
        )}
        {snap.refreshFailed && shown ? (
          <p className="text-[12px] text-text3" role="status">The last refresh did not answer, so these rows may be out of date.</p>
        ) : null}
        {shown ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-[12.5px] text-text3" role="status" data-reserve-summary>{snap.summary}</p>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={snap.saving || !snap.hasEdits} reason="No edits to undo" onClick={model.undo}>
                Undo edits
              </Button>
              <Button
                size="sm"
                tone="you"
                busy={snap.saving}
                disabled={!snap.ready}
                reason={snap.changed ? 'Fix the rows marked in red first' : 'Nothing to save'}
                onClick={() => { void model.save(); }}
              >
                Save changes
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </LoneSection>
  );
}

// One row: a stacked card under 640 px (the sign-in and its chip, the week and the reset, the two switches, the floors),
// one table line from 640 px. Its note (why it does not save) or its save words, and the no-reading line, sit under it
// across the whole row.
function ReserveRow({ r, busy, onEdit }: { r: TableRow; busy: boolean; onEdit: (patch: RowDraft) => void }) {
  const { base, st, view } = r;
  const name = view.name;
  const changed = st.changed.any;
  const line: (Msg & { note: boolean }) | null = changed && st.note ? { text: st.note, bad: true, note: true } : r.msg ? { ...r.msg, note: false } : null;
  const cellLabel = 'text-[11.5px] text-text3 sm:hidden';
  return (
    <li
      data-reserve-row
      data-changed={changed || undefined}
      className={clsx(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 rounded-xl border p-3 transition-colors sm:rounded-none sm:border-0 sm:border-t sm:px-3 sm:py-2',
        GRID,
        changed ? 'border-you/50 bg-youbg sm:shadow-[inset_3px_0_0_var(--you)]' : 'border-line sm:border-line',
      )}
    >
      <div className="order-1 min-w-0 sm:order-none">
        <span className="block truncate text-[13px] font-medium text-text">{name}</span>
      </div>
      <div className="order-3 min-w-0 sm:order-none">
        <span className={clsx(cellLabel, 'block')}>Week used</span>
        {view.week === null ? <span className="block text-[12.5px] text-text3">{view.weekText}</span> : (
          <span className="flex items-center gap-2" title={`${view.week}% of the week used`}>
            <span className="w-9 shrink-0 text-right text-[12.5px] text-text2 tabular">{view.weekText}</span>
            <span className="relative h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-track" aria-hidden>
              <span className={clsx('absolute inset-y-0 left-0 rounded-full', BAR_CLASS[view.tone])} style={{ width: `${view.week}%` }} data-bar={view.tone} />
            </span>
          </span>
        )}
      </div>
      <div className="order-4 min-w-0 sm:order-none">
        <span className={clsx(cellLabel, 'block')}>Resets</span>
        <span className="block truncate text-[12.5px] text-text2 tabular" data-reserve-reset>{view.reset}</span>
      </div>
      <div className="order-2 flex min-w-0 justify-end sm:order-none sm:justify-start">
        <span className={clsx('hq-chip max-w-full', CHIP_TONE[view.chip.tone])} title={view.chip.title} data-reserve-chip={view.chip.tone}>
          <span className="hq-chip__dot" aria-hidden />
          <span className="truncate">{view.chip.word}</span>
        </span>
      </div>
      <div className="order-6 flex items-center gap-2 sm:order-none sm:justify-center">
        <Switch on={st.view.reserveOn} label={`Weekly reserve for ${name}`} disabled={busy} onChange={(v) => onEdit({ reserveOn: v })} />
        <span className="text-[12.5px] text-text2 sm:hidden">Reserve</span>
      </div>
      <div className="order-7 col-span-2 min-w-0 sm:order-none sm:col-span-1">
        <span className={clsx(cellLabel, 'mb-1 block')}>Keep left before the reset</span>
        {base.mode === 'text' ? (
          <span className="flex min-w-0 flex-col gap-1 text-[12.5px] text-text2" data-reserve-floors="text">
            <span className="min-w-0">{view.floorsText}</span>
            <span className="min-w-0 text-[12px] text-text3">Change them with <code className="rt-cmd">{view.command}</code></span>
          </span>
        ) : (
          <span className="grid grid-cols-3 gap-1.5" data-reserve-floors="boxes">
            {BOXES.map((b) => (
              <label key={b.key} className="min-w-0">
                <span className="mb-0.5 block text-center text-[11px] text-text3 sm:hidden">{b.short}</span>
                <FloorBox
                  name={name}
                  box={b.key}
                  value={st.view.boxes[b.key]}
                  bad={changed && st.bad[b.key]}
                  disabled={!st.view.reserveOn || busy}
                  onChange={(v) => onEdit({ [b.key]: v } as RowDraft)}
                />
              </label>
            ))}
          </span>
        )}
      </div>
      {line ? (
        <p
          className={clsx('order-8 col-span-full text-[12.5px] first-letter:uppercase', line.bad ? 'text-bad' : 'text-ok')}
          role={line.note ? undefined : 'status'}
          data-reserve-note={line.note ? '' : undefined}
          data-reserve-msg={line.note ? undefined : line.bad ? 'refused' : 'saved'}
        >
          {line.text}
        </p>
      ) : null}
      {view.emptyLine ? <p className="order-9 col-span-full text-[12px] text-text3">{view.emptyLine}</p> : null}
    </li>
  );
}

function FloorBox({ name, box, value, bad, disabled, onChange }: {
  name: string; box: BoxKey; value: string; bad: boolean; disabled: boolean; onChange: (v: string) => void;
}) {
  const b = BOXES.find((x) => x.key === box) ?? BOXES[0];
  return (
    <input
      type="text"
      inputMode="numeric"
      maxLength={3}
      value={value}
      disabled={disabled}
      title={disabled ? 'Turn the reserve on to set its floors' : `Percent of the week to keep left ${b.long} before the reset`}
      aria-label={`${name}: percent of the week to keep left ${b.long} before the reset`}
      aria-invalid={bad || undefined}
      data-box={box}
      onChange={(e) => onChange(e.target.value)}
      className={clsx(
        'h-10 w-full min-w-0 appearance-none rounded-[10px] border bg-bg2 px-1 text-center text-base text-text tabular outline-none transition-colors focus:border-you disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 sm:text-[13px]',
        bad ? 'border-bad' : 'border-line2',
      )}
    />
  );
}

// A compact switch for a table cell (the kit's Toggle is a whole labelled row): the same look, a 44 px target on touch
function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="group grid h-10 w-11 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-you disabled:cursor-not-allowed disabled:opacity-40 sm:h-9 pointer-coarse:h-11 pointer-coarse:w-12"
    >
      <span aria-hidden className={clsx('relative h-5 w-9 rounded-full border transition-colors', on ? 'border-you bg-you/35' : 'border-line2 bg-card2 group-hover:border-text3')}>
        <span className={clsx('absolute left-0.5 top-1/2 size-3.5 -translate-y-1/2 rounded-full transition-transform', on ? 'translate-x-4 bg-you' : 'bg-text3')} />
      </span>
    </button>
  );
}

export default ReserveTable;
