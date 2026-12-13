#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The dashboard build (tools/lib/app-build.mjs) on a first start. Node 24, no packages, nothing paid; no server, no
// port (never the default server port), and the real npm only in section 3. Every file lives in a scratch folder under the OS temp folder
// (tests/lib/scratch.mjs), removed at exit unless --keep; HQ_ENV points into it before the module loads.
// 1. A fresh clone builds on its first start whatever the port: a real state folder passes buildMissing (tools/hq.mjs
//    serve: !IS_SCRATCH, for every port), so with no dashboard/app and none to copy the build runs: npm ci, then npm
//    run build, the build swapped in with its stamp. Through an injectable runner, a fake that records each call and
//    writes the index.html a build would, so no npm runs here.
//    Kept as it was: a scratch or test server (no buildMissing) installs and builds nothing unless HQ_APP_BUILD=1 and
//    gets runtime/app-last-good back when there is one; HQ_APP_BUILD=0 skips everything, buildMissing too; a build
//    already there on another port stays, changed sources or not; a build to copy is copied, not built; a first build
//    that fails leaves no half build. And the wiring: serve passes buildMissing: !IS_SCRATCH, the port plays no part.
// 2. What the npm children get: both npm calls get BUILD_ENV (NODE_DISABLE_COMPILE_CACHE=1, npm_config_logs_max=0)
//    over this process's env; buildEnv drops a same-named key in any case; the arguments stay exactly as
//    tests/hygiene/no-remote.mjs lists the install.
// 3. A real short npm run (npm run of a made-up script in a scratch package) through the default runner, with TEMP,
//    TMP and TMPDIR in a scratch folder and npm's logs folder in another: with buildEnv it leaves no node-compile-cache
//    and no debug log file; the same run without it (the control) shows what those two stop, when this Node and npm
//    write them at all.
//
//   node tests/server/app-build.mjs [--keep]
//
// One PASS or FAIL line per check, then "<n> passed, <m> failed". Exit code 1 on any failure.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const T = scratchDir('app-build');
const STATE = path.join(T, 'state');
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
process.env.HQ_ENV = STATE;
for (const k of Object.keys(process.env)) if (/^HQ_APP_BUILD(_FAIL)?$/i.test(k)) delete process.env[k];
const AB = await import('../../tools/lib/app-build.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e?.stack || e?.message || e); } }
const json = (v) => JSON.stringify(v);
const exists = (p) => fs.existsSync(p);
const appOf = (root) => path.join(root, 'dashboard', 'app');

// a made-up code root: dashboard/app-src with a package.json, a lockfile and one source file, and dashboard/lib
let roots = 0;
function makeRoot(tag) {
  const root = path.join(T, `root-${++roots}-${tag}`);
  const src = path.join(root, 'dashboard', 'app-src');
  fs.mkdirSync(path.join(src, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dashboard', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: 'made-up-app', private: true, scripts: { build: 'made-up-build' }, devDependencies: { 'made-up-dep': '1.0.0' } }, null, 2));
  fs.writeFileSync(path.join(src, 'package-lock.json'), '{}\n');
  fs.writeFileSync(path.join(src, 'src', 'main.tsx'), 'export const hello = 1;\n');
  fs.writeFileSync(path.join(root, 'dashboard', 'lib', 'shared.js'), 'export const shared = 1;\n');
  return root;
}
// the fake runner: records { cmd, args, cwd, env } per call. git rev-parse --git-common-dir answers commonDir (default
// .git: the root is its own main worktree, so there is no other build to copy); npm ci writes an install; npm run
// build writes index.html into its --outDir; failCi makes npm ci exit 1
function fakeRunner({ commonDir = '.git', failCi = false } = {}) {
  const calls = [];
  const run = async (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args: [...args], cwd: opts.cwd, env: opts.env });
    if (cmd === 'git') return { code: 0, stdout: `${commonDir}\n`, stderr: '' };
    if (cmd === 'npm' && args[0] === 'ci') {
      if (failCi) return { code: 1, stdout: '', stderr: 'made-up install failure' };
      const nm = path.join(opts.cwd, 'node_modules');
      fs.mkdirSync(path.join(nm, 'made-up-dep'), { recursive: true });
      fs.writeFileSync(path.join(nm, 'made-up-dep', 'package.json'), '{}\n');
      fs.writeFileSync(path.join(nm, '.package-lock.json'), '{}\n');
      return { code: 0, stdout: 'added 1 package', stderr: '' };
    }
    if (cmd === 'npm' && args[0] === 'run' && args[1] === 'build') {
      const out = path.resolve(opts.cwd, args[args.indexOf('--outDir') + 1]);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><title>made-up build</title>\n');
      return { code: 0, stdout: 'built', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `the fake runner has no answer for ${cmd} ${args.join(' ')}` };
  };
  return { run, calls };
}
const npmCalls = (calls) => calls.filter((c) => c.cmd === 'npm');
const verbs = (calls) => calls.map((c) => `${c.cmd} ${c.args.slice(0, 2).join(' ')}`).join(' | ') || 'none';
const logged = () => { const lines = []; return { lines, log: (m) => lines.push(String(m)) }; };

let firstCalls = [];
await section('1. a fresh clone builds on its first start, whatever the port', async () => {
  const root = makeRoot('fresh');
  const { run, calls } = fakeRunner();
  const L = logged();
  const r = await AB.ensureAppBuild({ root, live: false, buildMissing: true, run, env: STATE, log: L.log });
  firstCalls = calls;
  check('a real state folder on another port, no dashboard/app and none to copy: npm ci, then npm run build, the build swapped in',
    r.ok === true && r.built === true && r.source === 'built' && r.reason === 'missing' && r.install === 'no node_modules'
    && verbs(calls) === 'git rev-parse --git-common-dir | npm ci --no-audit | npm run build' && exists(path.join(appOf(root), 'index.html')) && exists(path.join(appOf(root), AB.STAMP)),
    `${json(r)}; calls: ${verbs(calls)}`);
  check('it says why in the log: no build here and none to copy, so this start builds it', L.lines.some((l) => /^app build: no dashboard\/app here and none to copy, so this start builds it$/.test(l)) && L.lines.some((l) => /^app build: built dashboard\/app \(\d+ source files\)/.test(l)), json(L.lines));
  check('no temp build folder is left beside dashboard/app', fs.readdirSync(path.join(root, 'dashboard')).filter((n) => n.startsWith('.app-')).length === 0, json(fs.readdirSync(path.join(root, 'dashboard'))));

  // the same clone, started again on another port: the build there stays, changed sources or not
  fs.writeFileSync(path.join(root, 'dashboard', 'app-src', 'src', 'main.tsx'), 'export const hello = 2;\n');
  const again = fakeRunner();
  const r2 = await AB.ensureAppBuild({ root, live: false, buildMissing: true, run: again.run, env: STATE, log: () => {} });
  check('a build already there on another port is kept, changed sources or not: no git, no npm', r2.ok === true && r2.built === false && r2.source === 'kept' && again.calls.length === 0, `${json(r2)}; calls: ${verbs(again.calls)}`);

  // a scratch or test server: no buildMissing
  const sroot = makeRoot('scratch');
  const s = fakeRunner();
  const rs = await AB.ensureAppBuild({ root: sroot, live: false, run: s.run, env: path.join(T, 'state-no-last-good'), log: () => {} });
  check('a scratch or test server (no buildMissing), fresh: nothing installed or built (no npm call), no build',
    rs.built === false && rs.source === 'none' && rs.ok === false && npmCalls(s.calls).length === 0 && !exists(appOf(sroot)) && !exists(path.join(sroot, 'dashboard', 'app-src', 'node_modules')),
    `${json(rs)}; calls: ${verbs(s.calls)}`);
  const lgEnv = path.join(T, 'state-with-last-good');
  fs.mkdirSync(path.join(AB.lastGoodDir(lgEnv)), { recursive: true });
  fs.writeFileSync(path.join(AB.lastGoodDir(lgEnv), 'index.html'), '<!doctype html><title>last good</title>\n');
  const lroot = makeRoot('last-good');
  const l = fakeRunner();
  const rl = await AB.ensureAppBuild({ root: lroot, live: false, run: l.run, env: lgEnv, log: () => {} });
  check('...and with runtime/app-last-good it gets that back, still without npm', rl.ok === true && rl.source === 'last-good' && npmCalls(l.calls).length === 0 && exists(path.join(appOf(lroot), 'index.html')), `${json(rl)}; calls: ${verbs(l.calls)}`);

  process.env.HQ_APP_BUILD = '1';
  try {
    const oroot = makeRoot('build-on');
    const o = fakeRunner();
    const ro = await AB.ensureAppBuild({ root: oroot, live: false, run: o.run, env: STATE, log: () => {} });
    check('HQ_APP_BUILD=1 still builds on a scratch or test server', ro.ok === true && ro.built === true && npmCalls(o.calls).length === 2, `${json(ro)}; calls: ${verbs(o.calls)}`);
  } finally { delete process.env.HQ_APP_BUILD; }

  process.env.HQ_APP_BUILD = '0';
  try {
    const zroot = makeRoot('build-off');
    const z = fakeRunner();
    const rz = await AB.ensureAppBuild({ root: zroot, live: false, buildMissing: true, run: z.run, env: STATE, log: () => {} });
    check('HQ_APP_BUILD=0 skips everything, buildMissing too: no call at all, no build', rz.reason === 'disabled' && rz.built === false && z.calls.length === 0 && !exists(appOf(zroot)), `${json(rz)}; calls: ${verbs(z.calls)}`);
  } finally { delete process.env.HQ_APP_BUILD; }

  const main = makeRoot('main-checkout');
  fs.mkdirSync(appOf(main), { recursive: true });
  fs.writeFileSync(path.join(appOf(main), 'index.html'), '<!doctype html><title>the main checkout build</title>\n');
  const croot = makeRoot('worktree');
  const c = fakeRunner({ commonDir: path.join(main, '.git') });
  const rc = await AB.ensureAppBuild({ root: croot, live: false, buildMissing: true, run: c.run, env: STATE, log: () => {} });
  check('a build to copy (the main checkout\'s) is copied, not built: no npm call', rc.ok === true && rc.source === 'copied' && npmCalls(c.calls).length === 0 && fs.readFileSync(path.join(appOf(croot), 'index.html'), 'utf8').includes('the main checkout build'), `${json(rc)}; calls: ${verbs(c.calls)}`);

  const froot = makeRoot('install-fails');
  const f = fakeRunner({ failCi: true });
  const rf = await AB.ensureAppBuild({ root: froot, live: false, buildMissing: true, run: f.run, env: path.join(T, 'state-no-last-good'), log: () => {} });
  check('a first build whose npm ci fails: not ok, no build, no half build, no npm run build', rf.ok === false && rf.source === 'none' && /npm ci exited 1/.test(rf.reason) && !exists(appOf(froot)) && !f.calls.some((x) => x.args[0] === 'run') && fs.readdirSync(path.join(froot, 'dashboard')).filter((n) => n.startsWith('.app-')).length === 0, `${json(rf)}; calls: ${verbs(f.calls)}`);

  // the wiring: serve passes buildMissing: !IS_SCRATCH next to the live test, so every port of a real state folder gets it
  const hq = fs.readFileSync(path.join(ROOT, 'tools', 'hq.mjs'), 'utf8');
  const call = (hq.match(/appBuild\.ensureAppBuild\(\{[^}]*\}\)/g) || []);
  check('tools/hq.mjs serve: one ensureAppBuild call, { live: port === LIVE_PORT && !IS_SCRATCH, buildMissing: !IS_SCRATCH, log }: no port in buildMissing',
    call.length === 1 && /\blive: port === LIVE_PORT && !IS_SCRATCH, buildMissing: !IS_SCRATCH, log \}/.test(call[0]), json(call));
});

