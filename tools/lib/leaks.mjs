// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The leak rules. Stale windows from seat runs (headless browsers, dev builds) can fill the task switcher and slow the
// PC. The orphan sweep (proctree.mjs) took only node, vite, mock-claude, headless browsers and HQ servers whose command
// line named a worktree root or %TEMP%\hq-*, and spared anything tied to no run while a live run recorded before it
// existed: a browser with its profile in a %TEMP% folder of its own, a dev build in a target folder and cargo were
// never swept. This module holds the new process kinds and places (pure, no process is started here) and
// the `hq leaks` command; proctree.mjs applies the rules in the sweep and at every run end.
//   leakKind(p, opts)       the rule a listed process falls under by itself, or null:
//                           'browser'   msedge, chrome, chromium, chrome-headless-shell, headless_shell or firefox started
//                                       with --headless (-headless) or --remote-debugging-port, and every headless shell
//                           'dev-build' an exe under ...\target\[<triple>\]debug|release\ or under %TEMP%\hq-* (the
//                                       exe as the command line's first token names it)
//                           'cargo'     cargo.exe or rustc.exe (the rule then asks what it names: fleetNamed)
//                           'next'      node.exe running next dev, next start or Next's start-server.js
//                           never: msedgewebview2.exe (it goes only below a dev build being killed),
//                           claude.exe, a browser with neither flag
//   browserFlag(p)          the flag that makes p a 'browser' ('--headless=new', '--remote-debugging-port=0', 'a
//                           headless shell'), '' for none
//   exePath(p)              the exe's full path from the command line's first token, only when that token is p's own
//                           image with a drive (CIM gives no executable path in HQ's listing); null otherwise
//   placeOf(exe, rule, o)   where a dev build lives: { kind, root?, where }. kind 'installed' (Program
//                           Files, Program Files (x86), WindowsApps, %LOCALAPPDATA%\Programs: never), 'hq-temp',
//                           'worktree' (a git worktree: its root has a .git file), 'main' (a main
//                           checkout: a .git folder; listed, never killed), 'no-repo' (a target folder
//                           in no git checkout), 'elsewhere', 'no-path'. o.gitKind is the injectable on-disk check
//   FLEET_PLACES            the kinds a rule may kill in: hq-temp, worktree
//   gitKindOf(dir)          walks up from dir: { kind: 'worktree' | 'main', root } at the first .git found (a .git file
//                           whose gitdir is a submodule's is passed over), else null. memoGit(fn) caches it per folder
//   pathsIn(commandLine)    the absolute Windows paths a command line names (quoted or not, the value of key=value
//                           tokens too), lower case with backslashes
//   fleetNamed(q, o)        what fleet place q's command line names (an HQ folder in %TEMP%, a worktree root or recorded
//                           worktree, or a git worktree on disk), plain words, else ''
//   scratchTie(c)           { t4, part } from a %TEMP%\hq-<...>-<t4>-<part> folder a normalized command line names
//   isYours(tie, task, part), tieWords(tie), formatRow(row)  the hq leaks line (below)
//   leaksCommand(args, deps)  `node tools/hq.mjs leaks [--kill]`
// `hq leaks [--kill]`: one line per process the rules match, orphans a live run still holds included:
//   pid <pid> | <name> | rule <rule> | <reason>[; held for now: <why>] | kill or list only[ | run <seat> task <id> part <n>]
// then `total: N` and, with HQ_TASK and HQ_PART set, `yours: N` (the lines tied to that run). 'kill' means HQ ends it by
// itself (now, or once what holds it ends); 'list only' that it never will (a dev build under a main checkout,
// anything HQ cannot place). It reads the live HQ folder's runtime (proctrees.json, port-leases.json) wherever it runs
// from, lists the PC's processes once (the shared PowerShell reader), applies the rules to the processes that name
// this HQ folder (the own-folder scope, proctree.mjs leakReport), and ends within 20 s (deps.deadlineMs, 18 s; then it says so and exits 2). --kill kills
// only the lines the sweep would kill now, through safe-kill (proctree.mjs killLeaks), and writes their proc-kill lines
// (reason hq-leaks) only when it runs as the live or a scratch HQ folder, never into a code checkout.
// Node built-ins only; imports no HQ module that starts a process at import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENV, REAL_ENV, IS_SCRATCH, WORKTREE_ROOT } from './config.mjs';

