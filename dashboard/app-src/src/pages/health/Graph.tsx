// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { useEffect, useState, type PointerEvent, type ReactNode } from 'react';
import { localClock, localTime, localZone, timeText } from '@lib/time.js';
import { EmptyState, EMPTY_COPY } from '../../components/kit/EmptyState';
import { Label, Skeleton } from '../../components/ui';

// Graph: plain SVG, no chart library, tokens only. A 1.5 px line in --text2 with the area under it in --sheen (a
// second series is --text3 and dotted, a failure series --bad and dotted, each named in the legend line), a dashed
// threshold line (--bad for a failure limit, --hi for a caution limit) with its value and unit, the current value large
// in --type-numeral top left with its unit, the window top right in --type-meta, a plot 120 px tall on the phone and
// 160 px on desktop whose x axis ends at now. A gap between two points longer than the series' gapMs (3 min for minute
// rows) breaks the line. Axes: at most 3 y ticks from 0 to a round top, the top one with the unit ('16 GB', '100%',
// '4 runs'; whole counts get a whole middle tick), and x ticks in local time that fit the plot's own measured width (the
// smallest step that keeps the labels a label and a gap apart, at most 8, none past an edge), the zone at the axis end
// (time.js localZone: the browser's short zone name when it is letters, else 'local').
// The value and the legend keep a short unit (GB, %, s); a count word goes on the axis, the range and the aria. States: loading
// (a skeleton of the final height), no points (the kit's inline empty state), stale (--stale opacity and "as of
// 09:12"). A tap or hover shows the values and the local time at that point. Every graph has the same rows, so a row of
// graphs lines up. latest (Changes per day): a word after each series name for the newest point while none is hovered
// ("Landed today: 9"), in the aria too. The plot's aria-label says it in plain words: the window, the latest value with
// its unit, low and high, the limit line and how old it is.
export interface GraphPoint { t: number; v: number | null }
export interface GraphSeries { name: string; points: GraphPoint[]; tone?: 'bad'; gapMs?: number }
export interface GraphThreshold { value: number; tone: 'bad' | 'hi' }
export interface GraphProps {
  label: string;
  unit: string;
  window: '24h' | '7d';
  series: GraphSeries[];
  threshold?: GraphThreshold | null;
  now: number;
  loading?: boolean;
  stale?: string | null;     // the time of the newest reading (ISO) when it is older than its freshness limit
  fmt?: (v: number) => string;
  latest?: string;           // the newest point's word after each series name while none is hovered ('today')
}

const HOUR = 3600 * 1000;
// the viewer's offset from UTC at a moment, so the ticks land on round local hours (as Graphs.tsx)
const zoneMs = (ms: number) => -new Date(ms).getTimezoneOffset() * 60000;
const SPAN: Record<GraphProps['window'], number> = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR };
const SPAN_TEXT: Record<GraphProps['window'], string> = { '24h': '24 h', '7d': '7 d' };
const SPAN_WORDS: Record<GraphProps['window'], string> = { '24h': '24 hours', '7d': '7 days' };
export const GAP_MS = 3 * 60 * 1000;
// a minute row older than this is stale ("as of"): a row a minute, read once a minute, a skipped sample allowed
export const FRESH_MS = 5 * 60 * 1000;
// the viewBox: x 0 to 1000 across the window, y 0 to 100 down; the plot keeps room above for the top tick label
const VW = 1000, TOP = 14, BOTTOM = 98;
// the x axis: the label steps (each divides a day or a week, so ticks land on round local hours and midnights), one
// mono character at 10.5 px with room to spare, the gap two labels keep, at most 8 labels, and the width assumed until
// the plot is measured (about the narrowest graph a phone shows); the zone word its times are in is read at render
const STEPS: Record<GraphProps['window'], number[]> = { '24h': [1, 2, 3, 4, 6, 8, 12, 24].map((h) => h * HOUR), '7d': [1, 2, 7].map((d) => d * 24 * HOUR) };
const CHAR_PX = 6.5, LABEL_GAP_PX = 12, MAX_LABELS = 8, NARROW_PX = 240;

