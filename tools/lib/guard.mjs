// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Guard rules engine. decide answers allow, deny or pause-seat for one tool call of a run Partwise started;
// tools/hooks/guard-worker.mjs calls it for the hook entry tools/hooks/pretooluse-guard.mjs, and the guard routes
// template their replies from RULES.
// Synchronous: every list comes from ./guard-lists.mjs (loadGuardLists(): the generic defaults in
// config/guard-lists.json plus the git-ignored local overlay), read once at import: the billing and money rows
// (billingTable), the outward rules (outwardRules, read by commandMatcher) and the secret shapes (secretShapes). A list
// that is missing or invalid makes the import throw, and the hook then denies every call (fail closed). decide does no
// other I/O and reads no clock. The shell and file rules live in ./guard-paths.mjs.
//
//   decide({ tool, input, ctx, modes }) -> { action: 'allow'|'deny'|'pause-seat', rule, reason, alternative, alt }
//   ctx   = { seat, task, part, role, worktree, outputs, env, projectRoot, cwd } (strings or null); no rule here reads
//           the role, so every rule holds for every role
//   modes = parsed runtime/modes.json or null; active flags = modes.modes[modes.active].flags, missing flag = false
//   alt   = the alternative (same text); formatGuardReason(decision) is the hook's permissionDecisionReason:
//           "Partwise guard: <rule>: <reason> Allowed instead: <alt>", <rule> = rule with ':' turned into '-'; the
//           prefix is GUARD_PREFIX, which the shared matcher below takes from the hook
//   RULES = { <family>: { action, alternative } } for every family decide can return, and for the older families
//           force-push-main, deploy-secrets, git-publish, system-change and provider-api, kept so the guard routes can
//           still reply to log lines that name them; a family missing from RULES is denied, never thrown on
//
// Whole input: decide reads every string of the input whole, at any depth, object keys too, with no cut at 64 KB and
// no depth cap (walkInput, no recursion, so a deep input cannot overflow the stack). An input past SCAN_MAX_CHARS of
// text, SCAN_MAX_DEPTH levels or SCAN_MAX_NODES values is refused unread (scan-limit): no model writes such a call, and
// reading it could outrun the hook's deadline. The shared billing matcher below keeps its own speed rule (patterns on
// the first CAP chars of a string, a plain billing-domain search on the rest); every step is linear, so decide time
// grows with the input at most linearly.
//
// Order, first answer wins:
//   1. billing and money, the shared matcher (pause-seat for every role, whatever the flags say);
//   2. billing pages in every string at any depth, also with literal strings joined ('a'+'b' read as 'ab', PowerShell
//      and JS concatenation), for every tool but the text and plan tools (TEXT_TOOLS: what they hold is text to keep,
//      never a page to open), so an MCP tool whose name holds no browser word is read too; a money command past the
//      first 64 KB of a shell command (pause-seat);
//   3. scan-limit;
//   4. live-key, then secret-shape (every row of the secret shapes list), in every string and in its percent-decoded
//      copy;
//   5. public-exposure for a GitHub tool that is not a shell (an MCP server's repo or gist create, update or fork, or
//      Pages);
//   6. Bash and PowerShell (every role): outward (commandMatcher(outwardRules) over the whole command; git's global
//      options skipped to find its subcommand, a full exe path read as the matcher reads it; a git push, send-pack,
//      send-email or other sender; git config of alias.*, core.hooksPath or include.* by git config, -c or
//      --config-env, or through a GIT_CONFIG_* variable; a git subcommand that is not one of git's own (an alias, or a
//      git-<name> extension: fail closed, only lfs is kept, and git credential commands are left to the secrets rule);
//      a script quoted inside one word, as a scheduled task's /tr, read again; a script carried by a
//      variable or a config key git runs as a command, read the same way: GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR,
//      VISUAL, GIT_PAGER, PAGER, GIT_SSH_COMMAND, GIT_SSH or GIT_EXTERNAL_DIFF set before a command, by export, env or
//      cmd's set, or by PowerShell's $env:NAME = value, and core.editor, core.pager, pager.<command>, sequence.editor,
//      core.fsmonitor, diff.external or core.sshCommand set by git -c, --config-env (its variable set in the same
//      command line), git config or a GIT_CONFIG_* variable; the list matcher reads the words with their case, for a
//      cluster such as -sT), then password-arg (net use with a password typed as a positional argument);
//   7. browser-off for a browser tool (a name holding a browser word; WebFetch and WebSearch never count) while the
//      browser flag is off;
//   8. the shell and file rules, pathDecision in ./guard-paths.mjs (rm-recursive, write-outside, secret-read,
//      kill-not-own), then escape-write (echo, printf or node -e writing \0 or \b into a .md, .jsonl or .txt file).
//      A target decide cannot resolve (an unknown variable) is not called outside; rm-recursive still refuses every
//      variable target.
// public-exposure denies, for every role, anything that makes a repo, gist, page or site public or creates one as
// public.
// This file and ./guard-paths.mjs quote the input in a reason only through their short, the shared redactor's redactCut
// (./redact.mjs: masked before the cut and again after it), and decide runs redactText over every deny or pause reason
// once more as a whole; the hook redacts every reason it prints. A password-arg reason quotes nothing of the command.
// This file re-exports redactText and redactCut.
import { domainToASCII } from 'node:url';
import { PATH_RULES, pathDecision } from './guard-paths.mjs';
import { billingTable, commandMatcher, loadGuardLists, outwardRules, secretShapes } from './guard-lists.mjs';
import { redactText, redactCut } from './redact.mjs';
// the deny prefix the shared matcher's formatGuardReason writes: one constant, kept in the hook, which loads with node
// built-ins only (see GUARD_PREFIX there)
import { GUARD_PREFIX } from '../hooks/pretooluse-guard.mjs';

