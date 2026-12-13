// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Console view model: the box where the user types a task, with
// templates, the three modes and a project picker. Action: createTask.
// Sources: templates is GET /api/templates (tools/hq.mjs readTemplates, the templates file in your state folder),
// merged with the shipped list in dashboard/lib/task-templates.js; createTask(body) is POST /api/tasks (tools/lib/dispatch.mjs createTask), answer
// 201 {id}. Projects are the Console's list (PROJECTS): the values POST /api/tasks accepts ("Home" or a folder
// under <home>), plus any project a template names.
// Strategy: Auto lets HQ choose Solo, Chain, Pair, Hybrid or Fleet after planning; any other
// choice goes in the body as strategy (Fleet tasks only). Once the created task has task.strategy (GET
// /api/tasks/<id>, after its planner), lastCreated carries {mode, name, reason, overridden}; the
// strategy-chosen event reloads this view model.
// Budget and model hints: the body gets budget and allowModelHints
// only when the form sets them; HQ stores them on the task as budgetTokens and allowModelHints.
// Duplicate briefs: a 409 from POST /api/tasks fills duplicate; sendAnyway resends with force.
// First priority: the form's switch puts priority: 1 in the body (dispatch.mjs createTask,
// tools/lib/priority.mjs: its ready parts take the next free slot first); off sends no priority field.
// the composer's pure parts, below "the composer". Templates
// pass short, meaning and group through when the answer has them. MODEL_CHOICES (the six options and the pair each
// sends), WHEN_CHOICES, the picker list (pickerTemplates), the project list (composerProjects), the short-line check
// (tooShort), the request builder (composeRequest: a new clientId on every request; postRequest sends one, so a Retry
// that posts the same request again reuses its clientId) and the per-box draft store over an injected Storage
// (draftStore). lib/models.ts types the model list, lib/compose.ts wraps the rest in hooks. taskBody, createTask and
// sendAnyway are unchanged: the composer builds its own request on top of taskBody. Every composer send is a task.

import { TASK_TEMPLATES } from '../task-templates.js';
import { localClock, localDay, relative } from '../time.js';
import { isFewWords } from './short-line.js';   // one or two words are no task
import { HQ_FOLDER, labelOf, folderName } from './project-labels.js';   // the user's project names

// Hints: the card copy where it says what HQ does; every mode gets a critic
// (tools/lib/dispatch.mjs sends a finished part to review unless it is a slice).
const MODES = [
  { id: 'fleet', label: 'Fleet', hint: 'Split into parts. Run slots work in parallel, critics check each part.', needsSeat: false },
  { id: 'direct', label: 'Direct', hint: 'One run slot does it start to end, no split.', needsSeat: true },
  { id: 'pair', label: 'Pair', hint: 'One run slot builds, another checks.', needsSeat: false },
];
const MODE_IDS = MODES.map((m) => m.id);
// How a Fleet task runs (tools/lib/strategy/apply.mjs); auto sends nothing and HQ chooses.
const STRATEGIES = [
  { id: 'auto', label: 'Auto', hint: 'Partwise picks after planning, from how coupled the parts are and the usage limit left.' },
  { id: 'solo', label: 'Solo', hint: 'One run slot, one session, a critic at the end.' },
  { id: 'chain', label: 'Chain', hint: 'Parts one after another, handing off.' },
  { id: 'pair', label: 'Pair', hint: 'One run slot builds it all, a second run slot checks.' },
  { id: 'hybrid', label: 'Hybrid', hint: 'One run slot builds the shared base, then parts fan out.' },
  { id: 'fleet', label: 'Fleet', hint: 'Independent parts in parallel, then QA.' },
];
const STRATEGY_IDS = STRATEGIES.map((s) => s.id);

// id: the project value POST /api/tasks takes; name: what people read. Only Home and Partwise's own repo; the
// user's projects come from vm/project-labels.js, never from this file.
export const PROJECTS = [
  { id: 'Home', name: 'Home' },
  { id: HQ_FOLDER, name: 'Partwise' },
];

