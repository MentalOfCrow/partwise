// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The answer box of a Needs you card: Answer opens it inline
// under the card's actions. The field stays mounted on every card that takes an answer, visually collapsed until Answer
// is tapped or the field gets focus, so the page's R and Enter keys can always focus [data-reply="<key>"] (that opens
// it). 16 px text, Send, Enter sends the draft (onAnswer('reply', text) through the card), Shift Enter adds a line, Esc
// closes it and hands the keys back to the card (onLeaveReply). The draft lives in the page (draft, onDraft), so it
// survives the box closing; a card that still has a draft opens with the box open.
// The field's text is 16 px on phones (index.css) and the ramp's md (15 px) from 640 px.
import clsx from 'clsx';
import { LoaderCircle, Send } from 'lucide-react';
import { useEffect, useRef, type RefObject } from 'react';
import { Button } from '../../components/Button';
import { BUSY_WORDS } from './Actions';
import type { InboxItem } from './model';

interface Props {
  it: InboxItem;
  id: string;
  open: boolean;
  busy: boolean;             // this box's answer is on its way
  wait: boolean;             // another answer of the card is on its way
  draft: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onDraft: (text: string) => void;
  onOpen: () => void;        // the field got focus (Answer, R, Enter or Tab)
  onClose: () => void;       // Esc
  onSend: (text: string) => void;
  onSelect: () => void;
}

export function AnswerBox({ it, id, open, busy, wait, draft, inputRef, onDraft, onOpen, onClose, onSend, onSelect }: Props) {
  const text = draft.trim();
  const send = () => { if (text && !busy && !wait) onSend(text); };
  // when it opens (not when a card mounts with it open), the whole box comes into view: the page scrolled to the
  // collapsed field
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current) inputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    was.current = open;
  }, [open, inputRef]);

  return (
    <div className={clsx(open ? 'mt-stack' : 'sr-only')} onClick={(e) => e.stopPropagation()}>
      <div className="flex items-end gap-inline">
        <label className="sr-only" htmlFor={id}>{it.seat ? `Answer for ${it.seat}` : 'Answer'}</label>
        <textarea
          id={id}
          ref={inputRef}
          data-reply={it.key}
          rows={2}
          value={draft}
          tabIndex={open ? undefined : -1}
          aria-keyshortcuts="R"
          enterKeyHint="send"
          placeholder={it.seat ? `Type an answer for ${it.seat}` : 'Type an answer'}
          onFocus={() => { onSelect(); if (!open) onOpen(); }}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
          }}
          className="min-h-11 min-w-0 flex-1 resize-y rounded-[var(--radius-card)] border border-line2 bg-bg2 px-3 py-2 text-ramp-md text-text outline-none transition-shadow placeholder:text-text3 focus:shadow-[0_0_0_3px_var(--youbg)]"
        />
        {open && (
          <Button
            type="button"
            tone="you"
            icon={busy ? <LoaderCircle className="kit-spin" aria-hidden /> : <Send />}
            disabled={!busy && (wait || !text)}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            className={clsx('h-11! min-w-28 shrink-0 px-3!', busy && 'hq-btn--busy')}
            onClick={busy ? undefined : send}
          >
            {busy ? BUSY_WORDS.reply : 'Send'}
          </Button>
        )}
      </div>
      {open && <p className="mt-1.5 hidden text-ramp-xs text-text3 lg:pointer-fine:block">Enter sends · Shift Enter adds a line · Esc closes</p>}
    </div>
  );
}