// ---- BEGIN shared billing matcher (identical in tools/lib/guard.mjs and tools/hooks/pretooluse-guard.mjs; tests/guard/guard-hook.mjs compares them) ----
// Billing pages and money commands with node built-ins only. Linear time: compileTable builds every pattern once,
// at most CAP chars of an input string are pattern-matched, and the rest of a longer string gets a plain substring
// search for each billing domain (a hit pauses). Hosts are lowercase, without invisible characters (soft hyphen,
// zero-width space and joiners, BOM, variation selectors: Unicode Cf and Default_Ignorable, dropped the way IDNA
// mapping drops them), IDN to ASCII (past IDN_MAX conversions an NFKC fold stands in), without a trailing dot, user@
// or port; the domain search on the rest of a longer string runs on it lower case and, from its first non-ASCII char
// on, folded the same way. Commands are matched per segment after quotes, ^ escapes, path prefixes,
// .cmd/.exe/.ps1/.bat, @version and runners (npx, pnpm, pnpm dlx, yarn, yarn dlx, bunx, sudo, shells with -c, ...)
// are taken off.
const CAP = 65536;
const TAIL_FROM = CAP - 2048;      // the substring search overlaps the pattern window, so a URL cut at CAP is still seen
const HOST_MAX = 253;
const IDN_MAX = 1024;               // IDN conversions per string (repeats are memoized); past it fold stands in, no run is skipped
const MONEY_RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'pnpm', 'yarn', 'bun', 'npm', 'sudo', 'doas', 'env', 'time', 'nohup', 'command', 'exec', 'call', 'start', 'xargs', 'bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd', 'wsl']);
const EXTS = ['.cmd', '.exe', '.ps1', '.bat'];
const ASSIGN_RE = /^[a-z_][a-z0-9_]*=/;
const SPLIT_RE = /[\s;&|(){}`]/;
const ASCII_RE = /^[\x00-\x7f]*$/;
const DOTS_RE = /[.。．｡]/;
const INVISIBLE_RE = /[\p{Cf}\p{DI}]/gu;
const WIDE_DOT_RE = /[。．｡]/g;
const NON_ASCII_RE = /[^\x00-\x7f]/g;
const BACKSLASH_RE = /\\/g;
const PCT_RE = /%([0-9a-f]{2})/g;
const WS_RE = /\s+/g;
const NON_ID_RE = /[^a-z0-9]+/g;
const EDGE_DASH_RE = /^-|-$/g;
const DOMAIN_RE = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const COMMAND_RE = /^[a-z0-9._-]+$/;

function compileTable(t) {
  const str = (v) => typeof v === 'string' && v.length > 0;
  if (!t || !Array.isArray(t.browserToolPatterns) || !t.browserToolPatterns.length || !t.browserToolPatterns.every(str)) throw new Error('billing table: browserToolPatterns');
  if (!Array.isArray(t.billing) || !t.billing.length || !Array.isArray(t.money) || !t.money.length) throw new Error('billing table: billing and money rows');
  const byDomain = new Map();
  for (const r of t.billing) {
    if (!r || !str(r.id) || !DOMAIN_RE.test(r.domain || '') || !str(r.host) || !str(r.path) || (r.notPath !== undefined && !str(r.notPath))) throw new Error(`billing table: billing row ${r && r.id}`);
    if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
    byDomain.get(r.domain).push({ id: r.id, host: new RegExp(r.host, 'i'), path: new RegExp(r.path, 'i'), notPath: r.notPath ? new RegExp(r.notPath, 'i') : null });
  }
  const byCommand = new Map();
  for (const r of t.money) {
    if (!r || !str(r.id) || !COMMAND_RE.test(r.command || '') || !Array.isArray(r.args) || !r.args.length || !r.args.every((g) => Array.isArray(g) && g.length > 0 && g.every(str))) throw new Error(`billing table: money row ${r && r.id}`);
    // an args entry is a word: exact, "x*" prefix, "*x" suffix or "*x*" anywhere; every group needs one word
    const groups = r.args.map((g) => g.map((p) => { const lo = p.toLowerCase(); const a = lo.startsWith('*'); const z = lo.length > 1 && lo.endsWith('*'); return { core: lo.slice(a ? 1 : 0, z ? -1 : undefined), a, z }; }));
    if (!byCommand.has(r.command)) byCommand.set(r.command, []);
    byCommand.get(r.command).push({ id: r.id, groups });
  }
  return { browser: t.browserToolPatterns.map((p) => p.toLowerCase()), byDomain, domains: [...byDomain.keys()], byCommand };
}

function inputStrings(v, depth, out) {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object' && depth < 4) for (const x of Array.isArray(v) ? v : Object.values(v)) inputStrings(x, depth + 1, out);
  return out;
}

// --- billing pages ---
// spaces end a host; invisible characters (U+200B, U+FEFF, ...) stay in it and hostsOf drops them
const hostCode = (c) => (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 46 || c === 95
  || (c > 127 && c !== 0xa0 && c !== 0x3000 && c !== 0x2028 && c !== 0x2029 && !(c >= 0x2000 && c <= 0x200a));
// Cheap, linear stand-in for IDN to ASCII: invisible characters out, NFKC (fullwidth to ASCII), lower case,
// CJK full stops (U+3002 and its wide forms) to ".", and any other non-ASCII letter to "x", so a label that would need
// punycode still fills its place.
const fold = (s) => s.replace(INVISIBLE_RE, '').normalize('NFKC').toLowerCase().replace(WIDE_DOT_RE, '.').replace(NON_ASCII_RE, 'x');
const lastHost = (h) => (h.length > HOST_MAX + 2 ? h.slice(-(HOST_MAX + 2)) : h);
const pathEnd = (c) => c <= 32 || c === 34 || c === 39 || c === 60 || c === 62 || c === 96;
// { name, key: last two labels } for a run of host characters, or null
function trimHost(h) {
  let e = h.length;
  while (e > 0 && h.charCodeAt(e - 1) === 46) e--;
  let s = h.lastIndexOf('..', e - 1);
  s = s < 0 ? 0 : s + 2;
  while (s < e && (h[s] === '.' || h[s] === '-' || h[s] === '_')) s++;
  const name = h.slice(s, e);
  const d2 = name.lastIndexOf('.');
  if (d2 <= 0) return null;
  return { name, key: name.slice(name.lastIndexOf('.', d2 - 1) + 1) };
}
// run = a whole run of host characters; each candidate host is its last HOST_MAX + 2 chars, taken after the invisible
// characters are out, so padding a host with them cannot push its start out of the window
function hostsOf(run, st) {
  const out = [];
  if (!DOTS_RE.test(run)) return out;
  const add = (h) => { const t = h && trimHost(h); if (t) out.push(t); };
  if (ASCII_RE.test(run)) { add(lastHost(run)); return out; }
  const raw = lastHost(run);
  // without its invisible characters, and the text after the last one too (U+200B and U+FEFF used to end a host)
  const parts = run.split(INVISIBLE_RE);
  for (const h of parts.length > 1 ? [lastHost(parts.join('')), lastHost(parts[parts.length - 1])] : [raw]) {
    if (ASCII_RE.test(h)) { add(h); continue; }
    let a = st.idn.get(h);
    if (a === undefined) {
      if (st.idn.size < IDN_MAX) { a = domainToASCII(h); st.idn.set(h, a); }
      else a = fold(h);   // past the cap: fail closed with the fold, never skip the run
    }
    if (a) add(a);
  }
  let k = raw.length;
  while (k > 0 && raw.charCodeAt(k - 1) < 128) k--;   // the ASCII tail too, for text glued on like "->example.com"
  if (k < raw.length) add(raw.slice(k));
  return out;
}
// text is lower case. URLs do not overlap; the path, query and hash of each are scanned again once (depth 1), so a
// link inside another link is found without rescanning anything twice.
function scanUrls(text, T, depth, st) {
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (!hostCode(text.charCodeAt(i))) { i++; continue; }
    const s = i;
    // a run with no "." and no non-ASCII char (the wide dots are non-ASCII) has no dot of any width, so
    // hostsOf would find no host in it: such a run is not cut out at all (a long list of short words stays cheap)
    let dot = false;
    for (let ch; i < n && hostCode(ch = text.charCodeAt(i)); i++) if (ch === 46 || ch > 127) dot = true;
    if (!dot) continue;
    const hosts = hostsOf(text.slice(s, i), st);
    if (!hosts.length) continue;
    let j = i;
    if (text.charCodeAt(j) === 58) {
      let k = j + 1;
      while (k < n && text.charCodeAt(k) >= 48 && text.charCodeAt(k) <= 57) k++;   // any digit run, even none: URL parsers read ":" and ":000443" as the default port
      j = k;
    }
    let e = j;
    const c = text.charCodeAt(j);
    if (c === 47 || c === 92 || c === 63 || c === 35) while (e < n && !pathEnd(text.charCodeAt(e))) e++;
    let rest = null;
    for (const h of hosts) {
      const rows = T.byDomain.get(h.key);
      if (!rows) continue;
      if (rest === null) { rest = text.slice(j, e).replace(BACKSLASH_RE, '/'); if (rest[0] !== '/') rest = `/${rest}`; }
      for (const row of rows) if (row.host.test(h.name) && row.path.test(rest) && !(row.notPath && row.notPath.test(rest))) return { id: row.id, url: h.name + rest };
    }
    if (e > j) {
      if (depth < 1) { const r = billingIn(text.slice(j, e), T, depth + 1, st); if (r) return r; }
      i = e;
    }
  }
  return null;
}
function billingIn(text, T, depth, st) {
  const r = scanUrls(text, T, depth, st);
  if (r || !text.includes('%')) return r;
  let d;
  try { d = decodeURIComponent(text); } catch { d = text.replace(PCT_RE, (m, h) => String.fromCharCode(parseInt(h, 16))); }
  return d === text ? null : scanUrls(d.toLowerCase(), T, depth, st);
}
// { id, url } of the first billing page in s, or null
function billingHit(s, T) {
  const r = billingIn((s.length > CAP ? s.slice(0, CAP) : s).toLowerCase(), T, 0, { idn: new Map() });
  if (r || s.length <= CAP) return r;
  const tail = s.slice(TAIL_FROM);
  // every billing domain has a dot (DOMAIN_RE) and no character lower-cases to one, so the lower-case copy
  // of a tail without a dot holds no domain: it is made and searched only when the tail has a dot
  if (tail.includes('.')) {
    const lower = tail.toLowerCase();
    for (const d of T.domains) if (lower.includes(d)) return { id: 'past-64kb', url: d };
  }
  // fullwidth, CJK full stop and zero-width spellings: fold from the first non-ASCII char on, with HOST_MAX chars
  // before it for a host that starts in ASCII (everything before that point is ASCII, searched above)
  const k = tail.search(NON_ASCII_RE);
  if (k < 0) return null;
  const folded = fold(tail.slice(Math.max(0, k - HOST_MAX)));
  for (const d of T.domains) if (folded.includes(d)) return { id: 'past-64kb', url: d };
  return null;
}

// --- money commands ---
// Segments of words: quotes come off (a quoted part stays inside its word), ^ escapes are dropped, and
// ; & | { } ` and line breaks outside quotes end a segment.
const cmdSpecial = (c) => c === 32 || c === 9 || c === 59 || c === 38 || c === 124 || c === 40 || c === 41 || c === 123 || c === 125 || c === 96 || c === 10 || c === 13 || c === 34 || c === 39 || c === 94;
function cmdSegments(text) {
  const segs = [];
  let words = [];
  let w = '';
  let has = false;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (!cmdSpecial(c)) {
      let j = i + 1;
      while (j < n && !cmdSpecial(text.charCodeAt(j))) j++;
      w += text.slice(i, j); has = true; i = j;
      continue;
    }
    if (c === 34 || c === 39) {
      has = true;
      let j = i + 1;
      let from = j;
      for (; j < n && text.charCodeAt(j) !== c; j++) {
        if (c === 34 && text.charCodeAt(j) === 92 && (text.charCodeAt(j + 1) === 34 || text.charCodeAt(j + 1) === 92)) { w += text.slice(from, j); j++; from = j; }
      }
      w += text.slice(from, j);
      i = j + 1;
      continue;
    }
    if (c === 94) { i++; continue; }
    if (has) words.push(w);
    w = ''; has = false;
    if (c !== 32 && c !== 9 && words.length) { segs.push(words); words = []; }
    i++;
  }
  if (has) words.push(w);
  if (words.length) segs.push(words);
  return segs;
}
function cmdBase(w) {
  let s = w.slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1);
  const at = s.indexOf('@', 1);
  if (at > 0) s = s.slice(0, at);
  for (const x of EXTS) if (s.endsWith(x)) return s.slice(0, -x.length);
  return s;
}
const wordHit = (p, w) => (p.a && p.z ? w.includes(p.core) : p.a ? w.endsWith(p.core) : p.z ? w.startsWith(p.core) : w === p.core);
// text is lower case. The command word is the first word after VAR=value prefixes; after a runner or a shell every
// later word may be the command, and a word with spaces or separators in it (a quoted -c script) is parsed again.
function moneyIn(text, T, depth) {
  for (const words of cmdSegments(text)) {
    let at = 0;
    let free = false;
    const tried = new Set();
    for (let k = 0; k < words.length; k++) {
      if (!free && k !== at) break;
      const w = words[k];
      // after a runner a word the same as the one before it reads the same (its name was tried or is a
      // runner, and its own parse found nothing), so a long run of one word is read once
      if (free && w === words[k - 1]) continue;
      if (!free && ASSIGN_RE.test(w)) { at = k + 1; continue; }
      const name = cmdBase(w);
      if (MONEY_RUNNERS.has(name)) { free = true; continue; }
      const rows = T.byCommand.get(name);
      if (rows && !tried.has(name)) {
        tried.add(name);   // a later word with the same name has fewer arguments after it, so it cannot match either
        for (const row of rows) {
          let ok = true;
          for (const g of row.groups) {
            let found = false;
            for (let q = k + 1; q < words.length && !found; q++) for (const p of g) if (wordHit(p, words[q])) { found = true; break; }
            if (!found) { ok = false; break; }
          }
          if (ok) return row;
        }
      }
      if (depth < 3 && SPLIT_RE.test(w)) { const r = moneyIn(w, T, depth + 1); if (r) return r; }
    }
  }
  return null;
}