// Display name of a task's project value ('Home', a folder under <home>, or a full path): Home and Partwise by their
// value or last folder, a project the user has by its name (vm/project-labels.js; list as it takes them, the list the
// dashboard set when none is given), else the last folder as it is.
export function projectName(project, list = null) {
  const p = typeof project === 'string' ? project.trim() : '';
  if (!p || /^home$/i.test(p)) return 'Home';
  const low = p.toLowerCase().replace(/\//g, '\\');
  const last = folderName(p).toLowerCase();
  const hit = PROJECTS.find((x) => x.id.toLowerCase() === low || (x.id !== 'Home' && x.id.toLowerCase() === last));
  if (hit) return hit.name;
  const label = labelOf(p, list ?? undefined);
  if (label) return label;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

function trio(name, iso, now) {
  const ms = typeof iso === 'string' && iso ? Date.parse(iso) : NaN;
  const ok = Number.isFinite(ms);
  const text = !ok ? '' : Math.abs(ms - now) > 6 * 86400000 ? localDay(iso) : localClock(iso);
  const rel = ok ? relative(iso, now) : '';
  if (!name) return { at: ok ? iso : null, atText: text, atIn: rel };
  return { [`${name}At`]: ok ? iso : null, [`${name}Text`]: text, [`${name}In`]: rel };
}
const str = (v) => (typeof v === 'string' ? v : '');
const listOf = (body, key) => (Array.isArray(body) ? body : body && Array.isArray(body[key]) ? body[key] : []);

function templatesOf(body) {
  return listOf(body, 'templates').filter((t) => t && str(t.text).trim()).map((t, i) => {
    const out = {
      id: str(t.id) || `t${i + 1}`,
      name: str(t.title) || str(t.name) || str(t.text).slice(0, 60),
      text: str(t.text),
      mode: MODE_IDS.includes(t.mode) ? t.mode : 'fleet',
      project: str(t.project),
      persona: str(t.persona),
      seat: str(t.seat),
      note: str(t.note),
    };
    // the picker's fields, only when the answer has them (GET /api/templates drops them today)
    for (const k of ['short', 'meaning', 'group']) if (str(t[k]).trim()) out[k] = str(t[k]).trim();
    return out;
  });
}

function projectsOf(templates, todosBody) {
  const out = PROJECTS.map((p) => ({ ...p }));
  const has = (id) => out.some((p) => p.id.toLowerCase() === String(id).toLowerCase());
  for (const p of listOf(todosBody, 'projects')) {
    const id = p && (str(p.root) || str(p.id));
    if (id && !has(id) && !out.some((x) => x.name === str(p.name))) out.push({ id, name: str(p.name) || projectName(id) });
  }
  for (const t of templates) if (t.project && !has(t.project)) out.push({ id: t.project, name: projectName(t.project) });
  return out;
}

// Pure: raw = {templates: GET /api/templates body, todos: optional body}.
export function build(raw = {}, now = Date.now(), params = {}) {
  const templates = templatesOf(raw.templates);
  return {
    status: 'ready', error: null, ...trio('loaded', new Date(now).toISOString(), now), pending: {},
    templates,
    modes: MODES.map((m) => ({ ...m })),
    strategies: STRATEGIES.map((s) => ({ ...s })),
    projects: projectsOf(templates, raw.todos),
    lastCreated: null,
    duplicate: null,
  };
}

export const reloadOn = ['strategy-'];

// The created task's strategy (task.strategy of GET /api/tasks/<id>), or null before its planner is done.
function strategyOf(task) {
  const s = task && task.strategy;
  if (!s || !STRATEGY_IDS.includes(s.mode) || s.mode === 'auto') return null;
  return { mode: s.mode, name: STRATEGIES.find((x) => x.id === s.mode).label, reason: str(s.reason), overridden: s.overridden === true };
}

// ---------- state, load, subscribe ----------
const S = { vm: { ...build({}), status: 'loading', loadedAt: null, loadedText: '', loadedIn: '' }, api: null, params: {}, pending: {}, lastCreated: null, duplicate: null, subs: new Set(), seq: 0 };

export function get() { return S.vm; }

export function subscribe(fn) {
  S.subs.add(fn);
  return () => S.subs.delete(fn);
}

// the refused body stays in S.duplicate for sendAnyway; the view gets the task it duplicates
const duplicateView = (d) => (d ? { id: d.id, by: d.by, createdAt: d.createdAt, createdText: d.createdText, createdIn: d.createdIn, message: d.message } : null);

function notify() {
  S.vm = { ...S.vm, pending: { ...S.pending }, lastCreated: S.lastCreated, duplicate: duplicateView(S.duplicate) };
  for (const fn of [...S.subs]) { try { fn(S.vm); } catch {} }
}

function errorOf(e) {
  return { message: str(e && e.message) || str(e && e.body && e.body.error) || 'Something went wrong', status: e && Number.isFinite(e.status) ? e.status : null, code: (e && (e.code || e.name)) || null };
}

export async function load(api, params = {}) {
  S.api = api;
  S.params = params || {};
  const seq = ++S.seq;
  try {
    const templates = await api.templates();
    if (seq !== S.seq) return S.vm;
    S.vm = build({ templates }, Date.now(), S.params);
  } catch (e) {
    if (seq !== S.seq) return S.vm;
    // the last good lists stay; modes and projects stay usable even before a first good load
    const base = S.vm.loadedAt ? S.vm : { ...build({}, Date.now(), S.params), loadedAt: null, loadedText: '', loadedIn: '' };
    S.vm = { ...base, status: 'error', error: errorOf(e) };
  }
  if (seq === S.seq) await lastStrategy(api);
  notify();
  return S.vm;
}

// The created task's strategy, once its planner is done: one GET per load until it is there.
async function lastStrategy(api) {
  const last = S.lastCreated;
  if (!last || !last.id || last.strategy || typeof api.task !== 'function') return;
  let s = null;
  try { s = strategyOf(await api.task(last.id)); } catch { return; }
  if (s && S.lastCreated === last) S.lastCreated = { ...last, strategy: s };
}

function messageOf(e) { return str(e && e.message) || str(e && e.body && e.body.error) || 'Something went wrong'; }

async function act(key, call, okMessage, okStatus) {
  S.pending[key] = { state: 'pending', message: '', at: new Date().toISOString() };
  notify();
  const api = S.api;
  let out;
  try {
    if (!api) throw Object.assign(new Error('Not connected yet; try again in a moment'), { status: null, code: 'not-loaded' });
    const body = await call(api);
    const message = str(body && body.message) || okMessage(body);
    S.pending[key] = { state: 'ok', message, at: new Date().toISOString() };
    out = { ok: true, status: okStatus, message, body };
  } catch (e) {
    const message = messageOf(e);
    S.pending[key] = { state: 'error', message, at: new Date().toISOString() };
    out = { ok: false, status: e && Number.isFinite(e.status) ? e.status : null, message, body: (e && e.body) || null };
  }
  if (out.ok) S.lastCreated = out.body && out.body.id ? { id: out.body.id } : null;
  notify();
  if (api) await load(api, S.params);
  return out;
}

// The Token budget field: '400000' gives 400000, blank gives null (no budget), anything
// else NaN (not a whole number of tokens above 0: the form says so and does not start the task).
export function budgetValue(v) {
  const s = v === null || v === undefined ? '' : String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : NaN;
}

// The body POST /api/tasks gets: {text, mode, project} plus seat (Direct) and persona when known, and
// strategy on a Fleet task when it is not Auto. A blank field falls back to the chosen template's value.
// budget (whole tokens) and allowModelHints: true only when set.
// priority 1 when First priority is on, else no priority field.
// force: true sends a brief HQ refused as a 30-minute duplicate anyway.
export function taskBody({ text, mode, template, project, seat, persona, strategy, budget, allowModelHints, priority, force } = {}, templates = S.vm.templates) {
  const t = template ? (templates || []).find((x) => x.id === template) || null : null;
  const body = {
    text: str(text).trim() || (t ? t.text : ''),
    mode: MODE_IDS.includes(mode) ? mode : t ? t.mode : 'fleet',
    project: str(project).trim() || (t && t.project) || 'Home',
  };
  const s = str(seat).trim() || (t && body.mode === 'direct' ? t.seat : '');
  if (s) body.seat = s;
  const p = str(persona).trim() || (t ? t.persona : '');
  if (p) body.persona = p;
  if (body.mode === 'fleet' && STRATEGY_IDS.includes(strategy) && strategy !== 'auto') body.strategy = strategy;
  const b = budgetValue(budget);
  if (Number.isInteger(b)) body.budget = b;
  if (allowModelHints === true) body.allowModelHints = true;
  if (priority === 1 || priority === true) body.priority = 1;
  if (force === true) body.force = true;
  return body;
}

// Answer 201 {id}: the returned body carries the new task id. A 409 duplicate brief ({error, id, created, by}: the
// same brief went in under 30 minutes ago) leaves vm.duplicate { id, by, createdAt, createdText, createdIn, message }
// and out.duplicate; sendAnyway then sends that same body with force: true. Any other answer clears it.
export function createTask(opts = {}) {
  return send(taskBody(opts));
}
export function sendAnyway() {
  const d = S.duplicate;
  if (!d) return Promise.resolve({ ok: false, status: null, message: 'No refused brief to send again', body: null });
  return send({ ...d.body, force: true });
}
async function send(body) {
  const out = await act('createTask', (api) => api.createTask(body), (b) => (b && b.id ? `Task ${b.id} created` : 'Task created'), 201);
  const b = out.body;
  S.duplicate = !out.ok && out.status === 409 && b && typeof b === 'object' && b.id
    ? { id: str(b.id), by: str(b.by) || null, ...trio('created', str(b.created), Date.now()), message: str(b.error) || 'duplicate brief', body }
    : null;
  if (S.duplicate) out.duplicate = duplicateView(S.duplicate);
  notify();
  return out;
}

// ---------- the composer ----------
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);

// The model dropdown's six options, in order. value is the composer's key; model and effort are the pair a
// request sends, as the fleet's full ids (tools/lib/config.mjs runModel); short is the trigger's word.
export const MODEL_CHOICES = Object.freeze([
  { value: 'auto', label: 'Auto', short: 'Auto', hint: 'Opus 5.5, effort picked by task size: extra high, max or ultracode', model: null, effort: null },
  { value: 'opus-xhigh', label: 'Opus 5.5 · extra high', short: 'Opus extra high', hint: 'Most tasks', model: 'claude-opus-5-5', effort: 'xhigh' },
  { value: 'opus-max', label: 'Opus 5.5 · max', short: 'Opus max', hint: 'Hard bugs, long specs', model: 'claude-opus-5-5', effort: 'max' },
  { value: 'opus-ultracode', label: 'Opus 5.5 · ultracode', short: 'Opus ultracode', hint: 'Runs as a workflow of several agents; costs the most', model: 'claude-opus-5-5', effort: 'ultracode' },
  { value: 'fable', label: 'Fable 5.1', short: 'Fable', hint: 'Complex design and bugs', model: 'claude-fable-5-1', effort: null },
  { value: 'sonnet', label: 'Sonnet 5.5', short: 'Sonnet', hint: 'Quick, small jobs', model: 'claude-sonnet-5-5', effort: null },
].map((m) => Object.freeze(m)));
const MODEL_VALUES = MODEL_CHOICES.map((m) => m.value);
const choiceOf = (value) => MODEL_CHOICES.find((m) => m.value === value) || MODEL_CHOICES[0];

// The list as the dropdown shows it: a copy of the six options, each one open to pick.
export function modelChoices() {
  return MODEL_CHOICES.map((m) => ({ ...m }));
}
// what a pick sends: Auto is { model: null, effort: null }; an unknown value reads as Auto
export function modelPair(value) {
  const m = choiceOf(value);
  return { model: m.model, effort: m.effort };
}
// When: Now, or Next free seat of my pick (sent Direct to that seat; the user's pick wins)
export const WHEN_CHOICES = Object.freeze([
  { value: 'now', label: 'Now', short: 'Now' },
  { value: 'seat', label: 'Next free run slot of my pick', short: 'My pick', hint: 'Your pick wins' },
].map((w) => Object.freeze(w)));
const WHEN_VALUES = WHEN_CHOICES.map((w) => w.value);

// ---------- the template picker ----------
export const TEMPLATE_GROUPS = Object.freeze(['Build', 'Fix', 'QA', 'Research', 'Ship', 'Write', 'Grow']);
export const OTHER_GROUP = 'Other';   // a template without one of the seven groups (none in dashboard/lib/task-templates.js)
const slashes = (p) => str(p).trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

// The picker's rows: the GET /api/templates list (the view model's templates or the raw answer; null while it has not
// answered) merged by id with the shipped list (dashboard/lib/task-templates.js, the default fileList), because the
// route drops short, meaning and group. A missing short falls back to the title and a missing meaning to the note. Rows go in
// TEMPLATE_GROUPS order (Other last), in list order inside a group.
//   -> [{ id, short, meaning, group, title, text, mode, project, persona, seat }]
/** @param {unknown} apiList @param {readonly unknown[]} [fileList] */
export function pickerTemplates(apiList, fileList = TASK_TEMPLATES) {
  const file = new Map(arr(fileList).filter(isObj).map((t) => [str(t.id), t]));
  const list = Array.isArray(apiList) ? apiList : arr(fileList);
  const rows = list.filter(isObj).map((t) => {
    const f = file.get(str(t.id)) || {};
    const title = str(t.title).trim() || str(t.name).trim() || str(f.title).trim();
    const group = str(t.group).trim() || str(f.group).trim();
    return {
      id: str(t.id),
      short: str(t.short).trim() || str(f.short).trim() || title,
      meaning: str(t.meaning).trim() || str(f.meaning).trim() || str(t.note).trim() || str(f.note).trim(),
      group: TEMPLATE_GROUPS.includes(group) ? group : OTHER_GROUP,
      title,
      text: str(t.text) || str(f.text),
      mode: MODE_IDS.includes(t.mode) ? t.mode : MODE_IDS.includes(f.mode) ? f.mode : 'fleet',
      project: typeof t.project === 'string' ? t.project : str(f.project),
      persona: str(t.persona) || str(f.persona),
      seat: str(t.seat) || str(f.seat),
    };
  }).filter((t) => t.id && t.text.trim());
  const rank = (g) => (TEMPLATE_GROUPS.includes(g) ? TEMPLATE_GROUPS.indexOf(g) : TEMPLATE_GROUPS.length);
  return rows.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t.group) - rank(b.t.group) || a.i - b.i).map(({ t }) => t);
}
// the picker's search: short title, meaning, long title or group, any case
export function matchTemplate(t, query) {
  const q = str(query).trim().toLowerCase();
  if (!q) return true;
  return [t?.short, t?.meaning, t?.title, t?.group].some((s) => str(s).toLowerCase().includes(q));
}

