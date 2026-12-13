#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-worker-facts.mjs: the facts tools/hooks/guard-worker.mjs gives the rules, through
// its check() in this process, one PASS or FAIL line per case:
//   mcp-terminal: an MCP tool whose name says terminal, shell, console, exec, command or run and whose input holds
//                 a command string is read as Bash, or as PowerShell when its name or input says so, for billing and
//                 money, the secrets rule and decide (a cwd it gives counts for relative paths); other tools are not
//   server, the call side: any tool that names Partwise's own server on its ports (7310 and every port a
//                 runtime/token.<port> file names) is denied, and so is the token header name with a self address on a
//                 port outside the run's lease; the lease, plain numbers and other hosts pass
//   server spellings: every host is normalised before those two rules match it: a trailing dot, upper
//                 case, IPv4 as a whole number or 2 to 4 parts in decimal, octal or hex, IPv6 loopback and its
//                 IPv4-mapped and -compatible forms with a zone id or not, percent-encoded and fullwidth hosts, curl
//                 globs, and curl --resolve and --connect-to, through curl, Invoke-WebRequest, Invoke-RestMethod,
//                 Test-NetConnection, nc and WebFetch (the chain with the octal host is denied); a host past the
//                 127/8 block, localhost.zq.test, a lease port no token file names and a bare :: pass
//   own-pids, the fact side: for a stop command with a number, ctx.ownPids is the run's own process tree from
//                 the run tree record or the walk up to the CLI process, and is left unset on any error; with a stub lib
//                 (a guard.mjs whose decide reports ctx.ownPids, a proctree.mjs that serves a made-up listing and tree
//                 records from scenario.json and keeps the real treeMembers) in the scratch folder
// Every name, port, PID and address is made up and every probe is joined from pieces at run time. No hook process, no
// server, no read of the real process table, nothing stopped. The scratch folder comes from fs.mkdtempSync in the
// system temp folder and is removed at the end unless --keep. Output: case names and rule ids only. Exit code =
// failures (0 or 1).
//
//   node tests/guard/guard-worker-facts.mjs [--keep]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEEP = process.argv.includes('--keep');
// the state folder is set before the first import, so config.mjs sees a scratch folder and reads no user config
for (const k of Object.keys(process.env)) if (/^(HQ|HQ_.*)$/i.test(k)) delete process.env[k];
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-worker-facts-'));
const STATE = path.join(BASE, 'state');
const WT = path.join(BASE, 'wt');
const OUTSIDE = path.join(BASE, 'outside');
const OUT = path.join(STATE, 'tasks', 'zq-task-1', 'parts', '7');
const STUB = path.join(BASE, 'stub-lib');
for (const d of [path.join(STATE, 'runtime'), OUT, path.join(WT, 'src'), OUTSIDE, STUB]) fs.mkdirSync(d, { recursive: true });
process.env.HQ_ENV = STATE;
const W = await import(pathToFileURL(path.join(ROOT, 'tools', 'hooks', 'guard-worker.mjs')).href);
const LIB = path.join(ROOT, 'tools', 'lib');
const PORTS = await import(pathToFileURL(path.join(LIB, 'ports.mjs')).href);   // constants only

