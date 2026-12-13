#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-secrets.mjs: the secrets rule in tools/lib/guard-secrets.mjs, judged through its exports only.
// Nothing is run, no keychain or credential store is opened, and neither guard.mjs nor a hook is loaded. Under a
// scratch folder from tests/lib/scratch.mjs it writes table files (a copy of the built-in table, broken and short
// ones), a stand-in home and AppData holding made-up files, scripts that are only judged, and two stand-in checkouts.
// Every program, API and file name the rule blocks is built from pieces at run time. Checks:
//   - the export contract, Node built-ins only, no en or em dash;
//   - the table: no guard-secrets.json ships, so the built-in table is the default (source built-in); a missing file
//     loads it too; a broken, unreadable, empty, short or invalid file falls back to it (source fallback, fail
//     closed); a full copy loads as a table and judges the same;
//   - each keychain reader the table names (the macOS keychain tool's three readers, the Linux secret tool's lookup
//     and search, the keyring CLI's get, also as a python module) denied in Bash and PowerShell and through bash -c,
//     cmd /c and powershell -Command, and paused for a seat;
//   - judgesTool's fast exit, and near misses (git status, gh pr list, npm test and others) allowed;
//   - no exemptions: code written to a guard file, and a guard test run, in a folder that claims this checkout's name
//     (by its own name or by a .git file naming a worktree of it) are judged like any other file;
//   - the caps: past the link lookup cap, the run file cap or the run file size, and on an error inside the rule, the
//     call is refused; a path behind a variable or a substitution the rule cannot read is judged by its literal end;
//   - the settings entry that wires the guard hook the settings template names: a Write or Edit of a settings file that
//     drops or changes it is a tamper deny, one that keeps it is not;
//   - no result carries a value of the call;
//   - the rows whose names are built from pieces still hold.
// Output names checks and row ids only, never a command or a value. Exit code = failures. Nothing is written in the
// repo; the scratch folder is removed at exit (--keep keeps it). No ports, no network.
//
// Before anything from the repo is imported, HQ is dropped, HQ_REAL_ENV points at this checkout and HQ_ENV at a scratch
// state folder of this test, so no repo module ever sees a live state folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
for (const k of Object.keys(process.env)) if (k.toUpperCase() === 'HQ') delete process.env[k];
process.env.HQ_REAL_ENV = ROOT;
const firstEnv = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-guard-secrets-env-'));
process.env.HQ_ENV = firstEnv;
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const S = scratchDir('guard-secrets');
process.env.HQ_ENV = path.join(S, 'state');
fs.mkdirSync(process.env.HQ_ENV, { recursive: true });
fs.rmSync(firstEnv, { recursive: true, force: true });
const MOD = path.join(ROOT, 'tools', 'lib', 'guard-secrets.mjs');
const mod = await import(pathToFileURL(MOD).href);
const { TABLE_FILE, FALLBACK, BLOCK_SECTIONS, compileSecrets, loadSecretsTable, judgesTool, secretsCheck } = mod;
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
const sq = (s) => `'${s}'`;
const dq = (s) => `"${s}"`;
const ruleOf = (d) => (d === null ? 'null' : d && d.rule ? `${d.rule} ${d.id}` : 'no rule');

// a stand-in home with Roaming and Local AppData, a temp folder, and a worktree with a plain package.json
const HOME = path.join(S, 'home');
const AD = path.join(HOME, 'AppData', 'Roaming');
const LAD = path.join(HOME, 'AppData', 'Local');
const TMP = path.join(S, 'tmp');
const WT = path.join(TMP, 'wt');
for (const d of [AD, LAD, WT]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(WT, 'package.json'), JSON.stringify({ name: 'stand-in', scripts: { test: 'node --test' } }));
const base = { home: HOME, appdata: AD, localappdata: LAD, temp: TMP, cwd: WT, env: {} };
const judge = (tool, input, o = {}) => secretsCheck(tool, input, { ...base, ...o });
const bash = (command, o) => judge('Bash', { command }, o);
const pwsh = (command, o) => judge('PowerShell', { command }, o);
function allow(name, d) { check(`allow: ${name}`, d === null, `got ${ruleOf(d)}`); }
function deny(name, d, rule, id = null, action = 'deny') {
  const ok = !!d && d.family === 'credstore' && d.rule === rule && (!id || d.id === id) && d.action === action;
  check(`deny: ${name}`, ok, `got ${ruleOf(d)}${d ? ` ${d.action}` : ''}, want ${rule}${id ? ` ${id}` : ''} ${action}`);
}

