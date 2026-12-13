// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, Moon, Pencil, Sun, TreePalm, X, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Button, Chip } from '../../components/Button';
import { Glyph } from '../../components/kit/Glyph';
import { actions, Block, ErrorLine, MonoTimes, Switch, type Ctl, type Mode, type ModeId } from './kit';
import { DayProjects, FableCap, Flags, NO_PROJECTS_WARNING, Projects } from './Parts';

// The third mode keeps its stored id 'vacation' and shows as Away (its label comes from the view model).
export const ICONS: Record<ModeId, LucideIcon> = { day: Sun, night: Moon, vacation: TreePalm };
const GO_WORDS: Record<ModeId, string> = { day: 'Back to Day now', night: 'Turn on Night now', vacation: 'Switch to Away now' };

// ---------- schedule (Auto) ----------

const field = 'h-10 rounded-lg border border-line2 bg-bg2 px-2 font-mono text-base tabular text-text outline-none focus:border-you [color-scheme:light_dark] sm:h-8 sm:text-[13px]';

function Editor({ m, ctl, onDone }: { m: Mode; ctl: Ctl; onDone: () => void }) {
  const s = m.schedule!;
  const range = m.id === 'vacation';
  const key = `schedule:${m.id}`;
  const st = ctl.pending(key);
  const busy = st?.state === 'pending';
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const shown = (n: 'start' | 'end' | 'from' | 'to') => (n in draft ? String(draft[n]) : range ? (s[n] ? String(s[n]).slice(0, 10) : '') : s[n] || '');
  // a field left untouched sends its original value, so a date-time stays a date-time
  const read = () => {
    const enabled = 'enabled' in draft ? !!draft.enabled : !!s.enabled;
    const v = (n: 'start' | 'end' | 'from' | 'to') => (n in draft ? String(draft[n]) : s[n]) || null;
    return range ? { enabled, from: v('from'), to: v('to') } : { enabled, start: v('start'), end: v('end') };
  };
  const save = async () => {
    const r = await ctl.change(() => actions.setSchedule(m.id, read()), (x) => `${(x.message || `${m.label} schedule saved`).replace(/\.$/, '')}.`);
    if (r.ok) onDone();
  };
  const input = (n: 'start' | 'end' | 'from' | 'to', label: string) => (
    <label className="flex items-center gap-2 text-[12.5px] text-text3">
      {label}
      <input type={range ? 'date' : 'time'} className={field} value={shown(n)} disabled={busy} onChange={(e) => setDraft((d) => ({ ...d, [n]: e.target.value }))} />
    </label>
  );
  return (
    <div className="fade-in space-y-3 rounded-xl border border-line bg-bg2/60 p-3">
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {range ? <>{input('from', 'From')}{input('to', 'To')}</> : <>{input('start', 'Start')}{input('end', 'End')}</>}
      </div>
      {/* on touch the checkbox covers the whole --hit-min row (appearance none) and the drawn box shows it */}
      <label className="relative flex items-center gap-2 text-[12.5px] text-text2 pointer-coarse:min-h-[var(--hit-min)]">
        <input
          type="checkbox" disabled={busy}
          className="peer size-3.5 accent-[var(--ok)] pointer-coarse:absolute pointer-coarse:inset-0 pointer-coarse:size-full pointer-coarse:appearance-none pointer-coarse:rounded-lg"
          checked={'enabled' in draft ? !!draft.enabled : !!s.enabled}
          onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
        />
        <span aria-hidden className="hidden size-5 shrink-0 place-items-center rounded-[var(--radius-kbd)] border border-line2 text-transparent transition-colors pointer-coarse:grid peer-checked:border-ok peer-checked:bg-okbg peer-checked:text-ok peer-disabled:opacity-45">
          <Check className="size-3.5" strokeWidth={3} />
        </span>
        Auto, {range ? 'start and end on these dates, local time' : 'run on this window every day, local time'}
      </label>
      <div className="flex items-center gap-2">
        <Button size="sm" tone="ok" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save schedule'}</Button>
        <Button size="sm" disabled={busy} onClick={onDone}>Cancel</Button>
      </div>
      {st?.state === 'error' && <ErrorLine>{st.message}</ErrorLine>}
    </div>
  );
}

