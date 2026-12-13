// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Streamer mode, the page pass. While streamer mode is on, every known word, email, url, path, IPv4 address and host
// name on the page reads as a neutral label ("Run slot 1", "Project A", "host-1"), the same labels the data swap gives
// the answers. Counts, timings, verdicts and money stay as they are.
//
// The contract (shared with the words route and the data swap, which build their own swapper on the same words):
//   flag    localStorage 'hq-streamer'; the value 'on' means on. Any other value, no key or no storage means off, the
//           default. Only the top bar's toggle writes it (setStreamerMode). Read at every use, inside try/catch.
//   change  setStreamerMode(on) writes the flag, dispatches the window event 'hq:streamer' (CustomEvent, detail
//           { on }) and reloads the page. main.tsx keys the persisted query cache by mode, so the reload plus its
//           clean-up drops the other mode's stored answers.
//   words   one call('GET', '/api/v2/streamer/words') per page load, answering { words: KnownWords } (the shape in
//           dashboard/lib/streamer.js). They live in this module's memory only: never in the query cache, local or
//           session storage, a file or a log.
//
// startStreamerDom(opts?) -> stop, called by main.tsx before React renders:
//   off     no pass, no request, no observer: only a 'storage' listener, so another tab's toggle reloads this one too.
//   on      the body is hidden (visibility hidden, which also covers portals) until the words arrive. Then one full pass
//           over the page, a MutationObserver on the whole document (childList, characterData, attributes, subtree),
//           and the body shows. The observer swaps inside its own callback, which runs before the browser paints, so
//           raw text never paints; nothing waits for a timer or an animation frame. After the first pass it visits
//           only the nodes a mutation names.
//   failed  the words did not load (an error, a 404, a 403, a shape it cannot read, or no answer within LOAD_WAIT_MS):
//           the page stays hidden behind one plain line and a button that turns streamer mode off. Fail closed.
//   <html data-streamer> says which: 'loading', 'on' or 'failed' (a hook for the render test; no attribute while off).
//
// What the pass swaps, in place (nodeValue and attribute values only; it never adds, removes or replaces a node React
// owns): every text node, the title, aria-label, alt, href, value, placeholder and data-* attributes, document.title
// (the <title> text node), and the live value of a text field that is not being typed in. An href that is an app
// route ('#/...') or a same-site path ('/...') keeps its shape: each part between / ? & = # is swapped alone, so
// '#/tasks/<id>' still opens its task; if a known word that holds one of those delimiters (a known path, say) still
// shows after that, the whole href is swapped.
// What it skips: the focused field and a focused contenteditable (while the user types; their later mutations are
// swapped as usual), style, script, noscript and template contents, and every element in <head> but the title.
// Before the words arrive, a new document.title is held in memory and the tab shows the page's first title instead.
import { call } from './api';
import { reloadPage } from './live';
import { createStreamer, type KnownWords, type Streamer } from '@lib/streamer.js';

export const STREAMER_KEY = 'hq-streamer';
export const STREAMER_EVENT = 'hq:streamer';
export const STREAMER_WORDS_PATH = '/api/v2/streamer/words';
export const LOAD_WAIT_MS = 8000;   // no answer by then: show the fail-closed line (a late answer still opens the page)
export const FAIL_ID = 'streamer-fail';   // the fail-closed screen's id

export type StreamerDomState = 'loading' | 'on' | 'failed';

export function streamerOn(): boolean {
  try { return window.localStorage.getItem(STREAMER_KEY) === 'on'; } catch { return false; }
}

// The toggle's one write: the flag, then the event, then a reload (so the pass, the data swap and the query cache all
// start over in the new mode). Storage refused: nothing changes, so it throws instead of reloading into the same mode.
export function setStreamerMode(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(STREAMER_KEY, 'on');
    else window.localStorage.removeItem(STREAMER_KEY);
  } catch {
    throw new Error('this browser blocks local storage');
  }
  window.dispatchEvent(new CustomEvent(STREAMER_EVENT, { detail: { on } }));
  reloadPage();
}

const ATTRS = new Set(['title', 'aria-label', 'alt', 'href', 'value', 'placeholder']);
const swapsAttr = (name: string) => ATTRS.has(name) || name.startsWith('data-');
const NO_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const TEXT_INPUTS = new Set(['', 'text', 'search', 'url', 'email', 'tel']);
const HIDE = 'visibility';
const CSS_HIDDEN = 'hidden';

