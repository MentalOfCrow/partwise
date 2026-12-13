// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A part that has worked over 60 minutes gets checked and split. One bug fix should take about an hour; a part
// can run far past that (scope added mid-run, guard pauses, a restart, a review round).
//   At run time (dispatch.mjs tick, through tick below): once a running work part's own working time passes checkMin
//   (60) minutes, HQ asks its seat for a one-line status and what is left, as an inbox line its next tool call prints
//   (inbox.mjs, the PreToolUse hook). The seat answers with `node "<tools\hq.mjs>" left <minutes> "<done>" "<left>"` (leftCommand,
//   tools/hq.mjs left), which writes tasks/<id>/parts/<n>/left.json. More than splitOverMin (20) minutes left: HQ
//   splits what is left into a new part (dispatch.mjs splitPart, the brief from splitSpec) that any free seat takes
//   once this part ends, and tells the first part to finish only what it has, at a clean point, with a handoff.md.
//   20 or less: it carries on. No answer within answerMin (10) minutes of work: noted, and HQ asks again after the next
//   checkMin of work. A part is split at most once (its new part gets its own checks); the check runs again every
//   checkMin of work until then.
//   Working time is the part's own: the time its work attempts ran (dashboard/lib/vm/part-clock.js activeMinutes),
//   never the waits between them (a seat, a slot, the user's answer, a guard pause, a restart, a critic round).
//   Not checked: merge (steward) parts.
//   Up front (dispatch.mjs plan intake, capPlan below; handoff.mjs chainLinks for a solo part): no planned part is above
//   PLAN_MAX_MIN (60) minutes, unless the brief says "Plan exactly N parts" (The user's count wins; the run-time check still
//   applies): a longer part becomes a chain of links of at most 60 minutes.
//   The size rule over the parts a plan runs (capPlan, both plan paths, the brief's count or not):
//   a part above WARN_OVER_MIN (90) minutes gets one warning line (dispatch.mjs: "Plan warning, running it anyway" and a
//   plan-size event); a part above REFUSE_OVER_MIN (180) refuses the plan (a parsed Plan section: createTask answers 400;
//   a planner's plan: its one re-plan, then the task fails), unless the brief says "one part on purpose" (any case),
//   which makes it a warning. And every work run gets a turn ceiling from its part's estimate (turnsFor, --max-turns): a
//   runaway guard a normal run never meets; a run that meets it resumes its session once (dispatch.mjs onWorkDone).
// The Tasks page's part lanes (GET /api/tasks/<id> parts[].check) show plainText(part) in plain words.
//   DEFAULTS, longPartConfig(env)   runtime/hq-config.json "longPart": { on, checkMin, splitOverMin, answerMin }; a
//                                   missing or bad value means its default, only false turns it off
//   PLAN_MAX_MIN                    60: no planned part above it (fixed, so the planner prompt states one number)
//   workedMin(part, now)            the part's own working minutes
//   tick(ctx)                       the run-time check over the live work runs; -> [{ id, n, action }] (asked, split,
//                                   carry-on, no-answer, ended: the run finished its work after the ask, so no split);
//                                   never throws for one bad part
//   leftCommand(args, opts)         `node "<tools\hq.mjs>" left <minutes> "<done>" "<left>"`: the seat's answer -> exit
//                                   code (the ask names the CLI by its full path: no variable is needed in the run)
//   readAnswer(env, id, n), writeAnswer(env, id, n, answer)   tasks/<id>/parts/<n>/left.json
//   splitSpec(part, { answer, worked, n2, code })   the new part's spec (newPart input) for what is left
//   keptAcceptance(part, { worked, n2 })   the first part's acceptance once split: the share it kept, and its handoff
//   criticNote(part)                the critic prompt line of a part whose rest moved on, or ''
//   splitWorktree(part, load)       a code part split off another continues its worktree and branch: the fields, or {}
//   splitStartNote(part, load): the prompt note of a split part that did not get that worktree, or ''
//   plainText(part, now)            the plain words for the part lanes, or null
//   capPlan(specs, { maxMin, T, exactly, chainLinks, text })   the plan's parts above maxMin cut into chains, then the
//                                   size rule over the parts it returns (text: the brief) -> { specs, fixes, warnings
//                                   (one line per part above 90), refusal (one line naming every part above 180, or null) }
//   WARN_OVER_MIN, REFUSE_OVER_MIN  90 and 180: the size rule
//   turnsFor(estMinutes)            a work run's --max-turns: TURNS_PER_MIN (7) turns per estimated minute, never below
//                                   TURNS_FLOOR (420, a full 60-minute run at the fastest pace measured); null without a
//                                   positive estimate (Direct and Pair parts keep no ceiling). It sits well above the
//                                   pace of a normal run, so only a run that loops meets it.
// Leaf module: node built-ins, inbox.mjs (a leaf), the shared part clock and flow/seat-place.mjs (carry).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendInbox, readFlags } from './inbox.mjs';
import { activeMinutes } from '../../dashboard/lib/vm/part-clock.js';
import { carry as carrySeatBind } from './flow/seat-place.mjs';   // the rest of a long part keeps its seat binding and exclusions
// the CLI the long-run ask names by its path (this code's own tools\hq.mjs), so the run needs no variable to call it
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hq.mjs');

