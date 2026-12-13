// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { toast } from './Toast';

// A toggle.
// "Aligned toggles": a row with the label and an optional one-line hint on the left and the switch on the right; the
// whole row is the hit area (at least 44 px). In a ToggleGroup every switch sits on the same right edge, rows split
// by --line hairlines. Track 36 x 20 with a 14 px knob (touch 44 x 24 with an 18 px knob).
// States: off, on, focus ring, disabled (40%, `reason` replaces the hint and says why), pending.
// Pending: when onChange returns a promise the knob moves at once and breathes until it settles. If it rejects the
// knob moves back and a toast says why (the error's message, else "Partwise did not answer"). A caller that tracks its own
// save can pass `pending` instead.
const CSS = `
.kit-tg-group { display: flex; flex-direction: column; min-width: 0; }
.kit-tg-group > .kit-tg + .kit-tg { border-top: 1px solid var(--line); }
.kit-tg {
  display: flex; align-items: center; gap: var(--space-6); width: 100%; min-height: var(--hit-min); box-sizing: border-box;
  padding: var(--space-4) 0; margin: 0; border: 0; background: none; color: var(--text); font: var(--type-body);
  text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.kit-tg:disabled { opacity: .4; cursor: not-allowed; }
.kit-tg[data-pending] { cursor: progress; }
.kit-tg__text { flex: 1; min-width: 0; }
.kit-tg__label { display: block; font: var(--type-body); font-weight: 500; color: var(--text); }
.kit-tg__hint { display: block; margin-top: var(--space-1); font: var(--type-small); color: var(--text3); }
.kit-tg__track {
  --tw: 36px; --th: 20px; --kn: 14px; --ring: var(--sheen);
  position: relative; flex-shrink: 0; width: var(--tw); height: var(--th); box-sizing: border-box;
  border: 1px solid var(--line2); border-radius: var(--radius-pill); background: var(--card2);
  transition: background-color var(--dur-state) var(--ease-out), border-color var(--dur-state) var(--ease-out);
}
.kit-tg__knob {
  position: absolute; left: 2px; top: calc((var(--th) - 2px - var(--kn)) / 2); width: var(--kn); height: var(--kn);
  border-radius: 50%; background: var(--text3);
  transition: transform var(--dur-state) var(--ease-out), background-color var(--dur-state) var(--ease-out);
}
.kit-tg[data-on] .kit-tg__track { --ring: var(--youbg); border-color: var(--you); background: color-mix(in oklch, var(--you) 35%, transparent); }
.kit-tg[data-on] .kit-tg__knob { transform: translateX(calc(var(--tw) - var(--kn) - 6px)); background: var(--you); }
.kit-tg:not(:disabled):hover .kit-tg__track { border-color: var(--text3); }
.kit-tg[data-on]:not(:disabled):hover .kit-tg__track { border-color: var(--you); }
.kit-tg:focus-visible { outline: none; }
.kit-tg:focus-visible .kit-tg__track, .kit-tg[data-focus] .kit-tg__track { outline: 2px solid var(--you); outline-offset: 2px; }
.kit-tg[data-pending] .kit-tg__knob { animation: kit-tg-breathe 1.2s var(--ease-in-out) infinite; }
@keyframes kit-tg-breathe { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 var(--ring); } 50% { opacity: .55; box-shadow: 0 0 0 4px var(--ring); } }
@media (pointer: coarse) { .kit-tg__track { --tw: 44px; --th: 24px; --kn: 18px; } }
@media (prefers-reduced-motion: reduce) {
  .kit-tg__track, .kit-tg__knob { transition: none; }
  .kit-tg[data-pending] .kit-tg__knob { animation: none; opacity: .55; }
}
`;

export function ToggleStyle() {
  return <style href="hq-kit-toggle" precedence="default">{CSS}</style>;
}

const SAVED_HOLD_MS = 4000;   // after a save, keep the new position until the caller's value catches up (or this)

function why(e: unknown) {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'string' && e) return e;
  return 'Partwise did not answer';
}

export interface ToggleProps {
  label: string;
  hint?: ReactNode;
  on: boolean;
  onChange: (next: boolean) => void | Promise<unknown>;
  disabled?: boolean;
  reason?: string;                         // why it is disabled; shows in place of the hint
  pending?: boolean;                       // the caller's own save is in flight
  failText?: (error: unknown) => string;   // the toast on a failed save (default "<label> not saved · <why>")
  className?: string;
  look?: 'focus';                          // gallery only: force the focus ring
}

export function Toggle({ label, hint, on, onChange, disabled, reason, pending, failText, className, look }: ToggleProps) {
  // the position we moved to before the server answered; 'saving' breathes, 'saved' waits for `on` to catch up
  const [held, setHeld] = useState<{ value: boolean; phase: 'saving' | 'saved' } | null>(null);
  const alive = useRef(true);
  const labelId = useId();
  const hintId = useId();
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (held?.phase === 'saved' && held.value === on) setHeld(null); }, [held, on]);
  useEffect(() => {
    if (held?.phase !== 'saved') return;
    const t = setTimeout(() => setHeld(null), SAVED_HOLD_MS);
    return () => clearTimeout(t);
  }, [held]);

  const shown = held ? held.value : on;
  const busy = held?.phase === 'saving' || !!pending;
  const sub = disabled && reason ? reason : hint;

  const fail = (e: unknown) => {
    if (alive.current) setHeld(null);
    toast(failText ? failText(e) : `${label} not saved · ${why(e)}`);
  };

  const click = () => {
    if (disabled || busy) return;
    const next = !shown;
    let r: unknown;
    try { r = onChange(next); } catch (e) { fail(e); return; }
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      setHeld({ value: next, phase: 'saving' });
      (r as Promise<unknown>).then(
        () => { if (alive.current) setHeld({ value: next, phase: 'saved' }); },
        fail,
      );
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={shown}
      aria-busy={busy || undefined}
      aria-labelledby={labelId}
      aria-describedby={sub ? hintId : undefined}
      disabled={disabled}
      title={disabled && reason ? reason : undefined}
      data-on={shown || undefined}
      data-pending={busy || undefined}
      data-focus={look === 'focus' || undefined}
      className={clsx('kit-tg', className)}
      onClick={click}
    >
      <ToggleStyle />
      <span className="kit-tg__text">
        <span id={labelId} className="kit-tg__label">{label}</span>
        {sub && <span id={hintId} className="kit-tg__hint">{sub}</span>}
      </span>
      <span className="kit-tg__track" aria-hidden><span className="kit-tg__knob" /></span>
    </button>
  );
}

// A group of toggle rows: one right edge for every switch, --line hairlines between rows.
export function ToggleGroup({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} className={clsx('kit-tg-group', className)}>
      <ToggleStyle />
      {children}
    </div>
  );
}
