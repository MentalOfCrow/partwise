// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Shared words, types and helpers for the Needs you page (#/inbox). The view model is dashboard/lib/vm/inbox.js,
// read only through lib/needsyou.ts (useNeedsYou): the user's cards (only the rows the server counts for the user, in
// the order it gives). ItemCard keeps its props through InboxItem.
// No Needs you card without a real action (Later alone is never enough): a card's title is one question, the project
// name first (the server's line, tools/lib/needs-you-plain.mjs); kindWord names the card ("Question", "Decision", ...;
// "Stuck" only for a part that waited past its limit, never a decision); cardButtons gives each kind its real buttons:
// a question Answer (its options, Approve and Deny where it takes them), a decision Approve, Deny and Answer, stuck or
// failed work Ask a seat to fix and Dismiss, any other row Open task. Pure, no imports at run time.
// A part waiting on parts the guard paused (isPauseWait) offers Lift, a link to the Guard page (GUARD_HREF: why the
// guard paused each part, and its Re-queue part), and Cancel task, which asks first in the Task page's confirm
// (ItemCard, tasks/CancelSheet.tsx); cardKeys is the keys a card takes, which the legend under the cards shows and the
// page's key handler obeys (Inbox.tsx).
import type { GlyphState } from '../../components/kit/Glyph';

export interface InboxItem {
  key: string;
  // the server's kinds: question, guard-hold and land-approval; decision, flag, stall, land-held, land-failed and failed
  // rows read the same way when an answer carries them
  kind: string;
  // 'owner' a card, 'ops' a row for main, 'notice' an open flag counted nowhere
  lane?: 'owner' | 'ops' | 'notice';
  // 'comms' for a flag from comms/flags.jsonl (Resolve, Resolve all)
  source?: string | null;
  severity?: string | null;
  pattern?: string;
  id: string;
  task: string | null;
  part: number | null;
  seat: string | null;
  project?: string | null;
  // the one plain line (at most 140 characters); text is the longer one for Details
  title: string;
  text: string;
  blockedAction?: string | null;
  blocked?: { action: string; reason: string }[];
  options?: string[];
  // what the user can tap: approve, deny, answer, later
  actions?: string[];
  partTitle?: string;
  taskText?: string;
  projectName?: string | null;
  partsTotal?: number | null;
  files?: string[];
  rule?: string | null;
  level?: string;
  later?: boolean;
  parked?: string | null;
  defaultTaken?: string | null;
  href?: string | null;
  askedAt?: string | null;
  askedText?: string;
  askedIn?: string;
  // a parked part (parked { since, reason } on its row; partParkedOf in dashboard/lib/vm/inbox.js), or null when it still blocks
  partParked?: { since: string | null; reason: string | null; text: string } | null;
}

// The Parked chip's text: the part's own park ('Parked 21:52', local time); null when it is not parked
export const parkedChip = (it: InboxItem): string | null => it.partParked?.text || null;

// "as of 09:12" once stale, "Reconnecting: last list from 09:12" after 2 minutes
export interface StaleState { stale: boolean; reconnecting: boolean; asOf: string; text: string }

export interface NeedsYouView {
  status: 'loading' | 'ready' | 'error';
  error: { message: string; status: number | null } | null;
  pending: Record<string, { state: 'pending' | 'ok' | 'error'; message: string }>;
  sourceErrors?: Record<string, string>;
  loadedAt: string | null;
  // 'needs-you', 'inbox' (an HQ without the route), null before the first answer
  source: 'needs-you' | 'inbox' | null;
  rev: number | null;
  at: string | null;
  ageMs: number;
  cards: InboxItem[];
  count: number;
  left: { id: string; reason: string; by: string | null; at: string }[];
  oldestWaitingAt: string | null;
  stale: StaleState;
  // every row the page acts on (cards, rows for main, notices); never a number on screen
  items: InboxItem[];
  counts: { question: number; flag: number; decision: number; total: number };
}

export type How = 'approve' | 'deny' | 'reply';
export interface ActResult { ok: boolean; status: number | null; message: string }

// a card of kind stall is a part that waited past its limit: Stuck
export const KIND_WORDS: Record<string, string> = {
  question: 'Question', decision: 'Decision',
  flag: 'Flag', stall: 'Stuck', 'land-held': 'Landing held', 'land-failed': 'Landing failed', failed: 'Failed task',
};
export const RULE_WORDS: Record<string, string> = { browser: 'Browser visit', outsideProject: 'Files outside the project folders' };
export const VERBS: Record<How, string> = { approve: 'Approved', deny: 'Denied', reply: 'Answer sent' };
// after 2 s with no answer from HQ, an inline line offers Try again
export const SLOW_MS = 2000;
export const SWIPE_PX = 64;

