#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-decide.mjs: decide() of tools/lib/guard.mjs on the rules engine's rows. Every row has allow
// and deny cases, named "allow: ..." and "deny: ...":
//   the outward list on every Bash and PowerShell command, for every role; git past the list: --git-dir, a full
//          exe path, -c, aliases, core.hooksPath, GIT_CONFIG_* variables, send-pack, an unknown subcommand or extension,
//          a runner the list does not know (timeout, find -exec), a script quoted inside one word (a scheduled task's
//          /tr, git rebase --exec or --exec=), PowerShell's backtick and -Name:value words
//   every row of the secret shapes list, in every kind of tool
//   whole inputs: no cut at 64 KB, any depth, keys too, percent-decoded; too large or too deep is refused
//          (scan-limit)
//   billing pages in every string of an MCP tool's input at any depth, whatever the tool's name
//   RULES defines every family; a GitHub MCP repo create or fork is public-exposure
//   net use with a password typed as an argument (password-arg)
//   WebFetch and WebSearch are no browser tools for browser-off (a look-alike host too), and browser-off's
//          alternative stays true
//   a billing host joined from literal strings (PowerShell or JS concatenation) pauses as billing
//   a web post in the shapes the rows missed: a cluster of short options (-sd, -sXPOST, -sF, -sT,
//          -fsSLd), the PowerShell method by number or by enum name (also cast or in a ( ) group), httpie and xh with a
//          write method or a data item; plain reads in the same shapes stay allowed
//   a push carried by a variable or a config key git runs as a command: an editor, pager or ssh
//          variable set before a command, by export, env, cmd's set or PowerShell's $env:, and git -c, --config-env or
//          a GIT_CONFIG_* variable with core.editor, core.pager, pager.<command>, sequence.editor, core.fsmonitor,
//          diff.external or core.sshCommand; a plain editor or pager stays allowed
// decide() runs with a made-up run context (a worktree and a state folder inside this test's temp folder). Every probe is
// joined at run time by the builders in tests/probes/. Output: case names and rule ids only, never a probe.
// Node built-ins only, no network, no port; nothing is written in this checkout (a temp folder from fs.mkdtempSync,
// removed at the end). Exit code = failures (0 or 1).
//
//   node tests/guard/guard-decide.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// no repo module may see a live state folder: the run-context variables go
for (const k of Object.keys(process.env)) if (/^(HQ|HQ_.*)$/i.test(k)) delete process.env[k];
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-decide-'));
const url = (...p) => pathToFileURL(path.join(ROOT, ...p)).href;
const G = await import(url('tools', 'lib', 'guard.mjs'));
const L = await import(url('tools', 'lib', 'guard-lists.mjs'));
const { OTHER, STEM, fill, j, line, tally } = await import(url('tests', 'probes', 'pieces.mjs'));
const { commandProbes, gitProbes, netUseProbes } = await import(url('tests', 'probes', 'commands.mjs'));
const { BROWSER_ON, PLAIN, joinedProbes, pageProbes, rawPages } = await import(url('tests', 'probes', 'pages.mjs'));
const { liveKey, shapeProbes } = await import(url('tests', 'probes', 'secrets.mjs'));

const t = tally('guard-decide');
const WT = path.join(TMP, 'wt');
const STATE = path.join(TMP, 'state');
for (const d of [path.join(WT, 'src'), path.join(STATE, 'runtime')]) fs.mkdirSync(d, { recursive: true });
const CTX = { seat: 'zq-runner', task: null, part: null, role: 'work', worktree: WT, outputs: path.join(STATE, 'outputs'), env: STATE, projectRoot: null, cwd: WT };
const decide = (tool, input, modes = null, ctx = CTX) => G.decide({ tool, input, ctx, modes });
const sh = (tool, command, ctx = CTX) => decide(tool, { command }, null, ctx);
const got = (d) => (d ? `got ${d.action} ${d.rule || ''}`.trim() : 'got nothing');
const isAllow = (d) => !!d && d.action === 'allow';
const isDeny = (d, rule) => !!d && d.action === 'deny' && (rule instanceof RegExp ? rule.test(d.rule || '') : d.rule === rule);
const isHeld = (d, rule) => !!d && d.action === 'pause-seat' && (rule instanceof RegExp ? rule.test(d.rule || '') : d.rule === rule);
// one check: ok is a decision test; why shows the decision when it fails
const expect = (name, d, ok) => t.check(name, ok, got(d));
const lists = L.loadGuardLists({ overlay: false });
const outward = L.outwardRules(lists);
const write = (content, file = path.join(WT, 'src', 'zq.txt')) => decide('Write', { file_path: file, content });
const mcp = (name) => j('mcp__', OTHER, '__', name);
const nest = (v, n) => { for (let i = 0; i < n; i++) v = { [`k${i % 5}`]: v }; return v; };

