// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Fail-fast git: every git the HQ server starts fails at once instead of waiting on a sign-in prompt nobody can see (a
// hidden credential window holds a git call until its time limit, and every git behind it waits too). Seat runs
// get fail-fast git (seat-env.mjs GIT_SET); the server's own spawn sites (dispatch.mjs claimGit and the others)
// inherit process.env as it is, so this sets the same rule on the server process.
//   failFastEnv(env = process.env)       -> a new object: env plus GIT_SET (GIT_TERMINAL_PROMPT=0, GCM_INTERACTIVE=never),
//                                           without GIT_ASKPASS and SSH_ASKPASS, and with GIT_SSH_COMMAND set to
//                                           FAILFAST_SSH only when it is unset (or empty); a GIT_SSH_COMMAND already set is
//                                           kept. env itself is not changed
//   applyFailFast(target = process.env)  -> the same rule in place, idempotent; returns target (a target that is not an
//                                           object comes back as it is)
//   FAILFAST_DROP, FAILFAST_SSH          ['GIT_ASKPASS', 'SSH_ASKPASS'] and 'ssh -o BatchMode=yes'
// Kept on purpose: credential.helper (git config) and SSH_AUTH_SOCK, so a git call that needs a stored sign-in still
// finds it and just never prompts. With GCM_INTERACTIVE=never a credential helper that would need a window answers with an
// error, git's own prompt fails at once ("terminal prompts disabled"), no askpass program is asked first (git asks
// GIT_ASKPASS and SSH_ASKPASS before it looks at GIT_TERMINAL_PROMPT, hence the drop), and ssh in batch mode never asks for
// a passphrase or a host key. Names match without case (Windows env names are not case sensitive), so a Git_Askpass goes
// too and each name it sets ends up once, in this spelling. Zero tokens, no file, no spawn: it only edits the object it is
// given.
// Hook-in: tools/hq.mjs calls applyFailFast right after its imports, before any command runs, when it runs as HQ (the
// test main uses: the server, every command, every hook), so every git that process spawns and every child it starts
// (which inherits its env) fails fast. A process that only imports hq.mjs keeps its env, so a test that puts
// placeholder askpass variables in process.env still sees the seat isolation drop and set them. No module hq.mjs loads
// before that call copies process.env for a later spawn (its static modules, and usage.mjs, which sched/models.mjs
// awaits while it loads).
// Test: tests/server/git-failfast.mjs.
import { GIT_SET } from './seat-env.mjs';

export const FAILFAST_DROP = Object.freeze(['GIT_ASKPASS', 'SSH_ASKPASS']);
export const FAILFAST_SSH = 'ssh -o BatchMode=yes';

const keysOf = (env, name) => Object.keys(env).filter((k) => k.toUpperCase() === name);
function failFast(env) {
  for (const name of FAILFAST_DROP) for (const k of keysOf(env, name)) delete env[k];
  for (const [name, value] of Object.entries(GIT_SET)) {
    for (const k of keysOf(env, name)) if (k !== name) delete env[k];
    env[name] = value;
  }
  const ssh = keysOf(env, 'GIT_SSH_COMMAND');
  if (!ssh.some((k) => env[k])) {
    for (const k of ssh) delete env[k];
    env.GIT_SSH_COMMAND = FAILFAST_SSH;
  }
  return env;
}

export const failFastEnv = (env = process.env) => failFast({ ...env });
export const applyFailFast = (target = process.env) => (target && typeof target === 'object' ? failFast(target) : target);
