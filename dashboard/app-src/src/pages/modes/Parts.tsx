// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { actions, Block, ErrorLine, FLAG_SHORT, Switch, type Ctl, type Flag, type Mode, type Project } from './kit';

// ---------- projects: a tap on a chip applies at once ----------

function ProjectChip({ p, on, fixed, disabled, onClick }: { p: Project; on: boolean; fixed?: boolean; disabled?: boolean; onClick?: () => void }) {
  const cls = clsx(
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[12px] transition-colors duration-200 max-sm:min-h-[var(--hit-min)] max-sm:px-3 pointer-coarse:min-h-[var(--hit-min)]',
    on ? 'border-[color-mix(in_oklch,var(--ok)_40%,transparent)] bg-okbg text-text' : 'border-line2 text-text3',
    !fixed && 'hover:border-text3 hover:text-text disabled:cursor-wait disabled:opacity-60',
  );
  const glyph = on
    ? <Check className="size-3 text-ok" aria-hidden />
    : <span className="size-2.5 rounded-full ring-1 ring-inset ring-text3" aria-hidden />;
  if (fixed) return <li className={cls}>{glyph}{p.name || p.id}</li>;
  return (
    <li>
      <button type="button" role="checkbox" aria-checked={on} disabled={disabled} onClick={onClick} className={cls}>{glyph}{p.name || p.id}</button>
    </li>
  );
}

// Day keeps no project list in the mode file: it covers every known project, so all show picked, read-only.
export function DayProjects({ m }: { m: Mode }) {
  const items = m.everyProject || [];
  if (!items.length) return null;
  return (
    <Block title="Projects" right={<span className="font-mono tabular">{items.length} of {items.length} picked</span>}>
      <ul className="flex flex-wrap gap-1.5" aria-label="Day covers every project">
        {items.map((p) => <ProjectChip key={p.id} p={p} on fixed />)}
      </ul>
      <p className="text-ramp-sm text-text3">Day covers every project. No list to babysit.</p>
    </Block>
  );
}

// Night and Away keep their own project list, so 0 picked gets a line under the toggle; Day (DayProjects above)
// covers every project and never shows it. The list is saved with the mode; nothing in this build acts on it yet,
// and PROJECTS_NOTE says so.
export const NO_PROJECTS_WARNING = 'No projects picked for this mode yet';
const PROJECTS_NOTE = 'Saved with the mode. Nothing acts on this list yet, so no pressure.';

export function Projects({ m, ctl }: { m: Mode; ctl: Ctl }) {
  const key = `projects:${m.id}`;
  const st = ctl.pending(key);
  const busy = st?.state === 'pending';
  const [ask, setAsk] = useState<Record<string, boolean>>({});
  const items = m.projects;
  const picked = (p: Project) => (p.id in ask ? ask[p.id] : p.selected);
  const n = items.filter(picked).length;
  const toggle = async (p: Project) => {
    const before = items.filter((x) => x.selected).map((x) => x.id);
    const added = !picked(p);
    const next = { ...ask, [p.id]: added };
    const chosen = items.filter((x) => (x.id in next ? next[x.id] : x.selected)).map((x) => x.id);
    setAsk(next);
    await ctl.change(() => actions.setProjects(m.id, chosen),
      () => `${m.label}: ${p.name || p.id} ${added ? 'added' : 'taken off'}.`,
      () => actions.setProjects(m.id, before), `${m.label} projects back as they were.`);
    setAsk({});
  };
  return (
    <Block title="Projects" right={<span className="font-mono tabular">{n} of {items.length} picked</span>}>
      {items.length
        ? <ul className="flex flex-wrap gap-1.5" aria-label={`${m.label} projects`}>{items.map((p) => <ProjectChip key={p.id} p={p} on={picked(p)} disabled={busy} onClick={() => toggle(p)} />)}</ul>
        : <p className="text-ramp-sm text-text3">Nothing to pick from here yet.</p>}
      {n === 0 && <p role="status" className="text-ramp-sm text-bad">{NO_PROJECTS_WARNING}</p>}
      <p className="text-[12px] text-text3">{PROJECTS_NOTE}</p>
      {st?.state === 'error' && <ErrorLine>{st.message}</ErrorLine>}
    </Block>
  );
}

// ---------- flags: a tap writes at once, the switch moves only on the server's answer ----------

