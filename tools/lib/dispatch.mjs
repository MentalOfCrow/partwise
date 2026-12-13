// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// HQ dispatcher: tasks from the Console run on the fleet as headless workers (Direct, Pair, Fleet),
// each part judged by a critic seat. Everything lives on disk under tasks/<id>/ so a restarted
// server picks up where it stopped:
//   task.json  plan.json  report.md
//   parts/<n>/{prompt.md, out.jsonl, result.md, status.json}
//   critic/<n>.json (verdicts, oldest first) and critic/<n>.out.jsonl (critic runs)
//   planner/ and summary/ (prompt.md, out.jsonl, result.md) for Fleet tasks
// One dispatcher per HQ folder: the default port (tools/lib/ports.mjs HQ_SERVER_PORT) or HQ_DISPATCH=1, plus runtime/dispatcher.lock (see startDispatcher).
// Routes (forwards /api/tasks* here after the token and Origin checks):
//   POST /api/tasks  GET /api/tasks  GET /api/tasks/:id  POST /api/tasks/:id/message  POST /api/tasks/:id/cancel
//   POST /api/tasks/:id/reply  GET /api/inbox (?parked=1 adds the parked parts)
// A work part whose run ends on a question for the user, or was blocked from a tool call, stops as
// status needs_input with part.needsInput {question, blocked:[{action, reason}], options} and
// task.needsInput true; the user's reply resumes that part's session (--resume) on the same seat.
// A run whose only blocked actions are auto-memory writes (the CLI's projects\...\memory\ folder,
// MEMORY.md) is not parked: HQ drops them, logs "memory write skipped", and answers a question
// about them itself (memorySkip, skipMemoryQuestion).
// Work splitting: the planner sizes parts (estMinutes, kind), a
// validator (checkPlan) shards long research and QA (never a brief's "Plan exactly N parts"), re-plans lopsided plans once and serializes
// parts that own the same files; the scheduler (tick) is a pull loop over every active task, so a
// seat that frees up takes the best ready job of any task; a part that owns files holds them from
// its first run until it ends, and no other part touching them starts meanwhile.
// No starving: a part that waited moveAfterMinutes (runtime/hq-config.json, default 2) for its pinned
// run slot or its owner slot moves to any free slot; merge, steward and QA parts take any free slot
// at once. A part that moves gets its history in its new prompt.
// Guardrails: a paused part (status paused) never starts and keeps its task open until
// main re-queues it; no run starts on a seat in runtime/paused-seats.json (pausePart, stopSeatRuns,
// requeuePart, pausedParts).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runModel, appendEvent, readResting, REAL_ENV, projectDirOf, inSignInDir } from './config.mjs';
import { ENV, PROJECTS_ROOT, askedQuestion, askedOptions } from '../hq.mjs';   // PROJECTS_ROOT: the projects root (config.mjs)
import { localStamp, zoneLabel, taskIdStamp } from './local-time.mjs';   // task ids and the times in messages: the user's local time (the config key timeZone, else the machine's zone)
import { pickSeat, pickCritic, markResting, restingUntil, seatFacts, seatPolicy, unavailable, PERSONAS } from './routing.mjs';
import { budgetTokensOf, modelHintOf, modelHintFor, overBudgetStop, overBudgetCrossed } from './budget.mjs';   // budgets, model hints
import { criticCap, liveWork, liveCritics, SHORT_LANE, shortRoom } from './critic-slots.mjs';   // critics have their own allowance, and so do guard pause reviews; the short-run slot
import * as prio from './priority.mjs';   // priority 1 first, preemption after 5 min without a slot
import { endTick, hqStopOf, END_FILE } from './inbox.mjs';   // an end request not answered in messages.endGraceMin is enforced at a safe point; hqStopOf: an HQ stop the run obeyed itself
import { doneForDependents } from './review-gate.mjs';   // a pending critic review does not block dependents
import * as qa from './qa-pin.mjs';   // QA on one fixed head (pin, follow-up line, rerun cap)
import * as CC from './critic-class.mjs';   // the critic sized by the change (docs-only, tests-only or small: the diff-only critic) and the evidence gate before it
import * as RS from './run-summary.mjs';   // the critic's run summary of the part's work runs, made by HQ code, so no critic writes a scan of a run stream
import * as VT from './verdict-trust.mjs';   // records true to what happened (filesChanged written files only; a report line says whose verdict a part's critic entry is)
import { runWorker, seatModel, killTree, isClaudePid } from './runner.mjs';
import { shared as psReader } from './ps-reader.mjs';   // a lock holder's creation time, one filtered reading off the loop (tryLock's reused pid)
import { tableScript, parseTable } from './safe-kill.mjs';
import { HQ_SERVER_PORT } from './ports.mjs';   // the default server port: the one-dispatcher-per-folder gate keys on it
import * as notesLib from './notes.mjs';   // the task's notes (readNotes), for fresh and resumed prompts
import * as startRetry from './start-retry.mjs';   // worktree add retry, re-queue on a start timeout, stewards keep waiting
import * as RO from './readonly-part.mjs';   // a part that changes no repo file gets no worktree and no branch
import { poolConfig, worktreeRootFor as rootOfRepo } from './worktree-pool.mjs';   // a pooled worktree before any git worktree add; the worktree root
import * as parkedLib from './parked.mjs';   // parked parts block their dependants and merges
import * as pauseWait from './pause-wait.mjs';   // a part waiting on a part paused over 30 min is parked with one Needs you line, un-parked by a lift or a cancel
import { emitEvent } from './events.mjs';
import { readPaused } from './pause.mjs';
import * as sched from './sched/adapter.mjs';   // the smart scheduler, runtime/hq-config.json "scheduler": "smart"
import * as service from './sched/service.mjs';   // the scheduler service; scheduler.engine lite (default) changes nothing here
import * as resumeSeat from './sched/resume-seat.mjs';   // a work run an HQ restart stopped with its session kept gets its own seat back first
import { onGuardEnd, committed } from './flow/guard-end.mjs';   // a guard-denied run never reaches needs input; committed: what a part's worktree holds past its base
import * as holds from './holds.mjs';   // claims that never hold across tasks, hold release, stall items
import * as claimVerify from './flow/claim-check.mjs';   // a task report that claims a merge, commit or restart git or /health does not show is UNVERIFIED
import { limits, admission, startBrake, capOrigin, shortRunSlots } from './resources.mjs';   // worker slots, memory admission, browser cap, pressure brake; capOrigin: who set the cap; shortRunSlots: the short-run slots
import { planWithStrategy, strategyOverride } from './strategy/apply.mjs';   // Solo, Chain, Pair, Hybrid or Fleet per planned task
import { planExactly, parsePlanParts } from './strategy/plan-section.mjs';   // maxParts never below the brief's "Plan exactly N parts"; a Plan section that parses is the plan
import * as RP from './strategy/run-prompt.mjs';   // the run prompts (planner, worker, resume, critic, report) built from plain data, task text as data
import { dropOwnedStewards } from './flow/steward-drop.mjs';   // plan intake drops a planned steward part (no prompt names one)
import { chainLinks, chainFix, chainOf, isPrevLink, handoffInput, chainStart, chainWorktree, stickyChain, unpinChains } from './handoff.mjs';   // chains and handoff.md; a link is never pinned to its previous link's seat
import * as waits from './sched/waits.mjs'; import * as selfcheck from './sched/selfcheck.mjs';   // wait records on every setWaiting and noSeat; the self-check once per pass
import * as NY from './needs-you.mjs';   // waiting parts in memory for GET /api/v2/needs-you, and normalizeBy (docs/api/needs-you.md)
import { answerRefusal } from './peer-proof.mjs';   // an approve or an answer on the reply route never comes from inside a run
import * as TI from './task-index.mjs';   // the open-task index: the start scan reads it, every task.json and status.json write notes it
export { TI as taskIndex };   // the watcher (hq.mjs hands it this module) reads the same index
import * as DS from './dispatch-state.mjs';   // task and part files from memory while unchanged, write-through saves, slow git off the loop, one process start per turn
import { closeTaskTodos } from './todo.mjs';   // a hand-dispatched task that ends done flips the TODO lines it quotes
import { leasePorts, releaseLease, withLeaseEnv } from './port-lease.mjs';   // each work run gets HQ_PORTS=<a>-<b>, 4 pool ports, released when it ends
import { startGate, heldWait, heldVerdict, noteRefusal, limitStart, reserveFirst } from './sched/caps.mjs';   // ownership caps and the maintenance hold before a work unit starts: a held start, asked before each pass; limitStart: the usage-limit gate before a critic, planner or report start; reserveFirst: the weekly reserve before any slot wait
import { armReserve } from './weekly-reserve.mjs';   // the weekly reserve asks for a fresh reading and writes its hold and release events only in the process that dispatches
import { dispatchTick as mergeQueueTick, unionAttrs } from './land.mjs';   // enqueue at critic PASS and at a docs-only part's end, task.landed, the lander in this lock holder; the lander's union attributes for the evidence gate's merge check
import { productHeadReads, productHeadsOf } from './land.mjs';   // (report): a critic records the head of the part's branch in the product repos its files are in, so the gate matches that head
import { repoScopeOf, mainLine, eventText, NOTES_PREFIX } from './repo-scope.mjs';   // a fleet request that names another registered repo gets the planner line (run-prompt.mjs: plan only the task's own repo, the rest in the plan's notes), one line and one info event for main; every part that may commit is told its own repo is the only one it changes
import { peekQueue } from './land.mjs';   // claimNext skips an item in the files of an open queue item of the same repo
import { productRepo } from './land.mjs';   // the branch the queue lands a product repo into, read where enqueue reads it (queueTarget: a new part's base, the builder walk's tip)
import { refFromFiles } from './git-refs.mjs';   // the queue target's tip from the repo's files, no git process (queueTip)
import { toolCallText, landingFacts, NO_TOOLS_LINE, NO_TOOLS_SYSTEM, stoppedNote } from './report-run.mjs';   // the report run's rules (tool calls written as text, what landed, the runaway stop)
import * as reviseLimit from './revise-limit.mjs';   // REVISE at the round limit ends revise-limit, with one fix item on the same branch
import * as longPart from './long-part.mjs';   // a part past 60 min of work is asked what is left and split; no planned part above 60 min
import { redactText } from './redact.mjs';   // every runner line is masked before it enters job.tail, so part and planner logTail (copies of it) are stored masked
import { cleanSummary, waitKind } from '../../dashboard/lib/vm/plain-summary.js';   // the planner's plain line per task (task.summaryLine) and part (part.summary), kept only when clean; waitKind: a worker cap wait
import { partLanding } from './land.mjs';   // taskView's parts[].landing: held or landing while the part is still in the queue, read from the live queue
import * as seatBind from './flow/seat-place.mjs';   // --seat and a plan pin bind a part to its seat; a brief's independence leaves its authors out (runJob)
import * as reviewSeat from './flow/seat-place.mjs';   // a review part only its builders are free for asks main once (runJob, collectJobs); a reply can reroute a part to a named seat (replyTask)
import { emit as notifyEmit } from './notify.mjs';   // notify (docs/NOTIFY.md): one task-done when a task moves into an ended status (notifyTaskDone)
let VERDICT = null; const verdictReady = import('./critic-verdict.mjs').then((m) => { VERDICT = m; }, (e) => { if (e?.code !== 'ERR_MODULE_NOT_FOUND') console.error('Partwise dispatch: critic-verdict.mjs failed to load:', e.message); });   // critic-verdict.mjs's seam (VERDICT_LINE, SCHEMA, judge): while it fails to load every critic keeps run-prompt.mjs's verdict line, SCHEMA_VERDICT and the parsed verdict

// The projects root is PROJECTS_ROOT (config.mjs): the config key projectsRoot, else the folder that holds this repo; in
// a scratch state folder its own projects folder (<state>\projects). Home is that folder, and every project lives inside it.
// The real install's folder (config.mjs REAL_ENV: HQ_REAL_ENV, else this code's own root). A server whose HQ_ENV is
// anywhere else is a scratch or test server: it never cuts worktrees in real repos. Without HQ_ENV the state folder is
// the user's own (config.mjs: the config's stateDir, .partwise by default), never a scratch one (scratchServer).
const REAL_HQ = path.resolve(REAL_ENV);
const scratchServer = ({ hqEnv = process.env.HQ_ENV, env = ENV, realHq = REAL_HQ } = {}) => !!hqEnv && path.resolve(env).toLowerCase() !== path.resolve(realHq).toLowerCase();
const SCRATCH_ENV = scratchServer();
// The worktree root: one folder for every repo (worktree-clean.mjs WT_ROOT), chosen by worktree-pool.mjs worktreeRootFor,
// pure and tested without the dispatcher; in a scratch state folder the root comes from HQ_WORKTREES (scratch tests only)
// and never the real one. ensureWorktree cuts every code part's worktree under it.
const worktreeRootFor = (root) => rootOfRepo(root, { scratch: SCRATCH_ENV, env: ENV });
const HQ_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hq.mjs');
// A task id: YYYYMMDD-HHMM in local time (newId below), then 4 random letters or digits. An id carries no zone, so a
// reader never assumes one: local-time.mjs taskIdWindow gives the span of instants an id can stand for.
export const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const MODES = ['fleet', 'direct', 'pair'];
const ROUNDS = { direct: 1, pair: 2, fleet: 2 };
const TASK_DONE = new Set(['done', 'failed', 'cancelled']);
const PART_DONE = new Set(['done', 'failed', 'cancelled']);
const NEEDS_INPUT = 'needs_input';
const TAIL = 15;
// Part sizing: target minutes per part (HQ_PART_TARGET_MIN, default 12); no part above twice that.
const targetMin = () => Math.max(2, Number(process.env.HQ_PART_TARGET_MIN) || 12);
const KINDS = ['code', 'research', 'qa', 'write', 'merge', 'report'];
const SHARDABLE = new Set(['research', 'qa']);
const MAX_SHARDS = 4;
const MAX_PLAN_PARTS = 16;
// Work slots: resources.mjs limits.maxWorkers, read live (hq-config resources.maxWorkers, default 5;
// HQ_MAX_WORKERS). Critics are short and each unblocks a chain, so they get their own
// allowance (critic-slots.mjs): criticCap(maxWorkers) critic runs, never counted against maxWorkers.
// on top of both, resources.mjs shortRunSlots kept for critic runs with no room of their own
// (shortTicket, next to runJob).
function maxWorkers() { return limits().maxWorkers; }

// ---------- disk ----------
const tasksRoot = () => path.join(ENV, 'tasks');
const tdir = (id, ...rest) => path.join(tasksRoot(), id, ...rest);
const readJson = (p, dflt = null) => DS.readJson(p, dflt);   // a fresh object each read, from memory while the file is unchanged (dispatch-state.mjs)
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
// temp file plus rename at once, a rename Windows refuses for a moment retried (dispatch-state.mjs writeFile, write-through)
function writeFile(p, text) { DS.writeFile(p, text); }
const writeJson = (p, obj) => writeFile(p, JSON.stringify(obj, null, 2));
const loadTask = (id) => readJson(tdir(id, 'task.json'));
function saveTask(t) { t.updated = new Date().toISOString(); writeJson(tdir(t.id, 'task.json'), t); NY.noteTask(t); TI.noteTaskWrite(t.id, { env: ENV }); }   // waiting parts in memory; the open-task index checks it on its next read
const loadPart = (id, n) => readJson(tdir(id, 'parts', String(n), 'status.json'));
const savePart = (id, p) => { writeJson(tdir(id, 'parts', String(p.n), 'status.json'), p); NY.notePart(id, p); TI.noteTaskWrite(id, { env: ENV }); };
function listParts(id) {
  return DS.partNumbers(tdir(id, 'parts')).map((n) => loadPart(id, n)).filter(Boolean);   // the folder listed again only when it changes
}
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '\n[...cut]' : s; };
// The scheduler's clock for seat waits (tests swap in a fake one: _internals.setClock).
let clock = () => Date.now();
// How long a part waits for a seat before it moves to any free one: runtime/hq-config.json moveAfterMinutes.
const MOVE_AFTER_MIN = 2;
function moveAfterMs() {
  const m = Number(readJson(path.join(ENV, 'runtime', 'hq-config.json'), {})?.moveAfterMinutes);
  return (Number.isFinite(m) && m > 0 ? m : MOVE_AFTER_MIN) * 60000;
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---------- in-memory state: running jobs only; everything else is re-read from disk ----------
const JOBS = new Map();          // `${id}/${kind}/${n}` -> { id, kind, n, seat, handle, tail, savedAt }
const ACTIVE = new Set();        // task ids not yet finished
let started = false;
const busySeats = () => new Set([...JOBS.values()].map((j) => j.seat));
// Seats with a live worker child right now (the seat state model shows them busy).
export const runningSeats = () => [...busySeats()];
// The live runs themselves: kind work, critic, planner or summary; n is the part (0 for a task-level run).
export const liveRuns = () => [...JOBS.values()].map(({ id, kind, n, seat }) => ({ id, kind, n, seat }));

// ---------- the live channel and flags, through the hq CLI ----------
function hqCli(fromSeat, args) {
  try {
    // the CLI names the speaker by HQ_SEAT (a run's slot label), else main; the one sign-in is left as it is
    const env = { ...process.env, HQ_ENV: ENV, HQ_SEAT: fromSeat && fromSeat !== 'main' ? String(fromSeat) : '' };
    if (!env.HQ_SEAT) delete env.HQ_SEAT;
    DS.startTurn(() => spawn(process.execPath, [HQ_SCRIPT, ...args], { env, stdio: 'ignore', windowsHide: true }).on('error', () => {})).catch(() => {});   // the spawn in a start turn of its own
  } catch {}
}
const say = (from, to, text) => hqCli(from, ['say', to, oneLine(text).slice(0, 600)]);
const flag = (from, sev, title, detail) => hqCli(from, ['flag', sev, oneLine(title).slice(0, 200), oneLine(detail).slice(0, 600)]);

// ---------- projects and worktrees ----------
function resolveProject(project) {
  // Home is the projects root (PROJECTS_ROOT). On a scratch server that is the scratch state folder's own projects folder
  // (config.mjs), made on first use: the scratch guard refuses workers in a real one
  if (!project || /^home$/i.test(String(project).trim())) { if (SCRATCH_ENV) fs.mkdirSync(PROJECTS_ROOT, { recursive: true }); return PROJECTS_ROOT; }
  if (typeof project !== 'string' || project.length > 400) throw new HttpError(400, 'bad project');
  // a configured project's id names its folder (config.mjs projectDirOf); anything else is a folder path, as before
  const p = path.resolve(projectDirOf(project) || (/^[a-z]:[\\/]/i.test(project) ? project : path.join(PROJECTS_ROOT, project)));
  const low = p.toLowerCase();
  const inside = (root) => { const r = path.resolve(root).toLowerCase(); return low === r || low.startsWith(r + '\\'); };
  // a relative path starts at the projects root, and every project lives inside it (a scratch server's: its own folder)
  if (!inside(PROJECTS_ROOT)) throw new HttpError(400, `project must be inside the projects root ${PROJECTS_ROOT} (the config key projectsRoot)`);
  // never the one sign-in's own folder or a folder inside it (config.mjs signInDir: CLAUDE_CONFIG_DIR, else
  // <home>\.claude), whatever HQ_ENV is
  if (inSignInDir(p)) throw new HttpError(400, 'project may not be the sign-in folder');
  let st; try { st = fs.statSync(p); } catch { throw new HttpError(400, `project folder not found: ${project}`); }
  if (!st.isDirectory()) throw new HttpError(400, 'project is not a folder');
  // a folder its repo ignores (tasks\, runtime\, ...) has no copy in a worktree
  const root = repoRoot(p);
  if (root && path.relative(root, p) && gitq(root, ['check-ignore', '-q', path.relative(root, p).replace(/\\/g, '/')]) !== null) throw new HttpError(400, 'project is a folder its git repo ignores');
  return p;
}
function git(cwd, args) {
  try { return execFileSync('git', ['-c', `safe.directory=${cwd.replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, windowsHide: true }).trim(); }
  catch (e) { const err = new Error(oneLine(e.stderr || e.message).slice(0, 300)); err.git = true; throw err; }
}
const gitq = (cwd, args) => { try { return git(cwd, args); } catch { return null; } };
// a folder's repo root and a repo's default branch from memory, refreshed off the loop (dispatch-state.mjs gitMemo);
// a run's done handler gets its git answers read before it, off the loop (gitOnce, endGit below)
const gitqMemo = (cwd, args) => DS.gitMemo(cwd, args, () => gitq(cwd, args));
const gitqEnd = (cwd, args) => DS.gitOnce(cwd, args, () => gitq(cwd, args));
const ROOT_ARGS = ['rev-parse', '--show-toplevel'];
function repoRoot(cwd) { const r = gitqMemo(cwd, ROOT_ARGS); return r ? path.resolve(r) : null; }
// repoRoot's first answer for a folder runs git in place, inside the tick that asks isCodePart for a code part's work
// run, which slows that tick (the projects root is the one folder no request has asked yet: resolveProject asks every
// other project's root as it takes the task). In the server the dispatcher's start reads the roots of the projects
// root and of the open tasks' folders off the loop first (DS.gitWarm), within GIT_WARM_MS; a root git did not answer
// by then is read in place at its first use. Outside the server (tests, tools) nothing is read.
const GIT_WARM_MS = 5000;
function warmGit() {
  if (!DS.ownTurns()) return Promise.resolve();
  const dirs = new Map();
  const add = (d) => { if (typeof d === 'string' && d) dirs.set(path.resolve(d).toLowerCase(), d); };
  add(PROJECTS_ROOT);
  for (const id of ACTIVE) add(loadTask(id)?.cwd);
  let timer = null;
  const bound = new Promise((resolve) => { timer = setTimeout(resolve, GIT_WARM_MS); timer.unref?.(); });
  return Promise.race([Promise.all([...dirs.values()].map((d) => DS.gitWarm(d, ROOT_ARGS))), bound]).finally(() => clearTimeout(timer));
}
function defaultBase(root) {
  const head = (gitqMemo(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) || '').replace(/^origin\//, '');
  const def = head || (gitqMemo(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']) ? 'main' : 'master');
  return gitqMemo(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${def}`]) ? `origin/${def}` : def;
}
// a repo can land somewhere other than its default branch (the registry, context/projects.json defaultBranch, for
// example release/next), so a part cut from origin/<default> would carry every commit of that branch ahead of the
// default in its base..branch range: every diff from part.base, and seat-place.mjs's builder walk, which would read
// every worker as a builder of each review part.
//   queueTarget(root)  the branch the lander lands root's branches into, read where enqueue reads it (land.mjs
//                      productRepo: the registry entry's defaultBranch, with mergeQueue.products on); null for the HQ repo
//                      (its items land on main), a repo the registry lacks and a queue that lands no products
//   partBase(root)     a new code part's base: origin/<target> when that target is not the repo's default branch and git
//                      has the ref, else defaultBase as before (the HQ repo, private repos, a site whose target is its
//                      default branch). ensureWorktree records it in part.base and hands it to the add and the pool
//   queueTip(cwd)      { ref: 'origin/<target>', sha } of the task folder's repo now, or null: seat-place.mjs's builder
//                      walk leaves out the commits on that tip and walks again once it moves. The sha comes from the
//                      repo's files (git-refs.mjs, no process), else one git read kept a minute (gitqMemo)
function queueTarget(root) {
  if (!root) return null;
  const p = productRepo(root, ENV);
  return p.error ? null : p.entry.target;
}
function partBase(root) {
  const base = defaultBase(root);
  const target = queueTarget(root);
  if (!target || base === target || base === `origin/${target}`) return base;
  return gitqMemo(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${target}`]) ? `origin/${target}` : base;
}
function queueTip(cwd) {
  const root = typeof cwd === 'string' && cwd ? repoRoot(cwd) : null;
  const target = root ? queueTarget(root) : null;
  if (!target) return null;
  const ref = `origin/${target}`;
  const file = refFromFiles(root, `refs/remotes/${ref}`);
  const sha = file || (file === undefined ? gitqMemo(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${ref}^{commit}`]) : '');
  return sha ? { ref, sha } : null;
}
// Code parts commit on their own branch: kind code or persona engineering, never a plain flex part (any persona);
// a flex part with a preferred persona (planned code parts) still does.
// never a read-only part (readonly-part.mjs: research, QA report, review, release checks, a planned part
// with no files); a docs-only part (kind write, or files all docs) takes a pooled worktree too
const isCodePart = (task, part) => !RO.readOnlyOf(part, task).readOnly && (((!part.flex || !!part.preferPersona) && (part.kind === 'code' || part.persona === 'engineer')) || RO.docsOnlyOf(part).docsOnly) && !!repoRoot(task.cwd);
const insideDir = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
// Code parts get their own worktree and branch under worktreeRootFor's root, from the repo's default branch, or from
// origin/<target> where the merge queue lands the repo into another branch (partBase): a fresh add and a pooled
// worktree's reset both start there.
async function ensureWorktree(task, part, seat) {
  if (startRetry.worktreeReady(part)) return;   // only a worktree a finished add made, never a plan a crash left
  const root = repoRoot(task.cwd);
  if (SCRATCH_ENV && !insideDir(root, ENV)) throw new Error(`scratch state folder (HQ_ENV ${ENV}): no worktree or branch is cut in the real repo ${root}`);
  const wtRoot = worktreeRootFor(root);
  if (!fs.existsSync(path.parse(wtRoot).root)) throw new Error(`the worktree root ${wtRoot} is not available`);
  const base = partBase(root);   // origin/<the registry's defaultBranch> for a repo that lands elsewhere, else the default branch
  const name = `${path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-')}-${task.id}-p${part.n}`;
  const wt = path.join(wtRoot, seat, name);   // <root>\<seat>\<name>
  const branch = (part.chain && part.branch) || `agents/${seat}/pw-${task.id}-p${part.n}`;   // a chain link whose previous link's worktree went back to the pool keeps that link's branch
  fs.mkdirSync(path.dirname(wt), { recursive: true });   // the seat folder under the worktree root
  const sub = path.relative(root, task.cwd);
  startRetry.planWorktree(part, { worktree: wt, branch, base, repoRoot: root, workdir: sub && !sub.startsWith('..') ? path.join(wt, sub) : wt });   // on the part and its starting job before the add first awaits
  const pc = poolConfig(ENV, { repo: root, workers: maxWorkers() });   // runtime/hq-config.json worktreePool, read on every start; the HQ repo's cap is the worker cap in force, passed in
  await startRetry.addWorktree({ root, wt, branch, base, part, pool: pc.on ? { ...pc, wtRoot } : null, onFreed: (f) => scratchFreed(task, part, seat, f) });   // past the limit, cleaned up through git and retried once with 3x: in async git children, off the event loop; a pooled worktree first: a seat's scratch worktree that held the branch is detached first
}
// (start-retry's freeScratchBranch): HQ detached a seat's scratch worktree that held the part's branch,
// so the part could start on it (the record is on the part as scratchDetached; workerSystem tells the seat): one warn
// event and one thread line, in plain words
function scratchFreed(task, part, seat, f) {
  emitEvent({ type: 'part-branch-freed', level: 'warn', seat, task: task.id, part: part.n, text: `Part ${part.n}: its branch ${f.branch} was checked out in a seat's scratch worktree (${f.worktree}); Partwise detached that worktree, which keeps its files and commits, and starts the part on the branch` });
  hqLine(task.id, part.n, `Part ${part.n}'s branch was checked out in a scratch worktree a seat had left (${f.worktree}); Partwise detached that worktree, which keeps its files and commits, so the part starts on its branch.`);
}
function changedFiles(part) {
  if (!part.worktree) return [];
  const committed = (gitqEnd(part.worktree, ['diff', '--name-only', `${part.base}...HEAD`]) || '').split('\n');
  const dirty = (gitqEnd(part.worktree, ['status', '--porcelain']) || '').split('\n').map((l) => l.slice(3));
  return [...new Set([...committed, ...dirty].map((s) => s.trim()).filter(Boolean))];
}

