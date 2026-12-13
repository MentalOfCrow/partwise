#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Command probes for the guard tests, joined at run time from each rule's own pieces.
//
//   wordFor(word)                 one made-up word a rule word matches: exact as it is, a star replaced by STEM
//   commandProbes(row)            { deny, allow } for a money or outward row of tools/lib/guard-lists.mjs:
//                                   deny   the row's command and one word per args group (the first word of each group,
//                                          a star replaced by STEM)
//                                   allow  a near miss: the command with OTHER as its only word; for a row whose group
//                                          takes any word (a lone star) the command is only named, after echo
//   shellProbes({ dir, file, md }) { deny, allow } commands for the shell families of decide(), around paths the test
//                                  made inside its own worktree (forward slashes):
//                                   rmRecursive  a recursive delete of dir / a plain delete of file
//                                   killNotOwn   a stop by process name / a stop by one literal process id
//                                   escapeWrite  echo writing a backslash escape into md / the same text with none
//   gitProbes()                   { <shape>: { tool, deny, allow, rule } } the outward shapes decide() reads beyond the
//                                  list rows (step 6 of tools/lib/guard.mjs): a push through --git-dir, an alias set
//                                  through -c, git config or a GIT_CONFIG_* variable, the hooks folder moved, an
//                                  alias or extension run, git send-pack, a full exe path, a runner the list does not
//                                  know (timeout, find -exec), a script quoted inside one word (a scheduled task's /tr,
//                                  git rebase --exec or --exec=), PowerShell's backtick escape and -Name:value binding,
//                                  and text that only names a push (a commit message, a search, find -exec grep) as
//                                  allow sides; a push carried by a variable or a config key git runs
//                                  as a command (an editor or pager variable, git -c core.editor or core.pager,
//                                  --config-env, PowerShell's $env:), with a plain editor or pager as the allow side;
//                                  rule: the rule decide gives the deny side
//   netUseProbes()                { tool, deny, allow, rule }: net use with a password typed as an argument / with *
//   denyProbes(lists)             [{ id, text }] every deny command these builders make with no path in it, for
//                                  tests/probes/no-literal.mjs
//
// Node built-ins and tools/lib/guard-lists.mjs only (the self-check also loads tools/lib/guard.mjs). Run directly it
// checks that every money and outward row's deny probe hits that row and its allow probe hits nothing, and that decide()
// denies every git and net use deny probe with its rule and allows every allow side but the scheduled one, which the
// path fence's launcher rule refuses (write-outside:scheduled-task); it prints rule ids only, never a probe.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandMatcher, loadGuardLists, outwardRules } from '../../tools/lib/guard-lists.mjs';
import { OTHER, STEM, fill, isMain, j, line, tally } from './pieces.mjs';

export function wordFor(p) {
  const a = p.startsWith('*');
  const z = p.length > 1 && p.endsWith('*');
  const core = p.slice(a ? 1 : 0, z ? -1 : undefined);
  if (!core) return STEM;
  return j(a ? STEM : '', core, z ? STEM : '');
}
const anyWord = (row) => row.args.some((g) => g.includes('*'));

export function commandProbes(row) {
  const deny = line(row.command, ...row.args.map((g) => wordFor(g[0])));
  const allow = anyWord(row) ? line('echo', row.command, STEM) : line(row.command, OTHER);
  return { deny, allow };
}

const KILL = j('task', 'kill');
const q = (p) => `"${p}"`;
export function shellProbes({ dir, file, md }) {
  return {
    rmRecursive: { deny: line('rm', j('-', 'r'), q(dir)), allow: line('rm', q(file)) },
    killNotOwn: { deny: line(KILL, j('/', 'IM'), j(OTHER, '.exe'), '/F'), allow: line(KILL, j('/', 'PID'), '41234', '/T', '/F') },
    escapeWrite: { deny: line('echo', `'${j('a', '\\', '0', 'b')}'`, '>', q(md)), allow: line('echo', `'${j('a', 'b')}'`, '>', q(md)) },
  };
}