export const RULES = Object.freeze(['browser', 'dev-build', 'cargo', 'next']);
export const BROWSER_NAMES = new Set(['msedge.exe', 'chrome.exe', 'chromium.exe', 'chrome-headless-shell.exe', 'headless_shell.exe', 'firefox.exe']);
const HEADLESS_SHELLS = new Set(['chrome-headless-shell.exe', 'headless_shell.exe']);
// never a root of any rule
export const NEVER_NAMES = new Set(['msedgewebview2.exe', 'claude.exe']);
export const FLEET_PLACES = new Set(['hq-temp', 'worktree']);
const CARGO_NAMES = new Set(['cargo.exe', 'rustc.exe']);
const HEADLESS_RE = /(?:^|[\s"'])(--?headless(?:=[^\s"']*)?)(?=[\s"']|$)/i;
const RDP_RE = /(?:^|[\s"'])(--?remote-debugging-port(?:=[^\s"']*)?)(?=[\s"']|$)/i;
const NEXT_RE = /(?:^|[\\/\s"'])next(?:\.js|\.cmd)?["']?\s+(dev|start)(?=[\s"']|$)/i;
const NEXT_SERVER_RE = /[\\/]next[\\/]dist[\\/]server[\\/]lib[\\/]start-server\.js/i;
const TARGET_RE = /\\target\\(?:[^\\]+\\)?(?:debug|release)\\/;

