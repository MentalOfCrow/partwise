// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The one
// scrum-style line per task and per part that seat cards, the Working panel, task rows, Done since you looked and the
// chat task lines show first, the way an engineer says it to a product manager in a stand-up: product, what, and why,
// in at most 14 words ('HQ: making stuck fixes restart themselves, so work does not wait for main'). The full title
// stays in Details. Pure ESM that imports only ./plain-title.js and ./project-labels.js, so the view models (vm/tasks.js,
// the app bundle (lib/format.ts), the server (tools/lib/dispatch.mjs keeps the planner's line,
// and the Node tests (tests/ui/project-labels.mjs) load this one copy.
// no product, project or folder name is written here. The product word comes from the user's own projects
// (vm/project-labels.js: the configured or registry names, matched on a project's id, name or folder), else from the
// folder's own name in words ('my-app' reads 'My app'), else HQ, Partwise's own label. productOf, fallbackSummary,
// summaryOf and whatLine take the project list as their last argument; without one they read the list the dashboard
// set (project-labels.js setProjects).
//   SUMMARY_MAX_WORDS         14
//   summaryProblems(text)     why a line may not stand as a summary, [] when it may: empty, over 14 words, no product
//                             first ('<Product>: ...'), a task code (AB1, CD25, AB-015), a review id
//                             (DR-YYYY-MM-DD-2), a task, mq- or night id, a sha, a file name or a path, a branch, a 'lines
//                             1-4' reference, a suite or rule name, an em or en dash
//   fallbackSummary(x, task?, projects?) the deterministic line for anything without a clean one: '<Product>: <plain
//                             what>', the product from x.project or x.cwd (else the task's): a configured project's name,
//                             else the folder's own name in words, else HQ; the what from plainTitle with codes, ids, file
//                             names and line references
//                             out, a leading imperative as present tense ('Verify' reads 'verifying'), cut at a word
//                             boundary so the whole line is at most 14 words
//   summaryOf(x, task?, projects?) x's own line (summaryLine, else a string summary) when summaryProblems finds nothing,
//                             else the fallback; a part (task given) without a project uses its task's, and a part whose
//                             title leaves no words reads its task's line
//   cleanSummary(text)        the line when summaryProblems finds nothing, else null: what dispatch.mjs saves
//   productOf(x, task?, projects?) the product word the fallback starts with
//   waitingWords(part, parts?, ctx?) what a part that has not started waits for, in plain words, never an id: 'waiting
//                             for a free seat', 'waiting for an earlier step', 'waiting for another task to finish with the
//                             same files', ... (plainLive on any other reason)
// A Working card must never read 'My app: AB-: o...' or 'next: AB-CODE1:: one export ...', so a
// task code is letters and digits joined by hyphens and leaves whole (AB-CODE1, CD-CODE2, XYZ5, ABC3B, HQ-FIX3), so
// '# Task AB-CODE1: one export button ...' reads 'My app: one export button ...' and a part's 'AB-CODE2 part 2
// (engineer): Part 2: one export ...' reads 'My app: one export ...'; a code stub ('AB-') or a double colon never stands.
//   whatLine(x)               the fallback's plain what with no product ('one export of the reports page'), '' when nothing
//                             plain is left: the next line under a seat's line on the cards and the Working panel
// every wait line says the dispatcher's real reason in its own words, and 'all seats busy' only when
// every enabled seat is busy.
//   waitKind(why)             the kind of a dispatcher wait reason: paused, disk, memory, browser, review, hold, limit,
//                             dependency, critic, held-for, cap, seat, persona, night, or '' (another reason; none). The
//                             scheduler's 'part 2 waits (keep-busy): ...; 3 free seats, 1 ready unit' is read without its
//                             head and its counts, so a strategy's name never reads as busy.
//   capLine(cap)              the worker cap in force: 'HQ is held to 4 workers right now (for a GPU render)'. cap
//                             { maxWorkers, by, note, mode } (tools/lib/resources.mjs capOrigin): who set it is cap.by, else
//                             the '<who>:' its note opens with after a date and time ('22 Oct 13:55 main: ...'), else the
//                             mode ('vacation mode'); the note says its first clause in plain words (no date, code, id or
//                             file; a leading '4 workers' goes, as the line already says it), at most 10 words, and only
//                             when it speaks of workers or the cap. 'Partwise is at its worker cap right now' without a cap.
//   capWait(cap, at?)         'waiting: HQ is held to 4 workers right now (for a GPU render). Starts when a slot
//                             frees.' (', about 17:40' before the stop when at, an local clock, is given)
//   waitingWords' ctx { cap, at }: a worker cap wait reads capWait while seats are free (cap.freeSeats not 0), 'waiting for a
//                             free seat' when every enabled seat is busy (cap.freeSeats 0)
// Product work run from the HQ folder must not read 'HQ: my-app My App ...', so a code may carry its project
// after a hyphen in lower case and leaves whole with it (AB1-my-app, for a project the user has, by its id, name or
// folder), and when the folder names no project (HQ's own, the projects root, none) the title does, x's own before its
// task's: a code with its project ('Task AB1-my-app: My App export' reads 'My App: export, ...'), else a leading
// '<Project>:' once a code-led prefix is gone ('My App: write the export guide', filed under project hq, reads 'My App:
// writing the export guide'). A project
// folder still wins; a folder no project names reads as its own name in words once the title had its say.
// A task's own line is task.summaryLine on disk (task.summary is the report run's record); a part's is part.summary.