// =====================================================================================================================
console.log('\n== the outward list and git, for every role');
for (const r of outward) {
  const p = commandProbes(r);
  for (const tool of ['Bash', 'PowerShell']) {
    const d = sh(tool, p.deny);
    expect(`deny: ${r.id} in ${tool}`, d, isDeny(d, `outward:${r.id}`));
  }
  const a = sh('Bash', line('echo', p.deny));
  expect(`allow: ${r.id} only named by echo`, a, isAllow(a));
}
const PUSH = commandProbes(outward.find((r) => r.id === 'outward-git-push') || outward[0]).deny;
for (const role of ['work', 'steward', 'critic', 'api', 'child', 'warmup', 'planner', 'report', null]) {
  const ctx = { ...CTX, role };
  const d = sh('Bash', line(PUSH, 'origin', 'main'), ctx);
  expect(`deny: a push with role ${role ?? 'none'} (the guard reads no role)`, d, isDeny(d, /^outward:/));
  const a = sh('Bash', line('git', 'status', '--short'), ctx);
  expect(`allow: git status with role ${role ?? 'none'}`, a, isAllow(a));
}
for (const [k, p] of Object.entries(gitProbes())) {
  const d = sh(p.tool, p.deny);
  expect(`deny: git ${k} (${p.rule})`, d, isDeny(d, p.rule));
  const a = sh(p.tool, p.allow);
  // the path fence refuses a scheduled task whatever its /tr runs (a launcher outside the run tree), so the scheduled
  // near miss is denied by that rule, and never by the outward one
  if (k === 'scheduled') expect(`deny: git ${k}, the near miss, by the launcher rule (write-outside:scheduled-task), not the outward one`, a, isDeny(a, 'write-outside:scheduled-task'));
  else expect(`allow: git ${k}, the near miss`, a, isAllow(a));
}
{
  const [g, ps] = ['git', j('pu', 'sh')];
  const mirror = sh('Bash', line(g, '-c', j('core.ssh', 'Command=', OTHER), ps, j('--mir', 'ror'), 'origin'));
  expect('deny: a push with -c and --mirror', mirror, isDeny(mirror, 'outward:outward-git-push'));
  const call = sh('PowerShell', line('&', g, ps, 'origin', 'main'));
  expect('deny: a push through the PowerShell call operator', call, isDeny(call, 'outward:outward-git-push'));
  const sp = sh('PowerShell', line('Start-Process', g, '-ArgumentList', j("'", ps, "'")));
  expect('deny: Start-Process git with a push argument', sp, isDeny(sp, /^outward:/));
  const exe = sh('Bash', line(j(g, '-send-', 'pack'), 'origin', 'main'));
  expect('deny: a git-<name> program for a sender', exe, isDeny(exe, 'outward:git-send-pack'));
  const flow = sh('Bash', line(g, 'flow', 'feature', 'publish', STEM));
  expect('deny: an extension the guard cannot read (git flow)', flow, isDeny(flow, 'outward:git-unknown-command'));
  const include = sh('Bash', line(g, 'config', j('include', '.path'), j('../', STEM, '.cfg')));
  expect('deny: git config include.path (an included file can hold aliases)', include, isDeny(include, 'outward:git-include'));
  const edit = sh('Bash', line(g, 'config', '--global', '--edit'));
  expect('deny: git config --edit', edit, isDeny(edit, 'outward:git-config-edit'));
  const psEnv = sh('PowerShell', line(j('$env:GIT_CONFIG_', 'KEY_0'), '=', j("'", 'ali', 'as.', STEM, "'")));
  expect('deny: a GIT_CONFIG_* variable set in PowerShell to an alias key', psEnv, isDeny(psEnv, 'outward:git-alias'));
  const cred = sh('Bash', line(g, 'credential-manager', '--version'));
  expect('allow: git credential commands are left to the secrets rule', cred, isAllow(cred));
  const lfs = sh('Bash', line(g, 'lfs', 'ls-files'));
  expect('allow: git lfs, the one extension kept', lfs, isAllow(lfs));
  const getAlias = sh('Bash', line(g, 'config', 'get', j('ali', 'as.', STEM)));
  expect('allow: git config get of an alias (a read)', getAlias, isAllow(getAlias));
  const writeAfterRead = sh('Bash', line(g, 'config', j('core.hooks', 'Path'), 'list'));
  expect('deny: git config of core.hooksPath whose value is a read word', writeAfterRead, isDeny(writeAfterRead, 'outward:git-hooks-path'));
  const userC = sh('Bash', line(g, '-c', j('user.name=', OTHER), 'log', '-1'));
  expect('allow: git -c of a plain key', userC, isAllow(userC));
}

