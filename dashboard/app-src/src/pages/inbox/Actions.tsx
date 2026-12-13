// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The actions row of a Needs you card: one tap each, never a note
// prompt. Buttons are 44 px tall and share one row in equal widths (2 by 2 on a 360 px phone), so the row never pushes the
// card past its first screen at 375x812. Approve and Deny show where canDecide (model.ts) says the card takes them and
// answer at once. A card's options replace them and each answers in one tap (a reply with the option's words); with
// more than 2 options, or a label too long for a quarter of the row, the options take their own equal-width row above
// Answer and Later (long labels wrap, at most 3 lines, the full words in the title and in Details). Answer (a question,
// or a row whose actions offer it) opens the answer box (AnswerBox); Later puts the card off (Back on a card put off).
// No card without a real action (Later alone is never enough): the buttons are
// cardButtons (model.ts), the real choices of each kind: a question's options, Approve, Deny and Answer; stuck or
// failed work Ask a seat to fix and Dismiss. Approve, Deny, Answer and the options go through the page; the others
// through onAct (ItemCard sends them, lib/needsyou.ts cardAct).
// A part waiting on parts the guard paused has Lift, a link to the Guard page (where each pause is lifted with
// its reason in view), and Cancel task, which ItemCard asks about first in the Task page's confirm.
// While an answer is on its way the pressed button shows it ("Approving..."; in a cell too narrow for the word, the
// spinner alone, the word still read out) and the others wait. Each button sits in its own @container cell, so the
// icon, the busy word and the key hint come and go with the cell's width. The key hints (A, D, R, L) show only on the
// selected card on desktop, in a row that has room for them.
import clsx from 'clsx';
import { ArrowUpRight, Check, Clock, LoaderCircle, MessageSquare, Undo2, Wrench, X } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Button, type Tone } from '../../components/Button';
import { canDecide, cardButtons, placeOf, type CardAct, type CardButton, type How, type InboxItem } from './model';

// an option label longer than this does not fit a quarter of the row at 375 px in 3 lines
const SHORT = 18;
export const BUSY_WORDS: Record<How, string> = { approve: 'Approving...', deny: 'Denying...', reply: 'Sending...' };
// the busy word of a button ItemCard sends itself
const ACT_BUSY: Partial<Record<CardAct, string>> = { dismiss: 'Saving...', fix: 'Asking...', 'cancel-task': 'Cancelling...' };
// the links of a card: Open task, and Lift (the Guard page)
const LINKS = new Set<CardAct>(['open', 'lift']);

// What a card offers (docs/api/needs-you.md "Actions"), from its buttons (cardButtons, model.ts)
export function offers(it: InboxItem) {
  const buttons = cardButtons(it);
  const has = (act: CardAct) => buttons.some((b) => b.act === act);
  const options = buttons.filter((b) => b.act === 'option').map((b) => b.option || b.label);
  const approve = has('approve') && !options.length && canDecide(it, 'approve');
  const deny = has('deny') && !options.length && canDecide(it, 'deny');
  const answer = it.kind === 'question' || has('answer');
  const place = !approve && !deny && !answer ? placeOf(it) : null;
  return { options, approve, deny, answer, place, buttons };
}

// 44 px tall on every pointer, the cell's full width, tight sides so four fit at 375 px
const BTN = 'w-full h-11! gap-1.5! px-1.5!';
// an option: wraps (hq-btn--wrap), centred, at least 44 px
const OPT = 'hq-btn--wrap w-full min-h-11! gap-1.5! px-2! justify-center! text-center!';
// the icon from 7 rem of cell width; narrower cells keep the word only
const icon = (node: ReactNode) => <span className="hidden @min-[7rem]:inline-flex">{node}</span>;
const ICONS: Partial<Record<CardAct, ReactNode>> = {
  approve: <Check />, deny: <X />, answer: <MessageSquare />,
  dismiss: <X />, fix: <Wrench />, open: <ArrowUpRight />,
  lift: <ArrowUpRight />, 'cancel-task': <X />,
};
// One clear primary per card: Approve on a question (its options where it has them), Lift on a part the guard
// holds; Deny, Answer, Cancel task and Later stay neutral
const TONES: Partial<Record<CardAct, Tone>> = { approve: 'ok', fix: 'you', lift: 'you' };

const Kbd = ({ k }: { k: string }) => (
  <kbd className="ml-1 hidden rounded-[var(--radius-kbd)] border border-line2 px-1 font-mono text-ramp-2xs font-medium leading-4 text-text3 lg:pointer-fine:@min-[8rem]:inline-block">{k}</kbd>
);

interface ActProps {
  word: ReactNode;
  icon?: ReactNode;
  tone?: Tone;
  busyWord?: string | null;  // the word while this button's answer is on its way
  busy: boolean;             // this button's answer is on its way
  wait: boolean;             // another answer of the card is on its way
  k?: string;                // its key on the page (A, D, R, L)
  hint?: boolean;            // show the key hint
  wrap?: boolean;            // an option label that may wrap
  title?: string;
  expanded?: boolean;
  controls?: string;
  onClick: () => void;
}