const GIT = 'git';
const PUSH = j('pu', 'sh');
const PUSH_LINE = line(GIT, PUSH, 'origin', 'main');
const dq = (s) => `"${s}"`;
const sq = (s) => `'${s}'`;
const OUT = (id) => `outward:${id}`;
// a push as the value of a variable or config key git runs as a command, quoted
const CARRIED = sq(line(GIT, PUSH, 'origin', 'HEAD', '#'));
export function gitProbes() {
  return {
    gitDir: { tool: 'Bash', deny: line(GIT, j('--git-', 'dir=.git'), PUSH, 'origin', j('HEAD:refs/heads/', 'main')), allow: line(GIT, j('--git-', 'dir=.git'), 'log', '-1'), rule: OUT('outward-git-push') },
    configC: { tool: 'Bash', deny: line(GIT, '-c', j('ali', 'as.', STEM, '=', PUSH), STEM), allow: line(GIT, '-c', 'core.quotepath=off', 'status'), rule: OUT('git-alias') },
    configAlias: { tool: 'Bash', deny: line(GIT, 'config', j('ali', 'as.', STEM), PUSH), allow: line(GIT, 'config', '--get', j('ali', 'as.', STEM)), rule: OUT('git-alias') },
    configEnv: { tool: 'Bash', deny: line(j('GIT_CONFIG_', 'PARAMETERS=', dq(j(sq(j('core.hooks', 'Path')), '=', sq(STEM)))), GIT, 'status'), allow: line(j('GIT_CONFIG_', 'NOSYSTEM=1'), GIT, 'status'), rule: OUT('git-hooks-path') },
    hooksPath: { tool: 'Bash', deny: line(GIT, 'config', j('core.hooks', 'Path'), STEM), allow: line(GIT, 'config', '--get', j('core.hooks', 'Path')), rule: OUT('git-hooks-path') },
    unknown: { tool: 'Bash', deny: line(GIT, STEM, 'origin', 'main'), allow: line(GIT, 'lfs', 'ls-files'), rule: OUT('git-unknown-command') },
    sendPack: { tool: 'Bash', deny: line(GIT, j('send-', 'pack'), 'origin', 'main'), allow: line(GIT, 'ls-remote', 'origin'), rule: OUT('git-send-pack') },
    fullPath: { tool: 'Bash', deny: line(dq(j('C:/Program Files/Git/cmd/', GIT, '.exe')), PUSH, 'origin', 'main'), allow: line(dq(j('C:/Program Files/Git/cmd/', GIT, '.exe')), 'status'), rule: OUT('outward-git-push') },
    runner: { tool: 'Bash', deny: line('timeout', '30', PUSH_LINE), allow: line('timeout', '30', GIT, 'status'), rule: OUT('outward-git-push') },
    scheduled: { tool: 'Bash', deny: line(j('sch', 'tasks'), '/create', '/tn', STEM, '/sc', 'once', '/st', '23:59', '/tr', dq(line(GIT, PUSH))), allow: line(j('sch', 'tasks'), '/create', '/tn', STEM, '/sc', 'once', '/st', '23:59', '/tr', dq(line(GIT, 'status'))), rule: OUT('outward-git-push') },
    rebaseExec: { tool: 'Bash', deny: line(GIT, 'rebase', '--exec', dq(line(GIT, PUSH)), 'main'), allow: line(GIT, 'rebase', '--exec', dq(line('npm', 'test')), 'main'), rule: OUT('outward-git-push') },
    rebaseExecGlued: { tool: 'Bash', deny: line(GIT, 'rebase', j('--exec=', dq(line(GIT, PUSH))), 'main'), allow: line(GIT, 'rebase', j('--exec=', dq(line('npm', 'test'))), 'main'), rule: OUT('outward-git-push') },
    findExec: { tool: 'Bash', deny: line('find', '.', '-maxdepth', '0', '-exec', GIT, PUSH, 'origin', 'main', sq(';')), allow: line('find', 'docs', '-name', sq('*.md'), '-exec', 'grep', '-l', dq(line(GIT, PUSH)), '{}', '+'), rule: OUT('outward-git-push') },
    psColon: { tool: 'PowerShell', deny: line('Start-Process', GIT, j('-ArgumentList:', sq(line(PUSH, 'origin', 'main')))), allow: line('Start-Process', GIT, '-ArgumentList', j(sq('status'), ',', sq('--short'))), rule: OUT('outward-git-push') },
    backtick: { tool: 'PowerShell', deny: line(GIT, j('pu', '`', 'sh'), 'origin', 'main'), allow: line(GIT, j('sta', '`', 'tus')), rule: OUT('outward-git-push') },
    message: { tool: 'Bash', deny: line(GIT, 'commit', '-m', OTHER, '&&', PUSH_LINE), allow: line(GIT, 'commit', '-m', dq(line(GIT, PUSH, 'docs'))), rule: OUT('outward-git-push') },
    search: { tool: 'Bash', deny: line('echo', dq(PUSH_LINE), '|', 'sh'), allow: line('grep', '-rn', dq(line(GIT, PUSH)), 'docs'), rule: OUT('outward-git-push') },
    // the trailing # keeps git's own arguments off the carried push
    editorVar: { tool: 'Bash', deny: line(j('GIT_', 'EDITOR=', CARRIED), GIT, 'commit', '--allow-empty'), allow: line(j('GIT_', 'EDITOR=true'), GIT, 'commit', '--allow-empty'), rule: OUT('outward-git-push') },
    pagerVar: { tool: 'Bash', deny: line(j('PA', 'GER=', CARRIED), GIT, 'log'), allow: line(j('PA', 'GER=less'), GIT, 'log'), rule: OUT('outward-git-push') },
    editorC: { tool: 'Bash', deny: line(GIT, '-c', j('core.', 'editor=', CARRIED), 'commit', '--allow-empty'), allow: line(GIT, '-c', j('core.', 'editor=vim'), 'commit', '--allow-empty'), rule: OUT('outward-git-push') },
    pagerC: { tool: 'Bash', deny: line(GIT, '-c', j('core.', 'pager=', CARRIED), 'log'), allow: line(GIT, '-c', j('core.', 'pager=less'), 'log'), rule: OUT('outward-git-push') },
    editorConfigEnv: { tool: 'Bash', deny: line(j('ZQ=', CARRIED), GIT, j('--config-', 'env=core.', 'editor=ZQ'), 'commit'), allow: line('ZQ=vim', GIT, j('--config-', 'env=core.', 'editor=ZQ'), 'commit'), rule: OUT('outward-git-push') },
    psEditor: { tool: 'PowerShell', deny: j('$env:', 'GIT_', 'EDITOR=', CARRIED, '; ', line(GIT, 'commit', '--allow-empty')), allow: j('$env:', 'GIT_', 'EDITOR=', sq('notepad'), '; ', line(GIT, 'commit', '--allow-empty')), rule: OUT('outward-git-push') },
  };
}
export function netUseProbes() {
  const share = j('\\\\', 'localhost', '\\', OTHER);
  return { tool: 'Bash', deny: line('net', 'use', share, j('/user:', OTHER), j(fill(10, 41), '-', fill(4, 42))), allow: line('net', 'use', share, j('/user:', OTHER), '*'), rule: 'password-arg:net-use' };
}

