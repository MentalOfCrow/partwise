// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// GET /api/v2/needs-you, GET /api/v2/needs-you?lean=1 and POST /api/v2/needs-you/ack: what only the user can answer.
// Three kinds of item and nothing else: questions, guard holds and land approvals (the item model, their sources and
// answers: the header of tools/lib/needs-you.mjs). They are read from the part files the dispatcher and land.mjs write,
// so there is one lane, the user's, and every item counts.
// One cached answer: rebuilt when older than TTL_MS, or at once after a change the dispatcher's waiting memory or a land
// record saw, or an answer here.
//
//   needsYouState({ getData, running, now, force })   the cached answer: { generatedAt, builtAt, count, order, left, items,
//                                  empty, needsYou: { questions, guardHolds, landApprovals, forMain } }. items is every
//                                  item in order (questions, guard holds, land approvals; each oldest first); order their
//                                  ids; left the items that left in the last LEFT_KEEP_MS ({ id, kind, reason, by, at });
//                                  empty the plain words for an empty list, null where it has items; forMain is always []
//                                  (there is no main's lane; GET /api/v2/counts reads its length). getData and running
//                                  are taken for the callers' shape and not needed (the sources are the part files)
//   fullOf(state, now), leanOf(state, now)   the GET answer, and the lean one: { generatedAt, ageMs, count, order, left }
//   addItem(list, item, { prev })  the one door: every item of a build is added here, and only an item of the three
//                                  kinds gets in. -> { item, isNew } (isNew: the previous build of this process did not
//                                  hold its id; a fresh process sees each open item as new once), or null. Notify's
//                                  emit sits right at this door in the build (below), for a new opening only
//   sourcesOf({ now, waiting })    { waiting, decisions: [], landRows: [], acks: {} }: what tools/lib/api/overview.mjs
//                                  adds to the overview's data object. waiting is the waiting parts (the
//                                  dispatcher's memory, else the disk index); the other three are honest empties
//   ackRow(body, { now, via, tasksRoot, file })   one answer (below) -> { ok, answer, count }
//   invalidate(), resetNeedsYouCache()   drop the cached answer; tests: forget everything (the notify memory too)
//   handle(req, res, body, ctx)    the route; tools/lib/api/overview.mjs hands both paths here with its ctx
//
// Notify (tools/lib/notify.mjs, docs/NOTIFY.md): when a build's list gains an item, one emit right where addItem takes
// it: 'guard-hold' for a guard hold, 'needs-you' for a question or a land approval, with the task id and the task title
// (pause-wait.mjs taskTitle) and, only when the config opts in, the item's line as text. Each opening sends once per
// process: an item id this process has not sent, or one that opened again (a new since). The first build after the
// process starts only seeds that memory, so a restart never sends again what was already waiting. The memory lives in
// this process only (no state file), the emit goes to the user config's notify block, is never awaited and never
// throws, so a slow or dead target never holds an answer. A build runs only when something asks for this answer
// (GET /api/v2/needs-you, GET /api/v2/counts, an answer here); nothing builds it on a timer.
//
// POST /api/v2/needs-you/ack { id, decision, commit?, text?, by? }:
//   a question                    400: it is answered through POST /api/tasks/<task>/reply (that reaches the seat)
//   a guard hold                  decision resume or stop (tools/lib/needs-you-answered.mjs answerHold); 409 when the
//                                 part is no longer paused or its task ended
//   a land approval               decision yes or no, with commit, the full commit the card showed; recorded in
//                                 runtime/land-approvals.json. 404 when the part does not wait to land; 409 when the
//                                 commit moved since, the part was cancelled, or that commit was answered already
//   yes and resume count only from the user: by absent or the user's. Over HTTP the request also needs an Origin
//   header (a browser sends one, and so can any script, so it proves no page) and must not come from a process inside
//   a recorded run tree (the peer-process proof, tools/lib/peer-proof.mjs; Windows only, as run trees are).
//   Anything else is 403 and nothing changes. 400 for a bad body, 404 for an id no item can have.
// Read only except runtime/land-approvals.json and a guard hold's part file.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ENV } from '../config.mjs';
import { waitingOf } from '../sources-cache.mjs';
import { runPeer, PEER_REFUSED } from '../peer-proof.mjs';   // the peer-process proof for a yes or a resume over HTTP
import { normalizeBy, USER_BY, refOf, questionId, holdId, landId, landWaitOf, landWaitsNow, landVersion, dropReason,
  waitingSource, waitingVersion, notePart } from '../needs-you.mjs';
