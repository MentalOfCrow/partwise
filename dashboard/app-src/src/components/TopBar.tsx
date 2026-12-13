// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Pause, Play } from 'lucide-react';
import { api, type Overview } from '../lib/api';
import { useCounts } from '../lib/counts';
import { clockOf, zoneLabel } from '../lib/format';
import { useLink, type Link } from '../lib/live';
import { DESKTOP_NAV, navKeyOf } from '../../../lib/routes.js';
import { Badge } from './kit/Badge';
import { toast } from './kit/Toast';
import { ToggleStyle } from './kit/Toggle';
import { setStreamerMode, streamerOn } from '../lib/streamer-dom';
import { MODE_LABELS } from '@lib/vm/modes.js';

// The top bar. The pages are in the nav only from
// 1024 px; under that the tab bar (TabBar.tsx) holds them.
// Phone (under 1024 px): 48 px (--topbar-h): the mark, the mode word, the live word, and Hold to pause as a 44 px
// (--hit-min) icon button (aria-label, the same 1.2 s hold). The mark link is a --hit-min target too. No clock.
// Desktop (lg and up): 56 px (--topbar-h-lg): the links of DESKTOP_NAV in exactly that order (Overview, Tasks, Needs
// you, Health, Modes; the active one --card2 with --text and aria-current="page"), then the local clock
// with the browser's short zone name, or 'local' when that name is not letters (from 1280 px, where the row has
// room), the mode word, the live word and Hold to pause. Nothing scrolls sideways at 1024 px.
// The live word is useLink: Live (--okfill dot), Offline (--line2), Restarted and Refused (--you). Never amber,
// which means needs you only; the banner under the bar carries the reload. The Needs you badge is useCounts.needsYou
// (the needs tone, hidden at 0).
// Streamer mode (lib/streamer-dom.ts): a switch before Hold to pause, off by default, kept per browser. The kit
// toggle's track and knob in a --hit-min button (the kit row is full width and takes no aria-label), named by its
// aria-label and title. The bar has no width to spare for a visible word, so from 1024 to 1439 px Hold to pause takes
// its phone look (the icon, the same aria-label, title and 1.2 s hold), which gives back more width than the switch
// takes: no width is tighter than before.
const CSS = `
.hq-top__pause { touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.hq-btn > .hq-top__fill { position: absolute; inset: 0 auto 0 0; z-index: 0; background: color-mix(in oklch, var(--bad) 22%, transparent); }
@media (max-width: 1023.98px) {
  .hq-btn.hq-top__pause { width: var(--hit-min); height: var(--hit-min); padding: 0; border-radius: var(--radius-btn); }
  .hq-btn.hq-top__pause svg { width: 16px; height: 16px; }
}
/* the mark link is a --hit-min target on the phone and on any touch screen; desktop with a mouse keeps its 40 px */
@media (max-width: 1023.98px), (pointer: coarse) { .hq-top__mark { min-height: var(--hit-min); } }
.kit-tg.hq-top__stream { flex: none; width: var(--hit-min); min-height: var(--hit-min); justify-content: center; padding: 0; border-radius: var(--radius-btn); }
@media (min-width: 1024px) and (max-width: 1439.98px) {
  .hq-btn.hq-top__pause { width: var(--hit-min); height: var(--hit-min); padding: 0; border-radius: var(--radius-btn); }
  .hq-btn.hq-top__pause svg { width: 16px; height: 16px; }
  .hq-top__pause > .flex > span { display: none; }
}
`;

const LINK: Record<Link, { word: string; dot: string; hint: string }> = {
  live: { word: 'Live', dot: 'bg-okfill', hint: 'Connected to Partwise' },
  offline: { word: 'Offline', dot: 'bg-line2', hint: 'Partwise does not answer; the banner says when it retries' },
  restarted: { word: 'Restarted', dot: 'bg-you', hint: 'Partwise restarted: reload from the banner' },
  unpaired: { word: 'Refused', dot: 'bg-you', hint: 'Partwise refused this page: reload from the banner' },
};

const capital = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const needLabel = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;   // the badge's spoken words

// the browser's own clock and its zone's short name ('14:05 CET', '14:05 local'), read again every 15 s
const clockNow = () => { const d = new Date(); return `${clockOf(d)} ${zoneLabel(d)}`; };
function useClock() {
  const [t, setT] = useState(clockNow);
  useEffect(() => { const id = setInterval(() => setT(clockNow()), 15000); return () => clearInterval(id); }, []);
  return t;
}

// Streamer mode: flipping it writes the flag, sends hq:streamer and reloads the page (setStreamerMode), so the page pass,
// the answers and the query cache all start over in the new mode. The first read holds until that reload.
function StreamerSwitch() {
  const [on] = useState(streamerOn);
  const flip = () => {
    try { setStreamerMode(!on); } catch (e) { toast(`Streamer mode not changed · ${e instanceof Error ? e.message : 'storage refused'}`); }
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Streamer mode"
      title={on ? 'Streamer mode is on: names, emails and paths show as labels' : 'Streamer mode: show labels in place of names, emails and paths'}
      data-on={on || undefined}
      className="kit-tg hq-top__stream"
      onClick={flip}
    >
      <ToggleStyle />
      <span className="kit-tg__track" aria-hidden><span className="kit-tg__knob" /></span>
    </button>
  );
}

