// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../Button';
import { BottomSheet } from './BottomSheet';
import { Glyph } from './Glyph';

// dropdown: replaces every native select. A trigger (38 px, 44 on touch) with the field title as a caption
// above or a leading word inside, the value, and a chevron; it is as wide as its longest option up to 280 px, then
// truncates. Desktop: a popover under the trigger that flips above when there is no room below, max 360 px tall with
// its own scroll, 40 px rows. Touch ((pointer: coarse) or under 640 px): the same list in the bottom sheet with
// 48 px rows, the field title at the top, and a search field only over 8 options.
// Keys: type-ahead; arrows move; Home and End; Enter picks; Esc closes and returns focus to the trigger; Tab closes.
// A tap outside closes. It never opens on hover. States: closed, open, row hover and keyboard focus (--card2),
// selected (check plus --text), disabled row (40%, its hint says why), loading (three skeleton rows), empty
// ("Nothing to pick") and error (one line plus Try again).
export interface DropdownOption<V extends string = string> {
  value: V;
  label: string;
  hint?: string;        // one line under the label; on a disabled row it says why
  disabled?: boolean;
  group?: string;       // caption over a run of rows with the same group
}

const MAX_H = 360;      // popover max height
const GAP = 4;          // trigger to popover
const EDGE = 8;         // popover to the edge of the screen (or of the pop-up it sits in)
const SEARCH_OVER = 8;  // the phone sheet shows a search field above this many options
const TYPE_MS = 600;    // type-ahead keeps adding letters while they come faster than this
const TOUCH = '(pointer: coarse), (max-width: 639.98px)';
export const EMPTY_TEXT = 'Nothing to pick';

