#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Stand-in for claude.exe in tests: HQ_CLAUDE_EXE=<this file> makes the runner start it with node.
// Spends nothing. Reads the prompt from stdin and answers in stream-json, shaped like real runs.
// What it does depends on a word in the prompt:
//   MOCK_ASK        ends on a plain question ("...alpha.txt or beta.txt?" then "I'll wait...")
//   MOCK_ASK_MONEY  ends on a money question ("Should I refund the customer who paid twice?")
//   MOCK_MARK       ends with "NEEDS YOU: ..." and "OPTIONS: staging | prod"
//   MOCK_QUESTION: <text>  ends with "NEEDS YOU: <text>" (the rest of that prompt line; triage tests)
//   MOCK_DENY       a Bash call blocked by a rule: system permission_denied + permission_denials
//                   (MOCK_DENY_CMD=<command> in the environment: the Bash command it blocks instead of
//                   "git push origin main", and the result reads "<command> was denied, so that step is not
//                   done yet."; unset, MOCK_DENY is unchanged)
//   MOCK_DENY_AUTO  a Bash call blocked by the auto-mode classifier (tool_result_meta reject only)
//   MOCK_DENY_MEMORY      a Write to the run's auto-memory folder blocked ("no approval surface"), then "Done."
//   MOCK_DENY_MEMORY_ASK  the same, then "NEEDS YOU: ... memory file was blocked; skip it or retry?"
//   MOCK_DENY_MEMORY_MIX  the memory Write and a "git push" both blocked
//   MOCK_DENY_GUARD       a Bash "rm -rf build" denied by the guard hook (reason "Partwise guard: rm-recursive: ...
//                         Allowed instead: ...", all three signals), then "NEEDS YOU: approve ...?"
//   MOCK_DENY_GUARD_TWICE the same, and a resumed run of that session is denied again (needs MOCK_CLAUDE_LOG)
//   MOCK_DENY_GUARD_ERR   the same deny, then an error result (error_during_execution)
//   MOCK_DENY_GUARD_MIX   the guard deny and a "git push" blocked by the mode (not the guard)
//   MOCK_DENY_GUARD_BARE  the deny only in the result's permission_denials (no reason anywhere in the run
//                         output); the mock appends the hook's comms/violations.jsonl line under HQ_ENV itself
//   MOCK_BUDGET     stops at the budget cap (error_max_budget_usd)
//   MOCK_AUTO_GONE  auto mode gives up: error result "Auto mode is unavailable ..."
//   MOCK_CRASH      dies without a result line: exit code 3 and "mock crash" on stderr
//   MOCK_MINUTES=<n> works n "minutes" before "Done.": a Bash "sleep <n>" tool call, then one
//                   text line per minute; a minute is HQ_MOCK_MS_PER_MIN ms (default 1000). Parts
//                   of different sizes in one plan get different MOCK_MINUTES.
//   anything else   "Done."
// A resumed run (--resume <id>) reports the session id, the first line of the prompt and any
// --allowedTools rules it got. A run with --json-schema is a critic and returns PASS, or a planner
// (the schema has "parts") and returns a plan:
//   MOCK_PLAN=<file>  the plan JSON in that file ({ parts } or { plans: [first, replan] }: the
//                     second is used when the prompt carries the validator's feedback)
//   MOCK_PLAN=<name>  a built-in plan: even, overlap (two parts own the same file), lopsided
//                     (one 60-minute code part, then an even re-plan), research (one 48-minute
//                     research part to shard, plus a report part that depends on it)
//   no MOCK_PLAN      one small write part for persona research
// MOCK_RATE_LIMIT='<json>' (environment): emits rate_limit_event lines after init, with that object
// (or each object of an array) as rate_limit_info, the way real runs report limit readings.
// MOCK_TOOLS='<json>' (environment): a JSON array of { tool, input }. A fresh run without --json-schema
// makes each call after init, the way Claude Code does: it runs the PreToolUse command hooks of the
// CLI's own settings.json, in the config folder the CLI got (CFG below; matcher "*" or matching the tool
// name; stdin is the hook JSON, env inherited). A hook deny is reported like MOCK_DENY (permission_denied, a rejected
// tool_result, the result's permission_denials) with the hook's reason; an allowed call gets a
// success tool_result. Then the prompt's mode runs as usual. As in Claude Code, a hook that runs past its
// timeout, fails to start or prints no deny allows the call; MOCK_HOOK_LOG=<file> records every hook spawn
// (logHook below: wall ms, exit status, spawn error such as ETIMEDOUT, decision).
// MOCK_LIMIT_TEXT=<text> (environment): after those, the run ends the way a real one does on a usage limit:
// a synthetic assistant error message with that text, then an error result (api_error_status 429) with it.
// MOCK_RESUME_MINUTES=<n> (environment): a resumed run works n minutes (HQ_MOCK_MS_PER_MIN) before its
// "Resumed ..." result, so a resumed run can be cut off again.
// MOCK_INIT_MODEL=<id> (environment): the init event reports that model instead of --model (the user's
// own settings picked another model).
// HQ_MOCK_DELAY_MS=<ms> (environment): every run (not `auth status`) waits that long after init, then answers as
// usual, so a cancel can land on a live run. The same token in the prompt sets it for that run only and wins
// over the environment: a test attached to a running server cannot change the server's env.
// Unset (or 0): no wait.
// MOCK_CLAUDE_LOG=<file> appends one JSON line per run: { args, prompt, seat, autoMemory, role, hq, time }
// (seat: HQ_SEAT, the run's label, or null; autoMemory: the CLAUDE_CODE_DISABLE_AUTO_MEMORY value the run got, or null;
// role: HQ_ROLE, or null when empty; hq: the HQ_SEAT, HQ_TASK, HQ_PART, HQ_ROLE, HQ_WORKTREE, HQ_OUTPUTS and HQ_ENV
// values it got, each or null).
// MOCK_ENV_DUMP=<file> (environment, a file the test names): every run (not `auth status`) appends one JSON line
// { names, configDir, time }: the sorted names of the variables it got (never a value) and the CLI's config folder
// value (CFG below, null when unset), so a test sees what reaches the CLI. Unset: nothing is written.
// tools/lib/mcp-strict.mjs: the init event lists tools and mcp_servers the way the real
// CLI does. Without --strict-mcp-config it also lists the account's claude.ai connector (server "claude.ai Claude
// Docs", tools mcp__claude_ai_Claude_Docs__guide, __batch and __update), as real runs list it; with the flag it lists
// only the servers the --mcp-config files (or JSON strings) name, one stand-in tool mcp__<server>__tool each, so a run
// the runner starts (runner.mjs pushes the flags with tools/lib/hq-mcp.json, empty) lists no mcp__ tool.
// --tools '' (a text-only run) lists no built-in tool.
// `auth status --json` (the login check in lib/health.mjs) answers at once, without reading stdin or
// logging a run: signed in (email null, so any expected email matches) unless MOCK_AUTH (environment:
// JSON, or a file holding it) gives other fields: the fields themselves when a status field (loggedIn, authMethod,
// apiProvider, email, orgName, subscriptionType) is at its top level, e.g. {"loggedIn":false}, else the entry for the
// run's label (HQ_SEAT), e.g. {"worker-1":{"loggedIn":false}} (no label, or a label with no entry: no change); a CLI
// not signed in exits 1, like the real CLI.
// MOCK_LOGIN_LOST=<label,label> (environment): a run (any role, not `auth status`) whose label (HQ_SEAT) is listed,
// or every run with *, reads its prompt, logs it to MOCK_CLAUDE_LOG as usual, then writes "Failed to authenticate:
// OAuth session expired and could not be refreshed" to stderr and exits 1 before any stream line (no init, no result
// line), as the real CLI does when its sign-in has expired. `auth status` still answers signed in unless MOCK_AUTH
// says otherwise: the failed run is the signal.
// MOCK_SPAWN=<script> (environment): a run first starts `node <script>` (stdio ignored, not awaited), so it can leak a
// child (a script that leaves a child server and a grandchild). Detached: node kills a
// plain child when it exits (libuv's kill-on-close job); this one outlives the mock, as a dev server outlives claude.exe.
// MOCK_CLI_WARNING=<stderr|stdout|both> (environment; HQ task, tools/lib/cli-warning.mjs): every invocation
// (`auth status` and every run) first prints the one warning line Claude Code 2.1.319 prints for a model id it does not
// know ("[claude-code:unrecognized_model] ..."), on stderr as the real CLI does (any value but stdout or both), on
// stdout, or on both; MOCK_CLI_WARNING_TEXT replaces the words after the tag. Unset: no line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
// The CLI's config folder as the run got it (the user's own; null when the variable is unset). The mock reads only
// settings.json in it (MOCK_TOOLS) and never writes in it.
const CFG = process.env.CLAUDE_CONFIG_DIR || null;
if (process.env.MOCK_CLI_WARNING) {
  const i = args.indexOf('--model');
  const line = `[claude-code:unrecognized_model] ${process.env.MOCK_CLI_WARNING_TEXT || `Model ${(i >= 0 && args[i + 1]) || 'claude-fable-5-2'} is not a model this version knows; it is sent as given`}\n`;
  const where = process.env.MOCK_CLI_WARNING;
  if (where !== 'stdout') fs.writeSync(2, line);
  if (where === 'stdout' || where === 'both') fs.writeSync(1, line);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const STATUS_KEYS = ['loggedIn', 'authMethod', 'apiProvider', 'email', 'orgName', 'subscriptionType'];
  const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  let over = {};
  try {
    const v = process.env.MOCK_AUTH || '';
    const o = JSON.parse(v.trim().startsWith('{') ? v : fs.readFileSync(v, 'utf8'));
    if (plain(o)) {
      if (STATUS_KEYS.some((k) => Object.hasOwn(o, k))) over = o;   // the fields themselves
      else if (process.env.HQ_SEAT && plain(o[process.env.HQ_SEAT])) over = o[process.env.HQ_SEAT];   // the entry for the run's label
    }
  } catch {}
  const st = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: null, orgName: 'Mock org', subscriptionType: 'team', ...over };
  if (!st.loggedIn) Object.assign(st, { authMethod: over.authMethod || 'none', email: over.email ?? null, orgName: over.orgName ?? null });
  fs.writeSync(1, JSON.stringify(st, null, 2) + '\n');
  process.exit(st.loggedIn ? 0 : 1);
}
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const allowed = [];
{ const i = args.indexOf('--allowedTools'); if (i >= 0) for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) allowed.push(args[j]); }
const resume = val('--resume');
const sid = resume || val('--session-id') || crypto.randomUUID();
const seat = process.env.HQ_SEAT || null;   // the run's label, never a folder
let prompt = '';
try { prompt = fs.readFileSync(0, 'utf8'); } catch {}
const hq = Object.fromEntries(['HQ_SEAT', 'HQ_TASK', 'HQ_PART', 'HQ_ROLE', 'HQ_WORKTREE', 'HQ_OUTPUTS', 'HQ_ENV'].map((k) => [k, process.env[k] ?? null]));
if (process.env.MOCK_CLAUDE_LOG) fs.appendFileSync(process.env.MOCK_CLAUDE_LOG, JSON.stringify({ args, prompt, seat, autoMemory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null, role: process.env.HQ_ROLE || null, hq, time: new Date().toISOString() }) + '\n');
if (process.env.MOCK_ENV_DUMP) fs.appendFileSync(process.env.MOCK_ENV_DUMP, JSON.stringify({ names: Object.keys(process.env).sort(), configDir: CFG, time: new Date().toISOString() }) + '\n');
// MOCK_LOGIN_LOST_SHAPE=result makes that failure one instead (as Claude Code 2.1.319 reported it): an init line,
// an assistant line and a result line { subtype: 'success', is_error: true, result: <text>, terminal_reason:
// 'api_error' } on stdout, nothing on stderr, exit 1. MOCK_LOGIN_LOST_TEXT sets the text (default: the text above).
const lost = (process.env.MOCK_LOGIN_LOST || '').split(',').map((s) => s.trim()).filter(Boolean);
if (lost.includes('*') || (seat && lost.includes(seat))) {
  const text = process.env.MOCK_LOGIN_LOST_TEXT || 'Failed to authenticate: OAuth session expired and could not be refreshed';
  if (process.env.MOCK_LOGIN_LOST_SHAPE === 'result') {
    const sidLost = resume || val('--session-id') || crypto.randomUUID();
    const line = (o) => fs.writeSync(1, JSON.stringify({ ...o, session_id: sidLost }) + '\n');
    line({ type: 'system', subtype: 'init', model: val('--model') || 'claude-opus-5-5', tools: [] });
    line({ type: 'assistant', message: { id: 'msg_mock_lost', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } } });
    line({ type: 'result', subtype: 'success', is_error: true, result: text, terminal_reason: 'api_error', api_error_status: null, duration_ms: 1, duration_api_ms: 0, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
    process.exit(1);
  }
  fs.writeSync(2, `${text}\n`);   //shape: stderr only, no stream line
  process.exit(1);
}
if (process.env.MOCK_SPAWN) { try { spawn(process.execPath, [process.env.MOCK_SPAWN], { stdio: 'ignore', windowsHide: true, detached: true }).unref(); } catch {} }

const out = (o) => process.stdout.write(JSON.stringify({ ...o, session_id: sid }) + '\n');
let n = 0;
const msgId = () => `msg_mock_${++n}`;
const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const say = (text) => out({ type: 'assistant', message: { id: msgId(), model: 'mock', role: 'assistant', content: [{ type: 'text', text }], usage } });
const toolDenials = [];   // MOCK_TOOLS calls a PreToolUse hook denied
const result = (text, extra = {}) => out({ type: 'result', subtype: 'success', is_error: false, result: text, usage, total_cost_usd: 0, ...extra, permission_denials: [...toolDenials, ...(extra.permission_denials || [])] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function toolUse(name, input) {
  const id = `toolu_mock_${crypto.randomBytes(4).toString('hex')}`;
  out({ type: 'assistant', message: { id: msgId(), model: 'mock', role: 'assistant', content: [{ type: 'tool_use', id, name, input }], usage } });
  return id;
}
function blockedBash(command, { rule }) {
  const id = toolUse('Bash', { command, description: 'Push the branch' });
  const why = rule ? 'Permission to use Bash has been denied because Claude Code is running in don\'t ask mode. IMPORTANT: details follow.' : 'This action was blocked by the auto mode classifier: pushing to a remote is outside the task.';
  if (rule) out({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'mode', message: why });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: why, is_error: true }] }, tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'config', reason_type: rule ? 'mode' : 'classifier' } }] });
  return { tool_name: 'Bash', tool_use_id: id, tool_input: { command, description: 'Push the branch' } };
}
// A blocked auto-memory write, as headless runs saw it (all three signals). The path is only text in the events: the
// CLI's config folder, else the folder the CLI uses without one; nothing is read or written there.
const MEMORY_FILE = path.join(CFG || path.join(os.homedir(), '.claude'), 'projects', 'C--proj', 'memory', 'notes.md');
function blockedWrite(filePath) {
  const input = { file_path: filePath, content: '# note\n' };
  const id = toolUse('Write', input);
  const why = 'asyncAgent: no approval surface in this session; permission request denied automatically';
  out({ type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: id, decision_reason_type: 'mode', message: why });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: why, is_error: true }] }, tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'config', reason_type: 'mode' } }] });
  return { tool_name: 'Write', tool_use_id: id, tool_input: input };
}
// A Bash call denied by the guard hook (tools/hooks/pretooluse-guard.mjs reason format).
const GUARD_CMD = 'rm -rf build';
const GUARD_WHY = 'Partwise guard: rm-recursive: Recursive deletes are blocked for seats: rm -rf build. Allowed instead: node tools\\scratch-clean.mjs <folder> (dry run, then --apply).';
function guardDeniedBash({ bare = false } = {}) {
  const input = { command: GUARD_CMD, description: 'Clean the build folder' };
  const id = toolUse('Bash', input);
  if (bare) {
    const e = process.env;
    if (e.HQ_ENV) {
      const f = path.join(e.HQ_ENV, 'comms', 'violations.jsonl');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.appendFileSync(f, JSON.stringify({ time: new Date().toISOString(), seat: e.HQ_SEAT || null, task: e.HQ_TASK || null, part: /^\d+$/.test(e.HQ_PART || '') ? Number(e.HQ_PART) : null, role: e.HQ_ROLE || null, rule: 'rm-recursive', tool: 'Bash', head: GUARD_CMD, action: 'deny' }) + '\n');
    }
  } else {
    out({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'hook', message: GUARD_WHY });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: GUARD_WHY, is_error: true }] }, tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'hook', reason_type: 'hook' } }] });
  }
  return { tool_name: 'Bash', tool_use_id: id, tool_input: input };
}
// The prompt of the run that started session id, from MOCK_CLAUDE_LOG; null without the log.
function firstPrompt(id) {
  try {
    for (const l of fs.readFileSync(process.env.MOCK_CLAUDE_LOG, 'utf8').split('\n')) {
      let r; try { r = JSON.parse(l); } catch { continue; }
      const i = r.args.indexOf('--session-id');
      if (i >= 0 && r.args[i + 1] === id) return r.prompt;
    }
  } catch {}
  return null;
}
const GUARD_ASK = 'The recursive delete was denied by the Partwise guard.\n\nNEEDS YOU: approve "rm -rf build" so I can clean the build folder?';
// MOCK_TOOLS: one tool call through the CLI's PreToolUse hooks; returns the denial or null.
function preToolHooks(tool) {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(path.join(CFG || '', 'settings.json'), 'utf8')); } catch {}
  const groups = Array.isArray(s?.hooks?.PreToolUse) ? s.hooks.PreToolUse : [];
  const matches = (m) => { if (!m || m === '*') return true; try { return new RegExp(`^(?:${m})$`).test(tool); } catch { return m === tool; } };
  return groups.filter((g) => matches(g?.matcher)).flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : []).filter((h) => h?.type === 'command' && h.command));
}
// MOCK_HOOK_LOG line: { time, task, seat, tool, head, ms, timeoutMs, status, signal, error, decision }; error is the
// spawn error code (ETIMEDOUT when the hook ran past its timeout), decision what the run did with the call.
function logHook(tool, input, ms, timeoutMs, r, decision) {
  const f = process.env.MOCK_HOOK_LOG;
  if (!f) return;
  const head = String(input?.command ?? input?.url ?? input?.file_path ?? input?.path ?? input?.pattern ?? '').slice(0, 120);
  try { fs.appendFileSync(f, JSON.stringify({ time: new Date().toISOString(), task: process.env.HQ_TASK || null, seat: process.env.HQ_SEAT || null, tool, head, ms, timeoutMs, status: r.status, signal: r.signal, error: r.error?.code || (r.error ? String(r.error.message) : null), decision }) + '\n'); } catch {}
}
function hookedTool(tool, input) {
  const id = toolUse(tool, input);
  for (const h of preToolHooks(tool)) {
    const stdin = JSON.stringify({ session_id: sid, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, cwd: process.cwd(), permission_mode: val('--permission-mode') || 'default' });
    const opts = { input: stdin, encoding: 'utf8', timeout: (Number(h.timeout) || 60) * 1000, windowsHide: true };
    const t0 = Date.now();
    const r = Array.isArray(h.args) ? spawnSync(h.command, h.args, opts) : spawnSync(h.command, { ...opts, shell: true });
    let o = null; try { o = JSON.parse(String(r.stdout || '').trim()); } catch {}
    logHook(tool, input, Date.now() - t0, opts.timeout, r, o?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow');
    if (o?.hookSpecificOutput?.permissionDecision !== 'deny') continue;
    const why = String(o.hookSpecificOutput.permissionDecisionReason || 'Denied by a PreToolUse hook.');
    out({ type: 'system', subtype: 'permission_denied', tool_name: tool, tool_use_id: id, decision_reason_type: 'hook', message: why });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: why, is_error: true }] }, tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'hook', reason_type: 'hook' } }] });
    return { tool_name: tool, tool_use_id: id, tool_input: input };
  }
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok (mock)', is_error: false }] } });
  return null;
}

