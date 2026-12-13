// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// /api/v2/tasks/<id>/notes (docs/api/notes.md): GET lists a task's notes, POST {text, by?} adds main's
// note to a task, also while it runs. tools/hq.mjs calls handleNotesApi after the X-HQ-Token and Origin
// checks; body is the parsed JSON (or the raw string). Returns false for a path it does not own,
// otherwise answers with JSON itself.
import fs from 'node:fs';
import path from 'node:path';
import { addNote, readNotes, notesFile, NoteError } from '../notes.mjs';

const ROUTE = /^\/api\/v2\/tasks\/([^/]+)\/notes\/?$/;
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
// a task is there when its task.json reads as JSON (the same test addNote makes)
function taskExists(id) {
  if (!ID_RE.test(id)) return false;
  try { return !!JSON.parse(fs.readFileSync(path.join(path.dirname(notesFile(id)), 'task.json'), 'utf8')); } catch { return false; }
}
// GET: every note oldest first as {time, by, text}; readNotes already skips lines that are not a note
function listNotes(id) {
  if (!taskExists(id)) return [404, { error: 'no such task' }];
  const notes = readNotes(id).map((n) => ({ time: typeof n.time === 'string' ? n.time : null, by: typeof n.by === 'string' && n.by.trim() ? n.by : 'main', text: n.text }));
  return [200, { task: id, notes }];
}
export async function handleNotesApi(req, res, body) {
  let m;
  try { m = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname).match(ROUTE); } catch { return false; }
  if (!m) return false;
  if (req.method === 'GET') { send(res, ...listNotes(m[1])); return true; }
  if (req.method !== 'POST') { send(res, 405, { error: 'method not allowed' }); return true; }
  if (typeof body === 'string') { try { body = body.trim() ? JSON.parse(body) : {}; } catch { send(res, 400, { error: 'body is not JSON' }); return true; } }
  try {
    send(res, 200, { ok: true, ...addNote(m[1], { text: body?.text, by: body?.by }) });
  } catch (e) {
    if (!(e instanceof NoteError)) console.error('Partwise notes API error:', e);
    send(res, e instanceof NoteError ? e.status : 500, { error: e instanceof NoteError ? e.message : `server error: ${String(e?.message || e).slice(0, 200)}` });
  }
  return true;
}