// Press and hold for 1.2 s: a pause stops every running seat run, so a click alone never does it. Works by finger
// (no text selection, no touch callout or context menu, no browser pan; a cancelled touch resets the bar) and by
// keyboard (hold Space or Enter). Resume is one tap.
function HoldToPause({ paused }: { paused: boolean }) {
  const qc = useQueryClient();
  const [p, setP] = useState(0);
  const timer = useRef<number | null>(null);
  const start = useRef(0);
  const m = useMutation({
    mutationFn: () => (paused ? api.resumeAll() : api.pauseAll()),
    onSettled: () => qc.invalidateQueries({ queryKey: ['overview'] }),
  });
  useEffect(() => () => { if (timer.current) cancelAnimationFrame(timer.current); }, []);
  const stop = () => { if (timer.current) cancelAnimationFrame(timer.current); timer.current = null; setP(0); };
  const tick = () => {
    const v = Math.min(1, (performance.now() - start.current) / 1200);
    setP(v);
    if (v >= 1) { stop(); m.mutate(); return; }
    timer.current = requestAnimationFrame(tick);
  };
  const down = () => {
    if (m.isPending || timer.current) return;
    if (paused) { m.mutate(); return; }
    start.current = performance.now();
    timer.current = requestAnimationFrame(tick);
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>, on: boolean) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (on && !e.repeat) down(); else if (!on) stop();
  };
  const label = m.isPending ? 'Working...' : paused ? 'Resume' : p > 0 ? 'Keep holding' : 'Hold to pause';
  return (
    <button
      type="button"
      onPointerDown={down}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => key(e, true)}
      onKeyUp={(e) => key(e, false)}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
      className={clsx('hq-btn hq-btn--sm hq-top__pause shrink-0', paused ? 'hq-btn--you' : 'hq-btn--bad')}
      aria-label={label}
      title={paused ? 'Resume all work' : 'Press and hold to pause every run slot'}
    >
      {!paused && <span className="hq-top__fill" style={{ width: `${p * 100}%` }} aria-hidden />}
      <span className="flex items-center gap-1.5">
        {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
        <span className="hidden lg:inline">{label}</span>
      </span>
    </button>
  );
}

export function TopBar({ ov, route }: { ov?: Overview; route: string }) {
  const counts = useCounts();
  const link = LINK[useLink()];
  const clock = useClock();
  const active = navKeyOf(route, DESKTOP_NAV);
  const mode = ov?.mode?.active ? (MODE_LABELS as Record<string, string>)[ov.mode.active] || capital(ov.mode.active) : '';   // the stored id 'vacation' reads Away (modes.js MODE_LABELS)
  return (
    <header className="sticky top-0 z-[var(--z-bar)] border-b border-line bg-bg2/80 backdrop-blur-[20px]">
      <style href="hq-topbar" precedence="default">{CSS}</style>
      <div className="mx-auto flex h-[var(--topbar-h)] max-w-[1400px] items-center gap-3 px-4 sm:px-6 lg:h-[var(--topbar-h-lg)] lg:gap-4">
        <a href="#/overview" className="hq-top__mark flex min-h-10 shrink-0 items-center gap-2 rounded-lg font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-you">
          <span className="grid size-6 place-items-center rounded-md border border-line2"><span className="size-2 rounded-full bg-okfill" /></span>
          Partwise
        </a>
        <nav aria-label="Pages" className="hidden items-center gap-0.5 text-[13px] lg:flex">
          {DESKTOP_NAV.map((n) => (
            <a
              key={n.key}
              href={n.hash}
              aria-current={n.key === active ? 'page' : undefined}
              className={clsx(
                'flex min-h-[var(--hit-min)] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-you',
                n.key === active ? 'bg-card2 text-text' : 'text-text2 hover:bg-card hover:text-text',
              )}
            >
              {n.label}
              {n.key === 'inbox' && <Badge count={counts.needsYou} tone="needs" label={needLabel(counts.needsYou)} />}
            </a>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap text-[13px] lg:ml-auto lg:flex-none lg:justify-end">
          <span className="hidden font-mono text-text3 tabular xl:inline">{clock}</span>
          <span className="hidden text-text3 xl:inline" aria-hidden>·</span>
          {mode && <><span className="text-text2">{mode}</span><span className="text-text3" aria-hidden>·</span></>}
          <span className="flex items-center gap-1.5 text-text3" title={link.hint}>
            <span className={clsx('size-1.5 shrink-0 rounded-full', link.dot)} aria-hidden />
            {link.word}
          </span>
        </div>
        <StreamerSwitch />
        <HoldToPause paused={!!ov?.mode?.paused?.on} />
      </div>
    </header>
  );
}
