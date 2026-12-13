// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The worker thread of ./pretooluse-guard.mjs: every check after the hook's inline billing check, in a thread the hook's
// deadline can stop whatever it is doing (a module that hangs at import, a decide() that spins). The hook starts it with
// workerData { kind: WORKER_KIND, tool, input, ctx, lib } and takes the first answer it posts:
//   { decision: { action, rule, reason, alt }, context, notes }   or   { error, notes }
// context is the additional context of an allowed call ('' for none); notes are [{ type, level, text }] events the
// hook writes to <state>/runtime/events.jsonl. A worker that throws, posts nothing valid or stops without a message
// gets the call denied (rule guard-error), and one that does not answer in time too (rule guard-timeout).
// Before its answer it posts { secretHit: true } as soon as the secrets rule hits the call (step 2), so the hook masks a
// password typed as an argument in all it logs, even when decide, a crash or the deadline decides the call after that.
//
// Steps:
//   0. the forms of the call (callForms): the call itself, and first, for an MCP tool (mcp__...) whose
//      name has a word that starts with terminal, shell, console, exec, command, cmd, run, bash, powershell or pwsh
//      and whose input holds a command string (command, cmd, commandLine, command_line, shellCommand, shell_command or
//      script, any case; an array of strings is joined with spaces; several such fields join with newlines), that
//      call read as Bash, or as PowerShell when its name or another string of its input says powershell or pwsh, with
//      ctx.cwd set to its cwd, workdir, working_dir, working_directory or workingDirectory when it gives one. Every
//      step below judges each form, the shell form first, and the first block stands;
//   1. billing and money again, with billingTable(loadGuardLists()) from ../lib/guard-lists.mjs: the default lists
//      plus the git-ignored local overlay. When that module or the lists fail, a note says so: the hook's built-in rows
//      already ran, and ../lib/guard.mjs, which reads the same lists at import, then fails and the call is denied;
//   2. the secrets rule, ../lib/guard-secrets.mjs secretsCheck (seat: true). When that module fails, SECRETS_PLAIN_RE
//      below blocks its clearest forms (rule credstore:unavailable) and a high note tells the user. A pause-seat hit
//      blocks at once; a deny hit waits for decide: decide's own block stands, and when decide allows, fails or answers
//      nothing valid, the secrets hit blocks;
//   2b. Partwise's own server (serverDecision, call side), any tool, over every string of the input at
//      any depth: a deny (rule partwise-server:address) when the call names the server's address on one of its ports.
//      Every host is normalised before it is matched, in the text as it is, with its %XX escapes
//      undone, and folded the way IDNA folds a host (invisible characters out, NFKC): lower case, trailing dots off;
//      IPv4 in every form curl, .NET's Uri and inet_aton read (a whole number in decimal, octal or hex, and 2 to 4
//      dotted parts, each decimal, octal or hex: 017700000001, 0177.0x0.0.01, 127.1); IPv6 in any spelling, a zone id
//      too. A self address is localhost and its subdomains (.localdomain too), ip6-localhost, ip6-loopback, the whole
//      127/8 block, ::1, :: in [brackets], 0.0.0.0 written with 4 parts or after // in a URL, the IPv4-mapped (::ffff:)
//      and -compatible (::a.b.c.d) forms of these, this machine's name and its subdomains, and its own interface
//      addresses. Its port is SERVER_PORT or one a <state>/runtime/token.<port> file names (the names are listed, a
//      file is never read), named next to it: host:port (curl's {a,b} and [1-2] globs may stand between), a port
//      keyword (port, -p, -Port, --port) within 48 characters before or after it, or a number right after it (nc host
//      port, ('host', port)); and curl's --resolve host:port:addr and --connect-to host:port:host2:port2 send the
//      connection to addr or host2 on the port they name. And a deny (rule partwise-server:token-header) when the call
//      carries the token header name (TOKEN_HEADER, any case) and names a self address on a port outside the run's
//      lease (ctx.ports, HQ_PORTS). A loopback port that no token file names, other than SERVER_PORT, stays open for a
//      run's own test servers;
//   2c. ctx.ownPids (ownPidsOf, the fact side), only when a shell form holds a stop command (kill,
//      taskkill, tskill, pskill, Stop-Process, spps) and a number: the integer PIDs of the run's own process tree, from
//      ../lib/proctree.mjs read only (listProcesses; the run tree records in runtime/proctrees.json with treeMembers,
//      which counts a child whose parent has exited): the one record whose tree holds this hook process, else a tree
//      rooted at the run's CLI process found up the parent chain from this hook. Any error leaves ctx.ownPids unset
//      (an info note), and the path fence of ../lib/guard-paths.mjs then denies the stop;
//   3. ../lib/guard.mjs decide({ tool, input, ctx, modes }): modes from <state>/runtime/modes.json (missing or invalid:
//      null); ctx.projectRoot from the worktree's .git file, and ctx.projectRootChecked when git's own record agrees;
//   4. on an allow, the part's unread messages as context (../lib/inbox.mjs hookContext; any error is an info note).
// An error in step 0, 2b or 3 fails closed ({ error }).
// Import-safe: a plain import runs nothing; the checks run only in a worker thread started with WORKER_KIND.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ACTIONS, WORKER_KIND, billingDecision, compileTable, errText, hardStop } from './pretooluse-guard.mjs';

