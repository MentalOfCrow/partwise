// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The words of a Needs you item (the item model is the header of tools/lib/needs-you.mjs): one plain line per item,
// the project's plain name first, then what is asked. No task ids, part numbers, commands, paths, file names, branch
// names, shas, rule codes, logs or stack traces: those stay in the item's own fields and details. Voice: short,
// honest, a little dry, never corporate.
//
//   plainText(text, max)                  the text scrubbed to plain words (a blocked call reads as a sentence, paths,
//                                         commands, routes, branches, shas, task and part ids, links and file names are
//                                         cut whole), at most max characters, cut at a sentence or a word
//   taskWords(title)                      a part's or task's title as the short name a line quotes ('' for none)
//   askLine(text)                         what is asked: a land, merge, rebase, push or restart ask that names a command
//                                         becomes one short question ("Can it push its branch?"); anything else is
//                                         plainText of it
//   projectWords(project, names)          the plain project name: the registry's name (names: a Map of the lower-case id
//                                         or folder name to it; 'project-a (Project A)' reads 'Project A'), else the id in
//                                         words ('project-a' reads 'Project A'); '' for none
//   oneQuestion(text)                     { ask, more }: the text's first sentence that asks (or its first sentence as a
//                                         question) and a short next sentence
//   questionLine({ name, text })          a question item's line: "<name>: <the question>? (<more>)"
//   landLine({ name, title })             a land approval's line: "<name>: "<work>" passed review. Land it?"
//   holdLine({ name, title, reason })     a guard hold's line: "<name>: the guard paused "<work>" (<why>). Resume or stop?"
//   EMPTY                                 the empty-state words: all, questions, guardHolds, landApprovals
//   plainProblems(text)                   [] or what a line must not carry: a task id, a sha, a rule code, a file name,
//                                         an em or en dash (the tests check every line with it)
// Pure: no imports, no file reads.
export const LINE_MAX = 280;
export const QUESTION_MAX = 200;   // the Inbox shows two lines of a card; the item's details keep the rest
export const NAME_MAX = 50;

