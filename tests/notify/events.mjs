#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Notify events (plan part 47): each emit site sends its event once, to a receiver on the loopback address, as the
// minimal payload, and never holds the work it reports on.
//
//   node tests/notify/events.mjs
//
// One receiver on the loopback address, port 0, answers 204 on every path except those starting /stuck (it never
// answers them); a second server, closed at once, gives a closed port. A run folder hq-notify-events-<random> in the
// system temp folder holds one scratch state folder per case, with made-up tasks, titles and projects, and for the
// landings a made-up git repo at <state>/projects/project-a (branch main, a made-up author built at run time, no
// remote, a test.js that passes). The code under test runs only in child node processes, each with HQ_ENV at its
// case's state folder and the scratch guard on (config.mjs installScratchGuard), with the notify block set on that
// process's user config (on, a webhook on the receiver); every case checks that the guard refused nothing. Each check
// counts the requests on its own receiver path, after the child that sent them has exited.
//   needs-you, guard-hold  tools/lib/api/needs-you.mjs through handle() (GET /api/v2/needs-you), with the
//                dispatcher's waiting memory wired as dispatch.mjs wires it: a question that waits before the first
//                build is only seeded (nothing sent); a new question and a new guard hold then arrive exactly once each,
//                as needs-you and guard-hold, as exactly event, taskId and title; three more builds send nothing; a
//                land wait arrives once as needs-you; a question answered and asked again (a new opening) arrives once
//                more; with includeText on, the payload adds the item's line as text; a stuck and a closed receiver
//                hold no answer; a new process on the same state folder sends nothing for what waits already, then a
//                new question once
//   part-landed  tools/lib/land.mjs with land auto on and the test command node test.js: landPart lands the part and
//                part-landed arrives exactly once, as exactly event, taskId and title; landPart and landPass again,
//                and landPass from a new process, send nothing; a part landed by landPass arrives once too; a stuck
//                and a closed receiver hold no landing
//   task-done    dispatch.mjs does not load yet (some of its imports are not in this tree), so its path is checked
//                statically: one notify emit in the file, task-done, inside notifyTaskDone, whose first line returns
//                unless the task moved into an ended status; called in onSummaryDone and finishIfDone right before
//                closeItems, with was taken before the status changes. The emit is checked live: notifyTaskDone's own
//                text, read from dispatch.mjs and run with notify.mjs and pause-wait.mjs in a child, sends exactly
//                event, taskId and title once for a move into done, and nothing for a task that had ended already or
//                has not ended. One output line says how task-done was checked.
// Prints PASS or FAIL per check and "<n> passed, <m> failed"; exits 0 only when every check holds. The run folder is
// removed at the end when every check held (after checking its path), and kept, with its name printed, on a failure.
// Imports: Node built-ins only (the code under test loads in the children).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DISPATCH = path.join(ROOT, 'tools', 'lib', 'dispatch.mjs');
const LOOP = [127, 0, 0, 1].join('.');            // the loopback address, built at run time
const MAIL = ['dev', 'example.com'].join('@');    // a made-up git author, built at run time
const WHO = 'Check Author';

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return !!ok; }
const J = (v) => JSON.stringify(v);

// ---------- the run folder ----------
const TMP = path.resolve(os.tmpdir());
const RUN = fs.mkdtempSync(path.join(TMP, 'hq-notify-events-'));
const LOG = path.join(RUN, 'events.log');
const log = (s) => { try { fs.appendFileSync(LOG, `${s}\n`); } catch {} };

