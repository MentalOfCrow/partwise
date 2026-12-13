// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Small parts and handoffs: a part longer than the cap (2T: 24 minutes at the default T of
// 12, "about 25 minutes") that cannot be sharded (code, a merge, one document) becomes a chain of links
// that run one after another under your one sign-in, each in a free run slot. Every link writes handoff.md (## Done,
// ## Next, ## Files, bullets under each) in its outputs folder (HQ_OUTPUTS, tasks/<id>/parts/<n>/); HQ
// puts it into the next link's prompt, or, when it is missing or malformed, the previous link's final
// report plus a handoff-missing warn event in runtime/events.jsonl.
// Sticky chains: the next link resumes the previous link's session (--resume) when that link's run slot is
// free; otherwise it starts a new session from the handoff. A code chain keeps one worktree and branch: link k
// continues link k-1's.
//   HANDOFF_FILE                      'handoff.md'
//   parseHandoff(text)                { ok, done: [], next: [], files: [], missing: [] }
//   chainLinks(spec, { T, first, strategy })   the link specs; [spec] when it fits the cap or is solo
//   handoffInput({ outputsDir, report, seat, task, part, title, to })   the text block for the next link
// Hooks dispatch.mjs calls: chainOf, chainFix, isPrevLink, prevLink, chainWorktree, stickyChain,
// chainStart, chainResumePrompt, outputsLine, unpinChains. Leaf module: imports only events.mjs and config.mjs.
// No pinning, flag dispatch.unpinChains in
// runtime/hq-config.json (default true): a link takes the previous link's run slot and session only
// when that run slot is free now and otherwise starts at once as a new session from handoff.md (dispatch.mjs
// sticky lets a chain link that ran once start in any free run slot too, never waiting for its owner, and
// stickyChain drops a re-queued link's pin to its busy session slot); a part with a soloReason or strategy "solo"
// is one part with its full estimate, never a chain, and so is every part of a task whose strategy is Solo (checkPlan
// passes the task's strategy). Off: stickyChainV1 and the link
// cap for every part.
import fs from 'node:fs';
import path from 'node:path';
import { ENV } from './config.mjs';
import { emitEvent } from './events.mjs';

export const HANDOFF_FILE = 'handoff.md';
export const SECTIONS = ['Done', 'Next', 'Files'];
const INPUT_MAX = 8000;
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '\n[...cut]' : s; };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
export const capMin = (T) => 2 * T;
// dispatch.unpinChains (default true): read on every call, so a flip takes effect on the next pass.
export function unpinChains() {
  try { return JSON.parse(fs.readFileSync(path.join(ENV, 'runtime', 'hq-config.json'), 'utf8'))?.dispatch?.unpinChains !== false; } catch { return true; }
}
// one owner on purpose, so no link cap. The task's strategy counts too.
const isSolo = (v) => String(v ?? '').trim().toLowerCase() === 'solo';
const soloSpec = (s, strategy = null) => String(s?.soloReason ?? '').trim().length > 0 || isSolo(s?.strategy) || isSolo(strategy);

// ---------- the handoff file ----------
// Headings of any level that start with Done, Next or Files ("## Next steps", "## Files changed:");
// bullets are -, *, + or 1. lines; an indented line continues the bullet above it; Files bullets lose
// their backticks. missing: the sections that are absent, and Done when it has no bullet. ok: none missing.
export function parseHandoff(text) {
  const out = { ok: false, done: [], next: [], files: [], missing: [] };
  const seen = new Set();
  let cur = null, last = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const h = raw.match(/^\s{0,3}#{1,6}\s+(.*\S)\s*$/);
    if (h) {
      cur = SECTIONS.find((s) => new RegExp(`^${s}\\b`, 'i').test(h[1])) || null;
      if (cur) seen.add(cur);
      last = null;
      continue;
    }
    if (!cur) continue;
    const list = out[cur.toLowerCase()];
    const b = raw.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/);
    if (b) { list.push(cur === 'Files' ? b[1].replace(/^`(.*)`$/, '$1') : b[1]); last = list.length - 1; }
    else if (last != null && /^\s+\S/.test(raw)) list[last] = `${list[last]} ${raw.trim()}`;
  }
  out.missing = SECTIONS.filter((s) => !seen.has(s) || (s === 'Done' && !out.done.length));
  out.ok = out.missing.length === 0;
  return out;
}