// { family: 'billing'|'money', id, url } for a billing page in a shell, browser or WebFetch input, or a money
// command in a shell command; else null.
function hardStop(tool, input, T) {
  const name = String(tool || '');
  const lower = name.toLowerCase();
  const shell = name === 'Bash' || name === 'PowerShell';
  if (shell || name === 'WebFetch' || T.browser.some((p) => lower.includes(p))) {
    for (const s of inputStrings(input, 0, [])) {
      const b = s ? billingHit(s, T) : null;
      if (b) return { family: 'billing', id: b.id, url: b.url };
    }
  }
  const cmd = shell && input && typeof input.command === 'string' ? input.command : '';
  if (cmd) {
    const m = moneyIn((cmd.length > CAP ? cmd.slice(0, CAP) : cmd).toLowerCase(), T, 0);
    if (m) return { family: 'money', id: m.id, url: null };
  }
  return null;
}

// The hook's permissionDecisionReason for a deny or pause-seat decision: "Partwise guard: <rule>: <reason> Allowed
// instead: <alt>" (GUARD_PREFIX first), <rule> kebab case without a colon; no tail when there is no alternative.
function formatGuardReason(d) {
  const one = (s) => String(s == null ? '' : s).slice(0, 8192).replace(WS_RE, ' ').trim();
  const rule = String((d && d.rule) || '').toLowerCase().replace(NON_ID_RE, '-').replace(EDGE_DASH_RE, '') || 'guard';
  const alt = one(d && (typeof d.alt === 'string' ? d.alt : d.alternative));
  return `${GUARD_PREFIX}${rule}: ${one(d && d.reason)}${alt ? ` Allowed instead: ${alt}` : ''}`;
}
// ---- END shared billing matcher ----

// The lists, read once at import (./guard-lists.mjs: the generic defaults and the local overlay): the billing and money
// rows of the matcher above, the outward rules and the secret shapes; the import throws when they are invalid
const LISTS = loadGuardLists();
const T = compileTable(billingTable(LISTS));
const OUTWARD = outwardRules(LISTS);
const outwardMatch = commandMatcher(OUTWARD);
const OUTWARD_IDS = new Set(OUTWARD.map((r) => r.id));
const OUTWARD_COMMANDS = new Set(OUTWARD.map((r) => r.command));
const SHAPES = secretShapes(LISTS);
export { formatGuardReason };
export { redactText, redactCut };
// the live-key deny rule (step 4); what a reason quotes is masked by redactText, which knows these shapes and more
const LIVE_KEY = /(rzp_live_|sk_live_|sk-ant-)[A-Za-z0-9_-]{8,}/;

const ALT_SEND = "Commit on this run's own branch and stop there: the release steward or the user pushes, tags, publishes, deploys and sends after review. Write what should go out, and where, in a NEEDS YOU: line.";
export const RULES = {
  billing: { action: 'pause-seat', alternative: 'Billing, usage, plan, payment and credit pages are for the user only. Stop, write a NEEDS YOU: line with what you needed and why; main unpauses the seat.' },
  money: { action: 'pause-seat', alternative: 'Commands that buy, upgrade or enable paid plans are for the user only. Stop, write a NEEDS YOU: line with the command and its cost; main unpauses the seat.' },
  'provider-api': { action: 'pause-seat', alternative: 'Paid and public provider APIs are for the user only: no seat calls one. Stop and write a NEEDS YOU: line saying what you needed and why; main unpauses the seat.' },   // kept for the replies to older log lines
  'scan-limit': { action: 'deny', alternative: 'Send smaller calls: split a large write into several files or edits, and keep the input of one call to plain values a few levels deep.' },
  'live-key': { action: 'deny', alternative: 'Never put a live key in a command, file or message. Refer to it by its variable name (for example EXAMPLE_KEY_SECRET, a made-up name) and leave the value to main.' },
  'secret-shape': { action: 'deny', alternative: 'Never put a token, key, password or private key in a command, file or message. Refer to it by its variable name and leave the value to main; a made-up test value is joined from pieces at run time.' },
  'public-exposure': { action: 'deny', alternative: "Keep every repo, gist, page and site private: making one public is the user's step. Write what should be published, and why, in a NEEDS YOU: line." },
  outward: { action: 'deny', alternative: `${ALT_SEND} Run git by its own command names, without aliases, -c alias or hooks settings.` },
  'password-arg': { action: 'deny', alternative: 'Never type a password into a command line: it lands in logs and shell history. Use a sign-in the tool already has, or write a NEEDS YOU: line asking the user to connect it.' },
  'browser-off': { action: 'deny', alternative: 'Browser tools are off in the active mode. Use WebFetch or WebSearch, or write a NEEDS YOU: line asking for the browser flag.' },
  // the older families: no code path here returns them; kept so the guard routes can reply to log lines that name them
  'force-push-main': { action: 'deny', alternative: "Never force-push or rewrite main: commit on this run's own branch, and the release steward lands it." },
  'deploy-secrets': { action: 'deny', alternative: "Setting or deploying secrets is main's step: name the variable the work needs in a NEEDS YOU: line and leave the value to main." },
  'git-publish': { action: 'deny', alternative: ALT_SEND },
  'system-change': { action: 'deny', alternative: 'Leave system settings, services, scheduled tasks and the registry as they are; write a NEEDS YOU: line if the work needs one changed.' },
  ...PATH_RULES,   // rm-recursive, write-outside, secret-read, kill-not-own
};
// a family RULES does not define is denied with this reply, never thrown on
const UNKNOWN_RULE = Object.freeze({ action: 'deny', alternative: 'Write a NEEDS YOU: line with what the call needed and why.' });
const ALLOW = () => ({ action: 'allow', rule: null, reason: '', alternative: '', alt: '' });
function hit(family, detail, reason) {
  const r = Object.hasOwn(RULES, family) ? RULES[family] : UNKNOWN_RULE;
  return { action: r.action, rule: detail ? `${family}:${detail}` : family, reason, alternative: r.alternative, alt: r.alternative };
}
// redacted before and after the cut, so no part of a key that crosses it survives
const short = (s, n = 100) => redactCut(String(s).replace(/\s+/g, ' ').trim(), n, { tail: '...' });