import { readLandApprovals, landApprovalsFile, writeLandApproval, answerHold, answeredBy, replyAfter } from '../needs-you-answered.mjs';
import { plainText, questionLine, landLine, holdLine, projectWords, EMPTY, LINE_MAX } from '../needs-you-plain.mjs';
import { LANES, kindRank, isItemKind } from '../needs-you-lane.mjs';
import { emit as notifyEmit } from '../notify.mjs';
import { taskTitle } from '../pause-wait.mjs';
export { normalizeBy, LINE_MAX };

export const TTL_MS = 2000;             // the longest an answered item can stay in a served answer
export const LEFT_KEEP_MS = 10 * 60000; // `left` keeps an item this long after it left
export const TITLE_MAX = 120;
export const ANSWERS = Object.freeze({ 'guard-hold': Object.freeze(['resume', 'stop']), 'land-approval': Object.freeze(['yes', 'no']) });
const USER_ONLY = new Set(['yes', 'resume']);
const BY_REASONS = new Set(['answered', 'approved', 'denied', 'resumed', 'stopped']);
const COMMIT_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const msOf = (v) => { const t = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const isoOrNull = (v) => { const t = msOf(v); return t === null ? null : new Date(t).toISOString(); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const statKey = (f) => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } };
const link = (label, href) => ({ label, href });

// the plain project names of the registry (context/projects.json { projects: [{ id, name, root }] }), read again only
// when the file changes
const REG = { key: null, names: new Map() };
function projectNames() {
  const f = path.join(ENV, 'context', 'projects.json');
  const k = statKey(f);
  if (k === REG.key) return REG.names;
  const names = new Map();
  for (const p of list((k === '-' ? null : readJson(f))?.projects)) {
    if (!isObj(p) || typeof p.name !== 'string' || !p.name.trim()) continue;
    for (const key of [p.id, typeof p.root === 'string' ? path.basename(p.root.replace(/[\\/]+$/, '')) : null]) if (typeof key === 'string' && key) names.set(key.toLowerCase(), p.name.trim());
  }
  Object.assign(REG, { key: k, names });
  return names;
}
const projectOf = (t) => { const p = t?.project; if (!p || typeof p !== 'string') return null; return /[\\/]/.test(p) ? path.basename(p.replace(/[\\/]+$/, '')).toLowerCase().replace(/\s+/g, '-') : p; };

// the items ----------
function itemOf({ id, kind, task, part, since, line, actions, own = {}, details = {} }) {
  const n = normalizeBy(typeof task.by === 'string' ? task.by : null);
  const by = typeof task.actor === 'string' && task.actor ? task.actor : n.by;
  const first = String(task.text || '').split(/\r?\n/)[0];
  return {
    id, kind, task: task.id, part: part.n,
    title: plainText(oneLine(part.title), TITLE_MAX) || plainText(oneLine(first), TITLE_MAX) || 'A part',
    line, since, ...own,
    seat: part.owner || part.sessionSeat || null, project: projectOf(task), at: since, actions, source: 'dispatch',
    by, origin: task.by && task.by !== by ? String(task.by) : null,
    details: { taskId: task.id, partId: part.n, links: [link('Task', `#/tasks/${task.id}`)], stuck: false, ...details },
  };
}
// a question takes approve and deny where it is a blocked call (the dispatcher's own ask), and an answer always
function questionItem(task, part, names) {
  const ni = part.needsInput;
  const blocked = list(ni.blocked).filter(isObj).map((b) => ({ action: b.action ?? null, reason: b.reason ?? null }));
  const source = typeof ni.source === 'string' ? ni.source : null;
  const question = oneLine(ni.question).slice(0, 2000);
  return itemOf({
    id: questionId(task.id, part.n), kind: 'question', task, part, since: isoOrNull(ni.asked),
    line: questionLine({ name: projectWords(projectOf(task), names), text: question }),
    actions: source === 'permission_denials' || blocked.length ? ['approve', 'deny', 'answer'] : ['answer'],
    own: { question, options: list(ni.options).map(oneLine).filter(Boolean), blocked },
    details: { question, blocked, options: list(ni.options), source },
  });
}
function holdItem(task, part, names) {
  const p = part.paused;
  const rule = typeof p.rule === 'string' && p.rule ? p.rule : null;
  const reason = oneLine(p.reason).slice(0, 300);
  return itemOf({
    id: holdId(task.id, part.n), kind: 'guard-hold', task, part, since: isoOrNull(p.since),
    line: holdLine({ name: projectWords(projectOf(task), names), title: part.title, reason }),
    actions: [...ANSWERS['guard-hold']], own: { rule, reason }, details: { text: reason, rule },
  });
}
function landItem(task, part, names) {
  const l = part.land;
  const own = { commit: l.commit, verdict: l.verdict, branch: l.branch ?? null, target: l.target ?? null };
  return itemOf({
    id: landId(task.id, part.n, l.commit), kind: 'land-approval', task, part, since: l.since ?? null,
    line: landLine({ name: projectWords(projectOf(task), names), title: part.title }),
    actions: [...ANSWERS['land-approval']], own, details: { ...own },
  });
}