// ---------- the project dropdown ----------
// Any project first (no project: a task runs in Home), then today's Console list and the projects of an optional
// { projects: [{ id, name, root }] } list. value is what POST /api/tasks takes (a folder under <home>); id is the
// project's id in that list (null for a folder outside it).
//   -> [{ value, label, id }]
export function composerProjects(todosBody) {
  const out = [{ value: '', label: 'Any project', id: null }];
  const add = (value, label, id) => {
    if (!value) return;
    const hit = out.find((o) => o.value && slashes(o.value) === slashes(value));
    if (hit) { if (id && !hit.id) hit.id = id; return; }
    out.push({ value, label: label || projectName(value), id: id || null });
  };
  for (const p of PROJECTS) if (p.id !== 'Home') add(p.id, p.name, null);
  for (const p of listOf(todosBody, 'projects')) if (isObj(p)) add(str(p.root) || str(p.id), str(p.name), str(p.id) || null);
  return out;
}
// A project prop (a folder value, a registry id, or Home) as one of the list's options: Home and '' are Any project;
// one the list does not have (yet) stands as its own option with the folder's name.
export function projectOf(value, projects = []) {
  const v = str(value).trim();
  const any = arr(projects).find((p) => p && !p.value) || { value: '', label: 'Any project', id: null };
  if (!v || /^home$/i.test(v)) return any;
  const low = v.toLowerCase();
  return arr(projects).find((p) => p && p.value && (slashes(p.value) === slashes(v) || (p.id && p.id.toLowerCase() === low))) || { value: v, label: projectName(v), id: null };
}

