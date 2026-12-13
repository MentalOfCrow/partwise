// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Play } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Chip } from '../../components/Button';
import { EmptyState } from '../../components/kit/EmptyState';
import { Bar, Label, Section, Skeleton } from '../../components/ui';
import { legacyApi } from '../../lib/legacy';
import { seatColor } from '../../lib/colors';
import { ago, usd } from '../../lib/format';
import { href } from '../../lib/route';
import { timeText } from '@lib/time.js';

// GET /api/v2/guard (docs/api/guard.md): blocked tool calls, paused workers and parts, today's API key spend.
interface Violation { time: string; seat: string | null; task: string | null; part: number | null; role: string | null; rule: string | null; tool: string | null; head: string | null; action: string | null }
interface PausedSeat { seat: string; since: string | null; rule: string | null; task: string | null; part: number | null; reason: string | null }
interface PausedPart { task: string; part: number; title: string | null; seat: string | null; since: string | null; rule: string | null; reason: string | null }
interface GuardState {
  violations?: Violation[]; pausedSeats?: PausedSeat[]; pausedParts?: PausedPart[];
  apiSpend?: { since: string; orgs: Record<string, { usd: number; capUsd: number; perPartUsd: number }> } | null;
}

const RULE: Record<string, string> = { billing: 'a billing page', 'outside-worktree': 'writing outside its worktree' };
// a small text link or button. With a mouse its after: box is the hit area; on touch the element itself is
// --hit-min tall (a phone measures the target it taps), and its negative margins keep the text where it was.
const TAP = 'relative after:absolute after:-inset-x-1 after:-inset-y-3 pointer-coarse:-my-3 pointer-coarse:inline-flex pointer-coarse:min-h-[var(--hit-min)] pointer-coarse:items-center pointer-coarse:after:inset-0';
const ruleText = (r: string | null) => (r ? RULE[r] || r.replace(/-/g, ' ') : 'a guard rule');

// Unpause lifts a safety stop, so it takes two presses: the first arms it for 4 s.
function Unpause({ label, run }: { label: string; run: () => Promise<unknown> }) {
  const qc = useQueryClient();
  const [arm, setArm] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (!arm) return; const t = setTimeout(() => setArm(false), 4000); return () => clearTimeout(t); }, [arm]);
  const m = useMutation({
    mutationFn: run,
    onSuccess: () => { setMsg({ ok: true, text: 'Lifted. It picks up work on the next tick.' }); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['guard'] }); qc.invalidateQueries({ queryKey: ['overview'] }); },
  });
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Button size="sm" tone="warn" icon={<Play />} disabled={m.isPending} aria-busy={m.isPending} onClick={() => (arm ? (setArm(false), m.mutate()) : setArm(true))}>
        {m.isPending ? 'Lifting...' : arm ? 'Press again' : label}
      </Button>
      {msg && <span role="status" className={clsx('max-w-[260px] text-right text-[12px]', msg.ok ? 'text-text2' : 'text-bad')}>{msg.text}</span>}
    </div>
  );
}

function PauseRow({ who, seat, line, reason, task, part, action }: { who: string; seat: string | null; line: string; reason: string | null; task: string | null; part: number | null; action: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13.5px]">
          <span className="font-mono font-semibold" style={{ color: seat ? seatColor(seat) : undefined }}>{who}</span>
          <span className="text-text2">{line}</span>
        </div>
        {reason && <div className="mt-1 text-[12.5px] text-text3 wrap-anywhere">{reason}</div>}
        {task && <a href={href('task', task)} className={clsx(TAP, 'mt-1 inline-block text-[12.5px] text-text2 underline-offset-2 hover:text-text hover:underline')}>Open the task{part ? `, part ${part}` : ''}</a>}
      </div>
      {action}
    </li>
  );
}

