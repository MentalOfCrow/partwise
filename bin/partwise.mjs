#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The partwise command. All of it lives in tools/lib/cli.mjs; this runs main with the arguments after the script and
// hands its answer back as the exit code (0 done, 1 refused or failed). `partwise help` lists the verbs.
import { main } from '../tools/lib/cli.mjs';

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(`partwise crashed: ${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}. that one is on us.`);
  process.exitCode = 1;
}
