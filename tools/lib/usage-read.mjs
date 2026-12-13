// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One usage read for the weekly reserve, at no token cost: `claude -p /usage` prints the session and weekly percentages
// Claude Code shows in /usage, from the sign-in's own account, without a model call. Partwise otherwise learns its limits
// only from the runs it starts (usage.mjs), so a week used outside Partwise, or a reading gone stale while nothing ran,
// would leave the reserve without a fresh figure. Only weekly-reserve.mjs calls it: while a reserve is on with floor rows,
// its reading is stale and its gate is armed (the dispatcher's own process), one read at a time, never again for its
// back-off after one that failed, and never while the memory gate refuses (the gate is asked after it). Tests swap the
// whole read for a stand-in (weekly-reserve.mjs _internals.setRefresher) or point HQ_CLAUDE_EXE at a stand-in script.
//
// The read: the prompt is the fixed text USAGE_PROMPT, never task text; --max-turns 1 on the small model READ_MODEL caps
// the cost should /usage ever become a model call, --no-session-persistence keeps no transcript, and the strict MCP
// list (mcp-strict.mjs) starts no connector. Its env is a run env like any run's (runner.mjs workerEnv, role usage:
// third-party sign-ins out, checked by run-env.mjs checkRunEnv before the start, its run folder removed after); its
// folder is <state>/runtime/usage-read. It ends after TIMEOUT_MS. An answer that reports any token use stops every later
// read in this process, with one warn event. Nothing of the output is kept but the parsed figures (usage.mjs record,
// label LABEL, source cli); a reason that quotes the CLI's own words is redacted first (redact.mjs).
//   USAGE_PROMPT, READ_MODEL, TIMEOUT_MS, LABEL
//   fromUsage(text, { now })  the /usage answer as a reading, or null when it has no usage line: "Current session: 32%
//                             used ... resets <time>" is windows.five_hour, "Current week (all models): ..." windows
//                             .seven_day (the all-models week the reserve reads), "Current week (<model>): ..." a model
//                             week. A line with no reset records its figure with no reset time
//   readUsage()               Promise of { ok: true, obs } or { ok: false, reason }: one read, queued behind any
//                             read still going. An answer with no weekly line is recorded and fails with the reason a
//                             sign-in with an API key gives (it sends no weekly reading)
// Tests: _internals.reset() clears the token stop.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CLAUDE_EXE, PATHS, appendEvent } from './config.mjs';
import { record, textReset } from './usage.mjs';
import { workerEnv } from './runner.mjs';   // the env every run gets, isolated per run
import { checkRunEnv, releaseRunEnv } from './run-env.mjs';
import { mcpArgs } from './mcp-strict.mjs';
import { parseCliJson, stripCliWarnings } from './cli-warning.mjs';
import { redactText } from './redact.mjs';

export const USAGE_PROMPT = '/usage';
export const READ_MODEL = 'claude-haiku-5-5';
export const TIMEOUT_MS = 60 * 1000;
export const LABEL = 'usage-read';
const exe = () => process.env.HQ_CLAUDE_EXE || CLAUDE_EXE;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const said = (s) => redactText(oneLine(s)).slice(0, 160);

// ---------- the answer ----------
const LINE_RE = /^\s*Current (session|week(?:\s*\(([^)]+)\))?)\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used(.*)$/gim;
const WEEK_TYPES = { 'all models': 'seven_day', all: 'seven_day', fable: 'seven_day_overage_included', opus: 'seven_day_opus', sonnet: 'seven_day_sonnet' };
const weekType = (name) => WEEK_TYPES[name] || WEEK_TYPES[name.replace(/\s+only$/, '')] || `seven_day_${name.replace(/[^a-z0-9]+/g, '_')}`;
export function fromUsage(text, { now = Date.now() } = {}) {
  try {
    const t = String(text ?? '').slice(0, 4000);
    const windows = {}, models = {};
    for (const m of t.matchAll(LINE_RE)) {
      const pct = Math.round(Number(m[3]) * 10) / 10;
      const resetMs = /resets?/i.test(m[4]) ? textReset(m[4], now) : null;
      const w = { pct, resetsAt: resetMs ? Math.round(resetMs / 1000) : null };
      if (m[1].toLowerCase() === 'session') { windows.five_hour = w; continue; }
      const type = weekType(String(m[2] || 'all models').trim().toLowerCase());
      if (type === 'seven_day') windows.seven_day = w; else models[type] = w;
    }
    if (!Object.keys(windows).length && !Object.keys(models).length) return null;
    return { at: new Date(now).toISOString(), source: 'cli', sessionId: null, windows, models, overage: null, model: null };
  } catch { return null; }
}

