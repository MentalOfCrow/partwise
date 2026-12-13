// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';

// disclosure: a section header row (title, count, chevron) that opens and closes its body. Closed by default
// where a page says so (the Ops lane, the Legend, "More checks"). Remembers open or closed per page in localStorage.
// The count is a number the caller reads from the counts store (useCounts); it never counts its own rows.
// The body mounts only while open.
const KEY = 'hq-disclosure:';

// the page part of the hash route: '#/tasks/123' -> 'tasks'
const pageOf = () => { try { return (location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'overview'); } catch { return 'overview'; } };

function read(key: string, fallback: boolean) {
  try {
    const v = localStorage.getItem(key);
    return v === '1' ? true : v === '0' ? false : fallback;
  } catch { return fallback; }
}

export function Disclosure({ id, page, title, count, right, defaultOpen = false, children, className }: {
  id: string;               // stable per section on its page, for example 'ops-lane'
  page?: string;            // defaults to the page of the current route
  title: ReactNode;
  count?: number | null;    // from useCounts; hidden while unknown
  right?: ReactNode;        // optional extra on the right, before the count
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const key = `${KEY}${page || pageOf()}:${id}`;
  const [open, setOpen] = useState(() => read(key, defaultOpen));
  const bodyId = useId();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try { localStorage.setItem(key, next ? '1' : '0'); } catch { /* private window */ }
  };
  return (
    <section className={className}>
      <button type="button" className="kit-disclosure__head" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
        <span className="kit-disclosure__title">{title}</span>
        {right}
        {count != null && Number.isFinite(count) && <span className="kit-disclosure__count">{count}</span>}
        <ChevronRight className="kit-chevron" aria-hidden />
      </button>
      <div id={bodyId} className={clsx(!open && 'hidden')}>{open ? children : null}</div>
    </section>
  );
}