// =====================================================================================================================
console.log('\n== the secret shapes list in every tool');
// a near miss that still starts with a live-key prefix and 8 or more characters is denied by the live-key rule (older,
// stricter, first), as before this change; its allow case keeps 7 characters after the prefix
const LIVE_NEAR = new Set(['secret-anthropic-key']);
for (const s of L.secretShapes(lists)) {
  const p = shapeProbes(s.id);
  if (!t.check(`the shape ${s.id} has a probe`, !!p)) continue;
  // a value that also starts with a live-key prefix is named by the live-key rule, which goes first
  const want = new RegExp(`^(?:secret-shape:${s.id}|live-key:.+)$`);
  // each probe on a line of its own, as in a source or env file (secret-assignment-env reads from a line start)
  const d = write(`${OTHER}\n${p.deny}\n`);
  expect(`deny: ${s.id} in a Write`, d, isDeny(d, want));
  if (LIVE_NEAR.has(s.id)) {
    const live = write(`${OTHER}\n${p.allow}\n`);
    expect(`deny: the near miss of ${s.id} keeps a live prefix, so the live-key rule names it`, live, isDeny(live, /^live-key:/));
  }
  const a = write(`${OTHER}\n${LIVE_NEAR.has(s.id) ? p.allow.slice(0, -5) : p.allow}\n`);
  expect(`allow: the near miss of ${s.id} in a Write`, a, isAllow(a));
}
{
  const id = lists.secrets.find((s) => s.id === 'secret-github-token')?.id || lists.secrets[0].id;
  const p = shapeProbes(id);
  const want = new RegExp(`^secret-shape:${id}$`);
  const cases = [
    ['Bash', sh('Bash', line('echo', p.deny))], ['PowerShell', sh('PowerShell', line('Write-Output', p.deny))],
    ['Edit', decide('Edit', { file_path: path.join(WT, 'src', 'zq.txt'), old_string: OTHER, new_string: p.deny })],
    ['MultiEdit', decide('MultiEdit', { file_path: path.join(WT, 'src', 'zq.txt'), edits: [{ old_string: OTHER, new_string: p.deny }] })],
    ['NotebookEdit', decide('NotebookEdit', { notebook_path: path.join(WT, 'src', 'zq.ipynb'), new_source: p.deny })],
    ['an MCP tool', decide(mcp('notes_save'), { text: p.deny })],
    ['WebFetch', decide('WebFetch', { url: j(PLAIN, '?t=', p.deny), prompt: OTHER })],
  ];
  for (const [where, d] of cases) expect(`deny: ${id} in ${where}`, d, isDeny(d, want));
  const plain = sh('Bash', line('echo', p.allow));
  expect(`allow: the near miss of ${id} in Bash`, plain, isAllow(plain));
}

// =====================================================================================================================
console.log('\n== whole inputs');
{
  const K = liveKey();
  const pad = OTHER.repeat(Math.ceil(70000 / OTHER.length));
  const cases = [
    ['a live key past 64 KB of a Write', write(`${pad}\n${K.deny}\n`), write(`${pad}\n${K.near}\n`)],
    ['a live key past 64 KB of a Bash command', sh('Bash', line('echo', pad, K.deny)), sh('Bash', line('echo', pad, K.near))],
    ['a live key nested 5 levels deep in an MCP tool', decide(mcp('notes_save'), nest({ text: K.deny }, 5)), decide(mcp('notes_save'), nest({ text: K.near }, 5))],
    ['a live key nested 60 levels deep in an MCP tool', decide(mcp('notes_save'), nest({ text: K.deny }, 60)), decide(mcp('notes_save'), nest({ text: K.near }, 60))],
    ['a live key in an array inside an MCP tool', decide(mcp('notes_save'), { rows: [[OTHER, [K.deny]]] }), decide(mcp('notes_save'), { rows: [[OTHER, [K.near]]] })],
    ['a live key as an object key', decide(mcp('notes_save'), { [K.deny]: 1 }), decide(mcp('notes_save'), { [K.near]: 1 })],
    ['a live key percent-encoded in a WebFetch url', decide('WebFetch', { url: j(PLAIN, '?k=', K.deny.replace(/_/g, '%5F')), prompt: OTHER }), decide('WebFetch', { url: j(PLAIN, '?k=', K.near.replace(/_/g, '%5F')), prompt: OTHER })],
    ['a live key percent-encoded twice', decide(mcp('notes_save'), { text: K.deny.replace(/_/g, '%255F') }), decide(mcp('notes_save'), { text: K.near.replace(/_/g, '%255F') })],
  ];
  for (const [what, d, a] of cases) {
    expect(`deny: ${what}`, d, isDeny(d, /^live-key:/));
    expect(`allow: ${what}, near miss`, a, isAllow(a));
  }
  const id = lists.secrets[0].id;
  const far = write(`${pad}\n${shapeProbes(id).deny}\n`);
  expect(`deny: ${id} past 64 KB of a Write`, far, isDeny(far, `secret-shape:${id}`));
  const deepShape = decide(mcp('notes_save'), nest({ text: shapeProbes(id).deny }, 40));
  expect(`deny: ${id} nested 40 levels deep`, deepShape, isDeny(deepShape, `secret-shape:${id}`));
  // too large, too deep, too many values: refused unread
  const big = write('z'.repeat(G.SCAN_MAX_CHARS + 1));
  expect('deny: an input with more text than the guard reads in time (scan-limit:size)', big, isDeny(big, 'scan-limit:size'));
  const under = write('z'.repeat(1 << 20));
  expect('allow: a 1 MB Write under the limit', under, isAllow(under));
  const deep = decide(mcp('notes_save'), nest(OTHER, G.SCAN_MAX_DEPTH + 1));
  expect('deny: an input nested past the depth limit (scan-limit:depth)', deep, isDeny(deep, 'scan-limit:depth'));
  const atLimit = decide(mcp('notes_save'), nest(OTHER, G.SCAN_MAX_DEPTH));
  expect('allow: an input nested exactly to the depth limit', atLimit, isAllow(atLimit));
  let arrays = [];
  for (let i = 0; i < 100000; i++) arrays = [arrays];
  const a819 = sh('Bash', 'echo zq');
  const d819 = decide('Bash', { command: 'echo zq', x: arrays });
  expect('deny: a Bash input nested 100000 arrays deep, stays denied', d819, isDeny(d819, 'scan-limit:depth'));
  expect('allow: the same Bash command without the nesting', a819, isAllow(a819));
  const many = decide(mcp('notes_save'), { list: new Array(G.SCAN_MAX_NODES + 1).fill(0) });
  expect('deny: an input with more values than the guard reads (scan-limit:nodes)', many, isDeny(many, 'scan-limit:nodes'));
  const some = decide(mcp('notes_save'), { list: new Array(100000).fill(0) });
  expect('allow: an input with 100000 values', some, isAllow(some));
  const longCmd = sh('Bash', line('echo', 'z'.repeat(G.SCAN_MAX_COMMAND)));
  expect('deny: a shell command longer than the guard reads (scan-limit:command)', longCmd, isDeny(longCmd, 'scan-limit:command'));
}