// ---------- made-up tasks: a task's title is the first sentence of its text ----------
const MORE = 'The rest of this made-up text is not part of the title.';
const textOf = (title) => `${title}. ${MORE}`;
const TASKS = {
  A: ['20990101-0100-aa01', 'Tidy the sample shelf'],         // a question that waits before the first build
  B: ['20990101-0110-aa02', 'Rename the sample folder'],      // a new question, answered, then asked again
  C: ['20990101-0120-aa03', 'Sort the sample invoices'],      // a new guard hold
  D: ['20990101-0130-aa04', 'Fix the sample date filter'],    // a land wait
  E: ['20990101-0140-aa05', 'Clean the sample build cache'],  // a guard hold, with includeText on
  F: ['20990101-0150-aa06', 'Check the sample links'],        // a question, to a receiver that never answers
  G: ['20990101-0200-aa07', 'Count the sample rows'],         // a guard hold, to a closed port
  H: ['20990101-0210-aa08', 'Trim the sample notes'],         // a question after a restart
  P: ['20990101-0300-bb01', 'Fix the sample footer'],         // landed by landPart
  Q: ['20990101-0310-bb02', 'Fix the sample header'],         // landed by landPass
  S: ['20990101-0320-bb03', 'Fix the sample sidebar'],        // landed, to a receiver that never answers
  U: ['20990101-0330-bb04', 'Fix the sample menu'],           // landed, to a closed port
  K: ['20990101-0400-cc01', 'Write the sample summary'],      // task-done
};
const ID = Object.fromEntries(Object.entries(TASKS).map(([k, [id]]) => [k, id]));
const TITLE = Object.fromEntries(Object.entries(TASKS).map(([k, [, t]]) => [k, t]));
const want = (event, key, more = {}) => ({ event, taskId: ID[key], title: TITLE[key], ...more });

// ---------- the receiver ----------
const hits = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    hits.push({ path: req.url, method: req.method, type: String(req.headers['content-type'] || ''), body, at: Date.now() });
    if (String(req.url).startsWith('/stuck')) return;   // never answers: the sender gives up on its own timeout
    res.writeHead(204);
    res.end();
  });
});
const on = (p) => hits.filter((h) => h.path === p);
const parse = (h) => { try { return JSON.parse(h.body); } catch { return null; } };
const about = (key) => hits.filter((h) => parse(h)?.taskId === ID[key]);
// a JSON POST of exactly the keys of want, with want's values
function exact(h, w) {
  const b = h ? parse(h) : null;
  return !!b && h.method === 'POST' && h.type.toLowerCase().startsWith('application/json')
    && J(Object.keys(b).sort()) === J(Object.keys(w).sort()) && Object.keys(w).every((k) => b[k] === w[k]);
}
const shape = (h, w) => (!h ? 'nothing' : exact(h, w) ? `exactly ${Object.keys(w).join(', ')}, the made-up values` : `${h.method}, keys ${Object.keys(parse(h) || {}).join(',') || 'none'}`);
// exactly one request on path p, exactly w
function once(name, p, w, more = true, moreWhy = '') {
  const got = on(p);
  return check(name, more && got.length === 1 && exact(got[0], w), `${got.length} request(s) on its path, ${shape(got[0], w)}${moreWhy ? `; ${moreWhy}` : ''}`);
}

