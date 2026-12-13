#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// QA on one fixed head. A QA part (kind qa, or a title
// with QA) records the commit it tests when it first starts (pinnedHead on its status, with pinnedRef, the branch it
// came from), and its prompt tells it to run every check on that commit. When its result is written, the merges that
// landed on pinnedRef after pinnedHead go into the result as one follow-up line instead of being re-tested. After an
// interruption (HQ's own stop: pause, preemption, the pressure brake) it stays pinned to the seat that holds its
// session, so dispatch.mjs's resume path runs claude --resume <its session id> there instead of a fresh session (an
// HQ restart or an app restart already pins it: stopPart). At most MAX_RERUNS full suite reruns per QA part, counted
// on its status (qaReruns): the seat runs `node <this file> rerun` before each full rerun; the third is refused with
// a plain-reason line in the task thread and one qa-rerun-refused event.
// Hook-ins in dispatch.mjs: pinAtStart (startWork), promptLines (workerPrompt), resumePrompt (workerPrompt, resumed),
// keepSession (onWorkDone, a run HQ stopped), appendFollowup (onWorkDone, the result written).
//   isQaPart(part)                    kind qa, or QA as a word in the title
//   baseRefOf(task, part, root)       the branch the pin comes from: the brief's "base branch", else the checkout's
//   pinAtStart(task, part)            sets part.pinnedHead, pinnedRef, pinnedAt once (the caller saves); the pin or null
//   promptLines(part)                 the QA lines of a fresh prompt, '' for other parts
//   resumePrompt(part)                the prompt of a QA part resuming its session after an interruption
//   keepSession(part, resting)        pins an interrupted QA part to its session's seat (the caller saves); true if so
//   followupLine(part)                the follow-up line ('' without a pin); appendFollowup(part, file) adds it
//   rerun({env, task, part, seat})    one full rerun: {ok, count, text}; the third is refused (thread line, event)
// CLI: node tools/lib/qa-pin.mjs rerun   (HQ_ENV, HQ_TASK and HQ_PART come from HQ's run; exit 1 when refused)
// Zero tokens; git reads only.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PATHS, appendEvent } from './config.mjs';

export const MAX_RERUNS = 2;
export const CLI = fileURLToPath(import.meta.url);
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const REF_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,120}$/;
// Outcomes of a work attempt HQ ended without a result of its own (dispatch.mjs onWorkDone and recover).
// ('interrupted by HQ restart' is the older wording of the restart outcome, kept for attempts recorded before)
const INTERRUPTED = new Set(['paused', 'stopped', 'interrupted by a Partwise restart', 'interrupted by HQ restart', 'stopped without a result']);
const MAX_LISTED = 10;

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const short = (sha) => String(sha || '').slice(0, 12);
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
  }
}
function git(cwd, args) {
  try { return execFileSync('git', ['-c', `safe.directory=${String(cwd).replace(/\\/g, '/')}`, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, windowsHide: true }).trim(); }
  catch { return null; }
}

export const isQaPart = (part) => !!part && (part.kind === 'qa' || /\bQA\b/i.test(String(part.title || '')));

