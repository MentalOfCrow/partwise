// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The words HQ's own pages used that a non-technical PM would not follow, each with its plain form, in one
// place. Pure: no DOM, no fetch, no clock. The pages and view models that showed the old words read these instead:
//   guardWords(rule), guardLine(rule)   a guard rule id ('reach:dashboard', 'money', 'write-outside:...') as what the
//                                        seat tried, and the seat card's line 'Safety pause: tried to open an account
//                                        page' (guardLine, the seat pop-up); never the raw id
//   tokenText(n), tokenLine(today, d14), tokensIn(n, span)
//                                        '9.1M', '0 tokens today · 9.1M in 14 days' (the seat card, the pop-up) and
//                                        '120M tokens in 14 days' (an Overview tile), never 'tok'
//                                        or '14 d'
//   checkWords(text)                     the long-part check (tools/lib/long-part.mjs) as the card shows it:
//                                        'Checked at 120 min: about 0 min left, finishing here' -> 'Worked 120 min:
//                                        finishing now'
//   fileLabel(path)                      a part's file list: an absolute path (a scratch folder) shows its file name;
//                                        a repo path stays
//   schedLine(text), MODE_WORDS          Task detail: HQ's scheduler and strategy lines in the thread (vm/tasks.js
//                                        threadOf) and the task's mode in its header: 'part 1 starts on worker-16
//                                        (keep-busy): finishes at 09:27 without interruption; item b-...; 9 free seats,
//                                        5 ready units' -> 'Part 1 starts on worker-16 and should finish by 09:27 in
//                                        one go. 9 free seats, 5 pieces of work ready to start.'; 'Strategy: Fleet: ...
//                                        (coupling 0.00), 4 slots, ~24 min vs Solo ~25 min' -> 'How HQ runs it: parts
//                                        run side by side on several seats, about 24 min (one seat does it all: about
//                                        25 min).'; the mode 'Fleet' -> 'Split into parts across seats'
//   Health: CHECKIN, lagText(ms), lagLine(ms), LAG_LABEL, MEMORY_*, KERNEL_LABEL, CODE_*
//                                        'Heartbeat', 'Loop lag p99', 'Used by bucket', 'GB of working set', 'Kernel,
//                                        unattributed'
//   Needs you: IF_NO_ANSWER, pauseWaitTitle(line), opsTitle(line)
//                                        'OPS LANE FOR MAIN', 'counted nowhere', 'DEFAULT TAKEN',
//                                        'Part 2 of Task AB1 waits on 1 paused part: lift it or cancel the task',
//                                        and HQ's flag and guard-pause lines on the ops list (vm/inbox.js itemOf): 'IMP-005
//                                        ... regressed: ... against the baseline ...', 'Fix of a part still REVISE after
//                                        its last round', 'Guard paused: worker-18 paused (reach:read)'
//   Night run and Modes: FABLE_CAP_LABEL, FABLE_CAP_UNIT, capText(pct), capSoFar(f), seatsUsing(n, m)
//                                        'Fable nightly cap 80% per seat, highest so far 19%', 'Fable budget cap, % of
//                                        each seat's Fable week, per night', 'applied to 9 of 12 seats'
// The Merge queue's words changed in its own view models: holdOf ('New work on hold: a safety test fails on
// main (guard-hook)'), nightlyLine ('Nightly tests 02:33: all 35 test suites passed') and headline
// ('Nothing lands on main while you test').
// Words kept on purpose: 'part', 'seat', 'task', 'critic' and 'land' are HQ's own nouns, named on every page and in the
// Needs you cards; text a seat or the user wrote (briefs, TODO lines, questions, answers) is shown as written.

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---------- the guard ----------
// tools/lib/guard.mjs RULES (its PATH_RULES), reach:<kind>, ESCAPE_WRITE and the secrets
// rule (credstore:<kind>): what the seat tried, in a few words. A rule reads
// 'family' or 'family:detail'; reach keeps its kind. A rule without words here reads 'a safety rule stopped it'.
export const GUARD_WORDS = Object.freeze({
  'reach:dashboard': 'tried to open an account page',
  'reach:write': 'tried to send data outside Partwise',
  'reach:read': 'tried to open a site not on its list',
  'reach:mcp': 'tried to use an outside tool',
  'reach:browser': 'tried to browse a site not on its list',
  'reach:tab': 'tried to use a browser tab it did not open',
  'reach:unavailable': 'the safety check could not run',
  billing: 'tried to open a billing page',
  money: 'tried a step that costs money',
  'live-key': 'tried to use a live payment key',
  'browser-off': 'tried the browser while it is off',
  'force-push-main': 'tried to overwrite the main code',
  'deploy-secrets': 'tried a deploy or secret step',
  'git-publish': 'tried to push code itself',
  'system-change': 'tried to change the PC',
  'rm-recursive': 'tried to delete a whole folder',
  'secret-read': 'tried to read a secret',
  'write-outside': 'tried to write outside its folder',
  'public-exposure': 'tried to make something public',
  'escape-write': 'tried to write a file in an unsafe way',
  credstore: 'tried to use a saved password or token',
});

