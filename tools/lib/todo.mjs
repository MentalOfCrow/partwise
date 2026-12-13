// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A project's TODO.md convention and the project registry.
// One item per line, human-editable:
//   - [ ] P2 | title #tag #tag | details | added | from the user
// Boxes: [ ] open, [~] taken, [x] done, [!] blocked. Tags (#night-ok #needs-owner
// #prod #money #big) sit in the title field after the title text. HQ only flips the box and appends
// " -> <ref>" (refs: 'done <date> in task <id>', 'done <branch> <report path>', 'blocked: <reason>'), or takes
// back a ref it made (setItem unref); 'night <date> task <id>' reads as a ref too, though no module of this build
// writes one. Only those exact forms after the item's metadata read as refs (refStart below). The user's words never change. Every other byte (headings, notes, blanks, CRLF
// or LF, a missing final newline, a BOM) is kept as found. Paths resolve through config.mjs (ENV, PROJECTS_ROOT), so a scratch
// HQ_ENV never reaches the real repos.
// editItem, dropItem and restoreItem change the user's line on request (priority, the box, the title words, a
// "| snooze YYYY-MM-DD" field that hides the item from Open until that day; no route of this build calls them), and a
// task started for an item appends " -> started <date> in task <id>" (" -> approved ..." on the approval path);
// closeTaskTodos flips the line when it lands.
// #proposal marks a proposed line (no module of this build writes one): it waits for the user's approval.
// proposalWaits(it, today) is "waits for the user"; REPLACED_REF closes a replaced one.
// A '| starts
// YYYY-MM-DD' field is the local day a to-do may start (parseLine's starts, 'YYYY-MM-DD' or null, read only when it is a
// real day, else the field stays in details; formatItem's starts, written right before '| added'; metadata for the refs
// like added and snooze). proposalWaits does not change for it (a dated proposal still waits for the user's OK).
import fs from 'node:fs';
import path from 'node:path';
import { ENV, PROJECTS_ROOT } from './config.mjs';
import { localDay } from './local-time.mjs';

export const BOXES = [' ', '~', 'x', '!'];
export const PRIORITIES = ['P1', 'P2', 'P3'];
export const KNOWN_TAGS = ['#night-ok', '#needs-owner', '#prod', '#money', '#big', '#proposal'];

