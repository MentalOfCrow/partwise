// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import * as Dialog from '@radix-ui/react-dialog';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';

// bottom sheet, phone only: phone menus (on the phone, More, the chat switcher, row menus, the template
// picker). Full width, max height 85dvh, 22 px top corners, a 36 x 4 px grab handle, the title at the top, rows
// 48 px, a safe-area pad at the bottom. Opening slides up over 260 ms; closing slides down. Dragging the handle or
// the title follows the finger and closes past 30% of the sheet's height or on a fast flick, else it springs back.
// Closes on a drag down, a scrim tap, Esc, the phone back gesture, or a picked row (the caller closes it).
// Built on the Radix dialog already in the app: focus is trapped inside and returns to the opener (or to
// `returnFocus`). Portalled to <body>, so pass `theme` when the opener sits in a themed box (the kit gallery).
const CSS = `
.kit-bs-scrim { position: fixed; inset: 0; z-index: var(--z-sheet); background: var(--scrim); animation: kit-bs-fade 260ms var(--ease-out) both; }
.kit-bs-scrim[data-state="closed"] { animation: kit-bs-fade-out var(--dur-state) var(--ease-in-out) both; }
.kit-bs {
  position: fixed; inset-inline: 0; bottom: 0; z-index: var(--z-sheet);
  display: flex; flex-direction: column; max-height: 85dvh; box-sizing: border-box;
  border-radius: 22px 22px 0 0; border: 1px solid var(--line); border-bottom: 0;
  background: color-mix(in oklch, var(--card) 96%, transparent);
  backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
  box-shadow: var(--shadow); color: var(--text); outline: none;
  padding-bottom: max(var(--space-4), env(safe-area-inset-bottom));
  animation: kit-bs-in 260ms var(--ease-out) both;
}
.kit-bs[data-state="closed"] { animation: kit-bs-out var(--dur-state) var(--ease-in-out) both; }
.kit-bs[data-dragging] { animation: none; transition: none; }
.kit-bs[data-settling] { transition: transform var(--dur-state) var(--ease-out); }
.kit-bs__grab { flex-shrink: 0; touch-action: none; cursor: grab; padding: var(--space-4) var(--space-8) var(--space-3); }
.kit-bs__handle { width: 36px; height: 4px; margin: 0 auto var(--space-4); border-radius: var(--radius-pill); background: var(--line2); }
.kit-bs__title { margin: 0; font: var(--type-title); letter-spacing: -.01em; color: var(--text); }
.kit-bs__sub { margin: var(--space-1) 0 0; font: var(--type-small); color: var(--text3); }
.kit-bs__body { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: var(--space-2) var(--space-4); }
.kit-bs-row {
  display: flex; align-items: center; gap: var(--space-6); width: 100%; min-height: 48px; box-sizing: border-box;
  padding: var(--space-3) var(--space-6); border: 0; border-radius: var(--radius-card); background: none;
  color: var(--text); font: var(--type-body); text-align: left; cursor: pointer;
  transition: background-color var(--dur-press) var(--ease-out);
}
.kit-bs-row:hover, .kit-bs-row:active { background: var(--card2); }
.kit-bs-row:focus-visible { outline: 2px solid var(--you); outline-offset: -2px; }
.kit-bs-row:disabled { opacity: .4; cursor: not-allowed; background: none; }
.kit-bs-row__text { flex: 1; min-width: 0; }
.kit-bs-row__label { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-bs-row__hint { display: block; font: var(--type-small); color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-bs-row__end { flex-shrink: 0; display: inline-flex; align-items: center; gap: var(--space-3); font: var(--type-meta); color: var(--text3); font-variant-numeric: tabular-nums; }
.kit-bs-row__end svg { width: 16px; height: 16px; color: var(--text); }
@keyframes kit-bs-in { from { transform: translateY(100%); } to { transform: none; } }
@keyframes kit-bs-out { from { transform: translateY(var(--kit-bs-from, 0px)); } to { transform: translateY(100%); } }
@keyframes kit-bs-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes kit-bs-fade-out { from { opacity: 1; } to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .kit-bs, .kit-bs-scrim, .kit-bs[data-state="closed"], .kit-bs-scrim[data-state="closed"] { animation: none; }
  .kit-bs[data-settling], .kit-bs-row { transition: none; }
}
`;

export function BottomSheetStyle() {
  return <style href="hq-kit-bottom-sheet" precedence="default">{CSS}</style>;
}

// The phone back gesture closes the top bottom sheet. Opening pushes one history entry stamped `hqBottom` with its
// depth (same URL, so the hash router never sees it). It keeps whatever `hqSheet` stamp put there, so a back
// press only ever closes the layer that pushed last. Closing any other way pops the entry again while it is still
// the current one.
const stack: Array<{ depth: number; popped: boolean; close: () => void }> = [];
let listening = false;
function onPop() {
  const d = Number((history.state as { hqBottom?: number } | null)?.hqBottom) || 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    const s = stack[i];
    if (s.depth > d && !s.popped) { s.popped = true; s.close(); }
  }
}

