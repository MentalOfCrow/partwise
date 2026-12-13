// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The one plain title rule every view uses: a title carries no ids and at most 70 characters; ids, paths, commands,
// logs and brief text show only in Details. Pure ESM with no imports (nothing from tools/, no node built-ins), so the view models (vm/tasks.js,
// vm/inbox.js, vm/plain-summary.js, vm/overrun-words.js), the app bundle
// (lib/format.ts), the server modules that build text (tools/lib/api/needs-you.mjs, tools/lib/needs-you-plain.mjs) and
// the Node test tests/ui/ui-vendor-names.mjs load this one copy.
//   plainTitle(taskOrPart)  a task, a part or a raw title string as its plain title, at most 70 characters: the rule
//                           (moved here from vm/tasks.js) plus shas ('head <sha>' too), paths and ':' prefixes;
//                           the units HQ makes read 'Rebase for landing' and 'Fix for AB1' ('Fix for landing'
//                           when the text names no brief code); a bare package name stands as it is. never
//                           a 'Role:' line (a brief that opens with one gives its '# ...' heading, else its Mission
//                           sentence, else its next line) and never a night item id ('Night task YYYY-MM-DD-hq-1: ...').
//   plainLive(line)         a live line or a log tail line as a plain verb phrase, never a command or a path: a tool line
//                           reads 'Checking git history', 'Running tests', 'Building the app', 'Installing packages',
//                           'Reading a file', 'Editing a file', 'Searching the code', 'Searching the web' or 'Running a
//                           command'; a plain sentence (a finished line, an Asks line, a waiting reason) keeps its words
//                           with task ids, mq- ids, branches, shas and paths cleaned out. Night item ids and the
//                           'mq-' stub a cleaned id leaves go too, 'task <id> was cancelled' reads 'The task was
//                           cancelled' and the doubled words of an already scrubbed line collapse ('unmerged work: a task,
//                           branch a branch' reads 'Unmerged work on a branch').
//   plainSeat(text)         the bare seat name: 'worker-18 (steward, HQ task ..., QA)' -> 'worker-18'; a streamer
//                           label stays whole ('Run slot 3').

const TITLE_MAX = 70;
const str = (v) => (typeof v === 'string' ? v : '');
const oneLine = (s) => str(s).replace(/\s+/g, ' ').trim();