const CSS = `
.kit-dd { display: inline-flex; flex-direction: column; gap: var(--space-2); min-width: 0; max-width: 100%; vertical-align: top; }
.kit-dd__cap { font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.kit-dd__trigger {
  display: inline-flex; align-items: center; gap: var(--space-4); height: 38px; max-width: 280px; min-width: 0; box-sizing: border-box;
  padding: 0 var(--space-5) 0 var(--space-6); border: 1px solid var(--line2); border-radius: var(--radius-btn);
  background: var(--bg2); color: var(--text); font: var(--type-strong); text-align: left; cursor: pointer;
  transition: background-color var(--dur-press) var(--ease-out), border-color var(--dur-press) var(--ease-out);
}
.kit-dd__trigger:hover, .kit-dd__trigger[data-hover] { background: var(--card2); }
.kit-dd__trigger[aria-expanded="true"] { background: var(--card2); border-color: var(--text3); }
.kit-dd__trigger:focus-visible, .kit-dd__trigger[data-focus] { outline: 2px solid var(--you); outline-offset: 2px; }
.kit-dd__trigger:disabled { opacity: .4; cursor: not-allowed; background: var(--bg2); }
.kit-dd__lead { flex-shrink: 0; font: var(--type-body); color: var(--text3); }
.kit-dd__value { display: inline-grid; grid-template-columns: minmax(0, auto); flex: 0 1 auto; min-width: 0; }
.kit-dd__value > span { grid-area: 1 / 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-dd__size { visibility: hidden; }
.kit-dd__value[data-empty] > .kit-dd__shown { color: var(--text3); font: var(--type-body); }
.kit-dd__chev { width: 14px; height: 14px; flex-shrink: 0; margin-left: auto; color: var(--text3); transition: transform var(--dur-state) var(--ease-out); }
.kit-dd__trigger[aria-expanded="true"] > .kit-dd__chev { transform: rotate(180deg); }
@media (pointer: coarse) { .kit-dd__trigger { height: var(--hit-min); } }

.kit-dd-menu {
  box-sizing: border-box; min-width: 180px; max-width: min(360px, calc(100vw - 16px)); max-height: ${MAX_H}px;
  overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: var(--space-2);
  background: color-mix(in oklch, var(--card) 95%, transparent); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
  border: 1px solid var(--line); border-radius: var(--radius-card); box-shadow: var(--shadow); color: var(--text); outline: none;
}
.kit-dd-menu--float { position: fixed; top: 0; left: 0; margin: 0; z-index: var(--z-sheet); animation: kit-dd-in var(--dur-press) var(--ease-out) both; }
.kit-dd-menu--sheet { min-width: 0; max-width: none; max-height: none; overflow: visible; padding: 0; background: none; border: 0; border-radius: 0; box-shadow: none; backdrop-filter: none; -webkit-backdrop-filter: none; }
.kit-dd-opt {
  display: flex; align-items: center; gap: var(--space-4); min-height: 40px; box-sizing: border-box;
  padding: var(--space-2) var(--space-6) var(--space-2) var(--space-3); border-radius: var(--radius-btn-s);
  color: var(--text2); font: var(--type-body); cursor: pointer; user-select: none; -webkit-user-select: none;
}
.kit-dd-opt[data-active] { background: var(--card2); color: var(--text); }
.kit-dd-opt[aria-selected="true"] { color: var(--text); }
.kit-dd-opt[aria-disabled="true"] { opacity: .4; cursor: not-allowed; }
.kit-dd-opt__check { display: grid; place-items: center; width: 16px; height: 16px; flex-shrink: 0; }
.kit-dd-opt__check svg { width: 14px; height: 14px; }
.kit-dd-opt__text { flex: 1; min-width: 0; }
.kit-dd-opt__label { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-dd-opt__hint { display: block; font: var(--type-small); color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kit-dd-cap { padding: var(--space-4) var(--space-6) var(--space-2) var(--space-12); font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.kit-dd-msg { display: flex; align-items: center; gap: var(--space-4); min-height: 40px; box-sizing: border-box; padding: var(--space-2) var(--space-3); font: var(--type-body); color: var(--text2); }
.kit-dd-msg > span { flex: 1; min-width: 0; }
.kit-dd-msg--empty { color: var(--text3); }
.kit-dd-skel { display: flex; align-items: center; gap: var(--space-4); min-height: 40px; box-sizing: border-box; padding: 0 var(--space-6) 0 var(--space-12); }
.kit-dd-skel > .skeleton { height: 12px; }
.kit-dd-menu--sheet .kit-dd-opt { min-height: 48px; padding-inline: var(--space-4) var(--space-6); border-radius: var(--radius-card); }
.kit-dd-menu--sheet .kit-dd-msg, .kit-dd-menu--sheet .kit-dd-skel { min-height: 48px; }
.kit-dd-search {
  display: block; width: 100%; height: var(--hit-min); box-sizing: border-box; margin: 0 0 var(--space-3);
  padding: 0 var(--space-6); border: 1px solid var(--line2); border-radius: var(--radius-btn);
  background: var(--bg2); color: var(--text); font: 400 16px/1.2 var(--font-sans);
}
.kit-dd-search::placeholder { color: var(--text3); }
.kit-dd-search:focus-visible { outline: 2px solid var(--you); outline-offset: 1px; }
@keyframes kit-dd-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .kit-dd-menu--float { animation: none; }
  .kit-dd__trigger, .kit-dd__chev { transition: none; }
}
`;

export function DropdownStyle() {
  return <style href="hq-kit-dropdown" precedence="default">{CSS}</style>;
}

function useMedia(query: string) {
  return useSyncExternalStore(
    (f) => { const m = matchMedia(query); m.addEventListener('change', f); return () => m.removeEventListener('change', f); },
    () => matchMedia(query).matches,
    () => false,
  );
}

// true on a touch screen or a narrow window: menus open as a bottom sheet there
export const useTouchMenus = () => useMedia(TOUCH);

const enabledFrom = <V extends string>(list: DropdownOption<V>[], from: number, step: 1 | -1) => {
  for (let i = from + step; i >= 0 && i < list.length; i += step) if (!list[i].disabled) return i;
  return -1;
};

export interface DropdownMenuProps<V extends string = string> {
  options: DropdownOption<V>[];
  value?: V | null;
  active?: number;                 // the row with hover or keyboard focus (--card2)
  label?: string;                  // spoken name of the list
  sheet?: boolean;                 // 48 px rows inside the bottom sheet
  float?: boolean;                 // the live desktop popover
  loading?: boolean;
  error?: string | boolean;
  onRetry?: () => void;
  empty?: string;
  id?: string;
  theme?: string | null;
  side?: 'top' | 'bottom';
  listRef?: Ref<HTMLDivElement>;
  onActive?: (i: number) => void;
  onPick?: (i: number) => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onBlur?: (e: ReactFocusEvent<HTMLDivElement>) => void;
  className?: string;
  style?: CSSProperties;
}

