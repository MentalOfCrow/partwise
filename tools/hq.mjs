#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Partwise's HQ: the shared nervous system of your runs. You call it, Claude Code hooks call it, and it builds the
// dashboard. One sign-in, yours: nothing in here signs anyone in. Run it as: node tools/hq.mjs <command>
//
//   hook <SessionStart|UserPromptSubmit|Stop|SessionEnd>   for Claude Code hooks (reads stdin JSON); nothing for you to do here
//   say <to> <text...>      drop a line into a live run's inbox (task:<id>/<n>), or to main or all; "END: <reason>" asks it to wrap up
//   queue                   unmerged agents/* branches across your projects, then the merged ones you can delete
//   flag <high|medium|low> <title> [detail] [--repo R] [--branch B] [--task T]   raise a flag on your dashboard
//   resolve <flagId> [note] mark a flag resolved
//   merged <repo> <branch> <sha> [summary]   tell every run about a merge into a default branch, and log it as an event
//   land [list | <task id> <part>]   one land pass (parts that passed review and got your yes), one part, or the land records (lib/land.mjs)
//   left <minutes> "<done>" "<left>"   a run answers the part check: about how many minutes are left, what is done, what is not
//   leaks [--kill]          the processes the leak rules match
//   build [--open] [--from-hook]   rebuild dashboard/data.js (and open the dashboard); --from-hook skips headless runs
//   serve [port] [--quiet] [--lan]  serve the dashboard, live data and the /api on 127.0.0.1 (default tools/lib/ports.mjs HQ_SERVER_PORT); --lan: on every interface, only with PARTWISE_LAN_TOKEN set (32+ characters), which LAN clients send as the password (any user name) or a Bearer token; trusted networks only
//   (to start and stop the server in the background: node bin/partwise.mjs start, and stop for the one it started)
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENV, PROJECTS_ROOT, CLAUDE_EXE, PATHS, ROLES, CODE_ROOT, CODE_DASH, IS_SCRATCH, PROJECTS as CONFIG_PROJECTS, DISPLAY_NAME, configNote, signInDir, readPolicy, readResting, installScratchGuard } from './lib/config.mjs';
import { writeEvent } from './lib/events.mjs';
import { deliverSay } from './lib/inbox.mjs';   // say reaches live runs' inboxes; END: sets the end request
import { redactText } from './lib/redact.mjs';   // say masks secrets before they reach comms/LIVE.md
import * as taskIndex from './lib/task-index.mjs';   // the open-task index (readTasks, the warm-up before listen) and the nightly archive
import { applyFailFast } from './lib/git-failfast.mjs';
import { HQ_SERVER_PORT } from './lib/ports.mjs';   // the default server port
import { serveOptions, checkRequest, securityHeaders } from './lib/http-guard.mjs';   // serve's bind host, LAN token, Host, Origin and CSRF checks, answer headers
import { localStamp } from './lib/local-time.mjs';   // HQ's own stamps, in the user's zone (timeZone key, else the machine's)
// What an empty setup has, for the server start, its dashboard build and the overview route (lib/empty-state.mjs says
// what each one answers). One line, so the import block stays plain imports (tests/server/git-failfast.mjs 2b reads it).
import { localDay as machineDay, seatParts, allParts, mapBusyState, liveTail, claudeAliveIn } from './lib/empty-state.mjs';
// node:http is imported where it is used (serve): loading it costs the hooks about 50 ms.
// run as HQ (the server, a command, a hook), git fails at once instead of waiting on a hidden sign-in prompt; a process that only imports hq.mjs keeps its env
if (path.resolve(process.argv[1] || '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) applyFailFast();

// The env root and every path come from lib/config.mjs (HQ_ENV, scratch rules); re-exported here
// because the other modules import them from hq.mjs.
export { ENV, PROJECTS_ROOT, CLAUDE_EXE, ROLES };
// the run's own label (HQ_SEAT: the slot a run Partwise started runs on); '' outside such a run
const runLabel = () => String(process.env.HQ_SEAT || '').trim();
// the one sign-in's row in the dashboard data: you, never a worker list
const SIGN_IN = Object.freeze({ seat: 'main', role: 'main' });
const P = PATHS;

// Optional modules plug in when their files exist: the usage-limits module (lib/, named 'usage' below), lib/api/guard.mjs
// (serves /api/v2/guard) and the v2 areas. Loaded on first need, not at import: hooks stay fast, and a module that
// imports hq.mjs back cannot deadlock on a top-level await. Without them everything else still works.
let usageLib = null, guardLib = null, optionalReady = null;
const optionalErrors = {};
// v2 glue: lib/api/<name>.mjs, asked in this order for every /api/v2/ request (see api in serve)
const V2_MODULES = ['events', 'pause', 'overview', 'holds', 'reserve'];   // reserve: the weekly reserve's read, setting and one-part override (lib/api/reserve.mjs)
const v2Libs = [];
let notesLib = null;   // lib/api/notes.mjs, handleNotesApi (see api in serve)
export function loadOptional() {
  // a missing file is skipped; any other load error (a broken import inside it too) is reported
  const one = (name, set) => import(`./lib/${name}.mjs`).then(set, (e) => { if (e?.code !== 'ERR_MODULE_NOT_FOUND' || exists(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', `${name}.mjs`))) optionalErrors[name] = String(e?.message || e).slice(0, 200); });
  return optionalReady ||= Promise.all([one('usage', (m) => { usageLib = m; }), one('api/guard', (m) => { guardLib = m; }), one('api/notes', (m) => { notesLib = m; }),
    ...V2_MODULES.map((n, i) => one(`api/${n}`, (m) => { v2Libs[i] = m; }))]);
}
export const optionalModules = () => ({ usage: !!usageLib, v2: V2_MODULES.filter((n, i) => v2Libs[i]), errors: { ...optionalErrors } });

// The repos the queue and the dashboard watch: the projects of the user config (lib/config.mjs, config/partwise.local.json),
// each folder resolved under the projects root. deploysOnMain: a push to the default branch goes live somewhere.
const REPOS = CONFIG_PROJECTS.map((p) => ({ name: p.name, rel: p.path, dir: p.dir, deploysOnMain: !!p.deploysOnMain }));

// Transcript folders to project names: the longest folder that holds the cwd wins.
const PROJECTS = CONFIG_PROJECTS.map((p) => [p.dir, p.name]);

// ---------- small helpers ----------
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const ensureDir = (p) => fs.mkdirSync(p, { recursive: true });
const isoNow = () => new Date().toISOString();
const dayKey = (d) => machineDay(d);   // the local day as YYYY-MM-DD (lib/empty-state.mjs localDay), no ICU formatter per record
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
function git(cwd, args) {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); }
  catch { return null; }
}
// The commit the code on disk is at, read from .git files (no process, works in worktrees).
export function codeSha(root = CODE_ROOT) {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(root, readText(gitDir).match(/gitdir:\s*(.+)/)[1].trim());
    const head = readText(path.join(gitDir, 'HEAD')).trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = head.replace(/^ref:\s*/, '');
    const common = exists(path.join(gitDir, 'commondir')) ? path.resolve(gitDir, readText(path.join(gitDir, 'commondir')).trim()) : gitDir;
    for (const d of [gitDir, common]) { const v = readText(path.join(d, ref)).trim(); if (/^[0-9a-f]{40}$/.test(v)) return v; }
    const packed = readText(path.join(common, 'packed-refs')).split(/\r?\n/).find((l) => l.endsWith(' ' + ref));
    return packed ? packed.slice(0, 40) : null;
  } catch { return null; }
}

// ---------- live channel ----------
const LIVE_HEADER = `# Live channel\n\nShort messages to and from runs, newest at the bottom. Write with \`node tools/hq.mjs say <to> "<text>"\`\n(to = task:<id>/<n> for a live run, main or all). A live run also finds the line in its inbox at its next\ntool call. Never edit old lines.\n\n`;
export function say(from, to, text) {
  ensureDir(P.comms);
  if (!exists(P.live)) fs.writeFileSync(P.live, LIVE_HEADER);
  fs.appendFileSync(P.live, `- ${localStamp()} | ${from} -> ${to} | ${redactText(oneLine(text))}\n`);
}

// ---------- run records ----------
// Partwise records only the runs it starts (headless, one file per session, written by the hook); an interactive
// session leaves no record.
export const headlessFile = (sessionId) => path.join(P.presence, 'headless', `${String(sessionId).replace(/[^\w-]/g, '')}.json`);
export function readHeadless() {
  const dir = path.join(P.presence, 'headless');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } }).filter(Boolean);
}
// Headless files of runs that died without SessionEnd (killed, cancelled, crashed) are removed once
// their pid is known to be gone. alive must come from a real check; null keeps the file.
export function pruneHeadless({ alive = pidAlive, now = Date.now() } = {}) {
  const dir = path.join(P.presence, 'headless');
  let removed = 0;
  for (const f of (() => { try { return fs.readdirSync(dir).filter((x) => x.endsWith('.json')); } catch { return []; } })()) {
    const file = path.join(dir, f);
    let h = null; try { h = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const quiet = now - msOf(h?.last_seen || h?.started);
    const gone = !h || (h.pid ? alive(h.pid, h) === false && quiet > 60 * 1000 : quiet > 24 * 3600 * 1000);
    if (gone) { try { fs.unlinkSync(file); removed++; } catch {} }
  }
  return removed;
}
// ---------- seat state: derived when read, never stored ----------
// The hooks only record what happened (activity: turn, idle, waiting, ended). The state is worked
// out at read time, so a session whose hooks went quiet (opened before the Stop hook existed, or
// killed without SessionEnd) decays to idle or offline instead of showing busy for ever.
export const QUIET_MS = 10 * 60 * 1000;          // no hook or transcript activity this long: the turn is over
export const NO_PID_STALE_MS = 3 * 3600 * 1000;  // a record whose pid cannot be checked counts as gone after this
export const STATE_LABELS = { busy: 'Busy', waiting: 'Waiting for you', idle_open: 'Idle, terminal open', idle: 'Idle', offline: 'Offline' };
// The one status vocabulary for seats, sessions,
// tasks and parts. data.js carries { key, word, tone, reason, at } built from these.
export const STATUS = {
  needs_you: { word: 'Needs you', tone: 'amber' },
  working: { word: 'Working', tone: 'active' },
  queued: { word: 'Queued', tone: 'pending' },
  idle: { word: 'Idle', tone: 'neutral' },
  resting: { word: 'Resting', tone: 'rest' },
  off: { word: 'Off', tone: 'muted' },
  error: { word: 'Error', tone: 'red' },
  done: { word: 'Done', tone: 'ok' },
  failed: { word: 'Failed', tone: 'red' },
  cancelled: { word: 'Cancelled', tone: 'muted' },
};
const status = (key, reason = '', at = null) => ({ key, word: STATUS[key].word, tone: STATUS[key].tone, reason, at });
// true or false, null when there is no pid to check. EPERM means the process exists but is not ours.
export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  try { process.kill(n, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : 0; };
// One interactive presence record -> { state, reason }. alive: true, false or null (unknown) for
// its pid. activityAt: a later sign of life than last_seen (the transcript's mtime during a turn).
export function sessionState(p, { now = Date.now(), alive = null, activityAt = 0 } = {}) {
  if (!p || p.status === 'offline' || p.activity === 'ended') return { state: 'offline', reason: p ? 'session ended' : 'no session' };
  if (alive === false) return { state: 'offline', reason: 'process gone' };
  const quiet = now - Math.max(msOf(p.last_seen), msOf(activityAt));
  // every hook records a pid, so a record without one is broken: it never
  // counts as a ready seat once it is quiet past the turn timeout
  if (!p.pid && alive !== true && quiet > QUIET_MS) return { state: 'offline', reason: 'no pid to check, quiet past the timeout' };
  if (alive !== true && quiet > NO_PID_STALE_MS) return { state: 'offline', reason: 'pid not checkable, quiet for hours' };
  if (p.status === 'waiting_for_owner') return { state: 'waiting', reason: 'turn ended on a question' };
  // records from before "activity" existed said "online" for every event: a turn until the quiet timeout
  const turn = p.activity ? p.activity === 'turn' : p.status === 'online';
  if (turn && quiet <= QUIET_MS) return { state: 'busy', reason: p.activity ? 'turn in progress' : 'recent activity (old record)' };
  return { state: alive === true ? 'idle_open' : 'idle', reason: turn ? 'quiet timeout' : 'turn ended' };
}
// A headless worker counts while its claude process lives (cancels and kills leave files behind).
export function headlessRunning(h, { now = Date.now(), alive = null } = {}) {
  if (!h || h.status === 'offline') return false;
  return alive != null ? alive : now - msOf(h.last_seen) <= QUIET_MS;
}
// The seat as the user sees it. running: the dispatcher holds a live child for this seat.
// alive(pid, record) checks one pid. Waiting beats busy beats idle; offline only when nothing is there.
// Carries what the seat works on or asks: task, hqTask, since, question, lastSeen.
export function seatState({ presence = null, headless = [], running = false, now = Date.now(), alive = pidAlive, activityAt = 0 } = {}) {
  const inter = sessionState(presence, { now, alive: presence ? alive(presence.pid, presence) : null, activityAt });
  const live = headless.filter((h) => headlessRunning(h, { now, alive: alive(h.pid, h) })).sort((a, b) => msOf(b.started) - msOf(a.started));
  const work = !!running || live.length > 0;
  const k = inter.state === 'waiting' ? 'waiting' : work ? 'busy' : inter.state;
  const out = { k, label: STATE_LABELS[k], reason: k === 'busy' && inter.state !== 'busy' ? 'headless part running' : inter.reason, interactive: inter.state, headless: work };
  const seen = Math.max(msOf(presence?.last_seen), msOf(activityAt), ...headless.map((h) => msOf(h.last_seen)));
  out.lastSeen = seen ? new Date(seen).toISOString() : null;
  if (k === 'waiting') Object.assign(out, { question: presence.question || '', since: presence.waitingSince || presence.activitySince || null, task: presence.task || '' });
  else if (k === 'busy' && inter.state === 'busy') Object.assign(out, { task: presence.task || '', since: presence.activitySince || null, hqTask: null });
  else if (k === 'busy') Object.assign(out, { task: live[0]?.task || '', hqTask: live[0]?.hqTask || null, since: live[0]?.started || null });
  return out;
}
const readJsonl = (p) => readText(p).split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// ---------- clearing items (CLI resolve and the dashboard's Resolve and Dismiss buttons) ----------
const clearError = (status, message) => Object.assign(new Error(message), { status });
const DASH_BY = `${DISPLAY_NAME}, Partwise dashboard`;   // displayName from the user config (default "you")
// one line in runtime/events.jsonl, the shared event contract {time, type, level, seat, task, part, text, ...extra}.
export function hqEvent({ type, level = 'info', seat = null, task = null, part = null, text = '', ...extra }) {
  return writeEvent({ type, level, seat, task, part, text: oneLine(text), ...extra });   // rotates at 5 MB, unique time (lib/events.mjs)
}
// Raise a flag (the flag CLI, which dispatch.mjs uses too, and lib/health.mjs):
// comms/flags.jsonl, a line to main, and a `flag` event (event: false skips it). Returns the flag id.
let lastFlagMs = 0;
export function raiseFlag({ seat, severity, title, detail = '', repo = null, branch = null, task = null, event = true }) {
  ensureDir(P.comms);
  lastFlagMs = Math.max(Date.now(), lastFlagMs + 1);    // two flags in one millisecond still get two ids
  const id = 'F-' + lastFlagMs.toString(36).toUpperCase();
  const row = { id, time: localStamp(), seat, severity, title: oneLine(title), detail: oneLine(detail), repo, branch, status: 'open' };
  if (task) row.task = oneLine(task);
  fs.appendFileSync(P.flags, JSON.stringify(row) + '\n');
  say(seat, 'main', `FLAG ${id} [${severity}] ${oneLine(title)}`);
  if (event) hqEvent({ type: 'flag', level: { high: 'high', medium: 'warn' }[severity] || 'info', seat, text: `FLAG ${id} [${severity}] ${oneLine(title)}`, id, severity });
  return id;
}
// Mark a flag resolved in comms/flags.jsonl; null when there is no such flag.
export function resolveFlag(id, by, note = '') {
  const rows = readJsonl(P.flags);
  const f = rows.find((r) => r.id === id);
  if (!f) return null;
  Object.assign(f, { status: 'resolved', resolvedBy: by, resolvedAt: localStamp(), resolution: oneLine(note) });
  fs.writeFileSync(P.flags, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
}
// Queue items the user dismissed on the dashboard (runtime/queue-dismissed.json). Only hides the
// branch from the dashboard's queue: no branch or history is touched. Keyed on the branch tip's date,
// so a new commit brings the branch back.
const dismissedFile = () => path.join(P.runtime, 'queue-dismissed.json');
export const queueKey = (repo, branch, date) => `${repo}|${branch}|${date}`;
export function readDismissed() { const j = readJsonFile(dismissedFile()); return Array.isArray(j?.items) ? j.items : []; }
export function dismissQueueItem({ repo, branch, date, by }) {
  if (!REPOS.some((r) => r.name === repo)) throw clearError(400, 'unknown repo');
  if (!/^agents\/[\w.\/-]{1,200}$/.test(String(branch || ''))) throw clearError(400, 'branch must be an agents/ branch');
  if (!date || typeof date !== 'string' || date.length > 40) throw clearError(400, 'date (the branch tip date) is required');
  const items = readDismissed();
  if (!items.some((x) => queueKey(x.repo, x.branch, x.date) === queueKey(repo, branch, date))) items.push({ repo, branch, date, by, at: localStamp() });
  writeJsonFile(dismissedFile(), { items });
  return { repo, branch, dismissed: true };
}

// ---------- questions for the user ----------
// The question a turn ends on, or ''. An explicit "NEEDS YOU: ..." line wins. Otherwise
// only the last line counts, after dropping closing lines ("I'll wait for your answer", "OPTIONS:"),
// and only when it ends in "?" and is not a heading: a report with "What changed?" over a list is
// not a question for the user. Code blocks are ignored.
// A marker that says there is none ("NEEDS YOU: none", n/a, no, or nothing after the colon) is
// ignored, and a turn with only such markers asks nothing, so a green report is not parked for the user.
const WAIT_LINE = /\b(?:I'?ll|I will|I am going to|I'm going to) wait for your\b|^OPTIONS\s*:/i;
const NO_QUESTION = /^[\s_("'-]*(?:none|n\/a|no)?[\s_)"'.!-]*$/i;
export function askedQuestion(text) {
  const lines = String(text || '').replace(/```[\s\S]*?```/g, '').split(/\r?\n/).filter((l) => l.trim()).map((l) => ({
    heading: /^\s*#+\s/.test(l),
    text: l.replace(/[*`]+/g, '').replace(/^\s*(?:>|#+|[-+]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim(),
  })).filter((l) => l.text);
  const marks = lines.map((l) => l.text.match(/^NEEDS YOU\s*:\s*(.*)$/i)?.[1]).filter((m) => m !== undefined);
  const marked = marks.filter((m) => !NO_QUESTION.test(m)).pop();
  if (marked) return marked.slice(0, 500);
  if (marks.length) return '';
  let i = lines.length - 1;
  while (i >= 0 && lines.length - i <= 3 && WAIT_LINE.test(lines[i].text)) i--;
  const last = lines[i];
  return last && !last.heading && /\?["')\]]*$/.test(last.text) ? last.text.slice(0, 500) : '';
}
export function askedOptions(text) {
  const m = String(text || '').match(/^\s*\**OPTIONS\**\s*:\s*(.+)$/im);
  return m ? m[1].replace(/[*`]+/g, '').split('|').map((o) => o.trim()).filter(Boolean).slice(0, 6) : [];
}
// ---------- hooks ----------
function readStdinJson() {
  try {
    let s = fs.readFileSync(0);
    // tolerate UTF-16 (PowerShell pipes) and a byte-order mark
    s = (s[0] === 0xff && s[1] === 0xfe) ? s.toString('utf16le') : s.toString('utf8');
    s = s.replace(/^﻿/, '').trim();
    return s ? JSON.parse(s) : {};
  } catch { return {}; }
}
function hook(event) {
  const input = readStdinJson();
  if (event === 'PreToolUse') return;   // the PreToolUse hook is the guard, tools/hooks/pretooluse-guard.mjs (tools/settings.template.json calls it)
  // HQ_KIND is set for the runs Partwise starts headless; print mode marks the entrypoint "sdk-...". An interactive
  // session is yours alone: no record, no injected context, nothing written.
  const kind = (process.env.HQ_KIND && process.env.HQ_KIND !== 'interactive') || /sdk/i.test(process.env.CLAUDE_CODE_ENTRYPOINT || '') ? 'headless' : 'interactive';
  if (kind !== 'headless') return;
  const seat = runLabel();   // a run Partwise started; any other session writes nothing
  if (!seat) return;
  const now = isoNow();
  // process.ppid is the claude process that ran this hook; the dispatcher stops runs by it
  if (!input.session_id || event === 'Stop') return;   // a headless run's questions reach you through the dispatcher
  const f = headlessFile(input.session_id);
  if (event === 'SessionEnd') { try { fs.unlinkSync(f); } catch {} return; }
  let h = {}; try { h = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  if (event === 'SessionStart') h = { seat, kind, status: 'online', pid: process.ppid, session_id: input.session_id, cwd: input.cwd || process.cwd(), started: now, task: '', hqKind: process.env.HQ_KIND || null, hqTask: process.env.HQ_TASK && process.env.HQ_PART ? `${process.env.HQ_TASK}/${process.env.HQ_PART}` : process.env.HQ_TASK || null };
  if (event === 'UserPromptSubmit') Object.assign(h, { seat, kind, status: 'online', pid: h.pid || process.ppid, session_id: input.session_id, cwd: input.cwd || h.cwd, task: oneLine(input.prompt).slice(0, 140) });
  h.last_seen = now;
  ensureDir(path.dirname(f));
  fs.writeFileSync(f, JSON.stringify(h, null, 2));
}

// ---------- git ----------
// One description of a repo's state, run two ways: repoInfo (sync, CLI and the routing fallback)
// and repoInfoAsync (the server: git runs as child processes, repos in parallel, nothing blocks).
// The steps yield git argument lists (or a list of them, run together) and get the output back.
function* repoSteps(r, dir) {
  let def = ((yield ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) || '').replace(/^origin\//, '');
  const [main, current, status] = yield [['rev-parse', '--verify', '--quiet', 'refs/heads/main'], ['rev-parse', '--abbrev-ref', 'HEAD'], ['status', '--porcelain']];
  if (!def) def = main ? 'main' : 'master';
  const dirty = (status || '').split('\n').filter(Boolean)
    .filter((l) => !r.inPlace?.test(l.trim().replace(/^\S+\s+/, '').replace(/^"/, ''))).length;
  const fmt = '%h\x1f%ad\x1f%an\x1f%s\x1f%(trailers:key=Agent-Seat,valueonly,separator=%x2C)';
  const [abOut, refs, heads, agentLog, recentLog] = yield [['rev-list', '--left-right', '--count', `origin/${def}...${def}`],
    ['for-each-ref', 'refs/heads/agents', '--format=%(refname:short)\x1f%(committerdate:iso-strict)\x1f%(subject)'],
    ['for-each-ref', 'refs/heads', '--format=%(refname:short)'],
    ['log', '--all', '--since=45.days', '--grep=Agent-Seat:', '-n', '60', `--format=${fmt}`, '--date=iso-strict'],
    ['log', def, '-n', '8', `--format=${fmt}`, '--date=iso-strict']];
  const ab = (abOut || '0\t0').split(/\s+/).map(Number);
  const lastFetch = (() => { try { return fs.statSync(path.join(dir, '.git', 'FETCH_HEAD')).mtime.toISOString(); } catch { return null; } })();
  const rows = (refs || '').split('\n').filter(Boolean).map((l) => l.split('\x1f'));
  // Each agents/ branch against every local non-agent branch (the default first): fully merged into
  // any of them counts as merged (nothing waits, the steward deletes it); built on an integration
  // branch (fewer commits past it than past the default), its foreign commits count from there.
  const bases = [def, ...(heads || '').split('\n').map((s) => s.trim()).filter((h) => h && h !== def && !h.startsWith('agents/'))];
  const past = rows.length ? yield rows.flatMap(([name]) => bases.map((b) => ['rev-list', '--count', `${b}..${name}`])) : [];
  const num = (s) => (s == null || s === '' ? null : Number(s));
  const plans = rows.map(([name], i) => {
    const n = bases.map((b, j) => num(past[i * bases.length + j]));
    const ahead = n[0] || 0;
    const mergedInto = ahead > 0 ? bases.find((b, j) => j > 0 && n[j] === 0) || null : null;
    const base = bases.reduce((best, b, j) => (n[j] != null && (best == null || n[j] < n[bases.indexOf(best)]) ? b : best), null) || def;
    return { name, ahead, mergedInto, base, check: ahead > 0 && !mergedInto };
  });
  // merges (e.g. the default branch merged in, as the steward asks) carry no work of their own
  const todo = plans.filter((p) => p.check);
  const foreign = todo.length ? yield todo.map((p) => ['rev-list', '--count', '--no-merges', '--invert-grep', '--grep=Agent-Seat:', `${p.base}..${p.name}`]) : [];
  const branches = rows.map(([name, date, subject], i) => {
    const p = plans[i];
    // ahead: commits waiting for the steward (0 once merged anywhere); aheadOfDefault: past the default branch
    return { name, date, subject, ahead: p.mergedInto ? 0 : p.ahead, aheadOfDefault: p.ahead, mergedInto: p.mergedInto, base: p.base, foreign: p.check ? Number(foreign[todo.indexOf(p)] || 0) : 0, seat: name.split('/')[1] || '' };
  });
  const parseLog = (s) => (s || '').split('\n').filter(Boolean).map((l) => { const [sha, date, author, subject, seat] = l.split('\x1f'); return { sha, date, author, subject, seat: (seat || '').trim() }; });
  return { ...r, dir, defaultBranch: def, current: current || '?', dirty, behind: ab[0] || 0, ahead: ab[1] || 0, lastFetch, branches, agentCommits: parseLog(agentLog), recent: parseLog(recentLog), checkedAt: isoNow() };
}
const repoDir = (r) => r.dir || path.resolve(PROJECTS_ROOT, r.rel);   // the config's project folder, already resolved
function repoInfo(r) { return repoInfoAt(repoDir(r), r); }
// The same for any repo folder (tests run it on a temp repo).
export function repoInfoAt(dir, r = { name: path.basename(dir) }) {
  if (!exists(path.join(dir, '.git'))) return { ...r, missing: true };
  const steps = repoSteps(r, dir);
  let st = steps.next();
  while (!st.done) st = steps.next(Array.isArray(st.value[0]) ? st.value.map((a) => git(dir, a)) : git(dir, st.value));
  return st.value;
}
async function repoInfoAsync(r) { return repoInfo(r); }   // the async git scan is not in this build: the sync scan above answers
// hq build keeps the last result: a build reuses it while it is younger than GIT_FRESH_MS and
// refreshes it otherwise (one refresh at a time). Each repo carries checkedAt.
export const GIT_FRESH_MS = 15 * 1000;
let REPO_CACHE = null, repoRefresh = null;
export function reposAsync({ maxAgeMs = GIT_FRESH_MS } = {}) {
  if (REPO_CACHE && Date.now() - REPO_CACHE.at <= maxAgeMs) return Promise.resolve(REPO_CACHE.repos);
  return repoRefresh ||= Promise.all(REPOS.map(repoInfoAsync)).then((repos) => { REPO_CACHE = { at: Date.now(), repos }; return repos; }).finally(() => { repoRefresh = null; });
}
// The server reads a snapshot instead: builds never wait or spawn git. The background scan is not in this build, so the
// snapshot stays warming and the repo list empty. null outside the server.
let SERVER_GIT = null;
export function startServerGit({ log = () => {} } = {}) {
  if (SERVER_GIT) return SERVER_GIT;
  const s = SERVER_GIT = { snapshot: () => ({ at: null, repos: null, warming: true, scanning: true }), refresh: async () => null, stop() {} };
  return s;
}
export const serverGitSnapshot = () => SERVER_GIT?.snapshot() || null;
// The server's last dashboard build ({ latest, rebuild }, set at listen): routing.seatFacts reads it
// instead of running buildData on the event loop. null outside the server.
let SERVER_DATA = null;
export const serverData = () => SERVER_DATA;
// The steward's list: branches waiting to merge, and branches already merged into a local
// non-agent branch (nothing waits; delete them). On the server the default is the scanner's snapshot.
export function queue(infos = SERVER_GIT ? SERVER_GIT.snapshot().repos || [] : REPOS.map(repoInfo)) {
  const rows = [], merged = [];
  for (const info of infos) {
    if (info.missing) continue;
    for (const b of info.branches) {
      const row = { repo: info.name, dir: info.dir, defaultBranch: info.defaultBranch, deploysOnMain: info.deploysOnMain, ...b };
      if (b.mergedInto) merged.push(row);
      else if (b.ahead > 0) rows.push(row);
    }
  }
  return { rows, merged };
}
// Attention items from the git state: foreign commits, branches waiting long, merged branches to
// delete, uncommitted work on the default branch, a checkout off it.
export function gitAttention(repos, now = Date.now()) {
  const out = [];
  for (const r of repos) {
    if (r.missing) continue;
    for (const b of r.branches) {
      if (b.mergedInto) { if (!b.dismissed) out.push({ severity: 'low', title: `${r.name}: ${b.name} is merged into ${b.mergedInto}; delete it`, detail: `Nothing waits to merge. Steward: git branch -d ${b.name} (and remove its worktree if it has one).`, repo: r.name, branch: b.name }); continue; }
      if (b.ahead === 0) continue;
      const ageH = (now - Date.parse(b.date)) / 3600000;
      const from = b.base && b.base !== r.defaultBranch ? ` past ${b.base}` : '';
      if (b.foreign > 0) out.push({ severity: 'high', title: `${r.name}: ${b.name} carries ${b.foreign} commit(s) not made by an agent`, detail: `Counted${from || ` past ${r.defaultBranch}`}. Merging would also ship work from another branch. Steward must not merge it as is.`, repo: r.name, branch: b.name });
      else if (ageH > 48 && !b.dismissed) out.push({ severity: 'medium', title: `${r.name}: ${b.name} waiting ${Math.round(ageH)} h for the steward`, detail: `${b.ahead} commit(s) ready, not merged.${from ? ` Built on ${b.base}.` : ''}`, repo: r.name, branch: b.name });
    }
    if (r.dirty > 0 && r.current === r.defaultBranch) out.push({ severity: 'low', title: `${r.name}: ${r.dirty} uncommitted change(s) on ${r.defaultBranch}`, detail: 'Work in progress in the main checkout, not on an agents/ branch. Main commits it, or an agent moves it to a branch.', repo: r.name });
    if (r.current !== r.defaultBranch && !/^agents\//.test(r.current)) out.push({ severity: 'low', title: `${r.name}: checkout is on ${r.current}, not ${r.defaultBranch}`, detail: 'Fine if intended (held work). The steward must not merge it into the default branch without a go.', repo: r.name });
  }
  return out;
}
// The merged verb names a repo the way the dashboard does: a path or folder name of a watched
// repo becomes its name ("Project A"), anything else its folder name.
export function repoName(repo) {
  const s = String(repo || '').trim().replace(/[\\/]+$/, '');
  const norm = s.replace(/\//g, '\\').toLowerCase();
  const hit = REPOS.find((r) => {
    const rel = String(r.rel || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    return r.name.toLowerCase() === s.toLowerCase() || norm === rel || norm.endsWith('\\' + rel) || norm === rel.split('\\').pop();
  });
  return hit ? hit.name : (path.basename(s.replace(/\\/g, '/')) || s);
}

// ---------- prices ----------
// Per-million-token list prices [input, output, cache write (5 min), cache read], from the public price list. Used
// only to ESTIMATE what API-key runs cost; your provider's own figure is the real one. fable-5-2 is not in
// that list; priced as fable-5-1 (its tier).
const PRICES = [
  ['fable-5-2', [10, 50, 12.5, 0.25]], ['fable-5-1', [10, 50, 12.5, 0.25]], ['fable-5', [10, 50, 12.5, 1]],
  ['opus-5-5', [4, 20, 5, 0.2]], ['opus-5', [5, 25, 6.25, 0.5]], ['opus-4', [5, 25, 6.25, 0.5]],
  ['sonnet-5-5', [2, 10, 2.5, 0.2]], ['sonnet-5', [2, 10, 2.5, 0.2]], ['sonnet-4', [3, 15, 3.75, 0.3]],
  ['haiku-5-5', [0.1, 0.5, 0.125, 0.01]], ['haiku-4', [1, 5, 1.25, 0.1]],
];
function priceOf(model) { const hit = PRICES.find(([k]) => model.startsWith(k)); return hit ? hit[1] : [4, 20, 5, 0.2]; }

// ---------- token usage from transcripts ----------
// Parsed per file and cached by (mtime, size), so a rebuild only re-reads changed files.
// buildDataAsync (server, hq build) refreshes the cache with scanGrown (lib/data-worker.mjs: fs.promises, yields
// between files) first, so buildData then aggregates without touching the disk.
// on the server the cache lives in the data worker only (lib/data-worker.mjs), with its repeated strings interned.
import { compactUsageCache, usageCacheCounts, scanGrown, writeUsageCache } from './lib/data-worker.mjs';   // scanGrown reads only what a transcript grew by; writeUsageCache saves the cache in slices
const CACHE_FILE = path.join(P.dash, '.usage-cache.json');
let USAGE_CACHE = null, CACHE_SEEN = null, CACHE_DIRTY = false;
export const usageCacheStats = () => (USAGE_CACHE ? usageCacheCounts(USAGE_CACHE) : null);
export const usageCacheData = () => USAGE_CACHE;   // the data worker's seat figures (lib/data-worker.mjs usage14d)
function loadUsageCache() {
  if (!USAGE_CACHE) {
    try { USAGE_CACHE = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { USAGE_CACHE = {}; }
    compactUsageCache(USAGE_CACHE);
    sweepCacheTemps();
  }
  CACHE_SEEN = new Set();
}
// Temp files of builds that were killed or lost a rename race; anything over 10 minutes old.
function sweepCacheTemps() {
  try {
    for (const f of fs.readdirSync(P.dash)) {
      if (!/^\.usage-cache\.json\.\d+\.tmp$/.test(f)) continue;
      const p = path.join(P.dash, f);
      try { if (Date.now() - fs.statSync(p).mtimeMs > 10 * 60 * 1000) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
// Written only when a file was re-read or dropped, never on a build that changed nothing;
// a failed write never leaves its temp file behind.
function saveUsageCache() {
  for (const k of Object.keys(USAGE_CACHE)) if (!CACHE_SEEN.has(k)) { delete USAGE_CACHE[k]; CACHE_DIRTY = true; }
  if (!CACHE_DIRTY) return;
  const tmp = CACHE_FILE + '.' + process.pid + '.tmp';
  try { ensureDir(P.dash); fs.writeFileSync(tmp, JSON.stringify(USAGE_CACHE)); fs.renameSync(tmp, CACHE_FILE); CACHE_DIRTY = false; }
  catch { try { fs.unlinkSync(tmp); } catch {} }
}
function fileRecords(file, st) {
  CACHE_SEEN.add(file);
  const c = USAGE_CACHE[file];
  if (c && c.m === st.mtimeMs && c.s === st.size) return c.r;
  CACHE_DIRTY = true;
  const recs = [];   // the transcript usage scan is not in this build: no line is read (lib/data-worker.mjs scanGrown reads none either)
  USAGE_CACHE[file] = { m: st.mtimeMs, s: st.size, r: recs };
  return recs;
}
// A transcript's cwd to a project name: the longest project folder that holds it wins (case-insensitive, as Windows
// paths are). 'Home' is the projects root itself.
function projectOf(cwd) {
  if (!cwd) return 'Other';
  const c = path.resolve(String(cwd)).toLowerCase();
  const home = path.resolve(PROJECTS_ROOT).toLowerCase();
  if (c === home) return 'Home';
  let best = null;
  for (const [dir, label] of PROJECTS) {
    const full = path.resolve(dir).toLowerCase();
    if ((c === full || c.startsWith(full + path.sep)) && (!best || full.length > best[0])) best = [full.length, label];
  }
  return best ? best[1] : (c.startsWith(home + path.sep) ? 'Home (other)' : 'Other');
}
function* walkJsonl(dir, depth = 0) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isSymbolicLink() || e.name === 'memory') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 4) yield* walkJsonl(p, depth + 1);
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
  }
}
// The sync walk and stats (CLI); files: [{ file, st }] from scanUsageFiles instead (server).
const statJsonl = (root) => [...walkJsonl(root)].flatMap((file) => { try { return [{ file, st: fs.statSync(file) }]; } catch { return []; } });
function scanUsage(seat, sinceMs, files = null) {
  const root = path.join(signInDir(), 'projects');
  const seen = new Set();
  const days = {}, projects = {}, models = {}, sessions = new Set();
  let last = null, costAll = 0, cost7 = 0;
  const total = { in: 0, out: 0, cacheWrite: 0, cacheRead: 0, work: 0 };
  const weekAgo = Date.now() - 7 * 86400 * 1000;
  for (const { file, st } of files || statJsonl(root)) {
    // main (your own sign-in) can have many transcripts: only recent ones count for it
    if (seat === 'main' && st.mtimeMs < sinceMs) continue;
    const recs = fileRecords(file, st);
    for (const [key, t, i, o, cw, cr, proj, model, sid] of recs) {
      if (seen.has(key)) continue;
      seen.add(key);
      const p = priceOf(model);
      const usd = (i * p[0] + o * p[1] + cw * p[2] + cr * p[3]) / 1e6;
      costAll += usd;                         // over the whole log
      if (t < sinceMs) continue;
      if (t >= weekAgo) cost7 += usd;
      const rec = { in: i, out: o, cacheWrite: cw, cacheRead: cr, work: i + o + cw };
      for (const [bag, k] of [[days, dayKey(t)], [projects, proj], [models, model]]) {
        bag[k] = bag[k] || { in: 0, out: 0, cacheWrite: 0, cacheRead: 0, work: 0 };
        for (const f of Object.keys(rec)) bag[k][f] += rec[f];
      }
      for (const f of Object.keys(rec)) total[f] += rec[f];
      if (sid) sessions.add(sid);
      if (!last || t > last) last = t;
    }
  }
  return { total, days, projects, models, sessions: sessions.size, last: last ? new Date(last).toISOString() : null, estUsdAll: costAll, estUsd7: cost7 };
}
// The one sign-in's transcripts, stats and changed files read without blocking: { main: [{ file, st }] }.
// buildDataAsync hands the result to buildData through USAGE_FILES (set only for that sync call).
let USAGE_FILES = null;
async function scanUsageFiles(sinceMs) {
  loadUsageCache();
  const out = {};
  const r = await scanGrown({ root: path.join(signInDir(), 'projects'), cache: USAGE_CACHE, projectOf, skip: (st) => st.mtimeMs < sinceMs });
  if (r.changed) CACHE_DIRTY = true;
  out[SIGN_IN.seat] = r.files;
  compactUsageCache(USAGE_CACHE);   // the files re-read this pass
  return out;
}
// The server writes the cache at most every 5 min, off the event loop, and only when dirty.
const USAGE_SAVE_MS = 5 * 60 * 1000;
let usageSavedAt = 0, usageSaving = null;
function saveUsageCacheAsync(now = Date.now()) {
  for (const k of Object.keys(USAGE_CACHE)) if (!CACHE_SEEN.has(k)) { delete USAGE_CACHE[k]; CACHE_DIRTY = true; }
  if (!CACHE_DIRTY || usageSaving || now - usageSavedAt < USAGE_SAVE_MS) return;
  const tmp = CACHE_FILE + '.' + process.pid + '.tmp';
  CACHE_DIRTY = false; usageSavedAt = now;
  // written in slices (lib/data-worker.mjs writeUsageCache), never one 48 MB string and buffer
  usageSaving = fs.promises.mkdir(P.dash, { recursive: true }).then(() => writeUsageCache(tmp, USAGE_CACHE)).then(() => fs.promises.rename(tmp, CACHE_FILE))
    .catch(() => { CACHE_DIRTY = true; return fs.promises.unlink(tmp).catch(() => {}); }).finally(() => { usageSaving = null; });
}

// ---------- json files ----------
const readJsonFile = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
function writeJsonFile(p, obj) {
  ensureDir(path.dirname(p));
  const tmp = `${p}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n'); fs.renameSync(tmp, p); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}

// ---------- sign-in ----------
// Partwise signs nobody in and opens no sign-in or account file: every run uses your own Claude Code sign-in, so
// loginInfo answers the honest empty value: not checked.
function loginInfo(seat) {
  return { loggedIn: null, email: null, kind: seat === 'main' ? 'own' : 'run', mismatch: false, checked: null };
}
export { loginInfo };

// ---------- HQ tasks ----------
// Read-only view of tasks\ for data.js: what runs, waits, asks and finished, per task and per seat.
// The newest TASKS_LIMIT task folders plus every one that is not final.
const TASKS_LIMIT = 60;
const TASK_FINAL = new Set(['done', 'failed', 'cancelled']);
const TASK_ID_RE = /^\d{8}-\d{4}-[0-9a-f]{4}$/;
function partStatus(p, at) {
  switch (p.status) {
    case 'needs_input': return status('needs_you', `Asked: ${oneLine(p.needsInput?.question || 'a question').slice(0, 200)}`, p.needsInput?.asked || at);
    case 'running': return status('working', 'Running', at);
    // the task's view: someone works on it (its critic)
    case 'reviewing': return status('working', p.criticSeat ? `Critic checking on ${p.criticSeat}` : 'Critic checking', at);
    case 'done': return status('done', p.critic?.verdict ? `Critic: ${String(p.critic.verdict).toLowerCase()}` : 'Done', at);
    case 'failed': return status('failed', oneLine(p.error || p.errors?.slice?.(-1)?.[0] || 'Failed').slice(0, 160), at);
    case 'cancelled': return status('cancelled', 'Cancelled', at);
    default: return status('queued', oneLine(typeof p.waiting === 'string' ? p.waiting : '') || 'Waiting for a seat', at);
  }
}
function taskStatus(t, parts) {
  const ask = parts.find((p) => p.status.key === 'needs_you');
  if (ask) return status('needs_you', `Part ${ask.n} asked you`, ask.status.at);
  const done = parts.filter((p) => p.raw === 'done').length, failed = parts.filter((p) => p.raw === 'failed').length;
  if (t.status === 'done' || (TASK_FINAL.has(t.status) && t.status !== 'cancelled' && done)) return status('done', failed ? `${failed} part${failed > 1 ? 's' : ''} failed` : 'Report ready', t.updated);
  if (t.status === 'failed') return status('failed', oneLine(t.error || 'Failed').slice(0, 160), t.updated);
  if (t.status === 'cancelled') return status('cancelled', oneLine(t.error || 'Cancelled').slice(0, 160), t.updated);
  if (t.status === 'planning') return status('working', 'Planning', t.updated);
  if (t.status === 'summarizing') return status('working', 'Writing report', t.updated);
  if (parts.some((p) => p.status.key === 'working')) return status('working', `${done} of ${parts.length} parts done`, t.updated);
  return status('queued', 'Waiting for a seat', t.updated);
}
// each task.json and part status.json is re-read only when its mtime or size changed (TASK_ROWS keeps the few
// fields the rows need, not the file), so a call on the main thread (needs-you, the trackers) costs a stat per file.
const TASK_ROWS = new Map();   // file -> { m, s, row }
function rowOf(f, make) {
  const st = fs.statSync(f, { throwIfNoEntry: false });
  if (!st) { TASK_ROWS.delete(f); return null; }
  const c = TASK_ROWS.get(f);
  if (c && c.m === st.mtimeMs && c.s === st.size) return c.row;
  const j = readJsonFile(f);
  const row = j ? make(j, st) : null;
  TASK_ROWS.set(f, { m: st.mtimeMs, s: st.size, row });
  return row;
}
const taskRow = (t) => ({ title: oneLine(t.text).slice(0, 160), mode: t.mode, seat: t.seat || null, status: t.status, created: t.created || null, updated: t.updated || null, error: t.error });
// the ids, their order and which ended come from the open-task index (lib/task-index.mjs listNewest,
// tasks\ and tasks-archive\), so only the rows kept are stat'ed: no listing of tasks\ with a file per task.
export function readTasks({ limit = TASKS_LIMIT } = {}) {
  const ids = taskIndex.listNewest({ env: ENV }).filter((x) => TASK_ID_RE.test(x.id));
  const out = [], kept = new Set();
  ids.forEach(({ id, dir, final }, i) => {
    if (i >= limit && final) return;
    const t = rowOf(path.join(dir, 'task.json'), taskRow);
    if (!t || (i >= limit && TASK_FINAL.has(t.status))) return;
    kept.add(dir);
    let ns = [];
    try { ns = fs.readdirSync(path.join(dir, 'parts')).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch {}
    // the cached part row carries the critic fields too, so it matches the uncached reader field by field
    const parts = ns.map((n) => rowOf(path.join(dir, 'parts', String(n), 'status.json'), (p, st) => {
      const at = st.mtime.toISOString();
      return { n, title: oneLine(p.title).slice(0, 160), persona: p.persona || null, raw: p.status, owner: p.owner || null, pid: p.pid || null, criticSeat: p.criticSeat || null, criticPid: p.criticPid || null, at, status: partStatus(p, at) };
    })).filter(Boolean).map((r) => ({ ...r, status: { ...r.status } }));   // copies: a caller may change its rows
    out.push({ id, title: t.title, mode: t.mode, seat: t.seat, raw: t.status, created: t.created, updated: t.updated, status: taskStatus(t, parts), parts });
  });
  if (TASK_ROWS.size > 4 * kept.size + 64) for (const f of TASK_ROWS.keys()) if (!kept.has(path.basename(f) === 'task.json' ? path.dirname(f) : path.resolve(f, '..', '..', '..'))) TASK_ROWS.delete(f);
  return out;
}
// ---------- seat status in the shared vocabulary ----------
// Needs you > Error > Working > Resting > Off > Idle.
function seatStatus(s, { resting, enabled, asked }) {
  const st = s.state;
  if (st.k === 'waiting') return status('needs_you', `Asked: ${oneLine(st.question || 'a question').slice(0, 200)}`, st.since);
  if (asked) return status('needs_you', `Task ${asked.task} part ${asked.n} asked you`, asked.at);
  if (st.k === 'busy') return status('working', st.hqTask ? `Task ${st.hqTask}${st.partTitle ? ': ' + st.partTitle : ''}` : st.task ? oneLine(st.task).slice(0, 160) : st.reason, st.since);
  if (resting) return status('resting', `Until ${localStamp(resting.until).slice(11)} (usage limit)`, resting.until);
  if (!enabled) return status('off', 'Dispatch off', null);
  if (s.seat === 'main') return status('idle', st.reason, s.lastWork?.at || null);
  return status('idle', st.k === 'idle_open' ? 'Terminal open' : s.lastWork ? `Last task ${localStamp(s.lastWork.at)}` : 'No work yet', s.lastWork?.at || null);
}
// main is the desktop app: no hooks, so its state comes from its transcripts.
function mainState(lastUsage, now) {
  const recent = !!lastUsage && now - msOf(lastUsage) <= QUIET_MS;
  return { k: recent ? 'busy' : 'idle', label: STATE_LABELS[recent ? 'busy' : 'idle'], reason: recent ? 'desktop app, active in the last 10 min' : 'desktop app, not tracked by hooks', interactive: 'untracked', headless: false, lastSeen: lastUsage || null };
}

// ---------- dashboard data ----------
// alive(pid, record) and running (seats the dispatcher holds a live child for) come from the server;
// without them pids are checked with pidAlive and headless parts by their presence files.
// repos: from reposAsync (server, hq build); otherwise the last server result or a sync scan.
// pidCheck says how pids were checked ("snapshot": claude.exe process list, "pid": any live pid).
// gitWarming: the server's git snapshot is still warming (the data worker gets repos and this from the server).
// liveRuns: the server's live runs (the data worker gets a copy from the server, see buildInput).
export function buildData({ alive = pidAlive, running = new Set(), repos = null, pidCheck = 'pid', maxAgeMs = null, server = null, gitWarming = false, liveRuns = null } = {}) {
  const now = Date.now();
  const sinceMs = now - 30 * 86400 * 1000;
  const seats = [SIGN_IN];
  const headless = readHeadless();
  const tasks = readTasks();
  const policy = readPolicy().seats || {};
  const resting = readResting();
  const dayList = Array.from({ length: 14 }, (_, i) => dayKey(now - (13 - i) * 86400 * 1000));
  // each seat's parts (lib/empty-state.mjs seatParts: no part is tied to a seat in this build)
  const partsBySeat = seatParts(tasks, { mark: status });
  const everyPart = allParts(tasks);
  const attention = [];
  loadUsageCache();
  const seatData = seats.map((s) => {
    const usage = scanUsage(s.seat, sinceMs, USAGE_FILES?.[s.seat]);
    const days = dayList.map((d) => usage.days[d]?.work || 0);
    const state = s.seat === 'main' ? mainState(usage.last, now)
      : seatState({ presence: null, headless: headless.filter((h) => h.seat === s.seat), running: running.has(s.seat), now, alive });
    const parts = partsBySeat[s.seat] || [];
    // which HQ part a busy seat runs: its live run, the headless record's task id, else the part it runs or reviews
    // (never its own part that is only in review on another seat)
    if (state.k === 'busy' && state.interactive !== 'busy' && s.seat !== 'main') mapBusyState(state, { seat: s.seat, parts: everyPart, liveRuns });
    const lastWork = parts[0]?.at ? { at: parts[0].at, text: `Task ${parts[0].task} part ${parts[0].n}: ${parts[0].title}`, source: 'hq', task: parts[0].task, n: parts[0].n } : null;
    const row = {
      seat: s.seat, role: s.role, roleName: ROLES[s.role]?.name || s.role, slot: ROLES[s.role]?.slot || 8,
      login: loginInfo(s.seat), state,
      usage: { total: usage.total, sessions: usage.sessions, last: usage.last, projects: usage.projects, models: usage.models, days, week: days.slice(-7).reduce((a, b) => a + b, 0), estUsdAll: usage.estUsdAll, estUsdFiles: usage.estUsdAll, estUsd7: usage.estUsd7 },
      parts: parts.slice(0, 10), lastWork, tasksLogged: parts.length,
    };
    // usage limits: only when the optional usage-limits module is installed (loadOptional); a failure there never breaks the build
    if (usageLib) {
      try {
        row.limits = usageLib.readLimits(s.seat, now) ?? null;
        const items = usageLib.limitAttention?.(s.seat, row.limits);
        if (Array.isArray(items)) attention.push(...items);
      } catch (e) { row.limits = null; optionalErrors.usage = String(e?.message || e).slice(0, 200); }
    }
    row.status = seatStatus(row, { resting: resting[s.seat], enabled: s.seat === 'main' || policy[s.seat]?.enabled !== false, asked: parts.find((p) => p.raw === 'needs_input') });
    return row;
  });
  if (USAGE_FILES) saveUsageCacheAsync(now); else saveUsageCache();
  const gitSnap = SERVER_GIT?.snapshot();   // the server never scans git here (no sync spawns)
  repos = repos || (gitSnap ? gitSnap.repos || [] : REPO_CACHE?.repos || REPOS.map(repoInfo));
  // branches the user dismissed from the queue carry dismissed: true (copies: the git cache stays as is)
  const dismissed = new Set(readDismissed().map((x) => queueKey(x.repo, x.branch, x.date)));
  if (dismissed.size) repos = repos.map((r) => r.missing ? r : { ...r, branches: r.branches.map((b) => dismissed.has(queueKey(r.name, b.name, b.date)) ? { ...b, dismissed: true } : b) });
  const live = liveTail(P.live, 200);   // the last 200, parsing only what was appended since the last build
  const flags = readJsonl(P.flags);
  // computed attention items
  attention.push(...gitAttention(repos, now));
  // counts in the shared vocabulary ("Working" counts headless parts too)
  const summary = { seats: {}, working: [], needsYou: [] };
  for (const s of seatData) { summary.seats[s.status.key] = (summary.seats[s.status.key] || 0) + 1; if (s.status.key === 'working') summary.working.push(s.seat); if (s.status.key === 'needs_you') summary.needsYou.push(s.seat); }
  const taskCounts = {};
  for (const t of tasks) taskCounts[t.status.key] = (taskCounts[t.status.key] || 0) + 1;
  const generatedAt = new Date(now).toISOString();
  const gitTimes = repos.map((r) => r.checkedAt).filter(Boolean).sort();
  const data = {
    generatedAt, generatedLocal: localStamp(now), days: dayList, roles: ROLES, status: STATUS,
    // how fresh each source is: the page greys out what is older than maxAgeMs (server refresh interval)
    freshness: { builtAt: generatedAt, maxAgeMs, pids: pidCheck, presence: generatedAt, tasks: generatedAt, git: gitTimes[0] || null, ...(gitSnap?.warming || gitWarming ? { gitWarming: true } : {}) },
    code: { sha: codeSha() }, server, modules: optionalModules(),
    summary, seats: seatData, tasks: { counts: taskCounts, list: tasks.slice(0, 40) },
    repos, live, flags, attention,
  };
  return data;
}
// The server and hq build: git without blocking, plus removal of dead headless files.
export async function buildDataAsync(opts = {}) {
  await loadOptional();
  // server: buildData reads the snapshot; the data worker gets the snapshot's repos in opts.repos and never runs git
  const repos = Array.isArray(opts.repos) ? opts.repos : SERVER_GIT ? null : await reposAsync({ maxAgeMs: opts.gitMaxAgeMs ?? GIT_FRESH_MS });
  try { pruneHeadless({ alive: opts.alive || pidAlive }); } catch {}
  const lh = await (loopHealthLib ||= import('./lib/loop-health.mjs'));
  const usageFiles = await lh.timePhase('scanUsage', () => scanUsageFiles(Date.now() - 30 * 86400 * 1000));
  USAGE_FILES = usageFiles;   // read by the sync buildData below, cleared before anything else can run
  try { return lh.timePhase('rest', () => buildData({ ...opts, repos })); } finally { USAGE_FILES = null; }
}
let loopHealthLib = null;
const dataJs = (data) => 'window.HQ_DATA = ' + JSON.stringify(data) + ';\n';
function writeDataJs(data) {
  ensureDir(P.dash);
  const out = path.join(P.dash, 'data.js');
  const tmp = out + '.' + process.pid + '.tmp';
  try { fs.writeFileSync(tmp, dataJs(data)); fs.renameSync(tmp, out); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}
// Print-mode runs (dispatcher workers, critics, planner) and HQ_KIND runs are headless.
const runIsHeadless = () => !!((process.env.HQ_KIND && process.env.HQ_KIND !== 'interactive') || /sdk/i.test(process.env.CLAUDE_CODE_ENTRYPOINT || ''));
// One build at a time across processes, so two never race on the usage cache. A lock older than 5 minutes
// belongs to a dead build.
function takeBuildLock() {
  const f = path.join(P.runtime, 'build.lock');
  ensureDir(P.runtime);
  for (let i = 0; i < 2; i++) {
    try { const fd = fs.openSync(f, 'wx'); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); return f; }
    catch (e) {
      if (e.code !== 'EEXIST') return null;
      try { if (Date.now() - fs.statSync(f).mtimeMs > 5 * 60 * 1000) fs.unlinkSync(f); else return null; } catch { return null; }
    }
  }
  return null;
}
async function build(open, { fromHook = false } = {}) {
  // a headless session's end does not rebuild (the server builds on demand)
  if (fromHook && runIsHeadless()) return;
  const lock = takeBuildLock();
  if (!lock) { console.log('Build skipped: another one is already on it.'); return; }
  try {
    let alive = pidAlive, pidCheck = 'pid';
    const data = await buildDataAsync({ alive, pidCheck });
    writeDataJs(data);
    console.log(`Dashboard data rebuilt at ${data.generatedLocal}. ${data.attention.length} thing(s) want a look.`);
    // explorer.exe takes the page path as one argument with no shell, so no cmd.exe ever reads a & or ^ in the clone's path
    if (open && process.platform === 'win32') spawnSync('explorer.exe', [path.join(P.dash, 'index.html')], { stdio: 'ignore', shell: false });
  } finally { try { fs.unlinkSync(lock); } catch {} }
}
// Task templates for the Console picker (context/task-templates.json, an array or {templates:[...]}).
function readTemplates() {
  let j; try { j = JSON.parse(readText(path.join(ENV, 'context', 'task-templates.json')) || '[]'); } catch { return []; }
  const list = Array.isArray(j) ? j : Array.isArray(j?.templates) ? j.templates : [];
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return list.filter((t) => t && typeof t.text === 'string' && t.text.trim()).slice(0, 50).map((t, i) => ({
    id: str(t.id, 80) || `t${i + 1}`, title: str(t.title, 120) || str(t.text, 60), mode: ['fleet', 'direct', 'pair'].includes(t.mode) ? t.mode : 'fleet',
    persona: str(t.persona, 20), seat: str(t.seat, 40), project: str(t.project, 200), text: str(t.text, 20000), note: str(t.note || t.description, 300),
  }));
}
// ---------- server ----------
// Static dashboard is open (GET /, /health and the page's own files). Everything under /api and /data.js needs the
// X-HQ-Token header; the token is made at start, injected into index.html only, kept in
// the per-port server token file and the shared server token file, both in the state folder (rule: placeToken in
// serve). A state-changing /api request also needs its own Origin (lib/http-guard.mjs); in --lan mode a client that is
// not loopback needs the LAN token for every path first.
const LIVE_PORT = HQ_SERVER_PORT;
// /data.js is never older than this (plus one build): the server rebuilds on the first request after it.
export const REFRESH_MS = 5000;
// the API helpers' copy (getData, serverData) is rebuilt in the background at most this often, also on a timer.
export const BG_REBUILD_MS = 60 * 1000;
// keep-alive sockets stay open 65 s (Node's 5 s default reset clients that poll every 5 s); headers time out after it.
export const KEEPALIVE_MS = 65 * 1000, HEADERS_TIMEOUT_MS = 66 * 1000;
// the server's listener
export const withKeepAlive = (srv) => { if (srv) { srv.keepAliveTimeout = KEEPALIVE_MS; srv.headersTimeout = HEADERS_TIMEOUT_MS; } return srv; };
// what serverData.latest gives routing.seatFacts before the first build lands, so it never builds on the event
// loop: every worker with its weekly work tokens from the last dashboard\data.js (0 without one) and the empty
// sign-in value, at 0 so the first call also starts a build. Read once.
let BOOT_DATA = null;
function bootData() {
  if (BOOT_DATA) return BOOT_DATA;
  let week = {};
  try {
    const d = JSON.parse(readText(path.join(P.dash, 'data.js')).replace(/^window\.HQ_DATA = /, '').replace(/;\s*$/, ''));
    week = Object.fromEntries((d?.seats || []).map((s) => [s.seat, Number(s.usage?.week) || 0]));
  } catch {}
  const seats = [SIGN_IN].map((s) => ({ seat: s.seat, role: s.role, usage: { week: week[s.seat] || 0 }, login: loginInfo(s.seat) }));
  return (BOOT_DATA = { data: { boot: true, seats }, at: 0 });
}
// The Console's First priority tag: GET /api/tasks and GET /api/tasks/<id> answer each task's
// priority (1 or null) from its task.json; dispatch.mjs listView and taskView leave the field out.
function withPriority(res) {
  const end = res.end.bind(res);
  const one = (t) => { if (t && typeof t.id === 'string' && !('priority' in t)) t.priority = readJsonFile(path.join(P.tasks, t.id, 'task.json'))?.priority === 1 ? 1 : null; };
  res.end = (chunk, ...rest) => {
    try { const b = JSON.parse(String(chunk)); if (Array.isArray(b?.tasks)) b.tasks.forEach(one); else if (b && !b.error) one(b); chunk = JSON.stringify(b); } catch {}
    return end(chunk, ...rest);
  };
}
async function serve(port, { quiet = false, args = [] } = {}) {
  // where it listens (lib/http-guard.mjs serveOptions): 127.0.0.1, or every interface with --lan and a LAN token; a
  // refused --lan prints why and exits 1 before anything else happens (no listen, no token file, no dispatcher, no log)
  let net;
  try { net = serveOptions(args, process.env); } catch (e) { console.error(e.message); process.exit(1); }
  // a scratch folder never takes the live port (it would also start the live dispatcher)
  if (IS_SCRATCH && port === LIVE_PORT) { console.error(`Not happening: port ${LIVE_PORT} is the live Partwise server's. A scratch HQ_ENV (${ENV}) serves on another port.`); process.exitCode = 1; return; }
  // every timer and route is timed and loop health names what ran during each block over 200 ms
  // (lib/req-profile.mjs); repeated reads of the same HQ files are served from the stat-checked read cache (lib/overview-cache.mjs)
  const reqProfile = await import('./lib/req-profile.mjs');
  reqProfile.startProfile();
  (await import('./lib/overview-cache.mjs')).installReadCache({ roots: ['runtime', 'tasks', 'comms', 'context'].map((d) => path.join(ENV, d)) });
  const crypto = await import('node:crypto');
  const { default: http } = await import('node:http');
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };
  const token = crypto.randomBytes(32).toString('hex');
  const rt = path.join(ENV, 'runtime');
  // the token files are for this account only: runtime/ is made 0o700 (and tightened to it when it already exists) and
  // each token file is written 0o600, so on a shared Linux or macOS host no other local account can list or read them
  // (Windows keeps the user profile's ACLs; the modes do nothing there)
  fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') { try { fs.chmodSync(rt, 0o700); } catch {} }
  // token rule: placeToken runs from the listen callback, so a server that lost the port race never
  // writes a token file. A server that may dispatch (the default port, or HQ_DISPATCH=1) writes the shared server token file
  // and the per-port server token file, both in the state folder, only once it also holds runtime/dispatcher.lock
  // (at start, or when the lock frees).
  // A server that never dispatches (HQ_DISPATCH=0, or a test port without HQ_DISPATCH=1) has no lock to
  // hold: it writes the per-port server token file only. Each file is a temp file plus rename, never half written.
  // Requests wait for the first decision, so a token file is in place before the first /health answer.
  // The shared server token file is live state, so only the default port or a scratch HQ_ENV writes it (health.writesLiveState).
  const mayDispatch = process.env.HQ_DISPATCH === '1' || (process.env.HQ_DISPATCH !== '0' && port === LIVE_PORT);
  let tokenSettled = null;
  const tokenReady = new Promise((r) => { tokenSettled = r; });
  const writeToken = async (names) => {
    for (const n of names) for (let i = 0, f = path.join(rt, n), tmp = `${f}.${process.pid}.tmp`; i < 5; i++) {
      try { fs.writeFileSync(tmp, token, { mode: 0o600 }); if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, f); break; }
      catch (e) { if (i < 4) await new Promise((r) => setTimeout(r, 100)); else { try { fs.unlinkSync(tmp); } catch {} log(`token: could not write ${f}: ${e.message}`); } }
    }
  };
  // every log line also goes to the server's own log (lib/server-log.mjs: runtime\hq-server.log on the live server
  // or HQ_SERVER_LOG, rotated at 5 MB), also when quiet; it opens with a "server starting" line. A crash leaves
  // its reason in runtime\hq-exit.json and one redacted log line (installExitRecord, an 'uncaughtExceptionMonitor' hook
  // only, so a crash still exits), and the server's stderr is kept in runtime\hq-server.err.log (keepStderr)
  const serverLog = await import('./lib/server-log.mjs');
  serverLog.openServerLog({ port });
  serverLog.installExitRecord({ port });
  serverLog.keepStderr({ port });
  // a test server (any port but the default one) deletes its own per-port server token file in the state folder when it shuts
  // down (exit, Ctrl+C, a console close), only while the file still holds its token; the shared server token file and
  // the default port's files are never touched here
  // every server but the default port's records {pid, port, task, part, worktree, startedAt} in runtime/scratch-servers.json
  // once it listens (lib/scratch-servers.mjs) and drops the row on a clean exit; the proc sweep stops a recorded
  // server once its part has ended or its worktree is gone, and never one without a row
  // a signal's exit 130 first writes the same log line and hq-exit.json (serverLog.signalExit)
  const scratchRec = port !== LIVE_PORT ? await import('./lib/scratch-servers.mjs').catch(() => null) : null;
  if (port !== LIVE_PORT) {
    const own = path.join(rt, `token.${port}`);
    process.once('exit', () => { try { if (fs.readFileSync(own, 'utf8') === token) fs.unlinkSync(own); } catch {} try { scratchRec?.removeServer(process.pid); } catch {} });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) if (!process.listenerCount(sig)) process.once(sig, () => serverLog.signalExit(sig));
  }
  const placeToken = async () => {
    if (!mayDispatch || !dispatch?.dispatcherState) return writeToken([`token.${port}`]);
    await dispatchReady;
    const holds = () => { const s = dispatch.dispatcherState(); return s.running && s.lock?.pid === process.pid; };
    while (!holds()) { tokenSettled(); await new Promise((r) => setTimeout(r, 1000)); }
    return writeToken(lib.health.writesLiveState({ port, scratch: IS_SCRATCH }) ? ['token', `token.${port}`] : [`token.${port}`]);
  };
  const log = (m) => { const line = `[${localStamp()}] ${m}`; serverLog.serverLog(line); if (!quiet) console.log(line); };
  if (configNote()) log(`config: ${configNote()}`);   // the user config file could not be used; the defaults run
  const lib = {
    health: await import('./lib/health.mjs'),
    proctree: await import('./lib/proctree.mjs'),   // trees left by a dead HQ, the 5-minute orphan sweep
    dataWorker: await import('./lib/data-worker.mjs'),   // the dashboard build in a worker_thread
    loop: await import('./lib/loop-health.mjs'),
  };
  // the dispatcher plugs in here when present: handleTasksApi(req, res, body), optional startDispatcher({port, log})
  let dispatch = null;
  try { if (exists(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'dispatch.mjs'))) dispatch = await import('./lib/dispatch.mjs'); }
  catch (e) { log(`dispatcher failed to load: ${e.message}`); }
  // started once the port is ours: a second server that fails to listen never touches the lock or workers
  let dispatchReady = null;
  const startDispatch = () => { if (dispatch?.startDispatcher) dispatchReady = dispatch.startDispatcher({ port, log }).catch((e) => log(`dispatcher start failed: ${e.message}`)); };
  // the flags the v2 areas raise (ctx.flag) land like `hq.mjs flag`
  let flagAt = 0;
  const flag = (level, title, detail = '') => { const id = 'F-' + (flagAt = Math.max(Date.now(), flagAt + 1)).toString(36).toUpperCase(); const severity = ['high', 'medium', 'low'].includes(level) ? level : 'medium'; ensureDir(P.comms); fs.appendFileSync(P.flags, JSON.stringify({ id, time: localStamp(), seat: 'hq', severity, title: oneLine(title), detail: oneLine(detail), status: 'open' }) + '\n'); say('hq', 'main', `FLAG ${id} [${severity}] ${oneLine(title)}`); return id; };
  // the GPU reader (lib/health.mjs startHealth) starts only on the live server, or with HQ_HEALTH=1
  if ((port === LIVE_PORT && !IS_SCRATCH) || process.env.HQ_HEALTH === '1') lib.health.startHealth({ log });
  await loadOptional();
  // the commit this server runs, compared with the code on disk at every build, so a
  // server left running after a merge says so instead of serving new pages on old data
  const startSha = codeSha();
  const startedAt = isoNow();
  const serverInfo = () => { const head = codeSha(); return { sha: startSha, head, stale: !!(startSha && head && head !== startSha), startedAt, port, pid: process.pid }; };
  // the build /app/ serves, by its stamp (dashboard/app/.build-stamp.json, tools/lib/app-build.mjs), re-read when the
  // file changes: the lander rebuilds dashboard/app without a restart, so startSha alone never names a new build
  const stampFile = path.join(CODE_DASH, 'app', '.build-stamp.json');
  let stamp = { key: '', hash: '' };
  const servedBuild = () => { let st; try { st = fs.statSync(stampFile); } catch { return 'unknown'; } const key = `${st.size}:${st.mtimeMs}`; if (key !== stamp.key) { let h = ''; try { h = String(JSON.parse(fs.readFileSync(stampFile, 'utf8')).hash || ''); } catch {} stamp = { key, hash: /^[0-9a-f]{7,64}$/i.test(h) ? h : '' }; } return stamp.hash || 'unknown'; };

  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  // a body over 1 MB gets 413 (docs/api/access.md)
  const readBody = (req) => new Promise((resolve, reject) => {
    const cap = 1 << 20;
    const big = () => Object.assign(new Error('body too large'), { status: 413 });
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= cap) chunks.push(c); else { reject(big()); req.destroy(); } });
    req.on('end', () => {
      if (size > cap) return reject(big());
      const s = Buffer.concat(chunks).toString('utf8').trim();
      if (!s) return resolve({});
      try { const j = JSON.parse(s); resolve(j && typeof j === 'object' ? j : {}); } catch { reject(Object.assign(new Error('body is not JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
  // v2 areas (docs/api/<area>.md) plug in here when present: tools/lib/api/<area>.mjs serves /api/v2/<area>[/...]
  // with handleApi(req, res, body, ctx) (false = not its path), optional start(ctx) once the port is ours; a missing
  // module file is skipped. 'counts' serves /api/v2/counts. 'streamer' serves GET /api/v2/streamer/words, loopback
  // only (tools/lib/api/streamer.mjs reads the socket address itself)
  const V2_AREAS = ['modes', 'counts', 'streamer'], v2 = {};
  for (const a of V2_AREAS) {
    try { if (exists(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'api', `${a}.mjs`))) v2[a] = await import(`./lib/api/${a}.mjs`); }
    catch (e) { log(`v2 ${a} failed to load: ${e.message}`); }
  }
  const v2ctx = { port, token, log, send, env: ENV, dispatch, flag };
  const startV2 = () => {
    for (const [a, m] of Object.entries(v2)) {
      if (!m.start) continue;
      Promise.resolve().then(() => m.start(v2ctx)).catch((e) => log(`v2 ${a} start failed: ${e.message}`));
    }
  };

  async function api(req, res, url) {
    const body = req.method === 'POST' ? await readBody(req) : null;
    const { health } = lib;
    if (url === health.TRIP_ROUTE) return health.handleTripApi(req, res, body, { send, log });   // the Health page's optional long-run group, cached lines and Recheck (lib/health.mjs; off unless the longRunChecks key is true)
    // v2 glue: each loaded lib/api module in V2_MODULES order; the first whose handle does not
    // return false owns the request, else it falls through to the routes below.
    if (url.startsWith('/api/v2/')) {
      const ctx = { url, query: new URLSearchParams(String(req.url || '').split('?')[1] || ''), port, log, send, getData, running: () => dispatch?.runningSeats?.() || [] };   // running, the overview's disk seats
      for (const m of v2Libs) if (m?.handle && (await m.handle(req, res, body, ctx)) !== false) return;
    }
    if (url === '/api/tasks' || url.startsWith('/api/tasks/') || url === '/api/inbox') {
      if (!dispatch?.handleTasksApi) return send(res, 501, { error: 'dispatcher not installed yet' });
      await dispatchReady;
      if (req.method === 'GET' && /^\/api\/tasks(\/[^/]+)?\/?$/.test(url)) withPriority(res);   // priority 1 or null on each task
      // the dispatcher returns false for a path it does not own; a POST's body goes to it as it came
      if ((await dispatch.handleTasksApi(req, res, body)) === false && !res.headersSent) send(res, 404, { error: `no route ${req.method} ${url}` });
      if (req.method === 'POST') invalidate();   // an answer (any task write) changes the Inbox count: the next /data.js rebuilds
      return;
    }
    if (notesLib && (await notesLib.handleNotesApi(req, res, body)) !== false) return;   // POST /api/v2/tasks/<id>/notes
    const v2a = url.match(/^\/api\/v2\/([^/]+)(?:\/|$)/)?.[1];
    if (V2_AREAS.includes(v2a)) {
      const m = v2[v2a];
      if (!m?.handleApi) return send(res, 501, { error: `${v2a} module not installed` });
      if ((await m.handleApi(req, res, body, v2ctx)) !== false || res.headersSent) return;
      return send(res, 404, { error: `no route ${req.method} ${url}` });
    }
    // guard API (docs/api/guard.md): violations, paused seats and parts, API spend, unpause
    if (url === '/api/v2/guard' || url.startsWith('/api/v2/guard/')) {
      if (!guardLib?.handleGuardApi) return send(res, 501, { error: 'guard module not installed' });
      await dispatchReady;
      if ((await guardLib.handleGuardApi(req, res, body, { send, log, dispatch, port })) === false && !res.headersSent) send(res, 404, { error: `no route ${req.method} ${url}` });
      return;
    }
    const route = `${req.method} ${url}`;
    switch (route) {
      case 'GET /api/templates': return send(res, 200, { templates: readTemplates() });
      // dashboard Resolve and Dismiss buttons: The user clears items; the next /data.js is rebuilt
      case 'POST /api/flags/resolve': {
        const f = (readJsonl(P.flags)).find((r) => r.id === body.id);
        if (!f) return send(res, 404, { error: `no flag ${body.id}` });
        if (f.status !== 'open') return send(res, 409, { error: `flag ${body.id} is not open` });
        resolveFlag(body.id, DASH_BY, typeof body.note === 'string' ? body.note.slice(0, 500) : '');
        invalidate(); log(`flag ${body.id} resolved from the dashboard`);
        return send(res, 200, { id: body.id, status: 'resolved' });
      }
      case 'POST /api/queue/dismiss': {
        const r = dismissQueueItem({ repo: body.repo, branch: body.branch, date: body.date, by: DASH_BY });
        invalidate(); log(`queue: ${body.branch} in ${body.repo} dismissed from the dashboard`);
        return send(res, 200, r);
      }
      default: return send(res, 404, { error: `no route ${route}` });
    }
  }

  // /data.js: built from live sources (claude.exe snapshot, presence, tasks, git) at most
  // REFRESH_MS ago; one build at a time, every waiting request gets the same fresh result. Each build
  // also lands in <HQ_ENV>\dashboard\data.js.
  // the build runs in lib/data-worker.mjs (a worker_thread), never on this event loop (HQ_DATA_WORKER=0 builds here;
  // a worker failure with no earlier build builds here once). The worker writes dashboard\data.js itself.
  let latest = null, building = null, staleAt = 0;
  const dataWorker = lib.dataWorker.dataWorkerOn() ? lib.dataWorker.createDataWorker({ log }) : null;
  const buildOnce = async () => {
    const running = [...(dispatch?.runningSeats?.() || [])];
    // the claude.exe snapshot comes from the shared reading (lib/sysread.mjs: one PowerShell per 60 s at most for
    // every timer, reused under 60 s old); none yet: null (pid checks). Neither the worker nor this thread starts one.
    const procs = await import('./lib/sysread.mjs').then((sr) => sr.reading({ maxAgeMs: BG_REBUILD_MS }).then((r) => sr.claudeProcs(r))).catch(() => null);
    // liveRuns lives on this thread; its rows ({id, kind, n, seat}) are plain, so the worker gets a copy in base
    const base = { maxAgeMs: REFRESH_MS, server: serverInfo(), liveRuns: dispatch?.liveRuns?.() || null };
    if (dataWorker) {
      const snap = SERVER_GIT?.snapshot();
      try {
        const r = await dataWorker.build({ ...base, procs, running, repos: snap?.repos || [], gitWarming: !!snap?.warming });
        for (const [k, v] of Object.entries(r.phases)) lib.loop.recordPhase(k, v);
        for (const f of r.spawned || []) lib.loop.countSpawn(f);
        // the code on disk moved while the worker built: the answer names it, re-serialised only then
        const srv = serverInfo();
        if (r.data?.server && r.data.server.head !== srv.head) { r.data.server = srv; r.js = dataJs(r.data); }
        return { data: r.data, js: r.js, usage14d: r.usage14d };
      } catch (e) { log(`data worker build failed: ${e.message}`); if (latest) return latest; }
    }
    const data = await buildDataAsync({ ...base, pidCheck: procs?.size ? 'snapshot' : 'pid', alive: claudeAliveIn(procs), running: new Set(running) });
    fs.promises.writeFile(path.join(P.dash, 'data.js.' + process.pid + '.tmp'), dataJs(data)).then(() => fs.promises.rename(path.join(P.dash, 'data.js.' + process.pid + '.tmp'), path.join(P.dash, 'data.js'))).catch(() => {});
    return { data, js: dataJs(data) };
  };
  const rebuild = () => building ||= (async () => {
    const startedAt = Date.now();
    const r = await buildOnce();
    latest = r === latest ? latest : { data: r.data, js: r.js + 'window.HQ_LIVE = true;\n', at: Date.now(), startedAt, usage14d: r.usage14d || null };
    return latest;
  })().finally(() => { building = null; });
  // a write (POST) marks the last build stale: the next /data.js rebuilds; the API helpers keep it until the 60 s cycle
  const invalidate = () => { staleAt = Date.now(); };
  // /data.js stays strict: never older than the refresh interval and never older than a write
  // (and never naming another commit than the one on disk now)
  const fresh = async () => (latest && latest.startedAt > staleAt && Date.now() - latest.at <= REFRESH_MS && (!latest.data?.server || latest.data.server.head === codeSha()) ? latest : rebuild());
  // the API helpers (overview, routing.seatFacts) never start a build: they get the last one, and a
  // background build starts when it is BG_REBUILD_MS old (also on a timer, from listen); only a call before the first
  // build waits for it
  const quick = async () => {
    if (!latest) return rebuild();
    if (Date.now() - latest.at >= BG_REBUILD_MS) rebuild().catch(() => {});
    return latest;
  };
  const getData = async () => (await quick()).data;
  ensureDir(P.dash);

  // the page's own files come from the code this server runs, not from HQ_ENV
  const dashRoot = path.resolve(CODE_DASH) + path.sep;
  // on the live server (ENV\tools\hq.mjs, no HQ_ENV) CODE_DASH is the folder data.js is written to, and NTFS opens
  // a name in any case, by its 8.3 short name (DATAJS~1.TMP) or with a stream suffix: /data.js matches in any case, and
  // data.js and its temp files are never static files, by the name asked for or the name on disk
  const dataJsFile = (f) => /^data\.js/i.test(path.basename(f));
  const onDisk = (f) => { try { return fs.realpathSync.native(f); } catch { return f; } };
  async function handleRequest(req, res) {
    await tokenReady;
    try {
      // lib/http-guard.mjs, before any routing: the security headers on every answer, then the Host (DNS rebinding),
      // LAN token, Origin and CSRF checks and the /api and /data.js token
      for (const [k, v] of Object.entries(securityHeaders())) res.setHeader(k, v);
      const refused = checkRequest(req, { port, token, lan: net.lan, lanToken: net.lanToken, apiHeaders: () => ({ 'x-hq-sha': startSha || 'unknown', 'x-hq-build': servedBuild() }) });
      if (refused) { for (const [k, v] of Object.entries(refused.headers || {})) res.setHeader(k, v); return send(res, refused.status, { error: refused.error }); }
      let url;
      try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch { return send(res, 400, { error: 'bad url' }); }
      if (url.startsWith('/api/')) {
        res.setHeader('x-hq-sha', startSha || 'unknown');   // every /api answer names the build this server runs
        res.setHeader('x-hq-build', servedBuild());          // and the dashboard build it serves
        return await api(req, res, url);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
      if (url === '/health') {
        const s = serverInfo();
        res.setHeader('x-hq-sha', s.sha || 'unknown');
        return send(res, 200, `partwise ok ${(s.sha || 'unknown').slice(0, 7)}${s.stale ? ` stale: code on disk is ${s.head.slice(0, 7)}, restart the server` : ''}`, 'text/plain');
      }
      const dataJs = url.toLowerCase() === '/data.js';   // its token is checked above (checkRequest), as for /api
      if (dataJs) return send(res, 200, (await fresh()).js, types['.js']);
      const file = path.resolve(CODE_DASH, (url.endsWith('/') ? `${url}index.html` : url).replace(/^\/+/, ''));
      if (!file.startsWith(dashRoot) || path.basename(file).startsWith('.') || dataJsFile(file) || !exists(file) || !fs.statSync(file).isFile() || dataJsFile(onDisk(file))) return send(res, 404, 'not found', 'text/plain');
      if (path.basename(file) === 'index.html') {
        const html = fs.readFileSync(file, 'utf8');
        // the page reads window.HQ_TOKEN; injected only into the HTML, never served as JS or JSON
        // window.HQ_SHA, the sha every /api answer's x-hq-sha names: right after the injected token script, or
        // first in <head> when the page carries the placeholder
        const sha = `<script>window.HQ_SHA = "${startSha || 'unknown'}";</script><script>window.HQ_BUILD = "${servedBuild()}";</script>`;   // and x-hq-build's
        const out = html.includes('__HQ_TOKEN__') ? html.replaceAll('__HQ_TOKEN__', token).replace(/<head(\s[^>]*)?>/i, (m) => m + sha) : html.replace(/<head>/i, `<head><script>window.HQ_TOKEN = "${token}";</script>${sha}`);
        return send(res, 200, out, types['.html']);
      }
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) log(`error ${req.method} ${req.url}: ${e.stack || e}`);
      if (!res.headersSent) send(res, status, { error: e.message });
      else res.end();
    }
  }
  // dashboard/app is not in git; the live server builds it from app-src before it serves (lib/app-build.mjs, optional),
  // and a real state folder on any port builds it when there is none (a fresh clone); scratch servers never build
  const appBuild = await import('./lib/app-build.mjs').catch(() => null);
  if (appBuild?.ensureAppBuild) { const r = await appBuild.ensureAppBuild({ live: port === LIVE_PORT && !IS_SCRATCH, buildMissing: !IS_SCRATCH, log }); if (!r.ok) log(`app build: ${r.reason}; serving the last good build`); }
  // the open-task index is built before the port opens, off the loop (async reads), so no timer or
  // route ever builds it on the server's thread; every reader after this costs stats of the open tasks' files
  try { const w = await taskIndex.warmIndex({ env: ENV }); log(`task index: ${w.tasks} task folder(s), ${w.open} open, ${w.archived ?? 0} archived, built in ${w.ms} ms`); } catch (e) { log(`task index: warm-up failed: ${e.message}`); }
  // and the other first read of every task folder, so no route pays for it: the needs-you disk index (sources-cache.mjs,
  // GET /api/v2/counts and needs-you; 2.2 s on 3,000 folders) now
  try { (await import('./lib/sources-cache.mjs')).diskIndex({ root: P.tasks }); } catch (e) { log(`needs-you disk index: ${e.message}`); }
  const handle = reqProfile.profileRequest(handleRequest);   // each request timed under its route
  const server = http.createServer(handle);
  withKeepAlive(server);   // no resets on polling clients
  server.listen(port, net.host, () => {
    console.log(`Partwise dashboard live at http://localhost:${port}  (Ctrl+C to stop)`);
    if (net.lan) console.log(`LAN mode: listening on every interface on port ${port}; LAN clients sign in with PARTWISE_LAN_TOKEN (plain HTTP, so trusted networks only, or TLS in front)`);
    import('./lib/runtime-bounds.mjs').then((m) => m.startupBounds({ env: ENV, log })).catch((e) => log(`runtime bounds: ${e.message}`));   // *.tmp and *.bak-* over a day old, rotated events files over 14 days old
    // every server: the hq-up event (reads the last heartbeat and running parts first), then the 60 s heartbeat
    lib.health.bootSelfCheck({ port, commit: startSha, dispatching: async () => (await dispatchReady)?.running, log });
    lib.health.startHeartbeat({ port, commit: startSha, diskCommit: () => codeSha(), workers: () => dispatch?.runningSeats?.().length || 0, log });
    import('./lib/loop-health.mjs').then((m) => m.startLoopHealth()).catch((e) => log(`loop health: ${e.message}`));   // event-loop lag, RSS, spawns per minute
    startServerGit({ log }); SERVER_DATA = { latest: () => latest || bootData(), rebuild };   // the git snapshot (the background scan is not in this build, so it stays warming); builds and seatFacts read the boot facts until the first build
    rebuild().catch(() => {});   // the first build starts now, not on the first request or seatFacts call
    import('./lib/api/overview.mjs').then((m) => m.warmTasks?.()).catch(() => {});   // task files read in slices now, not all in the first overview call
    setInterval(() => { if (!building && (!latest || Date.now() - latest.at >= BG_REBUILD_MS)) rebuild().catch(() => {}); }, BG_REBUILD_MS).unref();   // the 60 s background build
    setTimeout(() => { try { readTasks(); } catch {} }, 20000).unref();   // fills readTasks' row cache in a turn of its own (needs-you calls it here)
    startDispatch(); placeToken().catch((e) => log(`token: ${e.message}`)).finally(tokenSettled); startV2();
    if (mayDispatch) { lib.proctree.killStaleTrees({ log }); lib.proctree.startSweep({ log }); }   // only a server that runs seats
    if (mayDispatch) taskIndex.startNightlyArchive({ env: ENV, log, active: () => !!dispatch?.dispatcherState?.().running });   // ended tasks to tasks-archive\, in a child process, on the server that holds the dispatcher lock
    // the scratch-server row
    if (scratchRec) { try { scratchRec.recordServer({ port, task: process.env.HQ_TASK || null, part: process.env.HQ_PART || null, worktree: process.env.HQ_WORKTREE || null }); } catch (e) { log(`scratch-servers: ${e.message}`); } scratchRec.startSelfCheck?.({ port, log }); }   // it ends with its run
  });
}

// ---------- CLI ----------
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  // in a scratch HQ_ENV nothing outside it is written, run in, git-touched or killed
  installScratchGuard();
  const me = runLabel() || 'main';   // who speaks: a run by its slot label, else you
  const opt = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
  switch (cmd) {
    case 'hook': return hook(args[0]);
    case 'say': {
      const [to, ...rest] = args;
      if (!to || !rest.length) { console.log('Usage: say <task:<id>/<n>|main|all> <text>   ("END: <reason>" asks the run(s) to end)'); process.exit(1); }
      say(me, to, rest.join(' '));
      // the same line into every matching live run's inbox (delivered at its next tool call); "END: <reason>" also asks it to end
      const d = deliverSay(ENV, { from: me, to, text: rest.join(' ') });
      console.log(`sent: ${me} -> ${to}${d.parts.length ? ` (inbox: ${d.parts.map((p) => `${p.id}/${p.n}`).join(', ')}${d.end ? `; end requested for ${d.ended.length}` : ''})` : d.end ? ' (no live run matched, so the end request reached nobody)' : ''}`);
      return;
    }
    case 'queue': {
      const { rows: q, merged } = queue(await Promise.all(REPOS.map(repoInfoAsync)));   // the async scan, same output
      if (!q.length) console.log('Queue empty: no unmerged agents/* branches.');
      for (const b of q) console.log(`${b.repo} | ${b.name} | ${b.ahead} commit(s)${b.base && b.base !== b.defaultBranch ? ` | built on ${b.base}` : ''}${b.foreign ? ` | ${b.foreign} NOT by an agent (do not merge as is)` : ''} | into ${b.defaultBranch}${b.deploysOnMain ? ' (DEPLOYS TO PRODUCTION)' : ''} | ${b.dir}`);
      if (merged.length) console.log('Already merged, delete these branches (git branch -d <branch>):');
      for (const b of merged) console.log(`${b.repo} | ${b.name} | merged into ${b.mergedInto} | ${b.dir}`);
      return;
    }
    case 'flag': {
      const repo = opt('--repo'), branch = opt('--branch'), task = opt('--task');
      const [severity, title, ...detail] = args;
      if (!['high', 'medium', 'low'].includes(severity) || !title) { console.log('Usage: flag <high|medium|low> "<title>" ["<detail>"] [--repo R] [--branch B] [--task T]'); process.exit(1); }
      const id = raiseFlag({ seat: me, severity, title, detail: detail.join(' '), repo, branch, task });
      console.log(`flag ${id} raised`);
      return;
    }
    case 'resolve': {
      const [id, ...note] = args;
      if (!resolveFlag(id, me, note.join(' '))) { console.log(`no flag ${id}`); process.exit(1); }
      console.log(`flag ${id} resolved`);
      return;
    }
    case 'merged': {
      const [repoArg, branch, sha, ...summary] = args;
      if (!sha) { console.log('Usage: merged <repo> <branch> <sha> [summary]'); process.exit(1); }
      const repo = repoName(repoArg);
      say(me, 'all', `MERGED ${branch} into ${repo} (${sha})`);
      hqEvent({ type: 'merge', level: 'info', seat: me, text: `MERGED ${branch} into ${repo} (${sha})`, repo, branch, sha });
      console.log('merge logged');
      return;
    }
    case 'left': { process.exitCode = (await import('./lib/long-part.mjs')).leftCommand(args, { env: ENV }); return; }   // a seat run's answer to HQ's 60-minute part check
    case 'leaks': { process.exitCode = await (await import('./lib/leaks.mjs')).leaksCommand(args); return; }   // leaks [--kill], the processes the leak rules match (lib/leaks.mjs)
    case 'land': { await (await import('./lib/land.mjs')).landCommand(cmd, args); return; }   // lib/land.mjs does the job (loaded here only)
    case 'build': return build(args.includes('--open'), { fromHook: args.includes('--from-hook') });
    case 'serve': return serve(Number(args.find((a) => /^\d+$/.test(a))) || LIVE_PORT, { quiet: args.includes('--quiet'), args });
    default: {
      // the header comment, up to the first line of code
      const lines = readText(fileURLToPath(import.meta.url)).split('\n');
      console.log(lines.slice(1, lines.findIndex((l, i) => i > 0 && !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    }
  }
}
// Run the CLI only when started directly, so tools/lib modules can import helpers from here.
if (path.resolve(process.argv[1] || '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main().catch((e) => { console.error(e?.message || e); process.exitCode = 1; });
}
