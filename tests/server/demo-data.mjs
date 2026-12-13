#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The demo's data (tools/demo/seed.mjs and tools/demo/demo.mjs): it seeds made-up state only, the server's own readers
// read every state it claims back, its scenes move the seven flows, and the server it would start names the mock CLI
// and never dispatches. Node 24, no packages, nothing paid, no port, no network, no dashboard build and no server: the
// seed goes into a scratch folder (tests/lib/scratch.mjs, removed at exit unless --keep), HQ_ENV points there before
// any reader loads, and every child_process start is counted from the first import on, so the test proves nothing
// started (no server, no CLI run, no git).
//
//   node tests/server/demo-data.mjs [--keep]
//
// One PASS or FAIL line per check, then "<n> passed, <m> failed". Exit code 1 on any failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';

// ---------- count every process start from here on ----------
const STARTS = [];
for (const fn of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const real = cp[fn];
  cp[fn] = (...args) => { STARTS.push(`${fn} ${String(args[0]).slice(0, 80)}`); return real(...args); };
}
syncBuiltinESMExports();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const T = scratchDir('demo-data');
const HOME = path.join(T, 'home');
// the scratch state folder, set before any module that reads config.mjs loads (as the other server tests do)
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = HOME;

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
async function section(name, fn) { console.log(`\n# ${name}`); try { await fn(); } catch (e) { check(`${name}: ran without error`, false, e?.stack || e?.message || e); } }
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]));

const seed = await import('../../tools/demo/seed.mjs');
const demo = await import('../../tools/demo/demo.mjs');
const NOW = Date.now();
let ids = null;

await section('seed: made-up state in the scratch folder only', async () => {
  const before = new Set(fs.readdirSync(T));
  const r = seed.seedHome(HOME, { now: NOW });
  ids = r.ids;
  check('seedHome reports 11 tasks', r.tasks === 11, r.tasks);
  check('the home carries the demo marker', fs.existsSync(path.join(HOME, seed.MARKER)));
  const after = fs.readdirSync(T).filter((n) => !before.has(n));
  check('nothing new beside the home in the scratch folder', after.length === 1 && after[0] === 'home', after.join(', '));
  const all = files(HOME);
  const texts = all.map((f) => fs.readFileSync(f, 'utf8'));
  const home = os.homedir().toLowerCase(), user = (() => { try { return os.userInfo().username.toLowerCase(); } catch { return ''; } })();
  const userRe = user.length >= 3 ? new RegExp(`(^|[^a-z0-9])${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`) : null;
  check('no seeded file holds the home folder path', texts.every((t) => !t.toLowerCase().includes(home) && !t.toLowerCase().includes(home.replace(/\\/g, '/')) && !t.toLowerCase().includes(home.replace(/\\/g, '\\\\'))));
  check('no seeded file holds the user name', !userRe || texts.every((t) => !userRe.test(t.toLowerCase())));
  check('no seeded file holds a drive-letter path', texts.every((t) => !/(?<![A-Za-z0-9])[A-Za-z]:[\\/]/.test(t)));
  const tasks = fs.readdirSync(path.join(HOME, 'tasks')).map((id) => readJson(path.join(HOME, 'tasks', id, 'task.json')));
  check('every task is on project-a, project-b or project-c', tasks.every((t) => ['project-a', 'project-b', 'project-c'].includes(t.project)), tasks.map((t) => t.project).join(','));
  const owners = fs.readdirSync(path.join(HOME, 'tasks')).flatMap((id) => { const d = path.join(HOME, 'tasks', id, 'parts'); return fs.existsSync(d) ? fs.readdirSync(d).map((n) => readJson(path.join(d, n, 'status.json')).owner) : []; });
  check('every part owner is a made-up run slot or nobody', owners.every((o) => o === null || /^slot-[1-5]$/.test(o)), [...new Set(owners)].join(','));
  check('a seed refuses a folder that is not a demo home', (() => { const d = path.join(T, 'other'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'notes.txt'), 'x'); try { seed.seedHome(d); return false; } catch { return true; } })());
  check('the demo refuses the checkout as its home', demo.homeProblem(ROOT) !== '' && demo.homeProblem(path.join(ROOT, 'tmp-home')) !== '');
});