// ---------- the requests ----------
export const ROUTES = Object.freeze(['task']);
// A new id for one request; rand is injectable (lib/compose.ts passes crypto.getRandomValues where the browser has it).
export function newClientId(now = Date.now(), rand = Math.random) {
  let r = '';
  for (let i = 0; i < 10; i++) r += Math.floor(rand() * 36).toString(36);
  return `c-${Math.floor(now).toString(36)}-${r}`;
}
// the text a request carries: what the user typed, then the picked template's text under it
export function composedText(text, template) {
  return [str(text).trim(), isObj(template) ? str(template.text).trim() : ''].filter(Boolean).join('\n\n');
}

// One or two words are no task (vm/short-line.js). Send waits until the line says a bit more; a picked
// template's text counts, so a template alone can go.
export function tooShort(text, template) {
  if (isObj(template) && str(template.text).trim()) return false;
  return !!str(text).trim() && isFewWords(text);
}

// One composer send as { route, body }: route 'task' is POST /api/tasks. Every body carries a clientId: opts.clientId,
// else a new one.
//   input { text, template, chat (the box id that keys the draft), project (a folder value), model (a MODEL_CHOICES
//   value), when: 'now' | 'seat', seat }
//   - When Now: taskBody's { text, mode, project, persona? } plus model and effort (Auto: null and null), window 'now',
//     chat, clientId and source (kind, chat, the user's actor token as by, via dashboard), so HQ knows the composer's send
//   - Next free seat of my pick: the same, sent Direct to that seat (taskBody's seat plus mode direct)
export function composeRequest(input = {}, opts = {}) {
  const i = isObj(input) ? input : {};
  const clientId = str(opts.clientId) || newClientId();
  const chat = str(i.chat).trim() || null;
  const t = isObj(i.template) ? i.template : null;
  const text = composedText(i.text, t);
  const project = str(i.project).trim();
  const { model, effort } = modelPair(i.model);
  const source = { kind: 'chat', chat, by: 'owner', via: 'dashboard' };
  const persona = t ? str(t.persona).trim() : '';
  const seat = i.when === 'seat' ? str(i.seat).trim() : '';
  // a Direct template needs a seat: without the pick it goes Fleet (POST /api/tasks refuses Direct without one)
  const mode = seat ? 'direct' : t && MODE_IDS.includes(t.mode) && t.mode !== 'direct' ? t.mode : 'fleet';
  const body = taskBody({ text, mode, project, seat, persona }, []);
  Object.assign(body, { model, effort, window: 'now', chat, clientId, source });
  return { route: 'task', body };
}
// POST /api/tasks refused it as a 30-minute duplicate: the same request again with force: true (and the same clientId)
export function withForce(request) {
  return isObj(request) && isObj(request.body) ? { ...request, body: { ...request.body, force: true } } : request;
}