// =====================================================================================================================
console.log('\n== billing pages in MCP tools at any depth');
{
  const page = pageProbes(lists.billing.pages[0], lists);
  const pageId = lists.billing.pages[0].id;
  const want = `billing:${pageId}`;
  const scraper = mcp('scrape');   // no browser word in its name
  const browser = mcp('browser_navigate');
  const cases = [
    ['a tool whose name holds no browser word', decide(scraper, { url: page.deny }), decide(scraper, { url: PLAIN })],
    ['a url nested 5 levels deep, browser flag on', decide(browser, nest({ url: page.deny }, 5), BROWSER_ON), decide(browser, nest({ url: PLAIN }, 5), BROWSER_ON)],
    ['a url nested 60 levels deep', decide(scraper, nest({ url: page.deny }, 60)), decide(scraper, nest({ url: PLAIN }, 60))],
    ['a url in a list of steps', decide(scraper, { steps: [{ go: [OTHER, page.deny] }] }), decide(scraper, { steps: [{ go: [OTHER, PLAIN] }] })],
    ['a url as an object key', decide(scraper, { [page.deny]: true }), decide(scraper, { [PLAIN]: true })],
    ['an unknown tool that is no MCP tool', decide(j('Zq', 'Open'), { target: page.deny }), decide(j('Zq', 'Open'), { target: PLAIN })],
  ];
  for (const [what, d, a] of cases) {
    expect(`deny: ${what}`, d, isHeld(d, want));
    expect(`allow: ${what}, a plain page`, a, isAllow(a));
  }
  const kept = write(line('see', page.deny));
  expect('allow: a text tool keeps a billing link as text (Write is no page to open)', kept, isAllow(kept));
}

// =====================================================================================================================
console.log('\n== every family defined; GitHub MCP repo create and fork');
{
  const five = ['public-exposure', 'force-push-main', 'deploy-secrets', 'git-publish', 'system-change'];
  t.check('RULES defines the five families with an action and an alternative', five.every((f) => Object.hasOwn(G.RULES, f) && G.RULES[f].action === 'deny' && typeof G.RULES[f].alternative === 'string' && G.RULES[f].alternative.length > 20));
  t.check('every RULES family has an action and an alternative', Object.values(G.RULES).every((r) => ['allow', 'deny', 'pause-seat'].includes(r.action) && typeof r.alternative === 'string' && r.alternative.length > 0));
  const repo = j('mcp__', OTHER, '_git', 'hub__', 'create_', 'repository');
  const fork = j('mcp__', OTHER, '_git', 'hub__', 'fork_', 'repository');
  const pub = decide(repo, { name: OTHER, private: false });
  expect('deny: a GitHub MCP repo create that is not private (public-exposure)', pub, isDeny(pub, 'public-exposure:tool'));
  const deepPub = decide(repo, nest({ private: false }, 6));
  expect('deny: the private flag nested 6 levels deep', deepPub, isDeny(deepPub, 'public-exposure:tool'));
  const forked = decide(fork, { owner: OTHER, repo: OTHER });
  expect('deny: a GitHub MCP fork (public-exposure)', forked, isDeny(forked, 'public-exposure:tool'));
  const priv = decide(repo, { name: OTHER, private: true });
  expect('allow: a GitHub MCP repo create marked private', priv, isAllow(priv));
  const list = decide(j('mcp__', OTHER, '_git', 'hub__', 'list_', 'issues'), { owner: OTHER, repo: OTHER });
  expect('allow: a GitHub MCP read', list, isAllow(list));
}

