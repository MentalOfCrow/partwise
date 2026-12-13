// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Task notes from main (docs/api/notes.md). Main can add a note to a task at
// any time, also while a fleet task runs (POST /api/tasks/:id/message answers 409 then):
// - notes live in tasks/<id>/notes.jsonl, one line {time, by, text}, oldest first. Not part.notes:
//   dispatch.mjs keeps the critic's notes there;
// - every part that starts after a note (fresh or moved start) gets all of them in its prompt under
//   "Notes from main" (notesSection, called from dispatch.mjs workerPrompt);
// - a part that resumes its session (critic send-back, needs-input reply, restart) gets only the notes
//   it has not seen yet (resumeNotesSection); part.notesSeen counts the notes it has seen (markNotesSeen
//   on a fresh start), and dispatch.mjs saves it with the part;
// - parts at work when the note lands (running, or reviewing: the critic checks them) get it at once
//   as an HQ say to their run (inbox.mjs), the same line the say command of tools/hq.mjs writes.
// A finished task (done, failed, cancelled) takes no notes: 409.
import fs from 'node:fs';
import path from 'node:path';
import { ENV, say } from '../hq.mjs';
import { localStamp, zoneLabel } from './local-time.mjs';   // a note's time in the user's zone, with that zone's label

export const NOTES_HEADING = 'Notes from main';
export const MAX_NOTE = 20000;
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const TASK_DONE = new Set(['done', 'failed', 'cancelled']);
const AT_WORK = new Set(['running', 'reviewing']);
const SAY_MAX = 600;

export class NoteError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const taskDir = (id) => path.join(ENV, 'tasks', id);
export const notesFile = (id) => path.join(taskDir(id), 'notes.jsonl');
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// LIVE.md lines are "<time> local time | <from> -> <to> | <text>": the sender must be one word
const senderOf = (by) => String(by ?? '').trim().replace(/\s+/g, '-').replace(/[^\w.@-]/g, '').slice(0, 40) || 'main';

// Every note on the task, oldest first; [] for an unknown task or no notes. Bad lines are skipped.
export function readNotes(id) {
  if (!ID_RE.test(String(id))) return [];
  let text;
  try { text = fs.readFileSync(notesFile(id), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((n) => n && typeof n.text === 'string' && n.text.trim());
}

const noteLine = (n) => `- ${localStamp(n.time)} ${zoneLabel(n.time)} (${senderOf(n.by)}): ${n.text.trim().replace(/\r?\n/g, '\n  ')}`;

// The prompt block for a part that starts now: '' when the task has no notes.
export function notesSection(id) {
  const notes = readNotes(id);
  if (!notes.length) return '';
  return [
    `## ${NOTES_HEADING}`,
    'Main added these notes to the task after it started, oldest first. Follow them; where a note and the request above disagree, the note wins.',
    ...notes.map(noteLine),
  ].join('\n');
}

export const RESUME_NOTES_HEADING = 'Notes from main while this part was paused';
// how many notes the part has seen: a missing or bad count is 0 (a part from before notesSeen)
const seenOf = (part) => (Number.isInteger(part?.notesSeen) && part.notesSeen > 0 ? part.notesSeen : 0);

// The prompt block for a part that resumes its session: the notes from index part.notesSeen on, ''
// when there are none. Sets part.notesSeen to the current count (dispatch.mjs saves the part).
export function resumeNotesSection(id, part) {
  const notes = readNotes(id);
  const fresh = notes.slice(seenOf(part));
  if (part && typeof part === 'object') part.notesSeen = notes.length;
  if (!fresh.length) return '';
  return [
    `## ${RESUME_NOTES_HEADING}`,
    'Main added these notes to the task while this part was paused, oldest first. Follow them; where a note and the request or your work so far disagree, the note wins.',
    ...fresh.map(noteLine),
  ].join('\n');
}

// A fresh start already has every note (notesSection): count them all as seen.
export function markNotesSeen(id, part) {
  if (part && typeof part === 'object') part.notesSeen = readNotes(id).length;
}

// Seats with a part of this task at work now, each with its part numbers.
function partsAtWork(id) {
  const dir = path.join(taskDir(id), 'parts');
  let ns = [];
  try { ns = fs.readdirSync(dir).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => a - b); } catch {}
  const bySeat = new Map();
  for (const n of ns) {
    const p = readJson(path.join(dir, String(n), 'status.json'));
    if (p && AT_WORK.has(p.status) && typeof p.owner === 'string' && p.owner) bySeat.set(p.owner, [...(bySeat.get(p.owner) || []), n]);
  }
  return bySeat;
}

// Appends the note and tells every seat at work on the task. Returns { note, deliveredTo: [seats] }.
// Throws NoteError: 400 empty or too long text (or a by that is not a string), 404 unknown task,
// 409 finished task.
export function addNote(id, { text, by } = {}) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) throw new NoteError(400, 'text is required');
  if (t.length > MAX_NOTE) throw new NoteError(400, `text is too long (at most ${MAX_NOTE} characters)`);
  if (by != null && typeof by !== 'string') throw new NoteError(400, 'by must be a string');
  const task = ID_RE.test(String(id)) ? readJson(path.join(taskDir(id), 'task.json')) : null;
  if (!task) throw new NoteError(404, 'no such task');
  if (TASK_DONE.has(task.status)) throw new NoteError(409, `task is ${task.status}; notes reach only tasks that have not finished`);
  const note = { time: new Date().toISOString(), by: senderOf(by), text: t };
  fs.appendFileSync(notesFile(id), JSON.stringify(note) + '\n');
  const flat = oneLine(t);
  const body = flat.length > SAY_MAX ? `${flat.slice(0, SAY_MAX)} [...] (full note in tasks\\${id}\\notes.jsonl)` : flat;
  const deliveredTo = [];
  for (const [seat, ns] of partsAtWork(id)) {
    say(note.by, seat, `Note on Partwise task ${id} (your part ${ns.join(', ')}): ${body}`);
    deliveredTo.push(seat);
  }
  return { note, deliveredTo };
}