// "- [ ] P2 | rest"; the priority may be missing on a hand-written line
const ITEM_RE = /^(\s*- \[)([ ~xX!])\]\s+(?:(P[123])\s*(?:\|\s*|$))?(.*)$/;
const TAG_RE = /(^|\s)(#[A-Za-z][\w-]*)(?=\s|$)/g;
const SNOOZE_FIELD = /^snooze (\d{4}-\d{2}-\d{2})$/;   // '| snooze <date>', hidden from Open until that day
const STARTS_FIELD = /^starts (\d{4}-\d{2}-\d{2})$/;   // '| starts <date>', the day it may start

// ---------- HQ's refs ----------
// Only the exact ref forms count: the night mark and its done form (a branch, or no-branch, then the report
// path or a note), which no module of this build writes; a hand-dispatched task's done (closeTaskTodos); blocked with
// a reason (a reason holds no ' -> '). So the user's own 'fix the export -> done by Friday' is never a ref.
const NIGHT_REF = /^night \d{4}-\d{2}-\d{2} task \S+$/;
// a task the Projects page started for the item (approved: on the user's approval path)
export const START_REF = /^(started|approved) (\d{4}-\d{2}-\d{2}) in task (\S+)$/;
// a waiting proposal closed [x] for a newer one that named it
export const REPLACED_REF = /^replaced (\d{4}-\d{2}-\d{2}) by a newer proposal$/;
export const replacedRef = (date) => `replaced ${date} by a newer proposal`;
const REF_FORMS = [NIGHT_REF, /^done \d{4}-\d{2}-\d{2} in task \S+$/, /^done (?:no-branch|[\w.-]+(?:\/[\w.-]+)+)(?: \S.*)?$/, /^blocked: \S/, START_REF, REPLACED_REF];
const isRef = (s) => REF_FORMS.some((re) => re.test(String(s).trim()));
// a metadata field: '| added <date>', '| snooze <date>', '| starts <date>' or '| from <who>'
const META_RE = /\|\s*(?:(?:added|snooze|starts) \d{4}-\d{2}-\d{2}\s*(?=\||$| -> )|from \S)/g;
// the text from the ' -> ' at i to the next one (or the end)
const segment = (s, i) => { const j = s.indexOf(' -> ', i + 4); return s.slice(i + 4, j < 0 ? undefined : j).trim(); };
// Where HQ's refs start in an item's text, -1 for none. HQ appends them at the end of the line, after the item's
// metadata, so the refs start at the first ' -> ' followed by a ref form that comes after the last metadata field.
// A line without metadata has the refs in its last field (after the last '|'); a night mark may start them
// anywhere there, since a blocked reason after it can hold a '|'. So the user's 'tray icon -> blocked: needs the user'
// in a title or details field stays the user's words; only the same text as the very end of a line with no metadata
// after it reads as HQ's, because that is exactly where HQ writes.
function refStart(s) {
  const t = String(s);
  let meta = -1;
  for (const m of t.matchAll(META_RE)) meta = m.index;
  const after = meta >= 0 ? meta : t.lastIndexOf('|');
  for (let i = t.indexOf(' -> '); i >= 0; i = t.indexOf(' -> ', i + 1)) {
    const seg = segment(t, i);
    if (isRef(seg) && (i > after || (meta < 0 && NIGHT_REF.test(seg)))) return i;
  }
  return -1;
}
// The refs in the text from refStart on (it starts with ' -> '), oldest first: a ' -> ' that is not followed by a
// ref form stays inside the ref before it.
function splitRefs(tail) {
  const refs = [];
  for (const piece of tail.slice(4).split(' -> ')) {
    if (!refs.length || isRef(piece)) refs.push(piece);
    else refs[refs.length - 1] += ` -> ${piece}`;
  }
  return refs.map((r) => r.trim());
}

// Lines with the separator that followed each one: lines[i] + seps[i] joined is the text, byte for byte.
function split(text) {
  const parts = String(text).split(/(\r?\n)/);
  const lines = [], seps = [];
  for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]); seps.push(parts[i + 1] || ''); }
  return { lines, seps };
}
const join = (lines, seps) => lines.map((l, i) => l + seps[i]).join('');

export function parseLine(raw, line = 0) {
  const m = ITEM_RE.exec(raw);
  if (!m) return null;
  let rest = m[4];
  const cut = refStart(rest);
  const refs = cut >= 0 ? splitRefs(rest.slice(cut)) : [];
  if (cut >= 0) rest = rest.slice(0, cut);
  const fields = rest.split('|').map((s) => s.trim());
  const tags = [];
  const title = (fields.shift() || '').replace(TAG_RE, (all, pre, tag) => { tags.push(tag.toLowerCase()); return pre; }).replace(/\s+/g, ' ').trim();
  let added = null, from = null, snooze = null, starts = null;
  const details = [];
  for (const f of fields) {
    const a = /^added (\d{4}-\d{2}-\d{2})$/.exec(f), b = /^from (.+)$/.exec(f), z = SNOOZE_FIELD.exec(f), s = STARTS_FIELD.exec(f);
    if (a && !added) added = a[1];
    else if (z && !snooze) snooze = z[1];
    else if (s && !starts && isDay(s[1])) starts = s[1];   // a real day only, the first one
    else if (b && !from) from = b[1];
    else if (f) details.push(f);
  }
  return { line, box: m[2] === 'X' ? 'x' : m[2], priority: m[3] || 'P2', title, tags, details: details.join(' | '), added, from, snooze, starts, refs, raw };
}

