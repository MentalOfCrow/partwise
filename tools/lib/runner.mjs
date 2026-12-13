// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Partwise runner: one headless Claude Code run (claude -p, stream-json), streamed to disk. One sign-in per person: a run
// signs in the way the user's own CLI does. Its config folder, HOME and the CLI's own sign-in variables (run-env.mjs
// CLI_SIGN_IN) pass through exactly as the user's env has them; the runner keeps no per-run config folder, never reads,
// copies, writes or names a sign-in file, and injects no token. run-env.mjs takes every third-party sign-in out of the
// run's env. opts.seat is the run's label only (logs, the hook context, limit readings), never a folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ENV } from './config.mjs';   // the state folder, passed to the run's hooks as HQ_ENV
import { ensureHooks } from './run-hooks.mjs';   // the run's own git hooks folder: the Agent-Seat trailer, through run-scoped config
import { killTree, recordTree, endTree } from './proctree.mjs';   // each run's process tree is killed when its attempt ends
import { spawned, childRecord, stopSync, remember } from './safe-kill.mjs';   // the worker recorded at start, stopped only while it is that process
import { isolateRunEnv, checkRunEnv, refuseRun, releaseRunEnv, isCliSignIn } from './run-env.mjs';   // no third-party sign-in in a run
import { fileWrites } from './verdict-trust.mjs';   // r.files names a file once its file tool call came back without an error
import { mcpArgs } from './mcp-strict.mjs';   // every run loads MCP servers from Partwise's own list only, never the account's claude.ai connectors
import { toolTextWatch, MARKUP_CHARS_PER_TOKEN } from './report-run.mjs';   // stopOnToolText, a report run's runaway of tool calls written as text
import { isCliWarning, stripCliWarnings } from './cli-warning.mjs';   // Claude Code's [claude-code:unrecognized_model] line is no error
import { ANTHROPIC_KEY_SRC } from './redact.mjs';   // the CLI's key shape, masked before anything is stored (maskKeys below)
export { killTree };

const CLAUDE_EXE = process.env.HQ_CLAUDE_EXE || path.join(os.homedir(), '.local', 'bin', 'claude.exe');
// Test hook: HQ_CLAUDE_EXE may name a .mjs/.js stand-in (tools/lib/mock-claude.mjs), run with node.
const EXE_IS_SCRIPT = /\.m?js$/i.test(CLAUDE_EXE);

// The model and effort a run gets when its caller names none: none from here. No per-run folder holds settings, so the
// CLI's own settings decide unless the caller passes --model or --effort. Kept so callers keep their import.
export function seatModel(label) {
  void label;
  return { model: null, effort: null };
}

// The CLI's own key shape (an API key or a setup token) is masked in every line kept in out.jsonl and in the stderr
// callers keep, so a run that prints one never stores it.
const KEY_SHAPE_RE = new RegExp(ANTHROPIC_KEY_SRC, 'g');
const maskKeys = (s) => String(s).replace(KEY_SHAPE_RE, '$1<redacted>');

// parseLimit: a local reader of the plain limit text, so a run's limit is read even when usage.mjs does not load.
// A usage-limit text -> { resetAt } (epoch ms, 0 when the text names no reset time), or null. The usage module below
// reads the same texts in full when it loads; this keeps the plain "...limit reached|<epoch seconds>" form working without it.
function parseLimit(text) {
  const t = String(text ?? '').slice(0, 2000);
  if (!/usage limit|(?:hit|reached) your (?:[\w.-]+ )?limit/i.test(t) || /context (?:window|limit|length)/i.test(t)) return null;
  const m = t.match(/\|(\d{10})\b/);
  return { resetAt: m ? Number(m[1]) * 1000 : 0 };
}

// The guard check (guard-installed.mjs) loads lazily, inside a try. When it cannot load, no run starts
// (runWorker refuses it: no run without its guard hook) and the refusal says why. When it loads, runSettingsArgs hands
// every run the hook and its permissionModeFor decides the mode, given the run's label, role and context.
let guardLib = null;
let guardWhy = '';
try { guardLib = await import('./guard-installed.mjs'); } catch (e) { guardWhy = `not loaded (${e?.code || e?.name || 'error'}), so no bypass mode`; }
function permissionMode(label, role, ctx) {
  if (typeof guardLib?.permissionModeFor !== 'function') return { mode: 'auto', guardCheck: guardWhy || 'missing, so no bypass mode' };
  try { return { mode: guardLib.permissionModeFor(label, role, ctx) === 'bypassPermissions' ? 'bypassPermissions' : 'auto', guardCheck: 'loaded' }; }
  catch (e) { return { mode: 'auto', guardCheck: `failed (${e?.code || e?.name || 'error'}), so no bypass mode` }; }
}

