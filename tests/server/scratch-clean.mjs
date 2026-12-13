#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe scratch-folder cleanup: tools/scratch-clean.mjs run as a CLI, on real
// junctions (fs.symlinkSync type 'junction') and, where Windows allows it, real symlinks to a folder and a file, all
// pointing outside the folder being cleaned. A dry run changes nothing; --apply removes the scratch folder while every
// link target and its files survive; folders outside %TEMP%\hq-* and the worktree root, links, folders reached through
// a link, worktrees and drive roots are refused with exit 1.
// The tool runs with TEMP and TMP set to a fake temp folder and HQ_WORKTREES to a fake worktree root, both inside this
// test's scratch folder, so "outside the allowed roots" is always a folder this test made.
// Node 24, no packages, no server. Scratch: %TEMP%\hq-scratch-clean (HQ_TEST_SCRATCH overrides); removed at the end
// with the tool itself (links first), --keep leaves it.
//
//   node tests/server/scratch-clean.mjs
//
// Exit code = failures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(ROOT, 'tools', 'scratch-clean.mjs');
const SC = await import(pathToFileURL(TOOL).href);
const KEEP = process.argv.includes('--keep');
const RUN = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const SCRATCH = process.env.HQ_TEST_SCRATCH || path.join(os.tmpdir(), 'hq-scratch-clean');
const BASE = path.join(SCRATCH, `scratch-clean-${RUN}-${process.pid}`);
const FTEMP = path.join(BASE, 'faketemp');               // %TEMP% as the tool sees it
const HQS = path.join(FTEMP, 'hq-scratch');              // a %TEMP%\hq-* folder
const VICTIM = path.join(HQS, 'victim');                 // the scratch folder that gets cleaned
const OUTSIDE = path.join(BASE, 'outside');              // link target, outside every allowed root
const FENV = path.join(BASE, 'fakeenv');                 // a scratch HQ_ENV's users\ the victim links into
const WROOT = path.join(BASE, 'wtroot');                 // the worktree root as the tool sees it

let pass = 0, fail = 0, skip = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); return ok; }
function skipped(name, why) { skip++; console.log(`SKIP  ${name}: ${why}`); }
function section(name, fn) { try { fn(); } catch (e) { check(`${name}: ran without error`, false, e.stack || e.message); } }

const toolEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TEMP|TMP|HQ_WORKTREES)$/i.test(k))), TEMP: FTEMP, TMP: FTEMP, HQ_WORKTREES: WROOT };
function tool(args, cwd = BASE) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { cwd, env: toolEnv, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
// every entry below dir, never following a link: "rel|kind|size|content" (kind link, dir or file)
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      const rel = path.relative(dir, p);
      if (st.isSymbolicLink()) out.push(`${rel}|link|${fs.readlinkSync(p)}`);
      else if (st.isDirectory()) { out.push(`${rel}|dir`); walk(p); }
      else out.push(`${rel}|file|${st.size}|${fs.readFileSync(p, 'utf8')}`);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.join('\n');
}
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