function ScheduleBlock({ m, ctl }: { m: Mode; ctl: Ctl }) {
  const [editing, setEditing] = useState(false);
  const key = `schedule:${m.id}`;
  const st = ctl.pending(key);
  const busy = st?.state === 'pending';
  const day = m.id === 'day';
  const flip = () => {
    if (busy) return;
    const next = !m.auto;
    ctl.change(() => actions.setSchedule(m.id, { enabled: next }), () => `${m.label} Auto ${next ? 'on' : 'off'}.`,
      () => actions.setSchedule(m.id, { enabled: !next }), `${m.label} Auto ${next ? 'off' : 'on'} again.`);
  };
  // the switch's own label says which mode it runs and how; the word "Auto" beside it starts that label
  const name = m.label || m.id;
  const autoLabel = day ? 'Auto: Day follows the Night schedule'
    : `Auto: ${name} ${m.id === 'vacation' ? 'starts and ends on its dates' : 'runs on its window every day'}`;
  return (
    <Block
      title="Schedule"
      right={<><span aria-hidden className="font-mono text-[11px]">Auto</span><Switch on={m.auto} busy={busy} disabled={day} label={autoLabel} onClick={flip} /></>}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-ramp-base text-text2"><MonoTimes text={m.window || '-'} /></p>
        {m.schedule && (
          <Button size="sm" aria-expanded={editing} icon={editing ? <X /> : <Pencil />} onClick={() => setEditing((e) => !e)} className="shrink-0">
            {editing ? 'Close' : m.id === 'vacation' ? 'Edit dates' : 'Edit times'}
          </Button>
        )}
      </div>
      {day && <p className="text-ramp-sm text-text3">Day follows the Night schedule.</p>}
      {m.schedule && editing && <Editor m={m} ctl={ctl} onDone={() => setEditing(false)} />}
      {!editing && st?.state === 'error' && <ErrorLine>{st.message}</ErrorLine>}
    </Block>
  );
}

// ---------- one mode ----------

export function ModeCard({ m, ctl, i }: { m: Mode; ctl: Ctl; i: number }) {
  const Icon = ICONS[m.id];
  const night = m.id !== 'day';
  // Night and Away keep their own project list, so 0 picked says so under the toggle, in --bad (amber is for Needs
  // you only). The glyph keeps its own colour (kit Glyph sets it). Day never shows it.
  const noProjects = night && m.projects.filter((p) => p.selected).length === 0;
  // The card that is on reads at a glance: a green edge (the ! beats .glass, which sits outside Tailwind's layers), a
  // soft halo and "On now" by the title; the others say Off. The title takes focus (tabIndex -1) when the confirm sheet
  // closes on a switch that took its opener away (ConfirmSheet).
  const headId = `mode-${m.id}`;
  return (
    <section
      aria-labelledby={headId}
      style={{ animationDelay: `${i * 50}ms` }}
      className={clsx('glass rise flex flex-col gap-group p-5', m.active && 'border-[color-mix(in_oklch,var(--ok)_45%,var(--line))]! ring-[3px] ring-[color-mix(in_oklch,var(--ok)_14%,transparent)]')}
    >
      <div className="flex items-start gap-3">
        <span className={clsx('grid size-9 shrink-0 place-items-center rounded-xl border', m.active ? 'border-[color-mix(in_oklch,var(--ok)_35%,transparent)] bg-okbg text-ok' : 'border-line bg-bg2 text-text3')}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 id={headId} tabIndex={-1} className="text-ramp-lg font-semibold tracking-tight text-text">{m.label || m.id}</h2>
            {m.active ? <Chip tone="ok">On now</Chip> : <span className="font-mono text-ramp-xs uppercase tracking-[.08em] text-text3">Off</span>}
          </div>
          <p className="mt-1 text-ramp-sm text-text3"><MonoTimes text={m.nowText || '-'} /></p>
        </div>
        <Switch
          on={m.active}
          disabled={m.id === 'day' && m.active}
          label={m.active ? (m.id === 'day' ? 'Day is on' : `${m.label} is on. Switch back to Day`) : `Turn on ${m.label}`}
          onClick={() => ctl.openSheet(m.active ? 'day' : m.id)}
        />
      </div>
      {noProjects && (
        <p className="-mt-2 flex items-center gap-2 text-ramp-sm text-bad">
          <Glyph state="blocked" className="shrink-0" />
          <span>{NO_PROJECTS_WARNING}</span>
        </p>
      )}

      <ScheduleBlock m={m} ctl={ctl} />
      {night ? <Projects m={m} ctl={ctl} /> : <DayProjects m={m} />}
      <Flags m={m} ctl={ctl} />
      {night && m.fableCapPct != null && <FableCap m={m} ctl={ctl} />}

      {!m.active && (
        <div className="mt-auto border-t border-line pt-4">
          <Button size="sm" icon={<Icon />} onClick={() => ctl.openSheet(m.id)}>{GO_WORDS[m.id]}</Button>
        </div>
      )}
    </section>
  );
}

export function ModeCardSkeleton() {
  return (
    <div className="glass space-y-group p-5">
      <div className="flex items-center gap-3"><div className="skeleton size-9 rounded-xl" /><div className="flex-1 space-y-2"><div className="skeleton h-4 w-24" /><div className="skeleton h-3 w-44" /></div></div>
      {[0, 1, 2].map((k) => <div key={k} className="space-y-2 border-t border-line pt-4"><div className="skeleton h-3 w-20" /><div className="skeleton h-4 w-full" /><div className="skeleton h-4 w-2/3" /></div>)}
    </div>
  );
}