// Limit readings (usage.mjs, limits from the CLI): every limit signal a run streams (each rate_limit_event, the
// usage-limit message text, the result error text) is recorded with the run's model, under the run's label, when the
// usage module loads. Tests swap in a stand-in with _setUsageLib.
let usageLib = null;
try { usageLib = await import('./usage.mjs'); } catch {}
export function _setUsageLib(lib) { usageLib = lib; }

// Environment for a run: the user's own env, minus the session markers of a Claude Code process the server may have been
// started from (CLAUDECODE, CLAUDE_CODE_*; a CLI sign-in variable among them stays) and minus inherited hook context,
// plus the run's hook context, safe.directory for its worktree and core.hooksPath for the run's own git hooks folder
// (run-hooks.mjs: the user's hooks still run, and a commit in a linked worktree gets the run's Agent-Seat trailer).
// GIT_CONFIG_* counts as command-line config: nothing is written to any git config file or into the user's repos.
// HQ_KIND=headless tells the hooks the run is headless.
// The hook context: HQ_SEAT (the run's label), HQ_TASK (task id), HQ_PART, HQ_ROLE, HQ_WORKTREE, HQ_OUTPUTS and HQ_ENV
// (the state folder), each '' when unknown; inherited values of these are dropped first.
// CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 turns Claude Code's auto-memory off for the run: a headless run cannot get approval
// for a memory write (the prompts carry the rule too).
// run-env.mjs isolateRunEnv then takes every third-party sign-in out of that env (config locations in a fresh empty run
// folder, token variables unset, no git credential helper); process.env is never changed.
const HQ_CTX_RE = /^HQ_(KIND|SEAT|TASK|PART|ROLE|WORKTREE|OUTPUTS|ENV)$/i;
const SESSION_RE = /^(CLAUDECODE|CLAUDE_CODE_.*)$/i;
const ctxValue = (v) => (v == null ? '' : String(v));
function runContext(label, { task, part, role, worktree, outputs } = {}) {
  return { HQ_SEAT: ctxValue(label), HQ_TASK: ctxValue(task), HQ_PART: ctxValue(part), HQ_ROLE: ctxValue(role), HQ_WORKTREE: ctxValue(worktree), HQ_OUTPUTS: ctxValue(outputs), HQ_ENV: ENV };
}
export function workerEnv(label, { tag, gitSafeDir, task, part, role, worktree, outputs } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!HQ_CTX_RE.test(k) && !(SESSION_RE.test(k) && !isCliSignIn(k))) env[k] = v;
  const extra = { HQ_KIND: 'headless', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...runContext(label, { task: task || (tag ? String(tag).split('/')[0] : null), part, role, worktree, outputs }) };
  const git = [];
  if (gitSafeDir) git.push(['safe.directory', gitSafeDir.replace(/\\/g, '/')]);
  const hooks = ensureHooks();
  if (hooks) git.push(['core.hooksPath', hooks.replace(/\\/g, '/')]);
  if (git.length) extra.GIT_CONFIG_COUNT = String(git.length);
  git.forEach(([k, v], i) => Object.assign(extra, { [`GIT_CONFIG_KEY_${i}`]: k, [`GIT_CONFIG_VALUE_${i}`]: v }));
  return isolateRunEnv({ ...env, ...extra }, { task: extra.HQ_TASK || null, part, role });
}

// Claude Code reads a prompt that starts with a slash command as that command, and some commands change account
// settings without a terminal. A run's prompt is task text, so a prompt that starts with one never starts: the command
// name, or ''.
const slashCommandOf = (prompt) => /^\s*(\/[A-Za-z][\w:-]*)/.exec(String(prompt ?? ''))?.[1] || '';

