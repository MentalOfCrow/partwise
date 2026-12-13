// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// seat-place: the seat rules of one work part. dispatch.mjs reads them while it places a part (runJob), while it looks
// at an open review question (collectJobs) and when a reply asks to move a part (replyTask); long-part.mjs reads carry
// when it splits a part. The names below are the ones dispatch.mjs calls through its seatBind and reviewSeat imports.
//
// Held parts. A part can belong to one seat: its task was created for that seat (each part of a fleet, direct or pair
// task with task.seat) or its plan pinned it (part.seatBind, from 'plan'). Such a part starts on that seat and nowhere
// else. While the seat cannot take it, the part waits and its waiting line gives the reason; the dispatcher leaves it
// where it is, however long the wait. Never held: quick tasks, lander tasks and parts of kind merge. They keep the
// placement rules they have.
//
// Ruled-out seats. These are the seats a part may not run on:
//   a. When the brief carries an independence cue (CUES), every seat that worked on an earlier part of the same task:
//      that part's authors, owner, session seat and work attempts. Critic seats never count.
//   b. A sentence that names seats together with a strong word. "excluded", "must not" and "left out" cover each seat
//      the sentence names; "never on" and "not on" cover just the seats written after them. With a cue, a sentence
//      with an author word (AUTHOR below) names seats too.
//      Nothing is ruled out by a sentence that qualifies (may take, can take, prefer, re-queue, should run on,
//      qualifies), by a seat name that sits inside a path or a branch, or by text in double quotes, which the brief
//      quotes rather than says.
//   c. With a cue, the commits the brief points at: a branch agents/<seat>/... gives its seat, and a range a..b (a...b
//      reads the same) gives the Agent-Seat trailers of its commits, from one read-only git log with a short timeout.
// A review part (kind qa or review, or a brief with a cue) also rules out its builders:
//   d. the seats of every other part of the task that is not a review part itself, earlier or later, except the parts
//      on the review's own line (its chain links and the shares of a split), plus the Agent-Seat trailers on those
//      parts' branches (less the commits already on the merge target's tip, when the caller hands in target) and on
//      commits whose message names the task id. A commit naming a review part's number belongs to that review.
// Results live in fields of the part and are recomputed only when an input changes (the brief, the other parts, the
// target's tip): excludeSeats, excludeWhy, excludeKey and excludeGit always, plus builderSeats, builderWhy, builderBy,
// builderKey and builderGit for a review part. No git call here fetches, and a folder that is not a repository simply has no commits to read.
//
// The question. A review part that has waited moveAfterMs for a seat, while a builder of it sits idle and no seat it may
// take is idle, turns to needs input once (needsInput.source is SOURCE). Its options are "reroute <seat>" for each
// candidate seat, then "keep waiting". It blocks nothing: if a seat the part may take frees first, the question is
// closed and the part is placed.
//
// The reroute. A reply with decision reroute and a seat, or an answer that begins "reroute <seat>", moves a queued,
// waiting or asking part: the part is held to that seat, its session, follow-up and seat wait are cleared, and its next
// start is a fresh session. Refused in plain words: no seat, main, a seat nobody knows, a seat the brief rules out, a
// builder of a review part, and a part that is starting or running.
//
// Exports (the names dispatch.mjs and long-part.mjs call)
//   partFields(spec, mode)            the fields newPart adds: seatBind (a fleet plan's pin, or a binding a split
//                                     carried) and a carried ruled-out list with its floor and part number
//   carry(part, spec)                 spec with the part's binding and ruled-out list copied (the rest of a long part)
//   boundSeat(task, part)             the seat a part is held to, or null
//   placement(task, part, opts)       null for a part with rules of its own, else { bound, from, exclude, why, busy,
//                                     choice, changed }. opts: busy, unavailable(seat), loadPart(taskId, n), git, seats,
//                                     target. busy comes back with the ruled-out seats in it; choice is a held
//                                     part's { seat } or { why, waitingFor }, null when not held; changed: save the part
//   isExcluded(part, seat)            the kept list rules the seat out
//   checkChoice(choice, place)        the pick, or a plain wait when it names a seat the part rules out
//   SOURCE, KEPT_WAITING              the question's needsInput.source; part.waiting after a keep-waiting answer
//   askDue(task, part, opts)          true when the question is due; opts: now, moveAfterMs, free, exclude, bound, usable
//   candidates(opts)                  [{ seat, free }] the seats the question may offer, free ones first
//   askOf(task, part, opts)           the question text, its options and the seats it offers
//   openAsk(task, part, ask, { now }) the part asks and the task gets the question line; returns part.reviewAsk
//   askOpen(part)                     the part's open question is this one
//   freedSeat(part, opts)             a free seat the asking part may take now, or null
//   closeAsk(task, part, { seat })    queues the part again; returns the thread line
//   rerouteSeatOf(body, { seats })    the seat a reply names, '' for a reroute that names none, null when it is no reroute
//   reroute(task, part, seat, deps)   { ok, line, reply, result } or { ok: false, status, error }; deps: seats,
//                                     loadPart, git, target, by, origin, text, live ({ seat, starting } when
//                                     the dispatcher holds a run of the part; any such run refuses the move)
// No state folder, clock or server is read here; the only outside call is a read-only git log. An ISO time in a
// waiting reason reads as a clock time in the user's zone (../local-time.mjs, through ../inbox.mjs clockOf).
import { spawnSync } from 'node:child_process';
import { actorText } from '../actor.mjs';
import { clockOf } from '../inbox.mjs';
import { zoneLabel } from '../local-time.mjs';

