// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { ChevronRight, Hourglass } from 'lucide-react';
import { runsCardOf, type RunRow } from '@lib/vm/overview.js';
import { Button } from './Button';
import { EmptyState } from './kit/EmptyState';
import { Glyph } from './kit/Glyph';
import { LoneSection, Skeleton } from './ui';

// The Overview's runs card: the page's one lone section, centred on wide screens and full width on
// phones (LoneSection, the layout rule). It shows only what the answer carries:
//   - each live run: its plain part title (a link to its task, #/tasks/<id>), its slot, whether it works or reviews,
//     and how long it has been at it (dashboard/lib/vm/overview.js runRowOf)
//   - a slots line, busy of total
//   - a limit line only while a limit holds (the reset time the CLI reported, in the viewer's local time) or while the
//     limit reading cannot be read
//   - the kit EmptyState when nothing runs; skeleton rows in their final sizes while the answer loads; one line and Try
//     again when it fails
// No attribute holds a value from the answer (no title, no data-*), so streamer mode's swap is all there is to read.
// Every row link is at least 44 px tall (--hit-min).

// The answer's new fields, typed here (lib/api.ts keeps its older Overview type; trimming it is a follow-up)
export interface Run { task: string; part: number; kind: string; slot: string; title: string | null; since: string | null }
export interface RunSlots { total: number; busy: number; free: number }
export interface LimitMeter { pct: number | null; resetsAt: string | null }
export interface RunLimit { held: boolean | null; until: string | null; reason: string; unreadable: string; reading: { session: LimitMeter | null; week: LimitMeter | null } | null }
export interface RunsAnswer { runs?: Run[]; slots?: RunSlots; limit?: RunLimit }

const CSS = `
.rc-card { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; padding: var(--space-6) var(--space-6) var(--space-5); }
.rc-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; column-gap: var(--space-4); row-gap: var(--space-2); min-width: 0; }
.rc-title { margin: 0; font: var(--type-label); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.rc-slots { font: var(--type-meta); font-variant-numeric: tabular-nums; color: var(--text2); }
.rc-slots--skel { display: inline-block; width: 8em; height: 1em; }
.rc-limit { display: flex; align-items: flex-start; gap: var(--space-3); margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-card); border: 1px solid var(--line); background: var(--bg2); font: var(--type-body); color: var(--warn); }
.rc-limit--bad { color: var(--bad); }
.rc-limit svg { flex: none; width: 14px; height: 14px; margin-top: 3px; }
.rc-list { display: flex; flex-direction: column; gap: var(--space-2); margin: 0; padding: 0; list-style: none; min-width: 0; }
.rc-row {
  display: flex; align-items: center; gap: var(--space-4); min-width: 0; min-height: max(var(--hit-min), 56px); box-sizing: border-box;
  padding: var(--space-3) var(--space-4); border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--bg2);
  color: var(--text); text-decoration: none; -webkit-tap-highlight-color: transparent;
}
a.rc-row:hover { border-color: var(--line2); }
a.rc-row:focus-visible { outline: 2px solid var(--you); outline-offset: 2px; }
.rc-row__main { display: flex; flex: 1; flex-direction: column; gap: var(--space-1); min-width: 0; }
.rc-row__title { font: var(--type-body); color: var(--text); overflow-wrap: anywhere; }
.rc-row__meta { font: var(--type-meta); font-variant-numeric: tabular-nums; color: var(--text3); }
.rc-row__go { flex: none; width: 14px; height: 14px; color: var(--text3); }
.rc-row--skel { min-height: max(var(--hit-min), 56px); border-radius: var(--radius-card); }
.rc-err { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-4); min-width: 0; margin: 0; font: var(--type-body); color: var(--text2); }
.rc-err > span { flex: 1; min-width: 0; }
@media (min-width: 1024px) { .rc-card { padding: var(--space-8) var(--space-8) var(--space-7); } }
`;

function RunLine({ row }: { row: RunRow }) {
  const meta = [row.slot, row.kindWord, row.ranFor].filter(Boolean).join(' · ');
  const inner = (
    <>
      <Glyph state={row.glyph} live={row.kind === 'work'} label={row.kindWord || 'Run'} />
      <span className="rc-row__main">
        <span className="rc-row__title">{row.title}</span>
        {meta ? <span className="rc-row__meta">{meta}</span> : null}
      </span>
      {row.href ? <ChevronRight className="rc-row__go" aria-hidden /> : null}
    </>
  );
  return row.href ? <a className="rc-row" href={row.href}>{inner}</a> : <div className="rc-row">{inner}</div>;
}

// answer: the overview answer (its runs, slots and limit), undefined until it lands; failed: that query failed.
export function RunsCard({ answer, failed = false, onRetry }: { answer?: RunsAnswer; failed?: boolean; onRetry?: () => void }) {
  const card = runsCardOf(answer, Date.now());
  const loading = card.state === 'loading';
  return (
    <LoneSection label="Runs">
      <style href="runs-card" precedence="default">{CSS}</style>
      <div className="glass rc-card" aria-busy={(loading && !failed) || undefined}>
        <div className="rc-head">
          <h2 className="rc-title">Runs</h2>
          {card.slotsLine ? <span className="rc-slots">{card.slotsLine}</span> : loading && !failed ? <Skeleton className="rc-slots--skel" /> : null}
        </div>
        {card.limit ? (
          <p className={clsx('rc-limit', card.limit.tone === 'bad' && 'rc-limit--bad')} role="status">
            <Hourglass aria-hidden />
            <span>{card.limit.text}</span>
          </p>
        ) : null}
        {loading && failed ? (
          <p className="rc-err" role="alert">
            <Glyph state="failed" />
            <span>Runs didn&apos;t load. Probably a blip, give it another go.</span>
            {onRetry ? <Button size="sm" onClick={onRetry}>Try again</Button> : null}
          </p>
        ) : loading ? (
          <div className="rc-list" aria-hidden>
            {[0, 1, 2].map((i) => <Skeleton key={i} className="rc-row--skel" />)}
          </div>
        ) : card.rows.length ? (
          <ul className="rc-list">
            {card.rows.map((row, i) => <li key={`${row.key}#${i}`}><RunLine row={row} /></li>)}
          </ul>
        ) : card.empty ? (
          <EmptyState size="inline" title={card.empty.title} body={card.empty.body} />
        ) : null}
      </div>
    </LoneSection>
  );
}

export default RunsCard;
