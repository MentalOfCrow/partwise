// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Overhead per part: the minutes spent before the first edit and in test runs per part, a part's fixed cost.
// Zero tokens: plain Node over files HQ already writes. No module of this build calls recordOverhead (runtime/
// overhead.json is read when it is there); tools/lib/strategy/estimate.mjs reads the per-kind medians (loadCoeffs) as the fixed cost per part.
//
//   measureOut(text)                  one part's out.jsonl -> { runs, timed, firstEditMinutes, testMinutes, testCalls }
//   isTestCommand(command)            a shell command that runs tests
//   recordOverhead({ now, tasks, tasksRoot, file })   samples for parts done since the last pass -> the new samples
//   readOverhead(file)                runtime/overhead.json (normalised; a missing or broken file is empty)
//   mediansOf(state)                  { <kind>: { samples, withEdit, firstEditMinutes, testMinutes, minutesPerPart } }
//
// Per-line time: claude's stream-json lines carry their own `timestamp` (assistant and user lines, the ones
// holding tool calls and results); HQ's runner adds a `time` to its own start and end line of each run. A line
// with neither inherits the time of the line before it in the same run, so a run without any timestamped line
// (the mock claude) measures 0 minutes before its first edit and 0 test minutes.
// A part's runs are its work attempts in order (each starts with HQ's start line): firstEditMinutes is the work
// time before the first Edit, Write, MultiEdit or NotebookEdit call over those runs (whole runs without an
// edit, plus the run with the first edit up to that call); null when no run made an edit. testMinutes is the
// time from each Bash or PowerShell call that runs tests to its tool result (to the run's end when the run
// stopped first), summed over the runs.
import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['code', 'qa', 'merge', 'research', 'write', 'report'];
export const KEEP = 20;          // samples kept per kind (the rolling window)
export const MIN_SAMPLES = 5;    // estimate.mjs uses a kind's median from this many samples on
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const SEEN_KEEP_MS = 30 * 86400 * 1000;   // a sampled part is remembered this long (no second sample)
const MIN = 60000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const msOf = (v) => { if (typeof v !== 'string' || !v) return null; const t = Date.parse(v); return Number.isNaN(t) ? null : t; };
const r2 = (x) => Math.round(x * 100) / 100;
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  // a reader holding the file open makes Windows refuse the rename for a moment
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (n >= 40 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } sleepSync(5); }
  }
}
export function median(xs) {
  const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ---------- one out.jsonl ----------
// `node tests\...` or `node tests/...` (also .\tests\, a quoted or absolute path ending in a tests folder,
// flags before the script), `npm test` (or `npm run test`) and `vitest`.
const NODE_ARG = /(?:^|[\s;&|("'\\/])node(?:\.exe)?["']?\s+((?:-\S+\s+)*)("[^"]*"|'[^']*'|\S+)/gi;
export function isTestCommand(command) {
  const s = String(command ?? '');
  if (!s.trim()) return false;
  if (/\bnpm(?:\.cmd)?\s+(?:run\s+)?test\b/i.test(s) || /\bvitest\b/i.test(s)) return true;
  for (const m of s.matchAll(NODE_ARG)) if (/(?:^|[\\/])tests[\\/]/i.test(m[2].replace(/^["']|["']$/g, ''))) return true;
  return false;
}

export function measureOut(text) {
  const runs = [];
  let run = null, timed = false;
  const newRun = (t) => { run = { start: t, end: null, last: t, editAt: null, open: new Map(), tests: [] }; runs.push(run); };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (!isObj(e)) continue;
    const own = msOf(e.timestamp) ?? (e.type === 'hq' ? msOf(e.time) : null);
    if (msOf(e.timestamp) !== null) timed = true;
    if (e.type === 'hq' && e.event === 'start') { newRun(own); continue; }
    if (!run) newRun(own);   // lines before any start line (a log from before HQ wrote one)
    const t = own ?? run.last;
    if (t !== null) { if (run.start === null) run.start = t; run.last = t; }
    if (e.type === 'hq' && e.event === 'end') { run.end = t; continue; }
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') {
      for (const c of content) {
        if (!isObj(c) || c.type !== 'tool_use') continue;
        if (EDIT_TOOLS.has(c.name) && run.editAt === null && t !== null) run.editAt = t;
        if (SHELL_TOOLS.has(c.name) && isTestCommand(c.input?.command) && t !== null) run.open.set(c.id, t);
      }
    } else if (e.type === 'user') {
      for (const c of content) {
        if (!isObj(c) || c.type !== 'tool_result' || !run.open.has(c.tool_use_id)) continue;
        run.tests.push([run.open.get(c.tool_use_id), t]);
        run.open.delete(c.tool_use_id);
      }
    }
  }
  let before = 0, firstEdit = null, testMs = 0, testCalls = 0;
  for (const r of runs) {
    const end = r.end ?? r.last;
    for (const a of r.open.values()) r.tests.push([a, end]);   // the run stopped before the result came
    for (const [a, b] of r.tests) { testCalls++; if (a !== null && b !== null && b > a) testMs += b - a; }
    if (firstEdit !== null || r.start === null) continue;
    if (r.editAt !== null) firstEdit = before + Math.max(0, r.editAt - r.start);
    else if (end !== null) before += Math.max(0, end - r.start);
  }
  return { runs: runs.length, timed, firstEditMinutes: firstEdit === null ? null : r2(firstEdit / MIN), testMinutes: r2(testMs / MIN), testCalls };
}

// ---------- runtime/overhead.json ----------
// { version, updated, kinds: { <kind>: [SAMPLE, ... the last KEEP] }, medians: mediansOf(...), seen: { "<task>/<n>": ISO } }
// SAMPLE = { task, part, firstEditMinutes, testMinutes, testCalls, runs, at }
export const overheadFile = (runtimeDir) => path.join(runtimeDir, 'overhead.json');
export function readOverhead(file) {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const o = isObj(j) ? j : {};
  const kinds = {};
  for (const k of KINDS) kinds[k] = Array.isArray(o.kinds?.[k]) ? o.kinds[k].filter(isObj).slice(-KEEP) : [];
  return { version: 1, updated: typeof o.updated === 'string' ? o.updated : null, kinds, seen: isObj(o.seen) ? o.seen : {} };
}
// Per kind over its kept samples: firstEditMinutes = the median over the samples with an edit, testMinutes =
// the median over all of them, minutesPerPart = their sum (null while no sample has an edit). The same sum of
// two medians as DEFAULT_COEFFS.fixedMinutesPerPart (6.35 before the first edit + 2.0 of tests).
export function mediansOf(state) {
  const out = {};
  for (const k of KINDS) {
    const s = Array.isArray(state?.kinds?.[k]) ? state.kinds[k].filter(isObj) : [];
    const fe = median(s.map((x) => x.firstEditMinutes)), te = median(s.map((x) => x.testMinutes));
    out[k] = { samples: s.length, withEdit: s.filter((x) => typeof x.firstEditMinutes === 'number').length, firstEditMinutes: fe === null ? null : r2(fe), testMinutes: te === null ? null : r2(te), minutesPerPart: fe === null ? null : r2(fe + (te ?? 0)) };
  }
  return out;
}

// One sample per part, the first pass after the part is done (no open attempt, at least one work attempt,
// a kind in KINDS), from tasks/<id>/parts/<n>/out.jsonl. tasks: [{ id, parts: [{ n, status, kind, attempts }] }]
// (the trackers' task list). A part without an out.jsonl is remembered without a sample. Writes the file only
// when something changed. Returns the samples added.
export function recordOverhead({ now = Date.now(), tasks = [], tasksRoot, file }) {
  const st = readOverhead(file);
  const added = [];
  let changed = false;
  for (const { id, parts } of tasks) for (const p of parts || []) {
    const key = `${id}/${p.n}`;
    if (st.seen[key] || p.status !== 'done' || !KINDS.includes(p.kind)) continue;
    const attempts = Array.isArray(p.attempts) ? p.attempts.filter(isObj) : [];
    if (!attempts.some((a) => a.kind === 'work') || attempts.some((a) => a.started && !a.ended)) continue;
    st.seen[key] = new Date(now).toISOString();
    changed = true;
    let text;
    try { text = fs.readFileSync(path.join(tasksRoot, id, 'parts', String(p.n), 'out.jsonl'), 'utf8'); } catch { continue; }
    const m = measureOut(text);
    if (!m.runs) continue;
    const sample = { task: id, part: p.n, firstEditMinutes: m.firstEditMinutes, testMinutes: m.testMinutes, testCalls: m.testCalls, runs: m.runs, at: st.seen[key] };
    st.kinds[p.kind] = [...st.kinds[p.kind], sample].slice(-KEEP);
    added.push({ kind: p.kind, ...sample });
  }
  for (const [k, at] of Object.entries(st.seen)) if (!(now - (msOf(at) ?? 0) < SEEN_KEEP_MS)) { delete st.seen[k]; changed = true; }
  if (changed) writeAtomic(file, JSON.stringify({ version: 1, updated: new Date(now).toISOString(), kinds: st.kinds, medians: mediansOf(st), seen: st.seen }, null, 2) + '\n');
  return added;
}
