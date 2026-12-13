// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Small display helpers. Local time everywhere (the browser's own zone), hyphens only.
import * as plainRules from '@lib/vm/plain-title.js';
import * as summaryRules from '@lib/vm/plain-summary.js';
import { HQ_FOLDER, labelOf } from '@lib/vm/project-labels.js';

export const PERSONA: Record<string, string> = {
  engineer: 'Engineering', tester: 'QA and release', researcher: 'Research', writer: 'Writing', operator: 'Operations',
};

export const STATE_WORD: Record<string, string> = {
  working: 'Working', interactive: 'With you', off: 'Off', paused: 'Paused', resting: 'Resting', reserved: 'Reserved', idle: 'Idle',
};

export function tokens(n: number | null | undefined): string {
  if (n == null) return '-';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

// 'HH:MM' (24-hour) in the browser's own zone: no zone is named here, so the browser's is the one used
export function clockOf(d = new Date()): string {
  return d.toLocaleTimeString('en-GB', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
}

// the browser's own short zone name at d when it is letters ('UTC', 'CET'), else 'local' (a name like 'GMT+3')
export function zoneLabel(d = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';
    return /^[A-Za-z]+$/.test(name) ? name : 'local';
  } catch { return 'local'; }
}

// both titles are the one plain title rule (dashboard/lib/vm/plain-title.js, the copy the view models use): no
// task id, mq- id, branch, sha, command, path or brief text; rebase and fix units read 'Rebase for landing' and
// 'Fix for AB1'. '' for a title with nothing left but ids (the helper's 'Partwise task'), so a caller's own
// plain fallback shows ('A task part', 'A finished task').
const plain = plainRules as unknown as { plainTitle: (task: string | { title?: string; text?: string }) => string };
const plainOrEmpty = (raw: string) => {
  const t = plain.plainTitle({ text: raw });
  return t === 'Partwise task' && !/^\W*(?:HQ|Partwise) task\W*$/i.test(raw) ? '' : t;
};

// "# Fleet brief: add a CSV export ... the user (..." -> "Add a CSV export to the reports page"
export function taskTitle(raw: string): string {
  return String(raw || '').trim() ? plainOrEmpty(String(raw)) : '';
}

// "AB1 part 3: run the full suites and merge ... (link 2 of 2)" -> "Run the full suites and merge"
export function partTitle(raw: string | null | undefined): string {
  return raw && raw.trim() ? plainOrEmpty(raw) : '';
}

// the one scrum-style line a seat card, the Working panel, a task row or Done since you looked shows first
// (dashboard/lib/vm/plain-summary.js, the copy the view models and the server use): its own clean line (the planner's
// summary, summaryLine on a task), else '<Product>: <plain what>' from its title, at most 14 words, no id, code or file
// name. Given the task, x is a part: the task gives the product, and its line when the part's title leaves no words. The
// full title stays in Details (a title attribute, the pop-up, the task page).
export interface SummaryInput { title?: string | null; text?: string | null; summary?: unknown; summaryLine?: string | null; project?: string | null; cwd?: string | null }
const summary = summaryRules as unknown as {
  summaryOf: (x: SummaryInput | string, task?: SummaryInput | null) => string;
  waitingWords: (part: { waiting?: string | null; dependsOn?: number[] | null }, parts?: { n: number; status?: string }[] | null) => string;
  whatLine: (x: string) => string;
};
export const summaryOf = (x: SummaryInput | string, task?: SummaryInput | null): string => summary.summaryOf(x, task ?? null);
// the next line under a seat's line on the cards and the Working panel: the next part's plain what, no product and
// no code ("one export button on the reports page", never "AB-CODE1:: ..."), '' when nothing plain is left
export const nextLine = (raw: string | null | undefined): string => (raw && raw.trim() ? summary.whatLine(raw) : '');
// what a part that has not started waits for, in plain words ("waiting for a free seat", "waiting for an earlier step")
export const waitingWords = (part: { waiting?: string | null; dependsOn?: number[] | null }, parts?: { n: number; status?: string }[] | null): string => summary.waitingWords(part, parts ?? null);

export const shortId = (id: string | null | undefined) => (id ? id.slice(-4) : '');

// A task's project folder as a short name: Partwise's own repo reads Partwise, a project the user has its name
// (dashboard/lib/vm/project-labels.js, never a list written here), any other folder its own name
export function projectName(p: string | null | undefined): string {
  const last = String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
  if (!last) return '';
  if (last.toLowerCase() === HQ_FOLDER) return 'Partwise';
  return labelOf(String(p)) || last;
}

export function usd(n: number | null | undefined): string {
  if (n == null) return '-';
  if (n >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (n >= 100) return '$' + Math.round(n);
  return '$' + n.toFixed(2);
}