// ---------- models and budgets ----------
// Every run passes --model (and --effort) explicitly: config.runModel, so a seat's own
// settings.json model never decides what a headless run uses. role: work, critic, planner or report.
function modelFor(task, seat, part = null, role = 'work') {
  const { model, effort } = runModel(seat, { task, part, role });
  const hint = role === 'work' ? modelHintFor(task, part) : null;
  return { model: hint || model, effort };   // a part's modelHint only with task.allowModelHints
}
// The model a part asks for whatever seat runs it (an allowed part hint, the task's model), else null
// (each seat's default): what routing gets as part.model.
const partModel = (task, part) => modelHintFor(task, part) || task.model || null;   // + a part's modelHint with task.allowModelHints
const overBudget = (task) => task.budgetTokens && (task.tokensUsed || 0) >= task.budgetTokens;

// ---------- prompts ----------
const SCHEMA_PLAN = (max) => ({
  type: 'object', required: ['parts'],
  properties: { summary: { type: 'string' }, notes: { type: 'string' }, parts: { type: 'array', minItems: 1, maxItems: max, items: {   // summary, optional, on the task and each part: notes, optional, the plan's notes for main (startPlan)
    type: 'object', required: ['title', 'persona', 'kind', 'estMinutes', 'files', 'prompt', 'acceptance'],
    properties: {
      title: { type: 'string' }, summary: { type: 'string' }, persona: { type: 'string', enum: PERSONAS }, prompt: { type: 'string' },
      kind: { type: 'string', enum: KINDS }, estMinutes: { type: 'integer', minimum: 1, maximum: 240 },
      flex: { type: 'boolean' }, group: { type: 'string' }, soloReason: { type: 'string' },
      preferPersona: { type: 'string', enum: PERSONAS }, modelHint: { type: 'string' },   // per-part preferences
      files: { type: 'array', items: { type: 'string' } }, dependsOn: { type: 'array', items: { type: 'integer' } },
      inputs: { type: 'array', items: { type: 'integer' } },
      acceptance: { type: 'array', minItems: 1, items: { type: 'string' } },
    } } } },
});
const SCHEMA_VERDICT = { type: 'object', required: ['verdict', 'notes'], properties: { verdict: { type: 'string', enum: ['PASS', 'REVISE', 'FAIL'] }, notes: { type: 'string' } } };
// The run prompts are built by strategy/run-prompt.mjs (pure: plain data in, text out). This section gathers the facts
// (the task text, title and id, the part's brief, the worktree, outputs and state paths, the repo's test command) and
// calls it from the same call sites as before. Task text and every user-supplied field go in as data: joined into the
// text unchanged, never evaluated, templated or handed to a shell (the runner sends the prompt on stdin and the system
// text as one argv entry). No prompt names a seat, a persona or a tool path.
// The rules every headless prompt carries (worker, critic, planner, report); the runner also turns auto-memory off.
const { MEMORY_RULE, PROBE_RULE, HEADLESS_RULES, WORKER_RULES, CRITIC_SYSTEM } = RP;
const outputsOf = (task, n) => tdir(task.id, 'parts', String(n));
// A critic run's folders: outputs, the part's own outputs folder (the one write root the guard's path fence opens to a
// run inside the state folder), and scratch, critic-scratch inside it. startCritic and criticPrompt both read them here.
const criticFolders = (task, n) => { const outputs = outputsOf(task, n); return { outputs, scratch: path.join(outputs, 'critic-scratch') }; };
// The repo's test command for the worker and critic prompts, or null for the generic line: the task's own testCommand
// when it has one, else "npm test" when the folder's package.json has a test script of its own.
function testCommandOf(task, part = null) {
  if (typeof task?.testCommand === 'string' && task.testCommand.trim()) return task.testCommand.trim();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(part?.workdir || task.cwd, 'package.json'), 'utf8'));
    const t = pkg?.scripts?.test;
    return typeof t === 'string' && t.trim() && !/no test specified/i.test(t) ? 'npm test' : null;
  } catch { return null; }
}
// The task's notes as a prompt block (notes.mjs keeps them; '' when none): a fresh start gets every note, a resumed
// session only the ones added since it last saw them. part.notesSeen (saved with the part) counts what it has seen.
function notesFor(task, part, resumed) {
  let notes = [];
  try { notes = notesLib.readNotes(task.id); } catch { notes = []; }
  const seen = Number.isInteger(part?.notesSeen) && part.notesSeen > 0 ? part.notesSeen : 0;
  if (part && typeof part === 'object') part.notesSeen = notes.length;
  return RP.notesBlock({ notes: (resumed ? notes.slice(seen) : notes).map((x) => ({ time: x.time, text: x.text })), resumed });
}
function workerSystem(task, part, seat, total) {   // seat stays in the call shape; no seat name goes in the text
  return RP.workerSystem({
    taskId: task.id, n: part.n, total, title: part.title, files: part.files, acceptance: part.acceptance,
    worktree: part.worktree, workdir: part.workdir, branch: part.branch, base: part.base, readOnly: !!part.readOnly,
    slice: !!(part.group && part.skipCritic), outputs: outputsOf(task, part.n), state: ENV, repo: task.cwd,
    detached: part.worktree ? part.scratchDetached || null : null,   // (start-retry's freeScratchBranch)
  });
}
// fix round: the critic's notes for a retry, with its REVISE's evidence line under
// them. The evidence is in part.critic, the entry onCriticDone saves beside these notes (and in critic\<n>.json); only when
// that entry gave these very notes, so a second round never misses a check the first round's evidence named.
const criticNotes = (part) => { const ev = part.critic?.notes === part.notes ? oneLine(part.critic.evidence) : ''; return ev ? `${part.notes}\nEvidence: ${ev}` : part.notes; };
function workerPrompt(task, part, { resumed, moved = null }) {
  if (moved && !resumed) return movedPrompt(task, part, moved);
  const pdir = outputsOf(task, part.n);
  if (resumed) {
    const kind = part.followup ? { kind: 'followup', text: part.followup }
      : part.notes ? { kind: 'notes', notes: criticNotes(part) }
      : part.evidenceAsk ? { kind: 'evidence', text: part.evidenceAsk }   // the evidence check in its own words (critic-class.mjs evidenceGate)
      : chainStart(part) ? { kind: 'chain', link: part.chain.link, of: part.chain.of, brief: part.prompt, outputs: pdir }   // a link resuming the previous link's session
      : qa.isQaPart(part) ? { kind: 'qa', qaHead: part.pinnedHead, qaRef: part.pinnedRef, qaMaxReruns: qa.MAX_RERUNS }   // a QA part continues on its pinned commit
      : { kind: 'cutoff' };
    return RP.resumePrompt({ ...kind, newNotes: notesFor(task, part, true) });   // notes added since the session started
  }
  // reports of earlier parts this one builds on (shards into their merge part, findings into a fix); the previous
  // link's handoff.md for a chain link or a split part
  const inputs = [];
  for (const k of part.inputs || []) {
    const dep = loadPart(task.id, k), kdir = outputsOf(task, k), report = readText(path.join(kdir, 'result.md'));
    if (isPrevLink(part, dep) || part.splitFrom?.part === k) inputs.push({ block: handoffInput({ outputsDir: kdir, report, seat: null, task: task.id, part: k, title: dep?.title || '', to: part.n }) });
    else inputs.push({ n: k, title: dep?.title || '', report });
  }
  const prev = readText(path.join(pdir, 'result.md'));
  const earlier = part.followup ? { kind: 'followup', result: prev, text: part.followup }
    : part.notes ? { kind: 'notes', result: prev, notes: criticNotes(part) }
    : part.evidenceAsk ? { kind: 'evidence', text: part.evidenceAsk }   // the evidence check's ask also reaches a part that starts afresh in a new run
    : part.attempts?.some((a) => a.kind === 'work') ? { kind: 'retry' } : null;
  const qaPart = qa.isQaPart(part);
  return RP.workerPrompt({
    preamble: task.preamble, brief: part.prompt,
    afterBrief: [longPart.splitStartNote(part, (k) => loadPart(task.id, k))],   // a split part that did not get the first part's worktree is told so, right after its brief
    fleet: task.mode === 'fleet', taskText: task.text,
    notes: notesFor(task, part, false),   // the task's notes; moved starts get them through this base
    inputs,
    chainOutputs: part.chain ? pdir : null,   // where this link writes its handoff.md
    qaHead: qaPart ? part.pinnedHead || null : null, qaRef: qaPart ? part.pinnedRef || null : null, qaMaxReruns: qaPart ? qa.MAX_RERUNS : null,   // QA on one fixed head
    code: !!part.worktree, testCommand: part.worktree ? testCommandOf(task, part) : null, earlier,
  });
}
// A part that moved to another run starts a new session there: everything the old session knew
// (its last result, every follow-up, the user's replies to its questions, critic notes) goes in the prompt.
function movedPrompt(task, part, moved) {
  const base = workerPrompt(task, { ...part, followup: null, notes: null, attempts: [] }, { resumed: false });
  return RP.movedPrompt({ base, why: moved?.why, result: readText(path.join(outputsOf(task, part.n), 'result.md')), followups: part.followups || [], replies: part.replies || [], followup: part.followup, notes: part.notes ? criticNotes(part) : null });
}
// the critic's verdict line: critic-verdict.mjs's VERDICT_LINE once it loads, else run-prompt.mjs's
const verdictLine = () => (typeof VERDICT?.VERDICT_LINE === 'string' && VERDICT.VERDICT_LINE.trim() ? VERDICT.VERDICT_LINE : RP.VERDICT_LINE);
// The commit a critic judges and its prompt names: the tip of the part's branch (its worktree's HEAD), read the way
// its verdict entry records it (onCriticDone); null for a part with no branch.
const judgedHead = (part) => (part.branch ? [part.repoRoot && gitqEnd(part.repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${part.branch}^{commit}`]), part.worktree && gitqEnd(part.worktree, ['rev-parse', 'HEAD'])].map((h) => String(h || '').trim()).find((h) => /^[0-9a-f]{40}$/.test(h)) || null : null);
function criticPrompt(task, part) {
  const pdir = outputsOf(task, part.n);
  const diffOnly = CC.isDiffOnly(part);   // part.criticClass, set at its critic start (a part without one reads full)
  return RP.criticPrompt({
    preamble: task.preamble, taskId: task.id, n: part.n, title: part.title, brief: part.prompt,
    fleet: task.mode === 'fleet', taskText: task.text, followups: part.followups || [], acceptance: part.acceptance,
    notes: [longPart.criticNote(part)],   // the rest of this part moved to a new part at its 60-minute check
    report: readText(path.join(pdir, 'result.md')),
    guardNote: part.guardNote || null,   // the note flow/guard-end.mjs onGuardEnd leaves on a part a guard denial ended
    diffBlock: diffOnly ? CC.diffOnlyBlock(task, part) : null,   // the capped diff; git diff, show and log only; no suite rerun
    worktree: part.worktree, workdir: part.workdir, branch: part.branch, base: part.base, head: judgedHead(part), cwd: task.cwd,
    outputs: pdir, scratch: criticFolders(task, part.n).scratch,   // the critic's own scratch folder, inside its outputs folder, where the path fence lets it write
    runTests: !diffOnly, testCommand: part.worktree ? testCommandOf(task, part) : null,   // a diff-only critic reruns no suite
    runSummary: RS.criticLines({ task, part, env: ENV, stream: path.join(pdir, 'out.jsonl') }),   // the run summary made by code (capped reads, never throws), or one "no run summary" line
    verdictLine: verdictLine(),
  });
}
// The free run slots right now (one sign-in, slot-1 to slot-K): the planner's run slot count and the idle-seat plan check.
const freeSlots = () => { const busy = busySeats(); return Object.keys(seatFacts()).filter((s) => s !== 'main' && !unavailable(s, { busy })).length; };
function plannerPrompt(task) {
  return RP.plannerPrompt({
    preamble: task.preamble, maxParts: task.maxParts, taskText: task.text, folder: task.cwd, freeSlots: freeSlots(),
    targetMin: targetMin(), planMaxMin: longPart.PLAN_MAX_MIN, maxShards: MAX_SHARDS, maxClaimFiles: holds.MAX_CLAIM_FILES,
    allowModelHints: !!task.allowModelHints, feedback: task.planner?.feedback || [],   // the problems a re-plan fixes
  });
}
const plannerFacts = () => ({ targetMin: targetMin(), planMaxMin: longPart.PLAN_MAX_MIN, maxClaimFiles: holds.MAX_CLAIM_FILES });
const PLANNER_SYSTEM = RP.plannerSystem(plannerFacts());
// PLANNER_SYSTEM, plus the repo-scope line for a fleet request naming another registered repo (repoScopeOf: task.repoScope)
const repoName = (e) => String(e?.name || e?.id || '').trim();
function plannerSystem(task) {
  const scope = task.repoScope, others = Array.isArray(scope?.others) ? scope.others.map(repoName).filter(Boolean) : [];
  return others.length && repoName(scope.own) ? RP.plannerSystem({ ...plannerFacts(), ownRepo: repoName(scope.own), otherRepos: others }) : PLANNER_SYSTEM;
}

// ---------- plan validator ----------
// A file or folder as one comparable key: absolute, lower case, no trailing slash.
const fileKey = (cwd, f) => path.resolve(cwd || '.', String(f).trim().replace(/[\\/]+$/, '') || '.').toLowerCase();
const keysOverlap = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
// Pure: the planner's parts in, the parts to run out. Mechanical repairs go to fixes:
// - research or QA above 2T with no group is sharded into k slices plus a merge part, and parts that
//   depended on it depend on the merge part instead;
// - dependsOn on a later part (or itself) is dropped; inputs are added to dependsOn;
// - two parts that own overlapping files and could run at the same time: the later waits for the
//   earlier (dependsOn added), so one file set never has two owners at once.
// What needs a new plan goes to problems: a part above 2T that cannot be sharded, a lopsided plan.
// What only costs parallelism goes to warnings (never a re-plan): a part above T/2 that 3 or more
// parts wait on while free seats would idle, or a plan of one part above T, unless the part's
// soloReason says why one owner is right. freeSeats: free workers now (default: enough for every part at once).
// strategy: the task's strategy mode ('solo': no part becomes a chain; handoff.mjs chainLinks).
// exactly: N of the brief's "Plan exactly N parts" section (plan-section.mjs planExactly), else null. With
// N (a "Plan exactly 1 part" brief is never cut into slices plus a merge), no part is sharded or
// chained (a long part keeps its estimate and runs as one part), and the parts are never uneven; a plan that does not
// have N parts is one problem (one re-plan). Without the section, the rules above.
export function checkPlan(raw, { T = targetMin(), cwd = '', freeSeats = null, strategy = null, exactly = null } = {}) {
  const problems = [], fixes = [], warnings = [];
  const exact = Number.isInteger(exactly) && exactly >= 1 ? exactly : null;
  const asks = exact && `the brief's Plan section asks for exactly ${exact} part${exact === 1 ? '' : 's'}`;
  const list = (raw || []).map((s, i) => {
    const n = i + 1;
    const persona = PERSONAS.includes(s.persona) ? s.persona : 'engineer';
    const kind = KINDS.includes(s.kind) ? s.kind : persona === 'engineer' ? 'code' : 'write';
    const prefer = kind === 'code' ? (PERSONAS.includes(s.preferPersona) ? s.preferPersona : persona) : null;   // code: persona is a preference
    const est = Math.round(Number(s.estMinutes));
    const ints = (xs, what) => (Array.isArray(xs) ? xs : []).filter((d) => {
      if (Number.isInteger(d) && d >= 1 && d < n) return true;
      fixes.push(`part ${n}: dropped ${what} ${JSON.stringify(d)} (only earlier parts count)`);
      return false;
    });
    return {
      ...s, n, persona: prefer || persona, kind, estMinutes: est > 0 ? Math.min(240, est) : T, flex: !!prefer || (!!s.flex && kind !== 'merge'), preferPersona: prefer, modelHint: modelHintOf(s.modelHint),
      files: (Array.isArray(s.files) ? s.files : []).map(String).filter((f) => f.trim()), depsN: ints(s.dependsOn, 'dependsOn'), insN: ints(s.inputs, 'input'),
    };
  });
  for (const s of list) { s.deps = s.depsN.map((d) => list[d - 1]); s.ins = s.insN.map((d) => list[d - 1]); }
  const out = [], replaced = new Map();
  list.forEach((s, idx) => {
    s.deps = [...new Set(s.deps.map((d) => replaced.get(d) || d))];
    s.ins = [...new Set(s.ins.map((d) => replaced.get(d) || d))];
    for (const d of s.ins) if (!s.deps.includes(d)) s.deps.push(d);
    if (s.estMinutes <= 2 * T) { out.push(s); return; }
    if (exact) { out.push(s); fixes.push(`part ${s.n} (${s.kind}, ${s.estMinutes} min) runs as one part with its full estimate, not sharded or chained: ${asks}`); return; }
    const k = Math.min(MAX_SHARDS, Math.max(2, Math.ceil(s.estMinutes / T)));
    const links = SHARDABLE.has(s.kind) && !s.group ? null : chainLinks(s, { T, strategy });   // what cannot be sharded becomes a chain
    if (out.length + (links ? links.length : k + 1) + (list.length - idx - 1) > MAX_PLAN_PARTS) {
      problems.push(`part ${s.n} "${oneLine(s.title).slice(0, 60)}" is ${s.estMinutes} min; no part may be above ${2 * T}: split it into parts of about ${T} minutes`);
      out.push(s); return;
    }
    if (links) { out.push(...links); replaced.set(s, links.at(-1)); fixes.push(chainFix(s, links, { strategy })); return; }
    const group = `part-${s.n}`;
    const shards = Array.from({ length: k }, (_, i) => ({
      ...s, title: `${s.title} (slice ${i + 1} of ${k})`, flex: true, files: [], group, skipCritic: true, estMinutes: Math.ceil(s.estMinutes / k), deps: [...s.deps], ins: [...s.ins],
      prompt: `${s.prompt}\n\nYour slice: ${i + 1} of ${k}. Split the items, sources, checklist sections or questions above into ${k} even, consecutive groups and cover only group ${i + 1}. Write no files; put your findings in your final report.`,
    }));
    const merge = {
      ...s, title: `${s.title} (merge)`, kind: 'report', flex: false, group, estMinutes: Math.max(2, Math.round(T / 2)), deps: shards, ins: shards,
      prompt: `${s.prompt}\n\nThis job was split into ${k} slices that ran on other seats; their reports are below as inputs. Combine them into the single result this asks for${s.files.length ? ` and write it to ${s.files.join(', ')}` : ''}. Do not redo their work; check only what looks inconsistent.`,
    };
    out.push(...shards, merge);
    replaced.set(s, merge);
    fixes.push(`part ${s.n} (${s.kind}, ${s.estMinutes} min) was sharded into ${k} slices of about ${Math.ceil(s.estMinutes / k)} min plus a merge part`);
  });
  out.forEach((s, i) => { s.m = i + 1; });
  // overlapping file sets: serialize parts that could otherwise run at the same time
  const anc = new Map();
  for (const b of out) {
    const set = new Set();
    for (const d of b.deps) { set.add(d); for (const x of anc.get(d) || []) set.add(x); }
    for (const a of out) {
      if (a.m >= b.m || set.has(a)) continue;
      const shared = a.files.find((fa) => b.files.some((fb) => keysOverlap(fileKey(cwd, fa), fileKey(cwd, fb))));
      if (shared == null) continue;
      b.deps.push(a); set.add(a); for (const x of anc.get(a) || []) set.add(x);
      fixes.push(`parts ${a.m} and ${b.m} both own ${shared}; part ${b.m} now waits for part ${a.m}`);
    }
    anc.set(b, set);
  }
  // similar sizes: the longest part at most twice the median, once it is above the target
  const ests = out.map((s) => s.estMinutes), med = median(ests), longest = out.reduce((x, s) => (s.estMinutes > (x?.estMinutes || 0) ? s : x), null);
  if (!exact && out.length > 1 && longest && longest.estMinutes > T && longest.estMinutes > 2 * med) problems.push(`uneven parts: part ${longest.m} is ${longest.estMinutes} min against a median of ${med}; split it, or give the small parts more`);
  if (exact && list.length !== exact) problems.push(`${asks}; this plan has ${list.length}: plan the ${exact} part${exact === 1 ? '' : 's'} the brief names, as written`);   // a plan with another count may be re-planned
  warnings.push(...idleWarnings(out, anc, { T, freeSeats: Number.isFinite(freeSeats) ? freeSeats : out.length }));
  const specs = out.map((s) => {
    const { n, m, deps, ins, depsN, insN, ...rest } = s;
    return { ...rest, dependsOn: deps.map((d) => d.m).sort((x, y) => x - y), inputs: ins.map((d) => d.m).sort((x, y) => x - y) };
  });
  return { specs, problems, fixes, warnings };
}
// Parts that hold free seats idle: a part above T/2 that blocks 3 or more others (directly or through
// a chain) while fewer parts than free seats can run beside it, or a lone part above T. A small
// foundation (T/2 or less, planner rule 7) or a soloReason (rule 9) is accepted.
const BLOCKS_WARN = 3;
function idleWarnings(out, anc, { T, freeSeats }) {
  const warn = [];
  const solo = (s) => oneLine(s.soloReason).length > 0;
  const name = (s) => `part ${s.m} "${oneLine(s.title).slice(0, 60)}"`;
  for (const a of out) {
    const blocked = out.filter((b) => anc.get(b)?.has(a)).length;
    if (blocked < BLOCKS_WARN || solo(a) || a.estMinutes <= T / 2) continue;
    const beside = out.length - 1 - blocked - (anc.get(a)?.size || 0);
    const idle = freeSeats - 1 - beside;
    if (idle > 0) warn.push(`${name(a)} blocks ${blocked} other parts while ${idle} free seat(s) would idle: keep it small, split it into parallel slices with a file or interface contract, or add prep parts that run meanwhile; if one owner is right, say why in soloReason`);
  }
  if (out.length === 1 && out[0].estMinutes > T && freeSeats > 1 && !solo(out[0])) warn.push(`${name(out[0])} runs alone for ${out[0].estMinutes} min while ${freeSeats - 1} free seat(s) would idle: split it or add prep parts; if one owner is right, say why in soloReason`);
  return warn;
}
// a part's critic verdict and notes for the report run, without the critic's seat (verdict-trust.mjs criticWords names it)
const verdictWords = (p) => {
  const c = p?.critic && typeof p.critic === 'object' ? p.critic : null;
  if (!c) return 'none';
  const fix = c.fix && typeof c.fix === 'object' ? `, closed by its fix (task ${c.fix.task} part ${c.fix.part ?? '?'})` : '';
  return `${c.verdict || 'no verdict'}${fix}${c.notes ? `: ${c.notes}` : ''}`;
};
// (report-run.mjs): the no-tools rule up front (with the stop's note on a retry), and after the parts what landed
// (landingFacts, from the landing items already in memory: peekQueue, no git), so a report run need not write git
// calls as text to find it. The text is run-prompt.mjs's reportPrompt.
function summaryPrompt(task, parts) {
  if (task.summary?.followup) return task.summary.followup;
  let items = []; try { items = peekQueue(ENV).items; } catch {}
  return RP.reportPrompt({
    preamble: task.preamble, taskText: task.text, noToolsLine: NO_TOOLS_LINE, stopped: stoppedNote(task.summary?.toolTextStops || 0),
    parts: parts.map((p) => ({ n: p.n, title: p.title, status: p.status, critic: verdictWords(p), branch: p.branch || null, report: readText(tdir(task.id, 'parts', String(p.n), 'result.md')) })),
    facts: landingFacts(task, parts, { items, now: clock() }),
  });
}

// ---------- create ----------
// A new task id (ID_RE): local-time.mjs taskIdStamp of at (now by default), YYYYMMDD-HHMM in the user's local time,
// then 4 random hex digits. Exported for tests/core/task-id-local.mjs.
export function newId(at = Date.now()) {
  return `${taskIdStamp(at)}-${crypto.randomBytes(3).toString('hex').slice(0, 4)}`;
}
// a time in a message: 'YYYY-MM-DD HH:MM' in the user's local time, then the zone's short name or 'local'
const localWords = (at) => `${localStamp(at)} ${zoneLabel(at)}`;
function newPart(n, spec, mode, cwd, rigor) {
  return {
    n, title: oneLine(spec.title).slice(0, 120) || `Part ${n}`, summary: cleanSummary(spec.summary), persona: spec.persona, prompt: String(spec.prompt || ''),   // the planner's plain line, null when none or not clean
    files: (spec.files || []).map(String).slice(0, 40), dependsOn: (spec.dependsOn || []).filter((d) => Number.isInteger(d) && d >= 1 && d < n),
    acceptance: (spec.acceptance || []).map(String).filter(Boolean).slice(0, 6), pinned: spec.pinned || null,
    // sizing and splitting (Fleet plans; null or false on Direct and Pair parts)
    kind: KINDS.includes(spec.kind) ? spec.kind : null, estMinutes: Number(spec.estMinutes) > 0 ? Math.round(Number(spec.estMinutes)) : null,
    flex: !!spec.flex, group: spec.group ? String(spec.group).slice(0, 60) : null, skipCritic: !!spec.skipCritic,
    soloReason: spec.soloReason ? oneLine(spec.soloReason).slice(0, 300) : null, chain: chainOf(spec.chain),   // a chain link's { id, link, of }
    preferPersona: PERSONAS.includes(spec.preferPersona) ? spec.preferPersona : null, modelHint: modelHintOf(spec.modelHint),   // per-part preferences
    inputs: (spec.inputs || []).filter((d) => Number.isInteger(d) && d >= 1 && d < n),
    status: 'queued', round: 1, maxRounds: ROUNDS[mode], owner: null, authors: [], attempts: [], errors: 0, criticErrors: 0,
    sessionId: null, sessionSeat: null, notes: null, followup: null, tokensUsed: 0, costUsd: 0, filesChanged: [], logTail: [],
    critic: null, waiting: '', cwd,
    ...seatBind.partFields(spec, mode),   // a fleet plan's pin binds (seatBind); the rest of a long part keeps its binding and exclusions
  };
}
// task.by: the sender's name as the request gives it, kept only when it is a plain name (letters, digits, . _ @ -, at
// most 40 characters), else null
const byName = (v) => { const s = typeof v === 'string' ? v.trim() : ''; return /^[A-Za-z0-9._@-]{1,40}$/.test(s) ? s : null; };
function createTask(body) {
  const b = body || {};
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!text) throw new HttpError(400, 'text is required');
  if (text.length > 20000) throw new HttpError(400, 'text is too long');
  const mode = MODES.includes(b.mode) ? b.mode : null;
  if (!mode) throw new HttpError(400, 'mode must be fleet, direct or pair');
  const strategy = strategyOverride(b);   // optional strategy override (solo, chain, pair, hybrid or fleet)
  if (strategy.error) throw new HttpError(400, strategy.error);
  const facts = seatFacts();
  let seat = b.seat ? String(b.seat) : null;
  if (seat && (!facts[seat] || seat === 'main')) throw new HttpError(400, `unknown seat ${seat}`);
  if (mode === 'direct' && !seat) throw new HttpError(400, 'direct mode needs a seat');
  if (seat) {
    const why = unavailable(seat, { ignoreInteractive: true });
    if (/disabled|not signed in|cap reached/.test(why)) throw new HttpError(400, `${seat}: ${why}`);
  }
  const persona = PERSONAS.includes(b.persona) ? b.persona : null;
  const cwd = resolveProject(b.project);
  const maxParts = Math.min(8, Math.max(1, Number.parseInt(b.maxParts, 10) || 6, planExactly(text) || 0));   // --parts below the brief's Plan count is raised to it
  const budgetTokens = budgetTokensOf(b);   // budget (max tokens) or budgetTokens
  const model = typeof b.model === 'string' && /^[a-z0-9.-]{2,40}$/i.test(b.model) ? b.model : null;
  const effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(b.effort) ? b.effort : null;
  const preamble = typeof b.preamble === 'string' && b.preamble.trim() ? b.preamble : null;   // kept verbatim, never trimmed
  if (preamble && preamble.length > 20000) throw new HttpError(400, 'preamble is too long');
  const id = newId();
  const now = new Date().toISOString();
  const task = {
    id, text, mode, seat, project: b.project || 'Home', cwd, maxParts, budgetTokens, model, effort, by: byName(b.by),
    status: mode === 'fleet' ? 'planning' : 'running', created: now, updated: now, tokensUsed: 0, costUsd: 0, error: null,
    messages: [{ from: 'owner', text, time: now }], planner: mode === 'fleet' ? { status: 'queued', errors: 0 } : null, summary: null,
  };
  if (preamble) task.preamble = preamble;
  task.actor = NY.normalizeBy(b.by).by;   // the normalized actor; task.by keeps the raw name (docs/api/needs-you.md)
  if (b.lane === 'timed') { task.lane = 'timed'; if (typeof b.laneJob === 'string' && /^[\w:.-]{1,80}$/.test(b.laneJob)) task.laneJob = b.laneJob; }   // a timed task's lane and job name, kept on the task as given
  task.allowModelHints = b.allowModelHints === true;   // parts' modelHint is used only when true
  if (strategy.value) task.strategyOverride = strategy.value;   // { mode, by }
  { const p = prio.parsePriority(b.priority); if (p.error) throw new HttpError(400, p.error); if (p.value) task.priority = p.value; }   // priority 1 means first
  if (mode === 'fleet') { const scope = repoScopeOf(text, cwd); if (scope) { task.repoScope = scope; task.messages.push({ from: 'hq', text: mainLine(scope), time: now }); } }   // a fleet request naming another registered repo: task.repoScope (plannerSystem's line) and one line for main
  // a fleet brief whose Plan section parses is the plan, through the planner's intake now, with no
  // planner run; one with a numbered list that does not parse is planned as before, with one plan-section event
  const sec = planSectionFor(task);
  if (sec.shaped?.refusal) throw new HttpError(400, sec.shaped.refusal);   // refused before the task folder exists
  if (sec.why) task.planSection = { used: false, why: sec.why };
  fs.mkdirSync(tdir(id), { recursive: true });
  if (task.repoScope) emitEvent({ type: 'repo-scope', level: 'info', seat: null, task: id, text: eventText(id, task.repoScope) });   // one info event once the task folder exists
  if (mode !== 'fleet') {
    const spec = { title: oneLine(text).slice(0, 80), persona: persona || 'engineer', prompt: text, acceptance: ['Does what the request asks, completely and correctly, with nothing broken along the way.'], pinned: seat };
    writeJson(tdir(id, 'plan.json'), { parts: [{ title: spec.title, persona: spec.persona, preferPersona: null, modelHint: null, prompt: spec.prompt, files: [], dependsOn: [], acceptance: spec.acceptance }] });
    savePart(id, newPart(1, spec, mode, cwd, task.rigor));
  }
  if (sec.shaped) {
    for (const e of sec.held) emitEvent(e);
    startPlan(task, sec.shaped, { from: 'hq', how: 'from the brief\'s Plan section, no planner run', planned: () => Object.assign(task, { planner: { status: 'done', skipped: true, why: 'the brief\'s Plan section is the plan', errors: 0 }, planSection: { used: true } }) });
  } else saveTask(task);
  if (mode !== 'fleet') emitEvent({ type: 'task-dispatched', level: 'info', seat, task: id, text: `Task ${id} dispatched (${mode}): 1 part${seat ? ` for ${seat}` : ''}` });
  if (sec.why) emitEvent({ type: 'plan-section', level: 'info', task: id, text: `Plan section not used, the planner plans this task: ${sec.why}` });
  if (!TASK_DONE.has(task.status)) ACTIVE.add(id);
  setImmediate(tick);
  return id;
}
// runtime/hq-config.json "planSection": { "on": false } keeps every fleet brief on the
// planner; missing or any other value means on. Read on each createTask, as worktree-pool.mjs poolConfig reads
// its block.
const planSectionOn = () => readJson(path.join(ENV, 'runtime', 'hq-config.json'))?.planSection?.on !== false;
// createTask's look at the brief's Plan section (plan-section.mjs parsePlanParts). -> { shaped, held, why }: shaped,
// the brief's parts through shapePlan (held: their steward-dropped events, emitted once the task folder exists); why,
// the plain reason a Plan section with a numbered list under it is not the plan ('' for a brief without one, a one-line
// "Plan exactly 1 part (tester, merge): ..." brief, or planSection.on false). Never throws: an intake that fails leaves
// the task to the planner, with the reason as why.
function planSectionFor(task) {
  const none = { shaped: null, held: [], why: '' };
  if (task.mode !== 'fleet' || !planSectionOn()) return none;
  const sec = parsePlanParts(task.text);
  if (!sec.parts) return { ...none, why: sec.section ? sec.why : '' };
  const held = [], mark = task.messages.length;
  let why = '';
  try {
    const shaped = shapePlan(task, sec.parts, { replan: (problems) => { why = `Partwise's plan check found a problem: ${problems[0]}`; return true; }, emit: (e) => held.push(e) });
    return { shaped, held, why };
  } catch (e) {   // the planner plans it
    task.messages.length = mark; delete task.strategy;
    return { ...none, why: `Partwise could not take it as the plan (${oneLine(e?.message || e).slice(0, 200)})` };
  }
}

// ---------- jobs ----------
// part: a work run's part, whose own start claim the run replaces (startRetry.liveOther)
function track(id, kind, n, seat, handle, onDone, part = null) {
  const key = `${id}/${kind}/${n}`;
  const job = { id, kind, n, seat, handle, tail: [], files: new Set(), savedAt: 0 };
  const live = startRetry.liveOther(JOBS, key, part);   // never over another live run of the key: it stays tracked, the new run never spawns
  if (live) { handle.kill(); startRetry.refuseStart({ key, live, seat, emitEvent }); return job; }
  JOBS.set(key, job);
  const drop = () => { if (JOBS.get(key) === job) JOBS.delete(key); };   // its own entry only
  // the done handler in a turn of its own, after the git commands it asks were read off the loop (endGit)
  const end = (r) => DS.endTurn(() => { drop(); try { onDone(job.paused ? { ...r, paused: job.paused } : r, job); } catch (e) { console.error(`Partwise dispatch: ${key} handler failed:`, e); } }, endGit(kind, id, n));
  handle.done.then((r) => end(r)).catch((e) => { drop(); console.error(`Partwise dispatch: ${key} handler failed:`, e); });
  return job;
}
// the git commands a run's done handler asks with this part as it is now (changedFiles and the evidence gate's
// commit count; onCriticDone's head and commit count), so dispatch-state.mjs reads them off the loop first; the handler
// asks them through gitqEnd. The gate's changed files and merge check too (CC.gateGit, the
// merge check's exit 1 a conflict), which the handler asks through DS.gitOnce; a critic's end also reads
// the part's branch in the product repos its files are in (land.mjs productHeadReads, onCriticDone's productHeads).
export function endGit(kind, id, n) {
  const p = kind === 'work' || kind === 'critic' ? loadPart(id, n) : null;
  if (kind === 'work') return p?.worktree ? [[p.worktree, ['diff', '--name-only', `${p.base}...HEAD`]], [p.worktree, ['status', '--porcelain']], [p.worktree, ['rev-list', '--count', `${p.base}..HEAD`]], ...CC.gateGit(loadTask(id), p, { attrs: unionAttrs(ENV) })] : [];
  const product = kind === 'critic' && p ? [...productHeadReads(ENV, p)] : [];
  if (!p?.branch) return product;
  return [p.repoRoot && [p.repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}^{commit}`]], p.worktree && [p.worktree, ['rev-parse', 'HEAD']], p.worktree && [p.worktree, ['rev-list', '--count', `${p.base}..HEAD`]], ...product].filter(Boolean);
}
// a run started through DS.later has its pid once its start turn came; the part, planner or summary records it then
const notePid = (id, n, field) => (pid) => { const p = loadPart(id, n); if (p && !p[field]) { p[field] = pid; savePart(id, p); } };
const noteStagePid = (id, stage) => (pid) => { const t = loadTask(id); if (t?.[stage]?.status === 'running' && !t[stage].pid) { t[stage].pid = pid; saveTask(t); } };
const onEventFor = (getJob, persist) => (ev, line) => {
  const job = getJob();
  if (!job) return;
  for (const f of (job.writes ||= VT.fileWrites()).see(ev)) job.files.add(f);   // verdict-trust.mjs: a file once its file tool call came back without an error (a user event, which has no log line), never at the call
  if (!line) return;
  job.tail.push(redactText(line));
  if (job.tail.length > TAIL) job.tail.shift();
  if (Date.now() - job.savedAt > 3000) { job.savedAt = Date.now(); try { persist(job); } catch {} }
};
function addUsage(task, owner, r) {
  const before = task.tokensUsed || 0;
  task.tokensUsed = (task.tokensUsed || 0) + (r.tokens?.work || 0);
  task.costUsd = Math.round(((task.costUsd || 0) + (r.costUsd || 0)) * 1e4) / 1e4;
  if (owner) { owner.tokensUsed = (owner.tokensUsed || 0) + (r.tokens?.work || 0); owner.costUsd = Math.round(((owner.costUsd || 0) + (r.costUsd || 0)) * 1e4) / 1e4; }
  overBudgetCrossed(task, before, flag);   // the run that pushes the task over its budget flags it once (budget.mjs)
}
const lastAttempt = (obj, kind) => [...(obj.attempts || [])].reverse().find((a) => a.kind === kind && !a.ended);
function endAttempt(obj, kind, outcome, r) {
  const a = lastAttempt(obj, kind);
  if (!a) return;
  Object.assign(a, { ended: new Date().toISOString(), outcome, tokens: r?.tokens?.work || 0 });
  // model: the one the run used (its init event), else the one it was started with; a different one
  // keeps the requested model beside it
  if (r?.model && a.model && r.model !== a.model) a.requestedModel = a.model;
  a.model = r?.model || a.model || null;
}

// A run that needs the user, else null. In order: blocked tool calls,
// auto mode giving up, the budget cap, a NEEDS YOU: line, a trailing question.
// source: permission_denials | auto_mode_unavailable | budget | marker | heuristic.
function needsInputOf(r) {
  const blocked = (r.denials || []).map((d) => ({ action: d.action, reason: d.reason || 'blocked by the permission check', tool: d.tool, input: d.input }));
  const text = r.text || '';
  const asked = askedQuestion(text);
  const marker = /^\s*\**NEEDS YOU\**\s*:/im.test(text);
  if (blocked.length) {
    const one = blocked.length === 1 ? `${blocked[0].action.replace(/^([^:]+): /, '$1 was blocked: ')}.` : `${blocked.length} actions were blocked: ${blocked.map((b) => b.action).join('; ')}.`;
    return { question: asked || `${one} Approve, deny, or answer.`, blocked, options: askedOptions(text), source: 'permission_denials' };
  }
  if (r.isError && /auto mode is unavailable|cannot determine the safety/i.test(`${text} ${r.stderr || ''}`)) return { question: 'Auto mode stopped working for this run. Retry?', blocked: [], options: [], source: 'auto_mode_unavailable' };
  if (r.subtype === 'error_max_budget_usd' || r.terminalReason === 'budget_exhausted') return { question: 'Budget cap hit. Continue with more?', blocked: [], options: [], source: 'budget' };
  if (r.isError || !asked) return null;
  return { question: asked, blocked: [], options: askedOptions(text), source: marker ? 'marker' : 'heuristic' };
}
const RETRY_SOURCES = new Set(['auto_mode_unavailable', 'budget', 'stopped']);
// Allow rules for the approved, blocked calls, passed as --allowedTools on the resumed run. Only
// exact, wildcard-free commands and single hosts; anything else relies on the approval message.
function allowRule(b) {
  const cmd = b.input?.command;
  if ((b.tool === 'Bash' || b.tool === 'PowerShell') && typeof cmd === 'string' && cmd.length < 1000 && !/[()*\r\n]/.test(cmd)) return `${b.tool}(${cmd})`;
  if (b.tool === 'WebFetch' && b.input?.url) { try { return `WebFetch(domain:${new URL(b.input.url).hostname})`; } catch {} }
  return null;
}
// ---------- auto-memory writes: skipped, never a question for the user ----------
// A blocked Write/Edit under a \memory\ folder or to a MEMORY.md, or a Bash/PowerShell line whose
// only path-like targets are such paths (heredoc bodies ignored).
const MEMORY_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const unquote = (p) => String(p || '').trim().replace(/^["']|["']$/g, '');
const isMemoryPath = (p) => /(^|[\\/])memory([\\/]|$)/i.test(unquote(p)) || /(^|[\\/])MEMORY\.md$/.test(unquote(p));
function memoryDenial(d) {
  const i = d?.input || {};
  if (MEMORY_TOOLS.has(d?.tool)) return isMemoryPath(i.file_path || i.notebook_path);
  if ((d?.tool === 'Bash' || d?.tool === 'PowerShell') && typeof i.command === 'string') {
    const line = i.command.replace(/<<-?\s*["']?(\w+)["']?[\s\S]*?\n\1\s*$/m, '');
    const paths = line.match(/"[^"]*[\\/][^"]*"|'[^']*[\\/][^']*'|\S*[\\/]\S*/g) || [];
    return paths.length > 0 && paths.every(isMemoryPath);
  }
  return false;
}
// { actions } when every blocked action of a run is a memory write, else null. Any other blocked
// action in the same run keeps the whole list going to the user as before.
function memorySkip(r) {
  const ds = r?.denials || [];
  return ds.length && ds.every(memoryDenial) ? { actions: ds.map((d) => d.action) } : null;
}
// The worker then stopped on a question about that memory write: HQ answers it (at most
// MAX_MEMORY_SKIPS times per part) and resumes the session, the way a reply from the user would.
// Any other question still goes to the user.
const MAX_MEMORY_SKIPS = 2;
const MEMORY_ANSWER = RP.MEMORY_ANSWER;   // the answer's text (run-prompt.mjs): skip that memory write, notes in the outputs folder
const answersMemoryQuestion = (part, ask, skip) => !!skip && !!ask && /memor(y|ies)|MEMORY\.md/i.test(ask.question || '') && (part.memorySkips || 0) < MAX_MEMORY_SKIPS;
function skipMemoryQuestion(task, part, seat, r) {
  const now = new Date().toISOString();
  endAttempt(part, 'work', 'memory write skipped', r);
  if (r.text) writeFile(tdir(task.id, 'parts', String(part.n), 'result.md'), r.text);
  part.sessionId = r.sessionId || part.sessionId;
  part.filesChanged = [...new Set([...(part.filesChanged || []), ...(r.files || []), ...changedFiles(part)])];
  part.memorySkips = (part.memorySkips || 0) + 1;
  part.followups = [...(part.followups || []), MEMORY_ANSWER];
  Object.assign(part, { status: 'queued', followup: MEMORY_ANSWER, notes: null, needsInput: null, errors: 0, waiting: 'resuming after a skipped memory write' });
  if (part.sessionSeat && !restingUntil(part.sessionSeat)) part.pinned = part.sessionSeat;
  task.messages.push({ from: 'hq', part: part.n, text: `Part ${part.n} asked about the skipped memory write; Partwise answered "skip that memory write and continue" and resumed it.`, time: now });
  savePart(task.id, part); saveTask(task);
  setImmediate(tick);
}

// lane: SHORT_LANE for a run the slot gate let through in the short-run slot (runJob), else null
async function startWork(task, part, seat, moved = null, lane = null) {
  const key = `${task.id}/work/${part.n}`;
  if (reviseLimit.fixOfTask(task)) await reviseLimit.fixWorktree(task, part, fixDeps);   // a fix item's part builds on the branch it fixes, never a new one
  if (isCodePart(task, part)) Object.assign(part, chainWorktree(part, (k) => loadPart(task.id, k)), longPart.splitWorktree(part, (k) => loadPart(task.id, k)));   // a code link continues the previous link's branch; so does a part split off another (long-part.mjs)
  if (isCodePart(task, part)) await ensureWorktree(task, part, part.worktree ? part.owner || seat : seat);
  // the part's port lease, HQ_PORTS=<a>-<b> in the worker's env (the worker env is copied from process.env at spawn);
  // the lease logic is in port-lease.mjs; a pool with no free run leaves the part without one (suites then take a free port)
  let lease = null;
  try { lease = await leasePorts(key); } catch (e) { emitEvent({ type: 'port-lease', level: 'warn', seat, task: task.id, part: part.n, text: `no HQ_PORTS lease for part ${part.n}: ${oneLine(e.message)}` }); }
  // the last await. A stop that came after the add (the brake, a pause, a cancel) ends the start here, as a stop
  // mid-add, before its session, prompt or run, and gives the lease back (see stoppedStart in start-retry's header)
  { const stop = startRetry.stoppedStart(part); if (stop) { if (lease) releaseLease(key).catch(() => {}); throw stop; } }
  qa.pinAtStart(task, part);   // a QA part records the commit it tests (pinnedHead, once; saved below)
  const resumed = !!(part.sessionId && part.sessionSeat === seat);
  if (!resumed) part.sessionId = crypto.randomUUID();
  part.sessionSeat = seat;
  const prompt = workerPrompt(task, part, { resumed, moved });
  const total = listParts(task.id).length;
  const pdir = tdir(task.id, 'parts', String(part.n));
  // a read-only part runs in its outputs folder, with no worktree and no branch (the guard's write fence and the land
  // gate keep it from changing the repo). A resumed session that did not begin read-only resumes where it began.
  const ro = RO.readOnlyOf(part, task).readOnly && !startRetry.worktreeReady(part) && (!resumed || !!part.readOnly);
  if (ro) part.readOnly = true;
  else if (part.readOnly) delete part.readOnly;
  writeFile(path.join(pdir, 'prompt.md'), `<!-- round ${part.round}, seat ${seat}${resumed ? ', resumed' : ''} -->\n${prompt}\n`);
  const { model, effort } = modelFor(task, seat, part, 'work');
  const handle = DS.later(() => withLeaseEnv(lease, () => runWorker({
    seat, prompt, system: workerSystem(task, part, seat, total), cwd: ro ? pdir : part.workdir || task.cwd, model, effort,
    resume: resumed ? part.sessionId : null, sessionId: resumed ? null : part.sessionId,
    outFile: path.join(pdir, 'out.jsonl'),
    maxTurns: longPart.turnsFor?.(part.estMinutes) ?? null,   // a turn ceiling from the part's estimate (long-part.mjs turnsFor); null: no --max-turns
    tag: `${task.id}/${part.n}`, gitSafeDir: part.worktree || null, allowedTools: part.allowedTools || [],
    role: part.kind === 'merge' ? 'steward' : 'work', task: task.id, part: part.n, worktree: part.worktree || null, outputs: pdir,
    onEvent: onEventFor(() => JOBS.get(key), (job) => { const p = loadPart(task.id, part.n); if (p && p.status === 'running') { p.logTail = job.tail.slice(); p.filesChanged = [...new Set([...(p.filesChanged || []), ...job.files])]; savePart(task.id, p); } }),
  })), { sessionId: part.sessionId, onPid: notePid(task.id, part.n, 'pid') });   // the spawn in a start turn of its own; its pid saved once it is known
  if (lease) part.ports = lease;
  Object.assign(part, { status: 'running', owner: seat, pid: handle.pid, waiting: '', seatWaitSince: null });
  if (!part.authors.includes(seat)) part.authors.push(seat);
  part.attempts.push({ kind: 'work', seat, round: part.round, started: new Date().toISOString(), resumed, model });
  savePart(task.id, part);
  emitEvent({ type: resumed ? 'part-resume' : 'part-start', level: 'info', seat, task: task.id, part: part.n, text: `Part ${part.n} ${resumed ? 'resumed from its session' : 'started'} on ${seat}: ${part.title}` });
  const run = track(task.id, 'work', part.n, seat, handle, (r, job) => onWorkDone(task.id, part.n, seat, r, job), part);
  if (lane === SHORT_LANE) run.lane = SHORT_LANE;   // the short-run slot, outside maxWorkers too
}
// whether the part holds a commit its critic has not judged: on its HQ worktree a commit past its base that
// is not the head its last critic judged (part.critic.head), or its branch in a product repo (land.mjs
// productHeadsOf) at a head its last critic did not judge (part.critic.productHeads);
// with no critic yet any such branch counts, so a product part's first run keeps today's path. A git read that fails
// counts as a commit (today's path). Asked only for a run an HQ stop ended, so a read endGit did not make runs here.
function committedForCritic(task, part, id) {
  try {
    const judged = part.critic && typeof part.critic === 'object' ? part.critic : {};
    if (part.worktree) {
      const raw = gitqEnd(part.worktree, ['rev-list', '--count', `${part.base}..HEAD`]);
      const past = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(past)) return true;
      if (past > 0 && gitqEnd(part.worktree, ['rev-parse', 'HEAD']) !== judged.head) return true;
    }
    const seen = Array.isArray(judged.productHeads) ? judged.productHeads : [];
    const unseen = (h) => !seen.some((x) => x?.repo === h.repo && x?.branch === h.branch && x?.head === h.head);
    return [...productHeadsOf(ENV, part, id, gitqEnd)].some(unseen);
  } catch { return true; }
}
function onWorkDone(id, n, seat, r, job) {
  releaseLease(`${id}/work/${n}`).catch(() => {});   // the run's HQ_PORTS lease goes back to the pool, whatever ended it
  const task = loadTask(id), part = loadPart(id, n);
  if (!task || !part) return;
  addUsage(task, part, r);
  part.pid = 0;
  if (job?.tail.length) part.logTail = job.tail.slice();
  if (task.status === 'cancelled' || part.status === 'cancelled') { endAttempt(part, 'work', 'cancelled', r); part.status = 'cancelled'; savePart(id, part); saveTask(task); return; }
  if (part.status === 'paused') { endAttempt(part, 'work', 'paused', r); savePart(id, part); saveTask(task); return; }   // pausePart, stopSeatRuns
  if (r.killed) { endAttempt(part, 'work', r.paused ? 'paused' : 'stopped', r); part.status = 'queued'; if (r.paused) part.waiting = r.paused; qa.keepSession(part, restingUntil); resumeSeat.markStop(part, { seat, why: r.paused, now: clock() }); savePart(id, part); saveTask(task); return; }   // a QA part HQ stopped resumes its session on the same seat
  // no result line, nothing on stderr, and not stopped by HQ: the process was killed from outside
  const cut = r.isError && !r.subtype && !r.text && !String(r.stderr || '').trim();
  if (!cut) part.stopped = 0;      // a run that ended on its own ends a series of stops
  if (r.limit) {
    const { words } = holdForLimit(seat, r, lastAttempt(part, 'work')?.model, `usage limit during Partwise task ${id} part ${n}`);
    emitEvent({ type: 'limit-hit', level: 'warn', seat, task: id, part: n, text: `${seat} hit the usage limit on part ${n}; ${words}, part re-queued` });
    endAttempt(part, 'work', 'usage limit', r);
    if (part.pinned === seat) part.pinned = null;
    Object.assign(part, { status: 'queued', waiting: `${seat} hit the usage limit (${words}); re-queued` });
    task.messages.push({ from: 'hq', text: `${seat} hit the usage limit on part ${n}; ${words}, part re-queued.`, time: new Date().toISOString() });
    savePart(id, part); saveTask(task); setImmediate(tick); return;
  }
  // blocked auto-memory writes, and nothing else: skip them instead of parking the part
  const skip = memorySkip(r);
  if (skip) {
    r = { ...r, denials: [] };
    task.messages.push({ from: 'hq', part: n, text: `memory write skipped on part ${n}: ${skip.actions.join('; ')} (headless runs cannot get approval for memory files).`, time: new Date().toISOString() });
  }
  const askOrSkip = (ask) => (answersMemoryQuestion(part, ask, skip) ? skipMemoryQuestion(task, part, seat, r) : askOwner(task, part, seat, r, ask));
  // a run that ended on a guard denial is re-queued once, then failed; never needs input
  // a part that had finished its work (commits past its base and a final report) gets { action: 'review' } and
  // takes the normal finish below (its critic); onGuardEnd already ended the attempt and wrote result.md
  const guardEnded = () => { const g = onGuardEnd({ task, part, seat, r, outFile: tdir(id, 'parts', String(n), 'out.jsonl'), flag, endAttempt, writeFile, committed }); if (g && g.action !== 'review') { savePart(id, part); saveTask(task); setImmediate(tick); } return g; };
  let guarded = null;
  if (r.isError && needsInputOf(r) && (guarded = guardEnded())?.action !== 'review') return guarded || askOrSkip(needsInputOf(r));
  // killed from outside while HQ kept running (an app restart): keep the session and resume it once
  // instead of retrying from scratch (audit B-03); a second stop goes to main
  if (cut && !guarded) {
    endAttempt(part, 'work', 'stopped without a result', r);
    if (stopPart(task, part, seat, 'the worker stopped without a result (app restart)', r)) return;
    task.messages.push({ from: 'hq', part: n, text: `Part ${n} stopped on ${seat} without a result (app restart); resuming its session there once.`, time: new Date().toISOString() });
    savePart(id, part); saveTask(task); setImmediate(tick); return;
  }
  if (r.isError && !guarded) {
    endAttempt(part, 'work', `error: ${oneLine(r.text || r.stderr).slice(0, 160)}`, r);
    part.errors = (part.errors || 0) + 1;
    // a run that ended on its turn ceiling keeps its session (sessionSeat stays), so the retry resumes it
    if (part.errors < 2) Object.assign(part, r.subtype === 'error_max_turns' ? { status: 'queued', waiting: 'reached its turn ceiling, resuming its session once' } : { status: 'queued', waiting: 'worker error, retrying once', sessionSeat: null });
    else {
      Object.assign(part, { status: 'failed', waiting: '' });
      flag(seat, 'high', `Partwise task ${id} part ${n} failed twice: ${part.title}`, oneLine(r.text || r.stderr).slice(0, 300));
      emitEvent({ type: 'part-end', level: 'warn', seat, task: id, part: n, text: `Part ${n} failed on ${seat} (worker error twice): ${part.title}` });
    }
    savePart(id, part); saveTask(task); setImmediate(tick); return;
  }
  const ask = guarded ? null : needsInputOf(r);
  if (ask && (guarded = guardEnded())?.action !== 'review') return guarded || askOrSkip(ask);
  // inbox.mjs hqStopOf: a run that ended itself after an HQ stop asked it to
  // (the scheduler lanes, a maintenance window: an end request by hq, action requeue, made during this run) before it
  // committed anything was stopped by HQ, not finished: it re-queues with its session, worktree and outputs kept, as
  // endTick's enforced stop does (outcome stopped, so the 15 min restop window keeps the lanes and priority off it), and
  // no critic round is used. Only a part a critic judges: one that skips its critic keeps today's path
  const judgedPart = !part.skipCritic;
  const hqStop = guarded || !judgedPart ? null : hqStopOf(part, { env: ENV, id, n });
  if (hqStop && !committedForCritic(task, part, id)) {
    endAttempt(part, 'work', 'stopped', r);
    part.sessionId = r.sessionId || part.sessionId;
    part.filesChanged = [...new Set([...(part.filesChanged || []), ...r.files, ...changedFiles(part)])];
    const why = `stopped by Partwise: ${oneLine(hqStop.reason) || 'end requested'}; it ended itself before committing anything, so it is re-queued with its session kept and no critic round is used`;
    Object.assign(part, { status: 'queued', waiting: why.slice(0, 300), endRequested: null, endEnforced: { at: new Date().toISOString(), by: hqStop.by || 'hq', reason: hqStop.reason || '', action: 'requeue', requestedAt: hqStop.at, handoff: 'run', ended: 'itself' } });
    qa.keepSession(part, restingUntil);
    resumeSeat.markStop(part, { seat, why, now: clock() });
    task.messages.push({ from: 'hq', part: n, text: `Part ${n} ended itself on ${seat} after Partwise asked it to hand off (${oneLine(hqStop.reason).slice(0, 200) || 'end requested'}) and before it committed anything: re-queued with its session kept; no critic round used (round ${part.round} of ${part.maxRounds}).`, time: new Date().toISOString() });
    savePart(id, part); saveTask(task);
    try { fs.rmSync(tdir(id, 'parts', String(n), END_FILE), { force: true }); } catch {}   // the request's sidecar, as endTick's stop clears it
    setImmediate(tick); return;
  }
  if (!guarded) {
    endAttempt(part, 'work', 'finished', r);
    writeFile(tdir(id, 'parts', String(n), 'result.md'), r.text || '(the worker returned no text)');
    part.guardNote = null;   // a note from an earlier guard-ended run is stale once a run finishes normally
  }
  try { qa.appendFollowup(part, tdir(id, 'parts', String(n), 'result.md'), id); } catch (e) { console.error(`Partwise dispatch: QA follow-up line for ${id} part ${n} failed:`, e.message); }   // merges after the pinned commit, one line
  part.sessionId = r.sessionId || part.sessionId;
  part.filesChanged = [...new Set([...(part.filesChanged || []), ...r.files, ...changedFiles(part)])];
  const now = new Date().toISOString();
  if (task.mode !== 'fleet') task.messages.push({ from: seat, text: clip(r.text, 4000), time: now });
  // critic-class.mjs evidenceGate: an HQ-repo code part needs a commit past its base and its suites' counts before its
  // critic; missing, it resumes its own session once in the round (no critic round used), then goes to the full critic.
  // skipCritic parts and parts in other repos keep today's path (null).
  // with a commit, also a clean merge into main, counts for the suites of files beyond its plan, no failing
  // count, and no SECURITY suite changed without a grant named (the files and the merge check read in its worktree,
  // off the loop by endGit first: DS.gitOnce answers from that read)
  const gate = CC.evidenceGate(task, part, { seat, report: () => readText(tdir(id, 'parts', String(n), 'result.md')) || '', commits: () => gitqEnd(part.worktree, ['rev-list', '--count', `${part.base}..HEAD`]), site: () => false, changed: () => CC.changedFiles(part, { once: DS.gitOnce }), conflicts: () => CC.mergeConflicts(part, { attrs: unionAttrs(ENV), once: DS.gitOnce }), exempt: !!part.skipCritic });
  if (gate) { Object.assign(part, gate.patch); if (gate.thread) task.messages.push({ from: 'hq', part: n, text: gate.thread, time: now }); }
  if (gate?.resume) { savePart(id, part); saveTask(task); setImmediate(tick); return; }
  if (part.skipCritic) Object.assign(part, { status: 'done', notes: null, followup: null, waiting: '' });   // a shard of a split job is judged through its merge part, not on its own
  else Object.assign(part, { status: 'reviewing', notes: null, followup: null, waiting: '' });
  if (part.status === 'done') emitEvent({ type: 'part-end', level: 'info', seat, task: id, part: n, text: `Part ${n} done on ${seat} (a slice, judged with its merge part): ${part.title}` });
  savePart(id, part); saveTask(task);
  setImmediate(tick);
}

// The part stops as needs_input until the user replies (POST /api/tasks/:id/reply).
function askOwner(task, part, seat, r, ask) {
  const now = new Date().toISOString();
  endAttempt(part, 'work', `asked the user (${ask.source})`, r);
  if (r.text) writeFile(tdir(task.id, 'parts', String(part.n), 'result.md'), r.text);
  part.sessionId = r.sessionId || part.sessionId;
  part.filesChanged = [...new Set([...(part.filesChanged || []), ...(r.files || []), ...changedFiles(part)])];
  Object.assign(part, { status: NEEDS_INPUT, needsInput: { ...ask, asked: now, seat, sessionId: part.sessionId }, followup: null, waiting: 'waiting for the user' });
  task.needsInput = true;
  task.messages.push({ from: seat, kind: 'question', part: part.n, text: ask.question, blocked: ask.blocked.map((b) => ({ action: b.action, reason: b.reason })), options: ask.options, source: ask.source, report: clip(r.text, 4000), time: now });
  savePart(task.id, part); saveTask(task);
  setImmediate(tick);
}
// A run cut off without a result (an HQ restart, or the worker exiting while HQ kept running: an app
// restart) resumes its own session once, pinned to the same seat, with its earlier results. A second
// stop in a row goes to main: a question in the thread and the inbox, a high part-stopped-twice event,
// and the part does not run again on its own. True when it went to main (saved), false
// when it is queued to resume (the caller saves).
function stopPart(task, part, seat, why, r = {}) {
  part.stopped = (part.stopped || 0) + 1;
  if (part.stopped < 2) {
    Object.assign(part, { status: 'queued', pid: 0, waiting: `resuming its session once after ${why}` });
    if (part.sessionSeat) part.pinned = part.sessionSeat;
    return false;
  }
  appendEvent({ type: 'part-stopped-twice', level: 'high', seat, task: task.id, part: part.n, text: `Partwise task ${task.id} part ${part.n} was stopped twice in a row (last: ${why}); main must look` });
  askOwner(task, part, seat, r, { question: `Part ${part.n} was stopped twice in a row (last: ${why}). Main must look before it runs again: resume it from its session on ${seat}, or dismiss it?`, blocked: [], options: [], source: 'stopped' });
  return true;
}

// lane: SHORT_LANE for a critic the slot gate let through in the short-run slot (runJob), else null
function startCritic(task, part, seat, lane = null) {
  const key = `${task.id}/critic/${part.n}`;
  Object.assign(part, CC.classify(task, part));   // part.criticClass and criticClassWhy from git diff --numstat base...HEAD, at each critic start
  const { model, effort } = modelFor(task, seat, part, 'critic');
  const opts = {
    seat, prompt: criticPrompt(task, part), system: CRITIC_SYSTEM, cwd: part.workdir || task.cwd, model, effort,
    sessionId: crypto.randomUUID(), jsonSchema: verdictSchema(), disallowedTools: 'Edit Write NotebookEdit',
    outFile: tdir(task.id, 'critic', `${part.n}.out.jsonl`), tag: `${task.id}/${part.n}/critic`, gitSafeDir: part.worktree || null,
    role: 'critic', task: task.id, part: part.n, worktree: part.worktree || null, outputs: criticFolders(task, part.n).outputs,
    onEvent: onEventFor(() => JOBS.get(key), () => {}),
    ...CC.runOptions(part),   // a diff-only critic gets tools Bash, the git diff, show and log prefixes, and no edit tool or suite runner; full: none
  };
  const handle = DS.later(() => runWorker(opts), { sessionId: opts.sessionId, onPid: notePid(task.id, part.n, 'criticPid') });   // the spawn in a start turn of its own
  Object.assign(part, { criticSeat: seat, criticPid: handle.pid, waiting: '' });
  part.attempts.push({ kind: 'critic', seat, round: part.round, started: new Date().toISOString(), model });
  savePart(task.id, part);
  const run = track(task.id, 'critic', part.n, seat, handle, (r) => onCriticDone(task.id, part.n, seat, r));
  if (lane === SHORT_LANE) run.lane = SHORT_LANE;   // outside the critic allowance (liveCritics leaves it out)
}
// critic-verdict.mjs's SCHEMA once it loads, else SCHEMA_VERDICT
const verdictSchema = () => (VERDICT?.SCHEMA && typeof VERDICT.SCHEMA === 'object' ? VERDICT.SCHEMA : SCHEMA_VERDICT);
function parseVerdict(r) {
  let v = r.structured;
  if (!v) { const m = String(r.text || '').match(/\{[\s\S]*"verdict"[\s\S]*\}/); if (m) { try { v = JSON.parse(m[0]); } catch {} } }
  if (!v || !['PASS', 'REVISE', 'FAIL'].includes(String(v.verdict).toUpperCase())) return null;
  const ev = Array.isArray(v.evidence) ? v.evidence.join('; ') : v.evidence;   // a REVISE's evidence (part 2's schema), '' when absent
  return { verdict: String(v.verdict).toUpperCase(), notes: oneLine(v.notes).slice(0, 1500), evidence: typeof ev === 'string' ? oneLine(ev).slice(0, 1500) : '' };
}
// critic-verdict.mjs judge(v, { task, part }) may change a verdict (a format-only REVISE kept as notes sets
// demoted); while that module is missing, throws or answers without a verdict, the parsed verdict stands
function judgeVerdict(v, task, part) {
  if (!v || typeof VERDICT?.judge !== 'function') return v;
  try { const j = VERDICT.judge(v, { task, part }); return j && ['PASS', 'REVISE', 'FAIL'].includes(j.verdict) ? j : v; }
  catch (e) { console.error('Partwise dispatch: critic-verdict.mjs judge failed:', e.message); return v; }
}
function onCriticDone(id, n, seat, r) {
  const task = loadTask(id), part = loadPart(id, n);
  if (!task || !part) return;
  addUsage(task, part, r);
  part.criticPid = 0;
  if (task.status === 'cancelled' || part.status === 'cancelled') { endAttempt(part, 'critic', 'cancelled', r); savePart(id, part); saveTask(task); return; }
  if (part.status === 'paused') { endAttempt(part, 'critic', 'paused', r); savePart(id, part); saveTask(task); return; }
  { const end = CC.diffEnded(part, seat, r); if (end) { endAttempt(part, 'critic', end.outcome, r); Object.assign(part, end.patch); task.messages.push({ from: 'hq', part: n, text: end.thread, time: new Date().toISOString() }); savePart(id, part); saveTask(task); setImmediate(tick); return; } }   // tick stopped a diff-only critic at its 10-minute end; this round's retry is the full critic
  if (r.killed) { endAttempt(part, 'critic', r.paused ? 'paused' : 'stopped', r); if (r.paused) part.waiting = r.paused; savePart(id, part); saveTask(task); return; }
  if (r.limit) {
    const { words } = holdForLimit(seat, r, lastAttempt(part, 'critic')?.model, `usage limit while judging Partwise task ${id} part ${n}`);
    emitEvent({ type: 'limit-hit', level: 'warn', seat, task: id, part: n, text: `critic ${seat} hit the usage limit on part ${n}; ${words}, critic re-queued` });
    endAttempt(part, 'critic', 'usage limit', r);
    part.waiting = `critic ${seat} hit the usage limit (${words}); re-queued`;
    savePart(id, part); saveTask(task); return;
  }
  const v = r.isError ? null : judgeVerdict(parseVerdict(r), task, part);   // part 2's judge once critic-verdict.mjs loads, else the parsed verdict
  if (!v) {
    endAttempt(part, 'critic', 'no verdict', r);
    part.criticErrors = (part.criticErrors || 0) + 1;   // every run with no verdict, across rounds; the marks below count this review's runs alone
    // (the block above noVerdictHold): a part never ends done without a verdict. It stays reviewing, with
    // no part-end event, no ETA line and nothing counted against the worker: the second run of this review with no
    // verdict asks for a third critic on another seat (the pick in runJob leaves the failed seats out), the third is
    // main's hand check
    const runs = noVerdictRuns(part);
    if (runs.length >= 2) {
      const had = runs.length > 2 && part.noVerdict && typeof part.noVerdict === 'object' ? part.noVerdict : null;   // the second run starts the record (and its 30 minutes) anew
      part.noVerdict = { ...(had || { since: new Date(clock()).toISOString() }), seats: [...new Set(runs.map((a) => a.seat).filter(Boolean))] };
      const thread = (text) => task.messages.push({ from: 'hq', part: n, text, time: new Date().toISOString() });
      if (runs.length >= 3) handCheck(task, part, `${runs.length} critic runs gave no verdict (on ${part.noVerdict.seats.join(', ')})`, thread);
      else { part.waiting = NO_VERDICT_THIRD; thread(`Part ${n}: 2 critic runs gave no verdict (on ${part.noVerdict.seats.join(', ')}). It stays in review, round ${part.round}: a third critic on another seat judges it, and nothing is counted against the worker.`); }
    }
    savePart(id, part); saveTask(task); setImmediate(tick); return;
  }
  endAttempt(part, 'critic', v.verdict, r);
  const third = noVerdictSeats(part).length ? ', the third critic after 2 gave no verdict' : '';   // the critic's thread line below says so
  delete part.noVerdict;   // a verdict ends the review, whichever critic gave it
  const productHeads = productHeadsOf(ENV, part, id, gitqEnd);   // [{ repo, branch, head }], never throws
  const entry = { round: part.round, verdict: v.verdict, notes: v.notes, class: part.criticClass || 'full', ...(v.evidence ? { evidence: v.evidence } : {}), ...(v.demoted ? { demoted: v.demoted } : {}), seat, time: new Date().toISOString(), head: part.branch ? [part.repoRoot && gitqEnd(part.repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${part.branch}^{commit}`]), part.worktree && gitqEnd(part.worktree, ['rev-parse', 'HEAD'])].find((h) => /^[0-9a-f]{40}$/.test(h || '')) || null : null, ...(productHeads.length ? { productHeads } : {}) };   // the tip of part.branch it judged (the land gate, critic-verdict.mjs criticGate, lands only a PASS at the item's exact head); the critic's class, and its evidence and demoted when set; productHeads, the tips of that branch in the product repos the part's files are in (the gate matches a product item's exact head)
  const cfile = tdir(id, 'critic', `${n}.json`);
  writeJson(cfile, [...(readJson(cfile, []) || []), entry]);
  part.critic = entry;
  task.messages.push({ from: seat, text: `Critic on part ${n} (round ${part.round}, ${CC.classWords(part)}${third}): ${v.verdict}. ${v.demoted ? 'The REVISE was kept as notes: ' : ''}${v.notes}`, time: entry.time });   // the class; a REVISE part 2's judge demoted: the third critic says so
  if (v.verdict === 'PASS') {
    part.status = 'done';
    reviseLimit.onFixPass({ task, part, entry, deps: fixDeps });   // a fix item's PASS closes the part it fixes
    if (part.branch && gitqEnd(part.worktree, ['rev-list', '--count', `${part.base}..HEAD`]) !== '0') {
      say(part.owner, 'steward', `ready: ${path.basename(part.repoRoot)} ${part.branch} - ${part.title} (Partwise task ${id} part ${n}); critic PASS by ${seat}; worktree ${part.worktree}`);
    }
  } else if (v.verdict === 'REVISE' && part.round < part.maxRounds) {
    Object.assign(part, { status: 'queued', round: part.round + 1, notes: v.notes, waiting: 'revising after critic notes', guardNote: null });   // the re-run's critic gets no stale guard note; fix round: the retry prompt puts part.critic's evidence line under these notes (criticNotes)
  } else if (v.verdict === 'REVISE') {
    part.status = reviseLimit.STATUS;   // not done, so the task stays open; one fix item on the same branch (a fix's own REVISE goes to main)
    part.waiting = 'critic still wants changes after the last round';
    reviseLimit.onReviseLimit({ task, part, entry, deps: fixDeps });
  } else {
    part.status = 'failed';
    flag(seat, 'high', `Partwise task ${id} part ${n} FAILED review: ${part.title}`, v.notes);
  }
  if (PART_DONE.has(part.status)) emitEvent({ type: 'part-end', level: part.status === 'failed' ? 'warn' : 'info', seat: part.owner || null, task: id, part: n, text: `Part ${n} ${part.status} on ${part.owner || '-'} (critic ${v.verdict} by ${seat}): ${part.title}` });
  savePart(id, part); saveTask(task);
  setImmediate(tick);
}