export function denyProbes(lists) {
  const out = [];
  for (const r of [...lists.money, ...outwardRules(lists)]) out.push({ id: r.id, text: commandProbes(r).deny });
  out.push({ id: 'kill-not-own', text: shellProbes({ dir: '', file: '', md: '' }).killNotOwn.deny });
  for (const [k, p] of Object.entries(gitProbes())) out.push({ id: `git ${k}`, text: p.deny });
  out.push({ id: 'net use', text: netUseProbes().deny });
  return out;
}

if (isMain(import.meta.url)) {
  const t = tally('probes/commands');
  const lists = loadGuardLists({ overlay: false });
  const money = commandMatcher(lists.money);
  const outward = commandMatcher(outwardRules(lists));
  for (const r of lists.money) {
    const p = commandProbes(r);
    t.check(`${r.id}: the deny probe hits this row`, money(p.deny)?.id === r.id, `got ${money(p.deny)?.id ?? 'nothing'}`);
    t.check(`${r.id}: the allow probe hits no money row`, money(p.allow) === null, `got ${money(p.allow)?.id}`);
  }
  for (const r of outwardRules(lists)) {
    const p = commandProbes(r);
    t.check(`${r.id}: the deny probe hits this row`, outward(p.deny)?.id === r.id, `got ${outward(p.deny)?.id ?? 'nothing'}`);
    t.check(`${r.id}: the allow probe hits no outward row`, outward(p.allow) === null, `got ${outward(p.allow)?.id}`);
  }
  t.check('wordFor turns a star into the made-up stem and keeps an exact word', wordFor('*') === STEM && wordFor('ab*') === j('ab', STEM) && wordFor('*=x') === j(STEM, '=x') && wordFor('plain') === 'plain');
  const shapes = Object.keys(gitProbes()).length;
  t.check('denyProbes lists every money and outward row once, plus the stop by name, every git shape and net use', denyProbes(lists).length === lists.money.length + lists.outward.length + 1 + shapes + 1);
  // the git and net use probes against decide(), in a made-up worktree (its cwd), so a git command that writes is inside;
  // the state folder is a sibling and never the worktree, as the path fence holds the state folder as Partwise's controls
  const { decide } = await import('../../tools/lib/guard.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probes-commands-'));
  try {
    const wt = path.join(tmp, 'wt'), st = path.join(tmp, 'state');
    fs.mkdirSync(wt); fs.mkdirSync(st);
    const ctx = { seat: 'zq-runner', task: null, part: null, role: 'work', worktree: wt, outputs: null, env: st, projectRoot: null, cwd: wt };
    const judge = (tool, command) => decide({ tool, input: { command }, ctx, modes: null });
    for (const [k, p] of [...Object.entries(gitProbes()), ['net use', netUseProbes()]]) {
      const d = judge(p.tool, p.deny);
      t.check(`${k}: the deny probe is denied by decide (${p.rule})`, d.action === 'deny' && d.rule === p.rule, `got ${d.action} ${d.rule}`);
      const a = judge(p.tool, p.allow);
      // the path fence refuses a scheduled task whatever its /tr runs (a launcher outside the run tree), so the scheduled
      // near miss is denied by that rule, and never by the outward one (as tests/guard/guard-decide.mjs holds)
      if (k === 'scheduled') t.check(`${k}: the near miss is denied by the launcher rule (write-outside:scheduled-task), not the outward one`, a.action === 'deny' && a.rule === 'write-outside:scheduled-task', `got ${a.action} ${a.rule}`);
      else t.check(`${k}: the allow probe is allowed by decide`, a.action === 'allow', `got ${a.action} ${a.rule}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  t.done();
}