await section('2. what the npm children get: Node\'s compile cache off, no npm debug log, the arguments as listed', async () => {
  const npm = npmCalls(firstCalls);
  check('BUILD_ENV is NODE_DISABLE_COMPILE_CACHE=1 and npm_config_logs_max=0', json(AB.BUILD_ENV) === json({ NODE_DISABLE_COMPILE_CACHE: '1', npm_config_logs_max: '0' }), json(AB.BUILD_ENV));
  check('both npm calls (npm ci and npm run build) get them, over the rest of this process\'s env',
    npm.length === 2 && npm.every((c) => c.env && c.env.NODE_DISABLE_COMPILE_CACHE === '1' && c.env.npm_config_logs_max === '0' && Object.keys(process.env).filter((k) => !/^(NODE_DISABLE_COMPILE_CACHE|npm_config_logs_max)$/i.test(k)).every((k) => c.env[k] === process.env[k])),
    json(npm.map((c) => ({ args: c.args.slice(0, 2), cache: c.env?.NODE_DISABLE_COMPILE_CACHE, logs: c.env?.npm_config_logs_max }))));
  check('the git read gets no build env (it starts no npm)', firstCalls.filter((c) => c.cmd === 'git').every((c) => c.env === undefined), json(firstCalls.filter((c) => c.cmd === 'git').map((c) => !!c.env)));
  const b = AB.buildEnv({ NPM_CONFIG_LOGS_MAX: '5', node_disable_compile_cache: '0', MADE_UP_KEEP: 'x' });
  check('buildEnv drops a same-named key in any case, keeps the rest', json(b) === json({ MADE_UP_KEEP: 'x', NODE_DISABLE_COMPILE_CACHE: '1', npm_config_logs_max: '0' }), json(b));
  check('the arguments are unchanged: npm ci --no-audit --no-fund (as tests/hygiene/no-remote.mjs lists the install) and npm run build -- --outDir <temp> --emptyOutDir',
    npm.length === 2 && json(npm[0].args) === json(['ci', '--no-audit', '--no-fund']) && json(npm[1].args.slice(0, 4)) === json(['run', 'build', '--', '--outDir']) && npm[1].args[5] === '--emptyOutDir' && npm[1].args.length === 6,
    json(npm.map((c) => c.args)));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'app-build.mjs'), 'utf8');
  check('the install call still reads exec(\'npm\', [\'ci\', \'--no-audit\', \'--no-fund\'] in the source', src.includes("exec('npm', ['ci', '--no-audit', '--no-fund'], { cwd: src, timeoutMs: CI_MS, env: npmEnv })"));
});