function startPlanner(task, seat) {
  const key = `${task.id}/planner/0`;
  const { model, effort } = modelFor(task, seat, null, 'planner');
  const prompt = plannerPrompt(task);
  writeFile(tdir(task.id, 'planner', 'prompt.md'), prompt + '\n');
  const opts = {
    seat, prompt, system: plannerSystem(task), cwd: task.cwd, model, effort, sessionId: crypto.randomUUID(),
    jsonSchema: SCHEMA_PLAN(task.maxParts), tools: 'Read,Glob,Grep',
    outFile: tdir(task.id, 'planner', 'out.jsonl'), tag: `${task.id}/planner`,
    role: 'planner', task: task.id, part: null, worktree: null, outputs: tdir(task.id),
    onEvent: onEventFor(() => JOBS.get(key), (job) => { const t = loadTask(task.id); if (t?.planner) { t.planner.logTail = job.tail.slice(); saveTask(t); } }),
  };
  const handle = DS.later(() => runWorker(opts), { sessionId: opts.sessionId, onPid: noteStagePid(task.id, 'planner') });   // the spawn in a start turn of its own
  task.planner = { ...task.planner, status: 'running', seat, pid: handle.pid, waiting: '', started: new Date().toISOString() };
  saveTask(task);
  track(task.id, 'planner', 0, seat, handle, (r) => onPlannerDone(task.id, seat, r));
}
function onPlannerDone(id, seat, r) {
  const task = loadTask(id);
  if (!task) return;
  addUsage(task, task.planner, r);
  task.planner.pid = 0;
  if (task.status === 'cancelled') { task.planner.status = 'cancelled'; saveTask(task); return; }
  if (r.killed) { task.planner.status = 'queued'; if (r.paused) task.planner.waiting = r.paused; saveTask(task); return; }
  if (r.limit) {
    const { words } = holdForLimit(seat, r, null, `usage limit while planning Partwise task ${id}`);
    emitEvent({ type: 'limit-hit', level: 'warn', seat, task: id, text: `${seat} hit the usage limit while planning; ${words}, planner re-queued` });
    Object.assign(task.planner, { status: 'queued', waiting: `${seat} hit the usage limit (${words})` });
    saveTask(task); return;
  }
  let plan = r.structured;
  if (!plan && r.text) { const m = r.text.match(/\{[\s\S]*"parts"[\s\S]*\}/); if (m) { try { plan = JSON.parse(m[0]); } catch {} } }
  const specs = Array.isArray(plan?.parts) ? plan.parts.filter((p) => p && p.prompt).slice(0, task.maxParts) : [];
  if (r.isError || !specs.length) {
    task.planner.errors = (task.planner.errors || 0) + 1;
    if (task.planner.errors < 2) Object.assign(task.planner, { status: 'queued', waiting: 'planner gave no usable plan, retrying' });
    else {
      Object.assign(task.planner, { status: 'failed' });
      Object.assign(task, { status: 'failed', error: 'the planner gave no usable plan twice' });
      ACTIVE.delete(id);
      flag(seat, 'medium', `Partwise task ${id}: planner failed`, oneLine(r.text || r.stderr).slice(0, 300));
    }
    saveTask(task); closeItems(task); return;
  }
  const now = new Date().toISOString();
  // the plan intake both plan paths share (shapePlan, startPlan); one re-plan when the plan is lopsided or has a
  // part that is too big to shard
  const before = { n: task.messages.length, strategy: task.strategy };
  const shaped = shapePlan(task, specs, { replan: (problems, warnings) => !(task.planner.replans >= 1) && sendBack(task, plan, problems, warnings, 're-planning: the plan was uneven', now) });
  if (!shaped) return;
  // long-part.mjs capPlan's refusal is a plan problem: the one re-plan with it as feedback; refused again, the
  // task fails with it as its error. The thread and task.strategy go back to how they were before this plan's strategy.
  if (shaped.refusal) {
    task.messages.length = before.n;
    if (before.strategy === undefined) delete task.strategy; else task.strategy = before.strategy;
    if (!(task.planner.replans >= 1)) { sendBack(task, plan, [shaped.refusal], [], 're-planning: the plan was refused', now); return; }
    Object.assign(task.planner, { status: 'failed' });
    Object.assign(task, { status: 'failed', error: shaped.refusal });
    ACTIVE.delete(id);
    flag(seat, 'medium', `Partwise task ${id}: plan refused`, shaped.refusal);
    saveTask(task); closeItems(task); return;
  }
  startPlan(task, shaped, { from: seat, how: `planned by ${seat}`, plan, now, planned: () => {
    writeFile(tdir(id, 'planner', 'result.md'), JSON.stringify(plan, null, 2) + '\n');
    Object.assign(task.planner, { status: 'done', sessionId: r.sessionId, waiting: '' });
  } });
}
// One re-plan: the plan goes back to its planner with the problems as feedback (planner/rejected-<n>.json, one thread line).
function sendBack(task, plan, problems, warnings, waiting, now) {
  writeFile(tdir(task.id, 'planner', `rejected-${(task.planner.replans || 0) + 1}.json`), JSON.stringify({ plan, problems }, null, 2) + '\n');
  Object.assign(task.planner, { status: 'queued', replans: (task.planner.replans || 0) + 1, feedback: [...problems, ...warnings], waiting });
  task.messages.push({ from: 'hq', text: `Plan sent back once: ${problems.join('; ')}.`, time: now });
  saveTask(task); setImmediate(tick);
  return true;
}
// The plan intake both paths share, a planner's plan (onPlannerDone) and the parts of
// the brief's Plan section (createTask, planSectionFor). shapePlan: checkPlan; then, with no re-plan due (replan(problems,
// warnings) returns true once it sent the plan back), the steward drop, the strategy and long-part.mjs capPlan. It
// writes no file; emit takes the steward-dropped events. -> { checked, owned, specs, warnings, refusal }, or null when
// the plan went back.
function shapePlan(task, specs, { replan = () => false, emit = emitEvent } = {}) {
  const exactly = planExactly(task.text);
  const checked = checkPlan(specs, { cwd: task.cwd, freeSeats: freeSlots(), strategy: task.strategyOverride?.mode || task.strategy?.mode || null, exactly });   // a "Plan exactly N parts" brief is never sharded or chained
  if (checked.problems.length && replan(checked.problems, checked.warnings)) return null;
  // no release steward part: the lander lands every part (flow/steward-drop.mjs dropOwnedStewards); one plan fix and
  // one steward-dropped event per part dropped
  const owned = dropOwnedStewards(checked.specs, { taskId: task.id });
  for (const d of owned.dropped) { checked.fixes.push(d.line); emit({ type: 'steward-dropped', level: 'info', seat: null, task: task.id, part: d.n, text: d.line }); }
  // the chosen strategy reshapes the plan (task.strategy, a "Strategy:" line); never throws, falls back to Fleet
  // after the strategy (Solo and Hybrid merge builder parts into one), no part above 60 min: a longer one becomes
  // a chain of links of at most 60 min (never with a brief's "Plan exactly N parts")
  // capPlan's warnings (string[], missing means []) and refusal (string or null, missing means null)
  const capped = longPart.capPlan(planWithStrategy(task, owned.specs), { T: targetMin(), exactly, chainLinks, text: task.text });
  checked.fixes.push(...capped.fixes);
  return { checked, owned, specs: capped.specs, warnings: Array.isArray(capped.warnings) ? capped.warnings : [], refusal: capped.refusal || null };
}
// startPlan: the parts and plan.json, the task running, the thread lines ("Plan:" from the planner seat, or from hq for
// the brief's Plan section) and one task-dispatched event ("<n> part(s), <how>"). plan: the planner's plan, for the plain
// summary (null for the brief's Plan section, so task.summaryLine stays null). planned: the path's own record, made
// after the parts are saved (the planner's result.md and task.planner).
function startPlan(task, shaped, { from, how, plan = null, now = new Date().toISOString(), planned = () => {} }) {
  const id = task.id, { checked, owned } = shaped;
  const parts = shaped.specs.map((s, i) => newPart(i + 1, { ...s, acceptance: s.acceptance?.length ? s.acceptance : ['Does what the part asks, completely and correctly.'] }, 'fleet', task.cwd, task.rigor));
  checked.fixes.push(...holds.normalizePlan(parts, task.cwd));   // broad, big and core claims hold nothing across tasks (part.nonHolding)
  task.summaryLine = cleanSummary(plan?.summary);   // the task's plain line (task.summary is the report run); null when none or not clean
  const notes = typeof plan?.notes === 'string' ? oneLine(plan.notes).slice(0, 1500).trim() : '';   // the planner's notes for main (the work another repo needs), one line of at most 1500 characters
  writeJson(tdir(id, 'plan.json'), { summary: task.summaryLine, ...(notes ? { notes } : {}), parts: parts.map((p) => ({ title: p.title, summary: p.summary, persona: p.persona, kind: p.kind, estMinutes: p.estMinutes, flex: p.flex, group: p.group, preferPersona: p.preferPersona || null, modelHint: p.modelHint || null, ...(p.soloReason ? { soloReason: p.soloReason } : {}), prompt: p.prompt, files: p.files, dependsOn: p.dependsOn, inputs: p.inputs, acceptance: p.acceptance })), fixes: checked.fixes, problems: [...checked.problems, ...checked.warnings.map((w) => `warning: ${w}`)] });   // notes only when the plan has them
  for (const p of parts) savePart(id, p);
  planned();
  task.status = 'running';
  task.messages.push({ from, text: `Plan: ${parts.length} part(s). ${parts.map((p) => `${p.n}. ${p.title} [${p.persona}${p.flex ? ', flex' : ''}, ${p.estMinutes} min]${p.dependsOn.length ? ` after ${p.dependsOn.join(',')}` : ''}`).join(' ')}`, time: now });
  if (notes) task.messages.push({ from: 'hq', text: NOTES_PREFIX + notes, time: now });   // one line for main with the plan's notes
  if (checked.fixes.length) task.messages.push({ from: 'hq', text: `Plan adjusted: ${checked.fixes.join('; ')}.`, time: now });
  if (checked.problems.length) task.messages.push({ from: 'hq', text: `Still uneven after one re-plan, running it anyway: ${checked.problems.join('; ')}.`, time: now });
  if (checked.warnings.length) task.messages.push({ from: 'hq', text: `Plan warning, running it anyway: ${checked.warnings.join('; ')}.`, time: now });
  if (shaped.warnings.length) task.messages.push({ from: 'hq', text: `Plan warning, running it anyway: ${shaped.warnings.join('; ')}.`, time: now });   // capPlan's size warnings
  if (!parts.length) {   // every part was a dropped steward part: nothing is left to run, so the task ends here and says why
    Object.assign(task, { status: 'cancelled', finalStatus: 'cancelled', error: owned.note || 'no part is left to run' });
    task.messages.push({ from: 'hq', text: task.error, time: now });
    writeFile(tdir(id, 'report.md'), `${task.error}\n`);
    ACTIVE.delete(id);
  }
  saveTask(task);
  closeItems(task);
  if (shaped.warnings.length) emitEvent({ type: 'plan-size', level: 'warn', seat: null, task: id, text: `Task ${id}: plan warning, running it anyway: ${shaped.warnings.join('; ')}` });
  emitEvent({ type: 'task-dispatched', level: 'info', seat: task.seat || null, task: id, text: `Task ${id} dispatched: ${parts.length} part(s), ${how}` });
  setImmediate(tick);
}

