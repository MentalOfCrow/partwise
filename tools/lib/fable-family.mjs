// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Fable model family as one rule, for the files that ask about it: config.mjs (a run that must not get a Fable
// model), sched/models.mjs (the Fable week of a seat's limit reading) and usage.mjs (the weekly key a limit reading is
// kept under). A leaf module with no imports, so tools/statusline.mjs (through usage.mjs) stays fast.
//   FABLE_IDS          the Fable model ids, newest first
//   FABLE_WEEK_KEY     the one weekly key the whole family shares in a limit reading (the Fable 5.1 id)
//   isFable(model)     true for any Fable model id (any version, with or without a suffix), else false
//   weekKeyFor(weekly, model)   the weekly key to read for a seat on that model: the model's own id when the reading
//                      holds a week under it (a version shown separately), else FABLE_WEEK_KEY. No model: FABLE_WEEK_KEY
//   versionKeyOf(type) a limit type that names one Fable version (seven_day_fable_5_2, from the CLI's
//                      "Current week (Fable 5.2)" line) -> that version's id (claude-fable-5-2); anything else -> null

export const FABLE_IDS = Object.freeze(['claude-fable-5-2', 'claude-fable-5-1']);
export const FABLE_WEEK_KEY = 'claude-fable-5-1';

const FABLE_RE = /^claude-fable-\d/i;

export function isFable(model) {
  return typeof model === 'string' && FABLE_RE.test(model.trim());
}

export function weekKeyFor(weekly, model) {
  const m = typeof model === 'string' ? model.trim() : '';
  const has = !!weekly && typeof weekly === 'object' && Object.prototype.hasOwnProperty.call(weekly, m);
  return isFable(m) && has ? m : FABLE_WEEK_KEY;
}

export function versionKeyOf(type) {
  const m = /^seven_day_fable_(\d+)_(\d+)$/.exec(String(type ?? ''));
  return m ? `claude-fable-${m[1]}-${m[2]}` : null;
}
