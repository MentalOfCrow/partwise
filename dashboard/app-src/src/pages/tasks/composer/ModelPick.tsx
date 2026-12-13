// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { ChevronDown } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { BottomSheet } from '../../../components/kit/BottomSheet';
import { DropdownMenu, DropdownStyle, useTouchMenus, type DropdownOption } from '../../../components/kit/Dropdown';
import { modelShort, useModelChoices, type ModelChoice } from '../../../lib/models';

// the composer's model dropdown, Auto by default. Its trigger
// shows the short value (Auto, Opus max, Fable) while the list shows the full labels and hints, which kit/Dropdown.tsx
// cannot (its trigger shows the label), so the trigger is the composer's own on the kit's trigger and list styles.
// The six options are static (lib/models.ts useModelChoices).
// Shared with Templates:
//   Pop           a popover under the trigger on desktop (fixed, flips above when there is no room below, follows
//                 scroll and resize; Esc and a press outside close it, focus goes in and comes back), the kit
//                 BottomSheet on touch or under 640 px (kit/Dropdown.tsx useTouchMenus, the Dropdown's own rule),
//                 and in place under its trigger inside the composer's Options sheet (PopInline, ControlsSheet.tsx),
//                 so the phone never stacks a sheet on a sheet
//   PickTrigger   the 38 px trigger (44 on touch): a leading word, the value, a chevron
//   useListKeys   arrows, Home and End move; Enter and Space pick; Tab closes (a DropdownMenu inside a Pop)
//   ComposerPickStyle
const CSS = `
.cmp-pick { max-width: 240px; }
.cmp-pick__value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cmp-pop {
  position: fixed; top: 0; left: 0; z-index: var(--z-sheet); box-sizing: border-box; max-width: calc(100vw - 16px);
  overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: var(--space-2);
  background: color-mix(in oklch, var(--card) 95%, transparent); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
  border: 1px solid var(--line); border-radius: var(--radius-card); box-shadow: var(--shadow); color: var(--text); outline: none;
  animation: cmp-pop-in var(--dur-press) var(--ease-out) both;
}
.cmp-pop .kit-dd-menu, .kit-bs .cmp-menu .kit-dd-menu { min-width: 0; max-width: none; max-height: none; overflow: visible; padding: 0; background: none; border: 0; border-radius: 0; box-shadow: none; backdrop-filter: none; -webkit-backdrop-filter: none; }
.cmp-pop__head { padding: var(--space-3) var(--space-6) var(--space-2); font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.cmp-inl { min-width: 0; padding: var(--space-2) 0 var(--space-3); }
@keyframes cmp-pop-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .cmp-pop { animation: none; } }
`;
export function ComposerPickStyle() {
  return <style href="hq-composer-pick" precedence="default">{CSS}</style>;
}

const GAP = 4, EDGE = 8;

// true inside the composer's Options sheet: a Pop there opens in place under its trigger
export const PopInline = createContext(false);

export function Pop({ open, onClose, anchor, title, width = 320, maxHeight = 360, returnFocus, revision, children }: {
  open: boolean;
  onClose: () => void;                              // Esc, a press outside, the sheet's own close
  anchor: RefObject<HTMLElement | null>;            // the trigger: placement and where focus goes back
  title: string;                                    // the sheet title, the popover's header and its spoken name
  width?: number;
  maxHeight?: number;
  returnFocus?: RefObject<HTMLElement | null>;      // focus after a close (defaults to the trigger)
  revision?: unknown;                               // place again when the content changes (a search)
  children: ReactNode;
}) {
  const inline = useContext(PopInline);
  const touch = useTouchMenus();
  const sheet = touch && !inline;
  const float = !touch && !inline;
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const back = returnFocus || anchor;

  useLayoutEffect(() => {
    if (!open || !float) return;
    const place = (e?: Event) => {
      const el = box.current, a = anchor.current;
      if (!el || !a || (e && e.target instanceof Node && el.contains(e.target))) return;
      el.style.top = '0px';
      el.style.left = '0px';
      el.style.maxHeight = '';
      const origin = el.getBoundingClientRect();   // where top 0 left 0 lands (a transformed pop-up moves it)
      const r = a.getBoundingClientRect();
      const need = Math.min(maxHeight, el.scrollHeight);
      const below = innerHeight - r.bottom - GAP - EDGE, above = r.top - GAP - EDGE;
      const down = below >= need || below >= above;
      const room = Math.max(120, Math.min(maxHeight, down ? below : above));
      el.style.maxHeight = `${room}px`;
      const w = el.offsetWidth;
      const x = Math.max(EDGE, Math.min(r.left, innerWidth - EDGE - w));
      const y = down ? r.bottom + GAP : r.top - GAP - Math.min(need, room);
      el.style.left = `${Math.round(x - origin.left)}px`;
      el.style.top = `${Math.round(y - origin.top)}px`;
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => { removeEventListener('resize', place); removeEventListener('scroll', place, true); };
  }, [open, float, anchor, maxHeight, revision]);

  useEffect(() => {
    if (!open || !float) return;
    (box.current?.querySelector<HTMLElement>('input, [role="listbox"]') || box.current)?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      closeRef.current();
      back.current?.focus({ preventScroll: true });
    };
    const press = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      closeRef.current();
    };
    addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', press, true);
    return () => { removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', press, true); };
  }, [open, float, anchor, back]);

  if (inline) return open ? <div className="cmp-inl" role="group" aria-label={title}>{children}</div> : null;
  if (sheet) {
    return (
      <BottomSheet open={open} onOpenChange={(o) => { if (!o) onClose(); }} title={title} returnFocus={back}>
        <ComposerPickStyle />
        <div className="cmp-menu">{children}</div>
      </BottomSheet>
    );
  }
  if (!open) return null;
  const host = (anchor.current?.closest('[role="dialog"]') as HTMLElement | null) || document.body;
  return createPortal(
    <div ref={box} className="cmp-pop" role="dialog" aria-label={title} tabIndex={-1} style={{ width }}>
      <ComposerPickStyle />
      <DropdownStyle />
      <div className="cmp-pop__head">{title}</div>
      {children}
    </div>,
    host,
  );
}

