// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The composer's sends and drafts. The rules are pure in
// dashboard/lib/vm/console.js (composeRequest, postRequest, draftStore, composerProjects, tooShort); this file wraps
// them in hooks.
//   createTask(input)    one composer send: composeRequest gives the body (a new clientId every time), sendRequest posts
//                        it to POST /api/tasks (201 { id }). A Retry is sendRequest of the same request.
//   useTemplates         GET /api/templates through the view model's templates (query key templates)
//   useProjects          the Project dropdown: Any project and today's Console folders
//   useDraft(chat)       the box's draft, keyed by the box id: restored on mount, saved 300 ms after each change, flushed
//                        on hq:before-reload (lib/live.ts reloadPage), on pagehide, on unmount and when the id changes;
//                        clear after a confirmed send. One composer per id at a time.
//   useComposer(props)   the composer's state: the draft, the effective project, Send, Retry, Send anyway, and the phases
//                        idle, sending, sent, failed, duplicate and offline. A send while HQ is not reachable
//                        (lib/live.ts useLink) is kept with its request and goes out once HQ is back.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { call, send } from './api';
import { useLink } from './live';
import type { ModelChoice } from './models';
import { toast } from '../components/kit/Toast';
import {
  build, cleanDraft, composeRequest, composerProjects, draftStore, DRAFT_MS, newClientId, postRequest, projectOf, tooShort, withForce,
} from '../../../lib/vm/console.js';

export type When = 'now' | 'seat';
export type Route = 'task';
export interface ComposeTemplate { id: string; short: string; title: string; text: string; mode: string; persona: string }
export interface ComposeRequest { route: Route; body: Record<string, unknown> & { clientId: string } }
export interface Draft {
  text: string;
  project: string | null;            // null: the composer's project prop
  model: ModelChoice;
  template: ComposeTemplate | null;
  pending: ComposeRequest | null;    // a send that has not gone through
  held: 'offline' | 'failed' | 'duplicate' | null;
  why: string;
}
export interface ComposeInput {
  text: string; template: ComposeTemplate | null; chat: string; project: string; model: ModelChoice; when: When; seat: string | null;
}
export interface SendResult {
  ok: boolean; route: Route | null; clientId: string; body?: unknown;
  offline?: boolean; duplicate?: boolean; status?: number | null; message?: string;
}
export interface ProjectOption { value: string; label: string; id: string | null }
// what onSent hands the page
export interface Sent { route: Route; clientId: string; text: string; task: string | null; answer: unknown }
export type Phase = 'idle' | 'sending' | 'sent' | 'failed' | 'duplicate' | 'offline';

// ---------- sending ----------
const http = {
  createTask: (body: Record<string, unknown>) => send('POST', '/api/tasks', body).then((r) => r.json),
};
// crypto.getRandomValues where the browser has it (a plain http page on the local network still does), else Math.random
const rand = () => {
  try { const b = new Uint32Array(1); crypto.getRandomValues(b); return b[0] / 4294967296; } catch { return Math.random(); }
};
export const clientId = () => newClientId(Date.now(), rand) as string;
export const sendRequest = (request: ComposeRequest) => postRequest(http, request) as Promise<SendResult>;
export async function createTask(input: Partial<ComposeInput>): Promise<{ request: ComposeRequest; result: SendResult }> {
  const request = composeRequest(input, { clientId: clientId() }) as unknown as ComposeRequest;
  return { request, result: await sendRequest(request) };
}

// ---------- the lists ----------
export interface TemplateView { id: string; name: string; text: string; mode: string; project: string; persona: string; seat: string; note: string; short?: string; meaning?: string; group?: string }
// one picker row (vm/console.js pickerTemplates): group is one of TEMPLATE_GROUPS, or Other
export interface PickerTemplate { id: string; short: string; meaning: string; group: string; title: string; text: string; mode: string; project: string; persona: string; seat: string }
export function useTemplates() {
  const q = useQuery({ queryKey: ['templates'], queryFn: () => call<unknown>('GET', '/api/templates'), staleTime: 60000 });
  const list = useMemo(() => (q.data ? (build({ templates: q.data }).templates as TemplateView[]) : null), [q.data]);
  return { list, loading: q.isLoading, error: q.error ? (q.error instanceof Error ? q.error.message : 'did not load') : null, refetch: q.refetch };
}
export function useProjects(): { options: ProjectOption[]; loading: boolean } {
  const options = useMemo(() => composerProjects(null) as ProjectOption[], []);
  return { options, loading: false };
}

// ---------- drafts ----------
function localStore(): Storage | null {
  try { const s = window.localStorage; s.getItem('hq-probe'); return s; } catch { return null; }
}
let store: ReturnType<typeof draftStore> | null = null;
const drafts = () => (store ??= draftStore(localStore()));
const blank = (): Draft => cleanDraft({}) as Draft;
const readDraft = (chat: string): Draft => (drafts().read(chat) as Draft | null) ?? blank();

