// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

// toast: bottom centre (on the phone 12 px above the tab bar), --btn fill with --onbtn text, radius 12, at most
// 420 px wide, an optional Undo. One at a time: a new toast replaces the old one. It stays for --dur-toast (6 s),
// and the clock waits while the pointer or focus is on it. Call toast from anywhere; the shell mounts <Toaster />
// once.
export interface ToastItem { id: number; text: string; undo?: () => void; undoLabel?: string }

let current: ToastItem | null = null;
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toast(text: string, opts?: { undo?: () => void; undoLabel?: string }) {
  current = { id: ++seq, text, undo: opts?.undo, undoLabel: opts?.undoLabel };
  emit();
  return current.id;
}

export function dismissToast(id?: number) {
  if (!current || (id != null && current.id !== id)) return;
  current = null;
  emit();
}

function subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
const snapshot = () => current;

// --dur-toast from tokens.css, in ms (6000 when it cannot be read)
function dwell() {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--dur-toast').trim();
    const ms = v.endsWith('ms') ? parseFloat(v) : v.endsWith('s') ? parseFloat(v) * 1000 : NaN;
    return Number.isFinite(ms) && ms > 0 ? ms : 6000;
  } catch { return 6000; }
}

// The bare toast, for the shell's slot and the kit gallery.
export function Toast({ text, undo, undoLabel = 'Undo', onUndo, onHold }: {
  text: string; undo?: () => void; undoLabel?: string; onUndo?: () => void; onHold?: (held: boolean) => void;
}) {
  return (
    <div className="kit-toast" onPointerEnter={() => onHold?.(true)} onPointerLeave={() => onHold?.(false)}>
      <span className="kit-toast__text">{text}</span>
      {undo && <button type="button" className="kit-toast__undo" onClick={() => { undo(); onUndo?.(); }}>{undoLabel}</button>}
    </div>
  );
}

// The one toast slot. The live region stays mounted so every new toast is announced.
export function Toaster() {
  const t = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [held, setHeld] = useState(false);
  const left = useRef(0);
  const id = t?.id;
  useEffect(() => { left.current = dwell(); setHeld(false); }, [id]);
  useEffect(() => {
    if (id == null || held) return;
    const started = Date.now();
    const h = setTimeout(() => dismissToast(id), left.current);
    return () => { clearTimeout(h); left.current = Math.max(0, left.current - (Date.now() - started)); };
  }, [id, held]);
  return (
    <div className="kit-toast-slot" role="status" aria-live="polite" onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      {t && <Toast key={t.id} text={t.text} undo={t.undo} undoLabel={t.undoLabel} onUndo={() => dismissToast(t.id)} onHold={setHeld} />}
    </div>
  );
}