// Sends one composeRequest through api { createTask(body) }: it returns a Promise of the answer and rejects with
// { status, message } on a non-2xx. A Retry posts the same request again, so it reuses the clientId.
//   -> { ok: true, route, clientId, body } or { ok: false, route, clientId, offline, duplicate, status, message }
//   offline: no answer at all (a network error), so the request waits for HQ; duplicate: POST /api/tasks's 409 (the same
//   brief went in under 30 minutes ago), withForce sends it anyway
const CALLS = Object.freeze({ task: 'createTask' });
export async function postRequest(api, request) {
  const req = isObj(request) ? request : {};
  const clientId = isObj(req.body) ? str(req.body.clientId) : '';
  const fn = api && CALLS[req.route] ? api[CALLS[req.route]] : null;
  if (typeof fn !== 'function') return { ok: false, route: req.route || null, clientId, offline: false, duplicate: false, status: null, message: 'Nothing to send' };
  try {
    const answer = await fn(req.body);
    return { ok: true, route: req.route, clientId, body: answer ?? null };
  } catch (e) {
    const status = e && Number.isFinite(e.status) ? e.status : null;
    const message = messageOf(e);
    return { ok: false, route: req.route, clientId, offline: status === null, duplicate: req.route === 'task' && status === 409 && /duplicate/i.test(message), status, message };
  }
}