export function PickTrigger({ lead, value, open, disabled, reason, triggerRef, onClick, onKeyDown }: {
  lead: string; value: string; open: boolean; disabled?: boolean; reason?: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <span className="kit-dd">
      <DropdownStyle />
      <ComposerPickStyle />
      <button
        ref={triggerRef}
        type="button"
        className="kit-dd__trigger cmp-pick"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${lead}: ${value}`}
        disabled={disabled}
        title={disabled && reason ? reason : undefined}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <span className="kit-dd__lead">{lead}</span>
        <span className="cmp-pick__value">{value}</span>
        <ChevronDown className="kit-dd__chev" aria-hidden />
      </button>
    </span>
  );
}

// The keys of a DropdownMenu inside a Pop: { active, setActive, onKeyDown, start(selected) }
export function useListKeys(options: DropdownOption[], pick: (i: number) => void, close: () => void) {
  const [active, setActive] = useState(-1);
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (!options[i].disabled) return i;
    return from;
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive((a) => step(a, 1)); return;
      case 'ArrowUp': e.preventDefault(); setActive((a) => step(a < 0 ? options.length : a, -1)); return;
      case 'Home': e.preventDefault(); setActive(step(-1, 1)); return;
      case 'End': e.preventDefault(); setActive(step(options.length, -1)); return;
      case 'Enter': case ' ': e.preventDefault(); if (active >= 0) pick(active); return;
      case 'Tab': e.preventDefault(); close(); return;
    }
  };
  // the selected row, else the first one that can be picked
  const start = (selected: number) => setActive(selected >= 0 && !options[selected]?.disabled ? selected : step(-1, 1));
  return { active, setActive, onKeyDown, start };
}
// a trigger key that opens the list: arrows (the kit Dropdown's rule)
export const opensOnKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => e.key === 'ArrowDown' || e.key === 'ArrowUp';

export function ModelPick({ value, onChange, disabled, reason }: {
  value: ModelChoice;
  onChange: (value: ModelChoice) => void;
  disabled?: boolean;
  reason?: string;          // why it is disabled, in the title
}) {
  const options = useModelChoices();
  const sheet = useTouchMenus();
  const inline = useContext(PopInline);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const pick = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    if (o.value !== value) onChange(o.value);
    close();
    if (!sheet || inline) trigger.current?.focus({ preventScroll: true });
  };
  const keys = useListKeys(options, pick, () => { close(); trigger.current?.focus({ preventScroll: true }); });
  const show = () => { keys.start(options.findIndex((o) => o.value === value)); setOpen(true); };
  return (
    <>
      <PickTrigger
        lead="Model"
        value={modelShort(value)}
        open={open}
        disabled={disabled}
        reason={reason}
        triggerRef={trigger}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => { if (!open && opensOnKey(e)) { e.preventDefault(); show(); } }}
      />
      <Pop open={open} onClose={close} anchor={trigger} title="Model">
        <DropdownMenu label="Model" options={options} value={value} active={sheet ? -1 : keys.active} sheet={sheet} onActive={keys.setActive} onPick={pick} onKeyDown={keys.onKeyDown} />
      </Pop>
    </>
  );
}

export default ModelPick;
