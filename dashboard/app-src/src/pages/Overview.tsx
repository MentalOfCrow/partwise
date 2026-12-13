// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { overviewLead } from '@lib/vm/health.js';
import { api } from '../lib/api';
import { useCounts } from '../lib/counts';
import { useHealthVerdict } from '../lib/health';
import { href } from '../lib/route';
import { Glyph } from '../components/kit/Glyph';
import { RunsCard, type RunsAnswer } from '../components/RunsCard';
import { ReserveTable } from '../components/ReserveTable';
import { StatusCards, useCountsReady, type OverviewTiles } from '../components/StatusCards';
import { Skeleton } from '../components/ui';

// The Overview: the header tiles (System, Needs you, Runs; components/StatusCards.tsx), the verdict line,
// then the runs card (components/RunsCard.tsx) and the Weekly reserve table (components/ReserveTable.tsx, its own
// section with its own GET /api/v2/reserve), two lone sections: centred on wide screens, full width on phones.
// - Every number is useCounts (lib/counts.ts), the one source the tab badge and the Needs you page header read.
// - The verdict: its lead, then "2 running · 3 free" in --text2. The lead is vm.overviewLead (dashboard/lib/vm/health.js)
//   over the pause, counts.needsYou and the health word: while new work is paused (the overview's mode) the paused glyph
//   and "Paused" in --bad; above 0 needs you "2 need you" in --warn, a link to Needs you; then the word #/health and the
//   More sheet show (lib/health.ts useHealthVerdict, the one status source) when it is not "All clear", a link to
//   Health in --bad with a problem or "Could not check", --warn with warnings only. "All clear" only when none of them
//   applies and the word is "All clear"; while the word has not answered, a skeleton in its place and no "All clear".
// - The runs card reads the runs, slots and limit of GET /api/v2/overview, the same builder GET /api/v2/counts uses.
// - Loading: tile, line and row skeletons in their final sizes; later visits paint from the persisted cache.
// - Every link and button here is at least 44 px (--hit-min) on touch.
const CSS = `
.ov { display: flex; flex-direction: column; gap: var(--space-10); min-width: 0; }
.ov-m { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

.ov-verdict {
  display: flex; flex-wrap: wrap; align-items: center; column-gap: var(--space-4); min-width: 0; min-height: var(--hit-min);
  margin: 0; font: var(--type-title); letter-spacing: -.01em; color: var(--text2);
}
.ov-verdict__sep { color: var(--text3); }
.ov-verdict__paused { color: var(--bad); }
.ov-verdict__need, .ov-verdict__health {
  display: inline-flex; align-items: center; min-height: var(--hit-min); color: var(--warn); text-decoration: none;
  border-radius: var(--radius-btn-s); -webkit-tap-highlight-color: transparent;
}
.ov-verdict__health.is-bad { color: var(--bad); }
.ov-verdict__need:hover, .ov-verdict__health:hover { text-decoration: underline; text-underline-offset: 3px; }
.ov-verdict__need:focus-visible, .ov-verdict__health:focus-visible { outline: 2px solid var(--you); outline-offset: 2px; }
.ov-verdict__skel { display: inline-block; width: 10em; max-width: 100%; height: 1.2em; }
.ov-verdict .kit-glyph { gap: var(--space-3); }

@media (min-width: 1024px) {
  .ov { gap: var(--space-12); }
}
`;

// The overview answer: needsYou, runs, slots, limit, mode, tasks, health, time (tools/lib/api/overview.mjs,
// docs/api/overview.md). lib/api.ts types the fields the shell reads; the tiles and the runs card type their own.
type OverviewNow = OverviewTiles & RunsAnswer;

// onWord hands the health word to the header row's System tile, so the page mounts useHealthVerdict once, here
function Verdict({ paused, onWord }: { paused: boolean; onWord: (word: string | null) => void }) {
  const c = useCounts();
  const ready = useCountsReady();
  const { word } = useHealthVerdict();   // the word #/health and the More sheet show
  useEffect(() => { onWord(word); }, [word, onWord]);
  if (!ready) return <div className="ov-verdict" aria-busy><Skeleton className="h-5 w-56 max-w-full" /></div>;
  const lead = overviewLead({ paused, needsYou: c.needsYou, word });
  const parts: ReactNode[] = lead.parts.map((p) => {
    if (p.key === 'paused') return <span key="paused" className="ov-verdict__paused"><Glyph state="paused" word={p.text} /></span>;
    if (p.key === 'need') {
      const n = String(p.count);
      return (
        <a key="need" className="ov-verdict__need" href={href('inbox')}>
          <Glyph state="needs" word={<><span className="ov-m">{n}</span>{p.text.slice(n.length)}</>} />
        </a>
      );
    }
    if (p.key === 'health') return <a key="health" className={`ov-verdict__health${p.tone === 'bad' ? ' is-bad' : ''}`} href={href('health')}>{p.text}</a>;
    return <span key={p.key}>{p.text}</span>;
  });
  if (lead.pending) parts.push(<span key="checking" className="skeleton ov-verdict__skel" aria-hidden />);
  parts.push(<span key="running"><span className="ov-m">{c.working}</span> running</span>);
  parts.push(<span key="free"><span className="ov-m">{c.freeSeats}</span> free</span>);
  return (
    <h1 className="ov-verdict" aria-busy={lead.pending || undefined}>
      {parts.flatMap((p, i) => (i ? [<span key={`sep-${i}`} className="ov-verdict__sep">·</span>, p] : [p]))}
    </h1>
  );
}

export default function Overview() {
  // main.tsx gives this key its poll; App.tsx, the top bar and the banner read the same ['overview'] answer for the pause
  const ov = useQuery({ queryKey: ['overview'], queryFn: api.overview });
  const data = ov.data as unknown as OverviewNow | undefined;
  const [word, setWord] = useState<string | null>(null);   // the verdict line's health word, for the System tile
  return (
    <div className="ov">
      <style href="overview-page" precedence="default">{CSS}</style>
      <StatusCards ov={data} slots={data?.slots} word={word} />
      <Verdict paused={data?.mode?.paused?.on === true} onWord={setWord} />
      <RunsCard answer={data} failed={ov.isError} onRetry={() => { void ov.refetch(); }} />
      <ReserveTable />
    </div>
  );
}
