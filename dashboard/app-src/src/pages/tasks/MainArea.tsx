// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { useQueryClient } from '@tanstack/react-query';
import { Composer } from './composer/Composer';

// The Tasks main area, a "New task" card with the Composer (no Task
// or Ask switch, chat NEW_TASK_CHAT, so its draft key is hq-composer-draft:new-task). It is the area's one section, so
// it sits centred, at most 760 px wide. A selected task replaces it with the detail (Tasks.tsx).
export const NEW_TASK_CHAT = 'new-task';

export function MainArea() {
  const qc = useQueryClient();
  // a task sent now refetches the counts and the task list, so it shows in the list at once
  const onSent = () => { for (const key of ['counts', 'tasks']) void qc.invalidateQueries({ queryKey: [key] }); };
  return (
    <section className="glass mx-auto w-full min-w-0 max-w-[760px] p-4 lg:p-5" aria-label="New task">
      <h2 className="mb-3 text-[13.5px] font-semibold text-text">New task</h2>
      <Composer chat={NEW_TASK_CHAT} onSent={onSent} />
    </section>
  );
}
