// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useEffect, useState, type PointerEvent } from 'react';
import { localClock, localTime, localZone, timeText } from '@lib/time.js';
import { KERNEL_LABEL, LAG_LABEL, LAG_SERIES, MEMORY_KIND_COLUMN, MEMORY_KIND_LABEL, MEMORY_NOTE } from '@lib/vm/plain-words.js';
import { EmptyState, EMPTY_COPY } from '../../components/kit/EmptyState';
import { Label, Skeleton } from '../../components/ui';
import { call } from '../../lib/api';
import { FRESH_MS, GAP_MS, Graph, type GraphPoint } from './Graph';
import type { HRow } from './Resources';

// The three Health charts, from what HQ serves; a field an answer lacks shows the kit's inline empty state, never an
// error. Each has its unit on the y axis and in its aria (GB or s):
//   Memory free, 24 h          history rows' availGB (docs/api/health.md), a failure line at 3 GB
//   Loop lag p99, 24 h         history rows' lagP99 in ms (health.md "Loop health"), shown in s, a line at 2 s
//   Disk free, 7 d             the rows' diskGB.C or freeDiskGB, then each other drive the rows' diskGB carries, in
//                              letter order; a line at 15 GB. A drive with no reading in any row is left out of the
//                              series and the label, so the chart never shows a series that cannot fill
// Each x axis ends at now. useHealthHistory reads the last 24 h of rows once (?history=all, about 1,400 rows) and
// then the newest 120 rows each minute, merged in by time, so a phone does not fetch the whole day every minute; a
// hole between the kept rows and the newest answer (a tab that slept) reads the whole day again. Resources reads the
// same rows.
// Memory is its own section under the charts: GET
// /api/v2/health?memory=1, read every 5 minutes while Health is open (useMemory). This build's
// server has no memory reader, so the route adds no rows (docs/api/health.md) and the section shows the kit's inline
// empty state. Charts here are one hue, so the nine buckets are small multiples, not nine colours: a row
// per bucket with its 24 h line (working set in GB, on its own scale from 0 to a round GB over its 24 h high, at least
// 1 GB so a 40 MB bucket's jitter stays flat; its low and high beside it),
// under three totals: Used; HQ-owned (live server, seat runs, test suites, scratch servers, other HQ children), its
// share of used in the lead line; Not HQ-owned (Claude sessions, your apps, Windows services, kernel or unattributed).
// The HQ-owned lines are the point: --text2 over a --sheen area, the rest --text3. A hover or tap on any line reads
// every row at that sample (one hairline down the rows, its time top right); local ticks under the lines, as many as fit
// the measured width (fitTicks). No rows: the kit's inline empty state; the newest row over 15 min old: "as of" and
// --stale.
export interface HealthHistory { rows: HRow[] }
const KEY = ['health-history-24h'];
const DAY_MS = 24 * 3600 * 1000;
const tOf = (r: { time?: unknown }) => (typeof r?.time === 'string' ? Date.parse(r.time) : NaN);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function useHealthHistory() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<HealthHistory> => {
      const read = async (all: boolean) => {
        const a = await call<{ history?: HRow[] } | null>('GET', all ? '/api/v2/health?history=all' : '/api/v2/health');
        return { rows: (Array.isArray(a?.history) ? a.history : []).filter((r) => r && Number.isFinite(tOf(r))) };
      };
      const keep = (h: HealthHistory): HealthHistory => {
        const from = Date.now() - DAY_MS;
        return { rows: h.rows.filter((r) => tOf(r) >= from).sort((a, b) => tOf(a) - tOf(b)) };
      };
      const prev = qc.getQueryData<HealthHistory>(KEY);
      if (!prev || !prev.rows.length) return keep(await read(true));
      const next = await read(false);
      const lastKept = tOf(prev.rows[prev.rows.length - 1]);
      if (next.rows.length && tOf(next.rows[0]) - lastKept > GAP_MS) return keep(await read(true));
      return keep({ rows: [...prev.rows, ...next.rows.filter((r) => tOf(r) > lastKept)] });
    },
    refetchInterval: 60000,
  });
}

