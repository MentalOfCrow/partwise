// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Details sheet of a Needs you card: everything the
// card leaves out, opened from its Details link. The question in full (Markdown through md), why it reached the user
// (blocked actions, the default taken, the parked reason), the task's short title with Open (placeOf), the seat,
// project and part, when and from where it was asked, the options, files, paths and commands, the parked state, the
// ids, and HQ's own words when the last answer failed. On Needs you this is the only place ids, paths,
// commands and logs show. The rows per kind are the
// old card's context grid (Task, Project and part, Blocked action, Default taken, Files, Asked). Not on InboxItem, so
// not shown: the part's last lines and triage's own reason.
// The sheet opens on the plain question and the plain rows; the ids, shas, commit counts, merge state and rule names
// (the row's technical text and the Ids row) sit in a Technical details section, collapsed until opened.
// A part waiting on paused parts says where it is decided (Lift on the Guard page, or Cancel task) and what it
// does meanwhile, never "a parked decision". The row that was "Default taken" reads "If you do not answer", and a guard rule's Blocked action is what the seat tried
// ('Tried to open a site not on its list'), never the rule id ('reach:read'); both from vm/plain-words.js.
import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Sheet } from '../../components/Sheet';
import { Label } from '../../components/ui';
import { md } from '../../lib/legacy';
import { IF_NO_ANSWER, guardWords } from '@lib/vm/plain-words.js';
import { RULE_WORDS, SEVERITY_WORDS, detailText, isComms, isPauseWait, kindWord, parkedChip, partWords, placeOf, questionOf, technicalText, type InboxItem } from './model';

const MD = 'md break-words text-ramp-base leading-relaxed text-text2 [&_.md-tbl]:overflow-x-auto [&_pre]:overflow-x-auto [&_a]:text-you [&_code]:font-mono [&_code]:text-ramp-sm [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5';
const LINK = 'inline-flex min-h-8 items-center gap-1 text-you hover:underline underline-offset-2 pointer-coarse:min-h-11';

// where a row came from (the server's source)
const SOURCE_WORDS: Record<string, string> = { dispatch: 'a task part', hq: 'Partwise' };
// why a part waiting on paused parts reached the user
const PAUSE_WAIT_WHY = 'A part waits on parts the guard paused: Lift opens the Guard page (why each was paused, and Re-queue part), or Cancel task stops the whole task';
const whyOf = (it: InboxItem) => (isPauseWait(it) ? PAUSE_WAIT_WHY : null);

const Mono = ({ children }: { children: ReactNode }) => <span className="break-all font-mono text-ramp-sm">{children}</span>;

function Open({ it }: { it: InboxItem }) {
  const place = placeOf(it);
  return place ? <a href={place.href} className={LINK}><ArrowUpRight className="size-3.5" aria-hidden />{place.text}</a> : null;
}

// the task's short title with Open, or its id when HQ sent no title
function Task({ it }: { it: InboxItem }) {
  if (!it.task && !it.partTitle) return <>-</>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-stack">
      <span>{it.partTitle || <Mono>{it.task}</Mono>}</span>
      <Open it={it} />
    </span>
  );
}

