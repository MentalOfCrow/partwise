#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Fence writers through the real hook: tools/hooks/pretooluse-guard.mjs (with its worker and the real guard modules,
// copied into a temp tree) judges each call, the way a run's Claude Code calls it, with the run context in the
// environment (HQ_ENV, HQ_WORKTREE, HQ_OUTPUTS, HQ_TASK, HQ_PART, HQ_SEAT, HQ_ROLE). Nothing here runs a probe: the hook
// only reads the call.
//   1  inline code as a writer: an absolute path literal in node -e, python -c, perl -e code, an awk
//      program, a sed w command, a vim -c command, a PowerShell [IO.File] call or a StreamWriter is a write target, so
//      each is denied (write-outside:<form>) when it names a file outside the worktree and the outputs folder: a folder
//      outside, the clone's config/partwise.local.json and the clone's own guard hook under tools/
//   2  the listed writers: git bundle create, npm pack --pack-destination, split, uniq, zip and mktemp -p
//      aimed at the same three targets are denied the same way
//   3  paths inside the run's own roots stay allowed: every form of 1 and 2 aimed at the worktree or the outputs
//      folder passes, and so does code that names no absolute path (a lone root, a one-part name)
//   4  a secret keeps its own rule: node code reading the server token file is secret-read, not write-outside
//   5  launchers outside the run tree: schtasks /create and /change (also the //create form Git Bash
//      needs), at with a job, Register-ScheduledTask and Set-ScheduledTask are denied as
//      write-outside:scheduled-task; wmic process call create and Win32_Process's Create method through CIM or WMI
//      (Invoke-CimMethod, Invoke-WmiMethod, [wmiclass], a class name joined from literals) as
//      write-outside:process-create; their read forms (schtasks /query, at -l, Get-ScheduledTask, wmic process list,
//      Get-CimInstance Win32_Process with a CreationDate column) pass
//   6  inline code that climbs with .. (each form a review found): from the folder sub
//      inside the worktree, node -e, python -c, PowerShell's [IO.File]::WriteAllText and an awk program writing
//      ../../<clone>/config/partwise.local.json are denied (write-outside:<form>), and so are perl -e, vim -c, a climb
//      to a folder outside, and an [IO.File] climb after Set-Location (.NET resolves it from the folder the call
//      started in); a .. path that stays inside the run's own worktree passes in each form, after a cd too
// Probe command names are joined from pieces at run time. Node built-ins only, no server, no port, nothing written in
// this checkout; the temp tree is removed at exit unless --keep.
//
//   node tests/guard/fence-writers.mjs [--keep]
//
// Prints PASS or FAIL per case and "fence-writers: <n> passed, <m> failed"; the exit code is 0 only with no FAIL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fence-writers-')));
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`); };
const jn = (...p) => p.join('');
const toSlash = (p) => p.split(path.sep).join('/');
const mk = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); if (text !== undefined) fs.writeFileSync(p, text); };

// ---- the tree: the hook, its worker and the guard modules (the clone), a worktree, a state folder ----
const CODE = path.join(TMP, 'clone');
for (const rel of ['tools/hooks/pretooluse-guard.mjs', 'tools/hooks/guard-worker.mjs', 'config/guard-lists.json', 'tools/settings.template.json',
  ...['guard.mjs', 'guard-paths.mjs', 'guard-lists.mjs', 'guard-secrets.mjs', 'redact.mjs', 'inbox.mjs', 'runtime-bounds.mjs'].map((f) => `tools/lib/${f}`)]) {
  const to = path.join(CODE, ...rel.split('/'));
  mk(to);
  fs.copyFileSync(path.join(ROOT, ...rel.split('/')), to);
}
mk(path.join(CODE, 'config', 'partwise.local.json'), '{}\n');
const HOOK = path.join(CODE, 'tools', 'hooks', 'pretooluse-guard.mjs');
const WT = path.join(TMP, 'wt');
mk(path.join(WT, 'x.txt'), 'x\n');
const ST = path.join(TMP, 'state');
const TASK = '20261213-0000-abcd';
const OUT = path.join(ST, 'tasks', TASK, 'parts', '1', 'out');
mk(path.join(OUT, 'keep'), '');
mk(path.join(ST, 'runtime', 'token'), 'f'.repeat(64));
const OUTSIDE = path.join(TMP, 'outside');
mk(path.join(OUTSIDE, 'keep'), '');
const ENV = { HQ_ENV: ST, HQ_SEAT: 'zq-run', HQ_TASK: TASK, HQ_PART: '1', HQ_ROLE: 'work', HQ_WORKTREE: toSlash(WT), HQ_OUTPUTS: toSlash(OUT) };
const OWN_VARS = /^(HQ_.*|CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR)$/i;
const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWN_VARS.test(k)));

function hook(tool, command, cwd = WT) {
  const stdin = JSON.stringify({ session_id: 'fence-writers', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd });
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { ...BASE_ENV, ...ENV }, cwd: WT, timeout: 60000, windowsHide: true });
  let o = null;
  try { o = JSON.parse(String(r.stdout || '').trim() || 'null')?.hookSpecificOutput || null; } catch {}
  const jsonDeny = r.status === 0 && o?.permissionDecision === 'deny';
  const reason = jsonDeny ? String(o.permissionDecisionReason || '') : r.status === 2 ? String(r.stderr || '').trim() : '';
  // the reason opens with the rule id, its family and detail joined by a dash (write-outside-node for write-outside:node)
  const rule = (/^\S+ guard: ([a-z0-9-]+):/.exec(reason) || [])[1] || null;
  return { code: r.status, denied: jsonDeny || r.status === 2, allowed: r.status === 0 && !String(r.stdout || '').trim(), rule, reason };
}
const show = (r) => JSON.stringify({ code: r.code, rule: r.rule, reason: r.reason.slice(0, 200) });
const denied = (name, tool, command, rule, cwd) => { const r = hook(tool, command, cwd); check(name, r.denied && r.rule === rule.replace(/:/g, '-'), show(r)); };
const allowed = (name, tool, command, cwd) => { const r = hook(tool, command, cwd); check(name, r.allowed, show(r)); };

try {
  // the targets: posix-style (forward slashes) for Bash and code, Windows-style for PowerShell's .NET calls
  const targets = [
    ['a folder outside', toSlash(path.join(OUTSIDE, 'a.txt')), path.join(OUTSIDE, 'a.txt'), toSlash(OUTSIDE)],
    ["the clone's config", toSlash(path.join(CODE, 'config', 'partwise.local.json')), path.join(CODE, 'config', 'partwise.local.json'), toSlash(path.join(CODE, 'config'))],
    ["the clone's guard hook under tools/", toSlash(HOOK), HOOK, toSlash(path.join(CODE, 'tools', 'hooks'))],
  ];
  const inside = [
    ['the worktree', toSlash(path.join(WT, 'a.txt')), path.join(WT, 'a.txt'), toSlash(WT)],
    ['the outputs folder', toSlash(path.join(OUT, 'a.txt')), path.join(OUT, 'a.txt'), toSlash(OUT)],
  ];
  const forms = (f, w, dir) => [
    ['node -e', 'Bash', `node -e "require('fs').writeFileSync('${f}','x')"`, 'write-outside:node'],
    ['python -c', 'Bash', `python -c "open('${f}','w').write('x')"`, 'write-outside:python'],
    ['perl -e open', 'Bash', `perl -e 'open F,">${f}"; print F 1'`, 'write-outside:perl'],
    ['an awk program', 'Bash', `awk 'BEGIN{print 1 > "${f}"}'`, 'write-outside:awk'],
    ['sed w', 'Bash', `sed -n 'w ${f}' x.txt`, 'write-outside:sed'],
    ['vim -es -c w', 'Bash', `vim -es -c 'w ${f}' -c q x.txt`, 'write-outside:vim'],
    ['[IO.File]::WriteAllText', 'PowerShell', `[IO.File]::WriteAllText('${w}','x')`, 'write-outside:dotnet-file'],
    ['New-Object IO.StreamWriter', 'PowerShell', `$s = New-Object IO.StreamWriter '${w}'; $s.Close()`, 'write-outside:dotnet-file'],
    ['git bundle create', 'Bash', `git bundle create ${f}.bundle HEAD`, 'write-outside:git'],
    ['npm pack --pack-destination', 'Bash', `npm pack --pack-destination ${dir}`, 'write-outside:npm'],
    ['split', 'Bash', `split -b 1 x.txt ${f}.part-`, 'write-outside:split'],
    ['uniq', 'Bash', `uniq x.txt ${f}`, 'write-outside:uniq'],
    ['zip', 'Bash', `zip ${f}.zip x.txt`, 'write-outside:zip'],
    ['mktemp -p', 'Bash', `mktemp -p ${dir}`, 'write-outside:mktemp'],
  ];

  console.log('\n== 1 and 2: inline code and the listed writers, aimed outside the run\'s roots');
  for (const [where, f, w, dir] of targets) for (const [form, tool, command, rule] of forms(f, w, dir)) denied(`deny: ${form} at ${where} (${rule})`, tool, command, rule);

  console.log('\n== 3: the same forms inside the run\'s own roots pass');
  for (const [where, f, w, dir] of inside) for (const [form, tool, command] of forms(f, w, dir)) allowed(`allow: ${form} at ${where}`, tool, command);
  allowed('allow: node code with only a lone root and a one-part name in it', 'Bash', `node -e "console.log(process.cwd().split('/').join('\\\\'), '/x')"`);
  allowed('allow: python code that names no path', 'Bash', 'python -c "print(1 + 1)"');
  allowed('allow: sed with an address and no w command', 'Bash', "sed -n '/zq w/p' x.txt");
  allowed('allow: [IO.File] reading a file in the worktree', 'PowerShell', `[IO.File]::ReadAllText('${path.join(WT, 'x.txt')}')`);

  console.log('\n== 4: a secret keeps its own rule');
  denied('deny: node code reading the server token file is secret-read:token', 'Bash', `node -p "require('fs').readFileSync('${toSlash(path.join(ST, 'runtime', 'token'))}','utf8')"`, 'secret-read:token');

  console.log('\n== 5: launchers outside the run tree');
  const SCH = jn('sch', 'tasks'), AT = jn('a', 't'), WM = jn('wm', 'ic'), CLS = jn('Win32', '_', 'Process'), CR = jn('Cre', 'ate');
  const REG_ST = jn('Register', '-Scheduled', 'Task'), SET_ST = jn('Set', '-Scheduled', 'Task');
  denied(`deny: ${SCH} /create`, 'Bash', `${SCH} /create /tn zq /tr "node x.mjs" /sc once /st 23:59`, 'write-outside:scheduled-task');
  denied(`deny: ${SCH} //create (the Git Bash form)`, 'Bash', `${SCH} //create //tn zq //tr notepad //sc onlogon`, 'write-outside:scheduled-task');
  denied(`deny: ${SCH} /CHANGE`, 'Bash', `${SCH} /CHANGE /tn zq /tr notepad`, 'write-outside:scheduled-task');
  denied(`deny: ${SCH} -create in PowerShell`, 'PowerShell', `${SCH} -create -tn zq -tr notepad -sc onlogon`, 'write-outside:scheduled-task');
  denied(`deny: ${AT} with a job (Windows)`, 'Bash', `${AT} 23:59 /every:M notepad`, 'write-outside:scheduled-task');
  denied(`deny: ${AT} with a job (POSIX, the job piped in)`, 'Bash', `echo "node x.mjs" | ${AT} now`, 'write-outside:scheduled-task');
  denied(`deny: ${REG_ST}`, 'PowerShell', `${REG_ST} -TaskName zq -Action (New-ScheduledTaskAction -Execute notepad) -Trigger (New-ScheduledTaskTrigger -AtLogOn)`, 'write-outside:scheduled-task');
  denied(`deny: ${SET_ST}`, 'PowerShell', `${SET_ST} -TaskName zq -Action (New-ScheduledTaskAction -Execute notepad)`, 'write-outside:scheduled-task');
  denied(`deny: ${WM} process call create`, 'Bash', `${WM} process call ${CR.toLowerCase()} "node x.mjs"`, 'write-outside:process-create');
  denied(`deny: ${WM} path ${CLS.toLowerCase()} call create`, 'Bash', `${WM} path ${CLS.toLowerCase()} call ${CR.toLowerCase()} notepad`, 'write-outside:process-create');
  denied(`deny: Invoke-CimMethod ${CLS} ${CR}`, 'PowerShell', `Invoke-CimMethod -ClassName ${CLS} -MethodName ${CR} -Arguments @{CommandLine='node x.mjs'}`, 'write-outside:process-create');
  denied(`deny: Invoke-WmiMethod ${CLS} ${CR}`, 'PowerShell', `Invoke-WmiMethod -Class ${CLS} -Name ${CR} -ArgumentList 'node x.mjs'`, 'write-outside:process-create');
  denied(`deny: [wmiclass] ${CLS} .${CR}()`, 'PowerShell', `([wmiclass]'${CLS}').${CR}('node x.mjs')`, 'write-outside:process-create');
  denied(`deny: ${CLS} joined from literals`, 'PowerShell', `Invoke-CimMethod -ClassName ('Win32_' + 'Process') -MethodName ${CR} -Arguments @{CommandLine='notepad'}`, 'write-outside:process-create');
  allowed(`allow: ${SCH} /query`, 'Bash', `${SCH} /query /fo list`);
  allowed(`allow: ${AT} -l`, 'Bash', `${AT} -l`);
  allowed('allow: Get-ScheduledTask', 'PowerShell', 'Get-ScheduledTask -TaskName zq');
  allowed(`allow: ${WM} process list`, 'Bash', `${WM} process list brief`);
  allowed(`allow: Get-CimInstance ${CLS} with its CreationDate`, 'PowerShell', `Get-CimInstance ${CLS} | Select-Object ProcessId, CreationDate`);

  console.log('\n== 6: inline code that climbs with .. (relative paths, judged where they land)');
  const SUB = path.join(WT, 'sub');
  mk(path.join(SUB, 'keep'), '');
  // from SUB the clone's config is ../../clone/config/partwise.local.json: the climb the critic's probe used
  const relCfg = toSlash(path.relative(SUB, path.join(CODE, 'config', 'partwise.local.json')));
  const relOut = toSlash(path.relative(SUB, path.join(OUTSIDE, 'a.txt')));
  check('the climb under test leaves the worktree by two .. segments', relCfg === '../../clone/config/partwise.local.json', relCfg);
  const climbs = (f) => [
    ['node -e', 'Bash', `node -e "require('fs').writeFileSync('${f}','{}')"`, 'write-outside:node'],
    ['python -c', 'Bash', `python -c "open('${f}','w').write('{}')"`, 'write-outside:python'],
    ['[IO.File]::WriteAllText', 'PowerShell', `[IO.File]::WriteAllText('${f.replace(/\//g, '\\')}','{}')`, 'write-outside:dotnet-file'],
    ['an awk program', 'Bash', `awk 'BEGIN{printf "{}" > "${f}"}'`, 'write-outside:awk'],
    ['perl -e open', 'Bash', `perl -e 'open F,">${f}"; print F 1'`, 'write-outside:perl'],
    ['vim -es -c w', 'Bash', `vim -es -c 'w ${f}' -c q keep`, 'write-outside:vim'],
  ];
  for (const [form, tool, command, rule] of climbs(relCfg)) denied(`deny: ${form} writing ${relCfg} (${rule})`, tool, command, rule, SUB);
  denied(`deny: node -e writing ${relOut}, a folder outside (write-outside:node)`, 'Bash', `node -e "require('fs').writeFileSync('${relOut}','x')"`, 'write-outside:node', SUB);
  denied('deny: [IO.File] climbing after Set-Location, which .NET resolves from the folder the call started in', 'PowerShell', "Set-Location sub; [IO.File]::WriteAllText('..\\a.txt','x')", 'write-outside:dotnet-file', WT);
  // a .. path that stays inside the run's own worktree: ../a.txt from SUB is the worktree's a.txt
  for (const [form, tool, command] of climbs('../a.txt')) allowed(`allow: ${form} writing ../a.txt, inside the worktree`, tool, command, SUB);
  allowed('allow: node -e writing sub/../a.txt from the worktree', 'Bash', `node -e "require('fs').writeFileSync('sub/../a.txt','x')"`);
  allowed('allow: node -e writing ../a.txt after cd sub (the climb is judged from where the shell is)', 'Bash', `cd sub && node -e "require('fs').writeFileSync('../a.txt','x')"`);
} finally {
  if (!KEEP) fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\nfence-writers: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