// The list itself, in any state. Dropdown renders it in the popover or the sheet; the kit gallery renders it in
// place to show the open states side by side.
export function DropdownMenu<V extends string = string>({
  options, value, active = -1, label, sheet, float, loading, error, onRetry, empty = EMPTY_TEXT, id, theme, side,
  listRef, onActive, onPick, onKeyDown, onBlur, className, style,
}: DropdownMenuProps<V>) {
  const auto = useId();
  const base = id || auto;
  const optId = (i: number) => `${base}-o${i}`;
  let body: ReactNode;
  if (loading) {
    body = [72, 56, 64].map((w) => <div key={w} className="kit-dd-skel" aria-hidden><div className="skeleton" style={{ width: `${w}%` }} /></div>);
  } else if (error) {
    body = (
      <div className="kit-dd-msg" role="alert">
        <Glyph state="failed" />
        <span>{error === true ? 'This did not load.' : error}</span>
        {onRetry && <Button size="sm" onClick={onRetry} tabIndex={-1}>Try again</Button>}
      </div>
    );
  } else if (!options.length) {
    body = <div className="kit-dd-msg kit-dd-msg--empty">{empty}</div>;
  } else {
    // consecutive options with the same group go under one caption
    const runs: Array<{ group?: string; rows: number[] }> = [];
    options.forEach((o, i) => {
      const last = runs[runs.length - 1];
      if (last && last.group === o.group) last.rows.push(i);
      else runs.push({ group: o.group, rows: [i] });
    });
    const row = (i: number) => {
      const o = options[i];
      const sel = value != null && o.value === value;
      return (
        <div
          key={o.value}
          id={optId(i)}
          role="option"
          aria-selected={sel}
          aria-disabled={o.disabled || undefined}
          data-active={i === active || undefined}
          className="kit-dd-opt"
          onPointerMove={o.disabled || i === active ? undefined : () => onActive?.(i)}
          onClick={o.disabled ? undefined : () => onPick?.(i)}
        >
          <span className="kit-dd-opt__check">{sel && <Check aria-hidden />}</span>
          <span className="kit-dd-opt__text">
            <span className="kit-dd-opt__label">{o.label}</span>
            {o.hint && <span className="kit-dd-opt__hint">{o.hint}</span>}
          </span>
        </div>
      );
    };
    body = runs.map((r, k) => r.group ? (
      <div key={`g${k}`} role="group" aria-labelledby={`${base}-g${k}`}>
        <div id={`${base}-g${k}`} className="kit-dd-cap">{r.group}</div>
        {r.rows.map(row)}
      </div>
    ) : r.rows.map(row));
  }
  return (
    <div
      ref={listRef}
      id={base}
      role="listbox"
      aria-label={label}
      aria-busy={loading || undefined}
      aria-activedescendant={active >= 0 && !loading && !error && options[active] ? optId(active) : undefined}
      tabIndex={-1}
      data-theme={theme || undefined}
      data-side={side}
      className={clsx('kit-dd-menu', sheet && 'kit-dd-menu--sheet', float && 'kit-dd-menu--float', className)}
      style={style}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <DropdownStyle />
      {body}
    </div>
  );
}

export interface DropdownProps<V extends string = string> {
  label: string;                         // the field title: caption, leading word or spoken only; the sheet title
  caption?: 'above' | 'inside' | 'none';
  value: V | null | undefined;
  onChange: (value: V) => void;
  options: DropdownOption<V>[];
  placeholder?: string;
  loading?: boolean;
  error?: string | boolean;              // true for the plain "This did not load."
  onRetry?: () => void;
  empty?: string;
  disabled?: boolean;
  reason?: string;                       // why it is disabled, in the title
  className?: string;
  // gallery only: force the trigger's hover or keyboard focus look
  look?: 'hover' | 'focus';
}