// ---------- drafts, one per box (saved 300 ms after each change, kept over reloads) ----------
export const DRAFT_KEY = 'hq-composer-draft:';
export const DRAFT_MS = 300;
const KINDS = ['task'];
// A draft as stored, cleaned so a stale or hand-edited entry never breaks the composer. kind and project null: the
// chat's own default. pending: the request that has not gone through, with held 'offline' (it waits for HQ) or
// 'failed' (Not sent · Retry) and why; a Retry after a reload still posts it with its clientId.
export function cleanDraft(d) {
  if (!isObj(d)) return null;
  const tp = isObj(d.template) && str(d.template.text).trim() ? d.template : null;
  const template = tp ? { id: str(tp.id), short: str(tp.short), title: str(tp.title), text: str(tp.text), mode: MODE_IDS.includes(tp.mode) ? tp.mode : 'fleet', persona: str(tp.persona) } : null;
  const pd = isObj(d.pending) && ROUTES.includes(d.pending.route) && isObj(d.pending.body) && str(d.pending.body.clientId) ? d.pending : null;
  const seat = str(d.seat).trim() || null;
  const when = WHEN_VALUES.includes(d.when) && (d.when !== 'seat' || seat) ? d.when : 'now';
  return {
    text: str(d.text),
    kind: KINDS.includes(d.kind) ? d.kind : null,
    project: typeof d.project === 'string' ? d.project : null,
    model: MODEL_VALUES.includes(d.model) ? d.model : 'auto',
    when,
    seat: when === 'seat' ? seat : null,
    template,
    pending: pd ? { route: pd.route, body: pd.body } : null,
    held: pd && ['offline', 'failed', 'duplicate'].includes(d.held) ? d.held : null,
    why: pd ? str(d.why) : '',
  };
}
const emptyDraft = (d) => !d.text.trim() && !d.template && !d.pending && d.kind === null && d.project === null && d.model === 'auto' && d.when === 'now';