// ---------- fixture ----------
const inHq = path.relative(os.tmpdir(), SCRATCH).split(/[\\/]/)[0];
if (!/^hq-/i.test(inHq) || path.relative(os.tmpdir(), SCRATCH).startsWith('..')) {
  console.error(`scratch folder must be under %TEMP%\\hq-*: ${SCRATCH}`);
  process.exit(1);
}
write(path.join(OUTSIDE, 'keep.txt'), 'keep me');
write(path.join(OUTSIDE, 'sub', 'keep2.txt'), 'keep me too');
write(path.join(FENV, 'users', 'worker-14', 'settings.json'), '{"never":"deleted"}');
write(path.join(VICTIM, 'a.txt'), 'a');
write(path.join(VICTIM, 'deep', 'b', 'c.txt'), 'c');
write(path.join(VICTIM, 'ro.txt'), 'read-only');
fs.chmodSync(path.join(VICTIM, 'ro.txt'), 0o444);
fs.mkdirSync(path.join(VICTIM, 'deep', 'empty'), { recursive: true });
fs.symlinkSync(OUTSIDE, path.join(VICTIM, 'junc'), 'junction');
fs.symlinkSync(path.join(OUTSIDE, 'sub'), path.join(VICTIM, 'deep', 'junc2'), 'junction');
fs.symlinkSync(path.join(FENV, 'users'), path.join(VICTIM, 'users'), 'junction');
let symlinks = true;
try {
  fs.symlinkSync(OUTSIDE, path.join(VICTIM, 'symdir'), 'dir');
  fs.symlinkSync(path.join(OUTSIDE, 'keep.txt'), path.join(VICTIM, 'deep', 'symfile'), 'file');
} catch (e) { symlinks = false; skipped('symlinks to a folder and a file', `this machine refuses symlink creation (${e.code}; needs Developer Mode or admin), so only junctions are tested`); }
fs.mkdirSync(path.join(FTEMP, 'nothq'), { recursive: true });
fs.symlinkSync(OUTSIDE, path.join(FTEMP, 'hq-linked'), 'junction');
write(path.join(WROOT, 'plain', 'build', 'x.txt'), 'x');
write(path.join(WROOT, 'wt1', '.git'), 'gitdir: C:/nowhere/.git/worktrees/wt1\n');
write(path.join(WROOT, 'wt1', 'src', 'y.txt'), 'y');
write(path.join(WROOT, 'seat', 'wt2', '.git', 'HEAD'), 'ref: refs/heads/main\n');
// loose files a seat left under the worktree root, and a junction out of the root
write(path.join(WROOT, 'seat', 'loose.log'), 'loose');
write(path.join(WROOT, 'top-loose.txt'), 'top');
fs.symlinkSync(OUTSIDE, path.join(WROOT, 'jout'), 'junction');
const LINKS = ['junc', 'deep\\junc2', 'users', ...(symlinks ? ['symdir', 'deep\\symfile'] : [])].map((l) => path.join(VICTIM, l));
const before = { victim: snapshot(VICTIM), outside: snapshot(OUTSIDE), fenv: snapshot(FENV), base: snapshot(BASE) };