export const SOURCE = 'review-seat';
export const KEPT_WAITING = 'waits for a seat that built none of this work (the answer was to keep waiting)';
const KEEP_WAITING = 'keep waiting';
const NEEDS_INPUT = 'needs_input';
// routing.mjs unavailable() says this of a seat that runs another part (the suite holds the two equal)
const BUSY_WORDS = 'busy with another part';
// a seat that is taken right now, not one that cannot work: the words above, or the older ones that named the product
// before 'part' (a part queued before the rename may still carry them)
const BUSY_NOW = /busy with another (?:HQ )?part/;
const GIT_TIMEOUT_MS = 4000;
const MAX_RANGES = 4;
const MAX_COMMITS = 200;
const MAX_PARTS = 80;
// a seat name when the caller hands in no seat list: a lowercase name, a hyphen and a number, like a run slot (slot-3)
const SEAT_SHAPE = '[a-z][a-z0-9]*-\\d+';
const SEAT_ONLY = new RegExp(`^${SEAT_SHAPE}$`);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const uniq = (a) => [...new Set(a.filter(Boolean))];
const listWords = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const knownOf = (seats) => (Array.isArray(seats) && seats.length ? new Set(seats.map((s) => String(s).toLowerCase())) : null);
function sig(text) { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return `${text.length}:${h.toString(16)}`; }

// ---------- parts with rules of their own ----------
// quick tasks, merge queue lander tasks and merge parts: never held, never a review part, never moved by a reply
function ownRules(task, part) {
  if (!isObj(task)) return true;
  if (isObj(task.quick)) return true;
  if (task.by === 'lander' && isObj(task.landUnit)) return true;
  return part?.kind === 'merge';
}

// ---------- held parts ----------
function bindSpec(spec) {
  const seat = str(spec?.pinned);
  return seat && seat !== 'main' ? { seat, from: 'plan' } : null;
}
function bindingOf(task, part) {
  if (!isObj(part) || ownRules(task, part)) return null;
  const sb = part.seatBind;
  if (isObj(sb) && str(sb.seat) && sb.seat !== 'main') return { seat: sb.seat, from: sb.from === 'plan' ? 'plan' : 'dispatcher' };
  const seat = str(task.seat);
  if (seat && seat !== 'main' && ['fleet', 'direct', 'pair'].includes(task.mode)) return { seat, from: 'dispatcher' };
  return null;
}
export const boundSeat = (task, part) => bindingOf(task, part)?.seat || null;

// ---------- reading a brief ----------
// Each entry is one way a brief asks for an independent seat.
const CUES = [
  /\bwrote\s+none\s+of\b/gi,
  /\bnot\s+independent\b/gi,
  /\bindependence\s+check\b/gi,
  /\bindependent\s+(?:[\w-]+\s+){0,2}?(?:re-?review(?:er)?s?|review(?:er)?s?|check(?:er)?s?|re-?check(?:er)?s?)\b/gi,
  /\bbuilt\s+neither\b/gi,
  /\bbuilt\s+none\b/gi,
  /\bnot\s+(?:be\s+)?(?:a|the)\s+seat\s+that\s+built\b/gi,
];
// text between double quotes (straight or curly) is a quotation: it rules nothing in or out
const unquoted = (text) => String(text || '').replace(/"[^"\r\n]{0,400}"|“[^”\r\n]{0,400}”/g, ' ');
// A cue about some other part says nothing about this one. Three shapes: it comes right after "part N is a / the" or
// "part N," (as in "part 3, an independent check of the parser"); "in part N" comes right after it (as in "the
// independent checker in part 3"); or its clause has another part as the subject (as in "part 1 writes the parser;
// part 3 checks it from a slot that built none of the parser", seen from part 1).
const OTHER_PART = /\bpart\s+\d+(?:\s+of\s+(?:this|the)\s+task)?(?:\s+(?:is|will\s+be|runs|does)|,)\s+(?:an?\s+|the\s+)?$/i;
const OTHER_PART_AFTER = /^\s+in\s+part\s+\d+\b/i;
const SUBJECT = /\bpart\s+(\d+)\b(?:\s+of\s+(?:this|the)\s+task)?\s*[,:(]?\s*(?:(?:reviews?|re-?checks?|checks?|verif(?:y|ies)|audits?|judges?)\b|(?:runs?|goes|starts?|is\s+placed|must\s+(?:run|go|be))\b|(?:(?:is|will\s+be|are)\s+)?(?:an?|the)\s+(?:[\w-]+\s+){0,2}?(?:review|re-?check|check|audit|qa|reviewer|checker)\b)/gi;
const CLAUSE_END = /[.!?](?=\s)|;|\n[ \t]*\n|\n[ \t]*(?:[-*]|\d+[.)])[ \t]/g;
function otherSubject(before, own) {
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_END)) cut = m.index + m[0].length;
  let last = null;
  for (const m of before.slice(cut).matchAll(SUBJECT)) last = Number(m[1]);
  return last !== null && last !== own;
}
// n is this part's number, if known: a clause whose subject is part n speaks about this part itself
function cueIn(text, { n = null } = {}) {
  const t = unquoted(text);
  const own = Number.isInteger(n) ? n : null;
  for (const re of CUES) {
    for (const m of t.matchAll(re)) {
      const before = t.slice(Math.max(0, m.index - 240), m.index);
      const after = t.slice(m.index + m[0].length, m.index + m[0].length + 40);
      if (OTHER_PART.test(before.slice(-80)) || OTHER_PART_AFTER.test(after) || otherSubject(before, own)) continue;
      return true;
    }
  }
  return false;
}
// the words a part works from: its prompt, plus the task text of a direct task when the prompt does not hold it
function briefText(task, part) {
  const own = String(part?.prompt || '');
  const t = task?.mode === 'direct' ? String(task?.text || '') : '';
  return t && !own.includes(t) ? `${own}\n${t}` : own;
}
// the number a brief means by "this part": the first share's number for the rest of a split part (excludeUpTo)
const ownNumber = (part) => (Number.isInteger(part?.excludeUpTo) && part.excludeUpTo >= 1 ? part.excludeUpTo : Number.isInteger(part?.n) ? part.n : null);
// Review parts: a check of other parts' work. Kind qa or review says so whatever the persona (Partwise routes by slot,
// not persona); so does an independence cue in the brief.
const REVIEW_KINDS = new Set(['qa', 'review']);
function isReviewPart(task, part) {
  if (!isObj(part) || ownRules(task, part)) return false;
  if (REVIEW_KINDS.has(part.kind)) return true;
  return cueIn(briefText(task, part), { n: ownNumber(part) });
}