export function useDraft(chat: string) {
  const [cur, setCur] = useState(() => ({ chat, draft: readDraft(chat) }));
  let shown = cur;
  if (cur.chat !== chat) {
    // another box: the old one keeps its draft at once, this one shows its own
    drafts().write(cur.chat, cur.draft);
    shown = { chat, draft: readDraft(chat) };
    setCur(shown);
  }
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    const { chat: c, draft: d } = cur;
    const h = window.setTimeout(() => drafts().write(c, d), DRAFT_MS);
    return () => window.clearTimeout(h);
  }, [cur]);
  useEffect(() => {
    const flush = () => { drafts().write(latest.current.chat, latest.current.draft); };
    window.addEventListener('hq:before-reload', flush);
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('hq:before-reload', flush); window.removeEventListener('pagehide', flush); flush(); };
  }, []);
  // forChat: a send that finishes after the box changed lands on the box it was sent from
  const update = useCallback((patch: Partial<Draft>, forChat?: string) => {
    const target = forChat ?? latest.current.chat;
    if (target !== latest.current.chat) { drafts().write(target, { ...readDraft(target), ...patch }); return; }
    setCur((c) => ({ chat: c.chat, draft: { ...c.draft, ...patch } }));
  }, []);
  const clear = useCallback((forChat?: string) => {
    const target = forChat ?? latest.current.chat;
    drafts().clear(target);
    if (target === latest.current.chat) setCur({ chat: target, draft: readDraft(target) });
  }, []);
  return { draft: shown.draft, update, clear };
}

// ---------- the composer ----------
export interface ComposerOptions {
  chat: string;                      // the box id: keys the draft and goes on the request
  project?: string | null;
  projectFixed?: boolean;
  onSent?: (sent: Sent) => void;
}
const SENT_MS = 1600;

export function useComposer({ chat, project = null, projectFixed = false, onSent }: ComposerOptions) {
  const qc = useQueryClient();
  const link = useLink();
  const { options: projects, loading: projectsLoading } = useProjects();
  const { draft, update, clear } = useDraft(chat);
  const [sending, setSending] = useState(false);
  const [sentAt, setSentAt] = useState(0);
  const picked = projectOf(projectFixed ? project : draft.project ?? project, projects) as ProjectOption;
  const empty = !draft.text.trim() && !draft.template;
  const short = !empty && (tooShort(draft.text, draft.template) as boolean);
  // a registry id is a folder only once the registry has answered: no send before that
  const resolving = projectsLoading && !!picked.value && !projects.some((p) => p.value === picked.value);

  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  const inflight = useRef<string | null>(null);     // the clientId on its way: never posted twice at once
  const post = useCallback(async (request: ComposeRequest, text: string) => {
    if (link !== 'live') { update({ pending: request, held: 'offline', why: '' }, chat); return; }
    if (inflight.current === request.body.clientId) return;
    inflight.current = request.body.clientId;
    setSending(true);
    const r = await sendRequest(request);
    inflight.current = null;
    setSending(false);
    if (r.ok) {
      clear(chat);
      setSentAt(Date.now());
      toast('Task created');
      for (const key of ['tasks', 'counts']) void qc.invalidateQueries({ queryKey: [key] });
      const a = (r.body && typeof r.body === 'object' ? r.body : {}) as { id?: string };
      onSentRef.current?.({ route: request.route, clientId: r.clientId, text, task: a.id ?? null, answer: r.body ?? null });
      return;
    }
    if (r.offline) update({ pending: request, held: 'offline', why: '' }, chat);
    else update({ pending: request, held: r.duplicate ? 'duplicate' : 'failed', why: r.message || '' }, chat);
  }, [link, update, clear, qc, chat]);

  // Send: a new request, so a new clientId; the composer has no When control, so it goes now
  const canSend = !empty && !short && !sending && !resolving;
  const sendNow = () => {
    if (!canSend) return;
    const input: ComposeInput = { text: draft.text, template: draft.template, chat, project: picked.value, model: draft.model, when: 'now', seat: null };
    void post(composeRequest(input, { clientId: clientId() }) as unknown as ComposeRequest, draft.text);
  };
  // Retry posts the same request again (the same clientId); Send anyway is the duplicate's force
  const retry = () => { if (draft.pending && !sending) void post(draft.pending, draft.text); };
  const sendAnyway = () => { if (draft.pending && !sending) void post(withForce(draft.pending) as ComposeRequest, draft.text); };
  // HQ is back: a request that waited goes out once, with its clientId
  const waited = draft.held === 'offline' ? draft.pending : null;
  useEffect(() => {
    if (link === 'live' && waited && !sending) void post(waited, draft.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, waited?.body.clientId]);

  // an edit drops a held request: Send makes a new one from what the box shows
  const edit = (patch: Partial<Draft>) => update(draft.pending ? { ...patch, pending: null, held: null, why: '' } : patch);

  useEffect(() => {
    if (!sentAt) return;
    const h = window.setTimeout(() => setSentAt(0), SENT_MS);
    return () => window.clearTimeout(h);
  }, [sentAt]);
  const phase: Phase = sending ? 'sending' : draft.held === 'offline' ? 'offline' : draft.held === 'duplicate' ? 'duplicate' : draft.held === 'failed' ? 'failed' : sentAt ? 'sent' : 'idle';

  return {
    draft, project: picked, projects, empty, short, resolving, canSend, phase, why: draft.why, link,
    edit, sendNow, retry, sendAnyway,
  };
}