// ---------- the tool's source ----------
section('source', () => {
  const src = fs.readFileSync(TOOL, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  check('no fs.rmSync, no recursive option, no shell or child process', !/rmSync|recursive|child_process|exec|spawn/.test(src), src.match(/rmSync|recursive|child_process|exec|spawn/)?.[0]);
  check('deletes only with fs.unlinkSync and fs.rmdirSync', (src.match(/fs\.(unlinkSync|rmdirSync)/g) || []).length >= 3 && !/fs\.(rm|unlink|rmdir)\(/.test(src));
  check('walks with lstat (fs.lstatSync) and never stat', /fs\.lstatSync/.test(src) && !/fs\.statSync/.test(src));
});

// ---------- dry run ----------
section('dry run (default)', () => {
  const r = tool([VICTIM]);
  check('exit 0', r.code === 0, `${r.code} ${r.err}`);
  check(`lists the ${LINKS.length} links with their targets`, LINKS.every((l) => r.out.includes(`  ${l} -> `)) && r.out.includes(`would unlink ${LINKS.length} link(s) first, never touching their targets`), r.out);
  check('lists the files and folders it would delete, children first', r.out.includes(`file   ${path.join(VICTIM, 'deep', 'b', 'c.txt')}`) && r.out.includes(`file   ${path.join(VICTIM, 'ro.txt')}`)
    && r.out.indexOf(`folder ${path.join(VICTIM, 'deep', 'b')}`) < r.out.indexOf(`folder ${path.join(VICTIM, 'deep')}\n`) && r.out.indexOf(`folder ${path.join(VICTIM, 'deep')}\n`) < r.out.indexOf(`folder ${VICTIM}\n`), r.out);
  check('never lists anything inside a link target', !r.out.includes('keep.txt') && !r.out.includes('settings.json'), r.out);
  check('says it is a dry run', r.out.includes('dry run: nothing changed. Run again with --apply to do it.'));
  check('changed nothing (the scratch folder, the link targets and users\\ are byte-identical)', snapshot(VICTIM) === before.victim && snapshot(OUTSIDE) === before.outside && snapshot(FENV) === before.fenv && snapshot(BASE) === before.base);
});

// ---------- refusals ----------
section('refusals (exit 1, one "refused:" line, nothing changed)', () => {
  const cases = [
    ['a folder outside %TEMP%\\hq-* and the worktree root', OUTSIDE, /not under %TEMP%\\hq-\*/],
    ['the temp folder itself', FTEMP, /not under %TEMP%\\hq-\*/],
    ['a %TEMP% folder not named hq-*', path.join(FTEMP, 'nothq'), /not under %TEMP%\\hq-\*/],
    ['.. that climbs out of an hq-* folder', `${HQS}\\..\\..\\outside`, /not under %TEMP%\\hq-\*/],
    ['a junction inside the scratch folder', path.join(VICTIM, 'junc'), /is a junction or symlink/],
    ['a folder reached through a junction (literal path inside, real path outside)', path.join(VICTIM, 'junc', 'sub'), /resolves to .* through a junction or symlink/],
    ['a %TEMP%\\hq-* folder that is itself a junction', path.join(FTEMP, 'hq-linked'), /is a junction or symlink/],
    ['a folder below an hq-* junction', path.join(FTEMP, 'hq-linked', 'sub'), /resolves to .* through a junction or symlink/],
    ['the worktree root itself', WROOT, /not under %TEMP%\\hq-\*/],
    ['a worktree under the worktree root (.git file)', path.join(WROOT, 'wt1'), /holds a git worktree or repo .*worktree-clean/],
    ['a seat folder holding a repo (.git folder below)', path.join(WROOT, 'seat'), /holds a git worktree or repo/],
    ['a drive root', 'C:\\', /drive root/],
    ['a drive-relative path', 'C:x', /drive-relative/],
    ['a missing folder', path.join(HQS, 'missing'), /not found/],
    ['a file', path.join(VICTIM, 'a.txt'), /not a folder/],
    ['a file inside a worktree under the worktree root', path.join(WROOT, 'wt1', 'src', 'y.txt'), /inside a git worktree or repo .*worktree-clean/],
    ['a file inside a repo below a seat folder', path.join(WROOT, 'seat', 'wt2', '.git', 'HEAD'), /inside a git worktree or repo/],
    ['a file reached through a junction out of the worktree root', path.join(WROOT, 'jout', 'keep.txt'), /resolves to .* through a junction or symlink, outside every worktree root/],
  ];
  for (const [name, arg, re] of cases) {
    for (const extra of [[], ['--apply']]) {
      const r = tool([arg, ...extra]);
      check(`${name}${extra.length ? ' with --apply' : ''}: refused`, r.code === 1 && /^refused: /.test(r.err) && re.test(r.err) && r.err.trim().split('\n').length === 1 && r.out === '', `${r.code} ${r.err} ${r.out}`);
    }
  }
  const u = tool([]);
  check('no folder: usage, exit 1', u.code === 1 && /refused: usage: node tools\/scratch-clean\.mjs <folder> \[--apply\]/.test(u.err), u.err);
  const two = tool([VICTIM, OUTSIDE]);
  check('two folders: usage, exit 1', two.code === 1 && /usage/.test(two.err), two.err);
  const inside = tool([VICTIM, '--apply'], path.join(VICTIM, 'deep'));
  check('--apply from inside the folder: refused', inside.code === 1 && /run it from outside the folder/.test(inside.err), inside.err);
  check('nothing changed by any refusal', snapshot(VICTIM) === before.victim && snapshot(OUTSIDE) === before.outside && snapshot(FENV) === before.fenv && snapshot(BASE) === before.base);
});

// ---------- --apply ----------
section('--apply', () => {
  const r = tool([VICTIM, '--apply']);
  check('exit 0', r.code === 0, `${r.code} ${r.err}`);
  const lines = r.out.split(/\r?\n/);
  check('every link was unlinked first, before any delete', LINKS.every((l) => lines.some((x) => x.startsWith(`unlinked ${l} -> `))) && lines.findIndex((x) => x.startsWith('deleted ')) > lines.findLastIndex((x) => x.startsWith('unlinked ')), r.out);
  check('the scratch folder is gone', !fs.existsSync(VICTIM) && r.out.includes(`removed ${VICTIM}`), r.out);
  check('the junction target and all its files survive, unchanged', snapshot(OUTSIDE) === before.outside && fs.readFileSync(path.join(OUTSIDE, 'keep.txt'), 'utf8') === 'keep me' && fs.readFileSync(path.join(OUTSIDE, 'sub', 'keep2.txt'), 'utf8') === 'keep me too', snapshot(OUTSIDE));
  check('the users\\ folder the scratch folder linked into survives, unchanged', snapshot(FENV) === before.fenv && fs.existsSync(path.join(FENV, 'users', 'worker-14', 'settings.json')));
  check('the read-only file was deleted too', !fs.existsSync(path.join(VICTIM, 'ro.txt')));
  check('the rest of the hq-* folder is untouched (only the victim went)', fs.existsSync(HQS) && fs.readdirSync(HQS).length === 0 && fs.lstatSync(path.join(FTEMP, 'hq-linked')).isSymbolicLink());
  if (symlinks) check('the folder symlink and file symlink targets survive', fs.existsSync(path.join(OUTSIDE, 'keep.txt')) && snapshot(OUTSIDE) === before.outside);
  else skipped('folder and file symlink targets survive --apply', 'symlinks could not be created here');
  const again = tool([VICTIM]);
  check('a second run is refused (not found)', again.code === 1 && /not found/.test(again.err), again.err);
});

section('worktree root: a plain folder (no .git) is cleaned', () => {
  const dir = path.join(WROOT, 'plain');
  const d = tool([dir]);
  check('dry run allowed, nothing changed', d.code === 0 && /inside the worktree root/.test(d.out) && fs.existsSync(path.join(dir, 'build', 'x.txt')), `${d.code} ${d.err}`);
  const a = tool([dir, '--apply']);
  check('--apply removes it; the worktree next to it stays', a.code === 0 && !fs.existsSync(dir) && fs.existsSync(path.join(WROOT, 'wt1', 'src', 'y.txt')), `${a.code} ${a.err}`);
});

section('a single file under the worktree root', () => {
  const f = path.join(WROOT, 'seat', 'loose.log');
  const d = tool([f]);
  check('dry run: exit 0, names the one file, changes nothing', d.code === 0 && d.out.includes(`scratch file ${f}`) && d.out.includes(`  file   ${f}`) && d.out.includes('dry run: nothing changed') && fs.readFileSync(f, 'utf8') === 'loose', `${d.code} ${d.err} ${d.out}`);
  const a = tool([f, '--apply']);
  check('--apply deletes only that file; the seat folder and the repo in it stay', a.code === 0 && !fs.existsSync(f) && a.out.includes(`removed ${f}`) && fs.existsSync(path.join(WROOT, 'seat', 'wt2', '.git', 'HEAD')), `${a.code} ${a.err} ${a.out}`);
  const top = path.join(WROOT, 'top-loose.txt');
  const t2 = tool([top, '--apply']);
  check('a loose file directly in the worktree root goes too', t2.code === 0 && !fs.existsSync(top), `${t2.code} ${t2.err}`);
  check('the junction out of the root and its target are untouched', fs.lstatSync(path.join(WROOT, 'jout')).isSymbolicLink() && snapshot(OUTSIDE) === before.outside);
  const again = tool([f]);
  check('a second run is refused (not found)', again.code === 1 && /not found/.test(again.err), again.err);
});

section('in-process API: check() and scan() see the same plan as the CLI', () => {
  const dir = path.join(HQS, 'api');
  write(path.join(dir, 'f.txt'), 'f');
  fs.symlinkSync(OUTSIDE, path.join(dir, 'j'), 'junction');
  const s = SC.scan(dir);
  check('scan: one link, one file, the folder; never walks into the link', s.links.length === 1 && s.links[0] === path.join(dir, 'j') && s.files.length === 1 && s.dirs.length === 1 && s.dirs[0] === dir, JSON.stringify(s));
  const a = tool([dir, '--apply']);
  check('--apply on it: gone, target intact', a.code === 0 && !fs.existsSync(dir) && snapshot(OUTSIDE) === before.outside, `${a.code} ${a.err}`);
});

// ---------- cleanup: with the tool's own functions (links first), from outside the folder ----------
if (!KEEP) {
  try {
    const plan = SC.check(BASE);
    SC.apply(plan, () => {});
  } catch (e) { console.log(`note: cleanup of ${BASE} failed: ${e.message}`); }
} else console.log(`kept ${BASE}`);
console.log(`\nscratch-clean: ${pass} pass, ${fail} fail, ${skip} skipped`);
process.exit(fail);