function startSummary(task, seat) {
  const key = `${task.id}/summary/0`;
  const parts = listParts(task.id);
  const { model, effort } = modelFor(task, seat, null, 'report');
  const resumed = !!(task.summary.followup && task.summary.sessionId && task.summary.seat === seat);
  const prompt = resumed ? task.summary.followup : task.summary.followup
    ? RP.reportFollowupPrompt({ earlier: readText(tdir(task.id, 'report.md')), followup: task.summary.followup })
    : summaryPrompt(task, parts);
  writeFile(tdir(task.id, 'summary', 'prompt.md'), prompt + '\n');
  const opts = {
    seat, prompt, system: RP.reportSystem({ followup: !!task.summary.followup, noToolsSystem: NO_TOOLS_SYSTEM }),   // the report run's no-tools line, after the headless rules
    cwd: task.cwd, model, effort, resume: resumed ? task.summary.sessionId : null, sessionId: resumed ? null : crypto.randomUUID(),
    tools: task.summary.followup ? 'Read,Glob,Grep' : '',
    stopOnToolText: !task.summary.followup,   // a report run (no tools) whose calls written as text run away is stopped (runner.mjs)
    outFile: tdir(task.id, 'summary', 'out.jsonl'), tag: `${task.id}/summary`,
    role: 'report', task: task.id, part: null, worktree: null, outputs: tdir(task.id),
    onEvent: onEventFor(() => JOBS.get(key), () => {}),
  };
  const handle = DS.later(() => runWorker(opts), { sessionId: opts.resume || opts.sessionId, onPid: noteStagePid(task.id, 'summary') });   // the spawn in a start turn of its own
  task.summary = { ...task.summary, status: 'running', seat, pid: handle.pid, waiting: '', started: new Date().toISOString() };
  saveTask(task);
  track(task.id, 'summary', 0, seat, handle, (r) => onSummaryDone(task.id, seat, r));
}
function mechanicalReport(task, parts) {
  const lines = [`# Partwise task ${task.id} (${task.mode})`, '', `Request: ${oneLine(task.text).slice(0, 500)}`, ''];
  for (const p of parts) {
    const res = readText(tdir(task.id, 'parts', String(p.n), 'result.md'));
    lines.push(`## Part ${p.n}: ${p.title}`, `Owner: ${p.owner || '-'} | status: ${p.status} | critic: ${VT.criticWords(p)}${p.branch ? ` | branch ${p.branch} (worktree ${p.worktree})` : ''}`);   // whose verdict it is (verdict-trust.mjs)
    if (p.critic?.notes) lines.push(`Critic notes: ${p.critic.notes}`);
    if (p.waiting) lines.push(`Note: ${p.waiting}`);
    lines.push('', res ? clip(res, 6000) : '(no result)', '');
  }
  lines.push(`Tokens used: ${task.tokensUsed || 0}${task.costUsd ? ` (API-equivalent cost about $${task.costUsd})` : ''}`);
  return lines.join('\n') + '\n';
}
function finalStatus(parts) { return parts.some((p) => p.status === 'done') ? 'done' : parts.every((p) => p.status === 'cancelled') ? 'cancelled' : 'failed'; }
// A report run has no tools (startSummary: tools ''), so a text that holds tool-call markup is a run that tried to call
// tools and wrote the calls out instead of a report (an intent line, then Bash, PowerShell or Read calls written as
// invoke tags).
// onSummaryDone takes such a text as a failed report run, as an empty one: one retry, then mechanicalReport. Markup is a
// line that opens or closes an invoke or function_calls tag (a namespace prefix allowed, up to 3 spaces in); a tag
// inside a line (prose, inline code) and the lines of a fenced code block are none, so a report may still quote them.
// the rule (toolCallText) lives in report-run.mjs, which also stops a run whose calls run away (runner.mjs
// stopOnToolText, set by startSummary): such a run ends as no report too (r.toolText), counted in task.summary.toolTextStops
// with one report-tool-text event; its retry's prompt says so (stoppedNote), and every report prompt now says what landed.
function onSummaryDone(id, seat, r) {
  const task = loadTask(id);
  if (!task) return;
  addUsage(task, task.summary, r);
  task.summary.pid = 0;
  if (task.status === 'cancelled') { task.summary.status = 'cancelled'; saveTask(task); return; }
  if (r.killed) { task.summary.status = 'queued'; if (r.paused) task.summary.waiting = r.paused; saveTask(task); return; }
  if (r.limit) {
    const { words } = holdForLimit(seat, r, null, `usage limit while writing Partwise task ${id} report`);
    emitEvent({ type: 'limit-hit', level: 'warn', seat, task: id, text: `${seat} hit the usage limit while writing the report; ${words}, report re-queued` });
    task.summary.status = 'queued'; saveTask(task); return;
  }
  const parts = listParts(id);
  const now = new Date().toISOString();
  const report = !task.summary.followup;   // a new report.md is checked against git and /health below
  if (task.summary.followup) {
    task.messages.push({ from: seat, text: r.isError ? `(follow-up failed: ${oneLine(r.text || r.stderr).slice(0, 200)})` : clip(r.text, 6000), time: now });
    if (!r.isError) Object.assign(task.summary, { sessionId: r.sessionId, seat });
    Object.assign(task.summary, { status: 'done', followup: null });
  } else {
    if (r.isError || !r.text || toolCallText(r.text)) {   // tool calls written as text are no report: retried once, as an empty text
      task.summary.errors = (task.summary.errors || 0) + 1;
      if (r.toolText) {   // the runner stopped a runaway of calls written as text (runner.mjs stopOnToolText)
        task.summary.toolTextStops = (task.summary.toolTextStops || 0) + 1;
        emitEvent({ type: 'report-tool-text', level: 'info', seat, task: id, text: `Partwise stopped the report run of task ${id} on ${seat} after ${r.toolText.chars} characters of tool calls written as text (${oneLine(r.toolText.line).slice(0, 100)}); ${task.summary.errors < 2 ? 'one retry' : 'the mechanical report'} follows` });
      }
      if (task.summary.errors < 2) { task.summary.status = 'queued'; saveTask(task); return; }
      writeFile(tdir(id, 'report.md'), mechanicalReport(task, parts));
    } else writeFile(tdir(id, 'report.md'), r.text.trim() + '\n');
    Object.assign(task.summary, { status: 'done', sessionId: r.sessionId, seat });
    task.messages.push({ from: seat, text: 'Report ready.', time: now });
  }
  const was = task.status;   // notify: task-done only on the move into an ended status
  task.status = task.finalStatus || finalStatus(parts);
  task.finalStatus = task.status;
  ACTIVE.delete(id);
  saveTask(task);
  notifyTaskDone(task, was);
  closeItems(task);
  if (report) claimVerify.checkTask({ id, file: tdir(id, 'report.md'), repo: task.cwd || ENV, port: DISPATCHER.port, health: healthOf, branches: parts.map((p) => p.branch).filter(Boolean), load: loadTask, save: saveTask });   // async, never throws
}
// The claim check's reader of this server's /health (flow/claim-check.mjs quotes the answer): one GET on 127.0.0.1,
// { status, body } back; an error, or no answer within 2 s, rejects, and the check records it as no answer
function healthOf(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
// notify (tools/lib/notify.mjs, docs/NOTIFY.md): the one 'task-done' emit, with the task id and title, when the task
// moved from was into an ended status; never awaited and never thrown, so a slow or dead target never holds the tick
function notifyTaskDone(task, was) {
  if (TASK_DONE.has(was) || !TASK_DONE.has(task?.status)) return;
  try { notifyEmit('task-done', { taskId: task.id, title: pauseWait.taskTitle(task) || '', text: `The task ended ${task.status}` }).catch(() => {}); } catch {}
}
// The task-end close step, right after notifyTaskDone: a task that ends done flips the TODO lines its brief quotes as
// "- line N: ..." to [x] (todo.mjs closeTaskTodos; a failed or cancelled task changes nothing). Once per task
// (task.todosClosed); never throws, a failure is logged and the task stays done.
function closeItems(task) {
  if (task?.status !== 'done' || task.todosClosed) return;
  try {
    const r = closeTaskTodos(task);
    if (!r.flipped.length && !r.skipped.length) return;
    task.todosClosed = { at: new Date().toISOString(), project: r.project, flipped: r.flipped, skipped: r.skipped };
    saveTask(task);
    const left = r.skipped.length ? `; ${r.skipped.length} left as they were (${r.skipped.map((s) => `line ${s.line + 1}: ${s.reason}`).join('; ')})` : '';
    emitEvent({ type: 'todo-closed', task: task.id, text: `Partwise task ${task.id} done: ${r.flipped.length} TODO line(s) of ${r.project} marked [x]${left}` });
  } catch (e) { console.error(`Partwise task ${task.id}: closing its TODO lines failed: ${e.message}`); }
}

// ---------- the scheduler ----------
// every part ended or settled: the task is finished (parked and blocked parts settle the task)
const partsSettled = (parts) => parts.length > 0 && parts.every((p) => PART_DONE.has(p.status) || parkedLib.settled(p));
function finishIfDone(task) {
  const parts = listParts(task.id);
  if (!partsSettled(parts)) return;
  const was = task.status;   // notify: a direct or pair task (and a fleet task over budget) ends here, not in onSummaryDone
  if (task.mode === 'fleet' && !overBudget(task)) {
    task.status = 'summarizing';
    task.summary = { status: 'queued', errors: 0 };
  } else {
    writeFile(tdir(task.id, 'report.md'), mechanicalReport(task, parts));
    task.status = finalStatus(parts);
    task.finalStatus = task.status;
  }
  // saved first: a failed save leaves the task active, so the next tick finishes it (it was left "running" for good)
  saveTask(task);
  if (TASK_DONE.has(task.status)) ACTIVE.delete(task.id);
  notifyTaskDone(task, was);
  closeItems(task);
}
// in the server a settled task's finish (its report and the TODO close: the longest share of a tick after a critic
// PASS) leaves the tick that found it settled for a heavy turn of
// its own after that tick (DS.endTurn), which reads the task again and finishes it only while it still runs and every
// part is still settled (finishIfDone). One queued finish per task (FINISHING). Outside the server (tests, tools) the
// tick finishes it in place, as before.
const FINISHING = new Set();
function finishLater(task) {
  if (!DS.ownTurns()) return finishIfDone(task);
  if (FINISHING.has(task.id) || !partsSettled(listParts(task.id))) return;
  FINISHING.add(task.id);
  DS.endTurn(() => { FINISHING.delete(task.id); guard(task.id, () => { const cur = loadTask(task.id); if (cur?.status === 'running') finishIfDone(cur); }); });
}
// long-part.mjs: the rest of a part whose seat said at its 60-minute check that more than 20 minutes were left
// becomes a new part: the brief from splitSpec (the request, what is done and what is left), flex, so any free seat
// takes it once this part ends (it depends on this part and takes its handoff.md as input; a code part continues this
// part's branch and worktree, startWork). Every part still waiting on this one, not started yet, waits on the new one
// too, and this part's acceptance becomes the share it kept plus its handoff (the full list stays in acceptanceBefore
// and goes to the new part). part is changed here; long-part.mjs tick saves it. -> the new part's number, or why not.
function splitPart({ task, part, answer, worked }) {
  const parts = listParts(task.id);
  if (parts.length >= longPart.MAX_PARTS) return `the task has ${parts.length} parts already`;
  const n2 = Math.max(0, ...parts.map((p) => p.n)) + 1;
  const np = newPart(n2, longPart.splitSpec(part, { answer, worked, n2, code: !!part.worktree }), task.mode, task.cwd, task.rigor);
  np.splitFrom = { part: part.n, at: new Date(clock()).toISOString(), worked, minutes: answer.minutes, done: answer.done || '', left: answer.left || '', seat: part.owner || null };
  if (!part.acceptanceBefore) part.acceptanceBefore = part.acceptance;
  part.acceptance = longPart.keptAcceptance(part, { worked, n2 });
  savePart(task.id, np);
  const rewired = [];
  for (const q of parts) {
    if (q.n === part.n || !['queued', 'waiting'].includes(q.status) || (q.attempts || []).some((a) => a.kind === 'work')) continue;
    const dep = (q.dependsOn || []).includes(part.n), inp = (q.inputs || []).includes(part.n);
    if (!dep && !inp) continue;
    if (dep) q.dependsOn = [...new Set([...q.dependsOn, n2])];
    if (inp) q.inputs = [...new Set([...(q.inputs || []), n2])];
    savePart(task.id, q);
    rewired.push(q.n);
  }
  if (rewired.length) hqLine(task.id, part.n, `part${rewired.length === 1 ? '' : 's'} ${rewired.join(', ')} now wait${rewired.length === 1 ? 's' : ''} for part ${n2} too (the rest of part ${part.n})`);
  ACTIVE.add(task.id);
  setImmediate(tick);
  return n2;
}
function setWaiting(obj, why, save, as = null) { if (obj.waiting !== why) { obj.waiting = why; waits.noteWait(obj, why, { now: clock(), ...as }); save(); } }   // the wait record (sched/waits.mjs); as: { kind, owner, fallback } when the words alone do not say
// (sched/caps.mjs heldWait): a start a rule refuses on every seat waits as held with that rule's words, owner main,
// fallback for-main; any other refusal (the maintenance hold) waits with the gate's reason.
function gateWait(task, part, gate, save) {
  const held = heldWait(part, task, gate);
  if (!held) return setWaiting(part, gate.reason, save);
  if (part.wait?.kind !== held.wait.kind) part.waiting = null;   // the same words over a record of another kind (one from before) are written again
  setWaiting(part, held.text, save, held.wait);
}
// collectJobs, before a part becomes a job: refused by a held-start rule (verdict: this task's heldVerdict, asked once a
// tick), it waits as held from that pass on, with the start gate's one thread line and cap-refused event (noteRefusal),
// and is no job of the tick, so the scheduler service never plans it (with engine v1 its pass runs inside this tick
// before the starts, so a refusal found only at the start came after that tick's "starts on" line). Once the rule lets
// it through (The user's word, the project switched on) its held record goes and it is a job as today.
// -> true: leave it out of this tick's jobs
function heldStart(task, part, save, verdict) {
  const v = verdict();
  if (!v) { if (waits.kindNow(part.wait) === 'held' && waits.clearWait(part)) save(); return false; }
  noteRefusal(part, task, v, { thread: (text) => hqLine(task.id, part.n, text), save, now: clock() });
  gateWait(task, part, v, save);
  return true;
}
// A part whose critics give no verdict never reads done (the task and the merge queue would take it for finished). The
// marks count one review: the critic attempts that ended 'no verdict' since the part's last work run (noVerdictRuns), so
// a REVISE's new round, a follow-up or a re-queue starts at none, while part.criticErrors keeps counting every such run
// of the part.
//   two    onCriticDone records part.noVerdict { since, seats } (since: the dispatcher clock; seats: where those runs
//          ran), waiting NO_VERDICT_THIRD and one thread line. The part stays reviewing, in the same round, with nothing
//          counted against the worker, and runJob's critic pick counts those seats as busy (noVerdictSeats), so the third
//          critic runs on a seat that is neither of them
//   three  or NO_VERDICT_WAIT_MS on the dispatcher clock from since with no critic run of the part live (no other seat
//          took it, whichever gate held it: a slot, memory, no free seat; noVerdictHold, asked by collectJobs every
//          tick): the hand check (handCheck), once per record: one critic-no-verdict warn event, one thread line and
//          waiting NO_VERDICT_HAND (no wait record: a part in review keeps none, sched/selfcheck.mjs). From then on
//          collectJobs makes no critic job for the part: no fourth critic, no second event
// The part stays reviewing throughout, so the land gate (critic-verdict.mjs criticGate) and the task's end see a
// part in review, never a done one; only main's move ends it (its land override after a hand check, or a cancel). A
// verdict from any critic drops the record (onCriticDone); a usage limit, a lost login or a stop is no such run and
// counts nothing, as before. A record left from an earlier review (the part worked again since) is dropped unread.
const NO_VERDICT_WAIT_MS = 30 * 60000;
const NO_VERDICT_THIRD = 'no verdict from 2 critics; picking a third critic on another seat';
const NO_VERDICT_HAND = 'no critic verdict; needs a hand check';
// this review's critic attempts that ended with no verdict, oldest first
const noVerdictRuns = (part) => { const all = Array.isArray(part?.attempts) ? part.attempts : []; return all.slice(all.findLastIndex((a) => a?.kind === 'work') + 1).filter((a) => a?.kind === 'critic' && a.outcome === 'no verdict'); };
// the seats the third critic may not run on: where this review's runs with no verdict ran, once there are two
const noVerdictSeats = (part) => { const runs = noVerdictRuns(part); return runs.length >= 2 ? [...new Set(runs.map((a) => a.seat).filter(Boolean))] : []; };
// The hand check of a part whose record (part.noVerdict) onCriticDone wrote; why: what ended the tries, in plain words;
// thread(text): the caller's way to add the hq thread line. The caller saves the part.
function handCheck(task, part, why, thread) {
  const nv = part.noVerdict;
  if (!nv || nv.handCheck) return;
  const id = task.id, n = part.n;
  const title = `Part ${n} of task ${id} has no critic verdict after 3 tries: check it by hand`;
  Object.assign(nv, { handCheck: new Date(clock()).toISOString(), why });
  part.waiting = NO_VERDICT_HAND;
  waits.clearWait(part);   // the seat wait of a critic pick that found no seat is over: no seat ends this wait
  emitEvent({ type: 'critic-no-verdict', level: 'warn', seat: part.owner || null, task: id, part: n, text: title });
  thread(`${title}. ${why}. It stays in review and Partwise starts no further critic for it until main acts.`);
}
// collectJobs, a reviewing part with no critic run live -> true: it waits for its hand check and is no critic job
function noVerdictHold(task, part, save) {
  const nv = part.noVerdict;
  if (!nv || typeof nv !== 'object') return false;
  if (noVerdictRuns(part).length < 2) { delete part.noVerdict; save(); return false; }   // an earlier review's record
  if (nv.handCheck) return true;
  const since = Date.parse(nv.since || '');
  if (!Number.isFinite(since)) { nv.since = new Date(clock()).toISOString(); save(); return false; }   // a record with no start counts its wait from now
  if (clock() - since < NO_VERDICT_WAIT_MS) return false;
  handCheck(task, part, `${noVerdictRuns(part).length} critic runs gave no verdict (on ${noVerdictSeats(part).join(', ')}) and no other seat gave one within ${NO_VERDICT_WAIT_MS / 60000} min`, (text) => hqLine(task.id, part.n, text));
  save();
  return true;
}
// No worker can take the part now: status waiting, retried every tick until one frees up.
function noSeat(part, why, save) { if (part.status !== 'waiting' || part.waiting !== why) { Object.assign(part, { status: 'waiting', waiting: why }); waits.noteWait(part, why, { now: clock() }); save(); } }   // with its wait record

// ---------- file ownership: one owner per file set at a time ----------
// A part that lists files owns them from its first run until it is done, failed or cancelled: through
// critic rounds, a question to the user, and a re-queue after a usage limit or a crash. Worked out from
// the parts on disk every tick, so a restart loses nothing. Mirrored to runtime/file-locks.json.
// a parked or blocked part holds nothing (parked.mjs settled), so a timeout park frees its files for other tasks.
const partKeys = (task, part) => holds.liveClaims(part.files).map((f) => ({ f, key: fileKey(part.cwd || task.cwd, f) }));   // a legacy released-hold: claim holds and waits on nothing
const holdsFiles = (part, claimed = false) => (part.files || []).length > 0 && !PART_DONE.has(part.status) && !parkedLib.settled(part) && (claimed || ['running', 'reviewing', NEEDS_INPUT].includes(part.status) || (part.attempts || []).some((a) => a.kind === 'work'));
// a start an earlier tick claimed (startRetry.claimStart: a starting job under the part's work key)
// that has not saved the part running yet. The start runs a turn or more after that tick (DS.startTurn, behind the
// starts queued before it), so the ticks in between read the part still queued on disk; it holds its files there as in
// the claiming tick (on the claim's seat, across tasks): no other task's part takes them, file-locks.json keeps the owner.
const startClaim = (task, part) => { const j = JOBS.get(`${task.id}/work/${part.n}`); return j?.starting ? j : null; };
// a broad, big or shared core claim (holds.claimReason, re-checked every tick so parts already on
// disk count too) holds nothing across tasks; inside one task every claim counts (checkPlan serialized them).
const claimHolds = (task, part, f) => !(part.nonHolding || []).includes(f) && !holds.claimReason(part.cwd || task.cwd, f);
const heldOf = (task, part, seat, local = false) => partKeys(task, part).map(({ f, key }) => ({ key, f, id: task.id, n: part.n, seat, nonHolding: local || !claimHolds(task, part, f) }));
function fileHolders(tasks, partsOf) {
  const held = [];
  for (const task of tasks) for (const part of partsOf.get(task.id) || []) {
    const claim = startClaim(task, part);
    if (holdsFiles(part, !!claim)) held.push(...heldOf(task, part, claim ? claim.seat : part.owner || null, !claim && !holds.holderLive(part, { task: task.id, now: clock() })));   // a holder that is not live or past holds.expiryMin holds only inside its task; a start claim is live
  }
  return held;
}
// The first claim of another part in this part's way: { f, h } or null. Across tasks, a non-holding claim
// on either side and a hold released for this part (holds.checkHold) are not in the way.
function fileHolder(task, part, held) {
  for (const { f, key } of partKeys(task, part)) {
    const mine = claimHolds(task, part, f);
    const h = held.find((x) => !(x.id === task.id && x.n === part.n) && keysOverlap(key, x.key) && (x.id === task.id || (mine && !x.nonHolding && !holds.released(part, x))));
    if (h) return { f, h };
  }
  return null;
}
const blockText = (b) => (b ? `file ${b.f} is held by task ${b.h.id} part ${b.h.n}${b.h.seat ? ` (${b.h.seat})` : ''}` : '');
const fileBlock = (task, part, held) => blockText(fileHolder(task, part, held));
const idleSeatsNow = () => holds.idleSeats({ busy: busySeats(), paused: pausedSeats() });
function hqLine(id, n, text) {
  const t = loadTask(id);
  if (t) { t.messages.push({ from: 'hq', part: n, text: oneLine(text).slice(0, 400), time: new Date().toISOString() }); saveTask(t); }
}
// pause-wait.mjs: how a park on paused parts saves a part, its event and its one thread line
const pauseWaitDeps = (id) => ({ save: (p) => savePart(id, p), emit: emitEvent, thread: (n, text) => hqLine(id, n, text) });
// lib/api/holds.mjs (the release-hold route): the dispatcher's own disk helpers and hold rule
export const holdStore = { loadTask, loadPart, savePart, listParts, fileHolders, fileHolder, hqLine };
// revise-limit.mjs: what a fix item needs from the dispatcher (createTask, the parts it reads and closes, the seats,
// and stop: a task HQ ends there has each live run killed as cancelTask kills one, so no run goes
// on committing on a cancelled branch; its end handler records it cancelled)
const fixDeps = { createTask, loadTask, saveTask, loadPart, savePart, thread: hqLine,
  stop: (id) => { let n = 0; for (const job of [...JOBS.values()]) if (job.id === id) { job.handle.kill(); n++; } return n; },
  seats: () => Object.keys(seatFacts()).filter((s) => s !== 'main').map((s) => ({ seat: s, why: unavailable(s, { ignoreInteractive: true }) })) };
let lastLocks = '';
function writeFileLocks(held) {
  const obj = {};
  for (const h of held) obj[h.key] = { file: h.f, task: h.id, part: h.n, seat: h.seat };
  const text = JSON.stringify(obj, null, 2);
  if (text === lastLocks) return;
  lastLocks = text;
  try { writeFile(path.join(ENV, 'runtime', 'file-locks.json'), text); } catch {}
}

// ---------- the pull scheduler ----------
// Every tick collects the ready jobs of every active task and hands free run slots the best of them:
// planner, then critics, then summaries, then work; work from older tasks first, then the longest
// part first. A slot that frees up takes the next ready job of any task on the next tick (each job
// end triggers one). One sign-in: any free slot takes a part of any persona (routing.mjs pickSeat). A part that
// owns files or a branch keeps its slot for every round and moves at once only when that slot can take no run
// and is not busy. Waiting is capped: a part that has waited moveAfterMinutes for its pinned slot or its owner
// moves to any free slot. Merge, steward and QA parts never wait for one: any free slot takes them.
const JOB_RANK = { planner: 0, critic: 1, summary: 2, work: 3 };
const byPriority = (a, b) => JOB_RANK[a.kind] - JOB_RANK[b.kind] || a.age - b.age
  || ((b.part?.estMinutes || 0) - (a.part?.estMinutes || 0)) || ((a.part?.n || 0) - (b.part?.n || 0));
const sticky = (part) => ((part.files || []).length > 0 || !!part.worktree) && !(part.chain && unpinChains());   // a chain link never waits for its owner seat
// merge, steward and QA parts: kind merge or qa, the merge part of a sharded job, or tester work
const anySeatPart = (part) => ['merge', 'qa'].includes(part.kind) || part.persona === 'tester' || (!!part.group && !part.skipCritic);
// parts that roam: plain flex parts (no preferred persona) and merge, steward and QA parts; a priority stop may free
// any run slot for them, past a pin or an owner (prio.seatRules)
const roams = (part) => (!!part.flex && !part.preferPersona) || anySeatPart(part);
// a priority stop picks only a run on a seat its part can take, by these rules (prio.seatRules: the seat fit)
prio.seatRules({ roams, sticky, idle: (busy) => holds.idleSeats({ busy, paused: pausedSeats() }) });
function guard(id, fn) {
  try { fn()?.catch?.((e) => guard(id, () => { throw e; })); } catch (e) {   // a rejected runJob is caught here too
    console.error(`Partwise dispatch: task ${id}:`, e);
    const t = loadTask(id);
    if (t && !TASK_DONE.has(t.status)) { Object.assign(t, { error: `dispatcher error: ${oneLine(e.message).slice(0, 300)}` }); saveTask(t); }
  }
}
// Kill switch (lib/pause.mjs, docs/api/pause.md): kill every running seat run's process tree and mark
// its job; its done-handler then re-queues it with the session kept (attempt outcome 'paused', waiting
// why) instead of counting a failure or a retry. Returns how many runs it stopped.
export function stopAllRuns(why = 'paused by the user') {
  let n = 0;
  for (const job of JOBS.values()) if (!job.paused) { job.paused = why; job.handle.kill(); n++; }
  return n;
}
// Stop one live run the way stopAllRuns does (job.paused, then the handle's kill), so its done handler re-queues it with
// its session, worktree and results kept (endTick, the merge queue's tick and the diff-only critic check call it).
// ready(job) sees the job {id, kind, n, seat, tail} and says whether to stop now. true when it stopped the run; false
// when there is no such run, it is already stopping, or ready said not yet.
export function stopRun(id, kind, n, why, ready = () => true) {
  const job = JOBS.get(`${id}/${kind}/${n}`);
  if (!job || job.paused || !ready(job)) return false;
  job.paused = why; job.handle.kill();
  return true;
}
export function tick() {
  if (DS.mergedTick(() => `${[...JOBS.keys()]}|${[...ACTIVE]}`, clock(), tick)) return;   // a tick queued before another of this loop iteration began, with nothing changed since that one: it saw the same; in the server one that waits a turn behind another heavy turn runs again then (dispatch-state.mjs)
  if (DISPATCHER.running) DISPATCHER.tickAt = Date.now();   // dispatcherState's tickAt; set by a tick that runs, so after DS.mergedTick (a merged tick's twin set it, a deferred one sets it when it runs)
  // paused in runtime/modes.json by any writer: no new run of any kind, and the running ones stop
  if (readPaused().on) { stopAllRuns('paused by the user'); return; }
  try { endTick({ env: ENV, dispatch: { liveRuns, stopRun }, now: clock(), safe: prio.atSafePoint }); } catch (e) { console.error('Partwise dispatch: end request check failed:', e); }   // an end request past its grace is enforced at a safe point
  try { longPart.tick({ env: ENV, runs: liveRuns(), loadTask, loadPart, savePart, split: splitPart, thread: hqLine, event: emitEvent, now: clock() }); } catch (e) { console.error('Partwise dispatch: long part check failed:', e); }   // past 60 min of work, ask what is left; over 20 min left, split the rest into a new part
  try { CC.tick({ runs: liveRuns(), loadPart, stopRun, now: clock() }); } catch (e) { console.error('Partwise dispatch: diff-only critic end check failed:', e); }   // a diff-only critic is stopped 10 minutes after its start; its retry is the full critic
  const tasks = [];
  for (const id of [...ACTIVE]) {
    const t = loadTask(id);
    if (!t || TASK_DONE.has(t.status)) { ACTIVE.delete(id); continue; }
    tasks.push(t);
  }
  tasks.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
  prio.applyRequests(tasks, saveTask);   // the priority requests on disk, if any
  const partsOf = new Map(tasks.map((t) => [t.id, t.status === 'running' ? listParts(t.id) : []]));
  try { mergeQueueTick({ tasks, partsOf, active: ACTIVE, liveRuns, stopRun, savePart, thread: hqLine, now: clock() }); } catch (e) { console.error('Partwise dispatch: merge queue hook failed:', e); }   // land.mjs dispatchTick
  try { reviseLimit.sweep({ tasks, partsOf, deps: fixDeps, now: clock() }); } catch (e) { console.error('Partwise dispatch: revise-limit sweep failed:', e); }   // a revise-limit part still without its fix item gets it within a tick; none for one main followed up by hand
  const held = fileHolders(tasks, partsOf);
  const jobs = [];
  tasks.forEach((task, age) => guard(task.id, () => collectJobs(task, partsOf.get(task.id), held, jobs, age)));
  jobs.sort(byPriority);
  jobs.sort(prio.byResumeFirst);   // a part HQ stopped with its session kept goes ahead of new work of its task priority (stable sort)
  jobs.sort(prio.byTaskPriority);   // a priority-1 task's jobs take the next free slot ahead of every other task (stable sort)
  sched.planTick(jobs, { partsOf, running: JOBS, loadPart, clock: clock(), note: noteOnce, paused: pausedSeats });   // one smart plan per tick; lite mode: nothing
  service.observe(jobs, { partsOf, running: JOBS, loadPart, loadTask, clock: clock(), note: noteOnce, paused: pausedSeats, moveAfterMs: moveAfterMs() });   // this tick's ready jobs and runs; a changed set triggers a pass (engine v1 only)
  // a part an HQ restart stopped holds its session seat (busy for every other pick) and goes first; the hold ends with its turn
  const keep = resumeSeat.heldSeats(jobs, { now: clock(), moveAfterMs: moveAfterMs(), why: (j, s) => keepBlock(j.task, j.part, s, new Set([...busySeats(), ...pausedSeats()])) });
  resumeSeat.holdersFirst(jobs, keep);
  // a critic whose allowance is full tries the short-run slot only in this tick's second pass
  // (shortTicket); every start up to its claim is synchronous, so the second pass sees what the first one took
  const later = [];
  for (const job of jobs) guard(job.task.id, () => runJob(job, held, keep, later));
  for (const job of later) guard(job.task.id, () => runJob(job, held, keep));
  try { prio.preemptTick({ jobs, running: JOBS, now: clock(), loadPart }); } catch (e) { console.error('Partwise dispatch: priority check failed:', e); }   // 5 min without a slot stops the newest lower-priority run
  selfcheck.tick({ tasks, partsOf, running: JOBS, now: clock(), idle: idleSeatsNow, moveAfterMs: moveAfterMs(), savePart, saveTask, stopRun, thread: hqLine });   // the log line per decision change and the fallback of every wait past its deadline (any-seat through the move rule above), once per pass: saveTask for a planner or summary record, stopRun for a memory wait's brake-stop; never throws
  for (const t of tasks) guard(t.id, () => { const cur = loadTask(t.id); if (cur?.status === 'running') finishLater(cur); });   // in the server a settled task finishes in a turn of its own after this tick
  writeFileLocks(held);
  holds.sweepStalls(loadPart);   // hold and persona-wait items of parts that started, ended or were cancelled
}
function collectJobs(task, parts, held, jobs, age) {
  const id = task.id;
  if (task.status === 'planning') {
    if (JOBS.has(`${id}/planner/0`) || task.planner?.status !== 'queued') return;
    if (overBudget(task)) { overBudgetStop(task, flag); Object.assign(task, { status: 'failed', error: 'task token budget used up before a plan was made' }); ACTIVE.delete(id); saveTask(task); return; }
    jobs.push({ kind: 'planner', task, age });
    return;
  }
  if (task.status === 'summarizing') {
    if (JOBS.has(`${id}/summary/0`) || task.summary?.status !== 'queued') return;
    jobs.push({ kind: 'summary', task, age });
    return;
  }
  if (task.status !== 'running') return;
  const byN = Object.fromEntries(parts.map((p) => [p.n, p]));
  let refusal;   // this task's held-start verdict (caps.mjs heldVerdict reads only the task), asked at most once a tick
  const verdict = () => (refusal === undefined ? (refusal = heldVerdict(task)) : refusal);
  try { pauseWait.recheck({ task, parts, now: clock(), ...pauseWaitDeps(id) }); } catch (e) { console.error(`Partwise dispatch: pause-wait recheck of ${id} failed:`, e.message); }   // a park on paused parts ends once none of them is paused (a lift or a cancel); today's rules below
  for (const part of parts) {
    if (PART_DONE.has(part.status)) continue;
    const save = () => savePart(id, part);
    if (part.status === 'queued' || part.status === 'waiting') {
      if (JOBS.has(`${id}/work/${part.n}`)) continue;
      const deps = part.dependsOn.map((d) => byN[d]).filter(Boolean);
      if (deps.some((d) => d.status === 'failed' || d.status === 'cancelled') && !startRetry.keepsWaiting(part, byN)) { Object.assign(part, { status: 'cancelled', waiting: 'a part it depends on did not finish' }); save(); continue; }   // a sibling's start failure never cancels a steward
      if (parkedLib.blockOnParked(part, byN, save)) continue;   // a parked part never counts as done; its dependants and merges are blocked
      if (pauseWait.parkOnPaused({ task, part, byN, now: clock(), ...pauseWaitDeps(id) })) continue;   // a dependency paused over 30 min parks it (one Needs you line) instead of a silent wait
      const open = deps.filter((d) => !doneForDependents({ dep: d, dependent: part, parts }));   // review-pending and merged, or rechecked by a later QA or merge part, counts as done
      if (open.length) { const dead = reviseLimit.deadEndWait(part, open, byN); setWaiting(part, dead?.text || `waiting for part ${open.map((d) => d.n).join(', ')}`, save, dead?.wait); continue; }   // behind a revise-limit dead end (a For main item, no fix left) the wait is on main: kind fix, fallback for-main
      if (overBudget(task)) { overBudgetStop(task, flag); Object.assign(part, { status: 'cancelled', waiting: 'task token budget used up' }); save(); continue; }
      // another task's hold is released after 5 min while a seat idles; still held 3 min on: a stall item
      const hold = holds.checkHold({ task, part, find: () => fileHolder(task, part, held), now: clock(), idle: idleSeatsNow, save, thread: (text) => hqLine(id, part.n, text), load: loadPart });
      if (hold) { noSeat(part, blockText(hold), save); continue; }
      if (heldStart(task, part, save, verdict)) continue;   // a start a held-start rule refuses waits as held, out of the pass, while the rule holds
      jobs.push({ kind: 'work', task, part, age, save });
    } else if (part.status === 'reviewing') {
      if (JOBS.has(`${id}/critic/${part.n}`)) continue;
      if (noVerdictHold(task, part, save)) continue;   // three critic runs with no verdict, or two and 30 min with no other seat: main's hand check, no further critic
      jobs.push({ kind: 'critic', task, part, age, save });
    } else if (reviewSeat.askOpen(part)) reviewAskFreed(task, part, save);   // an open review-seat ask does not block: a seat that built none of the work came free before main answered
  }
}
const workJobs = () => liveWork(JOBS);   // the worker room check never counts critics
// a lane run (job.lane set) never counts against maxWorkers: liveWork leaves lane runs out
const REVIEW_LANE = 'pause-review';
// The short-run slot: one slot (resources.mjs shortRunSlots, default 1) is kept for critic runs on top of maxWorkers and the critic
// allowance, and only a critic whose allowance is full takes it: the slot gate lets it through on its ticket and it runs
// in SHORT_LANE (liveWork and liveCritics leave it out, so the v1 scheduler's slotsFree and the critic allowance never
// count it, and prio.preemptTick never stops it). Memory admission and memory low still hold it. Such a critic waits for
// the tick's second pass (tick). Work, planner and report runs never use it.
// -> the run's ticket for the slot gate (an object it marks taken), SHORT_LATER (a critic in the tick's first pass whose
// allowance is full while a kept slot is free) or null (not such a run, or every kept slot in use)
const SHORT_LATER = 'later';
function shortTicket(job, review, later) {
  const short = job.kind === 'critic';
  if (!short || !shortRoom({ slots: shortRunSlots(), runs: JOBS })) return null;
  if (job.kind === 'critic' && later && liveCritics(JOBS) >= criticCap(maxWorkers())) return SHORT_LATER;
  return {};
}
// Seats resting for the model a run of this role would use there. Critic, planner and report picks
// carry no part model, so routing sees only the holds that cover every model there; without this a worker held for
// one model would take a critic run on that model, be refused and held again every tick.
function restingFor(task, part, role) {
  return Object.keys(readResting()).filter((s) => restingUntil(s, modelFor(task, s, part, role).model));
}
const restWhy = (rest) => (rest.length ? `; its model rests on ${rest.join(', ')}` : '');
// later: the tick's first pass (a list); a critic that waits for the short-run slot goes in it (shortTicket)
async function runJob(job, held, keep = null, later = null) {
  const { task, part, save } = job;
  // a holder's own hold ends with this turn (nothing else runs before its start is claimed): it starts
  // on its seat, or it waits for a reason of its own and the jobs after it may take the seat
  resumeSeat.release(keep, job);
  if (job.kind === 'work' && startRetry.refuseLive({ jobs: JOBS, key: `${task.id}/work/${part.n}`, emitEvent })) return;   // its work key holds a live run: no seat pick, line or save before the claim's refusal
  // a seat in runtime/paused-seats.json counts as busy: no run of any kind starts on it
  const busy = resumeSeat.busyFor(new Set([...busySeats(), ...pausedSeats()]), keep, job);   // and a seat held for another stopped part
  const review = false;   // no pause review lane: no run of this build takes one
  const short = shortTicket(job, review, later);   // the short-run slot's ticket, or null
  if (short === SHORT_LATER) { later.push(job); return; }   // tried again in this tick's second pass
  // no run of any kind starts while memory is low, and a browser part waits while maxBrowserParts runs are
  // running a browser (resources.mjs; browsers actually running, not briefs that mention screenshots)
  const mem = admission({ part: job.kind === 'work' ? part : null, task: task.id, jobs: JOBS, loadPart });
  if (mem) return part ? setWaiting(part, mem, save) : setWaiting(task[job.kind], mem, () => saveTask(task));
  { const rsv = reserveFirst(job.kind, { now: clock(), part }); if (rsv) return part ? setWaiting(part, rsv.reason, save) : setWaiting(task[job.kind], rsv.reason, () => saveTask(task)); }   // the weekly reserve before any slot wait (caps.mjs reserveFirst): a held start waits with its line, never a slot wait, so no priority stop ends a run for it
  if (short && job.kind === 'critic' && liveCritics(JOBS) >= criticCap(maxWorkers())) short.taken = true;   // a critic whose own allowance is full runs in the short-run slot on its ticket; the room checks below hold every other run
  { const slotHold = prio.holdGate(job, { live: liveWork(JOBS), max: maxWorkers(), running: JOBS, now: clock(), review, short }); if (slotHold) return part ? setWaiting(part, slotHold, save) : setWaiting(task[job.kind], slotHold, () => saveTask(task)); }   // the slot a priority stop freed is held for its part, a taken worker slot for every other run (a ticketed run takes the short-run slot)
  const inShort = !!short?.taken;   // it runs in the short-run slot, outside maxWorkers and the critic allowance
  if (job.kind === 'critic') {
    if (!inShort && liveCritics(JOBS) >= criticCap(maxWorkers())) return setWaiting(part, 'waiting for a free critic slot', save);
    { const gate = limitStart('critic', { now: clock(), part }); if (gate) return setWaiting(part, gate.reason, save); }   // the usage-limit gate a work start asks first, then the weekly reserve (caps.mjs limitStart; part: its override), before the seat pick
    // pickCritic takes no exclude list: a seat resting for the critic's model counts as busy here
    const rest = restingFor(task, part, 'critic');
    const failed = noVerdictSeats(part);   // after two critic runs with no verdict the third critic runs on a seat that is neither of them: they count as busy for this pick too
    const pick = pickCritic({ authors: part.authors, busy: new Set([...busy, ...rest, ...failed]) });
    if (!pick.seat) return setWaiting(part, `critic: ${pick.reason}${restWhy(rest)}${failed.length ? `; ${failed.join(', ')} gave no verdict on it and ${failed.length > 1 ? 'are' : 'is'} left out` : ''}`, save);
    return startCritic(task, part, pick.seat, inShort ? SHORT_LANE : null);
  }
  const room = workJobs() < maxWorkers();
  if (job.kind === 'planner') {
    const lane = service.choosePlanner(task, busy);   // scheduler.lanes.on, engine v1: its lane's word; the seats kept for others count as busy; null = the picks below
    if (lane && !lane.go && !prio.holdsSlot(job, clock())) return setWaiting(task.planner, lane.why, () => saveTask(task));   // not the planner a priority stop holds its slot for
    if (!room) return setWaiting(task.planner, 'waiting for a free worker slot', () => saveTask(task));
    { const gate = limitStart('planner', { now: clock() }); if (gate) return setWaiting(task.planner, gate.reason, () => saveTask(task)); }   // the usage-limit gate (caps.mjs limitStart), before the seat pick
    const rest = restingFor(task, null, 'planner');
    const pick = pickSeat({ busy, exclude: rest });
    if (!pick.seat) return setWaiting(task.planner, `${pick.reason}${restWhy(rest)}`, () => saveTask(task));
    return startPlanner(task, pick.seat);
  }
  if (job.kind === 'summary') {
    if (!room) return;
    { const gate = limitStart('report', { now: clock() }); if (gate) return setWaiting(task.summary, gate.reason, () => saveTask(task)); }   // the usage-limit gate (caps.mjs limitStart), before the seat pick
    const rest = restingFor(task, null, 'report');
    const pick = pickSeat({ busy, prefer: task.summary.followup ? task.summary.seat : null, exclude: rest });
    if (!pick.seat) return setWaiting(task.summary, `${pick.reason}${restWhy(rest)}`, () => saveTask(task));
    return startSummary(task, pick.seat);
  }
  if (!room && !review && !inShort) return setWaiting(part, 'waiting for a free worker slot', save);   // a run in the short-run slot needs no worker slot
  const block = fileBlock(task, part, held);      // a part started earlier in this tick may hold it now
  if (block) return noSeat(part, block, save);
  { const gate = startGate(part, task, { jobs: JOBS, loadTask, now: clock(), thread: (text) => hqLine(task.id, part.n, text), save }); if (gate) return gateWait(task, part, gate, save); }   // one cap-refused or maintenance-held line per refusal, the unit stays queued: a held-start refusal waits as held
  // flow/seat-place.mjs: a part bound to a seat (--seat, a plan pin) runs only there and waits for it with plain
  // words, never moved after moveAfterMinutes; a part whose brief leaves seats out sees them as busy in every pick below
  // (added to busy, this job's own set, as busyFor adds the held seats) and never starts on one. null for merge-queue
  // units and merge parts: their own rules
  const bind = seatBind.placement(task, part, { busy, loadPart, target: queueTip, seats: Object.keys(seatFacts()), unavailable: (s) => (pausedSeats().includes(s) ? 'paused' : unavailable(s, { busy, ignoreInteractive: true, model: modelFor(task, s, part).model, urgent: urgentOf(task) })) });
  if (bind?.changed) save();
  for (const s of bind?.exclude || []) busy.add(s);
  stickyChain(part, (k) => loadPart(task.id, k), busy);   // a link prefers the previous link's seat and session, only when it is free now
  if (bind?.bound) part.pinned = bind.bound;   // re-applied each pass, so the service and the scheduler hold and skip it whatever unpinned it
  else if (bind && seatBind.isExcluded(part, part.pinned)) part.pinned = null;   // a soft session pin on a seat its brief leaves out
  // a part an HQ restart stopped takes its own seat back with its session when that seat can run it now, on every
  // path, before chooseSeat's service.choose and sched.choose; null for every other part
  const own = part.restartStop && !bind?.choice ? resumeSeat.ownSeat(part, { now: clock(), moveAfterMs: moveAfterMs(), why: (s) => keepBlock(task, part, s, busy) }) : null;
  const picked = bind?.choice ? bind.choice : own ? own
    : prio.landUnitSeat(task, part, (kept) => pickAny(task, part, new Set([...busy, ...kept])), { held: service.engineOf() === 'v1' ? service.current()?.held : null, loadTask }) || prio.heldPick(job, clock(), () => chooseSeat(task, part, busy), () => chooseAfterV1(task, part, busy))   // a merge queue unit takes the first free seat, ahead of the scheduler's plan and new work: the part a priority stop holds its slot for is not held back by a lane wait
      || chooseSeat(task, part, busy);
  // the last check before the claim: a pick on a seat the brief leaves out is a wait, never a start; a wait says who is left out
  const choice = seatBind.checkChoice(picked, bind);
  if (choice.note) noteOnce(task.id, part, choice.note);
  if (!choice.seat) {
    // the wait for a seat starts now (not while it waits for other parts, a file or a worker slot)
    if (!part.seatWaitSince) { part.seatWaitSince = new Date(clock()).toISOString(); save(); }
    if (reviewAsk(task, part, bind, busy, save)) return;   // only seats that built the work are free: main is asked once, after the usual wait
    holds.checkSeatWait({ task, part, now: clock(), moveAfterMs: moveAfterMs(), idle: idleSeatsNow, seat: choice.waitingFor || part.pinned || null, why: choice.why, lane: choice.lane || null });   // persona-wait stall item; none for a wait the scheduler lanes chose
    return noSeat(part, choice.why, save);
  }
  if (choice.moved) part.pinned = null;
  const claim = startRetry.claimStart({ jobs: JOBS, key: `${task.id}/work/${part.n}`, part, seat: choice.seat, held, holds: heldOf(task, part, choice.seat), save, emitEvent });   // part, seat, slot and files taken before the start first awaits
  if (!claim) return;   // the key holds a live run: no second start; the claim wrote its one line, the part stays as it is
  if (review) claim.lane = REVIEW_LANE;   // its lane slot, not a worker slot
  if (inShort) claim.lane = SHORT_LANE;   // the short-run slot, taken from this claim on
  // the start (its git, port lease and prompt) in a start turn of its own, after this claim; the spawn takes the next
  // one (DS.later in startWork), so the part is saved running before its process starts
  try { await DS.startTurn(() => startWork(task, part, choice.seat, choice.moved || null, inShort ? SHORT_LANE : null)); }
  catch (e) {
    if (startRetry.onStartError(e, { task, part, seat: choice.seat, save, emitEvent, flag, now: clock() })) return;   // a worktree add past its limits re-queues the part
    Object.assign(part, { status: 'failed', waiting: `could not start: ${oneLine(e.message).slice(0, 200)}` }); save();
    emitEvent({ type: 'part-end', level: 'warn', seat: choice.seat, task: task.id, part: part.n, text: `Part ${part.n} failed: could not start on ${choice.seat}: ${oneLine(e.message).slice(0, 200)}` });
    flag(choice.seat, 'high', `Partwise task ${task.id} part ${part.n} could not start`, e.message);
    return;
  }
  job.started = true;
  holds.dropStalls(task.id, part.n);   // its hold and persona-wait items end when it starts
  held.push(...heldOf(task, part, choice.seat));
  if (choice.moved) {
    const t = loadTask(task.id);
    if (t) { t.messages.push({ from: 'hq', text: choice.moved.text || `Part ${part.n} moved from ${choice.moved.from} to ${choice.seat}: ${choice.moved.why}.`, time: new Date().toISOString() }); saveTask(t); }
  }
}
// flow/seat-place.mjs: a review part
// that has waited moveAfterMinutes for a seat while a seat that built its work is free and no seat it may take is turns
// to needs input once (source review-seat): one reroute option per seat that could take it, then keep waiting. true when
// it asked. The ask does not block: reviewAskFreed (collectJobs) closes it when a seat it may take frees first.
const reviewCanTake = (task, part, busy) => (s) => !unavailable(s, { busy, model: modelFor(task, s, part).model, urgent: urgentOf(task) });
function reviewAsk(task, part, bind, busy, save) {
  const o = { now: clock(), moveAfterMs: moveAfterMs(), free: idleSeatsNow(), exclude: bind?.exclude || [], bound: bind?.bound || null, usable: reviewCanTake(task, part, busy) };
  if (!reviewSeat.askDue(task, part, o)) return false;
  const seats = reviewSeat.candidates({ seats: Object.keys(seatFacts()), exclude: o.exclude, why: (s) => unavailable(s, { busy, model: modelFor(task, s, part).model, urgent: urgentOf(task) }) });
  const t = loadTask(task.id) || task;
  reviewSeat.openAsk(t, part, reviewSeat.askOf(task, part, { ...o, seats }), o);
  save(); saveTask(t);
  holds.dropStalls(task.id, part.n);
  return true;
}
function reviewAskFreed(task, part, save) {
  const seat = reviewSeat.freedSeat(part, { free: idleSeatsNow(), bound: seatBind.boundSeat(task, part), usable: reviewCanTake(task, part, new Set([...busySeats(), ...pausedSeats()])) });
  if (!seat) return;
  const line = reviewSeat.closeAsk(task, part, { seat });
  save();
  const t = loadTask(task.id) || task;
  t.needsInput = listParts(task.id).some((p) => p.status === NEEDS_INPUT);
  t.messages.push({ from: 'hq', part: part.n, text: line, time: new Date().toISOString() });
  saveTask(t);
  setImmediate(tick);
}
// Any free run slot.
function pickAny(task, part, busy, exclude = []) {
  const pick = pickSeat({ exclude, busy, ...pickArgs(task, part) });
  if (pick.seat) return pick;
  return { seat: null, reason: 'no free run slot', ...(pick.note || pick.waitFor ? { ...noteOf(pick), ...(pick.waitFor ? { waitFor: pick.waitFor } : {}) } : {}) };
}
// Scheduler-lite (contract): every pick for a work part carries the part's number, size, kind and
// model, the task, and how long the part has waited for a seat. pickSeat may answer with a note (into
// the task thread once, see noteOnce) and a seat to wait for ({seat, untilMs}); both only when present.
function pickArgs(task, part) {
  return { part: { n: part.n, estMinutes: part.estMinutes || null, kind: part.kind || null, model: partModel(task, part), title: part.title || null }, task, waitedMs: part.seatWaitSince ? Math.max(0, clock() - Date.parse(part.seatWaitSince)) : 0 };   // title, for routing.mjs apiWork (hands-off words)
}
// urgent: a part of a priority 1 task (routing.mjs unavailable's urgent; pickSeat reads the same from the task it is
// handed)
const urgentOf = (task) => prio.priorityOf(task) !== null;
const noteOf = (pick) => (pick.note ? { note: pick.note } : {});
const waitOf = (pick, dflt = null) => { const s = (typeof pick.waitFor === 'string' ? pick.waitFor : pick.waitFor?.seat) || dflt; return s ? { waitingFor: s } : {}; };
// The part keeps the last note it posted, so a note repeated every tick goes into the thread once.
function noteOnce(id, part, note) {
  // the same decision with a new minute count ("waits 8 min", then "waits 7 min") is not posted again
  const key = oneLine(note || '').replace(/\b\d+ min\b/g, 'N min');
  if (!note || key === part.lastNoteKey) return;
  Object.assign(part, { lastNote: note, lastNoteKey: key });
  savePart(id, part);
  const t = loadTask(id);
  if (t) { t.messages.push({ from: 'hq', part: part.n, text: oneLine(note).slice(0, 400), time: new Date().toISOString() }); saveTask(t); }
}
// why a worker cannot take a stopped part back now ('' = it can): a pinned one ignores interactive use, as
// chooseUsualSeat's pinned path does.
function keepBlock(task, part, seat, busy) {
  return unavailable(seat, { busy, model: modelFor(task, seat, part).model, ignoreInteractive: part.pinned === seat, urgent: urgentOf(task) });
}
function chooseSeat(task, part, busy) {
  const v1 = service.choose(task, part, busy); if (v1) return v1;   // engine v1: the service's decision first; null = the picks below
  return chooseAfterV1(task, part, busy);
}
// The picks after the v1 service's decision.: runJob asks them itself (prio.heldPick) for the part a priority
// stop holds its slot for when the service answered with a lane wait (a pass that gave that slot to a unit the hold keeps out)
function chooseAfterV1(task, part, busy) {
  const smart = sched.choose(task, part, busy); if (smart) return smart;   // the smart plan's pick; null = today's pick
  const first = chooseUsualSeat(task, part, busy);
  if (first.seat) return first;
  // starved: waited moveAfterMinutes for its pinned or owner slot; any free slot takes it
  const waited = part.seatWaitSince ? clock() - Date.parse(part.seatWaitSince) : 0;
  if (!(waited >= moveAfterMs())) return first;
  const from = first.waitingFor || 'the queue';
  const mins = Math.round(waited / 60000);
  const pick = pickAny(task, part, busy, first.waitingFor ? [first.waitingFor] : []);
  if (!pick.seat) return { why: `${first.why}; waited ${mins} min, ${pick.reason}`, ...noteOf(pick.note ? pick : first), ...(first.waitingFor ? { waitingFor: first.waitingFor } : {}) };
  return { seat: pick.seat, ...noteOf(pick), moved: { from, why: `waited ${mins} min (${first.why})`, text: `Part ${part.n} moved from ${from} to ${pick.seat} after ${mins} min waiting.` } };
}
function chooseUsualSeat(task, part, busy) {
  // the model this part would run on a seat: a rest of only that model counts
  const on = (seat) => modelFor(task, seat, part).model;
  if (part.pinned) {
    if (restingUntil(part.pinned, on(part.pinned))) part.pinned = null;
    else {
      const why = unavailable(part.pinned, { busy, ignoreInteractive: true, model: on(part.pinned), urgent: urgentOf(task) });
      return why ? { why: `${part.pinned}: ${why}`, waitingFor: part.pinned } : { seat: part.pinned };
    }
  }
  const owner = part.sessionSeat || part.owner;
  if (owner && !seatBind.isExcluded(part, owner) && sticky(part) && (part.attempts || []).some((a) => a.kind === 'work')) {   // never waits for an owner its brief leaves out
    const why = unavailable(owner, { busy, model: on(owner), urgent: urgentOf(task) });
    if (!why) return { seat: owner };
    if (/busy with another (?:HQ )?part/.test(why)) return { why: `waiting for its owner ${owner} (${why})`, waitingFor: owner };   // routing.mjs's words, or the older ones a part queued before the rename may carry
    const pick = anySeatPart(part) ? pickAny(task, part, busy, [owner])
      : pickSeat({ exclude: [owner], busy, ...pickArgs(task, part) });
    return pick.seat ? { seat: pick.seat, ...noteOf(pick), moved: { from: owner, why } } : { why: pick.reason, ...waitOf(pick, owner), ...noteOf(pick) };
  }
  if (anySeatPart(part)) {
    const pick = pickAny(task, part, busy);
    return pick.seat ? { seat: pick.seat, ...noteOf(pick) } : { why: pick.reason, ...waitOf(pick), ...noteOf(pick) };
  }
  const pick = pickSeat({ busy, prefer: part.sessionSeat, ...pickArgs(task, part) });
  return pick.seat ? { seat: pick.seat, ...noteOf(pick) } : { why: pick.reason, ...waitOf(pick), ...noteOf(pick) };
}

// ---------- usage limits: the limit hold ----------
// A limit hit holds new runs until the reset Claude Code reported: markResting records it on the limit gate (one
// sign-in, one limit, so the slot and the model do not narrow it). words: "new runs wait for the reset at <time> <zone>":
// the time in the user's local time, the zone its short name or 'local' (localWords). A part re-queued by a limit
// starts again from the 1.5 s tick once the limit gate lets runs through.
function holdForLimit(seat, r, ranWith, reason) {
  const model = r.limit.model || r.model || ranWith || null;
  const until = markResting(seat, r.limit.resetAt, reason, { type: r.limit.type ?? null, model });
  return { until, words: `new runs wait for the reset at ${localWords(Math.max(until, restingUntil(seat)))}` };
}

// After a restart: kill workers this server can no longer read (their pipes died with it),
// then queue them again. A work part resumes its own session once, pinned to the same seat; a part
// stopped twice in a row goes to main instead (stopPart).
// the open tasks come from the open-task index (lib/task-index.mjs), never a scan of every folder.
// also when a lost lock is taken again; a run of this server's own (in JOBS, none at a start) is left alone.
function recover() {
  for (const { id } of TI.openTasks({ env: ENV })) {
    const task = loadTask(id);
    if (!task || TASK_DONE.has(task.status)) continue;
    // only a claude.exe created when this worker started is ours (pids are reused; audit B-18)
    const stale = (pid, since) => { if (pid && isClaudePid(pid, since)) killTree(pid); };
    const live = (kind, n) => JOBS.has(`${id}/${kind}/${n}`);
    let resumed = false;
    for (const [kind, job] of [['planner', task.planner], ['summary', task.summary]]) if (job?.status === 'running' && !live(kind, 0)) { stale(job.pid, job.started); Object.assign(job, { status: 'queued', pid: 0 }); resumed = true; }
    for (const part of listParts(id)) {
      let changed = false;
      if (part.status === 'running' && !live('work', part.n)) {
        stale(part.pid, lastAttempt(part, 'work')?.started); endAttempt(part, 'work', 'interrupted by a Partwise restart'); part.pid = 0; changed = true;
        if (!stopPart(task, part, part.sessionSeat || part.owner, 'a Partwise restart')) { emitEvent({ type: 'part-resume', level: 'info', seat: part.sessionSeat || part.owner || null, task: id, part: part.n, text: `Part ${part.n} re-queued after a Partwise restart; it resumes its session${part.sessionSeat ? ` on ${part.sessionSeat}` : ''}: ${part.title}` }); resumeSeat.markStop(part, { seat: part.sessionSeat, why: 'interrupted by HQ restart', restart: true, now: clock() }); }
      }
      if (part.criticPid && !live('critic', part.n)) { stale(part.criticPid, lastAttempt(part, 'critic')?.started); endAttempt(part, 'critic', 'interrupted by a Partwise restart'); part.criticPid = 0; changed = true; }
      if (changed) { savePart(id, part); resumed = true; }
    }
    // the thread note only on tasks that had a run cut off (audit B-12)
    if (resumed) { task.messages.push({ from: 'hq', text: 'Partwise restarted; resuming this task from disk.', time: new Date().toISOString() }); saveTask(task); }
    ACTIVE.add(id);
  }
}

// ---------- one dispatcher per HQ folder ----------
// Only the live server (the default port) or a server started with HQ_DISPATCH=1 may dispatch, and only
// while it holds runtime/dispatcher.lock {pid, port, started}. A lock whose pid is gone, or is no
// longer a node process, is stale and taken over. A server that may dispatch but finds the lock
// held retries every 15 s, so the live server takes over when a test server exits. Servers that
// do not dispatch still read tasks from disk but answer 503 to anything that starts, changes or
// stops work. HQ_DISPATCH=0 turns the dispatcher off even on the default port.
// a lost lock (checkLock, every 15 s) stops dispatch and re-arms the retry with backoff: LOCK_RETRY_MS,
// then doubling up to LOCK_RETRY_MAX_MS, reset once the lock is taken again. The re-take resumes dispatch on the timers
// of the first start after recover picks up the open tasks (this server's own live runs left alone); one log line at
// the loss, one at the re-take. dispatcherState carries since (this server began to dispatch or wait for the lock)
// and tickAt (the last tick while running), so a reader in this process can tell a stalled dispatcher (no network).
// The lock file protocol (the lock path, the node-pid check, the reused-pid rule, the stale move-aside with its rename
// retry, take, release and the retry delays) is dispatch-state.mjs's; checkLock, the retry timer, the re-take and
// acquire stay here. A lock whose pid now belongs to a process created after the lock was written is stale too
// (DS.reusedLock, with the creation-time reading createdAt below).
const LIVE_PORT = HQ_SERVER_PORT;
const { LOCK_RETRY_MS, LOCK_RETRY_MAX_MS } = DS;   // 15 s, doubling to the 5 min cap (DS.nextLockDelay)
const lockFile = () => DS.lockPath(ENV);
const DISPATCHER = { running: false, reason: 'not started', port: null, log: () => {}, since: 0, tickAt: 0 };
armReserve(() => DISPATCHER.running);   // weekly-reserve.mjs: its gate's side effects follow this process's dispatcher
let lockTimer = null;
const LOCK = { timer: null, ms: 0, lostAt: 0, timers: globalThis };   // the lost-lock retry (timers: tests swap in fakes)
// -> the creation time in ms of pid as one filtered CIM reading through the shared PowerShell reader shows it,
// null when it cannot be read (off Windows, no row, a reader error or time-out)
async function createdAt(pid) {
  if (process.platform !== 'win32') return null;
  const r = await psReader().run(tableScript([pid]));
  if (r.error) return null;
  return parseTable(r.stdout).find((row) => row.pid === pid)?.startedAt ?? null;
}
// the lock on disk judged by createdAt's reading (DS.reusedLock: { pid, started, born } of a reused pid, else null)
const reusedLock = () => DS.reusedLock(lockFile(), createdAt);
// take the lock for this server (DS.takeLock: '' when it holds it, else why not); a take-over from a reused pid logs one line
function tryLock(port, reused = null) { return DS.takeLock(lockFile(), { port, reused, log: (l) => DISPATCHER.log(l) }); }
function releaseLock() { DS.releaseLock(lockFile()); }
// Live servers started before the lock existed hold no lock file. A test server pointed at the
// same HQ folder must not take over from them: the live server owns the folder whenever its
// token file is there and it answers on the default port.
async function liveServerOwns(port) {
  if (port === LIVE_PORT || fs.existsSync(lockFile()) || !fs.existsSync(path.join(ENV, 'runtime', `token.${LIVE_PORT}`))) return false;
  return new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port: LIVE_PORT, path: '/health', timeout: 800 }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve(res.statusCode === 200 && /partwise ok/.test(s))); });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
  });
}
// A lock removed or taken over by hand stops this dispatcher instead of running two, and re-arms the retry. -> lost now
function checkLock() {
  if (!DISPATCHER.running) return false;
  const cur = readJson(lockFile());
  if (cur?.pid === process.pid) return false;
  Object.assign(DISPATCHER, { running: false, reason: 'lost the dispatcher lock' });
  LOCK.lostAt = Date.now();
  DISPATCHER.log(`dispatcher stopped: lost the lock (${cur?.pid ? `now pid ${cur.pid}, port ${cur.port || '?'}` : 'no lock file'}); retrying in ${LOCK_RETRY_MS / 1000} s, backing off to ${LOCK_RETRY_MAX_MS / 60000} min`);
  retryLock(LOCK_RETRY_MS);
  return true;
}
function retryLock(ms) {
  LOCK.timers.clearTimeout(LOCK.timer);
  LOCK.ms = ms;
  LOCK.timer = LOCK.timers.setTimeout(() => {
    LOCK.timer = null;
    acquire().catch(() => {}).then(() => { if (!DISPATCHER.running && LOCK.lostAt && !LOCK.timer) retryLock(DS.nextLockDelay(ms)); });
  }, ms);
  LOCK.timer?.unref?.();
}
function retake() {
  const away = Math.round((Date.now() - LOCK.lostAt) / 1000);
  LOCK.timers.clearTimeout(LOCK.timer);
  Object.assign(LOCK, { timer: null, ms: 0, lostAt: 0 });
  DISPATCHER.log(`dispatcher running again: re-took the lock after ${away} s (pid ${process.pid})`);
  try { recover(); } catch (e) { console.error('Partwise dispatch: recovery after re-taking the lock failed:', e); }
  setImmediate(tick);
}
// One acquire at a time. The held-lock retry (lockTimer, every 15 s) joins the one in flight instead of starting a
// second while the first still waits on its creation-time reading (the reader's time-out is 15 s too), so a slow reading
// can never run the start-up below twice
let acquiring = null;
function acquire() { return acquiring || (acquiring = acquireNow().finally(() => { acquiring = null; })); }
async function acquireNow() {
  if (DISPATCHER.running) return;
  const why = (await liveServerOwns(DISPATCHER.port)) ? `the live server on ${LIVE_PORT} owns this state folder` : tryLock(DISPATCHER.port, await reusedLock());
  if (why) { if (DISPATCHER.reason !== why && !LOCK.lostAt) DISPATCHER.log(`dispatcher idle: ${why}`); DISPATCHER.reason = why; return; }
  clearInterval(lockTimer);
  Object.assign(DISPATCHER, { running: true, reason: '' });
  if (LOCK.lostAt) return retake();   // the timers below, armed at the first start, run again with running
  DISPATCHER.log(`dispatcher running (pid ${process.pid}, lock ${lockFile()})`);
  process.on('exit', releaseLock);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) if (!process.listenerCount(sig)) process.once(sig, () => process.exit(130));
  fs.mkdirSync(tasksRoot(), { recursive: true });
  await TI.warmIndex({ env: ENV }).catch((e) => DISPATCHER.log(`task index: warm-up failed: ${e.message}`));   // built off the loop (serve has it warm already)
  await service.warm().catch((e) => DISPATCHER.log(`scheduler warm-up failed: ${e.message}`));   // the first pass's readings (the cost history off the loop) warm before the first tick
  recover();
  await warmGit();   // the repo roots of Home and the open tasks' folders read off the loop before the first tick, in the server only (never rejects)
  startBrake({ jobs: JOBS, loadPart, log: DISPATCHER.log });   // stops the newest run while memory pressure holds
  service.start({ active: () => DISPATCHER.running, admit: (body) => createTask(body) });   // the service runs where the lock is; admission is POST /api/tasks in process
  setInterval(() => { if (DISPATCHER.running) tick(); }, 1500).unref();
  setInterval(checkLock, LOCK_RETRY_MS).unref();
  setImmediate(tick);
}
// serve passes { port, log }. Without a port (a lazy start from handleTasksApi) only HQ_DISPATCH=1 qualifies.
export async function startDispatcher({ port = null, log = null } = {}) {
  if (started) return dispatcherState();
  started = true;
  if (log) DISPATCHER.log = log;
  DISPATCHER.port = port ? Number(port) : null;
  const flagEnv = process.env.HQ_DISPATCH;
  if (flagEnv === '0' || (flagEnv !== '1' && DISPATCHER.port !== LIVE_PORT)) {
    DISPATCHER.reason = flagEnv === '0' ? 'HQ_DISPATCH=0' : `this server (port ${DISPATCHER.port || '?'}) does not dispatch; only port ${LIVE_PORT} or HQ_DISPATCH=1 does`;
    return dispatcherState();
  }
  DISPATCHER.since = Date.now();   // from here ticks are expected (dispatcherState since)
  await acquire();
  if (!DISPATCHER.running) { lockTimer = setInterval(() => { acquire().catch(() => {}); }, LOCK_RETRY_MS); lockTimer.unref(); }
  return dispatcherState();
}
export function dispatcherState() {
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  return { running: DISPATCHER.running, reason: DISPATCHER.reason, port: DISPATCHER.port, pid: process.pid, lock: readJson(lockFile()), since: iso(DISPATCHER.since), tickAt: iso(DISPATCHER.tickAt), retryMs: LOCK.ms || null };
}

