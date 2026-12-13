// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// run-hooks: the Agent-Seat trailer on a run's commits, through run-scoped git config. runner.mjs workerEnv names
// hooksDir() as core.hooksPath in the run's own GIT_CONFIG_* entries, so only the run's git (and what it starts) reads
// it: nothing is written into the user's repos or any git config file. The seat lists of flow/seat-place.mjs and the
// dashboard's commit list read the trailer.
//   HOOK_NAMES         the client hooks a run's git looks for here
//   hooksDir(runtime)  <state>\runtime\run-hooks
//   hookText(name)     one hook's sh text (LF endings, no Node). It runs the repo's own hook of that name first (where the
//                      repo, global or system config puts core.hooksPath, else <git common dir>\hooks), with the same
//                      arguments and input, and stops on its failure. commit-msg then gives a headless run's commit in a
//                      linked worktree an "Agent-Seat: <HQ_SEAT>" trailer unless it has one (any letter case); a commit
//                      in a main checkout, one outside a run and an empty message are left as they are.
//   ensureHooks(dir)   writes each missing or stale hook (a temp file renamed over it) -> dir, or null when it cannot; the
//                      run then gets no core.hooksPath entry and its git runs the repo's own hooks as ever
// The repo's own reference-transaction, post-index-change and server-side hooks do not run in a run's git.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.mjs';

export const HOOK_NAMES = Object.freeze(['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit',
  'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'pre-auto-gc',
  'post-rewrite', 'push-to-checkout']);
export const hooksDir = (runtime = PATHS.runtime) => path.join(runtime, 'run-hooks');

const TRAILER = `[ "$HQ_KIND" = headless ] || exit 0
case "$HQ_SEAT" in ''|*[!A-Za-z0-9._-]*) exit 0 ;; esac
gd=$(git rev-parse --git-dir 2>/dev/null) && [ -f "$gd/commondir" ] && [ -f "$1" ] || exit 0
sed -e '/^# -* >8 -*/,$d' -e '/^#/d' "$1" | grep -q '[^[:space:]]' || exit 0
git interpret-trailers --in-place --if-exists doNothing --trailer "Agent-Seat: $HQ_SEAT" "$1"
`;
export function hookText(name) {
  const last = name !== 'commit-msg';
  return `#!/bin/sh
# Partwise run hook (tools/lib/run-hooks.mjs), found only through the run's own git config entries.
self=$(cd "$(dirname "$0")" && pwd -P)
own=$(GIT_CONFIG_COUNT=0 git config --type=path --get core.hooksPath 2>/dev/null)
[ -n "$own" ] || own="$(git rev-parse --git-common-dir 2>/dev/null)/hooks"
h="$own/${name}"
if [ -f "$h" ] && [ -x "$h" ] && [ "$(cd "$(dirname "$h")" 2>/dev/null && pwd -P)" != "$self" ]; then
  ${last ? 'exec "$h" "$@"' : '"$h" "$@" || exit $?'}
fi
${last ? '' : TRAILER}exit 0
`;
}

export function ensureHooks(dir = hooksDir()) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of HOOK_NAMES) {
      const f = path.join(dir, name), text = hookText(name), tmp = `${f}.${process.pid}.tmp`;
      let cur = null;
      try { cur = fs.readFileSync(f, 'utf8'); } catch {}
      if (cur !== text) { fs.writeFileSync(tmp, text, { mode: 0o755 }); fs.renameSync(tmp, f); }
    }
    return dir;
  } catch { return null; }
}
