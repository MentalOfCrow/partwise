// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The brief's Plan section: a brief that says "Plan exactly 2 parts" and runs with --mode solo must not have its
// planned parts folded into one Solo part. A brief names its part count in a heading ("## Plan exactly 2 parts",
// "## Plan exactly these 3 parts") or starts with it ("Plan exactly 1 part (merge): ...", "Plan exactly one part: ...").
//
//   planExactly(text) -> number | null   N of the first line that starts "Plan exactly N part" or "parts" (optionally
//                                         "Plan exactly these N parts"), after any markdown heading, list or bold
//                                         marks; N is digits or a word from one to eight, any case. null when no line
//                                         names a count. A mention inside a sentence or a quote ("the brief (Plan
//                                         exactly 2 parts) became ...") is no Plan section and does not count.
//   partsWarning(parts, text) -> string | null   one "warning: ..." line when a --parts value (a part count given
//                                         beside the brief) disagrees with planExactly(text), saying what HQ does
//                                         with it (createTask raises a lower --parts to the count, at most 8; a higher
//                                         one stays, so the planner may plan more parts than the brief asks for).
//                                         parts is read as createTask reads maxParts (parseInt). null when it is
//                                         missing or not a whole number of 1 or more, the brief has no Plan section,
//                                         or the two agree. It never changes --parts. No module of this build calls it.
//   parsePlanParts(text) -> { parts, why, section }   the brief is the
//                                         plan. The numbered list right under planExactly's line, one item per part,
//                                         1 to N in order: `<n>. (<persona>[, <kind>][, after <k>][, <M> min]) <the
//                                         acceptance lines it owns>`, each optionally followed by one indented line
//                                         `Files: <path>, <path>`. persona comes first (PERSONAS); kind is optional
//                                         (KINDS; without one, code when the brief has a commit rule, a "Commit with"
//                                         line or a git commit command, else write); "after 1", "after part 1", "after
//                                         1 and 2", "after parts 1 and 2" or a comma list "after 1, 2 and 3" name
//                                         earlier parts (dependsOn and inputs), other "after ..." words are no
//                                         dependency; "<M> min" (default 60). Owned
//                                         lines: "Line 1", "Lines 1 and 2", "Lines 1 to 4", "line 4 for it", "line 6
//                                         for them", item numbers of the acceptance list (the numbered list under
//                                         "## Frozen acceptance list", else under the first heading with "acceptance"
//                                         in it). It parses when N is 1 to 8, exactly N items numbered 1 to N follow
//                                         the line, and each has a known persona, at least one owned line, every owned
//                                         line in the acceptance list and every after on an earlier part.
//                                         parts: planner-shaped specs { title, persona, kind, estMinutes, flex,
//                                         preferPersona, files, dependsOn, inputs, prompt, acceptance (at most 6),
//                                         lines (the owned line numbers) }, a one-part plan with soloReason too; code
//                                         parts are flex with preferPersona = persona. title: "<task code> part <n>
//                                         (<persona>): <its first owned line>", about 100 characters at most. prompt:
//                                         the Plan item as written, the full text of the lines it owns and the lines
//                                         the other parts own (the worker gets the whole brief as the request too).
//                                         null when it does not parse. why: null when it parsed, else one plain line
//                                         naming the first problem. section: true when a numbered list follows the
//                                         Plan line; a Plan line with none under it (HQ's one-line briefs) is no Plan
//                                         section, so dispatch.mjs createTask runs the planner with no event for it.
// Used by dispatch.mjs createTask (maxParts is never below the count, at most 8; a fleet brief whose Plan section
// parses starts its parts with no planner run) and strategy/apply.mjs (Solo and Pair keep the planned parts when the
// count is 2 or more). Pure: no I/O, never throws.

export const WORDS = Object.freeze({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 });
const LINE = new RegExp(`^\\s*(?:#{1,6}\\s*|[-*+]\\s+|\\d+[.)]\\s+)?(?:\\*\\*|__)?\\s*plan\\s+exactly\\s+(?:these\\s+)?(\\d{1,2}|${Object.keys(WORDS).join('|')})\\s+parts?\\b`, 'i');
const MAX_PARTS = 8;   // dispatch.mjs createTask's limit on maxParts