export const EMPTY = Object.freeze({
  all: 'Nothing needs you right now. Enjoy it, it never lasts.',
  questions: 'No questions. The seats are figuring it out on their own.',
  guardHolds: 'No guard holds. Everyone is behaving, for once.',
  landApprovals: 'Nothing is waiting on your yes to land.',
});

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const TASK_ID = String.raw`\d{8}-\d{4}-[0-9a-z]{4}`;
const CMD_WORDS = String.raw`(?:node|npm|npx|git|pwsh|powershell|python|bash|cargo)`;
const EXT = String.raw`(?:mjs|cjs|js|ts|tsx|jsx|md|json|jsonl|txt|log|ps1|cmd|bat|sh|py|rs|html|css|ya?ml|toml|lock|env)`;
// a branch name (agents/<seat>/<topic>, feature/..., fix/...); a comma, semicolon, bracket, quote or a full stop, colon,
// ! or ? at its end is the sentence's
const BRANCH = String.raw`(?:agents|hold|backup|origin|feature|fix|release)\/[^\s,;()"'\x60]*[^\s,;()"'\x60.:!?]`;
const NAMED_BRANCH_RE = new RegExp(String.raw`(?:\bbranch\s+)?(?:^|(?<=\s|\(|"|'))${BRANCH}`, 'gi');
const LONE_ID_RE = new RegExp(String.raw`(?<![\w\\/.-])${TASK_ID}(?![\w\\/-]|\.\w)`, 'gi');
// an HTTP route with its method ("POST /api/v2/needs-you/ack") or an /api/ route alone goes whole
const ROUTE_RE = /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/[^\s()]*?(?=[.,;:?!)"']*(?:\s|$))/g;
const API_RE = /(^|[\s("'])\/api\/[^\s()]*?(?=[.,;:?!)"']*(?:\s|$))/gi;
// a sha (7 or more hex characters with a digit and a letter among them, or any after head, commit or sha) with its label
const SHA_WORD_RE = /\b(?:head|commit|sha)\s+[0-9a-f]{7,64}\b(?!-\d{4}-)|(?:\b(?:head|commit|sha|at)\s+)?\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/gi;
const PLACEHOLDER = '(?:file|part|task|branch|command|link)';
// a drive path whose folders may hold single spaces (each folder ends at a slash); its last part (the file) holds none
const SEG_FIRST = String.raw`[^\\/\r\n:*?"<>|,;\s]+`;
const SEG_MORE = String.raw`(?!(?:and|or|then|but|with|from|to|in|on|at|of|for|nor)\b)[^\\/\r\n:*?"<>|,;\s.]+`;
const SPACED_PATH_RE = new RegExp(String.raw`\b[A-Za-z]:[\\/](?:${SEG_FIRST}(?: ${SEG_MORE})*[\\/])*[^\\/\s:*?"<>|,;()]*`, 'g');
const pathWords = (p) => (new RegExp(String.raw`[\\/]tasks[\\/]${TASK_ID}[\\/]parts[\\/]\d+[\\/]`, 'i').test(p) ? "a file in a part's output folder"
  : /[\\/]$/.test(p) ? 'a folder' : 'a file');
// the dispatcher's one blocked call (dispatch.mjs needsInputOf: "<Tool> was blocked: <what>."), its tool in words
const TOOL_WORDS = { edit: 'edit of', multiedit: 'edit of', notebookedit: 'edit of', write: 'write to', read: 'read of', glob: 'search of', grep: 'search of' };
const BLOCKED_RE = /\b(Edit|MultiEdit|NotebookEdit|Write|Read|Bash|PowerShell|WebFetch|WebSearch|Glob|Grep) was blocked: (.+?)(?=\.(?:\s|$)|$)/g;
function commandKind(cmd) {
  const c = String(cmd).toLowerCase();
  if (/\bdeploy|\bpublish/.test(c)) return /\bpush\b/.test(c) ? 'push that deploys' : 'deploy';
  if (/\bpush\b/.test(c)) return 'push';
  if (/\bmerge\b/.test(c)) return 'merge';
  if (/\brebase\b/.test(c)) return 'rebase';
  if (/(^|\s)(?:rm|del|remove-item|rmdir)\s/.test(c)) return 'delete';
  return 'command';
}
function blockedWords(tool, what) {
  const t = String(tool).toLowerCase();
  if (t === 'bash' || t === 'powershell') return `A seat's ${commandKind(what)} was blocked`;
  if (t === 'webfetch') return "A seat's fetch of a link was blocked";
  if (t === 'websearch') return "A seat's web search was blocked";
  const p = String(what).trim();
  return `A seat's ${TOOL_WORDS[t] || 'call on'} ${/^[A-Za-z]:[\\/]/.test(p) ? pathWords(p) : 'a file'} was blocked`;
}
const COUNT_WORDS = ['two', 'three', 'four'];
const plural = (w) => (/^branch$/i.test(w) ? 'branches' : `${w.toLowerCase()}s`);

export function plainText(text, max = LINE_MAX) {
  let s = String(text ?? '');
  // markup, code and logs
  s = s.replace(/<!--[\s\S]*?(-->|$)/g, ' ').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  s = s.split(/\r?\n/).filter((l) => !/^\s*at\s+\S+.*\(.*:\d+:\d+\)\s*$/.test(l) && !/^\s*[$>]\s/.test(l)).join(' ');
  s = s.replace(/^\s*#+\s*/gm, '').replace(/(^|\s)[*_>#-]+\s/g, '$1').replace(/\*\*|__/g, '');
  // a blocked call reads as a sentence; a drive path is one file, cut before any later step reads its pieces
  s = s.replace(BLOCKED_RE, (m, tool, what) => blockedWords(tool, what));
  s = s.replace(SPACED_PATH_RE, (m) => ` ${pathWords(m)}${/\.$/.test(m) ? '.' : ''} `);
  // commands: a command word and its arguments up to the end of the clause
  s = s.replace(new RegExp(String.raw`\b${CMD_WORDS}\s+[^?!,;\n]*?(?=[?!,;]|\.(?:\s|$)|$)`, 'gi'), ' a command ');
  s = s.replace(ROUTE_RE, ' ').replace(API_RE, '$1 ');
  s = s.replace(NAMED_BRANCH_RE, ' a branch ');
  s = s.replace(SHA_WORD_RE, ' ');
  // task and part ids: "task <id> part <n>", "<id>/<n>", "task <id>", a bare id
  s = s.replace(new RegExp(String.raw`\b(?:(?:task|part)\s+)?${TASK_ID}(?:\s+part\s+\d+|\/\d+)`, 'gi'), ' a part ');
  s = s.replace(new RegExp(String.raw`\btask\s+${TASK_ID}`, 'gi'), ' a task ');
  s = s.replace(LONE_ID_RE, ' ').replace(new RegExp(TASK_ID, 'gi'), ' ');
  s = s.replace(/\bparts\s+\d+(?:(?:\s*,\s*|\s+and\s+|\s+to\s+)\d+)*/gi, ' parts ').replace(/\bpart\s+#?\d+/gi, ' a part ').replace(/\bp\d+\b/gi, ' ');
  // paths, links and file names
  s = s.replace(/%\w+%[\\/]\S*/g, ' a file ').replace(/\b[A-Za-z]:[\\/]\S*/g, ' a file ').replace(/\bhttps?:\S+/gi, ' a link ');
  s = s.replace(/(^|\s|\(|"|')\S*[\\/]\S*?(?=[.,;:?!)"']*(?:\s|$))/g, '$1 a file ');
  s = s.replace(new RegExp(String.raw`\b[\w.-]+\.${EXT}\b`, 'gi'), ' a file ');
  s = s.replace(/[\\/]/g, ' ');
  // tidy what the cuts left
  s = oneLine(s)
    .replace(new RegExp(String.raw`\(\s*(?:a ${PLACEHOLDER})?\s*\)`, 'gi'), ' ')
    .replace(new RegExp(String.raw`\b(a ${PLACEHOLDER})(?:\s+\1)+\b`, 'gi'), '$1')
    .replace(/\b(?:file|on file|in file)\s+a file\b/gi, 'a file')
    .replace(new RegExp(String.raw`\b(${PLACEHOLDER})\s+(a \1)\b`, 'gi'), '$2')
    .replace(new RegExp(String.raw`\ba (${PLACEHOLDER})((?:\s*,\s*a \1)*)\s+and\s+a \1\b`, 'gi'), (m, w, more) => `${COUNT_WORDS[(more.match(/,/g) || []).length] || 'several'} ${plural(w)}`)
    .replace(new RegExp(String.raw`\b(a|an|the)\s+(a ${PLACEHOLDER})\b`, 'gi'), '$2');
  s = oneLine(s).replace(/,\s*(?=\()/g, ' ').replace(/\s+-(?=\s*(?:[(),;:.!?]|$))/g, '');
  s = oneLine(s).replace(/\s+([,.;:?!])/g, '$1').replace(/([,;:])(?=[.?!])/g, '').replace(/[,;](?=:)/g, '').replace(/^[\s,.;:]+/, '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 3);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return end > max / 2 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}...`;
}

// a title as the quoted name a line uses: plainText of it, no quotes, at most NAME_MAX characters cut at a word
export function taskWords(title) {
  let s = oneLine(plainText(String(title ?? ''), 400).replace(/["“”]/g, ' ')).replace(/[\s.,;:!?-]+$/, '');
  if (!/[A-Za-z]{2}/.test(s.replace(new RegExp(String.raw`\ba ${PLACEHOLDER}\b`, 'gi'), ' '))) return '';
  if (s.length > NAME_MAX) s = `${s.slice(0, NAME_MAX - 3).replace(/\s+\S*$/, '').replace(/[\s,;:.-]+$/, '')}...`;
  return s;
}

// an ask, not a report: a question, a may-I, an approval or a blocked call; one that names a command reads as its intent
const ASKING = /\?|^(?:may|can|could|should|shall) i\b|\bapprove\b|\ballow\b|\bok to\b|\bpermission\b|\bwas blocked\b/i;
const COMMANDISH = new RegExp(String.raw`\b${CMD_WORDS}\s+\S|[A-Za-z]:[\\/]|\S[\\/]\S|\.${EXT}\b`, 'i');
const INTENTS = [
  [/\bland(?:s|ing)?\b(?!\s+pages?\b)/i, 'Can it land its branch?'],
  [/\bmerg(?:e|es|ing)\b/i, 'Can it merge its branch?'],
  [/\brebas(?:e|es|ing)\b/i, 'Can it rebase its branch?'],
  [/\bpush(?:es|ing)?\b(?!\s+notifications?\b)/i, 'Can it push its branch?'],
  [/\brestart(?:s|ing)?\b/i, 'Can it restart a server?'],
];
export function askLine(text) {
  const t = oneLine(text);
  if (ASKING.test(t) && COMMANDISH.test(t)) for (const [re, line] of INTENTS) if (re.test(t)) return line;
  const s = plainText(t).replace(/^[a-z]/, (c) => c.toUpperCase());
  return COMMANDISH.test(t) && s.split(/\s+/).filter((w) => !/^(a|an|the|command|file|run|may|i|to|it|this)$/i.test(w.replace(/\W/g, ''))).length < 2 ? 'Can it run a command?' : s;
}

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const titleCase = (s) => s.split(' ').map(cap).join(' ');
export function projectWords(project, names = null) {
  const raw = oneLine(project);
  if (!raw) return '';
  const base = raw.split(/[\\/]+/).filter(Boolean).pop() || raw;
  const hit = names && typeof names.get === 'function' ? names.get(raw.toLowerCase()) || names.get(base.toLowerCase()) : null;
  const name = oneLine(hit || '');
  const alias = /\(([^()]+)\)\s*$/.exec(name);   // 'project-a (Project A)': the plain name is the one in brackets
  const plain = oneLine(alias ? alias[1] : name);
  if (plain) return /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(plain) ? titleCase(plain.replace(/[-_]+/g, ' ')) : plain;
  return /^[a-z0-9]+(?:[-_\s][a-z0-9]+)*$/i.test(base) ? titleCase(base.replace(/[-_]+/g, ' ')) : taskWords(base);
}

// what a line must never carry, cut: commands, paths, file names, branches, ids and shas; one line of at most max
const SHA_RE = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/gi;
function scrub(text, max = QUESTION_MAX) {
  const s = oneLine(plainText(String(text ?? '').replace(SHA_RE, ' '), 1000)).replace(/\(\s*\)/g, ' ').replace(/\s+([,.;:?!)])/g, '$1').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 3).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '')}...`;
}
// the first word of an ask after "<name>: " starts lower case when it is a plain sentence word; a name keeps its capital
const STARTERS = new Set(['may', 'can', 'could', 'should', 'shall', 'would', 'will', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'has', 'have',
  'what', 'which', 'how', 'when', 'where', 'why', 'who', 'please', 'ok', 'okay', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'we', 'you',
  'there', 'want', 'need', 'keep', 'use', 'add', 'drop', 'run', 'go', 'let', 'pick', 'choose', 'confirm', 'approve', 'allow', 'asks', 'a', 'an']);
const lowerFirst = (s) => s.replace(/^([A-Z][a-z]*)\b/, (w) => (w !== 'I' && STARTERS.has(w.toLowerCase()) ? w.toLowerCase() : w));
const head = (name) => (oneLine(name) ? `${oneLine(name)}: ` : '');
const bracket = (s) => (s ? ` (${s.replace(/^\(|\)$/g, '').replace(/[.\s]+$/, '')})` : '');
const quoted = (title, fallback) => { const w = taskWords(title).replace(/"/g, "'"); return w ? `"${w}"` : fallback; };
// at most QUESTION_MAX characters, cut at a word; a bracket the cut leaves open is closed
function fit(s) {
  if (s.length <= QUESTION_MAX) return s;
  const cut = s.slice(0, QUESTION_MAX - 4).replace(/\s+\S*$/, '').replace(/[\s,;:(]+$/, '');
  return `${cut}...${(cut.match(/\(/g) || []).length > (cut.match(/\)/g) || []).length ? ')' : ''}`;
}

export function oneQuestion(text) {
  const s = scrub(askLine(text), 600);
  const parts = s.split(/(?<=[.?!])\s+/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return { ask: '', more: '' };
  const i = Math.max(0, parts.findIndex((x) => /\?$/.test(x)));
  const ask = parts[i].replace(/[.!:;,\s]+$/, '').replace(/\?*$/, '?');
  const next = parts[i + 1] && parts[i + 1].length <= 80 ? parts[i + 1] : '';
  return { ask: ask === '?' ? '' : ask, more: next };
}
export function questionLine({ name = null, text = '', fallback = 'what should happen next?' } = {}) {
  const { ask, more } = oneQuestion(text);
  const q = ask || fallback;
  return fit(`${head(name)}${name ? lowerFirst(q) : cap(q)}${bracket(more && lowerFirst(more))}`);
}
export function landLine({ name = null, title = '' } = {}) {
  const work = quoted(title, name ? 'this work' : 'This work');
  return fit(`${head(name)}${work} passed review. Land it?`);
}
export function holdLine({ name = null, title = '', reason = '' } = {}) {
  const why = scrub(reason, 90).replace(/[.;:,\s]+$/, '');
  const what = `the guard paused ${quoted(title, 'a part')}${why ? bracket(lowerFirst(why)) : ' and did not say why'}`;
  return fit(`${head(name)}${name ? what : cap(what)}. Resume or stop?`);
}

// the plain check ----------
// hyphenated words that are plain English, never a code
export const PLAIN_HYPHENS = new Set(['follow-up', 'sign-in', 'sign-up', 'log-in', 'e-mail', 'built-in', 'add-on', 'opt-in', 'check-in', 'set-up', 're-run', 'one-off', 'read-only', 'up-to-date', 'real-time', 'long-term', 'short-term', 'well-known', 'day-to-day', 'end-to-end', 'full-time', 'part-time']);
const FILE_RE = new RegExp(String.raw`\b[\w.-]+\.${EXT}\b`, 'i');
export function plainProblems(text) {
  const s = String(text ?? '');
  const out = [];
  if (new RegExp(TASK_ID, 'i').test(s)) out.push('a task id');
  if (/\b[0-9a-f]{7,}\b/i.test(s)) out.push('a sha');
  if ((s.match(/\b[a-z0-9]+(?:-[a-z0-9]+)+\b/g) || []).some((w) => !PLAIN_HYPHENS.has(w))) out.push('a rule code');
  if (FILE_RE.test(s)) out.push('a file name');
  if (/[\u2013\u2014]/.test(s)) out.push('an em or en dash');
  return out;
}