import { plainTitle, plainLive } from './plain-title.js';
import { HQ_LABEL, projectEntries, projectOf as projectIn, folderLabel, namesHq, wordSource, slugSource, startsWithProject } from './project-labels.js';

export const SUMMARY_MAX_WORDS = 14;
const str = (v) => (typeof v === 'string' ? v : '');
const oneLine = (s) => str(s).replace(/\s+/g, ' ').trim();
const wordsOf = (s) => oneLine(s).split(' ').filter(Boolean);

// ---------- what no summary may hold ----------
// a task code: letters and digits with a digit, joined by hyphens, whole (AB1, CDEF2, GH7, J25, K2A, M32b, Q22F, R12,
// STU3B, AB-015, CD-012; AB-CODE1, CD-CODE2, HQ-CODE3): a capital, capitals and hyphens up to its first digit,
// then capitals, digits and hyphenated parts, a small letter at the end; then its project after a hyphen, in lower
// case (AB1-my-app), so the code leaves whole and its project word never stands alone. The tail takes only the
// user's own projects (rulesOf below builds it from vm/project-labels.js); summaryProblems reads a code without it
// (a code is a code with or without its tail)
const CODE_HEAD = '[A-Z](?:[A-Z]|-(?=[A-Z0-9]))*\\d[A-Z0-9]*(?:-[A-Z0-9]+)*[a-z]?';
const codeOf = (tail = '') => `(?:${CODE_HEAD}${tail})`;
const CODE = codeOf();
// what a code cut in two leaves ('AB-' before a colon, a space or the end)
const STUB_RE = /\b[A-Z][A-Z0-9]*-(?![A-Za-z0-9])/g;
// a dated id: the daily review's DR-YYYY-MM-DD-2
const DATED = '[A-Z]{1,6}-\\d{4}-\\d{2}-\\d{2}(?:-\\d+)?';
const TASK_ID = '(?:[a-z]+-)?\\d{8}-\\d{4}-[0-9a-f]{4}';
const NIGHT_ID = '\\d{4}-\\d{2}-\\d{2}-[a-z][a-z0-9]*(?:-[a-z0-9]+)*-\\d+';
const SHA = '(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}';
const FILE = '[\\w@~%+-]+(?:\\.[\\w-]+)*\\.(?:mjs|cjs|js|jsx|ts|tsx|json|jsonl|md|mdx|css|scss|html?|py|ps1|psm1|cmd|bat|sh|txt|ya?ml|toml|lock|log|csv|tsv|sql|env|ini|cfg|xml|svg|png|jpe?g|gif|webp|pdf|docx?|xlsx?|pptx?|zip|exe|dll)';
const FILE_RE = new RegExp(`\\S*\\b${FILE}\\b`, 'gi');
// framework names that only look like a file
const NOT_FILES = new Set(['node.js', 'next.js', 'nuxt.js', 'vue.js', 'react.js', 'chart.js', 'three.js', 'express.js', 'd3.js', 'angular.js']);
const fileNames = (s) => [...s.matchAll(FILE_RE)].map((m) => m[0]).filter((m) => !NOT_FILES.has(m.toLowerCase().replace(/^\W+/, '')));
// a 'lines 1-4' reference: line or lines with numbers (acceptance lines 2 and 3, line 162, lines 1 to 3)
const LINE_REF = '\\b(?:acceptance\\s+)?lines?\\s+\\d+(?:\\s*(?:-|to|and|,|&)\\s*\\d+)*\\b';
// a path: a backslash, a drive, a leading slash, two slashes, or one slash after a code folder (tools/lib)
const FOLDERS = 'tools|tests|docs|dashboard|lib|src|app|app-src|runtime|tasks|comms|context|components|pages|api|vm|scripts|dist|public|assets|config|users|node_modules';
const PATH_RES = [/\\/, /\b[A-Za-z]:\//, /(?:^|[\s(])\.{0,2}\/[\w.-]/, /\b[\w.-]+\/[\w.-]+\/[\w.-]*/, new RegExp(`\\b(?:${FOLDERS})\\/[\\w.-]`, 'i')];
// English words with two or more hyphens that are no suite or rule name
const COMPOUNDS = new Set(['end-to-end', 'up-to-date', 'out-of-date', 'day-to-day', 'face-to-face', 'one-to-one', 'one-on-one', 'step-by-step',
  'word-of-mouth', 'state-of-the-art', 'back-to-back', 'end-of-day', 'end-of-week', 'end-of-month', 'pay-as-you-go', 'side-by-side',
  'all-in-one', 'ready-to-use', 'easy-to-use', 'out-of-the-box', 'top-of-mind', 'behind-the-scenes', 'peer-to-peer', 'plug-and-play',
  'work-in-progress', 'up-to-the-minute']);
// English words with one hyphen that may follow 'suite', 'rule' or 'spec' and are no name ('the suite re-run')
const HYPHEN_WORDS = new Set(['re-run', 're-runs', 'follow-up', 'follow-ups', 'set-up', 'sign-in', 'opt-in', 'check-in', 'read-only', 'built-in',
  'add-on', 'log-in', 'pop-up', 'roll-out', 'run-time', 'clean-up']);
// a suite or rule name: kebab-case with two or more hyphens (ui-plain-sweep, made-up-rule-name), a snake_case or
// camelCase name (MADE_UP_NAME, plannerPrompt), a hyphenated name before 'suite', 'rule' or 'spec', or one after it
// ('suite guard-api', the main-red unit's title)
const KEBAB_RE = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}\b/g;
const IDENT_RE = /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|\b[a-z]{2,}[A-Z][A-Za-z0-9]*\b/;
const NAMED_RE = /\b[a-z]\w*-[\w-]+\s+(?:suite|rule|spec)s?\b/i;
const AFTER_RE = /\b((?:the|a|an)\s+)?(suite|rule|spec)(s?)\s+([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/gi;
const plainHyphen = (w) => COMPOUNDS.has(w.toLowerCase()) || HYPHEN_WORDS.has(w.toLowerCase());
const namedAfter = (s) => [...s.matchAll(AFTER_RE)].some((m) => !plainHyphen(m[4]));
// an em or en dash, and an ellipsis character, as \u escapes in regex literals so neither this file nor the app bundle
// holds one: the bundler's minifier folds String.fromCharCode(0x2013, 0x2014) into the characters themselves, and
// phase2's "no em or en dashes in the app scripts" reads the built chunks and failed on them (mq-<task-id>);
// plain-title.js escapes the same way
const DASH_RE = /[\u2013\u2014]/;
const DASHES_RE = /\s*[\u2013\u2014]\s*/g;
const TRAILING_DOTS_RE = /(?:\.\.\.|\u2026)+\s*$/;

const CHECKS = [
  [new RegExp(`\\b${DATED}\\b`), 'a review id'],
  [new RegExp(`\\b${TASK_ID}\\b`, 'i'), 'a task id'],
  [new RegExp(`\\b${NIGHT_ID}\\b`, 'i'), 'a night item id'],
  [/\bmq-[\w-]*/i, 'a merge queue id'],
  [{ test: (s) => new RegExp(`\\b${CODE}\\b`).test(s) || new RegExp(STUB_RE.source).test(s) }, 'a task code'],
  [/:\s*:/, 'a double colon'],
  [new RegExp(`\\b${SHA}\\b`), 'a sha'],
  [/\bagents\/\S*/, 'a branch'],
  [{ test: (s) => fileNames(s).length > 0 }, 'a file name'],
  [{ test: (s) => PATH_RES.some((re) => re.test(s)) }, 'a path'],
  [new RegExp(LINE_REF, 'i'), 'a line reference'],
  [{ test: (s) => [...s.matchAll(KEBAB_RE)].some((m) => !COMPOUNDS.has(m[0].toLowerCase())) || IDENT_RE.test(s) || NAMED_RE.test(s) || namedAfter(s) }, 'a suite or rule name'],
  [DASH_RE, 'an em or en dash'],
];
// '<Product>: ' first: a capitalised name of one to three words before a colon (HQ, My App, My App web)
const PRODUCT_FIRST_RE = /^[A-Z][\w&+.'-]*(?: [\w&+.'-]+){0,2}: \S/;

/**
 * Why text may not stand as a summary; [] when it may.
 * @param {unknown} text
 * @returns {string[]}
 */
export function summaryProblems(text) {
  const s = oneLine(text);
  if (!s) return ['empty'];
  const out = [];
  const n = wordsOf(s).length;
  if (n > SUMMARY_MAX_WORDS) out.push(`over ${SUMMARY_MAX_WORDS} words (${n})`);
  if (!PRODUCT_FIRST_RE.test(s)) out.push('no product first');
  for (const [re, why] of CHECKS) if (re.test(s)) out.push(why);
  return out;
}
/**
 * The planner's line as one line when summaryProblems finds nothing, else null (the fallback takes over): what
 * tools/lib/dispatch.mjs saves as task.summaryLine and part.summary.
 * @param {unknown} text
 * @returns {string | null}
 */
export function cleanSummary(text) {
  const s = oneLine(text);
  return s && !summaryProblems(s).length ? s : null;
}

// ---------- the product ----------
// the rules that read the user's own projects (vm/project-labels.js), built once per project list: a code's
// project tail (any id, name or folder of a project, in lower case), the code-led prefix that carries it, and a title's
// leading '<Project>:' (or 'hq:'). No product, project or folder name is written in this file.
const TITLE_LEAD = '^(?:(?:[Tt]ask|[Ff]leet brief|[Dd]irect brief|[Nn]ight task)\\s+)?';
const leadOf = (code) => new RegExp(`${TITLE_LEAD}(?:${code}|[A-Z]{2,6} \\d{1,3}[a-z]?)(?:\\s+(?:[Ll]ines?|[Pp]arts?|[Ii]tems?)\\s+\\d+(?:\\s*(?:-|to|and|,|&)\\s*\\d+)*)?(?:\\s*\\([^()]*\\))?\\s*[:.]\\s*`);
const byLength = (a, b) => b.length - a.length;
const RULES = new Map();
const RULES_MAX = 16;
/**
 * The project rules for a list of projects (rows or entries; the list the dashboard set when none is given).
 * @param {unknown} [projects]
 */
function rulesOf(projects) {
  const entries = projectEntries(projects);
  const key = entries.map((e) => `${e.label}\u0001${e.words.join('\u0002')}`).join('\u0003');
  const hit = RULES.get(key);
  if (hit) return hit;
  const slugs = [...new Set(entries.flatMap((e) => e.words.map(slugSource)).filter(Boolean))].sort(byLength);
  const words = [...new Set(entries.flatMap((e) => e.words.map(wordSource)).filter(Boolean)), 'hq'].sort(byLength);
  const tail = slugs.length ? `(?:-(?:${slugs.join('|')})(?![\\w-]))?` : '';
  const code = codeOf(tail);
  const R = {
    entries,
    codeG: new RegExp(`\\b${code}\\b`, 'g'),
    lead: leadOf(code),
    // the product a title names first: a code with its project after the hyphen ('Task AB1-my-app: ...'), else
    // a leading '<Project>:' or '<Project> web:' (app, site, portal, website) once a code-led prefix is gone
    titleCode: new RegExp(`${TITLE_LEAD}(${code})`),
    codeTail: slugs.length ? new RegExp(`-(${slugs.join('|')})$`) : null,
    titleProduct: new RegExp(`^(${words.join('|')})(?:\\s+(?:web|app|site|portal|website))?\\s*:(?=\\s|$)`, 'i'),
  };
  if (RULES.size >= RULES_MAX) RULES.delete(RULES.keys().next().value);
  RULES.set(key, R);
  return R;
}
// a product word a line may open with ('<Product>: '): one to three words, a capital first, no mark the summary rules
// refuse; '' when a label cannot stand as one
const PRODUCT_WORD_RE = /^[A-Z][\w&+.'-]*(?: [\w&+.'-]+){0,2}$/;
function productWord(label) {
  const w = wordsOf(str(label).replace(/[^\w&+.' -]+/g, ' ')).slice(0, 3).join(' ');
  const s = w.charAt(0).toUpperCase() + w.slice(1);
  return PRODUCT_WORD_RE.test(s) ? s : '';
}
function titleProduct(x, R) {
  const raw = typeof x === 'string' ? x : x && typeof x === 'object' ? str(x.title) || str(x.text) : '';
  const line = (raw.split(/\r?\n/).find((l) => l.trim()) || '').replace(/^\s*#+\s*/, '').trim();
  const code = R.titleCode.exec(line)?.[1] || '';
  const word = (R.codeTail && R.codeTail.exec(code)?.[1]) || R.titleProduct.exec(line.replace(R.lead, ''))?.[1] || '';
  if (!word) return '';
  if (/^hq$/i.test(word)) return HQ_LABEL;
  return productWord(projectIn(word, R.entries)?.label);
}
function productIn(x, task, R) {
  const obj = x && typeof x === 'object' ? x : null;
  const where = [obj && obj.project, obj && obj.cwd, task && task.project, task && task.cwd].map(str).find((s) => s.trim()) || '';
  // a project the user has (project-labels.js leaves a worktree's seat folder out before it reads the path)
  const folder = productWord(projectIn(where, R.entries)?.label);
  if (folder && folder !== HQ_LABEL) return folder;
  return titleProduct(x, R) || titleProduct(task, R) || (namesHq(where) ? '' : productWord(folderLabel(where))) || HQ_LABEL;
}
/**
 * The product a task or part belongs to: from its project (a path, an id or a name) or cwd, else its task's. A
 * project the user has (its id, name or folder inside that path) reads its name. A worktree's seat folder
 * (worktrees\worker-8\...) never counts. When the folder is HQ's or names no project, the project its title
 * names (x's, else its task's) wins, so product work filed under the HQ folder reads its product; else the folder's
 * own name in words ('my-app' reads 'My app'); HQ when nothing names one (no folder, Home, HQ's own).
 * @param {any} x  a task, a part, a list row or a raw title
 * @param {any} [task]
 * @param {unknown} [projects]  the user's projects (config rows { id, name, path }, registry rows { id, name, root });
 *   the list the dashboard set (project-labels.js setProjects) when none is given
 * @returns {string}
 */
export function productOf(x, task = null, projects = null) {
  return productIn(x, task, rulesOf(projects));
}

// ---------- the fallback ----------
// a code-led prefix (rulesOf's lead, as its code carries a project tail): 'AB1 lines 1-4: ', 'Task AB2: ', 'AB3: ',
// 'UQ 7: ', 'Task AB-CODE1: ' and a part's 'AB-CODE2 part 2 (engineer): ' whole, its persona in brackets included
// imperatives a title often starts with; the fallback says them in the present tense, as a stand-up does
const VERBS = new Set(['add', 'allow', 'ask', 'audit', 'bring', 'build', 'check', 'clean', 'collect', 'compare', 'convert', 'create', 'cut', 'debug',
  'deploy', 'disable', 'draft', 'drop', 'enable', 'explain', 'find', 'finish', 'fix', 'give', 'harden', 'hide', 'implement', 'improve',
  'investigate', 'keep', 'land', 'let', 'make', 'measure', 'migrate', 'move', 'pick', 'polish', 'prepare', 'protect', 'publish', 'rebase',
  'recover', 'reduce', 'refactor', 'remove', 'rename', 'replace', 'research', 'restore', 'retry', 'rewrite', 'run', 'send', 'ship', 'show',
  'simplify', 'speed', 'stop', 'teach', 'tidy', 'translate', 'trim', 'turn', 'update', 'upgrade', 'use', 'verify', 'wire', 'write']);
const ING_EXCEPT = { debug: 'debugging' };
// a title that opens on one of these as a noun ('Fix for the footer', 'Update on pricing') keeps it
const NOUN_NEXT = new Set(['of', 'for', 'from', 'about', 'on', 'to', 'with', 'by', 'at', 'in', 'list', 'log', 'plan', 'notes', 'queue', 'report', 'unit',
  'size', 'sizes', 'time', 'times', 'page', 'card', 'cards', 'button', 'path', 'step', 'steps', 'script', 'scripts', 'job', 'jobs']);
function ing(word) {
  const w = word.toLowerCase();
  if (ING_EXCEPT[w]) return ING_EXCEPT[w];
  if (/ie$/.test(w)) return `${w.slice(0, -2)}ying`;
  if (/[^e]e$/.test(w)) return `${w.slice(0, -1)}ing`;
  // one vowel group ending consonant, vowel, consonant: run, stop, ship, cut
  if ((w.match(/[aeiou]+/g) || []).length === 1 && /[^aeiou][aeiou][b-df-hj-np-tvz]$/.test(w)) return `${w}${w.slice(-1)}ing`;
  return `${w}ing`;
}
// words a cut line never ends on ('through' and the other joining words a cut title left last, 'exported to the
// sheet through')
const TAIL = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'so', 'for', 'of', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'onto', 'than',
  'as', 'vs', 'via', 'per', 'any', 'its', 'their', 'his', 'her', 'our', 'your', 'my', 'is', 'are', 'was', 'be', 'that', 'which', 'who', 'while',
  'before', 'after', 'if', 'when', 'then', 'also', 'not', 'no', 'all', 'each', 'every', 'some', 'still', 'would', 'will', 'can', 'should',
  'through', 'across', 'between', 'without', 'within', 'toward', 'towards', 'during', 'until', 'upon', 'among', 'against']);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// the first line without its code-led prefix ('# Task: every task ...' reads '# every task ...'), so plainTitle's
// 70 characters go to words
const unled = (t, R) => (typeof t === 'string' ? t.replace(/^(\s*(?:#+\s*)?)([^\r\n]*)/, (m, pre, line) => pre + line.replace(R.lead, '')) : t);
// the plain what of a title: plainTitle, then no code, id, file name, path, line reference, rule name or dash left
function whatOf(x, R = rulesOf()) {
  const given = typeof x === 'string' ? x : x && typeof x === 'object' ? x : {};
  const raw = typeof given === 'string' ? given : str(given.title) || str(given.text);
  let s = raw.trim() ? plainTitle(typeof given === 'string' ? unled(given, R) : { title: unled(given.title, R), text: unled(given.text, R) }) : '';
  if (s === 'Partwise task' && !/^\W*(?:HQ|Partwise) task\W*$/i.test(raw)) s = '';
  s = s.replace(TRAILING_DOTS_RE, '')
    .replace(R.lead, '')
    .replace(new RegExp(`\\bDR-\\d{4}-\\d{2}-\\d{2}(?:-\\d+)?\\b`, 'g'), 'a review follow-up')
    .replace(new RegExp(`\\b${DATED}\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b${TASK_ID}\\b`, 'gi'), ' ').replace(new RegExp(`\\b${NIGHT_ID}\\b`, 'gi'), ' ').replace(/\bmq-[\w-]*/gi, ' ')
    .replace(new RegExp(`\\s*\\(?${LINE_REF}\\)?`, 'gi'), ' ')
    .replace(R.codeG, ' ')
    .replace(STUB_RE, ' ')
    .replace(new RegExp(`\\b${SHA}\\b`, 'g'), ' ')
    .replace(/\bagents\/\S*/g, 'a branch')
    .replace(FILE_RE, (m) => (NOT_FILES.has(m.toLowerCase().replace(/^\W+/, '')) ? m : ' '))
    // a page route reads as its last word ('/download page' reads 'download page', '/guides/first-steps' reads
    // 'first steps'); a drive path, a backslash path or one of two slashes or more leaves; a code folder's one
    // slash reads as a space ('docs/api pages' reads 'docs api pages')
    .replace(/(^|[\s(])\.{0,2}\/(?=[\w.-])([\w.\/-]*)/g, (m, pre, rest) => `${pre}${(rest.split('/').filter(Boolean).pop() || '').replace(/-+/g, ' ')}`)
    .replace(/\S*\b[A-Za-z]:\/\S*/g, ' ').replace(/\S*\\\S*/g, ' ').replace(/\S*\b[\w.-]+\/[\w.-]+\/\S*/g, ' ')
    .replace(new RegExp(`\\b(${FOLDERS})\\/(?=[\\w.-])`, 'gi'), '$1 ')
    // a name after 'suite', 'rule' or 'spec' leaves ('Fix suite guard-api' reads 'fixing a suite', 'the rule
    // made-up-rule-name' reads 'the rule')
    .replace(AFTER_RE, (m, art, kind, pl, name) => (plainHyphen(name) ? m : `${art || (pl ? '' : 'a ')}${kind}${pl}`))
    // a suite or rule name reads as its words ('orphan-worktree-folder rule' reads 'orphan worktree folder rule')
    .replace(new RegExp(NAMED_RE.source, 'gi'), (m) => m.replace(/-+/g, ' '))
    .replace(KEBAB_RE, (m) => (COMPOUNDS.has(m.toLowerCase()) ? m : ' '))
    .replace(new RegExp(IDENT_RE.source, 'g'), ' ')
    .replace(DASHES_RE, ', ')
    .replace(/:\s+/g, ', ');
  // the punctuation a cut leaves: empty brackets, doubled or leading commas, a space before a mark
  s = s.replace(/\(\s*[,;:]*\s*\)|\[\s*\]/g, ' ').replace(/\s+([,;:.!?)])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/\(\s+/g, '(').replace(/\s+/g, ' ').trim().replace(/^[\s,;:.|-]+|[\s,;:|-]+$/g, '');
  return s;
}

// names that keep their capital after the product's colon: model, OS and big platform names, a language, the days and
// the months; a project's own words come from the user's projects (shape reads rulesOf's entries), and no
// provider, place or person of one setup is listed
const PROPER = new Set(['windows', 'claude', 'opus', 'sonnet', 'haiku', 'fable', 'google', 'microsoft',
  'cloudflare', 'gmail', 'slack', 'chrome', 'android', 'apple', 'linux', 'react', 'vite', 'node', 'python', 'excel', 'english',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january',
  'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']);
// '<what>' as at most max words: the first word in the present tense when it is an imperative (else lower case, as a
// stand-up line reads after its product, unless it is a name, a project of the user's or an acronym), cut at a word
// boundary and never ending on a joining word or a mark
function shape(what, max, R = rulesOf()) {
  const w = wordsOf(what);
  if (!w.length) return '';
  const first = /^([A-Za-z]+(?:-[A-Za-z]+)*),?$/.exec(w[0]);
  if (first && VERBS.has(first[1].toLowerCase()) && w.length > 1 && !NOUN_NEXT.has(w[1].toLowerCase().replace(/\W+$/, ''))) w[0] = w[0].replace(first[1], ing(first[1]));
  else if (first && /^[A-Z][a-z]+(?:-[a-z]+)*$/.test(first[1]) && !PROPER.has(first[1].toLowerCase()) && !startsWithProject(what, R.entries)) w[0] = w[0].charAt(0).toLowerCase() + w[0].slice(1);
  const cut = w.slice(0, max);
  const bare = (x) => x.toLowerCase().replace(/[^\w']+$/, '').replace(/^[^\w']+/, '');
  while (cut.length > 1 && TAIL.has(bare(cut[cut.length - 1]))) cut.pop();
  return cut.join(' ').replace(/[\s,;:.(-]+$/, '').replace(/\(([^)]*)$/, '$1');
}

/**
 * The deterministic plain-words line: '<Product>: <what>', at most SUMMARY_MAX_WORDS words, no code, id or file name.
 * It always passes summaryProblems: a word the rules still flag leaves the line, and a line still flagged after that
 * reads '<Product>: working on a task'.
 * @param {any} x  a task, a part, a list row or a raw title
 * @param {any} [task]  the part's task, for its project
 * @param {unknown} [projects]  the user's projects, as productOf takes them
 * @returns {string}
 */
export function fallbackSummary(x, task = null, projects = null) {
  const R = rulesOf(projects);
  const product = productIn(x, task, R);   // a raw title names its product too
  let what = whatOf(x, R);
  // the product named again at the start ('My App web: pricing table', 'My App pricing page') reads once
  what = what.replace(new RegExp(`^${escape(product)}(?:\\s+(?:web|app|site|portal|website))?\\s*(?:[:,]\\s*|\\s+(?=[a-z]))`, 'i'), '');
  const max = SUMMARY_MAX_WORDS - wordsOf(product).length;
  const lineOf = (s) => `${product}: ${shape(s, max, R) || 'working on a task'}`;
  let line = lineOf(what);
  if (summaryProblems(line).length) line = lineOf(wordsOf(what).filter((w) => !summaryProblems(`${product}: ${w}`).length).join(' '));
  return summaryProblems(line).length ? `${product}: working on a task` : line;
}

const ownLine = (x) => (x && typeof x === 'object' ? oneLine(typeof x.summaryLine === 'string' && x.summaryLine.trim() ? x.summaryLine : str(x.summary)) : '');
/**
 * The line a view shows first: x's own clean line, else the fallback. Given the task, x is a part: it uses the task's
 * project, and a part whose title leaves no words reads its task's line.
 * @param {any} x
 * @param {any} [task]
 * @param {unknown} [projects]  the user's projects, as productOf takes them
 * @returns {string}
 */
export function summaryOf(x, task = null, projects = null) {
  const own = ownLine(x);
  if (own && !summaryProblems(own).length) return own;
  if (task && typeof task === 'object' && !whatOf(x, rulesOf(projects))) return summaryOf(task, null, projects);
  return fallbackSummary(x, task, projects);
}

/**
 * the fallback's plain what with no product, for the next line under a seat's line ('next: one export button on the
 * reports page'); '' when nothing plain is left.
 * @param {any} x  a raw title, a task or a part
 * @param {unknown} [projects]  the user's projects, as productOf takes them
 * @returns {string}
 */
export function whatLine(x, projects = null) {
  const own = typeof x === 'string' ? x : x && typeof x === 'object' ? { title: x.title, text: x.text } : '';
  const line = fallbackSummary(own, null, projects);
  const what = line.slice(line.indexOf(':') + 1).trim();
  return what === 'working on a task' ? '' : what;
}

// ---------- why a run waits ----------
// the scheduler's head and counts around its reason (sched/service.mjs, sched/selfcheck.mjs): 'part 2 waits (keep-busy):
// ...; 3 free seats, 1 ready unit', 'part 1 waits (memory, brake-stop at 07:36): ...'
const SCHED_HEAD_RE = /^(?:part \d+|planner|summary|item \S+) (?:waits|holds) \([^)]*\):\s*/i;
const SCHED_TAIL_RE = /;\s*\d+ free seats?, \d+ ready units?\s*$/i;
const PERSONA_RE = /\bno free (engineer|tester|researcher|writer|operator) seat\b/i;
/**
 * The kind of a dispatcher wait reason (dispatch.mjs setWaiting, blockText and pickSeat,
 * resources.mjs admission, the scheduler's lines): '' for another reason or none.
 * @param {unknown} text
 * @returns {string}
 */
export function waitKind(text) {
  const full = oneLine(text);
  const why = full.replace(SCHED_HEAD_RE, '').replace(SCHED_TAIL_RE, '').trim();
  if (!why) return '';
  if (/paused/i.test(why)) return 'paused';
  if (/\blane\b/i.test(why)) return 'lane';   // a wait the scheduler lanes chose ("waits for a worker slot in its lane", "(timed lane)"), before the slot and seat words
  if (/^waiting for disk\b/i.test(why)) return 'disk';
  if (/memory|GB free|\bfree ram\b|\bram\b|\bcommit\b[^%]*%|paged pool/i.test(why)) return 'memory';
  if (/browser/i.test(why)) return 'browser';
  if (/slot held for a waiting review/i.test(why)) return 'review';
  if (/\bheld by\b|\bhold\b|same files?/i.test(why)) return 'hold';
  if (/usage limit|limit hit|resting|\brests?\b|\breset\b/i.test(why)) return 'limit';
  if (/\bparts?\s+\d|depends on|earlier (?:part|step)/i.test(why)) return 'dependency';
  if (/^critic\b|critic slot/i.test(why)) return 'critic';
  if (/\bheld for\b/i.test(why)) return 'held-for';
  if (/worker slot|no free slot|maxWorkers is reached|worker cap/i.test(why)) return 'cap';
  if (/no free seat of any persona|all seats|no (?:free )?seats?\b(?! fits)/i.test(why)) return 'seat';
  if (PERSONA_RE.test(why)) return 'persona';
  if (/window|tonight|night/i.test(why)) return 'night';
  if (/seat|slot|busy/i.test(why) || SCHED_HEAD_RE.test(full)) return 'seat';
  return '';
}
// a note's date and time ('22 Oct', '22 Oct 2026', 'YYYY-MM-DD', '13:55 local time'), then who wrote it ('main: ...')
const NOTE_DATE_RE = /^(?:\d{1,2}\s+[A-Z][a-z]{2,8}\.?(?:\s+\d{4})?|\d{4}-\d{2}-\d{2}(?:T\S*)?)\s*,?\s*/;
// a clock time with its zone ('13:55 UTC', '13:55 CET', any capitals ending in T)
const NOTE_TIME_RE = /^\d{1,2}:\d{2}(?:\s*(?:[A-Z]{1,4}T|UTC|GMT)\b)?\s*,?\s*/;
const NOTE_WHO_RE = /^(main|owner|hq|steward|[a-z]+-(?:engineer|tester|researcher|writer|operator)):\s+(\S.*)$/i;
/**
 * The worker cap in force in plain words: 'HQ is held to 4 workers right now (for a GPU render)'.
 * @param {{ maxWorkers?: number, by?: string | null, note?: string | null, mode?: string | null } | null} [cap]
 * @returns {string}
 */
export function capLine(cap = null) {
  const c = cap && typeof cap === 'object' ? cap : {};
  const n = Number.isInteger(c.maxWorkers) && c.maxWorkers >= 1 ? c.maxWorkers : null;
  if (n === null) return 'Partwise is at its run slot cap right now';
  let rest = oneLine(c.note).replace(NOTE_DATE_RE, '').replace(NOTE_TIME_RE, '');
  const m = NOTE_WHO_RE.exec(rest);
  let who = oneLine(c.by);
  if (m) { if (!who) who = m[1]; rest = m[2]; }
  if (!who && (c.mode === 'night' || c.mode === 'vacation')) who = `${c.mode} mode`;
  // the note's first clause, only when it speaks of the cap; its leading '4 workers' goes, as the line says it
  let note = '';
  const clause = rest.split(/;|\.\s|\s-\s/)[0].replace(/\([^()]*\)/g, ' ');
  if (new RegExp(`\\bworkers?\\b|\\bmaxWorkers\\b|\\bcap\\b|\\b${n}\\b`, 'i').test(clause)) {
    const bare = clause.replace(new RegExp(`^\\s*(?:(?:resources\\.)?maxWorkers\\s*(?:to\\s+)?${n}|${n}\\s+(?:workers?|worker slots?|slots?))\\b[,:]?\\s*`, 'i'), '');
    note = shape(whatOf(bare), 10);
  }
  const why = [who, note].filter(Boolean).join(', ');
  return `Partwise is held to ${n} run slot${n === 1 ? '' : 's'} right now${why ? ` (${why})` : ''}`;
}
/**
 * A worker cap wait in plain words: 'waiting: HQ is held to 4 workers right now (for a GPU render). Starts when a
 * slot frees.'
 * @param {object | null} [cap]  as capLine
 * @param {string} [at]  an local clock ('17:40') when the first busy run should end
 * @returns {string}
 */
export function capWait(cap = null, at = '') {
  return `waiting: ${capLine(cap)}. Starts when a run slot frees${at ? `, about ${at}` : ''}.`;
}

// ---------- a waiting part ----------
/**
 * What a part that has not started waits for, in plain words, never an id. Its waiting reason (the dispatcher's
 * part.waiting) in plain words, else an earlier step it depends on (still open in parts, when given), else a free seat.
 * a worker cap wait names the cap (capWait) unless ctx.cap says every enabled seat is busy (freeSeats 0).
 * @param {any} part
 * @param {any[]} [parts]  the task's parts, to see whether its earlier steps are done
 * @param {{ cap?: object | null, at?: string } | null} [ctx]  the cap in force (GET /api/tasks/<id> cap) and when a slot
 *   should free
 * @returns {string}
 */
export function waitingWords(part = {}, parts = null, ctx = null) {
  const p = part && typeof part === 'object' ? part : {};
  const why = oneLine(p.waiting || p.waitingWhy || '');
  if (why) {
    // the dispatcher's reasons (dispatch.mjs setWaiting, blockText, pickSeat; resources.mjs)
    const kind = waitKind(why);
    const cap = ctx && typeof ctx === 'object' && ctx.cap && typeof ctx.cap === 'object' ? ctx.cap : null;
    if (kind === 'paused') return 'waiting until Partwise resumes';
    if (kind === 'lane') return laneWait(why);  
    if (kind === 'disk') return 'waiting for free disk space on this PC';
    if (kind === 'memory') return 'waiting for free memory on this PC';
    if (kind === 'browser') return 'waiting for a free browser slot';
    if (kind === 'review') return 'waiting: a run slot is kept for a review that waits';
    if (kind === 'hold') return 'waiting for another task to finish with the same files';
    if (kind === 'limit') return "waiting for a run slot's usage limit to reset";
    if (kind === 'dependency') return 'waiting for an earlier step';
    if (kind === 'critic') return 'waiting for a run slot to check the work';
    if (kind === 'held-for') return 'waiting for the run slot it is held for';
    if (kind === 'cap') return cap && cap.freeSeats === 0 ? 'waiting for a free run slot' : capWait(cap, ctx && typeof ctx.at === 'string' ? ctx.at : '');
    if (kind === 'persona') return `waiting for a free ${PERSONA_RE.exec(why)[1].toLowerCase()} run slot`;
    if (kind === 'seat') return 'waiting for a free run slot';
    if (kind === 'night') return "waiting for tonight's window";
    const s = shape(whatOf(plainLive(why)), 12);
    if (s) return /^waiting\b/i.test(s) ? s : `waiting: ${s}`;
  }
  const deps = (Array.isArray(p.dependsOn) ? p.dependsOn : []).filter(Number.isFinite);
  const open = Array.isArray(parts) ? deps.filter((d) => { const q = parts.find((x) => x && x.n === d); return !q || q.status !== 'done'; }) : deps;
  return open.length ? 'waiting for an earlier step' : 'waiting for a free run slot';
}
/**
 * a wait the scheduler lanes chose, in plain words with the split: 'waiting for a
 * seat in its share (2 seats on NewApp, 1 kept for daily jobs, 1 for the rest)'; a unit HQ is making room for: 'waiting:
 * a seat frees for it within a few minutes'. The split is the reason's own last bracket that ends with 'for the rest';
 * no id, seat name or task code is kept.
 * @param {unknown} why
 * @returns {string}
 */
export function laneWait(why) {
  const s = oneLine(why);
  if (/\bhand off\b|\bhandoff\b/i.test(s)) return 'waiting: a run slot frees for it within a few minutes';
  const m = /\(([^()]*\bfor the rest)\)/i.exec(s);
  return m ? `waiting for a run slot in its share (${m[1]})` : 'waiting for a run slot in its share';
}
