// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';

export type BadgeTone = 'needs' | 'unread' | 'neutral';

// count badge. The number comes only from the counts store (useCounts, "One count everywhere"); a badge never
// counts list items itself. Zero, or no number yet, hides it. Needs you is the only amber one.
export function Badge({ count, tone = 'neutral', max = 99, label, className }: {
  count: number | null | undefined;
  tone?: BadgeTone;
  max?: number;           // above this it reads "99+"
  label?: string;         // spoken text, for example "2 need you" (defaults to the number)
  className?: string;
}) {
  if (count == null || !Number.isFinite(count) || count <= 0) return null;
  const n = Math.floor(count);
  const text = n > max ? `${max}+` : String(n);
  return (
    <span className={clsx('kit-badge', `kit-badge--${tone}`, className)}>
      <span aria-hidden>{text}</span>
      <span className="sr-only">{label || String(n)}</span>
    </span>
  );
}