await section('the server readers read the seeded state', async () => {
  const idx = await import('../../tools/lib/task-index.mjs');
  const known = idx.knownTasks({ env: HOME });
  const byStatus = (s) => [...known.values()].filter((t) => t.status === s).length;
  check('the task index knows all 11 tasks', known.size === 11, known.size);
  check('5 running, 3 queued, 2 done and 1 failed', byStatus('running') === 5 && byStatus('queued') === 3 && byStatus('done') === 2 && byStatus('failed') === 1, `${byStatus('running')} ${byStatus('queued')} ${byStatus('done')} ${byStatus('failed')}`);
  const open = idx.openTasks({ env: HOME });
  check('8 open tasks', open.length === 8, open.length);
  const partsOf = (id) => (open.find((o) => o.id === id) || {}).parts || [];
  const statuses = new Set(open.flatMap((o) => o.parts.map((p) => p.status)));
  for (const s of ['running', 'queued', 'waiting', 'done', 'needs_input', 'paused', 'parked', 'revise-limit']) check(`a part is ${s}`, statuses.has(s), [...statuses].join(','));
  const runner = partsOf(ids.runner);
  check('a chain of 3 links, link 2 running', runner.filter((p) => p.chain?.of === 3).length === 3 && runner.find((p) => p.chain?.link === 2)?.status === 'running');
  check('a part re-queued once after a guard denial', runner.some((p) => p.guardRequeues === 1 && p.status === 'queued'));
  check('a part stopped at the revise limit keeps its notes', runner.some((p) => p.status === 'revise-limit' && p.reviseLimit?.notes && p.critic?.verdict === 'REVISE'));
  check('the runner task is over its budget, with its marker', fs.existsSync(path.join(HOME, 'tasks', ids.runner, 'over-budget.json')));
  const dates = partsOf(ids.dates);
  check('a waiting part names the file another task holds', dates.some((p) => /^file src\/date\.js is held by task \d{8}-\d{4}-[a-z0-9]{4} part \d+/.test(p.waiting || '')));
  check('a PASS pinned to a 40-hex commit', dates.some((p) => p.critic?.verdict === 'PASS' && /^[0-9a-f]{40}$/.test(p.critic.commit || '')));
  const docs = partsOf(ids.docs);
  check('a part checked at 64 min and split to part 4', docs.some((p) => p.longRun?.split?.worked === 64 && p.longRun.split.to === 4) && docs.some((p) => p.splitFrom?.part === 1));
  const verdicts = [1, 2, 3].map((n) => readJson(path.join(HOME, 'tasks', ids.rename, 'critic', `${n}.json`)).at(-1).verdict);
  check('verdicts PASS, PASS and REVISE', verdicts.join(',') === 'PASS,PASS,REVISE', verdicts.join(','));
  const failed = readJson(path.join(HOME, 'tasks', ids.bundler, 'parts', '2', 'status.json'));
  check('a FAIL ends its part as failed, and its task is failed', failed.status === 'failed' && failed.critic?.verdict === 'FAIL' && readJson(path.join(HOME, 'tasks', ids.bundler, 'critic', '2.json')).at(-1).verdict === 'FAIL' && known.get(ids.bundler)?.status === 'failed', JSON.stringify({ part: failed.status, task: known.get(ids.bundler)?.status }));
  const every = fs.readdirSync(path.join(HOME, 'tasks')).flatMap((id) => { const d = path.join(HOME, 'tasks', id, 'critic'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap((f) => readJson(path.join(d, f)).map((v) => v.verdict)) : []; });
  check('the seed holds PASS, REVISE and FAIL verdicts', ['PASS', 'REVISE', 'FAIL'].every((v) => every.includes(v)), [...new Set(every)].join(','));
  const report = fs.readFileSync(path.join(HOME, 'tasks', ids.cache, 'report.md'), 'utf8');
  check('a report with one claim marked UNVERIFIED', report.startsWith('UNVERIFIED (claim check)'));
  const guide = known.get(ids.guide);
  check('a done task with 9 of 9 parts', guide?.status === 'done' && fs.readdirSync(path.join(HOME, 'tasks', ids.guide, 'parts')).length === 9);

  const ny = await import('../../tools/lib/api/needs-you.mjs');
  const st = await ny.needsYouState({ force: true });
  const kinds = st.items.map((i) => i.kind).sort();
  check('Needs you: one question, one guard hold, one land approval', kinds.join(',') === 'guard-hold,land-approval,question', kinds.join(','));
  check('the question is the made-up one', st.items.some((i) => i.kind === 'question' && /Which date library should project-a use\?/.test(i.question || i.line || '')));

  const counts = await import('../../tools/lib/api/counts.mjs');
  const c = await counts.countsOf({});
  check('the counts read 3 Needs you items', c.needsYou === 3, JSON.stringify({ needsYou: c.needsYou, partial: c.partial }));

  // the Overview's own readers: they take only the server's id shape (four hex characters at the end)
  check('every seeded task id has the server\'s id shape', fs.readdirSync(path.join(HOME, 'tasks')).every((id) => /^\d{8}-\d{4}-[0-9a-f]{4}$/.test(id)), fs.readdirSync(path.join(HOME, 'tasks')).join(','));
  const ov = await import('../../tools/lib/api/overview.mjs');
  check('the overview reads the 8 open tasks', ov.openTaskRows().length === 8, ov.openTaskRows().length);
  const rv = ov.runsView({ now: NOW });
  check('the overview\'s runs card: 4 live runs on slot-1, slot-2, slot-3 and slot-5, 1 slot free', rv.runs.map((r) => r.slot).sort().join(',') === 'slot-1,slot-2,slot-3,slot-5' && rv.slots.busy === 4 && rv.slots.free === 1 && rv.limit.held === false, JSON.stringify({ runs: rv.runs.map((r) => r.slot), slots: rv.slots, held: rv.limit.held }));

  const modes = await import('../../tools/lib/modes.mjs');
  const m = modes.readModes({ env: HOME });
  check('Day is on, Night runs 22:00 to 07:00 on project-a and project-b', m.active === 'day' && m.modes?.night?.schedule?.start === '22:00' && m.modes.night.schedule.end === '07:00' && m.modes.night.projects.join(',') === 'project-a,project-b', JSON.stringify({ active: m.active, night: m.modes?.night?.schedule }));
  const pause = await import('../../tools/lib/pause.mjs');
  check('nothing is paused', pause.readPaused().on === false);
  const guard = await import('../../tools/lib/api/guard.mjs');
  check('the guard API module loads on the demo home', typeof guard === 'object');
  const lines = fs.readFileSync(path.join(HOME, 'comms', 'violations.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check('three blocked tool calls', lines.length === 3 && lines.every((l) => ['deny', 'pause-seat'].includes(l.action)));
  const limits = readJson(path.join(HOME, 'runtime', 'limits', 'limits.json'));
  check('the weekly reading and the reserve floors 3:20, 2:5, 1:0', limits.windows.seven_day.pct === 41 && readJson(path.join(HOME, 'runtime', 'hq-config.json')).seats.main.reserve.floors.map((f) => `${f.daysBeforeReset}:${f.keepLeftPct}`).join(',') === '3:20,2:5,1:0');
  const hist = fs.readFileSync(path.join(HOME, 'runtime', 'health-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check('24 h of made-up health rows with a dip under 2 GB, disk above 15 GB', hist.length >= 140 && hist.some((r) => r.availGB < 2) && hist.every((r) => r.freeDiskGB > 15));
});

await section('the dashboard reads the seed as the screenshots show it', async () => {
  const vm = await import('../../dashboard/lib/vm/tasks.js');
  const P = await import('../../tools/lib/needs-you-plain.mjs');
  const raw = (id) => readJson(path.join(HOME, 'tasks', id, 'task.json'));
  // the thread of "Rename the config key" (13-task-thread.png): a note by you and a message from the owner
  const notes = fs.readFileSync(path.join(HOME, 'tasks', ids.rename, 'notes.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const thread = vm.build({ task: raw(ids.rename), notes: { notes } }, NOW).task?.thread || [];
  const mine = thread.filter((m) => m.from === 'owner' || m.from === 'you');
  check('the thread names the user one way: the note by you and the message from the owner both read You, with the avatar You', mine.length === 2 && mine.some((m) => m.from === 'you') && mine.every((m) => m.who === 'You' && m.initials === 'You' && !m.isSeat), JSON.stringify(thread.map((m) => [m.from, m.who, m.initials])));
  // the task list (1, 25, 31 and 32) against Needs you (3 and 22): one project reads one way on both pages
  const rows = vm.build({ tasks: { tasks: fs.readdirSync(path.join(HOME, 'tasks')).map(raw) } }, NOW).list;
  check('every task line opens on its project as the Needs you lines name it (Project A, never Project a)', rows.length === 11 && rows.every((r) => r.summary.startsWith(`${P.projectWords(r.project)}: `)), JSON.stringify(rows.map((r) => r.summary)));
  const ny = await import('../../tools/lib/api/needs-you.mjs');
  ny.resetNeedsYouCache();
  const items = (await ny.needsYouState({ force: true })).items.filter((i) => i.task && /^[^:]+: /.test(i.line || ''));
  const rowOf = (id) => rows.find((r) => r.id === id);
  check('each Needs you line and its task\'s list line open on the same project words', items.length === 3 && items.every((i) => rowOf(i.task)?.summary.startsWith(`${i.line.slice(0, i.line.indexOf(': '))}: `)), JSON.stringify(items.map((i) => [i.line, rowOf(i.task)?.summary])));
});

await section('the seven flows', async () => {
  check('seven flows', seed.FLOWS.join(',') === 'split,verdict,land,pause,modes,needs-you,cli');
  check('the scenes are the seven flows and the overview states', Object.keys(seed.SCENES).join(',') === `${seed.FLOWS.join(',')},overview`, Object.keys(seed.SCENES).join(','));
  for (const [flow, def] of Object.entries(seed.SCENES)) {
    let ok = true, why = '';
    for (let n = 1; n <= def.of; n++) { try { const r = seed.scene(HOME, flow, n); if (!r.route.startsWith('#/') || !r.say) { ok = false; why = `step ${n}`; } } catch (e) { ok = false; why = e.message; } }
    check(`${flow}: steps 1 to ${def.of} run and name a page`, ok, why);
  }
  const idx = await import('../../tools/lib/task-index.mjs');
  const tp = (id, n) => readJson(path.join(HOME, 'tasks', id, 'parts', String(n), 'status.json'));
  seed.scene(HOME, 'split', 3);
  check('split step 3: three planned parts, two running', [1, 2, 3].map((n) => tp(ids.theme, n).status).join(',') === 'running,running,queued');
  seed.scene(HOME, 'land', 2);
  check('land step 2: the yes is recorded for the commit', readJson(path.join(HOME, 'runtime', 'land-approvals.json')).approvals[`${ids.rename}/2`]?.answer === 'yes');
  seed.scene(HOME, 'land', 3);
  check('land step 3: the part is landed', tp(ids.rename, 2).land?.state === 'landed');
  seed.scene(HOME, 'pause', 3);
  const pause = await import('../../tools/lib/pause.mjs');
  const p = pause.readPaused();
  check('pause step 3: everything is paused, by you', p.on === true && p.by === 'you', JSON.stringify(p));
  seed.scene(HOME, 'pause', 4);
  check('pause step 4: resumed, part 2 re-queued', pause.readPaused().on === false && tp(ids.docs, 2).status === 'queued');
  seed.scene(HOME, 'modes', 3);
  const modes = await import('../../tools/lib/modes.mjs');
  check('modes step 3: Away is on', modes.readModes({ env: HOME }).active === 'vacation');
  seed.scene(HOME, 'needs-you', 2);
  check('needs-you step 2: the question is answered', tp(ids.library, 2).status === 'queued' && tp(ids.library, 2).needsInput === null);
  seed.scene(HOME, 'cli', 2);
  idx.resetIndex();
  check('cli step 2: the new task is in the index, queued on project-a', idx.knownTasks({ env: HOME }).get(ids.cli)?.status === 'queued');
  // the overview states, read by the overview's own readers (runsView's limit, readMode's pause state) and pause.mjs
  const ov = await import('../../tools/lib/api/overview.mjs');
  seed.scene(HOME, 'overview', 2);
  const lim = ov.runsView({ now: Date.now() }).limit;
  check('overview step 2: the session limit holds new runs until the reset it reported', lim.held === true && Date.parse(lim.until) > Date.now() && /session limit/.test(lim.reason), JSON.stringify(lim));
  seed.scene(HOME, 'overview', 3);
  const unknown = ov.readMode();
  check('overview step 3: the pause state reads as unknown and counts as paused', unknown.paused.on === true && unknown.paused.unknown === true && pause.readPaused().on === true, JSON.stringify(unknown.paused));
  seed.scene(HOME, 'overview', 1);
  const back = modes.readModes({ env: HOME });
  check('overview step 1: no hold, and the modes file reads again as it was', ov.runsView({ now: Date.now() }).limit.held === false && ov.readMode().paused.unknown === undefined && back.active === 'vacation' && back.modes?.night?.schedule?.start === '22:00' && !fs.existsSync(path.join(HOME, 'runtime', 'demo-modes-saved.json')), JSON.stringify({ held: ov.runsView({ now: Date.now() }).limit.held, active: back.active }));
  seed.scene(HOME, 'overview', 3);
  seed.scene(HOME, 'pause', 1);
  check('a pause step puts a broken modes file back too', ov.readMode().paused.unknown === undefined && modes.readModes({ env: HOME }).modes?.night?.schedule?.start === '22:00');
  const ny = await import('../../tools/lib/api/needs-you.mjs');
  ny.resetNeedsYouCache();
  const st = await ny.needsYouState({ force: true });
  check('after land 2, pause 4 and needs-you 2 Needs you is empty', st.count === 0, st.items.map((i) => i.kind).join(','));
});

await section('the server the demo starts: the mock CLI, no dispatch, the home only', async () => {
  const marked = { ...process.env, HQ_SEAT: 'made-up', HQ_TASK: 'made-up', CLAUDE_CONFIG_DIR: 'made-up', CLAUDECODE: '1', MOCK_CLAUDE_LOG: 'made-up' };
  const plan = demo.serverPlan(HOME, 7399, marked);
  check('it runs tools/hq.mjs serve on the given port, quiet', plan.cmd === process.execPath && path.resolve(plan.args[0]) === path.join(ROOT, 'tools', 'hq.mjs') && plan.args.slice(1).join(' ') === 'serve 7399 --quiet');
  check('its CLI setting is the mock CLI, a file that exists', plan.env.HQ_CLAUDE_EXE === path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs') && fs.existsSync(plan.env.HQ_CLAUDE_EXE));
  check('it never dispatches (HQ_DISPATCH=0)', plan.env.HQ_DISPATCH === '0');
  check('its state folder is the home', plan.env.HQ_ENV === path.resolve(HOME));
  check('its resource readings are the made-up file in the home', plan.env.HQ_RESOURCES_FAKE === path.join(path.resolve(HOME), 'runtime', 'demo-resources.json') && fs.existsSync(plan.env.HQ_RESOURCES_FAKE));
  check('the caller\'s HQ_*, CLAUDE_* and MOCK_* values do not reach it', !('HQ_SEAT' in plan.env) && !('HQ_TASK' in plan.env) && !('CLAUDE_CONFIG_DIR' in plan.env) && !('CLAUDECODE' in plan.env) && !('MOCK_CLAUDE_LOG' in plan.env));
  check('the default server port is refused', (() => { try { demo.parseArgs(['--port', '7310']); return false; } catch { return true; } })());
  check('--cli takes read-only commands only', demo.READ_ONLY_CLI.map((a) => a.join(' ')).join(',') === 'task list,reserve,help');
});

await section('nothing started', async () => {
  check('no process was started (no server, no CLI run, no git)', STARTS.length === 0, STARTS.join('; '));
  const rt = path.join(HOME, 'runtime');
  const names = fs.readdirSync(rt);
  check('no server token, server record or dispatcher lock in the home', !names.some((n) => /^token|scratch-servers|dispatcher\.lock|partwise-server/.test(n)), names.join(','));
  check('no worktree or data folder in the home', !fs.existsSync(path.join(HOME, 'data')));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