function useBackCloses(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    if (!listening) { window.addEventListener('popstate', onPop); listening = true; }
    const entry = { depth: (stack.length ? stack[stack.length - 1].depth : 0) + 1, popped: false, close: () => closeRef.current() };
    stack.push(entry);
    try { history.pushState({ ...(history.state || {}), hqBottom: entry.depth }, ''); } catch { /* sandboxed frame */ }
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      if (!entry.popped && (history.state as { hqBottom?: number } | null)?.hqBottom === entry.depth) history.back();
    };
  }, [open]);
}

const CLOSE_SHARE = 0.3;      // past 30% of the sheet's height it closes
const FLICK = 0.6;            // or a flick faster than 0.6 px per ms

export interface BottomSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;                       // the field or menu title at the top
  sub?: ReactNode;                        // optional one line under the title
  children: ReactNode;
  theme?: string | null;                  // copy of the opener's data-theme when it sits in a themed box
  returnFocus?: RefObject<HTMLElement | null>;  // where focus goes on close (defaults to Radix: the opener)
  onOpenAutoFocus?: (e: Event) => void;   // pass to focus something other than the first focusable
  className?: string;
  bodyClassName?: string;
}

export function BottomSheet({ open, onOpenChange, title, sub, children, theme, returnFocus, onOpenAutoFocus, className, bodyClassName }: BottomSheetProps) {
  useBackCloses(open, () => onOpenChange(false));
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y0: number; y: number; t: number; v: number; id: number } | null>(null);
  const [dy, setDy] = useState<number | null>(null);   // set while the finger holds the sheet
  const [settling, setSettling] = useState(false);
  const [from, setFrom] = useState(0);                   // where a drag let go, so the close slides on from there

  useEffect(() => { if (open) { setDy(null); setSettling(false); setFrom(0); } }, [open]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { y0: e.clientY, y: e.clientY, t: e.timeStamp, v: 0, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSettling(false);
    setDy(0);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = (e.clientY - d.y) / dt;
    d.y = e.clientY;
    d.t = e.timeStamp;
    setDy(Math.max(0, e.clientY - d.y0));
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const moved = Math.max(0, e.clientY - d.y0);
    const h = panel.current?.offsetHeight || 1;
    if (moved > h * CLOSE_SHARE || (moved > 8 && d.v > FLICK)) {
      setFrom(moved);
      setDy(null);
      onOpenChange(false);
      return;
    }
    setSettling(true);
    setDy(null);
  };

  const style = {
    '--kit-bs-from': `${from}px`,
    transform: dy != null ? `translateY(${dy}px)` : from ? `translateY(${from}px)` : undefined,
  } as CSSProperties;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <BottomSheetStyle />
      <Dialog.Portal>
        <Dialog.Overlay className="kit-bs-scrim" data-theme={theme || undefined} />
        <Dialog.Content
          ref={panel}
          className={clsx('kit-bs', className)}
          data-theme={theme || undefined}
          data-dragging={dy != null || undefined}
          data-settling={settling || undefined}
          style={style}
          aria-describedby={undefined}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={returnFocus ? (e) => { e.preventDefault(); returnFocus.current?.focus({ preventScroll: true }); } : undefined}
          onTransitionEnd={(e) => { if (e.target === e.currentTarget) setSettling(false); }}
        >
          <div className="kit-bs__grab" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <div className="kit-bs__handle" aria-hidden />
            <Dialog.Title className="kit-bs__title">{title}</Dialog.Title>
            {sub && <p className="kit-bs__sub">{sub}</p>}
          </div>
          <div className={clsx('kit-bs__body', bodyClassName)}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// A 48 px sheet row for plain menus (More, row menus): a label, an optional one-line hint, and on the right a
// meta word, a check when it is the current pick, or both. Disabled rows sit at 40% and the hint says why.
export function BottomSheetRow({ label, hint, end, checked, disabled, onClick, className }: {
  label: ReactNode; hint?: ReactNode; end?: ReactNode; checked?: boolean; disabled?: boolean; onClick?: () => void; className?: string;
}) {
  return (
    <button type="button" className={clsx('kit-bs-row', className)} disabled={disabled} onClick={onClick} aria-current={checked || undefined}>
      <span className="kit-bs-row__text">
        <span className="kit-bs-row__label">{label}</span>
        {hint && <span className="kit-bs-row__hint">{hint}</span>}
      </span>
      {(end || checked) && <span className="kit-bs-row__end">{end}{checked && <Check aria-label="Current" />}</span>}
    </button>
  );
}