// The words from the route's answer: every list of strings under answer.words (a key the swapper does not know is
// ignored by it), and the alias groups under words.groups (per kind, entries that are a string or a list of strings,
// kept in order so this pass numbers them as the data swap does). null when the answer has no words object, which
// fails closed. An answer without groups still gives its flat lists.
const strings = (v: unknown[]): string[] => v.filter((x): x is string => typeof x === 'string');
export function readWords(answer: unknown): KnownWords | null {
  const w = answer && typeof answer === 'object' ? (answer as { words?: unknown }).words : null;
  if (!w || typeof w !== 'object' || Array.isArray(w)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(w as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = strings(v);
  }
  const g = (w as { groups?: unknown }).groups;
  if (g && typeof g === 'object' && !Array.isArray(g)) {
    const groups: Record<string, (string | string[])[]> = {};
    for (const [kind, list] of Object.entries(g as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      groups[kind] = list.flatMap((e): (string | string[])[] => (typeof e === 'string' ? [e] : Array.isArray(e) ? [strings(e)] : []));
    }
    out.groups = groups;
  }
  return out as KnownWords;
}

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const norm = (s: string) => s.toLowerCase().replace(/\\/g, '/');

// The page pass for one swapper.
function makePass(s: Streamer, words: KnownWords) {
  // the href check: known words (the swapper's own rule: 2 or more characters, at least one letter) that hold one of the
  // delimiters an href is cut at, so swapping part by part cannot catch them (a known path, say). Lower case, slashes one
  // way. A word with no delimiter was already swapped whole-word inside its part. The alias groups' words count too.
  const grouped = Object.values((words as { groups?: Record<string, unknown[]> }).groups ?? {}).flat(2);
  const spanning = [...Object.values(words).flat(), ...grouped]
    .filter((w): w is string => typeof w === 'string' && w.trim().length >= 2 && /\p{L}/u.test(w))
    .map((w) => norm(w.trim()))
    .filter((w) => /[/?&=#]/.test(w));
  const hasKnown = (v: string) => { const n = norm(v); return spanning.some((w) => n.includes(w)); };

  const swapHref = (v: string) => {
    if (!(v.startsWith('#') || (v.startsWith('/') && !v.startsWith('//')))) return s.swapText(v);
    const out = v.replace(/[^/?&=#]+/g, (part) => {
      const raw = decode(part);
      const next = s.swapText(raw);
      return next === raw ? part : encodeURIComponent(next);
    });
    return hasKnown(decode(out)) ? s.swapText(v) : out;
  };

  // the element the user types in now, if any: a focused text field or a focused contenteditable host
  const editing = (): Element | null => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return null;
    return a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' ? a : null;
  };

  // a text field's live value (not the attribute), when it still shows what the page put there
  const field = (el: Element, raw: string, next: string) => {
    if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.getAttribute('type')?.toLowerCase() ?? ''))) {
      if ((el as HTMLInputElement | HTMLTextAreaElement).value === raw) (el as HTMLInputElement | HTMLTextAreaElement).value = next;
    }
  };

  const text = (node: Text, ed: Element | null) => {
    const parent = node.parentElement;
    if (!parent || NO_TEXT.has(parent.tagName) || (ed && ed.contains(node))) return;
    if (parent.closest('head') && parent.tagName !== 'TITLE') return;
    const raw = node.nodeValue;
    if (!raw || !/\S/.test(raw)) return;
    const next = s.swapText(raw);
    if (next === raw) return;
    node.nodeValue = next;
    if (parent.tagName === 'TEXTAREA') field(parent, raw, next);
  };

  const attr = (el: Element, name: string, ed: Element | null) => {
    if (!swapsAttr(name) || (ed && ed.contains(el)) || el.closest('head')) return;
    const raw = el.getAttribute(name);
    if (!raw || !/\S/.test(raw)) return;
    const next = name === 'href' ? swapHref(raw) : s.swapText(raw);
    if (next === raw) return;
    el.setAttribute(name, next);
    if (name === 'value') field(el, raw, next);
  };

  const element = (el: Element, ed: Element | null) => {
    for (const a of Array.from(el.attributes)) attr(el, a.name, ed);
  };

  // one node and everything under it: the first pass (the whole document) and each added node
  const tree = (root: Node, ed: Element | null) => {
    if (root.nodeType === Node.TEXT_NODE) { text(root as Text, ed); return; }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && NO_TEXT.has((n as Element).tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n: Node | null = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) text(n as Text, ed);
      else element(n as Element, ed);
    }
  };

  return {
    all: () => tree(document.documentElement, editing()),
    records: (list: MutationRecord[]) => {
      const ed = editing();
      for (const r of list) {
        if (r.type === 'attributes') { if (r.attributeName && r.target.isConnected) attr(r.target as Element, r.attributeName, ed); }
        else if (r.type === 'characterData') { if (r.target.isConnected) text(r.target as Text, ed); }
        else for (const n of Array.from(r.addedNodes)) if (n.isConnected) tree(n, ed);
      }
    },
  };
}

