// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import * as vm from '@lib/vm/health.js';
import { localTime } from '@lib/time.js';
import { Disclosure } from '../components/kit/Disclosure';
import { LoneSection } from '../components/ui';
import { useHealthVerdict, useTripChecks, type HealthVerdict } from '../lib/health';
import { legacyApi } from '../lib/legacy';
import { ChecksCard, ServerCard, Sources } from './health/Cards';
import { Guard } from './health/Guard';
import { Graphs, useHealthHistory } from './health/Graphs';
import { Resources } from './health/Resources';
import { TripGroup, VerdictLine, type HealthVm } from './health/parts';

// Health (#/health): the verdict, full width (vm.verdictOf in dashboard/lib/vm/health.js: problems first, one plain line
// each, "All clear · checked 09:12" only when there are none); the HQ server card; the charts; then More checks, closed
// by default: the guard, the full Checks, Resources and Sources. Quiet when nothing is wrong.
// The verdict comes from lib/health.ts useHealthVerdict, the one source the More sheet's Health word reads too: its lead
// is vm.verdictWord, and it says "Checking" until every input (the view model and the guard) has answered, so the page
// never reads "All clear" too early. Each problem and warning is a plain line (health/parts.tsx VerdictLine) with its
// Details.
// The optional "Before a long run" group under the verdict (health/parts.tsx TripGroup, lib/health.ts useTripChecks):
// the lines the server cached, Recheck, and on each red line Fix it, which only opens its command to copy. It renders
// only when the server's answer says enabled: true (the user turned the checks on in the config); otherwise the page
// has no such group. It is not part of the verdict.
// #/health/guard puts the guard's section first, right under the verdict, and More checks leaves it out, so a Needs you
// card's Lift (inbox/model.ts GUARD_HREF) opens on the paused parts, why the guard paused each, and their Re-queue part.
interface Say { lead: string; tone: 'bad' | 'plain' | 'muted' }

function sayOf({ vm: v, verdict, word }: HealthVerdict): Say {
  if (!word) return { lead: 'Checking', tone: 'muted' };
  if (!verdict) return { lead: word, tone: 'bad' };   // the view model failed before any answer
  const { problems, warnings } = verdict;
  const checked = v?.loadedAt ? `checked ${localTime(v.loadedAt)}` : '';
  return {
    lead: [word, checked].filter(Boolean).join(' · '),
    tone: problems.length ? 'bad' : warnings.length ? 'plain' : 'muted',
  };
}

export default function Health({ id }: { id?: string }) {
  // #/health/guard shows the guard first
  const guardFirst = id === 'guard';
  // the view model and the verdict, with its other input on the same query key as its card (one request each)
  const h = useHealthVerdict();
  const v = h.vm;
  // the 24 h of history rows for the charts and Resources (one query, merged each minute)
  const hist = useHealthHistory();
  const tc = useTripChecks();   // the cached long-run lines and whether the group is on, never a read of the machine per load

  const reload = () => { vm.load(legacyApi).catch(() => {}); };
  const s = v?.server || null;
  const say = sayOf(h);
  return (
    <div className="space-y-section">
      <header className="min-w-0">
        <h1 className="text-ramp-xl font-semibold tracking-tight text-text">Health</h1>
        <div role="status" className="mt-1">
          <p className={clsx('text-ramp-base', say.tone === 'bad' ? 'text-bad' : say.tone === 'plain' ? 'text-text2' : 'text-text3')}>{say.lead}</p>
        </div>
        {h.lines.length > 0 && (
          <ul className="mt-1.5 max-w-3xl divide-y divide-line">
            {h.lines.map((l) => <VerdictLine key={l.key} line={l} />)}
          </ul>
        )}
      </header>

      {guardFirst && <div id="guard"><Guard /></div>}

      {v?.status === 'error' && s && (
        <div role="alert" className="fade-in text-[13px] text-bad">
          Partwise did not answer the last check. Showing the last answer.{' '}
          <button type="button" onClick={reload} className="text-text2 underline underline-offset-2 hover:text-text">Try again</button>
        </div>
      )}

      {tc.trip?.enabled === true && <LoneSection as="div" size="wide"><TripGroup trip={tc.trip} error={tc.error} onRecheck={tc.recheck} /></LoneSection>}

      {/* the server card alone on its row, in the lone section (centred on wide screens, full width on phones), then
          the charts under it */}
      <LoneSection as="div" size="wide" className="min-w-0">
        <ServerCard vm={v || ({ status: 'loading', error: null } as HealthVm)} onRetry={reload} i={0} />
      </LoneSection>
      <div className="min-w-0"><Graphs /></div>

      <Disclosure id="more-checks" title="More checks">
        <div className="space-y-section pt-stack">
          {!guardFirst && <Guard />}
          <div className="grid grid-cols-1 items-stretch gap-group md:grid-cols-2">
            {s && <ChecksCard checks={v?.checks || []} />}
          </div>
          <Resources rows={hist.data ? hist.data.rows : null} loading={hist.isLoading} error={hist.isError ? (hist.error as Error).message : null} now={Math.max(Date.now(), hist.dataUpdatedAt || 0)} />
          {s && <Sources rows={v?.sources || []} />}
        </div>
      </Disclosure>
    </div>
  );
}
