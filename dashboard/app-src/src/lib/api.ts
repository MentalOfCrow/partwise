// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// HQ API client for the React app. Same origin; the token comes from window.HQ_TOKEN, which the HQ
// server injects into index.html (an unreplaced placeholder means no token: a remote page uses its cookie).
// a relative path, not @lib: Node suites load this file without Vite's alias (the bundle resolves both to one module)
import { streamerGate, STREAMER_REFUSAL, STREAMER_REFUSAL_STATUS, STREAMER_WORDS_PATH } from '../../../lib/api.js';

declare global {
  // HQ_BUILD: the dashboard build HQ served this page from, its .build-stamp.json hash; 'unknown' without one
  interface Window { HQ_TOKEN?: string; HQ_BUILD?: string }
}

const token = () => {
  const t = window.HQ_TOKEN || '';
  return t && !t.includes('HQ_TOKEN') ? t : '';
};

// Streamer mode: the one gate of this page (dashboard/lib/api.js streamerGate, shared with createApi); it loads the
// words once through call() below, whose words route it never swaps
const streamer = streamerGate({ load: () => call('GET', STREAMER_WORDS_PATH) });

// One request: the parsed body and the server's HTTP status (a non-2xx answer throws its error, carrying status and the
// parsed body as body, so a 409's details stay readable; callers that read only the message are unchanged).
// Streamer mode on (localStorage hq-streamer, read now): a POST throws the plain refusal (status 423) and nothing is
// sent; the answer, the error and each event detail go through the swap. Off: nothing here changes.
export async function send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  if (!streamer.on()) return sendOnce(method, path, body, (v) => v);
  if (streamer.refuses(method)) throw Object.assign(new Error(STREAMER_REFUSAL), { status: STREAMER_REFUSAL_STATUS, body: null });
  try { return await sendOnce(method, path, body, (v) => streamer.swap(v, path)); } catch (e) { throw await streamer.error(e, path); }
}

// send's request; shown is what the page may see of an answer or an event detail (itself, or the swap)
async function sendOnce(method: 'GET' | 'POST', path: string, body: unknown, shown: <T>(v: T) => T | Promise<T>): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = {};
  const t = token();
  if (t) headers['X-HQ-Token'] = t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  // lib/live.ts listens. hq:sha when the answer names another build than this page's window.HQ_SHA, or its
  // x-hq-build another dashboard build than window.HQ_BUILD: the lander rebuilds dashboard/app without a restart, so the
  // sha alone misses it (each pair compared only when both are real hex, never empty or 'unknown'); hq:401 on a 401 (a
  // local restart's new token, or a cookie that ran out)
  const sha = res.headers.get('x-hq-sha') || '', build = res.headers.get('x-hq-build') || '', realSha = (s: string) => /^[0-9a-f]{7,64}$/i.test(s);
  const differs = (got: string, page: string | undefined) => realSha(got) && realSha(page || '') && got.toLowerCase() !== String(page).toLowerCase();
  if (differs(sha, window.HQ_SHA) || differs(build, window.HQ_BUILD)) window.dispatchEvent(new CustomEvent('hq:sha', { detail: await shown({ sha, build }) }));
  if (res.status === 401) window.dispatchEvent(new CustomEvent('hq:401', { detail: await shown({ path }) }));
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = (json && typeof json === 'object' && 'error' in json ? String((json as { error: unknown }).error) : '') || `${res.status} ${res.statusText}`;
    throw Object.assign(new Error(msg), { status: res.status, body: json });
  }
  return { status: res.status, json: await shown(json) };
}

export async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  return (await send(method, path, body)).json as T;
}

// ---------- shapes (only the fields the app reads) ----------
export type SeatState = 'working' | 'interactive' | 'off' | 'paused' | 'resting' | 'reserved' | 'idle';

export interface NeedItem { kind: string; id: string; title: string; since: string | null; seat: string | null; task: string | null }

export interface TaskRow {
  id: string;
  title: string;
  summary?: string | null;   // the task's planner line when the route sends it (summaryOf falls back to the title)
  status: string;
  parts: { total: number; done: number; running: number; queued: number; waiting: number; failed: number };
  pct: number;
}

export interface Overview {
  needsYou: { count: number; top: NeedItem[] };
  mode: { active: string; paused: { on: boolean } };
  tasks: TaskRow[];
  health: { ok: boolean; staleCode: boolean; commit: string; diskCommit: string; heartbeatAgeSec: number };
  time: string;
}

// the status of a failed call (404: the route is not installed on this HQ)
export const statusOf = (e: unknown) => (e && typeof e === 'object' && 'status' in e ? Number((e as { status: unknown }).status) : null);

export const api = {
  overview: () => call<Overview>('GET', '/api/v2/overview'),
  pauseAll: () => call<{ stopped?: number }>('POST', '/api/v2/pause', { on: true, confirm: 'PAUSE' }),
  resumeAll: () => call<unknown>('POST', '/api/v2/pause', { on: false }),
  reply: (task: string, part: number, decision: 'approve' | 'deny' | 'answer' | 'dismiss', text?: string) =>
    call<unknown>('POST', `/api/tasks/${encodeURIComponent(task)}/reply`, decision === 'answer' ? { part, decision, text } : { part, decision }),
};