export interface StartOptions {
  // the words request; the default is call('GET', STREAMER_WORDS_PATH). A render test passes its own planted answer.
  load?: () => Promise<unknown>;
}

export function startStreamerDom(opts: StartOptions = {}): () => void {
  const on = streamerOn();
  // another tab's toggle: reload into the new mode (the only thing this module does while streamer mode is off)
  const onStorage = (e: StorageEvent) => { if ((e.key === STREAMER_KEY || e.key === null) && streamerOn() !== on) reloadPage(); };
  window.addEventListener('storage', onStorage);
  if (!on) return () => window.removeEventListener('storage', onStorage);

  const html = document.documentElement;
  const body = document.body;
  const firstTitle = document.title;
  let state: StreamerDomState | 'stopped' = 'loading';
  let pass: ReturnType<typeof makePass> | null = null;
  let heldTitle: string | null = null;   // a title set before the words arrived, in memory only
  let failBox: HTMLElement | null = null;
  const mark = (v: StreamerDomState) => { state = v; html.setAttribute('data-streamer', v); };
  body.style.setProperty(HIDE, CSS_HIDDEN, 'important');
  mark('loading');

  const observer = new MutationObserver((list) => {
    if (state === 'on' && pass) pass.records(list);
    else if (document.title !== firstTitle) { heldTitle = document.title; document.title = firstTitle; }
    observer.takeRecords();   // the records our own writes made: already swapped
  });
  observer.observe(html, { childList: true, characterData: true, attributes: true, subtree: true });

  const fail = () => {
    if (state !== 'loading') return;
    mark('failed');
    failBox?.remove();
    failBox = failClosed();
    observer.takeRecords();
  };
  const wait = window.setTimeout(fail, LOAD_WAIT_MS);

  (opts.load ?? (() => call<unknown>('GET', STREAMER_WORDS_PATH)))().then((answer) => {
    if (state === 'stopped') return;
    const words = readWords(answer);
    if (!words) { window.clearTimeout(wait); fail(); return; }
    const s = createStreamer({ words });
    pass = makePass(s, words);
    window.clearTimeout(wait);
    failBox?.remove();
    failBox = null;
    if (heldTitle !== null) { document.title = heldTitle; heldTitle = null; }
    mark('on');
    pass.all();
    observer.takeRecords();
    body.style.removeProperty(HIDE);
  }).catch(() => {
    // no words, or the first pass threw part way: back to hidden, then the fail-closed line
    if (state === 'stopped') return;
    window.clearTimeout(wait);
    pass = null;
    state = 'loading';
    body.style.setProperty(HIDE, CSS_HIDDEN, 'important');
    fail();
  });

  // stop: no more swapping. It never shows a hidden page (that stays fail closed); a reload starts over.
  return () => {
    state = 'stopped';
    window.clearTimeout(wait);
    observer.disconnect();
    window.removeEventListener('storage', onStorage);
    pass = null;
  };
}

// The fail-closed screen: one plain line and one button, outside React's root, visible while the rest of the body is
// hidden. A lone section: centred on wide screens, its copy left-aligned on every width.
function failClosed(): HTMLElement {
  const box = document.createElement('div');
  box.id = FAIL_ID;
  box.setAttribute('role', 'alert');
  box.style.cssText = [
    'position: fixed', 'inset: 0', 'z-index: 2147483647', `${HIDE}: visible`, 'display: grid', 'place-items: center',
    'padding: var(--space-8, 24px) var(--space-6, 16px)', 'background: var(--bg, Canvas)', 'color: var(--text, CanvasText)',
  ].join('; ');
  const inner = document.createElement('div');
  inner.style.cssText = 'width: 100%; max-width: 30rem; text-align: start; display: grid; gap: var(--space-6, 16px); justify-items: start';
  const line = document.createElement('p');
  line.style.cssText = 'margin: 0; font: var(--type-body, inherit)';
  line.textContent = 'Streamer mode could not load its word list, so the page stays hidden.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'hq-btn';
  btn.textContent = 'Turn streamer mode off';
  btn.addEventListener('click', () => {
    try { setStreamerMode(false); } catch { line.textContent = 'This browser blocks local storage, so streamer mode cannot be turned off here.'; }
  });
  inner.append(line, btn);
  box.append(inner);
  document.body.append(box);
  btn.focus();
  return box;
}
