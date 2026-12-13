// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Critic run summary. A critic that has to check a "never do this" line of its part's request, with a prompt that gives
// the worker's report and the diff but nothing on what the worker's runs did, may type a scan script with a pattern list
// into a Bash heredoc, which the guard may pause until main lifts it. So HQ code builds a
// short summary of the part's work runs and tools/lib/dispatch.mjs criticPrompt carries it, in every critic class, right
// before the verdict line, with one rule line beside it: check a "never do this" line against this summary and the diff,
// write and run no scan of a run stream, and call a claim they do not settle "not verified" in the notes. A part with
// nothing to summarize gets one line with the words "no run summary" instead, and its prompt is otherwise unchanged.
// Sources, each read once per critic start through one descriptor and a byte cap (never a whole-file read):
//   - the run stream tasks/<id>/parts/<n>/out.jsonl, which runner.mjs appends to on every run of the
//     part: each run opens with an hq start line ({ type: 'hq', event: 'start', time, seat }) and then the CLI's system
//     init event; a tool call is an assistant message content item { type: 'tool_use', id, name, input }. Only its last
//     STREAM_CAP_BYTES are read, so the latest runs are whole; past the cap the summary says "summary cut at <n> MB", a
//     run that started before the read window says its calls are not counted, and the run the window starts inside
//     counts only its calls after the cut. A line is parsed only when it holds the "tool_use", "init" or "start" substring.
//   - comms/violations.jsonl of the HQ folder, the guard's block rows { time, seat, task, part, role, rule, tool, head,
//     action, cmd, cwd, worktree, outputs }: only its last GUARD_TAIL_BYTES. A row counts when its task and part are this
//     part's and its role is one a work run carries (work, or steward for a merge part: dispatch.mjs startWork); a line is
//     parsed only when it holds the task id. A run older than the first row read says older guard rows were not read.
// The runs are part.attempts entries of kind 'work' (seat, round, started), in order. A stream segment (an hq start line,
// or an init event in a stream without them, to the next one) goes to its run by order when the whole stream was read and
// the numbers agree, else by time (the last run started by the segment's start line, 1 s slack), else by order (from the
// end of a cut window). A guard row goes to the last run started at or before its time: the run's window is its start to
// the next run's start.
// Every line holds fixed words, a seat name, a round, counts, tool names (Bash, PowerShell, WebFetch, WebSearch and any
// mcp__ tool, by name), guard rule labels and actions, each name checked against a plain pattern: never a command, a
// head, a tool input or a path. Every line also goes through the shared redactor (tools/lib/redact.mjs).
// The block (its header, the cut line, one line per run) is at most MAX_LINES lines, so under 12 with the rule line: past
// that the latest runs keep their own lines and the older ones are added up in one line.
//   buildRunSummary({ task, part, env, stream, violations, cap, guardTail, maxLines })
//       -> { ok: true, lines, runs, cut } or { ok: false, why, lines: [noSummaryLine(why)] }; never throws. env is the HQ
//       folder: stream defaults to <env>\tasks\<id>\parts\<n>\out.jsonl and violations to <env>\comms\violations.jsonl.
//       No summary for: no work attempt, a missing or unreadable stream or guard log, a whole stream with no run in it,
//       or any error.
//   criticLines(opts)          the critic prompt's lines from buildRunSummary(opts): the block plus RUN_SUMMARY_RULE, or
//                              the one no-summary line; never throws
//   noSummaryLine(why)         that line: NO_RUN_SUMMARY, why in plain words, and the same no-scan rule
//   RUN_SUMMARY_HEADER         the block's first line
//   RUN_SUMMARY_RULE           the rule line beside the block
//   NO_RUN_SUMMARY             'no run summary'
//   STREAM_CAP_BYTES (4 MB), GUARD_TAIL_BYTES (1 MB), MAX_LINES (10)
//   COUNTED_TOOLS              ['Bash', 'PowerShell', 'WebFetch', 'WebSearch'] (plus any mcp__ tool by its name)
//   mbText(bytes)              the MB figure the cut line gives (4194304 -> '4')
import fs from 'node:fs';
import path from 'node:path';
import { redactor } from './redact.mjs';

