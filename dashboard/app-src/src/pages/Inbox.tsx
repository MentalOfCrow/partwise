// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Needs you (#/inbox): only the user's decisions, most urgent first, one card
// each (ItemCard), and one count everywhere: the title reads useCounts.needsYou, never the list. No filter chips. The
// rows are the newest answer's only (useNeedsYou, lib/needsyou.ts), so an item answered anywhere leaves within seconds.
// Phone and desktop: one column, at most 760 px, centred, with "Oldest waiting" under the title.
// Keys: J K (or the arrows) move, A approves, D denies, R goes to the answer box (Enter sends, Esc leaves it), L puts
// the card off until later (it moves to the end, marked Later; the count stays). Only the keys the selected card
// takes (model.ts cardKeys: A and D where it shows Approve or Deny, R on a question, J K with 2 or more cards); the
// legend under the cards lists exactly those and the handler takes no other. #/inbox/<id> opens on that card.
// The page calls the view model's actions itself: reply, approve and deny on the cards.
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as inboxVm from '@lib/vm/inbox.js';
import { Button } from '../components/Button';
import { EmptyState, EMPTY_COPY } from '../components/kit/EmptyState';
import { Skeleton } from '../components/ui';
import { useCounts } from '../lib/counts';
import { useNeedsYou } from '../lib/needsyou';
import { ItemCard, type ItemState } from './inbox/ItemCard';
import {
  KEY_WORDS, KIND_WORDS, SLOW_MS, VERBS, cardKeys, goneText, leftText, toastFor, typing, waitedText, withLater,
  type ActResult, type How, type InboxItem,
} from './inbox/model';

const LATER_KEY = 'hq-needs-you-later';
const noLift = async (): Promise<ActResult> => ({ ok: false, status: null, message: 'Lift it on the Guard page' });