export const DEFAULTS = Object.freeze({ on: true, checkMin: 60, splitOverMin: 20, answerMin: 10 });
export const PLAN_MAX_MIN = 60;         // no planned part above this; handoff.mjs SOLO_MAX_MIN is the same
export const WARN_OVER_MIN = 90;        // a planned part above this gets a warning line
export const REFUSE_OVER_MIN = 180;     // a planned part above this refuses the plan, unless "one part on purpose"
// the turn ceiling: a round pace well above a normal run's turns a minute, with a floor that lets a full 60-minute run
// through at that pace, so only a run that loops meets it.
export const TURNS_PER_MIN = 7;
export const TURNS_FLOOR = 420;         // TURNS_PER_MIN * 60: the run-time check looks at a part at 60 minutes of work and splits the rest
export const ANSWER_FILE = 'left.json';
export const HANDOFF_FILE = 'handoff.md';
export const MAX_PARTS = 16;            // no split past this many parts in one task (dispatch.mjs MAX_PLAN_PARTS)
export const TICK_MS = 20000;           // the check runs at most this often (dispatch.mjs ticks every 1.5 s)
const ID_RE = /^\d{8}-\d{4}-[a-z0-9]{4}$/;
const TEXT_MAX = 600;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s, n) => { s = oneLine(s); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
const iso = (ms) => new Date(ms).toISOString();
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

export function longPartConfig(env) {
  const j = readJson(path.join(env, 'runtime', 'hq-config.json'))?.longPart;
  const o = j && typeof j === 'object' ? j : {};
  const num = (k, lo, hi) => { const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : DEFAULTS[k]; };
  return { on: o.on !== false, checkMin: num('checkMin', 1, 1440), splitOverMin: num('splitOverMin', 0, 1440), answerMin: num('answerMin', 0.1, 240) };
}
export const workedMin = (part, now = Date.now()) => activeMinutes(part?.attempts, now, { kind: 'work', status: part?.status ?? null });

// ---------- the seat's answer ----------
const partDir = (env, id, n) => path.join(env, 'tasks', String(id), 'parts', String(n));
export const answerFile = (env, id, n) => path.join(partDir(env, id, n), ANSWER_FILE);
export function readAnswer(env, id, n) {
  const a = readJson(answerFile(env, id, n));
  return a && typeof a.minutes === 'number' && Number.isFinite(a.minutes) && !Number.isNaN(Date.parse(a.at)) ? a : null;
}
export function writeAnswer(env, id, n, a) {
  const f = answerFile(env, id, n), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n');
  fs.renameSync(tmp, f);
}
// "35", "35m", "35 min", "~35": whole minutes from 0 to 1440, else null
const minutesOf = (v) => { const m = String(v ?? '').trim().match(/^~?\s*(\d+(?:\.\d+)?)\s*(?:m|min|mins|minutes)?$/i); const n = m ? Math.round(Number(m[1])) : NaN; return Number.isFinite(n) && n >= 0 && n <= 1440 ? n : null; };
export const LEFT_USAGE = 'Usage: left <minutes left> "<what is done, one line>" "<what is left, one line>"   (a seat run answering Partwise\'s part check)';
// A seat run's answer to HQ's check. opts: { env, task, part, seat, now, log }; task, part and seat come
// from the run's HQ_TASK, HQ_PART and HQ_SEAT. -> 0 when written, 1 when not (the reason printed).
export function leftCommand(args, { env, task = process.env.HQ_TASK, part = process.env.HQ_PART, seat = process.env.HQ_SEAT || null, now = Date.now(), log = console.log } = {}) {
  const minutes = minutesOf(args?.[0]);
  if (minutes === null) { log(LEFT_USAGE); return 1; }
  if (!ID_RE.test(String(task || '')) || !/^\d+$/.test(String(part || ''))) { log('left: only a seat run Partwise started can answer a part check (HQ_TASK and HQ_PART are not set).'); return 1; }
  if (!fs.existsSync(path.join(partDir(env, task, part), 'status.json'))) { log(`left: no part ${part} in task ${task} under ${env}.`); return 1; }
  const done = cut(args[1], TEXT_MAX), left = cut(args.slice(2).join(' '), TEXT_MAX);
  writeAnswer(env, task, part, { at: iso(now), minutes, done, left, seat: seat ? oneLine(seat).slice(0, 80) : null });
  const over = minutes > longPartConfig(env).splitOverMin;
  log(`Partwise got it: about ${minutes} min left on part ${part}. ${over ? 'Partwise moves what is left to a new part at its next check (within a minute) and messages you; until then carry on.' : 'Carry on and finish this part.'}`);
  return 0;
}

// ---------- the split ----------
const baseTitle = (t) => oneLine(t).replace(/\s*\(rest after \d+ min\)$/, '');
// The new part's spec for what is left (dispatch.mjs newPart takes it). code: the first part commits on a branch, so
// the new one keeps its preferred persona (it stays a code part and continues that branch, splitWorktree).
export function splitSpec(part, { answer, worked, n2, code = false }) {
  const done = oneLine(answer?.done) || '(not given)', left = oneLine(answer?.left) || '(not given: see its handoff below)';
  const prompt = `${part.prompt}\n\n## Split at the ${worked}-minute check\nPart ${part.n}${part.owner ? ` (${part.owner})` : ''} worked ${worked} minutes on this and told Partwise:\n- Done: ${done}\n- Left, about ${answer?.minutes} minutes: ${left}\nPartwise moved what is left to you, part ${n2}. Part ${part.n} finishes only what it had in hand and writes its handoff (below, as input). Do only what is left, building on its work: ${code ? 'you continue on its branch and worktree' : 'start from the files, branch or worktree its handoff names'}. Meet every acceptance criterion Partwise gives you, for the whole request.`;
  return carrySeatBind(part, {   // seatBind, the exclusion list (a floor) and excludeUpTo, the first share's n
    title: `${baseTitle(part.title)} (rest after ${worked} min)`.slice(0, 120), persona: part.persona, prompt,
    files: [...(part.files || [])], dependsOn: [...new Set([...(part.dependsOn || []), part.n])], inputs: [...new Set([...(part.inputs || []), part.n])],
    acceptance: [...(part.acceptanceBefore || part.acceptance || [])], kind: part.kind || null, estMinutes: Math.max(1, Number(answer?.minutes) || 1),
    flex: true, preferPersona: code ? part.preferPersona || part.persona : part.preferPersona || null, modelHint: part.modelHint || null,
    group: part.group || null, skipCritic: !!part.skipCritic, pinned: null,
  });
}
export const keptAcceptance = (part, { worked, n2 }) => [
  `Split at the ${worked}-minute check: the share this part kept (everything except what moved to part ${n2}) is done and left at a clean point (for code: tests pass and it is committed)`,
  `${HANDOFF_FILE} in the outputs folder (HQ_OUTPUTS) has ## Done, ## Next and ## Files, with bullets, so part ${n2} can take over`,
];
export function criticNote(part) {
  const s = part?.longRun?.split;
  if (!s) return '';
  return `Note from Partwise: at the ${s.worked}-minute check this part's seat said about ${s.minutes} minutes were left, so Partwise moved what is left (${cut(s.left, 300) || 'see its handoff'}) to part ${s.to}. Judge only the share this part kept, against the acceptance criteria above; the rest is part ${s.to}'s.`;
}
// A code part split off another starts in that part's worktree and branch while it is there: the fields, or {}.
// HQ keeps them for it until it ends (worktree-pool.mjs neededBy).
export function splitWorktree(part, load) {
  if (part?.worktree || !part?.splitFrom?.part) return {};
  const src = load(part.splitFrom.part);
  if (!src?.worktree || src.worktreePending || !fs.existsSync(src.worktree)) return {};
  const { worktree, branch, base, repoRoot, workdir } = src;
  return { worktree, branch, base, repoRoot, workdir };
}
// A split part's brief may say it continues on the first part's branch and worktree. One that did not get that worktree
// (it was gone at its start, so HQ cut one of its own) gets
// this note right after its brief; '' when it works in that worktree, when the first part had none (no code split), or
// for a part not split off another. load(n) -> that part's status.
const samePath = (a, b) => path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
export function splitStartNote(part, load) {
  const k = part?.splitFrom?.part;
  if (!k || !part.worktree) return '';
  const src = load(k);
  if (!src?.worktree || samePath(src.worktree, part.worktree)) return '';
  const base = part.base || 'its base';
  return `Note from Partwise: part ${k}'s worktree was gone when you started, so you do not continue on it: you work in a fresh worktree of your own on ${part.branch || 'your own branch'}, cut from ${base}. Part ${k}'s commits are in it only if they landed on ${base}${src.branch ? ` (else they are on its branch ${src.branch})` : ''}; nothing it left uncommitted or running (local servers, test state) carried over. Rebuild what you need from its handoff, and say in your report what you had to redo.`;
}

// ---------- the plain words ----------
// The part lanes: what the check found, or null when there is nothing to say.
export function plainText(part, now = Date.now()) {
  if (!part) return null;
  const from = part.splitFrom;
  const lr = part.longRun, last = lr?.checks?.at(-1) || null;
  if (lr?.split) return `Checked at ${lr.split.worked} min: about ${lr.split.minutes} min left, so the rest moved to part ${lr.split.to}; this part finishes what it has`;
  if (last?.outcome === 'asked' && part.status === 'running') return `Worked ${Math.floor(workedMin(part, now))} min: Partwise asked for a one-line status and what is left`;
  if (last?.outcome === 'carry-on') return `Checked at ${last.worked} min: about ${last.answer?.minutes} min left, finishing here${last.why ? ` (${last.why})` : ''}`;
  if (last?.outcome === 'no-answer') return `Asked at ${last.worked} min what is left; no answer yet, Partwise asks again at ${last.worked + (last.every || DEFAULTS.checkMin)} min`;
  if (from) return `Split from part ${from.part} at its ${from.worked}-min check: does the rest, about ${from.minutes} min`;
  return null;
}

// ---------- the run-time check ----------
const LAST = new Map();   // env -> the last check's time (ms)
// ctx: { env, runs: [{ id, kind, n, seat }], loadTask(id), loadPart(id, n), savePart(id, part), split({ task, part,
// answer, worked }) -> the new part's number, or a reason it could not split (dispatch.mjs splitPart; it may change
// part, which tick saves),
// thread(id, n, text), event({ type, level, seat, task, part, text }),
// deliver(id, n, seat, text) (default: the part's inbox), now, config, force (no TICK_MS throttle) }.
export function tick(ctx = {}) {
  const { env, runs = [], loadTask, loadPart, savePart, split = () => null, thread = () => {}, event = () => {}, now = Date.now(), force = false } = ctx;
  const deliver = ctx.deliver || ((id, n, seat, text) => appendInbox(env, id, n, { from: 'hq', to: seat, text, time: iso(now) }));
  const out = [];
  const c = ctx.config || longPartConfig(env);
  if (!c.on) return out;
  const prev = LAST.get(env);
  if (!force && Number.isFinite(prev) && now >= prev && now - prev < TICK_MS) return out;
  LAST.set(env, now);
  for (const r of runs) {
    if (r?.kind !== 'work') continue;
    try { const a = checkOne({ env, r, loadTask, loadPart, savePart, split, thread, event, deliver, now, c }); if (a) out.push({ id: r.id, n: r.n, action: a }); }
    catch (e) { console.error(`Partwise long part check: ${r.id}/${r.n} failed: ${e.message}`); }
  }
  return out;
}
function checkOne({ env, r, loadTask, loadPart, savePart, split, thread, event, deliver, now, c }) {
  const task = loadTask(r.id), part = loadPart(r.id, r.n);
  if (!task || !part || task.status !== 'running' || part.status !== 'running' || part.kind === 'merge') return null;
  const worked = Math.floor(workedMin(part, now));
  const lr = part.longRun && Array.isArray(part.longRun.checks) ? part.longRun : { checks: [], split: null };
  const last = lr.checks.at(-1) || null;
  const seat = r.seat || part.owner || null;
  const save = () => { part.longRun = lr; savePart(r.id, part); };
  const say = (type, level, text) => { thread(r.id, r.n, text); event({ type, level, seat, task: r.id, part: r.n, text: `Part ${r.n} on ${seat || '?'}: ${text}` }); };
  // an open ask, or one noted as unanswered (a late answer still counts until the next ask)
  if (last?.outcome === 'asked' || last?.outcome === 'no-answer') {
    // a run that finished its work after the ask (now in a critic's REVISE round) needs no split of what it said was left
    if ((part.attempts || []).some((x) => x?.kind === 'work' && x.outcome === 'finished' && Date.parse(x.ended) >= Date.parse(last.at))) {
      Object.assign(last, { outcome: 'ended', closedAt: iso(now) });
      save();
      return 'ended';
    }
    const a = readAnswer(env, r.id, r.n);
    if (a && Date.parse(a.at) >= Date.parse(last.at)) {
      Object.assign(last, { answer: { at: a.at, minutes: a.minutes, done: a.done || '', left: a.left || '' }, closedAt: iso(now) });
      if (a.minutes > c.splitOverMin && !lr.split) {
        const n2 = split({ task, part, answer: a, worked: last.worked });
        if (Number.isInteger(n2)) {
          last.outcome = 'split';
          lr.split = { to: n2, at: iso(now), worked: last.worked, minutes: a.minutes, left: a.left || '' };
          save();
          deliver(r.id, r.n, seat, `Partwise split this part: what is left (${cut(a.left, 90) || 'see your answer'}) is now part ${n2}, which a free seat starts after you. Finish only what you have, stop at a clean point (code: tests pass, committed), write ${HANDOFF_FILE} in your outputs folder ($HQ_OUTPUTS) with ## Done, ## Next and ## Files, then give your final report. Do not start the rest.`);
          say('part-split', 'warn', `checked at ${last.worked} min, about ${a.minutes} min left, so the rest (${cut(a.left, 160) || 'see its handoff'}) moved to part ${n2} on the next free seat; part ${r.n} finishes what it has`);
          return 'split';
        }
        last.why = typeof n2 === 'string' ? n2 : 'no split possible';
      }
      last.outcome = 'carry-on';
      save();
      say('part-check', 'info', `checked at ${last.worked} min: about ${a.minutes} min left${a.minutes > c.splitOverMin ? ` (${last.why || 'no split'})` : ''}, so it carries on${a.done ? `; done so far: ${cut(a.done, 160)}` : ''}`);
      return 'carry-on';
    }
    if (last.outcome === 'asked' && worked - last.worked >= c.answerMin) {
      Object.assign(last, { outcome: 'no-answer', closedAt: iso(now), every: c.checkMin });
      save();
      say('part-check', 'warn', `asked at ${last.worked} min what is left, no answer after ${Math.round(c.answerMin)} more min of work; Partwise asks again at ${last.worked + c.checkMin} min`);
      return 'no-answer';
    }
    if (last.outcome === 'asked') return null;
  }
  if (lr.split) return null;   // split once: the first part finishes what it has
  const due = last ? last.worked + c.checkMin : c.checkMin;
  if (worked < due || !readFlags(env).hookDelivery) return null;   // with messages.hookDelivery off the seat could never read the ask
  lr.checks.push({ at: iso(now), worked, outcome: 'asked' });
  save();
  deliver(r.id, r.n, seat, `Partwise part check, ${worked} min of work: answer with one line now, then carry on: node "${CLI}" left <minutes left> "<done so far>" "<what is left>". Over ${c.splitOverMin} min left: Partwise moves the rest to a new part on a free seat and you finish only what you have.`);
  say('part-check', 'info', `worked ${worked} min, so Partwise asked its seat for a one-line status and what is left`);
  return 'asked';
}

// ---------- up front: no planned part above maxMin ----------
// specs: the plan's parts in order (dependsOn and inputs are 1-based numbers of earlier parts), after the strategy shaped
// them (Solo and Hybrid merge builder parts, so a part can grow past every cap). A part above maxMin becomes a chain of
// links of at most maxMin (chainLinks from handoff.mjs, with its cap); every later number is moved on, and a part
// that waited on it waits on its last link. exactly (the brief's "Plan exactly N parts"): nothing changes. A part that is
// already a link keeps its place. Then the size rule (sizeRule) over the parts it returns: so with a count, or without
// chainLinks, a long part stays whole and is warned about or refused. text: the brief. -> { specs, fixes, warnings, refusal }
export function capPlan(specs, { maxMin = PLAN_MAX_MIN, T = 12, exactly = null, chainLinks, text = '' } = {}) {
  const list = Array.isArray(specs) ? specs : [];
  if ((Number.isInteger(exactly) && exactly >= 1) || typeof chainLinks !== 'function' || !list.some((s) => Number(s?.estMinutes) > maxMin && !s.chain)) return { specs: list, fixes: [], ...sizeRule(list, text) };
  const out = [], fixes = [], last = new Map();   // old number -> new number of its last link
  list.forEach((s, i) => {
    const map = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map((d) => last.get(d)).filter(Number.isInteger))];
    const spec = { ...s, dependsOn: map(s.dependsOn), inputs: map(s.inputs) };
    const first = out.length + 1;
    const links = Number(spec.estMinutes) > maxMin && !spec.chain ? chainLinks({ ...spec, n: i + 1 }, { T, first, capMin: maxMin, id: `cap-${i + 1}` }) : [spec];
    for (const l of links) { const { n, ...rest } = l; out.push(rest); }
    last.set(i + 1, out.length);
    if (links.length > 1) fixes.push(`part ${first} (${spec.kind || 'part'}, ${spec.estMinutes} min) is above ${maxMin} min, so it runs as a chain of ${links.length} links of about ${links[0].estMinutes} min (no part is planned above ${maxMin} min)`);
  });
  return { specs: out, fixes, ...sizeRule(out, text) };
}
// parts stay near 60 minutes. Each part above WARN_OVER_MIN gets one warning line; the parts above
// REFUSE_OVER_MIN make one refusal line, by number (the planner's part titles differ from the brief's), unless the brief
// says "one part on purpose" (any case): then each is a warning too. -> { warnings: string[], refusal: string | null }
const ON_PURPOSE = /\bone\s+part\s+on\s+purpose\b/i;
const andList = (xs) => (xs.length < 2 ? String(xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
function sizeRule(list, text) {
  const purpose = ON_PURPOSE.test(String(text ?? '')), warnings = [], refused = [];
  list.forEach((s, i) => {
    const est = Number(s?.estMinutes);
    if (!(est > WARN_OVER_MIN)) return;
    const name = `part ${i + 1} "${cut(s?.title, 80) || `Part ${i + 1}`}" is estimated at ${est} min`;
    if (est <= REFUSE_OVER_MIN) warnings.push(`${name}, above ${WARN_OVER_MIN}: split it into parts of about ${PLAN_MAX_MIN} minutes`);
    else if (purpose) warnings.push(`${name}, above ${REFUSE_OVER_MIN}: it runs as one part, as the brief says "one part on purpose"`);
    else refused.push({ n: i + 1, est });
  });
  const one = refused.length === 1;
  const refusal = refused.length ? `${one ? 'part' : 'parts'} ${andList(refused.map((r) => r.n))} ${one ? 'is' : 'are'} estimated at ${andList(refused.map((r) => r.est))} min, above ${REFUSE_OVER_MIN}: split ${one ? 'it' : 'them'} into parts of about ${PLAN_MAX_MIN} minutes, or say "one part on purpose" in the brief` : null;
  return { warnings, refusal };
}

// ---------- the turn ceiling ----------
// dispatch.mjs startWork (hook): a work run's --max-turns from its part's estimate, a positive
// integer, or null when the estimate is missing or not a positive number (Direct and Pair parts keep no ceiling). A
// runaway guard: TURNS_PER_MIN turns per estimated minute, never below TURNS_FLOOR (a full 60-minute run).
export function turnsFor(estMinutes) {
  if (typeof estMinutes !== 'number' || !Number.isFinite(estMinutes) || estMinutes <= 0) return null;
  return Math.max(TURNS_FLOOR, Math.ceil(TURNS_PER_MIN * estMinutes));
}