// One human-readable line for the log tail from a stream-json event, or null.
export function eventLine(ev) {
  if (ev.type === 'assistant') {
    const out = [];
    for (const c of ev.message?.content || []) {
      if (c.type === 'text' && c.text.trim()) out.push(c.text.replace(/\s+/g, ' ').trim().slice(0, 200));
      if (c.type === 'tool_use') {
        const i = c.input || {};
        const what = i.command || i.file_path || i.pattern || i.path || i.description || i.url || i.query || '';
        out.push(`${c.name}${what ? ': ' + String(what).replace(/\s+/g, ' ').slice(0, 160) : ''}`);
      }
    }
    return out.length ? out.join(' | ') : null;
  }
  if (ev.type === 'rate_limit_event' && ev.rate_limit_info?.status === 'rejected') return 'usage limit hit';
  if (ev.type === 'result') return `${ev.is_error ? 'ERROR' : 'finished'}: ${String(ev.result || ev.subtype || '').replace(/\s+/g, ' ').slice(0, 200)}`;
  return null;
}

// "Bash: git push origin main" for a tool call, for the user's inbox.
export function actionOf(tool, input = {}) {
  const what = input.command || input.file_path || input.notebook_path || input.url || input.pattern || input.path || input.query || input.description || '';
  return `${tool || 'tool'}${what ? ': ' + String(what).replace(/\s+/g, ' ').trim().slice(0, 300) : ''}`;
}
// Plain labels for decision_reason_type.
const REASON_LABEL = { mode: 'not allowed in this mode', classifier: 'auto mode judged it risky', rule: 'a deny rule matched' };
const firstSentence = (s) => String(s || '').replace(/\s+/g, ' ').trim().split(/(?<=\.)\s/)[0].slice(0, 240);