// a memory row: MB as integers, null where a counter could not be read
interface MemRow { time: string; usedMB?: number | null; hqMB?: number | null; hqShare?: number | null; ws?: Record<string, number | null> }
const MEM_GAP_MS = 15 * 60 * 1000;   // three missed 5-minute samples
const zoneMs = (ms: number) => -new Date(ms).getTimezoneOffset() * 60000;
const HOUR_MS = 3600 * 1000;
function useMemory() {
  return useQuery({
    queryKey: ['health-memory-24h'],
    queryFn: async (): Promise<MemRow[]> => {
      const a = await call<{ memory?: { rows?: MemRow[] } } | null>('GET', '/api/v2/health?memory=1');
      return (Array.isArray(a?.memory?.rows) ? a.memory.rows : []).filter((r) => r && Number.isFinite(tOf(r))).sort((x, y) => tOf(x) - tOf(y));
    },
    refetchInterval: 5 * 60000,
    staleTime: 60000,
  });
}
// The table's lines: three totals, each over its buckets (BUCKETS); hq marks the HQ-owned ones.
interface MemLine { key: string; name: string; hq: boolean; total: boolean; pick: (r: MemRow) => number | null }
const bucketLine = (hq: boolean) => ([key, name]: [string, string]): MemLine => ({ key, name, hq, total: false, pick: (r) => num(r.ws?.[key]) });
const MEM_LINES: MemLine[] = [
  { key: 'used', name: 'Used', hq: false, total: true, pick: (r) => num(r.usedMB) },
  { key: 'hq', name: 'Partwise-owned', hq: true, total: true, pick: (r) => num(r.hqMB) },
  ...([['live', 'Partwise server'], ['seat', 'Part runs'], ['test', 'Test suites'], ['scratch', 'Scratch servers'], ['hqOther', 'Other Partwise']] as [string, string][]).map(bucketLine(true)),
  { key: 'rest', name: 'Not Partwise-owned', hq: false, total: true, pick: (r) => { const u = num(r.usedMB), h = num(r.hqMB); return u == null || h == null ? null : Math.max(0, u - h); } },
  ...([['claude', 'Run slot sessions'], ['apps', 'Your apps'], ['services', 'Windows services'], ['kernel', KERNEL_LABEL]] as [string, string][]).map(bucketLine(false)),
];
// MB as GB: one decimal from 1 GB, two below
const gbFmt = (mb: number) => (mb / 1024).toFixed(mb >= 1024 ? 1 : 2);
type Pt = { t: number; v: number };
// a line's own top in GB, as Graph.tsx's y axis: 1, 2, 4, 5 or 10 times a power of ten
function topOf(x: number) {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 4, 5]) if (m * p >= x) return m * p;
  return 10 * p;
}
// local ticks every step across the window: '06:00', and midnight as its day ('Sun')
function localTicks(t0: number, t1: number, step: number) {
  const out: { t: number; text: string }[] = [];
  for (let t = Math.ceil((t0 + zoneMs(t0)) / step) * step - zoneMs(t0); t <= t1; t += step) {
    const hm = localTime(t);
    out.push({ t, text: hm === '00:00' ? localClock(t).slice(0, 3) : hm });
  }
  return out;
}
// the shared axis's labels for its measured width, as Graph.tsx: the smallest step whose labels sit a label and a gap
// apart, at most 8, none past the left edge or into the zone word at the end (time.js localZone, read at render: the
// browser's short zone name when it is letters, else 'local'); a phone's narrow width until measured
const CHAR_PX = 6.5, LABEL_GAP_PX = 12, NARROW_PX = 240;
function fitTicks(t0: number, t1: number, width: number | null, zone: string) {
  const w = width && width > 0 ? width : NARROW_PX;
  const room = w - (zone.length * CHAR_PX + LABEL_GAP_PX);
  for (const h of [1, 2, 3, 4, 6, 8, 12, 24]) {
    if (((h * HOUR_MS) / (t1 - t0)) * w < 5 * CHAR_PX + LABEL_GAP_PX) continue;
    const ticks = localTicks(t0, t1, h * HOUR_MS).map((k) => ({ ...k, left: ((k.t - t0) / (t1 - t0)) * 100 }))
      .filter((k) => { const x = (k.left / 100) * w, half = (k.text.length * CHAR_PX) / 2; return x >= half && x + half <= room; });
    if (ticks.length <= 8) return ticks;
  }
  return [];
}
function useWidth() {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [w, setW] = useState<number | null>(null);
  useEffect(() => {
    if (!node) return;
    const measure = () => setW(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure); }
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return { ref: setNode, w };
}
// the row nearest to t (rows oldest first), or -1 when none is within a missed sample's gap
function nearestRow(rows: MemRow[], t: number) {
  let lo = 0, hi = rows.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (tOf(rows[mid]) < t) lo = mid; else hi = mid; }
  const k = Math.abs(tOf(rows[lo]) - t) <= Math.abs(tOf(rows[hi]) - t) ? lo : hi;
  return Math.abs(tOf(rows[k]) - t) <= MEM_GAP_MS ? k : -1;
}
// one line's 24 h: x 0 to 1000 across the window, y from 0 at the bottom to its own top; a missing reading or a gap
// over MEM_GAP_MS breaks it (segments), a lone reading is a dot
function Spark({ segs, x, top, hq, at }: { segs: Pt[][]; x: (t: number) => number; top: number; hq: boolean; at: number | null }) {
  const y = (v: number) => 98 - (Math.min(Math.max(v, 0), top) / top) * 90;
  const line = (s: Pt[]) => s.map((p, k) => `${k ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  return (
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
      <line x1={0} x2={1000} y1={98} y2={98} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {hq && segs.map((s, k) => s.length > 1 && <path key={`a${k}`} d={`${line(s)}L${x(s[s.length - 1].t).toFixed(1)},98L${x(s[0].t).toFixed(1)},98Z`} fill="var(--sheen)" />)}
      {segs.map((s, k) => (
        <path key={k} d={s.length > 1 ? line(s) : `${line(s)}L${x(s[0].t).toFixed(1)},${y(s[0].v).toFixed(1)}`} fill="none" stroke={hq ? 'var(--text2)' : 'var(--text3)'}
          strokeWidth={s.length > 1 ? 1.5 : 3} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      ))}
      {at != null && <line x1={x(at)} x2={x(at)} y1={0} y2={100} stroke="var(--line2)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
// the columns every row shares: name, 24 h line, the value now (or at the hovered sample), low to high (from 640 px)
const MEM_GRID = 'grid min-w-0 grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_4.25rem] items-center gap-x-3 sm:grid-cols-[11rem_minmax(0,1fr)_4.5rem_7.5rem]';

function Memory() {
  const mq = useMemory();
  const tick = useNow(30000);
  const now = Math.max(tick, mq.dataUpdatedAt || 0);
  const [hover, setHover] = useState<number | null>(null);
  const axis = useWidth();
  const t0 = now - DAY_MS;
  const zone = localZone(now);
  const rows = (mq.data || []).filter((r) => tOf(r) >= t0);
  const last = rows.length ? rows[rows.length - 1] : null;
  const k = hover == null ? -1 : nearestRow(rows, hover);
  const shown = k >= 0 ? rows[k] : last;
  const at = k >= 0 ? tOf(rows[k]) : null;
  const stale = last && now - tOf(last) > MEM_GAP_MS ? last.time : null;
  const right = at != null ? timeText(at, now) : stale ? `as of ${timeText(stale, now)}` : '24 h';
  const x = (t: number) => ((Math.min(Math.max(t, t0), now) - t0) / DAY_MS) * 1000;
  const lines = MEM_LINES.map((l) => {
    const segs: Pt[][] = [];
    let cur: Pt[] = [], prev = -Infinity;
    for (const r of rows) {
      const t = tOf(r), v = l.pick(r);
      if (v == null || t - prev > MEM_GAP_MS) { if (cur.length) segs.push(cur); cur = []; }
      if (v != null) cur.push({ t, v });
      prev = t;
    }
    if (cur.length) segs.push(cur);
    const vs = segs.flat().map((p) => p.v);
    const low = vs.length ? Math.min(...vs) : null, high = vs.length ? Math.max(...vs) : null;
    return { ...l, segs, low, high, top: topOf(Math.max(1, ((high || 0) / 1024) * 1.1)) * 1024 };
  });
  const hqMB = shown ? num(shown.hqMB) : null, usedMB = shown ? num(shown.usedMB) : null;
  const share = shown && num(shown.hqShare) != null ? Math.round((shown.hqShare as number) * 100) : null;
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) setHover(t0 + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * DAY_MS);
  };

  return (
    <section aria-label="Memory" className="mt-section space-y-stack">
      <Label>Memory</Label>
      <div className="glass min-w-0 p-4 lg:p-5">
        <div className="flex h-4 min-w-0 items-center gap-2">
          <Label className="min-w-0 truncate">{MEMORY_KIND_LABEL}</Label>
          <span className="ml-auto shrink-0 font-mono text-[11.5px] text-text3 tabular">{right}</span>
        </div>
        {mq.isLoading ? (
          <div className="mt-2 space-y-2"><Skeleton className="h-[26px] w-40" /><Skeleton className="h-3 w-56" /><Skeleton className="h-[300px] w-full rounded-xl" /></div>
        ) : !rows.length ? (
          <div className="mt-3 flex h-[120px] items-center border-b border-line"><EmptyState size="inline" title={EMPTY_COPY.health.title} body={EMPTY_COPY.health.body} /></div>
        ) : (
          <div className={clsx(stale && 'is-stale')}>
            <div className="mt-2 flex min-h-[30px] min-w-0 flex-wrap items-baseline gap-x-1.5">
              {hqMB != null
                ? <><span className="[font:var(--type-numeral)] tracking-[-.03em] text-text tabular-nums">{gbFmt(hqMB)}</span><span className="text-[13px] text-text3">GB Partwise-owned{share != null ? `, ${share}%` : ''} of {usedMB != null ? `${gbFmt(usedMB)} GB` : 'memory'} used</span></>
                : <span className="[font:var(--type-numeral)] tracking-[-.03em] text-text3">-</span>}
            </div>
            <p className="mt-1 truncate font-mono text-[11.5px] text-text3 tabular">{MEMORY_NOTE}</p>
            <div className="mt-3">
              <div className={clsx(MEM_GRID, 'pb-1')}>
                <Label>{MEMORY_KIND_COLUMN}</Label><Label>Last 24 h</Label><Label className="text-right">{at != null ? localTime(at) : 'Now'}</Label><Label className="hidden text-right sm:block">Low to high</Label>
              </div>
              {lines.map((l) => {
                const v = shown ? l.pick(shown) : null, latest = last ? l.pick(last) : null;
                return (
                  <div key={l.key} className={clsx(MEM_GRID, 'pb-1', l.total && l.key !== 'used' ? 'mt-1 border-t border-line pt-2' : 'pt-1')}>
                    <span className={clsx('min-w-0 truncate', l.total ? 'text-[13px] font-medium text-text' : 'pl-3 text-[12.5px] text-text2')} title={l.name}>{l.name}</span>
                    <div role="img" aria-label={`${l.name}, last 24 h: ${latest == null ? 'no reading' : `${gbFmt(latest)} GB`}${l.low != null && l.high != null ? `, low ${gbFmt(l.low)}, high ${gbFmt(l.high)} GB` : ''}`}
                      className="relative h-6 cursor-crosshair touch-pan-y" onPointerMove={onMove} onPointerDown={onMove}
                      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }} onPointerCancel={() => setHover(null)}>
                      <Spark segs={l.segs} x={x} top={l.top} hq={l.hq} at={at} />
                    </div>
                    <span className="text-right font-mono text-[12.5px] text-text tabular">{v == null ? '-' : `${gbFmt(v)} GB`}</span>
                    <span className="hidden text-right font-mono text-[11.5px] text-text3 tabular sm:block">{l.low != null && l.high != null ? `${gbFmt(l.low)} to ${gbFmt(l.high)}` : ''}</span>
                  </div>
                );
              })}
              <div className={clsx(MEM_GRID, 'pt-1')}>
                <span />
                <div ref={axis.ref} aria-hidden className="relative h-4 font-mono text-ramp-2xs text-text3 tabular">
                  {fitTicks(t0, now, axis.w, zone).map((t) => <span key={t.t} className="absolute top-0 -translate-x-1/2" style={{ left: `${t.left}%` }}>{t.text}</span>)}
                  <span className="absolute right-0 top-0">{zone}</span>
                </div>
                <span />
                <span className="hidden sm:block" />
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

// A clock for the x axes: they end at now even while no new data arrives.
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

const points = (rows: HRow[], pick: (r: HRow) => number | null): GraphPoint[] => rows.map((r) => ({ t: tOf(r), v: pick(r) }));
// the newest reading's time when it is older than the series' freshness limit, for "as of"
function staleAt(pts: GraphPoint[], limit: number, now: number): string | null {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i].v != null) return now - pts[i].t > limit ? new Date(pts[i].t).toISOString() : null;
  return null;
}
const lagFmt = (v: number) => String(v < 1 ? Math.round(v * 100) / 100 : Math.round(v * 10) / 10);
export function Graphs() {
  const hq = useHealthHistory();
  const tick = useNow(30000);
  const now = Math.max(tick, hq.dataUpdatedAt || 0);
  const rows = hq.data?.rows || [];
  const loading = hq.isLoading;

  const mem = points(rows, (r) => num(r.availGB));
  const lag = points(rows, (r) => { const ms = num(r.lagP99); return ms == null ? null : ms / 1000; });
  const c = points(rows, (r) => num(r.diskGB?.C) ?? num(r.freeDiskGB));
  const cName = 'C';
  const others = [...new Set(rows.flatMap((r) => Object.keys(r.diskGB || {})))].filter((k) => /^[A-Z]$/.test(k) && k !== cName).sort()
    .map((k) => ({ name: k, points: points(rows, (r) => num(r.diskGB?.[k])) })).filter((s) => s.points.some((p) => p.v != null));

  return (
    <>
      <section aria-label="Graphs" className="space-y-stack">
        <Label>Graphs</Label>
        <div className="grid grid-cols-1 items-stretch gap-group lg:grid-cols-2 min-[90rem]:grid-cols-3">
          <Graph label="Memory free" unit="GB" window="24h" now={now} loading={loading} threshold={{ value: 3, tone: 'bad' }}
            series={[{ name: 'Memory', points: mem }]} stale={staleAt(mem, FRESH_MS, now)} />
          <Graph label={LAG_LABEL} unit="s" window="24h" now={now} loading={loading} threshold={{ value: 2, tone: 'bad' }} fmt={lagFmt}
            series={[{ name: LAG_SERIES, points: lag }]} stale={staleAt(lag, FRESH_MS, now)} />
          <Graph label={`Disk free ${[cName, ...others.map((s) => s.name)].map((d) => `${d}:`).join(', ')}`} unit="GB" window="7d" now={now} loading={loading} threshold={{ value: 15, tone: 'bad' }}
            series={[{ name: cName, points: c, gapMs: GAP_MS }, ...others]}
            stale={staleAt(c, FRESH_MS, now)} />
        </div>
      </section>
      <Memory />
    </>
  );
}
