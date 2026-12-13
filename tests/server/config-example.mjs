#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Config example test (Commands and state): config/partwise.example.json loads through the config loader
// (tools/lib/config.mjs loadConfig) with nothing in it shaped like a key, an email, a path or an IP, and git ignores
// the state folder, env files, your own config, node_modules and worktrees.
//
//   node tests/server/config-example.mjs
//
// Before it imports tools/lib/config.mjs it points HQ_ENV at a new scratch state folder under the OS temp folder, sets
// HQ_REAL_ENV to this repo's root and drops HQ, so the loader never resolves another install. The other processes it
// starts: git check-ignore -q and git status --porcelain (both read-only), and itself once with HQ_ENV, HQ and
// CLAUDE_CONFIG_DIR dropped, to read the default state folder (that child imports config.mjs, which writes nothing).
//
// Checks, each printed PASS or FAIL, then "<n> passed, <m> failed"; the exit code is 0 only with no FAIL:
//   env             HQ_ENV is the new scratch folder (outside the repo), HQ_REAL_ENV the repo root, HQ unset
//   exports         loadConfig, CONFIG_EXAMPLE, CONFIG_FILE and CONFIG_DEFAULTS are there; ENV is the scratch folder,
//                   REAL_ENV the repo root, IS_SCRATCH true
//   example json    the example parses as a JSON object
//   example load    loadConfig on the example gives the defaults for stateDir, projectsRoot, displayName and projects,
//                   with no note
//   unknown keys    the example's _about and _keys come through as written, and so does a key the loader does not
//                   know (a file in the scratch folder)
//   read-where-used the keys read where they are used (worktreeRoot, dataRoot, timeZone, longRunChecks): in the example
//                   as '', '', '' and false, each with its own _keys line, and loaded as written
//   their defaults  with those values: dataRootOf and worktreeRootOf give <home>\partwise-data and its worktrees folder
//                   for the live install ({ scratch: false }), and local-time.mjs zoneOf the machine's own zone
//   overrides       dataRoot (relative to the code root) moves the data folder and the worktree root under it;
//                   worktreeRoot moves only the worktree root; a scratch state folder keeps <state>\data and
//                   <state>\data\worktrees whatever they say, as DATA_ROOT and WORKTREE_ROOT of this process show
//   bad file        a file that does not parse gives the defaults and one note, and leaves the module's note alone
//   detectors       each shape check catches its planted samples (built from pieces here, so this file holds none)
//                   and lets plain values through
//   shapes          no value and no key of the example, as written or as loaded, has a key, email, path or IP shape;
//                   a hit prints where it is and which shape, never the value
//   ignored         git check-ignore -q says yes for .partwise/x, .env, a.env, config/x.local.json, node_modules/x and
//                   worktrees/x, and no for config/partwise.example.json
//   default state   with HQ_ENV unset, ENV is the .partwise folder at the code root (or the stateDir a local config names)
//   repo untouched  git status --porcelain is the same before and after, and no .partwise folder appeared
//   cleanup         the scratch folder is removed
// Imports: Node built-ins only, then tools/lib/config.mjs (the module under test) and tools/lib/local-time.mjs (which
// reads the timeZone key; it imports only config.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), '..', '..');
const CONFIG_MJS = path.join(REPO, 'tools', 'lib', 'config.mjs');
const EXAMPLE = path.join(REPO, 'config', 'partwise.example.json');
const CHILD_FLAG = '--child-default-state';
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (parent, p) => { const rel = path.relative(parent, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// ---------- the child: the default state folder, HQ_ENV unset ----------
if (process.argv[2] === CHILD_FLAG) {
  if (process.env.HQ_ENV || process.env.HQ) { console.log(JSON.stringify({ error: 'HQ_ENV or HQ is set here, so nothing is imported' })); process.exit(2); }
  const c = await import(pathToFileURL(CONFIG_MJS).href);
  console.log(JSON.stringify({ env: c.ENV, codeRoot: c.CODE_ROOT, stateDir: c.USER_CONFIG.stateDir, scratch: c.IS_SCRATCH }));
  process.exit(0);
}

const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return !!ok; };
const info = (text) => console.log(`INFO ${text}`);
const git = (args) => spawnSync('git', ['-C', REPO, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const statusOf = () => { const r = git(['status', '--porcelain']); return r.status === 0 ? r.stdout : null; };

// ---------- shapes ----------
// Every sample and prefix is joined from pieces at run time, so this file itself holds no key, email, path or IP.
const join = (...p) => p.join('');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const KEY_PREFIXES = [['s', 'k-'], ['g', 'hp_'], ['g', 'ho_'], ['git', 'hub_pat_'], ['x', 'oxb-'], ['x', 'oxp-'], ['A', 'KIA'], ['A', 'Iza'], ['e', 'yJ'], ['-----BEG', 'IN']].map((p) => join(...p));
const KEY_RES = KEY_PREFIXES.map((p) => new RegExp(`(?<![A-Za-z0-9])${esc(p)}[A-Za-z0-9_+=-]{8,}`));
const SHAPES = {
  // a known key prefix, or a long unbroken blob of letters and digits (32 or more, both kinds in it)
  key: (s) => KEY_RES.some((re) => re.test(s)) || (s.match(/[A-Za-z0-9_+=-]{32,}/g) || []).some((b) => /[0-9]/.test(b) && /[A-Za-z]/.test(b)),
  email: (s) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(s),
  // any slash or backslash, a drive letter, an env variable reference or a home folder sign
  path: (s) => /[\\/]/.test(s) || /(?:^|[^A-Za-z0-9])[A-Za-z]:(?:$|[^A-Za-z0-9\s])/.test(s) || /%[A-Za-z_][A-Za-z0-9_]*%/.test(s) || /\$(?:HOME|USERPROFILE|env:)/i.test(s) || /(?:^|\s)~(?=$|\s)/.test(s),
  ip: (s) => /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/.test(s) || /(?<![\w:])(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}(?![\w:])/i.test(s) || /(?<![\w:])::(?:[0-9a-f]{1,4})?(?![\w:])/i.test(s),
};
const PLANTED = {
  key: [join(KEY_PREFIXES[0], 'ant', '-', 'Q9x'.repeat(8)), 'Ab3'.repeat(12), join(KEY_PREFIXES[1], 'Zz7'.repeat(10))],
  email: [join('someone', '@', 'example', '.', 'com'), join('a.b', '@', 'mail', '.', 'example', '.', 'org')],
  path: [join('C', ':', '\\', 'Users', '\\', 'someone'), join('/', 'home', '/', 'someone'), join('%', 'USERPROFILE', '%', '\\', 'x'), join('projects', '/', 'a'), join('D', ':')],
  ip: [[192, 0, 2, 7].join('.'), ['2001', 'db8', '0', '1'].join(':'), join(':', ':', '1')],
};
const PLAIN = ['Project A', 'project-a', '.partwise', 'you', '', 'the state folder: tasks, runtime, comms and the dashboard data live in it.', 'id: letters, digits, dot, dash or underscore.'];
function shapeHits(v, at, out, counter) {
  const test = (s, where) => { counter.n++; for (const [kind, is] of Object.entries(SHAPES)) if (is(s)) out.push(`${where} ${kind}`); };
  if (typeof v === 'string') return test(v, at);
  if (typeof v === 'number') return test(String(v), at);
  if (Array.isArray(v)) return v.forEach((x, i) => shapeHits(x, `${at}[${i}]`, out, counter));
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { test(k, `${at}.${k} (the key)`); shapeHits(x, `${at}.${k}`, out, counter); }
}

// ---------- run ----------
const RUN = path.join(os.tmpdir(), `partwise-config-example-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
const STATE = path.join(RUN, 'state');
const STATE_AT_ROOT = path.join(REPO, '.partwise');
const hadState = fs.existsSync(STATE_AT_ROOT);
const statusBefore = statusOf();
try {
  fs.mkdirSync(STATE, { recursive: true });
  process.env.HQ_ENV = STATE;
  process.env.HQ_REAL_ENV = REPO;
  delete process.env.HQ;
  check('env', !inside(REPO, RUN) && same(process.env.HQ_ENV, STATE) && same(process.env.HQ_REAL_ENV, REPO) && !process.env.HQ, 'a new scratch state folder under the OS temp folder, HQ_REAL_ENV the repo root, HQ unset');

  const cfg = await import(pathToFileURL(CONFIG_MJS).href);
  const exportsThere = typeof cfg.loadConfig === 'function' && typeof cfg.CONFIG_FILE === 'string' && same(cfg.CONFIG_EXAMPLE, EXAMPLE) && !!cfg.CONFIG_DEFAULTS && typeof cfg.CONFIG_DEFAULTS === 'object';
  check('exports', exportsThere && same(cfg.ENV, STATE) && same(cfg.REAL_ENV, REPO) && cfg.IS_SCRATCH === true, 'loadConfig, CONFIG_EXAMPLE, CONFIG_FILE, CONFIG_DEFAULTS; ENV the scratch folder, REAL_ENV the repo root, IS_SCRATCH true');

  let raw = null, rawWhy = '';
  try { raw = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8')); } catch (e) { rawWhy = String(e?.message || e).slice(0, 160); }
  const rawOk = !!raw && typeof raw === 'object' && !Array.isArray(raw);
  check('example json', rawOk, rawOk ? `${Object.keys(raw).length} top-level keys` : `does not parse: ${rawWhy || 'not an object'}`);

  const KNOWN = ['stateDir', 'projectsRoot', 'displayName', 'projects'];
  const defaults = JSON.parse(JSON.stringify(cfg.CONFIG_DEFAULTS));
  const notes = [];
  const loaded = cfg.loadConfig({ file: EXAMPLE, note: (why) => notes.push(why) });
  const differs = KNOWN.filter((k) => JSON.stringify(loaded[k]) !== JSON.stringify(defaults[k]) || (rawOk && JSON.stringify(raw[k]) !== JSON.stringify(defaults[k])));
  check('example load', !differs.length && !notes.length && Array.isArray(loaded.projects) && loaded.projects.length > 0,
    differs.length ? `differs from the defaults in ${differs.join(', ')}` : notes.length ? `the loader noted: ${notes[0]}` : `the defaults, with ${loaded.projects.length} made-up projects`);

  const extraFile = path.join(RUN, 'extra.json');
  const later = { on: true, list: [1, 2], name: 'later' };
  fs.writeFileSync(extraFile, JSON.stringify({ laterPart: later, displayName: 'Someone' }));
  const extra = cfg.loadConfig({ file: extraFile });
  const docKept = rawOk && JSON.stringify(loaded._about) === JSON.stringify(raw._about) && JSON.stringify(loaded._keys) === JSON.stringify(raw._keys);
  check('unknown keys', docKept && JSON.stringify(extra.laterPart) === JSON.stringify(later) && extra.displayName === 'Someone' && JSON.stringify(extra.projects) === JSON.stringify(defaults.projects),
    "the example's _about and _keys, and a key the loader does not know, come through as written");

  // the keys read where they are used: off or empty in the example, each documented, loaded as written
  const USED = { worktreeRoot: '', dataRoot: '', timeZone: '', longRunChecks: false };
  const undocumented = Object.keys(USED).filter((k) => !(rawOk && raw._keys && typeof raw._keys[k] === 'string' && raw._keys[k].trim().length >= 20));
  const unlike = Object.entries(USED).filter(([k, v]) => !(rawOk && raw[k] === v && loaded[k] === v)).map(([k]) => k);
  check('read-where-used', !undocumented.length && !unlike.length,
    undocumented.length ? `no _keys line for ${undocumented.join(', ')}` : unlike.length ? `not as written or not loaded as written: ${unlike.join(', ')}` : `${Object.keys(USED).join(', ')}: '', '', '' and false, each with a _keys line`);

  const LT = await import(pathToFileURL(path.join(REPO, 'tools', 'lib', 'local-time.mjs')).href);
  const home = os.homedir();
  const liveData = cfg.dataRootOf({ scratch: false, cfg: loaded }), liveWt = cfg.worktreeRootOf({ scratch: false, cfg: loaded });
  const machineZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  check('their defaults', same(liveData, path.join(home, 'partwise-data')) && same(liveWt, path.join(home, 'partwise-data', 'worktrees')) && LT.zoneOf({ cfg: loaded }) === machineZone,
    "the data folder <home>\\partwise-data, the worktree root its worktrees folder, the machine's own zone");

  const dataMoved = { ...loaded, dataRoot: 'made-up-data' };
  const bothMoved = { ...dataMoved, worktreeRoot: 'made-up-worktrees' };
  const movesData = same(cfg.dataRootOf({ scratch: false, cfg: dataMoved }), path.join(REPO, 'made-up-data')) && same(cfg.worktreeRootOf({ scratch: false, cfg: dataMoved }), path.join(REPO, 'made-up-data', 'worktrees'));
  const movesWt = same(cfg.dataRootOf({ scratch: false, cfg: bothMoved }), path.join(REPO, 'made-up-data')) && same(cfg.worktreeRootOf({ scratch: false, cfg: bothMoved }), path.join(REPO, 'made-up-worktrees'));
  const scratchKeeps = same(cfg.dataRootOf({ env: STATE, scratch: true, cfg: bothMoved }), path.join(STATE, 'data')) && same(cfg.worktreeRootOf({ env: STATE, scratch: true, cfg: bothMoved }), path.join(STATE, 'data', 'worktrees'))
    && same(cfg.DATA_ROOT, path.join(STATE, 'data')) && same(cfg.WORKTREE_ROOT, path.join(STATE, 'data', 'worktrees'));
  check('overrides', movesData && movesWt && scratchKeeps,
    !movesData ? 'dataRoot did not move the data folder and the worktree root under it' : !movesWt ? 'worktreeRoot did not move only the worktree root' : !scratchKeeps ? 'a scratch state folder did not keep <state>\\data' : 'dataRoot moves both, worktreeRoot only its own, a scratch state folder neither');

  const badFile = path.join(RUN, 'bad.json');
  fs.writeFileSync(badFile, '{ not json');
  const badNotes = [];
  const bad = cfg.loadConfig({ file: badFile, note: (why) => badNotes.push(why) });
  check('bad file', JSON.stringify(KNOWN.map((k) => bad[k])) === JSON.stringify(KNOWN.map((k) => defaults[k])) && badNotes.length === 1 && cfg.configNote() === null, `the defaults, ${badNotes.length} note(s), module note ${cfg.configNote() === null ? 'untouched' : 'changed'}`);

  for (const kind of Object.keys(SHAPES)) {
    const missed = PLANTED[kind].filter((s) => !SHAPES[kind](s)).length;
    const flagged = PLAIN.filter((s) => SHAPES[kind](s)).length;
    check(`detectors ${kind}`, !missed && !flagged, `catches ${PLANTED[kind].length - missed} of ${PLANTED[kind].length} planted samples, flags ${flagged} of ${PLAIN.length} plain values`);
  }
  for (const [label, value] of [['as written', rawOk ? raw : null], ['as loaded', loaded]]) {
    const hits = [], counter = { n: 0 };
    if (value) shapeHits(value, 'example', hits, counter);
    check(`shapes ${label}`, !!value && !hits.length, value ? (hits.length ? hits.slice(0, 12).join('; ') : `${counter.n} values and keys, no key, email, path or IP shape`) : 'nothing to check');
  }

  for (const p of ['.partwise/x', '.env', 'a.env', 'config/x.local.json', 'node_modules/x', 'worktrees/x']) {
    const r = git(['check-ignore', '-q', p]);
    check(`ignored ${p}`, r.status === 0, r.status === 0 ? '' : r.status === 1 ? 'git does not ignore it' : `git check-ignore exited ${r.status ?? r.error?.code ?? '?'}`);
  }
  const ex = git(['check-ignore', '-q', 'config/partwise.example.json']);
  check('not ignored config/partwise.example.json', ex.status === 1, ex.status === 1 ? '' : ex.status === 0 ? 'git ignores it, so it would never ship' : `git check-ignore exited ${ex.status ?? ex.error?.code ?? '?'}`);

  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) if (['HQ', 'HQ_ENV', 'CLAUDE_CONFIG_DIR'].includes(k.toUpperCase())) delete childEnv[k];
  childEnv.HQ_REAL_ENV = REPO;
  const child = spawnSync(process.execPath, [SELF, CHILD_FLAG], { cwd: REPO, env: childEnv, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  let got = null;
  try { got = JSON.parse(String(child.stdout || '').trim().split(/\r?\n/).pop()); } catch {}
  const ownStateDir = !!got && got.stateDir !== '.partwise';
  if (ownStateDir) info('a local config names its own stateDir; the check follows it');
  check('default state', child.status === 0 && !!got && got.scratch === false && same(got.codeRoot, REPO) && same(got.env, path.resolve(REPO, got.stateDir || '')) && (ownStateDir || same(got.env, STATE_AT_ROOT)),
    got ? (ownStateDir ? "ENV is the local config's stateDir" : 'ENV is the .partwise folder at the code root') : `the child exited ${child.status ?? child.error?.code ?? '?'}`);
} catch (e) {
  check('run', false, String(e?.stack || e).split(/\r?\n/).slice(0, 3).join(' | '));
} finally {
  const statusAfter = statusOf();
  check('repo untouched', statusBefore !== null && statusAfter === statusBefore && fs.existsSync(STATE_AT_ROOT) === hadState,
    statusBefore === null ? 'git status did not run' : statusAfter !== statusBefore ? 'git status changed' : fs.existsSync(STATE_AT_ROOT) !== hadState ? 'a .partwise folder appeared at the code root' : 'git status the same, no .partwise folder made');
  // only the folder this run made: under the OS temp folder, with this test's name
  if (inside(os.tmpdir(), RUN) && path.basename(RUN).startsWith('partwise-config-example-')) { try { fs.rmSync(RUN, { recursive: true, force: true }); } catch {} }
  check('cleanup', !fs.existsSync(RUN), fs.existsSync(RUN) ? 'the scratch folder is still there' : 'the scratch folder is gone');
  const failed = results.filter((x) => !x).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