export function Dropdown<V extends string = string>({
  label, caption = 'above', value, onChange, options, placeholder = 'Pick one', loading, error, onRetry, empty,
  disabled, reason, className, look,
}: DropdownProps<V>) {
  const sheet = useTouchMenus();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState('');
  const [host, setHost] = useState<{ el: HTMLElement; theme: string | null } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();
  const capId = useId();

  const searchable = sheet && options.length > SEARCH_OVER;
  const q = searchable ? query.trim().toLowerCase() : '';
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const selected = options.find((o) => o.value === value);

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery('');
    typed.current.text = '';
    if (refocus && !sheet) trigger.current?.focus({ preventScroll: true });
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  const openAt = (row: number | 'first' | 'last') => {
    if (disabled) return;
    const sel = options.findIndex((o) => o.value === value && !o.disabled);
    const i = typeof row === 'number' && row >= 0 ? row
      : sel >= 0 ? sel
      : row === 'last' ? enabledFrom(options, options.length, -1) : enabledFrom(options, -1, 1);
    const t = trigger.current;
    // the popover goes into the pop-up the trigger sits in (so the pop-up's focus trap and scrim leave it alone),
    // else into <body>; it copies the nearest data-theme so a themed box (the kit gallery) keeps its look
    setHost(t ? { el: (t.closest('[role="dialog"]') as HTMLElement | null) || document.body, theme: t.closest('[data-theme]')?.getAttribute('data-theme') ?? null } : null);
    setQuery('');
    setActive(i);
    setOpen(true);
  };

  // type-ahead: letters typed in quick succession match the start of a label; the same letter again cycles
  const typeAhead = (ch: string, from: number) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > TYPE_MS ? ch : t.text + ch;
    t.at = now;
    const s = t.text.toLowerCase();
    const repeat = s.length > 1 && [...s].every((c) => c === s[0]);
    const needle = repeat ? s[0] : s;
    const start = s.length === 1 || repeat ? from + 1 : Math.max(from, 0);
    const n = shown.length;
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      if (!shown[i].disabled && shown[i].label.toLowerCase().startsWith(needle)) return i;
    }
    return -1;
  };

  const pick = (i: number) => {
    const o = shown[i];
    if (!o || o.disabled) return;
    if (o.value !== value) onChange(o.value);
    close(true);
  };

  const onListKey = (e: ReactKeyboardEvent<HTMLElement>, fromSearch = false) => {
    const typing = Date.now() - typed.current.at < TYPE_MS && typed.current.text !== '';
    switch (e.key) {
      case 'ArrowDown': { e.preventDefault(); const i = enabledFrom(shown, active, 1); if (i >= 0) setActive(i); return; }
      case 'ArrowUp': { e.preventDefault(); const i = enabledFrom(shown, active < 0 ? shown.length : active, -1); if (i >= 0) setActive(i); return; }
      case 'Home': if (fromSearch) return; e.preventDefault(); setActive(enabledFrom(shown, -1, 1)); return;
      case 'End': if (fromSearch) return; e.preventDefault(); setActive(enabledFrom(shown, shown.length, -1)); return;
      case 'Enter': e.preventDefault(); if (error) onRetry?.(); else if (active >= 0) pick(active); return;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); return;
      case 'Tab': if (!sheet) { e.preventDefault(); close(true); } return;
      case ' ': if (fromSearch) return; if (!typing) { e.preventDefault(); if (active >= 0) pick(active); return; } break;
    }
    if (!fromSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const i = typeAhead(e.key, active);
      if (i >= 0) setActive(i);
    }
  };

  const onTriggerKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open || disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openAt(e.key === 'ArrowUp' ? 'last' : 'first'); return; }
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openAt(typeAhead(e.key, options.findIndex((o) => o.value === value)));
    }
  };

  // desktop: place the popover under the trigger, or above it when there is less room below than it needs and
  // more room above. It follows the trigger on scroll and resize.
  useLayoutEffect(() => {
    if (!open || sheet || !host) return;
    const place = (e?: Event) => {
      const el = list.current;
      const t = trigger.current;
      if (!el || !t || (e && e.target === el)) return;
      el.style.top = '0px';
      el.style.left = '0px';
      el.style.maxHeight = '';
      el.style.minWidth = '';
      const origin = el.getBoundingClientRect();   // where top 0 left 0 lands (a transformed pop-up moves it)
      const r = t.getBoundingClientRect();
      let top = 0, bottom = innerHeight, left = 0, right = innerWidth;
      if (host.el !== document.body) {
        const b = host.el.getBoundingClientRect();
        top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom); left = Math.max(left, b.left); right = Math.min(right, b.right);
      }
      const need = Math.min(MAX_H, el.scrollHeight);
      const below = bottom - r.bottom - GAP - EDGE;
      const above = r.top - top - GAP - EDGE;
      const down = below >= need || below >= above;
      const room = Math.max(80, Math.min(MAX_H, down ? below : above));
      const h = Math.min(need, room);
      el.style.maxHeight = `${room}px`;
      el.style.minWidth = `${Math.max(180, Math.round(r.width))}px`;
      const w = el.offsetWidth;
      const x = Math.max(left + EDGE, Math.min(r.left, right - EDGE - w));
      const y = down ? r.bottom + GAP : r.top - GAP - h;
      el.style.left = `${Math.round(x - origin.left)}px`;
      el.style.top = `${Math.round(y - origin.top)}px`;
      el.dataset.side = down ? 'bottom' : 'top';
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => { removeEventListener('resize', place); removeEventListener('scroll', place, true); };
  }, [open, sheet, host, shown.length, loading, error]);

  // desktop: focus moves into the list; Esc is caught before any pop-up around it sees it (so only the menu
  // closes); a press anywhere outside the trigger and the list closes it without moving focus
  useEffect(() => {
    if (!open || sheet) return;
    list.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      closeRef.current(true);
    };
    const press = (e: PointerEvent) => {
      const t = e.target as Node;
      if (list.current?.contains(t) || trigger.current?.contains(t)) return;
      closeRef.current(false);
    };
    addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', press, true);
    return () => { removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', press, true); };
  }, [open, sheet]);

  // keep the active row in view
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${listId}-o${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const menu = (
    <DropdownMenu
      id={listId}
      listRef={list}
      label={label}
      options={shown}
      value={value}
      active={active}
      sheet={sheet}
      float={!sheet}
      theme={sheet ? null : host?.theme}
      loading={loading}
      error={error}
      onRetry={onRetry}
      empty={q ? 'No match' : empty}
      onActive={setActive}
      onPick={pick}
      onKeyDown={(e) => onListKey(e)}
      onBlur={sheet ? undefined : (e) => {
        const to = e.relatedTarget as Node | null;
        if (to && (list.current?.contains(to) || trigger.current?.contains(to))) return;
        if (to) closeRef.current(false);
      }}
    />
  );

  return (
    <div className={clsx('kit-dd', className)}>
      <DropdownStyle />
      {caption === 'above' && <span id={capId} className="kit-dd__cap">{label}</span>}
      <button
        ref={trigger}
        type="button"
        className="kit-dd__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={caption === 'above' ? undefined : `${label}: ${selected?.label ?? placeholder}`}
        aria-labelledby={caption === 'above' ? capId : undefined}
        aria-describedby={caption === 'above' ? `${capId}-v` : undefined}
        disabled={disabled}
        title={disabled && reason ? reason : undefined}
        data-hover={look === 'hover' || undefined}
        data-focus={look === 'focus' || undefined}
        onClick={() => (open ? close(true) : openAt('first'))}
        onKeyDown={onTriggerKey}
      >
        {caption === 'inside' && <span className="kit-dd__lead">{label}</span>}
        <span className="kit-dd__value" data-empty={!selected || undefined}>
          {options.slice(0, 60).map((o) => <span key={o.value} className="kit-dd__size" aria-hidden>{o.label}</span>)}
          <span id={`${capId}-v`} className="kit-dd__shown">{selected?.label ?? placeholder}</span>
        </span>
        <ChevronDown className="kit-dd__chev" aria-hidden />
      </button>
      {open && !sheet && host && createPortal(menu, host.el)}
      {sheet && (
        <BottomSheet
          open={open}
          onOpenChange={(o) => { if (!o) close(false); }}
          title={label}
          theme={host?.theme}
          returnFocus={trigger}
          onOpenAutoFocus={(e) => { e.preventDefault(); list.current?.focus({ preventScroll: true }); }}
        >
          {searchable && (
            <input
              type="search"
              className="kit-dd-search"
              placeholder="Search"
              aria-label={`Search ${label}`}
              aria-controls={listId}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(-1); }}
              onKeyDown={(e) => onListKey(e, true)}
            />
          )}
          {menu}
        </BottomSheet>
      )}
    </div>
  );
}