export const STREAM_CAP_BYTES = 4 * 1024 * 1024;
export const GUARD_TAIL_BYTES = 1024 * 1024;
export const MAX_LINES = 10;
export const NO_RUN_SUMMARY = 'no run summary';
export const RUN_SUMMARY_RULE = 'Run summary rule: check a "never do this" line of the request against this run summary and the diff; write and run no scan of a run stream (no script, pattern list or search over a run log); a claim the summary and the diff do not settle is "not verified": say so in your notes.';
const NO_SCAN = 'Write and run no scan of a run stream; a claim the report and the diff do not settle is "not verified": say so in your notes.';
export const noSummaryLine = (why) => `Run summary: ${NO_RUN_SUMMARY} for this part (${why || 'nothing to summarize'}). ${NO_SCAN}`;
export const RUN_SUMMARY_HEADER = 'Run summary of this part\'s work runs (made by Partwise code from its run stream and the guard log, not by a seat; tool names, rule labels and counts only):';
const HEADER = RUN_SUMMARY_HEADER;

const MB = 1024 * 1024;
const SLACK_MS = 1000;   // a run's hq start line is written as its attempt starts (dispatch.mjs startWork, runner.mjs)
const WORK_ROLES = new Set(['work', 'steward']);
export const COUNTED_TOOLS = Object.freeze(['Bash', 'PowerShell', 'WebFetch', 'WebSearch']);
const MCP_RE = /^mcp__[A-Za-z0-9_.-]{1,96}$/;
const RULE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63}$/;
const ACTION_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SEAT_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;
const MAX_TOOLS = 8, MAX_GROUPS = 6;

export const mbText = (b) => { const m = Math.max(0, Number(b) || 0) / MB; return String(m >= 1 ? Math.round(m * 10) / 10 : Math.round(m * 1000) / 1000); };
const toolOf = (v) => (typeof v === 'string' && (COUNTED_TOOLS.includes(v) || MCP_RE.test(v)) ? v : null);
const ruleOf = (v) => (typeof v === 'string' && RULE_RE.test(v) ? v : 'other-rule');
const actionOf = (v) => (typeof v === 'string' && ACTION_RE.test(v) ? v : 'other-action');
const toolRank = (n) => { const i = COUNTED_TOOLS.indexOf(n); return i >= 0 ? i : COUNTED_TOOLS.length; };
const parse = (line) => { try { const v = JSON.parse(line); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const msOf = (s) => (typeof s === 'string' ? Date.parse(s) : NaN);
const add = (m, k, n = 1) => m.set(k, (m.get(k) || 0) + n);

// The last `bytes` bytes of a file (all of it when smaller) through one descriptor: { text, size, cut }. A cut window
// drops its first, partial line. Throws as fs does, and for anything that is not a file (Windows opens a folder).
function readTail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOTFILE' });
    const size = st.size, start = Math.max(0, size - Math.max(0, bytes));
    const buf = Buffer.allocUnsafe(size - start);
    let got = 0;
    while (got < buf.length) { const k = fs.readSync(fd, buf, got, buf.length - got, start + got); if (k <= 0) break; got += k; }
    let text = buf.toString('utf8', 0, got);
    if (start > 0) { const i = text.indexOf('\n'); text = i >= 0 ? text.slice(i + 1) : ''; }
    return { text, size, cut: start > 0 };
  } finally { try { fs.closeSync(fd); } catch {} }
}
function* linesOf(text) {
  for (let i = 0; i < text.length;) {
    let j = text.indexOf('\n', i);
    if (j < 0) j = text.length;
    const line = text.slice(i, j).trim();
    i = j + 1;
    if (line) yield line;
  }
}