// ---------- chains ----------
// A part's chain field, cleaned: { id, link, of } or null.
export function chainOf(v) {
  const link = Number(v?.link), of = Number(v?.of), id = String(v?.id ?? '').trim();
  if (!id || !Number.isInteger(link) || !Number.isInteger(of) || of < 2 || link < 1 || link > of) return null;
  return { id: id.slice(0, 60), link, of };
}
const handoffDuty = (k, of) => `Handoff duty: before you finish, write ${HANDOFF_FILE} in your outputs folder (the path in the HQ_OUTPUTS environment variable) with three headings, each followed by bullets: "## Done" (what this link finished), "## Next" (what the next link must do, in order${k === of ? '; "- nothing" once the job is finished' : ''}) and "## Files" (every file you created or changed). The next link may start a new session from this file alone, so make it complete.`;
function linkPrompt(prompt, k, of, each, cap) {
  const share = k === 1 ? `Start the job and do roughly the first 1/${of} of it, in the order the work naturally goes.`
    : k < of ? `Continue from the previous link's handoff (below, as input) and the work it left in the files; do roughly the next 1/${of} of the job.`
      : 'Continue from the previous link\'s handoff (below, as input) and the work it left in the files; finish the job and meet every acceptance criterion.';
  return `${prompt}\n\nThis job is a chain of ${of} links that run one after another, so no run is longer than about ${cap} minutes. You are link ${k} of ${of} (about ${each} minutes). ${share} Stop at a clean point: what you did works on its own (for code: tests pass and it is committed).\n\n${handoffDuty(k, of)}`;
}
const HANDOFF_ACCEPT = `${HANDOFF_FILE} in the outputs folder (HQ_OUTPUTS) has ## Done, ## Next and ## Files, with bullets`;
function linkAcceptance(acc, k, of) {
  const a = (Array.isArray(acc) ? acc : []).map(String).filter(Boolean);
  return k < of ? [`Link ${k} of ${of}: the share of the job its prompt names is done and left at a clean point`, HANDOFF_ACCEPT] : [...a.slice(0, 5), HANDOFF_ACCEPT];
}
// spec: a plan part (numbers in dependsOn and inputs) or checkPlan's working part (objects in deps and
// ins; spec.n is its plan number). Link k of n: title "<title> (link k of n)", estMinutes at most the
// cap, flex (any run slot; a code part keeps its preferPersona so it still commits on a branch), the same
// files, a chain field, and dependsOn and inputs = link k-1 (link 1 keeps the spec's own). first: the plan
// number link 1 gets, for the numbers. With dispatch.unpinChains on, a spec with a soloReason or strategy "solo",
// or any spec when strategy (the task's) is "solo", stays [spec] at its full estimate up to
// soloMax (SOLO_MAX_MIN, 60) minutes; above that (long-part.mjs) it keeps one owner but runs as
// links of at most soloMax minutes. capMin: the link cap to use instead of 2T and the solo rule (long-part.mjs
// capPlan); id: the chain id (default chain-<n>).
export const SOLO_MAX_MIN = 60;
export function chainLinks(spec, { T = 12, first = 1, strategy = null, soloMax = SOLO_MAX_MIN, capMin: capOver = null, id: chainId = null } = {}) {
  let cap = Number(capOver) > 0 ? Number(capOver) : capMin(T);
  const est = Math.max(1, Math.round(Number(spec?.estMinutes) || 0));
  if (est <= cap) return [spec];
  if (!(Number(capOver) > 0) && soloSpec(spec, strategy) && unpinChains()) {
    if (est <= soloMax) return [spec];
    cap = soloMax;
  }
  const of = Math.ceil(est / cap), each = Math.ceil(est / of);
  const id = `chain-${chainId ?? spec.n ?? first}`;
  const links = [];
  for (let k = 1; k <= of; k++) {
    const prev = links[k - 2];
    const link = {
      ...spec, title: `${spec.title} (link ${k} of ${of})`, estMinutes: each, flex: true, files: [...(spec.files || [])],
      chain: { id, link: k, of }, prompt: linkPrompt(spec.prompt, k, of, each, cap), acceptance: linkAcceptance(spec.acceptance, k, of),
      dependsOn: k === 1 ? [...(spec.dependsOn || [])] : [first + k - 2], inputs: k === 1 ? [...(spec.inputs || [])] : [first + k - 2],
    };
    if (Array.isArray(spec.deps)) Object.assign(link, { deps: k === 1 ? [...spec.deps] : [prev], ins: k === 1 ? [...(spec.ins || [])] : [prev] });
    links.push(link);
  }
  return links;
}
const soloWhy = (s, strategy) => (String(s.soloReason ?? '').trim() ? `its soloReason (${String(s.soloReason).trim().slice(0, 120)})` : isSolo(s.strategy) || !isSolo(strategy) ? 'its strategy is solo' : 'the task\'s strategy is Solo');
export const chainFix = (s, links, { strategy = null } = {}) => (links.length === 1
  ? `part ${s.n} (${s.kind}, ${s.estMinutes} min) runs as one part with its full estimate, not a chain: ${soloWhy(s, strategy)}`
  : soloSpec(s, strategy) && unpinChains()
    ? `part ${s.n} (${s.kind}, ${s.estMinutes} min) keeps one owner (${soloWhy(s, strategy)}) but is above ${SOLO_MAX_MIN} min, so it became a chain of ${links.length} links of about ${links[0].estMinutes} min that run one after another, each resuming the last one's session when its run slot is free, and hand off through ${HANDOFF_FILE}`
    : `part ${s.n} (${s.kind}, ${s.estMinutes} min) became a chain of ${links.length} links of about ${links[0].estMinutes} min that run one after another and hand off through ${HANDOFF_FILE}`);