// Each apiSpend.orgs entry as a meter of today's spend: its scale runs from $0 at the start to the cap at the end (in USD, two
// labels at the two ends, so they never meet), and it has a plain-words name for screen readers.
function Spend({ g }: { g: GuardState }) {
  const s = g.apiSpend;
  const orgs = s ? Object.entries(s.orgs || {}) : [];
  return (
    <div className="glass p-5">
      <Label>API spend today</Label>
      {/* ui-polish: ok, the next line is a status line (no spend window reported), not an empty state */}
      <div className="mt-1 text-[12px] text-text3">{s?.since ? `Since midnight (${timeText(s.since)})` : 'No spend window'}</div>
      <div className="mt-4 space-y-4">
        {orgs.length === 0 && <EmptyState size="inline" title="No API spend today. Wallet's chilling." body="Once a run uses the API, today's spend and its cap show up here." />}
        {orgs.map(([org, o]) => {
          const pct = o.capUsd > 0 ? (o.usd / o.capUsd) * 100 : 0;
          return (
            <div key={org}>
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="capitalize text-text">{org}</span>
                <span className={clsx('font-mono tabular', pct >= 100 ? 'text-bad' : 'text-text2')}>{usd(o.usd)} of {usd(o.capUsd)}</span>
              </div>
              <div role="img" aria-label={`${org} API spend today: ${usd(o.usd)} of the ${usd(o.capUsd)} cap, ${Math.round(pct)}%`} className="mt-2"><Bar pct={pct} /></div>
              <div aria-hidden className="mt-1 flex justify-between gap-3 font-mono text-ramp-2xs text-text3 tabular"><span>{usd(0)}</span><span>cap {usd(o.capUsd)}</span></div>
              <div className="mt-1 text-[11.5px] text-text3">Up to {usd(o.perPartUsd)} a run; Partwise refuses a run that would pass the cap</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Blocks({ list }: { list: Violation[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 6);
  return (
    <div className="glass p-5">
      <div className="flex items-baseline gap-2">
        <Label>Recent blocks</Label>
        <span className="ml-auto text-[12px] text-text3">{list.length ? `${list.length} logged` : ''}</span>
      </div>
      {list.length === 0 ? <EmptyState size="inline" className="mt-1" title="Nothing blocked. Everyone's behaving." body="When the guard stops a tool call, it shows up here with the rule it tripped." /> : (
        <ul className="mt-3 divide-y divide-line">
          {shown.map((v, i) => (
            <li key={`${v.time}-${i}`} className="py-2.5 text-[12.5px]">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-mono text-text3 tabular">{timeText(v.time)}</span>
                {v.seat && <span className="font-mono font-medium" style={{ color: seatColor(v.seat) }}>{v.seat}</span>}
                <span className="text-text2">{v.tool || 'a tool'} · {ruleText(v.rule)}</span>
                <Chip tone={v.action === 'pause-seat' ? 'warn' : 'neutral'} className="ml-auto">{v.action === 'pause-seat' ? 'Paused the run slot' : 'Denied'}</Chip>
              </div>
              {v.head && <div className="mt-1 break-all font-mono text-[11.5px] text-text3">{v.head}</div>}
              {v.task && <a href={href('task', v.task)} className={clsx(TAP, 'mt-0.5 inline-block text-[11.5px] text-text3 hover:text-text')}>{v.role === 'critic' ? 'critic run' : 'run'}{v.part ? `, part ${v.part}` : ''}</a>}
            </li>
          ))}
        </ul>
      )}
      {list.length > 6 && <button type="button" onClick={() => setAll(!all)} className={clsx(TAP, 'mt-2 text-[12.5px] text-text3 hover:text-text pointer-coarse:mt-0')}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </div>
  );
}

// Guard: what is paused (with Unpause and Re-queue), today's API spend and the latest blocked tool calls.
export function Guard() {
  const g = useQuery({ queryKey: ['guard'], queryFn: () => legacyApi.guardFlags() as Promise<GuardState>, refetchInterval: 10000 });
  const d = g.data;
  const seats = d?.pausedSeats || [];
  const parts = d?.pausedParts || [];
  const paused = seats.length + parts.length;
  return (
    <Section title={`Guard${paused ? ` · ${paused} paused` : ''}`}>
      {g.isError && !d && <div className="text-[13px] text-bad">Guard state did not load: {(g.error as Error).message}</div>}
      {!d && !g.isError && <div className="grid grid-cols-1 gap-group lg:grid-cols-2" aria-hidden>{[0, 1].map((k) => <div key={k} className="glass space-y-3 p-5"><Skeleton className="h-3 w-28" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></div>)}</div>}
      {d && (
        <div className="space-y-group">
          {paused > 0 ? (
            <div className="glass rise border-[color-mix(in_oklch,var(--warn)_28%,var(--line))]">
              <div className="border-b border-line px-4 py-3 text-[13px] text-text2">Paused by the guard. A paused run slot gets no new runs; a paused part waits until it is re-queued.</div>
              <ul className="divide-y divide-line">
                {seats.map((p) => (
                  <PauseRow key={`s-${p.seat}`} who={p.seat} seat={p.seat} line={`paused ${p.since ? `${ago(p.since)} ` : ''}for ${ruleText(p.rule)}`} reason={p.reason} task={p.task} part={p.part}
                    action={<Unpause label="Unpause run slot" run={() => legacyApi.unpauseSeat(p.seat)} />} />
                ))}
                {parts.map((p) => (
                  <PauseRow key={`p-${p.task}-${p.part}`} who={`Part ${p.part}`} seat={null} line={`${p.title || 'untitled'}${p.seat ? ` on ${p.seat}` : ''}, paused ${p.since ? `${ago(p.since)} ` : ''}for ${ruleText(p.rule)}`} reason={p.reason} task={p.task} part={p.part}
                    action={<Unpause label="Re-queue part" run={() => legacyApi.unpausePart(p.task, p.part)} />} />
                ))}
              </ul>
            </div>
          ) : (
            <div className="glass px-4"><EmptyState size="inline" title="Nothing paused. The guard is just watching." body="If it ever stops a run slot or a part, it lands here with a button to lift it." /></div>
          )}
          <div className="grid grid-cols-1 gap-group lg:grid-cols-2">
            <div className="min-w-0 space-y-group">
              <Spend g={d} />
            </div>
            <Blocks list={d.violations || []} />
          </div>
        </div>
      )}
    </Section>
  );
}