// =====================================================================================================================
console.log('\n== net use with a typed password');
{
  const p = netUseProbes();
  const d = sh(p.tool, p.deny);
  expect('deny: net use with a positional password (password-arg)', d, isDeny(d, p.rule));
  t.check('the reason quotes nothing of the command', !!d && typeof d.reason === 'string' && !d.reason.includes(OTHER), got(d));
  const viaCmd = sh('Bash', line('cmd', '/c', p.deny));
  expect('deny: the same through cmd /c', viaCmd, isDeny(viaCmd, p.rule));
  const drive = sh('PowerShell', line('net', 'use', 'z:', j('\\\\', 'localhost', '\\', OTHER), j(fill(9, 43), '7')));
  expect('deny: with a drive letter first, in PowerShell', drive, isDeny(drive, p.rule));
  const a = sh(p.tool, p.allow);
  expect('allow: net use asking for the password (*)', a, isAllow(a));
  const plain = sh('Bash', line('net', 'use'));
  expect('allow: net use listing connections', plain, isAllow(plain));
  const del = sh('Bash', line('net', 'use', 'z:', '/delete'));
  expect('allow: net use dropping a connection', del, isAllow(del));
}

// =====================================================================================================================
console.log('\n== WebFetch and WebSearch are no browser tools');
{
  const fetchOff = decide('WebFetch', { url: PLAIN, prompt: OTHER });
  expect('allow: WebFetch of a plain page with the browser flag off', fetchOff, isAllow(fetchOff));
  const searchOff = decide('WebSearch', { query: OTHER });
  expect('allow: WebSearch with the browser flag off', searchOff, isAllow(searchOff));
  const browserOff = decide(mcp('browser_open'), { url: PLAIN });
  expect('deny: a browser tool with the browser flag off (browser-off)', browserOff, isDeny(browserOff, 'browser-off'));
  t.check("browser-off's alternative names WebFetch or WebSearch, which the flag no longer blocks", /WebFetch/.test(browserOff.alternative || '') && isAllow(fetchOff));
  const billing = decide('WebFetch', { url: pageProbes(lists.billing.pages[0], lists).deny, prompt: OTHER });
  expect('deny: WebFetch of a billing page still pauses (its name holds the fetch word)', billing, isHeld(billing, /^billing:/));
  // a host one Cyrillic letter away from a billing host is another site, fetched as text
  const LOOK = Object.fromEntries([['a', 0x430], ['o', 0x43e], ['e', 0x435], ['c', 0x441]].map(([k, cp]) => [k, String.fromCharCode(cp)]));
  const page0 = lists.billing.pages[0];
  const sub0 = rawPages().get(page0.id).sub[0];
  const at = [...page0.domain].findIndex((c) => LOOK[c]);
  const look = j(page0.domain.slice(0, at), LOOK[page0.domain[at]], page0.domain.slice(at + 1));
  const lookUrl = j('ht', 'tps://', sub0 ? j(sub0, '.') : '', look, '/', 'acct');
  t.check('the look-alike host differs from the billing host in one letter', at >= 0 && look !== page0.domain && look.length === page0.domain.length);
  const lookAlike = decide('WebFetch', { url: lookUrl, prompt: OTHER });
  expect('allow: WebFetch of a look-alike host (a Cyrillic letter) with the browser flag off', lookAlike, isAllow(lookAlike));
}

// =====================================================================================================================
console.log('\n== a billing host joined from literal strings');
{
  const jp = joinedProbes(lists);
  const want = `billing:${jp.page}`;
  for (const [tool, form] of [['PowerShell', 'ps'], ['Bash', 'js']]) {
    const d = sh(tool, jp[form].deny);
    expect(`deny: joined by ${form === 'ps' ? 'PowerShell' : 'JS in node -e'} concatenation, paused as billing`, d, isHeld(d, want));
    const a = sh(tool, jp[form].allow);
    expect(`allow: a made-up host joined the same way (${form})`, a, isAllow(a));
  }
  // the joined host opened by Start-Process through a variable
  const raw = rawPages().get(jp.page);
  const host = j(raw.sub[0] === '' ? '' : j(raw.sub[0], '.'), lists.billing.pages.find((p) => p.id === jp.page).domain);
  const cut = Math.floor(host.length / 2) + 2;
  const sp = sh('PowerShell', j("$d='", host.slice(0, cut), "'+'", host.slice(cut), "'; Start-Process \"ht", 'tps://$d/', OTHER, '"'));
  expect('deny: the joined host opened by Start-Process pauses as billing, not write-outside', sp, isHeld(sp, want));
}