await section('3. a real short npm run: no node-compile-cache and no debug log in the scratch folders', async () => {
  const pkg = path.join(T, 'real', 'pkg');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'made-up-probe', version: '1.0.0', private: true, scripts: { probe: 'node -e "0"' } }, null, 2));
  // this process's env without any of the two settings (any case), TEMP, TMP and TMPDIR in tmp, npm's logs in logs,
  // and npm's update check off, so the run makes no network call
  const envFor = (tag) => {
    const tmp = path.join(T, 'real', `${tag}-tmp`), logs = path.join(T, 'real', `${tag}-logs`);
    fs.mkdirSync(tmp, { recursive: true });
    const base = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^(NODE_DISABLE_COMPILE_CACHE|NODE_COMPILE_CACHE|npm_config_logs_max|npm_config_logs_dir|npm_config_update_notifier|TEMP|TMP|TMPDIR)$/i.test(k)) base[k] = v;
    return { tmp, logs, env: { ...base, TEMP: tmp, TMP: tmp, TMPDIR: tmp, npm_config_logs_dir: logs, npm_config_update_notifier: 'false' } };
  };
  const files = (dir) => { const out = []; const walk = (d) => { let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const x of e) { const p = path.join(d, x.name); if (x.isDirectory()) walk(p); else out.push(p); } }; walk(dir); return out; };
  const cacheIn = (tmp) => path.join(tmp, 'node-compile-cache');

  const control = envFor('control');
  const rc = await AB.defaultRun('npm', ['run', 'probe'], { cwd: pkg, env: control.env, timeoutMs: 120000 });
  const fixed = envFor('fixed');
  const rf = await AB.defaultRun('npm', ['run', 'probe'], { cwd: pkg, env: AB.buildEnv(fixed.env), timeoutMs: 120000 });
  check('both runs of npm run probe exit 0', rc.code === 0 && rf.code === 0, `control ${rc.code}: ${rc.stderr.slice(-200)}; fixed ${rf.code}: ${rf.stderr.slice(-200)}`);
  check('with buildEnv: no node-compile-cache in TEMP (the temp folder stays empty)', !exists(cacheIn(fixed.tmp)) && fs.readdirSync(fixed.tmp).length === 0, json(fs.readdirSync(fixed.tmp)));
  check('with buildEnv: no npm debug log file', files(fixed.logs).length === 0, json(files(fixed.logs).map((p) => path.basename(p))));
  const canCache = typeof createRequire(import.meta.url)('node:module').enableCompileCache === 'function';
  const ctlCache = files(cacheIn(control.tmp)).length, ctlLogs = files(control.logs).filter((p) => /debug.*\.log$/.test(p)).length;
  if (canCache && ctlCache) check(`the control run without buildEnv wrote what buildEnv stops: node-compile-cache in TEMP (${ctlCache} files)`, ctlCache > 0);
  else console.log(`INFO  the control run wrote no node-compile-cache (this Node ${canCache ? 'has' : 'lacks'} module.enableCompileCache), so the cache check above shows less here`);
  if (ctlLogs) check(`the control run without buildEnv wrote what buildEnv stops: an npm debug log (${ctlLogs})`, ctlLogs > 0);
  else console.log('INFO  the control run wrote no npm debug log, so the log check above shows less here');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