// An ok answer whose body never changes (mock mode) keeps the asked value only while the mode file is still on the
// version it had at the tap; any newer version shows the server's value. A failed write keeps the server's value.
function FlagRow({ m, f, ctl }: { m: Mode; f: Flag; ctl: Ctl }) {
  const key = `flag:${m.id}-${f.key}`;
  const st = ctl.pending(key);
  const busy = st?.state === 'pending';
  const version = ctl.vm.version;
  const [asked, setAsked] = useState<{ v: boolean; base: boolean; version: number | null } | null>(null);
  useEffect(() => { setAsked(null); }, [ctl.release]);
  const kept = st?.state === 'ok' && !!asked && asked.base === f.on && Number.isFinite(version) && asked.version === version;
  const on = kept && asked ? asked.v : f.on;
  const id = `flag-${m.id}-${f.key}`;
  const short = FLAG_SHORT[f.key] || f.label || f.key;
  const flip = () => {
    if (busy) return;
    const next = !on;
    setAsked({ v: next, base: f.on, version });
    const toastText = () => {
      const word = next ? 'on' : 'off';
      return m.active ? `${short} ${word}. The guard picks it up on the next tool call.` : `${m.label}: ${short.toLowerCase()} ${word}. Kicks in once ${m.label} is on.`;
    };
    ctl.change(() => actions.setFlag(m.id, f.key, next), toastText, () => actions.setFlag(m.id, f.key, !next), `${short} back ${next ? 'off' : 'on'}.`);
  };
  return (
    <li className="py-2.5 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div id={id} className="text-ramp-base text-text">{f.label || f.key}</div>
        </div>
        <span className="w-6 text-right font-mono text-ramp-xs text-text3" aria-hidden>{on ? 'On' : 'Off'}</span>
        <Switch on={on} busy={busy} labelledBy={id} onClick={flip} />
      </div>
      {st?.state === 'error' && <div className="mt-1.5"><ErrorLine>{st.message}</ErrorLine></div>}
    </li>
  );
}

export function Flags({ m, ctl }: { m: Mode; ctl: Ctl }) {
  return (
    <Block title="Flags" right="checked on every tool call">
      {m.flags.length
        ? <ul className="divide-y divide-line">{m.flags.map((f) => <FlagRow key={f.key} m={m} f={f} ctl={ctl} />)}</ul>
        : <p className="text-ramp-sm text-text3">No flags on this mode, so the risky stuff stays off.</p>}
    </Block>
  );
}

// ---------- nightly cap: - and + apply at once, the box applies on change ----------

const CAP_STEP = 5;
const CAP_LABEL = 'Nightly cap';
const CAP_UNIT = 'of the weekly Fable limit, per night';
// The cap is saved with the mode; nothing in this build reads it yet, and the note says so.
const CAP_NOTE = 'Saved with the mode. Nothing enforces it yet, so treat it as a sticky note.';

export function FableCap({ m, ctl }: { m: Mode; ctl: Ctl }) {
  const key = `fableCap:${m.id}`;
  const st = ctl.pending(key);
  const busy = st?.state === 'pending';
  const cur = m.fableCapPct ?? 0;
  const [draft, setDraft] = useState<string | null>(null);
  const set = async (pct: number | string) => {
    const v = String(pct).trim() === '' ? NaN : Math.max(0, Math.min(100, Math.round(Number(pct))));
    if (!Number.isFinite(v) || v === m.fableCapPct) { setDraft(null); return; }
    const before = cur;
    await ctl.change(() => actions.setFableCap(m.id, v), () => `${m.label} cap set to ${v}% a night.`,
      () => actions.setFableCap(m.id, before), `${m.label} cap back to ${before}%.`);
    setDraft(null);
  };
  const inputId = `fable-cap-${m.id}`;
  const step = 'grid size-10 place-items-center sm:size-8 pointer-coarse:min-h-[var(--hit-min)] pointer-coarse:min-w-[var(--hit-min)] rounded-lg border border-line2 text-text2 transition-colors hover:bg-card2 hover:text-text disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <Block title={CAP_LABEL}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={step} aria-label={`Lower the ${m.label} cap by ${CAP_STEP}`} disabled={busy || cur <= 0} onClick={() => set(cur - CAP_STEP)}><Minus className="size-3.5" /></button>
        {/* on touch the field is as tall as the steppers (--hit-min) and the input fills it */}
        <div className="flex h-8 items-center rounded-lg border border-line2 bg-bg2 pr-2 focus-within:border-you pointer-coarse:h-[var(--hit-min)]">
          <input
            id={inputId} type="number" min={0} max={100} step={1} inputMode="numeric" disabled={busy}
            value={draft ?? String(m.fableCapPct ?? '')}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => { if (draft !== null) set(draft); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }}
            className="w-12 self-stretch bg-transparent text-right font-mono text-base tabular sm:text-[13.5px] text-text outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <span className="pl-0.5 font-mono text-[13px] text-text3" aria-hidden>%</span>
        </div>
        <button type="button" className={step} aria-label={`Raise the ${m.label} cap by ${CAP_STEP}`} disabled={busy || cur >= 100} onClick={() => set(cur + CAP_STEP)}><Plus className="size-3.5" /></button>
        <label htmlFor={inputId} className="text-ramp-sm text-text3">{CAP_UNIT}</label>
      </div>
      <p className="text-[12px] text-text3">{CAP_NOTE}</p>
      {st?.state === 'error' && <ErrorLine>{st.message}</ErrorLine>}
    </Block>
  );
}
