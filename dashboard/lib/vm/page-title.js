// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The document title for each route (WCAG 2.4.2, page titled), so tabs, history and screen readers tell the pages
// apart: "<page> - Partwise", the page named as the nav names it (../routes.js DESKTOP_NAV). While something needs the
// user its count rides along, the tab badge it always was: after the name on Needs you ("Needs you (3) - Partwise"),
// in front of it on every other page ("(3) Tasks - Partwise"). A task page names its task ("<task title> - Partwise",
// cut at TITLE_MAX characters at a word) once the task has loaded, and says "Task" before that, when the task is gone,
// and always in streamer mode, so on stream the title never carries a task title or a project name.
// App.tsx (DocTitle) sets document.title from pageTitle; tests/ui/ux-fixes.mjs checks it.
import { DESKTOP_NAV } from '../routes.js';

export const PRODUCT = 'Partwise';
export const TITLE_MAX = 60;

const countOf = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0);
const nameOf = (route) => (DESKTOP_NAV.find((x) => x.key === route) || DESKTOP_NAV[0]).label;

/** a title cut to max characters at a word, with "..." when cut; '' for none */
export function cutTitle(s, max = TITLE_MAX) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max - 3);
  const at = head.lastIndexOf(' ');
  return `${(at > max / 2 ? head.slice(0, at) : head).replace(/[\s.,;:]+$/, '')}...`;
}

/**
 * @param {{ route?: string, id?: string, needsYou?: number, taskTitle?: string, streamer?: boolean }} [o]
 * @returns {string}
 */
export function pageTitle({ route, id, needsYou, taskTitle, streamer } = {}) {
  const n = countOf(needsYou);
  if (route === 'inbox') return `${nameOf('inbox')}${n ? ` (${n})` : ''} - ${PRODUCT}`;
  const name = route === 'tasks' && id ? (!streamer && cutTitle(taskTitle)) || 'Task' : nameOf(route);
  return `${n ? `(${n}) ` : ''}${name} - ${PRODUCT}`;
}
