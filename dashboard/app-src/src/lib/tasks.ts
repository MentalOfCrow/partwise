// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQueries } from '@tanstack/react-query';
import type { Overview } from './api';
// the one part clock (dashboard/lib/vm/part-clock.js), shared with the seat view model
import { activeMinutes } from '../../../lib/vm/part-clock.js';

// Slim per-task detail for the Running table: only what the lanes and the expanded rows show, so the
// localStorage cache stays small (a full GET /api/tasks/<id> is about 100 KB with messages and logs).
export interface PartLite {
  n: number;
  title: string;
  owner: string | null;
  status: string;
  est: number | null;
  waiting: string;
  dependsOn: number[];
  started: string | null;
  ended: string | null;
  question: string | null;
  options: string[];
  attempts?: { kind?: string; started?: string; ended?: string | null }[];   // for the part clock (minutesLeft)
}
export interface TaskLite {
  id: string;
  text: string;
  project: string;
  status: string;
  created: string | null;
  priority: number | null;
  parts: PartLite[];
}

type RawPart = { n: number; title?: string; owner?: string | null; status?: string; estMinutes?: number | null; waiting?: string; dependsOn?: number[]; attempts?: { kind?: string; started?: string; ended?: string | null }[]; needsInput?: { question?: string; options?: string[] } | null };
type RawTask = { id: string; text?: string; project?: string; status?: string; created?: string; priority?: number | null; parts?: RawPart[] };

const token = () => { const t = window.HQ_TOKEN || ''; return t && !t.includes('HQ_TOKEN') ? t : ''; };

async function fetchTask(id: string): Promise<TaskLite> {
  const headers: Record<string, string> = {};
  if (token()) headers['X-HQ-Token'] = token();
  const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, { headers, credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${res.status}`);
  const t = (await res.json()) as RawTask;
  return {
    id: t.id,
    text: t.text || '',
    project: t.project || '',
    status: t.status || '',
    created: t.created || null,
    priority: t.priority ?? null,
    parts: (t.parts || []).map((p) => {
      const at = p.attempts || [];
      return {
        n: p.n,
        title: p.title || '',
        owner: p.owner || null,
        status: p.status || 'queued',
        est: p.estMinutes ?? null,
        waiting: p.waiting || '',
        dependsOn: p.dependsOn || [],
        started: at[0]?.started || null,
        ended: at.length && at[at.length - 1]?.ended ? at[at.length - 1].ended || null : null,
        question: p.needsInput?.question || null,
        options: Array.isArray(p.needsInput?.options) ? p.needsInput!.options!.slice(0, 4) : [],
        attempts: at.map((a) => ({ kind: a.kind, started: a.started, ended: a.ended || null })),
      };
    }),
  };
}

export const LIVE = ['running', 'planning', 'summarizing', 'reviewing'];

export function useLiveTasks(ov?: Overview) {
  const ids = (ov?.tasks || []).filter((t) => LIVE.includes(t.status)).map((t) => t.id);
  const qs = useQueries({
    queries: ids.map((id) => ({ queryKey: ['task', id], queryFn: () => fetchTask(id), refetchInterval: 4000, staleTime: 2000 })),
  });
  return ids.map((id, i) => ({ id, data: qs[i]?.data as TaskLite | undefined, loading: qs[i]?.isLoading }));
}

// One colour per live task, shared by the task row and every seat working on it. Hues stay clear of the
// status colours (green working, amber needs you, red problems) so a colour always means "this task".
export const TASK_COLORS = ['#2DD4BF', '#A78BFA', '#38BDF8', '#F472B6', '#A3E635', '#818CF8', '#E879F9', '#FDBA74', '#5EEAD4', '#C4B5FD'];

export function colorMap(ids: string[]): Record<string, string> {
  // stable: the oldest live task gets the first colour (ids arrive oldest first from the overview)
  const sorted = [...ids].sort();
  return Object.fromEntries(sorted.map((id, i) => [id, TASK_COLORS[i % TASK_COLORS.length]]));
}

// "# Task AB1: a CSV export for the reports page ..." -> { code: "AB1", title: "A CSV export for the reports page" }
export function codeOf(text: string, id: string): string {
  const m = String(text).match(/\b(N\d+[a-z]?)\b/);
  return m ? m[1] : id.slice(-4);
}

export function ageText(iso: string | null, now = Date.now()): string {
  if (!iso) return '-';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.round(h / 24)} d`;
}

// Minutes left on a running part from its estimate: negative means over the estimate. The time used is
// the part's work-attempt time (activeMinutes in dashboard/lib/vm/part-clock.js): time
// waiting for the user, needs_input, parked or paused, and its critic's run on another seat, never count. Without
// attempts (a caller that has only the start) it is the time since the start, as before.
export function minutesLeft(p: PartLite, now = Date.now()): number | null {
  if (!p.est || !p.started) return null;
  const used = p.attempts?.length ? activeMinutes(p.attempts, now, { status: p.status }) : (now - Date.parse(p.started)) / 60000;
  return Math.round(p.est - used);
}
export function etaText(m: number | null): string {
  if (m == null) return 'no estimate';
  if (m <= 0) return m === 0 ? 'due now' : `${-m} min over`;
  return m < 60 ? `~${m} min left` : `~${Math.floor(m / 60)} h ${m % 60} min left`;
}
