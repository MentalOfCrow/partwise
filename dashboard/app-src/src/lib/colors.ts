// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One fixed colour per worker, used for that worker only (its card, its cells, its pills and its lane segments). Ten
// clearly different hues, one per family (blue, orange, teal, pink, yellow, purple, green, red, tan, white): run slot
// slot-N takes hue N (from the first again past ten) and any other worker id a hue from its name, so an id always
// reads the same colour. main, the user's own session, stays grey.
const HUES = ['#5B9BFF', '#FF9A3C', '#4ED8C8', '#FF8FB1', '#F2D14C', '#B98CFF', '#62D862', '#FF5C5C', '#C8A07A', '#EDEDED'];

export function seatColor(seat: string | null | undefined): string {
  if (!seat || seat === 'main') return 'var(--text3)';
  const slot = /^slot-(\d+)$/.exec(seat);
  if (slot) return HUES[(Number(slot[1]) + HUES.length - 1) % HUES.length];
  let h = 0;
  for (const ch of seat) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

export const tint = (c: string, pct: number) => `color-mix(in oklch, ${c} ${pct}%, transparent)`;