// -> { eol, lines, items, seps }; eol is the first line ending found ('\n' when there is none)
export function parseTodo(text) {
  const { lines, seps } = split(text);
  const items = [];
  lines.forEach((raw, i) => { const it = parseLine(raw, i); if (it) items.push(it); });
  return { eol: seps.find(Boolean) || '\n', lines, items, seps };
}

// ' -> <ref>' taken out of an item line, where it ends the line or another ref follows; null when it has none
function dropRef(raw, ref) {
  const needle = ` -> ${ref}`;
  for (let at = raw.lastIndexOf(needle); at >= 0; at = at > 0 ? raw.lastIndexOf(needle, at - 1) : -1) {
    const after = raw.slice(at + needle.length);
    if (!after.trim() || after.startsWith(' -> ')) return raw.slice(0, at) + after;
  }
  return null;
}
// Changes only the box character of item line `line`, takes out the ref(s) named by `unref` (each exactly as
// parsed, with the ' -> ' HQ wrote before it) and appends ' -> <ref>'; every other byte stays.
export function setItem(text, line, { box, ref, unref } = {}) {
  const { lines, seps } = split(text);
  const raw = lines[line];
  const m = raw === undefined ? null : ITEM_RE.exec(raw);
  if (!m) throw new Error(`line ${line} is not a TODO item`);
  if (box !== undefined && !BOXES.includes(box)) throw new Error(`bad box ${JSON.stringify(box)}; use one of ' ', '~', 'x', '!'`);
  if (ref !== undefined && ref !== null && /[\r\n]/.test(String(ref))) throw new Error('ref must be one line');
  let out = raw;
  if (box !== undefined) out = out.slice(0, m[1].length) + box + out.slice(m[1].length + 1);
  for (const u of unref === undefined || unref === null ? [] : [].concat(unref).map(String)) {
    const cut = parseLine(out).refs.includes(u) ? dropRef(out, u) : null;
    if (cut === null) throw new Error(`line ${line} has no ref ${JSON.stringify(u)}`);
    out = cut;
  }
  if (ref !== undefined && ref !== null && String(ref).trim()) out += ` -> ${String(ref).trim()}`;
  lines[line] = out;
  return join(lines, seps);
}

// Missing file = empty.
export function readTodo(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const { eol, lines, items } = parseTodo(text);
  return { file, text, eol, lines, items };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Atomic write: a temp file next to it, then rename. Retries a rename an editor holds open, and
// gives up (returns false) if the file changed since `before` was read, so the caller can redo.
function writeIfUnchanged(file, before, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    let now = null;
    try { now = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if ((now ?? '') !== before) return false;
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return true; }
      catch (e) { if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(100 * (i + 1)); }
    }
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

// marks: [{ line, box, ref, unref, title }] -> { ok: [line...], skipped: [{ line, title, reason }] }
// A line is skipped when it is no longer an item or its title no longer matches `title`
// (The user edited or moved it since it was read). One atomic write for the whole batch.
export function markItems(file, marks = []) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, items } = readTodo(file);
    const byLine = new Map(items.map((it) => [it.line, it]));
    let out = text;
    const ok = [], skipped = [];
    for (const mk of marks) {
      const it = byLine.get(mk.line);
      if (!it) { skipped.push({ line: mk.line, title: mk.title ?? null, reason: 'not an item line' }); continue; }
      if (mk.title !== undefined && mk.title !== null && it.title !== mk.title) { skipped.push({ line: mk.line, title: mk.title, reason: `title is now ${JSON.stringify(it.title)}` }); continue; }
      try { out = setItem(out, mk.line, { box: mk.box, ref: mk.ref, unref: mk.unref }); ok.push(mk.line); }
      catch (e) { skipped.push({ line: mk.line, title: mk.title ?? null, reason: e.message }); }
    }
    if (out === text || writeIfUnchanged(file, text, out)) return { ok, skipped };
  }
  throw new Error(`${file} kept changing while Partwise marked it; nothing written`);
}