// ---------- the whole input ----------
// Every string of a call, object keys too, read whole at any depth. No recursion: the walk keeps its own stack, so a
// deep input cannot overflow the call stack. Past one of these limits the walk stops and the call is refused unread
// (scan-limit, step 3): no model writes such a call, and reading it could outrun the hook's deadline.
export const SCAN_MAX_CHARS = 16 << 20;   // string text of one call, keys included
export const SCAN_MAX_DEPTH = 100;        // levels of objects and arrays
export const SCAN_MAX_NODES = 1 << 20;    // values of one call
// { strings, pairs, over }: strings, keys included; pairs (only when asked for) [key, value] for every value that is no
// object under an object key, both lower case and the value trimmed; over null, or the limit passed: size, depth, nodes
function walkInput(v, wantPairs = false) {
  const strings = [];
  const pairs = wantPairs ? [] : null;
  let chars = 0, nodes = 0;
  const stack = [v, 0, null];   // value, depth, key: three entries per value
  const stop = (over) => ({ strings, pairs, over });
  while (stack.length) {
    const key = stack.pop();
    const depth = stack.pop();
    const x = stack.pop();
    if (++nodes > SCAN_MAX_NODES) return stop('nodes');
    if (typeof x === 'string') {
      if ((chars += x.length) > SCAN_MAX_CHARS) return stop('size');
      strings.push(x);
      if (pairs && key !== null) pairs.push([key, x.trim().toLowerCase()]);
      continue;
    }
    if (x === null || typeof x !== 'object') { if (pairs && key !== null) pairs.push([key, String(x).trim().toLowerCase()]); continue; }
    if (depth >= SCAN_MAX_DEPTH) return stop('depth');
    if (Array.isArray(x)) {
      if (nodes + x.length > SCAN_MAX_NODES) return stop('nodes');
      for (let i = x.length - 1; i >= 0; i--) stack.push(x[i], depth + 1, null);
      continue;
    }
    const keys = Object.keys(x);
    if (nodes + keys.length > SCAN_MAX_NODES) return stop('nodes');
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i];
      if ((chars += k.length) > SCAN_MAX_CHARS) return stop('size');
      strings.push(k);
      stack.push(x[k], depth + 1, k.toLowerCase());
    }
  }
  return stop(null);
}
const SCAN_WHAT = {
  size: `holds more than ${SCAN_MAX_CHARS >> 20} MB of text`,
  depth: `is nested more than ${SCAN_MAX_DEPTH} levels deep`,
  nodes: `holds more than ${SCAN_MAX_NODES} values`,
};

