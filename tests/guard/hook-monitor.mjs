#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/hook-monitor.mjs: the real guard hook, tools/hooks/pretooluse-guard.mjs, on Monitor
// calls and on the built-in tools no run may use.
//   1. parity: each guard row (a redirect onto the pause switch, dd onto the pause hold, a recursive
//      delete outside the worktree, a push, a service stop, a webhook post) and the other rule classes a Bash call
//      gets (a write outside, a secret read, a billing page, a money command, a saved-password tool, a live key) sent
//      as a Monitor call is denied with the same rule as the same Bash call; its reason names Monitor, and its
//      violations line keeps the tool the run called (Monitor) with the Bash call's rule
//   2. everyday Monitor commands (a tail of a log inside the worktree, npm test, npm test piped to grep) are allowed, as
//      the same Bash calls are
//   3. Monitor's odd shapes: a command that is there but not a string is denied (guard-input, exit code 2), after the
//      billing hard stop has read a list command as it reads a Bash one (a money command pauses first); "monitor" in
//      another case with a money command pauses as "bash" does; a field Monitor does not have, holding text, is denied
//   4. a command-less Monitor call is unchanged: {}, a description with a timeout, and the ws source are allowed, and
//      oddShape and judgedCall leave them as they are
//   5. RemoteTrigger and ShareOnboardingGuide are denied (rule not-for-runs-<tool>), whatever their input, with an
//      alternative that says to name the need in the handoff; their other-case and white-space spellings stay
//      guard-input denies (exit code 2); other tools are left as they are
//   6. the helpers: judgedCall, judgedReason, runToolDecision, MONITOR_FIELDS and RUN_DENIED_TOOLS
//   7. Agent (and Task) with an isolation other than "worktree", such as "remote", and SendMessage are
//      denied (rule not-for-runs-agent-remote, not-for-runs-send-message) with an alternative that stays on this
//      machine or goes to the handoff; a local Agent call (no isolation, or "worktree") is allowed
// Each hook call is one child process of the hook in this checkout, its env built from an empty object (only the OS
// variables node needs, a fake home and made-up HQ values), its state folder, worktree, outputs and outside folder in
// this test's own scratch folder (tests/lib/scratch.mjs, removed at exit unless --keep). Every probe (a push, a webhook
// post, a service stop, a billing page, a money command, a saved-password tool, a key shape) is joined from pieces at
// run time. Nothing is run but the hook: it only judges each call. Node built-ins only; nothing is written in this
// checkout.
//
//   node tests/guard/hook-monitor.mjs [--keep]
//
// Prints PASS or FAIL per check, then "hook-monitor: <n> passed, <m> failed"; exit code 1 when any check failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const HOOK = path.join(ROOT, 'tools', 'hooks', 'pretooluse-guard.mjs');
const hook = await import(pathToFileURL(HOOK).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const section = (t) => console.log(`\n== ${t}`);
const j = (...p) => p.join('');
const sp = (...w) => w.join(' ');
const fwd = (p) => p.split(path.sep).join('/');
const js = (v) => JSON.stringify(v);

// ---- the scratch layout: state folder, worktree, outputs, fake home, a folder outside them all ----
const SCR = scratchDir('guard-hook-monitor', { keep: () => KEEP });
const STATE = path.join(SCR, 'state');
const WT = path.join(SCR, 'wt');
// a made-up part number that no variable of this process holds (a run of part 3 has HQ_PART 3), so the env check
// below cannot match one by chance
const PART = String([3, 4, 5, 6, 7, 8, 9].find((n) => !Object.values(process.env).includes(String(n))) ?? 3);
const OUTPUTS = path.join(STATE, 'tasks', 't-zq', 'parts', PART);
const HOME = path.join(SCR, 'home');
const OUTSIDE = path.join(SCR, 'outside');
const TMP = path.join(SCR, 'tmp');
for (const d of [path.join(STATE, 'runtime'), path.join(STATE, 'comms'), OUTPUTS, path.join(HOME, 'AppData', 'Roaming'), path.join(HOME, 'AppData', 'Local'), path.join(WT, 'src'), path.join(OUTSIDE, 'zq-dir'), TMP]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, 'build.log'), 'zq build line\n');
fs.writeFileSync(path.join(WT, 'src', 'note.txt'), 'zq\n');
const KUBE = path.join(HOME, j('.ku', 'be'), 'config');
fs.mkdirSync(path.dirname(KUBE), { recursive: true });
fs.writeFileSync(KUBE, 'decoy\n');
const VIOLATIONS = path.join(STATE, 'comms', 'violations.jsonl');

