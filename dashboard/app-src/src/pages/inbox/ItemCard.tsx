// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One Needs you card: the glyph, what the
// card is in plain words with the asked time on the right ("Later · 09:20" once put off), one question (at most 140
// characters on 2 lines; the rest only in Details), the actions row (Actions), the answer box under it (AnswerBox) and a
// small Details link that opens everything else in a sheet (Details). Nothing else on the card: no kind chips, ids,
// paths, commands, logs, Markdown, context grid or Parked chips.
// The question names the project first ("My App web: which build do I test?"), the head line says what the card is
// (kindWord: Question from <seat>, Decision, ...; Stuck only for a part that waited past its limit, never a decision),
// and every card has its real buttons (Actions, cardButtons in model.ts). The buttons the view model does not carry
// (Dismiss, Ask a seat to fix, Cancel task) are sent from here (lib/needsyou.ts cardAct): busy on the pressed button,
// one short line after, the list read again.
// The page (Inbox.tsx) owns sending, toasts and taking an answered card away: the card shows the pressed button busy
// and one short line for slow (Try again), expired (Dismiss) and error; HQ's own words for the last two (they can name
// a part or a path) are in Details.
// Keys and gestures: the root keeps data-item, its tabIndex and select on focus (J and K), the page's R and Enter focus
// the answer box's [data-reply], and a swipe left only puts the card off until later, it never answers.
// A part waiting on paused parts has Lift (a link to the Guard page) and Cancel task: Cancel task opens the Task
// page's confirm (tasks/CancelSheet.tsx, "Cancel this task?") and only its Yes, cancel it sends (lib/needsyou.ts
// cardAct cancel-task); the sheet stays open with HQ's answer when it fails, and closes once the task is cancelled.
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { RotateCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/kit/Glyph';
import { cardAct, refreshNeedsYou, type CardResult } from '../../lib/needsyou';
import { CancelSheet } from '../tasks/CancelSheet';
import { Actions, offers } from './Actions';
import { AnswerBox } from './AnswerBox';
import { Details } from './Details';
import { SWIPE_PX, kindWord, questionOf, type ActResult, type CardAct, type How, type InboxItem } from './model';

export interface ItemState {
  sending?: How | null;
  slow?: { how: How; text: string } | null;
  expired?: string | null;
  error?: string | null;
  sent?: string | null;
}

interface Props {
  it: InboxItem;
  i: number;
  selected: boolean;
  later: boolean;
  st: ItemState;
  draft: string;
  onDraft: (text: string) => void;
  onSelect: () => void;
  onAnswer: (how: How, text?: string) => void;
  onRetry: () => void;
  onDismiss: () => void;
  onLater: () => void;
  // accepted and ignored: guard pauses are lifted on the Guard page
  onLift?: () => Promise<ActResult>;
  onLeaveReply: () => void;
}

// the one plain line: the view model clips it to 140 characters already, the card holds to it whatever it gets
const LINE_MAX = 140;
const clip = (s: string) => (s.length <= LINE_MAX ? s : `${s.slice(0, LINE_MAX - 3).replace(/\s+\S*$/, '')}...`);
// The card on the kit's spacing roles and type ramp: the head line (what it is, when) in the ramp's sm and xs, the
// question in md, one stack (12 px) between the blocks and these one-line answers
const LINE = 'mt-stack flex min-w-0 items-center gap-inline text-ramp-sm';
// what the card is, in the head line: a question names the seat that asks
const headOf = (it: InboxItem) => (it.kind === 'question' && it.seat ? 'Question from' : kindWord(it));

export function ItemCard(p: Props) {
  const { it, st, selected } = p;
  const qc = useQueryClient();
  const [answering, setAnswering] = useState(() => !!p.draft);
  const [details, setDetails] = useState(false);
  // the option a reply on its way came from (null: the answer box or a key)
  const [via, setVia] = useState<string | null>(null);
  // a button this card sends itself (on its way), and the last answer
  const [acting, setActing] = useState<CardAct | null>(null);
  const [done, setDone] = useState<CardResult | null>(null);
  // the Cancel task confirm is open
  const [cancelling, setCancelling] = useState(false);
  const reply = useRef<HTMLTextAreaElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const sending = st.sending || null;
  const boxBusy = (sending === 'reply' && via == null) || acting === 'answer';
  const line = clip(questionOf(it) || kindWord(it));
  const kind = kindWord(it);
  const replyId = `reply-${it.key}`;
  const offer = offers(it);
  const takesAnswer = offer.answer;
  const cancelable = !!it.task && offer.buttons.some((b) => b.act === 'cancel-task');

  const openBox = () => {
    if (answering) { setAnswering(false); return; }
    setAnswering(true);
    reply.current?.focus();
  };
  const act = async (a: CardAct, text = '') => {
    setActing(a);
    setDone(null);
    const r = await cardAct(it, a, { text });
    setActing(null);
    setDone(r);
    if (r.ok) { if (a === 'answer') { p.onDraft(''); setAnswering(false); } if (a === 'cancel-task') setCancelling(false); refreshNeedsYou(qc); }
  };
  // a card button: Cancel task only opens its confirm (the confirm's Yes sends it), every other one acts
  const onAct = (a: CardAct) => {
    if (a === 'cancel-task') { setDone(null); setCancelling(true); return; }
    void act(a);
  };

  return (
    <>
      <article
        data-item={it.key}
        data-kind={it.kind}
        tabIndex={selected ? 0 : -1}
        aria-current={selected || undefined}
        aria-label={`${kind}${it.seat ? ` from ${it.seat}` : ''}: ${line}`}
        onClick={p.onSelect}
        onFocus={(e) => { if (e.target === e.currentTarget) p.onSelect(); }}
        // phone: swipe left only puts the item off until later, it never answers
        onPointerDown={(e) => { const t = e.target as HTMLElement; start.current = e.pointerType === 'mouse' || t.closest('button, a, textarea, input') ? null : { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => {
          const s = start.current; start.current = null;
          if (!s) return;
          const dx = e.clientX - s.x; const dy = e.clientY - s.y;
          if (dx < -SWIPE_PX && Math.abs(dy) < Math.abs(dx) / 2) p.onLater();
        }}
        onPointerCancel={() => { start.current = null; }}
        className={clsx('glass is-needs rise relative scroll-mt-24 touch-pan-y touch-pinch-zoom p-4 outline-none transition-shadow lg:p-5',
          selected && 'shadow-[0_0_0_2px_var(--youbd)]')}
        style={{ animationDelay: `${Math.min(p.i, 8) * 30}ms` }}
      >
        <div className="flex min-w-0 items-center gap-inline">
          <Glyph state="needs" className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-ramp-sm text-text3">
            {headOf(it)}{it.kind === 'question' && it.seat && <> <span className="font-mono text-text2">{it.seat}</span></>}
          </span>
          <span className="shrink-0 font-mono text-ramp-xs tabular text-text3">{[p.later && 'Later', it.askedText].filter(Boolean).join(' · ')}</span>
        </div>

        <p className="mt-inline line-clamp-2 break-words text-ramp-md text-text">{line}</p>


        <Actions
          className="mt-stack"
          it={it}
          selected={selected}
          later={p.later}
          sending={sending}
          via={via}
          answering={answering}
          replyId={replyId}
          acting={acting}
          onAnswer={(how) => p.onAnswer(how)}
          onOption={(o) => { setVia(o); p.onAnswer('reply', o); }}
          onAnswerBox={openBox}
          onLater={p.onLater}
          onAct={onAct}
        />

        {takesAnswer && (
          <AnswerBox
            it={it}
            id={replyId}
            open={answering}
            busy={boxBusy}
            wait={(!!sending || !!acting) && !boxBusy}
            draft={p.draft}
            inputRef={reply}
            onDraft={p.onDraft}
            onOpen={() => setAnswering(true)}
            onClose={() => { setAnswering(false); p.onLeaveReply(); }}
            onSend={(text) => { setVia(null); p.onAnswer('reply', text); }}
            onSelect={p.onSelect}
          />
        )}

        {done && <p role={done.ok ? 'status' : 'alert'} className={clsx(LINE, done.ok ? 'text-ok' : 'text-bad')}><span className="min-w-0">{done.ok ? done.message : `Not done: ${done.message}`}</span></p>}
        {st.slow && (
          <div role="alert" className={clsx(LINE, 'text-text2')}>
            <span className="min-w-0 flex-1 truncate">No answer from Partwise after 2 s.</span>
            <Button size="sm" icon={<RotateCw />} onClick={(e) => { e.stopPropagation(); p.onRetry(); }}>Try again</Button>
          </div>
        )}
        {st.expired && (
          <div role="alert" className={clsx(LINE, 'text-text2')}>
            <span className="min-w-0 flex-1 truncate">This no longer waits for you.</span>
            <Button size="sm" onClick={(e) => { e.stopPropagation(); p.onDismiss(); }}>Dismiss</Button>
          </div>
        )}
        {st.error && <p role="alert" className={clsx(LINE, 'text-bad')}><span className="min-w-0 truncate">Could not send, Details says why.</span></p>}
        {st.sent && <p className={clsx(LINE, 'text-ok')}><span className="min-w-0 truncate">{st.sent}, Partwise has not moved on yet.</span></p>}

        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setDetails(true)}
          className="-mb-1.5 -ml-1 mt-1.5 inline-flex min-h-8 items-center rounded-[var(--radius-btn-s)] px-1 text-ramp-sm text-you underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--you)] pointer-coarse:-mb-3 pointer-coarse:min-h-11"
        >
          Details
        </button>
      </article>
      <Details it={it} open={details} onOpenChange={setDetails} lastTry={st.error || st.expired || (done && !done.ok ? done.message : null) || null} />
      {cancelable && (
        <CancelSheet title={it.partTitle || ''} open={cancelling} busy={acting === 'cancel-task'} error={done && !done.ok ? done.message : ''}
          onOpenChange={(o) => { if (acting !== 'cancel-task') setCancelling(o); }} onConfirm={() => { void act('cancel-task'); }} />
      )}
    </>
  );
}