/** What a guard rule stopped, in plain words; '' for no rule. 'reach:write' -> 'tried to send data outside HQ'. */
export function guardWords(rule) {
  const r = oneLine(rule).toLowerCase();
  if (!r) return '';
  if (Object.hasOwn(GUARD_WORDS, r)) return GUARD_WORDS[r];
  const reach = /^reach:([a-z]+)/.exec(r);
  if (reach && Object.hasOwn(GUARD_WORDS, `reach:${reach[1]}`)) return GUARD_WORDS[`reach:${reach[1]}`];
  const family = r.split(':')[0];
  return Object.hasOwn(GUARD_WORDS, family) ? GUARD_WORDS[family] : 'a safety rule stopped it';
}

/** The seat card's line for a guard pause: 'Safety pause: tried to open an account page', or 'Safety pause'. */
export const guardLine = (rule) => { const w = guardWords(rule); return w ? `Safety pause: ${w}` : 'Safety pause'; };

// ---------- tokens ----------
/** 931000000 -> '931M', 9100000 -> '9.1M', 250000 -> '250k', 820 -> '820', null -> '-' (lib/format.ts tokens). */
export function tokenText(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '-';
  const v = Number(n);
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v));
}
/** The seat card's tokens slot: '0 tokens today · 9.1M in 14 days'. */
export const tokenLine = (today, d14) => `${tokenText(today)} tokens today · ${tokenText(d14)} in 14 days`;
/** Tokens over a span: tokensIn(931e6, '14 days') -> '931M tokens in 14 days'; tokensIn(n, 'today') -> '... tokens today'. */
export const tokensIn = (n, span) => `${tokenText(n)} tokens ${span === 'today' ? 'today' : `in ${span}`}`;

// ---------- long parts ----------
/**
 * the check line (tools/lib/long-part.mjs checkLine) and the overrun words as a card shows them: 'Checked at N min'
 * reads 'Worked N min' (the words vm/overrun-words.js uses), and 'about 0 min left, finishing here' reads 'finishing
 * now'. Any other text is returned as it came.
 */
export function checkWords(text) {
  const t = oneLine(text);
  if (!t) return '';
  return t.replace(/^Checked at (\d+) min:/, 'Worked $1 min:').replace(/\babout 0 min left, finishing here\b/, 'finishing now');
}

// ---------- files ----------
/** A part's file: '<home>\\Temp\\hq-0548-p1\\' -> ''; '' stays. */
export function fileLabel(p) {
  const s = oneLine(p);
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(s)) return s;
  const parts = s.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s;
}

// ---------- Task detail: the task's mode and HQ's scheduler and strategy lines ----------
// dispatch.mjs MODES: Fleet splits the brief into planned parts, Direct runs it as one part on the seat it names, Pair as
// one part on a seat HQ picks.
export const MODE_WORDS = Object.freeze({ fleet: 'Split into parts across run slots', direct: 'One part on a named run slot', pair: 'One part on any free run slot' });