const plain = (v: number) => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));
const tickText = (v: number) => String(Math.round(v * 100) / 100);
// a round top for the y axis whose half is round too: 1, 2, 4, 5 or 10 times a power of ten
function niceTop(x: number) {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 4, 5]) if (m * p >= x) return m * p;
  return 10 * p;
}
// local ticks every step from the window's start to now: '09:00' (midnight reads its day, 'Sat'), or the day for 7 d
function ticksOf(t0: number, t1: number, step: number, day: boolean) {
  const out: { t: number; text: string }[] = [];
  for (let t = Math.ceil((t0 + zoneMs(t0)) / step) * step - zoneMs(t0); t <= t1; t += step) {
    const hm = localTime(t);
    out.push({ t, text: day || hm === '00:00' ? localClock(t).slice(0, 3) : hm });
  }
  return out;
}
// the plot's width in px, measured (null before that, 0 while hidden, as in a closed More checks): the x labels fit
// the graph's own width, not the screen's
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
// the x labels for a width: the smallest step whose labels sit a label and a gap apart, at most MAX_LABELS of them,
// none past the left edge or into the zone word at the right end; none when not even one fits
function axisTicks(t0: number, t1: number, win: GraphProps['window'], width: number | null, zone: string) {
  const w = width && width > 0 ? width : NARROW_PX;
  const span = t1 - t0;
  const room = w - (zone.length * CHAR_PX + LABEL_GAP_PX);
  const widest = (win === '7d' ? 3 : 5) * CHAR_PX;
  for (const step of STEPS[win]) {
    if ((step / span) * w < widest + LABEL_GAP_PX) continue;
    const ticks = ticksOf(t0, t1, step, win === '7d').map((k) => ({ ...k, left: ((k.t - t0) / span) * 100 }))
      .filter((k) => { const x = (k.left / 100) * w, half = (k.text.length * CHAR_PX) / 2; return x >= half && x + half <= room; });
    if (ticks.length <= MAX_LABELS) return ticks;
  }
  return [];
}
type Pt = { t: number; v: number };
// the points inside the window, split where a reading is missing or the gap is too long
function segmentsOf(points: GraphPoint[], t0: number, gapMs: number) {
  const segs: Pt[][] = [];
  let cur: Pt[] = [];
  let prev = -Infinity;
  for (const p of points) {
    const ok = typeof p.v === 'number' && Number.isFinite(p.v);
    if (!ok || p.t - prev > gapMs) { if (cur.length) segs.push(cur); cur = []; }
    if (ok && p.t >= t0) cur.push({ t: p.t, v: p.v as number });
    prev = p.t;
  }
  if (cur.length) segs.push(cur);
  return segs;
}
// the series' point nearest to t, or null when none is within its gap
function nearest(pts: Pt[], t: number, gapMs: number): Pt | null {
  let lo = 0, hi = pts.length - 1;
  if (hi < 0) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].t < t) lo = mid; else hi = mid; }
  const best = Math.abs(pts[lo].t - t) <= Math.abs(pts[hi].t - t) ? pts[lo] : pts[hi];
  return Math.abs(best.t - t) <= gapMs ? best : null;
}
// the legend swatch: the series' own stroke
const strokeOf = (i: number, tone?: 'bad') => (tone === 'bad' ? 'var(--bad)' : i === 0 ? 'var(--text2)' : 'var(--text3)');
const dashOf = (i: number, tone?: 'bad') => (i === 0 && tone !== 'bad' ? undefined : '2 3');
function Swatch({ i, tone }: { i: number; tone?: 'bad' }) {
  return <svg width="14" height="6" className="shrink-0" aria-hidden><line x1="0" x2="14" y1="3" y2="3" stroke={strokeOf(i, tone)} strokeWidth={1.5} strokeDasharray={dashOf(i, tone)} /></svg>;
}

// The rows every graph has, with the same heights in every state; axisRef measures the x axis row.
function Frame({ head, value, caption, plot, ticks, staleBody, axisRef }: { head: ReactNode; value: ReactNode; caption: ReactNode; plot: ReactNode; ticks: ReactNode; staleBody?: boolean; axisRef?: (n: HTMLDivElement | null) => void }) {
  return (
    <div className="glass flex h-full min-w-0 flex-col p-4 lg:p-5">
      <div className="flex h-4 min-w-0 items-center gap-2">{head}</div>
      <div className={clsx('mt-2 flex h-[30px] min-w-0 items-baseline gap-1.5', staleBody && 'is-stale')}>{value}</div>
      <div className={clsx('mt-1 flex h-4 min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap font-mono text-[11.5px] text-text3 tabular', staleBody && 'is-stale')}>{caption}</div>
      <div className={clsx('relative mt-2 h-[120px] lg:h-[160px]', staleBody && 'is-stale')}>{plot}</div>
      <div ref={axisRef} aria-hidden className="relative mt-1 h-4 font-mono text-ramp-2xs text-text3 tabular">{ticks}</div>
    </div>
  );
}

