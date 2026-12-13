// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import type { ReactNode } from 'react';
import { Button } from '../Button';
import type { Tone } from '../Button';
import { LoneSection } from '../ui';

// Empty state: what a page or a block shows when it has nothing yet. An optional icon, one title line, a body of one
// or two plain sentences, and at most one action (a small kit Button, or a link with href).
//   size 'page' (default) is the page's lone section (LoneSection, the layout rule): centred on wide screens, its
//        copy centred from 640 px up and start-aligned on phones. 'inline' is a compact block inside a card, a list or
//        a graph, always start-aligned.
//   framed puts it on a glass card (page size only).
// Copy follows the voice rule: Gen Z, cool and nonchalant, a little humor and sarcasm, never
// boring, cheesy or plain corporate; plain words a non-technical manager gets; honest (no invented number, nothing it
// does not do). Never "No data" or "Nothing to display", never a dash of the long kinds, and no vendor name.
// tests/ui/ui-polish.mjs checks EMPTY_COPY below and every literal title and body of an EmptyState on a page.
// With no title it shows EMPTY_COPY.default.

// Starting copy for the Tasks, Needs you, Health and Modes pages. Each line only says what the page
// does; reword freely, the test reads whatever ends up on the page.
export const EMPTY_COPY = {
  default: {
    title: 'Nothing here. Suspiciously calm.',
    body: 'Not broken, just empty for now. Stuff shows up here once there is some.',
  },
  tasks: {
    title: 'No tasks. Bold strategy.',
    body: 'Write one in the box and it gets split into parts for the run slots. You get to watch.',
  },
  needsYou: {
    title: 'Nothing needs you. Go touch grass.',
    body: 'No questions, no approvals, no guard holds. If a run slot needs your yes, it lands here.',
  },
  health: {
    title: 'No readings yet. Give it a minute.',
    body: 'Readings get logged on their own while things run. The chart fills in once there are a few.',
  },
  modes: {
    title: 'No modes showing. Plot twist.',
    body: 'Modes usually live here, so this is a bit odd. Give it a sec and reload.',
  },
} as const;

export type EmptyCopyKey = keyof typeof EMPTY_COPY;

export interface EmptyStateAction {
  label: string;           // a verb first, for example "Write a task"
  onClick?: () => void;
  href?: string;           // a link instead of a button, for example '#/tasks'
  tone?: Tone;             // defaults to neutral; 'you' only when it is the page's one main action
}

export interface EmptyStateProps {
  title?: ReactNode;       // one short line in the voice rule
  body?: ReactNode;        // one or two plain sentences: what lives here and what fills it
  icon?: ReactNode;        // a lucide icon, decorative (hidden from screen readers)
  action?: EmptyStateAction;
  size?: 'page' | 'inline';
  framed?: boolean;
  label?: string;          // aria-label when it is the page's lone section
  className?: string;
}

export function EmptyState({ title, body, icon, action, size = 'page', framed, label, className }: EmptyStateProps) {
  const fallback = title == null;
  const head = fallback ? EMPTY_COPY.default.title : title;
  const text = fallback && body == null ? EMPTY_COPY.default.body : body;
  const inner = (
    <>
      {icon != null && <span className="kit-empty__icon" aria-hidden>{icon}</span>}
      <p className="kit-empty__title">{head}</p>
      {text != null && <p className="kit-empty__body">{text}</p>}
      {action && (
        <div className="kit-empty__action">
          <Button size="sm" tone={action.tone ?? 'neutral'} href={action.href} onClick={action.onClick}>{action.label}</Button>
        </div>
      )}
    </>
  );
  if (size === 'inline') return <div className={clsx('kit-empty kit-empty--inline', className)}>{inner}</div>;
  return (
    <LoneSection as={label ? 'section' : 'div'} label={label} align="center" className={clsx('kit-empty', framed && 'glass', className)}>
      {inner}
    </LoneSection>
  );
}
