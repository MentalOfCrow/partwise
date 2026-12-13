// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { CornerDownLeft } from 'lucide-react';
import { useEffect, useRef, type RefObject } from 'react';
import { seatColor, tint } from '../../lib/colors';
import { ActLine, FirstTag, plural, postNote, useAct, type Detail, type Message } from './shared';

// The thread (questions, replies, notes, critic lines, decisions) and the note box: Enter adds the
// note, Shift Enter adds a line. A note goes to the seats on the task.
export function Thread({ t, note, setNote, noteRef }: { t: Detail; note: string; setNote: (s: string) => void; noteRef: RefObject<HTMLTextAreaElement | null> }) {
  const msgs = Array.isArray(t.thread) ? t.thread : [];
  const act = useAct();
  const key = `note:${t.id}`;
  const busy = act.busy(key);
  const scroller = useRef<HTMLDivElement>(null);

  // keep the newest line in view when one arrives, unless the reader has scrolled up
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 260;
    if (near || msgs.length <= 1) el.scrollTop = el.scrollHeight;
  }, [msgs.length]);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, []);

  const send = async () => {
    const text = note.trim();
    if (!text || busy) return;
    const r = await act.run(key, () => postNote(t.id, text));
    if (r.ok) setNote('');
  };

  return (
    <aside className="glass flex min-h-[420px] flex-col overflow-hidden lg:sticky lg:top-20 lg:max-h-[calc(100vh-7rem)] lg:self-start">
      <div className="flex items-center gap-2.5 border-b border-line px-5 py-3.5">
        <h2 className="text-[15px] font-semibold tracking-tight text-text">Thread</h2>
        <span className="font-mono text-[12px] text-text3">{plural(msgs.length, 'message')}</span>
        {t.firstPriority && <FirstTag />}
      </div>
      <div ref={scroller} className="flex-1 overflow-y-auto px-5 py-4">
        {!msgs.length ? <p className="py-10 text-center text-[13.5px] text-text3">No messages yet.</p> : (
          <ol className="space-y-4">{msgs.map((m, i) => <Line key={i} m={m} />)}</ol>
        )}
      </div>
      <div className="border-t border-line p-4">
        <label htmlFor="task-note" className="sr-only">Add a note</label>
        <div className="flex items-end gap-2 rounded-xl border border-line bg-bg2/60 p-2 transition-colors focus-within:border-line2">
          <textarea id="task-note" ref={noteRef} rows={2} value={note} placeholder="Message the run slots on this task" aria-describedby="task-note-keys"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            className="max-h-40 min-h-[40px] min-w-0 flex-1 resize-y bg-transparent px-1.5 py-1 text-base text-text sm:text-[13.5px] outline-none placeholder:text-text3" />
          <button type="button" aria-label="Add note" title="Add note" disabled={!note.trim() || busy} onClick={send}
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg border sm:size-8 pointer-coarse:min-h-[var(--hit-min)] pointer-coarse:min-w-[var(--hit-min)] border-line2 text-text2 transition-colors hover:bg-card2 hover:text-text disabled:opacity-40 disabled:hover:bg-transparent">
            {busy ? <span className="size-3 animate-spin rounded-full border-2 border-text3 border-t-transparent" /> : <CornerDownLeft className="size-4" />}
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <span id="task-note-keys" className="text-[11.5px] text-text3">Enter adds the note, Shift Enter adds a line.</span>
          <ActLine s={act.st[key]} />
        </div>
      </div>
    </aside>
  );
}

// the brief's own message (vm/tasks.js threadOf marks it brief) is one plain line, 'Brief sent: <plain title>';
// the brief text stays behind Read the brief and in Details.
function Line({ m }: { m: Message }) {
  const brief = !!(m as Message & { brief?: boolean }).brief;
  const you = m.who === 'You';
  const c = m.isSeat ? seatColor(m.from) : null;
  return (
    <li className="fade-in flex gap-3">
      <span aria-hidden className={clsx('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] font-medium', you ? 'border-you/40 bg-youbg text-you' : !c && 'border-line2 bg-card2 text-text2')}
        style={c ? { color: c, borderColor: tint(c, 45), background: tint(c, 12) } : undefined}>
        {you ? 'You' : m.initials || '-'}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className={clsx('text-[13px] font-medium', m.isSeat && 'font-mono text-[12px]')} style={c ? { color: c } : undefined}>{m.who || m.from || '-'}</span>
          {m.tag && <span className={clsx('rounded-md border px-1.5 text-[10.5px]', m.tag === 'Decision' || m.tag === 'Question' ? 'border-warnbd bg-warnbg text-warn' : 'border-line text-text3')}>{m.tag}</span>}
          {m.part != null && <span className="font-mono text-[11px] text-text3">part {m.part}</span>}
          <span className="ml-auto font-mono text-[11px] text-text3 tabular" title={m.atIn || undefined}>{m.atText || '-'}</span>
        </div>
        {brief
          ? <p className="mt-1 truncate text-[13px] leading-relaxed text-text2" title={m.text}>{m.text || 'Brief sent'}</p>
          : <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text2">{m.text || '-'}</p>}
      </div>
    </li>
  );
}