export const isComms = (it: InboxItem) => it.kind === 'flag' && it.source === 'comms';
// a guard flag leads with its reason; any other item with its line, the detail under it
export const headline = (it: InboxItem) => (it.kind === 'flag' && !isComms(it) ? it.text || it.title : it.title);
// 'from worker-14' or 'on My App web'
export const fromWords = (it: InboxItem): [string, string] | null => (it.seat ? ['from', it.seat] : it.projectName ? ['on', it.projectName] : null);
export const partWords = (it: InboxItem) => (it.part != null ? `Part ${it.part}${it.partsTotal ? ` of ${it.partsTotal}` : ''}` : null);
export const filesText = (files: string[]) => `${files.slice(0, 2).join(', ')}${files.length > 2 ? `, +${files.length - 2} more` : ''}`;
export const leftText = (n: number) => `${n} left`;

// the question's full text when the title is only its first line; a flag's guard title under its reason
export function detailText(it: InboxItem): string {
  const head = headline(it);
  const text = it.kind === 'flag' && !isComms(it) ? (it.text ? it.title : '') : it.text;
  return text && text.trim() && text.trim() !== head ? text : '';
}

export function toastFor(it: InboxItem, how: How): string {
  if (it.kind !== 'question') return `${VERBS[how]}.`;
  const who = it.seat || 'The part';
  const on = it.projectName ? ` on ${it.projectName}` : '';
  if (how === 'approve') return `Approved. ${who} continues${on}.`;
  if (how === 'deny') return `Denied. ${who} finds another way${on}.`;
  return `Answer sent. ${who} continues${on}.`;
}

export function goneText(it: InboxItem): string {
  const w = fromWords(it);
  return `${KIND_WORDS[it.kind] || 'The item'}${w ? ` ${w.join(' ')}` : ''} left the list: it was answered elsewhere or no longer waits.`;
}

// a flag or a decision: where it is handled
export function placeOf(it: InboxItem): { href: string; text: string } | null {
  if (it.task) return { href: `#/task/${encodeURIComponent(it.task)}`, text: 'Open task' };
  return null;
}

// Can the keys A and D answer this card? A question (ItemCard shows Approve and Deny on every one), or a row whose
// actions offer it (a decision, through the ack route)
export const canDecide = (it: InboxItem, how: 'approve' | 'deny') => it.kind === 'question' || !!it.actions?.includes(how);

// ---------- what the card is, and its real buttons ----------
// Stuck: a part that waited past its limit (a hold, a seat or slot wait); a row that waits for a decision never is
export const isStuck = (it: InboxItem) => it.kind === 'stall';
// stuck or failed work: Ask a seat to fix, or Dismiss
export const isStuckOrFailed = (it: InboxItem) => isStuck(it) || it.kind === 'land-held' || it.kind === 'land-failed' || it.kind === 'failed';
// a part waiting on parts the guard paused (row id pause-wait:<task>/<part>): lift them or cancel the task
export const isPauseWait = (it: InboxItem) => it.kind === 'decision' && /^pause-wait:/.test(it.id);
// The Guard page: Health with the guard's section first (pages/Health.tsx); the old #/guard lands here (lib/routes.js)
export const GUARD_HREF = '#/health/guard';
export function kindWord(it: InboxItem): string {
  if (isStuck(it)) return 'Stuck';
  return KIND_WORDS[it.kind] || 'Needs you';
}

// One button of a card. act says what it does: approve, deny, answer (the answer box), option (a reply with its words)
// through the page and the view model; dismiss (ack seen), fix (a new task for a seat), open and lift (a link; lift to
// the Guard page), cancel-task (asks first, then POST /api/tasks/<id>/cancel), later (this device only)
export type CardAct = 'approve' | 'deny' | 'answer' | 'option' | 'dismiss' | 'fix' | 'open' | 'lift' | 'cancel-task' | 'later';
export interface CardButton { act: CardAct; label: string; option?: string; href?: string }
const LATER: CardButton = { act: 'later', label: 'Later' };
// Every card's buttons, in order. Later is never the only one (a test renders every kind and checks it).
export function cardButtons(it: InboxItem): CardButton[] {
  const acts = it.actions || [];
  if (isStuckOrFailed(it)) return [{ act: 'fix', label: 'Ask a run slot to fix' }, { act: 'dismiss', label: 'Dismiss' }, LATER];
  // what its line asks, lift it or cancel the task: Lift opens the Guard page, Cancel task asks first
  if (isPauseWait(it)) return [{ act: 'lift', label: 'Lift', href: GUARD_HREF }, ...(it.task ? [{ act: 'cancel-task' as const, label: 'Cancel task' }] : []), LATER];
  // a question or a decision: its options, Approve and Deny where it takes them, Answer
  const options = it.options || [];
  const out: CardButton[] = options.map((o) => ({ act: 'option', label: o, option: o }));
  if (!options.length && canDecide(it, 'approve')) out.push({ act: 'approve', label: 'Approve' });
  if (!options.length && canDecide(it, 'deny')) out.push({ act: 'deny', label: 'Deny' });
  if (it.kind === 'question' || acts.includes('answer')) out.push({ act: 'answer', label: 'Answer' });
  if (!out.length) { const place = placeOf(it); if (place) out.push({ act: 'open', label: place.text, href: place.href }); }
  return [...out, LATER];
}
// the buttons that do something besides putting the card off (main's rule: at least one on every card)
export const realButtons = (it: InboxItem) => cardButtons(it).filter((b) => b.act !== 'later');