// ---------- the pin ----------
// The brief names its base branch ("BASE BRANCH: `<name>`", "base branch <name>"): that branch
// when the repo has it; else the branch checked out where the part runs (detached: HEAD).
export function baseRefOf(task, part, root) {
  for (const m of String(task?.text || '').matchAll(/\bbase branch\b[\s:*_`"']*([A-Za-z0-9._][A-Za-z0-9._/-]*)/gi)) {
    const named = m[1].replace(/[.]+$/, '');
    if (REF_RE.test(named) && git(root, ['rev-parse', '--verify', '--quiet', `${named}^{commit}`])) return named;
  }
  const cur = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return cur && cur !== 'HEAD' ? cur : 'HEAD';
}
export function pinAtStart(task, part) {
  if (!isQaPart(part) || part.pinnedHead) return null;
  const dir = part.worktree || part.cwd || task?.cwd;
  const root = dir && git(dir, ['rev-parse', '--show-toplevel']);
  if (!root) return null;
  // a QA part with its own worktree tests what was checked out there; the follow-up watches the branch it came from
  const ref = part.worktree ? (part.base || baseRefOf(task, part, root)) : baseRefOf(task, part, root);
  const head = git(root, ['rev-parse', '--verify', '--quiet', `${part.worktree ? 'HEAD' : ref}^{commit}`]);
  if (!head) return null;
  Object.assign(part, { pinnedHead: head, pinnedRef: ref, pinnedAt: new Date().toISOString(), pinnedRoot: root });
  return { head, ref };
}
const rerunCmd = () => `node "${CLI}" rerun`;
export function promptLines(part) {
  if (!isQaPart(part)) return '';
  const out = ['\n## QA on one fixed head (Partwise)'];
  if (part.pinnedHead) out.push(`Partwise pinned the commit you test: ${part.pinnedHead} (${part.pinnedRef} when this part started). Run every check on that commit, for example in a detached helper worktree at it, with the branches your brief names merged on top if it names any. Do not move to a newer head: merges that land on ${part.pinnedRef} after it are not re-tested, and Partwise adds them to your result as one follow-up line.`);
  out.push(`Full suite reruns: at most ${MAX_RERUNS} for this part. Before each full rerun (every full suite run after the first), run \`${rerunCmd()}\`; when it refuses (exit 1), do not run the full list again: report the results you have and list what is still open. After an interruption Partwise resumes this session; continue where you stopped and do not rerun suites that already passed.`);
  return out.join('\n');
}
export function resumePrompt(part) {
  const pin = part?.pinnedHead ? ` on the pinned commit ${part.pinnedHead} (do not move to a newer head of ${part.pinnedRef})` : '';
  return `Your run was cut off (Partwise stopped or restarted) while you were working on this QA part. Continue from where you stopped${pin}: do not rerun suites that already passed, and run \`${rerunCmd()}\` before any full suite rerun (at most ${MAX_RERUNS}). Then give your final report.`;
}
// A QA part HQ stopped keeps its seat: pinned to the seat that holds its session, unless that seat is resting.
export function keepSession(part, resting = () => false) {
  if (!isQaPart(part) || !part.sessionId || !part.sessionSeat || part.pinned) return false;
  const last = [...(part.attempts || [])].reverse().find((a) => a.kind === 'work');
  if (!last || !INTERRUPTED.has(last.outcome)) return false;
  try { if (resting(part.sessionSeat)) return false; } catch { return false; }
  part.pinned = part.sessionSeat;
  return true;
}

// ---------- the follow-up line ----------
// Merges that landed on pinnedRef after pinnedHead (first parent: the branch's own history), leaving out merges of
// this task's own branches (their message names the task id).
export function followupLine(part, taskId = null) {
  if (!part?.pinnedHead) return '';
  const root = part.pinnedRoot || part.worktree || part.cwd;
  const ref = part.pinnedRef || 'HEAD';
  const pin = short(part.pinnedHead);
  const args = ['log', '--merges', '--first-parent', '--format=%h %s'];
  if (taskId && ID_RE.test(taskId)) args.push('--invert-grep', `--grep=${taskId}`);
  const out = root ? git(root, [...args, `${part.pinnedHead}..${ref}`]) : null;
  if (out === null) return `Follow-up (Partwise, QA on one fixed head): could not list the merges on ${ref} after the pinned commit ${pin}; check them by hand.`;
  const merges = out.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!merges.length) return `Follow-up (Partwise, QA on one fixed head): no merges landed on ${ref} after the pinned commit ${pin}.`;
  const listed = merges.slice(0, MAX_LISTED).map((m) => oneLine(m).slice(0, 100)).join('; ');
  const more = merges.length > MAX_LISTED ? `; and ${merges.length - MAX_LISTED} more` : '';
  return `Follow-up (Partwise, QA on one fixed head): ${merges.length} merge${merges.length === 1 ? '' : 's'} landed on ${ref} after the pinned commit ${pin} and ${merges.length === 1 ? 'was' : 'were'} not re-tested: ${listed}${more}.`;
}
export function appendFollowup(part, file, taskId = null) {
  if (!isQaPart(part) || !part.pinnedHead) return '';
  const line = followupLine(part, taskId);
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
  writeAtomic(file, `${text.replace(/\s+$/, '')}\n\n${line}\n`);
  return line;
}

// ---------- the rerun cap ----------
const partFile = (task, n) => path.join(PATHS.tasks, task, 'parts', String(n), 'status.json');
const taskFile = (task) => path.join(PATHS.tasks, task, 'task.json');
function threadLine(task, n, text) {
  const t = readJson(taskFile(task));
  if (!t || !Array.isArray(t.messages)) return false;
  const time = new Date().toISOString();
  t.messages.push({ from: 'hq', part: n, text: oneLine(text).slice(0, 400), time });
  t.updated = time;
  writeAtomic(taskFile(task), JSON.stringify(t, null, 2));
  return true;
}
export function rerun({ task = process.env.HQ_TASK, part = process.env.HQ_PART, seat = process.env.HQ_SEAT || null } = {}) {
  const n = Number(part);
  if (!ID_RE.test(String(task || '')) || !Number.isInteger(n) || n < 1) return { ok: false, code: 2, text: 'qa-pin rerun: run it from a Partwise part (HQ_TASK and HQ_PART are not set)' };
  const file = partFile(task, n);
  const p = readJson(file);
  if (!p) return { ok: false, code: 2, text: `qa-pin rerun: no status for Partwise task ${task} part ${n}` };
  if (!isQaPart(p)) return { ok: true, code: 0, count: 0, text: `qa-pin rerun: part ${n} is not a QA part; no rerun cap applies` };
  const done = Number(p.qaReruns) || 0;
  const time = new Date().toISOString();
  if (done >= MAX_RERUNS) {
    p.qaRerunsRefused = (Number(p.qaRerunsRefused) || 0) + 1;
    writeAtomic(file, JSON.stringify(p, null, 2));
    const why = `QA part ${n} asked for full suite rerun ${done + 1}; refused: a QA part gets at most ${MAX_RERUNS} full reruns and this one has used them. It reports the results it has${p.pinnedHead ? ` on the pinned commit ${short(p.pinnedHead)}` : ''} and lists what is still open.`;
    try { threadLine(task, n, why); } catch {}
    appendEvent({ type: 'qa-rerun-refused', level: 'warn', seat, task, part: n, text: why });
    return { ok: false, code: 1, count: done, text: `refused: ${why}` };
  }
  p.qaReruns = done + 1;
  p.qaRerunLog = [...(Array.isArray(p.qaRerunLog) ? p.qaRerunLog : []), time];
  writeAtomic(file, JSON.stringify(p, null, 2));
  return { ok: true, code: 0, count: done + 1, text: `ok: full rerun ${done + 1} of ${MAX_RERUNS} for QA part ${n}${p.pinnedHead ? ` on the pinned commit ${short(p.pinnedHead)}` : ''}` };
}

// ---------- CLI ----------
if (process.argv[1] && path.resolve(process.argv[1]) === CLI) {
  const [cmd] = process.argv.slice(2);
  if (cmd === 'rerun') {
    const r = rerun();
    console.log(r.text);
    process.exitCode = r.code;
  } else {
    console.log(`Usage: node tools/lib/qa-pin.mjs rerun   (before each full suite rerun of a QA part; at most ${MAX_RERUNS}, the next is refused with exit 1)`);
    process.exitCode = 2;
  }
}