// The run segments of a stream window: [{ time, calls }] in order, plus lead: the calls a cut window holds before its
// first segment (the run it starts inside)
function segmentsOf(text, cut) {
  const segs = [], lead = new Map();
  let cur = null, sawHq = false;
  const open = (time) => { cur = { time, init: false, calls: new Map(), ids: new Set() }; segs.push(cur); };
  for (const line of linesOf(text)) {
    if (!line.includes('"tool_use"') && !line.includes('"init"') && !line.includes('"start"')) continue;
    const ev = parse(line);
    if (!ev) continue;
    if (ev.type === 'hq') { if (ev.event === 'start') { sawHq = true; open(msOf(ev.time)); } continue; }
    if (ev.type === 'system' && ev.subtype === 'init') { if (!cur || (cur.init && !sawHq)) open(NaN); cur.init = true; continue; }
    if (ev.type !== 'assistant') continue;
    if (!cur && !cut) open(NaN);
    for (const c of Array.isArray(ev.message?.content) ? ev.message.content : []) {
      const name = c?.type === 'tool_use' ? toolOf(c.name) : null;
      if (!name) continue;
      if (cur) { if (typeof c.id === 'string' && c.id) { if (cur.ids.has(c.id)) continue; cur.ids.add(c.id); } add(cur.calls, name); }
      else add(lead, name);
    }
  }
  return { segs, lead };
}

// The guard rows of this part's work runs in the guard log's tail: { rows: [{ t, key }], cut, from } (from: the time of
// the first row read when the tail is cut, NaN otherwise)
function guardRowsOf(file, bytes, id, n) {
  const { text, cut } = readTail(file, bytes);
  const rows = [];
  let from = NaN;
  for (const line of linesOf(text)) {
    if (cut && !Number.isFinite(from)) { const r = parse(line); if (r) from = msOf(r.time); }
    if (!line.includes(id)) continue;
    const r = parse(line);
    if (!r || r.task !== id || String(r.part) !== String(n) || !WORK_ROLES.has(r.role)) continue;
    rows.push({ t: msOf(r.time), key: `${ruleOf(r.rule)} ${actionOf(r.action)}` });
  }
  return { rows, cut, from };
}

// the index of the last run started at or before t (0 when none)
function runAt(runs, t) {
  let k = 0;
  for (let i = 0; i < runs.length; i++) if (Number.isFinite(runs[i].t0) && runs[i].t0 <= t) k = i;
  return k;
}
function matchSegments(runs, segs, cut) {
  const by = runs.map(() => []);
  if (!cut && segs.length === runs.length) segs.forEach((s, i) => by[i].push(s));
  else if (segs.length && segs.every((s) => Number.isFinite(s.time)) && runs.some((r) => Number.isFinite(r.t0))) for (const s of segs) by[runAt(runs, s.time + SLACK_MS)].push(s);
  else if (cut) segs.forEach((s, i) => by[Math.max(0, runs.length - segs.length + i)].push(s));
  else segs.forEach((s, i) => by[Math.min(runs.length - 1, i)].push(s));
  return by;
}

const toolList = (m) => {
  const names = [...m.keys()].sort((a, b) => toolRank(a) - toolRank(b) || a.localeCompare(b));
  const out = names.slice(0, MAX_TOOLS).map((x) => `${x} ${m.get(x)}`);
  const rest = names.slice(MAX_TOOLS);
  if (rest.length) out.push(`${rest.length} more tools ${rest.reduce((a, x) => a + m.get(x), 0)}`);
  return out.join(', ') || 'none';
};
const guardText = (m, old) => {
  const n = [...m.values()].reduce((a, x) => a + x, 0);
  const groups = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const body = n ? `${n} (${groups.slice(0, MAX_GROUPS).map(([k, c]) => `${k} ${c}`).join(', ')}${groups.length > MAX_GROUPS ? `, ${groups.length - MAX_GROUPS} more` : ''})` : 'none';
  return old ? `${body} (older guard rows not read)` : body;
};
const CALLS = { before: () => 'not counted (before the cut)', missing: () => 'not in the run stream', partial: (r) => `${toolList(r.calls)} (counted from the cut on)`, full: (r) => toolList(r.calls) };
const callsText = (r) => CALLS[r.status](r);
const runLine = (r) => `- Run ${r.k} (${[r.round != null ? `round ${r.round}` : '', r.seat || ''].filter(Boolean).join(', ') || 'seat not known'}): guard blocks: ${guardText(r.guard, r.old)}; shell and network calls: ${callsText(r)}.`;
function foldLine(rs) {
  const guard = new Map(), calls = new Map();
  for (const r of rs) { for (const [k, c] of r.guard) add(guard, k, c); for (const [k, c] of r.calls) add(calls, k, c); }
  const some = rs.some((r) => r.status !== 'full');
  return `- Runs 1 to ${rs.at(-1).k} (older, added up): guard blocks: ${guardText(guard, rs.some((r) => r.old))}; shell and network calls: ${toolList(calls)}${some ? ' (not every run counted)' : ''}.`;
}

