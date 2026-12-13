// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import type { ReactNode } from 'react';
import type { Tone } from '../../components/Button';
import { HCard, Line, LineSkeletons, Mark, plural, Rows, type CheckRow, type HealthVm } from './parts';
import { CHECKIN, lagLine } from '@lib/vm/plain-words.js';

const mbText = (mb: number) => (mb >= 1024 ? `${Math.round(mb / 102.4) / 10} GB` : `${Math.round(mb)} MB`);

// the caps in force (lib/vm/health.js capsOf), typed here since parts.tsx's Server has no caps
type Caps = { maxWorkers: number; maxBrowserParts: number | null; mode: 'day' | 'night' | 'vacation'; text: string };
// the GPU line (lib/vm/health.js gpuOf: the live server's nvidia-smi reading, one a minute)
type Gpu = { ok: boolean; tempC: number | null; hot: boolean; text: string };
type ServerWithCaps = NonNullable<HealthVm['server']> & { caps?: Caps | null; gpu?: Gpu | null };

// Partwise server: five lines (the heartbeat and how long it is up, the loop's p99 and the server's memory, the
// code it runs, the run slot cap in force: "Run slots: 4 (vacation cap)", and the GPU (its temperature, load and
// memory, a red mark over 85 degrees C); action is an optional control in the header. The
// lines say 'Server check-in' and 'Server delay ... (slowest 1 in 100)', never 'Heartbeat' or 'Loop lag
// p99' (vm/plain-words.js).
export function ServerCard({ vm, onRetry, action, i = 1 }: { vm: HealthVm; onRetry: () => void; action?: ReactNode; i?: number }) {
  const s = vm.server;
  if (!s) {
    const err = vm.status === 'error';
    return (
      <HCard title="Partwise server" meta={err ? 'Could not check' : undefined} tone={err ? 'bad' : 'neutral'} action={action} i={i}>
        {!err && <LineSkeletons n={5} />}
        {err && (
          <div className="mt-3 text-[13px] text-bad">
            Partwise did not answer.{' '}
            <button type="button" onClick={onRetry} className="text-text2 underline underline-offset-2 hover:text-text">Try again</button>
          </div>
        )}
      </HCard>
    );
  }
  const caps = (s as ServerWithCaps).caps ?? null;
  const gpu = (s as ServerWithCaps).gpu ?? null;
  const lag = s.lagP99Ms ?? null, rss = s.rssMB ?? null;
  const both = [lag != null ? lagLine(lag) : '', rss != null ? `memory ${mbText(rss)}` : ''].filter(Boolean).join(' · ');
  const loop = both.charAt(0).toUpperCase() + both.slice(1);
  return (
    <HCard title="Partwise server" tone={s.ok === false ? 'bad' : 'neutral'} action={action} i={i}>
      <div className="mt-2 divide-y divide-line">
        <Line ok={s.ok}>{s.ok === false ? s.statusText : [s.heartbeatAgo ? `${CHECKIN} ${s.heartbeatAgo}` : 'No server check-in yet', s.upFor ? `up ${s.upFor}` : ''].filter(Boolean).join(' · ')}</Line>
        <Line ok={lag == null ? null : lag <= 2000}>{loop || <span className="text-text3">Server delay: no live reading yet</span>}</Line>
        <Line ok={s.stale === true ? null : s.stale === false ? true : null}>
          {s.stale === true ? 'Old code running' : s.stale === false ? 'Code: current' : 'Code: not checked yet'}
        </Line>
        <Line ok={caps ? true : null}>{caps ? caps.text : <span className="text-text3">Run slot cap: not reported yet</span>}</Line>
        <Line ok={gpu?.ok ? !gpu.hot : null}>{gpu ? <span className={gpu.hot ? 'text-bad' : undefined}>{gpu.text}</span> : <span className="text-text3">GPU: not reported yet</span>}</Line>
      </div>
    </HCard>
  );
}

// Private network, Task queue, Disk; the chip sums the three rows.
function summary(checks: CheckRow[]): { tone: Tone; word: string } {
  const failing = checks.filter((c) => c.ok === false).length;
  const unknown = checks.filter((c) => c.ok == null).length;
  if (failing) return { tone: 'bad', word: plural(failing, 'problem') };
  if (!checks.length || unknown === checks.length) return { tone: 'neutral', word: 'Not checked yet' };
  if (unknown) return { tone: 'neutral', word: 'Not all checked' };
  return { tone: 'ok', word: 'All pass' };
}

export function ChecksCard({ checks }: { checks: CheckRow[] }) {
  const sum = summary(checks);
  return (
    <HCard title="Checks" word={sum.word} tone={sum.tone} i={2}>
      <Rows rows={checks.map((c) => ({ k: c.label, v: c.value, state: c.ok === false ? 'fail' : c.ok === true ? null : 'none' }))} />
    </HCard>
  );
}

// What this page reads: the heartbeat and the event log. A grey tick when fine.
export function Sources({ rows }: { rows: CheckRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-tight text-text">Sources</h2>
        <span className="text-[13px] text-text3">What this page reads</span>
      </div>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {rows.map((c) => (
          <li key={c.key} className="glass flex items-center gap-2.5 px-4 py-3 text-[13px]">
            <span className="text-text2">{c.label}</span>
            <span className={`ml-auto flex items-center gap-1.5 ${c.ok === false ? 'text-bad' : 'text-text3'}`}>
              <Mark ok={c.ok} quiet />{c.value}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
