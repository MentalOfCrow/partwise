// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// A task's report run (dispatch.mjs startSummary, role report) has no tools (--tools ''), yet a report run can write
// tool calls as text: git log, merge-base and Glob calls checking whether the task's branches landed, which a
// report is asked to say, when the prompt does not say what landed. No result comes back to a call written as text, so
// the run writes more of them until Claude Code's output cap, then the report: many times the tokens of a normal
// report run. This module holds the report run's rules; dispatch.mjs and runner.mjs hook in:
//   TOOL_CALL_TAG, toolCallText(text)   true when a line
//                                       outside a fenced code block opens or closes an invoke or function_calls tag (a
//                                       namespace prefix allowed, up to 3 spaces in); onSummaryDone takes such a text as
//                                       no report (one retry, then the mechanical report)
//   toolTextWatch                     the same rule over streamed text: push(delta) -> null, or { line } at the first
//                                       such line (a line still being written counts once its tag name is followed by a
//                                       space, > or /); reset at each new text block. runner.mjs runWorker's
//                                       stopOnToolText stops a run there
//   landingFacts(task, parts, { items, now, zone })   the prompt block "What landed": per part with a branch, landed (the
//                                       part's landed record, which the merge queue writes when it lands the branch, or a
//                                       landed queue item) or the state of its newest merge-queue item with the reason;
//                                       a part with no branch in a few words. items: the merge queue's items (any task;
//                                       only this task's count). '' for no parts. Its times are local time (the
//                                       user's zone, local-time.mjs) with the zone's short name or 'local'; zone
//                                       overrides the zone (tests). Pure
//   NO_TOOLS_LINE, NO_TOOLS_SYSTEM      the no-tools rule of the report prompt and of its system prompt
//   stoppedNote(n)                      the retry's line after n stopped report runs ('' for 0)
//   replayRun(events)                   one recorded run (its out.jsonl lines from its hq start line to its end line,
//                                       parsed) through the stop as runner.mjs makes it: { recorded, stopped, after,
//                                       line, chars, think, lastOut, prompt, followup }. Pure
import { localParts, zoneLabel } from './local-time.mjs';

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { s = oneLine(s); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };

// ---------- tool calls written as text ----------
export const TOOL_CALL_TAG = /^ {0,3}<\/?(?:[A-Za-z][\w.-]*:)?(?:invoke|function_calls)(?=[\s>/]|$)/;
// a line still being written: its tag name must be followed by a space, > or /, so "<invoked" is never taken for "<invoke"
const OPEN_TAG = /^ {0,3}<\/?(?:[A-Za-z][\w.-]*:)?(?:invoke|function_calls)(?=[\s>/])/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// one line through the fence rule: true when it is markup; state.fence is the open fence ('' for none)
function stepLine(state, line) {
  const f = FENCE.exec(line);
  if (state.fence) { if (f && f[1][0] === state.fence[0] && f[1].length >= state.fence.length && !f[2].trim()) state.fence = ''; return false; }
  if (f && !(f[1][0] === '`' && f[2].includes('`'))) { state.fence = f[1]; return false; }   // a backtick info string has no backtick (CommonMark)
  return TOOL_CALL_TAG.test(line);
}
export function toolCallText(text) {
  const state = { fence: '' };
  for (const line of String(text || '').split(/\r?\n/)) if (stepLine(state, line)) return true;
  return false;
}
// A runaway, not a slip: a report run that writes a call or two as text and then its report keeps each text block short,
// while one that runs to the output cap writes one block of calls far longer than any report needs. A run that writes a
// call or two and then its report costs about what a clean one does (its tokens are thinking); stopping it would only buy
// a second prompt and a second round of thinking. So the stop waits until the block holding the call passes RUNAWAY_CHARS.
export const RUNAWAY_CHARS = 16000;
export function toolTextWatch({ maxChars = RUNAWAY_CHARS } = {}) {
  let state = { fence: '' }, rest = '', chars = 0, first = null, hit = null;
  return {
    reset() { state = { fence: '' }; rest = ''; chars = 0; first = null; },   // a new text block
    push(delta) {
      if (hit) return hit;
      const d = String(delta ?? '');
      chars += d.length;
      if (!first) {
        rest += d;
        let i;
        while (!first && (i = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, i).replace(/\r$/, '');
          rest = rest.slice(i + 1);
          if (stepLine(state, line)) first = clip(line, 200);
        }
        if (!first && !state.fence && OPEN_TAG.test(rest)) first = clip(rest, 200);
        if (first) rest = '';
      }
      if (first && chars > maxChars) hit = { line: first, chars };
      return hit;
    },
    get first() { return first; },
    get hit() { return hit; },
  };
}