// The user's quick edits from the Projects page ----------
const D_ITEM_RE = new RegExp(ITEM_RE.source, 'd');
const SNOOZE_AT = /\s*\|\s*snooze \d{4}-\d{2}-\d{2}(?=\s*(?:\||$))/;
// a real calendar day as YYYY-MM-DD (is not one)
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(Date.parse(`${s}T00:00:00Z`) || 0).toISOString().slice(0, 10) === s;
// One item line with the user's change: priority, box, title (the user's new words; the #tags already in the title
// field stay after them), snooze ('YYYY-MM-DD' sets or moves the field before HQ's refs, null takes it out) and ref
// (appended, as setItem does). Every other byte stays. Throws for a line that is not an item, and for words that would
// read back as an HQ ref (the refs must come out the same).
export function editLine(raw, { priority, box, title, snooze, ref } = {}) {
  const src = String(raw ?? '');
  const m = D_ITEM_RE.exec(src);
  if (!m) throw new Error('not a TODO item line');
  const restAt = m.indices[4][0];
  let head = src.slice(0, restAt);
  const rest = src.slice(restAt);
  const cut = refStart(rest);
  let body = cut >= 0 ? rest.slice(0, cut) : rest;
  const tail = cut >= 0 ? rest.slice(cut) : '';
  if (title !== undefined) {
    const words = oneLine(title);
    if (!words) throw new Error('title required');
    const bar = body.indexOf('|');
    const field = bar >= 0 ? body.slice(0, bar) : body;
    const typed = new Set([...words.matchAll(TAG_RE)].map((x) => x[2].toLowerCase()));
    const tags = [...field.matchAll(TAG_RE)].map((x) => x[2]).filter((t) => !typed.has(t.toLowerCase()));
    body = `${[words, ...tags].join(' ')}${bar >= 0 ? `${/\s*$/.exec(field)[0] || ' '}${body.slice(bar)}` : ''}`;
  }
  if (snooze !== undefined) {
    if (snooze === null) body = body.replace(SNOOZE_AT, '');
    else if (!isDay(snooze)) throw new Error('snooze must be a date, YYYY-MM-DD');
    else if (SNOOZE_AT.test(body)) body = body.replace(/(\|\s*snooze )\d{4}-\d{2}-\d{2}/, `$1${snooze}`);
    else body = body.replace(/\s*$/, (ws) => ` | snooze ${snooze}${ws}`);
  }
  if (priority !== undefined) {
    if (!PRIORITIES.includes(priority)) throw new Error('priority must be P1, P2 or P3');
    const at = m.indices[3];
    head = at ? head.slice(0, at[0]) + priority + head.slice(at[1]) : `${head}${priority} | `;
  }
  if (m[3] && (body || tail) && !/\|\s*$/.test(head)) head = `${head.replace(/\s*$/, '')} | `;   // 'P2' alone on the line, words after it now
  if (box !== undefined) {
    if (!BOXES.includes(box)) throw new Error(`bad box ${JSON.stringify(box)}; use one of ' ', '~', 'x', '!'`);
    head = head.slice(0, m.indices[2][0]) + box + head.slice(m.indices[2][1]);
  }
  const add = ref === undefined || ref === null ? '' : String(ref).trim();
  if (/[\r\n]/.test(add)) throw new Error('ref must be one line');
  const out = `${head}${body}${tail}${add ? ` -> ${add}` : ''}`;
  const before = parseLine(src), after = parseLine(out);
  if (!after || JSON.stringify(after.refs) !== JSON.stringify([...before.refs, ...(add ? [add] : [])])) throw new Error('those words read as a Partwise note; reword them');
  if (title !== undefined && !after.title) throw new Error('title required');
  return out;
}

// The item a page read as line `line` with title `title`: that line while it still has that title, else the one item
// with that title (The user moved it); a code 'gone' error when neither is there
function locate(items, line, title) {
  const at = items.find((x) => x.line === line);
  if (at && at.title === title) return at;
  const same = items.filter((x) => x.title === title);
  if (same.length === 1) return same[0];
  throw Object.assign(new Error(at ? `line ${line + 1} now reads ${JSON.stringify(at.title)}` : `no item reads ${JSON.stringify(String(title ?? ''))} any more`), { code: 'gone' });
}

