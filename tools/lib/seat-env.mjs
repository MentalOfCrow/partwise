// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The old file name of tools/lib/run-env.mjs, kept so modules that import it load unchanged (git-failfast.mjs imports
// GIT_SET from here). Everything is in run-env.mjs: no third-party sign-in in a run, and the CLI's own sign-in left
// exactly as the user's env has it. New code imports run-env.mjs.
export * from './run-env.mjs';
