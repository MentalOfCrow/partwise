// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import clsx from 'clsx';
import { ArrowUp, FileText, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button } from '../../../components/Button';
import { Disclosure } from '../../../components/kit/Disclosure';
import { Dropdown, type DropdownOption } from '../../../components/kit/Dropdown';
import { useComposer, type Draft, type PickerTemplate, type Sent } from '../../../lib/compose';
import { ControlsSheet } from './ControlsSheet';
import { ModelPick } from './ModelPick';
import { Templates } from './Templates';

// Composer: the box the user types tasks into, with the
// controls row under the text. The Tasks page mounts it in the New task card:
//   <Composer chat="new-task" onSent={(s) => ...} />
// Props:
//   chat           the box id ('new-task'): keys the draft (localStorage, one per box) and goes on every request
//   project        the project it starts with: a folder POST /api/tasks takes ('my-app/web'), a registry id
//                  ('my-app-web') or 'Home'; null or '' for Any project (a task then runs in Home)
//   projectFixed   true when the project is set from outside: the Project control is fixed text
//   projectLabel   the fixed text (default: the project's name from the registry)
//   placeholder    the box's hint; default "Type a task for <project>" or "Type a task"
//   onSent(sent)   after HQ confirmed a send: { route, clientId, text, task, answer } (lib/compose.ts Sent); the
//                  composer has already cleared its draft and shown a toast
//   autoFocus      focus the box on mount (never on a touch screen, so the keyboard does not jump up)
//   compact        short panes: with a mouse, less padding round the text and the row, and 32 px controls; touch keeps
//                  44 px
// Controls row, in this order: Project (kit Dropdown, or fixed text), Model (ModelPick, Auto by default), then on the
// right Send (md, --you) and Templates, always last. The row wraps at every width instead of scrolling sideways, so no
// control is off screen or under Send. Under 640 px Model and Templates sit behind one Options button (ControlsSheet.tsx,
// a kit BottomSheet), so the phone row is Project, Options and Send. Every control is 44 px on touch.
// Box: --radius-panel, --bg2, 1 px --line2 and a soft --you ring while the text has focus; the text grows from 1 to 8
// lines, 16 px on the phone and 15 px from 1024 px with a mouse. A picked template sits above the text behind "Show
// full text" (kit Disclosure); its text goes under what the user types.
// Keys: Enter sends, Shift Enter adds a line, Esc leaves the box; on a touch screen return adds a line (Ctrl or Cmd
// Enter still sends) and Send is the button.
// States: empty (Send disabled), a word or two (Send waits for a bit more: vm/console.js tooShort), sending (Send busy),
// sent (Sent for 1.5 s, a toast, the draft cleared), failed ("Not sent · Retry", the text kept), duplicate (HQ took the
// same brief under 30 minutes ago: Send anyway), offline ("Will send when Partwise is back": kept with its request, it goes
// out once HQ answers again). Sends and drafts: lib/compose.ts.
export interface ComposerProps {
  chat: string;
  project?: string | null;
  projectFixed?: boolean;
  projectLabel?: string;
  placeholder?: string;
  onSent?: (sent: Sent) => void;
  autoFocus?: boolean;
  compact?: boolean;
  className?: string;
}