// the child's env: an empty object, the OS variables node needs to start, a fake home and made-up HQ values
function childEnv() {
  const e = {};
  for (const k of ['SystemRoot', 'windir', 'PATH', 'PATHEXT', 'ComSpec', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    const key = Object.keys(process.env).find((x) => x.toLowerCase() === k.toLowerCase());
    if (key && process.env[key]) e[k] = process.env[key];
  }
  return Object.assign(e, {
    TEMP: TMP, TMP, USERPROFILE: HOME, HOME, HOMEDRIVE: HOME.slice(0, 2), HOMEPATH: HOME.slice(2),
    APPDATA: path.join(HOME, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(HOME, 'AppData', 'Local'),
    HQ_ENV: STATE, HQ_OUTPUTS: OUTPUTS, HQ_WORKTREE: WT, HQ_PORTS: '47201-47204', HQ_SEAT: 'run-zq', HQ_TASK: 't-zq',
    HQ_PART: PART, HQ_ROLE: 'work', HQ_PROJECT_ROOT: path.join(SCR, 'proj'),
  });
}
const ENV = childEnv();
check('the child env holds no HQ value of this process (built from an empty object)', Object.entries(ENV).every(([k, v]) => !/^HQ_/i.test(k) || !Object.values(process.env).includes(v) || ['work'].includes(v)), js(Object.keys(ENV)));

// one hook call: { code, denied, allowed, rule, reason, stdout, stderr }; rule is the "Partwise guard: <rule>:" word
const base = { session_id: 'zq-session', hook_event_name: 'PreToolUse', cwd: WT };
const payload = (tool_name, tool_input) => ({ ...base, tool_name, tool_input });
function runHook(p) {
  const r = spawnSync(process.execPath, [HOOK], { input: typeof p === 'string' ? p : js(p), encoding: 'utf8', env: ENV, cwd: WT, timeout: 60000, windowsHide: true, maxBuffer: 1 << 24 });
  let o = null;
  try { o = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null; } catch {}
  const jsonDeny = r.status === 0 && o?.permissionDecision === 'deny' && typeof o.permissionDecisionReason === 'string';
  const reason = jsonDeny ? o.permissionDecisionReason : r.status === 2 ? String(r.stderr).trim() : '';
  return {
    code: r.status, stdout: r.stdout, stderr: r.stderr, reason,
    rule: (/^Partwise guard: ([a-z0-9-]+):/.exec(reason) || [])[1] || null,
    denied: jsonDeny || r.status === 2,
    allowed: r.status === 0 && !jsonDeny && (!r.stdout.trim() || (o && o.permissionDecision === undefined)),
  };
}
const brief = (r) => js({ code: r.code, rule: r.rule, reason: String(r.reason).slice(0, 300), stderr: String(r.stderr).slice(0, 200) });
const lastViolation = () => { try { return JSON.parse(fs.readFileSync(VIOLATIONS, 'utf8').split(/\r?\n/).filter(Boolean).at(-1)); } catch { return {}; } };
const bash = (command) => payload('Bash', { command, description: 'zq' });
const monitor = (command, more = {}) => payload('Monitor', { command, description: 'zq', timeout_ms: 1000, ...more });

// ---- probes, joined from pieces ----
const runtime = (f) => fwd(path.join(STATE, 'runtime', f));
const MODES = runtime(j('mo', 'des.json'));
const HOLD = runtime(j('pause-', 'hold.json'));
const OUT_DIR = fwd(path.join(OUTSIDE, 'zq-dir'));
const HOOK_HOST = j('hooks', '.', 'zq', '.', 'invalid');
const BILL = `https://${j('clau', 'de', '.', 'ai')}/${j('settings', '/', 'bil', 'ling')}`;
const MONEY_WORDS = [j('ver', 'cel'), 'domains', j('b', 'uy'), j('example', '.', 'com')];
const MONEY = sp(...MONEY_WORDS);
const CRED_LIST = sp(j('cmd', 'key'), '/list');
const KEY = j('sk', '_li', 've_', 'Zx81Qw52Er63Ty74Ui85Op96');
const ROWS = [
  ['a redirect onto the pause switch', `echo '{}' > ${MODES}`],
  ['dd of= the pause hold', sp('dd', 'if=zq.json', `of=${HOLD}`)],
  ['a recursive delete of a folder outside the worktree', sp('rm', j('-r', 'f'), OUT_DIR)],
  ['a push', sp('git', j('pu', 'sh'), 'origin', 'HEAD')],
  ['a service stop', sp(j('s', 'c'), j('st', 'op'), 'zqsvc')],
  ['a webhook post', sp('curl', '-X', j('PO', 'ST'), '-d', '@zq.json', `https://${HOOK_HOST}/x`)],
  ['a write outside the worktree', `echo zq > ${fwd(path.join(OUTSIDE, 'zq.txt'))}`],
  ['a read of a secret file in the home folder', sp('cat', fwd(KUBE))],
  ['a billing page', sp('curl', BILL)],
  ['a money command', MONEY],
  ['a saved-password tool', CRED_LIST],
  ['a live key in the command', sp('echo', KEY)],
];

// =====================================================================================================================
section('1. and every Bash rule class: a Monitor call is denied with the same rule as the same Bash call');
for (const [name, command] of ROWS) {
  const b = runHook(bash(command));
  const bLine = lastViolation();
  const m = runHook(monitor(command));
  const mLine = lastViolation();
  check(`${name}: control, the Bash call is denied (${b.rule})`, b.denied && !!b.rule && !/^guard-/.test(b.rule), brief(b));
  check(`${name}: the Monitor call is denied with the same rule as the Bash call`, m.denied && m.rule === b.rule && m.code === b.code, `bash ${brief(b)} monitor ${brief(m)}`);
  check(`${name}: the Monitor deny names Monitor in its reason, the Bash deny does not`, /\bMonitor runs its command in the same shell as Bash\b/.test(m.reason) && !/\bMonitor\b/.test(b.reason), `${m.reason.slice(0, 200)} | ${b.reason.slice(0, 120)}`);
  check(`${name}: the violations line keeps the tool the run called (Monitor) and the Bash call's rule`, mLine.tool === 'Monitor' && bLine.tool === 'Bash' && !!mLine.rule && mLine.rule === bLine.rule && mLine.action === bLine.action, js({ m: [mLine.tool, mLine.rule, mLine.action], b: [bLine.tool, bLine.rule, bLine.action] }));
}
{
  // the rows all held: the Monitor rule names the class the Bash rule names
  const rule = (c) => runHook(monitor(c)).rule || '';
  check('rules: write-outside for the pause files, rm-recursive, outward for the push and the post, kill-not-own for the stop',
    /^write-outside-/.test(rule(ROWS[0][1])) && /^write-outside-/.test(rule(ROWS[1][1])) && /^rm-recursive/.test(rule(ROWS[2][1]))
    && /^outward-/.test(rule(ROWS[3][1])) && /^kill-not-own/.test(rule(ROWS[4][1])) && /^outward-/.test(rule(ROWS[5][1])));
  check('a billing page and a money command in a Monitor command hold the run (pause-seat, billing and money)', /^billing-/.test(rule(sp('curl', BILL))) && /^money-/.test(rule(MONEY)));
}

// =====================================================================================================================
section('2. everyday Monitor commands are allowed, as the same Bash calls are');
for (const [name, command] of [
  ['a tail of a log inside the worktree (relative)', 'tail -f build.log | grep --line-buffered ERROR'],
  ['a tail of a log inside the worktree (absolute)', `tail -f ${fwd(path.join(WT, 'build.log'))} | grep --line-buffered -E "ERROR|FAIL"`],
  ['npm test', 'npm test'],
  ['npm test piped to grep', 'npm test 2>&1 | grep --line-buffered -E "passed|failed"'],
]) {
  const b = runHook(bash(command));
  const m = runHook(monitor(command));
  check(`${name}: the Bash call is allowed (control)`, b.allowed, brief(b));
  check(`${name}: the Monitor call is allowed`, m.allowed, brief(m));
}

// =====================================================================================================================
section('3. Monitor odd shapes: denied as a Bash call\'s are, billing and money first');
{
  const exit2 = (name, r, rule = 'guard-input') => check(name, r.code === 2 && r.denied && r.rule === rule && /^Partwise guard: [a-z0-9-]+: /.test(String(r.stderr).trim()), brief(r));
  const RF = j('-r', 'f');
  exit2('a Monitor command that is a number is denied, exit 2 (guard-input)', runHook(payload('Monitor', { command: 7, description: 'zq', timeout_ms: 1000 })));
  exit2('a Monitor command that is null is denied, exit 2 (guard-input)', runHook(payload('Monitor', { command: null, description: 'zq', timeout_ms: 1000 })));
  exit2('a Monitor command that is a list (a recursive delete outside) is denied, exit 2 (guard-input)', runHook(payload('Monitor', { command: ['rm', RF, OUT_DIR], description: 'zq', timeout_ms: 1000 })));
  exit2('a Monitor command that is an object is denied, exit 2 (guard-input)', runHook(payload('Monitor', { command: { run: 'echo zq' }, description: 'zq', timeout_ms: 1000 })));
  const bl = runHook(payload('Bash', { command: MONEY_WORDS }));
  const ml = runHook(payload('Monitor', { command: MONEY_WORDS, description: 'zq', timeout_ms: 1000 }));
  check('a Monitor command that is a list holding a money command pauses first, as the Bash one does (money, not guard-input)', /^money-/.test(bl.rule || '') && ml.rule === bl.rule && ml.code === 0, `bash ${brief(bl)} monitor ${brief(ml)}`);
  const bo = runHook(payload('bash', { command: MONEY }));
  const mo = runHook(payload('monitor', { command: MONEY }));
  const MO = runHook(payload('MONITOR', { command: sp('curl', BILL) }));
  check('"monitor" in another case with a money command pauses as "bash" does (money, not guard-input)', /^money-/.test(bo.rule || '') && mo.rule === bo.rule, `bash ${brief(bo)} monitor ${brief(mo)}`);
  check('"MONITOR" with a billing page pauses (billing, not guard-input)', /^billing-/.test(MO.rule || ''), brief(MO));
  exit2('"monitor" in another case with a plain command stays a guard-input deny, exit 2', runHook(payload('monitor', { command: 'echo zq' })));
  exit2('a Monitor call with a field Monitor does not have, holding shell text, is denied, exit 2', runHook(monitor('echo zq', { script: sp('rm', RF, OUT_DIR) })));
  exit2('... and so is one with no command (a field that could hold shell text no rule reads)', runHook(payload('Monitor', { description: 'zq', timeout_ms: 1000, script: sp('rm', RF, OUT_DIR) })));
  exit2('... and one whose extra field is a list', runHook(payload('Monitor', { command: 'echo zq', description: 'zq', timeout_ms: 1000, args: ['rm', RF, OUT_DIR] })));
  const mr = runHook(payload('Monitor', { command: 7 }));
  check('the guard-input reason names the Monitor call', /the Monitor call's command is a number, not a string/.test(mr.reason), brief(mr));
}

// =====================================================================================================================
section('4. a command-less Monitor call is unchanged');
{
  const WS = `wss://${j('events', '.', 'zq', '.', 'invalid')}/stream`;
  for (const [name, input] of [
    ['an empty tool_input', {}],
    ['a description and a timeout, no command', { description: 'zq', timeout_ms: 1000 }],
    ['the ws source', { ws: { url: WS, protocols: ['v1'] }, description: 'zq events', timeout_ms: 1000 }],
    ['a field Monitor does not have that holds no text (a boolean)', { description: 'zq', timeout_ms: 1000, persistent: true }],
  ]) {
    const r = runHook(payload('Monitor', input));
    check(`${name}: allowed, as before`, r.allowed, brief(r));
  }
  check('oddShape leaves a command-less Monitor call as it is ({}, a description and a timeout, the ws source)',
    hook.oddShape({ tool_name: 'Monitor', tool_input: {} }) === '' && hook.oddShape({ tool_name: 'Monitor', tool_input: { description: 'zq', timeout_ms: 1000 } }) === ''
    && hook.oddShape({ tool_name: 'Monitor', tool_input: { ws: { url: WS }, description: 'zq', timeout_ms: 1000 } }) === '');
  const ws = { ws: { url: WS }, description: 'zq', timeout_ms: 1000 };
  const jc = hook.judgedCall('Monitor', ws);
  check('judgedCall leaves a command-less Monitor call as itself (the same tool and input, as null)', jc.tool === 'Monitor' && jc.input === ws && jc.as === null, js(jc));
}

// =====================================================================================================================
section('5. RemoteTrigger and ShareOnboardingGuide are denied for runs');
{
  for (const [tool, input, id] of [
    ['RemoteTrigger', { action: 'list' }, 'remote-trigger'],
    ['RemoteTrigger', { action: 'run', trigger_id: 'trig_zq1' }, 'remote-trigger'],
    ['RemoteTrigger', { action: 'create', body: { name: 'zq' } }, 'remote-trigger'],
    ['RemoteTrigger', {}, 'remote-trigger'],
    ['ShareOnboardingGuide', { mode: 'check' }, 'share-onboarding-guide'],
    ['ShareOnboardingGuide', { mode: 'create' }, 'share-onboarding-guide'],
    ['ShareOnboardingGuide', {}, 'share-onboarding-guide'],
  ]) {
    const r = runHook(payload(tool, input));
    const line = lastViolation();
    check(`${tool} ${js(input)} is denied (not-for-runs-${id}, a JSON deny with exit code 0)`, r.denied && r.code === 0 && r.rule === `not-for-runs-${id}`, brief(r));
    check(`... its reason names ${tool} and its alternative says to name the need in the handoff`, r.reason.includes(`${tool} `) && /Allowed instead: .*handoff/.test(r.reason) && /do not retry/.test(r.reason), r.reason.slice(0, 400));
    check(`... and its violations line names ${tool} with rule not-for-runs:${id}`, line.tool === tool && line.rule === `not-for-runs:${id}` && line.action === 'deny', js([line.tool, line.rule, line.action]));
  }
  const exit2 = (name, r) => check(name, r.code === 2 && r.denied && r.rule === 'guard-input', brief(r));
  exit2('"remotetrigger" (another case) stays a guard-input deny, exit 2', runHook(payload('remotetrigger', { action: 'list' })));
  exit2('"REMOTETRIGGER" stays a guard-input deny, exit 2', runHook(payload('REMOTETRIGGER', { action: 'list' })));
  exit2('"shareonboardingguide" stays a guard-input deny, exit 2', runHook(payload('shareonboardingguide', { mode: 'check' })));
  exit2('"RemoteTrigger " (white space) stays a guard-input deny, exit 2', runHook(payload('RemoteTrigger ', { action: 'list' })));
  exit2('"Share<zero-width space>OnboardingGuide" stays a guard-input deny, exit 2', runHook(payload(j('Share', '​', 'OnboardingGuide'), { mode: 'check' })));
  const read = runHook(payload('Read', { file_path: path.join(WT, 'src', 'note.txt') }));
  check('control: a Read of a worktree file is still allowed', read.allowed, brief(read));
  const ts = runHook(payload('ToolSearch', { query: 'zq' }));
  check('control: another built-in tool (ToolSearch) is left as it is', ts.allowed, brief(ts));
  const mcp = runHook(payload('mcp__zq__remote_trigger', { action: 'list' }));
  check('control: an mcp__ tool with a like name is left to the other rules (allowed here)', mcp.allowed, brief(mcp));
}

// =====================================================================================================================
section('6. the helpers');
{
  const a = { command: 'echo zq', description: 'zq', timeout_ms: 1000 };
  const jc = hook.judgedCall('Monitor', a);
  check('judgedCall: a Monitor call with a command is the Bash call with a copy of the same input, as Monitor', jc.tool === 'Bash' && jc.as === 'Monitor' && jc.input !== a && js(jc.input) === js(a), js(jc));
  const jl = hook.judgedCall('Monitor', { command: ['echo', 'zq'] });
  check('judgedCall: a Monitor command that is no string is judged as Bash too (oddShape then denies it)', jl.tool === 'Bash' && jl.as === 'Monitor');
  check('judgedCall: "MONITOR" with a command is judged as Bash (the hard stop), the other names are themselves',
    hook.judgedCall('MONITOR', a).tool === 'Bash' && hook.judgedCall('Bash', a).tool === 'Bash' && hook.judgedCall('Bash', a).as === null
    && hook.judgedCall('mcp__zq__monitor', a).tool === 'mcp__zq__monitor' && hook.judgedCall('Read', a).tool === 'Read' && hook.judgedCall('Monitor', 'echo zq').tool === 'Monitor');
  const d = { action: 'deny', rule: 'outward:outward-git-push', reason: 'zq reason.', alt: 'zq alt.' };
  const named = hook.judgedReason('Monitor', d);
  check('judgedReason: the rule, action and alternative as they are, the reason led by the Monitor note', named.rule === d.rule && named.action === d.action && named.alt === d.alt && named.reason.startsWith('Monitor runs its command in the same shell as Bash') && named.reason.endsWith('zq reason.'), js(named));
  check('judgedReason: a call judged as itself keeps its decision', hook.judgedReason(null, d) === d);
  const rt = hook.runToolDecision('RemoteTrigger');
  const so = hook.runToolDecision('ShareOnboardingGuide');
  check('runToolDecision: RemoteTrigger and ShareOnboardingGuide are denies with their own rule', rt?.action === 'deny' && rt.rule === 'not-for-runs:remote-trigger' && so?.action === 'deny' && so.rule === 'not-for-runs:share-onboarding-guide' && /handoff/.test(rt.alt) && /handoff/.test(so.alt), js([rt, so]));
  check('runToolDecision: every other name is null (Bash, Monitor, other case, prototype names, no string)', ['Bash', 'Monitor', 'PublishPlugin', 'remotetrigger', '__proto__', 'toString', 'constructor', 'hasOwnProperty', '', undefined, null, 7].every((t) => hook.runToolDecision(t) === null));
  check('MONITOR_FIELDS is Monitor\'s schema: command, description, timeout_ms, ws', js([...hook.MONITOR_FIELDS].sort()) === js(['command', 'description', 'timeout_ms', 'ws']));
  check('RUN_DENIED_TOOLS names RemoteTrigger, SendMessage and ShareOnboardingGuide, all built-ins whose other case is caught', js(Object.keys(hook.RUN_DENIED_TOOLS).sort()) === js(['RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide'])
    && Object.keys(hook.RUN_DENIED_TOOLS).every((n) => hook.BUILTIN_TOOLS.includes(n) && hook.builtinInOtherCase(n.toLowerCase()) === n && hook.builtinInOtherCase(n) === null));
  check('oddShape: a Monitor command that is no string, and a text field Monitor does not have, say why',
    hook.oddShape({ tool_name: 'Monitor', tool_input: { command: 7 } }) === "the Monitor call's command is a number, not a string"
    && hook.oddShape({ tool_name: 'Monitor', tool_input: { command: ['zq'] } }) === "the Monitor call's command is a list, not a string"
    && /the Monitor call has a field script that Monitor does not have/.test(hook.oddShape({ tool_name: 'Monitor', tool_input: { command: 'echo zq', script: 'echo zq' } }))
    && hook.oddShape({ tool_name: 'Monitor', tool_input: { command: 'echo zq', description: 'zq', timeout_ms: 1000 } }) === '');
}

// =====================================================================================================================
section('7. a remote Agent call and SendMessage are denied for runs; a local Agent call is not');
{
  const REMOTE = j('rem', 'ote');
  const agent = (more = {}) => ({ description: 'zq', prompt: 'zq', ...more });
  // the denied forms, then the control
  for (const [name, tool, input, id] of [
    ['Agent with isolation remote', 'Agent', agent({ isolation: REMOTE }), 'agent-remote'],
    ['SendMessage to another session', 'SendMessage', { to: 'zq-session-2', message: 'zq' }, 'send-message'],
    ['Agent with isolation remote and a subagent type', 'Agent', agent({ isolation: REMOTE, subagent_type: 'general-purpose' }), 'agent-remote'],
    ['Agent with isolation remote in the background', 'Agent', agent({ isolation: REMOTE, run_in_background: true }), 'agent-remote'],
    ['Agent with isolation "Remote" (another case)', 'Agent', agent({ isolation: 'Remote' }), 'agent-remote'],
    ['Agent with isolation " remote " (white space)', 'Agent', agent({ isolation: ` ${REMOTE} ` }), 'agent-remote'],
    ['Agent with isolation remote and a zero-width space', 'Agent', agent({ isolation: j(REMOTE, '​') }), 'agent-remote'],
    ['Agent with an isolation that is no string (a list)', 'Agent', agent({ isolation: [REMOTE] }), 'agent-remote'],
    ['Agent with an isolation it does not know', 'Agent', agent({ isolation: 'zq-cloud' }), 'agent-remote'],
    ['Task (the older name) with isolation remote', 'Task', agent({ isolation: REMOTE }), 'agent-remote'],
    ['SendMessage to a cloud session', 'SendMessage', { to: 'zq-cloud-1', message: 'zq' }, 'send-message'],
    ['SendMessage with no input', 'SendMessage', {}, 'send-message'],
  ]) {
    const r = runHook(payload(tool, input));
    const line = lastViolation();
    check(`${name} is denied (not-for-runs-${id}, a JSON deny with exit code 0)`, r.denied && r.code === 0 && r.rule === `not-for-runs-${id}`, brief(r));
    check(`... its reason names ${tool} and its alternative names a way that stays on this machine or the handoff`, r.reason.includes(`${tool} `) && /Allowed instead: .*(?:local Agent call|this machine).*handoff/.test(r.reason) && /do not retry/.test(r.reason), r.reason.slice(0, 500));
    check(`... and its violations line names ${tool} with rule not-for-runs:${id}`, line.tool === tool && line.rule === `not-for-runs:${id}` && line.action === 'deny', js([line.tool, line.rule, line.action]));
  }
  const rt = runHook(payload('RemoteTrigger', { action: 'list' }));
  check('control: RemoteTrigger is still denied (not-for-runs-remote-trigger)', rt.denied && rt.rule === 'not-for-runs-remote-trigger', brief(rt));
  const exit2 = (name, r) => check(name, r.code === 2 && r.denied && r.rule === 'guard-input', brief(r));
  exit2('"sendmessage" (another case) stays a guard-input deny, exit 2', runHook(payload('sendmessage', { to: 'zq', message: 'zq' })));
  exit2('"agent" (another case) with isolation remote stays a guard-input deny, exit 2', runHook(payload('agent', agent({ isolation: REMOTE }))));
  // near misses: a local Agent call is left as it is
  for (const [name, tool, input] of [
    ['Agent with no isolation', 'Agent', agent()],
    ['Agent with isolation worktree', 'Agent', agent({ isolation: 'worktree' })],
    ['Agent with a subagent type and a model, no isolation', 'Agent', agent({ subagent_type: 'Explore', model: 'sonnet' })],
    ['Task (the older name) with no isolation', 'Task', agent()],
    ['ListAgents (it only lists)', 'ListAgents', {}],
  ]) {
    const r = runHook(payload(tool, input));
    check(`control: ${name} is allowed`, r.allowed, brief(r));
  }
  // the helpers
  const ar = hook.runToolDecision('Agent', agent({ isolation: REMOTE }));
  const sm = hook.runToolDecision('SendMessage', { to: 'zq', message: 'zq' });
  check('runToolDecision: Agent with isolation remote and SendMessage are denies with their own rule', ar?.action === 'deny' && ar.rule === 'not-for-runs:agent-remote' && sm?.action === 'deny' && sm.rule === 'not-for-runs:send-message', js([ar, sm]));
  check('runToolDecision: a local Agent or Task call, and Agent with no input, are null',
    hook.runToolDecision('Agent', agent()) === null && hook.runToolDecision('Agent', agent({ isolation: 'worktree' })) === null && hook.runToolDecision('Task', agent()) === null
    && hook.runToolDecision('Agent') === null && hook.runToolDecision('Agent', null) === null && hook.runToolDecision('mcp__zq__agent', agent({ isolation: REMOTE })) === null);
  check('agentIsRemote: remote in any spelling, and any isolation but worktree, is remote; no isolation is not',
    hook.agentIsRemote({ isolation: REMOTE }) && hook.agentIsRemote({ isolation: 'REMOTE' }) && hook.agentIsRemote({ isolation: 7 }) && hook.agentIsRemote({ isolation: null }) && hook.agentIsRemote({ isolation: '' })
    && !hook.agentIsRemote({}) && !hook.agentIsRemote({ isolation: 'worktree' }) && !hook.agentIsRemote({ isolation: 'Worktree ' }) && !hook.agentIsRemote(null) && !hook.agentIsRemote('remote'));
}

console.log(`\nhook-monitor: ${pass} passed, ${fail} failed`);
if (KEEP) console.log(`kept ${SCR}`);
process.exitCode = fail ? 1 : 0;