const capFirst = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// The rows: real fields only, per kind (the ids are in Technical details)
function rows(it: InboxItem): [string, ReactNode][] {
  const project = [it.projectName, partWords(it)].filter(Boolean).join(' · ') || '-';
  const out: [string, ReactNode][] = [];
  if (it.kind === 'question') {
    const blocked = (it.blocked || []).filter((b) => b.action);
    out.push(['Blocked action', blocked.length
      ? blocked.map((b, k) => <div key={k}><Mono>{b.action}</Mono>{b.reason && <span className="text-text3"> - {b.reason}</span>}</div>)
      : it.blockedAction || 'Nothing blocked, the part asks you']);
    out.push([IF_NO_ANSWER, it.partParked ? 'Parked, other work goes on: answer any time to resume' : 'None, the part waits for you']);
    if (it.partParked?.reason) out.push(['Parked because', it.partParked.reason]);
    out.push(['Task', <Task it={it} />]);
    out.push(['Project and part', project]);
  } else if (isComms(it)) {
    out.push(['Severity', (it.severity && SEVERITY_WORDS[it.severity]) || '-']);
  } else if (it.kind === 'flag') {
    out.push(['Blocked action', (it.rule && (RULE_WORDS[it.rule] || capFirst(guardWords(it.rule)))) || 'A guard rule']);
    out.push([IF_NO_ANSWER, it.task ? 'Paused until you lift it' : 'Run slot paused until you lift it']);
    if (it.task) out.push(['Task', <Task it={it} />]);
    out.push(['Project and part', project]);
  } else {
    out.push(['Why it reached you', whyOf(it) || (it.parked ? 'A parked decision' : 'A decision for you')]);
    out.push([IF_NO_ANSWER, isPauseWait(it) ? 'None: the part does not start until its paused parts are lifted or the task is cancelled'
      : it.parked ? 'None yet, the question is parked' : 'None, it waits for you']);
    if (it.parked && !isPauseWait(it)) out.push(['Topic', it.parked]);
    if (it.task) out.push(['Task', <Task it={it} />]);
    out.push(['Project', project]);
  }
  out.push(['Run slot', it.seat ? <span className="font-mono">{it.seat}</span> : '-']);
  const from = it.source ? SOURCE_WORDS[it.source] : null;
  out.push(['Asked', <>{it.askedText ? <span className="font-mono">{it.askedText}</span> : '-'}{it.askedIn ? ` · ${it.askedIn}` : ''}{from ? ` · from ${from}` : ''}</>]);
  if (it.options?.length) out.push(['Options', it.options.map((o) => <div key={o}>{o}</div>)]);
  if (it.files?.length) out.push(['Files', it.files.map((f) => <div key={f}><Mono>{f}</Mono></div>)]);
  const parked = parkedChip(it);
  if (parked) out.push(['Parked', parked]);
  return out;
}
// the ids of a card, for Technical details
const idsOf = (it: InboxItem) => [
  it.task && `task ${it.task}`,
  it.part != null && `part ${it.part}`,
  it.id && it.id !== `${it.task}/${it.part}` && `${isComms(it) ? 'flag' : 'item'} ${it.id}`,
].filter(Boolean).join(' · ');

// lastTry: HQ's answer when the card's last answer failed or found the item gone (the card says so in plain words)
export function Details({ it, open, onOpenChange, lastTry }: { it: InboxItem; open: boolean; onOpenChange: (open: boolean) => void; lastTry?: string | null }) {
  const kind = kindWord(it);
  // a question in full (the seat's words); any other card: its plain question
  const full = it.kind === 'question' ? detailText(it) || questionOf(it) : questionOf(it);
  const tech = technicalText(it);
  const ids = idsOf(it);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={it.kind === 'question' && it.seat ? <>{kind} from <span className="font-mono">{it.seat}</span></> : kind}
      sub={[it.projectName, it.askedText && `asked ${it.askedText}`].filter(Boolean).join(' · ') || undefined}
    >
      {open && (
        <div className="space-y-section">
          {lastTry && (
            <section role="status">
              <Label>Last try</Label>
              <p className="mt-1 text-ramp-base text-text2">Partwise answered: <Mono>{lastTry}</Mono></p>
            </section>
          )}
          <section>
            <Label>In full</Label>
            <div className={`${MD} mt-inline`} dangerouslySetInnerHTML={{ __html: md(full) }} />
          </section>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-stack sm:grid-cols-2">
            {rows(it).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt><Label>{k}</Label></dt>
                <dd className="mt-0.5 break-words text-ramp-base text-text2">{v}</dd>
              </div>
            ))}
          </dl>
          {(tech || ids) && (
            <details className="group rounded-[var(--radius-card)] border border-line">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-inline px-3 text-ramp-base text-text2 hover:text-text">
                <span className="flex-1">Technical details</span>
                <span className="text-ramp-xs text-text3 group-open:hidden">ids, branches, counts</span>
              </summary>
              <div className="space-y-stack border-t border-line px-3 py-3">
                {ids && <p className="text-ramp-sm text-text3">Ids: <Mono>{ids}</Mono></p>}
                {tech && <pre className="whitespace-pre-wrap break-all font-mono text-ramp-sm leading-relaxed text-text2">{tech}</pre>}
              </div>
            </details>
          )}
        </div>
      )}
    </Sheet>
  );
}