// ---------- follow-ups and cancel ----------
// The user resuming a task that used its token budget means "go on": without more budget the
// scheduler would cancel the re-queued part at once (audit B-04).
function raiseBudget(task, why) {
  if (!overBudget(task)) return;
  task.budgetTokens = (task.tokensUsed || 0) + Math.max(task.budgetTokens, 20000);
  task.messages.push({ from: 'hq', text: `Token budget raised to ${task.budgetTokens} so ${why}.`, time: new Date().toISOString() });
}
function postMessage(id, body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) throw new HttpError(400, 'text is required');
  const task = loadTask(id);
  if (!task) throw new HttpError(404, 'no such task');
  if (task.status === 'cancelled') throw new HttpError(409, 'task was cancelled');
  const now = new Date().toISOString();
  if (task.mode === 'fleet') {
    if (!TASK_DONE.has(task.status)) throw new HttpError(409, 'fleet task still running; send follow-ups when it has finished');
    task.messages.push({ from: 'owner', text, time: now });
    Object.assign(task, { status: 'summarizing', summary: { ...(task.summary || {}), status: 'queued', followup: text, errors: 0 } });
  } else {
    const part = loadPart(id, 1);
    if (part.status === NEEDS_INPUT) return replyTask(id, { part: 1, text });
    if (!PART_DONE.has(part.status)) throw new HttpError(409, 'the seat is still working on this task; wait for it to finish');
    task.messages.push({ from: 'owner', text, time: now });
    part.followups = [...(part.followups || []), text];
    Object.assign(part, { status: 'queued', round: 1, maxRounds: ROUNDS[task.mode], followup: text, notes: null, critic: null, errors: 0, criticErrors: 0, waiting: '' });
    if (task.mode === 'direct' && task.seat && !restingUntil(task.seat)) part.pinned = task.seat;
    savePart(id, part);
    task.status = 'running';
    task.finalStatus = null;
    raiseBudget(task, 'the follow-up can run');
  }
  saveTask(task);
  ACTIVE.add(id);
  setImmediate(tick);
}
// POST /api/tasks/:id/reply {part?, text?, decision?: approve|deny|answer|dismiss|park}: The user answers
// a needs_input part; the part re-queues on its own seat and resumes its session. dismiss closes
// the item and marks the part done without a run; for auto mode / budget stops, deny means Stop.
// park closes the item with status parked: never done for dependsOn (parked.mjs).
// opts.from 'hq' is HQ answering on the user's path: the thread line and the follow-up name HQ, and the reply keeps by.
// approve, deny or answer on a parked part un-parks it first (parked.mjs unpark): it re-queues with that answer,
// its blocked dependants queue again and a task that settled because of the park runs again.
function replyTask(id, body, { from = 'owner' } = {}) {
  const b = body || {};
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (b.decision != null && typeof b.decision !== 'string') throw new HttpError(400, 'decision must be approve, deny, answer, dismiss or park');
  { const to = reviewSeat.rerouteSeatOf(b, { seats: Object.keys(seatFacts()) }); if (to !== null) return rerouteReply(id, b, to, from); }   // decision reroute with a seat, or an answer that starts with reroute and a seat name, moves the part (rerouteReply)
  const decision = b.decision ? b.decision.trim().toLowerCase() : text ? 'answer' : null;
  if (!decision) throw new HttpError(400, 'text or decision is required');
  if (!['approve', 'deny', 'answer', 'dismiss', 'park'].includes(decision)) throw new HttpError(400, 'decision must be approve, deny, answer, dismiss or park');
  if (decision === 'answer' && !text) throw new HttpError(400, 'text is required for an answer');
  if (text.length > 20000) throw new HttpError(400, 'text is too long');
  const task = loadTask(id);
  if (!task) throw new HttpError(404, 'no such task');
  let part;
  if (b.part != null && b.part !== '') {
    const n = Number(b.part);
    part = Number.isInteger(n) && n > 0 ? loadPart(id, n) : null;
    if (!part) throw new HttpError(404, 'no such part');
  } else part = listParts(id).find((p) => p.status === NEEDS_INPUT);
  const unparking = parkedLib.unparkable(task, part, decision);   // approve, deny or answer on a parked part un-parks it
  if (TASK_DONE.has(task.status) && !unparking) throw new HttpError(409, `task is ${task.status}`);
  if (unparking) parkedLib.unpark(part);
  if (!part || part.status !== NEEDS_INPUT) throw new HttpError(409, part ? `part ${part.n} is not waiting for the user` : 'nothing on this task is waiting for the user');
  const ask = part.needsInput || {};
  const now = new Date().toISOString();
  const who = from === 'owner' ? 'The user' : 'Partwise';
  const thread = (txt) => task.messages.push({ from, kind: 'reply', part: part.n, decision, text: txt, time: now });
  const actor = NY.normalizeBy(from !== 'owner' ? from : b.by);   // every reply records by
  const reply = () => ({ decision, text, question: ask.question || '', asked: ask.asked || null, time: now, by: from !== 'owner' ? from : actor.by, ...(from === 'owner' && actor.origin ? { origin: actor.origin } : {}) });
  const close = (status, waiting, txt) => {
    part.replies = [...(part.replies || []), reply()];
    Object.assign(part, { status, needsInput: null, waiting });
    savePart(id, part);
    if (unparking) parkedLib.unblockDependants(listParts(id), (p) => savePart(id, p));
    thread(text || txt);
    task.needsInput = listParts(id).some((p) => p.status === NEEDS_INPUT);
    saveTask(task);
    setImmediate(tick);
    return { ok: true, part: part.n, decision, status };
  };
  if (decision === 'dismiss') return close('done', 'marked done by the user', 'Marked done.');
  if (decision === 'park') return close(parkedLib.PARKED, parkedLib.park(part, text), 'Parked.');   // blocks its dependants and merges
  if (ask.source === reviewSeat.SOURCE) return close('queued', reviewSeat.KEPT_WAITING, 'Keep waiting.');   // keep waiting, approve, deny or an answer that names no seat: back in line for a seat that built none of the work; HQ asked, so no session is resumed
  if (decision === 'deny' && RETRY_SOURCES.has(ask.source)) return close('failed', 'stopped by the user', 'Stopped.');
  const what = (ask.blocked || []).map((x) => x.action).filter(Boolean).join('; ') || oneLine(ask.question).slice(0, 300).replace(/[\s?.!]+$/, '') || 'the step you asked about';
  let msg = decision === 'approve' && RETRY_SOURCES.has(ask.source) ? `${who} says: go on.`
    : decision === 'approve' ? `${who} approves: ${what}. Go ahead.`
    : decision === 'deny' ? `${who} denies: ${what}. Find another way or stop.`
    : from === 'owner' ? `The user answers: ${text}` : text;
  if (text && decision !== 'answer') msg += from === 'owner' ? `\n\nThe user adds: ${text}` : `\n\n${text}`;
  msg += '\n\nContinue the part from where you stopped, then give your final report.';
  if (decision === 'approve') part.allowedTools = [...new Set([...(part.allowedTools || []), ...(ask.blocked || []).map(allowRule).filter(Boolean)])];
  part.replies = [...(part.replies || []), reply()];
  part.followups = [...(part.followups || []), msg];
  Object.assign(part, { status: 'queued', followup: msg, notes: null, needsInput: null, errors: 0, waiting: `resuming with the reply from ${who}` });
  // the session lives in the seat's config folder: resume there unless the seat is resting
  if (part.sessionSeat && !restingUntil(part.sessionSeat)) part.pinned = part.sessionSeat;
  savePart(id, part);
  if (unparking) parkedLib.unblockDependants(listParts(id), (p) => savePart(id, p));   // its blocked dependants queue again
  thread(text || (decision === 'approve' ? 'Approved.' : 'Denied.'));
  raiseBudget(task, `part ${part.n} can continue`);
  task.needsInput = listParts(id).some((p) => p.status === NEEDS_INPUT);
  Object.assign(task, { status: 'running', finalStatus: null });
  saveTask(task);
  ACTIVE.add(id);
  setImmediate(tick);
  return { ok: true, part: part.n, decision, sessionId: part.sessionId, seat: part.pinned || part.sessionSeat };
}
// flow/seat-place.mjs reroute: POST /api/tasks/:id/reply { part, decision:
// 'reroute', seat, by }, or an answer that starts with reroute and a seat name. Moves a queued, waiting or needs-input
// part to the named seat: bound there (part.seatBind), its session, follow-up and seat wait cleared, so its next start is
// a fresh session with the full worker prompt; its worktree and branch stay. Refused in plain words (400 a seat that
// cannot be named, 409 a part that cannot move or a seat that built the work a review part checks).
function rerouteReply(id, b, seat, from = 'owner') {
  const task = loadTask(id);
  if (!task) throw new HttpError(404, 'no such task');
  const n = b.part != null && b.part !== '' ? Number(b.part) : null;
  const part = n === null ? listParts(id).find((p) => p.status === NEEDS_INPUT) : Number.isInteger(n) && n > 0 ? loadPart(id, n) : null;
  if (!part) throw new HttpError(n === null ? 409 : 404, n === null ? 'nothing on this task is waiting for the user' : 'no such part');
  const actor = NY.normalizeBy(from !== 'owner' ? from : b.by);
  const live = JOBS.get(`${id}/work/${part.n}`) || null;   // a claimed start (queued on disk until startWork saves it running) or a run: no move, as giveBack skips it
  const r = reviewSeat.reroute(task, part, seat, { seats: Object.keys(seatFacts()), loadPart, target: queueTip, by: from !== 'owner' ? from : actor.by, origin: from === 'owner' ? actor.origin : null, text: typeof b.text === 'string' ? b.text.trim().slice(0, 2000) : '', live: live && { seat: live.seat || null, starting: !!live.starting } });
  if (!r.ok) throw new HttpError(r.status, r.error);
  savePart(id, part);
  holds.dropStalls(id, part.n);
  task.messages.push({ from: 'hq', kind: 'reply', part: part.n, decision: 'reroute', text: r.line, time: r.reply.time });
  task.needsInput = listParts(id).some((p) => p.status === NEEDS_INPUT);
  saveTask(task);
  ACTIVE.add(id);
  setImmediate(tick);
  return r.result;
}
// GET /api/inbox: every open needs_input part across tasks, newest first. parked (GET /api/inbox?parked=1, the
// dashboard's Needs you card) also lists each parked part of a task not cancelled, with parked {since, reason}
// (parked.mjs parkedAsk and parkedRow): an answer on it un-parks it (replyTask). Without it the answer is as before.
// Hundreds of task folders per call make a slow read, so a finished task (done or failed) whose task.json and
// updated are both over INBOX_PARKED_DAY_MS old has its parts read no more (a parked part settles its task, so a
// recent done task can hold one), and task.json is re-read only when its mtime or size changed (INBOX_TASKS).
const INBOX_PARKED_DAY_MS = 24 * 3600 * 1000;
const INBOX_TASKS = new Map();   // id -> { m, s, t }
function inboxTask(id) {
  let st; try { st = fs.statSync(tdir(id, 'task.json')); } catch { INBOX_TASKS.delete(id); return null; }
  const c = INBOX_TASKS.get(id);
  if (c && c.m === st.mtimeMs && c.s === st.size) return c;
  const e = { m: st.mtimeMs, s: st.size, t: loadTask(id) };
  INBOX_TASKS.set(id, e);
  return e;
}
// the parts of a task the inbox reads, each status.json re-read only when its mtime or size changed (a stat is far
// cheaper than a read on Windows). Read only: never saved.
const INBOX_PARTS = new Map();   // status.json path -> { m, s, p }
function inboxParts(id) {
  let ns = [];
  try { ns = fs.readdirSync(tdir(id, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch {}
  return ns.map((n) => {
    const f = tdir(id, 'parts', String(n), 'status.json');
    const st = fs.statSync(f, { throwIfNoEntry: false });
    if (!st) { INBOX_PARTS.delete(f); return null; }
    const c = INBOX_PARTS.get(f);
    if (c && c.m === st.mtimeMs && c.s === st.size) return c.p;
    const p = readJson(f);
    INBOX_PARTS.set(f, { m: st.mtimeMs, s: st.size, p });
    return p;
  }).filter(Boolean);
}
const inboxOld = (e, now) => TASK_DONE.has(e.t.status) && now - Math.max(e.m, Date.parse(e.t.updated || '') || 0) > INBOX_PARKED_DAY_MS;
function inboxView({ parked = false } = {}) {
  const now = Date.now();
  let ids = [];
  try { ids = fs.readdirSync(tasksRoot()).filter((d) => ID_RE.test(d)).sort().reverse().slice(0, 300); } catch {}
  const items = [];
  const row = (id, t, p, ni, more = {}) => ({
    taskId: id, part: p.n, seat: ni.seat || p.owner, title: p.title, text: oneLine(t.text).slice(0, 200), mode: t.mode, project: t.project,
    question: ni.question, blocked: (ni.blocked || []).map((x) => ({ action: x.action, reason: x.reason })), options: ni.options || [],
    // the Console's source line ("Was blocked by auto mode", "Looks like a question") needs it on the card
    source: typeof ni.source === 'string' ? ni.source : null,
    asked: ni.asked, time: ni.asked, sessionId: ni.sessionId || p.sessionId || null, ...more,
  });
  for (const id of ids) {
    const e = inboxTask(id), t = e?.t;
    if (!t) continue;
    const asks = !TASK_DONE.has(t.status) && t.needsInput, parks = parked && t.status !== 'cancelled' && !inboxOld(e, now);
    if (!asks && !parks) continue;
    for (const p of inboxParts(id)) {
      if (asks && p.status === NEEDS_INPUT && p.needsInput) items.push(row(id, t, p, p.needsInput));
      else if (parks && p.status === parkedLib.PARKED) items.push(row(id, t, p, parkedLib.parkedAsk(p), parkedLib.parkedRow(p)));
    }
  }
  return items.sort((a, b) => String(b.asked).localeCompare(String(a.asked)));
}
function cancelTask(id) {
  const task = loadTask(id);
  if (!task) throw new HttpError(404, 'no such task');
  if (TASK_DONE.has(task.status)) return;
  task.status = 'cancelled';
  task.needsInput = false;
  for (const j of [task.planner, task.summary]) if (j && !['done', 'failed'].includes(j.status)) j.status = 'cancelled';
  task.messages.push({ from: 'owner', text: 'Cancelled.', time: new Date().toISOString() });
  saveTask(task);
  for (const part of listParts(id)) if (!PART_DONE.has(part.status)) { Object.assign(part, { status: 'cancelled', waiting: 'cancelled by the user' }); savePart(id, part); }
  for (const job of [...JOBS.values()]) if (job.id === id) job.handle.kill();
  ACTIVE.delete(id);
  closeItems(task);
}

// ---------- pause plumbing (the watcher and the guard API call these) ----------
// runtime/paused-seats.json {"seats": {"<seat>": {since, rule, task, part, reason}}} (missing file =
// none) is written by the watcher and the guard API: runJob counts those seats as busy, so no run
// starts on them. A paused part (status paused, part.paused {since, rule, reason}) never starts and
// keeps its task open until main re-queues it; a run it had is killed and its end keeps it paused.
export function pausedSeats() {
  const seats = readJson(path.join(ENV, 'runtime', 'paused-seats.json'))?.seats;
  return seats && typeof seats === 'object' ? Object.keys(seats).filter((s) => seats[s]) : [];
}
function markPaused(taskId, n, { rule = null, reason = '' } = {}) {
  const id = String(taskId || ''), k = Number(n);
  if (!ID_RE.test(id) || !Number.isInteger(k) || k < 1) return false;
  const task = loadTask(id), part = loadPart(id, k);
  if (!task || !part || TASK_DONE.has(task.status) || PART_DONE.has(part.status)) return false;
  if (part.status === 'paused') return true;
  const now = new Date().toISOString();
  const why = oneLine(reason).slice(0, 300);
  Object.assign(part, { status: 'paused', paused: { since: now, rule: rule || null, reason: why }, waiting: `paused${rule ? ` (${rule})` : ''}: ${why || 'no reason given'}; only you can re-queue it` });
  savePart(id, part);
  task.needsInput = listParts(id).some((p) => p.status === NEEDS_INPUT);
  task.messages.push({ from: 'hq', part: k, text: `Part ${k} paused${rule ? ` (${rule})` : ''}: ${why || 'no reason given'}. Only you can re-queue it.`, time: now });
  saveTask(task);
  return true;
}
// Pause one part and kill its running job. false when there is no such open part.
export function pausePart(taskId, n, { rule = null, reason = '' } = {}) {
  if (!markPaused(taskId, n, { rule, reason })) return false;
  for (const kind of ['work', 'critic']) JOBS.get(`${taskId}/${kind}/${Number(n)}`)?.handle.kill();
  return true;
}
// Kill every run on a seat; each interrupted part is paused, so it does not move to another seat.
// Planner and summary runs go back to their queue. Returns the number of runs killed.
export function stopSeatRuns(seat, { rule = null, reason = '' } = {}) {
  let killed = 0;
  for (const job of [...JOBS.values()]) {
    if (job.seat !== seat) continue;
    if (job.kind === 'work' || job.kind === 'critic') markPaused(job.id, job.n, { rule, reason });
    job.handle.kill();
    killed++;
  }
  return killed;
}
// Main puts a paused part back in the queue. false when it is not paused.
// followup (optional) becomes part.followup, the resumed session's next prompt (a seat unpause names the
// rule and its allowed alternative there). A part parked on paused parts (pause-wait.mjs) un-parks at once
// when none of its dependencies is paused any more.
export function requeuePart(taskId, n, by = 'main', { followup = null } = {}) {
  const id = String(taskId || ''), k = Number(n);
  if (!ID_RE.test(id) || !Number.isInteger(k) || k < 1) return false;
  const task = loadTask(id), part = loadPart(id, k);
  if (!task || !part || part.status !== 'paused' || TASK_DONE.has(task.status)) return false;
  const now = new Date().toISOString();
  const who = oneLine(by || 'main').slice(0, 40);
  part.pauses = [...(part.pauses || []), { ...part.paused, requeued: now, by: who }];
  Object.assign(part, { status: 'queued', paused: null, waiting: `re-queued by ${who}`, seatWaitSince: null });
  if (typeof followup === 'string' && followup.trim()) part.followup = followup;
  if (part.pinned && pausedSeats().includes(part.pinned)) part.pinned = null;
  savePart(id, part);
  task.messages.push({ from: 'hq', part: k, text: `Part ${k} re-queued by ${who}.`, time: now });
  saveTask(task);
  ACTIVE.add(id);
  try { pauseWait.recheck({ task, parts: listParts(id), now: clock(), ...pauseWaitDeps(id) }); } catch (e) { console.error('Partwise dispatch: pause-wait recheck failed:', e.message); }   // after saveTask: its thread line loads the task again
  setImmediate(tick);
  return true;
}
// Every paused part of an open task, oldest task first.
export function pausedParts() {
  let ids = [];
  try { ids = fs.readdirSync(tasksRoot()).filter((d) => ID_RE.test(d)).sort().slice(-300); } catch {}
  const out = [];
  for (const id of ids) {
    const t = loadTask(id);
    if (!t || TASK_DONE.has(t.status)) continue;
    for (const p of listParts(id)) if (p.status === 'paused') out.push({ task: id, part: p.n, title: p.title, seat: p.owner || null, since: p.paused?.since || null, rule: p.paused?.rule || null, reason: p.paused?.reason ?? null });
  }
  return out;
}
// every needs_input and paused part of an open task from memory ([{ task, part }], kept by savePart and saveTask,
// tools/lib/needs-you.mjs waitingNow); null while this process does not run the dispatcher. GET /api/v2/needs-you
// reads it through registerWaiting instead of reading every task folder.
export const waitingParts = (opts = {}) => (DISPATCHER.running ? NY.waitingNow({ ...opts, root: tasksRoot() }) : null);
NY.registerWaiting(waitingParts);

// ---------- views ----------
function liveTail(id, kind, n, fallback) { const j = JOBS.get(`${id}/${kind}/${n}`); return j ? j.tail.slice() : (fallback || []); }
function taskView(id) {
  const task = loadTask(id);
  if (!task) throw new HttpError(404, 'no such task');
  const plan = readJson(tdir(id, 'plan.json'));
  const parts = listParts(id).map((p) => ({
    n: p.n, title: p.title, summary: p.summary || null, persona: p.persona, owner: p.owner, status: p.status, round: p.round, maxRounds: p.maxRounds,   // the planner's plain line
    dependsOn: p.dependsOn, acceptance: p.acceptance,
    kind: p.kind || null, estMinutes: p.estMinutes || null, flex: !!p.flex, group: p.group || null, inputs: p.inputs || [], owns: p.files || [], skipCritic: !!p.skipCritic,
    preferPersona: p.preferPersona || null, modelHint: p.modelHint || null,   // per-part preferences, as plan.json records them
    logTail: liveTail(id, p.status === 'reviewing' ? 'critic' : 'work', p.n, p.logTail),
    files: p.filesChanged || [], branch: p.branch || null, worktree: p.worktree || null, tokensUsed: p.tokensUsed || 0, costUsd: p.costUsd || 0,
    critic: p.critic || null, verdicts: readJson(tdir(id, 'critic', `${p.n}.json`), []), waiting: p.waiting || '',
    landing: partLanding(p, peekQueue, { taskId: id }),   // { state held or landing, text, items } or null (land.mjs; peekQueue runs once per request)
    check: longPart.plainText(p, clock()), splitFrom: p.splitFrom?.part ?? null, splitTo: p.longRun?.split?.to ?? null,   // the 60-minute check in plain words, and the parts a split links
    needsInput: p.status === NEEDS_INPUT && p.needsInput ? { ...p.needsInput, blocked: (p.needsInput.blocked || []).map((x) => ({ action: x.action, reason: x.reason })) } : null,
    sessionId: p.sessionId || null, sessionSeat: p.sessionSeat || null, replies: p.replies || [],
    attempts: (p.attempts || []).map((a) => ({ kind: a.kind, seat: a.seat, round: a.round, started: a.started, ended: a.ended || null, outcome: a.outcome || null, resumed: !!a.resumed, model: a.model || null, requestedModel: a.requestedModel || null })),
  }));
  const stage = (j, kind) => j ? { status: j.status, seat: j.seat || null, waiting: j.waiting || '', logTail: liveTail(id, kind, 0, j.logTail) } : null;
  // while a part waits for a worker slot, the cap in force, who set it and its note (resources.mjs
  // capOrigin) and the enabled seats free now (null while this process runs no dispatcher), so its lane names the cap
  // and says "a free seat" only when every enabled seat is busy (dashboard/lib/vm/plain-summary.js waitingWords)
  const capWait = parts.some((p) => ['queued', 'waiting'].includes(p.status) && waitKind(p.waiting) === 'cap');
  return {
    id, text: task.text, summaryLine: task.summaryLine || null, mode: task.mode, seat: task.seat, project: task.project, status: task.status, created: task.created, updated: task.updated,
    cap: capWait ? { ...capOrigin(), freeSeats: DISPATCHER.running ? idleSeatsNow().length : null } : null,
    tokensUsed: task.tokensUsed || 0, costUsd: task.costUsd || 0, budgetTokens: task.budgetTokens, maxParts: task.maxParts, error: task.error, needsInput: !!task.needsInput,
    planner: stage(task.planner, 'planner'), summary: stage(task.summary, 'summary'), strategy: task.strategy || null,
    priority: task.priority === 1 ? 1 : null, allowModelHints: task.allowModelHints === true,
    rigor: 'regular',   // normal rigor (the task card's Quick or Thorough checks read it)
    plan, parts, messages: task.messages || [], report: readText(tdir(id, 'report.md')),
  };
}
function listView() {
  let ids = [];
  try { ids = fs.readdirSync(tasksRoot()).filter((d) => ID_RE.test(d)).sort().reverse().slice(0, 100); } catch {}
  return ids.map((id) => {
    const t = loadTask(id);
    if (!t) return null;
    const parts = listParts(id);
    // state: the status to show; a running task with nothing at work and a part waiting for a seat
    // or a file is "waiting" (audit B-11)
    const idle = t.status === 'running' && !parts.some((p) => ['running', 'reviewing', NEEDS_INPUT].includes(p.status)) && parts.some((p) => p.status === 'waiting');
    return {
      id, text: oneLine(t.text).slice(0, 200), summaryLine: t.summaryLine || null, mode: t.mode, seat: t.seat, project: t.project, status: t.status, state: idle ? 'waiting' : t.status, created: t.created, updated: t.updated,   // summaryLine, the planner's plain line, null for older, Direct and unit tasks
      tokensUsed: t.tokensUsed || 0, costUsd: t.costUsd || 0, needsInput: !!t.needsInput, rigor: 'regular',   // normal rigor
      counts: { total: parts.length, done: parts.filter((p) => p.status === 'done').length, failed: parts.filter((p) => p.status === 'failed').length, running: parts.filter((p) => ['running', 'reviewing'].includes(p.status)).length, waiting: parts.filter((p) => p.status === 'waiting').length, needsInput: parts.filter((p) => p.status === NEEDS_INPUT).length },
    };
  }).filter(Boolean);
}

// ---------- HTTP ----------
function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
// Work changes only on the server that runs the dispatcher; any other server would start a
// second copy of the work, or fail to stop workers it does not own.
function needDispatcher() { if (!DISPATCHER.running) throw new HttpError(503, `dispatcher not running on this server: ${DISPATCHER.reason}`); }
// Handles /api/tasks* and /api/inbox. body: parsed JSON (object) or the raw string; undefined for GET.
// Returns true when it answered the request. Auth (token, Origin) is the caller's job; an approve or an answer on the
// reply route also passes the peer-process proof here (peer-proof.mjs: 403 when its sender is inside a recorded run).
export async function handleTasksApi(req, res, body) {
  const url = new URL(req.url || '/', 'http://localhost');
  const seg = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (seg[0] !== 'api' || !((seg[1] === 'tasks' && seg.length <= 4) || (seg[1] === 'inbox' && seg.length === 2))) return false;
  await startDispatcher();
  if (typeof body === 'string') { try { body = body.trim() ? JSON.parse(body) : {}; } catch { send(res, 400, { error: 'body is not JSON' }); return true; } }
  const m = req.method;
  try {
    if (seg[1] === 'inbox') {
      if (m === 'GET') return send(res, 200, { items: inboxView({ parked: url.searchParams.get('parked') === '1' }) }), true;
      throw new HttpError(405, 'method not allowed');
    }
    if (seg.length === 2) {
      if (m === 'GET') return send(res, 200, { tasks: listView(), dispatcher: dispatcherState() }), true;
      if (m === 'POST') return needDispatcher(), send(res, 201, { id: createTask(body) }), true;
      throw new HttpError(405, 'method not allowed');
    }
    const id = seg[2];
    if (!ID_RE.test(id) || !fs.existsSync(tdir(id, 'task.json'))) throw new HttpError(404, 'no such task');
    if (seg.length === 3 && m === 'GET') return send(res, 200, taskView(id)), true;
    if (seg[3] === 'message' && m === 'POST') { needDispatcher(); postMessage(id, body); return send(res, 200, { ok: true }), true; }
    if (seg[3] === 'cancel' && m === 'POST') { needDispatcher(); cancelTask(id); return send(res, 200, { ok: true }), true; }
    if (seg[3] === 'reply' && m === 'POST') {
      needDispatcher();
      const refused = await answerRefusal(req, body);
      if (refused) throw new HttpError(403, refused);
      return send(res, 200, replyTask(id, body)), true;
    }
    throw new HttpError(seg.length === 3 || ['message', 'cancel', 'reply'].includes(seg[3]) ? 405 : 404, 'not found');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error('Partwise dispatch API error:', e);
    send(res, e.status || 500, { error: e instanceof HttpError ? e.message : `server error: ${oneLine(e.message).slice(0, 200)}` });
  }
  return true;
}

// ---------- claim before write ----------
// Two parts that each ask for the next unpublished item could write the same one, or one another part has already
// shipped. A part whose
// title, prompt or acceptance asks for the next unpublished (unshipped, unwritten, unposted) item gets claimLine in its
// prompt (workerPrompt): before it writes, it runs this file's claim command in its worktree of the repo the item goes in.
// claimNext skips every candidate that is a file or folder name on origin/<target> (or on <target>, which a landing may
// not have pushed yet), in the files of an open merge-queue item of the same repo (any state but landed, failed or
// dropped) or in another part's claim that still holds, and claims the first free one, so a second part sees the claim
// and takes the next.
//   unpublishedAsk(part)   the kind word ('guide', 'page', 'post'; 'item' when no plain word follows) when the part asks
//                          for the next unpublished item, else null
//   itemKey(name)          a name's key: its last path segment without an extension, lowercase, a-z, 0-9 and hyphens
//                          ("First steps guide" and docs/guides/first-steps-guide.md are one key)
//   claimsDir(env, repo)   <env>\runtime\claims\<repo folder name>-<8 hex of its path>, one <key>.<gen>.json per claim
//   claimNext(o)           { env, repo, target, candidates, task, part, seat, now } -> { item, key, file, mine, from, line,
//                          claim, skipped: [{ item, why }] }, item null when none is free; o.beforeLink (tests only) runs
//                          between the claims read and the create
//   claimLine(task, part)  the prompt line, '' for a part that does not ask, for a QA, merge (steward) or report part
//   claimCommand(argv)     the CLI below: exit 0 claimed (or already this part's), 3 none free, 2 usage or no repo
// A claim { item, key, repo, target, task, part, seat, at } holds while its part works (any status but done, failed or
// cancelled) and for CLAIM_HOLD_H hours from its time once that part is done or failed or when it names no part (by then
// a done part's work is on main or in the queue, which the other checks see, and a failed part's may go on in an
// fix part or after a follow-up); a cancelled part's, or any part's of a cancelled task, holds nothing. A new claim is the
// next generation number, made by a hard link that fails when the name exists, so two parts that read the same claims at
// once never both take one item: the second reads again and sees the first's claim. The newest generation decides: a
// claim made while the older ones held nothing owns the item, and no older claim wins over it, not even the asking part's
// own (a failed part queued again finds the claim another part made meanwhile). A part's line of work (claimLineOf) is
// one claimant: the part, the long-part split it was split from (part.splitFrom) and the part its fix task fixes
// (revise-limit.mjs fixOfTask), followed back; a part carrying on an older part's newest claim takes it as a new
// generation of its own (from), and a part whose newest claim is held by a part carrying it on gets that one (line).
export const CLAIM_HOLD_H = 48;
const CLAIM_SCRIPT = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const CLAIM_USAGE = 'Usage: node tools/lib/dispatch.mjs claim [--repo <dir>] [--target <branch>] [--task <id>] [--part <n>] [--seat <seat>] [--no-fetch] <item> [<item> ...]';
const UNPUBLISHED_RES = [
  /\bnext\s+(?:\d+\s+|few\s+)?(?:un(?:published|shipped|written|posted|released)|not[- ]yet[- ](?:published|shipped|written|posted|live))\b(?:\s+([a-z][a-z-]*))?/i,
  /\bnext\s+([a-z][a-z-]*)(?:\s+[a-z][a-z-]*)?\s+(?:(?:that|which)\s+(?:is|has)(?:\s+not|n't)\s+(?:yet\s+)?(?:been\s+)?|not\s+yet\s+)(?:published|shipped|written|posted|live)\b/i,
];
const NOT_KIND = new Set(['one', 'ones', 'item', 'items', 'to', 'in', 'on', 'of', 'for', 'from', 'and', 'or', 'the', 'a', 'an', 'yet', 'that', 'which']);
export function unpublishedAsk(part) {
  const text = [part?.title, part?.prompt, ...(Array.isArray(part?.acceptance) ? part.acceptance : [])].filter((s) => typeof s === 'string').join('\n');
  for (const re of UNPUBLISHED_RES) {
    const m = re.exec(text);
    if (m) { const w = String(m[1] || '').toLowerCase(); return w && !NOT_KIND.has(w) ? w : 'item'; }
  }
  return null;
}
const slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
export function itemKey(name) {
  const seg = String(name ?? '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
  return slugOf(seg.replace(/\.[a-z0-9]{1,6}$/i, ''));
}
// every key a repo path holds: each folder name, and the file name without its extension
const pathKeys = (f) => { const segs = String(f).split('/').filter(Boolean); return segs.map((s, i) => (i === segs.length - 1 ? itemKey(s) : slugOf(s))).filter(Boolean); };
const samePathC = (a, b) => !!a && !!b && path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
const readFresh = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };   // never DS's memory: claims are other processes' writes
function claimGit(cwd, args) {
  try { return execFileSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }); }
  catch { return null; }
}
export function claimsDir(env, repo) {
  const abs = path.resolve(String(repo));
  return path.join(env, 'runtime', 'claims', `${slugOf(path.basename(abs)) || 'repo'}-${crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8)}`);
}
const claimKeyOf = (c) => (ID_RE.test(String(c?.task || '')) && Number.isInteger(c.part) ? `${c.task}/${c.part}` : null);
function itemClaimHolds(env, c, now) {
  const k = claimKeyOf(c);
  const p = k ? readFresh(path.join(env, 'tasks', c.task, 'parts', String(c.part), 'status.json')) : null;
  if (p?.status === 'cancelled' || (k && readFresh(path.join(env, 'tasks', c.task, 'task.json'))?.status === 'cancelled')) return false;   // stopped on purpose: the item is free
  if (p && !PART_DONE.has(p.status)) return true;   // its part still works on it, however long
  const at = Date.parse(c?.at);
  return Number.isFinite(at) && now - at < CLAIM_HOLD_H * 3600e3;   // done or failed, or no part known: by its age
}
// The 'task/part' keys of a part's line of work: the part, the part a long-part split made it from (same task) and the
// part its fix task fixes, each followed back (at most 12 keys)
function claimLineOf(env, task, part) {
  const keys = new Set();
  const todo = claimKeyOf({ task, part }) ? [[task, part]] : [];
  while (todo.length && keys.size < 12) {
    const [t, p] = todo.shift();
    if (keys.has(`${t}/${p}`)) continue;
    keys.add(`${t}/${p}`);
    const split = readFresh(path.join(env, 'tasks', t, 'parts', String(p), 'status.json'))?.splitFrom?.part;
    if (Number.isInteger(split)) todo.push([t, split]);
    const fix = reviseLimit.fixOfTask(readFresh(path.join(env, 'tasks', t, 'task.json')));
    if (fix && claimKeyOf(fix)) todo.push([fix.task, fix.part]);
  }
  return keys;
}
function readClaims(dir, key) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const f of names) {
    const m = /^(.+)\.(\d+)\.json$/.exec(f);
    if (!m || m[1] !== key) continue;
    const file = path.join(dir, f);
    let claim = readFresh(file);
    if (!claim || typeof claim !== 'object') { let at = null; try { at = fs.statSync(file).mtime.toISOString(); } catch {} claim = { at }; }   // unreadable: held by its age
    out.push({ gen: Number(m[2]), file, claim });
  }
  return out.sort((a, b) => a.gen - b.gen);
}
// the whole file appears at once or not at all: written aside, then hard-linked to its name (fails when the name exists)
function linkNew(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  try { fs.linkSync(tmp, file); return true; }
  catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}
const sameClaimant = (c, rec) => !!rec.task && c?.task === rec.task && c?.part === rec.part;
const holderWords = (c) => `${c?.task ? `task ${c.task}${c.part != null ? ` part ${c.part}` : ''}` : 'a claim with no task'}${c?.seat ? ` (${c.seat})` : ''}${Number.isFinite(Date.parse(c?.at)) ? ` since ${localWords(c.at)}` : ''}`;
function shippedHits(repo, refs, keys) {
  const hits = new Map();
  for (const ref of [...new Set(refs)]) {
    const out = claimGit(repo, ['ls-tree', '-r', '--name-only', '-z', ref]);
    if (out == null) continue;   // no such ref (no origin, or no local branch of that name)
    for (const f of out.split('\0')) for (const k of f ? pathKeys(f) : []) if (keys.has(k) && !hits.has(k)) hits.set(k, { ref, path: f });
  }
  return hits;
}
function queueHits(env, repo, keys) {
  const hits = new Map();
  let items = [];
  try { items = peekQueue(env).items || []; } catch {}
  for (const it of items) {
    if (!it || ['landed', 'failed', 'dropped'].includes(it.state) || !samePathC(it.repo, repo)) continue;   // a done item holds its branch no more
    for (const f of Array.isArray(it.files) ? it.files : []) for (const k of pathKeys(f)) if (keys.has(k) && !hits.has(k)) hits.set(k, { id: it.id, branch: it.branch, state: it.state, file: f });
  }
  return hits;
}
export function claimNext({ env = ENV, repo, target = 'main', candidates = [], task = null, part = null, seat = null, now = Date.now(), beforeLink = null } = {}) {
  const wanted = [], seen = new Set();
  for (const c of candidates) { const key = itemKey(c); if (key && !seen.has(key)) { seen.add(key); wanted.push({ item: String(c).trim(), key }); } }
  const keys = new Set(wanted.map((w) => w.key));
  const shipped = shippedHits(repo, [`origin/${target}`, target], keys), queued = queueHits(env, repo, keys);
  const dir = claimsDir(env, repo);
  const n = part == null || part === '' ? NaN : Number(part);
  const rec = { repo: path.resolve(String(repo)), target, task: task || null, part: Number.isInteger(n) ? n : null, seat: seat || null };
  const myKey = claimKeyOf(rec), back = claimLineOf(env, rec.task, rec.part);   // back: this part and the parts it carries on
  const onMyLine = (c) => { const k = claimKeyOf(c); return !!k && !!myKey && (back.has(k) || claimLineOf(env, c.task, c.part).has(myKey)); };
  const skipped = [];
  for (const w of wanted) {
    const s = shipped.get(w.key), q = queued.get(w.key);
    if (s) { skipped.push({ item: w.item, why: `on ${s.ref}: ${s.path}` }); continue; }
    if (q) { skipped.push({ item: w.item, why: `in merge queue item ${q.id} (${q.branch}, ${q.state}): ${q.file}` }); continue; }
    let holder = null;
    for (let i = 0; i < 10 && !holder; i++) {
      const have = readClaims(dir, w.key), top = have.at(-1) || null;
      let from = null;
      if (top && onMyLine(top.claim)) {   // the newest claim is this part's line of work
        if (sameClaimant(top.claim, rec)) return { item: w.item, key: w.key, file: top.file, mine: true, from: null, line: null, claim: top.claim, skipped };
        if (!back.has(claimKeyOf(top.claim))) return { item: w.item, key: w.key, file: top.file, mine: true, from: null, line: top.claim, claim: top.claim, skipped };   // a part carrying this one on holds it: never taken back
        from = top.claim;   // the part this one carries on: a new generation of its own below
      } else {
        holder = [...have].reverse().find((h) => !onMyLine(h.claim) && itemClaimHolds(env, h.claim, now))?.claim || null;   // the newest claim of another line that holds
        if (holder) break;
      }
      const file = path.join(dir, `${w.key}.${(top?.gen || 0) + 1}.json`);
      const claim = { item: w.item, key: w.key, ...rec, at: new Date(now).toISOString() };
      if (typeof beforeLink === 'function') beforeLink(file);
      if (linkNew(file, `${JSON.stringify(claim, null, 2)}\n`)) return { item: w.item, key: w.key, file, mine: false, from, line: null, claim, skipped };
    }
    skipped.push({ item: w.item, why: holder ? `claimed by ${holderWords(holder)}` : 'its claims kept changing: run it again' });
  }
  return { item: null, key: null, file: null, mine: false, from: null, line: null, claim: null, skipped };
}
export function claimLine(task, part) {
  if (qa.isQaPart(part) || ['merge', 'report'].includes(part?.kind)) return '';   // they write no new item: a claim would only keep one from its writer
  const kind = unpublishedAsk(part);
  if (!kind) return '';
  return `Claim before write: this part asks for the next unpublished ${kind}, and no two parts may write the same one. Before you write it, list your candidates in order (the file or folder name each would get, for example first-steps-guide), then in your worktree of the repo it goes in (elsewhere add --repo "<that repo's folder>") run: node "${CLAIM_SCRIPT}" claim --task ${task.id} --part ${part.n} <name> [<name> ...]. It fetches origin in your worktree, skips every name already on origin/<default branch> or the local default branch, in an open merge-queue item of that repo or claimed by another part, claims the first free one for this part and prints it (exit 0); exit 3 means none was free: run it again with further candidates. Write only the item it claimed, and put its "claimed:" line in your report.`;
}
// the repo a folder belongs to: the main checkout of its worktree (the merge queue's item.repo), or null
function repoOf(dir) {
  const common = claimGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return null;
  const c = path.resolve(dir, common.trim());
  if (path.basename(c).toLowerCase() === '.git') return path.dirname(c);
  const top = claimGit(dir, ['rev-parse', '--show-toplevel']);
  return top ? path.resolve(top.trim()) : null;
}
function defaultTarget(repo) {
  const head = (claimGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) || '').trim().replace(/^origin\//, '');
  return head || (claimGit(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']) != null ? 'main' : 'master');
}
export function claimCommand(argv = [], { env = ENV, cwd = process.cwd(), now = Date.now(), log = console.log } = {}) {
  const args = [...argv];
  const opt = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? null; };
  const on = (n) => { const i = args.indexOf(n); if (i >= 0) args.splice(i, 1); return i >= 0; };
  const repoArg = opt('--repo'), targetArg = opt('--target'), task = opt('--task') || process.env.HQ_TASK || null;
  const part = opt('--part') ?? process.env.HQ_PART ?? null, seat = opt('--seat') || process.env.HQ_SEAT || null, noFetch = on('--no-fetch');
  const names = args.filter((a) => a && !a.startsWith('--'));
  if (!names.length) { log(CLAIM_USAGE); return 2; }
  const repo = repoOf(repoArg ? path.resolve(repoArg) : cwd);
  if (!repo) { log(`claim: ${repoArg || cwd} is in no git repo. Run it in your worktree of the repo the item goes in, or add --repo <that repo's folder>.`); return 2; }
  const target = targetArg || defaultTarget(repo);
  // fetch only in a worktree of the caller's own (a linked worktree of this repo), never in a main checkout
  const top = claimGit(cwd, ['rev-parse', '--show-toplevel'])?.trim();
  const ownWorktree = !!top && samePathC(repoOf(cwd), repo) && !samePathC(top, repo);
  let fetched = `origin/${target} as last fetched (${noFetch ? '--no-fetch' : 'run it in your own worktree to fetch first'})`;
  if (ownWorktree && !noFetch) fetched = claimGit(cwd, ['fetch', '--quiet', 'origin', target]) != null ? `fetched origin/${target}` : `origin/${target} as last fetched (the fetch failed)`;
  const r = claimNext({ env, repo, target, candidates: names, task, part, seat, now });
  const how = r.line ? ', held by the part that carries this one on' : r.mine ? ', already this part\'s' : r.from ? `, carrying on the claim of ${holderWords(r.from)}` : '';
  const lines = r.item ? [`claimed: ${r.item} (${holderWords(r.claim)}${how}; ${path.relative(env, r.file)})`] : [`none free among ${names.length} candidate(s) in ${repo}: pick further candidates and run it again`];
  lines.push(`checked: ${fetched}, ${target}, the open merge-queue items of ${repo}, the claims in ${path.relative(env, claimsDir(env, repo))}`);
  for (const s of r.skipped) lines.push(`skipped: ${s.item}: ${s.why}`);
  log(lines.join('\n'));
  return r.item ? 0 : 3;
}

// For tests and the CLI.
export const _internals = { askOwner, verdictReady, judgeVerdict, parseVerdict, verdictSchema, setVerdict: (m) => { VERDICT = m || null; }, onWorkDone, startCritic, onCriticDone, onSummaryDone, toolCallText, JOBS, ACTIVE, DISPATCHER, setClock: (fn) => { clock = typeof fn === 'function' ? fn : () => Date.now(); }, moveAfterMs, tryLock, releaseLock, checkLock, lockRetry: () => ({ armed: !!LOCK.timer, ms: LOCK.ms, lostAt: LOCK.lostAt }), setLockTimers: (t) => { LOCK.timers = t || globalThis; }, LOCK_RETRY_MS, LOCK_RETRY_MAX_MS, createTask, taskView, listView, cancelTask, postMessage, replyTask, inboxView, needsInputOf, allowRule, memoryDenial, memorySkip, answersMemoryQuestion, MEMORY_RULE, MEMORY_ANSWER, PROBE_RULE, HEADLESS_RULES, WORKER_RULES, CRITIC_SYSTEM, tick, runJob, track, recover, resolveProject, checkPlan, plannerPrompt, PLANNER_SYSTEM, plannerSystem, workerSystem, workerPrompt, criticPrompt, criticFolders, summaryPrompt, maxWorkers, fileKey, keysOverlap, SCRATCH_ENV, REAL_HQ, scratchServer, shortTicket, SHORT_LATER, ensureWorktree, queueTarget, partBase, queueTip };   // test seams: scratchServer (whose state folder is a scratch one); queueTarget, partBase and queueTip (a code part's base); summaryPrompt (the prompts); shortTicket (the short-run slot); onSummaryDone and toolCallText (a report run that writes its tool calls as text); ensureWorktree (the worktree start cases); workerSystem (the part line); runJob and track (two starts of one part, a run over a live one)
// node tools/lib/dispatch.mjs claim ... (the command claimLine names); importing this module runs nothing here
if (path.resolve(process.argv[1] || '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'claim') process.exitCode = claimCommand(rest);
  else { console.log(CLAIM_USAGE); process.exitCode = 2; }
}