// ---------- git and the children's environment ----------
const GITCONFIG = path.join(RUN, 'gitconfig');
fs.writeFileSync(GITCONFIG, '[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[advice]\n\tdetachedHead = false\n');
const BASE_ENV = (() => {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_.*|HQ|HQ_.*|npm_.*|MOCK_.*|EVENTS_.*)$/i.test(k)) e[k] = v;
  return { ...e, HQ_REAL_ENV: ROOT, GIT_AUTHOR_NAME: WHO, GIT_AUTHOR_EMAIL: MAIL, GIT_COMMITTER_NAME: WHO, GIT_COMMITTER_EMAIL: MAIL, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_TERMINAL_PROMPT: '0' };
})();
function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, env: BASE_ENV, timeout: 60000 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').trim().slice(0, 300)}`);
  return String(r.stdout || '').trim();
}
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(o, null, 2)}\n`); };
const put = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

// ---------- the cases' state folders ----------
const CASES = [];
let caseNo = 0;
function stateCase(slug) {
  const dir = path.join(RUN, `${String(++caseNo).padStart(2, '0')}-${slug}`);
  const state = path.join(dir, 'state');
  fs.mkdirSync(path.join(state, 'tasks'), { recursive: true });
  writeJson(path.join(state, 'context', 'projects.json'), { projects: [{ id: 'project-a', name: 'Project A', root: 'project-a', repo: true }, { id: 'project-b', name: 'Project B', root: 'project-b', repo: true }] });
  const c = { slug, dir, state };
  CASES.push(c);
  return c;
}
const partFile = (c, id, n) => path.join(c.state, 'tasks', id, 'parts', String(n), 'status.json');
const writeTask = (c, key, more = {}) => writeJson(path.join(c.state, 'tasks', ID[key], 'task.json'),
  { id: ID[key], text: textOf(TITLE[key]), project: 'project-a', status: 'running', created: new Date(Date.now() - 3600000).toISOString(), ...more });
const guardClean = (c) => !fs.existsSync(path.join(c.state, 'runtime', 'scratch-guard.log'));
// a made-up repo with one branch per task key, each one commit ahead of main with a critic PASS at its head
function landCase(slug, keys) {
  const c = stateCase(slug);
  const repo = path.join(c.state, 'projects', 'project-a');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  put(repo, 'test.js', "console.log('tests ok');\n");
  put(repo, 'README.md', 'A made-up repo for the notify events test.\n');
  git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', 'base']);
  for (const k of keys) {
    const branch = `work/${k.toLowerCase()}-p1`;
    git(repo, ['checkout', '-q', '-b', branch, 'main']);
    put(repo, `work-${k.toLowerCase()}.txt`, `Made-up work for part 1 of task ${ID[k]}.\n`);
    git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', `made-up work ${k}`]);
    const head = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '-q', 'main']);
    writeTask(c, k, { cwd: repo });
    writeJson(partFile(c, ID[k], 1), { n: 1, title: 'made-up part 1', status: 'done', branch, repoRoot: repo,
      critic: { round: 1, verdict: 'PASS', notes: 'a made-up pass', class: 'small', seat: 'critic-1', time: new Date().toISOString(), head } });
  }
  return { ...c, repo, tip: git(repo, ['rev-parse', 'refs/heads/main']) };
}
const mainOf = (c) => git(c.repo, ['rev-parse', 'refs/heads/main']);

// ---------- the driver: the code under test, in a child node process ----------
const DRIVER = path.join(RUN, 'driver.mjs');
fs.writeFileSync(DRIVER, String.raw`// written by tests/notify/events.mjs: the code under test, in the scratch state folder HQ_ENV names, scratch guard on
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const lib = (rel) => pathToFileURL(path.join(process.env.EVENTS_CODE_ROOT, 'tools', 'lib', ...rel.split('/'))).href;
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const env = (k) => JSON.parse(process.env[k] || 'null');
setTimeout(() => process.exit(process.exitCode || 0), 20000).unref();   // a backstop: it ends by itself once its emits settle
const C = await import(lib('config.mjs'));
if (!C.IS_SCRATCH) { say({ error: 'HQ_ENV is not a scratch state folder' }); process.exitCode = 2; }
else {
  C.installScratchGuard();
  const HOOKS = env('EVENTS_HOOKS') || {};
  // the user config's notify block: notify.mjs reads it at each emit, so a switch holds from the next emit on
  const hook = (name, more = {}) => { C.USER_CONFIG.notify = { on: true, webhook: HOOKS[name], ...more }; };
  const action = process.argv[2];
  try {
    if (action === 'needs-you') say(await needsYou(C, hook, process.argv[3]));
    else if (action === 'land') say(await land(C, hook, process.argv.slice(3)));
    else if (action === 'task-done') say(await taskDone(hook));
    else { say({ error: 'unknown action' }); process.exitCode = 2; }
  } catch (e) { say({ error: String((e && e.stack) || e).slice(0, 600) }); process.exitCode = 1; }
}