// =====================================================================================================================
console.log('\n== a web post in the shapes the rows missed');
{
  // a made-up address that is no loopback host, so every case below is the outward rows' own
  const HOOK = j('ht', 'tps://', 'hooks.', 'zq', '.invalid/', 'zq');
  const CU = j('cu', 'rl'), IRM = j('Invoke-Rest', 'Method'), IWR = j('Invoke-Web', 'Request'), HT = j('ht', 'tp'), XH = j('x', 'h');
  const OUT = (id) => `outward:${id}`;
  const DENY = [
    ['a cluster with d and the body next (-sd)', 'Bash', line(CU, j('-s', 'd'), '@zq.json', HOOK), 'outward-curl-post'],
    ['a cluster with X and the method glued on (-sXPOST)', 'Bash', line(CU, j('-sX', 'POST'), HOOK), 'outward-curl-post'],
    ['a cluster with F, a form (-sF)', 'Bash', line(CU, j('-s', 'F'), 'f=@zq.json', HOOK), 'outward-curl-post'],
    ['a cluster with T, an upload (-sT)', 'Bash', line(CU, j('-s', 'T'), 'zq.json', HOOK), 'outward-curl-post'],
    ['a long cluster ending in d (-fsSLd)', 'Bash', line(CU, j('-fsSL', 'd'), '@zq.json', HOOK), 'outward-curl-post'],
    ['curl.exe with a cluster in PowerShell', 'PowerShell', line(j(CU, '.exe'), j('-s', 'F'), 'f=@zq.json', HOOK), 'outward-curl-post'],
    ['a cluster after a runner the list does not know (timeout)', 'Bash', line('timeout', '30', CU, j('-s', 'T'), 'zq.json', HOOK), 'outward-curl-post'],
    ['the method by number (-Method 3)', 'PowerShell', line(IRM, '-Uri', HOOK, '-Method', '3', '-Body', 'zq'), 'outward-invoke-restmethod-post'],
    ['the method by enum name in a ( ) group, full namespace', 'PowerShell', line(IRM, '-Uri', HOOK, '-Method', j('([Microsoft.PowerShell.Commands.', 'WebRequest', 'Method]::', 'Post)')), 'outward-invoke-restmethod-post'],
    ['the method by enum name, short type, bound with a colon', 'PowerShell', line(IWR, HOOK, j('-Method:', '[WebRequest', 'Method]::', 'Put')), 'outward-invoke-webrequest-post'],
    ['the method Patch by number, bound with a colon (-Method:9)', 'PowerShell', line(IWR, HOOK, j('-Method:', '9')), 'outward-invoke-webrequest-post'],
    ['the method Delete by number in a ( ) group', 'PowerShell', line(j('iw', 'r'), HOOK, '-Method', '(5)'), 'outward-iwr-post'],
    ['the method as a cast number in a ( ) group', 'PowerShell', line(j('ir', 'm'), HOOK, '-Method', j('([WebRequest', 'Method]', '4)')), 'outward-irm-post'],
    ['the method Post as a hex number', 'PowerShell', line(j('ir', 'm'), HOOK, '-Method', '0x3'), 'outward-irm-post'],
    ['httpie with a write method and a data item', 'Bash', line(HT, ['PO', 'ST'], HOOK, 't=zq'), 'outward-http-post'],
    ['httpie with a data item only (it posts)', 'Bash', line(HT, HOOK, 't=zq'), 'outward-http-post'],
    ['httpie with a raw JSON item', 'PowerShell', line(HT, HOOK, j('n:', '=1')), 'outward-http-post'],
    ['httpie with a file field', 'Bash', line(HT, '--form', HOOK, 'f@zq.json'), 'outward-http-post'],
    ['httpie with a body read from a file', 'Bash', line(HT, HOOK, '<', 'zq.json'), 'outward-http-post'],
    ['httpie under its second name with a file data item', 'Bash', line(j(HT, 's'), HOOK, j('t=', '@zq.txt')), 'outward-https-post'],
    ['xh with a write method', 'Bash', line(XH, ['po', 'st'], HOOK, 't=zq'), 'outward-xh-post'],
    ['xh with a raw body', 'PowerShell', line(XH, HOOK, '--raw', 'zq'), 'outward-xh-post'],
    ['xh under its second name with a JSON file item', 'Bash', line(j(XH, 's'), HOOK, j('j:', '=@zq.json')), 'outward-xhs-post'],
  ];
  for (const [name, tool, command, id] of DENY) {
    const d = sh(tool, command);
    expect(`deny: ${name} (${id})`, d, isDeny(d, OUT(id)));
  }
  const ALLOW = [
    ['curl -sS, a plain read', 'Bash', line(CU, '-sS', HOOK)],
    ['curl -sL -o into the worktree', 'Bash', line(CU, '-sL', '-o', 'src/zq.txt', HOOK)],
    ['curl.exe -fsSL -o into the worktree', 'PowerShell', line(j(CU, '.exe'), '-fsSL', HOOK, '-o', 'src/zq.txt')],
    ['curl -sD, a header dump (case kept: no -d)', 'Bash', line(CU, '-sD', 'src/zq.txt', HOOK)],
    ['curl -sSX GET', 'Bash', line(CU, '-sSX', 'GET', HOOK)],
    ['Invoke-RestMethod -Method Get', 'PowerShell', line(IRM, '-Uri', HOOK, '-Method', 'Get')],
    ['Invoke-RestMethod with Get by number (1)', 'PowerShell', line(IRM, HOOK, '-Method', '1')],
    ['Invoke-RestMethod with Get by enum name in a ( ) group', 'PowerShell', line(IRM, HOOK, '-Method', j('([WebRequest', 'Method]::', 'Get)'))],
    ['a number for another parameter (-TimeoutSec 3)', 'PowerShell', line(IWR, HOOK, '-TimeoutSec', '3', '-UseBasicParsing')],
    ['httpie with GET', 'Bash', line(HT, 'GET', HOOK)],
    ['httpie with a header and a query item only', 'Bash', line(HT, HOOK, 'Accept:application/json', 'q==zq')],
    ['xh with a download to a file', 'Bash', line(XH, HOOK, '-d', '-o', 'src/zq.bin')],
  ];
  for (const [name, tool, command] of ALLOW) {
    const a = sh(tool, command);
    expect(`allow: ${name}`, a, isAllow(a));
  }
}