function focusItem(key: string) {
  const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`);
  if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
function focusReply(key: string) {
  const el = document.querySelector<HTMLTextAreaElement>(`[data-reply="${CSS.escape(key)}"]`);
  if (el) { el.focus(); el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
const readLater = (): string[] => { try { const v = JSON.parse(localStorage.getItem(LATER_KEY) || '[]'); return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []; } catch { return []; } };
const saveLater = (keys: string[]) => { try { localStorage.setItem(LATER_KEY, JSON.stringify(keys)); } catch { /* private window */ } };

// the clock "Oldest waiting" reads
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(t); }, [ms]);
  return now;
}
interface Toast { text: string; undo?: () => void; n: number }

export default function Inbox({ id }: { id?: string }) {
  const counts = useCounts();
  const view = useNeedsYou();
  const qc = useQueryClient();
  const now = useNow(30000);
  const [hidden, setHidden] = useState<Record<string, true>>({});
  const [later, setLater] = useState<string[]>(readLater);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [st, setSt] = useState<Record<string, ItemState>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [live, setLive] = useState('');
  const [gone, setGone] = useState<string | null>(null);
  const answered = useRef(new Set<string>());
  const seq = useRef<Record<string, number>>({});
  const lastSel = useRef<{ key: string; index: number; item: InboxItem } | null>(null);
  const picked = useRef(false);

  const loaded = !!view.loadedAt;
  const ready = view.status === 'ready';
  const cards = useMemo(() => withLater(view.cards.filter((it) => !hidden[it.key]), later), [view.cards, hidden, later]);
  const sel = cards.find((x) => x.key === selKey) || cards[0] || null;
  // the keys the selected card takes, for the legend and the key handler alike
  const keys = cardKeys(sel, cards.length > 1);
  const keysSig = cards.map((x) => x.key).join('|');
  const stale = view.stale;

  const patch = useCallback((key: string, p: ItemState) => setSt((s) => ({ ...s, [key]: { ...s[key], ...p } })), []);
  const showToast = useCallback((text: string, undo?: () => void) => setToast((t) => ({ text, undo, n: (t?.n || 0) + 1 })), []);
  const select = useCallback((key: string) => { setSelKey(key); setGone(null); }, []);
  const putOff = useCallback((keys: string[]) => { setLater(keys); saveLater(keys); }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 6000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => { if (!gone) return; const t = setTimeout(() => setGone(null), 10000); return () => clearTimeout(t); }, [gone]);
  // a card that left drops out of the Later list too
  useEffect(() => {
    if (!ready) return;
    const keep = later.filter((k) => view.cards.some((c) => c.key === k));
    if (keep.length !== later.length) putOff(keep);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysSig, ready]);

  // When the open card leaves: after our own answer the next one takes focus; when it left on its own (answered
  // elsewhere, the part moved on) the page says so in one line.
  useEffect(() => {
    const was = lastSel.current;
    if (!ready || !was || cards.some((x) => x.key === was.key)) return;
    const next = cards[Math.min(was.index, cards.length - 1)] || null;
    setSelKey(next ? next.key : null);
    if (!answered.current.has(was.key) && !hidden[was.key]) {
      const g = goneText(was.item);
      setGone(g);
      setLive(`${g} ${leftText(cards.length)}.`);
    }
    const a = document.activeElement;
    if (next && (!a || a === document.body)) queueMicrotask(() => focusItem(next.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysSig, ready]);
  useEffect(() => { lastSel.current = sel ? { key: sel.key, index: cards.indexOf(sel), item: sel } : null; });

  // #/inbox/<id> opens on that card (a row id, a card key or a task id)
  useEffect(() => {
    if (picked.current || !id || !loaded) return;
    picked.current = true;
    const hit = cards.find((x) => x.key === id || x.id === id || x.task === id);
    if (hit) { setSelKey(hit.key); queueMicrotask(() => focusItem(hit.key)); }
  }, [id, loaded, cards]);

  // Flow 01: the pressed button shows it is sending; after 2 s with no answer a line offers Try again. When HQ takes
  // the answer the card leaves at once (the view model drops it until an answer without it confirms); a 404 or 409
  // means it was not waiting any more.
  const answer = useCallback(async (it: InboxItem, how: How, text = '') => {
    const mine = (seq.current[it.key] = (seq.current[it.key] || 0) + 1);
    patch(it.key, { sending: how, error: null, expired: null, slow: null, sent: null });
    setGone(null);
    let done = false;
    const timer = setTimeout(() => { if (!done && seq.current[it.key] === mine) patch(it.key, { slow: { how, text } }); }, SLOW_MS);
    const r: ActResult = await (how === 'reply' ? inboxVm.reply(it.id, text) : how === 'approve' ? inboxVm.approve(it.id) : inboxVm.deny(it.id));
    done = true;
    clearTimeout(timer);
    if (seq.current[it.key] !== mine) return;
    if (r.ok) {
      answered.current.add(it.key);
      qc.invalidateQueries({ queryKey: ['overview'] });
      showToast(toastFor(it, how));
      if (how === 'reply') setDrafts((d) => ({ ...d, [it.key]: '' }));
      patch(it.key, { sending: null, slow: null, sent: null });
      setLive(`${VERBS[how]}.`);
    } else {
      const expired = r.status === 404 || r.status === 409;
      patch(it.key, { sending: null, slow: null, expired: expired ? r.message || 'it is not waiting' : null, error: expired ? null : r.message });
    }
  }, [patch, qc, showToast]);

  const dismiss = useCallback((it: InboxItem) => {
    const i = cards.findIndex((x) => x.key === it.key);
    const rest = cards.filter((x) => x.key !== it.key);
    const next = rest[Math.min(i, rest.length - 1)] || null;
    setHidden((h) => ({ ...h, [it.key]: true }));
    setSelKey(next ? next.key : null);
    setLive(`Dismissed, ${leftText(rest.length)}`);
    if (next) queueMicrotask(() => focusItem(next.key));
  }, [cards]);

  // L or a swipe left: the card goes to the end, marked Later; Undo brings it back where it was.
  const putLater = useCallback((key: string) => {
    if (later.includes(key)) {
      putOff(later.filter((k) => k !== key));
      setSelKey(key);
      queueMicrotask(() => focusItem(key));
      return;
    }
    if (cards.length < 2) { showToast('That is the last one.'); return; }
    const before = later;
    const nextLater = [...later.filter((k) => k !== key), key];
    putOff(nextLater);
    if (sel && sel.key === key) {
      const i = cards.findIndex((x) => x.key === key);
      const rest = withLater(view.cards.filter((it) => !hidden[it.key]), nextLater);
      const next = rest[Math.min(i, rest.length - 1)];
      if (next) { setSelKey(next.key); setLive(`Moved to later, ${KIND_WORDS[next.kind] || 'the next card'} is open.`); queueMicrotask(() => focusItem(next.key)); }
    }
    showToast('Moved to later.', () => { putOff(before); setSelKey(key); queueMicrotask(() => focusItem(key)); });
  }, [later, cards, sel, view.cards, hidden, showToast, putOff]);

  const move = useCallback((step: number) => {
    if (!cards.length) return;
    const i = Math.max(0, cards.findIndex((x) => sel && x.key === sel.key));
    const next = cards[Math.min(cards.length - 1, Math.max(0, i + step))];
    select(next.key);
    focusItem(next.key);
  }, [cards, sel, select]);

  // the keyboard (never while typing, never over a dialog, Shift P stays the kill switch)
  const kb = useRef({ sel, st, keys, move, answer, putLater });
  kb.current = { sel, st, keys, move, answer, putLater };
  useEffect(() => {
    const on = (ev: KeyboardEvent) => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented || typing(ev.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
      if (ev.shiftKey && k === 'p') return;
      const { sel: cur, st: s, keys: takes, move: mv, answer: ans, putLater: pl } = kb.current;
      const free = !!cur && !s[cur.key]?.sending;
      const onItem = (ev.target as HTMLElement | null)?.dataset?.item != null;
      switch (k) {
        case 'j': case 'ArrowDown': if (takes.includes('move')) { ev.preventDefault(); mv(1); } break;
        case 'k': case 'ArrowUp': if (takes.includes('move')) { ev.preventDefault(); mv(-1); } break;
        case 'a': if (free && cur && takes.includes('approve')) { ev.preventDefault(); ans(cur, 'approve'); } break;
        case 'd': if (free && cur && takes.includes('deny')) { ev.preventDefault(); ans(cur, 'deny'); } break;
        case 'l': if (cur && takes.includes('later')) { ev.preventDefault(); pl(cur.key); } break;
        case 'r': if (cur && takes.includes('answer')) { ev.preventDefault(); focusReply(cur.key); } break;
        case 'Enter': if (onItem && cur && takes.includes('answer')) { ev.preventDefault(); focusReply(cur.key); } break;
        default:
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const waited = cards.length ? waitedText(view.oldestWaitingAt, now) : '';
  const empty = loaded && !cards.length && !stale.reconnecting;
  let idx = 0;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[760px] space-y-group pb-16">
      <header>
        <h1 className="flex items-baseline gap-stack text-ramp-xl font-semibold tracking-tight text-text">
          <span>Needs you</span>
          <span className="font-mono tabular">{counts.needsYou}</span>
          {stale.stale && !stale.reconnecting && <span className="ml-auto font-mono text-ramp-xs font-normal tracking-normal text-text3">{stale.text}</span>}
        </h1>
        {waited && <p className="mt-1 text-ramp-sm text-text3">Oldest waiting {waited}</p>}
      </header>

      {view.status === 'error' && !loaded && (
        <div role="alert" className="flex flex-wrap items-center gap-inline text-ramp-base text-bad">
          <span>Needs you did not load: {view.error?.message || 'request failed'}.</span>
          <Button size="sm" icon={<RotateCw />} onClick={() => qc.invalidateQueries({ queryKey: ['needs-you'] })}>Try again</Button>
        </div>
      )}
      {gone && <div role="status" className="fade-in text-ramp-base text-text2">{gone}</div>}

      {!loaded && view.status !== 'error' && (
        <div className="space-y-group" aria-busy>
          {[0, 1].map((i) => (
            <div key={i} className="glass space-y-stack p-4 lg:p-5"><Skeleton className="h-4 w-40" /><Skeleton className="h-5 w-3/4" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-11 w-full" /></div>
          ))}
        </div>
      )}

      {stale.reconnecting && <div role="status" className="glass p-4 text-ramp-base text-text3 lg:p-5">{stale.text}</div>}

      {/* nothing waits: the kit EmptyState in the column's card (start-aligned on phones, centred from 640 px) */}
      {empty && (
        <div className="glass rise">
          <EmptyState label="Needs you" title={EMPTY_COPY.needsYou.title} body={EMPTY_COPY.needsYou.body} />
        </div>
      )}

      {loaded && cards.length > 0 && !stale.reconnecting && (
        <div className="space-y-group transition-opacity" role="list" aria-label="Needs you" style={stale.stale ? { opacity: 'var(--stale)' } : undefined}>
          {cards.map((it) => (
            <div role="listitem" key={it.key}>
              <ItemCard
                it={it}
                i={idx++}
                selected={!!sel && sel.key === it.key}
                later={!!it.later}
                st={st[it.key] || {}}
                draft={drafts[it.key] || ''}
                onDraft={(t) => setDrafts((d) => ({ ...d, [it.key]: t }))}
                onSelect={() => { if (selKey !== it.key) select(it.key); }}
                onAnswer={(how, text) => answer(it, how, text)}
                onRetry={() => { const s = st[it.key]?.slow; if (s) answer(it, s.how, s.text); }}
                onDismiss={() => dismiss(it)}
                onLater={() => putLater(it.key)}
                onLift={noLift}
                onLeaveReply={() => { select(it.key); focusItem(it.key); }}
              />
            </div>
          ))}
        </div>
      )}

      {cards.length > 0 && (
        <p className="hidden flex-wrap gap-group text-ramp-xs text-text3 sm:flex" aria-label="Keys for the selected card">
          {keys.map((key) => { const [k, t] = KEY_WORDS[key]; return <span key={key} className="inline-flex items-center gap-1.5"><kbd className="rounded border border-line2 px-1.5 font-mono text-ramp-2xs">{k}</kbd>{t}</span>; })}
        </p>
      )}
      {cards.length > 1 && <p className="text-ramp-xs text-text3 sm:hidden">Swipe a card left, or tap Later, to put it off until later.</p>}

      <p className="sr-only" role="status" aria-live="polite">{live}</p>

      {toast && (
        <div key={toast.n} role="status" className="glass fade-in fixed inset-x-4 bottom-5 z-30 mx-auto flex max-w-md items-center gap-stack px-4 py-3 text-ramp-base text-text shadow-[var(--shadow)]">
          <span className="flex-1">{toast.text}</span>
          {toast.undo && <Button size="sm" icon={<Undo2 />} onClick={() => { toast.undo?.(); setToast(null); }}>Undo</Button>}
        </div>
      )}
    </div>
  );
}
