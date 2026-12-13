// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The scratch rule: one line in every headless prompt that names the cleanup the guard allows for a scratch folder.
// Without it a run tries a recursive delete (rm-recursive) of a folder in its own scratch folder or worktree, which the
// guard denies, and the denial names tools/scratch-clean.mjs only after the attempt (tools/lib/guard-paths.mjs
// cleanHint). The tool is the HQ folder's (HQ_ENV, as the critic's line and cleanHint have it), so the command runs in a
// product repo and from any working folder, with forward slashes because Git Bash drops an unquoted backslash. The fix
// is in the briefs, not the guard: rm -rf, rmdir /s, rd /s and Remove-Item -Recurse stay denied.
//   scratchRule(env)   string: the rule line for the HQ folder env.
//   SCRATCH_RULE       string: the line for this HQ (ENV). No module of this build imports it: the prompts the runs
//                      get come from tools/lib/strategy/run-prompt.mjs.
import { ENV } from './config.mjs';

export const scratchRule = (env) => `To empty or remove your scratch folder or a folder inside it, run node "${String(env).replace(/[\\/]+$/, '').replace(/\\/g, '/')}/tools/scratch-clean.mjs" "<folder>" with both paths in forward slashes (a dry run that lists what would go), then the same command with --apply, or use a new folder name; never rm -rf, rmdir /s or Remove-Item -Recurse, which Partwise's guard denies.`;
export const SCRATCH_RULE = scratchRule(ENV);
