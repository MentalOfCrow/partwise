// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Records true to what happened: which files a run really wrote, what a part's critic said, and whether that verdict
// still holds for the commit about to land. A leaf module: no import, no file, git or clock read.
//
// The verdict, pinned to the commit it judged:
//   passAt(part, commit)        true only when part.critic.verdict is 'PASS' and part.critic.head equals commit, a full
//                               sha (40 or 64 lowercase hex, as git prints it). A moved head, a short, blank or missing
//                               sha, a REVISE or a FAIL all give false. dispatch.mjs onCriticDone writes part.critic with
//                               head = the tip of the part's branch it judged; critic-verdict.mjs criticGate asks this
//                               for every head about to land, so a PASS for yesterday's commit never lands today's
//   criticWords(part, { notes })   the critic field of a part's report line: its verdict and its class ('PASS (full
//                               critic)', 'REVISE (small change, diff-only critic)'), plus ': <notes>' with notes; 'none'
//                               when no critic has judged it. Never who judged it
//
// Files a run wrote. A file counts once a file tool call on it (Edit, Write, NotebookEdit, MultiEdit) came back in a
// tool_result without is_error: a call the guard stopped or that failed wrote nothing, and a call with no result yet is
// not counted. runner.mjs and dispatch.mjs use the one tracker, so r.files and status.json filesChanged name only files a
// tool call wrote; git's own view of a part's worktree is added by the dispatcher and is true to disk.
//   FILE_TOOLS                  Edit, Write, NotebookEdit, MultiEdit
//   fileWrites()                a tracker fed every stream event in order. see(ev) -> the paths this event shows written;
//                               files() -> every path written, first write first; has(path)
//   withWrittenFiles(start, opts)   start(opts) with opts.onEvent wrapped to feed a tracker (the caller's onEvent still
//                               gets every event); the handle as start gave it, its done's files kept to the paths seen
//                               written
//   fileCallsInLog(text)        a run log (one JSON event per line) -> { written, failed, open }: the files file tool calls
//                               named, split by what came back (clean, only errors, nothing yet)
//   unwrittenListed(listed, text)   the files of a recorded list that the log names in file tool calls and never shows
//                               written; a listed file the log does not name is not judged here. Paths compare with
//                               slashes alike and, on Windows, without case

export const FILE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
const fileOf = (c) => (c && c.type === 'tool_use' && FILE_TOOLS.has(c.name) ? c.input?.file_path || c.input?.notebook_path || null : null);
const contentOf = (ev) => (Array.isArray(ev?.message?.content) ? ev.message.content : []);
const fileKey = (f) => { const s = String(f ?? '').replace(/\\/g, '/'); return process.platform === 'win32' ? s.toLowerCase() : s; };

export function fileWrites() {
  const calls = new Map(), written = new Set();
  return {
    see(ev) {
      const got = [];
      if (ev?.type === 'assistant') for (const c of contentOf(ev)) { const f = fileOf(c); if (f && c.id) calls.set(c.id, f); }
      else if (ev?.type === 'user') {
        for (const c of contentOf(ev)) {
          if (c?.type !== 'tool_result' || c.is_error || !calls.has(c.tool_use_id)) continue;
          const f = calls.get(c.tool_use_id);
          written.add(f);
          got.push(f);
        }
      }
      return got;
    },
    files: () => [...written],
    has: (f) => written.has(f),
  };
}

export function withWrittenFiles(start, opts = {}) {
  const w = fileWrites();
  const h = start({ ...opts, onEvent: (ev, line) => { try { w.see(ev); } catch {} return opts.onEvent?.(ev, line); } });
  if (!h || typeof h.done?.then !== 'function') return h;
  return { ...h, done: h.done.then((r) => (r && Array.isArray(r.files) ? { ...r, files: r.files.filter((f) => w.has(f)) } : r)) };
}

export function fileCallsInLog(text) {
  const calls = new Map(), ok = new Set(), bad = new Set(), answered = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.includes('tool_use')) continue;   // a tool call, or a tool result (its tool_use_id); any other line is not parsed
    let ev = null;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type === 'assistant') for (const c of contentOf(ev)) { const f = fileOf(c); if (f && c.id) calls.set(c.id, f); }
    else if (ev?.type === 'user') {
      for (const c of contentOf(ev)) {
        if (c?.type !== 'tool_result' || !calls.has(c.tool_use_id)) continue;
        answered.add(c.tool_use_id);
        (c.is_error ? bad : ok).add(calls.get(c.tool_use_id));
      }
    }
  }
  const open = new Set([...calls].filter(([id]) => !answered.has(id)).map(([, f]) => f));
  return { written: [...ok], failed: [...bad].filter((f) => !ok.has(f)), open: [...open].filter((f) => !ok.has(f) && !bad.has(f)) };
}

export function unwrittenListed(listed, text) {
  const { written, failed, open } = fileCallsInLog(text);
  const ok = new Set(written.map(fileKey)), no = new Set([...failed, ...open].map(fileKey));
  return (Array.isArray(listed) ? listed : []).filter((f) => no.has(fileKey(f)) && !ok.has(fileKey(f)));
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function passAt(part, commit) {
  const c = isObj(part?.critic) ? part.critic : null;
  if (!c || c.verdict !== 'PASS') return false;
  if (typeof commit !== 'string' || !FULL_SHA.test(commit)) return false;
  return typeof c.head === 'string' && c.head === commit;
}

// the class words, as critic-class.mjs classWords gives them (this module stays a leaf, so it keeps its own copy)
const CLASS_WORDS = Object.freeze({ 'docs-only': 'docs only, diff-only critic', 'tests-only': 'tests only, diff-only critic', small: 'small change, diff-only critic' });
const classWords = (cls) => (Object.hasOwn(CLASS_WORDS, String(cls)) ? CLASS_WORDS[cls] : 'full critic');
export function criticWords(part, { notes = false } = {}) {
  const c = isObj(part?.critic) ? part.critic : null;
  if (!c || !c.verdict) return 'none';
  return `${c.verdict} (${classWords(c.class)})${notes && c.notes ? `: ${c.notes}` : ''}`;
}
