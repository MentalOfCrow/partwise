#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The Partwise demo: try the dashboard without agents. It fills a throwaway state folder (the "home") with made-up
// tasks, parts, verdicts, holds, modes and history (tools/demo/seed.mjs), then starts the dashboard server on it. The
// server never dispatches (HQ_DISPATCH=0) and its CLI setting names the mock CLI (tools/lib/mock-claude.mjs), so no
// agent run and no Claude Code run ever starts. docs/DEMO.md is the guide.
//
//   node tools/demo/demo.mjs [--home <folder>] [--port <n>]
//        seed the home, then serve it and print the URL; Ctrl+C stops the server. The home defaults to a new folder
//        partwise-demo-<6 hex> under the OS temp folder; a given folder must be empty or an earlier demo home (it
//        carries partwise-demo.json), and seeding it again resets it. The port defaults to the first free one of the
//        HQ_PORTS lease, else of 7320 to 7339, else of 7340 to 7399; never 7310 (the default server port)
//   node tools/demo/demo.mjs --home <folder> --seed-only        seed (or reset) the home and start nothing
//   node tools/demo/demo.mjs --home <folder> --scene <flow> --step <n>
//        move one flow to step n: rewrite that flow's files in the home (a server running on it shows the change
//        within a few seconds) and print what changed and the page to watch. Flows: split, verdict, land, pause,
//        modes, needs-you, cli; steps 1 to 3 (pause 1 to 4), and step 1 resets the flow. --scene overview is not a
//        flow: step 2 a usage limit hold, step 3 a pause state that cannot be read, step 1 both back as seeded
//   node tools/demo/demo.mjs --home <folder> --cli task list | reserve | help
//        run that read-only partwise command on the home (no other command: nothing here writes outside the home)
//   node tools/demo/demo.mjs --flows                            list the flows with their pages and steps
//
// What it writes: the home folder only (the seed, and the server's own runtime files there: its log, its per-start
// token file and its health readings). The one exception is the first start on a clone with no dashboard build:
// it runs tools/lib/app-build.mjs once, which installs the dashboard's pinned packages (npm ci) and builds
// dashboard/app inside this checkout; both folders are git-ignored. It reads no user config, no state folder but the
// home and no Claude Code settings. Every child it starts gets the environment the test servers get: the HQ_*,
// CLAUDE_*, CLAUDECODE and MOCK_* variables cleared, then HQ_ENV set to the home, so nothing reaches the user's own
// state folder or sign-in. No network call: the server's own start line says when it listens.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seedHome, scene, SCENES, isDemoHome, ids, readSeedTime, MARKER } from './seed.mjs';
import { portFree, parseLease, HQ_SERVER_PORT } from '../lib/port-lease.mjs';

const SELF = fileURLToPath(import.meta.url);
export const CODE_ROOT = path.resolve(path.dirname(SELF), '..', '..');
export const MOCK_CLI = path.join(CODE_ROOT, 'tools', 'lib', 'mock-claude.mjs');
export const SERVER = path.join(CODE_ROOT, 'tools', 'hq.mjs');
export const CLI = path.join(CODE_ROOT, 'bin', 'partwise.mjs');
export const DEMO_PORTS = Object.freeze([[7320, 7339], [7340, 7399]]);
export const READ_ONLY_CLI = Object.freeze([['task', 'list'], ['reserve'], ['help']]);
const CLEARED = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i;
const START_MS = 90 * 1000;

const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };

// The environment of every child: this one's, less the variables the test servers clear, plus the demo's own.
export function childEnv(home, extra = {}, base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!CLEARED.test(k)) env[k] = v;
  return { ...env, HQ_ENV: path.resolve(home), ...extra };
}
// The server child: never dispatches, names the mock CLI, reads the made-up resource figures the seed wrote.
export function serverPlan(home, port, base = process.env) {
  return {
    cmd: process.execPath,
    args: [SERVER, 'serve', String(port), '--quiet'],
    env: childEnv(home, { HQ_DISPATCH: '0', HQ_CLAUDE_EXE: MOCK_CLI, HQ_RESOURCES_FAKE: path.join(path.resolve(home), 'runtime', 'demo-resources.json') }, base),
  };
}
// A home this demo may use: never the checkout or a folder inside it, never the user's home folder itself, and only
// an empty folder or an earlier demo home. Returns the reason it may not, or ''.
export function homeProblem(home) {
  const h = path.resolve(home);
  if (inside(h, CODE_ROOT)) return 'the demo home cannot be this checkout or a folder inside it';
  if (inside(os.homedir(), h)) return 'the demo home cannot be your home folder or a folder that holds it';
  if (!isDemoHome(h)) return `the folder is not empty and has no ${MARKER}: pick an empty folder or an earlier demo home`;
  return '';
}

export function parseArgs(argv) {
  const o = { home: null, port: null, scene: null, step: null, cli: null, seedOnly: false, flows: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--home') o.home = val();
    else if (a === '--port') o.port = val();
    else if (a === '--scene') o.scene = val();
    else if (a === '--step') o.step = val();
    else if (a === '--seed-only') o.seedOnly = true;
    else if (a === '--flows') o.flows = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--cli') { o.cli = argv.slice(i + 1); break; }
    else throw new Error(`unknown argument ${a} (see --help)`);
  }
  if (o.port !== null) {
    const p = Number(o.port);
    if (!Number.isInteger(p) || p < 1024 || p > 65535 || p === HQ_SERVER_PORT) throw new Error(`--port ${o.port}: use a port from 1024 to 65535, never ${HQ_SERVER_PORT} (the default server port)`);
    o.port = p;
  }
  if (o.scene !== null && o.step === null) o.step = '1';
  return o;
}

// The first free port: the HQ_PORTS lease, else the demo ranges.
export async function pickPort(env = process.env) {
  const lease = parseLease(env.HQ_PORTS);
  const ranges = lease ? [[lease.from, lease.to]] : DEMO_PORTS;
  for (const [a, b] of ranges) for (let p = a; p <= b; p++) if (p !== HQ_SERVER_PORT && (await portFree(p))) return p;
  throw new Error(lease ? `no free port in the HQ_PORTS lease ${lease.from}-${lease.to}` : 'no free port from 7320 to 7399: pass --port <n>');
}

const USAGE = [
  'usage: node tools/demo/demo.mjs [--home <folder>] [--port <n>]',
  '       node tools/demo/demo.mjs --home <folder> --seed-only',
  '       node tools/demo/demo.mjs --home <folder> --scene <flow> [--step <n>]',
  '       node tools/demo/demo.mjs --home <folder> --cli task list | reserve | help',
  '       node tools/demo/demo.mjs --flows',
  `flows: ${Object.keys(SCENES).join(', ')}; docs/DEMO.md has the walk-through`,
].join('\n');

function flowsText() {
  const rows = Object.entries(SCENES).map(([k, d]) => `  ${k.padEnd(10)} steps 1 to ${d.of}  ${d.about}; watch ${d.route(ids(0)).replace(/\d{8}-\d{4}-[a-z0-9]{4}/, '<task>')}`);
  return ['flows (each step: --scene <flow> --step <n>; step 1 resets the flow):', ...rows].join('\n');
}

function runCli(home, args) {
  const ok = READ_ONLY_CLI.some((want) => want.length === args.length && want.every((w, i) => w === args[i]));
  if (!ok) { console.error(`--cli runs only ${READ_ONLY_CLI.map((a) => a.join(' ')).join(', ')}: the demo writes nothing outside its home`); return 2; }
  const r = spawnSync(process.execPath, [CLI, ...args], { env: childEnv(home), stdio: 'inherit', windowsHide: true });
  return r.status ?? 1;
}