// a task id, bare or with a word prefix (<word>-<task-id>)
const TASK_ID = '(?:(?:HQ|Partwise)\\s+)?(?:[a-z]+-)?\\d{8}-\\d{4}-[0-9a-f]{4}';
const HAS_TASK_ID = new RegExp(`\\d{8}-\\d{4}-[0-9a-f]{4}`, 'i');
// a commit sha: 7 to 40 hex characters with a digit and a letter (vm/inbox.js PATTERN_STEPS' hash step), with the word
// before it when that only points at it ('head ffbd20e', 'at 917b3c6')
const SHA = '(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}';
const SHA_RE = new RegExp(`(?:\\b(?:head|commit|sha|at)\\s+)?\\b${SHA}\\b`, 'g');
const HAS_SHA = new RegExp(`\\b${SHA}\\b`);
const URL_RE = /\b(?:https?|file):\/\/\S+/gi;
// an mq- id, or the bare 'mq-' a cleaner that cut the id's date out of it left ('(mq-)'), with the word that points at it
const MQ_RE = /(?:\s(?:via|in|through|from|by))?\s*\bmq-[A-Za-z0-9-]*/gi;
// a night item id ('<date>-<project id>-<n>', YYYY-MM-DD-my-app-web-1), with 'night
// task' or 'task' before it
const NIGHT_ITEM = '\\d{4}-\\d{2}-\\d{2}-[a-z][a-z0-9]*(?:-[a-z0-9]+)*-\\d+';
const NIGHT_ITEM_RE = new RegExp(`\\b(?:night\\s+)?(?:task\\s+)?${NIGHT_ITEM}\\b`, 'gi');
// a path: a quoted one from a drive, a Windows variable or home; the same unquoted (a folder name with spaces counts
// while another separator follows); a Git Bash or Unix one (<home>, /tmp/..., ./x); any token with a backslash.
// Each keeps only its file name (tasks.js), a folder goes. A token with forward slashes keeps its file name too, and
// stays as it is when it names no file (Button/Sheet/Card, /api/v2/modes).
const PATH_SEG = '[\\\\/](?:[^"\'`,;:()<>|\\\\/.\\r\\n]*?(?=[\\\\/])|[^\\s"\'`,;()<>|\\\\/]*)';
const ROOT = '(?:\\b[A-Za-z]:|%[A-Za-z_]+%|\\$env:[A-Za-z_]+|~)';
const PATH_RES = [
  new RegExp(`(["'])${ROOT}[\\\\/][^"'\\r\\n]*\\1`, 'g'),
  new RegExp(`${ROOT}(?:${PATH_SEG})+`, 'g'),
  /(?<![\w.:/\\-])(?:\.{1,2}|\/(?:[a-z]|tmp|home|users|mnt|usr|var|etc|opt|private))\/[\w.@~%+-]+(?:\/[\w.@~%+-]*)*/gi,
  /[\w.@~%+-]+(?:\\[\w.@~%+-]+)+\\?/g,
];
const REL_PATH_RE = /[\w.@~%+-]+(?:\/[\w.@~%+-]+)+/g;
// a path's file name (tasks.js) when it names a file with no id in it, else ''
const fileOf = (p) => {
  const name = p.split(/[\\/]/).filter(Boolean).pop() || '';
  return /^[\w@~%+-][\w.@~%+-]*\.[A-Za-z]\w{0,5}$/.test(name) && !HAS_TASK_ID.test(name) && !HAS_SHA.test(name) && !/^mq-/i.test(name) ? name : '';
};
// a sentence's own full stop or colon after a path stays
const paths = (s) => PATH_RES.reduce((t, re) => t.replace(re, (p) => {
  const q = p.replace(/^["']|["']$/g, '');
  const end = /[.:]+$/.exec(q)?.[0] || '';
  return ` ${fileOf(q.slice(0, q.length - end.length))}${end} `;
}), s).replace(REL_PATH_RE, (p) => {
  const end = /\.+$/.exec(p)?.[0] || '';
  const q = p.slice(0, p.length - end.length);
  return /\.[A-Za-z]\w{0,5}$/.test(q) ? `${fileOf(q)}${end}` : p;
});
// a package name: one token with a scope, a hyphen or a dot (my-app-web, @hq/dashboard), never an id or sha
const PACKAGE_RE = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const isPackage = (s) => PACKAGE_RE.test(s) && /[-.@/]/.test(s) && /[a-z]/i.test(s) && !HAS_TASK_ID.test(s) && !/^mq-/i.test(s) && !HAS_SHA.test(s);

// what no title or line shows: links, commands in code spans, branches, paths, mq- ids, task ids (by, for, on ... a
// task id reads 'another task') and shas
const TASK_AFTER_RE = new RegExp(`\\b(by|for|on|of|from|after|with)\\s+(?:(?:HQ|Partwise)\\s+)?(?:task\\s+)?${TASK_ID}\\b(?:\\s+parts?\\s+\\d+)?`, 'gi');
const TASK_REF_RE = new RegExp(`\\b(?:(?:HQ|Partwise)\\s+)?(?:task\\s+)?${TASK_ID}\\b(?:\\s+parts?\\s+\\d+)?`, 'gi');
// a line that opens on its task id keeps a subject ('task <task-id> was cancelled', the night runner's TODO
// ref, reads 'The task was cancelled')
const TASK_LEAD_RE = new RegExp(`^\\s*(?:(?:HQ|Partwise)\\s+)?task\\s+${TASK_ID}\\b(?:\\s+parts?\\s+\\d+)?(?=\\s+[a-z])`, 'i');
function scrub(text) {
  const s = str(text).replace(URL_RE, ' ')
    .replace(/`([^`\n]{1,200})`/g, (m, inner) => (/[\\/{}();=<>$|&]/.test(inner) ? ' ' : inner))
    .replace(/\bbranch\s+agents\/[^\s,;)]+/gi, ' ').replace(/\bagents\/[^\s,;)]+/g, 'a branch');
  return paths(s).replace(MQ_RE, ' ').replace(NIGHT_ITEM_RE, ' ').replace(TASK_LEAD_RE, 'the task')
    .replace(TASK_AFTER_RE, '$1 another task').replace(TASK_REF_RE, ' ').replace(SHA_RE, ' ');
}
// the punctuation a cut leaves behind: empty quotes and brackets, doubled or dangling commas, a colon before a bracket.
// The doubled words of a line a server already scrubbed read once ('a task, branch a branch' is 'a
// branch', 'work: a branch' is 'work on a branch') and a hyphen left alone before a bracket or a comma goes.
function tidy(text) {
  return str(text)
    .replace(/\b(?:a|another) task,\s*(?:branch\s+)?a branch\b/gi, 'a branch').replace(/\bbranch\s+a branch\b/gi, 'a branch')
    .replace(/\s+-(?=\s*(?:[(),;:.!?]|$))/g, '').replace(/\bwork:\s+a branch\b/gi, 'work on a branch')
    .replace(/(["'`\u201c])\s*["'`\u201d]/g, ' ').replace(/\(\s*[,;:]*\s*\)|\[\s*\]/g, ' ')
    .replace(/([(:.!?])(?:\s*[,;])+(?=\s|$)/g, '$1').replace(/,(?:\s*,)+/g, ',').replace(/\s*[,;]+(?=\s*(?:[,;:!?()]|\.(?:\s|$)|$))/g, '')
    .replace(/:\s*(?=\()/g, ' ').replace(/\s+([,;:.!?)])/g, '$1').replace(/:(?:\s*:)+/g, ':').replace(/\(\s+/g, '(')
    .replace(/\s+["'\u201c]$/, '').replace(/\s+/g, ' ').trim().replace(/^[\s,;:.|-]+|[\s,;:|-]+$/g, '');
}
const capital = (s) => (s && !isPackage(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// ---------- plainTitle ----------

// the cut points: GET /api/tasks sends the brief as one line, so these stand in for the line break
const BRIEF_CUT_RE = /\s(?:Why|Role|Mission|Context|Spec|Goal|Read first|Found by|Acceptance|Files you own|Depends on|Rules)\s*[:(]/;
// a machine header such as daily review's <!-- followup: {"id":"DR-...","title":"..."} --> carries the title; the
// list sends the brief cut at 200 characters (and shortTitle at 60), so the comment, even the title, may have no end
const HEADER_TITLE_RE = /<!--\s*[\w-]+\s*:\s*\{[\s\S]*?"title"\s*:\s*"((?:[^"\\\n]|\\.){1,300})(?:"|$)/;
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g;
function headerTitle(raw) {
  const m = HEADER_TITLE_RE.exec(raw);
  if (!m) return '';
  try { return str(JSON.parse(`"${m[1]}"`)).trim(); } catch { return m[1].trim(); }
}

// A brief that opens with a Role line ('ROLE: You are the release desk engineer.') never gives
// that line as its title: its '# ...' heading does, else its Mission sentence (on the Role line or a line of its own),
// else the next line that is no Role or other brief label (GET /api/tasks sends the brief as one line, so the words
// after the Role's first sentence stand for that line); '' when the brief holds nothing but its Role.
const ROLE_RE = /^[*_]*role[*_]*\s*:/i;
const LABEL_RE = /^[*_]*(?:role|why|context|spec|goal|read first|found by|acceptance|files you own|depends on|rules?(?: file)?|repo|project root|default branch|checks|ports)\b[^:\n]{0,40}:/i;
const MISSION_RE = /(?:^|\s)[*_]*mission[*_]*\s*:\s*(\S.*)$/i;
function titleLine(raw) {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bare = (l) => l.replace(/^#+\s*/, '').trim();
  const first = bare(lines[0] || '');
  if (!ROLE_RE.test(first)) return first;
  const heading = lines.find((l, i) => i > 0 && /^#+\s*\S/.test(l) && !ROLE_RE.test(bare(l)));
  if (heading) return bare(heading);
  for (const l of lines.slice(0, 8)) { const m = MISSION_RE.exec(bare(l)); if (m) return m[1]; }
  const rest = /^[*_]*role[*_]*\s*:.*?[.!?](?:\s+|$)(.*)$/i.exec(first)?.[1] || '';
  return [rest, ...lines.slice(1).map(bare)].find((l) => l && !LABEL_RE.test(l)) || '';
}

// a brief code (AB-CODE1, CD-CODE2, HQ-CODE3 whole): letters and digits joined by
// hyphens, a digit in it. 'AB2 part 3 (engineer): ' and 'AB-CODE2 part 2 (engineer): ' go before a part title; 'Task AB-CODE1: '
// reads 'AB-CODE1 ' as 'Task AB1: ' reads 'AB1 '
const BRIEF_CODE = '[A-Z](?:[A-Z]|-(?=[A-Z0-9]))*\\d[A-Z0-9]*(?:-[A-Z0-9]+)*[a-z]?';
const PART_LEAD_RE = new RegExp(`^${BRIEF_CODE}\\s*(?:part|line)s?\\s*[\\d\\s,+and-]*(?:\\([^)]*\\))?:\\s*`, 'i');
const TASK_LEAD_CODE_RE = new RegExp(`^(?:fleet brief|direct brief|night task|task)\\s+(${BRIEF_CODE})\\s*:\\s*`, 'i');

// The plain title, at most 70 characters. It keeps HQ's heading-line rules (no MOCK_
// switches, no code or token-like strings) and also drops
// what a row must never show: merge queue ids (mq-...), branch names (agents/...), task ids, part numbers, brief
// prefixes and raw brief text after the first sentence. It also drops shas, paths, the units and the 'AB2 part 3:' prefix
// lib/format.ts partTitle dropped. A string is taken as the title itself.
export function plainTitle(task = {}) {
  const given = typeof task === 'string' ? task : str(task && task.title) || str(task && task.text);
  const raw = (headerTitle(given) || given).replace(COMMENT_RE, ' ');
  // the first line; a "Role: ... Mission: <what>." brief gives the mission's first sentence (titleLine)
  let s = titleLine(raw);
  if (ROLE_RE.test(s)) s = '';
  if (isPackage(s)) return s;
  s = s.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`([^`\n]{1,200})`/g, (m, inner) => (/[\\/{}();=<>$]/.test(inner) ? '' : inner))
    .replace(/\b(MOCK_[A-Z_]+)(=\S*)?/g, '')
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{30,}\b/g, '').replace(/\b[A-Fa-f0-9]{32,}\b/g, '').replace(/\b[A-Za-z0-9+_-]{40,}={0,2}/g, '')
    .replace(URL_RE, ' ')
    .replace(MQ_RE, '').replace(NIGHT_ITEM_RE, ' ').replace(/\bbranch\s+agents\/[^\s,;)]+/gi, ' ').replace(/\bagents\/[^\s,;]+/g, 'a branch');
  s = paths(s).replace(TASK_AFTER_RE, '$1 another task').replace(TASK_REF_RE, ' ').replace(SHA_RE, ' ')
    .replace(/\(\s*(?:link|part)\s+\d+\s+of\s+\d+\s*\)/gi, '')
    .replace(/^\d+\.\s+/, '').replace(PART_LEAD_RE, '')
    .replace(/,?\s*\bparts?\s+\d+(?:\s*(?:of|to|and|-)\s*\d+)?\b/gi, '')
    .replace(TASK_LEAD_CODE_RE, '$1 ')
    .replace(/^(?:fleet brief|direct brief|night task|task)(?:\s+\d+)?\s*:\s*/i, '');
  const cut = s.search(BRIEF_CUT_RE);
  if (cut > 0) s = s.slice(0, cut);
  s = s.replace(/\s*\([^()]*\)/g, '');
  if (s.indexOf('(') > 0) s = s.slice(0, s.indexOf('('));
  const sentence = /^(.{12,}?[a-z0-9)])\.\s+[A-Z]/.exec(s);
  if (sentence) s = sentence[1];
  s = tidy(oneLine(s).replace(/\s+([,;:.])/g, '$1').replace(/^[\s,;:.\-]+|[\s,;:\-]+$/g, ''));
  if (s.length > TITLE_MAX) s = `${s.slice(0, TITLE_MAX - 3).replace(/\s+\S*$/, '').replace(/[\s,;:.\-]+$/, '')}...`;
  return s ? capital(s) : 'Partwise task';
}

// ---------- plainLive ----------

// the tools a run's log tail names (tools/lib/runner.mjs eventLine: '<Tool>: <command, file or pattern>', the parts of
// one event joined by ' | ')
const TOOL_RE = /(?:^|\s\|\s)(Bash|PowerShell|BashOutput|KillShell|KillBash|Read|NotebookRead|Edit|MultiEdit|Write|NotebookEdit|Grep|Glob|LS|WebFetch|WebSearch|Task|Agent|TodoWrite|TodoRead|Skill|ToolSearch|Monitor|ExitPlanMode|SlashCommand|mcp__[\w-]+)(?=:\s|\s*$|\s\|\s)/g;
const TOOL_PHRASE = {
  Read: 'Reading a file', NotebookRead: 'Reading a file',
  Edit: 'Editing a file', MultiEdit: 'Editing a file', Write: 'Editing a file', NotebookEdit: 'Editing a file',
  Grep: 'Searching the code', Glob: 'Searching the code', LS: 'Searching the code',
  WebFetch: 'Searching the web', WebSearch: 'Searching the web',
};
// a shell command by what it runs, once the cd, pushd, Set-Location and VAR=value steps in front are gone
function commandPhrase(cmd) {
  let c = oneLine(cmd).replace(/^["']|["']$/g, '');
  for (let i = 0; i < 6; i++) {
    const next = c.replace(/^(?:cd|pushd|Set-Location|sl)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;|\|\|)\s*/i, '')
      .replace(/^(?:\$env:)?[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s*;?\s*/, '').replace(/^(?:export|set)\s+[A-Za-z_]\w*=\S*\s*(?:&&|;)\s*/i, '');
    if (next === c) break;
    c = next;
  }
  if (/^git\b/i.test(c)) return 'Checking git history';
  if (/^(?:npm\s+(?:run\s+)?test\b|npx\s+(?:vitest|jest|mocha|playwright\s+test)\b|vitest\b|jest\b|mocha\b|pytest\b|python\d?\s+-m\s+pytest\b|node\s+(?:--test\b|\S*\btests?[\\/]))/i.test(c)) return 'Running tests';
  if (/^(?:npm\s+run\s+(?:build|typecheck)\b|(?:npx\s+)?(?:vite\s+build|tsc)\b|(?:yarn|pnpm)\s+(?:run\s+)?build\b|cargo\s+build\b|dotnet\s+build\b)/i.test(c)) return 'Building the app';
  if (/^(?:npm\s+(?:ci|install|i)\b|(?:yarn|pnpm)\s+install\b|pip\d?\s+install\b)/i.test(c)) return 'Installing packages';
  return 'Running a command';
}
export function plainLive(line) {
  let s = oneLine(line);
  if (!s) return '';
  let last = null;
  for (const m of s.matchAll(TOOL_RE)) last = m;
  if (last) {
    const name = last[1];
    if (name === 'Bash' || name === 'PowerShell') return commandPhrase(s.slice(last.index + last[0].length).replace(/^:\s*/, ''));
    return TOOL_PHRASE[name] || 'Running a command';
  }
  s = s.replace(/^finished:\s*/i, '');
  return capital(tidy(scrub(s)));
}

// ---------- plainSeat ----------

// the seat name a row's seat field starts with: 'worker-18 (steward, HQ task ..., QA)' -> 'worker-18'. Streamer mode's
// label for a seat (dashboard/lib/streamer.js KINDS.worker, 'Run slot 3') is kept whole: its first word alone names no one
const SLOT_LABEL = /^Run slot [1-9]\d{0,6}(?![\w.-])/;
export function plainSeat(text) {
  const s = oneLine(text).replace(/^(?:from|by|seat)\s*:\s*/i, '');
  const lab = SLOT_LABEL.exec(s);
  if (lab) return lab[0];
  const m = /^[A-Za-z][\w.-]*/.exec(s);
  const name = m ? m[0].replace(/[.-]+$/, '') : '';
  return name && !HAS_TASK_ID.test(name) && !/^mq-/i.test(name) && !HAS_SHA.test(name) ? name : '';
}
