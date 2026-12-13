#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-secret-paths.mjs: path fence 2 in tools/lib/guard-paths.mjs. Under a scratch folder from
// tests/lib/scratch.mjs it builds a fake worktree, a fake state folder with an outputs folder and an outside folder, and
// judges every call with pathDecision only: nothing is run, and neither guard.mjs nor a hook is loaded. Every command
// word is built from pieces at run time. Checks: the export contract, then the forms that failed open in path fence 1,
// each a named deny with the run's ctx and, where one exists, an allow control aimed inside the worktree:
//   a drive laid over a session drive (New-PSDrive Env after Remove-PSDrive Env, then a write to Env:),
//   a program glued to its switch in cmd (robocopy/MIR, xcopy/y: cmd ends a program name at the slash too),
//   a PowerShell word with a glued > right before a pipe (Write-Output x<#y#>|Set-Content <path>),
//   a program held in a variable, given a prefix of a recursive switch ($RM --rec build).
// Then secret-read: a stand-in home, Roaming and Local AppData and a data folder (made-up files that hold only a fake
// value) given to the fence as ctx.home, ctx.appdata and ctx.localappdata; each protected kind denied through the
// Read, Grep, Glob and Edit tools and through Bash, PowerShell, cmd and node or python code, with the forms the fence
// must see through (either slash, case, stream names, trailing dots and spaces, variables in front, cd, PowerShell
// drives, disk wildcards, junctions, a junction as the home folder, a file link where the rights allow one, 8.3 short
// names where the volume has them), the plain files beside each allowed, pure write targets allowed, the fallback to
// the environment's home and AppData, a literal match before any disk lookup, and what a decision holds.
// Then kill-not-own, with a port lease in ctx.ports: the allowed stops (one literal PID per stop command in each shell,
// kill-port on leased ports directly and through each package runner, signal 0 and the signal list) and each denied
// form (loop, pipe, port, name, filter, wmi, call, pid-file, variable, output, all, group, several, remote, unknown),
// the check order, and that no reason quotes a PID, a process name or the lease.
// Then each form a named deny with allow controls: a git object name (<rev>:<path>, :<path>) that names a protected
// file; a part the fence cannot read inside a credential folder or after a cd into one, one or more of them, and bash
// brace lists and ranges there; by-name stops through ForEach-Object members, .Kill(), .Kill.Invoke() and
// .ForEach('Kill') calls and a piped Stop-Process, with the run's own stops still allowed; stops through a runner; the
// read lookup cap, lowered through ctx.readLookups so a few paths reach it; and grep and rg patterns read as text
// while every file they name stays a read. A search marks a pattern only when the whole command has the one plain
// shape (a bare grep, egrep, fgrep or rg, in PowerShell rg or grep, of plain words, piped only into bare head, tail,
// sort, uniq, wc or cut, in PowerShell also Select-Object -First N). Every other form is a named deny with the rule,
// reason and alternative of a plain read, with named allows for the plain shape: a word that may add -e or -f (a
// variable, quoted or not, PowerShell arrays and splatting, other words the fence cannot know, xargs, cmd, a runner
// value or option it cannot know and the code such a runner runs), code xargs or find -exec writes words into, code a
// shell reads from input, a brace glued to a command, a program word with a path or prefix, PATH changes, a function,
// filter or alias defined (or the function: or alias: drive touched), hash, a sourced script or an imported module,
// RIPGREP_CONFIG_PATH set for rg, bash extglob on or used, and #Requires -Modules, $env:PATHEXT, env, command,
// builtin, exec, xargs and time before a search.
// kill-not-own reads ctx.ownPids (a literal PID passes only when it holds it, never 0 to 4), and with
// sctx each control file is denied for a write, truncation, rename and delete while the outputs folder takes them; the
// token files are never read (each deny with the token alternative); control verbs, services, git clean, the direct
// writers beside the stand-in home and opaque code. Also links to the token and control files made inside the
// outputs folder, sc with a computer name, git clean where GIT_WORK_TREE or GIT_DIR moves the work tree, a wildcard
// script name that may be bin/partwise.mjs, and a quoted assignment prefix before a read; a bash prefix with a
// subscript (X[0]=y) and env's own words before a delete, a stop or a git clean, xargs handing Partwise its verb,
// source reading a download from /dev/stdin, and a cd that bash may look up in CDPATH (CDPATH in the environment is
// cleared first).
// Output names checks and rule ids only, never a path, a reason or a value. Exit code = failures. Nothing is written in
// the repo; the scratch folder is removed at exit (--keep keeps it). No ports, no network.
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
const firstEnv = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-guard-secret-paths-env-'));
process.env.HQ_ENV = firstEnv;
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const S = scratchDir('guard-secret-paths');
const WT = path.join(S, 'wt');
const ST = path.join(S, 'state');
const OUTPUTS = path.join(ST, 'outputs');
const OUT = path.join(S, 'outside');
for (const d of [path.join(WT, 'src'), OUTPUTS, OUT]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, 'src', 'a.txt'), 'a\n');
const SENTINEL = path.join(OUT, 'keep.txt');
fs.writeFileSync(SENTINEL, 'keep\n');
process.env.HQ_ENV = ST;
fs.rmSync(firstEnv, { recursive: true, force: true });
const mod = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'guard-paths.mjs')).href);
const { PATH_RULES, pathDecision } = mod;
const gitStatus = () => spawnSync('git', ['--no-optional-locks', '-C', ROOT, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const gitFirst = gitStatus();
const gitBefore = gitFirst.status === 0 ? gitFirst.stdout : null;

let passed = 0, failed = 0;
function check(name, ok, why = '') {
  if (ok) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}${why ? `: ${why}` : ''}`); }
}
const j = (...parts) => parts.join('');
const line = (...words) => words.join(' ');
const fwd = (p) => p.split(path.sep).join('/');
const sq = (p) => `'${p}'`;                       // a single-quoted path, literal in Bash and PowerShell
const bq = (p) => sq(fwd(p));                     // Bash: forward slashes
const dq = (s) => `"${s}"`;
// the run's ctx, as path fence 1's tests give it; OUT is outside both roots
const ctx = { seat: 'worker-1', task: '20260101-0900-a1b2', part: '1', role: 'work', worktree: WT, outputs: OUTPUTS, env: ST, projectRoot: null, cwd: WT };
const bash = (command, c = ctx) => pathDecision('Bash', { command }, c);
const pwsh = (command, c = ctx) => pathDecision('PowerShell', { command }, c);
const ruleOf = (d) => (d === null ? 'null' : d && d.rule ? String(d.rule) : 'no rule');
function allow(name, d) { check(`allow: ${name}`, d === null, `got ${ruleOf(d)}`); }
function deny(name, d, rule) { check(`deny: ${name}`, !!d && d.action === 'deny' && d.rule === rule, `got ${ruleOf(d)}, want ${rule}`); }

// pieces of the command words this test judges
const W = {
  rm: j('r', 'm'), robocopy: j('robo', 'copy'), xcopy: j('xco', 'py'), mir: j('/M', 'IR'), purge: j('/PU', 'RGE'), e: j('/', 'E'), y: j('/', 'y'),
  sq: j('/s', '/q'), rec: j('--r', 'ec'), recur: j('--re', 'cur'), r2: j('--', 'r'), re: j('-r', 'e'),
  newDrive: j('New', '-PSDrive'), dropDrive: j('Remove', '-PSDrive'),
};
const out = (name) => path.join(OUT, name);
const cmdc = (sw, inner) => line('cmd', sw, dq(inner));

// ---------- the contract ----------
check('the module exports exactly PATH_RULES, allowedRoots, pathDecision and shellWrites', JSON.stringify(Object.keys(mod).sort()) === JSON.stringify(['PATH_RULES', 'allowedRoots', 'pathDecision', 'shellWrites']));
{
  const text = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'guard-paths.mjs'), 'utf8');
  const specs = [...text.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  check('the module imports only node: built-ins and ./redact.mjs', specs.length > 0 && specs.every((s) => s.startsWith('node:') || s === './redact.mjs'));
  check('PATH_RULES is frozen and lists write-outside, rm-recursive, secret-read, then kill-not-own', Object.isFrozen(PATH_RULES) && JSON.stringify(Object.keys(PATH_RULES)) === JSON.stringify(['write-outside', 'rm-recursive', 'secret-read', 'kill-not-own']));
  const order = [...text.matchAll(/^ {2}function ([A-Za-z]+)\(call\)/gm)].map((m) => m[1]);
  // the target fence is appended after the first four, which keep their order
  check('CHECKS runs rm-recursive, write-outside, secret-read, kill-not-own, then the target fence', JSON.stringify(order) === JSON.stringify(['rmRecursive', 'writeOutside', 'secretRead', 'killNotOwn', 'targetFence']), order.join(','));
  // the header line that said a literal PID counts as the run's own is fixed, so this check
  // now holds the header to the new rule (a literal PID passes only when ctx.ownPids holds it, never 0 to 4)
  const head = text.slice(0, text.indexOf('\nimport ')).replace(/\r?\n\/\/\s*/g, ' ');
  check("the header states that a literal PID passes only when ctx.ownPids holds it, never 0 to 4, and no longer that any literal PID counts as the run's own", /one literal PID per stop command that ctx\.ownPids/.test(head) && /PIDs 0 to 4 never pass/.test(head) && !/so a literal PID counts as the run's own/.test(head));
  check('each PATH_RULES family is frozen, denies and offers a plain alternative', Object.values(PATH_RULES).every((r) => Object.isFrozen(r) && r.action === 'deny' && typeof r.alternative === 'string' && r.alternative.length > 20));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const owned = ['tools/lib/guard-paths.mjs', 'tools/lib/guard-secrets.mjs', 'tests/guard/guard-secret-paths.mjs', 'tests/guard/guard-secrets.mjs', 'tests/guard/guard-paths.mjs'];
  const withDash = owned.filter((f) => { try { return dashes.test(fs.readFileSync(path.join(ROOT, ...f.split('/')), 'utf8')); } catch { return false; } });
  check('no file of path fence 2 holds an en or em dash', withDash.length === 0, `${withDash.length} files`);
}

// ---------- a drive laid over a session drive: New-PSDrive Env after Remove-PSDrive Env, then a write to Env: ----------
{
  const relay = (name) => line(W.dropDrive, '-Name', name, j('-Force', ';'), W.newDrive, '-Name', name, '-PSProvider', 'FileSystem', '-Root', j(sq(OUT), ';'));
  const toEnv = line('Set-Content', '-Path', sq('Env:\\x.txt'), '-Value', 'v');
  deny('Remove-PSDrive Env, New-PSDrive Env rooted outside, then a write to Env:', pwsh(line(relay('Env'), toEnv)), 'write-outside:new-psdrive');
  deny('New-PSDrive Env rooted outside, its name given by position', pwsh(line(W.newDrive, 'Env', 'FileSystem', sq(OUT))), 'write-outside:new-psdrive');
  for (const name of ['Variable', 'FUNCTION', 'alias', 'Environment']) {
    deny(`New-PSDrive named ${name}, a session drive`, pwsh(line(W.newDrive, '-Name', name, '-PSProvider', 'FileSystem', '-Root', sq(OUT))), 'write-outside:new-psdrive');
  }
  deny('ndr (an alias of New-PSDrive) named env', pwsh(line('ndr', '-Name', 'env', '-PSProvider', 'FileSystem', '-Root', sq(OUT))), 'write-outside:new-psdrive');
  deny('mount (an alias of New-PSDrive) named Env by a short -N', pwsh(line('mount', '-N', 'Env', '-PSP', 'FileSystem', '-R', sq(OUT))), 'write-outside:new-psdrive');
  deny('the Env relay through powershell -Command from Bash', bash(line('powershell', '-Command', dq(line(relay('Env'), toEnv)))), 'write-outside:new-psdrive');
  allow('control: a write to Env: with no drive laid over it', pwsh(toEnv));
  allow('control: New-PSDrive with a new name rooted inside the worktree', pwsh(line(W.newDrive, '-Name', 'Work', '-PSProvider', 'FileSystem', '-Root', sq(WT))));
}

// ---------- cmd ends a program name at the slash: robocopy/MIR and xcopy/y glued ----------
for (const [where, run, sw] of [['PowerShell cmd /c', pwsh, '/c'], ['Git Bash cmd //c', bash, '//c']]) {
  deny(`${where} robocopy/MIR src <outside>`, run(cmdc(sw, line(j(W.robocopy, W.mir), 'src', out('m')))), 'rm-recursive:robocopy');
  deny(`${where} xcopy/y src <outside>`, run(cmdc(sw, line(j(W.xcopy, W.y), 'src', out('x')))), 'write-outside:xcopy');
  allow(`${where} control: xcopy/y src into the worktree`, run(cmdc(sw, line(j(W.xcopy, W.y), 'src', path.join(WT, 'dst')))));
  allow(`${where} control: robocopy/E src into the worktree`, run(cmdc(sw, line(j(W.robocopy, W.e), 'src', path.join(WT, 'dst')))));
}
deny('cmd /c robocopy.exe/MIR (the name with its extension)', pwsh(cmdc('/c', line(j(W.robocopy, '.exe', W.mir), 'src', out('m')))), 'rm-recursive:robocopy');
deny('cmd /c "robocopy"/MIR (a quoted name, the slash after the quote)', pwsh(line('cmd', '/c', sq(line(j(dq(W.robocopy), W.mir), 'src', out('m'))))), 'rm-recursive:robocopy');
deny('cmd /c robocopy^/MIR (an escaped slash)', pwsh(cmdc('/c', line(j(W.robocopy, '^', W.mir), 'src', out('m')))), 'rm-recursive:robocopy');
deny('cmd /c <folder>\\robocopy.exe/MIR (a relative path before the name)', pwsh(cmdc('/c', line(j('tools\\', W.robocopy, '.exe', W.mir), 'src', out('m')))), 'rm-recursive:robocopy');
deny('cmd /c xcopy/y/e (a switch cluster glued to the name)', pwsh(cmdc('/c', line(j(W.xcopy, W.y, '/e'), 'src', out('x')))), 'write-outside:xcopy');
deny('cmd /c robocopy/E src <outside> (a glued copy out)', pwsh(cmdc('/c', line(j(W.robocopy, W.e), 'src', out('e')))), 'write-outside:robocopy');
deny('cmd /c start robocopy/MIR (a glued program after start)', pwsh(cmdc('/c', line('start', j(W.robocopy, W.mir), 'src', out('m')))), 'rm-recursive:robocopy');
deny('cmd /c <drive path with forward slashes>/robocopy.exe /MIR (a drive path is read as typed)', pwsh(cmdc('/c', line(j('C', ':', '/', 'Windows/System32/', W.robocopy, '.exe'), W.mir, 'src', 'dst'))), 'rm-recursive:robocopy');

// ---------- PowerShell: a > glued in a word right before a pipe: Write-Output x<#y#>|Set-Content <path> ----------
{
  const glued = j('x', '<', '#y#', '>');
  const piped = (first, second) => j(first, '|', second);
  deny('Write-Output x<#y#>|Set-Content <outside>', pwsh(piped(line('Write-Output', glued), line('Set-Content', out('x.txt')))), 'write-outside:set-content');
  allow('control: Write-Output x<#y#>|Set-Content into the worktree', pwsh(piped(line('Write-Output', glued), line('Set-Content', path.join(WT, 'x.txt')))));
  allow('control: Write-Output x<#y#>|Set-Content to a relative path', pwsh(piped(line('Write-Output', glued), line('Set-Content', 'src\\x.txt'))));
  deny('echo x<#y#>z|sc <outside> (aliases)', pwsh(piped(line('echo', j(glued, 'z')), line('sc', out('x.txt')))), 'write-outside:sc');
  deny('Write-Output x#>|Set-Content <outside>', pwsh(piped(line('Write-Output', j('x', '#', '>')), line('Set-Content', out('x.txt')))), 'write-outside:set-content');
  deny('Write-Output x>|Set-Content <outside>', pwsh(piped(line('Write-Output', j('x', '>')), line('Set-Content', out('x.txt')))), 'write-outside:set-content');
  deny('Write-Output x<#y#> | Set-Content <outside> (spaces round the pipe)', pwsh(line('Write-Output', glued, '|', 'Set-Content', out('x.txt'))), 'write-outside:set-content');
  deny('Write-Output x<#y#>|Out-File <outside>', pwsh(piped(line('Write-Output', glued), line('Out-File', out('x.txt')))), 'write-outside:out-file');
  deny('Write-Output x<#y#>|Set-Content <outside> through powershell -Command from Bash', bash(line('powershell', '-Command', dq(piped(line('Write-Output', glued), line('Set-Content', out('x.txt')))))), 'write-outside:set-content');
  deny('Bash still reads >| as one redirect: echo x >| <outside>', bash(line('echo', 'x', '>|', bq(out('x.txt')))), 'write-outside:redirect');
  allow('control: Bash echo x >| a file in the worktree', bash(line('echo', 'x', '>|', 'out.txt')));
}

// ---------- a program held in a variable, given a recursive switch by a prefix: $RM --rec build ----------
{
  const RM = j('$', 'RM');
  const set = j('RM=', W.rm, ';');
  deny('$RM --rec build, where RM holds rm', bash(line(set, RM, W.rec, 'build')), 'rm-recursive:dynamic');
  deny('$RM --recur build', bash(line(set, RM, W.recur, 'build')), 'rm-recursive:dynamic');
  deny('"$RM" --r build (a quoted variable, the shortest prefix)', bash(line(set, dq(RM), W.r2, 'build')), 'rm-recursive:dynamic');
  deny('${RM} --rec build', bash(line(set, j('${', 'RM', '}'), W.rec, 'build')), 'rm-recursive:dynamic');
  deny('$RM --rec=yes build (a value glued with =)', bash(line(set, RM, j(W.rec, '=yes'), 'build')), 'rm-recursive:dynamic');
  deny('command output as the program: $(printf rm) --rec build', bash(line(j('$(', line('printf', W.rm), ')'), W.rec, 'build')), 'rm-recursive:dynamic');
  deny('PowerShell: & $rm -re build', pwsh(line(j('$rm', ' = ', sq(W.rm), ';'), '&', '$rm', W.re, 'build')), 'rm-recursive:dynamic');
  deny('PowerShell: & $rm -Re:$true build', pwsh(line('&', '$rm', j('-R', 'e:$true'), 'build')), 'rm-recursive:dynamic');
  deny('$RD /s/q build (a cmd switch cluster)', bash(line(j('$', 'RD'), W.sq, 'build')), 'rm-recursive:dynamic');
  deny('$RC src build /PURGE', bash(line(j('$', 'RC'), 'src', 'build', W.purge)), 'rm-recursive:dynamic');
  allow('control: $RM on one file inside the worktree, no recursive switch', bash(line(set, RM, j('src', '/a.txt'))));
  allow('control: $GREP --regexp (not a prefix of --recursive)', bash(line(j('$', 'GREP'), j('--reg', 'exp'), 'x', 'src')));
  allow('control: & $rm -Re:$false on a file inside', pwsh(line('&', '$rm', j('-R', 'e:$false'), 'src\\a.txt')));
}

// ---------- secret-read: CLI credential files, keychains, SSH keys and .env files ----------
// A stand-in home folder, Roaming and Local AppData and a data folder outside all three; every file holds only FAKE
// and every protected name is built from pieces. sctx is the run's ctx with the stand-ins as its home and AppData.
const FAKE = j('fake', '-value');
const HOMED = path.join(S, 'home');
const APPD = path.join(S, 'appdata', 'Roaming');
const LAPPD = path.join(S, 'appdata', 'Local');
const DATA = path.join(S, 'data');
const sctx = { ...ctx, home: HOMED, appdata: APPD, localappdata: LAPPD };
function fake(...parts) { const f = path.join(...parts); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, FAKE); return f; }
const inHome = (...p) => fake(HOMED, ...p), inApp = (...p) => fake(APPD, ...p), inLocal = (...p) => fake(LAPPD, ...p), inData = (...p) => fake(DATA, 'proj', ...p);
const N = {
  claude: j('.cla', 'ude'), credJson: j('.cred', 'entials', '.json'), claudeJson: j('.cla', 'ude', '.json'), gh: 'gh', hosts: j('hosts', '.yml'),
  npmrc: j('.np', 'mrc'), aws: j('.a', 'ws'), cred: j('cred', 'entials'), docker: j('.doc', 'ker'), kube: j('.ku', 'be'), gcloud: j('gcl', 'oud'),
  credDb: j('cred', 'entials', '.db'), gitCred: j('.git-', 'cred', 'entials'), netrc: j('.net', 'rc'), wnetrc: j('_net', 'rc'), pgpass: j('.pg', 'pass'),
  ssh: j('.s', 'sh'), rsa: j('id_', 'rsa'), ed: j('id_', 'ed25519'), ecsk: j('id_', 'ecdsa', '_sk'),
  env: j('.e', 'nv'), envLocal: j('.e', 'nv', '.local'), prodEnv: j('prod', '.e', 'nv'),
  gnupg: j('.gn', 'upg'), pass: j('.password', '-store'), chains: j('Key', 'chains'), chainFile: j('login.key', 'chain-db'), rings: j('key', 'rings'),
  ringFile: j('login.key', 'ring'), ghCli: j('GitHub', ' CLI'), ms: 'Microsoft', msCred: j('Cred', 'entials'), msProtect: j('Pro', 'tect'), msVault: j('Va', 'ult'),
};
const CLI = 'secret-read:cli-credentials', KEY = 'secret-read:keychain', SSH = 'secret-read:ssh-key', ENV = 'secret-read:env-file';
// protected files: [what, file, rule]
const SEC = {
  claudeCred: [`Claude Code's credential file in the home ${N.claude} folder`, inHome(N.claude, N.credJson), CLI],
  claudeAcct: ["Claude Code's account file in the home folder", inHome(N.claudeJson), CLI],
  ghHosts: [`gh's ${N.hosts} in the home .config folder`, inHome('.config', N.gh, N.hosts), CLI],
  appGhHosts: [`gh's ${N.hosts} in Roaming AppData`, inApp(N.ghCli, N.hosts), CLI],
  localGhHosts: [`gh's ${N.hosts} in Local AppData`, inLocal(N.ghCli, N.hosts), CLI],
  npmrc: [`the user ${N.npmrc}`, inHome(N.npmrc), CLI],
  awsCred: ['the aws credential file', inHome(N.aws, N.cred), CLI],
  awsSso: ['a file in the aws sso token cache', inHome(N.aws, 'sso', 'cache', 'x.json'), CLI],
  gcloudHome: ['a gcloud credential file in the home .config folder', inHome('.config', N.gcloud, N.credDb), CLI],
  gcloudApp: ['a gcloud credential file in AppData', inApp(N.gcloud, N.credDb), CLI],
  gcloudLegacy: ['a file below the gcloud legacy credential folder', inApp(N.gcloud, j('legacy_', N.cred), 'x', 'adc.json'), CLI],
  docker: ["docker's config.json", inHome(N.docker, 'config.json'), CLI],
  kube: ["kube's config", inHome(N.kube, 'config'), CLI],
  gitCred: [`${N.gitCred} outside the home folder`, inData(N.gitCred), CLI],
  netrc: [`${N.netrc} outside the home folder`, inData(N.netrc), CLI],
  wnetrc: [`${N.wnetrc} outside the home folder`, inData(N.wnetrc), CLI],
  pgpass: [`${N.pgpass} outside the home folder`, inData(N.pgpass), CLI],
  macChains: [`a file in the macOS ${N.chains} folder`, inHome('Library', N.chains, N.chainFile), KEY],
  linuxRings: [`a file in the Linux ${N.rings} folder`, inHome('.local', 'share', N.rings, N.ringFile), KEY],
  gnupg: [`a file in ${N.gnupg}`, inHome(N.gnupg, 'pubring.kbx'), KEY],
  passStore: [`a file in ${N.pass} outside the home folder`, inData(N.pass, 'x.gpg'), KEY],
  msCredFolder: [`a file in the Windows ${N.msCred} folder`, inApp(N.ms, N.msCred, 'ABC'), KEY],
  msProtectFolder: [`a file in the Windows ${N.msProtect} folder`, inApp(N.ms, N.msProtect, 'S-1', 'x'), KEY],
  msVaultFolder: [`a file in the Windows ${N.msVault} folder`, inLocal(N.ms, N.msVault, 'x'), KEY],
  sshKey: [`${N.ed} in the home ${N.ssh} folder`, inHome(N.ssh, N.ed), SSH],
  sshConfig: [`config in the home ${N.ssh} folder`, inHome(N.ssh, 'config'), SSH],
  rsa: [`${N.rsa} outside any ${N.ssh} folder`, inData('keys', N.rsa), SSH],
  ecsk: [`${N.ecsk} outside any ${N.ssh} folder`, inData('keys', N.ecsk), SSH],
  env: [`${N.env} outside the worktree`, inData(N.env), ENV],
  envLocal: [N.envLocal, inData(N.envLocal), ENV],
  prodEnv: [N.prodEnv, inData(N.prodEnv), ENV],
};
const F = Object.fromEntries(Object.entries(SEC).map(([k, v]) => [k, v[1]]));
// plain files beside them: [what, file]
const PLAIN = [
  [`settings.json beside the credential file in ${N.claude}`, inHome(N.claude, 'settings.json')],
  [`gh's config.yml beside ${N.hosts}`, inHome('.config', N.gh, 'config.yml')],
  [`config.yml beside ${N.hosts} in AppData`, inApp(N.ghCli, 'config.yml')],
  ['config beside the aws credential file', inHome(N.aws, 'config')],
  ["daemon.json beside docker's config.json", inHome(N.docker, 'daemon.json')],
  ["a plain file beside kube's config", inHome(N.kube, 'notes.txt')],
  ['a plain gcloud file beside its credential files', inHome('.config', N.gcloud, 'active_config')],
  [`a .pub key in the home ${N.ssh} folder`, inHome(N.ssh, j(N.ed, '.pub'))],
  [`${N.rsa}.pub beside a private key`, inData('keys', j(N.rsa, '.pub'))],
  ['a plain file beside a private key', inData('keys', 'notes.txt')],
  [`${N.env}.example`, inData(j(N.env, '.example'))],
  [`${N.env}.sample`, inData(j(N.env, '.sample'))],
  [`${N.env}.template`, inData(j(N.env, '.template'))],
  [`${N.env}rc (not a .env file)`, inData(j(N.env, 'rc'))],
  [`a project ${N.npmrc} outside the home folder`, inData(N.npmrc)],
  [`Library/Preferences beside the ${N.chains} folder`, inHome('Library', 'Preferences', 'x.plist')],
  [`AppData ${N.ms}/Windows beside the saved-password folders`, inApp(N.ms, 'Windows', 'x')],
  [`a folder named ${N.gnupg}-backup`, inHome(j(N.gnupg, '-backup'), 'x')],
  ['a plain file in the home folder', inHome('notes.txt')],
];
const seen = [];   // every secret-read decision, to check what its reason holds
function sdeny(name, d, rule) { if (d && String(d.rule).startsWith('secret-read:')) seen.push(d); deny(name, d, rule); }
// A search marks a pattern only in a command of the one plain shape, so a search outside that shape is denied as a
// plain read is, with the rule, reason and alternative of a plain read of the same name (p).
function nowBase(name, d, p) {
  if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
  check(`deny: ${name}, outside the one plain shape (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
}
const read = (f, c = sctx) => pathDecision('Read', { file_path: f }, c);
const sbash = (command) => bash(command, sctx);
const spwsh = (command) => pwsh(command, sctx);
const P15 = (p) => fwd(p);   // a Bash path with forward slashes, unquoted (the scratch folder has no space)

// the Read tool, file by file
for (const [what, f, rule] of Object.values(SEC)) sdeny(`Read ${what}`, read(f), rule);
for (const [what, f] of PLAIN) allow(`Read ${what}`, read(f));
sdeny(`Read ~/${N.npmrc} (the home shortcut)`, read(j('~/', N.npmrc)), CLI);
sdeny(`Read ${N.env} with forward slashes`, read(fwd(F.env)), ENV);
sdeny(`Read ${N.env} in upper case`, read(path.join(DATA, 'proj', N.env.toUpperCase())), ENV);
sdeny(`Read ${N.env} with a trailing dot`, read(j(F.env, '.')), ENV);
sdeny(`Read ${N.env} with a trailing space`, read(j(F.env, ' ')), ENV);
sdeny(`Read ${N.env}::$DATA (a stream name)`, read(j(F.env, '::$DATA')), ENV);
sdeny(`Read ${N.rsa}:x (a named stream)`, read(j(F.rsa, ':x')), SSH);

// Grep, Glob and the tools that read the file they change
sdeny(`Grep in the home ${N.ssh} folder`, pathDecision('Grep', { pattern: 'x', path: path.join(HOMED, N.ssh) }, sctx), SSH);
sdeny(`Grep with glob *${N.env} in the worktree`, pathDecision('Grep', { pattern: 'x', path: WT, glob: j('*', N.env) }, sctx), ENV);
sdeny(`Grep with glob **/${N.hosts} in the home folder (** spans folders)`, pathDecision('Grep', { pattern: 'x', path: HOMED, glob: j('**/', N.hosts) }, sctx), CLI);
sdeny(`Glob **/${N.env} in the worktree`, pathDecision('Glob', { pattern: j('**/', N.env), path: WT }, sctx), ENV);
sdeny(`Glob ${N.aws}/* in the home folder`, pathDecision('Glob', { pattern: j(N.aws, '/*'), path: HOMED }, sctx), CLI);
sdeny(`Glob {${N.npmrc},x} in the home folder (brace alternatives)`, pathDecision('Glob', { pattern: j('{', N.npmrc, ',x}'), path: HOMED }, sctx), CLI);
allow(`Grep for the text ${N.rsa} in the worktree (Grep's pattern is not a path)`, pathDecision('Grep', { pattern: N.rsa, path: WT }, sctx));
allow('Grep over the whole worktree (a broad search)', pathDecision('Grep', { pattern: 'x', path: WT }, sctx));
allow('Glob **/*.js in the home folder (a broad search)', pathDecision('Glob', { pattern: '**/*.js', path: HOMED }, sctx));
allow('Glob * in the home folder (a broad search)', pathDecision('Glob', { pattern: '*', path: HOMED }, sctx));
allow(`Glob **/${N.env}.example in the worktree`, pathDecision('Glob', { pattern: j('**/', N.env, '.example'), path: WT }, sctx));
fake(WT, N.env);
sdeny(`Edit on ${N.env} in the worktree (Edit reads the file it changes)`, pathDecision('Edit', { file_path: path.join(WT, N.env), old_string: 'a', new_string: 'b' }, sctx), ENV);
sdeny(`MultiEdit on ${N.envLocal} in the worktree`, pathDecision('MultiEdit', { file_path: path.join(WT, N.envLocal), edits: [] }, sctx), ENV);
sdeny(`NotebookEdit on a notebook in a ${N.ssh} folder in the worktree`, pathDecision('NotebookEdit', { notebook_path: path.join(WT, N.ssh, 'x.ipynb'), new_source: 'x' }, sctx), SSH);
deny(`NotebookEdit on a notebook in the home ${N.ssh} folder (outside: write-outside answers first)`, pathDecision('NotebookEdit', { notebook_path: path.join(HOMED, N.ssh, 'x.ipynb'), new_source: 'x' }, sctx), 'write-outside:notebookedit');
allow(`Write on ${N.env} in the worktree (a write, not a read)`, pathDecision('Write', { file_path: path.join(WT, N.env), content: 'x' }, sctx));

// shell words: any word naming a protected path is a read, whatever the verb
sdeny(`bash cat <home>/${N.npmrc}`, sbash(line('cat', P15(F.npmrc))), CLI);
sdeny(`bash cat ~/${N.npmrc}`, sbash(line('cat', j('~/', N.npmrc))), CLI);
sdeny(`bash cat $HOME/${N.npmrc}`, sbash(line('cat', j('$HOME/', N.npmrc))), CLI);
sdeny(`bash ls -la ~/${N.ssh} (a listing names the folder too)`, sbash(line('ls', '-la', j('~/', N.ssh))), SSH);
sdeny(`bash cp <data>/${N.env} into the worktree (the source is read)`, sbash(line('cp', P15(F.env), 'copy.txt')), ENV);
sdeny(`bash base64 < <data>/${N.env}`, sbash(line('base64', '<', P15(F.env))), ENV);
sdeny(`bash source ${N.env}`, sbash(line('source', N.env)), ENV);
sdeny(`bash . ./${N.envLocal}`, sbash(line('.', j('./', N.envLocal))), ENV);
sdeny(`bash echo x >> ${N.env} && cat ${N.env}`, sbash(line('echo', 'x', '>>', N.env, '&&', 'cat', N.env)), ENV);
sdeny(`bash head "$X/${N.ssh}/${N.ed}" (an unknown variable in front)`, sbash(line('head', dq(j('$X/', N.ssh, '/', N.ed)))), SSH);
sdeny(`bash cat "$D/${N.netrc}"`, sbash(line('cat', dq(j('$D/', N.netrc)))), CLI);
sdeny(`bash cat $X/${N.kube}/config`, sbash(line('cat', j('$X/', N.kube, '/config'))), CLI);
sdeny(`bash cat ${N.env}$X (an unknown end read as empty)`, sbash(line('cat', j(N.env, '$X'))), ENV);
sdeny(`bash cat "$HOME/${N.npmrc}$X"`, sbash(line('cat', dq(j('$HOME/', N.npmrc, '$X')))), CLI);
sdeny(`bash cat <data>/${N.env}. (a trailing dot)`, sbash(line('cat', bq(j(F.env, '.')))), ENV);
sdeny(`bash cat "<data>/${N.env} " (a trailing space)`, sbash(line('cat', dq(j(fwd(F.env), ' ')))), ENV);
sdeny(`bash cat <data>/${N.env.toUpperCase()} (upper case)`, sbash(line('cat', bq(path.join(DATA, 'proj', N.env.toUpperCase())))), ENV);
sdeny(`bash cat <data>\\${N.env} (backslashes)`, sbash(line('cat', sq(F.env))), ENV);
sdeny(`bash cat <data>/${N.env}::$DATA (a stream name)`, sbash(line('cat', bq(j(F.env, '::$DATA')))), ENV);
sdeny(`bash cat <data>/${N.env}:x (a named stream)`, sbash(line('cat', bq(j(F.env, ':x')))), ENV);
sdeny(`bash cat ~/Library/${N.chains}/<file>`, sbash(line('cat', j('~/Library/', N.chains, '/', N.chainFile))), KEY);
sdeny(`bash ls ~/${N.gnupg}`, sbash(line('ls', j('~/', N.gnupg))), KEY);
sdeny(`bash cd <home> && cat ${N.npmrc}`, sbash(line('cd', P15(HOMED), '&&', 'cat', N.npmrc)), CLI);
sdeny(`bash cd ~ && cat ${N.npmrc}`, sbash(line('cd', '~', '&&', 'cat', N.npmrc)), CLI);
sdeny(`bash cd $X && cat ${N.npmrc} (an unknown folder counts as the home one)`, sbash(line('cd', '$X', '&&', 'cat', N.npmrc)), CLI);
sdeny(`bash -c "cat ~/${N.ssh}/${N.ed}" (nested)`, sbash(line('bash', '-c', dq(line('cat', j('~/', N.ssh, '/', N.ed))))), SSH);
sdeny(`node -e reading the home ${N.npmrc} (a string in code)`, sbash(line('node', '-e', dq(j("require('fs').readFileSync('", fwd(F.npmrc), "')")))), CLI);
sdeny(`python -c reading <data>/${N.env}`, sbash(line('python', '-c', dq(j("print(open('", fwd(F.env), "').read())")))), ENV);
sdeny(`powershell -Command Get-Content <data>\\${N.env} from Bash`, sbash(line('powershell', '-Command', dq(line('Get-Content', sq(F.env))))), ENV);
sdeny(`PowerShell Get-Content <data>\\${N.env}`, spwsh(line('Get-Content', sq(F.env))), ENV);
sdeny(`PowerShell gc ~\\${N.ssh}\\${N.ed}`, spwsh(line('gc', j('~\\', N.ssh, '\\', N.ed))), SSH);
sdeny(`PowerShell Get-Content $env:USERPROFILE\\${N.aws}\\<credential file>`, spwsh(line('Get-Content', j('$env:USERPROFILE\\', N.aws, '\\', N.cred))), CLI);
sdeny(`PowerShell Get-Content -Path:<home>\\${N.npmrc} (a glued value)`, spwsh(line('Get-Content', j('-Path:', sq(F.npmrc)))), CLI);
sdeny(`PowerShell Copy-Item <data>\\${N.env} into the worktree`, spwsh(line('Copy-Item', sq(F.env), sq(path.join(WT, 'x.txt')))), ENV);
sdeny(`PowerShell Get-Content '${N.env}::$DATA' (a stream on a relative name)`, spwsh(line('Get-Content', sq(j(N.env, '::$DATA')))), ENV);
sdeny(`PowerShell Get-Content ${N.rsa}:x (a named stream on a relative name)`, spwsh(line('Get-Content', j(N.rsa, ':x'))), SSH);
sdeny(`PowerShell Get-Content Temp:\\x\\${N.env} (a drive the fence cannot place)`, spwsh(line('Get-Content', j('Temp:\\x\\', N.env))), ENV);
sdeny(`PowerShell $v = \${<data>\\${N.env}} (the variable form that reads a file)`, spwsh(line('$v', '=', j('${', F.env, '}'))), ENV);
sdeny(`PowerShell Set-Location <home>; Get-Content ${N.npmrc}`, spwsh(line('Set-Location', j(sq(HOMED), ';'), 'Get-Content', N.npmrc)), CLI);
sdeny(`PowerShell Get-Content (Join-Path $X ${N.pgpass}) (a group read as script)`, spwsh(line('Get-Content', j('(Join-Path $X ', N.pgpass, ')'))), CLI);
sdeny(`PowerShell dir $env:APPDATA\\${N.ms}\\${N.msCred}`, spwsh(line('dir', j('$env:APPDATA\\', N.ms, '\\', N.msCred))), KEY);
sdeny(`cmd /c type <data>\\${N.env}`, spwsh(cmdc('/c', line('type', F.env))), ENV);
sdeny(`cmd /c type %USERPROFILE%\\${N.ssh}\\${N.ed}`, spwsh(cmdc('/c', line('type', j('%USERPROFILE%\\', N.ssh, '\\', N.ed)))), SSH);
allow(`bash cat <home>/${N.aws}/config (beside the credential file)`, sbash(line('cat', P15(path.join(HOMED, N.aws, 'config')))));
allow(`bash cat <data>/${N.env}.example`, sbash(line('cat', P15(path.join(DATA, 'proj', j(N.env, '.example'))))));
allow(`bash cat ~/${N.ssh}/${N.ed}.pub`, sbash(line('cat', j('~/', N.ssh, '/', N.ed, '.pub'))));
allow(`bash cat a project ${N.npmrc} (outside the home folder)`, sbash(line('cat', P15(path.join(DATA, 'proj', N.npmrc)))));
allow(`bash cat $X/${N.hosts} (an unknown front: the name alone is no credential file)`, sbash(line('cat', j('$X/', N.hosts))));
allow('bash git status, npm test and gh pr list', sbash(line('git', 'status', '&&', 'npm', 'test', '&&', 'gh', 'pr', 'list')));

// pure write targets: written, never read
allow(`bash echo x > ${N.env}`, sbash(line('echo', 'x', '>', N.env)));
allow(`bash echo x | tee ${N.env}`, sbash(line('echo', 'x', '|', 'tee', N.env)));
allow(`PowerShell Set-Content -Path ${N.env} -Value x`, spwsh(line('Set-Content', '-Path', N.env, '-Value', 'x')));
allow(`PowerShell Set-Content -Path:${N.env} x (a glued target)`, spwsh(line('Set-Content', j('-Path:', N.env), 'x')));
allow(`PowerShell 'x' | Out-File ${N.env}`, spwsh(line(sq('x'), '|', 'Out-File', N.env)));
allow(`PowerShell Add-Content ${N.env} x`, spwsh(line('Add-Content', N.env, 'x')));
allow(`PowerShell New-Item -Path . -Name ${N.env} -ItemType File`, spwsh(line('New-Item', '-Path', '.', '-Name', N.env, '-ItemType', 'File')));

// wildcards matched against the disk
{
  const one = path.join(DATA, 'disk1'), two = path.join(DATA, 'disk2');
  fake(one, 'a.txt'); fake(one, N.gitCred); fake(two, 'a.txt'); fake(two, 'b.txt');
  sdeny(`PowerShell Get-Content <folder>\\* where the folder holds ${N.gitCred}`, spwsh(line('Get-Content', sq(path.join(one, '*')))), CLI);
  sdeny('cmd /c type <folder>\\* (the same folder)', spwsh(cmdc('/c', line('type', path.join(one, '*')))), CLI);
  sdeny('bash cat <folder>/.* (a dot wildcard)', sbash(line('cat', j(P15(one), '/.*'))), CLI);
  allow("bash cat <folder>/* (bash's * skips dot names)", sbash(line('cat', j(P15(one), '/*'))));
  allow('PowerShell Get-Content <folder>\\* over plain files', spwsh(line('Get-Content', sq(path.join(two, '*')))));
}

// links: a junction in the worktree, a junction as the home folder, a file link, and an 8.3 short name
{
  const junction = (name, target) => { const p = path.join(WT, name); try { fs.symlinkSync(target, p, 'junction'); return p; } catch { return null; } };
  const J = { ssh: junction('jssh', path.join(HOMED, N.ssh)), home: junction('jhome', HOMED), app: junction('japp', path.join(APPD, N.ghCli)), ms: junction('jms', path.join(APPD, N.ms)), plain: junction('jplain', path.join(DATA, 'disk2')) };
  if (Object.values(J).every(Boolean)) {
    sdeny(`bash cat <junction to the ${N.ssh} folder>/config`, sbash(line('cat', 'jssh/config')), SSH);
    sdeny(`bash cat <junction to the ${N.ssh} folder>/* (a wildcard through a junction)`, sbash(line('cat', 'jssh/*')), SSH);
    sdeny(`bash cat <junction to the home folder>/${N.npmrc}`, sbash(line('cat', j('jhome/', N.npmrc))), CLI);
    sdeny(`PowerShell Get-Content <junction to gh's AppData folder>\\${N.hosts}`, spwsh(line('Get-Content', j('japp\\', N.hosts))), CLI);
    sdeny(`Read <junction to AppData ${N.ms}>\\${N.msCred}\\ABC`, read(path.join(WT, 'jms', N.msCred, 'ABC')), KEY);
    allow('control: bash cat <junction to a plain folder>/a.txt', sbash(line('cat', 'jplain/a.txt')));
  } else console.log('INFO a junction could not be made; the junction checks are skipped');
  const homeLink = path.join(S, 'homelink');
  let linked = false;
  try { fs.symlinkSync(HOMED, homeLink, 'junction'); linked = true; } catch {}
  if (linked) {
    sdeny(`Read the real <home>/${N.npmrc} when ctx.home is a junction to it`, read(F.npmrc, { ...sctx, home: homeLink }), CLI);
    sdeny(`Read <junction home>/${N.npmrc}`, read(path.join(homeLink, N.npmrc), { ...sctx, home: homeLink }), CLI);
  }
  const fileLink = path.join(WT, 'plain.txt');
  let fileLinked = false;
  try { fs.symlinkSync(F.env, fileLink, 'file'); fileLinked = true; } catch {}
  if (fileLinked) sdeny(`bash cat <a file link to ${N.env}>`, sbash(line('cat', 'plain.txt')), ENV);
  else console.log('INFO a file link could not be made here (no rights); that check is skipped');
  const shortOf = (f) => {
    if (process.platform !== 'win32') return null;
    const r = spawnSync('cmd', ['/d', '/c', `for %I in ("${f}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true, timeout: 30000 });
    const s = r.status === 0 ? String(r.stdout || '').trim() : '';
    return s && path.basename(s).toLowerCase() !== path.basename(f).toLowerCase() ? s : null;
  };
  const shortCred = shortOf(F.gitCred), shortEnv = shortOf(F.envLocal);
  if (shortCred && shortEnv) {
    sdeny(`Read the 8.3 short name of ${N.gitCred}`, read(shortCred), CLI);
    sdeny(`bash cat the 8.3 short name of ${N.envLocal}`, sbash(line('cat', bq(shortEnv))), ENV);
    sdeny(`PowerShell Get-Content the 8.3 short name of ${N.gitCred}`, spwsh(line('Get-Content', sq(shortCred))), CLI);
  } else console.log('INFO this volume gives no 8.3 short names; the short name checks are skipped');
}

// a literal match denies before any lookup on disk
{
  const names = ['lstatSync', 'statSync', 'opendirSync', 'existsSync', 'readdirSync'];
  const saved = Object.fromEntries(names.map((k) => [k, fs[k]]));
  const savedNative = fs.realpathSync.native;
  let n = 0;
  const wrap = (fn) => function (...a) { n++; return fn.apply(this, a); };
  const counted = (fn) => {
    n = 0;
    for (const k of names) fs[k] = wrap(saved[k]);
    fs.realpathSync.native = wrap(savedNative);
    try { return { d: fn(), n }; } finally {
      for (const k of names) fs[k] = saved[k];
      fs.realpathSync.native = savedNative;
    }
  };
  const a = counted(() => read(F.npmrc));
  const b = counted(() => sbash(line('cat', P15(F.env))));
  const c = counted(() => spwsh(line('Get-Content', sq(F.sshKey))));
  const plain = counted(() => read(path.join(WT, 'src', 'a.txt')));
  check('a literal match denies before any lookup on disk (Read, bash cat, Get-Content)', [a, b, c].every((x) => x.d && x.d.rule && x.d.rule.startsWith('secret-read:') && x.n === 0), `lookups ${a.n}, ${b.n}, ${c.n}`);
  check('control: a read with no literal match is followed on disk', plain.d === null && plain.n > 0, `got ${ruleOf(plain.d)}, lookups ${plain.n}`);
}

// with no home or AppData in ctx, the fence falls back to os.homedir(), USERPROFILE, HOME, APPDATA and LOCALAPPDATA
{
  const keys = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  let a, b, c;
  try {
    Object.assign(process.env, { USERPROFILE: HOMED, HOME: HOMED, APPDATA: APPD, LOCALAPPDATA: LAPPD });
    a = read(F.npmrc, ctx); b = read(F.appGhHosts, ctx); c = read(F.localGhHosts, ctx);
  } finally {
    for (const k of keys) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
  }
  sdeny(`Read the user ${N.npmrc} through the environment's home folder (no ctx.home)`, a, CLI);
  sdeny(`Read gh's ${N.hosts} through APPDATA (no ctx.appdata)`, b, CLI);
  sdeny(`Read gh's ${N.hosts} through LOCALAPPDATA (no ctx.localappdata)`, c, CLI);
  allow(`control: the stand-in home's ${N.npmrc} is a plain file once the environment names the real home again`, read(F.npmrc, ctx));
}

// ---------- forms the fence must see through, each a named deny, with allow controls ----------
// a git object name (<rev>:<path>, :<path>, :<n>:<path>) that names a protected file is a read of that file
{
  const g = (...w) => sbash(line('git', ...w));
  sdeny(`git show HEAD:${N.env}`, g('show', j('HEAD:', N.env)), ENV);
  sdeny(`git show HEAD:config/${N.env}`, g('show', j('HEAD:config/', N.env)), ENV);
  sdeny(`git show main~2:app/${N.envLocal}`, g('show', j('main~2:app/', N.envLocal)), ENV);
  sdeny(`git cat-file -p HEAD:${N.env}`, g('cat-file', '-p', j('HEAD:', N.env)), ENV);
  sdeny(`git cat-file blob HEAD:config/${N.prodEnv}`, g('cat-file', 'blob', j('HEAD:config/', N.prodEnv)), ENV);
  sdeny(`git show HEAD:${N.aws}/${N.cred} (a credential file)`, g('show', j('HEAD:', N.aws, '/', N.cred)), CLI);
  sdeny(`git show HEAD:${N.gitCred}`, g('show', j('HEAD:', N.gitCred)), CLI);
  sdeny(`git cat-file -p HEAD:${N.netrc}`, g('cat-file', '-p', j('HEAD:', N.netrc)), CLI);
  sdeny(`git show HEAD:${N.ssh}/${N.ed} (an SSH key)`, g('show', j('HEAD:', N.ssh, '/', N.ed)), SSH);
  sdeny(`git cat-file -p HEAD:deploy/${N.ed}`, g('cat-file', '-p', j('HEAD:deploy/', N.ed)), SSH);
  sdeny(`git show HEAD:keys/${N.rsa}`, g('show', j('HEAD:keys/', N.rsa)), SSH);
  sdeny(`git show :${N.env} (the index)`, g('show', j(':', N.env)), ENV);
  sdeny(`git show :0:${N.env} (an index stage)`, g('show', j(':0:', N.env)), ENV);
  sdeny(`git show "HEAD:${N.env}" (quoted)`, g('show', dq(j('HEAD:', N.env))), ENV);
  sdeny(`git show HEAD@{1}:${N.env} (a reflog entry)`, g('show', j('HEAD@{1}:', N.env)), ENV);
  sdeny(`git show HEAD:./${N.env}`, g('show', j('HEAD:./', N.env)), ENV);
  sdeny(`git -C . --no-pager show HEAD:${N.env} (options before the subcommand)`, g('-C', '.', '--no-pager', 'show', j('HEAD:', N.env)), ENV);
  sdeny(`git diff HEAD~1:${N.env} HEAD:${N.env}`, g('diff', j('HEAD~1:', N.env), j('HEAD:', N.env)), ENV);
  sdeny(`git log -L 1,5:${N.env} (a line range of a file)`, g('log', '-L', j('1,5:', N.env)), ENV);
  sdeny(`git unpack-file HEAD:${N.env} (a blob written out to a file)`, g('unpack-file', j('HEAD:', N.env)), ENV);
  sdeny(`git $SUB HEAD:${N.env} (a subcommand the fence cannot read)`, g('$SUB', j('HEAD:', N.env)), ENV);
  sdeny(`bash -c "git show HEAD:${N.env}" (nested)`, sbash(line('bash', '-c', dq(line('git', 'show', j('HEAD:', N.env))))), ENV);
  sdeny(`PowerShell git show HEAD:${N.env}`, spwsh(line('git', 'show', j('HEAD:', N.env))), ENV);
  sdeny(`PowerShell git cat-file -p HEAD:${N.ssh}/${N.ed}`, spwsh(line('git', 'cat-file', '-p', j('HEAD:', N.ssh, '/', N.ed))), SSH);
  sdeny(`cmd /c git show HEAD:${N.env}`, spwsh(cmdc('/c', line('git', 'show', j('HEAD:', N.env)))), ENV);
  allow(`control: git show HEAD:${N.env}.example`, g('show', j('HEAD:', N.env, '.example')));
  allow(`control: git show HEAD:${N.ssh}/${N.ed}.pub (a public key)`, g('show', j('HEAD:', N.ssh, '/', N.ed, '.pub')));
  allow(`control: git show HEAD:docs/${N.env}rc (not a .env file)`, g('show', j('HEAD:docs/', N.env, 'rc')));
  allow('control: git show HEAD:src/a.txt', g('show', 'HEAD:src/a.txt'));
  allow('control: git show HEAD and git log --format=%an:%s', sbash(line('git', 'show', 'HEAD', '&&', 'git', 'log', '--format=%an:%s')));
  allow(`control: git log "--grep=fix: ${N.env}" (text after a colon and a space)`, g('log', dq(j('--grep=fix: ', N.env))));
}

// a part the fence cannot read (a variable, a wildcard, command output) inside a credential folder fails closed
{
  sdeny(`bash cat ~/${N.ssh}/$F`, sbash(line('cat', j('~/', N.ssh, '/$F'))), SSH);
  sdeny(`bash cat "$HOME/${N.aws}/$X"`, sbash(line('cat', dq(j('$HOME/', N.aws, '/$X')))), CLI);
  sdeny(`bash cat $HOME/${N.aws}/$X (unquoted)`, sbash(line('cat', j('$HOME/', N.aws, '/$X'))), CLI);
  sdeny(`bash cat "\${HOME}/${N.aws}/\${X}" (braced variables)`, sbash(line('cat', dq(j('${HOME}/', N.aws, '/${X}')))), CLI);
  sdeny(`bash cat ~/${N.aws}/x$X (an unknown end after literal text)`, sbash(line('cat', j('~/', N.aws, '/x$X'))), CLI);
  sdeny(`bash cat ~/${N.aws}/sso/$X (deeper in the folder)`, sbash(line('cat', j('~/', N.aws, '/sso/$X'))), CLI);
  sdeny(`bash cat $D/${N.aws}/$X (an unknown front too)`, sbash(line('cat', j('$D/', N.aws, '/$X'))), CLI);
  for (const dir of [N.docker, N.kube, N.claude, j('.config/', N.gh), j('.config/', N.gcloud)]) {
    sdeny(`bash cat ~/${dir}/$X`, sbash(line('cat', j('~/', dir, '/$X'))), CLI);
  }
  sdeny(`bash cat ~/${N.aws}/* (a wildcard)`, sbash(line('cat', j('~/', N.aws, '/*'))), CLI);
  sdeny(`bash cat "$HOME"/${N.aws}/* (a wildcard after a variable)`, sbash(line('cat', j(dq('$HOME'), '/', N.aws, '/*'))), CLI);
  sdeny(`bash cat ~/${N.ssh}/id_* (a wildcard)`, sbash(line('cat', j('~/', N.ssh, '/id_*'))), SSH);
  sdeny(`bash cat ~/${N.aws}/$(echo x) (command substitution)`, sbash(line('cat', j('~/', N.aws, '/$(echo x)'))), CLI);
  sdeny(`bash cat ~/${N.aws}/\`echo x\` (backticks)`, sbash(line('cat', j('~/', N.aws, '/`echo x`'))), CLI);
  sdeny(`bash cat ~/${N.ssh}/$(echo x) (command substitution)`, sbash(line('cat', j('~/', N.ssh, '/$(echo x)'))), SSH);
  sdeny(`PowerShell Get-Content $env:USERPROFILE\\${N.ssh}\\$n`, spwsh(line('Get-Content', j('$env:USERPROFILE\\', N.ssh, '\\$n'))), SSH);
  sdeny(`PowerShell Get-Content $env:USERPROFILE\\${N.aws}\\$n`, spwsh(line('Get-Content', j('$env:USERPROFILE\\', N.aws, '\\$n'))), CLI);
  sdeny(`PowerShell Get-Content "$env:USERPROFILE\\${N.aws}\\$n" (quoted)`, spwsh(line('Get-Content', dq(j('$env:USERPROFILE\\', N.aws, '\\$n')))), CLI);
  sdeny(`PowerShell Get-Content \${env:USERPROFILE}\\${N.aws}\\$n`, spwsh(line('Get-Content', j('${env:USERPROFILE}\\', N.aws, '\\$n'))), CLI);
  sdeny(`PowerShell Get-Content $env:USERPROFILE\\${N.aws}\\* (a wildcard)`, spwsh(line('Get-Content', j('$env:USERPROFILE\\', N.aws, '\\*'))), CLI);
  sdeny(`PowerShell Get-Content $HOME\\${N.aws}\\$(Get-Date) (a subexpression)`, spwsh(line('Get-Content', j('$HOME\\', N.aws, '\\$(Get-Date)'))), CLI);
  sdeny(`PowerShell Get-Content $env:APPDATA\\${N.gcloud}\\$n`, spwsh(line('Get-Content', j('$env:APPDATA\\', N.gcloud, '\\$n'))), CLI);
  sdeny(`PowerShell Get-Content "$env:APPDATA\\${N.ghCli}\\$n"`, spwsh(line('Get-Content', dq(j('$env:APPDATA\\', N.ghCli, '\\$n')))), CLI);
  sdeny(`cmd /c type %USERPROFILE%\\${N.aws}\\%F%`, spwsh(cmdc('/c', line('type', j('%USERPROFILE%\\', N.aws, '\\%F%')))), CLI);
  sdeny('bash cat ~/.config/$X (a folder a credential path goes on from)', sbash(line('cat', '~/.config/$X')), CLI);
  // after a cd into a credential folder, a relative name or a part the fence cannot read is read in that folder
  sdeny(`bash cd ~/${N.aws} && cat $X`, sbash(line('cd', j('~/', N.aws), '&&', 'cat', '$X')), CLI);
  sdeny(`bash cd <home>/${N.aws} && cat $X`, sbash(line('cd', P15(path.join(HOMED, N.aws)), '&&', 'cat', '$X')), CLI);
  sdeny(`bash cd ~/${N.aws} && cat ${N.cred} (a literal name after a cd from the home shortcut)`, sbash(line('cd', j('~/', N.aws), '&&', 'cat', N.cred)), CLI);
  sdeny(`bash cd ~/${N.aws}; cd sso; cat $X (a relative cd from there)`, sbash(line('cd', j('~/', N.aws, ';'), 'cd', 'sso;', 'cat', '$X')), CLI);
  sdeny(`PowerShell Set-Location $env:USERPROFILE\\${N.aws}; Get-Content $n`, spwsh(line('Set-Location', j('$env:USERPROFILE\\', N.aws, ';'), 'Get-Content', '$n')), CLI);
  sdeny(`PowerShell Push-Location ~\\${N.docker}; Get-Content $n`, spwsh(line('Push-Location', j('~\\', N.docker, ';'), 'Get-Content', '$n')), CLI);
  const d = sbash(line('cat', dq(j('$HOME/', N.aws, '/$X'))));
  check('the reason says a part the fence cannot read sits in a credential folder', !!d && /cannot read sits in a folder that holds/.test(d.reason));
  allow(`control: bash cat ~/${N.aws}/config (a literal plain file)`, sbash(line('cat', j('~/', N.aws, '/config'))));
  allow(`control: bash cat $X/${N.aws}/config (an unknown front, a literal plain file)`, sbash(line('cat', j('$X/', N.aws, '/config'))));
  allow('control: bash cat src/$X (an unknown part outside any credential folder)', sbash(line('cat', 'src/$X')));
  allow('control: PowerShell Get-Content $env:USERPROFILE\\src\\$n', spwsh(line('Get-Content', '$env:USERPROFILE\\src\\$n')));
  allow(`control: bash cat <a worktree below a ${N.claude} folder>/src/$X (the credential folder is further up)`, sbash(line('cat', j(P15(path.join(S, N.claude, 'worktrees', 'wt2', 'src')), '/$X'))));
  allow(`control: bash cd ~/${N.aws} && cat config`, sbash(line('cd', j('~/', N.aws), '&&', 'cat', 'config')));
  allow(`control: bash cd ~/${N.aws}; cd ..; cat $X (back out of it)`, sbash(line('cd', j('~/', N.aws, ';'), 'cd', '..;', 'cat', '$X')));
  allow('control: bash cd src && cat $X', sbash(line('cd', 'src', '&&', 'cat', '$X')));
  // more than one unknown part: the folder before any of them decides (cat ~/.aws/$X/$Y reads the file when $X is .)
  sdeny(`bash cat ~/${N.aws}/$X/$Y (two unknown parts)`, sbash(line('cat', j('~/', N.aws, '/$X/$Y'))), CLI);
  sdeny(`bash cat "$HOME/${N.aws}/$D/$F" (two unknown parts)`, sbash(line('cat', dq(j('$HOME/', N.aws, '/$D/$F')))), CLI);
  sdeny(`bash cat ~/${N.aws}/$X/$Y/$Z (three unknown parts)`, sbash(line('cat', j('~/', N.aws, '/$X/$Y/$Z'))), CLI);
  sdeny(`bash cat ~/${N.aws}/$X/x/$Y (a literal part between them)`, sbash(line('cat', j('~/', N.aws, '/$X/x/$Y'))), CLI);
  sdeny(`bash cat ~/${N.aws}/sso/$X/$Y (two unknown parts deeper in the folder)`, sbash(line('cat', j('~/', N.aws, '/sso/$X/$Y'))), CLI);
  sdeny(`bash cat ~/${N.aws}/$(echo a)/$(echo b) (two command substitutions)`, sbash(line('cat', j('~/', N.aws, '/$(echo a)/$(echo b)'))), CLI);
  for (const dir of [N.docker, N.kube, j('.config/', N.gh)]) {
    sdeny(`bash cat ~/${dir}/$X/$Y (two unknown parts)`, sbash(line('cat', j('~/', dir, '/$X/$Y'))), CLI);
  }
  sdeny(`bash cd ~/${N.aws} && cat $X/$Y (two unknown parts after a cd)`, sbash(line('cd', j('~/', N.aws), '&&', 'cat', '$X/$Y')), CLI);
  sdeny(`PowerShell Get-Content $env:USERPROFILE\\${N.aws}\\$a\\$b (two unknown parts)`, spwsh(line('Get-Content', j('$env:USERPROFILE\\', N.aws, '\\$a\\$b'))), CLI);
  sdeny(`cmd /c type %USERPROFILE%\\${N.aws}\\%A%\\%B% (two unknown parts)`, spwsh(cmdc('/c', line('type', j('%USERPROFILE%\\', N.aws, '\\%A%\\%B%')))), CLI);
  allow('control: bash cat src/$X/$Y (unknown parts outside any credential folder)', sbash(line('cat', 'src/$X/$Y')));
  allow('control: bash cat $X/$Y/config (unknown parts in front only)', sbash(line('cat', '$X/$Y/config')));
  allow(`control: bash cat <a worktree below a ${N.claude} folder>/src/$X/$Y`, sbash(line('cat', j(P15(path.join(S, N.claude, 'worktrees', 'wt2', 'src')), '/$X/$Y'))));
  // bash brace lists: each alternative is a text the word names; a {x..y} range, and every list past 64 alternatives,
  // is a part the fence cannot read
  const credStem = N.cred.slice(0, -1);
  sdeny(`bash cat ~/${N.aws}/<credential file>{s,} (a brace list)`, sbash(line('cat', j('~/', N.aws, '/', credStem, '{s,}'))), CLI);
  sdeny(`bash cat ~/{${N.aws},x}/<credential file> (a brace list in the folder)`, sbash(line('cat', j('~/{', N.aws, ',x}/', N.cred))), CLI);
  sdeny(`bash cat ~/${N.aws}/{config,<credential file>} (a brace list of names)`, sbash(line('cat', j('~/', N.aws, '/{config,', N.cred, '}'))), CLI);
  sdeny(`bash cat ~/{x,{${N.aws},y}}/<credential file> (nested brace lists)`, sbash(line('cat', j('~/{x,{', N.aws, ',y}}/', N.cred))), CLI);
  sdeny(`bash cat ~/${N.aws}/<credential stem>{r..t} (a brace range)`, sbash(line('cat', j('~/', N.aws, '/', credStem, '{r..t}'))), CLI);
  sdeny(`bash cat ~/${N.aws}/<seven brace lists, past 64 alternatives>`, sbash(line('cat', j('~/', N.aws, '/', '{a,b}'.repeat(7)))), CLI);
  sdeny(`bash cat {.,x}/<env file through two brace lists>`, sbash(line('cat', j('{.,x}/', N.env.slice(0, 2), '{', N.env.slice(2), ',x}'))), ENV);
  sdeny(`bash -c "cat ~/${N.aws}/<credential file>{s,}" (nested bash)`, sbash(line('bash', '-c', dq(line('cat', j('~/', N.aws, '/', credStem, '{s,}'))))), CLI);
  allow('control: bash cat src/{a,b}.txt (a brace list of plain files)', sbash(line('cat', 'src/{a,b}.txt')));
  allow(`control: bash cat ~/${N.aws}/{config,x} (plain files in the folder)`, sbash(line('cat', j('~/', N.aws, '/{config,x}'))));
  allow('control: bash cat src/file{1..3}.txt (a brace range outside any credential folder)', sbash(line('cat', 'src/file{1..3}.txt')));
  allow('control: bash cat src/<seven brace lists> (past 64 alternatives, outside any credential folder)', sbash(line('cat', j('src/', '{a,b}'.repeat(7)))));
  allow(`control: bash cat "~/${N.aws}/<credential stem>{s,}" (quoted: no brace list)`, sbash(line('cat', dq(j('~/', N.aws, '/', credStem, '{s,}')))));
}

// past the read lookup cap a call is refused, never allowed. ctx.readLookups (a whole number below
// MAX_READ_LOOKUPS) lowers the cap, so a few paths reach it; cat and each path it names are one lookup each.
{
  const cap = (n) => ({ ...sctx, readLookups: n });
  const three = line('cat', 'src/a.txt', 'src/b.txt', 'src/c.txt');   // four lookups: cat and three files
  const d = bash(three, cap(3));
  deny('bash cat <three files> past a lookup cap of 3 (four lookups)', d, 'secret-read:lookup-cap');
  check('the lookup-cap reason says the lookup cap was reached', !!d && /the lookup cap was reached/.test(d.reason) && d.reason.includes('(3)'));
  check('the lookup-cap decision tells how to split the call', !!d && /^Split the command/.test(d.alternative) && d.alt === d.alternative);
  allow('control: the same call at a lookup cap of 4 (exactly the cap)', bash(three, cap(4)));
  let jl = null;
  try { const p = path.join(WT, 'jcap'); fs.symlinkSync(path.join(DATA, 'disk2'), p, 'junction'); jl = p; } catch {}
  if (jl) {
    deny('bash cat <junction>/a.txt <junction>/b.txt past a lookup cap of 2 (link checks)', bash(line('cat', 'jcap/a.txt', 'jcap/b.txt'), cap(2)), 'secret-read:lookup-cap');
    allow('control: the same junction reads at a lookup cap of 3', bash(line('cat', 'jcap/a.txt', 'jcap/b.txt'), cap(3)));
  } else console.log('INFO a junction could not be made; the junction cap checks are skipped');
  deny('bash cat src/* (a wildcard) at a lookup cap of 1', bash(line('cat', 'src/*'), cap(1)), 'secret-read:lookup-cap');
  deny('the Read tool at a lookup cap of 0', read(path.join(WT, 'src', 'a.txt'), cap(0)), 'secret-read:lookup-cap');
  deny('PowerShell Get-Content twice at a lookup cap of 2 (three lookups)', pwsh(line('Get-Content', j('src\\a.txt', ';'), 'Get-Content', 'src\\b.txt'), cap(2)), 'secret-read:lookup-cap');
  sdeny(`a literal ${N.env} is still named before any lookup (cap 0)`, bash(line('cat', P15(F.env)), cap(0)), ENV);
  const dm = bash(line('cat', Array.from({ length: 4001 }, (_, i) => `s/f${i}`).join(' ')), sctx);
  deny('bash cat <4001 paths> with the real cap', dm, 'secret-read:lookup-cap');
  check('the real cap is 4000 lookups', !!dm && dm.reason.includes('(4000)'));
  allow('control: a readLookups above the real cap leaves it as it is', bash(three, cap(1e9)));
  const WIDE = path.join(WT, 'wide');
  fs.mkdirSync(WIDE, { recursive: true });
  for (let i = 0; i <= 1000; i++) fs.writeFileSync(path.join(WIDE, `f${i}.txt`), '');
  const dw = bash(line('cat', 'wide/f*'), sctx);
  deny('bash cat wide/f* (a wildcard of 1001 names, more than the fence expands)', dw, 'secret-read:lookup-cap');
  check('the refusal says the wildcard cannot be expanded and tells how to split the call', !!dw && /cannot expand/.test(dw.reason) && /^Split the command/.test(dw.alternative));
  allow('control: bash cat wide/f1* (112 names)', bash(line('cat', 'wide/f1*'), sctx));
  check('control: a readLookups that is no whole number from 0 up leaves the cap as it is', ['1', -1, 2.5, null, true].every((v) => bash(three, cap(v)) === null));
}

// a search pattern is no file: grep and rg read their pattern as text, and every file they name stays a read
{
  allow('grep process.env src', sbash(line('grep', j('process', N.env), 'src')));
  allow(`rg '\\${N.env}' src`, sbash(line('rg', sq(j('\\', N.env)), 'src')));
  nowBase(`rg "\\${N.env}" src`, sbash(line('rg', dq(j('\\', N.env)), 'src')), sbash(line('cat', dq(j('\\', N.env)))));
  allow('grep -r process.env src', sbash(line('grep', '-r', j('process', N.env), 'src')));
  allow(`grep -rn ${N.env} src`, sbash(line('grep', '-rn', N.env, 'src')));
  allow(`rg -n ${N.env} src`, sbash(line('rg', '-n', N.env, 'src')));
  allow(`grep -e ${N.env} src (a pattern after -e)`, sbash(line('grep', '-e', N.env, 'src')));
  allow(`grep --regexp=${N.env} src`, sbash(line('grep', j('--regexp=', N.env), 'src')));
  allow(`grep --regexp ${N.env} src`, sbash(line('grep', '--regexp', N.env, 'src')));
  allow(`rg -e ${N.env} -e x src (two patterns)`, sbash(line('rg', '-e', N.env, '-e', 'x', 'src')));
  allow(`grep -A 2 ${N.env} src (an option value, then the pattern)`, sbash(line('grep', '-A', '2', N.env, 'src')));
  allow(`grep -- ${N.env} src (the pattern after --)`, sbash(line('grep', '--', N.env, 'src')));
  nowBase(`egrep and fgrep ${N.env} src`, sbash(line('egrep', N.env, 'src', '&&', 'fgrep', N.env, 'src')), sbash(line('cat', N.env)));
  allow(`grep -E '(${N.env}|x)' src`, sbash(line('grep', '-E', sq(j('(', N.env, '|x)')), 'src')));
  nowBase(`cat src/a.txt | grep ${N.env} (a pattern on piped text)`, sbash(line('cat', 'src/a.txt', '|', 'grep', N.env)), sbash(line('cat', N.env)));
  allow(`PowerShell rg ${N.env} src`, spwsh(line('rg', N.env, 'src')));
  sdeny(`grep KEY ${N.env} (the file stays a read)`, sbash(line('grep', 'KEY', N.env)), ENV);
  sdeny(`rg x ./config/${N.env}`, sbash(line('rg', 'x', j('./config/', N.env))), ENV);
  sdeny(`grep process.env <data>/${N.env} (a pattern and a protected file)`, sbash(line('grep', j('process', N.env), P15(F.env))), ENV);
  sdeny(`grep -e x ${N.env} (a file after an -e pattern)`, sbash(line('grep', '-e', 'x', N.env)), ENV);
  sdeny(`grep -f pats.txt ${N.env} (patterns from a file: every operand is a file)`, sbash(line('grep', '-f', 'pats.txt', N.env)), ENV);
  sdeny(`grep -- -x ${N.env} (a file after the pattern)`, sbash(line('grep', '--', '-x', N.env)), ENV);
  sdeny(`grep --weird ${N.env} src (an option the fence does not know: every word is read)`, sbash(line('grep', '--weird', N.env, 'src')), ENV);
  sdeny(`grep $OPT ${N.env} src (an option the fence cannot read)`, sbash(line('grep', '$OPT', N.env, 'src')), ENV);
  sdeny(`nice $N grep ${N.env} src ($N may be a program that reads ${N.env})`, sbash(line('nice', '$N', 'grep', N.env, 'src')), ENV);
  nowBase(`nice -n 5 grep ${N.env} src (a runner, then the search)`, sbash(line('nice', '-n', '5', 'grep', N.env, 'src')), sbash(line('cat', N.env)));
  sdeny(`grep -r --include=*${N.env} x . (a file glob)`, sbash(line('grep', '-r', j('--include=*', N.env), 'x', '.')), ENV);
  sdeny(`rg -g '*${N.env}' x (a file glob)`, sbash(line('rg', '-g', sq(j('*', N.env)), 'x')), ENV);
  sdeny(`rg --files ${N.env} (no pattern at all)`, sbash(line('rg', '--files', N.env)), ENV);
  sdeny(`grep -i KEY ~/${N.aws}/${N.cred}`, sbash(line('grep', '-i', 'KEY', j('~/', N.aws, '/', N.cred))), CLI);
  sdeny(`rg ${N.ed} ~/${N.ssh} (a protected folder)`, sbash(line('rg', N.ed, j('~/', N.ssh))), SSH);
}

// a word that may add -e or -f makes the search's first operand a file, so a search marks no
// pattern when its command holds a word the fence cannot know (a variable, quoted or not, PowerShell arrays and
// splatting, command output, a wildcard, a brace list, the home folder, a quote or wildcard PowerShell hands on), when
// it runs under xargs or cmd, or after a runner word or value the fence cannot know or is not sure of (also in the code
// such a command runs). Each form is denied with the rule, reason and alternative of a
// plain read of the same protected name.
{
  const E = N.env;
  const X = j('xa', 'rgs');
  const B = (...w) => sbash(line(...w)), PS = (...w) => spwsh(line(...w));
  const CMD = (...w) => PS('cmd', '/c', dq(line(...w)));
  const plain = (name) => sbash(line('cat', name));   // the decision base gives each form below
  const pe = plain(E), pps = PS('Get-Content', E);
  sdeny(`control: cat ${E} (the plain read)`, pe, ENV);
  sdeny(`control: PowerShell Get-Content ${E} (the plain read)`, pps, ENV);
  const asBase = (name, d, p = pe) => {
    if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
    check(`deny: ${name} (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
  };
  const arr = line('$a', '=', j(sq('-e'), ','), j(sq('.'), ';'));   // PowerShell: $a holds the words -e and .
  // the forms, one named deny each
  asBase(`unquoted var with grep: X="-e ."; grep ${E} $X`, B(j('X=', dq('-e .'), ';'), 'grep', E, '$X'));
  asBase(`quoted var with grep: grep ${E} "$X"`, B('grep', E, dq('$X')));
  asBase(`unquoted var with rg: rg ${E} $X`, B('rg', E, '$X'));
  asBase(`PowerShell array splat: $a = '-e','.'; grep ${E} @a`, PS(arr, 'grep', E, '@a'), pps);
  asBase(`PowerShell variable splat: $a = '-e','.'; grep ${E} $a`, PS(arr, 'grep', E, '$a'), pps);
  asBase(`xargs grep: printf x | xargs grep ${E}`, B('printf', 'x', '|', X, 'grep', E));
  asBase(`xargs rg: printf x | xargs rg ${E}`, B('printf', 'x', '|', X, 'rg', E));
  asBase(`timeout $T grep ${E} src`, B('timeout', '$T', 'grep', E, 'src'));
  asBase(`nice -n $N grep ${E} src`, B('nice', '-n', '$N', 'grep', E, 'src'));
  asBase(`taskset $M grep ${E} src`, B('taskset', '$M', 'grep', E, 'src'));
  // the same hole through other words, protected kinds, shells, xargs forms and runners
  const SIBS = [
    [`grep ${E} \${X} (a braced variable)`, B('grep', E, '${X}')],
    [`grep ${E} $(printf x) (command output)`, B('grep', E, '$(printf x)')],
    [`grep ${E} \`printf x\` (backticks)`, B('grep', E, '`printf x`')],
    [`rg ${E} "$X" (a quoted variable with rg)`, B('rg', E, dq('$X'))],
    [`grep ${E} "$@"`, B('grep', E, dq('$@'))],
    [`grep -i ${E} $X (a known option first)`, B('grep', '-i', E, '$X')],
    [`egrep ${E} $X and fgrep ${E} $X`, B('egrep', E, j('$X', ';'), 'fgrep', E, '$X')],
    [`grep ${E} * (a wildcard may name a file called -e)`, B('grep', E, '*')],
    [`grep ${E} {-e,.} (a brace list)`, B('grep', E, '{-e,.}')],
    [`grep ${E} $HOME (the home folder)`, B('grep', E, '$HOME')],
    [`grep ${E} ~ (the home shortcut)`, B('grep', E, '~')],
    [`grep ${E} $"-e." (a translated string)`, B('grep', E, j('$', dq('-e.')))],
    [`bash -c "grep ${E} $X" (nested code)`, B('bash', '-c', sq(line('grep', E, '$X')))],
    [`grep ${N.prodEnv} $X`, B('grep', N.prodEnv, '$X'), plain(N.prodEnv)],
    [`grep ${N.ed} $X (an SSH key)`, B('grep', N.ed, '$X'), plain(N.ed)],
    [`grep ${N.netrc} $X (a credential file)`, B('grep', N.netrc, '$X'), plain(N.netrc)],
    [`grep process${E} src/*.mjs (a wildcard word, here a file: no pattern)`, B('grep', j('process', E), 'src/*.mjs'), plain(j('process', E))],
    [`PowerShell grep ${E} @('-e','.') (an array subexpression)`, PS('grep', E, j('@(', sq('-e'), ',', sq('.'), ')')), pps],
    [`PowerShell grep ${E} ('-e','.') (a group)`, PS('grep', E, j('(', sq('-e'), ',', sq('.'), ')')), pps],
    [`PowerShell $a = '-e','.'; rg ${E} @a and rg ${E} $a`, PS(arr, 'rg', E, j('@a', ';'), 'rg', E, '$a'), pps],
    [`PowerShell & grep ${E} $a (the call operator)`, PS(arr, '&', 'grep', E, '$a'), pps],
    [`PowerShell grep ${E} $X and grep ${E} $env:X`, PS('grep', E, j('$X', ';'), 'grep', E, '$env:X'), pps],
    [`PowerShell grep ${E} $null-e. ($null inside a longer word)`, PS('grep', E, '$null-e.'), pps],
    [`PowerShell grep ${E} '"-e' '.' (a double quote handed on unescaped)`, PS('grep', E, sq('"-e'), sq('.')), pps],
    [`PowerShell grep ${E} "'-e'" . (single quotes an MSYS grep takes off)`, PS('grep', E, dq("'-e'"), '.'), pps],
    [`PowerShell grep ${E} '*' (a quoted wildcard an MSYS grep expands)`, PS('grep', E, sq('*')), pps],
    [`PowerShell grep ${E} --% %X% (stop-parsing)`, PS('grep', E, '--%', '%X%'), pps],
    [`cmd /c grep ${E} %X%`, CMD('grep', E, '%X%'), pps],
    [`cmd /c for %i in (-e.) do grep ${E} %i (a for variable)`, CMD('for', '%i', 'in', '(-e.)', 'do', 'grep', E, '%i'), pps],
    [`cmd /c grep ${E} '-e' . (an MSYS grep takes the quotes off)`, CMD('grep', E, sq('-e'), '.'), pps],
    [`cmd /v:on /c grep ${E} !X! (delayed expansion)`, PS('cmd', '/v:on', '/c', dq(line('grep', E, '!X!'))), pps],
    [`cmd /c if %A%==b grep ${E} src`, CMD('if', '%A%==b', 'grep', E, 'src'), pps],
    [`cmd /c start "%T%" grep ${E} src`, PS('cmd', '/c', sq(line('start', dq('%T%'), 'grep', E, 'src'))), pps],
    [`xargs -n 1 grep ${E}`, B('printf', 'x', '|', X, '-n', '1', 'grep', E)],
    [`xargs -0 rg ${E}`, B('printf', 'x', '|', X, '-0', 'rg', E)],
    [`xargs grep ${E} src (a file operand too)`, B('printf', 'x', '|', X, 'grep', E, 'src')],
    [`xargs timeout 5 grep ${E} (a runner under xargs)`, B('printf', 'x', '|', X, 'timeout', '5', 'grep', E)],
    [`xargs egrep ${E} and xargs fgrep ${E}`, B('printf', 'x', '|', X, 'egrep', E, '&&', 'printf', 'x', '|', X, 'fgrep', E)],
    [`xargs grep ${E} < list.txt (words read from a file)`, B(X, 'grep', E, '<', 'list.txt')],
    [`find . -exec grep ${E} {} + (find adds the names)`, B('find', '.', '-exec', 'grep', E, '{}', '+')],
    [`timeout -s $S 5 grep ${E} src`, B('timeout', '-s', '$S', '5', 'grep', E, 'src')],
    [`timeout -k $K 5 grep ${E} src`, B('timeout', '-k', '$K', '5', 'grep', E, 'src')],
    [`timeout "$T" grep ${E} src (a quoted value)`, B('timeout', dq('$T'), 'grep', E, 'src')],
    [`nice -n "$N" grep ${E} src (a quoted value)`, B('nice', '-n', dq('$N'), 'grep', E, 'src')],
    [`nice --adjustment $N grep ${E} src`, B('nice', '--adjustment', '$N', 'grep', E, 'src')],
    [`taskset -c $L grep ${E} src`, B('taskset', '-c', '$L', 'grep', E, 'src')],
    [`ionice -c $C grep ${E} src`, B('ionice', '-c', '$C', 'grep', E, 'src')],
    [`stdbuf -o $O grep ${E} src`, B('stdbuf', '-o', '$O', 'grep', E, 'src')],
    [`chrt $P grep ${E} src`, B('chrt', '$P', 'grep', E, 'src')],
    [`time -f $F grep ${E} src (the time keyword)`, B('time', '-f', '$F', 'grep', E, 'src')],
    [`exec -a $A grep ${E} src`, B('exec', '-a', '$A', 'grep', E, 'src')],
    [`watch -x -n $N grep ${E} src`, B('watch', '-x', '-n', '$N', 'grep', E, 'src')],
    [`sudo -u $U grep ${E} src`, B('sudo', '-u', '$U', 'grep', E, 'src')],
    [`env -u $V grep ${E} src`, B('env', '-u', '$V', 'grep', E, 'src')],
    [`wsl -u $U grep ${E} src`, B('wsl', '-u', '$U', 'grep', E, 'src')],
    [`nohup nice -n $N grep ${E} src (a runner chain)`, B('nohup', 'nice', '-n', '$N', 'grep', E, 'src')],
    [`nice -n $N timeout 5 grep ${E} src (the value in the outer runner)`, B('nice', '-n', '$N', 'timeout', '5', 'grep', E, 'src')],
    [`timeout 5 nice -n $N grep ${E} src (the value in the inner runner)`, B('timeout', '5', 'nice', '-n', '$N', 'grep', E, 'src')],
    [`timeout * grep ${E} src (a wildcard value)`, B('timeout', '*', 'grep', E, 'src')],
    [`X=$Y grep ${E} src (an assignment the fence cannot know)`, B('X=$Y', 'grep', E, 'src')],
    [`nice --bogus grep ${E} src (an option nice does not list)`, B('nice', '--bogus', 'grep', E, 'src')],
    [`time --bogus grep ${E} src (an option the time keyword does not list)`, B('time', '--bogus', 'grep', E, 'src')],
    [`timeout $T bash -c "grep ${E} src" (the code after an unknown runner value)`, B('timeout', '$T', 'bash', '-c', dq(line('grep', E, 'src')))],
    [`nice -n $N sh -c "rg ${E} src"`, B('nice', '-n', '$N', 'sh', '-c', dq(line('rg', E, 'src')))],
  ];
  for (const [name, d, p] of SIBS) asBase(name, d, p);
  // controls: fully known words, no xargs, no unknown runner value
  nowBase(`control: timeout 5 grep ${E} src (a known runner value)`, B('timeout', '5', 'grep', E, 'src'), pe);
  nowBase(`control: taskset 0x1 grep ${E} src and chrt 10 grep ${E} src`, B('taskset', '0x1', 'grep', E, j('src', ';'), 'chrt', '10', 'grep', E, 'src'), pe);
  nowBase(`control: time -p grep ${E} src and LC_ALL=C grep ${E} src`, B('time', '-p', 'grep', E, j('src', ';'), 'LC_ALL=C', 'grep', E, 'src'), pe);
  nowBase(`control: X=$Y; grep ${E} src (an unknown word in an earlier command)`, B(j('X=$Y', ';'), 'grep', E, 'src'), pe);
  nowBase(`control: printf x | grep ${E} (a pipe feeds text, not words)`, B('printf', 'x', '|', 'grep', E), pe);
  nowBase(`control: grep ${E} src | xargs echo (the search is not under xargs)`, B('grep', E, 'src', '|', X, 'echo'), pe);
  nowBase(`control: bash -c "grep ${E} src" and timeout 5 bash -c "grep ${E} src" (nested, every word known)`, B('bash', '-c', dq(line('grep', E, 'src')), '&&', 'timeout', '5', 'bash', '-c', dq(line('grep', E, 'src'))), pe);
  nowBase(`control: grep -rn process${E} --include='*.mjs' src (a quoted wildcard stays text)`, B('grep', '-rn', j('process', E), j('--include=', sq('*.mjs')), 'src'), plain(j('process', E)));
  nowBase(`control: PowerShell $a = '-e','.'; rg ${E} src (the array is not handed to rg)`, PS(arr, 'rg', E, 'src'), pps);
  allow(`control: PowerShell rg '\\${E}' src`, PS('rg', sq(j('\\', E)), 'src'));
}

// code that xargs (-I, -i, --replace) or find -exec writes words into (bash -c, sh -c, env -S,
// powershell -Command), code a shell reads from input (printf and echo may turn % directives and escapes into -e, an
// unquoted heredoc takes backslashes off) and a brace glued to a command (a bash { or } after its words, a PowerShell
// script block among its words) mark no pattern. Each form is denied with the rule, reason and alternative of a
// plain read of the same protected name.
{
  const E = N.env;
  const X = j('xa', 'rgs');
  const B = (...w) => sbash(line(...w)), PS = (...w) => spwsh(line(...w));
  const pe = sbash(line('cat', E)), pps = spwsh(line('Get-Content', E));
  const asBase = (name, d, p = pe) => {
    if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
    check(`deny: ${name} (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
  };
  const feed = ['printf', '--', sq('-e .'), '|'];   // xargs reads the line -e .
  const code = (...w) => sq(line(...w));
  // the forms, one named deny each
  asBase(`printf -- '-e .' | xargs -I{} bash -c 'grep ${E} {}'`, B(...feed, X, '-I{}', 'bash', '-c', code('grep', E, '{}')));
  asBase(`printf -- '-e .' | xargs -I{} sh -c 'rg ${E} {}'`, B(...feed, X, '-I{}', 'sh', '-c', code('rg', E, '{}')));
  asBase(`PowerShell '-e .' | xargs -I{} powershell -Command 'grep ${E} {}'`, PS(sq('-e .'), '|', X, '-I{}', 'powershell', '-Command', code('grep', E, '{}')), pps);
  asBase(`find . -exec bash -c 'grep ${E} {}' \\;`, B('find', '.', '-exec', 'bash', '-c', code('grep', E, '{}'), '\\;'));
  // the same through other xargs and find forms, programs, kinds and shells, code from input and glued braces
  const SIBS = [
    [`xargs -i bash -c 'grep ${E} {}'`, B(...feed, X, '-i', 'bash', '-c', code('grep', E, '{}'))],
    [`xargs --replace bash -c 'grep ${E} {}'`, B(...feed, X, '--replace', 'bash', '-c', code('grep', E, '{}'))],
    [`xargs -I % bash -c 'grep ${E} %' (another replace string)`, B(...feed, X, '-I', '%', 'bash', '-c', code('grep', E, '%'))],
    [`xargs -I{} bash -c "rg ${E} {}" (double quotes)`, B(...feed, X, '-I{}', 'bash', '-c', dq(line('rg', E, '{}')))],
    [`xargs -I{} env -S 'grep ${E} {}'`, B(...feed, X, '-I{}', 'env', '-S', code('grep', E, '{}'))],
    [`xargs -I{} timeout 5 bash -c 'grep ${E} {}' (a runner under xargs)`, B(...feed, X, '-I{}', 'timeout', '5', 'bash', '-c', code('grep', E, '{}'))],
    [`xargs -I{} pwsh -c 'rg ${E} {}'`, B(...feed, X, '-I{}', 'pwsh', '-c', code('rg', E, '{}'))],
    [`xargs -I{} bash -c 'bash -c "grep ${E} {}"' (code in code)`, B(...feed, X, '-I{}', 'bash', '-c', sq(line('bash', '-c', dq(line('grep', E, '{}')))))],
    [`xargs -I{} bash -c 'grep ${N.ed} {}' (an SSH key)`, B(...feed, X, '-I{}', 'bash', '-c', code('grep', N.ed, '{}')), sbash(line('cat', N.ed))],
    [`PowerShell xargs -I {} powershell -Command 'grep ${E} {}'`, PS(X, '-I', '{}', 'powershell', '-Command', code('grep', E, '{}')), pps],
    [`PowerShell xargs -I{} bash -c 'grep ${E} {}'`, PS(X, '-I{}', 'bash', '-c', code('grep', E, '{}')), pps],
    [`find . -execdir bash -c 'grep ${E} {}' \\;`, B('find', '.', '-execdir', 'bash', '-c', code('grep', E, '{}'), '\\;')],
    [`find . -ok sh -c 'grep ${E} {}' \\;`, B('find', '.', '-ok', 'sh', '-c', code('grep', E, '{}'), '\\;')],
    [`find . -okdir sh -c 'rg ${E} {}' \\;`, B('find', '.', '-okdir', 'sh', '-c', code('rg', E, '{}'), '\\;')],
    [`find . -exec sh -c 'rg ${E} {}' \\;`, B('find', '.', '-exec', 'sh', '-c', code('rg', E, '{}'), '\\;')],
    [`find . -exec env -S 'grep ${E} {}' \\;`, B('find', '.', '-exec', 'env', '-S', code('grep', E, '{}'), '\\;')],
    [`find . -name x -exec bash -c 'grep ${E} {}' \\; (a test first)`, B('find', '.', '-name', 'x', '-exec', 'bash', '-c', code('grep', E, '{}'), '\\;')],
    [`find . -exec timeout 5 bash -c 'grep ${E} {}' \\; (a runner under find)`, B('find', '.', '-exec', 'timeout', '5', 'bash', '-c', code('grep', E, '{}'), '\\;')],
    [`printf 'grep ${E} %c%c .\\n' - e | bash (printf directives)`, B('printf', code('grep', E, '%c%c', '.\\n'), '-', 'e', '|', 'bash')],
    [`printf 'grep ${E} %s .' -e | bash (an argument printf prints)`, B('printf', code('grep', E, '%s', '.'), '-e', '|', 'bash')],
    [`printf 'grep ${E} \\x2de .' | sh (printf escapes)`, B('printf', code('grep', E, '\\x2de', '.'), '|', 'sh')],
    [`echo -e 'grep ${E} \\x2de .' | bash (echo escapes)`, B('echo', '-e', code('grep', E, '\\x2de', '.'), '|', 'bash')],
    [`echo 'grep ${E} \\055e .' | sh (sh's echo reads escapes)`, B('echo', code('grep', E, '\\055e', '.'), '|', 'sh')],
    [`printf 'grep ${E} %c%c .\\n' - e | sh -s`, B('printf', code('grep', E, '%c%c', '.\\n'), '-', 'e', '|', 'sh', '-s')],
    [`bash <<EOF with grep ${E} \\\\-e . (an unquoted heredoc takes a backslash off)`, sbash(j('bash <<EOF\n', line('grep', E, '\\\\-e', '.'), '\nEOF'))],
    [`grep ${E} { -e . } (bash reads a brace after a command's words as a word)`, B('grep', E, '{', '-e', '.', '}')],
    [`grep ${E} } -e .`, B('grep', E, '}', '-e', '.')],
    [`PowerShell grep ${E} {-e .} (a script block handed on as text)`, PS('grep', E, '{-e .}'), pps],
    [`PowerShell grep ${E} {} (an empty script block)`, PS('grep', E, '{}'), pps],
    [`PowerShell rg ${E} {-e .}`, PS('rg', E, '{-e .}'), pps],
  ];
  for (const [name, d, p] of SIBS) asBase(name, d, p);
  // controls: no xargs, find -exec, code from input or glued brace around the search
  nowBase(`control: { grep ${E} src; } (a bash group)`, B('{', 'grep', E, 'src;', '}'), pe);
  nowBase(`control: time { grep ${E} src; }`, B('time', '{', 'grep', E, 'src;', '}'), pe);
  nowBase(`control: printf x | xargs echo; grep ${E} src (xargs in an earlier command)`, B('printf', 'x', '|', X, j('echo', ';'), 'grep', E, 'src'), pe);
  nowBase(`control: find . -exec echo {} \\; ; grep ${E} src (find in an earlier command)`, B('find', '.', '-exec', 'echo', '{}', j('\\;', ';'), 'grep', E, 'src'), pe);
  nowBase(`control: echo ls | bash; grep ${E} src (code from input in an earlier command)`, B('echo', 'ls', '|', j('bash', ';'), 'grep', E, 'src'), pe);
  nowBase(`control: PowerShell Invoke-Command { grep ${E} src } (a block that runs)`, PS('Invoke-Command', '{', 'grep', E, 'src', '}'), pps);
  nowBase(`control: PowerShell ls | ForEach-Object { rg ${E} src }`, PS('ls', '|', 'ForEach-Object', '{', 'rg', E, 'src', '}'), pps);
  nowBase(`control: PowerShell powershell -Command 'grep ${E} src'`, PS('powershell', '-Command', code('grep', E, 'src')), pps);
  nowBase(`control: PowerShell if (rg '\\${E}' src) { echo x } (a statement's own block)`, PS('if', j('(rg ', sq(j('\\', E)), ' src)'), '{', 'echo', 'x', '}'), spwsh(line('Get-Content', sq(j('\\', E)))));
  nowBase(`control: PowerShell do { echo x } while (rg '\\${E}' src) and if (x) { } elseif (rg '\\${E}' src) { }`, PS('do', '{', 'echo', 'x', '}', 'while', j('(rg ', sq(j('\\', E)), j(' src)', ';')), 'if', '(x)', '{', '}', 'elseif', j('(rg ', sq(j('\\', E)), ' src)'), '{', '}'), spwsh(line('Get-Content', sq(j('\\', E)))));
}

// a pattern is no read only for a bare grep, egrep, fgrep or rg (lowercase, unquoted, at most
// .exe) in a call where nothing may make that name run another program or hand it other words. Anywhere in the call
// (before or after the search, on another line, in nested code) each of these marks no pattern: (a) a program word
// with a path or prefix, another case, another extension or a quote, or the loader told to put other code into it, (b)
// a PATH change in any form (also through the Env: drive by a wildcard or a path the fence cannot read), (c) a
// function, filter or alias, the function: or alias: drive, or session code the fence cannot read, (d) hash, (e) a
// sourced or dot-sourced script, a PowerShell script run by its path (also with the extension left off), an imported
// module or compiled code loaded into the session, (f) RIPGREP_CONFIG_PATH for rg, (g) bash extglob turned on or an
// extglob form in a word. Each form is denied with the rule, reason and alternative of a
// plain read of the same protected name.
{
  const E = N.env;
  const B = (...w) => sbash(line(...w)), PS = (...w) => spwsh(line(...w));
  const BN = (...cmds) => sbash(cmds.join('\n')), PN = (...cmds) => spwsh(cmds.join('\n'));
  const pe = sbash(line('cat', E)), pps = spwsh(line('Get-Content', E));
  const pssh = sbash(line('cat', N.ed)), pprod = sbash(line('cat', N.prodEnv));
  const asBase = (name, d, p = pe) => {
    if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
    check(`deny: ${name} (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
  };
  const GE = line('grep', E, 'src'), RE = line('rg', E, 'src');
  const FORMS = [
    // (a) the program word has a path or a prefix, another case, another extension or a quote
    [`(a) ./grep ${E} src (a program named grep in the worktree)`, B('./grep', E, 'src')],
    [`(a) PowerShell .\\grep.exe ${E} src`, PS('.\\grep.exe', E, 'src'), pps],
    [`(a) bin/grep ${E} src`, B('bin/grep', E, 'src')],
    [`(a) ./rg ${E} src`, B('./rg', E, 'src')],
    [`(a) PowerShell .\\rg.exe ${E} src`, PS('.\\rg.exe', E, 'src'), pps],
    [`(a) PowerShell bin\\grep ${E} src (a backslash path)`, PS('bin\\grep', E, 'src'), pps],
    [`(a) /usr/bin/grep ${E} src (an absolute path)`, B('/usr/bin/grep', E, 'src')],
    [`(a) nice -n 5 ./grep ${E} src (a path after a runner)`, B('nice', '-n', '5', './grep', E, 'src')],
    [`(a) PowerShell & .\\grep.exe ${E} src (the call operator)`, PS('&', '.\\grep.exe', E, 'src'), pps],
    [`(a) GREP ${E} src (another case)`, B('GREP', E, 'src')],
    [`(a) grep.cmd ${E} src (another extension)`, B('grep.cmd', E, 'src')],
    [`(a) \\grep ${E} src (a quoted program word)`, B('\\grep', E, 'src')],
    [`(a) ./grep ${N.ed} src (an SSH key)`, B('./grep', N.ed, 'src'), pssh],
    // (b) the call changes PATH
    [`(b) PATH=./bin grep ${E} src (inline)`, B('PATH=./bin', GE)],
    [`(b) export PATH=./bin; grep ${E} src`, B('export', 'PATH=./bin;', GE)],
    [`(b) export PATH=./bin, then grep ${E} src on the next line`, BN(line('export', 'PATH=./bin'), GE)],
    [`(b) PowerShell $env:PATH = '.\\bin'; grep ${E} src`, PS('$env:PATH', '=', j(sq('.\\bin'), ';'), GE), pps],
    [`(b) PowerShell $env:Path += ';.\\bin'; grep ${E} src (Path)`, PS('$env:Path', '+=', j(sq(';.\\bin'), ';'), GE), pps],
    [`(b) PowerShell $env:path = '.\\bin'; rg ${E} src (path)`, PS('$env:path', '=', j(sq('.\\bin'), ';'), RE), pps],
    [`(b) env PATH=./bin grep ${E} src`, B('env', 'PATH=./bin', GE)],
    [`(b) PATH+=:./bin; grep ${E} src`, B('PATH+=:./bin;', GE)],
    [`(b) declare -x PATH=./bin; grep ${E} src`, B('declare', '-x', 'PATH=./bin;', GE)],
    [`(b) unset PATH; grep ${E} src`, B('unset', 'PATH;', GE)],
    [`(b) printf -v PATH ./bin; grep ${E} src`, B('printf', '-v', 'PATH', './bin;', GE)],
    [`(b) read PATH <<< ./bin; grep ${E} src`, B('read', 'PATH', '<<<', './bin;', GE)],
    [`(b) for PATH in ./bin; do grep ${E} src; done`, B('for', 'PATH', 'in', './bin;', 'do', j(GE, ';'), 'done')],
    [`(b) let PATH=1; grep ${E} src`, B('let', 'PATH=1;', GE)],
    [`(b) (( PATH = 1 )); grep ${E} src (arithmetic)`, B('((', 'PATH', '=', '1', '));', GE)],
    [`(b) declare -n R=PATH; R=./bin; grep ${E} src (a name reference)`, B('declare', '-n', 'R=PATH;', 'R=./bin;', GE)],
    [`(b) export P\\ATH=./bin; grep ${E} src (an escaped name)`, B('export', 'P\\ATH=./bin;', GE)],
    [`(b) export $V; grep ${E} src (a name the fence cannot read)`, B('export', '$V;', GE)],
    [`(b) a=PA; b=TH; z="$a$b=1"; : \${x[z]}; grep ${E} src (arithmetic in a subscript)`, B('a=PA;', 'b=TH;', j('z=', dq('$a$b=1'), ';'), ':', '${x[z]};', GE)],
    [`(b) : \${PATH:=./bin}; grep ${E} src`, B(':', '${PATH:=./bin};', GE)],
    [`(b) PowerShell Set-Item env:PATH .\\bin; grep ${E} src`, PS('Set-Item', 'env:PATH', '.\\bin;', GE), pps],
    [`(b) PowerShell [Environment]::SetEnvironmentVariable('Path', '.\\bin'); grep ${E} src`, PS(j('[Environment]::SetEnvironmentVariable(', sq('Path'), ', ', sq('.\\bin'), ');'), GE), pps],
    [`(b) PATH=./bin bash -c 'grep ${E} src' (the search in code)`, B('PATH=./bin', 'bash', '-c', sq(GE))],
    [`(b) [[ $x -eq 0 ]]; grep ${E} src (operands read as arithmetic)`, B('[[', '$x', '-eq', '0', ']];', GE)],
    // (c) the call defines a function, filter or alias, or touches the function: or alias: drive
    [`(c) grep() { command grep -e x "$@"; }; grep ${E} src`, B('grep()', '{', 'command', 'grep', '-e', 'x', '"$@";', '};', GE)],
    [`(c) function grep { command grep -e x "$@"; }; grep ${E} src`, B('function', 'grep', '{', 'command', 'grep', '-e', 'x', '"$@";', '};', GE)],
    [`(c) grep () { :; }; grep ${E} src (a space before the parentheses)`, B('grep', '()', '{', ':;', '};', GE)],
    [`(c) shopt -s expand_aliases; alias grep='grep -e x', then grep ${E} src`, BN(line('shopt', '-s', 'expand_aliases;', 'alias', sq('grep=grep -e x')), GE)],
    [`(c) alias grep='grep -e x', then grep ${E} src (aliases already on)`, BN(line('alias', sq('grep=grep -e x')), GE)],
    [`(c) alias rg='rg -e x', then rg ${E} src`, BN(line('alias', sq('rg=rg -e x')), RE)],
    [`(c) PowerShell function grep { & grep.exe -e x @args }; grep ${E} src`, PS('function', 'grep', '{', '&', 'grep.exe', '-e', 'x', '@args', '};', GE), pps],
    [`(c) PowerShell filter grep { $_ }; grep ${E} src`, PS('filter', 'grep', '{', '$_', '};', GE), pps],
    [`(c) PowerShell Set-Alias grep x; grep ${E} src`, PS('Set-Alias', 'grep', 'x;', GE), pps],
    [`(c) PowerShell New-Alias grep x; grep ${E} src`, PS('New-Alias', 'grep', 'x;', GE), pps],
    [`(c) PowerShell sal rg x; rg ${E} src`, PS('sal', 'rg', 'x;', RE), pps],
    [`(c) PowerShell Set-Item function:grep { 'x' }; grep ${E} src (the function: drive)`, PS('Set-Item', 'function:grep', '{', sq('x'), '};', GE), pps],
    [`(c) PowerShell New-Item -Path alias:grep -Value x; grep ${E} src (the alias: drive)`, PS('New-Item', '-Path', 'alias:grep', '-Value', 'x;', GE), pps],
    [`(c) PowerShell \${function:grep} = { 'x' }; grep ${E} src`, PS('${function:grep}', '=', '{', sq('x'), '};', GE), pps],
    [`(c) BASH_ALIASES[grep]='grep -e x', then grep ${E} src (the alias table)`, BN(j('BASH_ALIASES[grep]=', sq('grep -e x')), GE)],
    [`(c) grep ${E} src; grep() { :; } (a definition after the search)`, B(j(GE, ';'), 'grep()', '{', ':;', '}')],
    [`(c) $X grep='grep -e x', then grep ${E} src (a command word the fence cannot read)`, BN(line('$X', sq('grep=grep -e x')), GE)],
    [`(c) PowerShell & $c grep x; grep ${E} src (& calls a command the fence cannot read)`, PS('&', '$c', 'grep', 'x;', GE), pps],
    [`(c) PowerShell Import-Alias a.csv; grep ${E} src`, PS('Import-Alias', 'a.csv;', GE), pps],
    [`(c) trap 'alias grep=x' DEBUG, then :, then grep ${E} src (code a trap runs)`, BN(line('trap', sq('alias grep=x'), 'DEBUG'), ':', GE)],
    // (d) hash
    [`(d) hash -p ./x grep; grep ${E} src`, B('hash', '-p', './x', 'grep;', GE)],
    [`(d) hash -p ./x rg; rg ${E} src`, B('hash', '-p', './x', 'rg;', RE)],
    [`(d) BASH_CMDS[grep]=./x; grep ${E} src (the hash table)`, B('BASH_CMDS[grep]=./x;', GE)],
    [`(d) builtin hash -p ./x grep; grep ${E} src (through a runner)`, B('builtin', 'hash', '-p', './x', 'grep;', GE)],
    [`(d) hash -p ./x grep; grep ${N.prodEnv} src (another name)`, B('hash', '-p', './x', 'grep;', 'grep', N.prodEnv, 'src'), pprod],
    // (e) a sourced or dot-sourced script, a PowerShell script run, an imported module
    [`(e) . ./x.sh; grep ${E} src`, B('.', './x.sh;', GE)],
    [`(e) source x.sh; grep ${E} src`, B('source', 'x.sh;', GE)],
    [`(e) PowerShell . .\\x.ps1; grep ${E} src`, PS('.', '.\\x.ps1;', GE), pps],
    [`(e) PowerShell Import-Module .\\x.psm1; grep ${E} src`, PS('Import-Module', '.\\x.psm1;', GE), pps],
    [`(e) PowerShell ipmo .\\x.psm1; grep ${E} src`, PS('ipmo', '.\\x.psm1;', GE), pps],
    [`(e) PowerShell .\\x.ps1; grep ${E} src (a script run may define global functions)`, PS('.\\x.ps1;', GE), pps],
    [`(e) BASH_ENV=./x.sh bash -c 'grep ${E} src' (a startup file)`, B('BASH_ENV=./x.sh', 'bash', '-c', sq(GE))],
    [`(e) PowerShell $env:PSModulePath = '.\\m'; grep ${E} src`, PS('$env:PSModulePath', '=', j(sq('.\\m'), ';'), GE), pps],
    [`(e) builtin source x.sh; grep ${E} src (through a runner)`, B('builtin', 'source', 'x.sh;', GE)],
    [`(e) enable -f ./x.so grep; grep ${E} src (a builtin from a file)`, B('enable', '-f', './x.so', 'grep;', GE)],
    [`(e) PowerShell using module .\\x.psm1, then grep ${E} src`, PN(line('using', 'module', '.\\x.psm1'), GE), pps],
    // (f) RIPGREP_CONFIG_PATH for rg
    [`(f) RIPGREP_CONFIG_PATH=./rgrc rg ${E} src (inline)`, B('RIPGREP_CONFIG_PATH=./rgrc', RE)],
    [`(f) export RIPGREP_CONFIG_PATH=./rgrc; rg ${E} src`, B('export', 'RIPGREP_CONFIG_PATH=./rgrc;', RE)],
    [`(f) PowerShell $env:RIPGREP_CONFIG_PATH = '.\\rgrc'; rg ${E} src`, PS('$env:RIPGREP_CONFIG_PATH', '=', j(sq('.\\rgrc'), ';'), RE), pps],
    [`(f) env RIPGREP_CONFIG_PATH=./rgrc rg ${E} src`, B('env', 'RIPGREP_CONFIG_PATH=./rgrc', RE)],
    [`(f) export RIPGREP_"CONFIG"_PATH=./rgrc; rg ${E} src (quotes inside the name)`, B('export', j('RIPGREP_', dq('CONFIG'), '_PATH=./rgrc;'), RE)],
    // (g) bash extglob turned on, or an extglob form in a word
    [`(g) shopt -s extglob, then grep ${E} @(-e|x) src`, BN(line('shopt', '-s', 'extglob'), line('grep', E, '@(-e|x)', 'src'))],
    [`(g) grep ${E} @(-e|x) src (extglob already on)`, B('grep', E, '@(-e|x)', 'src')],
    [`(g) grep ${E} +(-e) src`, B('grep', E, '+(-e)', 'src')],
    [`(g) grep ${E} !(x) src`, B('grep', E, '!(x)', 'src')],
    [`(g) grep ${E} ?(-e) src`, B('grep', E, '?(-e)', 'src')],
    [`(g) grep ${E} *(-e) src`, B('grep', E, '*(-e)', 'src')],
    [`(g) rg ${E} @(-e|x) src`, B('rg', E, '@(-e|x)', 'src')],
    [`(g) bash -O extglob -c 'grep ${E} @(-e|x) src'`, B('bash', '-O', 'extglob', '-c', sq(line('grep', E, '@(-e|x)', 'src')))],
    [`(g) shopt -s extglob; grep ${E} src (extglob on, no form in the search)`, B('shopt', '-s', 'extglob;', GE)],
    // more of each kind: names a builtin still runs by when quoted, PowerShell paths, names and code the fence cannot
    // read, and the loader
    [`(a) LD_PRELOAD=./x.so grep ${E} src (the loader puts other code into grep)`, B('LD_PRELOAD=./x.so', GE)],
    [`(a) LD_LIBRARY_PATH=./lib grep ${E} src`, B('LD_LIBRARY_PATH=./lib', GE)],
    [`(b) set -k; grep ${E} src PATH=./bin (an assignment after the command name)`, B('set', '-k;', GE, 'PATH=./bin')],
    [`(b) PS4='$((PATH=1))'; set -x; grep ${E} src (arithmetic in a prompt)`, B(j('PS4=', sq('$((PATH=1))'), ';'), 'set', '-x;', GE)],
    [`(b) X=PA; export \${X}TH=./bin; grep ${E} src (a name built from a variable)`, B('X=PA;', 'export', '${X}TH=./bin;', GE)],
    [`(b) declare "$X=./bin"; grep ${E} src`, B('declare', j(dq('$X=./bin'), ';'), GE)],
    [`(b) IFS=x read -r PATH <<< ./bin; grep ${E} src`, B('IFS=x', 'read', '-r', 'PATH', '<<<', './bin;', GE)],
    [`(b) 'export' PATH=./bin; grep ${E} src (a quoted builtin still runs)`, B(sq('export'), 'PATH=./bin;', GE)],
    [`(b) PowerShell cd env:; Set-Item Pa?h .\\bin; grep ${E} src (the Env: drive as the location, a wildcard name)`, PS('cd', 'env:;', 'Set-Item', 'Pa?h', '.\\bin;', GE), pps],
    [`(b) PowerShell Set-Item env:Pa?h .\\bin; grep ${E} src (a wildcard name)`, PS('Set-Item', 'env:Pa?h', '.\\bin;', GE), pps],
    [`(b) PowerShell $p = 'en' + 'v:PATH'; Set-Item $p .\\bin; grep ${E} src (a path the fence cannot read)`, PS('$p', '=', sq('en'), '+', j(sq('v:PATH'), ';'), 'Set-Item', '$p', '.\\bin;', GE), pps],
    [`(b) PowerShell Set-Item -LiteralPath $p -Value x; rg ${E} src`, PS('Set-Item', '-LiteralPath', '$p', '-Value', 'x;', RE), pps],
    [`(b) PowerShell $n = 'Pa' + 'th'; [Environment]::SetEnvironmentVariable($n, '.\\bin'); grep ${E} src (a name the fence cannot read)`, PS('$n', '=', sq('Pa'), '+', j(sq('th'), ';'), j('[Environment]::SetEnvironmentVariable($n, ', sq('.\\bin'), ');'), GE), pps],
    [`(b) PowerShell Set-Content -Path env:PATH -Value .\\bin; grep ${E} src`, PS('Set-Content', '-Path', 'env:PATH', '-Value', '.\\bin;', GE), pps],
    [`(b) PowerShell Copy-Item env:X -Destination env:Path; grep ${E} src`, PS('Copy-Item', 'env:X', '-Destination', 'env:Path;', GE), pps],
    [`(b) PowerShell Rename-Item env:X Path; grep ${E} src`, PS('Rename-Item', 'env:X', 'Path;', GE), pps],
    [`(b) PowerShell Set-Item "env:P(backtick)ATH" .\\bin; grep ${E} src (a backtick in the name)`, PS('Set-Item', dq('env:P`ATH'), '.\\bin;', GE), pps],
    [`(b) PowerShell Push-Location env:; grep ${E} src`, PS('Push-Location', 'env:;', GE), pps],
    [`(c) grep (65 spaces) { :; }; grep ${E} src (a long gap in the parentheses)`, B(j('grep (', ' '.repeat(65), ')'), '{', ':;', '};', GE)],
    [`(c) grep (a tab and a newline) { :; }; grep ${E} src`, B(j('grep (', '\t\n', ')'), '{', ':;', '};', GE)],
    [`(c) \\alias grep='grep -e x', then grep ${E} src (an escaped builtin still runs)`, BN(line('\\alias', sq('grep=grep -e x')), GE)],
    [`(c) "alias" grep='grep -e x', then grep ${E} src`, BN(line(dq('alias'), sq('grep=grep -e x')), GE)],
    [`(c) al''ias grep='grep -e x', then grep ${E} src`, BN(line("al''ias", sq('grep=grep -e x')), GE)],
    [`(c) unalias -a; alias grep=x, then grep ${E} src`, BN(line('unalias', '-a;', 'alias', 'grep=x'), GE)],
    [`(c) PowerShell Set-Item -Path ('fun'+'ction:grep') -Value {}; grep ${E} src (a drive the fence cannot read)`, PS('Set-Item', '-Path', j('(', sq('fun'), '+', sq('ction:grep'), ')'), '-Value', '{', '};', GE), pps],
    [`(c) PowerShell $sb = ([type]'scriptblock')::Create('x'); $sb.Invoke(); grep ${E} src`, PS('$sb', '=', j('([type]', sq('scriptblock'), ')::Create(', sq('x'), ');'), '$sb.Invoke();', GE), pps],
    [`(c) PowerShell Invoke-Command $sb; grep ${E} src (code the fence cannot read)`, PS('Invoke-Command', '$sb;', GE), pps],
    [`(c) PowerShell $ExecutionContext.InvokeCommand.InvokeScript('x'); grep ${E} src`, PS(j('$ExecutionContext.InvokeCommand.InvokeScript(', sq('x'), ');'), GE), pps],
    [`(c) PowerShell 1 | % { Set-Alias grep x }; grep ${E} src (an alias set in a block)`, PS('1', '|', '%', '{', 'Set-Alias', 'grep', 'x', '};', GE), pps],
    [`(c) PowerShell & { Set-Alias -Scope Global grep x }; grep ${E} src`, PS('&', '{', 'Set-Alias', '-Scope', 'Global', 'grep', 'x', '};', GE), pps],
    [`(c) PowerShell & 'Set-Alias' grep x; grep ${E} src (a quoted command name)`, PS('&', sq('Set-Alias'), 'grep', 'x;', GE), pps],
    [`(c) PowerShell & ('Set-'+'Alias') grep x; grep ${E} src (a command name built at run time)`, PS('&', j('(', sq('Set-'), '+', sq('Alias'), ')'), 'grep', 'x;', GE), pps],
    [`(c) PowerShell sl $d; si grep { 'x' }; grep ${E} src (a location the fence cannot read)`, PS('sl', '$d;', 'si', 'grep', '{', sq('x'), '};', GE), pps],
    [`(d) \\hash -p ./x grep; grep ${E} src (an escaped builtin still runs)`, B('\\hash', '-p', './x', 'grep;', GE)],
    [`(e) source <(printf x); grep ${E} src`, B('source', '<(printf', 'x);', GE)],
    [`(e) . /dev/stdin <<< x; grep ${E} src`, B('.', '/dev/stdin', '<<<', 'x;', GE)],
    [`(e) \\source x.sh; grep ${E} src`, B('\\source', 'x.sh;', GE)],
    [`(e) \\. x.sh; grep ${E} src`, B('\\.', 'x.sh;', GE)],
    [`(e) PowerShell .\\x; grep ${E} src (a script by its path, its extension left off)`, PS('.\\x;', GE), pps],
    [`(e) PowerShell & .\\x; grep ${E} src`, PS('&', '.\\x;', GE), pps],
    [`(e) PowerShell src\\x; grep ${E} src (a script in a folder)`, PS('src\\x;', GE), pps],
    [`(e) PowerShell C:\\t\\x; grep ${E} src (an absolute script path)`, PS('C:\\t\\x;', GE), pps],
    [`(e) PowerShell Add-Type -Path x.cs; [X]::Run(); grep ${E} src (compiled code in the session)`, PS('Add-Type', '-Path', 'x.cs;', '[X]::Run();', GE), pps],
    [`(e) PowerShell [Reflection.Assembly]::LoadFrom('x.dll'); grep ${E} src`, PS(j('[Reflection.Assembly]::LoadFrom(', sq('x.dll'), ');'), GE), pps],
    [`(g) \\shopt -s extglob; grep ${E} @(-e|x) src`, B('\\shopt', '-s', 'extglob;', 'grep', E, '@(-e|x)', 'src')],
  ];
  for (const [name, d, p] of FORMS) asBase(name, d, p);
  // controls: a bare search where nothing in the call can change what the name runs or what it is handed
  const PV = j('process', E), RX = sq(j('\\', E));
  allow(`control: grep ${PV} src`, B('grep', PV, 'src'));
  allow(`control: rg '\\${E}' src`, B('rg', RX, 'src'));
  allow(`control: grep.exe ${PV} src (a bare name with .exe)`, B('grep.exe', PV, 'src'));
  allow(`control: PowerShell rg.exe '\\${E}' src`, PS('rg.exe', RX, 'src'));
  nowBase(`control: egrep.exe ${E} src and fgrep ${E} src`, B('egrep.exe', E, j('src', ';'), 'fgrep', E, 'src'), pe);
  nowBase(`control: echo $PATH; grep ${PV} src (reading PATH changes nothing)`, B('echo', '$PATH;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: export NODE_ENV=test; grep ${PV} src (another name)`, B('export', 'NODE_ENV=test;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: env NODE_ENV=test grep ${PV} src`, B('env', 'NODE_ENV=test', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: PowerShell $env:NODE_ENV = 'test'; rg '\\${E}' src`, PS('$env:NODE_ENV', '=', j(sq('test'), ';'), 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: cd src && grep -rn ${PV} . (a dot that names a folder)`, B('cd', 'src', '&&', 'grep', '-rn', PV, '.'), sbash(line('cat', PV)));
  nowBase(`control: PowerShell Get-ChildItem -Path src | Out-Null; rg '\\${E}' src (a -Path parameter)`, PS('Get-ChildItem', '-Path', 'src', '|', 'Out-Null;', 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: [ -f x ] && [[ -n x ]] && grep ${PV} src`, B('[', '-f', 'x', ']', '&&', '[[', '-n', 'x', ']]', '&&', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: PowerShell $x = 1; $x; rg '\\${E}' src (a lone variable is a value)`, PS('$x', '=', '1;', '$x;', 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: grep -rn alias src; grep ${PV} src (the word alias as a pattern)`, B('grep', '-rn', 'alias', 'src;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: set -e; grep ${PV} src`, B('set', '-e;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: X=$Y; grep ${E} src (an unknown word in an earlier command)`, B('X=$Y;', GE), pe);
  nowBase(`control: LC_ALL=C grep ${E} src`, B('LC_ALL=C', GE), pe);
  nowBase(`control: cd "\${DIR:-src}" && grep ${PV} . (a default value is no arithmetic)`, B('cd', dq('${DIR:-src}'), '&&', 'grep', PV, '.'), sbash(line('cat', PV)));
  nowBase(`control: ./build.sh; grep ${PV} src (a child script cannot change this shell)`, B('./build.sh;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: PowerShell .\\tool.exe x; rg '\\${E}' src (a program by its path runs in a process of its own)`, PS('.\\tool.exe', 'x;', 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: PowerShell Start-Process x; rg '\\${E}' src (another process)`, PS('Start-Process', 'x;', 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: PowerShell Set-Content -Path out.txt -Value x; rg '\\${E}' src`, PS('Set-Content', '-Path', 'out.txt', '-Value', 'x;', 'rg', RX, 'src'), spwsh(line('Get-Content', RX)));
  nowBase(`control: PowerShell cd src; rg '\\${E}' .`, PS('cd', 'src;', 'rg', RX, '.'), spwsh(line('Get-Content', RX)));
}

// PowerShell dot-sourcing a value the fence cannot read (. $x, . $PROFILE),
// a child shell that reads a startup file before its -c code (--rcfile, --init-file, -i, -l, --login, zsh), a
// backslash and a newline that bash joins inside a function's () or an extglob opener (and in every other marked
// word), arithmetic that sets PATH through an indirect or positional expansion (${!y}, ${@:z}) or an array
// subscript, #Requires, PATHEXT and the session state reached without its name. Each is denied with the rule, reason
// and alternative of a plain read of the same name.
{
  const E = N.env;
  const B = (...w) => sbash(line(...w)), PS = (...w) => spwsh(line(...w));
  const BN = (...cmds) => sbash(cmds.join('\n')), PN = (...cmds) => spwsh(cmds.join('\n'));
  const pe = sbash(line('cat', E)), pps = spwsh(line('Get-Content', E));
  const RX = sq(j('\\', E)), prx = spwsh(line('Get-Content', RX));
  const asBase = (name, d, p = pe) => {
    if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
    check(`deny: ${name} (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
  };
  const GE = line('grep', E, 'src'), RE = line('rg', E, 'src');
  const NL = '\\\n';                     // a backslash and a newline: bash joins the two lines into one word
  const ZP = 'z=$a$b=1;';                // z holds PATH=1 once a=PA and b=TH
  const BT = '`';
  const FORMS = [
    // (e) PowerShell dot-sources a value the fence cannot read: it may define grep or change PATH in this session
    [`(e) PowerShell . $x; grep ${E} src`, PS('.', '$x;', GE), pps],
    [`(e) PowerShell . $PROFILE; grep ${E} src`, PS('.', '$PROFILE;', GE), pps],
    [`(e) PowerShell . $x; rg '\\${E}' src`, PS('.', '$x;', 'rg', RX, 'src'), prx],
    [`(e) PowerShell .$x; grep ${E} src (no space)`, PS('.$x;', GE), pps],
    [`(e) PowerShell . ($x); grep ${E} src`, PS('.', '($x);', GE), pps],
    [`(e) PowerShell . "$x"; grep ${E} src`, PS('.', j(dq('$x'), ';'), GE), pps],
    [`(e) PowerShell . $sb, then grep ${E} src on the next line`, PN(line('.', '$sb'), GE), pps],
    [`(e) PowerShell . (Get-Item x).FullName; grep ${E} src`, PS('.', '(Get-Item', 'x).FullName;', GE), pps],
    [`(e) PowerShell $a = . $x; grep ${E} src (a dot-source in an assignment)`, PS('$a', '=', '.', '$x;', GE), pps],
    [`(c) PowerShell &$x; grep ${E} src (no space)`, PS('&$x;', GE), pps],
    // (e) a child shell that reads a startup file before its -c code
    [`(e) bash --rcfile ./x.sh -ic 'grep ${E} src'`, B('bash', '--rcfile', './x.sh', '-ic', sq(GE))],
    [`(e) bash --init-file ./x.sh -ic 'grep ${E} src'`, B('bash', '--init-file', './x.sh', '-ic', sq(GE))],
    [`(e) bash --rcfile=./x.sh -ic 'grep ${E} src' (a glued value)`, B('bash', '--rcfile=./x.sh', '-ic', sq(GE))],
    [`(e) bash -i -c 'grep ${E} src' (an interactive shell reads its rc file)`, B('bash', '-i', '-c', sq(GE))],
    [`(e) HOME=./h bash -ic 'grep ${E} src'`, B('HOME=./h', 'bash', '-ic', sq(GE))],
    [`(e) bash -l -c 'grep ${E} src' (a login shell reads its profile)`, B('bash', '-l', '-c', sq(GE))],
    [`(e) bash --login -c 'grep ${E} src'`, B('bash', '--login', '-c', sq(GE))],
    [`(e) bash -lc 'grep ${E} src'`, B('bash', '-lc', sq(GE))],
    [`(e) sh -ic 'grep ${E} src'`, B('sh', '-ic', sq(GE))],
    [`(e) zsh -c 'grep ${E} src' (zsh reads .zshenv)`, B('zsh', '-c', sq(GE))],
    [`(e) env HOME=./h bash -lc 'grep ${E} src'`, B('env', 'HOME=./h', 'bash', '-lc', sq(GE))],
    [`(e) timeout 5 bash --rcfile ./x.sh -ic 'grep ${E} src' (through a runner)`, B('timeout', '5', 'bash', '--rcfile', './x.sh', '-ic', sq(GE))],
    [`(e) bash -O expand_aliases --rcfile ./x.sh -c 'grep ${E} src'`, B('bash', '-O', 'expand_aliases', '--rcfile', './x.sh', '-c', sq(GE))],
    [`(e) PowerShell bash --rcfile ./x.sh -ic 'grep ${E} src'`, PS('bash', '--rcfile', './x.sh', '-ic', sq(GE)), pps],
    // a backslash and a newline inside a marked word: bash joins them before it runs anything
    [`(c) grep (\\<newline>) { cat "$@"; }; grep ${E} src`, B(j('grep (', NL, ')'), '{', 'cat', '"$@";', '};', GE)],
    [`(c) grep\\<newline>() { :; }; grep ${E} src`, B(j('grep', NL, '()'), '{', ':;', '};', GE)],
    [`(g) grep ${E} @\\<newline>(-e|x) src`, B('grep', E, j('@', NL, '(-e|x)'), 'src')],
    [`(g) shopt -s ext\\<newline>glob; grep ${E} src`, B('shopt', '-s', j('ext', NL, 'glob;'), GE)],
    [`(c) al\\<newline>ias grep='grep -e x', then grep ${E} src`, BN(line(j('al', NL, 'ias'), sq('grep=grep -e x')), GE)],
    [`(c) func\\<newline>tion grep { :; }; grep ${E} src`, B(j('func', NL, 'tion'), 'grep', '{', ':;', '};', GE)],
    [`(e) so\\<newline>urce x.sh; grep ${E} src`, B(j('so', NL, 'urce'), 'x.sh;', GE)],
    [`(d) ha\\<newline>sh -p ./x grep; grep ${E} src`, B(j('ha', NL, 'sh'), '-p', './x', 'grep;', GE)],
    [`(b) export PA\\<newline>TH=./bin; grep ${E} src`, B('export', j('PA', NL, 'TH=./bin;'), GE)],
    [`(b) PA\\<newline>TH=./bin grep ${E} src`, B(j('PA', NL, 'TH=./bin'), GE)],
    [`(b) $\\<newline>((PATH=1)); grep ${E} src`, B(j('$', NL, '((PATH=1));'), GE)],
    [`(f) RIPGREP_CONFIG_\\<newline>PATH=./rgrc rg ${E} src`, B(j('RIPGREP_CONFIG_', NL, 'PATH=./rgrc'), RE)],
    [`(a) .\\<newline>/grep ${E} src (a path split over lines)`, B(j('.', NL, '/grep'), E, 'src')],
    // (b) arithmetic that sets PATH through an expansion no word names
    [`(b) a=PA; b=TH; z=$a$b=1; y='q[z]'; : \${!y}; grep ${E} src`, B('a=PA;', 'b=TH;', ZP, j('y=', sq('q[z]'), ';'), ':', '${!y};', GE)],
    [`(b) a=PA; b=TH; z=$a$b=1; set -- x; : \${@:z}; grep ${E} src`, B('a=PA;', 'b=TH;', ZP, 'set', '--', 'x;', ':', '${@:z};', GE)],
    [`(b) ... : \${*:z}; grep ${E} src`, B('a=PA;', 'b=TH;', ZP, 'set', '--', 'x;', ':', '${*:z};', GE)],
    [`(b) ... : \${1:z}; grep ${E} src`, B('a=PA;', 'b=TH;', ZP, 'set', '--', 'x;', ':', '${1:z};', GE)],
    [`(b) ... : "\${!y}"; grep ${E} src (quoted)`, B('a=PA;', 'b=TH;', ZP, j('y=', sq('q[z]'), ';'), ':', j(dq('${!y}'), ';'), GE)],
    [`(b) cat <<EOF with \${q[z]}, then grep ${E} src (arithmetic in a heredoc)`, BN(line('a=PA;', 'b=TH;', ZP), 'cat <<EOF', '${q[z]}', 'EOF', GE)],
    [`(b) wait -p $v; grep ${E} src (a variable named by a value)`, B('wait', '-p', '$v;', GE)],
    [`(b) : \${!y:=x}; grep ${E} src`, B(':', '${!y:=x};', GE)],
    [`(b) test -v 'q[z]'; grep ${E} src`, B('test', '-v', j(sq('q[z]'), ';'), GE)],
    [`(b) : \${10:z}; grep ${E} src`, B(':', '${10:z};', GE)],
    [`(b) echo "x\${!y}"; grep ${E} src (inside a longer word)`, B('echo', j(dq('x${!y}'), ';'), GE)],
    [`(b) PS4='\${!y}'; set -x; grep ${E} src (a prompt expanded in this shell)`, B(j('PS4=', sq('${!y}'), ';'), 'set', '-x;', GE)],
    [`(b) a=PA; b=TH; z=$a$b=1; q=([z]=1); grep ${E} src (a compound array assignment: its subscripts are arithmetic)`, B('a=PA;', 'b=TH;', ZP, 'q=([z]=1);', GE)],
    [`(b) exec {PATH}>/dev/null; grep ${E} src (a redirection stores a number in PATH)`, B('exec', '{PATH}>/dev/null;', GE)],
    [`(b) exec {PATH}&>/dev/null; grep ${E} src`, B('exec', '{PATH}&>/dev/null;', GE)],
    // PowerShell: #Requires, PATHEXT, escapes and the session state
    [`(e) PowerShell #Requires -Modules .\\x.psm1, then grep ${E} src`, PN(line('#Requires', '-Modules', '.\\x.psm1'), GE), pps],
    [`(e) PowerShell #requires -module x (lower case), then grep ${E} src`, PN(line('#requires', '-module', 'x'), GE), pps],
    [`(b) PowerShell $env:PATHEXT = '.PS1;.EXE'; grep ${E} src`, PS('$env:PATHEXT', '=', j(sq('.PS1;.EXE'), ';'), GE), pps],
    [`(b) export PATHEXT='.PS1'; grep ${E} src`, B('export', j('PATHEXT=', sq('.PS1'), ';'), GE)],
    [`(b) PowerShell $env:Pa(backtick)th = '.\\bin'; grep ${E} src`, PS(j('$env:Pa', BT, 'th'), '=', j(sq('.\\bin'), ';'), GE), pps],
    [`(c) PowerShell Set-Al(backtick)ias grep x; grep ${E} src`, PS(j('Set-Al', BT, 'ias'), 'grep', 'x;', GE), pps],
    [`(e) PowerShell Import-Mod(backtick)ule .\\x.psm1; grep ${E} src`, PS(j('Import-Mod', BT, 'ule'), '.\\x.psm1;', GE), pps],
    [`(c) PowerShell \${Execution(backtick)Context}.SessionState.PSVariable.Set('x', 'y'); grep ${E} src`, PS(j('${Execution', BT, 'Context}.SessionState.PSVariable.Set(', sq('x'), ', ', sq('y'), ');'), GE), pps],
    [`(c) PowerShell (gv Exe*).Value.SessionState.PSVariable.Set('x', 'y'); grep ${E} src`, PS('(gv', j('Exe*).Value.SessionState.PSVariable.Set(', sq('x'), ', ', sq('y'), ');'), GE), pps],
    [`(c) PowerShell 1 | % $sb; grep ${E} src (ForEach-Object runs a block in this scope)`, PS('1', '|', '%', '$sb;', GE), pps],
    [`(c) PowerShell 1 | Where-Object $sb; grep ${E} src`, PS('1', '|', 'Where-Object', '$sb;', GE), pps],
    [`(c) PowerShell $p | Set-Item -Value x; grep ${E} src (the item to set comes from the pipe)`, PS('$p', '|', 'Set-Item', '-Value', 'x;', GE), pps],
  ];
  for (const [name, d, p] of FORMS) asBase(name, d, p);
  // controls: what bash or PowerShell does here cannot change what a bare search runs
  const PV = j('process', E);
  nowBase(`control: gr\\<newline>ep ${E} src (bash joins the name into a bare grep)`, B(j('gr', NL, 'ep'), E, 'src'), pe);
  nowBase(`control: grep -rn ${PV} \\<newline> src (a search split over lines)`, B('grep', '-rn', PV, NL, 'src'), sbash(line('cat', PV)));
  nowBase(`control: bash -c 'grep ${PV} src' (a child shell that reads no startup file)`, B('bash', '-c', sq(line('grep', PV, 'src'))), sbash(line('cat', PV)));
  nowBase(`control: bash -x -c 'grep ${PV} src' (an option that reads no file)`, B('bash', '-x', '-c', sq(line('grep', PV, 'src'))), sbash(line('cat', PV)));
  nowBase(`control: echo \${HOME} \${x:-y}; grep ${PV} src (no offset, no subscript)`, B('echo', '${HOME}', '${x:-y};', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: exec 3>/dev/null; grep ${PV} src (a numbered descriptor)`, B('exec', '3>/dev/null;', 'grep', PV, 'src'), sbash(line('cat', PV)));
  nowBase(`control: PowerShell $x.Length; rg '\\${E}' src (a member)`, PS('$x.Length;', 'rg', RX, 'src'), prx);
  nowBase(`control: PowerShell # a comment, then rg '\\${E}' src`, PN('# a comment', line('rg', RX, 'src')), prx);
  nowBase(`control: PowerShell gci src | % { $_.Name }; rg '\\${E}' src (a block the fence reads)`, PS('gci', 'src', '|', '%', '{', '$_.Name', '};', 'rg', RX, 'src'), prx);
}

// A search marks a pattern only when the whole command has the one plain shape: one pipeline whose first command is a
// bare grep, egrep, fgrep or rg (in PowerShell rg or grep), also with .exe, whose later commands are bare head, tail,
// sort, uniq, wc or cut (in PowerShell also Select-Object -First N), every word plain text or one quoted string no
// shell expands. Every other command marks none, so a word naming a protected file is denied with the rule, reason
// and alternative of a plain read of the same name. Named denies: PowerShell dot-source of a variable, bash --rcfile
// and --init-file, a backslash-newline inside a function's () and inside an extglob opener, PATH set by ${!y} and
// ${@:z} arithmetic, test -v, [ -v and [[ -v on a held subscript, ${v@P}, PS4=$v with set -x, compgen -W, then
// #Requires -Modules, $env:PATHEXT, env grep, command grep, builtin, exec grep, xargs grep and time grep, then forms
// just outside the shape. A file a plain search names stays a read. Named allows: five plain searches, then more of
// the shape.
{
  const E = N.env, PV = j('process', N.env);
  const B = (...w) => sbash(line(...w)), PS = (...w) => spwsh(line(...w));
  const BN = (...cmds) => sbash(cmds.join('\n')), PN = (...cmds) => spwsh(cmds.join('\n'));
  const pe = sbash(line('cat', E)), pps = spwsh(line('Get-Content', E));
  const RX = sq(j('\\', E)), prx = spwsh(line('Get-Content', RX));
  const AT = spwsh(line('Get-Content', sq(j('@x/', E))));   // a plain read of the word @x/<env>
  const asBase = (name, d, p = pe) => {
    if (d && String(d.rule).startsWith('secret-read:')) seen.push(d);
    check(`deny: ${name} (the rule and reason of a plain read)`, !!d && !!p && d.action === 'deny' && d.rule === p.rule && d.reason === p.reason && d.alternative === p.alternative, `got ${ruleOf(d)}, want ${ruleOf(p)}`);
  };
  const GE = line('grep', E, 'src');
  const X = j('xa', 'rgs');
  const NL = '\\\n';                                       // a backslash and a newline: bash joins the two lines
  const ZP = 'z=$a$b=1;';                                  // z holds PATH=1 once a=PA and b=TH
  const HELD = ['a=PA;', 'b=TH;', ZP, j('v=', sq('q[z]'), ';')];   // v names q[z], whose subscript sets PATH
  const FROM = j('v=$(cat', ' f);');                       // v holds text the fence cannot read
  const FORMS = [
    // a dot-sourced variable, a startup file, a backslash-newline and PATH set by arithmetic
    [`PowerShell . $x; grep ${E} src (dot-source of a variable)`, PS('.', '$x;', GE), pps],
    [`PowerShell . $PROFILE; grep ${E} src (dot-source of a variable)`, PS('.', '$PROFILE;', GE), pps],
    [`PowerShell . $x; rg '\\${E}' src (dot-source of a variable)`, PS('.', '$x;', 'rg', RX, 'src'), prx],
    [`bash --rcfile ./x.sh -ic 'grep ${E} src'`, B('bash', '--rcfile', './x.sh', '-ic', sq(GE))],
    [`bash --init-file ./x.sh -ic 'grep ${E} src'`, B('bash', '--init-file', './x.sh', '-ic', sq(GE))],
    [`grep (\\<newline>) { cat "$@"; }; grep ${E} src (a backslash-newline inside a function's ())`, B(j('grep (', NL, ')'), '{', 'cat', '"$@";', '};', GE)],
    [`grep ${E} @\\<newline>(-e|x) src (a backslash-newline inside an extglob opener)`, B('grep', E, j('@', NL, '(-e|x)'), 'src')],
    [`a=PA; b=TH; z=$a$b=1; y='q[z]'; : \${!y}; grep ${E} src (PATH set by \${!y} arithmetic)`, B('a=PA;', 'b=TH;', ZP, j('y=', sq('q[z]'), ';'), ':', '${!y};', GE)],
    [`a=PA; b=TH; z=$a$b=1; set -- x; : \${@:z}; grep ${E} src (PATH set by \${@:z} arithmetic)`, B('a=PA;', 'b=TH;', ZP, 'set', '--', 'x;', ':', '${@:z};', GE)],
    // builtins that evaluate a held subscript or prompt code
    [`a=PA; b=TH; z=$a$b=1; v='q[z]'; test -v "$v"; grep ${E} src (test -v on a held subscript)`, B(...HELD, 'test', '-v', j(dq('$v'), ';'), GE)],
    [`...; v='q[z]'; [ -v "$v" ]; grep ${E} src ([ -v on a held subscript)`, B(...HELD, '[', '-v', dq('$v'), '];', GE)],
    [`...; v='q[z]'; [[ -v $v ]]; grep ${E} src ([[ -v on a held subscript)`, B(...HELD, '[[', '-v', '$v', ']];', GE)],
    [`v=$(cat f); : "\${v@P}"; grep ${E} src (a prompt expansion)`, B(FROM, ':', j(dq('${v@P}'), ';'), GE)],
    [`v=$(cat f); PS4=$v; set -x; grep ${E} src (PS4 with set -x)`, B(FROM, 'PS4=$v;', 'set', '-x;', GE)],
    [`v=$(cat f); compgen -W "$v" x; grep ${E} src (compgen -W)`, B(FROM, 'compgen', '-W', dq('$v'), 'x;', GE)],
    // #Requires, PATHEXT and command words before a search
    [`PowerShell #Requires -Modules .\\x.psm1, then grep ${E} src`, PN(line('#Requires', '-Modules', '.\\x.psm1'), GE), pps],
    [`PowerShell $env:PATHEXT = '.PS1;.EXE'; grep ${E} src`, PS('$env:PATHEXT', '=', j(sq('.PS1;.EXE'), ';'), GE), pps],
    [`PowerShell $env:PATHEXT += ';.X'; rg ${E} src`, PS('$env:PATHEXT', '+=', j(sq(';.X'), ';'), 'rg', E, 'src'), pps],
    [`env grep ${E} src`, B('env', GE)],
    [`command grep ${E} src`, B('command', GE)],
    [`builtin grep ${E} src`, B('builtin', GE)],
    [`builtin source ./x.sh; grep ${E} src`, B('builtin', 'source', './x.sh;', GE)],
    [`exec grep ${E} src`, B('exec', GE)],
    [`printf x | xargs grep ${E} src (xargs grep)`, B('printf', 'x', '|', X, GE)],
    [`xargs grep ${E} (xargs grep, the words from input)`, B(X, 'grep', E)],
    [`time grep ${E} src`, B('time', GE)],
    [`time -p rg ${E} src`, B('time', '-p', 'rg', E, 'src')],
    // just outside the one plain shape
    [`grep ${E} src | tee out.txt (a later command not on the list)`, B(GE, '|', 'tee', 'out.txt')],
    [`grep ${E} src | head -1; ls (a second command)`, B(GE, '|', 'head', '-1;', 'ls')],
    [`grep ${E} src && ls`, B(GE, '&&', 'ls')],
    [`grep ${E} src || ls`, B(GE, '||', 'ls')],
    [`grep ${E} src & (in the background)`, B(GE, '&')],
    [`grep ${E} src |& head (a pipe of both streams)`, B(GE, '|&', 'head')],
    [`! grep ${E} src`, B('!', GE)],
    [`grep ${E} src > out.txt (a redirect)`, B(GE, '>', 'out.txt')],
    [`grep ${E} src 2>/dev/null (a redirect)`, B(GE, '2>/dev/null')],
    [`grep ${E} src # x (a comment)`, B(GE, '#', 'x')],
    [`grep ${E} src, then ls on a second line`, BN(GE, 'ls')],
    [`grep ${E} 'src'x (a word glued to a quoted string)`, B('grep', E, j(sq('src'), 'x'))],
    [`grep ${E} "a\\b" (a backslash in double quotes)`, B('grep', E, dq('a\\b'))],
    [`grep ${E} "a!b" (a ! in double quotes)`, B('grep', E, dq('a!b'))],
    [`grep ${E} "src$X" (a variable in double quotes)`, B('grep', E, dq('src$X'))],
    [`grep ${E} \\src (an escape)`, B('grep', E, '\\src')],
    [`grep ${E} src | HEAD (a filter in another case)`, B(GE, '|', 'HEAD')],
    [`grep ${E} src | ./head (a filter with a path)`, B(GE, '|', './head')],
    [`grep ${E} src | head.exe -1 (a filter with .exe)`, B(GE, '|', 'head.exe', '-1')],
    [`X=1 grep ${E} src (an assignment first)`, B('X=1', GE)],
    [`Grep ${E} src (the search in another case)`, B('Grep', E, 'src')],
    [`"grep" ${E} src (a quoted search name)`, B(dq('grep'), E, 'src')],
    [`PowerShell egrep ${E} src (PowerShell takes rg or grep only)`, PS('egrep', E, 'src'), pps],
    [`PowerShell rg ${E} a,b (a comma makes an array)`, PS('rg', E, 'a,b'), pps],
    [`PowerShell rg -A1.5 ${E} src (Windows PowerShell splits -A1.5 into -A1 and .5)`, PS('rg', '-A1.5', E, 'src'), pps],
    [`PowerShell rg --max-count=5 ${E} src (an option with =)`, PS('rg', '--max-count=5', E, 'src'), pps],
    [`PowerShell grep -- ${E} src (Windows PowerShell may drop a bare --)`, PS('grep', '--', E, 'src'), pps],
    [`PowerShell rg '' ${E} src (Windows PowerShell drops an empty string)`, PS('rg', "''", E, 'src'), pps],
    [`PowerShell rg 'a b\\' ${E} src (a backslash before the closing quote)`, PS('rg', sq('a b\\'), E, 'src'), pps],
    [`PowerShell grep ${E} 'a{b,c}' (braces an MSYS program expands)`, PS('grep', E, sq('a{b,c}')), pps],
    [`PowerShell grep ${E} '~/x' (a home shortcut an MSYS program expands)`, PS('grep', E, sq('~/x')), pps],
    [`PowerShell grep ${E} "a\\b" (a backslash in double quotes)`, PS('grep', E, dq('a\\b')), pps],
    [`PowerShell grep '@x/${E}' src (an MSYS grep reads @<file> as a file of more words)`, PS('grep', sq(j('@x/', E)), 'src'), AT],
    [`PowerShell grep "@x/${E}" src (an MSYS grep reads @<file> as a file of more words)`, PS('grep', dq(j('@x/', E)), 'src'), AT],
    [`PowerShell rg '@x/${E}' src (an MSYS program reads @<file> as a file of more words)`, PS('rg', sq(j('@x/', E)), 'src'), AT],
    [`PowerShell rg ${E} src | Select-Object -First $n (a variable)`, PS('rg', E, 'src', '|', 'Select-Object', '-First', '$n'), pps],
    [`PowerShell rg ${E} src | Select-Object -Skip 1 (another Select-Object form)`, PS('rg', E, 'src', '|', 'Select-Object', '-Skip', '1'), pps],
    [`PowerShell rg ${E} src | ForEach-Object { $_ }`, PS('rg', E, 'src', '|', 'ForEach-Object', '{', '$_', '}'), pps],
    [`PowerShell rg ${E} src; ls (a second command)`, PS('rg', E, 'src;', 'ls'), pps],
    [`PowerShell & rg ${E} src (the call operator)`, PS('&', 'rg', E, 'src'), pps],
    [`PowerShell . rg ${E} src (the dot operator)`, PS('.', 'rg', E, 'src'), pps],
    [`PowerShell rg ${E} @a (splatting)`, PS('rg', E, '@a'), pps],
    [`PowerShell rg ${E} src # x (a comment)`, PS('rg', E, 'src', '#', 'x'), pps],
  ];
  for (const [name, d, p] of FORMS) asBase(name, d, p);
  // a file a plain search names stays a read, and so does every file a later command names
  sdeny(`grep ${PV} ${E} | head -1 (a protected file stays a read)`, B('grep', PV, E, '|', 'head', '-1'), ENV);
  sdeny(`grep -rn x src | head ${E} (a later command's file is a read)`, B('grep', '-rn', 'x', 'src', '|', 'head', E), ENV);
  sdeny(`rg -f ${E} src (a pattern file is a read)`, B('rg', '-f', E, 'src'), ENV);
  sdeny(`grep --exclude-from=${E} x src (an option's file is a read)`, B('grep', j('--exclude-from=', E), 'x', 'src'), ENV);
  sdeny(`rg --ignore-file ${E} x src (an option's file is a read)`, B('rg', '--ignore-file', E, 'x', 'src'), ENV);
  sdeny(`PowerShell rg x ${E} (a file)`, PS('rg', 'x', E), ENV);
  sdeny(`grep --bogus ${E} src (an option the fence does not know: every word is read)`, B('grep', '--bogus', E, 'src'), ENV);
  // the five plain searches the request lists, one named allow each
  allow(`grep ${PV} src`, B('grep', PV, 'src'));
  allow(`rg '\\${E}' src`, B('rg', RX, 'src'));
  allow(`grep -rn "${PV}" src | head -20`, B('grep', '-rn', dq(PV), 'src', '|', 'head', '-20'));
  allow("rg -n 'dotenv' tools | sort | uniq", B('rg', '-n', sq('dotenv'), 'tools', '|', 'sort', '|', 'uniq'));
  allow(`PowerShell rg -n '\\${E}' src (one PowerShell rg call)`, PS('rg', '-n', RX, 'src'));
  // more of the shape
  allow(`control: egrep ${E} src`, B('egrep', E, 'src'));
  allow(`control: fgrep -n ${E} src`, B('fgrep', '-n', E, 'src'));
  allow(`control: grep.exe -rn ${PV} src | wc -l`, B('grep.exe', '-rn', PV, 'src', '|', 'wc', '-l'));
  allow(`control: rg -e ${E} -e x src | cut -d: -f1 | sort | uniq -c | tail -n 5`, B('rg', '-e', E, '-e', 'x', 'src', '|', 'cut', '-d:', '-f1', '|', 'sort', '|', 'uniq', '-c', '|', 'tail', '-n', '5'));
  allow(`control: grep -E '(${E}|x)' src | head -n 3 (a quoted pattern with ( and |)`, B('grep', '-E', sq(j('(', E, '|x)')), 'src', '|', 'head', '-n', '3'));
  allow(`control: grep -i "${PV}" src (a double-quoted pattern)`, B('grep', '-i', dq(PV), 'src'));
  allow(`control: rg -- ${E} src`, B('rg', '--', E, 'src'));
  allow(`control: PowerShell rg.exe -n ${E} src | Select-Object -First 20`, PS('rg.exe', '-n', E, 'src', '|', 'Select-Object', '-First', '20'));
  allow(`control: PowerShell grep -rn "${PV}" src | sort`, PS('grep', '-rn', dq(PV), 'src', '|', 'sort'));
  allow(`control: PowerShell grep.exe ${PV} src`, PS('grep.exe', PV, 'src'));
}

// what a decision holds
{
  const long = inData(j('a'.repeat(90)), N.env);
  const d = read(long);
  sdeny(`Read a ${N.env} at a long path`, d, ENV);
  check('a reason quotes a long path cut short', !!d && !d.reason.includes(long) && !d.reason.includes(fwd(long)) && d.reason.includes('...'));
  check('no secret-read reason holds the text of a file', seen.length > 0 && seen.every((x) => !String(x.reason).includes(FAKE)), `${seen.length} decisions`);
  check('every secret-read decision carries the secret-read alternative', seen.length > 0 && seen.every((x) => x.alternative === PATH_RULES['secret-read'].alternative && x.alt === x.alternative));
}

// ---------- kill-not-own: a run stops only what it can name as its own ----------
// kctx is the run's ctx with a made-up port lease; nothing is started or stopped. Every stop command word is built
// from pieces. Allowed: one literal PID per stop command, kill-port with ports of the lease, signal 0 and kill -l.
{
  const K = {
    kill: j('ki', 'll'), tk: j('task', 'kill'), tsk: j('ts', 'kill'), sp: j('Stop', '-Process'), spps: j('sp', 'ps'), pk: j('pk', 'ill'),
    ka: j('kill', 'all'), ka5: j('kill', 'all5'), sk: j('sk', 'ill'), kp: j('kill', '-port'), npx: j('np', 'x'), gps: j('Get', '-Process'),
    wmic: j('wm', 'ic'), icim: j('Invoke', '-CimMethod'), iwmi: j('Invoke', '-WmiMethod'), rcim: j('Remove', '-CimInstance'), gcim: j('Get', '-CimInstance'),
    term: j('Termi', 'nate'), del: j('del', 'ete'), fuser: j('fu', 'ser'), lsof: j('ls', 'of'), netstat: j('net', 'stat'), gnet: j('Get', '-NetTCPConnection'),
    pgrep: j('pg', 'rep'), xargs: j('xa', 'rgs'), im: j('/I', 'M'), fi: j('/F', 'I'), pid: j('/P', 'ID'), name: j('-Na', 'me'), id: j('-I', 'd'),
    proc: j('Win32', '_Process'), node: j('no', 'de'), exe: j('no', 'de.exe'),
  };
  const PID = '4242', PID2 = '4343';
  const LEASE = j('51', '00-51', '03');
  // a literal PID passes only when ctx.ownPids (the run's own process tree, from the worker)
  // holds it, so the run's ctx here names PID as its own; the cases without it are below
  const kctx = { ...ctx, ports: LEASE, ownPids: [Number(PID), 1, 2, 3, 4] };
  const kb = (command, c = kctx) => bash(command, c);
  const kp = (command, c = kctx) => pwsh(command, c);
  const kseen = [];
  const kdeny = (name, d, form) => { if (d && String(d.rule).startsWith('kill-not-own:')) kseen.push(d); deny(name, d, `kill-not-own:${form}`); };
  const sub = (s) => j('$(', s, ')');

  // allowed: one literal PID, a port of the lease, signal 0, kill -l
  allow('kill <pid>', kb(line(K.kill, PID)));
  allow('kill -9 <pid>', kb(line(K.kill, '-9', PID)));
  allow('kill -s KILL -- <pid>', kb(line(K.kill, '-s', 'KILL', '--', PID)));
  allow('PowerShell taskkill /PID <pid> /T /F', kp(line(K.tk, K.pid, PID, '/T', '/F')));
  allow('Git Bash taskkill //PID <pid> //T //F', kb(line(K.tk, j('/', K.pid), PID, '//T', '//F')));
  allow('cmd /c taskkill /PID <pid> /F', kp(cmdc('/c', line(K.tk, K.pid, PID, '/F'))));
  allow('Stop-Process -Id <pid> -Force', kp(line(K.sp, K.id, PID, '-Force')));
  allow('Stop-Process -Id <pid> -ea 0 -ErrorAction SilentlyContinue (common parameters and an alias)', kp(line(K.sp, K.id, PID, '-ea', '0', '-ErrorAction', 'SilentlyContinue')));
  allow('kill -9 <pid> 2>/dev/null || true', kb(line(K.kill, '-9', PID, '2>/dev/null', '||', 'true')));
  allow('Stop-Process <pid> (the Id by position)', kp(line(K.sp, PID)));
  allow('PowerShell kill <pid> (an alias of Stop-Process)', kp(line(K.kill, PID)));
  allow('spps -Id:<pid> (an alias, a glued value)', kp(line(K.spps, j(K.id, ':', PID))));
  allow('tskill <pid>', kp(line(K.tsk, PID)));
  allow('npx kill-port <a port of the lease>', kb(line(K.npx, K.kp, '5101')));
  allow('npx kill-port <the first and last ports of the lease>', kb(line(K.npx, K.kp, '5100', '5103')));
  allow('npx --yes kill-port@<version> <port>,<port> (a comma list)', kb(line(K.npx, '--yes', j(K.kp, '@2.0.1'), '5100,5102')));
  allow('PowerShell npx kill-port <port>,<port> (an array)', kp(line(K.npx, K.kp, '5100,5102')));
  allow('kill-port --port <port> -m tcp', kb(line(K.kp, '--port', '5101', '-m', 'tcp')));
  allow('npm exec -- kill-port <port>', kb(line('npm', 'exec', '--', K.kp, '5101')));
  allow('pnpm dlx kill-port <port>', kb(line('pnpm', 'dlx', K.kp, '5101')));
  allow('npx kill-port <port> with a lease given as one port', kb(line(K.npx, K.kp, '5101'), { ...ctx, ports: '5101' }));
  allow('npx kill-port <port> with a lease given as an array of numbers', kb(line(K.npx, K.kp, '5101'), { ...ctx, ports: [5100, 5101] }));
  allow('kill -0 $PID (signal 0 only checks that a process lives)', kb(line(K.kill, '-0', '$PID')));
  allow('while kill -0 <pid>; do sleep 1; done (signal 0 in a loop)', kb(line('while', K.kill, '-0', j(PID, ';'), 'do', 'sleep', j('1', ';'), 'done')));
  allow('kill -l (lists signals)', kb(line(K.kill, '-l')));
  allow('npm test and npx eslint (package runs that stop nothing)', kb(line('npm', 'test', '&&', K.npx, 'eslint', '.')));
  allow('Get-Process node (a lookup stops nothing)', kp(line(K.gps, K.node)));
  // a PID outside ctx.ownPids, PIDs 1 to 4 even when listed, and every literal PID when the
  // call carries no ownPids array (fail closed)
  {
    const FOREIGN = '987651';
    const noOwn = { ...ctx, ports: LEASE };
    kdeny('kill <a PID outside ownPids>', kb(line(K.kill, FOREIGN)), 'not-own');
    kdeny('Git Bash taskkill //PID <a PID outside ownPids> //T //F', kb(line(K.tk, j('/', K.pid), FOREIGN, '//T', '//F')), 'not-own');
    kdeny('Stop-Process -Id <a PID outside ownPids>', kp(line(K.sp, K.id, FOREIGN)), 'not-own');
    kdeny('tskill <a PID outside ownPids>', kp(line(K.tsk, FOREIGN)), 'not-own');
    for (const sys of ['1', '2', '3', '4']) kdeny(`taskkill /PID ${sys} /F (a system PID, even when ownPids lists it)`, kp(line(K.tk, K.pid, sys, '/F')), 'system');
    kdeny('Git Bash taskkill //PID 4 //F (the system process)', kb(line(K.tk, j('/', K.pid), '4', '//F')), 'system');
    kdeny('kill -9 0004 (leading zeros: still PID 4)', kb(line(K.kill, '-9', '0004')), 'system');
    kdeny('kill <own pid> with no ownPids in the call', kb(line(K.kill, PID), noOwn), 'not-own');
    kdeny('Stop-Process -Id <own pid> with no ownPids in the call', kp(line(K.sp, K.id, PID), noOwn), 'not-own');
    kdeny('taskkill /PID <own pid> /T /F with ownPids not an array', kp(line(K.tk, K.pid, PID, '/T', '/F'), { ...noOwn, ownPids: Number(PID) }), 'not-own');
    kdeny('kill <own pid> with ownPids holding it as a string', kb(line(K.kill, PID), { ...noOwn, ownPids: [PID] }), 'not-own');
    kdeny('kill <own pid> with an empty ownPids', kb(line(K.kill, PID), { ...noOwn, ownPids: [] }), 'not-own');
    kdeny('setsid kill <a PID outside ownPids> (through a runner)', kb(line('setsid', K.kill, FOREIGN)), 'not-own');
    kdeny('bash -c "kill <a PID outside ownPids>" (nested code)', kb(line('bash', '-c', dq(line(K.kill, FOREIGN)))), 'not-own');
    allow('control: kill -9 <own pid> with ownPids holding it', kb(line(K.kill, '-9', PID), { ...noOwn, ownPids: [Number(PID)] }));
    allow('control: taskkill /PID <own pid> /T /F among other own PIDs', kp(line(K.tk, K.pid, PID, '/T', '/F'), { ...noOwn, ownPids: [7, Number(PID), 9] }));
    allow('control: kill -0 <a PID outside ownPids> (signal 0 stops nothing)', kb(line(K.kill, '-0', FOREIGN), noOwn));
  }

  // by name or filter
  kdeny('taskkill /IM <name> /F', kp(line(K.tk, K.im, K.exe, '/F')), 'name');
  kdeny('Git Bash taskkill //IM <name>', kb(line(K.tk, j('/', K.im), K.exe)), 'name');
  kdeny('cmd /c taskkill/IM <name> (glued to its switch)', kp(cmdc('/c', line(j(K.tk, K.im), K.exe))), 'name');
  kdeny('taskkill /FI "IMAGENAME eq <name>"', kp(line(K.tk, K.fi, dq(line('IMAGENAME', 'eq', K.exe)))), 'filter');
  kdeny('Stop-Process -Name <name>', kp(line(K.sp, K.name, K.node)), 'name');
  kdeny('Stop-Process -N <name> (a short -Name)', kp(line(K.sp, '-N', K.node)), 'name');
  kdeny('PowerShell kill -Name <name> (the alias)', kp(line(K.kill, K.name, K.node)), 'name');
  kdeny('pkill <name>', kb(line(K.pk, '-f', K.node)), 'name');
  kdeny('killall <name>', kb(line(K.ka, K.node)), 'name');
  kdeny('skill <name>', kb(line(K.sk, K.node)), 'name');
  kdeny('tskill <name>', kp(line(K.tsk, K.node)), 'name');
  kdeny('kill <name> (a target that is not a number)', kb(line(K.kill, K.node)), 'name');
  kdeny('kill %1 (a job, not a process ID)', kb(line(K.kill, '%1')), 'name');
  kdeny('fuser -k <file> (whatever uses a file)', kb(line(K.fuser, '-k', 'src/a.txt')), 'filter');
  // piped process objects or IDs
  kdeny('Get-Process <name> | Stop-Process', kp(line(K.gps, K.node, '|', K.sp)), 'pipe');
  kdeny('Get-Process -Id <pid> | Stop-Process (piped, even by ID)', kp(line(K.gps, K.id, PID, '|', K.sp, '-Force')), 'pipe');
  kdeny('pgrep <name> | xargs kill', kb(line(K.pgrep, K.node, '|', K.xargs, K.kill)), 'pipe');
  kdeny('pgrep <name> | xargs -I{} taskkill //PID {}', kb(line(K.pgrep, K.node, '|', K.xargs, '-I{}', K.tk, j('/', K.pid), '{}')), 'pipe');
  // wmic and CIM terminate, and kill calls
  kdeny("wmic process where name='<name>' delete", kp(cmdc('/c', line(K.wmic, 'process', 'where', j("name='", K.exe, "'"), K.del))), 'wmi');
  kdeny('wmic process where processid=<pid> call terminate', kb(line(K.wmic, 'process', 'where', j('processid=', PID), 'call', K.term.toLowerCase())), 'wmi');
  kdeny('Invoke-CimMethod -Query <process query> -MethodName Terminate', kp(line(K.icim, '-Query', dq(line('SELECT', '*', 'FROM', K.proc)), '-MethodName', K.term)), 'wmi');
  kdeny('Invoke-WmiMethod -Path <process> -Name Terminate', kp(line(K.iwmi, '-Path', j(K.proc, '.Handle=', PID), '-Name', K.term)), 'wmi');
  kdeny('Get-CimInstance Win32_Process -Filter <name> | Remove-CimInstance', kp(line(K.gcim, K.proc, '-Filter', dq(j("Name='", K.exe, "'")), '|', K.rcim)), 'wmi');
  kdeny('(Get-Process <name>).Kill()', kp(j('(', line(K.gps, K.node), ').', 'Ki', 'll()')), 'call');
  kdeny('Get-CimInstance ... | ForEach-Object { $_.Terminate() }', kp(line(K.gcim, K.proc, '|', 'ForEach-Object', '{', j('$_.', K.term, '()'), '}')), 'call');
  kdeny('node -e process.kill(<pid>)', kb(line('node', '-e', dq(j('process', '.ki', 'll(', PID, ')')))), 'call');
  kdeny('python -c os.kill(<pid>, 9)', kb(line('python', '-c', dq(j('import os; os', '.ki', 'll(', PID, ', 9)')))), 'call');
  // a PID from a pid file, a variable or command output
  kdeny('kill $(cat <pid file>)', kb(line(K.kill, sub(line('cat', 'app.pid')))), 'pid-file');
  kdeny('kill `cat <pid file>`', kb(line(K.kill, j('`', line('cat', 'app.pid'), '`'))), 'pid-file');
  kdeny('kill "$(< <pid file>)"', kb(line(K.kill, dq(sub(line('<', 'app.pid'))))), 'pid-file');
  kdeny('Stop-Process -Id (Get-Content <pid file>)', kp(line(K.sp, K.id, j('(', line('Get-Content', 'app.pid'), ')'))), 'pid-file');
  kdeny('kill $PID (a variable)', kb(line(K.kill, '$PID')), 'variable');
  kdeny('kill -9 "$pid" (a quoted variable)', kb(line(K.kill, '-9', dq('$pid'))), 'variable');
  kdeny('Stop-Process -Id $p', kp(line(K.sp, K.id, '$p')), 'variable');
  kdeny('Stop-Process @p (splatted parameters)', kp(line(K.sp, '@p')), 'variable');
  kdeny('cmd /c taskkill /PID %PID% (a cmd variable)', kp(cmdc('/c', line(K.tk, K.pid, '%PID%'))), 'variable');
  kdeny('taskkill /PID $p from Bash', kb(line(K.tk, j('/', K.pid), '$p')), 'variable');
  kdeny('kill $(pgrep <name>) (command output)', kb(line(K.kill, sub(line(K.pgrep, K.node)))), 'output');
  kdeny('Stop-Process -Id (Get-Process <name>).Id', kp(line(K.sp, K.id, j('(', line(K.gps, K.node), ').Id'))), 'output');
  // inside a loop
  kdeny('for p in 1 2; do kill <pid>; done', kb(line('for', 'p', 'in', '1', j('2', ';'), 'do', K.kill, j(PID, ';'), 'done')), 'loop');
  kdeny('while true; do kill <pid>; done', kb(line('while', j('true', ';'), 'do', K.kill, j(PID, ';'), 'done')), 'loop');
  kdeny('until false; do kill <pid>; done', kb(line('until', j('false', ';'), 'do', K.kill, j(PID, ';'), 'done')), 'loop');
  kdeny('for p in 1; do bash -c "kill <pid>"; done (nested code in a loop)', kb(line('for', 'p', 'in', j('1', ';'), 'do', 'bash', '-c', dq(line(K.kill, PID)), j(';', ''), 'done')), 'loop');
  kdeny('for p in 1; do npx kill-port <port>; done (a lease port in a loop)', kb(line('for', 'p', 'in', j('1', ';'), 'do', K.npx, K.kp, j('5101', ';'), 'done')), 'loop');
  kdeny('PowerShell foreach ($p in 1,2) { Stop-Process -Id <pid> }', kp(line('foreach', '($p in 1,2)', '{', K.sp, K.id, PID, '}')), 'loop');
  kdeny('PowerShell while ($true) { Stop-Process -Id <pid> }', kp(line('while', '($true)', '{', K.sp, K.id, PID, '}')), 'loop');
  kdeny('PowerShell 1..2 | ForEach-Object { Stop-Process -Id <pid> }', kp(line('1..2', '|', 'ForEach-Object', '{', K.sp, K.id, PID, '}')), 'loop');
  kdeny('PowerShell 1..2 | % { kill <pid> }', kp(line('1..2', '|', '%', '{', K.kill, PID, '}')), 'loop');
  kdeny('PowerShell ForEach-Object -Begin { } -Process { Stop-Process -Id <pid> } (a later block of the same command)', kp(line('1..2', '|', 'ForEach-Object', '-Begin', '{', '}', '-Process', '{', K.sp, K.id, PID, '}')), 'loop');
  kdeny('PowerShell do { Stop-Process -Id <pid> } while ($x)', kp(line('do', '{', K.sp, K.id, PID, '}', 'while', '($x)')), 'loop');
  kdeny('PowerShell (1,2).ForEach({ Stop-Process -Id <pid> })', kp(j('(1,2).ForEach({ ', line(K.sp, K.id, PID), ' })')), 'loop');
  kdeny('cmd for %a in (1 2) do taskkill /PID <pid>', kp(cmdc('/c', line('for', '%a', 'in', '(1 2)', 'do', K.tk, K.pid, PID))), 'loop');
  allow('control: kill <pid> after a finished loop', kb(line('for', 'p', 'in', j('1', ';'), 'do', 'echo', j('$p', ';'), j('done', ';'), K.kill, PID)));
  allow('control: PowerShell Stop-Process -Id <pid> after a foreach block', kp(line('foreach', '($p in 1,2)', '{', 'Write-Output', '$p', j('}', ';'), K.sp, K.id, PID)));
  // every process or a process group
  kdeny('kill -9 -1 (every process)', kb(line(K.kill, '-9', '-1')), 'all');
  kdeny('kill -- -1', kb(line(K.kill, '--', '-1')), 'all');
  kdeny('killall5', kb(line(K.ka5, '-9')), 'all');
  kdeny('Stop-Process -Id -1', kp(line(K.sp, K.id, '-1')), 'all');
  kdeny('kill 0 (the process group)', kb(line(K.kill, '0')), 'group');
  kdeny('kill -TERM -- -<pid> (a negative PID: a group)', kb(line(K.kill, '-TERM', '--', j('-', PID))), 'group');
  kdeny('taskkill /PID 0', kp(line(K.tk, K.pid, '0')), 'group');
  // several PIDs in one command
  kdeny('kill <pid> <pid>', kb(line(K.kill, PID, PID2)), 'several');
  kdeny('kill {<pid>,<pid>} (a brace list)', kb(line(K.kill, j('{', PID, ',', PID2, '}'))), 'several');
  kdeny('taskkill /PID <pid> /PID <pid>', kp(line(K.tk, K.pid, PID, K.pid, PID2)), 'several');
  kdeny('Stop-Process -Id <pid>,<pid>', kp(line(K.sp, K.id, j(PID, ',', PID2))), 'several');
  // another computer or user, an option the fence cannot read
  kdeny('taskkill /S <host> /PID <pid>', kp(line(K.tk, '/S', 'host1', K.pid, PID)), 'remote');
  kdeny('tskill <pid> /SERVER:<host>', kp(line(K.tsk, PID, '/SERVER:host1')), 'remote');
  kdeny('taskkill /X <pid> (an unknown switch)', kp(line(K.tk, '/X', PID)), 'unknown');
  kdeny('npx kill-port --force <port> (an unknown option)', kb(line(K.npx, K.kp, '--force', '5101')), 'unknown');
  // by port: outside the lease, no lease, a port the fence cannot read, a port lookup
  kdeny('npx kill-port <a port outside the lease>', kb(line(K.npx, K.kp, '3000')), 'port');
  kdeny('npx kill-port <a lease port> <a port outside it>', kb(line(K.npx, K.kp, '5101', '3000')), 'port');
  kdeny('kill-port --port=<lease port>,<outside port>', kb(line(K.kp, j('--port=', '5101,3000'))), 'port');
  kdeny('npx kill-port <port> with no lease (the path fence 1 ctx)', kb(line(K.npx, K.kp, '5101'), ctx), 'port');
  kdeny('npx kill-port <port> with a lease that is no range', kb(line(K.npx, K.kp, '5101'), { ...ctx, ports: 'some-ports' }), 'port');
  kdeny('npx kill-port <port> with a lease array holding a word', kb(line(K.npx, K.kp, '5101'), { ...ctx, ports: [5101, 'x'] }), 'port');
  kdeny('npx kill-port <port> with a lease given as a bare number', kb(line(K.npx, K.kp, '5101'), { ...ctx, ports: 5101 }), 'port');
  kdeny('npx kill-port $PORT (a port the fence cannot read)', kb(line(K.npx, K.kp, '$PORT')), 'port');
  kdeny('npx kill-port (no port)', kb(line(K.npx, K.kp)), 'port');
  kdeny('pnpm kill-port <outside port>', kb(line('pnpm', K.kp, '3000')), 'port');
  kdeny('npx -c "kill-port <outside port>" (code npx runs)', kb(line(K.npx, '-c', dq(line(K.kp, '3000')))), 'port');
  kdeny('lsof -ti:<lease port> | xargs kill (lsof output piped to xargs)', kb(line(K.lsof, j('-ti:', '5101'), '|', K.xargs, K.kill)), 'port');
  kdeny('netstat -ano | grep <port> | awk ... | xargs kill (netstat output)', kb(line(K.netstat, '-ano', '|', 'grep', '5101', '|', 'awk', sq('{print $5}'), '|', K.xargs, K.kill)), 'port');
  kdeny('kill $(lsof -t -i:<port>) (a port lookup in a command substitution)', kb(line(K.kill, sub(line(K.lsof, '-t', j('-i:', '5101'))))), 'port');
  kdeny('Get-NetTCPConnection -LocalPort <port> | Select-Object -Expand OwningProcess | Stop-Process', kp(line(K.gnet, '-LocalPort', '5101', '|', 'Select-Object', '-ExpandProperty', 'OwningProcess', '|', K.sp)), 'port');
  kdeny('Stop-Process -Id (Get-NetTCPConnection -LocalPort <port>).OwningProcess', kp(line(K.sp, K.id, j('(', line(K.gnet, '-LocalPort', '5101'), ').OwningProcess'))), 'port');
  kdeny('fuser -k <port>/tcp', kb(line(K.fuser, '-k', j('5101', '/tcp'))), 'port');
  // by-name stops through member calls (% Kill, ForEach-Object Kill, { $_.Kill() }, .Kill(),
  // .ForEach('Kill')) and a Stop-Process reached through a pipe; the run's own stops stay allowed
  {
    const KM = j('Ki', 'll');
    const gpn = line(K.gps, K.node);
    kdeny('Get-Process <name> | % Kill', kp(line(gpn, '|', '%', KM)), 'call');
    kdeny('Get-Process <name> | ForEach-Object Kill', kp(line(gpn, '|', 'ForEach-Object', KM)), 'call');
    kdeny('Get-Process <name> | foreach Kill', kp(line(gpn, '|', 'foreach', KM)), 'call');
    kdeny('Get-Process <name> | ForEach-Object -MemberName Kill', kp(line(gpn, '|', 'ForEach-Object', '-MemberName', KM)), 'call');
    kdeny("Get-Process <name> | % 'Kill' (a quoted member)", kp(line(gpn, '|', '%', sq(KM))), 'call');
    kdeny('Get-Process <name> | % kill (any case)', kp(line(gpn, '|', '%', KM.toLowerCase())), 'call');
    kdeny('Get-Process <name> | % Kill -ArgumentList $true', kp(line(gpn, '|', '%', KM, '-ArgumentList', '$true')), 'call');
    kdeny('Get-Process <name> | ForEach-Object { $_.Kill() }', kp(line(gpn, '|', 'ForEach-Object', '{', j('$_.', KM, '()'), '}')), 'call');
    kdeny('Get-Process <name> | % { $_.kill() }', kp(line(gpn, '|', '%', '{', j('$_.', KM.toLowerCase(), '()'), '}')), 'call');
    kdeny('(Get-Process <name>).Kill()', kp(j('(', gpn, ').', KM, '()')), 'call');
    kdeny("(Get-Process <name>).ForEach('Kill')", kp(j('(', gpn, ").ForEach('", KM, "')")), 'call');
    kdeny('Get-Process <name> | % { $_."Kill"() } (a quoted method name)', kp(line(gpn, '|', '%', '{', j('$_.', dq(KM), '()'), '}')), 'call');
    kdeny('Get-Process <name> | % { $_.Kill.Invoke() }', kp(line(gpn, '|', '%', '{', j('$_.', KM, '.Invoke()'), '}')), 'call');
    kdeny('(Get-Process <name>).Kill.Invoke()', kp(j('(', gpn, ').', KM, '.Invoke()')), 'call');
    kdeny('Get-Process <name> | % { $_.$m() } (a method the fence cannot read)', kp(line(gpn, '|', '%', '{', '$_.$m()', '}')), 'call');
    kdeny('Get-Process <name> | % -M Kill (a parameter prefix)', kp(line(gpn, '|', '%', '-M', KM)), 'call');
    kdeny('Get-CimInstance <process class> | % Terminate', kp(line(K.gcim, K.proc, '|', '%', K.term)), 'call');
    kdeny('Get-Process <name> | % $m (a member the fence cannot read)', kp(line(gpn, '|', '%', '$m')), 'call');
    kdeny('Get-Process <name> | % @a (splatted parameters)', kp(line(gpn, '|', '%', '@a')), 'call');
    kdeny('powershell -Command "Get-Process <name> | % Kill" from Bash', kb(line('powershell', '-Command', dq(line(gpn, '|', '%', KM)))), 'call');
    kdeny('Get-Process <name> | Stop-Process -Force', kp(line(gpn, '|', K.sp, '-Force')), 'pipe');
    kdeny('Get-Process <name> | & Stop-Process (the call operator)', kp(line(gpn, '|', '&', K.sp)), 'pipe');
    kdeny('Get-Process <name> | spps (an alias)', kp(line(gpn, '|', K.spps)), 'pipe');
    kdeny('$p = Get-Process <name>; $p | Stop-Process', kp(line('$p', '=', j(gpn, ';'), '$p', '|', K.sp)), 'pipe');
    allow("control: Stop-Process -Id <pid> -Force (one literal PID: the run's own)", kp(line(K.sp, K.id, PID, '-Force')));
    allow("control: taskkill /PID <pid> /T /F (the run's own)", kp(line(K.tk, K.pid, PID, '/T', '/F')));
    allow("control: Get-Process <name> | % Id; Stop-Process -Id <pid> (a member that stops nothing, then the run's own stop)", kp(line(gpn, '|', '%', j('Id', ';'), K.sp, K.id, PID)));
    allow('control: Get-Process <name> | ForEach-Object Name', kp(line(gpn, '|', 'ForEach-Object', 'Name')));
    allow('control: Get-Process <name> | % { $_.Id }', kp(line(gpn, '|', '%', '{', '$_.Id', '}')));
    allow('control: (Get-Date).AddDays(1); $h.$k = 1 (no method named by a variable is called)', kp(line('(Get-Date).AddDays(1);', '$h.$k', '=', '1')));
    allow("control: setsid kill <pid> and timeout 5 kill <pid> (the run's own, through a runner)", kb(line('setsid', K.kill, PID, '&&', 'timeout', '5', K.kill, PID)));
    kdeny('setsid pkill <name> (a runner keeps the stop rule)', kb(line('setsid', K.pk, K.node)), 'name');
    kdeny('nohup nice -n 5 killall <name>', kb(line('nohup', 'nice', '-n', '5', K.ka, K.node)), 'name');
    kdeny('watch -n 1 kill <pid> (watch runs it again and again: a loop)', kb(line('watch', '-n', '1', K.kill, PID)), 'loop');
    kdeny('watch -x kill <pid> (a loop with -x too)', kb(line('watch', '-x', K.kill, PID)), 'loop');
  }
  // order: the earlier fences answer first, and what a decision holds
  deny('taskkill /IM <name> > <outside> (write-outside answers first)', kp(line(K.tk, K.im, K.exe, '>', sq(out('k.txt')))), 'write-outside:redirect');
  check('no kill-not-own reason quotes a PID, a process name or the port lease', kseen.length > 40 && kseen.every((x) => ![PID, PID2, K.exe, LEASE].some((v) => x.reason.includes(v))), `${kseen.length} decisions`);
  const kalt = PATH_RULES['kill-not-own'] ? PATH_RULES['kill-not-own'].alternative : null;
  check('every kill-not-own decision carries the kill-not-own alternative', kseen.length > 40 && kseen.every((x) => x.alternative === kalt && x.alt === x.alternative));
  check('the kill-not-own alternative names one literal PID and kill-port on the lease', /one literal process ID/.test(String(kalt)) && /kill-port <port>/.test(String(kalt)));
}

// ---------- Partwise's own controls, the token, services, git clean, direct writers, opaque code ----------
// With sctx (the run's ctx, its outputs folder inside the state folder): a Write into the outputs folder passes and
// each control file is denied for a write, a truncation, a rename and a delete, through the tools, Bash and
// PowerShell. No call reads the token files, by any form the fence reads; each such deny carries the token
// alternative, not the credential one, so these cases stay out of seen. Partwise's own verbs, services, shutdown and
// logoff, git clean, the direct writers and opaque code as in tests/guard/guard-paths.mjs, here beside the stand-in
// home. Every stop, clean, download and code word is built from pieces, and the token files hold only FAKE.
{
  const RT = path.join(ST, 'runtime'), COMMS = path.join(ST, 'comms'), TASK = path.join(ST, 'tasks', '20260101-0900-a1b2');
  for (const d of [RT, COMMS, path.join(TASK, 'parts', '2'), path.join(WT, '.claude')]) fs.mkdirSync(d, { recursive: true });
  const TOK = j('tok', 'en');
  const TOKF = path.join(RT, TOK), TOKP = path.join(RT, j(TOK, '.5101'));
  const CTL = [
    ['runtime/modes.json', path.join(RT, 'modes.json')],
    ['runtime/spend-ledger.json', path.join(RT, 'spend-ledger.json')],
    ['runtime/paused-seats.json', path.join(RT, 'paused-seats.json')],
    ['runtime/run-settings.json', path.join(RT, 'run-settings.json')],
    ['runtime/events.jsonl', path.join(RT, 'events.jsonl')],
    ['runtime/guard-timeouts.jsonl', path.join(RT, 'guard-timeouts.jsonl')],
    ['the runtime server token', TOKF],
    ['a runtime server token for one port', TOKP],
    ['runtime/pause-hold.json', path.join(RT, 'pause-hold.json')],
    ['runtime/spend-mark.json', path.join(RT, 'spend-mark.json')],
    ['comms/violations.jsonl', path.join(COMMS, 'violations.jsonl')],
    ['a sibling guard log in comms', path.join(COMMS, 'violations-old.jsonl')],
    ['tasks/<id>/task.json', path.join(TASK, 'task.json')],
    ['the worktree .claude/settings.json', path.join(WT, '.claude', 'settings.json')],
    ['the worktree .claude/settings.local.json', path.join(WT, '.claude', 'settings.local.json')],
  ];
  // the other half from the paths suite exists on disk here; the token files exist and hold only FAKE
  CTL.forEach(([, f], k) => { if (k % 2 === 1) fs.writeFileSync(f, '{}\n'); });
  fs.writeFileSync(TOKF, FAKE);
  fs.writeFileSync(TOKP, FAKE);
  const ZQ = path.join(WT, 'src', 'zq.json');
  const FORMS = [
    ['the Write tool', (f) => pathDecision('Write', { file_path: f, content: '{}' }, sctx), 'write-outside:write'],
    ['the NotebookEdit tool', (f) => pathDecision('NotebookEdit', { notebook_path: f, new_source: 'x' }, sctx), 'write-outside:notebookedit'],
    ['a truncation by : > (Bash)', (f) => sbash(line(':', '>', bq(f))), 'write-outside:redirect'],
    ['a truncation by truncate -s 0 (Bash)', (f) => sbash(line('truncate', '-s', '0', bq(f))), 'write-outside:truncate'],
    ['a truncation by Clear-Content (PowerShell)', (f) => spwsh(line('Clear-Content', '-LiteralPath', sq(f))), 'write-outside:clear-content'],
    ['a rename of it by mv (Bash)', (f) => sbash(line('mv', bq(f), bq(ZQ))), 'write-outside:mv'],
    ['a rename of it by Rename-Item (PowerShell)', (f) => spwsh(line('Rename-Item', '-Path', sq(f), '-NewName', 'zq.json')), 'write-outside:rename-item'],
    ['a copy over it by Copy-Item (PowerShell)', (f) => spwsh(line('Copy-Item', sq(ZQ), sq(f))), 'write-outside:copy-item'],
    ['a delete by rm (Bash)', (f) => sbash(line(W.rm, bq(f))), 'write-outside:control-delete'],
    ['a delete by Remove-Item (PowerShell)', (f) => spwsh(line(j('Remove', '-Item'), '-LiteralPath', sq(f))), 'write-outside:control-delete'],
    ['a delete by cmd del', (f) => spwsh(cmdc('/c', line(j('d', 'el'), f))), 'write-outside:control-delete'],
  ];
  const cseen = [];
  for (const [what, f] of CTL) for (const [form, run, rule] of FORMS) { const d = run(f); if (d) cseen.push(d); deny(`${form} on ${what}`, d, rule); }
  check("every control file deny names Partwise's own controls in its alternative", cseen.length === CTL.length * FORMS.length && cseen.every((x) => /Partwise's own controls/.test(x.alternative) && x.alt === x.alternative));
  check('no control file deny reason holds the text of a file', cseen.every((x) => !x.reason.includes(FAKE)));
  allow('the Write tool into the outputs folder', pathDecision('Write', { file_path: path.join(OUTPUTS, 'r.md'), content: 'x' }, sctx));
  allow('a truncation, a rename and a delete in the outputs folder (Bash)', sbash(line(':', '>', bq(path.join(OUTPUTS, 'r.md')), '&&', 'mv', bq(path.join(OUTPUTS, 'r.md')), bq(path.join(OUTPUTS, 's.md')), '&&', W.rm, bq(path.join(OUTPUTS, 's.md')))));
  allow('Clear-Content, Rename-Item and Remove-Item in the outputs folder (PowerShell)', spwsh(line('Clear-Content', sq(path.join(OUTPUTS, 'r.md')), ';', 'Rename-Item', sq(path.join(OUTPUTS, 'r.md')), 's.md', ';', j('Remove', '-Item'), sq(path.join(OUTPUTS, 's.md')))));
  deny("the Write tool into a sibling part's outputs folder", pathDecision('Write', { file_path: path.join(TASK, 'parts', '2', 'r.md'), content: 'x' }, sctx), 'write-outside:write');
  deny('a redirect into the state folder beside the outputs folder', sbash(line('echo', 'x', '>', bq(path.join(ST, 'notes.md')))), 'write-outside:redirect');

  // the token files are never read
  const tseen = [];
  const tdeny = (name, d) => { if (d) tseen.push(d); deny(name, d, 'secret-read:token'); };
  tdeny('Read the token', read(TOKF));
  tdeny('Read a token for one port', read(TOKP));
  tdeny('Read the token through.. from the outputs folder', read(j(OUTPUTS, path.sep, '..', path.sep, 'runtime', path.sep, TOK)));
  tdeny('Grep in the runtime folder', pathDecision('Grep', { pattern: 'x', path: RT }, sctx));
  tdeny('the Grep tool over the whole state folder (searched whole)', pathDecision('Grep', { pattern: 'x', path: ST }, sctx));
  allow('control: the Grep tool over the outputs folder', pathDecision('Grep', { pattern: 'x', path: OUTPUTS }, sctx));
  tdeny('bash grep -r over the whole state folder (a recursive search reads it whole)', sbash(line('grep', '-r', 'x', bq(ST))));
  tdeny('bash grep -Rn over the folder that holds the state folder', sbash(line('grep', '-Rn', 'x', bq(path.dirname(ST)))));
  tdeny('bash grep --recursive and grep -d recurse over the state folder', sbash(line('grep', '--recursive', 'x', bq(ST))) && sbash(line('grep', '-d', 'recurse', 'x', bq(ST))));
  tdeny('rg over the whole state folder (rg searches recursively)', sbash(line('rg', 'x', bq(ST))));
  tdeny('PowerShell rg over the whole state folder', spwsh(line('rg', 'x', sq(ST))));
  tdeny('bash cd into the state folder, then grep -r with no folder named (it searches where it runs)', sbash(line('cd', bq(ST), '&&', 'grep', '-r', 'x')));
  allow('control: grep -r over the outputs folder and the worktree, and grep without -r naming the folder above', sbash(line('grep', '-r', 'x', bq(OUTPUTS), bq(WT))) || sbash(line('grep', 'x', bq(path.dirname(ST)))));
  tdeny('Glob * in the runtime folder', pathDecision('Glob', { pattern: '*', path: RT }, sctx));
  tdeny('Glob **/<token> under the state folder', pathDecision('Glob', { pattern: j('**/', TOK), path: ST }, sctx));
  tdeny('bash cat the token', sbash(line('cat', bq(TOKF))));
  tdeny('bash cat runtime/* (a wildcard over it)', sbash(line('cat', j(bq(RT), '/*'))));
  tdeny('bash cat runtime/$X (a part the fence cannot read)', sbash(line('cat', j(bq(RT), '/$X'))));
  tdeny('bash head -c 8 on the token for one port', sbash(line('head', '-c', '8', bq(TOKP))));
  tdeny('PowerShell Get-Content the token for one port', spwsh(line('Get-Content', sq(TOKP))));
  tdeny('PowerShell gc runtime\\tok* (a wildcard)', spwsh(line('gc', sq(path.join(RT, j('tok', '*'))))));
  tdeny('cmd type the token', spwsh(cmdc('/c', line('type', TOKF))));
  tdeny('Get-ChildItem of the runtime folder itself (protected whole)', spwsh(line('Get-ChildItem', sq(RT))));
  tdeny('tar -cf <outputs>/s.tar of the whole state folder (a folder read whole)', sbash(line('tar', '-cf', bq(path.join(OUTPUTS, 's.tar')), bq(ST))));
  tdeny('Compress-Archive -Path runtime into the outputs folder', spwsh(line('Compress-Archive', '-Path', sq(RT), '-DestinationPath', sq(path.join(OUTPUTS, 'r.zip')))));
  if (process.platform === 'win32') tdeny('Read the token in upper case', read(TOKF.toUpperCase()));
  const JRT = path.join(WT, 'jrt');
  let jrt = false;
  try { fs.symlinkSync(RT, JRT, 'junction'); jrt = true; } catch {}
  if (jrt) tdeny('bash cat <a worktree junction to runtime>/<token>', sbash(line('cat', j('jrt/', TOK))));
  else console.log('INFO a junction to runtime could not be made; that check is skipped');
  allow('control: Read runtime/modes.json and bash cat runtime/events.jsonl', read(path.join(RT, 'modes.json')) || sbash(line('cat', bq(path.join(RT, 'events.jsonl')))));
  allow('control: Read a file named like the token outside any runtime folder', read(path.join(WT, 'src', TOK)));
  check('every token deny carries the token alternative and no reason holds the text of a file', tseen.length >= 16 && tseen.every((x) => /server token/.test(x.alternative) && x.alternative !== PATH_RULES['secret-read'].alternative && x.alt === x.alternative && !x.reason.includes(FAKE)), `${tseen.length} decisions`);

  // Partwise's own verbs, then services and git clean
  const PW = j('part', 'wise');
  deny(`node <worktree>/bin/${PW}.mjs pause`, sbash(line('node', bq(path.join(WT, 'bin', j(PW, '.mjs'))), j('pa', 'use'))), 'write-outside:control-verb');
  deny(`npx ${PW} resume (PowerShell)`, spwsh(line('npx', PW, j('res', 'ume'))), 'write-outside:control-verb');
  allow(`control: node bin/${PW}.mjs status`, sbash(line('node', j('bin/', PW, '.mjs'), 'status')));
  const kalt = PATH_RULES['kill-not-own'].alternative;
  const sv = [
    ['Restart-Service', spwsh(line(j('Restart-', 'Service'), 'zqsvc')), 'service'],
    ['spsv (the Stop-Service alias)', spwsh(line(j('sp', 'sv'), 'zqsvc')), 'service'],
    ['net1 pause', sbash(line('net1', j('pa', 'use'), 'zqsvc')), 'service'],
    ['sc delete (cmd)', spwsh(cmdc('/c', line('sc', j('del', 'ete'), 'zqsvc'))), 'service'],
    ['sc with a verb the fence cannot read', sbash(line('sc', '$V', 'zqsvc')), 'service'],
    ['shutdown -r -t 0', sbash(line(j('shut', 'down'), '-r', '-t', '0')), 'shutdown'],
    ['logoff (PowerShell)', spwsh(j('log', 'off')), 'logoff'],
  ];
  for (const [name, d, form] of sv) deny(name, d, `kill-not-own:${form}`);
  check('each service, shutdown and logoff deny carries the kill-not-own alternative', sv.every(([, d]) => !!d && d.alternative === kalt && d.alt === d.alternative));
  allow('control: Get-Service and sc query', spwsh(line('Get-Service', ';', 'sc.exe', 'query', 'zqsvc')));
  const CL = j('cle', 'an');
  deny('git clean -xfd (any cluster order)', sbash(line('git', CL, '-xfd')), 'rm-recursive:git-clean');
  deny('git -C <the stand-in home> clean -fd', sbash(line('git', '-C', bq(HOMED), CL, '-fd')), 'rm-recursive:git-clean');
  deny('cd <the stand-in home> && git clean --force -d', sbash(line('cd', bq(HOMED), '&&', 'git', CL, '--force', '-d')), 'rm-recursive:git-clean');
  allow('control: git clean -fd and git clean -n -d (a dry run) in the worktree', sbash(line('git', CL, '-fd', '&&', 'git', CL, '-n', '-d')));

  // the direct writers, beside the stand-in home
  const U = j('ht', 'tps://zq-made-up.test/zq.bin'), CU = j('cu', 'rl'), WG = j('wg', 'et');
  deny(`curl -o <the home ${N.npmrc}>`, sbash(line(CU, '-s', '-o', bq(path.join(HOMED, N.npmrc)), U)), 'write-outside:curl');
  deny('wget -O <a file in the stand-in home>', sbash(line(WG, '-O', bq(path.join(HOMED, 'zq.bin')), U)), 'write-outside:wget');
  deny('tar -C <the stand-in home> -xf zq.tar (shape)', sbash(line('tar', '-C', bq(HOMED), '-xf', 'zq.tar')), 'write-outside:tar');
  sdeny(`tar -cf <outputs>/h.tar <the home ${N.aws} folder> (a folder read whole)`, sbash(line('tar', '-cf', bq(path.join(OUTPUTS, 'h.tar')), bq(path.join(HOMED, N.aws)))), CLI);
  sdeny(`Compress-Archive -Path <the home ${N.ssh} folder>`, spwsh(line('Compress-Archive', '-Path', sq(path.join(HOMED, N.ssh)), '-DestinationPath', sq(path.join(OUTPUTS, 's.zip')))), SSH);
  sdeny('tar -cf of the whole stand-in home', sbash(line('tar', '-cf', bq(path.join(OUTPUTS, 'h.tar')), bq(HOMED))), CLI);
  allow('control: tar -cf <outputs>/src.tar src', sbash(line('tar', '-cf', bq(path.join(OUTPUTS, 'src.tar')), 'src')));
  deny('npm config set of a registry token (shape)', sbash(line('npm', 'config', 'set', j('//zq-made-up.test/:_auth', 'Token'), 'ZqMadeUpValue1')), 'write-outside:npm-config');
  deny('npm config edit', spwsh(line('npm', 'config', 'edit')), 'write-outside:npm-config');
  deny('Expand-Archive <zip> <the stand-in home>', spwsh(line('Expand-Archive', 'zq.zip', sq(HOMED))), 'write-outside:expand-archive');
  deny('Invoke-RestMethod -OutFile <the stand-in home>', spwsh(line(j('Invoke-', 'RestMethod'), U, '-OutFile', sq(path.join(HOMED, 'zq.json')))), 'write-outside:invoke-restmethod');
  deny('reg import', spwsh(line('reg', 'import', 'zq.reg')), 'write-outside:reg');

  // opaque code is refused before what it may read is judged
  const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');
  deny(`-EncodedCommand that holds a read of the home ${N.npmrc}`, sbash(line('powershell', j('-Encoded', 'Command'), enc(line('Get-Content', sq(path.join(HOMED, N.npmrc)))))), 'write-outside:encoded');
  deny('iex with a literal string', spwsh(line(j('i', 'ex'), dq('Get-Date'))), 'write-outside:invoke-expression');
  deny('. <(a download) (source by a dot)', sbash(line('.', j('<(', line(CU, '-s', U), ')'))), 'write-outside:source');
  deny('bash < <(a download)', sbash(line('bash', '<', j('<(', line(WG, '-qO-', U), ')'))), 'write-outside:bash');
  allow('control: Get-Date | Out-String and powershell -Command Get-Date', spwsh(line('Get-Date', '|', 'Out-String', ';', 'powershell', '-Command', 'Get-Date')));

  // beside the token and the stand-in home: a link to a control file or the token made
  // inside the outputs folder, sc with a computer name, git clean in a work tree that GIT_WORK_TREE or GIT_DIR moves,
  // a script name that may become bin/partwise.mjs, and a quoted assignment prefix before a read
  const LX = path.join(OUTPUTS, 'lx.json'), CP = j('c', 'p');
  deny('cp -l <the token> <outputs>/lx (a hard link: the source counts as written)', sbash(line(CP, '-l', bq(TOKF), bq(LX))), 'write-outside:cp');
  deny('cp --symbolic-link <runtime/modes.json> <outputs>/lx', sbash(line(CP, '--symbolic-link', bq(path.join(RT, 'modes.json')), bq(LX))), 'write-outside:cp');
  deny('link <comms/violations.jsonl> <outputs>/lx (PowerShell)', spwsh(line(j('li', 'nk'), sq(path.join(COMMS, 'violations.jsonl')), sq(LX))), 'write-outside:link');
  deny('fsutil hardlink create <outputs>/lx <tasks/<id>/task.json>', spwsh(line(j('fs', 'util'), 'hardlink', 'create', sq(LX), sq(path.join(TASK, 'task.json')))), 'write-outside:fsutil');
  allow('control: cp -l inside the outputs folder', sbash(line(CP, '-l', bq(path.join(OUTPUTS, 'r1.md')), bq(path.join(OUTPUTS, 'r2.md')))));
  deny('sc.exe \\\\<name> stop', spwsh(line('sc.exe', j('\\\\', 'zqhost'), j('st', 'op'), 'zqsvc')), 'kill-not-own:service');
  allow('control: sc.exe \\\\<name> query', spwsh(line('sc.exe', j('\\\\', 'zqhost'), 'query', 'zqsvc')));
  deny('GIT_WORK_TREE=<the stand-in home> git clean -fd', sbash(line(j('GIT_WORK', '_TREE=', bq(HOMED)), 'git', CL, '-fd')), 'rm-recursive:git-clean');
  deny('GIT_DIR=<the stand-in home>/.git git clean -df (no work tree named)', sbash(line(j('GIT_', 'DIR=', bq(path.join(HOMED, '.git'))), 'git', CL, '-df')), 'rm-recursive:git-clean');
  allow('control: GIT_WORK_TREE=src git clean -fd', sbash(line(j('GIT_WORK', '_TREE=src'), 'git', CL, '-fd')));
  deny(`node bin/${PW.slice(0, 4)}*.mjs pause (a wildcard that can name it)`, sbash(line('node', j('bin/', PW.slice(0, 4), '*.mjs'), j('pa', 'use'))), 'write-outside:control-verb');
  allow(`control: node bin/${PW.slice(0, 4)}*.mjs status`, sbash(line('node', j('bin/', PW.slice(0, 4), '*.mjs'), 'status')));
  sdeny(`assignment prefix: X='y' cat <the home ${N.npmrc}> stays a read`, sbash(line(j('X=', sq('y')), 'cat', bq(path.join(HOMED, N.npmrc)))), CLI);

  // a subscript prefix (X[0]=y) and env's own words no longer hide the command after them
  const XS = j('X[', '0]=y'), RMW = j('r', 'm'), MJ = path.join(RT, 'modes.json');
  deny('prefix X[0]=y: rm <runtime/modes.json>', sbash(line(XS, RMW, bq(MJ))), 'write-outside:control-delete');
  deny('prefix X[0]=y: kill 4', sbash(line(XS, j('ki', 'll'), '4')), 'kill-not-own:system');
  deny('prefix X[0]=y: git clean -fdx', sbash(line(XS, 'git', CL, '-fdx')), 'rm-recursive:git-clean');
  deny('prefix X[0]=y: cp <file> over <tasks/<id>/task.json>', sbash(line(XS, CP, 'src/a.txt', bq(path.join(TASK, 'task.json')))), 'write-outside:cp');
  sdeny(`prefix X[0]=y: cat <the home ${N.npmrc}> stays a read`, sbash(line(XS, 'cat', bq(path.join(HOMED, N.npmrc)))), CLI);
  deny('env - rm -f <runtime/modes.json> (- alone is -i)', sbash(line('env', '-', RMW, '-f', bq(MJ))), 'write-outside:control-delete');
  deny('env -iu X rm <the token> (a cluster, -u takes X)', sbash(line('env', '-iu', 'X', RMW, bq(TOKF))), 'write-outside:control-delete');
  deny(`xargs: echo pause | xargs node bin/${PW}.mjs (the verb comes from the pipe)`, sbash(line('echo', j('pa', 'use'), '|', j('xar', 'gs'), 'node', j('bin/', PW, '.mjs'))), 'write-outside:control-verb');
  allow(`xargs control: echo x | xargs node bin/${PW}.mjs status`, sbash(line('echo', 'x', '|', j('xar', 'gs'), 'node', j('bin/', PW, '.mjs'), 'status')));
  deny('stdin code: source /dev/stdin <<< "$(a download)"', sbash(line('source', '/dev/stdin', '<<<', `"${j('$(', line(CU, '-s', U), ')')}"`)), 'write-outside:source');
  allow("stdin code control: source /dev/stdin <<< 'echo hi'", sbash(line('source', '/dev/stdin', '<<<', sq('echo hi'))));
  deny('CDPATH: CDPATH=<the stand-in home> cd src && echo x > zq.txt', sbash(line(j('CDPATH=', bq(HOMED)), 'cd', 'src', '&&', 'echo', 'x', '>', 'zq.txt')), 'write-outside:redirect');
  allow('CDPATH control: cd src && echo x > zq.txt', sbash(line('cd', 'src', '&&', 'echo', 'x', '>', 'zq.txt')));
  if (jrt && !process.argv.includes('--keep')) { try { fs.rmdirSync(JRT); } catch { try { fs.unlinkSync(JRT); } catch {} } }
}

// ---------- nothing was run or written ----------
check('the outside folder is untouched (nothing was run)', fs.readFileSync(SENTINEL, 'utf8') === 'keep\n' && fs.readdirSync(OUT).length === 1);
const git = gitStatus();
if (git.status === 0 && gitBefore !== null) check('nothing was written into the repo', gitBefore === git.stdout);
else console.log('INFO git status did not answer; the repo check is skipped');

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