// sentences that rule seats out
const STRONG_ANY = /\b(?:excluded|must\s+not|left\s+out)\b/i;
const STRONG_AFTER = /\b(?:never|not)\s+(?:run\s+|go\s+|be\s+(?:run\s+)?)?(?:on|to)\b/i;
const AUTHOR = /\b(?:is\s+one\s+of|are\s+one\s+of|is\s+any\s+of|authors?|authored|wrote|written\s+by|if\s+your\s+seat|not\s+independent)\b/i;
const QUALIFY = /\b(?:qualif(?:y|ies|ied|ying)|may\s+take|can\s+take|re-?queue[ds]?|prefer(?:s|red)?|should\s+run\s+on)\b/i;
const sentencesOf = (text) => String(text || '').split(/\r?\n+|(?<=[.!?])\s+|;\s+/).map((s) => s.trim()).filter(Boolean);
function seatMatcher(seats) {
  const list = Array.isArray(seats) && seats.length ? uniq(seats.map(str)).filter((s) => s !== 'main') : null;
  const alt = list ? list.sort((a, b) => b.length - a.length).map(esc).join('|') : SEAT_SHAPE;
  // a name standing alone: not part of a longer word, a path (folder\name\...) or a branch (agents/name/...)
  return new RegExp(`(?<![\\w/\\\\.-])(${alt})(?![\\w-]|/[\\w])`, 'gi');
}
const seatsIn = (sentence, re) => { re.lastIndex = 0; return uniq([...sentence.matchAll(re)].map((m) => m[1].toLowerCase())); };
function namedExclusions(text, { seats = null, cue = false } = {}) {
  const re = seatMatcher(seats);
  const out = [];
  for (const sentence of sentencesOf(unquoted(text))) {
    const found = seatsIn(sentence, re);
    if (!found.length || QUALIFY.test(sentence)) continue;
    const after = STRONG_AFTER.exec(sentence);
    const named = STRONG_ANY.test(sentence) || (cue && AUTHOR.test(sentence)) ? found : after ? seatsIn(sentence.slice(after.index + after[0].length), re) : [];
    for (const seat of named) out.push({ seat, sentence: sentence.slice(0, 200) });
  }
  return out;
}
// the branches and commit ranges a brief points at; a placeholder such as <head> is no ref
const REF = '(?:[0-9a-f]{7,40}|main|master|HEAD|origin/[\\w.-]+|agents/[\\w.-]+/[\\w./-]+?)(?:[~^]\\d*)?';
function briefRefs(text, { seats = null } = {}) {
  const t = String(text || '');
  const known = knownOf(seats);
  const branches = [];
  for (const m of t.matchAll(/(?<![\w/-])agents\/([a-z][a-z0-9]*-[a-z0-9]+)\/[\w./-]*[\w]/gi)) {
    const seat = m[1].toLowerCase();
    if ((known ? known.has(seat) : SEAT_ONLY.test(seat)) && !branches.some((b) => b.name === m[0])) branches.push({ name: m[0], seat });
  }
  const ranges = [];
  const rangeRe = new RegExp(`(?<![\\w./<-])(${REF})\\.\\.\\.?(${REF})(?![\\w<>-])`, 'g');
  for (const m of t.matchAll(rangeRe)) { const r = `${m[1]}..${m[2]}`; if (m[1] !== m[2] && !ranges.includes(r)) ranges.push(r); }
  return { branches, ranges: ranges.slice(0, MAX_RANGES) };
}

// ---------- git, read only ----------
// Agent-Seat trailer values: each one names a seat, so any lowercase name with a hyphen counts here; the caller's seat
// list, when there is one, is applied where the names are used
const SEAT_LIKE = /^[a-z][a-z0-9]*-[a-z0-9]+$/;
const seatNames = (text) => uniq(String(text || '').split(/\r?\n|,/).map((x) => x.trim().toLowerCase()).filter((x) => SEAT_LIKE.test(x)));
const firstLine = (e) => String(e || '').trim().split(/\r?\n/)[0].slice(0, 160);
// one git command in cwd under a short timeout -> { out, error }; git(args, { cwd, timeout }) stands in for spawnSync
function runGit(args, cwd, git) {
  try {
    const r = git ? git(args, { cwd, timeout: GIT_TIMEOUT_MS })
      : spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
    if (!r || r.error || r.status !== 0) return { out: '', error: firstLine(r?.error?.message || r?.stderr || `exit ${r?.status}`) || 'git failed' };
    return { out: String(r.stdout || ''), error: null };
  } catch (e) { return { out: '', error: firstLine(e?.message || e) || 'git failed' }; }
}
// the Agent-Seat trailers of one range a brief names; its error goes into the why as git said it
function rangeSeats(range, cwd, git) {
  const g = runGit(['log', '--format=%(trailers:key=Agent-Seat,valueonly)', range], cwd, git);
  return { seats: g.error ? [] : seatNames(g.out), error: g.error };
}
// a builder walk's read: a folder that is not a repository has no commits, which is no error
function builderLog(args, cwd, git) {
  const g = runGit(args, cwd, git);
  return g.error && /not a git repository/i.test(g.error) ? { out: '', error: null } : g;
}
// Plain words for a git failure during the builder walk. The raw line from git can hold branch names, task ids and
// hashes, and the why is shown in waiting lines and in the question, so the raw line is kept in builderGit only.
function gitWords(error) {
  const e = String(error || '');
  if (/unknown revision|ambiguous argument|bad revision|not a valid (?:object|ref)|invalid (?:upstream|reference)|does not exist/i.test(e)) return 'the branch is gone, landed or deleted';
  if (/ETIMEDOUT|timed? ?out/i.test(e)) return `git took longer than ${GIT_TIMEOUT_MS / 1000} seconds`;
  if (/ENOENT|not recognized|spawn\b/i.test(e)) return 'git could not be run';
  return 'git failed';
}