// ---------- the report prompt ----------
export const NO_TOOLS_LINE = 'This run has no tools: no git, no file reads, no commands. Partwise already read what landed (the "What landed" list at the end) and every part\'s report is below. Never write a tool call, a command to run or an invoke tag: Partwise stops a report run as soon as it starts one. Where a fact is not here, say it was not checked.';
export const NO_TOOLS_SYSTEM = '- This run has no tools. Write only the report, from the prompt alone: a tool call written as text (an invoke or function_calls tag) stops the run.';
export const stoppedNote = (n) => (n > 0 ? `Partwise stopped the last report run on this task because it began writing a tool call as text${n > 1 ? ` (${n} runs so far)` : ''}. Write the report itself this time, from what is below.` : '');
const STATE_WORDS = Object.freeze({ queued: 'queued', 'waiting-critic': 'waiting for its critic', checking: 'being checked', trial: 'in its trial run of the suites', landing: 'landing now', bounced: 'bounced back for a fix', held: 'held', failed: 'failed', dropped: 'dropped' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');
// a landing's time in local time (the user's zone, local-time.mjs), labelled with the zone's short name or 'local':
// 'HH:MM <zone>' on now's local day, else 'D Mon HH:MM <zone>'
function when(ms, now, zone) {
  const a = localParts(ms, { zone }), b = localParts(now, { zone });
  const hm = `${pad2(a.h)}:${pad2(a.mi)} ${zoneLabel(ms, { zone })}`;
  return a.y === b.y && a.mo === b.mo && a.d === b.d ? hm : `${a.d} ${MONTHS[a.mo - 1]} ${hm}`;
}
const timeOf = (x) => { const t = Date.parse(x?.landedAt || x?.updated || x?.enqueuedAt || ''); return Number.isFinite(t) ? t : 0; };
export function landingFacts(task, parts, { items = [], now = Date.now(), zone } = {}) {
  const list = (Array.isArray(parts) ? parts : []).filter((p) => p && Number.isInteger(p.n));
  if (!list.length) return '';
  const mine = (Array.isArray(items) ? items : []).filter((x) => x && typeof x === 'object' && x.task === task?.id);
  const night = mine.filter((x) => String(x.branch || '').startsWith('night/')).sort((a, b) => timeOf(b) - timeOf(a))[0] || null;
  const lines = list.map((p) => {
    if (!p.branch) return `- Part ${p.n}: no branch, so nothing to land.`;
    const head = `- Part ${p.n} (branch ${p.branch})`;
    const landedAt = Date.parse(p.landed?.at || '');
    if (Number.isFinite(landedAt)) return `${head}: landed on main at ${when(landedAt, now, zone)}.`;
    const it = mine.filter((x) => x.branch === p.branch).sort((a, b) => timeOf(b) - timeOf(a))[0] || null;
    const x = it || night;
    if (!x) return `${head}: not landed by Partwise; its merge queue has no item for this branch.`;
    const via = x === night ? ` with ${x.branch}` : '';
    if (x.state === 'landed') return `${head}: landed on ${x.target || 'main'}${via} at ${when(timeOf(x) || now, now, zone)}${x.reason ? ` (${clip(x.reason, 160)})` : ''}.`;
    return `${head}: not landed yet; its merge-queue item${via} is ${STATE_WORDS[x.state] || clip(x.state, 30) || 'in an unknown state'}${x.reason ? `: ${clip(x.reason, 200)}` : ''}.`;
  });
  return [`What landed (Partwise read its merge queue at ${when(now, now, zone)}; this run has no git, so use these facts):`, ...lines].join('\n');
}

// ---------- replay: recorded report runs through the stop ----------
// The stop as runner.mjs makes it: a text block streams through toolTextWatch in chunks of CHUNK characters; once the
// block holding a call passes RUNAWAY_CHARS the run ends. What it cost by then (stoppedTokens, the runner's count too):
// each message's input, cache writes and output (its message_start usage), the thinking the run estimated so far
// (thinking_tokens events) and the text it streamed, at MARKUP_CHARS_PER_TOKEN: text of tool calls runs about 2
// characters a token, where prose
// is about 4 (REPORT_CHARS_PER_TOKEN: a report's text, for the estimate of a retry that writes one).
export const CHUNK = 64;
export const MARKUP_CHARS_PER_TOKEN = 2;
export const REPORT_CHARS_PER_TOKEN = 4;
export const stoppedTokens = ({ input = 0, cacheWrite = 0, output = 0, think = 0, chars = 0 } = {}) => input + cacheWrite + output + think + Math.ceil(chars / MARKUP_CHARS_PER_TOKEN);   // output: the message starts' own output counts, as runner.mjs sums them
export function replayRun(events) {
  const msgs = new Map(), all = new Map();   // msgs: the messages up to the stop (what the stopped run cost); all: every message (what it recorded)
  let think = 0, thinkAll = 0, chars = 0, stopped = false, line = null, result = null, prompt = null, tools = null;
  const w = toolTextWatch();
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'system' && e.subtype === 'init') tools = Array.isArray(e.tools) ? e.tools.length : 0;
    if (e.type === 'result') result = e;
    if (e.type === 'system' && e.subtype === 'thinking_tokens') thinkAll += Number(e.estimated_tokens_delta) || 0;
    if (e.type === 'assistant' && e.message?.id && e.message.usage && !all.has(e.message.id)) all.set(e.message.id, e.message.usage);
    if (stopped) continue;
    if (e.type === 'system' && e.subtype === 'thinking_tokens') think += Number(e.estimated_tokens_delta) || 0;
    if (e.type !== 'assistant' || !e.message) continue;
    const m = e.message;
    if (m.id && m.usage && !msgs.has(m.id)) { msgs.set(m.id, m.usage); if (prompt === null) prompt = (m.usage.input_tokens || 0) + (m.usage.cache_creation_input_tokens || 0); }
    for (const c of m.content || []) {
      if (c.type !== 'text') continue;
      w.reset();
      const text = String(c.text || '');
      for (let i = 0; i < text.length && !stopped; i += CHUNK) {
        const piece = text.slice(i, i + CHUNK);
        chars += piece.length;
        const hit = w.push(piece);
        if (hit) { stopped = true; line = hit.line; }
      }
      if (stopped) break;
    }
  }
  const u = result?.usage || null;
  const sumOf = (map, k) => [...map.values()].reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const sumMsgs = (k) => sumOf(msgs, k);
  // as runner.mjs finish records it: the result's usage, else (a run stopped from outside) the sum of its messages' usage
  const recorded = u ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0) : sumOf(all, 'input_tokens') + sumOf(all, 'cache_creation_input_tokens') + sumOf(all, 'output_tokens');
  // the same run without the calls written as text: all its thinking and the report it ended with (the result's text)
  const thinking = Number(u?.output_tokens_details?.thinking_tokens);
  const lastOut = (Number.isFinite(thinking) ? thinking : thinkAll) + Math.ceil(String(result?.result || '').length / REPORT_CHARS_PER_TOKEN);
  const after = stopped ? stoppedTokens({ input: sumMsgs('input_tokens'), cacheWrite: sumMsgs('cache_creation_input_tokens'), output: sumMsgs('output_tokens'), think, chars }) : recorded;
  // a run that ended on its own is still no report when dispatch.mjs onSummaryDone says so (an error, no text, or calls
  // written as text in its last text): today's one retry, then the mechanical report
  const failed = !!result && (!!result.is_error || result.subtype !== 'success' || !String(result.result || '').trim() || toolCallText(result.result));
  return { recorded, stopped, after, line, chars, think, lastOut, prompt: prompt ?? 0, followup: (tools ?? 0) > 0, ended: !!result, failed };
}
// The runs of one stream file: [{ start, events }], each from its hq start line to the next start (an end line closes it)
export function runsOfStream(text) {
  const runs = [];
  let cur = null;
  for (const l of String(text || '').split('\n')) {
    if (!l.trim()) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e?.type === 'hq') { if (e.event === 'start') { cur = { start: Date.parse(e.time) || null, events: [] }; runs.push(cur); } else if (e.event === 'end') cur = null; continue; }
    if (cur) cur.events.push(e);
  }
  return runs;
}
// One task's report runs replayed: the dispatcher's path with the stop. A run that ended with no result and no stop (HQ
// stopped it: a restart, a pause) is kept as recorded and the next one is its rerun; so is one that ended as no report
// (failed: the retry, then the mechanical report). A stopped run counts one error: the first error's retry is the
// next recorded run (it was retried then too), else an estimate both ways; the second error ends the report runs (the
// mechanical report costs nothing). A follow-up run (it has tools) is kept as recorded.
export function replayTask(runs) {
  const rows = runs.map((r) => ({ start: r.start, ...replayRun(r.events) }));
  let errors = 0, afterReport = 0, afterStopped = 0, done = false, stops = 0;
  const notes = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.followup) { afterReport += r.recorded; afterStopped += r.recorded; continue; }
    if (done) { notes.push(`run ${i + 1} no longer runs`); continue; }
    if (!r.stopped) {
      afterReport += r.recorded; afterStopped += r.recorded;
      if (r.ended && r.failed && ++errors >= 2) done = true;
      else if (r.ended && !r.failed) done = true;
      continue;
    }
    stops++; errors++;
    afterReport += r.after; afterStopped += r.after;
    if (errors >= 2) { done = true; notes.push(`run ${i + 1} stopped again: the mechanical report`); continue; }
    const next = rows.slice(i + 1).find((x) => !x.followup);
    if (next) continue;   // the recorded retry replays next
    afterReport += r.prompt + r.lastOut;   // the retry writes the report: its prompt again and the report the run ended with
    afterStopped += r.after;               // the retry is stopped at the same point: then the mechanical report
    notes.push(`run ${i + 1} stopped; its retry estimated (${r.prompt + r.lastOut} if it writes the report, ${r.after} if it is stopped too)`);
    done = true;
  }
  const recorded = rows.reduce((a, r) => a + r.recorded, 0);
  return { runs: rows, recorded, stops, afterReport, afterStopped, after: Math.max(afterReport, afterStopped), notes };
}