const none = (why) => ({ ok: false, why, lines: [noSummaryLine(why)] });
const readWhy = (e, what) => (e?.code === 'ENOENT' ? `no ${what}` : `the ${what} could not be read`);

const sizeOr = (v, dflt) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt);
export function buildRunSummary(opts = {}) {
  try {
    const { task = null, part = null, env = null, stream = null, violations = null } = opts || {};
    const cap = sizeOr(opts?.cap, STREAM_CAP_BYTES), guardTail = sizeOr(opts?.guardTail, GUARD_TAIL_BYTES), maxLines = sizeOr(opts?.maxLines, MAX_LINES);
    const id = typeof task?.id === 'string' ? task.id : '', n = part?.n;
    if (!id || n == null) return none('no part to summarize');
    const work = (Array.isArray(part.attempts) ? part.attempts : []).filter((a) => a && a.kind === 'work');
    if (!work.length) return none('no work run recorded');
    const streamFile = stream || (env ? path.join(env, 'tasks', id, 'parts', String(n), 'out.jsonl') : null);
    const guardFile = violations || (env ? path.join(env, 'comms', 'violations.jsonl') : null);
    if (!streamFile || !guardFile) return none('no state folder given');
    let s, g;
    try { s = readTail(streamFile, cap); } catch (e) { return none(readWhy(e, 'run stream')); }
    const { segs, lead } = segmentsOf(s.text, s.cut);
    if (!segs.length && !s.cut) return none('the run stream holds no run');
    try { g = guardRowsOf(guardFile, guardTail, id, n); } catch (e) { return none(readWhy(e, 'guard log')); }
    const runs = work.map((a, i) => ({ k: i + 1, round: Number.isFinite(a.round) ? a.round : null, seat: typeof a.seat === 'string' && SEAT_RE.test(a.seat) ? a.seat : null, t0: msOf(a.started), status: 'missing', calls: new Map(), guard: new Map(), old: false }));
    const by = matchSegments(runs, segs, s.cut);
    by.forEach((list, i) => { if (!list.length) return; runs[i].status = 'full'; for (const seg of list) for (const [k, c] of seg.calls) add(runs[i].calls, k, c); });
    if (s.cut) {
      // the run the window starts inside: the one before the first run with a segment, or the last run when none has one
      const first = runs.findIndex((r) => r.status === 'full');
      const into = first < 0 ? runs.length - 1 : first - 1;
      for (let i = 0; i < (first < 0 ? runs.length : first); i++) runs[i].status = 'before';
      if (into >= 0) { runs[into].status = 'partial'; for (const [k, c] of lead) add(runs[into].calls, k, c); }
    }
    for (const row of g.rows) add(runs[Number.isFinite(row.t) ? runAt(runs, row.t) : runs.length - 1].guard, row.key);
    if (g.cut) for (const r of runs) r.old = !Number.isFinite(g.from) || !Number.isFinite(r.t0) || r.t0 < g.from;
    const room = Math.max(2, maxLines - 1 - (s.cut ? 1 : 0));
    const fold = runs.length > room ? runs.slice(0, runs.length - room + 1) : [];
    const lines = [HEADER];
    if (s.cut) lines.push(`- The run stream is ${mbText(s.size)} MB: summary cut at ${mbText(cap)} MB (Partwise read its last ${mbText(cap)} MB), so calls before that point are not counted.`);
    if (fold.length) lines.push(foldLine(fold));
    for (const r of runs.slice(fold.length)) lines.push(runLine(r));
    const red = redactor();
    return { ok: true, lines: lines.map((l) => red(l)), runs: runs.length, cut: s.cut };
  } catch { return none('Partwise could not build it'); }
}

export function criticLines(opts = {}) {
  try {
    const r = buildRunSummary(opts);
    return r.ok ? [...r.lines, RUN_SUMMARY_RULE] : r.lines;
  } catch { return [noSummaryLine('Partwise could not build it')]; }
}
