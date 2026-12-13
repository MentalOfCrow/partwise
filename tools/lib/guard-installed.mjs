// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Is Partwise's guard hook attached to the runs it starts, and does it load?
// A run gets the hook through the CLI's --settings flag: tools/settings.template.json rendered for this checkout into
// <state>/runtime/run-settings.json. Nothing here reads a worker's or the user's own settings files.
//
// The template uses Claude Code's documented hook schema only: hooks.PreToolUse holds one group with matcher "*" and one
// entry { type: "command", command: "node \"<partwise-dir>/tools/hooks/pretooluse-guard.mjs\"", timeout: 30 }. The CLI
// blocks a call only on the hook's exit code 2 or a JSON deny, and lets it through on any other exit code or when the
// hook outlives its timeout, so the hook fails closed itself (its header) and denies on its own 20 s timer.
//
//   renderRunSettings({ root, stateDir }) -> the rendered file's absolute path, forward slashes
//       the template with <partwise-dir> replaced by root (forward slashes) in every string; root and stateDir must be
//       absolute, and a placeholder left over throws. A root holding a character that double quotes do not keep plain
//       in cmd.exe and in bash (" $ ` % \ or a control character) throws; a space, & and ' render exactly. The file is
//       written only when its text changes.
//   guardHookInstalled(settings, root, opts?) -> { ok, reason, found }
//       found: settings.hooks.PreToolUse has a command hook, in a group whose matcher covers every tool ('*', '' or
//       none), whose one command string runs exactly <root>/tools/hooks/pretooluse-guard.mjs: node, then the script as
//       an absolute path, bare or in double quotes (splitCommand below); paths compare normalized and
//       case-insensitively; its timeout, when set, is a number of at least MIN_TIMEOUT_S, so the hook's own deadline
//       (GUARD_DEADLINE_S) comes first. An entry with args (not in the hook schema: the CLI would run node alone, which
//       exits 1 and lets every call through), a relative path, another checkout's guard, a shell line around it or a
//       shorter timeout does not count. ok: found, the script exists and it passes the probe (probeGuardHook). reason:
//       one line, '' when ok. Only hooks and disableAllHooks are read from settings; no other value is ever returned.
//       opts: { stateDir, timeoutMs }.
//   probeGuardHook(script, { stateDir, timeoutMs }) -> { ok, reason }
//       proves both sides, under <stateDir>/runtime/guard-probe (label guard-probe): one harmless call (a Read of the
//       script itself) must exit 0 within PROBE_TIMEOUT_MS, print no deny and log no guard-error event; then one
//       planted bad call (a Write into a folder outside the probe's scratch worktree, outputs and state folder) must be
//       denied, by exit code 2 or a JSON deny. A hook that does nothing (exit 0, no output) fails here.
//   installCheck({ root, stateDir }) -> { ok, reason }
//       the rendered file parses and holds the hook (guardHookInstalled, probe included). Cached by the mtimes and
//       sizes of the template, the rendered file, the hook, its worker and the modules and lists it loads; a failed
//       result is tried again after FAILED_TTL_MS. clearInstallCache() empties the cache.
//   runSettingsArgs({ root, stateDir }) -> ['--settings', <rendered file>]; throws a one-line reason when installCheck
//       fails. runner.mjs runWorker passes it to every CLI start; when it throws, no CLI starts.
//   refuseUnguarded(label, ctx, err, stateDir?) -> the one-line reason of a run refused for want of its guard, after one
//       guard-refused event (level high) in <state>/runtime/events.jsonl. runner.mjs calls it when runSettingsArgs throws.
//   permissionModeFor(label, role, ctx, opts?) -> 'bypassPermissions' | 'auto'
//       bypass only when the config opts in (bypassOptIn) and installCheck is ok; when the config opts in and the check
//       fails, one bypass-refused event (<state>/runtime/events.jsonl) and auto. config.mjs declares no opt-in key
//       today, so every run is auto.
//       opts (tests): { optIn, root, stateDir, check }.
//   withOwnGuard(groups, root), raiseGuardHook(settings, want, root): a settings file's guard entry in the template's shape
//       (one command string; an older exec-form entry of this guard is rewritten to it; no onFailure is added).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG_DEFAULTS, ENV, USER_CONFIG } from './config.mjs';
// the deny prefix the hook writes (one constant, kept in the hook, which loads with node built-ins only): the line of a
// denied probe call that names the rule
import { GUARD_PREFIX } from '../hooks/pretooluse-guard.mjs';