// editItem(file, { line, title }, change) -> { item, changed }: editLine(change) on the item locate finds by its line and
// the title the page read, one atomic write
export function editItem(file, { line, title } = {}, change = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, items } = readTodo(file);
    const it = locate(items, line, title);
    const next = editLine(it.raw, change);
    if (next === it.raw) return { item: it, changed: false };
    const { lines, seps } = split(text);
    lines[it.line] = next;
    if (writeIfUnchanged(file, text, join(lines, seps))) return { item: parseLine(next, it.line), changed: true };
  }
  throw new Error(`${file} kept changing; nothing written`);
}

// dropItem(file, { line, title }) -> { line, raw, item }: the item's line taken out (the file keeps its final-newline
// state); restoreItem puts raw back at line
export function dropItem(file, { line, title } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, items } = readTodo(file);
    const it = locate(items, line, title);
    const { lines, seps } = split(text);
    const i = it.line;
    if (i === lines.length - 1 && i > 0) seps[i - 1] = seps[i];
    lines.splice(i, 1);
    seps.splice(i, 1);
    if (writeIfUnchanged(file, text, join(lines, seps))) return { line: i, raw: it.raw, item: it };
  }
  throw new Error(`${file} kept changing; nothing dropped`);
}

// restoreItem(file, { line, raw }) -> { item, restored }: raw (one item line) back at index line, or at the end when the
// file is shorter now; restored false when the file already has that exact line (a second undo)
export function restoreItem(file, { line, raw } = {}) {
  const r = String(raw ?? '');
  if (/[\r\n]/.test(r) || !parseLine(r)) throw new Error('raw must be one TODO item line');
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, eol } = readTodo(file);
    const { lines, seps } = split(text);
    const have = text ? lines.indexOf(r) : -1;
    if (have >= 0) return { item: parseLine(r, have), restored: false };
    let at;
    if (!text) { lines.splice(0, 1, r, ''); seps.splice(0, 1, eol, ''); at = 0; }
    else {
      const endsNl = lines[lines.length - 1] === '';
      const last = endsNl ? lines.length - 1 : lines.length;
      at = Math.max(0, Math.min(Number.isInteger(line) ? line : last, last));
      if (!endsNl && at === lines.length) { seps[lines.length - 1] = eol; lines.push(r); seps.push(''); }
      else { const sep = seps[at] || eol; lines.splice(at, 0, r); seps.splice(at, 0, sep); }   // the ending of the line it goes before (a file of mixed endings)
    }
    if (writeIfUnchanged(file, text, join(lines, seps))) return { item: parseLine(r, at), restored: true };
  }
  throw new Error(`${file} kept changing; nothing restored`);
}

// Today in local time, YYYY-MM-DD: local-time.mjs localDay, the user's zone read at run time ({ zone } overrides it,
// for tests).
export const localToday = (d = new Date(), { zone } = {}) => localDay(d, { zone });

// an item waits for the user when its box is ' ', it carries #proposal, no ref is a started or approved one
// (START_REF) and its snooze is not a day after today ('YYYY-MM-DD', local time). The user's own lines never wait here.
export function proposalWaits(it, today = localToday()) {
  return !!it && it.box === ' ' && Array.isArray(it.tags) && it.tags.includes('#proposal')
    && !(Array.isArray(it.refs) ? it.refs : []).some((r) => START_REF.test(r)) && !(it.snooze && it.snooze > today);
}

