// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useEffect, useRef, useState } from 'react';
// The v2 data layer, kept as plain JS (tests cover it): api.js talks to HQ, each vm/<screen>.js turns the
// raw answers into the view model a screen renders and holds the screen's actions.
import { createApi } from '@lib/api.js';
// sets window.HQ_MD
import '@lib/md.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;
export const legacyApi: Any = createApi();

export interface VmModule { load: (api: Any, params?: Any) => Promise<unknown>; get: () => Any; subscribe: (fn: () => void) => () => void }

// Opens a v2 view model: loads it, re-renders on every change, and reloads every intervalMs.
export function useVm<T = Any>(mod: VmModule, params: Any = {}, intervalMs = 5000): T | null {
  const [, force] = useState(0);
  const key = JSON.stringify(params || {});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const un = mod.subscribe(() => alive.current && force((n) => n + 1));
    mod.load(legacyApi, params).catch(() => {});
    const t = setInterval(() => { mod.load(legacyApi, params).catch(() => {}); }, intervalMs);
    return () => { alive.current = false; clearInterval(t); if (typeof un === 'function') un(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mod, key, intervalMs]);
  return (mod.get() as T) ?? null;
}

// Markdown to HTML (escaped by md.js), for reports and long answers.
export function md(text: string): string {
  const M = (window as Any).HQ_MD;
  return M && typeof M.render === 'function' ? M.render(String(text || '')) : String(text || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
}