// lineFor, the line HQ writes into a part's thread each time its seat choice changes, with
// the scheduler service's strategy, backlog item and counts (sched/service.mjs): 'part <n> starts on <seat>
// (<strategy>[, wait cap]): finishes at HH:MM without interruption', '... and will stop at the usage limit at <when>: <why>',
// 'part <n> waits <w> min for <slot> (<strategy>): ...' or '... for the limit reset (<strategy>): ...', 'part <n> holds
// (<strategy>): <reason>' (a gate's reason is the service's own 'part <n> waits (<strategy>): <gate>; <counts>'), 'part
// <n> takes lite\'s pick (<strategy>) (smart fallback: <case>)', each then '; item <id>' and '; <f> free seats, <r> ready
// units'. The plain line drops the strategy and the item id and says the counts as seats and pieces of work.
const SCHED_RE = /^part (\d+) (starts on|waits|holds|takes lite's pick)\b\s*(.*)$/;
const COUNTS_RE = /;\s*(\d+) free seats?, (\d+) ready units?/g;
const STRATEGY_TAG_RE = /\s*\((?:R\d+(?:\.\d+)*|I\d+|keep-busy|priority|task-type|time-window|deadline)\)/g;
// FALLBACK_TEXT of, by a phrase of each case
const FALLBACK_WORDS = [
  [/seat of another persona/, 'the better run slot belongs to another role, so it stays with its own'],
  [/taken by an earlier start/, 'the run slot picked for it was just taken by another part'],
];
/** 4 -> '4 min', 143 -> '2 h 23 min', 120 -> '2 h' */
const minText = (m) => { const n = Math.max(0, Math.round(Number(m))); if (n < 60) return `${n} min`; const h = Math.floor(n / 60), r = n % 60; return r ? `${h} h ${r} min` : `${h} h`; };
const finishWords = (s) => { const at = /finishes at (\d{1,2}:\d{2}) without interruption/.exec(s); return at ? `should finish by ${at[1]} in one go` : 'should finish in one go'; };
function stopWords(s) {
  const at = /will stop at the usage limit at (\d{1,2}:\d{2})/.exec(s), min = /will stop at the usage limit at min (\d+)/.exec(s);
  const when = at ? ` at about ${at[1]}` : min ? ` in about ${minText(min[1])}` : '';
  return `it will pause${when} when the run slot reaches its usage limit, and carry on later`;
}
const countsWords = (free, ready) => `${free === 0 ? 'No free run slot' : `${free} free run slot${free === 1 ? '' : 's'}`}, ${ready} piece${ready === 1 ? '' : 's'} of work ready to start`;
// a hold's or a gate's reason: the scheduler's own heads, rule tags ('(.7)') and strategy names go
function holdWords(reason) {
  let r = oneLine(reason).replace(/^(?:\([^)]*\))?\s*:\s*/, '');
  while (/^part \d+ (?:waits|holds)\b/.test(r)) r = r.replace(/^part \d+ (?:waits|holds)\s*(?:\([^)]*\))?\s*:\s*/, '');
  r = r.replace(STRATEGY_TAG_RE, '').trim();
  let m;
  if (!r || /^no (?:seat has a start for it|plan decision|seat can take it)\b/.test(r)) return 'no run slot can take it yet';
  if (/^a drain is pending\b/.test(r)) return 'Partwise is about to restart safely';
  if (/memory|\bcommit \d/i.test(r)) return 'waiting for free memory on this PC';
  if ((m = /^(\S+) goes to its own persona's work first\b/.exec(r))) return `${m[1]} takes work for its own role first`;
  if ((m = /^(\S+) takes another persona's unit only after a full idle pass\b/.exec(r))) return `${m[1]} takes another role's work only after it has been free a while`;
  if ((m = /^(\S+) goes to higher-priority work first\b/.exec(r))) return `${m[1]} takes higher-priority work first`;
  return r;
}
// tools/lib/strategy/apply.mjs strategize: 'Strategy: <reason>', the way HQ runs the task (strategy/choose.mjs MODE_NAMES
// and its reasons): 'Strategy: Fleet: 4 independent parts (coupling 0.00), 4 slots, ~24 min vs Solo ~25 min', 'Strategy:
// Override by main: Solo; HQ would pick Fleet (~235 min)', 'Strategy: solo kept the 2 planned parts: the brief's Plan
// section asks for exactly 2'. The plain line names the way in words and keeps the minutes; no coupling, no slots.
const STRATEGY_WORDS = Object.freeze({
  solo: 'one run slot does it all', chain: 'one run slot, part after part', pair: 'one run slot builds while another checks',
  hybrid: 'one run slot builds the base, then parts run side by side', fleet: 'parts run side by side on several run slots',
});
const STRATEGY_NAME = '(Solo|Chain|Pair|Hybrid|Fleet)';
function strategyLine(t) {
  const w = (name) => STRATEGY_WORDS[name.toLowerCase()];
  let m;
  if ((m = new RegExp(`^Strategy: Override by (\\S+): ${STRATEGY_NAME}; (?:HQ|Partwise) would pick ${STRATEGY_NAME}(?: \\(~(\\d+) min\\))?`).exec(t))) {
    return `How Partwise runs it: ${w(m[2])}, as ${m[1]} chose (Partwise would pick: ${w(m[3])}${m[4] ? `, about ${minText(m[4])}` : ''}).`;
  }
  if ((m = new RegExp(`^Strategy: ${STRATEGY_NAME} kept the (\\d+) planned parts?`, 'i').exec(t))) return `How Partwise runs it: ${w(m[1])}, with the ${m[2]} parts the brief plans.`;
  if (!(m = new RegExp(`^Strategy: ${STRATEGY_NAME}: (.*)$`).exec(t))) return null;
  const est = /~(\d+) min/.exec(m[2]), vs = new RegExp(`\\bvs ${STRATEGY_NAME} ~(\\d+) min( \\(over budget\\))?`).exec(m[2]);
  return `How Partwise runs it: ${w(m[1])}${est ? `, about ${minText(est[1])}` : ''}${vs ? ` (${w(vs[1])}: about ${minText(vs[2])}${vs[3] ? ', over the token budget' : ''})` : ''}.`;
}

/**
 * HQ's scheduler line in plain words: 'part 1 waits 4 min for worker-14 (keep-busy, busy): finishes at 08:24 without
 * interruption; item b-<task-id>; 0 free seats, 7 ready units' -> 'Part 1 waits about 4 min for worker-14 to
 * finish its current work, then should finish by 08:24 in one go. No free seat, 7 pieces of work ready to start.', and
 * its strategy line: 'Strategy: Fleet: ...' -> 'How HQ runs it: parts run side by side on several seats, about 24 min
 * (one seat does it all: about 25 min).' Any other text is returned exactly as it came, line breaks and all.
 */
export function schedLine(text) {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  if (raw.startsWith('Strategy: ')) return strategyLine(oneLine(raw)) ?? raw;
  const head = SCHED_RE.exec(oneLine(raw));
  if (!head) return raw;
  const [, n, verb] = head;
  const counts = [...head[3].matchAll(COUNTS_RE)].pop();
  const tail = counts ? ` ${countsWords(Number(counts[1]), Number(counts[2]))}.` : '';
  const body = head[3].replace(COUNTS_RE, '').replace(/;\s*item \S+/g, '').replace(/\s*\(kept: [^)]*\)/g, '').trim();
  if (verb === 'takes lite\'s pick') {
    const fb = /smart fallback:\s*([^)]*)\)/.exec(body)?.[1] || '';
    const why = FALLBACK_WORDS.find(([re]) => re.test(fb))?.[1];
    return `Part ${n} goes by Partwise's simple run slot order${why ? `: ${why}` : ''}.${tail}`;
  }
  if (verb === 'holds') return `Part ${n} is on hold: ${holdWords(body)}.${tail}`;
  if (verb === 'starts on') {
    const seat = /^\S+/.exec(body)?.[0] || 'a run slot';
    if (/will stop at the usage limit/.test(body)) {
      const why = /no clean start within the wait caps/.test(body) ? 'No run slot that can finish it in one go is free soon enough' : 'No run slot can finish it in one go';
      return `Part ${n} starts on ${seat}. ${why}, so ${stopWords(body)}.${tail}`;
    }
    return `Part ${n} starts on ${seat}${/\bwait cap\b/.test(body) ? ' (it has waited as long as a part may)' : ''}${/\bfinishes\b/.test(body) ? ` and ${finishWords(body)}` : ''}.${tail}`;
  }
  // waits; a line that names no finish (an older 'fresh window' line) says nothing about it
  const w = /^(\?|\d+) min for (the limit reset|\S+)(?=[\s(:]|$)/.exec(body);
  if (!w) return `Part ${n} waits: ${holdWords(body)}.${tail}`;
  const mins = w[1] === '?' ? 'a while' : `about ${minText(w[1])}`;
  const then = /will stop at the usage limit/.test(body) ? `, then starts, but ${stopWords(body)}` : /\bfinishes\b/.test(body) ? `, then ${finishWords(body)}` : '';
  if (w[2] === 'the limit reset') return `Part ${n} waits ${mins} for the usage limit to reset${then}.${tail}`;
  return `Part ${n} waits ${mins} for ${w[2]} to finish its current work${then}.${tail}`;
}

// ---------- Health ----------
export const CHECKIN = 'Server check-in';
/** 173 -> '173 ms', 2300 -> '2.3 s' */
export const lagText = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${Math.round(ms / 100) / 10} s`);
/** The HQ server card's line: 'Server delay 173 ms (slowest 1 in 100)' (the loop's p99). */
export const lagLine = (ms) => `Server delay ${lagText(ms)} (slowest 1 in 100)`;
export const LAG_LABEL = 'Server delay, slowest 1 in 100';
export const LAG_SERIES = 'Server delay';
export const MEMORY_KIND_LABEL = 'Memory by kind';
export const MEMORY_KIND_COLUMN = 'Kind';
export const MEMORY_NOTE = 'GB of memory in use · each line on its own scale from 0, at least 1 GB';
export const KERNEL_LABEL = 'Windows itself, not traced to an app';
export const CODE_NOW = 'Older code (a restart picks up the newer one)';
export const CODE_NEXT = 'The newest code';

// ---------- Needs you and the ops list ----------
export const IF_NO_ANSWER = 'If you do not answer';

// tools/lib/pause-wait.mjs lineFor: 'Part 2 of <task title> waits on 1 paused part: lift it or cancel the task'
const PAUSE_WAIT_RE = /^Part \d+ of (.+?) waits on (\d+) paused parts?: lift (?:it|them) or cancel the task$/;
/**
 * A pause-wait card's line: '<task>: waits on a part the safety guard paused. Lift the pause to go on, or cancel the
 * task.' The task's 'Task AB1' heading goes; a line in any other shape is returned as it came.
 */
export function pauseWaitTitle(line) {
  const t = oneLine(line);
  const m = PAUSE_WAIT_RE.exec(t);
  if (!m) return t;
  const task = m[1].replace(/^Task\s+[A-Z][A-Z0-9-]*\d[A-Z0-9-]*\s*[:.-]?\s*/, '').replace(/^Task\s+[A-Z][A-Z0-9-]+\s*$/, '').trim();
  const n = Number(m[2]);
  const what = n === 1 ? 'a part the safety guard paused' : `${n} parts the safety guard paused`;
  return `${task ? `${task}: waits` : 'A task waits'} on ${what}. Lift the pause to go on, or cancel the task.`;
}

// HQ's own lines on the ops list, flags and guard-pause
// stall rows, as the line has them (tools/lib/needs-you-plain.mjs cardLine: the route and task ids cut, the task named)
// or as HQ wrote them:
//   a regressed line   '<IMP id> <title> regressed: <metric> <value> against the baseline
//                                             <baseline> (target <target>)'
//   tools/lib/revise-limit.mjs                'fix <id> of HQ task <id> part <n> still REVISE after its last round'
//                                             ('Fix of a part of "<title>" still REVISE ...'), 'rescue unit <id> of merge
//                                             queue item <mq id> still REVISE after its last round' and 'HQ task <id> part
//                                             <n> ended revise-limit with no fix item' ('A part of "<title>" ended ...')
//   a guard pause       'Guard paused: <seat> paused (<rule>)', 'Billing hard stop: <seat> paused
//                                             (<rule>)'
//   a paused seat     'Seat <seat> is paused by the guard (<rule>); billing and money pauses never
//                                             auto-unpause, main unpauses it after checking (POST ...).', 'Part <n> of <task>
//                                             paused under <rule>; ... main re-queues it after checking (POST ...).', 'Part <n>
//                                             of <task> paused by the guard twice within 30 minutes (<rule>); it stays paused
//                                             until main re-queues it (POST ...).'
// the path cut takes the ')' and '; ' after a rule with a path, and its tidy step cuts an empty ''.
const REGRESSED_RE = /^(?:IMP-\d+\s+)?(.+?) regressed: (.+?) against the baseline (.+?) \(target (.+)\)\.?$/;
// the value fmtValue ends the metric with: '222.7 min', '44.7%', '956.2 seat-min', '5'
const METRIC_VALUE_RE = /^(.*\S)\s+(-?\d[\d.,]*(?:\s?%|\s+[a-z]+(?:-[a-z]+)*)?)$/;
// a baseline or target that opens with a word ('About 835 seat-min', 'Under 40 each') reads on in lower case; the
// baseline's own note ('(nightly)', '(n=22)', '') stays in the flag's detail
const lowWord = (s) => s.replace(/^(About|Around|Under|Over|Below|Above|At least|At most|Up to|Less than|More than)\b/, (w) => w.toLowerCase());
const baseWords = (s) => lowWord(s.replace(/\s*\([^()]*\)$/, '')) || s;
const STILL_REVISE_RE = /^(fix|rescue unit)(?:\s+\d{8}-\d{4}-[0-9a-z]{4})?\s+of\s+(.+?)\s+still REVISE after its last round\.?$/i;
const NO_FIX_RE = /^(.+?)\s+ended revise-limit with no fix item\.?$/i;
const GUARD_FLAG_RE = /^(Guard paused|Billing hard stop): (\S+) paused(?: \(([^)]*)\)?)?\.?$/i;
const ROUTE_TAIL = String.raw`(?: \([^)]*\))?\.`;   // HQ's '(POST /api/v2/guard/unpause)' before the full stop, if left it
const SEAT_PAUSE_RE = new RegExp(String.raw`^Seat (\S+) is paused by the guard(?: \(([^)]*?)\)?)?;?\s*billing and money pauses never auto-unpause, main unpauses it after checking${ROUTE_TAIL}$`, 'i');
const PART_MONEY_RE = new RegExp(String.raw`^(.*?)\s*paused under (.+?);?\s*billing and money pauses never auto-unpause, main re-queues it after checking${ROUTE_TAIL}$`, 'i');
const PART_TWICE_RE = new RegExp(String.raw`^(.*?)\s*paused by the guard twice within 30 minutes(?: \(([^)]*?)\)?)?;?\s*it stays paused until main re-queues it${ROUTE_TAIL}$`, 'i');
// MONEY: a billing or money pause never lifts by itself
const MONEY_RULE_RE = /^(?:billing|money)(?::|$)/i;
const STILL_WANTS = 'the critic still wants changes after the last round';
const capFirst = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s);
// what the line names: 'a part of "<title>"' as the Needs you list names it; HQ's raw 'HQ task <id> part <n>' or 'Part <n> of <id>', and
// its 'A part of' for a task it could not name, read 'a part'
function partWords(what) {
  const t = oneLine(what).replace(/\s+of$/i, '');
  return /^a part(?: of ".+")?$/i.test(t) ? `a${t.slice(1)}` : !t || /\d{8}-\d{4}-[0-9a-z]{4}/i.test(t) || /^part \d+\b/i.test(t) ? 'a part' : t;
}
// what the guard stopped, after the head: ': tried to open a site not on its list'; '' with no rule
const pauseWords = (rule) => { const w = guardWords(rule); return w ? `: ${w}` : ''; };
/**
 * HQ's line on the ops list in plain words: 'IMP-001 Sync takes under a minute regressed: sync minutes 12.0 min against
 * the baseline 2.0 min (nightly) (target 1 min or less)' -> 'Sync takes under a minute got worse: sync minutes
 * now 12.0 min, was 2.0 min at the start; goal 1 min or less.'; 'Fix of a part of "<title>"
 * still REVISE after its last round' -> 'The fix for a part of "<title>": the critic still wants changes after the last
 * round.'; 'Guard paused: worker-18 paused (reach:read)' -> 'Safety pause on worker-18: tried to open a site not
 * on its list'; 'Seat worker-18 is paused by the guard (reach:read); billing and money pauses never auto-unpause, main
 * unpauses it after checking.' -> 'Safety pause on worker-18: tried to open a site not on its list. The lead checks it,
 * then lifts the pause.' A line in any other shape is returned as it came.
 */
export function opsTitle(line) {
  const t = oneLine(line);
  let m;
  if ((m = REGRESSED_RE.exec(t))) {
    const v = METRIC_VALUE_RE.exec(m[2]);
    return `${m[1]} got worse: ${v ? `${v[1]} now ${v[2]}` : `now ${m[2]}`}, was ${baseWords(m[3])} at the start; goal ${lowWord(m[4])}.`;
  }
  if ((m = STILL_REVISE_RE.exec(t))) {
    return m[1].toLowerCase() === 'fix' ? `The fix for ${partWords(m[2])}: ${STILL_WANTS}.` : `The rescue try for work held in the merge queue: ${STILL_WANTS}.`;
  }
  if ((m = NO_FIX_RE.exec(t))) return `${capFirst(partWords(m[1]))}: ${STILL_WANTS}, and Partwise could not make a fix.`;
  if ((m = GUARD_FLAG_RE.exec(t))) return `${/^billing/i.test(m[1]) ? 'Billing hard stop' : 'Safety pause'} on ${m[2]}${pauseWords(m[3])}`;
  if ((m = SEAT_PAUSE_RE.exec(t))) {
    const money = MONEY_RULE_RE.test(m[2] || '');
    return `${money ? 'Billing hard stop' : 'Safety pause'} on ${m[1]}${pauseWords(m[2])}. ${money ? 'It never lifts by itself; the lead' : 'The lead'} checks it, then lifts the pause.`;
  }
  if ((m = PART_MONEY_RE.exec(t))) return `${capFirst(partWords(m[1]))} is on a billing hard stop${pauseWords(m[2])}. It never lifts by itself; the lead checks it, then starts it again.`;
  if ((m = PART_TWICE_RE.exec(t))) return `${capFirst(partWords(m[1]))} was paused twice in 30 minutes${pauseWords(m[2])}. It stays paused until the lead starts it again.`;
  return t;
}

// ---------- Night run and Modes ----------
export const FABLE_CAP_LABEL = 'Fable use per night';
export const FABLE_CAP_UNIT = "of each run slot's weekly Fable limit";
/** 80 -> "up to 80% of each run slot's weekly Fable limit" */
export const capText = (pct) => `up to ${pct}% ${FABLE_CAP_UNIT}`;
/** The night so far: { pct: 19, seat: 'worker-14' } -> 'the most any run slot used so far is 19% (worker-14)'. */
export const capSoFar = (f) => (!f ? '' : f.pct > 0 ? `the most any run slot used so far is ${f.pct}%${f.seat ? ` (${f.seat})` : ''}` : 'no run slot has used any so far');
/** Modes: 9, 12 -> '9 of 12 run slots use these settings' */
export const seatsUsing = (n, m) => `${n} of ${m} run slots use these settings`;
