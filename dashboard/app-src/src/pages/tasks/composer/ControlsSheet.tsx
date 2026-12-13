// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { SlidersHorizontal } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { Button } from '../../../components/Button';
import { BottomSheet } from '../../../components/kit/BottomSheet';
import { PopInline } from './ModelPick';

// Under 640 px the composer's controls row keeps Project and Send, and Model and Templates sit behind
// this one Options button. It opens the kit BottomSheet titled "Options" with the two controls in the row's order,
// one full-width row each (48 px); a picker opens in place under its row (ModelPick.tsx PopInline), so the phone never
// stacks a sheet on a sheet. The composer closes the sheet on a template pick; a drag down, a scrim tap, Esc and the
// back gesture close it too.
//   <ControlsSheet open={open} onOpenChange={setOpen} returnFocus={back}>
//     <ModelPick ... /> <Templates ... />
//   </ControlsSheet>
// returnFocus: where focus goes when the sheet closes. A press on Options points it at the button; the composer points
// it at the text box before a template pick closes the sheet.
const CSS = `
.cmp-opts { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; padding: var(--space-2) 0 var(--space-4); }
.cmp-opts > .kit-dd { display: flex; width: 100%; }
.cmp-opts .kit-dd__trigger { width: 100%; max-width: none; height: auto; min-height: 48px; }
.cmp-opts > .hq-btn { width: 100%; height: auto; min-height: 48px; justify-content: flex-start; padding: 0 var(--space-6); font-size: 13.5px; }
.cmp-opts > .cmp-tplbtn {
  width: 100%; height: auto; min-height: 48px; padding: 0 var(--space-6);
  border: 1px solid var(--line2); border-radius: var(--radius-btn); background: var(--bg2); color: var(--text);
}
`;

export function ControlsSheet({ open, onOpenChange, returnFocus, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <>
      <style href="hq-composer-options" precedence="default">{CSS}</style>
      <Button size="sm" icon={<SlidersHorizontal />} aria-haspopup="dialog" aria-expanded={open}
        onClick={(e) => { returnFocus.current = e.currentTarget; onOpenChange(true); }}>Options</Button>
      <BottomSheet open={open} onOpenChange={onOpenChange} title="Options" returnFocus={returnFocus}>
        <PopInline.Provider value>
          <div className="cmp-opts">{children}</div>
        </PopInline.Provider>
      </BottomSheet>
    </>
  );
}

export default ControlsSheet;
