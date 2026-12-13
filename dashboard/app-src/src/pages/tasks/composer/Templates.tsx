// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { FileText, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { useTouchMenus } from '../../../components/kit/Dropdown';
import { List, ListSection, Row } from '../../../components/kit/List';
import { useTemplates, type PickerTemplate } from '../../../lib/compose';
import { matchTemplate, OTHER_GROUP, pickerTemplates, TEMPLATE_GROUPS } from '../../../../../lib/vm/console.js';
import { TASK_TEMPLATES } from '@lib/task-templates.js';
import { ComposerPickStyle, Pop } from './ModelPick';

// The composer's last control: a text button "Templates" that opens the picker, the kit BottomSheet on the phone and a
// 560 px popover on desktop (ModelPick.tsx Pop). A search field, then a kit List grouped by Build, Fix, QA, Research,
// Ship, Write and Grow; each row is the short title (at most 4 words) and its one-line meaning (at most 60 characters).
// A tap hands the template to the composer, which puts its text behind "Show full text", sets its project and mode, and
// focuses the box.
// The rows are GET /api/templates (lib/compose.ts useTemplates) merged by id with the shipped list in
// dashboard/lib/task-templates.js, because the route passes only id, title, mode, persona, seat, project, text and note
// (vm/console.js pickerTemplates: short falls back to the title, meaning to the note). Until the route answers, the
// shipped list alone fills the picker.
const FILE_LIST = TASK_TEMPLATES;

const CSS = `
.cmp-tplbtn {
  display: inline-flex; align-items: center; gap: var(--space-3); height: 30px; padding: 0 var(--space-4); box-sizing: border-box;
  border: 0; border-radius: var(--radius-btn-s); background: none; color: var(--text2); font: var(--type-strong);
  white-space: nowrap; cursor: pointer; transition: color var(--dur-press) var(--ease-out), background-color var(--dur-press) var(--ease-out);
}
.cmp-tplbtn:hover, .cmp-tplbtn[aria-expanded="true"] { color: var(--text); background: var(--card2); }
.cmp-tplbtn:focus-visible { outline: 2px solid var(--you); outline-offset: 2px; }
.cmp-tplbtn svg { width: 14px; height: 14px; }
.cmp-search {
  position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: var(--space-4); height: 36px; box-sizing: border-box;
  margin: 0 0 var(--space-3); padding: 0 var(--space-5); border: 1px solid var(--line2); border-radius: var(--radius-btn);
  background: var(--bg2); color: var(--text3);
}
.cmp-search:focus-within { outline: 2px solid var(--you); outline-offset: 1px; }
.cmp-search svg { width: 14px; height: 14px; flex-shrink: 0; }
.cmp-search input { flex: 1; min-width: 0; height: 100%; border: 0; padding: 0; background: none; color: var(--text); font: var(--type-body); outline: none; }
.cmp-search input::placeholder { color: var(--text3); }
.cmp-tpls .kit-list__head { padding-inline: var(--space-3); }
.cmp-tpls .kit-row__main { padding-inline: var(--space-3); }
@media (pointer: coarse) { .cmp-tplbtn { height: var(--hit-min); } }
@media (max-width: 639.98px), (pointer: coarse) { .cmp-search { height: var(--hit-min); } .cmp-search input { font-size: 16px; } }
@media (prefers-reduced-motion: reduce) { .cmp-tplbtn { transition: none; } }
`;

export function Templates({ onPick, returnFocus }: {
  onPick: (template: PickerTemplate) => void;
  returnFocus?: RefObject<HTMLElement | null>;      // the composer's box: focus lands there after a pick
}) {
  const sheet = useTouchMenus();
  const { list, loading, error, refetch } = useTemplates();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLElement | null>(null);    // where focus goes when the picker closes
  const body = useRef<HTMLDivElement>(null);

  const all = useMemo(() => pickerTemplates(list, FILE_LIST) as PickerTemplate[], [list]);
  const rows = all.filter((t) => matchTemplate(t, query));
  const groups = [...TEMPLATE_GROUPS, OTHER_GROUP].map((g) => ({ g, items: rows.filter((t) => t.group === g) })).filter((s) => s.items.length);

  const show = () => { back.current = button.current; setQuery(''); setOpen(true); };
  const close = () => setOpen(false);
  const pick = (t: PickerTemplate) => {
    back.current = returnFocus?.current || button.current;
    setOpen(false);
    onPick(t);
    if (!sheet) requestAnimationFrame(() => returnFocus?.current?.focus({ preventScroll: true }));
  };
  // arrows walk the search field and the rows
  const walk = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const stops = [body.current?.querySelector<HTMLElement>('input'), ...Array.from(body.current?.querySelectorAll<HTMLElement>('.kit-row__main') || [])].filter(Boolean) as HTMLElement[];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? Math.min(stops.length - 1, at + 1) : Math.max(0, at - 1);
    if (to !== at && stops[to]) { e.preventDefault(); stops[to].focus(); }
  };

  const noFile = FILE_LIST.length === 0;
  return (
    <>
      <style href="hq-composer-templates" precedence="default">{CSS}</style>
      <ComposerPickStyle />
      <button ref={button} type="button" className="cmp-tplbtn" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : show())}>
        <FileText aria-hidden />
        Templates
      </button>
      <Pop open={open} onClose={close} anchor={button} title="Templates" width={560} maxHeight={480} returnFocus={back} revision={`${query}|${rows.length}`}>
        <div ref={body} className="cmp-tpls" onKeyDown={walk}>
          <label className="cmp-search">
            <Search aria-hidden />
            <input type="search" placeholder="Search templates" aria-label="Search templates" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {noFile && !list && (loading || error) ? (
            <List label="Templates" loading={loading} rows={4} error={error ? `Templates did not load: ${error}` : undefined} onRetry={() => { void refetch(); }} />
          ) : !groups.length ? (
            <List label="Templates" empty={query.trim() ? 'No match' : 'No templates yet'} />
          ) : (
            <List label="Templates">
              {groups.map(({ g, items }) => (
                <ListSection key={g} title={g}>
                  {items.map((t) => <Row key={t.id} title={t.short} sub={t.meaning || undefined} onClick={() => pick(t)} />)}
                </ListSection>
              ))}
            </List>
          )}
        </div>
      </Pop>
    </>
  );
}

export default Templates;