// Spawn a run. Returns { pid, kill, done } where done resolves to
// { code, sessionId, model, text, structured, tokens, costUsd, isError, limit, files, killed, stderr, subtype,
//   terminalReason, denials } (plus toolText on a stopped run, below).
// model: the model the run used, from the stream's system init event (null without one).
// limit (contract): null, or { resetAt (epoch ms, 0 = unknown), type, model, source } when the run hit a usage limit.
// type: the raw rateLimitType for a stream event, 'five_hour' or 'weekly_text' for limit text by its wording, else null
// (also for the HQ_TEST_LIMIT_SEATS stand-in); model: the run's model; source: 'stream' | 'message' | 'result' | 'stderr'.
// denials: [{ tool, toolUseId, input, action, reason }] from the three ways a run reports a blocked tool call:
// result.permission_denials, a system "permission_denied" event, and a tool result whose tool_result_meta
// permission_decision is "reject" (auto-mode classifier or a rule).
// opts: seat (the run's label), prompt, system, cwd, model, effort, resume, sessionId, maxBudgetUsd (passed on as
//       --max-budget-usd), maxTurns, jsonSchema, tools, disallowedTools, allowedTools (array of rules), outFile, tag,
//       gitSafeDir, onEvent(ev, line), role (work|critic|planner|steward|report|warmup), task, part, worktree,
//       outputs: the hook context; role also goes to the guard check (permissionMode above). Every run has an outputs
//       folder: without one it is the folder of outFile. worktree stays empty for a part with no git worktree.
// out.jsonl: the start line (with permissionMode, guardCheck and settings, the --settings file the CLI gets; no settings
// on a run that never starts the CLI), then one run-env line (run-env.mjs checkRunEnv); a
// failed check starts no CLI, writes the end line with code 1 and done resolves as an error whose stderr names the
// failed items. A prompt that starts with a slash command starts nothing either (a prompt-refused line, then the end).
// Guard: every start gets --settings <state>/runtime/run-settings.json (guard-installed.mjs runSettingsArgs, the guard
// hook); when its install check fails, nothing starts (a guard-refused line, then the end; done resolves as an error
// whose stderr is the one-line reason; one guard-refused event).
// MCP (mcp-strict.mjs): every run, whatever its role, also gets --strict-mcp-config --mcp-config
// <tools/lib/hq-mcp.json>, so it starts with Partwise's own MCP list (empty) and the account's claude.ai
// connectors are never offered to it.
// Report runs (report-run.mjs): opts.stopOnToolText (a report run with no tools) adds --include-partial-messages and
// watches the streamed text: once one text block holding a tool call written as text passes report-run.mjs
// RUNAWAY_CHARS, the run is stopped (its tree, as kill does, but not as killed) and done gives isError, text '' and
// toolText { line, chars } (that key only on a stopped run); out.jsonl gets one hq tool-text-stop line. The partial
// chunks (stream_event lines) are read in memory and never written to out.jsonl, so its lines are the usual ones. With no
// result line the tokens are the streamed messages' usage plus what the stream says the run wrote: the thinking_tokens
// estimates and the streamed text at report-run.mjs MARKUP_CHARS_PER_TOKEN (tokens.estimated true), never the
// near-zero output of the message starts alone.
export function runWorker(opts) {
  const ctx = { task: opts.task || null, part: opts.part ?? null, role: opts.role || null, worktree: opts.worktree || null, outputs: opts.outputs || path.dirname(path.resolve(opts.outFile)) };
  const perm = permissionMode(opts.seat, ctx.role, ctx);
  const mode = perm.mode;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode, '--permission-prompts', 'none', ...mcpArgs()];
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);
  if (opts.maxTurns) args.push('--max-turns', String(opts.maxTurns));
  if (opts.resume) args.push('--resume', opts.resume);
  else if (opts.sessionId) args.push('--session-id', opts.sessionId);
  if (opts.system) args.push('--append-system-prompt', opts.system);
  const budget = Number(opts.maxBudgetUsd);
  if (Number.isFinite(budget) && budget > 0) args.push('--max-budget-usd', String(budget));
  if (opts.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema));
  if (opts.tools != null) args.push('--tools', opts.tools);
  if (opts.stopOnToolText) args.push('--include-partial-messages');
  if (opts.disallowedTools) args.push('--disallowed-tools', opts.disallowedTools);
  if (opts.allowedTools?.length) args.push('--allowedTools', ...opts.allowedTools);

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const out = fs.createWriteStream(opts.outFile, { flags: 'a' });
  const write = (obj) => out.write(JSON.stringify(obj) + '\n');
  // the guard's --settings, asked before the start line so that line names the file the CLI gets (settings); a run
  // the test limit or a slash command stops never asks, as before, and a refusal still comes after the start line
  const forced = (process.env.HQ_TEST_LIMIT_SEATS || '').split(',').map((s) => s.trim()).includes(opts.seat);
  const slash = slashCommandOf(opts.prompt);
  const guard = {};
  if (!forced && !slash) { try { guard.args = guardLib.runSettingsArgs(); } catch (e) { guard.error = e; } }
  write({ type: 'hq', event: 'start', time: new Date().toISOString(), seat: opts.seat, model: opts.model || null, resume: opts.resume || null, cwd: opts.cwd, role: ctx.role, permissionMode: mode, guardCheck: perm.guardCheck, ...(guard.args ? { settings: guard.args[guard.args.indexOf('--settings') + 1] } : {}) });

  const state = { sessionId: opts.resume || opts.sessionId || null, model: null, text: '', structured: null, usage: null, msgUsage: new Map(), costUsd: 0, isError: false, limit: null, files: new Set(), killed: false, stderr: '', toolUses: new Map(), denials: new Map(), think: 0, textChars: 0, toolText: null };
  const writes = fileWrites();   // state.files gets a file at its file tool call's clean result, never at the call
  const deny = (id, tool, input, reason, type) => {
    const key = id || `${tool}:${state.denials.size}`;
    const use = state.toolUses.get(id) || {};
    const d = state.denials.get(key) || { tool: tool || use.name || null, toolUseId: id || null, input: input || use.input || {}, reason: '' };
    if (!d.tool) d.tool = use.name || null;
    if (input && !Object.keys(d.input).length) d.input = input;
    if ((reason || type) && !d.reason) d.reason = [REASON_LABEL[type] || type, firstSentence(reason)].filter(Boolean).join(': ');
    d.action = actionOf(d.tool, d.input);
    state.denials.set(key, d);
  };
  const runModel = () => state.model || opts.model || null;
  // Limit text (the usage-limit message, the result error text) -> a limit, recorded with the run's model.
  const textLimit = (text, source, sid) => {
    const forcedRun = sid === 'test-forced';
    let obs = null;
    try { obs = usageLib?.fromText?.(text, { model: runModel(), source }) || null; } catch {}
    const l = parseLimit(text);
    if (!l && !obs) return null;
    // the forced test limit (HQ_TEST_LIMIT_SEATS) never paints made-up numbers on the dashboard
    if (obs && !forcedRun) { try { usageLib.record(opts.seat, obs); } catch {} }
    let resetAt = l?.resetAt || obs?.resetAt || 0;
    // text without a reset time: the reset the stream reported for that window
    if (!resetAt && obs?.type && !forcedRun) {
      try {
        const L = usageLib.readLimits(opts.seat);
        const w = obs.type === 'five_hour' ? L?.session : L?.weekly?.[usageLib.weeklyKeyOf(obs.type, runModel())];
        const ms = Date.parse(w?.resetAt || '');
        if (ms > Date.now()) resetAt = ms;
      } catch {}
    }
    return { resetAt, type: forcedRun ? null : obs?.type ?? null, model: runModel(), source };
  };
  const handle = (ev) => {
    if (ev.session_id) state.sessionId = ev.session_id;
    for (const f of writes.see(ev)) state.files.add(f);
    if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.model === 'string' && ev.model) state.model = ev.model;
    if (ev.type === 'system' && ev.subtype === 'thinking_tokens') state.think += Number(ev.estimated_tokens_delta) || 0;   // a stopped run's thinking
    if (ev.type === 'system' && ev.subtype === 'permission_denied') deny(ev.tool_use_id, ev.tool_name, null, ev.decision_reason || ev.message, ev.decision_reason_type);
    if (ev.type === 'user') {
      for (const meta of ev.tool_result_meta || []) {
        if (meta?.permission_decision?.decision !== 'reject') continue;
        const res = (ev.message?.content || []).find((c) => c.type === 'tool_result' && c.tool_use_id === meta.id);
        const text = typeof res?.content === 'string' ? res.content : (res?.content || []).map((c) => c.text || '').join(' ');
        deny(meta.id, null, null, text, meta.permission_decision.reason_type);
      }
    }
    if (ev.type === 'assistant') {
      const m = ev.message || {};
      if (m.id && m.usage) state.msgUsage.set(m.id, m.usage);
      for (const c of m.content || []) if (c.type === 'tool_use' && c.id) state.toolUses.set(c.id, { name: c.name, input: c.input || {} });
      // an API error comes back as a synthetic assistant message
      if (ev.error || m.model === '<synthetic>') { const t = (m.content || []).map((c) => c.text || '').join(' '); const l = textLimit(t, 'message', ev.session_id); if (l) state.limit = state.limit || l; }
    }
    // every rate_limit_event (allowed or rejected) is a reading; the forced test limit (HQ_TEST_LIMIT_SEATS)
    // never paints made-up numbers on the dashboard
    if (ev.type === 'rate_limit_event' && ev.session_id !== 'test-forced') { try { usageLib?.record(opts.seat, usageLib.fromStream(ev, { model: runModel() })); } catch {} }
    if (ev.type === 'rate_limit_event' && ev.rate_limit_info?.status === 'rejected') {
      const i = ev.rate_limit_info;
      state.limit = { resetAt: (i.resetsAt || 0) * 1000, type: ev.session_id === 'test-forced' || typeof i.rateLimitType !== 'string' ? null : i.rateLimitType, model: runModel(), source: 'stream' };
    }
    if (ev.type === 'result') {
      state.text = String(ev.result || '');
      state.structured = ev.structured_output ?? null;
      state.usage = ev.usage || null;
      state.costUsd = Number(ev.total_cost_usd) || 0;
      state.isError = !!ev.is_error || ev.subtype !== 'success';
      state.subtype = ev.subtype || null;
      state.terminalReason = ev.terminal_reason || null;
      for (const d of ev.permission_denials || []) deny(d.tool_use_id, d.tool_name, d.tool_input, null);
      if ((state.isError || state.text.length < 400) && (state.isError || ev.api_error_status === 429)) { const l = textLimit(state.text, 'result', ev.session_id); if (l) state.limit = state.limit || l; }
    }
    opts.onEvent?.(ev, eventLine(ev));
  };
  const refused = (event, extra, stderr) => {
    state.stderr = stderr;
    write({ type: 'hq', event, time: new Date().toISOString(), ...extra });
    write({ type: 'hq', event: 'end', time: new Date().toISOString(), code: 1, killed: false });
    return { pid: 0, kill() {}, done: new Promise((resolve) => out.end(() => resolve(finish(1)))) };
  };

  // Test hook: HQ_TEST_LIMIT_SEATS=a,b makes the runs with those labels hit a usage limit without spawning anything,
  // so re-queueing can be tested for free (forced, above).
  if (forced) {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const evs = [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' }, session_id: 'test-forced' },
      { type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 429, result: `Claude AI usage limit reached|${resetsAt}`, session_id: 'test-forced', usage: {} },
    ];
    const done = new Promise((resolve) => setTimeout(() => { for (const ev of evs) { write(ev); handle(ev); } out.end(() => resolve(finish(1))); }, 50));
    return { pid: 0, kill() {}, done };
  }
  // a prompt that starts with a slash command starts nothing (slashCommandOf above); no env is built
  if (slash) return refused('prompt-refused', { command: slash.slice(0, 40) }, `Partwise refused this run: its prompt starts with ${slash.slice(0, 40)}, which Claude Code would run as a command. A run's prompt is task text.`);
  // every CLI start carries the guard hook: --settings <the rendered run settings> (guard-installed.mjs, asked above).
  // When the install check fails or that module did not load, nothing starts: a guard-refused line, a failed handle
  // whose stderr is the one-line reason, and one guard-refused event (guard-installed.mjs refuseUnguarded)
  if (guard.error || !guard.args) {
    const e = guard.error || new Error('no guard settings');
    const why = typeof guardLib?.refuseUnguarded === 'function' ? guardLib.refuseUnguarded(opts.seat, ctx, e) : `Partwise refused this run, so the CLI was not started: the guard check ${guardWhy || 'is missing'}`;
    return refused('guard-refused', { reason: why.slice(0, 400) }, why);
  }
  args.push(...guard.args);

  // one run-env line after the start line; a failed self-check starts no CLI (fail closed) and the run ends as an
  // error whose stderr names the failed items (run-env.mjs refuseRun also logs one warn event)
  const env = workerEnv(opts.seat, { tag: opts.tag, gitSafeDir: opts.gitSafeDir, ...ctx });
  const runEnv = checkRunEnv(env, process.env);
  write(runEnv.line);
  if (!runEnv.ok) {
    state.stderr = refuseRun(env, runEnv, { seat: opts.seat, ...ctx });
    write({ type: 'hq', event: 'end', time: new Date().toISOString(), code: 1, killed: false });
    return { pid: 0, kill() {}, done: new Promise((resolve) => out.end(() => resolve(finish(1)))) };
  }
  // the partial chunks of a stopOnToolText run, in memory only
  const watch = opts.stopOnToolText ? toolTextWatch() : null;
  const stopToolText = (hit) => {
    state.toolText = { line: hit.line, chars: hit.chars };
    write({ type: 'hq', event: 'tool-text-stop', time: new Date().toISOString(), chars: hit.chars, line: hit.line });
    endTree(tree, 'stopped').then((k) => { if (child.exitCode === null && !k.some((p) => p.pid === child.pid)) stopSync([childRecord(child)], { tree: true }); });
  };
  const streamEvent = (ev) => {
    if (ev.session_id) state.sessionId = ev.session_id;
    const e = ev.event || {};
    if (e.type === 'message_start' && e.message?.id && e.message.usage && !state.msgUsage.has(e.message.id)) state.msgUsage.set(e.message.id, e.message.usage);   // a stopped run still counts its prompt
    else if (e.type === 'content_block_start' && e.content_block?.type === 'text') watch.reset();
    else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string' && !state.toolText) {
      state.textChars += e.delta.text.length;
      const hit = watch.push(e.delta.text);
      if (hit) stopToolText(hit);
    }
  };
  const t0 = Date.now();
  let child;
  try { child = spawn(EXE_IS_SCRIPT ? process.execPath : CLAUDE_EXE, EXE_IS_SCRIPT ? [CLAUDE_EXE, ...args] : args, { cwd: opts.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
  catch (e) { releaseRunEnv(env); throw e; }
  spawned(child, { before: t0 });
  const tree = recordTree(`${opts.tag || ctx.task || 'run'}/${ctx.role || 'run'}/${child.pid}`, child.pid, { seat: opts.seat, task: ctx.task, part: ctx.part, role: ctx.role, worktree: ctx.worktree });
  child.stdin.on('error', () => {});
  child.stdin.end(opts.prompt);
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = maskKeys(buf.slice(0, i).trim());   // no key shape in out.jsonl or in what the run hands back
      buf = buf.slice(i + 1);
      if (!line || isCliWarning(line)) continue;   // a stray warning line on stdout stays out of out.jsonl
      let ev; try { ev = JSON.parse(line); } catch { out.write(line + '\n'); continue; }
      if (watch && ev?.type === 'stream_event') { streamEvent(ev); continue; }   // never written to out.jsonl
      out.write(line + '\n');
      handle(ev);
    }
  });
  child.stderr.on('data', (d) => { state.stderr = (state.stderr + d.toString('utf8')).slice(-4000); });

  function finish(code) {
    let usage = state.usage;
    if (!usage) { // killed or crashed before the result line: sum what streamed
      usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      for (const u of state.msgUsage.values()) for (const k of Object.keys(usage)) usage[k] += u[k] || 0;
    }
    const tokens = { in: usage.input_tokens || 0, out: usage.output_tokens || 0, cacheWrite: usage.cache_creation_input_tokens || 0, cacheRead: usage.cache_read_input_tokens || 0 };
    if (!state.usage && state.toolText) { tokens.out += state.think + Math.ceil(state.textChars / MARKUP_CHARS_PER_TOKEN); tokens.estimated = true; }   // what the stopped run wrote, from its stream
    tokens.work = tokens.in + tokens.out + tokens.cacheWrite;
    // the stderr every caller judges (limit text, dispatch's "killed from outside" rule, error text) is without Claude
    // Code's warning lines (cli-warning.mjs) and without key shapes
    const stderr = maskKeys(stripCliWarnings(state.stderr));
    if (!state.limit && stderr) state.limit = textLimit(stderr, 'stderr', null);
    return { code, sessionId: state.sessionId, model: state.model, text: state.toolText ? '' : state.text, structured: state.structured, tokens, costUsd: state.costUsd, isError: state.isError || (code !== 0 && !state.text) || !!state.toolText, limit: state.limit, files: [...state.files], killed: state.killed, stderr: stderr.slice(-800), subtype: state.subtype || null, terminalReason: state.terminalReason || null, ...(state.toolText ? { toolText: state.toolText } : {}),   // only on a stopped run
      // one entry per blocked action: a model may retry the same call
      denials: [...new Map([...state.denials.values()].map((d) => [d.action, d])).values()].slice(0, 10) };
  }
  const done = new Promise((resolve) => {
    child.on('error', (e) => { state.stderr += String(e); });
    child.on('close', (code) => {
      releaseRunEnv(env);   // the run folder goes when the run ends
      write({ type: 'hq', event: 'end', time: new Date().toISOString(), code, killed: state.killed });
      endTree(tree, state.killed || state.toolText ? 'stopped' : code === 0 && !state.isError ? 'done' : !state.subtype && !state.text && !stripCliWarnings(state.stderr).trim() ? 'interrupted' : 'failed');
      out.end(() => resolve(finish(code ?? -1)));
    });
  });
  return {
    pid: child.pid,
    // the whole tree, each kill a proc-kill event; when that left the worker alive, its record's tree (safe-kill)
    kill() { state.killed = true; endTree(tree, 'stopped').then((k) => { if (child.exitCode === null && !k.some((p) => p.pid === child.pid)) stopSync([childRecord(child)], { tree: true }); }); },
    done,
  };
}

// killTree(pid) (tools/lib/proctree.mjs, re-exported above): a process and its children. Only ever called
// with pids this module spawned (or that a task recorded as its own worker and that are still claude.exe).
// since (ISO, when the worker was started): Windows reuses pids and the user's own terminals and the
// desktop app are claude.exe too, so the process must also have been created within a minute of
// it (audit B-18). Without since, or when the creation time cannot be read, the answer is no.
const BORN_SLACK_MS = 60 * 1000;
export function isClaudePid(pid, since) {
  if (!pid) return false;
  const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  if (!/claude\.exe/i.test(r.stdout || '')) return false;
  const t0 = Date.parse(since || '');
  if (!t0) return false;
  const ps = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)}).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  const born = Date.parse((ps.stdout || '').trim());
  const ok = !!born && Math.abs(born - t0) <= BORN_SLACK_MS;
  if (ok) remember({ pid: Number(pid), startedAt: born, image: 'claude.exe' });   // killTree(pid) stops only this process
  return ok;
}