// ---------- a hand-dispatched task closes its TODO lines ----------
// A brief main writes by hand quotes each TODO line it implements as "- line N: <item text>" (the line without
// its box) and names the project as "Project: <id>, root ...". When the task ends done, the dispatcher
// (dispatch.mjs) calls closeTaskTodos: each quote is matched by its text in that project's TODO.md (The user adds
// and removes lines, so N is only a tie-break), and a line still [ ] or [~] becomes [x] with the ref
// "done <YYYY-MM-DD local time> in task <id>" through markItems (every other byte kept). Skipped, with a reason: a task
// not done, a line already [x] or blocked [!], a quote no line matches any more (The user changed or removed it).
// A brief that starts with "# Night task <date>-" (NIGHT_BRIEF_RE) is left alone: such a brief quotes raw TODO lines,
// never "- line N:".
//   closeTaskTodos(task, { now }) -> { project, file, flipped: [{ line, title }], skipped: [{ line, text, reason }], reason }
//   (line is 0-based as everywhere in this module; reason is set when the whole task is skipped)
// closeTaskTodos runs only once landed. While mergeQueue.hq is on, a task with a part queued to land
// (part.landQueued) is skipped until each such part landed (part.landed, then task.landed): landingWait says why. With
// the flag off (the default) a done task flips its lines at once.
// A TODO line must not be admitted again while its first task is done but not yet landed: a task the
// scheduler admitted from a TODO line (source kind todo, ref "<project>:<line>", its brief starting with the line's
// title; sourceTodo) flips that line too, the same way and at the same time:
// the open line of that project with that title (without its #due: tag), the one nearest the ref's line first.
export const NIGHT_BRIEF_RE = /^\s*# Night task \d{4}-\d{2}-\d{2}-/;
const readJsonFile = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
export function landingWait(task, env = ENV) {
  const m = readJsonFile(path.join(env, 'runtime', 'hq-config.json'))?.mergeQueue;
  if (!m || typeof m !== 'object' || m.hq !== true || !task?.id) return '';
  let ns = [];
  try { ns = fs.readdirSync(path.join(env, 'tasks', String(task.id), 'parts')).filter((d) => /^\d+$/.test(d)); } catch {}
  const open = ns.map((n) => readJsonFile(path.join(env, 'tasks', String(task.id), 'parts', n, 'status.json')))
    .filter((p) => p && p.landQueued && p.landQueued.point !== 'none' && !p.landed && p.status !== 'cancelled');
  return open.length ? `not landed yet: part(s) ${open.map((p) => p.n).sort((a, b) => a - b).join(', ')} still wait to land; the lines flip once landed` : '';
}
const QUOTE_RE = /^[ \t]*- line (\d+): (.+?)[ \t]*$/gm;
const PROJECT_LINE_RE = /^Project: `?([A-Za-z0-9._-]+)`?(?=[,.\s]|$)/m;
const words = (s) => { const i = refStart(s); return (i >= 0 ? String(s).slice(0, i) : String(s)).replace(/\s+/g, ' ').trim(); };
// The user's words of an item line: everything after the box, without HQ's refs
const wordsOfLine = (raw) => { const m = ITEM_RE.exec(raw); return m ? words(raw.slice(m[1].length + 2)) : null; };
export function quotedTodos(text) {
  const t = String(text || '');
  const seen = new Set(), quotes = [];
  for (const m of t.matchAll(QUOTE_RE)) {
    const w = words(m[2].replace(/^-\s*\[[ ~xX!]\]\s*/, ''));
    if (w && !seen.has(w)) { seen.add(w); quotes.push({ n: Number(m[1]), text: w }); }
  }
  return { project: PROJECT_LINE_RE.exec(t)?.[1] || null, quotes };
}
// The TODO line a scheduler-admitted task came from: { project, n (1-based), title } or null
const SOURCE_REF_RE = /^([A-Za-z0-9._-]+):(\d+)$/;
const DUE_TAG_RE = /(^|\s)#due:\d{4}-\d{2}-\d{2}(?=\s|$)/gi;   // a #due: tag, taken out of the title
const lineTitle = (it) => String(it.title).replace(DUE_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
export function sourceTodo(task) {
  if (task?.source?.kind !== 'todo') return null;
  const m = SOURCE_REF_RE.exec(String(task.source.ref || ''));
  const title = String(task.text || '').split(/\r?\n[ \t]*\r?\n/)[0].replace(/\s+/g, ' ').trim();
  return m && title ? { project: m[1], n: Number(m[2]), title } : null;
}
export function closeTaskTodos(task, { now = Date.now() } = {}) {
  const out = { project: null, file: null, flipped: [], skipped: [], reason: null };
  const text = String(task?.text || '');
  if (NIGHT_BRIEF_RE.test(text)) return { ...out, reason: 'a "# Night task" brief: its lines are left alone' };
  const src = sourceTodo(task);
  const { project: named, quotes } = quotedTodos(text);
  if (!quotes.length && !src) return { ...out, reason: 'the brief quotes no "- line N:" TODO line' };
  const project = src ? src.project : named;   // a TODO line's brief holds the user's words, never HQ's "Project:" line
  out.project = project;
  if (task.status !== 'done') return { ...out, reason: `task is ${task.status || 'unknown'}, not done` };
  const landing = landingWait(task);   // only once landed
  if (landing) return { ...out, reason: landing };
  if (!project) return { ...out, reason: 'the brief names no "Project: <id>" line' };
  const p = findProject(project);
  if (!p) return { ...out, reason: `project ${project} is not in context/projects.json` };
  out.file = path.join(projectRoot(p), 'TODO.md');
  const { items } = readTodo(out.file);
  const ref = `done ${localToday(new Date(now))} in task ${task.id}`;
  const marks = [];
  const wanted = quotes.map((q) => ({ ...q, is: (it) => wordsOfLine(it.raw) === q.text, what: 'the quoted text' }));
  if (src) wanted.push({ n: src.n, text: src.title, is: (it) => lineTitle(it) === src.title, what: 'its title' });
  for (const q of wanted) {
    const hint = q.n - 1;
    const hits = items.filter(q.is).sort((a, b) => Math.abs(a.line - hint) - Math.abs(b.line - hint));
    const it = hits.find((h) => !marks.some((m) => m.line === h.line));
    if (!it) {
      const at = items.find((x) => x.line === hint);
      out.skipped.push({ line: hint, text: q.text, reason: at ? `no line has ${q.what}; line ${q.n} now reads ${JSON.stringify(at.title)}` : `no line has ${q.what} (changed or removed)` });
    } else if (it.box === 'x') out.skipped.push({ line: it.line, text: q.text, reason: 'already [x]' });
    else if (it.box === '!') out.skipped.push({ line: it.line, text: q.text, reason: 'blocked [!]: left for the user' });
    else marks.push({ line: it.line, box: 'x', ref, title: it.title });
  }
  if (marks.length) {
    const r = markItems(out.file, marks);
    for (const m of marks) {
      const s = r.skipped.find((k) => k.line === m.line);
      if (s) out.skipped.push({ line: m.line, text: m.title, reason: s.reason });
      else out.flipped.push({ line: m.line, title: m.title });
    }
  }
  return out;
}

export function todoTemplate(name = '') {
  return [
    `# TODO${name ? ` - ${name}` : ''}`,
    '',
    'One item per line: - [ ] P2 | title #tags | details | added YYYY-MM-DD | from user',
    'Boxes: [ ] open, [~] taken, [x] done, [!] blocked. Tags: #night-ok #needs-owner #prod #money #big #proposal',
    'Partwise only flips the box and appends " -> <ref>". This file is gitignored.',
    '',
  ].join('\n') + '\n';
}

const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
// Formats one item line (a '|' inside the words becomes '/', since '|' separates the fields).:
// starts, a real day 'YYYY-MM-DD', goes in as ' | starts <day>' right before ' | added <date>'; null, undefined or ''
// writes nothing, and anything else throws.
export function formatItem({ title, details, priority = 'P2', tags = [], from = 'user', date = localToday(), starts = null } = {}) {
  const t = oneLine(title);
  if (!t) throw new Error('title required');
  if (!PRIORITIES.includes(priority)) throw new Error(`priority must be P1, P2 or P3, not ${JSON.stringify(priority)}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error(`date must be YYYY-MM-DD, not ${JSON.stringify(date)}`);
  if (starts !== null && starts !== undefined && starts !== '' && !isDay(starts)) throw new Error('starts must be a date, YYYY-MM-DD');
  const tg = (Array.isArray(tags) ? tags : String(tags || '').split(/[\s,]+/)).filter(Boolean).map((x) => (x.startsWith('#') ? x : `#${x}`).toLowerCase());
  const bad = tg.filter((x) => !/^#[a-z][\w-]*$/.test(x));
  if (bad.length) throw new Error(`bad tag(s): ${bad.join(' ')}`);
  const d = oneLine(details);
  return `- [ ] ${priority} | ${[t, ...new Set(tg)].join(' ')}${d ? ` | ${d}` : ''}${starts ? ` | starts ${starts}` : ''} | added ${date} | from ${oneLine(from) || 'user'}`;
}

// Appends one item at the end of the file (creates it from the template when missing), keeping the
// file's line ending and its final-newline state. -> the new line
export function addItem(file, item = {}, { name = '' } = {}) {
  const newLine = formatItem(item);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, eol } = readTodo(file);
    let out;
    if (!text) out = todoTemplate(name) + newLine + '\n';
    else if (/\r?\n$/.test(text)) out = text + newLine + eol;
    else out = text + eol + newLine;
    if (writeIfUnchanged(file, text, out)) return newLine;
  }
  throw new Error(`${file} kept changing; item not added`);
}

// ---------- registry ----------
export const REGISTRY_KEYS = ['id', 'name', 'root', 'repo', 'defaultBranch', 'deployOnPush', 'lowRisk', 'nightEligible', 'weight', 'testCommands', 'buildCommand', 'preflightCommand', 'protectedPaths', 'needsOwner'];
export const registryPath = (env = ENV) => path.join(env, 'context', 'projects.json');
// projects registered outside context/projects.json (no module of this build writes them), { "projects": [...] } in the same entry
// shape, merged after context/projects.json: an id already there wins; a missing or unreadable file adds nothing
export const extraRegistryPath = (env = ENV) => path.join(env, 'runtime', 'projects-extra.json');
function readExtraProjects(env, known) {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(extraRegistryPath(env), 'utf8')); } catch { return []; }
  const seen = new Set(known.map((p) => String(p?.id || '').toLowerCase()));
  return (Array.isArray(j?.projects) ? j.projects : []).filter((p) => {
    const k = p && typeof p === 'object' && typeof p.id === 'string' ? p.id.toLowerCase() : '';
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
export function readProjects(env = ENV) {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(registryPath(env), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const base = Array.isArray(j?.projects) ? j.projects : [];
  return [...base, ...readExtraProjects(env, base)].map((p) => ({
    ...p,
    weight: Number.isFinite(p.weight) ? p.weight : 1,
    protectedPaths: Array.isArray(p.protectedPaths) ? p.protectedPaths : [],
    needsOwner: Array.isArray(p.needsOwner) ? p.needsOwner : [],
  }));
}
export function findProject(id, env = ENV) {
  const k = String(id || '').toLowerCase();
  return readProjects(env).find((p) => p.id.toLowerCase() === k || String(p.name || '').toLowerCase() === k) || null;
}
// root is relative to PROJECTS_ROOT (the projects root, or <scratch>\projects) unless absolute
export function projectRoot(project) {
  const p = typeof project === 'string' ? findProject(project) : project;
  if (!p?.root) throw new Error(`unknown project ${JSON.stringify(project)}`);
  return path.isAbsolute(p.root) ? path.resolve(p.root) : path.resolve(PROJECTS_ROOT, p.root);
}
export const todoPath = (project) => path.join(projectRoot(project), 'TODO.md');