// ---------- one run ----------
function runUsage() {
  return new Promise((resolve) => {
    const cwd = path.join(PATHS.runtime, 'usage-read');
    const bin = exe(), script = /\.[cm]?js$/i.test(bin);
    let env = null, child = null, out = '', err = '', done = false, timer = null;
    const finish = (r) => { if (done) return; done = true; if (timer) clearTimeout(timer); if (env) releaseRunEnv(env); resolve(r); };
    try {
      fs.mkdirSync(cwd, { recursive: true });
      env = workerEnv(LABEL, { role: 'usage' });
      const chk = checkRunEnv(env, process.env);
      if (!chk.ok) return finish({ ok: false, reason: `the run env check failed (${(chk.failed || []).join(', ') || 'no detail'}), so the read did not start` });
      const args = ['-p', USAGE_PROMPT, '--output-format', 'json', '--no-session-persistence', '--max-turns', '1', '--model', READ_MODEL, ...mcpArgs()];
      child = spawn(script ? process.execPath : bin, script ? [bin, ...args] : args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return finish({ ok: false, reason: `the read could not start (${said(e?.message || e)})` }); }
    timer = setTimeout(() => { try { child.kill(); } catch {} finish({ ok: false, reason: `no answer in ${TIMEOUT_MS / 1000} s` }); }, TIMEOUT_MS);
    timer.unref?.();
    child.stdout.on('data', (d) => { if (out.length < 64 * 1024) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 4096) err += d; });
    child.on('error', (e) => finish({ ok: false, reason: e?.code === 'ENOENT' ? 'the Claude Code CLI was not found' : `the read failed (${said(e?.message || e)})` }));
    child.on('close', (code) => {
      const j = parseCliJson(out);
      if (!j || typeof j !== 'object') return finish({ ok: false, reason: said(stripCliWarnings(err)) || `exit code ${code}, no answer` });
      const u = j.usage && typeof j.usage === 'object' ? j.usage : {};
      const tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((a, k) => a + (Number(u[k]) || 0), 0);
      if (tokens > 0) return finish({ ok: false, tokens, reason: `/usage used ${tokens} tokens` });
      finish({ ok: true, text: String(j.result ?? '') });
    });
  });
}

// ---------- the read ----------
let chain = Promise.resolve();   // one read at a time
let stopped = '';                // set once an answer reported token use
async function readOnce() {
  if (stopped) return { ok: false, reason: stopped };
  const startedAt = Date.now();   // the figures are a snapshot from the start of the run
  const r = await runUsage();
  if (!r.ok) {
    if (r.tokens) {
      stopped = `usage reads stopped: /usage reported ${r.tokens} tokens`;
      appendEvent({ type: 'usage-read', level: 'warn', text: `${stopped}; the weekly reserve holds until a run brings a fresh reading` });
    }
    return { ok: false, reason: r.reason };
  }
  const obs = fromUsage(r.text, { now: startedAt });
  if (!obs) return { ok: false, reason: 'the /usage answer had no usage line (signed out?)' };
  record(LABEL, obs);
  if (!obs.windows.seven_day) return { ok: false, reason: 'the /usage answer had no weekly line: a sign-in with an API key sends no weekly reading' };
  return { ok: true, obs };
}
export function readUsage() {
  const run = chain.then(() => readOnce());
  chain = run.catch(() => {});
  return run;
}

export const _internals = { reset: () => { stopped = ''; } };
