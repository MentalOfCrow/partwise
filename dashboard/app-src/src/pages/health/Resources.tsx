// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { Section } from '../../components/ui';
import { timeText } from '@lib/time.js';
import { FRESH_MS, Graph, type GraphPoint } from './Graph';

// One health history row (docs/api/health.md): a sample a minute from the HQ server, last 24 hours. Newer rows add
// lagP99, lagMax, rssMB and spawnsPerMin on the real HQ folder, and diskGB, free GB per drive letter. Older rows lack them.
export interface HRow {
  time: string; availGB: number | null; commitPct: number | null; workers: number | null; claude: number | null; node: number | null; browsers: number | null; freeDiskGB: number | null;
  lagP99?: number | null; lagMax?: number | null; rssMB?: number | null; spawnsPerMin?: number | null; diskGB?: Record<string, number | null> | null;
}

// The resource guard's default commit line: a caution limit, the guard holds new runs there.
const COMMIT_LINE = 80;
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pts = (rows: HRow[], pick: (r: HRow) => number | null): GraphPoint[] => rows.map((r) => ({ t: Date.parse(r.time), v: pick(r) }));
const whole = (v: number) => String(Math.round(v));

// Resources (in More checks; memory and disk sit in the Graphs): commit charge, seat runs, processes and headless
// browsers over the last 24 hours, each a graph whose x axis ends at now, its unit on the y axis and in its aria ('%',
// or the thing counted: runs, processes, browsers). A gap of over 3 min (HQ was down) breaks the line; a reading the
// rows lack shows the kit's inline empty state.
export function Resources({ rows, loading, error, now = Date.now() }: { rows: HRow[] | null; loading: boolean; error: string | null; now?: number }) {
  const list = rows || [];
  const last = list.length ? list[list.length - 1] : null;
  const right = last ? `Last 24 h · as of ${timeText(last.time, now)}` : 'Last 24 h';
  const stale = last && now - Date.parse(last.time) > FRESH_MS ? last.time : null;
  const busy = loading && !rows;
  return (
    <Section title="Resources" right={right}>
      {error && !rows && <div className="text-[13px] text-bad">Health history did not load.</div>}
      <div className="grid grid-cols-1 items-stretch gap-group sm:grid-cols-2 min-[90rem]:grid-cols-4">
        <Graph label="Commit charge" unit="%" window="24h" now={now} loading={busy} stale={stale} fmt={whole} threshold={{ value: COMMIT_LINE, tone: 'hi' }}
          series={[{ name: 'Commit', points: pts(list, (r) => n(r.commitPct)) }]} />
        <Graph label="Part runs" unit="runs" window="24h" now={now} loading={busy} stale={stale} fmt={whole}
          series={[{ name: 'Runs', points: pts(list, (r) => n(r.workers)) }]} />
        <Graph label="Processes" unit="processes" window="24h" now={now} loading={busy} stale={stale} fmt={whole}
          series={[{ name: 'Run slots', points: pts(list, (r) => n(r.claude)) }, { name: 'Node', points: pts(list, (r) => n(r.node)) }]} />
        <Graph label="Headless browsers" unit="browsers" window="24h" now={now} loading={busy} stale={stale} fmt={whole}
          series={[{ name: 'Browsers', points: pts(list, (r) => n(r.browsers)) }]} />
      </div>
    </Section>
  );
}