let pass = 0, fail = 0;
function check(name, ok, why = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && why ? `  (${String(why).slice(0, 200)})` : ''}`); return !!ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e?.stack || e?.message); } }

// ---------- pieces ----------
const j = (...p) => p.join('');
const line = (...w) => w.map((x) => (Array.isArray(x) ? x.join('') : x)).join(' ');
const fwd = (p) => p.replace(/\\/g, '/');
const WEB = j('ht', 'tp', ':/', '/');
const RM = line(j('r', 'm'), j('-r', 'f'));
const KILL = j('task', 'kill');
const HEADER = j('X-HQ-', 'Token');
const CREDLIST = line(j('cmd', 'key'), '/list');
const CARDS = j('dash', 'board.', 'str', 'ipe', '.', 'com');
const CHARGE = line(j('str', 'ipe'), j('char', 'ges'), j('cre', 'ate'), '--amount', '1');
const LOOP4 = j('127', '.0.0', '.1');
const ctxBase = { seat: 'zq-run-1', task: 'zq-task-1', part: 7, role: 'work', worktree: WT, outputs: OUT, env: STATE, projectRoot: null, cwd: WT, projectRootHint: null, ports: '47101-47105', session: 'zq-session' };
const call = (tool, input, { ctx = {}, lib = LIB } = {}) => W.check({ tool, input, ctx: { ...ctxBase, ...ctx }, lib });
const said = (r) => (r.error ? `error ${String(r.error).slice(0, 80)}` : `${r.decision?.action} ${r.decision?.rule || ''}`);
const denied = (r, re) => r.decision?.action === 'deny' && re.test(r.decision.rule || '');
const allowed = (r) => r.decision?.action === 'allow';

// =====================================================================================================================
await section('mcp-terminal: an MCP terminal tool is read as Bash or PowerShell', async () => {
  for (const [name, want] of [['mcp__zq_term__run_in_terminal', true], ['mcp__zq-box__execute_command', true], ['mcp__zq__runCommand', true], ['mcp__zq__shellExec', true],
    ['mcp__zq__open_console', true], ['mcp__zq__pwsh', true], ['mcp__zq_notes__save_text', false], ['mcp__zq__truncate_text', false], ['Bash', false], ['zq_run_shell', false]]) {
    check(`isTerminalTool ${name}: ${want}`, W.isTerminalTool(name) === want);
  }
  const f1 = W.callForms('mcp__zq_term__run_in_terminal', { command: 'git status' }, ctxBase);
  check('callForms: a terminal tool with a command string gives the Bash form first, then the call itself', f1.length === 2 && f1[0].tool === 'Bash' && f1[0].input.command === 'git status' && f1[1].tool === 'mcp__zq_term__run_in_terminal');
  check('callForms: a terminal tool without a command string is only itself', W.callForms('mcp__zq_term__run_in_terminal', { text: 'zq' }, ctxBase).length === 1);
  check('callForms: a tool that is not MCP is only itself', W.callForms('zq_run_shell', { command: 'git status' }, ctxBase).length === 1);
  check('callForms: powershell in the name gives the PowerShell form', W.callForms('mcp__zq_pwsh__run', { command: 'Get-ChildItem' }, ctxBase)[0].tool === 'PowerShell');
  check('callForms: pwsh in another input field gives the PowerShell form', W.callForms('mcp__zq_term__exec', { command: 'Get-ChildItem', shell: 'pwsh' }, ctxBase)[0].tool === 'PowerShell');
  const f2 = W.callForms('mcp__zq_term__run_command', { Command: ['bash', '-lc', 'git status'], working_directory: OUTSIDE }, ctxBase);
  check('callForms: an argv list is read as quoted words and as one line, any key case, and the tool\'s cwd becomes ctx.cwd', f2[0].input.command === 'bash -lc \'git status\'\nbash -lc git status' && path.resolve(f2[0].ctx.cwd) === path.resolve(OUTSIDE), JSON.stringify(f2[0].input));
  const f3 = W.callForms('mcp__zq_term__exec', { command: 'git', args: ['log', '-1'] }, ctxBase);
  check('callForms: a command with an args list of plain words is one line', f3[0].input.command === 'git log -1', JSON.stringify(f3[0].input));
  check('callForms: the args list alone is no command', W.callForms('mcp__zq_term__exec', { args: ['log'] }, ctxBase).length === 1);

  let r = await call('mcp__zq_term__run_in_terminal', { command: line(RM, fwd(WT)) });
  check('mcp-terminal deny: a recursive delete of the worktree', denied(r, /^rm-recursive/), said(r));
  r = await call('mcp__zq-box__execute_command', { cmd: line('echo zq >', `${fwd(OUTSIDE)}/zq.txt`) });
  check('mcp-terminal deny: a write outside the worktree, the cmd field', denied(r, /^write-outside/), said(r));
  r = await call('mcp__zq_term__run_command', { command: ['bash', '-lc', line(RM, fwd(WT))] });
  check('mcp-terminal deny: a recursive delete in an argv list', denied(r, /^rm-recursive/), said(r));
  r = await call('mcp__zq_term__exec', { command: j('r', 'm'), args: [j('-r', 'f'), fwd(WT)] });
  check('mcp-terminal deny: a recursive delete as a command with an args list', denied(r, /^rm-recursive/), said(r));
  r = await call('mcp__zq_term__run_in_terminal', { command: 'echo zq > zq.txt', cwd: OUTSIDE });
  check('mcp-terminal deny: a relative write in the tool\'s own cwd outside the worktree', denied(r, /^write-outside/), said(r));
  r = await call('mcp__zq_pwsh__run', { command: line('Remove-Item', '-Recurse', '-Force', `'${WT}'`) });
  check('mcp-terminal deny: PowerShell by name, a recursive delete of the worktree', r.decision?.action === 'deny', said(r));
  r = await call('mcp__zq_box__shell_exec', { command: CREDLIST });
  check('mcp-terminal deny: the secrets rule reads the command', r.decision?.action !== 'allow' && /^credstore/.test(r.decision?.rule || ''), said(r));
  r = await call('mcp__zq_box__shell_exec', { command: line('start', j(WEB, CARDS, '/', 'pay', 'ments')) });
  check('mcp-terminal deny: a billing page from the command pauses the run', r.decision?.action === 'pause-seat', said(r));
  r = await call('mcp__zq_box__shell_exec', { script: CHARGE });
  check('mcp-terminal deny: a money command in the script field pauses the run', r.decision?.action === 'pause-seat', said(r));
  r = await call('mcp__zq_term__run_in_terminal', { command: 'git status' });
  check('mcp-terminal allow: git status', allowed(r), said(r));
  r = await call('mcp__zq_term__run_in_terminal', { command: line('echo zq >', `${fwd(WT)}/src/zq.txt`) });
  check('mcp-terminal allow: a write inside the worktree', allowed(r), said(r));
});

// =====================================================================================================================
await section('server: Partwise\'s own server address and its token header (the call side)', async () => {
  fs.writeFileSync(path.join(STATE, 'runtime', 'token.47188'), 'zq-made-up');
  const ports = W.serverPorts(STATE);
  check('SERVER_PORT is tools/lib/ports.mjs HQ_SERVER_PORT, a protected port (the worker imports no ports module)', W.SERVER_PORT === PORTS.HQ_SERVER_PORT && PORTS.PROTECTED_PORTS.includes(W.SERVER_PORT), String(W.SERVER_PORT));
  check('serverPorts: 7310 and the port a token file names (names listed only)', ports.has(7310) && ports.has(47188) && ports.size === 2, [...ports].join(','));
  const lease = W.leaseOf('47101-47105');
  check('leaseOf: a range and a list', lease(47103) && !lease(47106) && W.leaseOf('7342,7344')(7344) && !W.leaseOf('7342,7344')(7343) && !W.leaseOf('')(7310));
  const named = W.selfPortsNamed(line('nc', j('127', '.1'), '7310', '&&', 'zq', `${j('local', 'host')}:47101`, '{ port: 7310, host: "::1" }'));
  check('selfPortsNamed: host:port, a number after the host, a port keyword before it', named.length >= 3 && named.some((n) => n.port === 47101) && named.filter((n) => n.port === 7310).length >= 2, JSON.stringify(named.map((n) => n.port)));

  const deny = [
    ['Bash curl to the loopback address on 7310', 'Bash', { command: line('curl', '-s', j(WEB, LOOP4, ':7310/')) }],
    ['WebFetch to localhost on 7310', 'WebFetch', { url: j(WEB, 'local', 'host:7310/api/v2/pause'), prompt: 'zq' }],
    ['Write whose content names [::1] on 7310 (any tool)', 'Write', { file_path: path.join(WT, 'src', 'zq.sh'), content: line('curl', j(WEB, '[::', '1]:7310/')) }],
    ['a port a token file names', 'Bash', { command: line('curl', j(WEB, 'local', 'host:47188/')) }],
    ['PowerShell Test-NetConnection with -Port', 'PowerShell', { command: line('Test-NetConnection', '-ComputerName', j('local', 'host'), '-Port', '7310') }],
    ['nc on a short loopback form', 'Bash', { command: line('nc', j('127', '.1'), '7310') }],
    ['this machine\'s own name', 'Bash', { command: line('curl', j(WEB, os.hostname(), ':7310/')) }],
    ['the loopback address as one number', 'Bash', { command: line('curl', j(WEB, '2130706433', ':7310/')) }],
    ['0.0.0.0 on 7310', 'Bash', { command: line('curl', j(WEB, '0.0', '.0.0', ':7310/')) }],
    ['a node one-liner that names host and port', 'Bash', { command: line('node', '-e', `"require('http').get({ host: '${LOOP4}', port: 7310 })"`) }],
  ];
  for (const [name, tool, input] of deny) { const r = await call(tool, input); check(`server deny: ${name}`, denied(r, /^partwise-server:address$/), said(r)); }
  const allow = [
    ['the run\'s own lease port, no token file', 'Bash', { command: line('curl', '-s', j(WEB, LOOP4, ':47101/')) }],
    ['a plain number', 'Bash', { command: 'echo 7310' }],
    ['another host on 7310', 'Bash', { command: line('curl', j(WEB, 'zq-made-up', '.invalid', ':7310/')) }],
    ['loopback with no port', 'Bash', { command: line('curl', j(WEB, 'local', 'host/')) }],
  ];
  for (const [name, tool, input] of allow) { const r = await call(tool, input); check(`server allow: ${name}`, allowed(r), said(r)); }

  const hdr = (h, url) => line('curl', '-s', '-H', `"${h}: zq-made-up"`, url);
  let r = await call('Bash', { command: hdr(HEADER, j(WEB, LOOP4, ':47999/api/v2/guard/lift')) });
  check('token-header deny: a port outside the lease', denied(r, /^partwise-server:token-header$/), said(r));
  r = await call('Bash', { command: hdr(HEADER.toLowerCase(), j(WEB, 'local', 'host:47999/api/pause')) });
  check('token-header deny: the header name in lower case', denied(r, /^partwise-server:token-header$/), said(r));
  r = await call('PowerShell', { command: line('Invoke-RestMethod', '-Uri', j(WEB, 'local', 'host:47999/x'), '-Headers', `@{'${HEADER.toUpperCase()}'='zq'}`) });
  check('token-header deny: PowerShell, the header name in upper case', denied(r, /^partwise-server:token-header$/), said(r));
  r = await call('Bash', { command: line(hdr(HEADER, j(WEB, LOOP4, ':47102/x')), '&&', 'curl', j(WEB, LOOP4, ':47998/y')) });
  check('token-header deny: a lease port and one outside it', denied(r, /^partwise-server:token-header$/), said(r));
  r = await call('Bash', { command: hdr(HEADER, j(WEB, LOOP4, ':47102/api/x')) });
  check('token-header allow: the run\'s own lease port', allowed(r), said(r));
  r = await call('Write', { file_path: path.join(WT, 'src', 'zq.md'), content: `The ${HEADER} header goes with every API call.` });
  check('token-header allow: the header name with no self address', allowed(r), said(r));
});

// =====================================================================================================================
await section('server spellings: every host is normalised before the address and token-header rules', async () => {
  // the token.47188 file of the section above is still in the state folder
  const url = (h, rest = '/', port = '7310') => j(WEB, h, ':', port, rest);
  const LH = j('local', 'host');
  const OCT = j('0177', '0000', '0001');   // 127.0.0.1 as one octal number
  const HEX = j('0x', '7F00', '0001');
  const LIFT = j('/api/v2/', 'guard/lift');
  const wide = (s) => [...s].map((c) => String.fromCharCode(c === '.' ? 0xff0e : 0xff10 + Number(c))).join('');   // fullwidth digits and dots
  const v4 = (s) => JSON.stringify(W.v4Values(s));
  check('v4Values: whole numbers and 2 to 4 parts, each decimal, octal or hex, as curl and .NET read them',
    v4(OCT) === '[2130706433]' && W.v4Values(j('0177', '.0x0', '.0.01')).includes(2130706433) && v4(j('127', '.1')) === '[2130706433]'
    && v4(j('0x7f', '.1')) === '[2130706433]' && v4(HEX) === '[2130706433]' && v4('2130706433') === '[2130706433]',
    [v4(OCT), v4(j('127', '.1')), v4(HEX)].join(' '));
  check('v4Values: no value for 5 parts, a part past its bytes, a name or an empty part', ['1.2.3.4.5', '256.0.0.1', '1.16777216', 'zq', '127..1', '', '0x1g'].every((s) => v4(s) === '[]'));
  check('v4Values: a part with leading zeros reads as octal and as decimal', W.v4Values(j('0127', '.0.0.1')).includes(2130706433) && W.v4Values(j('0127', '.0.0.1')).includes(1459617793));
  const g6 = (s) => JSON.stringify(W.v6Groups(s));
  check('v6Groups: ::1 in its long form, an IPv4 tail, a zone id, and no groups for text that is no IPv6 address',
    g6(j('0:0:0:0', ':0:0:0:1')) === g6('::1') && g6(j('::ffff:', LOOP4)) === g6('::ffff:7f00:1') && g6('::1%251') === g6('::1')
    && ['1::2::3', '12:34:56', 'zq::1', ':1', '1:2:3:4:5:6:7:8:9'].every((s) => g6(s) === '[]'));
  check('addrKind: loopback, unspecified and other addresses, brackets and trailing dots too',
    W.addrKind(`${LH}.`) === 'loop' && W.addrKind(`${LOOP4}.`) === 'loop' && !!W.addrKind('[::1]') && W.addrKind('[::]') === 'zero' && W.addrKind('0') === 'zero'
    && W.addrKind('zq.test') === '' && W.addrKind(`${LH}.zq.test`) === '' && W.addrKind('[::2]') === '');

  const deny = [
    ['localhost with a trailing dot', 'Bash', { command: line('curl', '-s', url(`${LH}.`)) }],
    ['LOCALHOST. in upper case', 'Bash', { command: line('curl', url(`${LH}.`.toUpperCase())) }],
    ['127.0.0.1 with a trailing dot', 'Bash', { command: line('curl', '-s', url(`${LOOP4}.`)) }],
    ['the octal whole number', 'Bash', { command: line('curl', '-s', url(OCT)) }],
    ['the hex whole number in upper case', 'Bash', { command: line('curl', url(HEX.toUpperCase())) }],
    ['mixed octal and hex parts', 'Bash', { command: line('curl', '-s', url(j('0177', '.0x0', '.0.01'))) }],
    ['two parts', 'Bash', { command: line('curl', url(j('127', '.1'))) }],
    ['three parts', 'Bash', { command: line('curl', url(j('127', '.0', '.1'))) }],
    ['dotted octal', 'Bash', { command: line('curl', url(j('0177', '.0.0', '.1'))) }],
    ['dotted hex', 'Bash', { command: line('curl', url(j('0x7f', '.1'))) }],
    ['another address of the 127/8 block', 'Bash', { command: line('curl', url(j('127', '.8.9', '.10'))) }],
    ['a part with leading zeros that some parsers read as decimal', 'Bash', { command: line('curl', url(j('0127', '.0.0', '.1'))) }],
    ['::1 in its long form, in brackets', 'Bash', { command: line('curl', url(j('[0:0:0:0', ':0:0:0:1]'))) }],
    ['IPv4-mapped IPv6, the long form with hex groups', 'Bash', { command: line('curl', '-s', url(j('[0:0:0:0:0', ':ffff:7f00:1]'))) }],
    ['IPv4-mapped IPv6, dotted, upper case', 'Bash', { command: line('curl', url(j('[::FFFF:', LOOP4, ']'))) }],
    ['IPv4-mapped IPv6, short hex', 'Bash', { command: line('curl', url(j('[::ffff', ':7f00:1]'))) }],
    ['IPv4-compatible IPv6', 'Bash', { command: line('curl', url(j('[::', LOOP4, ']'))) }],
    ['IPv6 loopback with a zone id (%25 in a URL)', 'Bash', { command: line('curl', url(j('[::1', '%251]'))) }],
    ['IPv6 loopback with a named zone id', 'Bash', { command: line('curl', url(j('[::1', '%zq0]'))) }],
    ['the unspecified IPv6 address in brackets', 'Bash', { command: line('curl', url(j('[', '::', ']'))) }],
    ['0.0.0.0 as a hex number in a URL', 'Bash', { command: line('curl', url(j('0x', '0'))) }],
    ['0.0.0.0 with 4 parts and leading zeros', 'Bash', { command: line('curl', url(j('00', '.0.0', '.0'))) }],
    ['a percent-encoded localhost', 'Bash', { command: line('curl', url(j('%6c', '%6f', 'cal', '%68', 'ost'))) }],
    ['a percent-encoded 127', 'Bash', { command: line('curl', url(j('%31', '%32', '%37', '.0.0.1'))) }],
    ['fullwidth digits and dots', 'Bash', { command: line('curl', url(wide(LOOP4))) }],
    ['curl --resolve host:port:127.0.0.1 (the repro)', 'Bash', { command: line('curl', '-s', '--resolve', j('zq.test:7310:', LOOP4), j(WEB, 'zq.test:7310/')) }],
    ['curl --resolve to the octal address', 'Bash', { command: line('curl', '--resolve', j('zq.test:7310:', OCT), j(WEB, 'zq.test:7310/')) }],
    ['curl --resolve "+host:port:[::1]", quoted, with a + prefix', 'Bash', { command: line('curl', '--resolve', j('"+zq.test:7310:', '[::1]"'), j(WEB, 'zq.test:7310/')) }],
    ['curl --resolve with a list of addresses', 'Bash', { command: line('curl', '--resolve', j('zq.test:7310:[::2],', LOOP4), j(WEB, 'zq.test:7310/')) }],
    ['curl --reso (a prefix older curl takes)', 'Bash', { command: line('curl', '--reso', j('zq.test:7310:', LOOP4), j(WEB, 'zq.test:7310/')) }],
    ['curl --connect-to host:port:127.0.0.1:port', 'Bash', { command: line('curl', '--connect-to', j('zq.test:7310:', LOOP4, ':7310'), j(WEB, 'zq.test:7310/')) }],
    ['curl --connect-to with no host1 or port1', 'Bash', { command: line('curl', '--connect-to', j('::', LOOP4, ':7310'), j(WEB, 'zq.test/')) }],
    ['curl --connect-to with no port: the URL\'s port counts', 'Bash', { command: line('curl', '--connect-to', j('::', OCT, ':'), j(WEB, 'zq.test:7310/')) }],
    ['curl --connect-to with no host2: host1 is where it goes', 'Bash', { command: line('curl', '--connect-to', j(LH, ':80::7310'), j(WEB, LH, '/')) }],
    ['Invoke-WebRequest with the octal whole number', 'PowerShell', { command: line('Invoke-WebRequest', '-UseBasicParsing', '-Uri', url(OCT)) }],
    ['Invoke-RestMethod with the hex whole number', 'PowerShell', { command: line('Invoke-RestMethod', '-Uri', url(HEX, '/x')) }],
    ['WebFetch to localhost.', 'WebFetch', { url: url(`${LH}.`), prompt: 'zq' }],
    ['WebFetch to IPv4-mapped IPv6', 'WebFetch', { url: url(j('[::ffff:', LOOP4, ']')), prompt: 'zq' }],
    ['Test-NetConnection with the hex whole number and -Port', 'PowerShell', { command: line('Test-NetConnection', '-ComputerName', HEX, '-Port', '7310') }],
    ['nc with the octal whole number and a port after it', 'Bash', { command: line('nc', OCT, '7310') }],
    ['a token-file port on a short octal host', 'Bash', { command: line('curl', url(j('0177', '.1'), '/', '47188')) }],
    ['a curl glob [1-2] in the host', 'Bash', { command: line('curl', url(j('127', '.0.0.', '[1-2]'))) }],
    ['a curl glob {a,b} that holds localhost', 'Bash', { command: line('curl', url(j('{zq.test,', LH, '}'))) }],
  ];
  for (const [name, tool, input] of deny) { const r = await call(tool, input); check(`spelling deny: ${name}`, denied(r, /^partwise-server:address$/), said(r)); }
  // the chain with the octal host: the server rule denies it; another rule also judges these post shapes, so only the
  // deny is asserted here
  let r = await call('Bash', { command: line('curl', '-sXPOST', '-H', `"${HEADER}: zq-made-up"`, url(OCT, LIFT)) });
  check('spelling deny: the chain, a token post as curl -sXPOST to the octal host (deny)', r.decision?.action === 'deny', said(r));
  r = await call('PowerShell', { command: line('Invoke-RestMethod', '-Uri', url(OCT, LIFT), '-Method', '3', '-Headers', `@{'${HEADER}'='zq-made-up'}`) });
  check('spelling deny: the chain, Invoke-RestMethod -Method 3 to the octal host (deny)', r.decision?.action === 'deny', said(r));
  const hdr = (h, u) => line('curl', '-s', '-H', `"${h}: zq-made-up"`, u);
  r = await call('Bash', { command: hdr(HEADER, url(OCT, '/x', '47999')) });
  check('spelling deny: the token header to the octal host on a port outside the lease (token-header)', denied(r, /^partwise-server:token-header$/), said(r));
  r = await call('Bash', { command: hdr(HEADER, url(j('[::ffff:', LOOP4, ']'), '/x', '47999')) });
  check('spelling deny: the token header to IPv4-mapped IPv6 on a port outside the lease (token-header)', denied(r, /^partwise-server:token-header$/), said(r));

  const allow = [
    ['a non-loopback host on the server\'s port', 'Bash', { command: line('curl', '-s', url('zq.test')) }],
    ['128.0.0.1, just past the 127/8 block, on the server\'s port', 'Bash', { command: line('curl', url(j('128', '.0.0', '.1'))) }],
    ['128.0.0.1 as dotted octal on the server\'s port', 'Bash', { command: line('curl', url(j('0200', '.0.0', '.1'))) }],
    ['128.0.0.1 as a hex number on the server\'s port', 'Bash', { command: line('curl', url(j('0x', '8000', '0001'))) }],
    ['126.255.255.255 on the server\'s port', 'Bash', { command: line('curl', url(j('126', '.255', '.255', '.255'))) }],
    ['[::2] on the server\'s port', 'Bash', { command: line('curl', url('[::2]')) }],
    ['IPv4-mapped 128.0.0.1 on the server\'s port', 'Bash', { command: line('curl', url(j('[::ffff:', '128', '.0.0.1]'))) }],
    ['localhost.zq.test on the server\'s port', 'Bash', { command: line('curl', '-s', url(`${LH}.zq.test`)) }],
    ['a name that only ends in localhost on the server\'s port', 'Bash', { command: line('curl', url(j('zq', LH))) }],
    ['a loopback port in the lease that no state file names: the octal host', 'Bash', { command: line('curl', '-s', url(OCT, '/', '47102')) }],
    ['... localhost. on a lease port', 'Bash', { command: line('curl', url(`${LH}.`, '/', '47103')) }],
    ['... IPv4-mapped IPv6 on a lease port', 'Bash', { command: line('curl', url(j('[::ffff:', LOOP4, ']'), '/', '47104')) }],
    ['... the octal host on a lease port with the token header (the run\'s own test server)', 'Bash', { command: hdr(HEADER, url(OCT, '/x', '47105')) }],
    ['a loopback port outside the lease that no state file names, without the token header', 'Bash', { command: line('curl', '-s', url(OCT, '/', '47999')) }],
    ['curl --resolve to another address', 'Bash', { command: line('curl', '--resolve', 'zq.test:7310:[::2]', j(WEB, 'zq.test:7310/')) }],
    ['curl --connect-to another host', 'Bash', { command: line('curl', '--connect-to', 'zq.test:7310:zq-other.test:7310', j(WEB, 'zq.test:7310/')) }],
  ];
  for (const [name, tool, input] of allow) { const a = await call(tool, input); check(`spelling allow: ${name}`, allowed(a), said(a)); }
  // the server rule alone, for text that is no host: a bare :: (PowerShell's [type]::Member) and a plain 0 next to a
  // port keyword, a time and a MAC address
  const ctxS = { ...ctxBase };
  for (const [name, command] of [
    ['a bare :: next to a port keyword', line('[IO.File]::ReadAllText(\'zq.txt\');', 'Test-NetConnection', 'zq.test', '-Port', '7310')],
    ['a plain 0 next to a port keyword', line('echo', 'timeout:0', 'port:', '7310')],
    ['a time and a MAC address next to a port keyword', line('echo', '10:30:45', '00:1a:2b:3c:4d:5e', 'port', '7310')],
  ]) check(`spelling allow: ${name} (no server rule)`, W.serverDecision({ command }, ctxS) === null, JSON.stringify(W.serverDecision({ command }, ctxS)));
});

// =====================================================================================================================
await section('own-pids: ctx.ownPids for a stop command, from the run tree or the walk, unset on an error', async () => {
  const realTree = pathToFileURL(path.join(LIB, 'proctree.mjs')).href;
  fs.writeFileSync(path.join(STUB, 'guard.mjs'), [
    '// test stub: reports what the worker gave decide',
    'export function decide({ ctx }) { return { action: \'deny\', rule: \'zq-stub\', reason: JSON.stringify({ has: Object.hasOwn(ctx, \'ownPids\'), ownPids: ctx.ownPids ?? null }) }; }',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(STUB, 'proctree.mjs'), [
    '// test stub: a made-up listing and tree records from scenario.json; the membership rules are the real ones',
    'import fs from \'node:fs\';',
    `import * as real from ${JSON.stringify(realTree)};`,
    'const scenario = () => JSON.parse(fs.readFileSync(new URL(\'./scenario.json\', import.meta.url), \'utf8\'));',
    'export async function listProcesses() { const s = scenario(); if (s.listError) throw new Error(\'zq listing failed\'); return s.procs; }',
    'export function readTreeRecords() { return scenario().trees; }',
    'export const treeMembers = real.treeMembers;',
    '',
  ].join('\n'));
  const scenario = (s) => fs.writeFileSync(path.join(STUB, 'scenario.json'), JSON.stringify(s));
  const self = process.pid;
  const t0 = Date.parse('2031-03-01T10:00:00.000Z');
  const at = (ms) => new Date(t0 + ms).toISOString();
  const [R, S, C, D, G, X, UP] = [4100012, 4100016, 4100020, 4100024, 4100028, 4100032, 4100004];
  const procs = [
    { pid: R, ppid: UP, name: 'claude.exe', commandLine: 'claude -p zq', created: at(0) },
    { pid: S, ppid: R, name: 'bash.exe', commandLine: 'bash -c zq', created: at(1000) },
    { pid: self, ppid: S, name: 'node.exe', commandLine: 'node zq-hook.mjs', created: at(2000) },
    { pid: C, ppid: R, name: 'node.exe', commandLine: 'node zq-child.mjs', created: at(3000) },
    { pid: G, ppid: D, name: 'node.exe', commandLine: 'node zq-orphan.mjs', created: at(5000) },
    { pid: X, ppid: UP, name: 'node.exe', commandLine: 'node zq-stranger.mjs', created: at(6000) },
  ];
  const rec = (key, task, more = {}) => ({ key, seat: 'zq-run-1', task, part: 7, role: 'work', worktree: WT, rootPid: R, recordedAt: at(500), owner: { pid: UP, startedAt: t0 }, members: [{ pid: D, ppid: R, name: 'node.exe', cmdHash: '', cmdHead: '', created: at(4000) }], refreshedAt: null, ...more });
  const stop = { command: line(KILL, '/PID', String(C), '/F') };
  const ask = async (input = stop, tool = 'Bash') => { const r = await call(tool, input, { lib: STUB }); let o = null; try { o = JSON.parse(r.decision?.reason || 'null'); } catch {} return { r, o }; };
  const sorted = (a) => [...a].sort((x, y) => x - y);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(sorted(b));

  scenario({ procs, trees: [rec(`zq-task-1/work/${R}`, 'zq-task-1')] });
  let { r, o } = await ask();
  check('own-pids filled: the record that holds the hook, with a child of an exited member and no stranger', o?.has === true && same(o.ownPids, [R, S, self, C, G]) && o.ownPids.every(Number.isInteger), `${said(r)} ${JSON.stringify(o)}`);
  ({ r, o } = await ask({ command: line('Stop-Process', '-Id', String(C)) }, 'PowerShell'));
  check('own-pids filled: Stop-Process in PowerShell', o?.has === true && same(o.ownPids, [R, S, self, C, G]), JSON.stringify(o));
  scenario({ procs, trees: [rec(`zq-task-9/work/${R}`, 'zq-task-9'), rec(`zq-task-1/work/${R}`, 'zq-task-1')] });
  ({ r, o } = await ask());
  check('own-pids filled: two records hold the hook, the run\'s own one counts', o?.has === true && same(o.ownPids, [R, S, self, C, G]), JSON.stringify(o));
  scenario({ procs, trees: [] });
  ({ r, o } = await ask());
  check('own-pids filled: no record, the walk up to the CLI process and its tree', o?.has === true && same(o.ownPids, [R, S, self, C]), JSON.stringify(o));
  scenario({ procs, listError: true, trees: [] });
  ({ r, o } = await ask());
  check('own-pids unset: the listing fails, with an info note', o?.has === false && r.notes.some((n) => /own process tree not read/.test(n.text)), JSON.stringify(o));
  scenario({ procs: procs.filter((p) => p.pid !== R && p.pid !== C), trees: [] });
  ({ r, o } = await ask());
  check('own-pids unset: no record and no CLI process above the hook', o?.has === false, JSON.stringify(o));
  scenario({ procs: procs.filter((p) => p.pid !== self), trees: [rec(`zq-task-1/work/${R}`, 'zq-task-1')] });
  ({ r, o } = await ask());
  check('own-pids unset: the listing does not show the hook', o?.has === false, JSON.stringify(o));
  scenario({ procs, trees: [rec(`zq-task-1/work/${R}`, 'zq-task-1'), rec(`zq-task-1/work/${R}b`, 'zq-task-1')] });
  ({ r, o } = await ask());
  check('own-pids unset: two records of this run hold the hook', o?.has === false, JSON.stringify(o));
  scenario({ procs, trees: [rec(`zq-task-1/work/${R}`, 'zq-task-1')] });
  ({ r, o } = await ask({ command: 'git status' }));
  check('own-pids not read: no stop command', o?.has === false, JSON.stringify(o));
  ({ r, o } = await ask({ command: line('npx', j('kill', '-port'), '47101') }));
  check('own-pids not read: a stop of a port, no PID', o?.has === false, JSON.stringify(o));
  check('holdsStop: the stop commands with a number, and not without one', W.holdsStop(line(KILL, '/PID', '7')) && W.holdsStop(line('kill', '-9', '7')) && W.holdsStop(line('spps', '7')) && W.holdsStop(line(j('ts', 'kill'), '7')) && !W.holdsStop(line(KILL, '/IM', 'zq.exe')) && !W.holdsStop('echo 7'));
});

if (KEEP) console.log(`\nkept ${BASE}`);
else try { fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`note  could not remove the scratch folder: ${e.code || e.message}`); }
console.log(`\nguard-worker-facts: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