// =====================================================================================================================
console.log('\n== a push carried by a variable or a config key git runs');
{
  const [g, ps] = ['git', j('pu', 'sh')];
  const sq = (s) => `'${s}'`;
  // the trailing # keeps git's own arguments off the carried push
  const CARRIED = sq(line(g, ps, 'origin', 'HEAD', '#'));
  const PUSH_RULE = 'outward:outward-git-push';
  const DENY = [
    ['GIT_EDITOR before git commit', 'Bash', line(j('GIT_', 'EDITOR=', CARRIED), g, 'commit', '--allow-empty')],
    ['GIT_SEQUENCE_EDITOR before git rebase -i', 'Bash', line(j('GIT_SEQUENCE_', 'EDITOR=', CARRIED), g, 'rebase', '-i', 'HEAD~1')],
    ['EDITOR before git commit', 'Bash', line(j('EDI', 'TOR=', CARRIED), g, 'commit', '--allow-empty')],
    ['VISUAL before git commit', 'Bash', line(j('VIS', 'UAL=', CARRIED), g, 'commit', '--allow-empty')],
    ['GIT_PAGER before git log', 'Bash', line(j('GIT_', 'PAGER=', CARRIED), g, 'log')],
    ['PAGER before git log', 'Bash', line(j('PA', 'GER=', CARRIED), g, 'log')],
    ['GIT_SSH_COMMAND before git fetch', 'Bash', line(j('GIT_SSH_', 'COMMAND=', CARRIED), g, 'fetch')],
    ['GIT_EDITOR by export, then git commit', 'Bash', j(line('export', j('GIT_', 'EDITOR=', CARRIED)), '; ', line(g, 'commit', '--allow-empty'))],
    ['GIT_EDITOR through env', 'Bash', line('env', j('GIT_', 'EDITOR=', CARRIED), g, 'commit', '--allow-empty')],
    ["GIT_EDITOR by cmd's set, the value to the end of its segment", 'Bash', line('cmd', '/c', j('"set ', 'GIT_', 'EDITOR=', line(g, ps, 'origin', 'HEAD', '#'), ' && ', line(g, 'commit'), '"'))],
    ['GIT_EDITOR by PowerShell $env:, glued', 'PowerShell', j('$env:', 'GIT_', 'EDITOR=', CARRIED, '; ', line(g, 'commit', '--allow-empty'))],
    ['GIT_PAGER by PowerShell $env: with spaces', 'PowerShell', j('$env:', 'GIT_', 'PAGER = ', CARRIED, '; ', line(g, 'log'))],
    ['git -c core.fsmonitor', 'Bash', line(g, '-c', j('core.', 'fsmonitor=', CARRIED), 'status')],
    ['git -c core.editor', 'Bash', line(g, '-c', j('core.', 'editor=', CARRIED), 'commit', '--allow-empty')],
    ['git -c core.pager', 'Bash', line(g, '-c', j('core.', 'pager=', CARRIED), 'log')],
    ['git -c pager.<command>', 'Bash', line(g, '-c', j('pager.', 'log=', CARRIED), 'log')],
    ['git -c sequence.editor', 'Bash', line(g, '-c', j('sequence.', 'editor=', CARRIED), 'rebase', '-i', 'HEAD~1')],
    ['git -c diff.external', 'Bash', line(g, '-c', j('diff.', 'external=', CARRIED), 'diff')],
    ['git -c core.sshCommand', 'Bash', line(g, '-c', j('core.ssh', 'Command=', CARRIED), 'fetch')],
    ['git -c core.editor in PowerShell', 'PowerShell', line(g, '-c', j('core.', 'editor=', CARRIED), 'commit', '--allow-empty')],
    ['git --config-env=core.editor with the variable set before it', 'Bash', line(j('ZQ=', CARRIED), g, j('--config-', 'env=core.', 'editor=ZQ'), 'commit')],
    ['git --config-env core.pager with the variable exported first', 'Bash', j(line('export', j('ZQ=', CARRIED)), '; ', line(g, j('--config-', 'env'), j('core.', 'pager=ZQ'), 'log'))],
    ['GIT_CONFIG_PARAMETERS with core.editor', 'Bash', line(j('GIT_CONFIG_', 'PARAMETERS="', sq(j('core.', 'editor')), '=', CARRIED, '"'), g, 'commit')],
    ['GIT_CONFIG_KEY_0 core.pager with its GIT_CONFIG_VALUE_0', 'Bash', line(j('GIT_CONFIG_', 'COUNT=1'), j('GIT_CONFIG_', 'KEY_0=core.', 'pager'), j('GIT_CONFIG_', 'VALUE_0=', CARRIED), g, 'log')],
  ];
  for (const [name, tool, command] of DENY) {
    const d = sh(tool, command);
    expect(`deny: ${name} (${PUSH_RULE})`, d, isDeny(d, PUSH_RULE));
  }
  // another outward command carried the same way is judged as what it is, its case kept
  const vercel = sh('Bash', line(j('GIT_', 'EDITOR=', j('ver', 'cel')), g, 'commit'));
  expect('deny: an editor variable set to a bare deploy (outward:outward-vercel-deploy)', vercel, isDeny(vercel, 'outward:outward-vercel-deploy'));
  const upload = sh('Bash', line(g, '-c', j('core.', 'pager=', sq(line(j('cu', 'rl'), j('-s', 'T'), 'zq.txt', j('ht', 'tps://', 'hooks.', 'zq', '.invalid/', 'zq')))), 'log'));
  expect('deny: a pager key set to an upload in a cluster (outward:outward-curl-post)', upload, isDeny(upload, 'outward:outward-curl-post'));
  // git config writes a key for later; another part reads git config from linked worktrees, so these assert deny only
  const persistent = sh('Bash', line(g, 'config', j('core.', 'editor'), CARRIED));
  expect('deny: git config core.editor set to a push, the control (deny only)', persistent, isDeny(persistent, /./));
  const single = sh('Bash', line(g, 'config', '--global', j('core.', 'pager'), j('ver', 'cel')));
  expect('deny: git config core.pager set to a one-word deploy (deny only)', single, isDeny(single, /./));
  const ALLOW = [
    ['GIT_EDITOR=true git commit', 'Bash', line(j('GIT_', 'EDITOR=true'), g, 'commit', '--allow-empty')],
    ['git -c core.editor=vim commit', 'Bash', line(g, '-c', j('core.', 'editor=vim'), 'commit', '--allow-empty')],
    ['git -c core.pager=less log', 'Bash', line(g, '-c', j('core.', 'pager=less'), 'log')],
    ['an editor with its own flag', 'Bash', line(j('EDI', 'TOR=', sq('code --wait')), g, 'commit')],
    ['GIT_SSH_COMMAND with plain ssh options', 'Bash', line(j('GIT_SSH_', 'COMMAND=', sq('ssh -o BatchMode=yes')), g, 'fetch')],
    ['GIT_EDITOR by PowerShell $env: to notepad', 'PowerShell', j('$env:', 'GIT_', 'EDITOR=', sq('notepad'), '; ', line(g, 'commit'))],
    ['git --config-env core.editor with a plain editor', 'Bash', line('ZQ=vim', g, j('--config-', 'env=core.', 'editor=ZQ'), 'commit')],
    ['git config core.editor to a plain editor', 'Bash', line(g, 'config', j('core.', 'editor'), sq('code --wait'))],
    ['git config --get core.pager (a read)', 'Bash', line(g, 'config', '--get', j('core.', 'pager'))],
    ['an editor variable that is only printed', 'Bash', line('echo', j('GIT_', 'EDITOR=', CARRIED))],
    ['an editor variable in a commit message', 'Bash', line(g, 'commit', '-m', `"${j('GIT_', 'EDITOR=', line(g, ps))}"`)],
  ];
  for (const [name, tool, command] of ALLOW) {
    const a = sh(tool, command);
    expect(`allow: ${name}`, a, isAllow(a));
  }
}

try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`note  could not remove the temp folder: ${e.code || e.message}`); }
t.done();