export function planExactly(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (!m) continue;
    const n = WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    return n >= 1 ? n : null;
  }
  return null;
}

export function partsWarning(parts, text) {
  const n = Number.parseInt(String(parts ?? ''), 10), m = planExactly(text);
  if (!(n >= 1) || !m || n === m) return null;
  const head = `warning: --parts ${n} but the brief's Plan section asks for exactly ${m} part${m === 1 ? '' : 's'}`;
  if (n < m) return `${head}; Partwise raises --parts to ${Math.min(MAX_PARTS, m)}${m > MAX_PARTS ? ` (its limit is ${MAX_PARTS} parts)` : ''}`;
  return `${head}; the planner may plan up to ${Math.min(MAX_PARTS, n)}: pass --parts ${m} to cap it there`;
}

// the Plan section as the plan ----------
export const PERSONAS = Object.freeze(['engineer', 'tester', 'researcher', 'writer', 'operator']);   // routing.mjs PERSONAS
export const KINDS = Object.freeze(['code', 'research', 'qa', 'write', 'merge', 'report']);   // dispatch.mjs KINDS
export const DEFAULT_MINUTES = 60;   // a part with no "<M> min"
const MAX_ACCEPTANCE = 6;            // dispatch.mjs newPart keeps at most 6 acceptance lines
const TITLE_MAX = 100;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const ITEM = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const PAREN = /^\(([^()]*)\)\s*(.*)$/;
const AFTER = /^after\s+(?:parts?\s+)?(\d{1,2})((?:\s+and\s+(?:parts?\s+)?\d{1,2})*)$/i;
// the rest of an after list that the comma split cut off it: "after 1, 2 and 3" reaches readItem as "after 1" then
// "2 and 3" ("after 1, 2, and 3": "2" then "and 3"); only a segment that names parts and nothing else continues the list
const AFTER_MORE = /^(?:and\s+)?(?:parts?\s+)?\d{1,2}(?:\s+and\s+(?:parts?\s+)?\d{1,2})*$/i;
const MINUTES = /^(\d{1,4})\s*(?:min|mins|minutes)$/i;
const FILES = /^files:\s*(.*)$/i;
// "Line 1", "Lines 1 and 2", "Lines 1, 2 and 3", "Lines 1 to 4", "line 4 for it", "line 6 for them"
const REF = /\blines?\s+(\d{1,3})(?:\s*(?:-|to|through)\s*(\d{1,3}))?((?:\s*(?:,|,?\s*and)\s*\d{1,3}\b)*)(\s+for\s+(?:it|them|both)\b)?/gi;
const COMMIT_RULE = /\bcommit with\b|\bgit(?:\s+-[cC]\s+\S+)*\s+commit\b/i;
const TASK_CODE = /^\s{0,3}#\s+Task\s+([A-Za-z0-9][\w.-]*)\s*:/im;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const andList = (xs) => (xs.length < 2 ? String(xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const linesWord = (xs) => `line${xs.length === 1 ? '' : 's'} ${andList(xs)}`;
const cut = (s, n) => {
  s = oneLine(s);
  if (s.length <= n) return s;
  const c = s.slice(0, n - 3), sp = c.lastIndexOf(' ');
  return `${(sp > n / 2 ? c.slice(0, sp) : c).replace(/[\s,;:.]+$/, '')}...`;
};
// "Files: a.mjs, `b.mjs` (new)." -> ['a.mjs', 'b.mjs']
const pathsOf = (s) => String(s).trim().replace(/\.$/, '').split(/[,;]/)
  .map((p) => p.trim().replace(/\s*\([^)]*\)$/, '').replace(/^[`'"]+|[`'"]+$/g, '').trim()).filter(Boolean);

// A numbered list from line i (an item line) on: { n, head, more, raw } per item, until a heading or an unindented line
// that is no item (a note after the list). Deeper lines belong to the item above them (sub-bullets, a Files line).
function listAt(lines, i) {
  const items = [];
  let base = null;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (HEADING.test(l)) break;
    const indent = l.length - l.trimStart().length, m = ITEM.exec(l);
    if (m && (base === null || indent <= base)) { base ??= indent; items.push({ n: Number(m[2]), head: m[3].trim(), more: [], raw: [l.trimEnd()] }); continue; }
    if (items.length && (indent > base || FILES.test(l.trim()))) { items.at(-1).more.push(l.trim()); items.at(-1).raw.push(l.trimEnd()); continue; }
    break;
  }
  return items;
}
// The Plan list: the numbered list that starts on the first non-blank line after planExactly's line, or [].
function planItems(lines) {
  const at = lines.findIndex((l) => LINE.test(l));
  if (at < 0) return [];
  let i = at + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  return i < lines.length && !HEADING.test(lines[i]) && ITEM.test(lines[i]) ? listAt(lines, i) : [];
}
// The acceptance list: { name, items: Map(number -> item) } under "## Frozen acceptance list", else under the first
// heading with "acceptance" in it, or null. Written numbers, or the positions when a number repeats ("1." each time).
function acceptanceList(lines) {
  let at = lines.findIndex((l) => HEADING.test(l) && /frozen acceptance list/i.test(l));
  if (at < 0) at = lines.findIndex((l) => HEADING.test(l) && /acceptance/i.test(l));
  if (at < 0) return null;
  const name = oneLine(lines[at].replace(/^\s*#+/, '').replace(/#+\s*$/, ''));
  let i = at + 1;
  while (i < lines.length && !HEADING.test(lines[i]) && !ITEM.test(lines[i])) i++;
  const items = i < lines.length && !HEADING.test(lines[i]) ? listAt(lines, i) : [];
  const byPos = new Set(items.map((x) => x.n)).size !== items.length;
  return { name, items: new Map(items.map((x, j) => [byPos ? j + 1 : x.n, x])) };
}
const flat = (item) => oneLine([item.head, ...item.more].map((l) => l.replace(/^[-*+]\s+/, '')).join(' '));

// One Plan item -> what it says, or { why }
function readItem(item, k, n, acc, defaultKind) {
  if (item.n !== k) return { why: `item ${k} of the Plan section is numbered ${item.n}: number the parts 1 to ${n} in order` };
  const m = PAREN.exec(item.head);
  if (!m) return { why: `part ${k} does not start with its persona in parentheses, for example (engineer) or (tester, after 1)` };
  const segs = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  const persona = (segs[0] || '').toLowerCase();
  if (!PERSONAS.includes(persona)) return { why: `part ${k} names "${oneLine(segs[0]).slice(0, 60)}" where its persona goes; it must be ${andList(PERSONAS).replace(/ and /, ' or ')}` };
  let kind = null, est = null;
  const deps = new Set();
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    let a;
    if (!kind && KINDS.includes(seg.toLowerCase())) kind = seg.toLowerCase();
    else if (AFTER.test(seg)) {
      // a comma list ("after 1, 2 and 3") was split on its commas with the other fields: the segments right after it
      // that name only parts are the rest of the list, so "after 1, 2 and 3" never reads as after 1 alone.
      const list = [seg];
      while (i + 1 < segs.length && AFTER_MORE.test(segs[i + 1])) list.push(segs[++i]);
      for (const d of (list.join(' ').match(/\d+/g) || []).map(Number)) {
        if (!(d >= 1 && d < k)) return { why: `part ${k} is after part ${d}, which is not an earlier part of this task` };
        deps.add(d);
      }
    } else if (est === null && (a = MINUTES.exec(seg)) && Number(a[1]) >= 1) est = Number(a[1]);
    // anything else (a note, "after ... are on main") is no field: it stays in the prompt with the item
  }
  const files = [], words = [m[2]];
  for (const l of item.more) { const f = FILES.exec(l); if (f) files.push(...pathsOf(f[1])); else words.push(l); }
  const named = [], own = new Set(), shared = new Set();   // shared: "line 4 for it", the brief's common lines (tests, report)
  for (const r of words.join(' ').matchAll(REF)) {
    const a = Number(r[1]), b = r[2] ? Number(r[2]) : null;
    if (b !== null && b < a) return { why: `part ${k} names lines ${a} to ${b}, which is no range` };
    const ns = b !== null ? Array.from({ length: b - a + 1 }, (_, j) => a + j) : [a, ...(r[3].match(/\d+/g) || []).map(Number)];
    for (const x of ns) { named.push(x); (r[4] ? shared : own).add(x); }
  }
  for (const x of own) shared.delete(x);
  if (!named.length) return { why: `part ${k} names no acceptance line it owns (Line 1, Lines 1 and 2, Lines 1 to 4, line 4 for it)` };
  if (!acc || !acc.items.size) return { why: `part ${k} names line ${named[0]}, but the brief has no numbered acceptance list` };
  const missing = named.find((x) => !acc.items.has(x));
  if (missing !== undefined) return { why: `part ${k} names line ${missing}, which is not in the acceptance list` };
  return { k, item, persona, kind: kind || defaultKind, est: est ?? DEFAULT_MINUTES, deps: [...deps].sort((x, y) => x - y), files, first: named[0], lines: [...new Set(named)].sort((x, y) => x - y), shared };
}

function specOf(r, all, { n, acc, task }) {
  const owner = (o) => `part ${o.k} (${o.persona}${o.deps.length ? `, after ${andList(o.deps)}` : ''})`;
  const others = all.filter((o) => o !== r).map((o) => `- ${owner(o)}: ${linesWord(o.lines)}${o.files.length ? `; files ${o.files.join(', ')}` : ''}`);
  const prompt = [
    `${task ? `Task ${task}, part` : 'Part'} ${r.k} of ${n}, as the brief's Plan section names it (Partwise runs the brief's plan as written, with no planner run):`,
    ...r.item.raw,
    '',
    `The acceptance lines this part owns, from the brief's "${acc.name}":`,
    ...r.lines.flatMap((x) => acc.items.get(x).raw),
    ...(others.length ? ['', 'The other parts of this task own:', ...others] : []),
  ].join('\n');
  const acceptance = r.lines.map((x) => `Line ${x}${r.shared.has(x) ? ', as it applies to this part' : ''}: ${flat(acc.items.get(x))}`);
  const code = r.kind === 'code';
  return {
    title: cut(`${task ? `${task} part` : 'Part'} ${r.k} (${r.persona}): ${acc.items.get(r.first).head.replace(/[\s:;,.]+$/, '')}`, TITLE_MAX),
    persona: r.persona, kind: r.kind, estMinutes: r.est, flex: code, preferPersona: code ? r.persona : null,
    files: r.files, dependsOn: r.deps, inputs: [...r.deps], prompt,
    acceptance: acceptance.length > MAX_ACCEPTANCE ? [...acceptance.slice(0, MAX_ACCEPTANCE - 1), acceptance.slice(MAX_ACCEPTANCE - 1).join(' ')] : acceptance,
    lines: r.lines,
    ...(n === 1 ? { soloReason: 'the brief\'s Plan section asks for exactly 1 part' } : {}),   // no "runs alone" warning for the one part the brief names
  };
}

export function parsePlanParts(text) {
  let section = false;
  try {
    const src = String(text ?? ''), lines = src.split(/\r?\n/);
    const n = planExactly(src);
    if (!n) return { parts: null, why: 'the brief has no Plan section ("Plan exactly N parts")', section };
    const items = planItems(lines);
    if (!items.length) return { parts: null, why: 'the Plan line has no numbered list under it', section };
    section = true;
    const no = (why) => ({ parts: null, why, section });
    if (n > MAX_PARTS) return no(`the Plan section asks for ${n} parts; Partwise runs at most ${MAX_PARTS} parts in one task`);
    if (items.length !== n) return no(`the Plan section lists ${items.length} part${items.length === 1 ? '' : 's'}, but its heading asks for exactly ${n}`);
    const acc = acceptanceList(lines), kind = COMMIT_RULE.test(src) ? 'code' : 'write', task = TASK_CODE.exec(src)?.[1] || null;
    const read = [];
    for (const [i, item] of items.entries()) {
      const r = readItem(item, i + 1, n, acc, kind);
      if (r.why) return no(r.why);
      read.push(r);
    }
    return { parts: read.map((r) => specOf(r, read, { n, acc, task })), why: null, section };
  } catch (e) {
    return { parts: null, why: `the Plan section could not be read (${oneLine(e?.message || e).slice(0, 160)})`, section };
  }
}