export function Graph({ label, unit, window: win, series, threshold, now, loading, stale, fmt = plain, latest }: GraphProps) {
  const [hover, setHover] = useState<number | null>(null);
  const axis = useWidth();
  const span = SPAN[win];
  const t0 = now - span;
  if (loading) {
    return (
      <Frame axisRef={axis.ref} head={<Skeleton className="h-3 w-28" />} value={<Skeleton className="h-[26px] w-24 self-center" />} caption={<Skeleton className="h-3 w-36" />}
        plot={<Skeleton className="h-full w-full rounded-xl" />} ticks={<Skeleton className="mt-1 h-3 w-full" />} />
    );
  }
  const prepared = series.map((s, i) => {
    const gap = s.gapMs ?? GAP_MS;
    const pts = s.points.filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
    const segs = segmentsOf(pts, t0, gap);
    const visible = segs.flat();
    return { ...s, i, gap, segs, visible, last: visible.length ? visible[visible.length - 1] : null };
  });
  const values = prepared.flatMap((s) => s.visible.map((p) => p.v));
  const empty = !values.length;
  // whole counts get a top whose half is whole too, so the middle tick never reads '0.5 runs'
  const counts = values.every(Number.isInteger) && (!threshold || Number.isInteger(threshold.value));
  const round = niceTop(Math.max(0, ...values, threshold ? threshold.value : 0) * 1.1);
  const top = counts && round % 2 ? round + 1 : round;
  const x = (t: number) => ((Math.min(Math.max(t, t0), now) - t0) / span) * VW;
  const y = (v: number) => BOTTOM - (Math.max(0, Math.min(v, top)) / top) * (BOTTOM - TOP);
  const line = (s: Pt[]) => s.map((p, k) => `${k ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = (s: Pt[]) => `${line(s)}L${x(s[s.length - 1].t).toFixed(1)},${BOTTOM}L${x(s[0].t).toFixed(1)},${BOTTOM}Z`;

  // the hovered time snaps to the first series' nearest point (else any series')
  const snapped = hover == null ? null : prepared.map((s) => nearest(s.visible, hover, s.gap)).find(Boolean) || null;
  const at = snapped ? snapped.t : null;
  const shown = prepared.map((s) => (at == null ? s.last : nearest(s.visible, at, s.gap)));
  const main = shown[0] || null;
  // a value with its unit ('62%', '12.4 GB', '3 runs'); the big value and the legend keep only a short unit (GB, %, s),
  // so a count word that repeats the label does not crowd them, while the axis, the range and the aria still say it
  const short = unit.length <= 2;
  const withUnit = (s: string) => (!unit ? s : unit === '%' ? `${s}%` : `${s} ${unit}`);
  const text = (p: Pt | null) => (p ? withUnit(fmt(p.v)) : 'no reading yet');
  const legend = (p: Pt | null) => (p && !short ? fmt(p.v) : text(p));
  const newest = (name: string) => (latest ? `${name} ${latest}` : name);
  const nameOf = (name: string) => (at == null ? newest(name) : name);
  const multi = series.length > 1;
  const vs = !multi && prepared[0]?.visible.length ? prepared[0].visible.map((p) => p.v) : null;
  const range = vs ? `low ${fmt(Math.min(...vs))} · high ${withUnit(fmt(Math.max(...vs)))}` : '';
  const right = at != null ? timeText(at, now) : stale ? `as of ${timeText(stale, now)}` : SPAN_TEXT[win];

  const yTicks = [0, top / 2, top];
  const zone = localZone(now);
  const xTicks = axisTicks(t0, now, win, axis.w, zone);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) setHover(t0 + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * span);
  };
  const aria = empty ? `${label}, last ${SPAN_WORDS[win]}: no readings yet` : [
    `${label}, last ${SPAN_WORDS[win]}`,
    multi ? prepared.map((s) => `${newest(s.name)} ${text(s.last)}`).join(', ') : `Latest ${text(prepared[0]?.last ?? null)}${vs ? `, low ${fmt(Math.min(...vs))}, high ${withUnit(fmt(Math.max(...vs)))}` : ''}`,
    threshold ? `Limit line at ${withUnit(fmt(threshold.value))}` : '',
    stale ? `As of ${timeText(stale, now)}` : '',
  ].filter(Boolean).join('. ');

  return (
    <Frame
      staleBody={!!stale}
      axisRef={axis.ref}
      head={<><Label className="min-w-0 truncate">{label}</Label><span className="ml-auto shrink-0 font-mono text-[11.5px] text-text3 tabular">{right}</span></>}
      value={main
        ? <>{multi && <span className="text-[13px] text-text3">{nameOf(prepared[0].name)}:</span>}<span className="[font:var(--type-numeral)] tracking-[-.03em] text-text tabular-nums">{fmt(main.v)}</span>{unit && short && <span className="text-[13px] text-text3">{unit}</span>}</>
        : <span className="[font:var(--type-numeral)] tracking-[-.03em] text-text3">-</span>}
      caption={multi
        ? prepared.map((s, k) => <span key={s.name} className="flex items-center gap-1.5"><Swatch i={s.i} tone={s.tone} />{nameOf(s.name)}: {legend(shown[k])}</span>)
        : <span className="truncate">{range}</span>}
      plot={
        <div role="img" aria-label={aria} className="absolute inset-0 cursor-crosshair touch-pan-y"
          onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }} onPointerCancel={() => setHover(null)}>
          {empty ? <div className="absolute inset-0 flex cursor-default items-center border-b border-line"><EmptyState size="inline" title={EMPTY_COPY.health.title} body={EMPTY_COPY.health.body} /></div> : <>
          <svg viewBox={`0 0 ${VW} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            {yTicks.map((v) => <line key={v} x1={0} x2={VW} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
            {prepared[0] && !prepared[0].tone && prepared[0].segs.map((s, k) => <path key={`a${k}`} d={area(s)} fill="var(--sheen)" />)}
            {prepared.map((s) => s.segs.map((seg, k) => (
              <path key={`${s.i}-${k}`} d={seg.length > 1 ? line(seg) : `${line(seg)}L${x(seg[0].t).toFixed(1)},${y(seg[0].v).toFixed(1)}`} fill="none"
                stroke={strokeOf(s.i, s.tone)} strokeWidth={seg.length > 1 ? 1.5 : 4} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={seg.length > 1 ? dashOf(s.i, s.tone) : undefined} vectorEffect="non-scaling-stroke" />
            )))}
            {threshold && <line x1={0} x2={VW} y1={y(threshold.value)} y2={y(threshold.value)} stroke={threshold.tone === 'bad' ? 'var(--bad)' : 'var(--hi)'} strokeWidth={1} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />}
            {at != null && <line x1={x(at)} x2={x(at)} y1={0} y2={BOTTOM} stroke="var(--line2)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          {yTicks.map((v) => <span key={v} className="pointer-events-none absolute left-0 -translate-y-full font-mono text-ramp-2xs leading-none text-text3 tabular" style={{ top: `${y(v)}%` }}>{v === top ? withUnit(tickText(v)) : tickText(v)}</span>)}
          {threshold && <span className="pointer-events-none absolute right-0 -translate-y-full font-mono text-ramp-2xs leading-none text-text3 tabular" style={{ top: `${y(threshold.value)}%` }}>{withUnit(fmt(threshold.value))}</span>}
          {at != null && prepared.map((s, k) => shown[k] && (
            <span key={s.name} className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-bg" style={{ left: `${x(shown[k]!.t) / 10}%`, top: `${y(shown[k]!.v)}%`, background: strokeOf(s.i, s.tone) }} />
          ))}
          </>}
        </div>
      }
      ticks={<>{xTicks.map((k) => <span key={k.t} className="absolute top-0 -translate-x-1/2" style={{ left: `${k.left}%` }}>{k.text}</span>)}<span className="absolute right-0 top-0">{zone}</span></>}
    />
  );
}