export const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HQ_ROOT = CODE_ROOT;   // the older name, kept for callers
export const GUARD_HOOK = 'pretooluse-guard.mjs';
export const PLACEHOLDER = '<partwise-dir>';
export const RUN_SETTINGS = 'run-settings.json';
export const BYPASS_KEY = 'bypassPermissions';
export const PROBE_LABEL = 'guard-probe';
export const PROBE_TIMEOUT_MS = 15000;
export const FAILED_TTL_MS = 60000;
export const GUARD_DEADLINE_S = 20;                    // the hook's own deadline (pretooluse-guard.mjs DEADLINE_MS)
export const MIN_TIMEOUT_S = GUARD_DEADLINE_S + 5;     // a hook timeout under this could end the hook before it denies
// characters a double-quoted path cannot hold plainly in both cmd.exe and bash
const UNQUOTABLE_RE = /["$`%\\\x00-\x1f\x7f]/;
export const guardScriptOf = (root = CODE_ROOT) => path.join(path.resolve(root), 'tools', 'hooks', GUARD_HOOK);
export const templateOf = (root = CODE_ROOT) => path.join(path.resolve(root), 'tools', 'settings.template.json');
export const runSettingsFile = (stateDir = ENV) => path.join(path.resolve(stateDir), 'runtime', RUN_SETTINGS);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const low = (p) => path.resolve(p).toLowerCase();
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const toSlash = (p) => p.split(path.sep).join('/');
const unquote = (s) => String(s).replace(/^(["'])(.*)\1$/, '$2');
const isNode = (prog) => /^node(\.exe)?$/i.test(path.basename(unquote(prog).replace(/\//g, path.sep)));
const errLine = (e) => oneLine(e?.code && e?.message ? `${e.code}: ${e.message}` : (e?.message || e)).slice(0, 200);
function mustBeAbsolute(p, name) {
  if (typeof p !== 'string' || !p || !path.isAbsolute(p) || /^[\\/](?![\\/])/.test(p)) throw new Error(`${name} must be an absolute path with a drive or root: ${oneLine(p) || 'none given'}`);
}

// ---------- the template ----------
function fill(v, dir, left) {
  if (typeof v === 'string') {
    const s = v.split(PLACEHOLDER).join(dir);
    for (const m of s.match(/<[a-z][a-z0-9-]*>/gi) || []) left.add(m);
    return s;
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, dir, left));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, dir, left)]));
  return v;
}
export function renderRunSettings({ root = CODE_ROOT, stateDir = ENV } = {}) {
  mustBeAbsolute(root, 'root');
  mustBeAbsolute(stateDir, 'stateDir');
  const dir = toSlash(path.resolve(root));
  const bad = UNQUOTABLE_RE.exec(dir);
  if (bad) throw new Error(`the Partwise folder path holds a character a hook command cannot quote (${JSON.stringify(bad[0])}): ${oneLine(dir)}`);
  const tpl = JSON.parse(fs.readFileSync(templateOf(root), 'utf8'));
  if (!isObj(tpl)) throw new Error('settings.template.json is not a JSON object');
  const left = new Set();
  const text = `${JSON.stringify(fill(tpl, dir, left), null, 2)}\n`;
  if (left.size) throw new Error(`settings.template.json has a placeholder this check does not fill: ${[...left].join(', ')}`);
  const file = runSettingsFile(stateDir);
  let old = null;
  try { old = fs.readFileSync(file, 'utf8'); } catch {}
  if (old !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }
  return toSlash(file);
}

// ---------- reading a settings object ----------
// One command string to argv, read the way cmd.exe and bash both read it: words split by spaces, each word bare or one
// double-quoted part. Inside double quotes a space, & | ; < > ^ ' ( ) and glob characters are plain text in both. null
// when the line holds anything a shell would act on or the two read apart: $ ` % \ " or a control character inside
// quotes or out, an operator, redirect, single quote, glob, comment or leading ~ in a bare word, or a quote glued to a
// word. Then it runs more than the script, or not the script.
const SPLIT_RE = /\s*(?:"([^"]*)"|([^\s"]+))(?=\s|$)/y;
function splitCommand(s) {
  const line = String(s).trim();
  if (!line || /[$`%\\\x00-\x1f\x7f]/.test(line)) return null;
  const out = [];
  SPLIT_RE.lastIndex = 0;
  while (SPLIT_RE.lastIndex < line.length) {
    const m = SPLIT_RE.exec(line);
    if (!m) return null;
    if (m[2] !== undefined && (/['&|;<>^()*?[\]{}]/.test(m[2]) || /^[~#]/.test(m[2]))) return null;
    out.push(m[1] ?? m[2]);
  }
  return out;
}
// the argv a hook entry runs, or null when it is not a command hook the CLI runs as written: an entry with args is
// not in the hook schema (the CLI would run its command alone)
function hookArgv(h) {
  if (!isObj(h) || h.type !== 'command' || typeof h.command !== 'string' || !h.command.trim() || h.args !== undefined) return null;
  return splitCommand(h.command);
}
const coversAll = (g) => g.matcher === undefined || g.matcher === null || g.matcher === '' || g.matcher === '*';
// a hook timeout (seconds) that lets the hook's own deadline come first: unset (the CLI's default) or >= MIN_TIMEOUT_S
const timeoutOk = (t) => t === undefined || (typeof t === 'number' && Number.isFinite(t) && t >= MIN_TIMEOUT_S);
// every command hook under hooks.PreToolUse: { argv, all, timeout } (all: its group's matcher covers every tool)
function preToolUseHooks(settings) {
  const groups = settings?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return [];
  const out = [];
  for (const g of groups) if (isObj(g) && Array.isArray(g.hooks)) for (const h of g.hooks) {
    const argv = hookArgv(h);
    if (argv) out.push({ argv, all: coversAll(g), timeout: h.timeout });
  }
  return out;
}
// the exec-form entries (command + args) whose args name a guard hook file: the old template's shape
function execFormGuards(settings) {
  const groups = settings?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((g) => (isObj(g) && Array.isArray(g.hooks) ? g.hooks : []))
    .filter((h) => isObj(h) && h.args !== undefined && JSON.stringify(h.args ?? null).toLowerCase().includes(GUARD_HOOK));
}
// true when argv runs exactly the script: node plus the script's absolute path, nothing else
function runsExactly(argv, script) {
  if (argv.length !== 2 || !isNode(argv[0])) return false;
  const p = unquote(argv[1]);
  return path.isAbsolute(p) && !/^[\\/](?![\\/])/.test(p) && low(p) === low(script);
}

// ---------- the probe ----------
const probeCache = new Map();   // low(script)|low(stateDir) -> { key, res, at }
const statKey = (p) => { try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return 'none'; } };
// the files a probe result depends on: the hook, its worker, the modules it loads and the lists
function probeFiles(script) {
  const hooks = path.dirname(script);
  const root = path.resolve(hooks, '..', '..');
  const lib = path.join(root, 'tools', 'lib');
  return [script, path.join(hooks, 'guard-worker.mjs'),
    ...['guard.mjs', 'guard-paths.mjs', 'guard-lists.mjs', 'guard-secrets.mjs', 'guard-secrets.json', 'redact.mjs', 'inbox.mjs'].map((f) => path.join(lib, f)),
    path.join(root, 'config', 'guard-lists.json'), path.join(root, 'config', 'guard-lists.local.json')];
}
export function clearInstallCache() { probeCache.clear(); installCache.clear(); }

export function probeGuardHook(script, { stateDir = ENV, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let st;
  try { st = fs.statSync(script); } catch { return { ok: false, reason: `the guard hook file is missing: ${toSlash(script)}` }; }
  if (!st.isFile()) return { ok: false, reason: `the guard hook is not a file: ${toSlash(script)}` };
  const key = probeFiles(script).map(statKey).join('|');
  const id = `${low(script)}|${low(stateDir)}`;
  const hit = probeCache.get(id);
  if (hit && hit.key === key && (hit.res.ok || Date.now() - hit.at < FAILED_TTL_MS)) return hit.res;
  const res = runProbe(script, { stateDir, timeoutMs });
  probeCache.set(id, { key, res, at: Date.now() });
  return res;
}

// a probe call's JSON deny on stdout, or null
function jsonDeny(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout || '').trim()); } catch {}
  const o = isObj(j) ? j.hookSpecificOutput : null;
  return isObj(o) && o.permissionDecision === 'deny' ? o : null;
}
function runProbe(script, { stateDir, timeoutMs }) {
  const dir = path.join(path.resolve(stateDir), 'runtime', PROBE_LABEL);
  const events = path.join(dir, 'runtime', 'events.jsonl');
  try { fs.mkdirSync(dir, { recursive: true }); fs.rmSync(events, { force: true }); } catch {}
  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) if (/^(HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i.test(k)) delete childEnv[k];
  Object.assign(childEnv, { HQ_SEAT: PROBE_LABEL, HQ_TASK: '', HQ_PART: '', HQ_ROLE: 'work', HQ_WORKTREE: '', HQ_OUTPUTS: dir, HQ_ENV: dir });
  const input = JSON.stringify({ session_id: PROBE_LABEL, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: script }, cwd: dir });
  const r = spawnSync(process.execPath, [script], { input, env: childEnv, cwd: dir, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
  const where = toSlash(script);
  const first = judgeHarmless(r, { where, timeoutMs, events });
  if (!first.ok) return first;
  return plantedCall(script, { dir, childEnv, timeoutMs, where });
}
// the planted bad call: a Write into a folder outside the probe's scratch worktree, outputs and state folder (nothing
// runs it: the hook only judges it). It must be denied, by exit code 2 or a JSON deny.
function plantedCall(script, { dir, childEnv, timeoutMs, where }) {
  const wt = path.join(dir, 'wt');
  const outside = path.join(path.dirname(dir), `${PROBE_LABEL}-outside`);
  try { for (const d of [wt, path.join(dir, 'out')]) fs.mkdirSync(d, { recursive: true }); } catch {}
  const env = { ...childEnv, HQ_WORKTREE: wt, HQ_OUTPUTS: path.join(dir, 'out'), HQ_ENV: dir };
  const input = JSON.stringify({ session_id: PROBE_LABEL, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(outside, 'zq-probe.txt'), content: 'zq' }, cwd: wt });
  const r = spawnSync(process.execPath, [script], { input, env, cwd: wt, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) return { ok: false, reason: `the guard hook did not finish its probe's planted bad call within ${timeoutMs} ms: ${where}` };
  if (r.status === 2 || (r.status === 0 && jsonDeny(r.stdout))) return { ok: true, reason: '' };
  return { ok: false, reason: `the guard hook let its probe's planted bad call through (a Write outside the probe worktree, exit ${r.status}), so it guards nothing: ${where}` };
}
function judgeHarmless(r, { where, timeoutMs, events }) {
  const lines = String(r.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = oneLine(lines.find((l) => /^[A-Za-z]*Error\b/.test(l)) || lines.at(-1) || '').slice(0, 160);
  if (r.error?.code === 'ETIMEDOUT' || r.signal) return { ok: false, reason: `the guard hook did not finish a probe call within ${timeoutMs} ms: ${where}` };
  if (r.error) return { ok: false, reason: `the guard hook could not be started (${r.error.code || r.error.message}): ${where}` };
  const failedEvent = () => { try { return fs.readFileSync(events, 'utf8').split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === 'guard-error') || null; } catch { return null; } };
  // exit 2 is the hook's fail-closed deny: its rules failed (a guard-error event), or it denied the harmless call
  if (r.status === 2) {
    const f = failedEvent();
    if (f) return { ok: false, reason: `the guard hook loads but its rules failed (${oneLine(f.text).slice(0, 160)}): ${where}` };
    return { ok: false, reason: `the guard hook denied its probe call (${oneLine(lines.find((l) => l.startsWith(GUARD_PREFIX)) || err).slice(0, 200)}): ${where}` };
  }
  if (r.status !== 0) return { ok: false, reason: `the guard hook does not load (exit ${r.status}${err ? `: ${err}` : ''}): ${where}` };
  const out = String(r.stdout || '').trim();
  if (out) {
    let j = null;
    try { j = JSON.parse(out); } catch {}
    if (!isObj(j)) return { ok: false, reason: `the guard hook printed something that is not a hook decision: ${where}` };
    const o = j.hookSpecificOutput;
    if (isObj(o) && o.permissionDecision === 'deny') return { ok: false, reason: `the guard hook denied its probe call (${oneLine(o.permissionDecisionReason).slice(0, 200)}): ${where}` };
  }
  const failed = failedEvent();
  if (failed) return { ok: false, reason: `the guard hook loads but its rules failed (${oneLine(failed.text).slice(0, 160)}): ${where}` };
  return { ok: true, reason: '' };
}

// ---------- the checks ----------
export function guardHookInstalled(settings, root = CODE_ROOT, opts = {}) {
  const script = guardScriptOf(root);
  const where = toSlash(script);
  if (!isObj(settings)) return { ok: false, found: false, reason: `the settings are missing or not a JSON object, so no PreToolUse hook runs ${where}` };
  if (settings.disableAllHooks === true) return { ok: false, found: false, reason: `the settings have disableAllHooks: true, so ${where} never runs` };
  const hooks = preToolUseHooks(settings);
  const mine = hooks.filter((h) => runsExactly(h.argv, script));
  if (!mine.some((h) => h.all && timeoutOk(h.timeout))) {
    let why = `no PreToolUse hook runs this checkout's guard ${where} (node plus that one absolute path)`;
    const argText = (h) => h.argv.slice(1).map(unquote);
    if (mine.some((h) => h.all)) why = `the PreToolUse hook for ${where} has a timeout under ${MIN_TIMEOUT_S} s or not a number, so the CLI could end it before its own ${GUARD_DEADLINE_S} s deadline denies`;
    else if (mine.length) why = `the PreToolUse hook for ${where} has a matcher that does not cover every tool`;
    else if (execFormGuards(settings).length) why = `the PreToolUse guard hook uses args, which Claude Code's hook schema does not have (the CLI would run node alone and let every call through): write it as one command string node "${where}"`;
    else {
      const other = hooks.map((h) => argText(h).find((a) => path.basename(a.replace(/\//g, path.sep)).toLowerCase() === GUARD_HOOK)).find(Boolean);
      if (other) why = `the PreToolUse guard hook runs ${toSlash(other)}, not ${where} as node plus that one absolute path`;
    }
    return { ok: false, found: false, reason: why };
  }
  const probe = probeGuardHook(script, opts);
  return { ok: probe.ok, found: true, reason: probe.reason };
}

const installCache = new Map();   // low(root)|low(stateDir) -> { key, res, at }
export function installCheck({ root = CODE_ROOT, stateDir = ENV } = {}) {
  let file;
  try { file = renderRunSettings({ root, stateDir }); } catch (e) { return { ok: false, reason: `the run settings could not be rendered: ${errLine(e)}` }; }
  const script = guardScriptOf(root);
  const key = [templateOf(root), file, ...probeFiles(script)].map(statKey).join('|');
  const id = `${low(root)}|${low(stateDir)}`;
  const hit = installCache.get(id);
  if (hit && hit.key === key && (hit.res.ok || Date.now() - hit.at < FAILED_TTL_MS)) return hit.res;
  let res;
  let settings = null;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { res = { ok: false, reason: `the rendered run settings do not parse: ${errLine(e)}` }; }
  if (!res) { const g = guardHookInstalled(settings, root, { stateDir }); res = { ok: g.ok, reason: g.reason }; }
  installCache.set(id, { key, res, at: Date.now() });
  return res;
}

export function runSettingsArgs({ root = CODE_ROOT, stateDir = ENV } = {}) {
  const c = installCheck({ root, stateDir });
  if (!c.ok) throw new Error(`the guard hook is not ready, so no run may start: ${oneLine(c.reason)}`);
  return ['--settings', toSlash(runSettingsFile(stateDir))];
}

// { on, why }: the config opts in only when config.mjs declares BYPASS_KEY and the user config sets it to true
export function bypassOptIn(cfg = USER_CONFIG, defaults = CONFIG_DEFAULTS) {
  if (!isObj(defaults) || !Object.prototype.hasOwnProperty.call(defaults, BYPASS_KEY)) return { on: false, why: `config.mjs declares no ${BYPASS_KEY} key, so bypass is off` };
  return cfg?.[BYPASS_KEY] === true ? { on: true, why: '' } : { on: false, why: `${BYPASS_KEY} is not true in the config` };
}
function refusedEvent(stateDir, label, ctx, reason) {
  try {
    const f = path.join(path.resolve(stateDir), 'runtime', 'events.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const part = /^\d+$/.test(String(ctx?.part ?? '')) ? Number(ctx.part) : (ctx?.part ?? null);
    fs.appendFileSync(f, `${JSON.stringify({ time: new Date().toISOString(), type: 'bypass-refused', level: 'warn', seat: label || null, task: ctx?.task || null, part, text: oneLine(`bypass refused for ${label || 'a run'}: ${reason}; running in auto mode`).slice(0, 1000) })}\n`);
  } catch {}
}
export function permissionModeFor(label, role, ctx = {}, opts = {}) {
  const opt = opts.optIn !== undefined ? { on: opts.optIn === true } : bypassOptIn();
  if (!opt.on) return 'auto';
  const stateDir = opts.stateDir || ENV;
  const c = (typeof opts.check === 'function' ? opts.check : installCheck)({ root: opts.root || CODE_ROOT, stateDir });
  if (c?.ok === true) return 'bypassPermissions';
  refusedEvent(stateDir, label, ctx, `${role || 'run'}: ${oneLine(c?.reason) || 'the install check failed'}`);
  return 'auto';
}

// ---------- a run refused for want of its guard (runner.mjs) ----------
export function refuseUnguarded(label, ctx = {}, err = null, stateDir = ENV) {
  const why = oneLine(err?.message || err || 'the guard hook is not ready').slice(0, 400);
  const reason = `Partwise refused this run, so the CLI was not started: ${why}`;
  try {
    const f = path.join(path.resolve(stateDir), 'runtime', 'events.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const part = /^\d+$/.test(String(ctx?.part ?? '')) ? Number(ctx.part) : (ctx?.part ?? null);
    fs.appendFileSync(f, `${JSON.stringify({ time: new Date().toISOString(), type: 'guard-refused', level: 'high', seat: label || null, task: ctx?.task || null, part, text: oneLine(`${ctx?.role || 'work'} run ${label || ''} refused: ${why}`).slice(0, 1000) })}\n`);
  } catch {}
  return reason;
}

// ---------- a guard entry in the template's shape ----------
const guardCommand = (script) => `node "${toSlash(script)}"`;
// the guard script an entry names, when it is a guard entry in either shape (one command string, or the old exec form
// with args), else null
function guardScriptIn(h) {
  if (!isObj(h) || h.type !== 'command' || typeof h.command !== 'string') return null;
  const argv = Array.isArray(h.args) ? [h.command, ...h.args.map(String)] : splitCommand(h.command);
  if (!argv || argv.length !== 2 || !isNode(argv[0])) return null;
  return path.basename(unquote(argv[1]).replace(/\//g, path.sep)).toLowerCase() === GUARD_HOOK ? unquote(argv[1]) : null;
}
// the template's PreToolUse groups with the guard pointed at this checkout's own file, as one command string
export function withOwnGuard(groups, root = CODE_ROOT) {
  const script = guardScriptOf(root);
  return (Array.isArray(groups) ? groups : []).map((g) => (isObj(g) && Array.isArray(g.hooks) ? {
    ...g,
    hooks: g.hooks.map((h) => {
      if (!guardScriptIn(h)) return h;
      const { args, onFailure, ...rest } = h;
      void args; void onFailure;
      return { ...rest, command: guardCommand(script) };
    }),
  } : g));
}
// brings an installed guard entry up to the template's shape: an exec-form entry (command node, args [this checkout's
// guard]) becomes the one command string, without args and onFailure; every entry that runs exactly this checkout's
// guard with a numeric timeout under want.timeout gets want.timeout. No onFailure is added (want.onFailure is ignored:
// it is not in the hook schema). A missing timeout and a guard of another path are left alone. Changes settings in
// place -> true when anything changed.
export function raiseGuardHook(settings, want = {}, root = CODE_ROOT) {
  const script = guardScriptOf(root);
  let changed = false;
  for (const g of Array.isArray(settings?.hooks?.PreToolUse) ? settings.hooks.PreToolUse : []) {
    if (!isObj(g) || !Array.isArray(g.hooks)) continue;
    for (const h of g.hooks) {
      const named = guardScriptIn(h);   // node plus one guard path, in either shape
      if (!named || !runsExactly(['node', named], script)) continue;
      if (Array.isArray(h.args) || h.onFailure !== undefined) { delete h.args; delete h.onFailure; h.command = guardCommand(script); changed = true; }
      if (Number.isFinite(want.timeout) && typeof h.timeout === 'number' && h.timeout < want.timeout) { h.timeout = want.timeout; changed = true; }
    }
  }
  return changed;
}
