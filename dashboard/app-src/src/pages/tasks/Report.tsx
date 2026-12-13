// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { AlertTriangle, ArrowUpRight, Check, FileCode } from 'lucide-react';
import { useState } from 'react';
import { Button, Chip } from '../../components/Button';
import { EmptyState } from '../../components/kit/EmptyState';
import { md } from '../../lib/legacy';
import { ActLine, MD_CLASS, SeatPill, plural, postNote, useAct, type Detail, type Owed } from './shared';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The decisions you owe: the report's NEEDS YOU: lines, the thread's (a seat took a safe default and
// goes on: Keep says it stands, Change it starts a note to the task's seats) and the questions parts
// wait on (answered in Needs you).
export function Decisions({ t, owed, onChange }: { t: Detail; owed: Owed[]; onChange: (d: Owed) => void }) {
  const act = useAct();
  const one = owed.length === 1 && owed[0].source === 'thread' ? owed[0] : null;
  return (
    <section className="rise space-y-stack break-words rounded-[18px] border border-warnbd bg-warnbg p-5">
      <div className="flex flex-wrap items-center gap-inline">
        <AlertTriangle aria-hidden className="size-4 text-warn" />
        <h2 className="text-ramp-md font-semibold tracking-tight text-text">{owed.length > 1 ? 'Decisions you owe' : 'Decision you owe'}</h2>
        <span className="font-mono text-[12px] text-text3">
          {one ? `taken ${one.atText}${one.defaultTaken ? ' · default applied' : ''}` : owed.length > 1 ? owed.length : ''}
        </span>
      </div>
      <ul className="divide-y divide-warnbd/60">
        {owed.map((d, i) => {
          const key = `keep:${t.id}-${i}`;
          return (
            <li key={i} className="space-y-2 py-3 first:pt-1 last:pb-0">
              {d.source === 'thread' && !one && d.atText && <div className="font-mono text-[11.5px] text-text3">taken {d.atText}</div>}
              <p className="text-[14px] leading-snug text-text">{d.kind === 'question' ? `Part ${d.part} asks: ${d.text || '-'}` : d.question || d.text || '-'}</p>
              {d.kind === 'decision' && d.defaultTaken && (
                <p className="text-[13px] text-text2">
                  {d.source === 'thread'
                    ? `${cap(d.defaultTaken)} is applied for now, work goes on. Change it and the run slots on this task get your note.`
                    : `Safe default taken: ${d.defaultTaken}`}
                </p>
              )}
              {d.source === 'thread' && d.defaultTaken && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button size="sm" tone="ok" icon={<Check />} disabled={act.busy(key)}
                    onClick={() => act.run(key, () => postNote(t.id, `Keep the default: ${d.defaultTaken}.`))}>
                    {act.busy(key) ? 'Sending...' : d.defaultTaken.length > 24 ? 'Keep the default' : `Keep ${d.defaultTaken}`}
                  </Button>
                  <Button size="sm" tone="neutral" onClick={() => onChange(d)}>Change it</Button>
                  <ActLine s={act.st[key]} />
                </div>
              )}
              {d.kind === 'question' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button size="sm" tone="warn" href="#/inbox" icon={<ArrowUpRight />}>Answer in Needs you</Button>
                  {d.seat && <SeatPill seat={d.seat} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// The final report: the markdown, its facts, and on a done task the delivery row (deploy and changes).
export function ReportSection({ t }: { t: Detail }) {
  const st = t.reportState || (t.report ? 'ready' : 'building');
  const facts = Array.isArray(t.facts) ? t.facts : [];
  const r = t.report;
  // the card's title says Final report: a leading top-level heading would repeat it
  const body = r ? String(r.markdown || '').replace(/^\s*#\s[^\n]*\n+/, '') : '';
  return (
    <section className="space-y-stack">
      <div className="flex items-baseline justify-between gap-stack">
        <h2 className="text-ramp-md font-semibold tracking-tight text-text">Final report</h2>
        {st === 'ready' ? <Chip tone="ok">Ready</Chip> : st === 'building' ? <Chip tone="neutral">Building</Chip> : <Chip tone="neutral">Not written</Chip>}
      </div>
      <div className="glass space-y-group p-5 sm:p-6">
        {r ? (
          <div>
            <div className={MD_CLASS} dangerouslySetInnerHTML={{ __html: md(body) }} />
            {r.atText && <p className="mt-stack font-mono text-ramp-xs text-text3">Written {r.atText}</p>}
          </div>
        ) : st === 'building' ? (
          <p className="text-ramp-base text-text3">
            {t.partsTotal ? `The report builds as parts finish. ${t.partsDone || 0} of ${plural(t.partsTotal, 'part')} done so far.` : 'The report builds as parts finish. Not split yet.'}
          </p>
        ) : (
          <EmptyState size="inline" title="No write-up for this one."
            body="It closed without a final report. The parts above and the thread below still show what went down." />
        )}
        {facts.length > 0 && (
          <dl className={clsx('grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-[max-content_minmax(0,1fr)]', r && 'border-t border-line pt-4')}>
            {facts.map((f, i) => (
              <div key={i} className="contents">
                <dt className="font-mono text-[12px] text-text3">{f.k || '-'}</dt>
                <dd className="-mt-2 min-w-0 break-words text-[13px] text-text2 sm:mt-0">{f.v || '-'}</dd>
              </div>
            ))}
          </dl>
        )}
        <Deliver t={t} />
      </div>
    </section>
  );
}

// Open changes lists the files each part changed.
function Deliver({ t }: { t: Detail }) {
  const [open, setOpen] = useState(false);
  const d = t.delivery;
  const changes = Array.isArray(t.changes) ? t.changes : [];
  if (!t.closed || t.status !== 'done' || !d || (!d.merged && !changes.length)) return null;
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {changes.length > 0 && (
            <Button size="sm" tone="neutral" icon={<FileCode />} aria-expanded={open} aria-controls="td-changes" onClick={() => setOpen(!open)}>
              {open ? 'Hide changes' : 'Open changes'}
            </Button>
          )}
        </div>
      </div>
      {open && (
        <ul id="td-changes" className="fade-in space-y-1 rounded-xl border border-line bg-bg2/50 p-3">
          {changes.map((c, i) => (
            <li key={i} className="flex gap-3 font-mono text-[12px]"><span className="shrink-0 text-text3">Part {c.part}</span><span className="break-all text-text2">{c.file}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}
