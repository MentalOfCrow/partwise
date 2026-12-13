#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The CLI's statusLine command. The CLI passes JSON on stdin; when it carries rate_limits, the reading goes to the
// one limits file of the user's own sign-in (<state>/runtime/limits/limits.json, through usage.mjs). Prints one line,
// such as "5h 24% | wk 41%"; without rate_limits (an API key) it prints the model and context instead and writes
// nothing. Never throws, always exits 0.
// Imports only usage.mjs and Node built-ins so it starts fast. It takes no name from the environment, reads no sign-in
// or credential file, and makes no request.
import { fromStatusline, record } from './lib/usage.mjs';

const CAP = 64 * 1024;
const FALLBACK = '5h n/a | wk n/a';
const LABEL = 'statusline';   // the label the reading is kept under (display only; there is one file per sign-in)
let done = false;

function finish(text) {
  if (done) return;
  done = true;
  let line = FALLBACK;
  try {
    const j = JSON.parse(text);
    const r = j && j.rate_limits;
    if (r && typeof r === 'object') {
      record(LABEL, fromStatusline(j));
      const f = (w) => (r[w] && Number.isFinite(r[w].used_percentage) ? `${Math.round(r[w].used_percentage)}%` : 'n/a');
      line = `5h ${f('five_hour')} | wk ${f('seven_day')}`;
    } else {
      // API keys never get rate_limits: show the model and context instead, write nothing.
      const model = j && j.model && typeof j.model.display_name === 'string' ? j.model.display_name.slice(0, 40) : '';
      const ctx = j && j.context_window && Number.isFinite(j.context_window.used_percentage) ? `ctx ${Math.round(j.context_window.used_percentage)}%` : '';
      line = [model, ctx].filter(Boolean).join(' | ') || FALLBACK;
    }
  } catch {}
  try { process.stdout.write(line + '\n'); } catch {}
  process.exitCode = 0;
}

process.on('uncaughtException', () => { finish(''); process.exitCode = 0; });
try {
  if (process.stdin.isTTY) finish('');
  else {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
      buf += d;
      if (buf.length > CAP) { finish(''); process.stdin.destroy(); }
    });
    process.stdin.on('end', () => finish(buf));
    process.stdin.on('error', () => finish(''));
    // Never hang the CLI's status bar if stdin is left open.
    setTimeout(() => { finish(buf); process.exit(0); }, 1500).unref();
  }
} catch { finish(''); }