const CSS = `
.cmp { min-width: 0; }
.cmp-box {
  display: flex; flex-direction: column; min-width: 0; box-sizing: border-box;
  border: 1px solid var(--line2); border-radius: var(--radius-panel); background: var(--bg2);
  transition: box-shadow var(--dur-state) var(--ease-out);
}
.cmp-box:has(.cmp-text:focus) { box-shadow: 0 0 0 3px color-mix(in oklch, var(--you) 24%, transparent); }
.cmp-tpl { margin: var(--space-4) var(--space-4) 0; padding: var(--space-2) var(--space-3) 0 var(--space-5); border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--card); }
.cmp-tpl__head { display: flex; align-items: center; gap: var(--space-4); min-height: 32px; }
.cmp-tpl__head > svg { width: 14px; height: 14px; flex-shrink: 0; color: var(--text3); }
.cmp-tpl__name { flex: 1; min-width: 0; font: var(--type-strong); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cmp-tpl__x { display: grid; place-items: center; width: 30px; height: 30px; flex-shrink: 0; border: 0; border-radius: var(--radius-btn-s); background: none; color: var(--text3); cursor: pointer; }
.cmp-tpl__x:hover { color: var(--text); background: var(--card2); }
.cmp-tpl__x:focus-visible { outline: 2px solid var(--you); outline-offset: 1px; }
.cmp-tpl__x svg { width: 14px; height: 14px; }
.cmp-tpl__text { margin: 0 0 var(--space-4); max-height: 240px; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--type-small); color: var(--text2); }
.cmp-text {
  display: block; width: 100%; min-height: 0; box-sizing: border-box; margin: 0; resize: none; border: 0; outline: none;
  padding: var(--space-6) var(--space-7) var(--space-3); background: none; color: var(--text); font: 400 16px/1.5 var(--font-sans);
}
.cmp-text::placeholder { color: var(--text3); }
.cmp-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-4); min-width: 0; padding: var(--space-3) var(--space-4) var(--space-4); }
.cmp-row > * { flex-shrink: 0; max-width: 100%; }
.cmp-row > .kit-dd { flex-shrink: 1; }
.cmp-fixed { display: inline-flex; align-items: center; gap: var(--space-4); min-width: 0; height: 38px; max-width: 240px; padding: 0 var(--space-3); box-sizing: border-box; font: var(--type-strong); color: var(--text); white-space: nowrap; }
.cmp-fixed > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.cmp-acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--space-4); min-width: 0; margin-left: auto; }
.cmp-status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); margin: var(--space-3) var(--space-2) 0; font: var(--type-small); color: var(--text3); }
.cmp-status[data-tone="bad"] { color: var(--bad); }
.cmp-status__why { min-width: 0; max-width: 100%; color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cmp-link { padding: 0; border: 0; background: none; color: var(--you); font: inherit; font-weight: 600; cursor: pointer; }
.cmp-link:hover { text-decoration: underline; }
.cmp-link:focus-visible { outline: 2px solid var(--you); outline-offset: 2px; border-radius: var(--radius-btn-s); }
@media (pointer: fine) { .cmp-tpl .kit-disclosure__head { min-height: 32px; } }
@media (pointer: coarse) {
  .cmp-fixed { height: var(--hit-min); }
  .cmp-tpl__x { width: var(--hit-min); height: var(--hit-min); }
  .cmp-link { min-height: var(--hit-min); }
}
@media (min-width: 1024px) and (pointer: fine) { .cmp-text { font-size: 15px; } }
@media (pointer: fine) {
  .cmp--compact .cmp-text { padding-top: var(--space-4); padding-bottom: var(--space-2); }
  .cmp--compact .cmp-row { row-gap: var(--space-3); padding-top: var(--space-2); padding-bottom: var(--space-3); }
  .cmp--compact .kit-dd__trigger, .cmp--compact .cmp-fixed, .cmp--compact .cmp-acts .hq-btn:not(.hq-btn--sm) { height: 32px; }
}
@media (prefers-reduced-motion: reduce) { .cmp-box { transition: none; } }
`;

// one subscribe and snapshot per query, so the store never re-subscribes on a render
const media = (query: string) => ({
  sub: (f: () => void) => { const m = matchMedia(query); m.addEventListener('change', f); return () => m.removeEventListener('change', f); },
  get: () => matchMedia(query).matches,
});
const COARSE = media('(pointer: coarse)');
const NARROW = media('(max-width: 639.98px)');   // the phone row: Model and Templates in the Options sheet
const off = () => false;
const useMedia = (m: ReturnType<typeof media>) => useSyncExternalStore(m.sub, m.get, off);
const MAX_LINES = 8;
const cut = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s);