export const isPrevLink = (part, dep) => !!(part?.chain && dep?.chain && dep.chain.id === part.chain.id && dep.chain.link === part.chain.link - 1);
// The previous link of a chain link (load(n) -> part status), or null.
export function prevLink(part, load) {
  if (!(part?.chain?.link > 1)) return null;
  for (const n of new Set([...(part.inputs || []), ...(part.dependsOn || [])])) { const p = load(n); if (isPrevLink(part, p)) return p; }
  return null;
}
// A code link continues the previous link's worktree and branch: the fields to copy, or {}.
// When that worktree is gone (back in the pool, or removed) the link still keeps the
// previous link's branch: { branch, base, repoRoot }, and dispatch.mjs ensureWorktree takes a pooled worktree for that
// branch (a branch with commits past its base is checked out as it is). The pool never gives back a link's worktree while
// a later link of its chain has not ended (worktree-pool.mjs neededBy).
export function chainWorktree(part, load) {
  if (part?.worktree) return {};
  const prev = prevLink(part, load);
  if (!prev?.worktree) return {};
  const { worktree, branch, base, repoRoot, workdir } = prev;
  if (!fs.existsSync(worktree)) return branch ? { branch, base, repoRoot } : {};
  return { worktree, branch, base, repoRoot, workdir };
}
// Before a run slot is picked for a link that has not run: prefer the previous link's run slot and session.
// busy: the run slots running an HQ job now (dispatch.mjs runJob's busy set). With dispatch.unpinChains on, the
// session is taken only when that run slot is free now, so a link whose previous run slot is busy carries no
// session pointing at it and routing starts it in a free run slot on the same pass, as a new session from
// handoff.md. A link that ran and was re-queued pinned to its own session slot (a drain or restart stop, a rest
// that ended) loses that pin while the slot is busy, so it starts the same way (a new session; its prompt carries
// the previous link's handoff.md and the partial work note). Off, or with no busy set: stickyChainV1.
export function stickyChain(part, load, busy = null) {
  if (!unpinChains() || !busy || typeof busy.has !== 'function') return stickyChainV1(part, load);
  const ran = (part?.attempts || []).some((a) => a.kind === 'work');
  if (part?.chain && ran && part.pinned && part.pinned === part.sessionSeat && busy.has(part.pinned)) { part.pinned = null; return false; }
  if (!(part?.chain?.link > 1) || part.sessionSeat || ran) return false;
  const prev = prevLink(part, load);
  if (!prev?.sessionId || !prev.sessionSeat || busy.has(prev.sessionSeat)) return false;
  Object.assign(part, { sessionId: prev.sessionId, sessionSeat: prev.sessionSeat });
  return true;
}
// Today's path (routing takes the previous run slot only when it is free; a link started in another run slot
// is a new session, but carries the previous run slot as its session slot until then).
export function stickyChainV1(part, load) {
  if (!(part?.chain?.link > 1) || part.sessionSeat || (part.attempts || []).some((a) => a.kind === 'work')) return false;
  const prev = prevLink(part, load);
  if (!prev?.sessionId || !prev.sessionSeat) return false;
  Object.assign(part, { sessionId: prev.sessionId, sessionSeat: prev.sessionSeat });
  return true;
}
// The first run of a link that resumes the previous link's session.
export const chainStart = (part) => !!part?.chain && part.chain.link > 1 && !(part.attempts || []).some((a) => a.kind === 'work');
export const outputsLine = (dir) => `\nYour outputs folder (HQ_OUTPUTS), where ${HANDOFF_FILE} goes: ${dir}`;
export function chainResumePrompt(part, outputsDir) {
  const { link, of } = part.chain;
  return `Link ${link} of ${of} of this chain starts now, in the session where you did link ${link - 1}; carry on from the handoff you wrote there. This link's brief:\n\n${part.prompt}\n${outputsLine(outputsDir)}`;
}

// ---------- the next link's input ----------
// The previous link's handoff.md, or its final report when the file is missing or malformed (one
// handoff-missing warn event per consuming part and process). seat, part, title: the previous link;
// task: the task id; to: the part that gets the block.
const warned = new Set();
export function handoffInput({ outputsDir, report = null, seat = null, task = null, part = null, title = '', to = null } = {}) {
  const text = outputsDir ? readText(path.join(outputsDir, HANDOFF_FILE)) : null;
  const h = text == null ? null : parseHandoff(text);
  const who = `part ${part ?? '?'}${seat ? ` (${seat})` : ''}${title ? `: ${title}` : ''}`;
  if (h?.ok) return `\n## Handoff from ${who}\n${clip(text.trim(), INPUT_MAX)}`;
  const why = h ? `${HANDOFF_FILE} is malformed (missing ${h.missing.join(', ')})` : `no ${HANDOFF_FILE}`;
  const key = `${task}/${part}/${to}/${outputsDir}`;
  if (!warned.has(key)) {
    warned.add(key);
    emitEvent({ type: 'handoff-missing', level: 'warn', seat, task, part, text: `Part ${part ?? '?'} left ${why}; part ${to ?? '?'} gets its final report instead` });
  }
  return `\n## Input from ${who} (${why}; its final report instead)\n${clip(report || '(no report)', INPUT_MAX)}`;
}