// The one door. Notify's emit sits right after it in the build (notifyItem below), for a new opening only.
export function addItem(items, item, { prev = null } = {}) {
  if (!Array.isArray(items) || !isObj(item) || !isItemKind(item.kind) || typeof item.id !== 'string' || items.some((x) => x.id === item.id)) return null;
  const isNew = !(prev instanceof Set && prev.has(item.id));
  items.push(item);
  return { item, isNew };
}
// notify: id -> the since of the opening this process last sent (or seeded); seeded once the first build ran
const NOTIFIED = { seeded: false, sent: new Map() };
function notifyItem(item, title, seed) {
  const since = item.since ?? null;
  if (NOTIFIED.sent.has(item.id) && NOTIFIED.sent.get(item.id) === since) return;
  NOTIFIED.sent.set(item.id, since);
  if (seed) return;
  const event = item.kind === 'guard-hold' ? 'guard-hold' : 'needs-you';
  try { notifyEmit(event, { taskId: item.task, title: title || '', text: item.line }).catch(() => {}); } catch {}
}

export function sourcesOf({ now = Date.now(), waiting: withWaiting = true } = {}) {
  let waiting;
  if (withWaiting) { try { waiting = waitingOf({ memory: () => waitingSource({ now }) }); } catch { waiting = []; } }
  // honest empties: there are no decision rows, lander rows or ack store any more
  return { ...(withWaiting ? { waiting } : {}), decisions: [], landRows: [], acks: {} };
}

// the cached answer ----------
const CACHE = { state: null, key: null, building: null, left: new Map(), prev: null };
const sourceKey = () => `${waitingVersion()}|${landVersion()}|${statKey(landApprovalsFile())}`;
export function invalidate() { CACHE.key = null; }
export function resetNeedsYouCache() { Object.assign(CACHE, { state: null, key: null, building: null, left: new Map(), prev: null }); REG.key = null; Object.assign(NOTIFIED, { seeded: false, sent: new Map() }); }