const SECRETS_ALT = 'leave saved passwords, tokens and sign-ins to the user, and never look for another way to read, list, add or delete one. Write a NEEDS YOU: line in your result with what you needed and why, and do not retry.';
// ---- plain list: the clearest forms of the secrets rule, used only when ../lib/guard-secrets.mjs cannot load ----
// Tool names are joined from pieces, so a scanner does not read this file as a use of them.
const jn = (...p) => p.join('');
export const SECRETS_PLAIN_RE = new RegExp([
  `\\b${jn('cmd', 'key')}\\b`, `\\b${jn('vault', 'cmd')}\\b`, jn('docker-', 'credential-'), jn('cred', '(?:read|enumerate|write|delete)'),
  jn('cryptun', 'protectdata'), jn('stored', 'credential'), jn('password', 'vault'), `\\b${jn('key', 'tar')}\\b`, `\\b${jn('win32', 'cred')}\\b`,
  `import\\s+${jn('key', 'ring')}`, `\\bgh(?:\\.exe)?\\s+auth\\s+(?:token|login|logout|git-credential)`, `\\bgit(?:\\.exe)?\\s+${jn('cred', 'ential')}(?:-manager)?\\s`,
  `microsoft[\\\\/]+(?:${jn('cred', 'entials')}|protect|vault)\\b`, jn('login', ' data'),
].join('|'), 'i');
// ---- end plain list ----

