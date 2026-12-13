// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useState } from 'react';
import { useHealthVerdict } from '../lib/health';
import { MORE, MORE_SETTINGS, navKeyOf } from '../../../lib/routes.js';
import { BottomSheet, BottomSheetRow } from './kit/BottomSheet';
import { Toggle } from './kit/Toggle';

// On a phone, the sheet the More tab opens (built on
// kit/BottomSheet), in this order: Health with the verdict word, Modes, the Settings line (below) and the
// theme toggle.
// Health's word is the Health page's own verdict: lib/health.ts useHealthVerdict runs the verdictOf on the inputs
// #/health reads, on its own query keys (the health view model and 'guard'), and words it with vm.verdictWord, so the
// row and #/health read the same word. The rows are their own component, which kit/BottomSheet mounts only while the
// sheet is open: the sheet asks for those inputs only then. Until every input has answered the row shows no word,
// never "All clear", and it never falls back to the overview's health.
// Picking a row closes the sheet and goes there with location.replace, which takes over the sheet's own history entry
// (kit/BottomSheet pushes one), so Back from the new page returns to the page the sheet opened over. The current
// page's row carries the check and does not navigate.
// there is no Settings page, so the first row under the divider is a Settings line (routes.js MORE_SETTINGS)
// that opens Modes, where the settings live; its hint says what is there. It never carries the check (Modes' own row
// does), and on #/modes it only closes the sheet.
// Theme: light sets data-theme="light" on <html>, dark removes it (dark is the default); the pick is kept in
// localStorage (hq-theme) and App.tsx applies it once on load (applyStoredTheme).
type Theme = 'light' | 'dark';
const THEME_KEY = 'hq-theme';

export function storedTheme(): Theme {
  try { return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}
function applyTheme(t: Theme) {
  const html = document.documentElement;
  if (t === 'light') html.setAttribute('data-theme', 'light'); else html.removeAttribute('data-theme');
}
export function applyStoredTheme() { applyTheme(storedTheme()); }
function saveTheme(t: Theme) {
  applyTheme(t);
  try { window.localStorage.setItem(THEME_KEY, t); } catch { /* storage refused: this visit keeps it */ }
}

type Props = { onOpenChange: (open: boolean) => void; route: string };

// The sheet's rows, mounted only while it is open: Health's word is useHealthVerdict's (null until it has answered).
function MoreRows({ onOpenChange, route }: Props) {
  const { word: health } = useHealthVerdict();
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const current = navKeyOf(route, MORE);
  const words: Record<string, string | null> = { health };
  const go = (hash: string) => {
    if (location.hash !== hash) location.replace(hash);
    onOpenChange(false);
  };
  return (
    <>
      {MORE.map((m) => (
        <BottomSheetRow key={m.key} label={m.label} end={words[m.key] || undefined} checked={m.key === current} onClick={() => (m.key === current ? onOpenChange(false) : go(m.hash))} />
      ))}
      <div className="mx-[var(--space-6)] my-[var(--space-2)] border-t border-line" aria-hidden />
      <BottomSheetRow label={MORE_SETTINGS.label} hint={MORE_SETTINGS.hint} onClick={() => go(MORE_SETTINGS.hash)} />
      <div className="px-[var(--space-6)]">
        <Toggle label="Light theme" hint="Dark is the default" on={theme === 'light'} onChange={(on) => { const t: Theme = on ? 'light' : 'dark'; saveTheme(t); setTheme(t); }} />
      </div>
    </>
  );
}

export function MoreSheet({ open, onOpenChange, route }: Props & { open: boolean }) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="More">
      <MoreRows onOpenChange={onOpenChange} route={route} />
    </BottomSheet>
  );
}