const lc = (s) => String(s || '').toLowerCase();
export const norm = (s) => lc(s).replace(/\//g, '\\').replace(/\\{2,}/g, '\\').replace(/^\\\?\\/, '');
const TMP = norm(os.tmpdir()).replace(/\\$/, '');
const kindDefaults = () => ({ tmp: TMP });

export function browserFlag(p) {
  const n = lc(p?.name), c = String(p?.commandLine || '');
  if (!BROWSER_NAMES.has(n)) return '';
  const h = c.match(HEADLESS_RE)?.[1];
  if (h) return h;
  const r = c.match(RDP_RE)?.[1];
  if (r) return r;
  return HEADLESS_SHELLS.has(n) ? 'a headless shell' : '';
}
// the command line's first token, quoted or not
function firstToken(c) {
  const s = String(c || '').trimStart();
  if (s.startsWith('"')) { const e = s.indexOf('"', 1); return e > 0 ? s.slice(1, e) : s.slice(1); }
  return s.split(/\s/)[0] || '';
}
export function exePath(p) {
  const tok = firstToken(p?.commandLine).replace(/\//g, '\\').replace(/^\\\\\?\\/, '');
  if (!/^[a-z]:\\/i.test(tok)) return null;
  const base = lc(path.win32.basename(tok)), name = lc(p?.name);
  return base === name || `${base}.exe` === name ? tok : null;
}
// where an exe path sits for the dev-build kind: 'hq-temp', 'target' or null
function devPlace(n, { tmp }) {
  if (n.startsWith(`${tmp}\\hq-`)) return 'hq-temp';
  return TARGET_RE.test(n) ? 'target' : null;
}
export function leakKind(p, o = {}) {
  const n = lc(p?.name), c = String(p?.commandLine || '');
  if (!n || NEVER_NAMES.has(n)) return null;
  if (BROWSER_NAMES.has(n)) return browserFlag(p) ? 'browser' : null;
  if (CARGO_NAMES.has(n)) return 'cargo';
  if (n === 'node.exe') return NEXT_RE.test(c) || NEXT_SERVER_RE.test(c) ? 'next' : null;
  const exe = exePath(p);
  return exe && devPlace(norm(exe), { ...kindDefaults(), ...o }) ? 'dev-build' : null;
}

// ---------- places ----------
const installedRoots = () => [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
  .filter(Boolean).map((x) => norm(x).replace(/\\$/, ''));
export function isInstalled(exe) {
  const n = norm(exe);
  return /^[a-z]:\\program files(?: \(x86\))?\\/.test(n) || n.includes('\\windowsapps\\') || /^[a-z]:\\users\\[^\\]+\\appdata\\local\\programs\\/.test(n) || installedRoots().some((r) => n.startsWith(`${r}\\`));
}
export function gitKindOf(dir, { fsx = fs } = {}) {
  let d = path.win32.resolve(String(dir || ''));
  for (let i = 0; i < 48; i++) {
    const g = path.win32.join(d, '.git');
    let st = null;
    try { st = fsx.statSync(g); } catch {}
    if (st?.isDirectory()) return { kind: 'main', root: d };
    if (st?.isFile()) {
      let txt = '';
      try { txt = String(fsx.readFileSync(g, 'utf8')).slice(0, 500); } catch {}
      if (!(/[\\/]modules[\\/]/i.test(txt) && !/[\\/]worktrees[\\/]/i.test(txt))) return { kind: 'worktree', root: d };
    }
    const up = path.win32.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}
export function memoGit(fn = gitKindOf) {
  const m = new Map();
  return (dir) => { const k = norm(dir); if (!m.has(k)) { let v = null; try { v = fn(dir) || null; } catch {} m.set(k, v); } return m.get(k); };
}
export function placeOf(exe, rule, { gitKind = gitKindOf, tmp = TMP } = {}) {
  if (!exe) return { kind: 'no-path', where: 'no full path in its command line' };
  const raw = String(exe).replace(/\//g, '\\'), n = norm(raw);
  if (isInstalled(n)) return { kind: 'installed', where: 'an installed app' };
  if (n.startsWith(`${tmp}\\hq-`)) return { kind: 'hq-temp', where: 'a state folder in %TEMP%' };
  const t = n.search(TARGET_RE), same = raw.length === n.length ? raw : n;   // n's index holds in raw unless norm shortened it
  const dir = rule === 'dev-build' ? (t > 0 ? same.slice(0, t) : null) : path.win32.dirname(raw);
  const g = dir ? gitKind(dir) : null;
  if (g?.kind === 'worktree') return { kind: 'worktree', root: g.root, where: `the worktree ${g.root}` };
  if (g?.kind === 'main') return { kind: 'main', root: g.root, where: `the main checkout ${g.root}` };
  return rule === 'dev-build' && t > 0 ? { kind: 'no-repo', where: 'a target folder outside every git checkout' } : { kind: 'elsewhere', where: 'a folder outside every worktree and state folder' };
}

// ---------- what a command line names ----------
export function pathsIn(commandLine) {
  const toks = [];
  let cur = '', q = false;
  for (const ch of String(commandLine || '')) {
    if (ch === '"') { q = !q; continue; }
    if (!q && /\s/.test(ch)) { if (cur) toks.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) toks.push(cur);
  const out = [];
  for (let t of toks) {
    const eq = t.match(/^[^=\\/:]*=(.+)$/);
    if (eq) t = eq[1];
    t = t.replace(/^@/, '');
    if (/^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(t)) out.push(norm(t).replace(/\\$/, ''));
  }
  return out;
}
const MAX_GIT_PATHS = 24;
// o: { roots (sweep roots; star ones are %TEMP%\hq-* and match through tmp), allWt (recorded worktrees, normalized),
// gitKind (memoGit'd), tmp }
export function fleetNamed(q, { roots = [], allWt = [], gitKind = memoGit(), tmp = TMP } = {}) {
  const ps = pathsIn(q?.commandLine);
  if (!ps.length) return '';
  const wtRoots = roots.filter((r) => !String(r).endsWith('*')).map((r) => norm(path.resolve(r)).replace(/\\$/, ''));
  const under = (p, r) => p === r || p.startsWith(`${r}\\`);
  for (const p of ps) {
    if (p.startsWith(`${tmp}\\hq-`)) return 'a state folder in %TEMP%';
    if (wtRoots.some((r) => p.startsWith(`${r}\\`)) || allWt.some((w) => under(p, w))) return 'a worktree';
  }
  const seen = new Set();
  for (const p of ps) {
    const t = p.search(/\\target\\/);   // a build path: the checkout is above its target folder
    const dir = t > 0 ? p.slice(0, t) : p;
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (seen.size > MAX_GIT_PATHS) break;
    const g = gitKind(dir);
    if (g?.kind === 'worktree') return `the worktree ${g.root}`;
  }
  return '';
}

// ---------- ties and lines ----------
// %TEMP%\hq-<...>-<t4>-<part> (hq-5f14-2, hq-critic-b9dd-p1) in a normalized command line
export function scratchTie(c, tmp = TMP) {
  const pre = `${tmp}\\hq-`;
  for (let i = c.indexOf(pre); i >= 0; i = c.indexOf(pre, i + 1)) {
    const toks = c.slice(i + tmp.length + 1).split(/[\\"'\s]/)[0].split('-');
    for (let k = 1; k + 1 < toks.length; k++) {
      const m = toks[k + 1].match(/^p?(\d{1,2})$/);
      if (/^[a-z0-9]{4}$/.test(toks[k]) && m) return { t4: toks[k], part: Number(m[1]) };
    }
  }
  return null;
}
export function isYours(tie, task, part) {
  if (!tie || !task || part === undefined || part === null || String(part).trim() === '' || Number(tie.part) !== Number(part)) return false;
  return tie.task ? tie.task === String(task) : !!tie.t4 && tie.t4 === String(task).slice(-4).toLowerCase();
}
export function tieWords(tie) {
  if (!tie) return '';
  return [tie.seat, tie.task ? `task ${tie.task}` : tie.t4 ? `task ...${tie.t4}` : null, Number.isInteger(tie.part) ? `part ${tie.part}` : null].filter(Boolean).join(' ');
}
export function formatRow(r) {
  const run = tieWords(r.tie);
  return `pid ${r.p.pid} | ${r.p.name} | rule ${r.rule} | ${r.hold ? `${r.reason}; held for now: ${r.hold}` : r.reason} | ${r.action === 'list' ? 'list only' : 'kill'}${run ? ` | run ${run}` : ''}`;
}

// ---------- the command ----------
const liveRuntime = () => path.join(REAL_ENV, 'runtime');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const readLiveTrees = (file = path.join(liveRuntime(), 'proctrees.json')) => Object.values(readJson(file)?.trees || {}).filter((r) => r && typeof r === 'object');
// the live HQ folder's sweep roots: its worktree root (config.mjs WORKTREE_ROOT) and %TEMP%\hq-*
export const liveRoots = () => [WORKTREE_ROOT, path.join(os.tmpdir(), 'hq-*')];
const sameDir = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export async function leaksCommand(args = [], deps = {}) {
  const out = deps.out || ((l) => console.log(l));
  const kill = args.includes('--kill');
  const env = deps.env || process.env;
  const deadlineMs = deps.deadlineMs ?? 18000;
  const timer = deadlineMs > 0 ? setTimeout(() => { out(`hq leaks: no answer within ${Math.round(deadlineMs / 1000)} s, so it stops here; nothing more was done`); process.exit(2); }, deadlineMs) : null;
  const PT = deps.proctree || await import('./proctree.mjs');
  try {
    const live = !IS_SCRATCH;
    const report = await PT.leakReport({
      list: deps.list || null,
      trees: deps.trees ?? readLiveTrees(),
      leases: deps.leases ?? PT.liveLeases(path.join(liveRuntime(), 'port-leases.json')),
      listening: deps.listening || null,
      roots: deps.roots ?? (live ? liveRoots() : PT.defaultRoots()),
      gitKind: deps.gitKind,
    });
    const rows = report.rows;
    if (!rows.length) out('No leftover process matches the leak rules.');
    for (const r of rows) out(formatRow(r));
    out(`total: ${rows.length}`);
    const task = env.HQ_TASK, part = env.HQ_PART;
    if (task && part !== undefined && String(part).trim() !== '') out(`yours: ${rows.filter((r) => isYours(r.tie, task, part)).length}`);
    if (kill) {
      const now = rows.filter((r) => r.now);
      const events = IS_SCRATCH || sameDir(ENV, REAL_ENV);
      const gone = new Set((await PT.killLeaks(report, { reason: 'hq-leaks', events })).map((g) => g.pid));
      for (const r of now) out(`${gone.has(r.p.pid) ? 'killed' : 'not killed (still running)'}: pid ${r.p.pid} ${r.p.name} (rule ${r.rule})`);
      out(`killed: ${now.filter((r) => gone.has(r.p.pid)).length} of the ${now.length} the sweep would kill now${now.length < rows.length ? `; ${rows.length - now.length} left: held for now or list only` : ''}`);
    }
    return 0;
  } catch (e) {
    out(`hq leaks failed: ${e?.message || e}`);
    return 1;
  } finally {
    if (timer) clearTimeout(timer);
    if (!deps.list) { try { (await import('./ps-reader.mjs')).shared().close(); } catch {} }
  }
}