export function Composer({
  chat, project = null, projectFixed = false, projectLabel, placeholder, onSent, autoFocus, compact = false, className,
}: ComposerProps) {
  const c = useComposer({ chat, project, projectFixed, onSent });
  const { draft } = c;
  const coarse = useMedia(COARSE);
  const narrow = useMedia(NARROW);
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const [opts, setOpts] = useState(false);                // the phone's Options sheet
  const optsBack = useRef<HTMLElement | null>(null);      // where focus goes when it closes

  // 1 to 8 lines: the height follows the text, then the box scrolls
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 24;
    const max = line * MAX_LINES + parseFloat(cs.paddingTop || '0') + parseFloat(cs.paddingBottom || '0');
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [draft.text, coarse]);
  useEffect(() => { if (autoFocus && !coarse) box.current?.focus({ preventScroll: true }); }, [autoFocus, coarse]);
  useEffect(() => { if (!narrow) setOpts(false); }, [narrow]);   // widened to 640 px or more: the controls are in the row

  const edit = c.edit;
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); return; }
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (coarse && !(e.ctrlKey || e.metaKey)) return;   // on a touch screen return adds a line
    e.preventDefault();
    if (c.canSend) c.sendNow();
  };
  const pick = (t: PickerTemplate) => {
    const patch: Partial<Draft> = { template: { id: t.id, short: t.short, title: t.title, text: t.text, mode: t.mode, persona: t.persona } };
    if (!projectFixed && t.project) patch.project = /^home$/i.test(t.project) ? '' : t.project;
    edit(patch);
    // picked in the Options sheet: it closes and the focus lands in the box, as after a pick on desktop
    if (opts) { optsBack.current = box.current; setOpts(false); }
  };

  const label = projectLabel || c.project.label;
  const ph = placeholder || (c.project.value ? `Type a task for ${label}` : 'Type a task');
  const projectOptions: DropdownOption[] = c.projects.map((p) => ({ value: p.value, label: p.label }));
  if (!projectOptions.some((o) => o.value === c.project.value)) projectOptions.push({ value: c.project.value, label: c.project.label });

  const sending = c.phase === 'sending';
  const sendWhy = c.empty ? 'Type a task or pick a template first'
    : c.short ? 'A word or two is no task: say a bit more'
    : c.resolving ? 'Finding the project folder' : undefined;

  // Model and Templates: in the row from 640 px, in the Options sheet under it
  const model = <ModelPick value={draft.model} onChange={(v) => edit({ model: v })} />;
  const templates = <Templates onPick={pick} returnFocus={box} />;

  return (
    <div className={clsx('cmp', compact && 'cmp--compact', className)}>
      <style href="hq-composer" precedence="default">{CSS}</style>
      <div className="cmp-box" data-phase={c.phase}>
        {draft.template && (
          <div className="cmp-tpl">
            <div className="cmp-tpl__head">
              <FileText aria-hidden />
              <span className="cmp-tpl__name">{draft.template.short || draft.template.title || 'Template'}</span>
              <button type="button" className="cmp-tpl__x" aria-label="Remove the template" onClick={() => edit({ template: null })}><X aria-hidden /></button>
            </div>
            <Disclosure id="composer-template" title="Show full text">
              <p className="cmp-tpl__text">{draft.template.text}</p>
            </Disclosure>
          </div>
        )}
        <label htmlFor={id} className="sr-only">Task</label>
        <textarea
          id={id}
          ref={box}
          rows={1}
          className="cmp-text"
          value={draft.text}
          placeholder={ph}
          enterKeyHint={coarse ? 'enter' : 'send'}
          onChange={(e) => edit({ text: e.target.value })}
          onKeyDown={onKey}
        />
        <div className="cmp-row" role="toolbar" aria-label="Task controls">
          {projectFixed ? (
            <span className="cmp-fixed" title={label}><span className="kit-dd__lead">Project</span><span>{label}</span></span>
          ) : (
            <Dropdown label="Project" caption="inside" value={c.project.value} options={projectOptions} onChange={(v) => edit({ project: v })} />
          )}
          {narrow ? (
            <ControlsSheet open={opts} onOpenChange={setOpts} returnFocus={optsBack}>
              {model}{templates}
            </ControlsSheet>
          ) : model}
          <span className="cmp-acts">
            <Button tone="you" icon={<ArrowUp />} busy={sending} done={c.phase === 'sent' ? 'Sent' : null}
              disabled={!c.canSend} reason={sendWhy} onClick={() => c.sendNow()}>Send</Button>
            {!narrow && templates}
          </span>
        </div>
      </div>
      {c.phase === 'failed' && (
        <p className="cmp-status" data-tone="bad" role="alert">
          <span>Not sent</span>
          <span aria-hidden>·</span>
          <button type="button" className="cmp-link" onClick={c.retry}>Retry</button>
          {c.why && <span className="cmp-status__why" title={c.why}>{cut(c.why)}</span>}
        </p>
      )}
      {c.phase === 'duplicate' && (
        <p className="cmp-status" data-tone="bad" role="alert">
          <span>Not sent: the same brief went in under 30 minutes ago</span>
          <span aria-hidden>·</span>
          <button type="button" className="cmp-link" onClick={c.sendAnyway}>Send anyway</button>
        </p>
      )}
      {c.phase === 'offline' && <p className="cmp-status" role="status">Will send when Partwise is back</p>}
    </div>
  );
}

export default Composer;