// the keys a card takes, in the legend's order: J K move between the cards (only when there are 2 or more), A
// and D only where the card shows its Approve or Deny button, R the answer box of a question (the one card whose box R
// opens), L puts any card off until later (as a swipe does). The legend under the cards shows the selected card's and
// the key handler takes only these (Inbox.tsx), so no key works or is offered that the card has no button for: a part
// waiting on paused parts takes J K and L only.
export type PageKey = 'move' | 'approve' | 'deny' | 'answer' | 'later';
export const KEY_WORDS: Record<PageKey, readonly [string, string]> = { move: ['J K', 'Move'], approve: ['A', 'Approve'], deny: ['D', 'Deny'], answer: ['R', 'Answer'], later: ['L', 'Later'] };
export function cardKeys(it: InboxItem | null, many = true): PageKey[] {
  if (!it) return [];
  const acts = new Set(cardButtons(it).map((b) => b.act));
  const out: PageKey[] = many ? ['move'] : [];
  if (acts.has('approve')) out.push('approve');
  if (acts.has('deny')) out.push('deny');
  if (it.kind === 'question' && acts.has('answer')) out.push('answer');
  out.push('later');
  return out;
}

// The technical words of a card for its collapsed Details (ids, shas, counts, merge state, rule names): the row's
// details text, except a question's own words (the seat's question, shown in full)
export const technicalText = (it: InboxItem): string => (it.kind === 'question' ? '' : String(it.text || '').trim());
// The card's one question, the project name first. The server's line always starts "<project>: "; the view model takes
// a head off that equals the row's project id ("Partwise: " for project hq, "My App: " for my-app), so it goes back on here
// (a plain first word lower case again, "Which" reads "which"); a line that still has its head stays as it is.
// A name keeps its capital (PROPER: generic words only), and so does a line that opens on the item's own project name
// (the user's name for it, never a list written here).
const PROPER = new Set(['I', 'HQ', 'Partwise', 'user', 'GitHub', 'Google', 'Windows', 'Store']);
export function questionOf(it: InboxItem): string {
  const t = headline(it);
  if (it.lane !== 'owner' || !it.projectName || /^[^:?]{1,40}:\s/.test(t)) return t;
  const own = t.startsWith(`${it.projectName} `);
  return `${it.projectName}: ${t.replace(/^([A-Z][a-z]+)\b/, (w) => (PROPER.has(w) || own ? w : w.toLowerCase()))}`;
}

// The cards with the ones put off with Later on this device moved to the end, in the order they were put off, each
// marked later (they stay in the list, so the count still equals the rows)
export function withLater(cards: InboxItem[], later: readonly string[]): InboxItem[] {
  if (!later.length) return cards;
  const set = new Set(later);
  const now = cards.filter((it) => !set.has(it.key));
  const off = later.map((k) => cards.find((it) => it.key === k)).filter((it): it is InboxItem => !!it).map((it) => ({ ...it, later: true }));
  return [...now, ...off];
}

// "25 min", "1 h 5 min" since a time; from a day "4 d 2 h" (a wait of days never reads in hours); '' without one
export function waitedText(at: string | null | undefined, now = Date.now()): string {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.floor((now - t) / 60000));
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h >= 24) { const d = Math.floor(h / 24), hh = h % 24; return hh ? `${d} d ${hh} h` : `${d} d`; }
  return m ? `${h} h ${m} min` : `${h} h`;
}

export const SEVERITY_WORDS: Record<string, string> = { high: 'high', medium: 'medium', low: 'low' };

// Is this key press meant for a field rather than the page?
export function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
}