// who answered an item that left, read now (only for a reason that is an answer)
function whoAnswered(it) {
  const ref = refOf(it);
  if (!ref) return null;
  const part = readJson(path.join(PATHS.tasks, ref.task, 'parts', String(ref.part), 'status.json'));
  return answeredBy(it.kind, part, it.kind === 'land-approval' ? readLandApprovals()[`${ref.task}/${ref.part}`] || null : null);
}
function trackLeft(items, now) {
  const still = new Set(items.map((it) => it.id));
  if (CACHE.prev) for (const [id, it] of CACHE.prev) {
    if (still.has(id) || CACHE.left.has(id)) continue;
    let reason = null, by = null;
    try { reason = dropReason(it, { tasksRoot: PATHS.tasks }); } catch {}
    try { if (BY_REASONS.has(reason)) by = whoAnswered(it); } catch {}
    CACHE.left.set(id, { id, kind: it.kind, reason: reason || 'closed', by: by || null, at: new Date(now).toISOString() });
  }
  for (const id of still) CACHE.left.delete(id);   // an item that came back is open again
  for (const [id, l] of CACHE.left) { const t = Date.parse(l.at); if (now - t > LEFT_KEEP_MS || t > now + LEFT_KEEP_MS) CACHE.left.delete(id); }
}
const sinceOf = (it) => msOf(it.since) ?? Number.MAX_SAFE_INTEGER;
async function build({ now }) {
  const names = projectNames();
  let waiting = [], lands = [], approvals = {};
  try { waiting = list(waitingOf({ memory: () => waitingSource({ now }) })); } catch {}
  try { lands = landWaitsNow(); } catch {}
  try { approvals = readLandApprovals(); } catch {}
  const found = [], titles = new Map();   // titles: task id -> the task title notify sends
  const noteTitle = (t) => { if (!titles.has(t.id)) { try { titles.set(t.id, taskTitle(t)); } catch { titles.set(t.id, null); } } };
  for (const w of waiting) {
    const t = w?.task, p = w?.part;
    if (!isObj(t) || !t.id || !isObj(p) || !Number.isInteger(p.n)) continue;
    if (p.status === 'needs_input' && isObj(p.needsInput) && !replyAfter(p, msOf(p.needsInput.asked))) { found.push(questionItem(t, p, names)); noteTitle(t); }
    else if (p.status === 'paused' && isObj(p.paused)) { found.push(holdItem(t, p, names)); noteTitle(t); }
  }
  for (const { task: t, part: p } of lands) {
    if (approvals[`${t.id}/${p.n}`]?.commit === p.land.commit) continue;   // answered for this commit: land.mjs has it
    found.push(landItem(t, p, names));
    noteTitle(t);
  }
  found.sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || sinceOf(a) - sinceOf(b) || a.id.localeCompare(b.id));
  const items = [], prev = CACHE.prev ? new Set(CACHE.prev.keys()) : null;
  const seed = !NOTIFIED.seeded;   // notify: the first build after the process starts only seeds
  for (const it of found) { const r = addItem(items, it, { prev }); if (r) notifyItem(r.item, titles.get(r.item.task), seed); }
  NOTIFIED.seeded = true;
  trackLeft(items, now);
  CACHE.prev = new Map(items.map((it) => [it.id, it]));
  const needsYou = { questions: [], guardHolds: [], landApprovals: [], forMain: [] };
  for (const it of items) needsYou[LANES[it.kind]].push(it);
  const empty = { all: items.length ? null : EMPTY.all };
  for (const lane of Object.values(LANES)) empty[lane] = needsYou[lane].length ? null : EMPTY[lane];
  const left = [...CACHE.left.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { generatedAt: new Date(now).toISOString(), builtAt: now, count: items.length, order: items.map((it) => it.id), left, items, empty, needsYou };
}
export async function needsYouState({ getData = null, running = null, now = Date.now(), force = false } = {}) {
  void getData; void running;
  const key = sourceKey();
  const s = CACHE.state;
  if (!force && s && CACHE.key === key && now - s.builtAt < TTL_MS && now >= s.builtAt) return s;
  if (CACHE.building) return CACHE.building;
  CACHE.building = build({ now })
    .then((st) => { CACHE.state = st; CACHE.key = key; return st; })
    .finally(() => { CACHE.building = null; });
  return CACHE.building;
}
const ageOf = (s, now) => Math.max(0, now - s.builtAt);
export const fullOf = (s, now = Date.now()) => ({ generatedAt: s.generatedAt, ageMs: ageOf(s, now), count: s.count, order: s.order, left: s.left, items: s.items, empty: s.empty, needsYou: s.needsYou });
export const leanOf = (s, now = Date.now()) => ({ generatedAt: s.generatedAt, ageMs: ageOf(s, now), count: s.count, order: s.order, left: s.left });