async function needsYou(C, hook, mode) {
  const API = await import(lib('api/needs-you.mjs'));
  const NY = await import(lib('needs-you.mjs'));
  NY.registerWaiting((opts = {}) => NY.waitingNow({ ...opts, root: C.PATHS.tasks }));   // as dispatch.mjs wires it
  const I = env('EVENTS_IDS');
  const pfile = (t, n) => path.join(C.PATHS.tasks, t, 'parts', String(n), 'status.json');
  // a part saved the way the dispatcher saves it: the file, then notePart (dispatch.mjs savePart)
  const save = (t, n, part) => { const p = { n, ...part }; fs.mkdirSync(path.dirname(pfile(t, n)), { recursive: true }); fs.writeFileSync(pfile(t, n), JSON.stringify(p, null, 2)); NY.notePart(t, p); };
  const slim = (items) => items.map((it) => ({ id: it.id, kind: it.kind, task: it.task, line: it.line }));
  const get = async () => {
    let status = 0, body = null;
    const res = { writeHead(s) { status = s; }, end(b) { body = b ? JSON.parse(b) : null; } };
    const t0 = Date.now();
    await API.handle({ method: 'GET', url: '/api/v2/needs-you', headers: {} }, res, null, {});
    return { status, ms: Date.now() - t0, at: Date.now(), items: slim((body && body.items) || []) };
  };
  const rebuild = async () => ({ items: slim((await API.needsYouState({ force: true })).items) });
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const ask = (question, asked) => ({ status: 'needs_input', title: 'Answer a made-up question', owner: 'worker-1', replies: [], needsInput: { question, asked } });
  const hold = (since) => ({ status: 'paused', title: 'Wait on a made-up guard', owner: 'worker-2', paused: { since, rule: 'made-up-guard', reason: 'A made-up guard rule paused it' } });
  const out = { mode };
  if (mode === 'first') {
    hook('ny');
    out.seed = await get();                                    // the question of A waits already: this build only seeds
    save(I.B, 1, ask('May I rename the made-up folder?', ago(5)));
    save(I.C, 1, hold(ago(4)));
    out.fresh = await get();                                   // the question of B and the hold of C are new
    out.again = [await get(), await rebuild(), await rebuild()];
    hook('land');
    save(I.D, 1, { status: 'done', title: 'Fix a made-up filter', land: { state: 'waiting', commit: 'c0ffee12'.repeat(5), verdict: 'PASS', since: ago(3), branch: 'work/d-p1', target: 'main' } });
    out.land = await get();
    hook('reopen');
    save(I.B, 1, { status: 'running', title: 'Answer a made-up question', owner: 'worker-1', replies: [] });
    out.answered = await get();                                // answered: it leaves
    save(I.B, 1, ask('May I move the made-up file too?', ago(1)));
    out.reopened = await get();                                // asked again: a new opening
    hook('text', { includeText: true });
    save(I.E, 1, hold(ago(2)));
    out.text = await get();
    hook('stuckNy');
    save(I.F, 1, ask('May I check the made-up links?', ago(1)));
    out.stuck = await get();
    hook('closed');
    save(I.G, 1, hold(ago(1)));
    out.closed = await get();
  } else {
    hook('restart');
    out.seed = await get();                                    // a new process: what waits already is only seeded
    out.again = [await rebuild()];
    save(I.H, 1, ask('May I trim the made-up notes?', ago(0)));
    out.fresh = await get();
  }
  return out;
}

async function land(C, hook, steps) {
  const L = await import(lib('land.mjs'));
  const settings = env('EVENTS_LAND');
  const opts = () => ({ config: { ...C.USER_CONFIG, land: settings } });   // the caller's config, its notify block with it
  const results = [];
  for (const step of steps) {
    const [kind, a, b] = step.split(':');
    if (kind === 'hook') { hook(a); continue; }
    const t0 = Date.now();
    const r = kind === 'part' ? await L.landPart(a, Number(b), opts()) : await L.landPass(opts());
    const ms = Date.now() - t0;
    const rows = kind === 'part' ? [r] : (r.results || []);
    results.push({ step, ms, at: Date.now(), ok: kind === 'part' ? true : r.ok === true, rows: rows.map((x) => ({ task: x.task, n: x.n, state: x.state, reason: x.reason })) });
  }
  return { results };
}

