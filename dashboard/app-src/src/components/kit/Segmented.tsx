// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { useRef } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';

// segmented control: two to four mutually exclusive views (the Tasks page's New task and Tasks).
// Not for filters with counts. 32 px (touch: the track is --hit-min, 44 px, and each segment's hit area spans its full
// height), radius --radius-btn, a --bg2 track; the selected
// segment is a --card2 thumb with --text that slides over --dur-state, the others --text3. Segments share the width
// equally, so the thumb only moves sideways. States: rest, hover, focus ring, selected, disabled segment (40%, the
// reason in its title). Keys: a radio group, so arrows move and pick, skipping disabled segments.
const CSS = `
.kit-seg {
  --n: 2; --i: 0;
  position: relative; display: inline-grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); grid-auto-flow: column;
  height: 32px; box-sizing: border-box; padding: 2px; max-width: 100%;
  border: 1px solid var(--line); border-radius: var(--radius-btn); background: var(--bg2);
}
.kit-seg__thumb {
  position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px) / var(--n));
  border-radius: calc(var(--radius-btn) - 3px); background: var(--card2); box-shadow: 0 0 0 1px var(--line2);
  transform: translateX(calc(100% * var(--i))); transition: transform var(--dur-state) var(--ease-out);
  pointer-events: none;
}
.kit-seg__opt {
  position: relative; z-index: 1; display: inline-flex; align-items: center; justify-content: center; gap: var(--space-3);
  min-width: 0; height: 100%; padding: 0 var(--space-6); border: 0; border-radius: calc(var(--radius-btn) - 3px);
  background: none; color: var(--text3); font: var(--type-strong); white-space: nowrap; cursor: pointer;
  transition: color var(--dur-press) var(--ease-out);
}
.kit-seg__opt > span { overflow: hidden; text-overflow: ellipsis; }
.kit-seg__opt:not(:disabled):hover, .kit-seg__opt[data-hover] { color: var(--text2); }
.kit-seg__opt[aria-checked="true"] { color: var(--text); }
.kit-seg__opt:focus-visible, .kit-seg__opt[data-focus] { outline: 2px solid var(--you); outline-offset: -2px; }
.kit-seg__opt:disabled { opacity: .4; cursor: not-allowed; }
@media (pointer: coarse) {
  .kit-seg { height: var(--hit-min); }
  /* each segment's hit area reaches over the track's 2 px padding and 1 px border, so a tap anywhere in the 44 px
     track lands on a segment and the measured target is --hit-min, while the thumb keeps its inset look */
  .kit-seg__opt::after { content: ""; position: absolute; top: -3px; bottom: -3px; left: 0; right: 0; }
}
@media (prefers-reduced-motion: reduce) { .kit-seg__thumb, .kit-seg__opt { transition: none; } }
`;

export function SegmentedStyle() {
  return <style href="hq-kit-segmented" precedence="default">{CSS}</style>;
}

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
  reason?: string;        // why a segment is disabled, in its title
}

export function Segmented<V extends string = string>({ label, options, value, onChange, className, look }: {
  label: string;          // spoken name of the group, for example "View"
  options: SegmentedOption<V>[];
  value: V | null | undefined;
  onChange: (value: V) => void;
  className?: string;
  look?: { hover?: V; focus?: V };   // gallery only: force a segment's hover or focus look
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const at = options.findIndex((o) => o.value === value);
  // the one tab stop: the selected segment, else the first one that can be picked
  const stop = at >= 0 ? at : options.findIndex((o) => !o.disabled);

  const move = (from: number, step: 1 | -1) => {
    const n = options.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + step * k + n * k) % n;
      if (!options[i].disabled) return i;
    }
    return -1;
  };
  const key = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    let to = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = move(i, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = move(i, -1);
    else if (e.key === 'Home') to = move(-1, 1);
    else if (e.key === 'End') to = move(options.length, -1);
    else return;
    e.preventDefault();
    if (to < 0 || to === i) return;
    refs.current[to]?.focus();
    onChange(options[to].value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={clsx('kit-seg', className)}
      style={{ '--n': options.length, '--i': Math.max(at, 0) } as CSSProperties}
    >
      <SegmentedStyle />
      {at >= 0 && <span className="kit-seg__thumb" aria-hidden />}
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => { refs.current[i] = el; }}
          type="button"
          role="radio"
          aria-checked={i === at}
          tabIndex={i === stop ? 0 : -1}
          disabled={o.disabled}
          title={o.disabled && o.reason ? o.reason : undefined}
          data-hover={look?.hover === o.value || undefined}
          data-focus={look?.focus === o.value || undefined}
          className="kit-seg__opt"
          onClick={() => { if (i !== at) onChange(o.value); }}
          onKeyDown={(e) => key(e, i)}
        >
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}