// The dashboard build: kept when it is there, else built once in this checkout (tools/lib/app-build.mjs).
function ensureBuild(home) {
  if (fs.existsSync(path.join(CODE_ROOT, 'dashboard', 'app', 'index.html'))) return true;
  console.log('first start: building the dashboard once (npm ci and a build, inside this checkout; a few minutes)');
  const r = spawnSync(process.execPath, [path.join(CODE_ROOT, 'tools', 'lib', 'app-build.mjs')], { env: childEnv(home), stdio: 'inherit', windowsHide: true });
  return r.status === 0 && fs.existsSync(path.join(CODE_ROOT, 'dashboard', 'app', 'index.html'));
}

function serve(home, port) {
  return new Promise((resolve) => {
    const plan = serverPlan(home, port);
    const child = spawn(plan.cmd, plan.args, { env: plan.env, cwd: CODE_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let live = false, out = '';
    const timer = setTimeout(() => { if (!live) { console.error(`the server did not say it was live within ${START_MS / 1000} s; stopping it`); child.kill(); } }, START_MS);
    child.stdout.on('data', (b) => {
      const s = String(b);
      if (live) { process.stdout.write(s); return; }
      out += s;
      if (/dashboard live at /.test(out)) {
        live = true;
        clearTimeout(timer);
        const url = `http://localhost:${port}/`;
        console.log(`Partwise demo live at ${url}  (Ctrl+C to stop)`);
        console.log(`home  ${home}`);
        console.log(`flows: node tools/demo/demo.mjs --home "${home}" --scene <flow> --step <n>   (--flows lists them)`);
      }
    });
    child.stderr.on('data', (b) => process.stderr.write(b));
    // Ctrl+C reaches the server too (one console); it stops itself, and this process ends with it
    process.on('SIGINT', () => { setTimeout(() => { if (child.exitCode === null) child.kill(); }, 5000).unref(); });
    child.on('exit', (code, sig) => {
      clearTimeout(timer);
      if (!live && out.trim()) process.stdout.write(out);
      console.log(`demo server stopped${code !== null ? ` (exit ${code})` : sig ? ` (${sig})` : ''}; the home stays until you delete it`);
      resolve(live ? 0 : 1);
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message); console.error(USAGE); return 2; }
  if (o.help) { console.log(USAGE); return 0; }
  if (o.flows) { console.log(flowsText()); return 0; }
  if ((o.scene || o.cli || o.seedOnly) && !o.home) { console.error('--scene, --cli and --seed-only need --home <folder>, the folder the demo printed at its start'); return 2; }
  const home = path.resolve(o.home || path.join(os.tmpdir(), `partwise-demo-${crypto.randomBytes(3).toString('hex')}`));
  const why = homeProblem(home);
  if (why) { console.error(why); return 2; }
  if (o.scene) {
    if (readSeedTime(home) === null) { console.error('not a seeded demo home: start the demo on it first'); return 2; }
    try {
      const r = scene(home, o.scene, o.step);
      console.log(`${r.flow} step ${r.step} of ${r.of}: ${r.say}`);
      console.log(`watch ${r.route}`);
      return 0;
    } catch (e) { console.error(e.message); return 2; }
  }
  if (o.cli) {
    if (readSeedTime(home) === null) { console.error('not a seeded demo home: start the demo on it first'); return 2; }
    return runCli(home, o.cli);
  }
  const s = seedHome(home);
  console.log(`seeded ${s.tasks} made-up tasks on project-a, project-b and project-c`);
  if (o.seedOnly) { console.log(`home  ${home}`); return 0; }
  let port;
  try { port = o.port ?? (await pickPort()); } catch (e) { console.error(e.message); return 2; }
  if (o.port && !(await portFree(o.port))) { console.error(`port ${o.port} is in use: pass another --port`); return 2; }
  if (!ensureBuild(home)) { console.error('the dashboard build failed: see the lines above (node tools/lib/app-build.mjs runs it again)'); return 1; }
  return serve(home, port);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === SELF.toLowerCase()) process.exitCode = await main();