// One equal-width cell and its button
function Act({ word, icon: ic, tone = 'neutral', busyWord, busy, wait, k, hint, wrap, title, expanded, controls, onClick }: ActProps) {
  return (
    <div className="@container min-w-0">
      <Button
        type="button"
        tone={tone}
        icon={busy ? <LoaderCircle className="kit-spin" aria-hidden /> : ic ? icon(ic) : undefined}
        disabled={wait}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        aria-keyshortcuts={k}
        aria-expanded={expanded}
        aria-controls={controls}
        title={title}
        className={clsx(wrap ? OPT : BTN, busy && 'hq-btn--busy')}
        onClick={busy ? undefined : onClick}
      >
        {busy && busyWord ? <span className="@max-[7rem]:sr-only">{busyWord}</span>
          : wrap ? <span className="line-clamp-3">{word}</span>
          : <>{word}{hint && k && <Kbd k={k} />}</>}
      </Button>
    </div>
  );
}

interface Props {
  it: InboxItem;
  selected: boolean;
  later: boolean;
  sending: How | null;
  // the option the reply on its way came from (null: the answer box or a key)
  via: string | null;
  answering: boolean;
  replyId: string;
  // the button ItemCard sends itself that is on its way
  acting?: CardAct | null;
  onAnswer: (how: 'approve' | 'deny') => void;
  onOption: (option: string) => void;
  onAnswerBox: () => void;
  onLater: () => void;
  onAct?: (act: CardAct) => void;
  className?: string;
}

export function Actions({ it, selected, later, sending, via, answering, replyId, acting = null, onAnswer, onOption, onAnswerBox, onLater, onAct, className }: Props) {
  const { options, buttons } = offers(it);
  const ownRow = options.length > 2 || options.some((o) => o.length > SHORT);
  const hint = selected && !sending && !acting;
  const busyOf = (how: How, option?: string) => sending === how && (how !== 'reply' || via === (option ?? null));
  const anyBusy = !!sending || !!acting;
  const waitOf = (busy: boolean) => anyBusy && !busy;

  const option = (o: string) => {
    const busy = busyOf('reply', o);
    return <Act key={`o:${o}`} word={o} tone="you" busyWord={BUSY_WORDS.reply} busy={busy} wait={waitOf(busy)} wrap title={o} onClick={() => onOption(o)} />;
  };
  const cell = (b: CardButton): ReactNode => {
    const { act } = b;
    if (act === 'option') return ownRow ? null : option(b.option || b.label);
    if (act === 'approve' || act === 'deny') {
      const busy = busyOf(act);
      return <Act key={act} word={b.label} icon={ICONS[act]} tone={TONES[act]} busyWord={BUSY_WORDS[act]} busy={busy} wait={waitOf(busy)} k={act === 'approve' ? 'A' : 'D'} hint={hint} onClick={() => onAnswer(act)} />;
    }
    if (act === 'answer') {
      return <Act key="answer" word={b.label} icon={ICONS.answer} busy={false} wait={anyBusy} k="R" hint={hint && it.kind === 'question'} expanded={answering} controls={replyId} onClick={onAnswerBox} />;
    }
    if (act === 'later') {
      return later
        ? <Act key="later" word="Back" icon={<Undo2 />} busy={false} wait={anyBusy} k="L" hint={hint} title="Back into the queue" onClick={onLater} />
        : <Act key="later" word="Later" icon={<Clock />} busy={false} wait={anyBusy} k="L" hint={hint} title="Put off until later" onClick={onLater} />;
    }
    if (LINKS.has(act) && b.href) {
      return (
        <div key={act} className="@container min-w-0">
          <Button href={b.href} tone={TONES[act]} icon={icon(ICONS[act])} className={BTN} title={act === 'lift' ? 'Opens the Guard page: why the guard paused it, and Re-queue part to lift it' : undefined}>{b.label}</Button>
        </div>
      );
    }
    const busy = acting === act;
    const title = act === 'cancel-task' ? 'Stop the whole task: its open parts stop, finished work stays; you confirm first' : undefined;
    return <Act key={act} word={b.label} icon={ICONS[act]} tone={TONES[act]} busyWord={ACT_BUSY[act] || null} busy={busy} wait={waitOf(busy)} title={title} onClick={() => onAct?.(act)} />;
  };
  const cells = buttons.map(cell).filter(Boolean);

  return (
    <div role="group" aria-label="Actions" className={clsx('@container space-y-inline', className)} onClick={(e) => e.stopPropagation()}>
      {ownRow && <div className="grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] gap-inline">{options.map(option)}</div>}
      <div
        className="grid grid-cols-[repeat(var(--cols),minmax(0,1fr))] gap-inline @max-[19rem]:grid-cols-2 @max-[19rem]:[&>:last-child:nth-child(odd)]:col-span-2"
        style={{ '--cols': Math.max(cells.length, 2) } as CSSProperties}
      >
        {cells}
      </div>
    </div>
  );
}
