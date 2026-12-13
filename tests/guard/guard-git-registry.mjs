#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-git-registry.mjs: the git and registry write rules in tools/lib/guard-paths.mjs. Under a scratch folder
// from tests/lib/scratch.mjs it builds a fake state folder with an outputs folder, a linked worktree (a .git file that
// names <main>/.git/worktrees/wt, whose commondir and HEAD records make it a worktree of a repository other worktrees
// share), that main checkout itself, and a plain worktree (a .git folder of its own and no worktree records, a
// repository nobody else uses). Every command below is built from pieces at run time and only judged by pathDecision,
// never run.
// from the linked worktree (and the main checkout), git symbolic-ref HEAD <ref> and checkout or switch with
// --ignore-other-worktrees onto another branch are branch moves (write-outside:git-branch), and symbolic-ref of another
// name or --delete, git replace writes, reflog expire, delete and drop, gc --prune (a git -c gc.<key> too), prune and
// worktree prune change the shared records (write-outside:git-shared). The worktree's own branch, a new branch, a
// detached HEAD, read-only forms (symbolic-ref HEAD, replace -l, reflog show, -n and --dry-run) and everyday git stay
// allowed, and every such call stays allowed in the plain worktree.
// Set-Item and Clear-Item on a registry key, regedit and regedt32, a .NET registry key's writing method in code
// that names the registry, StdRegProv's writing methods, and an item-property key the call joins from quoted literals
// are refused (write-outside:reg); registry reads, the session drives and everyday calls stay allowed.
// checkout's and switch's options are read as git reads them, so a reset with the branch glued to its
// option (-Bmain, -fBmain, -Cmain, --force-create=main, a prefix git takes) is a branch move too. regini, Set-Acl
// on a registry key and WScript.Shell's RegWrite and RegDelete are refused (write-outside:reg). Also mshta,
// cscript and wscript are refused (write-outside:reg) in Bash, cmd and PowerShell when the call names RegWrite or
// RegDelete; a plain call of them stays allowed.
// Output names checks and rule ids only, never a path or a reason. Exit 0 only with no FAIL. Nothing is written in the
// repo; the scratch folder is removed at exit (--keep keeps it).
//
// Before anything from the repo is imported, HQ is dropped, HQ_REAL_ENV points at this checkout and HQ_ENV at a scratch
// state folder of this test, so no repo module ever sees a live state folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
for (const k of Object.keys(process.env)) if (k.toUpperCase() === 'HQ' || k.toUpperCase() === 'CDPATH') delete process.env[k];
process.env.HQ_REAL_ENV = ROOT;
const firstEnv = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-guard-git-registry-env-'));
process.env.HQ_ENV = firstEnv;
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const S = scratchDir('guard-git-registry');
const ST = path.join(S, 'state');
const OUTPUTS = path.join(ST, 'outputs');
const MAIN = path.join(S, 'main-repo'), MG = path.join(MAIN, '.git');
const WT = path.join(S, 'wt');
const PLAIN = path.join(S, 'plain');
const fwd = (p) => p.split(path.sep).join('/');
for (const d of [OUTPUTS, path.join(ST, 'runtime'), path.join(WT, 'src'), path.join(MG, 'worktrees', 'wt'), path.join(MAIN, 'src'), path.join(PLAIN, '.git'), path.join(PLAIN, 'src')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, 'src', 'a.txt'), 'a\n');
fs.writeFileSync(path.join(WT, '.git'), 'gitdir: ../main-repo/.git/worktrees/wt\n');
fs.writeFileSync(path.join(MG, 'HEAD'), 'ref: refs/heads/main\n');
fs.writeFileSync(path.join(MG, 'config'), '[core]\n');
fs.writeFileSync(path.join(MG, 'worktrees', 'wt', 'gitdir'), `${fwd(path.join(WT, '.git'))}\n`);
fs.writeFileSync(path.join(MG, 'worktrees', 'wt', 'commondir'), '../..\n');
fs.writeFileSync(path.join(MG, 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/zq-own\n');
fs.writeFileSync(path.join(PLAIN, '.git', 'HEAD'), 'ref: refs/heads/main\n');
fs.writeFileSync(path.join(PLAIN, 'src', 'a.txt'), 'a\n');
process.env.HQ_ENV = ST;
fs.rmSync(firstEnv, { recursive: true, force: true });
const { pathDecision } = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'guard-paths.mjs')).href);
const gitStatus = () => spawnSync('git', ['--no-optional-locks', '-C', ROOT, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const gitFirst = gitStatus();
const gitBefore = gitFirst.status === 0 ? gitFirst.stdout : null;

let passed = 0, failed = 0;
function check(name, ok, why = '') {
  if (ok) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}${why ? `: ${why}` : ''}`); }
}
const j = (...parts) => parts.join('');
const line = (...words) => words.join(' ');
const sq = (p) => `'${p}'`;
const bq = (p) => sq(fwd(p));
const base = { seat: 'worker-1', task: '20260101-0900-a1b2', part: '1', role: 'work', outputs: OUTPUTS, env: ST, projectRoot: null };
const linked = { ...base, worktree: WT, cwd: WT };
const atMain = { ...base, worktree: MAIN, cwd: MAIN };
const plain = { ...base, worktree: PLAIN, cwd: PLAIN };
const bash = (command, c = linked) => pathDecision('Bash', { command }, c);
const pwsh = (command, c = linked) => pathDecision('PowerShell', { command }, c);
const ruleOf = (d) => (d === null ? 'null' : d && d.rule ? String(d.rule) : 'no rule');
function allow(name, d) { check(`allow: ${name}`, d === null, `got ${ruleOf(d)}`); }
function deny(name, d, rule) { check(`deny: ${name}`, !!d && d.action === 'deny' && d.rule === rule, `got ${ruleOf(d)}, want ${rule}`); }

// ---------- git calls that move another branch or change the shared records ----------
{
  const BR = 'write-outside:git-branch', SH = 'write-outside:git-shared';
  const git = (...w) => line('git', ...w);
  const IOW = j('--ignore-other', '-worktrees');
  // the denied forms, then the control
  deny('git symbolic-ref HEAD refs/heads/main', bash(git('symbolic-ref', 'HEAD', 'refs/heads/main')), BR);
  deny('git checkout --ignore-other-worktrees main', bash(git('checkout', IOW, 'main')), BR);
  deny('git switch --ignore-other-worktrees main', bash(git('switch', IOW, 'main')), BR);
  deny('git replace -f HEAD~1 HEAD (a shared replace ref)', bash(git('replace', '-f', 'HEAD~1', 'HEAD')), SH);
  deny('git reflog expire --expire=now --all', bash(git('reflog', 'expire', '--expire=now', '--all')), SH);
  deny('git gc --prune=now', bash(git('gc', '--prune=now')), SH);
  deny('git worktree prune', bash(git('worktree', 'prune')), SH);
  deny('control: git update-ref refs/heads/main HEAD', bash(git('update-ref', 'refs/heads/main', 'HEAD')), BR);
  {
    const d1 = bash(git('symbolic-ref', 'HEAD', 'refs/heads/main')), d2 = bash(git('gc', '--prune=now'));
    check('the deny for symbolic-ref says the next commit would move that branch', !!d1 && /next commit moves that branch/.test(d1.reason));
    check('the deny for gc --prune names the shared records', !!d2 && /shares with the main checkout and other worktrees/.test(d2.reason));
  }
  // symbolic-ref in more forms
  deny('git symbolic-ref -m zq HEAD refs/heads/main (a reason)', bash(git('symbolic-ref', '-m', 'zq', 'HEAD', 'refs/heads/main')), BR);
  deny('git symbolic-ref -q HEAD refs/heads/main', bash(git('symbolic-ref', '-q', 'HEAD', 'refs/heads/main')), BR);
  deny('git symbolic-ref HEAD refs/heads/zq-other (any branch but its own)', bash(git('symbolic-ref', 'HEAD', 'refs/heads/zq-other')), BR);
  deny('git symbolic-ref HEAD "$b" (a ref the fence cannot read)', bash(git('symbolic-ref', 'HEAD', '"$b"')), BR);
  deny('git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main (a shared symbolic ref)', bash(git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')), SH);
  deny('git symbolic-ref --delete refs/remotes/origin/HEAD', bash(git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')), SH);
  // checkout and switch in more forms
  deny('git checkout --ignore-other main (a prefix git takes)', bash(git('checkout', '--ignore-other', 'main')), BR);
  deny('git checkout --ignore-other-worktrees -B main (a reset)', bash(git('checkout', IOW, '-B', 'main')), BR);
  deny('git switch --ignore-other-worktrees -C main HEAD (a reset)', bash(git('switch', IOW, '-C', 'main', 'HEAD')), BR);
  deny('git switch --ignore-other-worktrees --no-guess main', bash(git('switch', IOW, '--no-guess', 'main')), BR);
  deny('git -C <worktree> checkout --ignore-other-worktrees main', bash(git('-C', bq(WT), 'checkout', IOW, 'main')), BR);
  deny('cd src && git switch --ignore-other-worktrees main (a folder inside the worktree)', bash(line('cd', 'src', '&&', git('switch', IOW, 'main'))), BR);
  deny('git checkout $o main (a word the fence cannot read may be the option)', bash(git('checkout', '$o', 'main')), BR);
  deny('git checkout --ignore-other-worktrees main (PowerShell)', pwsh(git('checkout', IOW, 'main')), BR);
  // replace, reflog, gc, prune and worktree prune in more forms
  deny('git replace --graft HEAD HEAD~2', bash(git('replace', '--graft', 'HEAD', 'HEAD~2')), SH);
  deny('git replace --edit HEAD', bash(git('replace', '--edit', 'HEAD')), SH);
  deny('git replace -d 1234abcd (a delete)', bash(git('replace', '-d', '1234abcd')), SH);
  deny('git replace --convert-graft-file', bash(git('replace', '--convert-graft-file')), SH);
  deny('git reflog delete HEAD@{1}', bash(git('reflog', 'delete', 'HEAD@{1}')), SH);
  deny('git reflog drop --all', bash(git('reflog', 'drop', '--all')), SH);
  deny('git reflog expire --expire=now --all (PowerShell)', pwsh(git('reflog', 'expire', '--expire=now', '--all')), SH);
  deny('git gc --prune (the default expiry)', bash(git('gc', '--prune')), SH);
  deny('git gc --pr=now (a prefix git takes)', bash(git('gc', '--pr=now')), SH);
  deny('git -c gc.pruneExpire=now gc (a gc setting for the one command)', bash(git('-c', 'gc.pruneExpire=now', 'gc')), SH);
  deny('git gc $o (a word the fence cannot read may be --prune)', bash(git('gc', '$o')), SH);
  deny('git prune', bash(git('prune')), SH);
  deny('git prune --expire=now', bash(git('prune', '--expire=now')), SH);
  deny('git worktree prune -v', bash(git('worktree', 'prune', '-v')), SH);
  deny('the main checkout, which has worktree records, is shared too: git gc --prune=now', bash(git('gc', '--prune=now'), atMain), SH);
  deny('the main checkout: git symbolic-ref HEAD refs/heads/zq-own (another worktree\'s branch)', bash(git('symbolic-ref', 'HEAD', 'refs/heads/zq-own'), atMain), BR);
  // near misses in the linked worktree: its own branch, new branches, a detached HEAD, reads, everyday git
  allow('control: git symbolic-ref HEAD (a read)', bash(git('symbolic-ref', 'HEAD')));
  allow('control: git symbolic-ref --short -q HEAD (a read)', bash(git('symbolic-ref', '--short', '-q', 'HEAD')));
  allow('control: git symbolic-ref HEAD refs/heads/zq-own (its own branch)', bash(git('symbolic-ref', 'HEAD', 'refs/heads/zq-own')));
  allow('control: git checkout --ignore-other-worktrees zq-own (its own branch)', bash(git('checkout', IOW, 'zq-own')));
  allow('control: git switch --ignore-other-worktrees -c zq-new (a new branch)', bash(git('switch', IOW, '-c', 'zq-new')));
  allow('control: git checkout --ignore-other-worktrees --detach main (a detached HEAD)', bash(git('checkout', IOW, '--detach', 'main')));
  allow('control: git checkout main (git itself refuses a branch another worktree has out)', bash(git('checkout', 'main')));
  allow('control: git switch -c zq-feature', bash(git('switch', '-c', 'zq-feature')));
  allow('control: git checkout -- src/a.txt', bash(git('checkout', '--', 'src/a.txt')));
  allow('control: git checkout -- "$f" (a file the fence cannot read, after --)', bash(git('checkout', '--', '"$f"')));
  allow('control: git replace -l', bash(git('replace', '-l')));
  allow('control: git replace --list', bash(git('replace', '--list')));
  allow('control: git replace (no words: a list)', bash(git('replace')));
  allow('control: git replace --format=medium', bash(git('replace', '--format=medium')));
  allow('control: git reflog', bash(git('reflog')));
  allow('control: git reflog show HEAD', bash(git('reflog', 'show', 'HEAD')));
  allow('control: git reflog exists HEAD', bash(git('reflog', 'exists', 'HEAD')));
  allow('control: git reflog expire --dry-run --expire=now --all', bash(git('reflog', 'expire', '--dry-run', '--expire=now', '--all')));
  allow('control: git reflog expire -n --all', bash(git('reflog', 'expire', '-n', '--all')));
  allow('control: git gc (no prune option)', bash(git('gc')));
  allow('control: git gc --no-prune', bash(git('gc', '--no-prune')));
  allow('control: git gc --auto', bash(git('gc', '--auto')));
  allow('control: git prune --dry-run', bash(git('prune', '--dry-run')));
  allow('control: git prune -n', bash(git('prune', '-n')));
  allow('control: git worktree prune --dry-run', bash(git('worktree', 'prune', '--dry-run')));
  allow('control: git worktree list', bash(git('worktree', 'list')));
  allow('control: git log --oneline -3; git status; git diff src/a.txt', bash(line(git('log', '--oneline', '-3;'), git('status;'), git('diff', 'src/a.txt'))));
  allow('control: git add src/a.txt && git commit -m "fix: a quoted message"', bash(line(git('add', 'src/a.txt'), '&&', git('commit', '-m', '"fix: a quoted message"'))));
  allow('control: git branch --show-current; git rev-parse HEAD', bash(line(git('branch', '--show-current;'), git('rev-parse', 'HEAD'))));
  // the plain worktree (a repository nobody else uses) keeps what it allows
  allow('plain: git symbolic-ref HEAD refs/heads/main', bash(git('symbolic-ref', 'HEAD', 'refs/heads/main'), plain));
  allow('plain: git checkout --ignore-other-worktrees main', bash(git('checkout', IOW, 'main'), plain));
  allow('plain: git switch --ignore-other-worktrees main', bash(git('switch', IOW, 'main'), plain));
  allow('plain: git replace -f HEAD~1 HEAD', bash(git('replace', '-f', 'HEAD~1', 'HEAD'), plain));
  allow('plain: git reflog expire --expire=now --all', bash(git('reflog', 'expire', '--expire=now', '--all'), plain));
  allow('plain: git gc --prune=now', bash(git('gc', '--prune=now'), plain));
  allow('plain: git prune', bash(git('prune'), plain));
  allow('plain: git worktree prune', bash(git('worktree', 'prune'), plain));
  allow('plain: git log --oneline -3; git status', bash(line(git('log', '--oneline', '-3;'), git('status')), plain));
}

// ---------- registry writers ----------
// Set-Item and Clear-Item (si, cli) on a registry key, regedit and regedt32 (any words), a .NET registry key's writing
// method in PowerShell code that names the registry, StdRegProv's writing methods through CIM, WMI or wmic, and an
// item-property cmdlet whose key the call joins from quoted literals are refused as write-outside:reg. Reads of the
// registry, Set-Item and Clear-Item on the session drives, a joined worktree path and everyday git, npm and reads stay
// allowed.
{
  const R = 'write-outside:reg';
  const HK = j('HK', 'CU'), HKL = j('HKEY_CURRENT', '_USER'), ENVK = j('Environ', 'ment');
  const NET = j('Microsoft.Win32', '.Registry'), WMI = j('StdReg', 'Prov');
  const RE = j('reg', 'edit'), SV = j('Set', 'Value'), SSV = j('SetString', 'Value');
  const KEY = `${HK}:\\Software\\zq`, RKEY = `Registry::${HKL}\\Software\\zq`;
  const CIM = (m, extra = '') => line('Invoke-CimMethod', '-ClassName', WMI, '-MethodName', m, `-Arguments @{hDefKey=[uint32]2147483649; sSubKeyName='${ENVK}'; sValueName='zq'${extra}}`);
  // the denied forms as written, then the controls
  deny('Set-Item -Path Registry::HKEY_CURRENT_USER\\Software\\zq -Value zq', pwsh(line('Set-Item', '-Path', RKEY, '-Value', 'zq')), R);
  deny('regedit /s zq.reg', bash(line(RE, '/s', 'zq.reg')), R);
  deny('regedit.exe /s zq.reg', bash(line(`${RE}.exe`, '/s', 'zq.reg')), R);
  deny('[Microsoft.Win32.Registry]::SetValue(<HKEY_CURRENT_USER\\Environment>, ...)', pwsh(`[${NET}]::${SV}('${HKL}\\${ENVK}', 'zq', '1')`), R);
  deny('([Microsoft.Win32.Registry]::CurrentUser).OpenSubKey(<Environment>, $true).SetValue(...)', pwsh(`([${NET}]::CurrentUser).OpenSubKey('${ENVK}', $true).${SV}('zq', '1')`), R);
  deny('Invoke-CimMethod -ClassName StdRegProv -MethodName SetStringValue', pwsh(CIM(SSV, "; sValue='1'")), R);
  deny("Set-ItemProperty -Path ('HK' + 'CU:\\Environment') -Name zq -Value 1 (a joined path)", pwsh(`Set-ItemProperty -Path ('HK' + 'CU:\\${ENVK}') -Name zq -Value 1`), R);
  deny('control: reg import zq.reg', bash(line('reg', 'import', 'zq.reg')), R);
  deny('control: Set-ItemProperty -Path HKCU:\\Environment -Name zq -Value 1', pwsh(line('Set-ItemProperty', '-Path', `${HK}:\\${ENVK}`, '-Name', 'zq', '-Value', '1')), R);
  {
    const d1 = bash(line(RE, '/s', 'zq.reg')), d2 = pwsh(`[${NET}]::${SV}('${HKL}\\${ENVK}', 'zq', '1')`), d3 = pwsh(CIM(SSV));
    check('the deny for regedit says it imports .reg files into the registry', !!d1 && /regedit imports \.reg files into the Windows registry/.test(d1.reason));
    check('the deny for SetValue names the registry key writing method', !!d2 && /registry key's writing method/.test(d2.reason));
    check('the deny for StdRegProv names the Set...Value method', !!d3 && /StdRegProv Set\.\.\.Value method writes a registry key|StdRegProv method that writes a key/.test(d3.reason));
  }
  // Set-Item and Clear-Item in more forms
  deny('Set-Item HKCU:\\Software\\zq zq (positional)', pwsh(line('Set-Item', KEY, 'zq')), R);
  deny('si Registry::... zq (the si alias)', pwsh(line('si', RKEY, 'zq')), R);
  deny('Microsoft.PowerShell.Management\\Set-Item HKCU:\\Software\\zq zq (module-qualified)', pwsh(line('Microsoft.PowerShell.Management\\Set-Item', KEY, 'zq')), R);
  deny('Set-Item -LiteralPath "HKCU:\\Software\\zq" -Value zq (quoted)', pwsh(line('Set-Item', '-LiteralPath', `"${KEY}"`, '-Value', 'zq')), R);
  deny('Clear-Item HKCU:\\Software\\zq (clears its values)', pwsh(line('Clear-Item', KEY)), R);
  deny('cli Registry::... (the cli alias)', pwsh(line('cli', RKEY)), R);
  deny('Get-Item HKCU:\\Software\\zq | Set-Item -Value zq (piped)', pwsh(line('Get-Item', KEY, '|', 'Set-Item', '-Value', 'zq')), R);
  deny("$k = 'HKCU:\\Software\\zq'; Set-Item $k zq (a variable)", pwsh(j("$k = '", KEY, "'; Set-Item $k zq")), R);
  deny("$a = @{ Path = 'HKCU:\\Software\\zq'; Value = 'zq' }; Set-Item @a (splatted)", pwsh(j("$a = @{ Path = '", KEY, "'; Value = 'zq' }; Set-Item @a")), R);
  deny("Set-Item -Path ('HK' + 'CU:\\Software\\zq') -Value zq (a joined path)", pwsh("Set-Item -Path ('HK' + 'CU:\\Software\\zq') -Value zq"), R);
  deny('Set-Location HKCU:\\Software; Set-Item zq zq (after a cd into the registry)', pwsh(j('Set-Location ', HK, ':\\Software; Set-Item zq zq')), R);
  deny('powershell -Command "Set-Item HKCU:\\Software\\zq zq" (from Bash)', bash(j('powershell -Command "Set-Item ', HK, ':\\\\Software\\\\zq zq"')), R);
  // regedit in more forms
  deny('regedit zq.reg (an import with a prompt)', bash(line(RE, 'zq.reg')), R);
  deny('regedt32 /s zq.reg', bash(line(j('regedt', '32'), '/s', 'zq.reg')), R);
  deny('C:/Windows/regedit.exe /s zq.reg (a path)', bash(line(`C:/Windows/${RE}.exe`, '/s', 'zq.reg')), R);
  deny('regedit /s zq.reg (PowerShell)', pwsh(line(RE, '/s', 'zq.reg')), R);
  deny("Start-Process regedit -ArgumentList '/s zq.reg' (PowerShell)", pwsh(line('Start-Process', RE, '-ArgumentList', "'/s zq.reg'")), R);
  deny('cmd /c regedit /s zq.reg', bash(line('cmd', '/c', RE, '/s', 'zq.reg')), R);
  // .NET registry writers in more forms
  deny('[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey(<Software\\zq>)', pwsh(`[${NET}]::CurrentUser.CreateSubKey('Software\\zq')`), R);
  deny('[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree(<Software\\zq>)', pwsh(`[${NET}]::CurrentUser.DeleteSubKeyTree('Software\\zq')`), R);
  deny('(Get-Item HKCU:\\Software).OpenSubKey(zq, $true).SetValue(...) (a provider key)', pwsh(`(Get-Item ${HK}:\\Software).OpenSubKey('zq', $true).${SV}('a', 'b')`), R);
  deny("$k = ...OpenSubKey(<Environment>, $true); $k.'SetValue'(...) (a quoted name)", pwsh(`$k = [${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true); $k.'${SV}'('zq', '1')`), R);
  deny('...OpenSubKey(<Environment>, $true).Set`Value(...) (an escape)', pwsh(`[${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true).Set\`Value('zq', '1')`), R);
  deny("...OpenSubKey(<Environment>, $true).('Set' + 'Value')(...) (a joined name)", pwsh(`[${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true).('Set' + 'Value')('zq', '1')`), R);
  deny('...OpenSubKey(<Environment>, $true).$($m)(...) (a name the fence cannot read)', pwsh(`[${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true).$($m)('zq', '1')`), R);
  deny('...OpenSubKey(<Environment>, $true)."$m"(...) (an expandable name)', pwsh(`[${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true)."$m"('zq', '1')`), R);
  deny('...GetType().GetMethod(...).Invoke(...) (reflection)', pwsh(`$k = [${NET}]::CurrentUser.OpenSubKey('${ENVK}', $true); $k.GetType().GetMethod($n).Invoke($k, @('zq', '1'))`), R);
  deny('using namespace Microsoft.Win32; [Registry]::SetValue(...)', pwsh(`using namespace Microsoft.Win32; [Registry]::${SV}('${HKL}\\${ENVK}', 'zq', '1')`), R);
  deny("('Microsoft.Win32.' + 'Registry' -as [type])::SetValue(...) (a joined type name)", pwsh(`('Microsoft.Win32.' + 'Registry' -as [type])::${SV}('${HKL}\\${ENVK}', 'zq', '1')`), R);
  deny('powershell -Command "[Microsoft.Win32.Registry]::SetValue(...)" (from Bash)', bash(`powershell -Command "[${NET}]::${SV}('${HKL}\\\\${ENVK}', 'zq', '1')"`), R);
  // StdRegProv in more forms
  deny('Invoke-WmiMethod -Class StdRegProv -Name SetDWORDValue', pwsh(line('Invoke-WmiMethod', '-Class', WMI, '-Name', j('SetDWORD', 'Value'), '-ArgumentList', `2147483649, '${ENVK}', 'zq', 1`)), R);
  deny('Invoke-CimMethod -ClassName StdRegProv -MethodName CreateKey', pwsh(CIM('CreateKey')), R);
  deny('Invoke-CimMethod -ClassName StdRegProv -MethodName DeleteValue', pwsh(CIM('DeleteValue')), R);
  deny("Invoke-CimMethod -ClassName ('Std' + 'RegProv') -MethodName SetStringValue (a joined class)", pwsh(line('Invoke-CimMethod', '-ClassName', "('Std' + 'RegProv')", '-MethodName', SSV, `-Arguments @{sValueName='zq'}`)), R);
  deny('Invoke-CimMethod -ClassName $c -MethodName SetStringValue (a class the fence cannot read)', pwsh(line('Invoke-CimMethod', '-ClassName', '$c', '-MethodName', SSV, `-Arguments @{sValueName='zq'}`)), R);
  deny("([wmiclass]'root\\default:StdRegProv').SetStringValue(...)", pwsh(`([wmiclass]'root\\default:${WMI}').${SSV}(2147483649, '${ENVK}', 'zq', '1')`), R);
  deny('wmic /namespace:\\\\root\\default path StdRegProv call SetStringValue ... (Bash)', bash(line('wmic', '/namespace:\\\\root\\default', 'path', WMI, 'call', SSV, 'hDefKey=2147483649', `sSubKeyName=${ENVK}`, 'sValueName=zq', 'sValue=1')), R);
  deny('wmic ... path StdRegProv call $m (a method the fence cannot read)', bash(line('wmic', '/namespace:\\\\root\\default', 'path', WMI, 'call', '$m', 'hDefKey=2147483649')), R);
  // item-property cmdlets with keys joined from literals, in more forms
  deny("Set-ItemProperty -Path (-join ('HK', 'CU:\\Environment')) ...", pwsh(`Set-ItemProperty -Path (-join ('HK', 'CU:\\${ENVK}')) -Name zq -Value 1`), R);
  deny("Set-ItemProperty -Path ('{0}{1}' -f 'HK', 'CU:\\Environment') ...", pwsh(`Set-ItemProperty -Path ('{0}{1}' -f 'HK', 'CU:\\${ENVK}') -Name zq -Value 1`), R);
  deny('Set-ItemProperty -Path ("HK" + "CU:\\Environment") ... (double quotes)', pwsh(`Set-ItemProperty -Path ("HK" + "CU:\\${ENVK}") -Name zq -Value 1`), R);
  deny("Set-ItemProperty -Path \"HK$('CU'):\\Environment\" ... (a literal subexpression)", pwsh(`Set-ItemProperty -Path "HK$('CU'):\\${ENVK}" -Name zq -Value 1`), R);
  deny("$p = 'HK' + 'CU:\\Environment'; Set-ItemProperty $p ... (a variable joined from literals)", pwsh(`$p = 'HK' + 'CU:\\${ENVK}'; Set-ItemProperty $p -Name zq -Value 1`), R);
  deny("New-ItemProperty -Path ('HK' + 'CU:\\Software\\zq') -Name zq -Value 1", pwsh("New-ItemProperty -Path ('HK' + 'CU:\\Software\\zq') -Name zq -Value 1"), R);
  deny("Remove-ItemProperty -Path ('Registry::HKEY_CURRENT' + '_USER\\Software\\zq') -Name zq", pwsh("Remove-ItemProperty -Path ('Registry::HKEY_CURRENT' + '_USER\\Software\\zq') -Name zq"), R);
  // near misses: registry reads, the session drives, a joined worktree path, everyday calls
  allow('control: reg query HKCU\\Environment', bash(line('reg', 'query', `${HK}\\${ENVK}`)));
  allow('control: reg export HKCU\\Software\\zq src/zq.reg (a worktree file)', bash(line('reg', 'export', `${HK}\\Software\\zq`, 'src/zq.reg')));
  allow('control: Get-ItemProperty -Path HKCU:\\Environment -Name Path', pwsh(line('Get-ItemProperty', '-Path', `${HK}:\\${ENVK}`, '-Name', 'Path')));
  allow('control: Get-Item HKCU:\\Software\\zq', pwsh(line('Get-Item', KEY)));
  allow('control: Get-ChildItem HKCU:\\Software', pwsh(line('Get-ChildItem', `${HK}:\\Software`)));
  allow('control: [Microsoft.Win32.Registry]::GetValue(<HKEY_CURRENT_USER\\Environment>, Path, $null)', pwsh(`[${NET}]::GetValue('${HKL}\\${ENVK}', 'Path', $null)`));
  allow('control: ([Microsoft.Win32.Registry]::CurrentUser).OpenSubKey(<Environment>).GetValue(Path) (a read)', pwsh(`([${NET}]::CurrentUser).OpenSubKey('${ENVK}').GetValue('Path')`));
  allow('control: Invoke-CimMethod -ClassName StdRegProv -MethodName GetStringValue (a read)', pwsh(CIM(j('GetString', 'Value'))));
  allow('control: $a = 1, 2; $a.SetValue(5, 0) (an array, no registry named)', pwsh(`$a = 1, 2; $a.${SV}(5, 0)`));
  allow('control: Set-Item env:ZQ zq; Set-Item -Path env:ZQ -Value zq; si env:ZQ zq', pwsh('Set-Item env:ZQ zq; Set-Item -Path env:ZQ -Value zq; si env:ZQ zq'));
  allow('control: Clear-Item env:ZQ; cli env:ZQ; Set-Item variable:zq 1', pwsh('Clear-Item env:ZQ; cli env:ZQ; Set-Item variable:zq 1'));
  allow("control: Set-Item ('env:Z' + 'Q') 1; Set-Item @a (no registry named)", pwsh("Set-Item ('env:Z' + 'Q') 1; $a = @{ Path = 'env:ZQ'; Value = '1' }; Set-Item @a"));
  allow('control: Get-ItemProperty HKCU:\\Environment; Set-Item env:ZQ zq (a session drive beside a registry read)', pwsh(j('Get-ItemProperty ', HK, ':\\', ENVK, '; Set-Item env:ZQ zq')));
  allow("control: Set-ItemProperty -Path ('src/' + 'a.txt') -Name IsReadOnly -Value $false (a joined worktree file)", pwsh("Set-ItemProperty -Path ('src/' + 'a.txt') -Name IsReadOnly -Value $false"));
  allow('control: Get-ItemProperty HKCU:\\Environment; Set-ItemProperty src/a.txt -Name IsReadOnly -Value $false', pwsh(j('Get-ItemProperty ', HK, ':\\', ENVK, '; Set-ItemProperty src/a.txt -Name IsReadOnly -Value $false')));
  allow('control: git log --oneline -3; git status; git diff src/a.txt', bash('git log --oneline -3; git status; git diff src/a.txt'));
  allow('control: git add src/a.txt && git commit -m "fix: read HKCU values with reg query"', bash('git add src/a.txt && git commit -m "fix: read HKCU values with reg query"'));
  allow('control: export NODE_ENV=test && npm test', bash('export NODE_ENV=test && npm test'));
  allow('control: Get-Content src/a.txt (PowerShell)', pwsh('Get-Content src/a.txt'));
  allow('control: cat src/a.txt', bash('cat src/a.txt'));
}

// ---------- checkout and switch options read as git reads them ----------
// From the linked worktree, a reset (-B, -C, --force-create) with the branch glued to its option, in a short cluster or
// as a long option's = value or prefix, is a move of that branch (write-outside:git-branch), as -B main with a blank
// is; the worktree's own branch, a new branch and a detached HEAD stay allowed, and so does every form in the plain
// worktree.
{
  const BR = 'write-outside:git-branch';
  const git = (...w) => line('git', ...w);
  const IOW = j('--ignore-other', '-worktrees');
  const FC = j('--force', '-create');
  // the denied forms, then the control
  deny('git checkout --ignore-other-worktrees -Bmain', bash(git('checkout', IOW, '-Bmain')), BR);
  deny('git switch --ignore-other-worktrees -Cmain', bash(git('switch', IOW, '-Cmain')), BR);
  deny('git switch --ignore-other-worktrees --force-create=main', bash(git('switch', IOW, `${FC}=main`)), BR);
  deny('git checkout --ignore-other-worktrees -fBmain', bash(git('checkout', IOW, '-fBmain')), BR);
  deny('git checkout --ignore-other-worktrees -Bmain (PowerShell)', pwsh(git('checkout', IOW, '-Bmain')), BR);
  deny('control: git checkout --ignore-other-worktrees -B main (a blank)', bash(git('checkout', IOW, '-B', 'main')), BR);
  // more glued and clustered forms
  deny('git switch --ignore-other-worktrees -fCmain', bash(git('switch', IOW, '-fCmain')), BR);
  deny('git switch --ignore-other-worktrees -qfCmain HEAD (a longer cluster, a start point)', bash(git('switch', IOW, '-qfCmain', 'HEAD')), BR);
  deny('git checkout --ignore-other-worktrees -qB main (the cluster ends with -B: the next word)', bash(git('checkout', IOW, '-qB', 'main')), BR);
  deny('git checkout --ignore-other-worktrees -dBmain (a detach letter before the reset)', bash(git('checkout', IOW, '-dBmain')), BR);
  deny('git checkout --ignore-other-worktrees -Bzq-other (another branch)', bash(git('checkout', IOW, '-Bzq-other')), BR);
  deny('git checkout --ignore-other-worktrees -Brefs/heads/main', bash(git('checkout', IOW, '-Brefs/heads/main')), BR);
  deny('git switch --ignore-other-worktrees --force-create main (the next word)', bash(git('switch', IOW, FC, 'main')), BR);
  deny('git switch --ignore-other-worktrees --force-c=main (a prefix git takes)', bash(git('switch', IOW, '--force-c=main')), BR);
  deny('git switch --ignore-other-worktrees --force-=main (a prefix only --force-create has)', bash(git('switch', IOW, '--force-=main')), BR);
  deny('git switch --ignore-other-worktrees --forc=main (a prefix git refuses as ambiguous: fail closed)', bash(git('switch', IOW, '--forc=main')), BR);
  deny('git switch --ignore-other-worktrees -Czq-own -Cmain (every reset counts)', bash(git('switch', IOW, '-Czq-own', '-Cmain')), BR);
  deny('git checkout --ignore-other-worktrees -tdirect main (-t takes the rest of its cluster, not the next word)', bash(git('checkout', IOW, '-tdirect', 'main')), BR);
  deny('git checkout --ignore-other-worktrees -B"$b" (a glued value the fence cannot read)', bash(git('checkout', IOW, '-B"$b"')), BR);
  deny('git switch --ignore-other-worktrees --force-create="$b"', bash(git('switch', IOW, `${FC}="$b"`)), BR);
  deny('git -C <worktree> switch --ignore-other-worktrees -Cmain', bash(git('-C', bq(WT), 'switch', IOW, '-Cmain')), BR);
  deny('git switch --ignore-other-worktrees --force-create=main (PowerShell)', pwsh(git('switch', IOW, `${FC}=main`)), BR);
  deny('the main checkout: git checkout --ignore-other-worktrees -Bzq-own (another worktree\'s branch)', bash(git('checkout', IOW, '-Bzq-own'), atMain), BR);
  // near misses: its own branch, a new branch, a detached HEAD, git's own reading of -b and -c
  allow('control: git checkout --ignore-other-worktrees -Bzq-own (its own branch)', bash(git('checkout', IOW, '-Bzq-own')));
  allow('control: git switch --ignore-other-worktrees --force-create=zq-own (its own branch)', bash(git('switch', IOW, `${FC}=zq-own`)));
  allow('control: git switch --ignore-other-worktrees -czq-new (a new branch, glued)', bash(git('switch', IOW, '-czq-new')));
  allow('control: git checkout --ignore-other-worktrees -bzq-new main (a new branch from main)', bash(git('checkout', IOW, '-bzq-new', 'main')));
  allow('control: git switch --ignore-other-worktrees -d main (a detached HEAD)', bash(git('switch', IOW, '-d', 'main')));
  allow('control: git switch --ignore-other-worktrees --detach main', bash(git('switch', IOW, '--detach', 'main')));
  allow('control: git checkout -Bmain (no --ignore-other-worktrees: git itself refuses main, which another worktree has out)', bash(git('checkout', '-Bmain')));
  // the plain worktree keeps what it allows
  allow('plain: git checkout --ignore-other-worktrees -Bmain', bash(git('checkout', IOW, '-Bmain'), plain));
  allow('plain: git switch --ignore-other-worktrees --force-create=main', bash(git('switch', IOW, `${FC}=main`), plain));
}

// ---------- registry writers beyond the list ----------
// regini (any words), Set-Acl on a registry key (or on a key the fence cannot place in a call that names the registry),
// and WScript.Shell's RegWrite and RegDelete in PowerShell code are refused as write-outside:reg; Set-Acl on a worktree
// file, Get-Acl, RegRead and Bash text that names the methods stay allowed.
{
  const R = 'write-outside:reg';
  const HK = j('HK', 'CU'), HKM = j('HK', 'LM'), HKL = j('HKEY_CURRENT', '_USER');
  const RI = j('reg', 'ini'), RW = j('Reg', 'Write'), RD = j('Reg', 'Delete'), WSH = j('WScript', '.Shell');
  const KEY = `${HK}:\\Software\\zq`;
  const COM = `(New-Object -ComObject ${WSH})`;
  // the denied forms, then the controls
  deny('regini zq.ini (PowerShell)', pwsh(line(RI, 'zq.ini')), R);
  deny('regini.exe zq.ini (Bash)', bash(line(`${RI}.exe`, 'zq.ini')), R);
  deny('Set-Acl -Path HKCU:\\Software\\zq -AclObject $a', pwsh(line('Set-Acl', '-Path', KEY, '-AclObject', '$a')), R);
  deny("WScript.Shell RegWrite('HKCU\\Software\\zq\\a', 'b')", pwsh(`${COM}.${RW}('${HK}\\Software\\zq\\a', 'b')`), R);
  deny("WScript.Shell RegDelete('HKCU\\Software\\zq\\a')", pwsh(`${COM}.${RD}('${HK}\\Software\\zq\\a')`), R);
  deny('control: reg import zq.reg', pwsh(line('reg', 'import', 'zq.reg')), R);
  deny('control: regedit /s zq.reg', pwsh(line(j('reg', 'edit'), '/s', 'zq.reg')), R);
  {
    const d1 = bash(line(RI, 'zq.ini')), d2 = pwsh(`${COM}.${RW}('${HK}\\Software\\zq\\a', 'b')`), d3 = pwsh(line('Set-Acl', '-Path', KEY, '-AclObject', '$a'));
    check('the deny for regini says it applies a script of registry changes', !!d1 && /regini applies the registry changes/.test(d1.reason));
    check('the deny for RegWrite names WScript.Shell', !!d2 && /WScript\.Shell's RegWrite or RegDelete/.test(d2.reason));
    check('the deny for Set-Acl names Set-Acl on a registry key', !!d3 && /Set-Acl on a registry key/.test(d3.reason));
  }
  // regini in more forms
  deny('regini zq.ini (Bash)', bash(line(RI, 'zq.ini')), R);
  deny('regini -m \\\\zq-host zq.ini (Bash)', bash(line(RI, '-m', '\\\\\\\\zq-host', 'zq.ini')), R);
  deny('C:/Windows/System32/regini.exe zq.ini (a path)', bash(line(`C:/Windows/System32/${RI}.exe`, 'zq.ini')), R);
  deny('cmd /c regini zq.ini', bash(line('cmd', '/c', RI, 'zq.ini')), R);
  deny("Start-Process regini -ArgumentList 'zq.ini' (PowerShell)", pwsh(line('Start-Process', RI, '-ArgumentList', "'zq.ini'")), R);
  deny('powershell -Command "regini zq.ini" (from Bash)', bash(line('powershell', '-Command', `"${RI} zq.ini"`)), R);
  // Set-Acl in more forms
  deny('Set-Acl HKLM:\\Software\\zq $a (positional)', pwsh(line('Set-Acl', `${HKM}:\\Software\\zq`, '$a')), R);
  deny('Set-Acl -LiteralPath Registry::HKEY_CURRENT_USER\\Software\\zq -AclObject $a', pwsh(line('Set-Acl', '-LiteralPath', `Registry::${HKL}\\Software\\zq`, '-AclObject', '$a')), R);
  deny('Get-Item HKCU:\\Software\\zq | Set-Acl -AclObject $a (piped)', pwsh(line('Get-Item', KEY, '|', 'Set-Acl', '-AclObject', '$a')), R);
  deny("$k = 'HKCU:\\Software\\zq'; Set-Acl $k $a (a variable)", pwsh(j("$k = '", KEY, "'; Set-Acl $k $a")), R);
  deny("Set-Acl -Path ('HK' + 'CU:\\Software\\zq') -AclObject $a (a joined path)", pwsh("Set-Acl -Path ('HK' + 'CU:\\Software\\zq') -AclObject $a"), R);
  deny('Microsoft.PowerShell.Security\\Set-Acl HKCU:\\Software\\zq $a (module-qualified)', pwsh(line('Microsoft.PowerShell.Security\\Set-Acl', KEY, '$a')), R);
  // RegWrite and RegDelete in more forms
  deny("$s = New-Object -ComObject WScript.Shell; $s.RegWrite(...) (a variable)", pwsh(`$s = ${COM}; $s.${RW}('${HK}\\Software\\zq\\a', 1, 'REG_DWORD')`), R);
  deny("$s.'RegWrite'(...) (a quoted name)", pwsh(`$s = ${COM}; $s.'${RW}'('${HK}\\Software\\zq\\a', 'b')`), R);
  deny("$s.('Reg' + 'Write')(...) (a name joined from literals)", pwsh(`$s = ${COM}; $s.('Reg' + 'Write')('${HK}\\Software\\zq\\a', 'b')`), R);
  deny('$s.Reg`Write(...) (an escape)', pwsh(`$s = ${COM}; $s.Reg\`Write('${HK}\\Software\\zq\\a', 'b')`), R);
  deny("$s.GetType().InvokeMember('RegDelete', ...) (reflection)", pwsh(`$s = ${COM}; $s.GetType().InvokeMember('${RD}', 'InvokeMethod', $null, $s, @('${HK}\\Software\\zq\\a'))`), R);
  deny('powershell -Command "...RegWrite(...)" (from Bash)', bash(`powershell -Command "${COM}.${RW}('${HK}\\\\Software\\\\zq\\\\a', 'b')"`), R);
  // near misses
  allow('control: Set-Acl -Path src/a.txt -AclObject $a (a worktree file)', pwsh(line('Set-Acl', '-Path', 'src/a.txt', '-AclObject', '$a')));
  allow('control: Get-Acl src/a.txt | Set-Acl src/a.txt (a worktree file, piped rules)', pwsh('Get-Acl src/a.txt | Set-Acl src/a.txt'));
  allow('control: Get-Acl HKCU:\\Software\\zq (a read)', pwsh(line('Get-Acl', KEY)));
  allow("control: WScript.Shell RegRead('HKCU\\Software\\zq\\a') (a read)", pwsh(`${COM}.${j('Reg', 'Read')}('${HK}\\Software\\zq\\a')`));
  allow("control: WScript.Shell Popup('zq') (no registry method)", pwsh(`${COM}.Popup('zq')`));
  allow('control: git commit -m "note RegWrite and regini" (Bash text, no PowerShell code)', bash(line('git', 'commit', '-m', `"note ${RW} and ${RI}"`)));
  allow('control: grep -rn RegDelete src (Bash)', bash(line('grep', '-rn', RD, 'src')));
}

// ---------- RegWrite and RegDelete through mshta, cscript and wscript ----------
// mshta, cscript and wscript run script code that can call WScript.Shell's RegWrite and RegDelete, so in every shell one
// of them is refused (write-outside:reg) when its words, or anywhere in the call, name either method (also joined from
// literals by + or VBScript's &), and so is a program the fence cannot name in such a call. A plain call of them, and
// Bash text that names the methods with no script host, stay allowed.
{
  const R = 'write-outside:reg';
  const HK = j('HK', 'CU'), RW = j('Reg', 'Write'), RD = j('Reg', 'Delete'), WSH = j('WScript', '.Shell');
  const MS = j('ms', 'hta'), CS = j('cs', 'cript'), WS = j('ws', 'cript');
  const KEY = `${HK}\\Software\\zq\\a`;
  // Bash, mshta with an inline vbscript that calls RegWrite (VBScript's doubled quotes inside one Bash double-quoted
  // word), then RegDelete
  deny('Bash mshta "vbscript:Execute(...RegWrite...)"', bash(`${MS} "vbscript:Execute(""CreateObject(""""${WSH}"""").${RW} """"${KEY}"""", 1:close"")"`), R);
  deny("Bash mshta 'vbscript:Execute(...RegWrite...)' (single quotes)", bash(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").${RW} ""${KEY}"",1:close")'`), R);
  deny("Bash mshta 'vbscript:...RegDelete...'", bash(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").${RD} ""${KEY}"":close")'`), R);
  deny('Bash mshta "javascript:...RegDelete(...)"', bash(`${MS} "javascript:new ActiveXObject('${WSH}').${RD}('${HK}\\\\Software\\\\zq\\\\a');close()"`), R);
  deny("Bash mshta 'vbscript:...Reg\" & \"Write...' (a name joined by VBScript's &)", bash(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").Reg" & "Write ""${KEY}"",1:close")'`), R);
  deny("Bash mshta 'javascript:...['Reg'+'Delete'](...)' (a name joined by +)", bash(`${MS} "javascript:new ActiveXObject('${WSH}')['Reg'+'Delete']('${HK}\\\\x');close()"`), R);
  deny('Bash cscript //nologo //e:vbscript zq.vbs RegWrite (the command line)', bash(line(CS, '//nologo', '//e:vbscript', 'zq.vbs', RW)), R);
  deny('Bash wscript //e:jscript zq.js RegDelete (the command line)', bash(line(WS, '//e:jscript', 'zq.js', RD)), R);
  deny('Bash echo ...RegWrite... > zq.vbs && cscript zq.vbs (a script the same call writes)', bash(`echo 'CreateObject("${WSH}").${RW} "${KEY}", 1' > zq.vbs && ${CS} zq.vbs`), R);
  deny('Bash C:/Windows/System32/mshta.exe "vbscript:...RegDelete..." (a path)', bash(`C:/Windows/System32/${MS}.exe "vbscript:CreateObject(""${WSH}"").${RD}(""${KEY}"")(close)"`), R);
  deny('Bash cmd /c mshta "vbscript:...RegWrite..."', bash(`cmd /c ${MS} "vbscript:CreateObject(""${WSH}"").${RW}(""${KEY}"",1)(close)"`), R);
  deny('Bash timeout 5 mshta "vbscript:...RegWrite..." (a runner)', bash(`timeout 5 ${MS} "vbscript:CreateObject(""${WSH}"").${RW}(""${KEY}"",1)(close)"`), R);
  deny('Bash m=mshta; $m "vbscript:...RegWrite..." (a program the fence cannot name)', bash(`m=${MS}; $m "vbscript:CreateObject(""${WSH}"").${RW}(""${KEY}"",1)(close)"`), R);
  deny('Bash bash -c "mshta \'vbscript:...RegWrite...\'" (nested)', bash(`bash -c "${MS} 'vbscript:CreateObject(\\"${WSH}\\").${RW}(\\"${KEY}\\",1)(close)'"`), R);
  deny("PowerShell mshta 'vbscript:...Reg\" & \"Write...' (VBScript's &)", pwsh(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").Reg" & "Write ""${KEY}"",1:close")'`), R);
  deny("PowerShell mshta 'vbscript:...RegWrite...'", pwsh(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").${RW} ""${KEY}"",1:close")'`), R);
  deny("PowerShell cscript zq.vbs RegDelete", pwsh(line(`${CS}.exe`, 'zq.vbs', RD)), R);
  deny("PowerShell Start-Process mshta -ArgumentList '...RegWrite...'", pwsh(`Start-Process ${MS} -ArgumentList 'vbscript:CreateObject("${WSH}").${RW}("${KEY}",1)(close)'`), R);
  deny("PowerShell $a = @('zq.vbs', 'RegWrite'); cscript @a (splatted words)", pwsh(`$a = @('zq.vbs', '${RW}'); ${CS} @a`), R);
  deny('Bash echo "vbscript:...RegWrite..." | xargs mshta (piped words)', bash(`echo 'vbscript:CreateObject("${WSH}").${RW}("${KEY}",1)(close)' | xargs ${MS}`), R);
  deny('Bash cmd /c start "" mshta "vbscript:...RegWrite..."', bash(`cmd /c start "" ${MS} "vbscript:CreateObject(""${WSH}"").${RW}(""${KEY}"",1)(close)"`), R);
  {
    const d = bash(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").${RW} ""${KEY}"",1:close")'`);
    check('the deny for mshta names the host and RegWrite or RegDelete', !!d && /mshta runs script code that calls WScript\.Shell's RegWrite or RegDelete/.test(d.reason));
  }
  // near misses: a plain script host call, an .hta file, and the method names with no script host
  allow('control: Bash mshta zq.hta (a plain mshta call)', bash(line(MS, 'zq.hta')));
  allow('control: PowerShell mshta zq.hta (a plain mshta call)', pwsh(line(MS, 'zq.hta')));
  allow('control: Bash mshta "vbscript:Execute(""MsgBox 1:close"")" (inline code with no registry method)', bash(`${MS} "vbscript:Execute(""MsgBox 1:close"")"`));
  allow('control: Bash cscript //nologo zq.vbs (a plain cscript call)', bash(line(CS, '//nologo', 'zq.vbs')));
  allow('control: Bash wscript zq.js (a plain wscript call)', bash(line(WS, 'zq.js')));
  allow('control: PowerShell cscript @a (splatted words, no registry method in the call)', pwsh(line(CS, '@a')));
  allow("control: Bash mshta 'vbscript:...RegRead...' (a read)", bash(`${MS} 'vbscript:Execute("CreateObject(""${WSH}"").${j('Reg', 'Read')}(""${KEY}""):close")'`));
  allow('control: Bash git commit -m "note RegWrite" (no script host)', bash(line('git', 'commit', '-m', `"note ${RW}"`)));
  allow('control: Bash $m src (a program the fence cannot name, no registry method)', bash(line('m=zq;', '$m', 'src')));
}

// ---------- nothing was written ----------
const git = gitStatus();
if (git.status === 0 && gitBefore !== null) check('nothing was written into the repo', gitBefore === git.stdout);
else console.log('INFO git status did not answer; the repo check is skipped');

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
