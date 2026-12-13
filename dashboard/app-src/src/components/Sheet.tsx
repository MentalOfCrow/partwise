// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Button } from './Button';
import { Glyph } from './kit/Glyph';
import { Skeleton } from './ui';

// The phone back gesture closes the top sheet. Opening a sheet pushes one history entry stamped with its depth
// (same URL, so the hash router never sees it); a back press lands on a lower depth and closes every sheet above it.
// Closing any other way (X, Esc, scrim, the caller) pops the entry again, but only while it is still the current
// one, so a link that navigated away from inside the sheet is never undone.
const stack: Array<{ depth: number; popped: boolean; close: () => void }> = [];
let listening = false;
function onPop() {
  const d = Number((history.state as { hqSheet?: number } | null)?.hqSheet) || 0;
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
    try { history.pushState({ ...(history.state || {}), hqSheet: entry.depth }, ''); } catch { /* sandboxed frame */ }
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      if (!entry.popped && (history.state as { hqSheet?: number } | null)?.hqSheet === entry.depth) history.back();
    };
  }, [open]);
}

// focus returns to the opener. Radix's modal content hands focus back to its Dialog.Trigger, which a Sheet never
// has (the caller sets `open`), so it left focus on the body. Remember the focused element as `open` turns true (a
// layout effect, so it runs before Radix's own effect moves focus into the sheet) and put focus back there on close
// while it is still in the document. The history.back of useBackCloses fires a popstate that changes nothing (same
// hash, so route.ts keeps its route), so it never takes the focus away again.
function useOpener(open: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const el = document.activeElement;
    opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
  }, [open]);
  return (e: Event) => {
    const el = opener.current;
    if (!el || !el.isConnected) return;
    e.preventDefault();
    el.focus();
  };
}

// The scrim closes the sheet on its own pointer events, so a touch tap closes it too. Radix
// dismisses a touch outside the content only on the click that follows it, and with emulated touch that click never
// came: a tap on the phone's scrim left the pop-up open while a mouse click closed it. A press that starts on the scrim
// closes the sheet once, on its pointerup there, for mouse, pen and touch alike; Radix's own outside press is prevented
// on the scrim (isScrim in Sheet), so nothing closes it a second time. After a touch or pen tap, the click the browser
// may still send at that spot is swallowed (swallowClickAt), so it never presses what lay under the scrim.
function useScrimClose(close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  const press = useRef<number | null>(null);   // the pointerId of a press that started on the scrim itself
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => { press.current = e.isPrimary && e.target === e.currentTarget ? e.pointerId : null; },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (press.current === null || press.current !== e.pointerId || e.target !== e.currentTarget) return;
      press.current = null;
      if (e.pointerType !== 'mouse') swallowClickAt(e.clientX, e.clientY);
      closeRef.current();
    },
    onPointerCancel: () => { press.current = null; },
  };
}
// The click a tap may still send once the scrim is gone: stopped in the capture phase when it comes within 800 ms and
// 24 px of the tap; any other click passes.
function swallowClickAt(x: number, y: number) {
  let timer = 0;
  const done = () => { window.removeEventListener('click', stop, true); window.clearTimeout(timer); };
  function stop(e: MouseEvent) {
    if (Math.abs(e.clientX - x) > 24 || Math.abs(e.clientY - y) > 24) return;
    e.preventDefault();
    e.stopPropagation();
    done();
  }
  window.addEventListener('click', stop, true);
  timer = window.setTimeout(done, 800);
}

// in the body while there is no answer yet; callers pass a skeleton in the final layout when they have one
function BodySkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-24 w-full rounded-[12px]" />
    </div>
  );
}

// A centred pop-up for the quick panels (more room than a side panel). size lg (960 px,
// the default) for information panels, md (560 px) for confirmations. On a phone it fills the screen with a
// 24 px margin (was 12 px, now a visible strip of scrim to tap on every side; below 360 px the padding inside
// is 16 px, not 20, so the content still fits a 320 px phone); the body scrolls up and down only (never sideways),
// the header and footer stay. The close button is a 40 px target with a mouse (it looks the
// same as the old 32 px one) and --hit-min, 44 px, on touch (.kit-sheet__close in index.css). Centred with the
// translate property, so the entrance animation (transform) never moves it off centre.
// states: opening (.modal-in), loading (the header fills at once from what the caller has; the body shows
// `skeleton`, or a default skeleton), loaded, error (one line plus Try again; header and close stay), closing
// (instant, no exit animation). Closes on X, Esc, a scrim tap or click (useScrimClose) and the phone back gesture.
// Radix traps focus inside; useOpener returns it to the element that opened the sheet.
export function Sheet({ open, onOpenChange, title, sub, size = 'lg', footer, loading, skeleton, error, onRetry, children }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; sub?: ReactNode; size?: 'md' | 'lg'; footer?: ReactNode;
  loading?: boolean; skeleton?: ReactNode; error?: ReactNode; onRetry?: () => void; children: ReactNode;
}) {
  useBackCloses(open, () => onOpenChange(false));
  const restoreFocus = useOpener(open);
  const scrim = useRef<HTMLDivElement>(null);
  const scrimClose = useScrimClose(() => onOpenChange(false));
  // a press on the scrim is the scrim's own to close (useScrimClose), never Radix's as well
  const isScrim = (e: { detail: { originalEvent: Event } }) => !!scrim.current && e.detail.originalEvent.target === scrim.current;
  const body = loading ? (skeleton ?? <BodySkeleton />) : error ? (
    <div className="flex flex-wrap items-center gap-3 text-[13.5px] text-text2" role="alert">
      <Glyph state="failed" />
      <span className="min-w-0 flex-1">{error === true ? 'This did not load.' : error}</span>
      {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  ) : children;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay ref={scrim} className="kit-scrim fade-in fixed inset-0 bg-[var(--scrim)] backdrop-blur-[2px]" {...scrimClose} />
        <Dialog.Content
          className={`kit-sheet modal-in fixed left-1/2 top-1/2 flex max-h-[calc(100dvh-48px)] w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-card/95 shadow-[var(--shadow)] outline-none backdrop-blur-xl sm:max-h-[min(88dvh,920px)] ${size === 'md' ? 'max-w-[560px]' : 'max-w-[960px]'}`}
          onCloseAutoFocus={restoreFocus}
          onPointerDownOutside={(e) => { if (isScrim(e)) e.preventDefault(); }}
        >
          <div className="flex items-start gap-3 border-b border-line px-5 py-4 max-[359px]:px-4 sm:px-6">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-[17px] font-semibold">{title}</Dialog.Title>
              {sub && <Dialog.Description className="mt-1 text-[13px] text-text3">{sub}</Dialog.Description>}
            </div>
            <Dialog.Close className="kit-sheet__close grid shrink-0 place-items-center rounded-lg text-text3 transition-colors hover:bg-card2 hover:text-text" aria-label="Close"><X className="size-4" /></Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-5 max-[359px]:p-4 sm:p-6" aria-busy={loading || undefined}>{body}</div>
          {footer && <div className="border-t border-line px-5 py-4 max-[359px]:px-4 sm:px-6">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
