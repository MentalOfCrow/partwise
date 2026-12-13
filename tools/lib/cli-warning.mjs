// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Claude Code warning lines HQ reads past: Claude Code can print one line first, on stderr, for a model id it does not
// know yet ("[claude-code:unrecognized_model] ..."), while the run itself is fine. Such a
// line is no error, no usage limit and no lost login, so every parser that judges a claude run's output drops it first:
// runner.mjs (the run's stderr: its limit text, the "killed from outside" rule in dispatch.mjs and the error text; a
// stray copy on stdout is not written to out.jsonl).
// Only the tags in WARNING_TAGS are dropped: any other "[claude-code:<tag>]" line stays, so a real error is never hidden.
// Leaf module, no imports.
//   WARNING_TAGS                 the tags dropped: unrecognized_model
//   isCliWarning(line)           true for one such line (leading spaces allowed)
//   stripCliWarnings(text)       text without those lines (each with its line end); anything else as it was
//   parseCliJson(text)           JSON.parse of text without those lines, or null when that does not parse
export const WARNING_TAGS = Object.freeze(['unrecognized_model']);
const LINE_RE = new RegExp(`^[ \\t]*\\[claude-code:(?:${WARNING_TAGS.join('|')})\\][^\\r\\n]*(?:\\r?\\n|$)`, 'gm');
const ONE_RE = new RegExp(`^\\s*\\[claude-code:(?:${WARNING_TAGS.join('|')})\\]`);

export const isCliWarning = (line) => typeof line === 'string' && ONE_RE.test(line);
export const stripCliWarnings = (text) => String(text ?? '').replace(LINE_RE, '');
export function parseCliJson(text) {
  try { return JSON.parse(stripCliWarnings(text)); } catch { return null; }
}
