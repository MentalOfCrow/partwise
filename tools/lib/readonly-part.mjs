// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Read-only parts: a part that changes no repo
// file gets no worktree and no branch. dispatch.mjs startWork runs it in its task outputs folder (tasks\<id>\parts\<n>\,
// HQ_OUTPUTS) with read access to the repo, and its brief says so; the guard's write fence and the land gate keep it from
// changing the repo. A docs-only part takes a pooled worktree (worktree-pool.mjs), never a fresh add per part.
//   READONLY_KINDS          research, qa, report, review: kinds that change no repo file while the part owns no file
//   isDocFile(f)            docs/, or a .md or .txt file
//   isReleaseCheck(part)    a release-checks part: its title says release check(s)
//   readOnlyOf(part, task)  -> { readOnly, why }. Read-only, before every other rule: a part of a task whose
//                           fixOf.readOnly is true (below). Otherwise never a part of kind code or merge (a steward
//                           merges and pushes), never one that owns files; then a part of kind research, qa, report or
//                           review, a release-checks part (of any persona but engineer when it has no kind), and any
//                           other planned part (kind write) with files []. A part with no kind (a Direct or Pair task's
//                           part) keeps the code-part rule: it is never read-only unless it is release checks, so a
//                           Direct engineer task still gets its worktree and branch.
//   docsOnlyOf(part)        -> { docsOnly, why }: never kind code or merge; kind write with files, or files all docs
// A task whose fixOf.readOnly is true (the fix of a read-only round) is read first, so dispatch.mjs isCodePart gives
// the fix no worktree and no branch and it answers in words, in its outputs folder, as the round did.
// Pure; imports nothing.

export const READONLY_KINDS = Object.freeze(['research', 'qa', 'report', 'review']);
const RO_KINDS = new Set(READONLY_KINDS);
const WRITERS = new Set(['code', 'merge']);
const KNOWN = new Set(['code', 'research', 'qa', 'write', 'merge', 'report', 'review']);
const DOC_RE = /^docs\/|\.(md|txt)$/i;

const kindOf = (part) => String(part?.kind ?? '').trim().toLowerCase();
const filesOf = (part) => (Array.isArray(part?.files) ? part.files.map(String).map((f) => f.trim()).filter(Boolean) : []);
export const isDocFile = (f) => DOC_RE.test(String(f).replace(/\\/g, '/').replace(/^\.\//, ''));
export const isReleaseCheck = (part) => /\brelease[ -]checks?\b/i.test(String(part?.title ?? ''));

export function readOnlyOf(part, task = null) {
  const yes = (why) => ({ readOnly: true, why }), no = (why) => ({ readOnly: false, why });
  if (!part || typeof part !== 'object') return no('no part');
  if (task && typeof task === 'object' && task.fixOf && typeof task.fixOf === 'object' && task.fixOf.readOnly === true) return yes('the fix of a read-only plan round: it answers in words, as the round did');
  const kind = kindOf(part), files = filesOf(part);
  if (WRITERS.has(kind)) return no(`kind ${kind}: it commits on a branch`);
  if (files.length) return no(`it owns ${files.length} file(s)`);
  if (RO_KINDS.has(kind)) return yes(`kind ${kind} with no files of its own`);
  if (isReleaseCheck(part) && (kind || part.persona !== 'engineer')) return yes('release checks');
  if (KNOWN.has(kind)) return yes(`kind ${kind} with no files of its own`);
  return no('no kind: a Direct or Pair part keeps the code-part rule');
}

export function docsOnlyOf(part) {
  const kind = kindOf(part), files = filesOf(part);
  if (WRITERS.has(kind)) return { docsOnly: false, why: `kind ${kind}` };
  if (files.length && files.every(isDocFile)) return { docsOnly: true, why: 'every file it owns is docs' };
  if (kind === 'write' && files.length) return { docsOnly: true, why: 'kind write' };
  return { docsOnly: false, why: files.length ? 'it owns files that are not docs' : 'it owns no file' };
}