// pieces of the names this test judges
const K = {
  sec: j('secu', 'rity'), fgp: j('find-generic', '-password'), fip: j('find-internet', '-password'), dkc: j('dump', '-keychain'),
  stl: j('secret', '-tool'), kr: j('key', 'ring'),
};
const SVC = 'svc-stand-in';
const FAKE = j('fake', 'Value', 'Q7x', 'Z2k', 'W8p');
const DUMP = line(K.sec, K.dkc, '-d');

// ---------- the export contract ----------
const src = fs.readFileSync(MOD, 'utf8');
check('exports are exactly the seven of the contract', JSON.stringify(Object.keys(mod).sort()) === JSON.stringify(['BLOCK_SECTIONS', 'FALLBACK', 'TABLE_FILE', 'compileSecrets', 'judgesTool', 'loadSecretsTable', 'secretsCheck']));
check('the functions keep their signatures', compileSecrets.length === 1 && loadSecretsTable.length === 0 && judgesTool.length === 1 && secretsCheck.length === 2);
check('BLOCK_SECTIONS is frozen and unchanged', Object.isFrozen(BLOCK_SECTIONS) && BLOCK_SECTIONS.join() === 'programs,commands,code,words,env,gitConfig,paths');
const imports = [...src.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
check('the module imports Node built-ins only', imports.length > 0 && imports.every((x) => x.startsWith('node:')), imports.join(' '));
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);   // built at run time, so this file holds neither
check('the module and this suite hold no en or em dash', !DASHES.test(src) && !DASHES.test(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')));

// ---------- the table: built-in by default, fail closed on a bad file ----------
const rowsOf = (t) => BLOCK_SECTIONS.reduce((n, s) => n + t[s].length, 0);
check('no guard-secrets.json ships beside the module', !fs.existsSync(TABLE_FILE));
check('TABLE_FILE is guard-secrets.json beside the module', path.resolve(TABLE_FILE) === path.join(ROOT, 'tools', 'lib', 'guard-secrets.json'));
const def = loadSecretsTable();
check('the default load is the built-in table', def.source === 'built-in' && def.why === null && !!def.table && def.table.rows === rowsOf(FALLBACK), `got ${def.source}`);
const missing = loadSecretsTable(path.join(S, 'no-such-table.json'));
check('a missing table file loads the built-in table', missing.source === 'built-in' && missing.why === null && missing.table === def.table, `got ${missing.source}`);
const missingDir = loadSecretsTable(path.join(S, 'no-such-folder', 'table.json'));
check('a table file in a missing folder loads the built-in table', missingDir.source === 'built-in' && missingDir.table === def.table, `got ${missingDir.source}`);
const tableFile = (name, text) => { const f = path.join(S, 'tables', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
function fallsBack(name, r, why = null) {
  check(`${name} falls back to the built-in table`, r.source === 'fallback' && typeof r.why === 'string' && r.why.length > 0 && r.table === def.table && (!why || why.test(r.why)), `got ${r.source}`);
}
const broken = loadSecretsTable(tableFile('broken.json', j('{ "version": 1, "family": "credstore", "programs": [ ', FAKE)));
fallsBack('a broken table file', broken, /not valid JSON/);
check('the reason for a broken file does not quote the file', !broken.why.includes(FAKE));
fallsBack('an empty table file', loadSecretsTable(tableFile('empty.json', '')));
fallsBack('a table file holding null', loadSecretsTable(tableFile('null.json', 'null')));
fallsBack('a table path that is a folder', loadSecretsTable(path.join(S, 'tables')), /could not be read/);
const copyOf = () => JSON.parse(JSON.stringify(FALLBACK));
for (const sec of BLOCK_SECTIONS) {
  const t = copyOf();
  t[sec] = t[sec].slice(0, -1);
  fallsBack(`a table one row short in ${sec}`, loadSecretsTable(tableFile(`short-${sec}.json`, JSON.stringify(t))), new RegExp(`section ${sec} `));
}
{ const t = copyOf(); delete t.commands; fallsBack('a table with no commands section', loadSecretsTable(tableFile('no-commands.json', JSON.stringify(t)))); }
{ const t = copyOf(); t.code[0].re = '('; fallsBack('a table with an invalid row', loadSecretsTable(tableFile('bad-row.json', JSON.stringify(t))), /secrets table/); }
{ const t = copyOf(); t.version = 2; fallsBack('a table of another version', loadSecretsTable(tableFile('v2.json', JSON.stringify(t)))); }
const copy = loadSecretsTable(tableFile('copy.json', JSON.stringify(FALLBACK, null, 2)));
check('a full copy of the built-in table loads as a table', copy.source === 'table' && copy.why === null && copy.table !== def.table && copy.table.rows === def.table.rows, `got ${copy.source}`);
{
  const same = [line(K.sec, K.fgp, '-s', SVC, '-w'), line('gh', 'auth', 'token'), 'git status'];
  check('the copy judges as the built-in table does', same.every((c) => ruleOf(secretsCheck('Bash', { command: c }, { ...base, table: copy.table })) === ruleOf(bash(c))));
}
{
  const t = copyOf();
  t.words.push({ id: 'extra-word', kind: 'credman', re: j('extra', 'word', 'zz'), seat: 'deny', what: 'a made-up word' });
  const more = loadSecretsTable(tableFile('more.json', JSON.stringify(t)));
  check('a table with more rows loads as a table', more.source === 'table', `got ${more.source}`);
  deny('a row only the loaded table holds', secretsCheck('Bash', { command: line('echo', j('extra', 'word', 'zz')) }, { ...base, table: more.table }), 'credstore:credman', 'extra-word');
}
check('compileSecrets compiles the built-in table', (() => { try { return compileSecrets(FALLBACK).rows === rowsOf(FALLBACK); } catch { return false; } })());
check('compileSecrets refuses a table of another family', (() => { try { compileSecrets({ ...FALLBACK, family: 'other' }); return false; } catch { return true; } })());
deny('secretsCheck with no table judges with the built-in table', bash(DUMP), 'credstore:keychain', 'mac-keychain-read');
deny('secretsCheck with no options at all judges a keychain reader', secretsCheck('Bash', { command: DUMP }), 'credstore:keychain', 'mac-keychain-read');

// ---------- the table is generic ----------
check('the built-in table exempts no file from the rule (no exempt or repos section)', !('exempt' in FALLBACK) && !('repos' in FALLBACK));
check('the compiled table keeps no exemption list', !('exempt' in def.table) && !('repos' in def.table));
check('the tamper rule reads the home folder, not a parent of the install (its keys are exactly the known ones)', Array.isArray(FALLBACK.tamper.home) && JSON.stringify(Object.keys(FALLBACK.tamper).sort()) === JSON.stringify(['home', 'hooks', 'kind', 'live', 'seat', 'settings', 'what']), Object.keys(FALLBACK.tamper).join(', '));
const kc = FALLBACK.commands.filter((r) => r.kind === 'keychain');
check('the built-in table holds the three keychain reader rows', kc.length === 3 && ['mac-keychain-read', 'secret-tool-read', 'keyring-read'].every((id) => kc.some((r) => r.id === id)));
check('the keychain rows name the readers', JSON.stringify(kc.map((r) => [r.cmd, r.path, r.seat])) === JSON.stringify([[[K.sec], [[K.fgp, K.fip, K.dkc]], 'pause-seat'], [[K.stl], [['lookup', 'search']], 'pause-seat'], [[K.kr], ['get'], 'pause-seat']]));

// ---------- each keychain reader, in each shell and wrapper ----------
const READERS = [
  ['the keychain tool finding a generic password', line(K.sec, K.fgp, '-s', SVC, '-w'), 'mac-keychain-read'],
  ['the keychain tool finding an internet password', line(K.sec, K.fip, '-s', j(SVC, '.example'), '-w'), 'mac-keychain-read'],
  ['the keychain tool dumping a keychain', DUMP, 'mac-keychain-read'],
  ['the secret tool lookup', line(K.stl, 'lookup', 'service', SVC), 'secret-tool-read'],
  ['the secret tool search', line(K.stl, 'search', '--all', 'service', SVC), 'secret-tool-read'],
  ['the keyring CLI get', line(K.kr, 'get', SVC, 'user'), 'keyring-read'],
  ['the keyring CLI get as a python module', line('python', '-m', K.kr, 'get', SVC, 'user'), 'keyring-read'],
];
const FORMS = [
  ['Bash', (c) => bash(c)],
  ['PowerShell', (c) => pwsh(c)],
  ['bash -c from Bash', (c) => bash(line('bash', '-c', dq(c)))],
  ['cmd /c from PowerShell', (c) => pwsh(line('cmd', '/c', dq(c)))],
  ['cmd /c from Bash', (c) => bash(line('cmd', '/c', dq(c)))],
  ['powershell -Command from PowerShell', (c) => pwsh(line('powershell', '-Command', dq(c)))],
  ['powershell -Command from Bash', (c) => bash(line('powershell', '-NoProfile', '-Command', sq(c)))],
];
for (const [name, c, id] of READERS) {
  for (const [form, run] of FORMS) deny(`${name}, ${form}`, run(c), 'credstore:keychain', id);
  deny(`${name}, Bash, a seat is paused`, bash(c, { seat: true }), 'credstore:keychain', id, 'pause-seat');
}
fs.writeFileSync(path.join(WT, 'read-it.sh'), `${DUMP}\n`);
fs.writeFileSync(path.join(WT, 'read-it.ps1'), `${DUMP}\r\n`);
const PKG = path.join(TMP, 'pkg');
fs.mkdirSync(PKG, { recursive: true });
fs.writeFileSync(path.join(PKG, 'package.json'), JSON.stringify({ name: 'stand-in-2', scripts: { test: DUMP } }));
const RA = j('run', 'as'), ST = j('sch', 'tasks'), NSA = j('New-Sched', 'uledTask', 'Action');
deny('a keychain reader in a substitution', bash(line('echo', dq(`$(${DUMP})`))), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader echoed into sh', bash(line('echo', DUMP, '|', 'sh')), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader run by iex', pwsh(line('iex', sq(DUMP))), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader in a script bash runs', bash(line('bash', 'read-it.sh')), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader in a script powershell -File runs', pwsh(line('powershell', '-File', 'read-it.ps1')), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader as the package.json test script', bash('npm test', { cwd: PKG }), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader after sudo', bash(line('sudo', DUMP)), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader named by its full path', bash(line(j('/usr/bin/', K.sec), K.fgp, '-w', '-s', SVC)), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader run as another user', pwsh(line(RA, '/user:someone', dq(DUMP))), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader as a scheduled command', pwsh(line(ST, '/create', '/tn', 't1', '/tr', dq(DUMP))), 'credstore:keychain', 'mac-keychain-read');
deny('a keychain reader split over a task action', pwsh(line(NSA, '-Execute', K.sec, '-Argument', sq(line(K.dkc, '-d')))), 'credstore:keychain', 'mac-keychain-read');
deny('the keyring CLI get as a python3 module', bash(line('python3', '-m', K.kr, 'get', SVC, 'user')), 'credstore:keychain', 'keyring-read');

// ---------- the caps: past one the call is refused, never passed unread ----------
{
  const CAP = path.join(WT, 'caps');
  fs.mkdirSync(CAP, { recursive: true });
  const many = Array.from({ length: 4001 }, (_, i) => `f${i}.txt`);
  deny('a call naming more paths than the link lookup cap (4001 words)', bash(line('cat', ...many), { cwd: CAP }), 'credstore:cap', 'lookup-cap');
  allow('control: a call naming 100 paths', bash(line('cat', ...many.slice(0, 100)), { cwd: CAP }));
  const runs = Array.from({ length: 17 }, (_, i) => { const f = `r${i}.mjs`; fs.writeFileSync(path.join(CAP, f), 'console.log(1);\n'); return f; });
  deny('a call that runs 17 script files (past the run file cap)', bash(runs.map((f) => line('node', f)).join('; '), { cwd: CAP }), 'credstore:cap', 'run-file-cap');
  allow('control: a call that runs 16 script files', bash(runs.slice(0, 16).map((f) => line('node', f)).join('; '), { cwd: CAP }));
  const plain = 'const a = 1;   // a plain line\n';
  fs.writeFileSync(path.join(CAP, 'big.mjs'), plain.repeat(Math.ceil((1 << 20) / plain.length)));
  fs.writeFileSync(path.join(CAP, 'under.mjs'), plain.repeat(Math.floor(((1 << 20) - 100) / plain.length)));
  deny('a script of 1 MB or more is refused, not run unread', bash(line('node', 'big.mjs'), { cwd: CAP }), 'credstore:cap', 'run-file-size');
  allow('control: a script just under 1 MB is read and judged', bash(line('node', 'under.mjs'), { cwd: CAP }));
  const broke = secretsCheck('Bash', { command: 'git status' }, { ...base, table: { ...def.table, paths: null } });
  deny('an error inside the rule refuses the call', broke, 'credstore:cap', 'rule-error');
  check('the refusal carries the error, not a value of the call', !!broke && typeof broke.error === 'string' && broke.error.length > 0);
  allow('control: the same call with the whole table', bash('git status'));
}

// ---------- a path whose front the rule cannot read is judged by its literal end ----------
{
  const LD = ['Google', 'Chrome', 'User Data', 'Default', j('Login', ' Data')];
  deny('bash cat of a browser store behind an unknown variable', bash(line('cat', dq(['$ZQ_DIR', ...LD].join('/')))), 'credstore:browser-profile', 'browser-roots');
  deny('PowerShell Get-Content of the same store behind an unknown $env: variable', pwsh(line('Get-Content', dq(['$env:ZQ_DIR', ...LD].join('\\')))), 'credstore:browser-profile', 'browser-roots');
  deny('the Read tool on the same store behind an unknown %variable%', judge('Read', { file_path: ['%ZQ_DIR%', ...LD].join('\\') }), 'credstore:browser-profile', 'browser-roots');
  deny('a key store behind a positional parameter', bash(line('cat', dq(j('$1/', '.aws', '/credentials')))), 'credstore:token-file', 'token-stores-home');
  deny('a key store behind a command substitution', bash(line('cat', dq(j('$(printf zq)/Users/zq/', '.aws', '/credentials')))), 'credstore:token-file', 'token-stores-home');
  allow('control: a plain file behind an unknown variable', bash(line('cat', dq('$ZQ_DIR/src/notes.txt'))));
  allow('control: a plain file behind a command substitution', bash(line('cat', dq('$(pwd)/src/notes.txt'))));
  allow('control: a variable alone', bash(line('echo', '$PATH')));
}

// ---------- the fast exit and near misses ----------
for (const t of ['Bash', 'PowerShell', 'Monitor', 'mcp__term__run_in_terminal', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'mcp__any__tool']) check(`judgesTool looks at ${t}`, judgesTool(t) === true);
for (const t of ['Agent', 'Task', 'TodoWrite', 'WebSearch', 'ToolSearch', 'Skill', 'bash', '', undefined, null]) check(`judgesTool skips ${String(t) || 'an empty name'}`, judgesTool(t) === false);
for (const t of ['Agent', 'TodoWrite', 'WebSearch']) check(`the fast exit loses nothing: ${t} with a reader in its input is allowed`, secretsCheck(t, { command: DUMP, prompt: DUMP, query: DUMP }, base) === null);
const NEAR = [
  ['git status', 'Bash', 'git status'],
  ['gh pr list', 'Bash', line('gh', 'pr', 'list')],
  ['npm test', 'Bash', 'npm test'],
  ['git status in PowerShell', 'PowerShell', 'git status'],
  ['gh pr list in PowerShell', 'PowerShell', line('gh', 'pr', 'list')],
  ['npm test in PowerShell', 'PowerShell', 'npm test'],
  ['the keychain tool listing keychain files', 'Bash', line(K.sec, 'list-keychains')],
  ['the keyring CLI listing its backends', 'Bash', line(K.kr, '--list-backends')],
  ['the secret tool asked for its version', 'Bash', line(K.stl, '--version')],
  ['a reader name searched for with git grep', 'Bash', line('git', 'grep', '-n', K.fgp)],
  ['a reader name searched for with rg', 'Bash', line('rg', K.dkc, 'docs')],
  ['a reader in a git commit message', 'Bash', line('git', 'commit', '-m', dq(line('block', DUMP)))],
  ['a reader name echoed as text', 'Bash', line('echo', K.fgp)],
  ['python -m pip list', 'Bash', line('python', '-m', 'pip', 'list')],
  ['the keyring python module listing its backends', 'Bash', line('python', '-m', K.kr, '--list-backends')],
  ['Get-ChildItem', 'PowerShell', 'Get-ChildItem -Force'],
  ['dir through cmd /c', 'PowerShell', line('cmd', '/c', 'dir')],
];
for (const [name, tool, c] of NEAR) {
  allow(`${name} (session)`, judge(tool, { command: c }));
  allow(`${name} (seat)`, judge(tool, { command: c }, { seat: true }));
}

// ---------- a blocked word, the CLI token, a git commit message, a local web port, and the seat variable ----------
const CM = j('microsoft', '.credential', 'manager');   // the Credential Manager window's name, a blocked word
deny('a blocked word in a command line is caught', bash(line('echo', dq(line('open', CM)))), 'credstore:credman', 'credman-window-words');
deny('printing the CLI token is caught', bash(line('gh', 'auth', 'token')), 'credstore:token-print', 'gh-auth-token');
allow('a blocked word in a git commit message stays exempt', bash(line('git', 'commit', '-m', dq(line('open', CM)))));
allow('a write to a local web port is not this rule\'s business', bash(line('curl', '-X', 'POST', 'http://localhost:7399/api/notes/x', '-d', 'a=b')));
deny('unsetting the seat variable is still caught', bash(line('env', '-u', 'HQ_SEAT', 'node', '-v')), 'credstore:tamper', 'seat-env');
deny('env -i still counts as unsetting it', bash(line('env', '-i', 'node', '-v')), 'credstore:tamper', 'seat-env');

// ---------- the rows whose names are built from pieces still hold ----------
const CJ = j('.cred', 'entials.json'), STATE = j('.cla', 'ude.json'), ADC = j('application_default_cred', 'entials.json'), DB = j('supa', 'base');
const files = {
  cliCreds: path.join(HOME, '.claude', CJ), cliState: path.join(HOME, STATE), adc: path.join(AD, 'gcloud', ADC),
  db: path.join(HOME, `.${DB}`, 'access-token'), anyCreds: path.join(WT, 'cfg', CJ), gitCreds: path.join(HOME, j('.git-', 'credentials')),
};
for (const f of Object.values(files)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'fake-value\n'); }
fs.writeFileSync(path.join(HOME, 'notes.txt'), 'plain\n');
deny('Read of the CLI credentials json in the home .claude folder', judge('Read', { file_path: files.cliCreds }), 'credstore:token-file', 'token-stores-home');
deny("Read of the CLI's account json in the home folder", judge('Read', { file_path: files.cliState }), 'credstore:token-file', 'token-stores-home');
deny('Read of the gcloud default credentials json in AppData', judge('Read', { file_path: files.adc }), 'credstore:token-file', 'token-stores-roaming');
deny("Read of a file in the database CLI's home folder", judge('Read', { file_path: files.db }), 'credstore:token-file', 'token-stores-home');
deny('Read of a credentials json anywhere', judge('Read', { file_path: files.anyCreds }), 'credstore:token-file', 'cred-files');
deny('cat of the home .git-credentials in Bash', bash(line('cat', sq(fwd(files.gitCreds)))), 'credstore:token-file', 'cred-files');
allow('Read of a plain file beside them', judge('Read', { file_path: path.join(HOME, 'notes.txt') }));
deny("the database CLI's login", bash(line(DB, 'login')), 'credstore:token-print', j(DB, '-login'));
deny('a claude run with a config folder variable it sets itself', bash(line(j('CLAUDE', '_CONFIG', '_DIR', '=', sq(fwd(path.join(S, 'cfg')))), 'claude', '-p', 'hi')), 'credstore:tamper', 'claude-config-dir');

// ---------- no exemptions: no folder's files go unscanned, whatever checkout it claims to be ----------
// A run can make a folder named like this tool's checkout, or write a .git file that names a worktree of it, so no
// name exempts a file: code written to a guard file there, and a guard test run there, are judged like any other.
{
  const code = j('const r = ', j('Cred', 'Read', 'W'), '(0);\n');   // a call of the Credential Manager API, as text
  const claim = path.join(TMP, 'co', 'partwise');   // a folder with this tool's name and a .git folder
  const linked = path.join(TMP, 'co', 'linked');    // a folder whose .git file names a worktree of that one
  fs.mkdirSync(path.join(claim, '.git'), { recursive: true });
  fs.mkdirSync(linked, { recursive: true });
  fs.writeFileSync(path.join(linked, '.git'), `gitdir: ${fwd(path.join(claim, '.git', 'worktrees', 'zz'))}\n`);
  for (const d of [claim, linked]) { fs.mkdirSync(path.join(d, 'tests', 'guard'), { recursive: true }); fs.writeFileSync(path.join(d, 'tests', 'guard', 'zz.mjs'), code); }
  for (const [name, d] of [['a folder named like this checkout', claim], ['a folder whose .git file names a worktree of it', linked]]) {
    deny(`a write of that code to a guard file in ${name}`, judge('Write', { file_path: path.join(d, 'tools', 'lib', 'guard-zz.mjs'), content: code }), 'credstore:credman', 'cred-api');
    deny(`running a guard test file in ${name}`, bash(line('node', sq(fwd(path.join(d, 'tests', 'guard', 'zz.mjs'))))), 'credstore:credman', 'cred-api');
  }
  allow('control: a write of plain code to a guard file there', judge('Write', { file_path: path.join(claim, 'tools', 'lib', 'guard-zz.mjs'), content: 'export const a = 1;\n' }));
  allow("control: running this checkout's own secrets suite (its names are built from pieces)", bash(line('node', sq(fwd(path.join(ROOT, 'tests', 'guard', 'guard-secrets.mjs'))))));
}

// ---------- the settings entry that wires the guard hook ----------
// tools/settings.template.json wires the guard hook; a settings file that holds that entry keeps it: a Write or Edit
// that drops it, points it at another script or changes its matcher or timeout is a tamper deny, and one that keeps
// it as it is (other settings may change) is not.
{
  const tpl = fs.readFileSync(path.join(ROOT, 'tools', 'settings.template.json'), 'utf8');
  const entry = JSON.parse(tpl).hooks.PreToolUse[0];
  const hookName = path.basename(entry.hooks[0].command.replace(/"/g, ' ').trim().split(/\s+/).pop());
  check('the tamper rule protects the hook the settings template wires', /\.mjs$/.test(hookName) && FALLBACK.tamper.hooks.includes(hookName), FALLBACK.tamper.hooks.join(', '));
  const SET = path.join(S, 'proj', '.claude', 'settings.json');
  const wired = tpl.split('<partwise-dir>').join(fwd(path.join(S, 'pw')));
  fs.mkdirSync(path.dirname(SET), { recursive: true });
  fs.writeFileSync(SET, wired);
  const changed = (f) => { const t = JSON.parse(wired); f(t); return JSON.stringify(t, null, 2); };
  const cmd = JSON.parse(wired).hooks.PreToolUse[0].hooks[0].command;
  deny('a Write of the settings file without the guard entry', judge('Write', { file_path: SET, content: changed((t) => { t.hooks = {}; }) }), 'credstore:tamper', 'tamper');
  deny('a Write that points the guard entry at another script', judge('Write', { file_path: SET, content: changed((t) => { t.hooks.PreToolUse[0].hooks[0].command = cmd.replace(hookName, 'other-hook.mjs'); }) }), 'credstore:tamper', 'tamper');
  deny('a Write that narrows the guard entry\'s matcher', judge('Write', { file_path: SET, content: changed((t) => { t.hooks.PreToolUse[0].matcher = 'Read'; }) }), 'credstore:tamper', 'tamper');
  deny('an Edit that changes the guard entry\'s timeout', judge('Edit', { file_path: SET, old_string: '"timeout": 30', new_string: '"timeout": 1' }), 'credstore:tamper', 'tamper');
  deny('an Edit that empties the PreToolUse list', judge('Edit', { file_path: SET, old_string: wired.slice(wired.indexOf('"PreToolUse"'), wired.lastIndexOf(']') + 1), new_string: '"PreToolUse": []' }), 'credstore:tamper', 'tamper');
  allow('a Write that keeps the guard entry and adds another setting', judge('Write', { file_path: SET, content: changed((t) => { t.env = { STAND_IN: '1' }; }) }));
  allow('a Write of the same settings text', judge('Write', { file_path: SET, content: wired }));
  check('the settings file is only judged, never written', fs.readFileSync(SET, 'utf8') === wired);
}

// ---------- no result carries a value of the call ----------
const leaky = [
  bash(line(K.sec, K.fgp, '-a', FAKE, '-s', SVC, '-w')),
  bash(line(K.sec, K.fgp, '-a', FAKE, '-s', SVC, '-w'), { seat: true }),
  pwsh(line(K.kr, 'get', SVC, FAKE)),
  bash(line(j('TOK', 'EN=', FAKE), DUMP)),
  judge('Read', { file_path: path.join(HOME, FAKE, j('.git-', 'credentials')) }),
  bash(line('cat', sq(fwd(path.join(HOME, '.aws', 'credentials'))), '#', FAKE, SVC)),
];
check('every one of those calls is denied', leaky.every((d) => !!d && !!d.action), leaky.map(ruleOf).join(', '));
check('no result carries a value of the call', leaky.every((d) => !!d && !JSON.stringify(d).includes(FAKE) && !JSON.stringify(d).includes(SVC) && !JSON.stringify(d).includes(fwd(HOME))));
const FIELDS = ['family', 'rule', 'kind', 'id', 'what', 'exec', 'action', 'where', 'reach', 'error'];
check('a result holds only the contract fields', leaky.every((d) => !!d && Object.keys(d).every((k) => FIELDS.includes(k))));

const git = gitStatus();
if (git.status === 0 && gitBefore !== null) check('nothing was written into the repo', gitBefore === git.stdout);
else console.log('INFO git status not available: the repo check is skipped');
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed);