// ---------- who built the work a review part checks ----------
function seatsOfPart(p) {
  if (!isObj(p)) return [];
  const work = Array.isArray(p.attempts) ? p.attempts.filter((a) => a && a.kind === 'work').map((a) => a.seat) : [];
  return uniq([...(Array.isArray(p.authors) ? p.authors : []), p.owner, p.sessionSeat, ...work].map(str)).map((s) => s.toLowerCase()).filter((s) => s !== 'main');
}
const worksOf = (p) => (Array.isArray(p?.attempts) ? p.attempts.filter((a) => a && a.kind === 'work') : []);
const splitOf = (p) => (Number.isInteger(p?.splitFrom?.part) ? p.splitFrom.part : null);
// Loads the task's other parts (stopping at the first gap above this part's number) and sorts out which belong to this
// review itself: links of the same chain, the share this part was cut from with that share's source, and any rest cut
// from one of those.
function scanParts(task, part, loadPart) {
  const all = [];
  const own = Number(part.n) || 0;
  if (typeof loadPart === 'function' && task?.id) {
    for (let k = 1; k <= MAX_PARTS; k++) {
      if (k === own) continue;
      let p = null;
      try { p = loadPart(task.id, k) || null; } catch { p = null; }
      if (!isObj(p)) { if (k > own) break; continue; }
      all.push({ ...p, n: Number.isInteger(p.n) ? p.n : k });
    }
  }
  const line = new Set([own]);
  if (Number.isInteger(part.excludeUpTo) && part.excludeUpTo >= 1) line.add(part.excludeUpTo);
  if (splitOf(part) !== null) line.add(splitOf(part));
  const chain = str(part.chain?.id);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of all) {
      if (line.has(p.n)) { if (splitOf(p) !== null && !line.has(splitOf(p))) { line.add(splitOf(p)); grew = true; } continue; }
      if ((chain && str(p.chain?.id) === chain) || (splitOf(p) !== null && line.has(splitOf(p)))) { line.add(p.n); grew = true; }
    }
  }
  const mine = [part, ...all.filter((p) => line.has(p.n))];
  const others = all.filter((p) => !line.has(p.n)).map((p) => ({ n: p.n, review: isReviewPart(task, p), seats: seatsOfPart(p), branch: str(p.branch), base: str(p.base), works: worksOf(p).length, ended: String(worksOf(p).at(-1)?.ended || '') }));
  return { line: [...line].sort((a, b) => a - b), ownSeats: uniq(mine.flatMap(seatsOfPart)), ownWorks: mine.reduce((k, p) => k + worksOf(p).length, 0), others };
}
const TRAILERS = '%(trailers:key=Agent-Seat,valueonly)';
const RECORD = '%x1e%B%x1f%(trailers:key=Agent-Seat,valueonly,separator=%x2C)';
// commits that name a task are no older than the day before its id's date, which bounds the walk
function sinceOf(id) {
  const m = /^(\d{4})(\d{2})(\d{2})-/.exec(String(id || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 24 * 3600 * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
// the reasons one builder seat is ruled out, leaving out the part numbers the caller already gave (said)
function builderReasons(b, said = []) {
  if (!isObj(b)) return [];
  const parts = (b.parts || []).filter((n) => !said.includes(n));
  const branches = (b.branches || []).filter((n) => !said.includes(n) && !(b.parts || []).includes(n));
  const out = [];
  if (parts.length) out.push(`built part ${listWords(parts.map(String))}`);
  if (branches.length) out.push(`signed commits on the branch of part ${listWords(branches.map(String))}`);
  if (b.task && !out.length && !said.length) out.push('signed commits that name this task');
  return out;
}
// The merge target's tip. target is { ref, sha } or a function that takes the task folder and returns one; the result
// is null if it is absent, throws, or lacks a ref name and a full-length sha.
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
function tipOf(target, cwd) {
  let t = null;
  try { t = typeof target === 'function' ? target(cwd) : target; } catch { t = null; }
  const ref = isObj(t) ? str(t.ref) : null, sha = isObj(t) ? String(t.sha || '').trim().toLowerCase() : '';
  return ref && SHA_RE.test(sha) ? { ref, sha } : null;
}
const NONE = Object.freeze({ review: false, seats: [], why: '', by: {}, errors: [], key: '', changed: false });
// -> { review, seats, why, by: { seat: { parts, branches, task } }, errors, key, changed }; kept on the part
function builderSeats(task, part, { loadPart = null, git = null, seats = null, target = null } = {}) {
  if (!isObj(part) || !isReviewPart(task, part)) return { ...NONE };
  const known = knownOf(seats);
  const ok = (s) => !!s && s !== 'main' && (!known || known.has(s));
  const sc = scanParts(task, part, loadPart);
  const by = new Map();
  const of = (seat) => { if (!by.has(seat)) by.set(seat, { parts: [], branches: [], task: false }); return by.get(seat); };
  const builders = sc.others.filter((o) => !o.review);
  for (const o of builders) for (const s of o.seats) of(s).parts.push(o.n);
  const errors = [];
  const cache = {};
  const old = isObj(part.builderGit) ? part.builderGit : {};
  if (builders.length && task?.id) {
    const cwd = str(task?.cwd) || process.cwd();
    const tip = builders.some((o) => o.branch && o.base) ? tipOf(target, cwd) : null;   // read once, and only if some builder part has a branch to walk
    for (const o of builders) {
      if (!o.branch || !o.base) continue;
      const name = `part ${o.n}`;
      const stamp = `${o.base}..${o.branch}|${o.works}|${o.ended}${tip ? `|not ${tip.ref}@${tip.sha}` : ''}`;
      let e = old[name];
      if (!isObj(e) || e.stamp !== stamp) {
        const g = builderLog(['log', `--max-count=${MAX_COMMITS}`, `--format=${TRAILERS}`, ...(tip ? [`^${tip.sha}`] : []), `${o.base}..${o.branch}`], cwd, git);
        e = { stamp, seats: seatNames(g.out), error: g.error };
      }
      cache[name] = e;
      if (e.error) errors.push(`could not read the commits on the branch of part ${o.n}: ${gitWords(e.error)}`);
      for (const s of e.seats || []) if (ok(s)) of(s).branches.push(o.n);
    }
    const stamp = `${sc.others.length}|${sc.others.reduce((k, o) => k + o.works, 0) + sc.ownWorks}`;
    let e = old.task;
    if (!isObj(e) || e.stamp !== stamp) {
      const since = sinceOf(task.id);
      const g = builderLog(['log', '--all', `--max-count=${MAX_COMMITS}`, ...(since ? [`--since=${since}`] : []), '--fixed-strings', `--grep=${task.id}`, `--format=${RECORD}`], cwd, git);
      const named = new RegExp(`${esc(String(task.id))}(?:\\s+part\\s+|-p)(\\d+)`, 'i');
      const commits = g.out.split('\x1e').map((rec) => {
        const [body = '', trailers = ''] = rec.split('\x1f');
        const m = named.exec(body);
        return { part: m ? Number(m[1]) : null, seats: seatNames(trailers) };
      }).filter((c) => c.seats.length);
      e = { stamp, commits, error: g.error };
    }
    cache.task = e;
    if (e.error) errors.push(`could not read the commits that name this task: ${gitWords(e.error)}`);
    const reviewNs = new Set([...sc.line, ...sc.others.filter((o) => o.review).map((o) => o.n)]);
    for (const c of e.commits || []) {
      if (c.part !== null && reviewNs.has(c.part)) continue;   // skip a commit that belongs to a review part (its report)
      // a commit that names no part and that only the review's own seats signed is the review's own as well
      for (const s of c.seats) if (ok(s) && (c.part !== null || !sc.ownSeats.includes(s))) of(s).task = true;
    }
  }
  const list = [...by.keys()].sort();
  const byObj = Object.fromEntries(list.map((s) => [s, { parts: uniq(by.get(s).parts).sort((a, b) => a - b), branches: uniq(by.get(s).branches).sort((a, b) => a - b), task: by.get(s).task }]));
  const why = list.map((s) => `${s} (${builderReasons(byObj[s]).join('; ') || 'signed commits that name this task'})`).join('; ');
  const key = sig(JSON.stringify([sc.line, sc.ownSeats, sc.ownWorks, sc.others.map((o) => [o.n, o.review ? 1 : 0, o.seats, o.branch, o.base, o.works, o.ended]), list, errors]));
  const gitCache = Object.keys(cache).length ? cache : null;
  const changed = part.builderKey !== key || JSON.stringify(part.builderSeats || null) !== JSON.stringify(list) || JSON.stringify(part.builderGit || null) !== JSON.stringify(gitCache);
  if (changed) Object.assign(part, { builderSeats: list, builderWhy: why, builderBy: byObj, builderKey: key, builderGit: gitCache });
  return { review: true, seats: list, why, by: byObj, errors, key, changed };
}

// ---------- the ruled-out list, kept on the part ----------
// The seats of the parts numbered below upTo, plus the rests a split numbered after upTo cut from one of them.
function earlierAuthors(task, upTo, loadPart) {
  const out = [];
  if (typeof loadPart !== 'function' || !task?.id) return out;
  const load = (k) => { try { return loadPart(task.id, k) || null; } catch { return null; } };
  const earlier = new Set();
  for (let k = 1; k < upTo; k++) { earlier.add(k); for (const seat of seatsOfPart(load(k))) out.push({ seat, n: k }); }
  for (let k = upTo + 1; k <= upTo + 16; k++) {
    const p = load(k);
    if (!p) break;
    if (!earlier.has(Number(p.splitFrom?.part))) continue;
    earlier.add(k);
    for (const seat of seatsOfPart(p)) out.push({ seat, n: k });
  }
  return out;
}
function excludedSeats(task, part, { loadPart = null, git = null, seats = null, target = null } = {}) {
  if (!isObj(part)) return { seats: [], why: '', changed: false };
  const text = briefText(task, part);
  const upTo = Number.isInteger(part.excludeUpTo) && part.excludeUpTo >= 1 ? part.excludeUpTo : Number(part.n) || 1;
  const cue = cueIn(text, { n: upTo });
  const earlier = cue ? earlierAuthors(task, upTo, loadPart) : [];
  const built = builderSeats(task, part, { loadPart, git, seats, target });
  const key = `${sig(text)}|${cue ? 'cue' : '-'}|${upTo}|${earlier.map((e) => `${e.n}:${e.seat}`).join(',')}${built.review ? `|review:${built.key}` : ''}`;
  if (part.excludeKey === key && Array.isArray(part.excludeSeats)) return { seats: part.excludeSeats, why: part.excludeWhy || '', changed: built.changed };
  const why = new Map();   // seat -> its reasons, in the order found
  const add = (seat, reason) => {
    const s = String(seat).toLowerCase();
    if (!s || s === 'main') return;
    if (!why.has(s)) why.set(s, []);
    if (!why.get(s).includes(reason)) why.get(s).push(reason);
  };
  const byPart = new Map();
  for (const e of earlier) { if (!byPart.has(e.seat)) byPart.set(e.seat, []); if (!byPart.get(e.seat).includes(e.n)) byPart.get(e.seat).push(e.n); }
  for (const [seat, ns] of byPart) add(seat, `wrote part ${listWords(ns.map(String))}`);
  for (const [seat, b] of Object.entries(built.by)) for (const reason of builderReasons(b, byPart.get(seat) || [])) add(seat, reason);
  for (const x of namedExclusions(text, { seats, cue })) add(x.seat, 'its brief leaves it out');
  for (const s of Array.isArray(part.excludeCarried) ? part.excludeCarried : []) if (str(s) && !why.has(String(s).toLowerCase())) add(s, `left out of part ${upTo}, which this part continues`);
  const errors = [...built.errors];
  const gitCache = isObj(part.excludeGit) ? { ...part.excludeGit } : {};
  if (cue) {
    const refs = briefRefs(text, { seats });
    for (const b of refs.branches) add(b.seat, `its branch ${b.name} is the work checked`);
    const cwd = str(task?.cwd) || process.cwd();
    for (const range of refs.ranges) {
      if (!isObj(gitCache[range])) gitCache[range] = rangeSeats(range, cwd, git);   // each range is read once
      const g = gitCache[range];
      if (g.error) errors.push(`could not read the commits in ${range}: ${g.error}`);
      for (const seat of g.seats || []) add(seat, `signed commits in ${range}`);
    }
  }
  const list = [...why.keys()].sort();
  const words = [...list.map((s) => `${s} (${why.get(s).join('; ')})`), ...errors].join('; ');
  Object.assign(part, { excludeSeats: list, excludeWhy: words, excludeKey: key, excludeGit: Object.keys(gitCache).length ? gitCache : null });
  return { seats: list, why: words, changed: true };
}
export const isExcluded = (part, seat) => !!seat && Array.isArray(part?.excludeSeats) && part.excludeSeats.includes(seat);

// ---------- waiting lines ----------
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g;
// ISO times in a reason read as clock times in the user's zone, with the zone's label ('07:00 UTC', '07:00 local'), the
// way the dispatcher's other waiting lines show them
const plainWhy = (why) => String(why || '').replace(ISO_TIME, (iso) => (Number.isNaN(Date.parse(iso)) ? iso : `${clockOf(iso)} ${zoneLabel(iso)}`));
const sentTo = (from) => (from === 'plan' ? 'the seat its plan pins it to' : 'the seat it was sent to');
const boundWords = (seat, from, why) => `waits for ${seat}, ${sentTo(from)}: ${plainWhy(why) || 'not free now'}; the dispatcher will not move it`;
const excludedBoundWords = (seat, from, why) => `waits for ${seat}, ${sentTo(from)}, but its brief leaves ${seat} out (${why || 'it wrote the work this part checks'}): the dispatcher will neither start it there nor move it; send it again with another seat, or with none`;
function excludeWaitWords(seats, why, base = '') {
  return `waits for a seat that did none of this work: ${listWords(seats)} ${seats.length === 1 ? 'is' : 'are'} left out (${why || 'they wrote earlier parts or the commits it checks'}); no other seat is free${base ? ` (${plainWhy(base)})` : ''}`;
}

// ---------- the dispatcher's placement hooks ----------
// The final word before a seat is claimed for a part that rules seats out and is not held: a pick of a ruled-out seat
// becomes a wait (its note, which names that seat, is dropped), and a wait is reworded so that it never calls a
// ruled-out seat busy and never waits for one.
export function checkChoice(choice, place) {
  if (!isObj(choice) || !isObj(place) || place.bound || !Array.isArray(place.exclude) || !place.exclude.length || choice.bound) return choice;
  if (choice.seat && !place.exclude.includes(choice.seat)) return choice;
  let base = choice.seat ? `${choice.seat} was picked and refused` : String(choice.why || '');
  for (const s of place.exclude) base = base.split(`${s}: ${BUSY_WORDS}`).join(`${s}: left out`);
  const out = { ...(choice.seat ? {} : choice), why: excludeWaitWords(place.exclude, place.why, base) };
  delete out.seat;
  if (out.waitingFor && place.exclude.includes(out.waitingFor)) delete out.waitingFor;
  return out;
}
export function placement(task, part, { busy = new Set(), unavailable = () => '', loadPart = null, git = null, seats = null, target = null } = {}) {
  if (!isObj(part) || ownRules(task, part)) return null;
  const bind = bindingOf(task, part);
  const ex = excludedSeats(task, part, { loadPart, git, seats, target });
  const out = { bound: bind?.seat || null, from: bind?.from || null, exclude: ex.seats, why: ex.why, changed: ex.changed, busy, choice: null };
  if (ex.seats.length) out.busy = new Set([...busy, ...ex.seats]);
  if (!bind) return out;
  if (ex.seats.includes(bind.seat)) out.choice = { why: excludedBoundWords(bind.seat, bind.from, ex.why), waitingFor: bind.seat, bound: true };
  else {
    let why = '';
    try { why = unavailable(bind.seat) || ''; } catch (e) { why = String(e?.message || e); }
    out.choice = why ? { why: boundWords(bind.seat, bind.from, why), waitingFor: bind.seat, bound: true } : { seat: bind.seat, bound: true };
  }
  return out;
}

// ---------- new parts and split parts ----------
// newPart's extra fields. A fleet plan's pin holds the part (from 'plan'); a direct or pair part is held through
// task.seat instead. A spec that carry made brings its binding and its ruled-out list along.
export function partFields(spec, mode) {
  const out = {};
  const carried = isObj(spec?.seatBind) && str(spec.seatBind.seat) && spec.seatBind.seat !== 'main' ? { seat: spec.seatBind.seat, from: spec.seatBind.from === 'plan' ? 'plan' : 'dispatcher' } : null;
  const sb = carried || (mode === 'fleet' ? bindSpec(spec) : null);
  if (sb) out.seatBind = sb;
  if (Array.isArray(spec?.excludeSeats)) Object.assign(out, { excludeSeats: [...spec.excludeSeats], excludeWhy: String(spec.excludeWhy || ''), excludeGit: isObj(spec.excludeGit) ? { ...spec.excludeGit } : null });
  if (Array.isArray(spec?.excludeCarried) && spec.excludeCarried.length) out.excludeCarried = [...spec.excludeCarried];
  if (Number.isInteger(spec?.excludeUpTo) && spec.excludeUpTo >= 1) out.excludeUpTo = spec.excludeUpTo;
  return out;
}
// The rest of a split part keeps the binding and the ruled-out list. The list also becomes a floor (excludeCarried)
// under what the rest's own brief rules out, and excludeUpTo keeps the first share's number, so only parts before that
// share count as earlier work.
export function carry(part, spec) {
  if (!isObj(spec) || !isObj(part)) return spec;
  if (isObj(part.seatBind)) spec.seatBind = { ...part.seatBind };
  if (Array.isArray(part.excludeSeats)) Object.assign(spec, { excludeSeats: [...part.excludeSeats], excludeWhy: part.excludeWhy || '', excludeGit: isObj(part.excludeGit) ? { ...part.excludeGit } : null, excludeCarried: [...part.excludeSeats] });
  spec.excludeUpTo = Number.isInteger(part.excludeUpTo) && part.excludeUpTo >= 1 ? part.excludeUpTo : Number(part.n) || 1;
  return spec;
}

// ---------- the question ----------
// Seats the question may offer: every seat the part does not rule out, except main. why(seat) is the dispatcher's
// reason that seat cannot take a run now: '' is free, a busy seat
// is offered as busy, and a seat that cannot work at all (resting, paused, off) is not offered.
export function candidates({ seats = [], exclude = [], why = () => '' } = {}) {
  const out = [];
  for (const seat of uniq((Array.isArray(seats) ? seats : []).map(str)).sort()) {
    if (seat === 'main' || exclude.includes(seat)) continue;
    let w = '';
    try { w = String(why(seat) || ''); } catch (e) { w = String(e?.message || e); }
    if (!w) out.push({ seat, free: true });
    else if (BUSY_NOW.test(w)) out.push({ seat, free: false });
  }
  return [...out.filter((c) => c.free), ...out.filter((c) => !c.free)];
}
export const askOpen = (part) => part?.status === NEEDS_INPUT && part.needsInput?.source === SOURCE;
const canTake = (usable, seat) => { if (typeof usable !== 'function') return true; try { return !!usable(seat); } catch { return true; } };
// Due when a review part waits for a seat, has never asked, has waited moveAfterMs, and a builder seat is idle while no
// idle seat it may take could start it (usable(seat), the pick's own test, asked only of such seats; none given: any
// idle one could). bound: the seat the part is held to; held to a seat it may take, it just waits for it, and held to a
// builder it can never start, so the question is due.
export function askDue(task, part, { now = Date.now(), moveAfterMs = 0, free = [], exclude = null, bound = null, usable = null } = {}) {
  if (!isObj(part) || part.reviewAsk || !['queued', 'waiting'].includes(part.status) || !isReviewPart(task, part)) return false;
  const since = Date.parse(part.seatWaitSince || '');
  if (!Number.isFinite(since) || now - since < moveAfterMs) return false;
  const builders = new Set(Array.isArray(part.builderSeats) ? part.builderSeats : []);
  if (!builders.size) return false;
  const out = new Set([...(Array.isArray(exclude) ? exclude : Array.isArray(part.excludeSeats) ? part.excludeSeats : []), ...builders]);
  if (bound) return out.has(bound);
  const idle = (Array.isArray(free) ? free : []).filter(Boolean);
  return idle.some((s) => builders.has(s)) && !idle.some((s) => !out.has(s) && canTake(usable, s));
}
const builtWords = (seat, b) => {
  const r = builderReasons(b);
  return `${seat} ${r.length ? r.join(' and ') : 'signed commits that name this task'}`;
};
// The question in plain words (no task id, no commit) and its options: "reroute <seat>" for each seat of candidates(),
// free ones first, then "keep waiting".
export function askOf(task, part, { seats = [], now = Date.now(), free = [], bound = null } = {}) {
  void task;
  const by = isObj(part?.builderBy) ? part.builderBy : {};
  const builders = Array.isArray(part?.builderSeats) ? part.builderSeats : Object.keys(by);
  const since = Date.parse(part?.seatWaitSince || '');
  const mins = Number.isFinite(since) ? Math.max(0, Math.round((now - since) / 60000)) : 0;
  const idle = (Array.isArray(free) ? free : []).filter((s) => builders.includes(s));
  const offer = (Array.isArray(seats) ? seats : []).filter((c) => isObj(c) && str(c.seat) && !builders.includes(c.seat));
  const who = builders.length ? listWords(builders.map((s) => builtWords(s, by[s]))) : 'the seats that built it are left out';
  const state = bound && builders.includes(bound) ? `It was sent to ${bound}, which is one of them.`
    : idle.length ? `Only ${listWords(idle)} ${idle.length === 1 ? 'is' : 'are'} free now.` : 'No seat that built none of the work is free now.';
  const next = offer.length ? 'Reroute it to one of the seats below, or keep waiting' : 'No other seat can take it right now, so the only choice is to keep waiting';
  const question = `Part ${part?.n} is a review, and the dispatcher never starts a review on a seat that built the work: ${who}. ${state} It has waited ${mins} min for a seat that built none of it. ${next}: the dispatcher starts it by itself as soon as such a seat can take it.`;
  return { question, options: [...offer.map((c) => `reroute ${c.seat} (${c.free ? 'free now' : 'busy'})`), KEEP_WAITING], seats: offer.map((c) => c.seat) };
}
// Puts the question: the part switches to needs input, part.reviewAsk notes that it asked (so it never asks again),
// and the task gets one question message. Saving the part and the task is up to the caller.
export function openAsk(task, part, ask, { now = Date.now() } = {}) {
  const at = new Date().toISOString();
  const since = Date.parse(part.seatWaitSince || '');
  part.reviewAsk = { at, builders: [...(part.builderSeats || [])], seats: [...(ask.seats || [])], waitedMin: Number.isFinite(since) ? Math.max(0, Math.round((now - since) / 60000)) : null };
  Object.assign(part, {
    status: NEEDS_INPUT,
    needsInput: { question: ask.question, blocked: [], options: [...ask.options], source: SOURCE, asked: at, seat: null, sessionId: null },
    waiting: 'waiting for your answer: only seats that built the work are free',
  });
  if (isObj(task)) {
    task.needsInput = true;
    if (!Array.isArray(task.messages)) task.messages = [];
    task.messages.push({ from: 'hq', kind: 'question', part: part.n, text: ask.question, blocked: [], options: [...ask.options], source: SOURCE, time: at });
  }
  return part.reviewAsk;
}
// While the question is open, the first idle seat the part may take (none while the part is held to a seat).
export function freedSeat(part, { free = [], bound = null, usable = null } = {}) {
  if (!askOpen(part) || bound) return null;
  const out = new Set([...(Array.isArray(part.excludeSeats) ? part.excludeSeats : []), ...(Array.isArray(part.builderSeats) ? part.builderSeats : [])]);
  return (Array.isArray(free) ? free : []).find((s) => s && !out.has(s) && canTake(usable, s)) || null;
}
// Closes the open question once such a seat is free and queues the part again; the returned line goes to the task's
// messages.
export function closeAsk(task, part, { seat = null } = {}) {
  void task;
  const at = new Date().toISOString();
  if (isObj(part.reviewAsk)) part.reviewAsk.closed = { at, why: 'seat-freed', seat };
  Object.assign(part, { status: 'queued', needsInput: null, waiting: '' });
  return `Part ${part.n} no longer waits for an answer: ${seat || 'a seat'}, which built none of the work, is free, so the dispatcher places it now and the question is closed.`;
}

// ---------- the reroute ----------
// Reads a reply for a move. A reply whose decision is reroute gives body.seat, or failing that the leading word of its
// text ('' if there is no word; reroute then refuses it). An answer, or a text with no decision, that begins with reroute and a
// seat (main, a seat-shaped name or one of the seats handed in): that seat. null: the reply is not a reroute.
export function rerouteSeatOf(body, { seats = null } = {}) {
  const b = isObj(body) ? body : {};
  const decision = typeof b.decision === 'string' ? b.decision.trim().toLowerCase() : '';
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const word = (s) => (/^["'`(]?([a-z][\w-]*)/i.exec(s)?.[1] || '').toLowerCase().replace(/[-_]+$/, '');
  if (decision === 'reroute') return (str(b.seat) || word(text.replace(/^re-?route\s+/i, '').replace(/^(?:(?:it|this|part(?:\s+\d+)?)\s+)?(?:to\s+)?(?:seat\s+)?/i, '')) || '').toLowerCase();
  if (decision && decision !== 'answer') return null;
  const m = /^re-?route\s+(?:(?:it|this|part(?:\s+\d+)?)\s+)?(?:to\s+)?(?:seat\s+)?(\S+)/i.exec(text);
  if (!m) return null;
  const w = word(m[1]);
  const known = Array.isArray(seats) ? seats.map((s) => String(s).toLowerCase()) : [];
  return w && (w === 'main' || SEAT_ONLY.test(w) || known.includes(w)) ? w : null;
}
const STATUS_WORDS = { starting: 'starting', running: 'running', reviewing: 'in review', done: 'done', failed: 'failed', cancelled: 'cancelled', parked: 'parked', paused: 'paused' };
// who moved the part, in the words the event log uses for that actor (actor.mjs), with a capital letter
function whoWords(by) {
  const t = by === 'seat' ? 'a seat' : actorText(typeof by === 'string' && by ? by : 'main');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
// Moves the part to the named seat, changing it in place (saving it, posting the line and the next tick are the
// caller's job), or returns a refusal in plain words. A run the dispatcher has begun but not yet saved still shows
// queued in the part's file, and a move made then would be overwritten when the run is saved, so any live run
// (deps.live) refuses.
export function reroute(task, part, seat, { seats = [], loadPart = null, git = null, target = null, by = 'main', origin = null, text = '', live = null } = {}) {
  const no = (status, error) => ({ ok: false, status, error });
  if (!isObj(task) || !isObj(part)) return no(404, 'no such part');
  const n = part.n;
  if (['done', 'failed', 'cancelled'].includes(task.status)) return no(409, `task is ${task.status}`);
  const busy = isObj(live) ? (live.starting ? 'starting' : 'running') : !['queued', 'waiting', NEEDS_INPUT].includes(part.status) ? part.status : null;
  if (busy) {
    const on = busy === 'starting' || (busy === 'running' && isObj(live)) ? str(live.seat) : part.status === 'running' ? str(part.owner) : null;
    return no(409, `part ${n} is ${STATUS_WORDS[busy] || busy}${on ? ` on ${on}` : ''}: only a part that is queued, waiting or asking a question can be moved to another seat`);
  }
  if (ownRules(task, part)) return no(409, `part ${n} is a quick, landing or merge part, which the dispatcher places by its own rules: it cannot be moved to a named seat`);
  const s = String(seat || '').trim().toLowerCase();
  const known = uniq((Array.isArray(seats) ? seats : []).map(str)).map((x) => x.toLowerCase());
  const usable = (x) => x !== 'main';
  const built = builderSeats(task, part, { loadPart, git, seats: known, target });
  const left = new Set([...(Array.isArray(part.excludeSeats) ? part.excludeSeats : []), ...built.seats]);
  const open = known.filter((x) => usable(x) && !left.has(x)).sort();
  const can = open.length ? ` Seats that can take it: ${listWords(open)}.` : '';
  if (!s) return no(400, `reroute needs a seat name: reroute <seat>.${can}`);
  if (s === 'main') return no(400, `main never takes dispatched work, so part ${n} cannot move there.${can}`);
  if (!known.includes(s)) return no(400, `unknown seat ${s}: there is no seat of that name.${can}`);
  if (built.seats.includes(s)) {
    return no(409, `${builtWords(s, built.by[s])} of this task, so it cannot take part ${n}, the review of that work. ${open.length ? `Seats that built none of it: ${listWords(open)}.` : 'No seat that built none of it is known.'}`);
  }
  if (left.has(s)) return no(409, `the brief of part ${n} leaves ${s} out${part.excludeWhy ? ` (${String(part.excludeWhy).slice(0, 200)})` : ''}.${can}`);
  const at = new Date().toISOString();
  const ask = isObj(part.needsInput) ? part.needsInput : {};
  const was = { status: part.status, seat: part.sessionSeat || part.owner || null };
  const reply = { decision: 'reroute', seat: s, text: String(text || ''), question: ask.question || '', asked: ask.asked || null, time: at, by, ...(origin ? { origin } : {}) };
  part.replies = [...(Array.isArray(part.replies) ? part.replies : []), reply];
  part.reroutes = [...(Array.isArray(part.reroutes) ? part.reroutes : []), { at, to: s, from: was.seat, by, status: was.status }];
  Object.assign(part, { seatBind: { seat: s, from: 'dispatcher', by: 'reroute' }, pinned: s, sessionId: null, sessionSeat: null, followup: null, seatWaitSince: null, needsInput: null, status: 'queued', waiting: `moved to ${s}; it starts a fresh session there` });
  return { ok: true, line: `${whoWords(by)} moved part ${n} to ${s}; it starts a fresh session there.`, reply, result: { ok: true, part: n, decision: 'reroute', seat: s, status: 'queued', sessionId: null } };
}