// The store over a Storage-like object ({ getItem, setItem, removeItem }; localStorage in the app, a fake in the test),
// one key per chat. A new store over the same storage reads what an earlier one wrote (a reload).
//   read(chat) -> draft | null; write(chat, draft) -> boolean (an empty draft removes the key); clear(chat): after a
//   confirmed send the text, template, pending request, model and When go, the chat's Task or Ask and project stay
export function draftStore(storage, { prefix = DRAFT_KEY } = {}) {
  const key = (chat) => `${prefix}${str(chat).trim() || 'admin'}`;
  const can = !!storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function';
  const read = (chat) => {
    if (!can) return null;
    try { const raw = storage.getItem(key(chat)); return raw ? cleanDraft(JSON.parse(raw)) : null; } catch { return null; }
  };
  const write = (chat, draft) => {
    if (!can) return false;
    const d = cleanDraft(draft);
    try {
      if (!d || emptyDraft(d)) storage.removeItem(key(chat));
      else storage.setItem(key(chat), JSON.stringify(d));
      return true;
    } catch { return false; }   // storage full or switched off: the draft stays in memory only
  };
  const clear = (chat) => {
    const d = read(chat);
    return write(chat, { kind: d ? d.kind : null, project: d ? d.project : null });
  };
  return { read, write, clear, key };
}