async function taskDone(hook) {
  const N = await import(lib('notify.mjs'));
  const pauseWait = await import(lib('pause-wait.mjs'));
  // dispatch.mjs's own TASK_DONE and notifyTaskDone, as the parent read them from the file
  const D = JSON.parse(fs.readFileSync(process.env.EVENTS_DISPATCH_FILE, 'utf8'));
  const TASK_DONE = new Function('return ' + D.set)();
  const notifyTaskDone = new Function('TASK_DONE', 'notifyEmit', 'pauseWait', D.fn + '\nreturn notifyTaskDone;')(TASK_DONE, N.emit, pauseWait);
  hook('taskDone');
  const task = env('EVENTS_TASK');
  // the dispatcher's order: was first, then the new status, then the helper
  let was = task.status; task.status = 'done'; notifyTaskDone(task, was);   // running to done: one emit
  was = task.status; notifyTaskDone(task, was);                             // done to done: nothing
  notifyTaskDone({ ...task, status: 'failed' }, 'done');                    // ended to ended: nothing
  notifyTaskDone({ ...task, status: 'running' }, 'running');                // not ended: nothing
  notifyTaskDone({ ...task, status: 'summarizing' }, 'running');            // a fleet task on to its report: nothing
  return { calls: 5, ended: [...TASK_DONE] };
}
`);
function runChild(c, args, extra = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '', err = '', settled = false, timer = null, child = null;
    const finish = (code, why = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      let j = null;
      try { j = JSON.parse(lines[lines.length - 1]); } catch {}
      log(`[${c.slug}] ${args.join(' ')} -> exit ${code}${why ? ` (${why})` : ''} in ${Date.now() - t0} ms: ${lines.slice(-1)[0] || '(no output)'}${err.trim() ? ` | stderr: ${err.trim().slice(0, 800)}` : ''}`);
      resolve({ code, ms: Date.now() - t0, j: j || { error: `the child gave no result (exit ${code}${why ? `, ${why}` : ''})` } });
    };
    const env = { ...BASE_ENV, HQ_ENV: c.state, EVENTS_CODE_ROOT: ROOT };
    for (const [k, v] of Object.entries(extra)) env[k] = typeof v === 'string' ? v : JSON.stringify(v);
    try { child = spawn(process.execPath, [DRIVER, ...args], { cwd: c.state, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { finish(-1, `did not start: ${e.code || e.message}`); return; }
    timer = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(-1, `failed: ${e.code || e.message}`));
    child.on('close', (code) => finish(code));
  });
}
const childOk = (r) => r.code === 0 && !r.j.error;
const childWhy = (r) => (r.j.error ? String(r.j.error).split(/\r?\n/)[0].slice(0, 300) : `exit ${r.code}, ${r.ms} ms`);
const has = (r, id) => !!r && Array.isArray(r.items) && r.items.some((it) => it.id === id);
// when the work returned, against when its request reached the receiver (the notify timeout is 5000 ms)
const gap = (doneAt, hit) => (!hit || !Number.isFinite(doneAt) ? 'no request to time it against' : doneAt < hit.at ? `${hit.at - doneAt} ms before its request arrived` : `${doneAt - hit.at} ms after its request arrived`);
const rowOf = (r, i, key) => r.j.results?.[i]?.rows?.find((x) => x.task === ID[key]) || null;
// a step that ran and left the part landed: a pass skips a part landed at its critic's head (it has nothing to look at)
const stillLanded = (r, i, key) => r.j.results?.[i]?.ok === true && (!rowOf(r, i, key) || rowOf(r, i, key).state === 'landed');
const said = (r, i, key) => rowOf(r, i, key)?.reason ?? 'not looked at';

try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, LOOP, resolve); });
  const BASE = ['http', '://', LOOP, ':', String(server.address().port)].join('');
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, LOOP, resolve));
  const CLOSED = ['http', '://', LOOP, ':', String(closed.address().port), '/closed'].join('');
  await new Promise((resolve) => closed.close(resolve));
  const HOOKS = {
    ny: `${BASE}/ny`, land: `${BASE}/ny-land`, reopen: `${BASE}/ny-reopen`, text: `${BASE}/ny-text`, stuckNy: `${BASE}/stuck-ny`, restart: `${BASE}/ny-restart`,
    landedPart: `${BASE}/landed-part`, landedPass: `${BASE}/landed-pass`, stuckLand: `${BASE}/stuck-land`, taskDone: `${BASE}/task-done`, closed: CLOSED,
  };

  // ---------- needs-you and guard-hold ----------
  const ny = stateCase('needs-you');
  for (const k of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']) writeTask(ny, k);
  writeJson(partFile(ny, ID.A, 1), { n: 1, title: 'Answer a made-up question', status: 'needs_input', owner: 'worker-1', replies: [],
    needsInput: { question: 'May I tidy the made-up shelf?', asked: new Date(Date.now() - 600000).toISOString() } });
  const q = (key) => `${ID[key]}/1`, h = (key) => `hold:${ID[key]}/1`;
  const first = await runChild(ny, ['needs-you', 'first'], { EVENTS_HOOKS: HOOKS, EVENTS_IDS: ID });
  const f = first.j;
  check('needs-you child ran', childOk(first), childWhy(first));
  check('needs-you seed: a question that waited before the first build is only seeded', has(f.seed, q('A')) && f.seed.status === 200 && about('A').length === 0,
    `the first build listed it: ${has(f.seed, q('A'))}; requests about it, in the whole run: ${about('A').length}`);
  const nyAll = on('/ny');
  const nyQ = nyAll.filter((x) => parse(x)?.event === 'needs-you'), nyH = nyAll.filter((x) => parse(x)?.event === 'guard-hold');
  check('needs-you: a new question reached the receiver exactly once, as exactly event, taskId and title', has(f.fresh, q('B')) && nyQ.length === 1 && exact(nyQ[0], want('needs-you', 'B')),
    `${nyQ.length} needs-you request(s), ${shape(nyQ[0], want('needs-you', 'B'))}`);
  check('guard-hold: a new guard hold reached the receiver exactly once, as exactly event, taskId and title', has(f.fresh, h('C')) && nyH.length === 1 && exact(nyH[0], want('guard-hold', 'C')),
    `${nyH.length} guard-hold request(s), ${shape(nyH[0], want('guard-hold', 'C'))}`);
  const again = Array.isArray(f.again) ? f.again : [];
  check('needs-you and guard-hold repeat: three more builds that list both send nothing', again.length === 3 && again.every((r) => has(r, q('B')) && has(r, h('C'))) && nyAll.length === 2,
    `${again.length} more builds, ${nyAll.length} request(s) on the path in all`);
  const landItem = (f.land?.items || []).find((it) => it.kind === 'land-approval' && it.task === ID.D);
  once('needs-you for a land wait: arrived exactly once, as exactly event, taskId and title', '/ny-land', want('needs-you', 'D'), !!landItem, `the land wait listed: ${!!landItem}`);
  once('needs-you for a new opening: a question answered and asked again arrived once more', '/ny-reopen', want('needs-you', 'B'), !has(f.answered, q('B')) && has(f.reopened, q('B')),
    `gone once answered: ${!has(f.answered, q('B'))}, back when asked again: ${has(f.reopened, q('B'))}`);
  const eLine = (f.text?.items || []).find((it) => it.id === h('E'))?.line;
  once('includeText: the payload adds the item line as text, and nothing else', '/ny-text', want('guard-hold', 'E', { text: eLine }), typeof eLine === 'string' && eLine.length > 0,
    `the item line ${typeof eLine === 'string' && eLine ? 'read' : 'missing'}`);
  const sNy = on('/stuck-ny');
  once('needs-you to a receiver that never answers: the answer did not wait for it', '/stuck-ny', want('needs-you', 'F'),
    !!f.stuck && f.stuck.status === 200 && f.stuck.ms < 2000 && has(f.stuck, q('F')) && sNy.length === 1 && f.stuck.at - sNy[0].at < 3000,
    `the build took ${f.stuck?.ms} ms and returned ${gap(f.stuck?.at, sNy[0])} (the notify timeout is 5000 ms)`);
  check('needs-you to a closed port: the answer came at once and nothing arrived', !!f.closed && f.closed.status === 200 && f.closed.ms < 2000 && has(f.closed, h('G')) && about('G').length === 0,
    `the build took ${f.closed?.ms} ms, ${about('G').length} request(s) about it`);
  const second = await runChild(ny, ['needs-you', 'restart'], { EVENTS_HOOKS: HOOKS, EVENTS_IDS: ID });
  const r2 = second.j;
  const waited = [q('A'), q('B'), h('C'), h('E'), q('F'), h('G')];
  const seeded = (r2.seed?.items || []).length;
  const r2Hits = on('/ny-restart');
  check('needs-you restart child ran', childOk(second), childWhy(second));
  check('needs-you restart: a new process lists the 7 items that wait already and sends nothing for them',
    seeded === 7 && waited.every((id) => has(r2.seed, id)) && (r2.seed?.items || []).some((it) => it.kind === 'land-approval') && (r2.again || []).length === 1 && r2Hits.filter((x) => parse(x)?.taskId !== ID.H).length === 0,
    `${seeded} item(s) listed, ${r2Hits.filter((x) => parse(x)?.taskId !== ID.H).length} request(s) about them`);
  once('needs-you after a restart: a new question reached the receiver exactly once', '/ny-restart', want('needs-you', 'H'), has(r2.fresh, q('H')));

  // ---------- part-landed ----------
  const LAND = { auto: true, testCommand: 'node test.js', testTimeoutMin: 2 };
  const lp = landCase('land-part', ['P']);
  const p1 = await runChild(lp, ['land', 'hook:landedPart', `part:${ID.P}:1`, `part:${ID.P}:1`, 'pass'], { EVENTS_HOOKS: HOOKS, EVENTS_LAND: LAND });
  check('part-landed child ran (landPart, landPart, landPass)', childOk(p1) && (p1.j.results || []).length === 3, childWhy(p1));
  check('landPart landed the part (land auto on, its test passed, the target moved)', rowOf(p1, 0, 'P')?.state === 'landed' && rowOf(p1, 0, 'P')?.reason === 'landed' && mainOf(lp) !== lp.tip,
    `${rowOf(p1, 0, 'P')?.state} (${rowOf(p1, 0, 'P')?.reason})`);
  once('part-landed: the landing reached the receiver exactly once, as exactly event, taskId and title', '/landed-part', want('part-landed', 'P'));
  const p2 = await runChild(lp, ['land', 'hook:landedPart', 'pass'], { EVENTS_HOOKS: HOOKS, EVENTS_LAND: LAND });
  check('part-landed repeat: landPart and landPass again, and landPass from a new process, send nothing',
    rowOf(p1, 1, 'P')?.state === 'landed' && rowOf(p1, 1, 'P')?.reason === 'landed already' && stillLanded(p1, 2, 'P')
      && childOk(p2) && stillLanded(p2, 0, 'P') && on('/landed-part').length === 1 && mainOf(lp) !== lp.tip,
    `landPart again: ${said(p1, 1, 'P')}; landPass: ${said(p1, 2, 'P')}; landPass from a new process: ${said(p2, 0, 'P')}; ${on('/landed-part').length} request(s) in all`);
  const lq = landCase('land-pass', ['Q']);
  const q1 = await runChild(lq, ['land', 'hook:landedPass', 'pass', 'pass'], { EVENTS_HOOKS: HOOKS, EVENTS_LAND: LAND });
  check('part-landed child ran (landPass, landPass)', childOk(q1) && (q1.j.results || []).length === 2, childWhy(q1));
  once('part-landed from landPass: the landing reached the receiver exactly once, and the next pass sent nothing', '/landed-pass', want('part-landed', 'Q'),
    rowOf(q1, 0, 'Q')?.state === 'landed' && rowOf(q1, 0, 'Q')?.reason === 'landed' && mainOf(lq) !== lq.tip && stillLanded(q1, 1, 'Q'),
    `first pass: ${said(q1, 0, 'Q')}; second pass: ${said(q1, 1, 'Q')}`);
  const ld = landCase('land-dead', ['S', 'U']);
  const d1 = await runChild(ld, ['land', 'hook:stuckLand', `part:${ID.S}:1`, 'hook:closed', `part:${ID.U}:1`], { EVENTS_HOOKS: HOOKS, EVENTS_LAND: LAND });
  const sLand = on('/stuck-land');
  check('part-landed dead receivers child ran', childOk(d1) && (d1.j.results || []).length === 2, childWhy(d1));
  once('part-landed to a receiver that never answers: the landing did not wait for it', '/stuck-land', want('part-landed', 'S'),
    rowOf(d1, 0, 'S')?.state === 'landed' && sLand.length === 1 && d1.j.results[0].at - sLand[0].at < 3000,
    `${rowOf(d1, 0, 'S')?.state}; landPart returned ${gap(d1.j.results?.[0]?.at, sLand[0])} (the notify timeout is 5000 ms)`);
  check('part-landed to a closed port: the part landed and nothing arrived', rowOf(d1, 1, 'U')?.state === 'landed' && about('U').length === 0,
    `${rowOf(d1, 1, 'U')?.state}, ${about('U').length} request(s) about it`);

  // ---------- task-done ----------
  const src = fs.readFileSync(DISPATCH, 'utf8');
  const rel = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)].map((m) => m[1] || m[2]);
  const missing = rel.filter((r) => !fs.existsSync(path.resolve(path.dirname(DISPATCH), r)));
  console.log(missing.length
    ? `task-done: the dispatcher path is checked statically, as dispatch.mjs does not load yet (${missing.length} of its ${rel.length} relative imports are not in this tree); the emit is checked live through notify.mjs with the dispatcher's own notifyTaskDone`
    : `task-done: dispatch.mjs could load now, but this test still checks the dispatcher path statically (it never starts the dispatcher); the emit is checked live through notify.mjs with the dispatcher's own notifyTaskDone`);
  const fnText = ((src.match(/\nfunction notifyTaskDone\(task, was\) \{\r?\n[\s\S]*?\r?\n\}/) || [''])[0]).replace(/^\n/, '');
  const setText = (src.match(/\nconst TASK_DONE = (new Set\(\[[^\]]*\]\));/) || [])[1] || '';
  const bodyOf = (name) => (src.match(new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\r?\\n\\}`)) || [''])[0];
  const onSummary = bodyOf('onSummaryDone'), finishBody = bodyOf('finishIfDone');
  const beforeClose = (b) => /notifyTaskDone\(task, was\);\s*closeItems\(task\);/.test(b);
  const wasFirst = (b, set) => { const i = b.indexOf('const was = task.status;'), k = b.indexOf(set, i + 1); return i >= 0 && k > i; };
  const emits = (src.match(/notifyEmit\(/g) || []).length;
  const statics = {
    'one notify emit in the file, of task-done': emits === 1 && /notifyEmit\('task-done', \{ taskId: task\.id, title: pauseWait\.taskTitle\(task\) \|\| '', text: /.test(fnText),
    'its first line returns unless the move is into an ended status': (fnText.split(/\r?\n/)[1] || '').trim() === 'if (TASK_DONE.has(was) || !TASK_DONE.has(task?.status)) return;',
    'the ended statuses are done, failed and cancelled': J(setText ? new Function(`return [...${setText}];`)() : null) === J(['done', 'failed', 'cancelled']),
    'one import of notify.mjs': (src.match(/^import \{ emit as notifyEmit \} from '\.\/notify\.mjs';/gm) || []).length === 1,
    'called twice': (src.match(/notifyTaskDone\(task, was\);/g) || []).length === 2,
    'onSummaryDone takes was before the status, and calls it right before closeItems': wasFirst(onSummary, 'task.status = task.finalStatus || finalStatus(parts);') && beforeClose(onSummary),
    'finishIfDone takes was before the status, and calls it right before closeItems': wasFirst(finishBody, 'task.status = ') && beforeClose(finishBody),
  };
  const staticMiss = Object.entries(statics).filter(([, ok]) => !ok).map(([k]) => k);
  check('task-done static (dispatch.mjs): the emit sits on the task-end path, once, on the move into an ended status', !staticMiss.length,
    staticMiss.length ? `not so: ${staticMiss.join('; ')}` : Object.keys(statics).join('; '));
  const td = stateCase('task-done');
  const dfile = path.join(td.dir, 'dispatch-notify.json');
  writeJson(dfile, { fn: fnText, set: setText });
  const k1 = await runChild(td, ['task-done'], { EVENTS_HOOKS: HOOKS, EVENTS_DISPATCH_FILE: dfile, EVENTS_TASK: { id: ID.K, text: textOf(TITLE.K), status: 'running', project: 'project-a' } });
  check('task-done child ran (dispatch.mjs notifyTaskDone with notify.mjs and pause-wait.mjs)', childOk(k1) && k1.j.calls === 5 && !!fnText && !!setText, childWhy(k1));
  once('task-done live: a move into done reached the receiver exactly once, as exactly event, taskId and title; done to done, ended to ended and not ended sent nothing',
    '/task-done', want('task-done', 'K'));

  // ---------- the guard and strays ----------
  const refused = CASES.filter((c) => !guardClean(c)).map((c) => c.slug);
  check('scratch guard: it refused nothing in any child', !refused.length, refused.length ? `refusals in ${refused.join(', ')}` : `${CASES.length} state folders, no refusal log`);
  const known = new Set(['/ny', '/ny-land', '/ny-reopen', '/ny-text', '/stuck-ny', '/ny-restart', '/landed-part', '/landed-pass', '/stuck-land', '/task-done']);
  const strays = hits.filter((x) => !known.has(x.path)).length;
  check('no other request: every request came on a path a check counts', strays === 0, `${hits.length} request(s) in all, ${strays} elsewhere`);
} catch (e) {
  check('run', false, String(e?.stack || e).split(/\r?\n/).slice(0, 3).join(' | '));
} finally {
  try { server.closeAllConnections?.(); server.close(); } catch {}
  console.log(`${pass} passed, ${fail} failed`);
  if (!fail) {
    const inside = path.dirname(RUN) === TMP && path.basename(RUN).startsWith('hq-notify-events-');
    if (inside) { try { fs.rmSync(RUN, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log(`note  run folder ${path.basename(RUN)} left in the system temp folder (${e.code || e.message})`); } }
  } else console.log(`note  run folder kept for a look: ${path.basename(RUN)} in the system temp folder (events.log holds each child's result)`);
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(fail ? 1 : 0), 3000).unref();
}