// ---------- POST /api/v2/needs-you/ack ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
// via: null in process (this server's own code, the tests); { origin, peer } for a request (handle below). peer: the
// peer-process proof, asked last and only here; it refuses a sender inside a recorded run tree (peer-proof.mjs).
async function userOnly(who, via) {
  if (who.by !== USER_BY) throw new HttpError(403, 'only the user can say yes to a landing or resume a guard hold; nothing changed');
  if (!via) return;
  if (!(typeof via.origin === 'string' && via.origin)) throw new HttpError(403, 'a yes or a resume over HTTP needs an Origin header, as a browser sends it; nothing changed');
  const hit = via.peer ? await via.peer() : null;
  if (hit) throw new HttpError(403, `${PEER_REFUSED}: ${hit.why}; nothing changed`);
}
function landAnswer(ref, { decision, commit, who, text, now, tasksRoot, file }) {
  const task = readJson(path.join(tasksRoot, ref.task, 'task.json'));
  const part = readJson(path.join(tasksRoot, ref.task, 'parts', String(ref.part), 'status.json'));
  if (!isObj(task) || !isObj(part)) throw new HttpError(404, 'no such part');
  if (task.status === 'cancelled' || part.status === 'cancelled') throw new HttpError(409, 'the part was cancelled; nothing was recorded');
  const wait = landWaitOf(part);
  if (!wait) throw new HttpError(404, 'that part is not waiting to land');
  if (wait.commit !== commit) throw new HttpError(409, 'the commit moved since this card showed it; nothing was recorded');
  if (readLandApprovals(file)[`${ref.task}/${ref.part}`]?.commit === commit) throw new HttpError(409, 'this commit was answered already');
  const approval = writeLandApproval({ task: ref.task, part: ref.part, answer: decision, commit, verdict: wait.verdict, by: who.by, origin: who.origin, text }, { file, now });
  return { commit, approval };
}
function holdAnswer(ref, { decision, who, text, now, tasksRoot }) {
  const byWords = who.by === USER_BY ? 'the user' : who.origin || who.by;
  const r = answerHold({ task: ref.task, n: ref.part, decision, by: who.by, byWords, text, now, root: tasksRoot });
  if (!r.ok) throw new HttpError(r.status, r.error);
  try { notePart(ref.task, r.part); } catch {}   // the waiting memory drops it now, not at its next seed
  return { status: r.part.status };
}
export async function ackRow(body = {}, { now = Date.now(), via = null, tasksRoot = PATHS.tasks, file = landApprovalsFile() } = {}) {
  const b = isObj(body) ? body : {};
  const id = typeof b.id === 'string' ? b.id.trim() : '';
  if (!id || id.length > 200) throw new HttpError(400, 'id is required');
  if (b.decision != null && typeof b.decision !== 'string') throw new HttpError(400, 'decision must be a string');
  if (b.text != null && typeof b.text !== 'string') throw new HttpError(400, 'text must be a string');
  if (b.by != null && typeof b.by !== 'string') throw new HttpError(400, 'by must be a string');
  const decision = String(b.decision || '').trim().toLowerCase();
  const text = oneLine(b.text || '');
  if (text.length > 2000) throw new HttpError(400, 'text is too long');
  const ref = refOf(id);
  if (!ref) throw new HttpError(404, 'no question, guard hold or land approval has that id');
  if (ref.kind === 'question') throw new HttpError(400, `a question is answered through POST /api/tasks/${ref.task}/reply with its part and text (that reaches the seat)`);
  const allowed = ANSWERS[ref.kind];
  if (!allowed.includes(decision)) throw new HttpError(400, `decision must be ${allowed.join(' or ')}`);
  let commit = null;
  if (ref.kind === 'land-approval') {
    commit = typeof b.commit === 'string' ? b.commit.trim().toLowerCase() : '';
    if (!COMMIT_RE.test(commit)) throw new HttpError(400, 'commit is required: the full commit the card showed');
    if (!commit.startsWith(ref.commit12)) throw new HttpError(400, 'commit is not the one this item names');
  }
  const who = normalizeBy(b.by ?? null);
  if (USER_ONLY.has(decision)) await userOnly(who, via);
  const at = new Date(now).toISOString();
  const done = ref.kind === 'land-approval'
    ? landAnswer(ref, { decision, commit, who, text, now, tasksRoot, file })
    : holdAnswer(ref, { decision, who, text, now, tasksRoot });
  invalidate();
  const after = await needsYouState({ now: Math.max(now, Date.now()), force: true });
  return { ok: true, answer: { id, kind: ref.kind, decision, by: who.by, origin: who.origin, at, ...done }, count: after.count };
}

// ---------- route ----------
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}
export async function handle(req, res, body, ctx = {}) {
  const url = String(ctx.url ?? req.url ?? '').split('?')[0];
  if (url !== '/api/v2/needs-you' && url !== '/api/v2/needs-you/ack') return false;
  const send = ctx.send || sendJson;
  if (url === '/api/v2/needs-you/ack') {
    if (req.method !== 'POST') return send(res, 405, { error: `${req.method} ${url}: use POST` }), true;
    let b = body;
    if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch { return send(res, 400, { error: 'body must be JSON' }), true; } }
    // the request's Origin (hq.mjs refused any other than this server's): a yes or a resume needs one. peer: the
    // peer-process proof for this request (peer-proof.mjs runPeer; ctx.runPeer in the tests)
    const via = { origin: typeof req.headers?.origin === 'string' ? req.headers.origin : null, peer: () => (ctx.runPeer || runPeer)(req) };
    try { return send(res, 200, await ackRow(b, { via })), true; }
    catch (e) { return send(res, e.status || 500, { error: e.status ? e.message : `answer failed: ${oneLine(e?.message).slice(0, 200)}` }), true; }
  }
  if (req.method !== 'GET') return send(res, 405, { error: `${req.method} ${url}: read only, use GET` }), true;
  const query = new URLSearchParams(String(req.url || '').split('?')[1] || '');
  const state = await needsYouState({ getData: ctx.getData, running: ctx.running });
  const now = Date.now();
  return send(res, 200, query.get('lean') === '1' ? leanOf(state, now) : fullOf(state, now)), true;
}