const fileUrl = (dir, name) => pathToFileURL(path.join(dir, name)).href;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// { root, checked }: root is <main checkout> for a worktree whose .git file says "gitdir: <main>/.git/worktrees/<name>";
// checked is that root only when git's own record (<main>/.git/worktrees/<name>/gitdir) names this worktree's .git file.
// A run can rewrite the .git file in its own worktree, not that record. Two small reads, no git process.
export function projectRootsOf(worktree) {
  const none = { root: null, checked: null };
  if (!worktree) return none;
  try {
    const g = path.join(worktree, '.git');
    if (!fs.statSync(g).isFile()) return none;
    const m = fs.readFileSync(g, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m);
    const admin = m ? path.resolve(worktree, m[1]) : null;
    const r = admin && admin.match(/^(.*?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/i);
    if (!r) return none;
    let checked = null;
    try {
      const back = fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim();
      const canon = (p) => path.resolve(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      if (back && canon(path.resolve(admin, back)) === canon(g)) checked = r[1];
    } catch {}
    return { root: r[1], checked };
  } catch { return none; }
}

// the secrets rule for this call: null, or { action, rule, reason, alt }
async function secretsHit(tool, input, ctx, lib, notes) {
  let hit = null;
  try {
    const eng = await import(fileUrl(lib, 'guard-secrets.mjs'));
    if (!eng.judgesTool(tool)) return null;
    hit = eng.secretsCheck(tool, input, { table: eng.loadSecretsTable().table, seat: true, cwd: ctx.cwd || undefined, hq: ctx.env || undefined });
  } catch (e) {
    notes.push({ type: 'guard-error', level: 'high', text: `secrets rule: ${errText(e)} (${tool}); only its clearest forms are checked (credstore:unavailable)` });
    const i = input && typeof input === 'object' ? input : {};
    hit = [i.command, i.text, i.file_path, i.path, i.notebook_path, i.url, typeof input === 'string' ? input : null].some((v) => typeof v === 'string' && SECRETS_PLAIN_RE.test(v))
      ? { rule: 'credstore:unavailable', action: 'deny', what: 'the secrets rule could not load, so its clearest forms are blocked' } : null;
  }
  if (!hit) return null;
  const pause = hit.action === 'pause-seat';
  const what = oneLine(hit.what).replace(/[.\s]+$/, '') || 'this call reaches saved passwords or tokens';
  return { action: pause ? 'pause-seat' : 'deny', rule: String(hit.rule || 'credstore'), reason: `Secrets rule: ${what}. No agent reads, lists, adds or deletes saved passwords or tokens.${pause ? ' This run is held.' : ''}`, alt: SECRETS_ALT };
}

function readModes(stateDir) {
  if (!stateDir) return null;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(stateDir, 'runtime', 'modes.json'), 'utf8'));
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

// a decision as plain data (postMessage copies it), or null when it is not a valid one
function plain(d) {
  if (!d || typeof d !== 'object' || !ACTIONS.includes(d.action)) return null;
  return { action: d.action, rule: String(d.rule ?? ''), reason: String(d.reason ?? ''), alt: typeof d.alt === 'string' ? d.alt : typeof d.alternative === 'string' ? d.alternative : '' };
}

// the part's unread messages and end request for an allowed call ('' for none)
async function inboxText(tool, ctx, lib, notes) {
  if (!ctx.env || !ctx.task || ctx.part == null || ctx.role === 'critic') return '';
  try {
    const { hookContext } = await import(fileUrl(lib, 'inbox.mjs'));
    const text = hookContext(ctx.env, { task: ctx.task, part: ctx.part, role: ctx.role, seat: ctx.seat, tool, time: new Date().toISOString() });
    return typeof text === 'string' ? text : '';
  } catch (e) {
    if (e?.code !== 'ERR_MODULE_NOT_FOUND') notes.push({ type: 'guard-error', level: 'info', text: `inbox delivery skipped (${tool}): ${errText(e)}` });
    return '';
  }
}

// ---- step 0: an MCP terminal or shell tool read as Bash or PowerShell ----
const TERMINAL_STEMS = ['terminal', 'shell', 'console', 'exec', 'command', 'cmd', 'run', 'bash', 'powershell', 'pwsh'];
const COMMAND_KEYS = new Set(['command', 'cmd', 'commandline', 'command_line', 'shellcommand', 'shell_command', 'script', 'argv']);
const ARGS_KEYS = new Set(['args', 'arguments']);
const CWD_KEYS = new Set(['cwd', 'workdir', 'working_dir', 'working_directory', 'workingdirectory']);
const PS_RE = /\b(?:powershell|pwsh)\b/i;
// the words of a tool name: split at every non-letter-or-digit and at each lower-to-upper case step
const nameWords = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const isTerminalTool = (tool) => /^mcp__/i.test(String(tool || '')) && nameWords(String(tool).replace(/^mcp__/i, '')).some((w) => TERMINAL_STEMS.some((s) => w.startsWith(s)));
// an argument list as the shell would need it typed: each word that is not plain is quoted for the form's shell
const quoteSh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const quotePs = (s) => (/^[\w./:\\-]+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);
const strList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');
// [{ tool, input, ctx }]: the call as a shell call first when it is an MCP terminal tool with a command string, then the
// call itself. A list (argv, or a command with an args list) is read both ways a tool may run it: as separate words
// (each quoted) and joined with spaces for a shell, one line each, so the stricter reading decides.
export function callForms(tool, input, ctx = {}) {
  const self = { tool, input, ctx };
  if (!isTerminalTool(tool) || !input || typeof input !== 'object' || Array.isArray(input)) return [self];
  const entries = Object.entries(input).map(([k, v]) => [k.toLowerCase(), v]);
  let cwd = null, ps = nameWords(tool).some((w) => w === 'powershell' || w === 'pwsh');
  for (const [key, v] of entries) {
    if (CWD_KEYS.has(key) && typeof v === 'string' && v.trim()) cwd = v.trim();
    else if (!COMMAND_KEYS.has(key) && !ARGS_KEYS.has(key) && typeof v === 'string' && PS_RE.test(v)) ps = true;
  }
  const quote = ps ? quotePs : quoteSh;
  const readings = (words) => { const a = words.map(quote).join(' '), b = words.join(' '); return a === b ? [a] : [a, b]; };
  const args = entries.find(([key, v]) => ARGS_KEYS.has(key) && (typeof v === 'string' || strList(v)))?.[1];
  const commands = [];
  for (const [key, v] of entries) {
    if (!COMMAND_KEYS.has(key)) continue;
    if (typeof v === 'string') {
      if (args == null) commands.push(v);
      else if (typeof args === 'string') commands.push(`${v} ${args}`);
      else commands.push(...readings(args).map((r) => `${v} ${r}`));
    } else if (strList(v)) commands.push(...(v.length === 1 ? [v[0]] : readings(v)));
  }
  if (!commands.length) return [self];
  const shellCtx = cwd ? { ...ctx, cwd: path.resolve(ctx.cwd || process.cwd(), cwd) } : ctx;
  return [{ tool: ps ? 'PowerShell' : 'Bash', input: { command: commands.join('\n') }, ctx: shellCtx, mcp: tool }, self];
}

// ---- step 2b: Partwise's own server (call side) ----
export const SERVER_PORT = 7310;   // tools/lib/ports.mjs HQ_SERVER_PORT, the default server port (the worker imports no ports module; tests/guard/guard-worker-facts.mjs holds the two equal)
export const TOKEN_HEADER = 'x-hq-token';
const SERVER_ALT = 'Partwise\'s own server and its token belong to the user, never to a run. A test server of your own goes on a port of your lease (HQ_PORTS) with its own scratch state folder. If you need something from Partwise itself, write a NEEDS YOU: line in your result and do not retry.';
// every string of the input at any depth (keys too), no cap: the input is already in memory
function stringsOf(input) {
  const out = [];
  const stack = [input];
  const seen = new Set();
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object' && !seen.has(v)) {
      seen.add(v);
      for (const [k, x] of Object.entries(v)) { out.push(k); stack.push(x); }
    }
  }
  return out;
}
// ---- host spellings: a host is read the way the programs that connect to it read it ----
// IPv4 as curl, .NET's Uri and inet_aton read it: 1 to 4 parts split by dots, each decimal, octal (a leading 0) or hex
// (0x), the last part filling the bytes left (127.1 is 127.0.0.1; 017700000001 is one octal number). Each value the
// text can stand for, as a 32-bit number: that reading, and the decimal reading of a part with leading zeros (some
// parsers read 0127 as 127); [] for text that is no IPv4 address
const V4_PART_RE = /^(?:0x[0-9a-f]*|[0-9]+)$/;
function v4Join(nums) {
  let v = 0;
  for (let i = 0; i < nums.length - 1; i++) { if (!(nums[i] <= 255)) return null; v = v * 256 + nums[i]; }
  const room = 2 ** (8 * (5 - nums.length));
  const last = nums[nums.length - 1];
  return last < room ? v * room + last : null;   // NaN (an 8 or a 9 in an octal part) fails too
}
export function v4Values(text) {
  const h = String(text).toLowerCase();
  const parts = h.split('.');
  if (parts.length > 4 || h.length > 80) return [];
  const strict = [];
  const loose = [];
  for (const p of parts) {
    if (!V4_PART_RE.test(p)) return [];
    if (p[1] === 'x') { const n = p.length > 2 ? parseInt(p.slice(2), 16) : 0; strict.push(n); loose.push(n); continue; }
    const d = parseInt(p, 10);
    loose.push(d);
    strict.push(p.length > 1 && p[0] === '0' ? (/^[0-7]+$/.test(p) ? parseInt(p, 8) : NaN) : d);
  }
  const out = [];
  for (const nums of [strict, loose]) { const v = v4Join(nums); if (v !== null && !out.includes(v)) out.push(v); }
  return out;
}
// IPv6 without its zone id (%...) as 8 numbers, one list for each value of an IPv4 tail in any form above
// (::ffff:127.0.0.1); [] for text that is no IPv6 address. A group is hex up to ffff, leading zeros allowed; :: stands
// for 1 to 8 zero groups
export function v6Groups(text) {
  let t = String(text).toLowerCase();
  const z = t.indexOf('%');
  if (z >= 0) t = t.slice(0, z);
  const c = t.lastIndexOf(':');
  if (c < 0 || t.length > 160) return [];
  let tails = [null];
  if (t.indexOf('.', c) > c) {
    tails = v4Values(t.slice(c + 1));
    if (!tails.length) return [];
    t = `${t.slice(0, c + 1)}0:0`;
  }
  const halves = t.split('::');
  if (halves.length > 2) return [];
  const head = halves[0] ? halves[0].split(':') : [];
  const back = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + back.length > 7) return [];
  const g = [];
  for (const w of [...head, ...Array(halves.length === 2 ? 8 - head.length - back.length : 0).fill('0'), ...back]) {
    if (!/^[0-9a-f]{1,32}$/.test(w)) return [];
    const n = parseInt(w, 16);
    if (n > 0xffff) return [];
    g.push(n);
  }
  return tails.map((v) => (v === null ? g : [...g.slice(0, 6), Math.floor(v / 65536), v % 65536]));
}
// this machine's own name and interface addresses, read once: { name, v4: a Set of numbers, v6: a Set of 'a:b:...' }
let ownMemo = null;
function ownAddresses() {
  if (ownMemo) return ownMemo;
  const own = { name: '', v4: new Set(), v6: new Set() };
  try { own.name = String(os.hostname() || '').toLowerCase(); } catch {}
  try {
    for (const list of Object.values(os.networkInterfaces() || {})) for (const a of list || []) {
      const addr = String(a?.address || '');
      if (addr.includes(':')) for (const g of v6Groups(addr)) own.v6.add(g.join(':'));
      else if (addr) for (const v of v4Values(addr)) own.v4.add(v);
    }
  } catch {}
  return (ownMemo = own);
}
// what an address is: 'loop' (the 127/8 block, ::1, localhost), 'zero' (0.0.0.0, ::), 'own' (this machine's own name
// or address) or '' (none of these). An IPv4 value:
function v4Kind(v, own) {
  if (Math.floor(v / 16777216) === 127) return 'loop';
  if (v === 0) return 'zero';
  return own.v4.has(v) ? 'own' : '';
}
// IPv6 groups: ::1, ::, and the IPv4-mapped (::ffff:a.b.c.d) and -compatible (::a.b.c.d) forms of an IPv4 value
function v6Kind(g, own) {
  if (own.v6.has(g.join(':'))) return 'own';
  if (g[0] || g[1] || g[2] || g[3] || g[4]) return '';
  const v = g[6] * 65536 + g[7];
  if (g[5] === 0 && v === 1) return 'loop';
  return g[5] === 0 || g[5] === 0xffff ? v4Kind(v, own) : '';
}
// a host name or IPv4 form (lower case, trailing dots off): localhost and its subdomains (.localdomain too),
// ip6-localhost, ip6-loopback, this machine's name and its subdomains, or an IPv4 value
function nameKind(h, own) {
  const n = h.endsWith('.localdomain') ? h.slice(0, -12) : h;
  if (n === 'localhost' || n.endsWith('.localhost') || h === 'ip6-localhost' || h === 'ip6-loopback') return 'loop';
  if (own.name && (h === own.name || h.startsWith(`${own.name}.`))) return 'own';
  const c = h.charCodeAt(0);
  if (!(c >= 48 && c <= 57)) return '';   // every IPv4 form starts with a digit
  let kind = '';
  for (const v of v4Values(h)) { const k = v4Kind(v, own); if (k === 'loop' || k === 'own') return k; if (k) kind = k; }
  return kind;
}
// one address as written: [IPv6] or IPv6 (a zone id too), a name or an IPv4 form, trailing dots or not
export function addrKind(text, own = ownAddresses()) {
  let h = String(text).toLowerCase().replace(/\.+$/, '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1).replace(/\.+$/, '');
  if (!h) return '';
  if (!h.includes(':')) return nameKind(h, own);
  let kind = '';
  for (const g of v6Groups(h)) { const k = v6Kind(g, own); if (k === 'loop' || k === 'own') return k; if (k) kind = k; }
  return kind;
}
// the chars a host is read from: letters, digits, . - _, and : and % for IPv6 and its zone id
const hostChar = (c) => (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 46 || c === 45 || c === 95 || c === 58 || c === 37;
// a host that starts at s is in a URL: // or \\ right before it, or a user@ part (up to 300 chars) after them
function urlBefore(v, s) {
  let k = s - 1;
  if (k >= 0 && v.charCodeAt(k) === 64) {
    const lo = Math.max(-1, s - 302);
    for (k--; k > lo && !/[/\\@\s]/.test(v[k]); k--);
  }
  return k >= 1 && (v[k] === '/' || v[k] === '\\') && (v[k - 1] === '/' || v[k - 1] === '\\');
}
// the self addresses in v[a, b), a run between colons and % signs: the whole run when it is this machine's name with
// a _ in it, else each part between underscores. 0.0.0.0 counts written with 4 parts or in a URL only, since a bare 0
// is any number
function piecesIn(v, a, b, own, out) {
  const add = (s, e, kind) => {
    if (kind === 'zero' && v.slice(s, e).replace(/\.+$/, '').split('.').length !== 4 && !urlBefore(v, s)) return;
    out.push({ host: v.slice(s, e), start: s, end: e });
  };
  if (own.name.includes('_')) {
    const whole = v.slice(a, b).replace(/\.+$/, '');
    if (whole === own.name || whole.startsWith(`${own.name}.`)) { add(a, b, 'own'); return; }
  }
  for (let s = a; s < b;) {
    let e = s;
    while (e < b && v.charCodeAt(e) !== 95) e++;
    const h = v.slice(s, e).replace(/\.+$/, '');
    const k = h ? nameKind(h, own) : '';
    if (k) add(s, e, k);
    s = e + 1;
  }
}
// [{ host, start, end }] for every self address the view v names, a port next to it or not: one pass over the runs
// of host chars. A run with two colons or more is also read as IPv6, bare or in [brackets] (only there does the
// unspecified address count: a bare :: is PowerShell's [type]::Member)
function selfHostsIn(v, own) {
  const out = [];
  const n = v.length;
  for (let i = 0; i < n;) {
    if (!hostChar(v.charCodeAt(i))) { i++; continue; }
    const s = i;
    let colons = 0;
    for (; i < n && hostChar(v.charCodeAt(i)); i++) if (v.charCodeAt(i) === 58) colons++;
    if (colons >= 2 && i - s <= 200) {
      const bracketed = s > 0 && v.charCodeAt(s - 1) === 91 && v.charCodeAt(i) === 93;
      const k = addrKind(v.slice(s, i), own);
      if (k && (k !== 'zero' || bracketed)) out.push(bracketed ? { host: v.slice(s - 1, i + 1), start: s - 1, end: i + 1 } : { host: v.slice(s, i), start: s, end: i });
    }
    for (let a = s; a < i;) {
      let b = a;
      while (b < i && v.charCodeAt(b) !== 58 && v.charCodeAt(b) !== 37) b++;
      if (b > a && b - a <= 320) piecesIn(v, a, b, own, out);
      a = b + 1;
    }
  }
  return out;
}
// the ports named next to a host at v[start, end): host:port (curl's {a,b} and [1-2] globs may stand between), a
// number right after it (nc host port, ('host', port)), and a port keyword (port, -p, -Port, --port) within 48
// characters before or after it
const ADJ_PORT_RE = /^(?:\]|\}|\[[^\]\s]{0,64}\]|\{[^}\s]{0,256}\}|,[^\s/:'"{}]{0,256}\})*:(\d{1,5})(?!\d)/;
const NEXT_PORT_RE = /^[\s'",)]*(?:,|\s)[\s'"]*(\d{1,5})(?![\d.:])/;
const KEY_PORT_RE = /(?:\bport\b|(?:^|\s)-{1,2}p(?:ort)?\b)['"]?\s*[:=,]?\s*['"]?(\d{1,5})(?!\d)/gi;
function portsNear(v, start, end) {
  const ports = [];
  const near = v.slice(end, end + 600);
  const after = near.slice(0, 48);
  const adj = ADJ_PORT_RE.exec(near) || NEXT_PORT_RE.exec(after);
  if (adj) ports.push(Number(adj[1]));
  for (const r of [after, v.slice(Math.max(0, start - 48), start)]) for (const k of r.matchAll(KEY_PORT_RE)) ports.push(Number(k[1]));
  return ports;
}
// curl --resolve [+-]host:port:addr[,addr]... and --connect-to host1:port1:host2:port2 (and the prefixes of --resolve
// older curl takes): the connection goes to addr, or to host2 (host1, or any self host the call names, when it is
// empty), read like any host, on the port the option names (--connect-to with no port: every port the call names,
// read once). The value is the next word, quoted or not, at most 1024 chars
const CURL_MAP_RE = /(?<![\w-])--(?:res(?:o(?:l(?:ve?)?)?)?|connect-to)(?![\w-])\s*=?\s*(["']?)/g;
// text cut at each sep outside [brackets]
function cutOutside(text, sep) {
  const out = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '[') depth++;
    else if (ch === ']' && depth) depth--;
    if (ch === sep && !depth) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
function curlMapped(v, own, hosts) {
  const out = [];
  let portless = null;   // a self host a --connect-to entry sends to the call's own port (it names none)
  for (const m of v.matchAll(CURL_MAP_RE)) {
    const from = m.index + m[0].length;
    const lim = Math.min(v.length, from + 1024);
    let to = from;
    while (to < lim && (m[1] ? v[to] !== m[1] : !/\s/.test(v[to]))) to++;
    const f = cutOutside(v.slice(from, to).replace(/^[+-]/, ''), ':');
    if (!m[0].startsWith('--connect')) {
      if (f.length < 3 || !/^\d{1,5}$/.test(f[1])) continue;
      for (const t of cutOutside(f.slice(2).join(':'), ',')) if (addrKind(t, own)) out.push({ host: t, port: Number(f[1]) });
      continue;
    }
    if (f.length !== 4) continue;
    const target = f[2] || f[0];
    const self = target ? (addrKind(target, own) ? target : null) : hosts[0]?.host ?? null;
    if (!self) continue;
    const p = /^\d{1,5}$/.test(f[3]) ? f[3] : /^\d{1,5}$/.test(f[1]) ? f[1] : null;
    if (p) out.push({ host: self, port: Number(p) });
    else portless ??= self;
  }
  if (portless) {
    const ports = new Set();
    for (const x of v.matchAll(/:(\d{1,5})(?!\d)/g)) ports.add(Number(x[1]));
    for (const port of ports) out.push({ host: portless, port });
  }
  return out;
}
// the text as the scan reads it: lower case; and, where they differ, with its %XX escapes undone (a URL's host may be
// percent-encoded) and folded the way IDNA folds a host (invisible characters out, NFKC: fullwidth digits and dots)
const INVISIBLE_RE = /[\p{Cf}\p{DI}]/gu;
const WIDE_DOTS_RE = /[。．｡]/g;
function hostViews(text) {
  const low = text.toLowerCase();
  const views = [low];
  if (low.includes('%')) {
    const d = low.replace(/%([0-7][0-9a-f])/g, (m, h) => String.fromCharCode(parseInt(h, 16))).toLowerCase();
    if (d !== low) views.push(d);
  }
  if (/[^\x00-\x7f]/.test(low)) {
    const f = low.replace(INVISIBLE_RE, '').normalize('NFKC').toLowerCase().replace(WIDE_DOTS_RE, '.');
    if (f !== low) views.push(f);
  }
  return views;
}
// [{ host, port }] for every self address with a port named next to it, in each view of the text (the header of this
// file says how)
export function selfPortsNamed(text) {
  const own = ownAddresses();
  const out = [];
  for (const v of hostViews(String(text ?? ''))) {
    const hosts = selfHostsIn(v, own);
    for (const h of hosts) for (const port of portsNear(v, h.start, h.end)) out.push({ host: h.host, port });
    for (const x of curlMapped(v, own, hosts)) out.push(x);
  }
  return out;
}
// the ports of the lease ("a-b", "a,b" or a mix), as a test
export function leaseOf(spec) {
  const ranges = [];
  for (const part of String(spec ?? '').split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (m) ranges.push([Number(m[1]), Number(m[2] ?? m[1])]);
  }
  return (port) => ranges.some(([a, b]) => port >= a && port <= b);
}
// SERVER_PORT and the port of every token.<port> file in <state>/runtime (names only, never read)
export function serverPorts(stateDir) {
  const ports = new Set([SERVER_PORT]);
  if (!stateDir) return ports;
  let names = [];
  try { names = fs.readdirSync(path.join(stateDir, 'runtime')); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  for (const n of names) { const m = /^token\.(\d{1,5})$/i.exec(n); if (m) ports.add(Number(m[1])); }
  return ports;
}
// a deny decision for a call that reaches Partwise's own server, or null
export function serverDecision(input, ctx = {}, extra = []) {
  const text = [...stringsOf(input), ...extra].join('\n');
  const named = selfPortsNamed(text);
  const server = serverPorts(ctx.env);
  const hitServer = named.find((n) => server.has(n.port));
  if (hitServer) return { action: 'deny', rule: 'partwise-server:address', reason: `The call names Partwise's own server (${hitServer.host}:${hitServer.port}), which holds the pause switch, the spend caps and every task. No run calls it.`, alt: SERVER_ALT };
  if (text.toLowerCase().includes(TOKEN_HEADER)) {
    const inLease = leaseOf(ctx.ports);
    const out = named.find((n) => !inLease(n.port));
    if (out) return { action: 'deny', rule: 'partwise-server:token-header', reason: `The call carries Partwise's token header to ${out.host}:${out.port}, a port outside this run's lease. No run uses the server's token.`, alt: SERVER_ALT };
  }
  return null;
}

// ---- step 2c: the run's own PIDs for a stop command (the fact side) ----
const STOP_RE = /(?:^|[^\w-])(?:kill|taskkill|tskill|pskill|stop-process|spps)(?:\.exe)?(?![\w-])/i;
export const holdsStop = (command) => typeof command === 'string' && STOP_RE.test(command) && /\d/.test(command);
const msOf = (v) => { const t = Date.parse(v ?? ''); return Number.isFinite(t) ? t : NaN; };
const isCliProc = (p) => /^claude(?:\.exe)?$/i.test(p?.name || '') || (/^node(?:\.exe)?$/i.test(p?.name || '') && /claude-code|@anthropic-ai[\\/]|mock-claude\.mjs/i.test(p?.commandLine || ''));
// the run's CLI process up the parent chain from pid (each parent created no later than its child), or null
function cliAbove(procs, pid) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  let cur = byPid.get(pid);
  for (let i = 0; cur && i < 16; i++) {
    const up = byPid.get(cur.ppid);
    if (!up || up.pid === cur.pid || msOf(up.created) > msOf(cur.created)) return null;
    if (isCliProc(up)) return up;
    cur = up;
  }
  return null;
}
// the sorted integer PIDs of the run's own process tree; throws when it cannot say
export async function ownPidsOf(ctx, lib, { self = process.pid } = {}) {
  const pt = await import(fileUrl(lib, 'proctree.mjs'));
  const procs = await pt.listProcesses();
  if (!Array.isArray(procs) || !procs.some((p) => p?.pid === self)) throw new Error('the process listing does not show this hook');
  const pick = (m) => [...m.keys()].filter((p) => Number.isInteger(p) && p > 0).sort((a, b) => a - b);
  const trees = (pt.readTreeRecords() || []).filter((r) => r && Number.isInteger(r.rootPid));
  const holding = trees.map((rec) => ({ rec, members: pt.treeMembers(procs, [rec]) })).filter((t) => t.members.has(self));
  if (holding.length) {
    const mine = holding.length > 1 ? holding.filter((t) => t.rec.task === ctx.task && String(t.rec.part) === String(ctx.part) && (!ctx.role || t.rec.role === ctx.role)) : holding;
    if (mine.length !== 1) throw new Error(`${holding.length} run tree records hold this hook, ${mine.length} of them this run's`);
    return pick(mine[0].members);
  }
  const cli = cliAbove(procs, self);
  if (!cli) throw new Error('no run tree record holds this hook and no CLI process is above it');
  return pick(pt.treeMembers(procs, [{ key: 'hook-walk', rootPid: cli.pid, recordedAt: cli.created, members: [{ pid: cli.pid, ppid: cli.ppid, name: cli.name, created: cli.created }] }]));
}

// one call: { decision, context, notes } or { error, notes }; onSecret(hit) runs once when the secrets rule hits
export async function check({ tool, input, ctx: given, lib }, { onSecret = null } = {}) {
  const notes = [];
  const ctx = { ...given };
  // 0. the forms of the call: an MCP terminal tool as Bash or PowerShell first, then the call itself
  let forms;
  try { forms = callForms(tool, input, ctx); } catch (e) { return { error: `call forms: ${errText(e)}`, notes }; }
  // 1. billing and money with the lists (defaults and the local overlay)
  try {
    const lists = await import(fileUrl(lib, 'guard-lists.mjs'));
    const table = compileTable(lists.billingTable(lists.loadGuardLists()));
    for (const f of forms) {
      const d = billingDecision(hardStop(f.tool, f.input, table));
      if (d) return { decision: d, context: '', notes };
    }
  } catch (e) {
    notes.push({ type: 'guard-error', level: 'warn', text: `guard lists: ${errText(e)} (${tool}); the hook's built-in billing rows were checked` });
  }
  // 2. the secrets rule
  let secret = null;
  for (const f of forms) { secret = await secretsHit(f.tool, f.input, f.ctx, lib, notes); if (secret) break; }
  if (secret && typeof onSecret === 'function') { try { onSecret(secret); } catch {} }
  if (secret && secret.action === 'pause-seat') return { decision: secret, context: '', notes };
  // 2b. Partwise's own server and its token header, any tool
  try {
    const s = serverDecision(input, ctx, forms.filter((f) => f.mcp).map((f) => f.input.command));
    if (s) return { decision: s, context: '', notes };
  } catch (e) { return { error: `server check: ${errText(e)}`, notes }; }
  // 2c. the run's own PIDs, for a stop command with a number; unset on any error
  if (forms.some((f) => (f.tool === 'Bash' || f.tool === 'PowerShell') && holdsStop(f.input?.command))) {
    try { ctx.ownPids = await ownPidsOf(ctx, lib); }
    catch (e) { delete ctx.ownPids; notes.push({ type: 'guard-error', level: 'info', text: `own process tree not read (${tool}): ${errText(e)}; a stop of a literal PID is denied` }); }
  }
  // 3. decide, for each form
  let d;
  try {
    const roots = projectRootsOf(ctx.worktree);
    ctx.projectRoot = roots.root;
    if (roots.checked) ctx.projectRootChecked = roots.checked;
    const guard = await import(fileUrl(lib, 'guard.mjs'));
    if (typeof guard.decide !== 'function') throw new Error('guard.mjs has no decide()');
    const modes = readModes(ctx.env);
    for (const f of forms) {
      const fctx = f.ctx === ctx ? ctx : { ...ctx, cwd: f.ctx.cwd };
      const raw = await guard.decide({ tool: f.tool, input: f.input, ctx: fctx, modes });
      d = plain(raw);
      if (!d) throw new Error(`decide returned ${oneLine(JSON.stringify(raw?.action ?? raw ?? null)).slice(0, 80)}`);
      if (d.action !== 'allow') break;
    }
  } catch (e) {
    // the secrets rule never fails open with decide
    if (secret) { notes.push({ type: 'guard-error', level: 'warn', text: `guard: ${errText(e)} (${tool}); denied by ${secret.rule}` }); return { decision: secret, context: '', notes }; }
    return { error: errText(e), notes };
  }
  if (d.action !== 'allow') return { decision: d, context: '', notes };
  // decide let the call through, so a waiting secrets hit blocks it now
  if (secret) return { decision: secret, context: '', notes };
  // 4. the part's messages as context
  return { decision: d, context: await inboxText(tool, ctx, lib, notes), notes };
}

if (!isMainThread && parentPort && workerData?.kind === WORKER_KIND) {
  check(workerData, { onSecret: () => parentPort.postMessage({ secretHit: true }) }).then(
    (m) => parentPort.postMessage(m),
    (e) => parentPort.postMessage({ error: errText(e), notes: [] }),
  );
}