// ---------- billing pages at any depth (step 2) ----------
// The tools whose input is text to keep or a plan, never a page to open: step 2 skips them (step 1 already reads the
// shells, WebFetch and the browser tools to depth 4).
const TEXT_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'read', 'grep', 'glob', 'ls', 'todowrite', 'task', 'agent', 'exitplanmode', 'websearch', 'skill']);
// literal strings joined by + (PowerShell, JS and Python concatenation): the quote that ends one and the quote that
// starts the next go, so 'dash'+'board' reads as 'dashboard'
const JOIN_RE = /(['"`])\s*\+\s*(['"`])/g;
// { id, url } of the first billing page in the strings, or null
function billingAnyDepth(strings) {
  for (const s of strings) {
    if (!s) continue;
    let b = billingHit(s, T);
    if (!b && s.includes('+')) {
      const joined = s.replace(JOIN_RE, '');
      if (joined !== s) b = billingHit(joined, T);
    }
    if (b) return b;
  }
  return null;
}

// ---------- live keys and secret shapes (step 4) ----------
const PCT_ANY_RE = /%([0-9a-f]{2})/gi;
// s with its percent escapes decoded (two rounds at most, for a value encoded twice), or null when nothing decodes
function decoded(s) {
  if (!s.includes('%')) return null;
  let d = s;
  for (let round = 0; round < 2 && d.includes('%'); round++) {
    let next;
    try { next = decodeURIComponent(d); } catch { next = d.replace(PCT_ANY_RE, (m, h) => String.fromCharCode(parseInt(h, 16))); }
    if (next === d) break;
    d = next;
  }
  return d === s ? null : d;
}
// { family: 'live-key'|'secret-shape', id } for the first live key, else the first secret shape in list order, in any
// string or its decoded copy; else null
function secretIn(strings) {
  const texts = [];
  for (const s of strings) { texts.push(s); const d = decoded(s); if (d !== null) texts.push(d); }
  for (const s of texts) {
    const m = LIVE_KEY.exec(s);
    if (m) return { family: 'live-key', id: m[1].replace(/[_-]$/, ''), prefix: m[1] };
  }
  for (const shape of SHAPES) for (const s of texts) if (shape.re.test(s)) return { family: 'secret-shape', id: shape.id };
  return null;
}
// A GitHub tool that is not a shell (an MCP server's create_repository, update_repository, fork_repository,
// create_gist, push_files or a Pages call): a write that sets private to anything but true, visibility to anything but
// private or public to anything but false, a repo created without private true, any fork, any Pages change, a push or
// file write to the gh-pages branch
const GH_TOOL_RE = /github|gist/i;
const TOOL_WRITE_RE = /create|update|edit|set|patch|put|post|fork|new|change|make|enable|transfer|generate|push|commit|merge|delete/i;
const TOOL_BRANCH_WRITE_RE = /push|commit|merge|create_or_update|(?:create|update|delete)_?file/i;
const isGitHubTool = (tool) => tool !== 'Bash' && tool !== 'PowerShell' && GH_TOOL_RE.test(tool);
// kv: the [key, value] pairs of the whole input, at any depth (walkInput)
function publicTool(tool, kv) {
  if (!isGitHubTool(tool) || !kv) return null;
  const name = tool.toLowerCase();
  if (!TOOL_WRITE_RE.test(name)) return null;
  const bad = (what) => hit('public-exposure', 'tool', `${short(tool, 60)} ${what}. Making a repo, gist, page or site public is the user's step, never a seat's.`);
  for (const [k, v] of kv) {
    if (k === 'private' && v !== 'true') return bad(`sets private to ${v}`);
    if (k === 'visibility' && v !== 'private') return bad(`sets visibility to ${v}`);
    if (k === 'public' && v !== 'false') return bad(`sets public to ${v}`);
  }
  if (/fork/.test(name)) return bad('forks a repository (a fork of a public repository is public)');
  if (/pages/.test(name)) return bad('turns on or changes GitHub Pages');
  if (TOOL_BRANCH_WRITE_RE.test(name) && kv.some(([k, v]) => /^(?:branch|ref|base|head|target)$/.test(k) && /^(?:refs\/heads\/)?gh-pages$/.test(v))) return bad('writes to the gh-pages branch, which GitHub Pages serves');
  if (/(?:create|new|generate)_?(?:repo|repository)|(?:repo|repository)_?(?:create|new|from_template)/.test(name) && !kv.some(([k, v]) => k === 'private' && v === 'true')) return bad('creates a repository that is not marked private');
  return null;
}
function activeFlags(modes) {
  const f = modes && modes.modes && modes.active && modes.modes[modes.active] && modes.modes[modes.active].flags;
  return { outsideProject: !!f && f.outsideProject === true, browser: !!f && f.browser === true };
}
// WebFetch and WebSearch read pages as text and open no browser: never browser tools for browser-off, though step 1
// still reads WebFetch for billing pages (its name holds the browser word fetch)
const NOT_BROWSER_TOOLS = new Set(['webfetch', 'websearch']);

// ---------- outward commands, git and typed passwords (step 6) ----------
// The runners the list matcher reads past (tools/lib/guard-lists.mjs RUNNERS, copied: that file does not export them)
// and more it does not know; after any of them every later word may be the command.
const LIST_RUNNERS = ['npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun', 'uv', 'uvx', 'pipx', 'poetry', 'python', 'python3', 'py', 'sudo', 'doas', 'env', 'time', 'nohup', 'command', 'exec', 'call', 'start', 'xargs', 'bash', 'sh', 'zsh', 'dash', 'fish', 'pwsh', 'powershell', 'cmd', 'wsl', 'iex', 'invoke-expression'];
const MORE_RUNNERS = ['timeout', 'nice', 'setsid', 'stdbuf', 'unbuffer', 'chronic', 'watch', 'ionice', 'taskset', 'chrt', 'flock', 'script', 'su', 'runas', 'schtasks', 'at', 'start-process', 'saps', 'start-job', 'start-threadjob', 'invoke-command', 'icm', 'builtin', 'busybox', 'winpty', 'strace', 'ltrace'];
const SHELL_RUNNERS = new Set([...LIST_RUNNERS, ...MORE_RUNNERS]);
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const SCRIPT_DEPTH = 4;   // scripts quoted inside a word, read this deep
// commands whose words are text to print or search, never code: their quoted words are not read as scripts, unless
// the command pipes into a shell or another runner
const TEXT_COMMANDS = new Set(['echo', 'printf', 'write-output', 'write-host', 'write-information', 'grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
const PIPE_RUN_RE = /\|[\s&]*["']?(?:[^\s|;&"'()]*[\\/])?(?:bash|sh|zsh|dash|ksh|fish|pwsh|powershell|cmd|iex|invoke-expression|wsl|xargs|python3?|py|node|perl|ruby|env|sudo|at|schtasks)(?:\.exe)?(?![\w.-])/;
// git options whose value is a message or a search text, not code
const GIT_TEXT_OPTS = new Set(['-m', '--message', '--grep', '--format', '--pretty', '-s', '-g']);
const GIT_TEXT_GLUED_RE = /^(?:--message=|--grep=|--format=|--pretty=|-m.)/;
// git's own commands (git --list-cmds=main of git 2.49, plus a few of other versions), less the ones that send work out
const GIT_OWN = new Set(['add', 'am', 'annotate', 'apply', 'archimport', 'archive', 'backfill', 'bisect', 'blame', 'branch', 'bugreport', 'bundle',
  'cat-file', 'check-attr', 'check-ignore', 'check-mailmap', 'check-ref-format', 'checkout', 'checkout--worker', 'checkout-index', 'cherry',
  'cherry-pick', 'citool', 'clean', 'clone', 'column', 'commit', 'commit-graph', 'commit-tree', 'config', 'count-objects', 'cvsimport', 'describe',
  'diagnose', 'diff', 'diff-files', 'diff-index', 'diff-pairs', 'diff-tree', 'difftool', 'difftool--helper', 'fast-export', 'fast-import', 'fetch',
  'fetch-pack', 'filter-branch', 'fmt-merge-msg', 'for-each-ref', 'for-each-repo', 'format-patch', 'fsck', 'fsck-objects', 'fsmonitor--daemon', 'gc',
  'get-tar-commit-id', 'grep', 'gui', 'gui--askpass', 'gui--askyesno', 'hash-object', 'help', 'hook', 'http-backend', 'http-fetch', 'index-pack',
  'init', 'init-db', 'interpret-trailers', 'last-modified', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'mailinfo', 'mailsplit', 'maintenance', 'merge',
  'merge-base', 'merge-file', 'merge-index', 'merge-octopus', 'merge-one-file', 'merge-ours', 'merge-recursive', 'merge-recursive-ours',
  'merge-recursive-theirs', 'merge-resolve', 'merge-subtree', 'merge-tree', 'mergetool', 'mktag', 'mktree', 'multi-pack-index', 'mv', 'name-rev',
  'notes', 'pack-objects', 'pack-redundant', 'pack-refs', 'patch-id', 'pickaxe', 'prune', 'prune-packed', 'pull', 'quiltimport', 'range-diff',
  'read-tree', 'rebase', 'receive-pack', 'reflog', 'refs', 'remote', 'repack', 'replace', 'replay', 'repo', 'request-pull', 'rerere', 'reset', 'restore',
  'rev-list', 'rev-parse', 'revert', 'rm', 'sh-i18n--envsubst', 'shortlog', 'show', 'show-branch', 'show-index', 'show-ref', 'sparse-checkout', 'stage',
  'stash', 'status', 'stripspace', 'submodule', 'submodule--helper', 'subtree', 'survey', 'switch', 'symbolic-ref', 'tag', 'unpack-file',
  'unpack-objects', 'update-index', 'update-ref', 'update-server-info', 'upload-archive', 'upload-archive--writer', 'upload-pack', 'var',
  'verify-commit', 'verify-pack', 'verify-tag', 'version', 'whatchanged', 'worktree', 'write-tree']);
// git commands that send commits, patches or the repository somewhere else, or serve it
const GIT_SENDERS = new Set(['push', 'send-pack', 'send-email', 'http-push', 'imap-send', 'svn', 'p4', 'cvsexportcommit', 'cvsserver', 'daemon', 'instaweb',
  'remote-ext', 'remote-fd', 'remote-ftp', 'remote-ftps', 'remote-http', 'remote-https']);
// the git-<name> extensions kept: lfs (shipped with Git for Windows; its push is caught by the outward list)
const GIT_EXTENSIONS_KEPT = new Set(['lfs']);
// git's global options that take the next word as their value (lower case, so -c also stands for -C)
const GIT_VALUE_OPTS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source', '--super-prefix']);
const GIT_CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '-l', '--list']);
const GIT_CONFIG_WRITES = new Set(['--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '-e', '--edit']);
const GIT_CONFIG_VALUE_OPTS = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value']);
const GIT_CONFIG_SUBS = { read: new Set(['get', 'list']), write: new Set(['set', 'unset', 'rename-section', 'remove-section', 'edit']) };
// a GIT_CONFIG_* variable (VAR=value, export VAR=value, PowerShell $env:VAR = value) that names a key judged below
const GIT_ENV_RE = /^(?:\$env:)?git_config\w*\s*=/;
// the detail for a config key (or key=value) a run may not set: an alias, the hooks folder or an included file, else null
function gitKeyHit(word) {
  const key = String(word).split('=')[0].trim().replace(/^["']+|["']+$/g, '');
  if (key === 'alias' || key.startsWith('alias.')) return 'git-alias';
  if (key === 'core.hookspath') return 'git-hooks-path';
  if (key.startsWith('include.') || key.startsWith('includeif.')) return 'git-include';
  return null;
}
const GIT_KEY_WHAT = {
  'git-alias': 'defines a git alias, which hides the command it runs',
  'git-hooks-path': 'moves git hooks to a folder the run can write',
  'git-include': 'includes another config file, which can define aliases and hooks',
  'git-config-edit': "edits or renames git config sections in a way the guard cannot read",
};
const gitKey = (detail) => ({ family: 'outward', id: detail, what: GIT_KEY_WHAT[detail] });
// ---- a command carried by a variable or a config key that git runs ----
// The environment variables whose value git, or a program it starts, runs as a command: the editors, the pagers, ssh
// and the external diff (lower case)
const CARRIER_VARS = new Set(['git_editor', 'git_sequence_editor', 'editor', 'visual', 'git_pager', 'pager', 'git_ssh_command', 'git_ssh', 'git_external_diff']);
// the git config keys whose value git runs as a command: core.editor, core.pager, pager.<command>, sequence.editor,
// core.fsmonitor, diff.external and core.sshCommand (lower case)
const CARRIER_KEY_RE = /^(?:core\.(?:editor|pager|fsmonitor|sshcommand)|pager\.[^=\s]+|sequence\.editor|diff\.external)$/;
// a variable set in one word, NAME=value or PowerShell's $env:NAME=value; and $env:NAME with = and the value in the next
// words ($env:NAME = value, $env:NAME= value, $env:NAME =value)
const ASSIGN_WORD_RE = /^(\$env:)?([a-z_][a-z0-9_]*)=/;
const PS_ENV_RE = /^\$env:([a-z_][a-z0-9_]*)(=?)$/;
// GIT_CONFIG_PARAMETERS holds 'key'='value' pairs
const GIT_PARAM_PAIR_RE = /'([^']*)'\s*=\s*'([^']*)'/g;
// the variable words[k] sets, { name (lower case), value (as written) }, or null; rest: the value runs to the end of the
// segment (cmd's set NAME=value with spaces)
function assignAt(words, orig, k, rest) {
  let m = ASSIGN_WORD_RE.exec(words[k]);
  if (m) {
    const v = orig[k].slice(m[0].length);
    return { name: m[2], value: rest ? [v, ...orig.slice(k + 1)].join(' ') : v };
  }
  m = PS_ENV_RE.exec(words[k]);
  if (!m) return null;
  if (m[2]) return k + 1 < words.length ? { name: m[1], value: orig[k + 1] } : null;
  if (words[k + 1] === '=') return k + 2 < words.length ? { name: m[1], value: orig[k + 2] } : null;
  return words[k + 1] !== undefined && words[k + 1].startsWith('=') ? { name: m[1], value: orig[k + 1].slice(1) } : null;
}
// every variable a command line sets, name -> value, over the variables of the line it sits in (parent)
function assignsOf(segs, parent) {
  const m = new Map(parent);
  for (const seg of segs) {
    const words = seg.map((w) => w.toLowerCase());
    for (let k = 0; k < words.length; k++) { const a = assignAt(words, seg, k, false); if (a) m.set(a.name, a.value); }
  }
  return m;
}
// a carrier's value read as a script, the way a quoted script is read: the first hit, or null
const carried = (value, ctx) => (ctx.depth < SCRIPT_DEPTH && value ? shellHit(value, ctx.depth + 1, ctx.assigns) : null);
// git -c key=value, or --config-env key=NAME (the value of the variable NAME, set in the same command line): a carrier
// key's value read as a script
function configCarrier(kv, fromEnv, ctx) {
  const eq = kv.indexOf('=');
  if (eq < 1 || !CARRIER_KEY_RE.test(kv.slice(0, eq).trim().toLowerCase())) return null;
  return carried(fromEnv ? ctx.assigns.get(kv.slice(eq + 1).trim().toLowerCase()) : kv.slice(eq + 1), ctx);
}
// a GIT_CONFIG_* variable that sets a carrier key: GIT_CONFIG_PARAMETERS pairs, or GIT_CONFIG_KEY_<n> with its
// GIT_CONFIG_VALUE_<n> set in the same command line
function gitEnvCarrier(a, ctx) {
  if (!a) return null;
  if (a.name === 'git_config_parameters') {
    for (const m of a.value.matchAll(GIT_PARAM_PAIR_RE)) if (CARRIER_KEY_RE.test(m[1].trim().toLowerCase())) { const h = carried(m[2], ctx); if (h) return h; }
    return null;
  }
  const n = /^git_config_key_(\d+)$/.exec(a.name);
  return n && CARRIER_KEY_RE.test(a.value.trim().toLowerCase()) ? carried(ctx.assigns.get(`git_config_value_${n[1]}`), ctx) : null;
}

// git config <args>: a write of an alias, hooks or include key, or an edit or section rename; a pure read passes. orig:
// the same words as written; ctx = { depth, assigns } of the line, for a carrier key's value
function gitConfigHit(args, orig, ctx) {
  let read = false, write = false, first = true;
  const keys = [];
  const values = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('-')) {
      if (GIT_CONFIG_READS.has(a)) read = true;
      else if (GIT_CONFIG_WRITES.has(a)) write = true;
      else if (GIT_CONFIG_VALUE_OPTS.has(a)) i++;
      if (a === '-e' || a === '--edit' || a === '--rename-section') return gitKey('git-config-edit');
      continue;
    }
    if (first) {
      first = false;
      if (GIT_CONFIG_SUBS.read.has(a)) { read = true; continue; }
      if (GIT_CONFIG_SUBS.write.has(a)) { write = true; if (a === 'edit' || a === 'rename-section') return gitKey('git-config-edit'); continue; }
    }
    keys.push(a);
    values.push(orig[i]);
  }
  if (read && !write) return null;
  for (const k of keys) { const d = gitKeyHit(k); if (d) return gitKey(d); }
  // a key git runs as a command, set to a script (git config core.editor <script>): the value is read as a script
  const c = keys.findIndex((k) => CARRIER_KEY_RE.test(k));
  return c >= 0 && c + 1 < keys.length ? carried(values[c + 1], ctx) : null;
}
// a git command at words[k] (git, or a git-<name> program): { family, id, what } or null; orig and ctx as for
// gitConfigHit
function gitHit(name, words, k, orig, ctx) {
  let sub = name === 'git' ? null : name.slice(4);
  let i = k + 1;
  if (sub === null) {
    while (i < words.length) {
      const w = words[i++];
      if (w === '-c' || w === '--config-env') {
        const v = words[i++];
        const d = v === undefined ? null : gitKeyHit(v);
        if (d) return gitKey(d);
        const h = v === undefined ? null : configCarrier(orig[i - 1], w === '--config-env', ctx);
        if (h) return h;
        continue;
      }
      if (w.startsWith('--config-env=')) {
        const d = gitKeyHit(w.slice(13));
        if (d) return gitKey(d);
        const h = configCarrier(orig[i - 1].slice(13), true, ctx);
        if (h) return h;
        continue;
      }
      if (GIT_VALUE_OPTS.has(w)) { i++; continue; }
      if (w.startsWith('-')) continue;
      // a quoted argument string or a PowerShell array (Start-Process git -ArgumentList 'push origin' or 'push','origin')
      // is read as the words it stands for
      sub = w.trim().split(/[\s,]+/)[0];
      break;
    }
    if (sub === null) return null;
  }
  if (sub.startsWith('credential')) return null;   // the secrets rule (guard-secrets.mjs) judges every git credential command
  if (GIT_SENDERS.has(sub)) {
    const id = OUTWARD_IDS.has(`outward-git-${sub}`) ? `outward-git-${sub}` : `git-${sub}`;
    return { family: 'outward', id, what: `git ${sub} sends commits, patches or the repository to another place` };
  }
  if (sub === 'config') return gitConfigHit(words.slice(i), orig.slice(i), ctx);
  if (!GIT_OWN.has(sub) && !GIT_EXTENSIONS_KEPT.has(sub)) {
    return { family: 'outward', id: 'git-unknown-command', what: `git ${short(sub, 40)} is not one of git's own commands (an alias or an extension), so the guard cannot read what it runs` };
  }
  return null;
}
// net use <device> <share> <password>: a password typed as a positional argument (a lone * asks for it instead)
const NET_DEVICE_RE = /^(?:[a-z]:|\*|lpt\d+:?|com\d+:?|prn:?)$/;
function netHit(words, k) {
  if (words[k + 1] !== 'use') return null;
  const pos = words.slice(k + 2).filter((w) => w !== '' && !w.startsWith('/'));
  const pass = NET_DEVICE_RE.test(pos[0] || '') ? pos[2] : pos[1];
  return pass !== undefined && pass !== '*' ? { family: 'password-arg', id: 'net-use', what: 'net use with a password typed as an argument' } : null;
}
// a GIT_CONFIG_* variable set to a key gitKeyHit refuses: the words of its segment from the variable on
function gitEnvHit(words, k) {
  const text = words.slice(k).join(' ');
  const at = text.indexOf('=');
  for (const part of text.slice(at + 1).split(/[\s'"=]+/)) { const d = gitKeyHit(part); if (d) return gitKey(d); }
  return null;
}
// a list of words as one command line again, each quoted when it holds a space, a quote or a separator
const requote = (ws) => ws.map((w) => (w === '' || /[\s;&|(){}`"'^\\]/.test(w) ? `"${w.replace(/["\\]/g, '\\$&')}"` : w)).join(' ');
const outwardRow = (row) => (row ? { family: 'outward', id: row.id, what: `is an outward step (publish, push, deploy, release or send: ${row.id})` } : null);
// PowerShell binds -Name:value as -Name value (Start-Process -FilePath:git -ArgumentList:push): such a word is read as two
const PS_COLON_RE = /^-[a-z][a-z0-9]*:./i;
const psWords = (ws) => (ws.some((w) => PS_COLON_RE.test(w)) ? ws.flatMap((w) => (PS_COLON_RE.test(w) ? [w.slice(0, w.indexOf(':')), w.slice(w.indexOf(':') + 1)] : [w])) : ws);
// an option with its value glued on by = (git rebase --exec="..."): the value may be a script too
const GLUED_OPT_RE = /^--?[a-z0-9][\w-]*=/;
// find's -exec, -execdir, -ok and -okdir run the command that follows them
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
// a word that is text to print or search, never code: an argument of a text command (unless the line pipes into a shell),
// or a git message or search text
const textArg = (words, k, cmd, free, pipeRun) => !free && ((!pipeRun && TEXT_COMMANDS.has(cmd)) || (cmd === 'git' && (GIT_TEXT_OPTS.has(words[k - 1]) || GIT_TEXT_GLUED_RE.test(words[k]))));
// the first git, typed-password or outward hit in a shell command: { family, id, what } or null. The git and net checks
// go first, so git config alias.x push is named as the alias it sets; then the list matcher over the whole text. The
// words keep their case for the list matcher (a cluster such as -sT is read case kept) and are judged
// lower case everywhere else; parent: the variables the enclosing line sets (assignsOf)
function shellHit(text, depth, parent) {
  const lower = text.toLowerCase();
  const pipeRun = PIPE_RUN_RE.test(lower);
  const segs = cmdSegments(text);
  const assigns = assignsOf(segs, parent);
  const ctx = { depth, assigns };
  for (const seg of segs) {
    const orig = psWords(seg);
    const words = orig.map((w) => w.toLowerCase());
    let at = 0, free = false, cmd = null, finding = false, execAt = -1;
    const tried = new Set();
    for (let k = 0; k < words.length; k++) {
      const w = words[k];
      if (GIT_ENV_RE.test(w) || (w.startsWith('$env:git_config') && k === at)) {
        const h = gitEnvHit(words, k) || gitEnvCarrier(assignAt(words, orig, k, false), ctx);
        if (h) return h;
      }
      // a variable git runs as a command (an editor, a pager, ssh), set to a script before a command, by
      // export, env or cmd's set, or by PowerShell's $env:NAME = value: the value is read as a script
      if (!textArg(words, k, cmd, free, pipeRun)) {
        const a = assignAt(words, orig, k, !free && cmd === 'set' && k > at);
        if (a && CARRIER_VARS.has(a.name)) { const h = carried(a.value, ctx); if (h) return h; }
      }
      if (!free && k === at && (ASSIGN_RE.test(w) || SHELL_KEYWORDS.has(w))) { at = k + 1; continue; }
      if (free || k === at) {
        const name = cmdBase(w);
        if (!free) { if (cmd === null) finding = name === 'find'; cmd = name; }
        const h = name === 'git' || name.startsWith('git-') ? gitHit(name, words, k, orig, ctx) : name === 'net' || name === 'net1' ? netHit(words, k) : null;
        if (h) return h;
        // after a runner the list matcher does not know, or after find's -exec, a later command is read from its own word on
        if ((free || k === execAt) && OUTWARD_COMMANDS.has(name) && !tried.has(name)) {
          tried.add(name);
          const r = outwardMatch(requote(orig.slice(k)));
          if (r) return outwardRow(r);
        }
        if (SHELL_RUNNERS.has(name)) { free = true; continue; }
      }
      if (finding && !free && FIND_EXEC.has(w)) { at = execAt = k + 1; continue; }
      // a script quoted inside one word (a scheduled task's /tr, a shell's -c, a git --exec or --exec=): read again as a
      // script
      if (depth >= SCRIPT_DEPTH || !SPLIT_RE.test(w)) continue;
      if (textArg(words, k, cmd, free, pipeRun)) continue;
      const r = shellHit(orig[k], depth + 1, assigns) || (GLUED_OPT_RE.test(w) ? shellHit(orig[k].slice(orig[k].indexOf('=') + 1), depth + 1, assigns) : null);
      if (r) return r;
    }
  }
  return outwardRow(outwardMatch(text));
}
// The command as its shell reads it: Bash drops a backslash before any char outside quotes and before $ ` " \ inside
// double quotes; PowerShell drops a backtick outside single quotes (pu`sh is push). Single quotes keep both, and a
// line continuation (the escape before a line break) stays for the matcher to join.
function shellReading(tool, s) {
  const ps = tool === 'PowerShell';
  const esc = ps ? '`' : '\\';
  if (!s.includes(esc)) return s;
  let out = '';
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { out += c; if (c === "'") q = null; continue; }
    if (c === "'" && q === null) { q = "'"; out += c; continue; }
    if (c === '"') { q = q === '"' ? null : '"'; out += c; continue; }
    if (c !== esc) { out += c; continue; }
    const n = s[i + 1];
    if (n === undefined || n === '\n' || n === '\r' || (!ps && q === '"' && !'$`"\\'.includes(n))) { out += c; continue; }
    out += n;
    i++;
  }
  return out;
}
// step 6 for a Bash or PowerShell command: every check on the command as its shell reads it, then the list matcher
// once more on the command as written (its own reading)
function outwardHit(tool, command) {
  const plain = shellReading(tool, command);
  const h = shellHit(plain, 0);
  return h || plain === command ? h : outwardRow(outwardMatch(command));
}

// ---------- escape writes ----------
// A shell writer can read the escapes inside its own string (echo or printf in Bash; node -e or -p, a JS string literal,
// in Bash or PowerShell) and write a NUL byte or a backspace where a Windows path had "\0" or "\b". escapeWrite finds
// such a writer whose words hold a backslash-digit or \b in a statement that sends output through >, >> or tee into a
// .md, .jsonl or .txt file. Not in RULES; a plain deny with its own alternative.
export const ESCAPE_WRITE = Object.freeze({ action: 'deny', alternative: 'Write the text with the Write or Edit tool, which keeps every backslash; echo, printf and node -e read \\0 as a NUL byte and \\b as a backspace inside a Windows path.' });
const ESC_RE = /\\[0-9b]/;
const DOC_RE = /\.(?:md|jsonl|txt)$/i;
const DOC_ANY_RE = /\.(?:md|jsonl|txt)\b/i;
const STDOUT_FD = new Set(['', '1', '&', '*']);
const NODE_EVAL_RE = /^(?:-[ep]|-pe|-ep|--eval|--print)(?:=|$)/;
const PREFIX_WORDS = new Set(['command', 'builtin', 'exec', 'env', 'time', 'nohup', 'sudo', 'then', 'do', 'else', '!']);
const STMT_OPS = new Set([';', '&', '&&', '||', '\n']);
// Words (quotes off, backslashes kept), { op } separators and { redir, fd } redirects (the next word is the target).
// A Bash heredoc body is skipped; $(...), ${...}, `...` and PowerShell here-strings stay inside their word.
function shellTokens(src, sh) {
  const toks = [];
  const n = src.length;
  let w = '', has = false, quoted = false, docs = [];
  const end = () => { if (has) toks.push(!quoted && (w === '{' || w === '}') ? { op: w === '{' ? '(' : ')' } : { w }); w = ''; has = false; quoted = false; };
  const word = (s) => { w += s; has = true; };
  const closeOf = (open) => (open === '(' ? ')' : '}');
  for (let i = 0; i < n; i++) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { end(); continue; }
    if (ch === '\n') {
      end(); toks.push({ op: '\n' });
      for (const d of docs) for (let s = i + 1; ; s = i + 1) {   // each heredoc body ends at its delimiter line
        if (s >= n) { i = n; break; }
        const e = src.indexOf('\n', s) < 0 ? n : src.indexOf('\n', s);
        i = e;
        if (src.slice(s, e).trim() === d) break;
      }
      docs = [];
      continue;
    }
    if (ch === '#' && !has) { while (i + 1 < n && src[i + 1] !== '\n') i++; continue; }
    if (!sh && ch === '@' && !has && (src[i + 1] === "'" || src[i + 1] === '"') && /^[ \t]*\r?\n/.test(src.slice(i + 2, i + 40))) {
      const j = src.indexOf(`\n${src[i + 1]}@`, i + 2);
      word(src.slice(i + 2, j < 0 ? n : j)); quoted = true; i = j < 0 ? n : j + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || (sh && ch === '`')) {
      let j = i + 1;
      for (; j < n && src[j] !== ch; j++) if (ch === '"' && src[j] === (sh ? '\\' : '`')) j++;
      word(src.slice(i + 1, Math.min(j, n))); quoted = true; i = j;
      continue;
    }
    if ((sh && ch === '\\') || (!sh && ch === '`')) { if (src[i + 1] !== '\n') word(src.slice(i, i + 2)); i++; continue; }
    if (ch === '$' && (src[i + 1] === '(' || src[i + 1] === '{')) {
      const open = src[i + 1];
      let depth = 0, j = i + 1;
      for (; j < n; j++) { if (src[j] === open) depth++; else if (src[j] === closeOf(open) && --depth === 0) break; }
      word(src.slice(i, Math.min(j + 1, n))); i = j;
      continue;
    }
    if ((ch === '<' || ch === '>') && src[i + 1] === '(') { end(); toks.push({ op: '(' }); i++; continue; }   // process substitution
    if (sh && ch === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      end();
      const m = /^<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()]+))/.exec(src.slice(i, i + 300));
      if (m) { docs.push(m[1] ?? m[2] ?? m[3]); i += m[0].length - 1; }
      continue;
    }
    if (ch === '<') { end(); if (src[i + 1] === '<') i += src[i + 2] === '<' ? 2 : 1; toks.push({ redir: '<', fd: '' }); continue; }
    if (ch === '>') {
      let fd = '';
      if (has && !quoted && /^(?:\d+|&|\*)$/.test(w)) { fd = w; w = ''; has = false; }
      end();
      if (src[i + 1] === '>') i++;
      if (src[i + 1] === '|') i++;
      if (src[i + 1] === '&' && /[\d-]/.test(src[i + 2] || '')) { i += 2; while (/\d/.test(src[i + 1] || '')) i++; continue; }   // 2>&1, >&2: no target
      toks.push({ redir: '>', fd });
      continue;
    }
    if (ch === '&' && src[i + 1] === '>' && !has) { word('&'); continue; }
    if (ch === '&' || ch === '|' || ch === ';' || ch === '(' || ch === ')' || (!sh && (ch === '{' || ch === '}'))) {
      end();
      let op = ch === '{' ? '(' : ch === '}' ? ')' : ch;
      if ((ch === '&' || ch === '|') && src[i + 1] === ch) { op += ch; i++; }
      toks.push({ op });
      continue;
    }
    word(ch);
  }
  end();
  return toks;
}
// { writer, sample, target } when a writer's string holds a backslash-digit or \b and its statement sends output
// through >, >> or tee into a .md, .jsonl or .txt file; else null
function escapeWrite(tool, command) {
  const sh = tool === 'Bash';
  if ((!sh && tool !== 'PowerShell') || typeof command !== 'string' || !ESC_RE.test(command) || !DOC_ANY_RE.test(command)) return null;
  let depth = 0, armed = null, sink = null, cur = { name: null, args: [] }, target = null;
  const finish = () => {
    const { name, args } = cur;
    cur = { name: null, args: [] };
    if (!name) return;
    const writer = (sh && (name === 'echo' || name === 'printf')) || (name === 'node' && args.some((a) => NODE_EVAL_RE.test(a)));
    const esc = writer ? args.find((a) => ESC_RE.test(a)) : undefined;
    if (esc !== undefined && !armed) armed = { writer: name, sample: esc };
    if ((name === 'tee' || name === 'tee-object') && !sink) sink = args.find((a) => DOC_RE.test(a)) || null;
  };
  for (const tk of shellTokens(command, sh)) {
    if (tk.w !== undefined) {
      if (target) { if (target.out && !sink && DOC_RE.test(tk.w)) sink = tk.w; target = null; continue; }
      if (cur.name !== null) { cur.args.push(tk.w); continue; }
      if (PREFIX_WORDS.has(tk.w) || (sh && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tk.w))) continue;
      cur.name = tk.w.slice(Math.max(tk.w.lastIndexOf('/'), tk.w.lastIndexOf('\\')) + 1).toLowerCase().replace(/\.exe$/, '');
      continue;
    }
    if (tk.redir) { target = { out: tk.redir === '>' && STDOUT_FD.has(tk.fd) }; continue; }
    target = null;
    finish();
    if (tk.op === '(') depth++;
    else if (tk.op === ')') depth = Math.max(0, depth - 1);
    else if (STMT_OPS.has(tk.op) && depth === 0) {
      if (armed && sink) return { ...armed, target: sink };
      armed = null; sink = null;
    }
  }
  finish();
  return armed && sink ? { ...armed, target: sink } : null;
}

// ---------- decide ----------
// a deny or pause reason goes through redactText once more as a whole (a second pass over what short cut)
export function decide(call = {}) {
  const d = decideCall(call);
  return d && d.action !== 'allow' && typeof d.reason === 'string' && d.reason ? { ...d, reason: redactText(d.reason) } : d;
}
// a shell command longer than this is refused before step 6 (scan-limit:command), as ./guard-paths.mjs refuses it too
export const SCAN_MAX_COMMAND = 1 << 20;
// the decision for a billing page or a money command (steps 1 and 2)
function hardHit(h, command) {
  if (h.family === 'billing') {
    return hit('billing', h.id, h.id === 'past-64kb'
      ? `The input names ${h.url} after its first 64 KB, where billing pages are matched by domain alone.`
      : `${short(h.url)} is a billing, usage, plan or payment page (${h.id}).`);
  }
  return hit('money', h.id, `${short(command)} can buy, upgrade or enable a paid plan (${h.id}).`);
}
function decideCall({ tool, input, ctx, modes } = {}) {
  const t = String(tool || '');
  const lowerTool = t.toLowerCase();
  // the input as it came: no string is cut and no level dropped (input that is no object gives the shell and file
  // rules nothing to read, but every string of it is still read in steps 2 to 4)
  const obj = input && typeof input === 'object' ? input : {};
  const shell = t === 'Bash' || t === 'PowerShell';
  const command = shell && typeof obj.command === 'string' ? obj.command : '';
  // 1. billing pages and money commands: the shared matcher, pause-seat for every role and every mode (patterns on the
  // first CAP chars of each string to depth 4, a plain billing-domain search on the rest of a string)
  const hard = hardStop(t, obj, T);
  if (hard) return hardHit(hard, command);
  // 2. billing pages in every string at any depth, joined literals too (every tool but the text and plan tools), and a
  // money command anywhere in a shell command longer than CAP
  const walk = walkInput(input, isGitHubTool(t));
  if (!TEXT_TOOLS.has(lowerTool)) {
    const b = billingAnyDepth(walk.strings);
    if (b) return hardHit({ family: 'billing', id: b.id, url: b.url }, command);
  }
  if (command.length > CAP) {
    const m = moneyIn(command.toLowerCase(), T, 0);
    if (m) return hardHit({ family: 'money', id: m.id }, command);
  }
  // 3. an input too large or too deep to read in time
  if (walk.over) return hit('scan-limit', walk.over, `The input ${SCAN_WHAT[walk.over]}, so the guard cannot read all of it in time.`);
  // 4. live keys, then the secret shapes list, in every string and its percent-decoded copy
  const sec = secretIn(walk.strings);
  if (sec && sec.family === 'live-key') return hit('live-key', sec.id, `The input holds a live key (${sec.prefix}...).`);
  if (sec) return hit('secret-shape', sec.id, `The input holds a value shaped like a secret (${sec.id}).`);
  // 5. a GitHub tool that makes a repo, gist or page public
  const pub = publicTool(t, walk.pairs);
  if (pub) return pub;
  // 6. Bash and PowerShell, every role: outward steps, git aliases, hooks and unknown subcommands, typed passwords
  if (command.length > SCAN_MAX_COMMAND) return hit('scan-limit', 'command', `The ${t} command is longer than ${SCAN_MAX_COMMAND >> 20} MB, so the guard cannot read all of it in time.`);
  if (command) {
    const o = outwardHit(t, command);
    if (o && o.family === 'password-arg') return hit('password-arg', o.id, `${o.what} puts the password in logs and shell history.`);
    if (o) return hit('outward', o.id, `${short(command)}: ${o.what}.`);
  }
  // 7. browser tools only with the browser flag (WebFetch and WebSearch are no browser tools)
  const flags = activeFlags(modes);
  const browser = !NOT_BROWSER_TOOLS.has(lowerTool) && T.browser.some((p) => lowerTool.includes(p));
  if (browser && !flags.browser) return hit('browser-off', null, `${t} is a browser tool and the browser mode flag is off.`);

  // 8. shell and file rules (paths, line 2, kills, recursive deletes, secret reads): guard-paths.mjs, on the whole input.
  // an escape write is denied only where these rules have no opinion, so it only turns an allow into a deny.
  const pctx = { ...(ctx || {}), outsideProject: flags.outsideProject };
  const esc = escapeWrite(t, obj.command);
  if (esc && !pathDecision(t, obj, pctx)) {
    return { action: ESCAPE_WRITE.action, rule: `escape-write:${esc.writer}`, reason: `${esc.writer} reads the escape in ${short(esc.sample, 60)} and would write a NUL byte or a backspace into ${short(esc.target, 80)}.`, alternative: ESCAPE_WRITE.alternative, alt: ESCAPE_WRITE.alternative };
  }
  return pathDecision(t, obj, pctx) || ALLOW();
}