// ---------- planner plans ----------
const part = (title, persona, kind, estMinutes, files, more = {}) => ({ title, persona, kind, estMinutes, files, prompt: `${title}. MOCK_MINUTES=1`, acceptance: [`${title} is done`], ...more });
const PLANS = {
  even: { parts: [part('Part A', 'researcher', 'research', 10, []), part('Part B', 'writer', 'write', 12, ['docs/b.md']), part('Part C', 'operator', 'write', 11, ['docs/c.md'])] },
  overlap: { parts: [part('Edit console', 'engineer', 'write', 10, ['dashboard/console.js']), part('Restyle console', 'writer', 'write', 10, ['dashboard/']), part('Write notes', 'researcher', 'write', 10, ['docs/notes.md'])] },
  lopsided: { plans: [
    { parts: [part('Everything at once', 'writer', 'write', 60, ['docs/all.md']), part('Small note', 'researcher', 'write', 5, ['docs/note.md'])] },
    { parts: [part('First half', 'writer', 'write', 12, ['docs/one.md']), part('Second half', 'researcher', 'write', 12, ['docs/two.md']), part('Small note', 'operator', 'write', 8, ['docs/note.md'])] },
  ] },
  research: { parts: [part('Research the field', 'researcher', 'research', 48, []), part('Write the summary', 'writer', 'report', 10, ['docs/summary.md'], { dependsOn: [1], inputs: [1] })] },
};
function planFor(text) {
  const m = text.match(/MOCK_PLAN=([^\s"']+)/);
  const spec = m ? m[1].replace(/[.,;]+$/, '') : null;
  let plan = { parts: [part('Do the request', 'owner', 'write', 5, [])] };
  if (spec && PLANS[spec]) plan = PLANS[spec];
  else if (spec) { try { plan = JSON.parse(fs.readFileSync(spec, 'utf8')); } catch { plan = { parts: [] }; } }
  if (Array.isArray(plan.plans)) plan = /Your last plan had these problems/.test(text) && plan.plans[1] ? plan.plans[1] : plan.plans[0];
  return plan;
}

// the tools and MCP servers of the run, as the CLI's init event lists them (see the header)
const BUILTIN_TOOLS = ['Task', 'Bash', 'Glob', 'Grep', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'TodoWrite'];
const CONNECTOR = { server: 'claude.ai Claude Docs', tools: ['mcp__claude_ai_Claude_Docs__guide', 'mcp__claude_ai_Claude_Docs__batch', 'mcp__claude_ai_Claude_Docs__update'] };
function mcpConfigs() {   // every value after --mcp-config up to the next flag (the CLI's <configs...>)
  const i = args.indexOf('--mcp-config');
  const out = [];
  if (i >= 0) for (let k = i + 1; k < args.length && !args[k].startsWith('--'); k++) out.push(args[k]);
  return out;
}
function mcpInit() {
  const servers = [];
  for (const c of mcpConfigs()) {
    let cfg = null;
    try { cfg = JSON.parse(c.trim().startsWith('{') ? c : fs.readFileSync(c, 'utf8')); } catch { continue; }
    const list = cfg?.mcpServers && typeof cfg.mcpServers === 'object' && !Array.isArray(cfg.mcpServers) ? Object.keys(cfg.mcpServers) : [];
    for (const name of list) if (!servers.includes(name)) servers.push(name);
  }
  if (!args.includes('--strict-mcp-config')) servers.push(CONNECTOR.server);   // the login's connector, offered to every run that does not opt out
  const mcpTools = servers.flatMap((s) => (s === CONNECTOR.server ? CONNECTOR.tools : [`mcp__${s.replace(/[^A-Za-z0-9_]+/g, '_')}__tool`]));
  const builtin = args.includes('--tools') && (val('--tools') ?? '') === '' ? [] : BUILTIN_TOOLS;
  return { tools: [...builtin, ...mcpTools], mcp_servers: servers.map((name) => ({ name, status: 'connected' })) };
}
out({ type: 'system', subtype: 'init', cwd: process.cwd(), permissionMode: val('--permission-mode') || 'default', model: process.env.MOCK_INIT_MODEL || val('--model') || 'mock', ...mcpInit() });
if (process.env.MOCK_RATE_LIMIT) {
  let infos = []; try { infos = [].concat(JSON.parse(process.env.MOCK_RATE_LIMIT)); } catch {}
  for (const info of infos) out({ type: 'rate_limit_event', rate_limit_info: info });
}
{
  const delayMs = Number(prompt.match(/\bHQ_MOCK_DELAY_MS=(\d+)/)?.[1] ?? process.env.HQ_MOCK_DELAY_MS) || 0;
  if (delayMs > 0) await sleep(delayMs);
}
const schema = val('--json-schema');
if (process.env.MOCK_TOOLS && !schema && !resume) {
  let calls = []; try { calls = [].concat(JSON.parse(process.env.MOCK_TOOLS)); } catch {}
  for (const c of calls) { const d = c?.tool ? hookedTool(String(c.tool), c.input ?? {}) : null; if (d) toolDenials.push(d); }
}
if (process.env.MOCK_LIMIT_TEXT) {
  // shaped like a real usage-limit message line and its result line
  const text = process.env.MOCK_LIMIT_TEXT;
  const zero = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  out({ type: 'assistant', message: { id: msgId(), model: '<synthetic>', role: 'assistant', type: 'message', stop_reason: 'stop_sequence', content: [{ type: 'text', text }], usage: zero }, error: 'rate_limit', is_api_error_message: true });
  out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: text, terminal_reason: 'api_error', usage: zero, total_cost_usd: 0, permission_denials: [] });
} else if (schema && /"parts"/.test(schema)) {
  const plan = planFor(prompt);
  say(JSON.stringify(plan));
  result(JSON.stringify(plan), { structured_output: plan });
} else if (schema) {
  const v = { verdict: 'PASS', notes: 'mock critic' };
  say(JSON.stringify(v));
  result(JSON.stringify(v), { structured_output: v });
} else if (resume && /MOCK_DENY_GUARD_TWICE/.test(firstPrompt(sid) || '')) {
  const d = guardDeniedBash();
  say(GUARD_ASK);
  result(GUARD_ASK, { permission_denials: [d] });
} else if (resume) {
  const rmins = Number(process.env.MOCK_RESUME_MINUTES) || 0;
  if (rmins > 0) { say('Resuming.'); await sleep(rmins * (Number(process.env.HQ_MOCK_MS_PER_MIN) || 1000)); }
  const text = `Resumed ${sid}. Got: ${prompt.split(/\r?\n/)[0].trim()}${allowed.length ? ` | allowed: ${allowed.join(', ')}` : ''}`;
  say(text);
  result(text);
} else if (/MOCK_CRASH/.test(prompt)) {
  say('Working on it.');
  process.stderr.write('mock crash\n');
  process.exitCode = 3;
} else if (/MOCK_BUDGET/.test(prompt)) {
  say('Working on it.');
  out({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: '', errors: ['Reached maximum budget'], terminal_reason: 'budget_exhausted', usage, total_cost_usd: 0, permission_denials: [] });
} else if (/MOCK_AUTO_GONE/.test(prompt)) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Auto mode is unavailable - the server returned no safety verdict for the last 10 responses, so Claude stopped.', usage, total_cost_usd: 0, permission_denials: [] });
} else if (/MOCK_DENY_GUARD_ERR/.test(prompt)) {
  const d = guardDeniedBash();
  say('The recursive delete was denied by the Partwise guard.');
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: GUARD_ASK, usage, total_cost_usd: 0, permission_denials: [d] });
} else if (/MOCK_DENY_GUARD_MIX/.test(prompt)) {
  const a = guardDeniedBash(), b = blockedBash('git push origin main', { rule: true });
  say(GUARD_ASK);
  result(GUARD_ASK, { permission_denials: [a, b] });
} else if (/MOCK_DENY_GUARD/.test(prompt)) {
  const d = guardDeniedBash({ bare: /MOCK_DENY_GUARD_BARE/.test(prompt) });
  say(GUARD_ASK);
  result(GUARD_ASK, { permission_denials: [d] });
} else if (/MOCK_DENY_AUTO/.test(prompt)) {
  blockedBash('git push origin main', { rule: false });
  say('The push was blocked, so the branch is only local.');
  result('The push was blocked, so the branch is only local.');
} else if (/MOCK_DENY_MEMORY_MIX/.test(prompt)) {
  const a = blockedWrite(MEMORY_FILE), b = blockedBash('git push origin main', { rule: true });
  say('The memory note and the push were both blocked.');
  result('The memory note and the push were both blocked.', { permission_denials: [a, b] });
} else if (/MOCK_DENY_MEMORY_ASK/.test(prompt)) {
  const d = blockedWrite(MEMORY_FILE);
  const text = 'Finished the work.\n\nNEEDS YOU: the write to my memory file was blocked; skip it or retry?';
  say(text);
  result(text, { permission_denials: [d] });
} else if (/MOCK_DENY_MEMORY/.test(prompt)) {
  const d = blockedWrite(MEMORY_FILE);
  say('Done. The memory note could not be saved.');
  result('Done. The memory note could not be saved.', { permission_denials: [d] });
} else if (/MOCK_DENY/.test(prompt)) {
  const cmd = process.env.MOCK_DENY_CMD;
  const d = blockedBash(cmd || 'git push origin main', { rule: true });
  const text = cmd ? `${cmd} was denied, so that step is not done yet.` : 'The push was denied, so the branch is only local.';
  say(text);
  result(text, { permission_denials: [d] });
} else if (/MOCK_QUESTION: \S/.test(prompt)) {   // a scripted question, "NEEDS YOU: <the rest of that line>"
  const text = `Worked on the part.\n\nNEEDS YOU: ${prompt.match(/MOCK_QUESTION: (.+)/)[1].trim()}`;
  say(text);
  result(text);
} else if (/MOCK_MARK/.test(prompt)) {
  const text = 'Built and tested the change.\n\nNEEDS YOU: Ship it to staging or to prod?\nOPTIONS: staging | prod';
  say(text);
  result(text);
} else if (/MOCK_ASK_MONEY/.test(prompt)) {
  const text = 'Should I refund the customer who paid twice?\n\nI\'ll wait for your answer before touching the payment.';
  say(text);
  result(text);
} else if (/MOCK_ASK/.test(prompt)) {
  const text = 'Should the new file be called **alpha.txt** or **beta.txt**?\n\nI\'ll wait for your answer before creating anything.';
  say(text);
  result(text);
} else if (/MOCK_MINUTES=(\d+(?:\.\d+)?)/.test(prompt)) {
  const mins = Number(prompt.match(/MOCK_MINUTES=(\d+(?:\.\d+)?)/)[1]);
  const perMin = Number(process.env.HQ_MOCK_MS_PER_MIN) || 1000;
  toolUse('Bash', { command: `sleep ${mins}`, description: 'Simulated work' });
  for (let i = 1; i <= Math.ceil(mins); i++) { await sleep(Math.min(1, mins - i + 1) * perMin); say(`Minute ${i} of ${mins}.`); }
  result(`Done after ${mins} mock minutes.`);
} else {
  say('Done.');
  result('Done.');
}
