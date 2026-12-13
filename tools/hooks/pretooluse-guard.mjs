#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Claude Code PreToolUse hook: the guard of the runs Partwise starts. Partwise hands it to a run with the CLI's
// --settings flag (tools/settings.template.json, rendered by tools/lib/guard-installed.mjs renderRunSettings), so it runs
// before every tool call of that run and of nothing else. It always decides for the run it is attached to: a missing
// hook-context variable never lets a call through.
//
// Order:
//   1. the hook input from stdin ({ tool_name, tool_input, cwd, session_id }): empty or blank, not JSON, not an object
//      or without a string tool_name is denied (rule guard-input);
//   1b. the call as the rules judge it (judgedCall). Monitor runs its command "in the same shell
//      environment as Bash" (its schema), so a Monitor call with a command field (its name in another case too) is
//      judged as the Bash call with a copy of the same input: steps 2 (its odd-shape read too) and 3 get tool Bash,
//      so the billing and money hard stop, the secrets rule, the worker's own-PID facts for a stop, and
//      ../lib/guard.mjs decide (the outward and stop rules, and the path fence, ../lib/guard-paths.mjs pathDecision)
//      read it exactly as they read that Bash call. The logs and every reason still name Monitor (judgedReason).
//      Monitor's other fields run no shell (MONITOR_FIELDS: description is a label, timeout_ms a number, ws a
//      WebSocket source), and a Monitor call with no command field (the ws source) is judged as Monitor;
//   2. the billing hard stop and the money rule, first and with node built-ins only, before ../lib/guard.mjs or any
//      other module of this repo loads: the shared matcher below (a copy of the one in ../lib/guard.mjs) with
//      fallbackTable(), the default billing and money rows built from pieces at run time (tests/guard/guard-hook.mjs
//      checks that they equal billingTable of the default lists). A match is pause-seat, whatever state guard.mjs,
//      guard-lists.mjs and config/guard-lists.json are in. A tool_name that is a built-in name in another case is
//      checked as that built-in here, and a tool_input that is a string (or a list of strings) is also checked as a
//      shell command, and so is a Bash or PowerShell command that is a list (its strings, and them joined), so an odd
//      shape with a billing page or a money command still pauses;
//   2b. a shape the CLI never sends is denied (rule guard-input): a tool_input that is not a plain JSON object (a
//      string, a list, null, a number; a missing tool_input too: the CLI sends {} for a call with no arguments), a
//      tool_name equal to a built-in tool name (BUILTIN_TOOLS) only in another case ("bash", "MONITOR") or with white
//      space or invisible characters in it, a Bash or PowerShell call whose command is missing or not a string (a
//      number, a list, an object, null), which no path rule would read, a Monitor
//      call whose command field is there but not a string, and a Monitor call with a field Monitor does not have
//      (not in MONITOR_FIELDS) that holds a string, a list or an object, which could hold shell text no rule reads. A
//      Monitor call with no command field and only Monitor's own fields is left as it is. mcp__ names and other
//      names are left as they are;
//   2c. a built-in tool no run may use is denied outright,
//      whatever its input (runToolDecision, rule not-for-runs:<tool>): RemoteTrigger (it creates, changes and runs
//      cloud agents on the user's account), ShareOnboardingGuide (it uploads a file to a share link),
//      SendMessage (it sends text to other agents and Claude sessions, cloud and Remote Control ones too), and
//      Agent (or Task) with an isolation other than "worktree", such as "remote" (a cloud agent on the user's account;
//      a local Agent call stays allowed). No rule can
//      judge what they send, and this hook is attached only to runs (above), so no context is needed to tell a run
//      from anything else. The other-case and white-space spellings stay guard-input denies (step 2b);
//   3. ./guard-worker.mjs in a worker thread: the same check with billingTable(loadGuardLists()) when ../lib/guard-lists.mjs
//      loads (the defaults plus the git-ignored local overlay), then the secrets rule (../lib/guard-secrets.mjs, or a
//      plain list of its clearest forms when it cannot load), then ../lib/guard.mjs decide({ tool, input, ctx, modes }),
//      all on the call as judged (step 1b: a Monitor call with a command as Bash);
//   4. a deny or pause-seat prints Claude Code's deny decision with the reason formatGuardReason(d):
//      "Partwise guard: <rule>: <reason> Allowed instead: <alt>" (Partwise finds guard denials by the GUARD_PREFIX
//      "Partwise guard: ", defined below and imported by every module that writes or reads it; a
//      Monitor call judged as Bash keeps the Bash call's rule, and its reason first says it was judged so), and
//      appends one line to <state>/comms/violations.jsonl and one event to <state>/runtime/events.jsonl, both with the
//      tool and input the run called; an allow prints
//      nothing, or only the part's unread messages as additional context (../lib/inbox.mjs hookContext).
//      The worker may post one early { secretHit: true } before its answer, when the secrets rule hit the call.
// ctx comes from the hook-context variables a run gets (tools/lib/runner.mjs, tools/lib/run-env.mjs): HQ_SEAT (the
// run's label), HQ_TASK, HQ_PART, HQ_ROLE, HQ_WORKTREE, HQ_OUTPUTS and HQ_ENV (the state folder), plus HQ_PROJECT_ROOT
// and HQ_PORTS when set, the payload's cwd and session_id. Without HQ_ENV nothing is logged and ctx.env is null, so the
// path fence allows no write outside the worktree.
//
// Fail closed. Claude Code blocks a call only on exit code 2 or a JSON deny; any other exit code, and a hook it times
// out, lets the call through. Each of these denies the call with exit code 2 and one line
// "Partwise guard: <rule>: <reason>" on stderr (failClosed):
//   - bad input and odd shapes (steps 1 and 2b, rule guard-input);
//   - a worker that cannot start, throws, stops without an answer or answers no valid decision: a guard.mjs that throws
//     at import or in decide(), or whose decide() returns no valid decision (rule guard-error);
//   - no decision by the deadline: a guard.mjs that hangs or spins the CPU at import or in decide() (rule guard-timeout,
//     plus one row in <state>/runtime/guard-timeouts.jsonl); the worker is stopped with the process;
//   - an uncaught error or rejection anywhere in this hook (rule guard-error).
// A rule's deny or pause-seat is the PreToolUse JSON decision on stdout with exit code 0; when stdout cannot be
// written, the reason goes to stderr with exit code 2. No other exit code is used, and nothing more is printed once a
// decision is out.
// Deadline: DEADLINE_MS (20 s) from node's start, well inside the template's 30 s timeout, with room for node to start
// and exit. HQ_GUARD_DEADLINE_MS may only lower it (tests).
// The printed reason and every logged text go through ../lib/redact.mjs, loaded under a time limit; when it cannot
// load, the call text is withheld. A password typed as an argument has no key shape the redactor knows, so on every
// call, whatever rule decided, the call text, the url, the reason, the alternative and the notes are masked with
// credMask first (violations.jsonl and events.jsonl keep no copy): /pass: and /password:, -p (a value glued on too:
// -u root -p<password>), -password, --password, -pass, -pw, -secureString, ConvertTo-SecureString's string (the first
// positional word, -String or a prefix of it, or piped in, and the values a $name there was assigned), curl -u
// (glued too), --user and --proxy-user user:password (a quoted password too: zq:"<password>"), smbclient -U
// user%password, net use's positional password and user:password@ in a link; a flag whose name ends
// in a secret word, for any program (gpg --passphrase, keytool -storepass and -keypass, -pwd, --client-secret,
// --token), and the password flags only some programs have, read after that program's name (redis-cli -a, schtasks
// /rp, openssl -k, ssh-keygen -N and -P, net user's and htpasswd's password word), each with "=" or a blank; the same
// flags as list items written as text (["--password","<password>"] in the raw hook input or a string tool_input), and
// a list's strings read as one command (["redis-cli","-a","<password>"]); and all of these with JSON or
// shell escapes at any depth (\" for a quote, \t for a tab: the raw input of a guard-input deny is JSON text), found
// in a view with the escapes undone and masked in the text as it is. The masking runs on the main thread, where the
// deadline's timer cannot stop it, so it is bounded and linear: it reads the head a log can keep (CRED_SCAN_MAX chars) and no pattern
// backtracks past a bounded span, so a huge or crafted call is still denied inside the deadline (tests/guard/
// guard-hook.mjs times ~300 KB crafted calls). Events go through ../lib/runtime-bounds.mjs appendEvent (5 MB
// rotation, a unique time), loaded the same way; when it cannot load, the line is appended as it is.
// Import-safe: a plain import of this file runs nothing. main runs only when this file is the entry script, and that
// check leans toward running: a spawn of a file of this name by any path or in any case still decides.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { domainToASCII, fileURLToPath } from 'node:url';
import { Worker, isMainThread } from 'node:worker_threads';

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const LIB = path.join(HERE, '..', 'lib');
export const WORKER_FILE = path.join(HERE, 'guard-worker.mjs');
export const WORKER_KIND = 'partwise-guard-check';
// The prefix of every guard denial: "Partwise guard: <rule>: <reason> Allowed instead: <alt>" (formatGuardReason, and
// the stderr line of failClosed and crash). The one shared constant: it lives in this file because this hook must load
// with node built-ins only (an import that throws before its deny path runs exits 1, which the CLI reads as allow), so
// the hook can import nothing for it; every other module that writes or reads the prefix imports it from here
// (../lib/guard.mjs, ../lib/flow/guard-end.mjs, ../lib/guard-installed.mjs), which loads nothing else.
export const GUARD_PREFIX = 'Partwise guard: ';

// ---- BEGIN fallback table: the default billing and money rows, built from pieces at run time ----
// The same rows as config/guard-lists.json, joined the way tools/lib/guard-lists.mjs joins them (billingTable without
// the overlay); tests/guard/guard-hook.mjs checks that the two are equal. Domains are label lists and every money row
// names its command last, so this file holds no address, no billing page and no command line.
const FB_TOOLS = ['browser', 'chrome', 'playwright', 'puppeteer', 'selenium', 'webdriver', 'computer-use', 'fetch'];
const FB_WORDS = [['billing'], ['payment', 'payments'], ['checkout'], ['subscription', 'subscriptions'], ['plan', 'plans'], ['upgrade'], ['usage'], ['credits'], ['invoice', 'invoices'], ['purchase']];
// [id, domain labels, host labels in front of the domain ('' is the bare domain), paths ('words' or 'any'), more words]
const FB_PAGES = [
  ['billing-agent-app', ['claude', 'ai'], ['', 'www'], 'words', []],
  ['billing-agent-console', ['anthropic', 'com'], ['console'], 'words', ['limits', 'cost']],
  ['billing-agent-platform', ['claude', 'com'], ['platform'], 'words', ['limits', 'cost']],
  ['billing-stripe', ['stripe', 'com'], ['dashboard', 'checkout', 'billing', 'buy', 'invoice', 'pay', 'connect'], 'any', []],
  ['billing-paypal', ['paypal', 'com'], ['', 'www'], 'any', []],
];
// [id, argument word groups, command]
const FB_MONEY = [
  ['money-aws-purchase', [['purchase-*', 'register-domain', 'renew-domain', 'transfer-domain', 'create-savings-plan']], 'aws'],
  ['money-gcloud-billing-link', [['billing'], ['link']], 'gcloud'],
  ['money-gcloud-domain-register', [['domains'], ['register']], 'gcloud'],
  ['money-az-reservation-purchase', [['reservations'], ['purchase']], 'az'],
  ['money-az-domain-create', [['domain'], ['create']], 'az'],
  ['money-vercel-domain-buy', [['domains', 'domain'], ['buy']], 'vercel'],
  ['money-heroku-paid-plan', [['addons:create', 'addons:add', 'addons:upgrade', 'ps:type', 'ps:resize']], 'heroku'],
  ['money-stripe-charge', [['charges', 'payment_intents', 'subscriptions', 'invoices', 'payouts', 'transfers', 'refunds', 'checkout'], ['create', 'confirm', 'capture', 'pay']], 'stripe'],
];
const fbEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fbPath = (alts) => `(?:^|[/?&=#])(?:${alts.join('|')})(?:[/?#.;&=]|$)`;
function fbHost(sub, domain) {
  const d = fbEscape(domain);
  if (sub.includes('*')) return `^(?:[a-z0-9-]+\\.)*${d}$`;
  const labels = sub.filter((s) => s !== '').map(fbEscape);
  if (!labels.length) return `^${d}$`;
  const alt = `(?:${labels.join('|')})\\.`;
  return sub.includes('') ? `^(?:${alt})?${d}$` : `^${alt}${d}$`;
}
// a fresh copy each call, in the shape compileTable checks: { browserToolPatterns, billing, money }
export function fallbackTable() {
  const forms = [...new Set(FB_WORDS.flat())];
  return {
    browserToolPatterns: [...FB_TOOLS],
    billing: FB_PAGES.map(([id, labels, sub, paths, more]) => {
      const domain = labels.join('.');
      return { id, domain, host: fbHost(sub, domain), path: paths === 'any' ? '^/' : fbPath([...forms, ...more].map(fbEscape)) };
    }),
    money: FB_MONEY.map(([id, args, command]) => ({ id, command, args: args.map((g) => [...g]) })),
  };
}
// ---- END fallback table ----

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

export { compileTable, hardStop, formatGuardReason };

// ---- decisions ----
export const DEADLINE_MS = 20000;   // from node's start; the template gives the hook 30 s
const LOAD_MS = 1000;               // a lib module loaded after the checks (the redactor, the events appender) gets this long
const INPUT_MAX = 64 << 20;         // a larger hook input is denied unread
const CMD_MAX = 4000;
// this check's deadline: HQ_GUARD_DEADLINE_MS may only lower DEADLINE_MS
export function deadlineFrom(env = process.env) {
  const knob = Number(env?.HQ_GUARD_DEADLINE_MS);
  return Number.isFinite(knob) && knob > 0 && knob < DEADLINE_MS ? knob : DEADLINE_MS;
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const t = oneLine(String(s ?? '').slice(0, n * 8)); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
export const errText = (e) => clip(e?.code && e?.message ? `${e.code}: ${e.message}` : (e?.message || e?.code || e), 200);

const BILLING_ALT = 'leave billing, plan, usage and payment pages to the user; write a NEEDS YOU: line in your result if the task needs one, and do not retry.';
const MONEY_ALT = 'leave plans and purchases to the user; write a NEEDS YOU: line in your result if the task needs one, and do not retry.';
const FAIL_ALT = 'retry the call once; if the guard denies it again, write a NEEDS YOU: line in your result and do not keep retrying.';
const TIMEOUT_ALT = 'this is not a refusal: the guard gave no answer in time, often because the PC was busy. Retry the call once; if it times out again, wait a minute before the next try, or go on without it.';
// pause-seat for a hardStop hit (a billing page or a money command), else null
export function billingDecision(h) {
  if (!h) return null;
  if (h.family === 'billing') {
    const what = h.id === 'past-64kb' ? `the input names the billing domain ${h.url} past its first 64 KB` : `${clip(h.url, 100)} is a billing, usage, plan or payment page`;
    return { action: 'pause-seat', rule: `billing:${h.id}`, url: h.id === 'past-64kb' ? h.url : `https://${h.url}`, reason: `Billing hard stop: ${what}, and no run may open or change those. This run is held.`, alt: BILLING_ALT };
  }
  return { action: 'pause-seat', rule: `money:${h.id}`, reason: `Money rule: this command can buy, upgrade or enable a paid plan (${h.id}), and no run may do that. This run is held.`, alt: MONEY_ALT };
}
export const ACTIONS = Object.freeze(['allow', 'deny', 'pause-seat']);

// ---- lib modules loaded after the checks: the redactor (on the first deny) and the events appender ----
const REDACT = path.join(LIB, 'redact.mjs');
const BOUNDS = path.join(LIB, 'runtime-bounds.mjs');
const WITHHELD = '[call text withheld: the redactor did not load]';
let redactor;   // undefined: not tried yet; null: it did not load
let bounds;     // the same for ../lib/runtime-bounds.mjs
let limitedRun = null;
function limited(fn, ms) {
  limitedRun ??= new vm.Script('globalThis.__partwiseGuardRun()');
  globalThis.__partwiseGuardRun = fn;
  try { return limitedRun.runInThisContext({ timeout: Math.max(1, Math.floor(ms)) }); } finally { delete globalThis.__partwiseGuardRun; }
}
// a lib module loaded with require within LOAD_MS, or null when it throws, runs too long or lacks what ok() checks
function loadSync(file, ok) {
  try { const m = limited(() => createRequire(import.meta.url)(file), LOAD_MS); return ok(m) ? m : null; } catch { return null; }
}
function redactLib() {
  if (redactor === undefined) redactor = loadSync(REDACT, (m) => typeof m?.redactText === 'function' && typeof m?.redactCut === 'function');
  return redactor;
}
const masked = (s, max) => { const r = redactLib(); if (!r) return WITHHELD; try { return max ? r.redactCut(String(s), max) : r.redactText(String(s)); } catch { return WITHHELD; } };

// ---- a password typed as an argument, masked on every call ----
// The redactor masks key shapes, not "/pass:x" or "-p x". The text a log keeps of the call (loggedText: the one field
// it shows, or the call input as JSON through credLogged), the url, the reason, the alternative and the notes are
// masked first, whatever rule decided. A bare -p is read as a password flag except right after a program whose -p
// takes no value (NO_VALUE_P: mkdir -p <dir> keeps its folder); any other -p loses its next word in the log: a log
// never keeps a copy.
// Escapes: a log may keep JSON text (the raw hook input of a guard-input deny, a string tool_input holding JSON) or a
// command with escaped quotes (bash -c "curl --user \"zq:pw\""), where a quote is \" (\\\" one level deeper) and a tab
// is \t. credMask finds the passwords in the text as it is and in one view of it with every level of escaping undone
// (deepView), each char of the view knowing the span of the text it came from, and masks the union of what it found
// in the text as it is: the view only adds spans, and the logged text keeps its own escapes. A "..." value reads \" as
// a quote inside it (bash), so a password with an escaped quote in it is masked whole.
// Bounded and linear, because this runs on the main thread, where the deadline's timer cannot stop it. credMask reads
// the first CRED_SCAN_MAX chars, more than any log keeps (each keeps the head of what it gets: 120, 300, CMD_MAX or
// 8192 chars), and also masks a link's password that the cut ended before its '@'. credLogged reads CRED_SCAN_MAX
// chars of strings and keys in all and withholds the rest. No pattern gives back more than a bounded span per start
// (the user name before a colon is at most 8192 chars), so no crafted text makes one backtrack quadratically.
// ConvertTo-SecureString's string is found by plain scanners instead (ctsFind), each stopping CTS_SPAN chars from its
// start, under one budget per text; so are the password words of the programs whose short flags take one (progFind),
// and a list's strings are read as one command at most once each, within the same CRED_SCAN_MAX.
export const CRED_SCAN_MAX = 16384;
// /pass:, -p, --password, -password, -pass(in|out) (openssl), -pw (plink, pscp) and -secureString: the next word (a
// "..." or '...' one whole). -secureString is a word of its own, never the tail of ConvertTo-SecureString (whose next
// word can be a switch: ctsFind below finds that call's string)
const CRED_PASS_RE = /(\/pass(?:word)?:|-p(?:assword)?[=\s]+|--password[=\s]+|-password\s+|-pass(?:in|out)?[=\s]+|-pw[=\s]+|(?<!\w)-secureString\s+)("(?:\\[\s\S]|[^"\\]){0,8192}"|'[^']*'|\S+)/gid;
const NO_VALUE_P = /(?:^|[\s;&|(){}`"'\/\\])(?:mkdir|md|cp|install)(?:\.exe)?["']?\s+(?:-[a-oq-z]+\s+)*$/i;
// a value glued to -p (mysql -u root -p<password>): the rest of the shell word, its quoted parts too, unless the whole
// word is an option of its own that starts with -p (find's -path and -print, perl's -pe, mkdir's -pv, PowerShell's
// -path, and the password flags the pattern above masks). Lower case -p only (-P is a port or a count); a -p that ends
// a list item ('-p', '<pw>') is the list pattern's
const CRED_GLUED_P_RE = /((?:^|[\s"'=;&|(,[])-p)(?![\s=]|\\{0,8}["']\s*,)((?:"(?:\\[\s\S]|[^"\\]){0,8192}"|'[^']{0,8192}'|[^\s"';&|<>()`]+|["'])+)/gd;
const GLUED_P_KEEP = new Set(['path', 'print', 'print0', 'printf', 'prune', 'perm', 'pe', 'pi', 'pie', 'ple', 'pl', 'pn', 'pv', 'pr', 'prv', 'pthread', 'pedantic', 'pipe', 'pg',
  'pass', 'passin', 'passout', 'password', 'pw', 'passthru', 'pattern', 'property', 'process', 'port', 'prefix', 'proxy', 'parallel', 'parameter', 'profile', 'protocol', 'priority', 'persist', 'preview',
  'pipelinevariable', 'progressaction', 'proga']);   // PowerShell's common parameters (-pv is above)
// curl -u / --user / --proxy-user user:password, and smbclient -U / --user user%password: the part after the user
// name's colon or %. The flag is followed by one "=" (white space around it or not), by white space only, or (-u, -U)
// by the user name glued on (-uzq:pw); the user name has no white space and is at most 8192 chars, the most any log
// keeps (so every password a log could show is masked), and a start that finds no separator gives back a bounded span.
// The password is: up to the closing quote when the quote opened before the user name ("zq:two words"); else the rest
// of the shell word, its bare, "..." and '...' parts (zq:"two words", "zq":"pw"), a quote with no closing one too
const CRED_USER_RE = /(?:^|[\s"'=,[])(?:(?:-u|--user|--proxy-user)(?:\s*=\s*|\s+)|-u(?=[^\s=-]))(?:"[^\s:%"']{0,8192}[:%]((?:\\[\s\S]|[^"\\]){0,8192})|'[^\s:%"']{0,8192}[:%]([^']{0,8192})|["']?[^\s:%"']{0,8192}["']?[:%]((?:"(?:\\[\s\S]|[^"\\]){0,8192}"|'[^']{0,8192}'|[^\s"']+|["'])+))/gid;
// The same flags as items of a list written as text (the raw hook input, a string tool_input, a list in a JSON string):
// ["--password","pw"], ["-u","zq:pw"], with the backslashes of a list inside a JSON string. The value is the item, up to
// its closing quote (white space and escaped quotes in it too)
const LIST_GAP = String.raw`\\{0,8}["']\s*,\s*\\{0,8}`;
const CRED_LIST_PASS_RE = new RegExp(String.raw`((?:^|[\s"'\[,(])(?:-p|-pw|--?password|-pass(?:in|out)?|-secureString)${LIST_GAP})(["'])((?:\\.|(?!\2)[^\\]){0,8192})`, 'gid');
const CRED_LIST_USER_RE = new RegExp(String.raw`((?:^|[\s"'\[,(])(?:-u|--user|--proxy-user)${LIST_GAP})(["'])((?:\\.|(?!\2)[^\\:%]){0,8192})[:%]((?:\\.|(?!\2)[^\\]){0,8192})`, 'gid');
// user:password@ in a link: from "://" (whatever scheme is before it), the part after the user name's colon
const CRED_URL_RE = /(:\/\/[^\s/@:"'<>]*):([^\s/@"'<>]*)@/gd;
// ... and in a text credMask cut: a link's user:password the cut ended before its '@'
const CRED_URL_CUT_RE = /(:\/\/[^\s/@:"'<>]*):([^\s/@"'<>]*)$/d;
// net use <\\host\share | X:> <password> /user:<name>: every word after "use" that is not a share, a drive, a / option
// or *. A word is a run of bare, "..." and '...' parts; a quote with no closing one is a part of its own. "net","use" as
// list items written as text counts too (the rest of the list is then one word, masked)
const NET_USE_RE = new RegExp(String.raw`(\bnet(?:\.exe)?(?:["']?\s+|${LIST_GAP}["'])use\b)([^\r\n;&|]*)`, 'gid');
const NET_USE_KEEP_RE = /^["']?(?:\\\\|\/\/|\/|\*["']?$|[a-z]:["']?$)/i;
const NET_USE_WORD_RE = /\s+|(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g;
// A flag whose name ends in a secret word, for any program and after one or two dashes (or the en
// dash, em dash or horizontal bar, which PowerShell also reads as one): gpg --passphrase, keytool -storepass, -keypass,
// -srcstorepass and -deststorepass, -pwd, --client-secret, --token, --api-key, PowerShell's -ClientSecret and
// -AccessToken, java's -Dsome.password=: the value after "=" or ":" or the next word (a "..." or '...' part one whole),
// unless that word is a redirection or a call's end (--with-token < t.txt). A name with more after the word
// (--passphrase-fd, --token-file, --tokens) names no secret and stays. At most 48 chars of the name come before the word
// and a quoted part is at most 8192 chars, so no start gives back more than a bounded span
const SECRET_FLAG = String.raw`[-\u2013-\u2015]{1,2}[a-z0-9_.-]{0,48}?(?:pass(?:word|wd|phrase)|pwd|secret|token|storepass|keypass|api[-_]?key)`;
const CRED_SECRET_RE = new RegExp(String.raw`(?<![\w\u2013-\u2015-])${SECRET_FLAG}(?![\w-])(?:\s*=\s*|:|\s+)(?![<>|;&])((?:"(?:\\[\s\S]|[^"\\]){0,8192}"|'[^']{0,8192}'|[^\s"']+|["'])+)`, 'gid');
// ... and as an item of a list written as text (["--client-secret","<secret>"]), as CRED_LIST_PASS_RE reads one
const CRED_LIST_SECRET_RE = new RegExp(String.raw`((?:^|[\s"'\[,(])${SECRET_FLAG}${LIST_GAP})(["'])((?:\\.|(?!\2)[^\\]){0,8192})`, 'gid');
const CRED_FLAG_RE = new RegExp(String.raw`^(?:-p|-pw|--?password|-pass(?:in|out)?|-securestring|${SECRET_FLAG})$`, 'i');
const CRED_USER_FLAG_RE = /^(?:-u|-U|--user|--proxy-user)$/;
const CRED_DEPTH = 8;
const CRED_REST = '[rest withheld]';
// ConvertTo-SecureString's string, wherever the call takes it from: the first positional word; the value
// of -String in any case and as any prefix of the name (-st, -str, ... -string; also -s, which PowerShell refuses as
// ambiguous with -SecureKey, so a password typed after it is still masked), given as the next word, after ":" or glued
// on (-String:'<pw>'); and a string piped in: the word right before the "|" (a quoted literal, a number, a (...) group
// or a command's argument: echo <pw>) and the words joined to it by + or ",", with line breaks around the "|" too ("|"
// at the end of a line, ` before a line break, PowerShell 7's "|" that starts a line), comments (# to the end of a
// line, a line that is only one, <# ... #>) and into a module-qualified name (Microsoft.PowerShell.Security\
// ConvertTo-SecureString, in JSON text too). A here-string (@'<line break>...<line break>'@, or with ", blanks after
// its @' too) is one string wherever it stands, whatever quotes it holds. A $name in any of these ($pw, "$pw",
// $pw.Trim()) also masks every value assigned to $name in the text, and the values of the names those use ($pw =
// '<pw>'; $pw | ConvertTo-SecureString ...); a word that is only a $name stays, as a name is no secret. A switch is
// never masked in place of the string: a word that starts with a dash (-, or the en dash, em dash or horizontal bar
// that PowerShell also reads as one) and a letter is a parameter, one that takes a value (CTS_VALUE_PARAMS) skips that
// value, and only after -- is such a word positional, as in PowerShell; a quoted word ends at its closing quote, so
// '<pw>'-AsPlainText keeps the switch. Bounded and linear: the name is found by a literal pattern, the $name patterns
// give back at most 256 chars per start, and every other read is a plain scanner with no backtracking that stops
// CTS_SPAN chars from where it starts (the walk over one call's words stops at the next call's name, and the look back
// for a piped word reads at most CTS_SPAN chars). Every scan of one text also spends from one budget (CTS_BUDGET chars
// read, many times what an ordinary text needs), so however a crafted text makes the scans overlap, the work per text
// stays bounded; a text that spends it all is masked whole.
const CTS_RE = /(?<![\w-])convertto-securestring(?![\w.-])/gi;
const CTS_LEN = 'convertto-securestring'.length;
const CTS_SPAN = 8192;
const CTS_BUDGET = 16 * CRED_SCAN_MAX;
// the parameters that take a value, with their aliases (the cmdlet's own and the common ones): a parameter name that is
// a prefix of one of these (PowerShell takes any prefix that names one parameter; -e names two, both of this kind) is
// followed by its value. Every other parameter is a switch or unknown, and is followed by none
const CTS_VALUE_PARAMS = Object.freeze(['securekey', 'key', 'erroraction', 'warningaction', 'informationaction', 'progressaction',
  'errorvariable', 'warningvariable', 'informationvariable', 'outvariable', 'outbuffer', 'pipelinevariable',
  'ea', 'wa', 'infa', 'proga', 'ev', 'wv', 'iv', 'ov', 'ob', 'pv']);
// $name = or ${name} = (the value starts where the match ends), and a $name or ${name} anywhere
const CTS_ASSIGN_RE = /\$(?:\{([^{}\r\n]{1,256})\}|([a-z_]\w{0,255}(?::[a-z_]\w{0,255})?))[ \t]{0,64}=(?!=)[ \t]{0,64}/gi;
const CTS_VAR_RE = /\$(?:\{([^{}\r\n]{1,256})\}|([a-z_]\w{0,255}(?::[a-z_]\w{0,255})?))/gi;
const ctsDash = (c) => c === 45 || (c >= 0x2013 && c <= 0x2015);
const ctsLetter = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
const ctsNameChar = (c) => ctsLetter(c) || (c >= 48 && c <= 57) || c === 95;
const ctsBlank = (c) => c === 32 || c === 9;
const ctsBreak = (c) => c === 10 || c === 13;
// the other chars PowerShell reads as a blank: vertical tab, form feed, the no-break space, NEL and the Unicode space and
// separator chars. Only the look back around a "|" (ctsGapBack) and a here-string's opener skip them, so they add
// masking and never split a word
const ctsSpace = (c) => c === 11 || c === 12 || c === 0xa0 || c === 0x85 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
// what ends a call outside quotes and brackets: | ; & < > ) } { and a line break
const ctsEnd = (c) => c === 124 || c === 59 || c === 38 || c === 60 || c === 62 || c === 41 || c === 125 || c === 123 || ctsBreak(c);
// 1 for a single quote (' or a curly one, which PowerShell reads the same way), 2 for a double quote, else 0
const ctsQuote = (c) => (c === 39 || (c >= 0x2018 && c <= 0x201b) ? 1 : c === 34 || (c >= 0x201c && c <= 0x201e) ? 2 : 0);
// a redirection's stream (2>, *>): v[i, e) is digits or * only
const ctsStream = (v, i, e) => { for (let k = i; k < e; k++) { const c = v.charCodeAt(k); if (c !== 42 && (c < 48 || c > 57)) return false; } return e > i; };
// the end of the here-string whose @' or @" (at the end of a line, blanks may follow it) is at v[i]: just past its
// closing '@ or "@ (at the start of a line), read no further than n; or -1 when v[i] opens none
function ctsHereEnd(v, i, n, st) {
  const q = ctsQuote(v.charCodeAt(i + 1));
  if (!q) return -1;
  let j = i + 2;
  while (j < n && (ctsBlank(v.charCodeAt(j)) || ctsSpace(v.charCodeAt(j)))) j++;
  st.left -= j - i;
  if (!ctsBreak(v.charCodeAt(j))) return -1;
  for (; j + 2 < n && st.left > 0; j++) {
    st.left--;
    if (ctsBreak(v.charCodeAt(j)) && ctsQuote(v.charCodeAt(j + 1)) === q && v.charCodeAt(j + 2) === 64) return j + 3;
  }
  return -1;
}
// the end of the word that starts at i, as PowerShell splits words: bare chars with '...' and "..." parts, (...) and
// ${...} parts (` escapes the next char in "..." and (...) and outside them alike), up to a blank, a line continuation
// (` or \ before a line break) or a call end outside them, and at most CTS_SPAN chars on. A word that starts with a
// quote ends at its closing quote unless a doubled quote (the same string goes on), .member or [index] follows ('a'"b"
// and 'a'-Force are two words); a quote with no closing one in the span is a char of its own. A here-string (@' or @"
// at the end of a line, up to '@ or "@ at the start of one) is one part, whatever quotes it holds
function ctsWordEnd(v, i, st) {
  const i0 = i;
  const n = Math.min(v.length, i + CTS_SPAN);
  const lit = ctsQuote(v.charCodeAt(i));
  let depth = 0;
  while (i < n && st.left > 0) {
    const c = v.charCodeAt(i);
    if (c === 64) { const h = ctsHereEnd(v, i, n, st); if (h > 0) { i = h; continue; } }
    const q = ctsQuote(c);
    if (q) {
      let j = i + 1;
      while (j < n && ctsQuote(v.charCodeAt(j)) !== q) j += q === 2 && v.charCodeAt(j) === 96 ? 2 : 1;
      st.left -= j - i;
      if (j >= n) { i++; continue; }
      i = j + 1;
      if (lit && !depth) { const d = v.charCodeAt(i); if (ctsQuote(d) !== lit && d !== 46 && d !== 91) break; }
      continue;
    }
    if (c === 40) { depth++; i++; continue; }
    if (depth) { if (c === 41) depth--; i += c === 96 ? 2 : 1; continue; }
    if (c === 36 && v.charCodeAt(i + 1) === 123) {
      let j = i + 2;
      while (j < n && v.charCodeAt(j) !== 125) j++;
      st.left -= j - i;
      if (j < n) { i = j + 1; continue; }
    }
    if (ctsBlank(c) || ctsEnd(c) || ((c === 96 || c === 92) && ctsBreak(v.charCodeAt(i + 1)))) break;
    i += c === 96 ? 2 : 1;
  }
  const e = Math.min(i, n);
  st.left -= e - i0;
  return e;
}
// the end of the expression that starts at i: a word and the words joined to it by + or ",", at most CTS_SPAN chars on
function ctsExprEnd(v, i, st) {
  const lim = Math.min(v.length, i + CTS_SPAN);
  let e = i;
  while (i < lim && st.left > 0) {
    const w = Math.min(ctsWordEnd(v, i, st), lim);
    if (w <= i) break;
    e = w;
    let k = w;
    while (k < lim && ctsBlank(v.charCodeAt(k))) k++;
    if (k >= lim || (v.charCodeAt(k) !== 43 && v.charCodeAt(k) !== 44)) break;
    for (k++; k < lim && ctsBlank(v.charCodeAt(k));) k++;
    i = k;
  }
  return e;
}
// v[a, b) masked, with the values of every $name in it
function ctsValue(v, a, b, out, st) {
  if (b <= a) return;
  out.push([a, b]);
  ctsValuesOf(v, a, b, out, st);
}
// the word v[a, b) that is the string: masked as ctsValue does, unless it is only a $name or ${name}, with .member
// parts or not ($pw, $env:pw, $cred.Password), which is a name and no secret, so only the values assigned to it are
// masked
const CTS_NAME_RE = /^\$(?:\{[^{}\r\n]{1,256}\}|[a-z_]\w{0,255}(?::[a-z_]\w{0,255})?)(?:\.[a-z_]\w{0,255}){0,8}$/i;
function ctsTake(v, a, b, out, st) {
  if (v.charCodeAt(a) === 36 && b - a <= 4096 && CTS_NAME_RE.test(v.slice(a, b))) ctsValuesOf(v, a, b, out, st);
  else ctsValue(v, a, b, out, st);
}
// the values assigned to every $name in v[a, b), then to the names those values use (each name once per text, from a
// work list, so a chain of names cannot run deep); a value that starts with a letter is a command (Read-Host), not a
// string, and is left as it is
function ctsValuesOf(v, a, b, out, st) {
  const todo = [];
  ctsNames(v, a, b, st, todo);
  while (todo.length && st.left > 0) {
    const name = todo.pop();
    if (!st.assign) {
      st.assign = new Map();
      for (const m of v.matchAll(CTS_ASSIGN_RE)) {
        const key = (m[1] ?? m[2]).toLowerCase();
        const at = m.index + m[0].length;
        if (st.assign.has(key)) st.assign.get(key).push(at); else st.assign.set(key, [at]);
      }
    }
    for (const p of st.assign.get(name) || []) {
      if (st.left <= 0) return;
      if (p >= v.length || ctsLetter(v.charCodeAt(p))) continue;
      const e = ctsExprEnd(v, p, st);
      if (e > p) { out.push([p, e]); ctsNames(v, p, e, st, todo); }
    }
  }
}
function ctsNames(v, a, b, st, todo) {
  st.left -= b - a;
  const w = v.slice(a, b);
  if (!w.includes('$')) return;
  for (const m of w.matchAll(CTS_VAR_RE)) {
    const name = (m[1] ?? m[2]).toLowerCase();
    if (!st.seen.has(name)) { st.seen.add(name); todo.push(name); }
  }
}
// the words after one call's name, from i up to stop (the next call's name): the -String values and the first
// positional word are masked; a <# ... #> comment between the words is a blank
function ctsWalk(v, i, stop, out, st) {
  let named = false;   // -String came first, so no positional word is the string
  let done = false;    // the first positional word is masked
  let rest = false;    // after --: every word is positional
  let want = 0;        // the next word is a parameter's value: 1 to skip it, 2 to mask it (-String's)
  while (i < stop && st.left > 0) {
    const c = v.charCodeAt(i);
    if (ctsBlank(c)) { i++; continue; }
    if ((c === 96 || c === 92) && ctsBreak(v.charCodeAt(i + 1))) { i += v.charCodeAt(i + 1) === 13 && v.charCodeAt(i + 2) === 10 ? 3 : 2; continue; }
    if (c === 60 && v.charCodeAt(i + 1) === 35) {   // a <# ... #> comment stands for a blank
      const n = Math.min(stop, i + CTS_SPAN);
      let j = i + 2;
      while (j + 1 < n && (v.charCodeAt(j) !== 35 || v.charCodeAt(j + 1) !== 62)) j++;
      st.left -= j - i;
      if (j + 1 >= n) return;
      i = j + 2;
      continue;
    }
    if (ctsEnd(c)) return;
    const e = ctsWordEnd(v, i, st);
    if (v.charCodeAt(e) === 62 && ctsStream(v, i, e)) return;   // 2>$null, *>&1: a redirection ends the call
    if (!rest && ctsDash(c) && ctsLetter(v.charCodeAt(i + 1))) {
      let k = i + 2;
      while (k < e && ctsNameChar(v.charCodeAt(k))) k++;
      const name = v.slice(i + 1, k).toLowerCase();
      const colon = k < e && v.charCodeAt(k) === 58;
      const g = colon ? k + 1 : k;   // where a value glued on starts
      want = 0;
      if ('string'.startsWith(name)) { named = true; if (g < e) ctsTake(v, g, e, out, st); else want = 2; }
      else if (!colon && k < e && ctsQuote(v.charCodeAt(k))) return;   // -Force"}: the quote that closes the text the call is in
      else if (g >= e && CTS_VALUE_PARAMS.some((p) => p.startsWith(name))) want = 1;
      i = e;
      continue;
    }
    if (!rest && ctsDash(c) && ctsDash(v.charCodeAt(i + 1)) && e === i + 2) { rest = true; want = 0; i = e; continue; }
    if (want) { if (want === 2) ctsTake(v, i, e, out, st); want = 0; }
    else if (!named && !done) { ctsTake(v, i, e, out, st); done = true; }
    i = e;
  }
}
// the @ of the @' or @" (blanks may follow it) that opens the here-string whose closing '@ or "@ ends at v[i], read
// back no further than lo, or -1 when v[i] ends none
function ctsHereStart(v, i, lo, st) {
  if (v.charCodeAt(i) !== 64 || i - 2 < lo) return -1;
  const q = ctsQuote(v.charCodeAt(i - 1));
  if (!q || !ctsBreak(v.charCodeAt(i - 2))) return -1;
  for (let j = i - 2; j > lo && st.left > 0; j--) {   // from the closing's own line break: @'<line break>'@ is empty
    st.left--;
    if (!ctsBreak(v.charCodeAt(j))) continue;
    let k = j - 1;   // back over the blanks between the opener and its line break (each run read once)
    while (k > lo && (ctsBlank(v.charCodeAt(k)) || ctsSpace(v.charCodeAt(k)))) k--;
    st.left -= j - 1 - k;
    if (ctsQuote(v.charCodeAt(k)) === q && v.charCodeAt(k - 1) === 64) return k - 1;
  }
  return -1;
}
// the start of the word whose last char is v[i], read back no further than lo, as ctsWordEnd splits words: '...' and
// "..." back to their opening quote (a doubled one, or one after ` or \ in "...", is inside), (...) and {...} back to
// their opening bracket, and bare chars. A quoted or bracketed part with a quote, a blank or one of : , [ { ( = right
// before it starts the word, and so does a bare part with a quote before it unless the part is .member or [index]
// (the JSON text around a call, "command":"'<pw>' | ..., stays out of the word); a quote with no opening one is a char
// of its own. A here-string is one part: from its closing '@ or "@ (at the start of a line, with or without .member
// or [index] after it) back to the @' or @" that opens it (at the end of a line)
function ctsWordStart(v, i, lo, st) {
  const i0 = i;
  let a = i + 1;
  let last = 0;   // the part just read: 0 none, 1 bare, 2 quoted or bracketed
  while (i >= lo && st.left > 0) {
    const c = v.charCodeAt(i);
    const q = ctsQuote(c);
    if (last === 2 && (q || ctsBlank(c) || c === 58 || c === 44 || c === 91 || c === 123 || c === 40 || c === 61)) break;
    if (c === 64) { const h = ctsHereStart(v, i, lo, st); if (h >= 0) { a = h; i = h - 1; last = 2; continue; } }
    if (q) {
      if (last === 1 && v.charCodeAt(a) !== 46 && v.charCodeAt(a) !== 91) break;
      let j = i - 1;
      for (; j >= lo; j--) {
        if (ctsQuote(v.charCodeAt(j)) !== q) continue;
        const p = j > lo ? v.charCodeAt(j - 1) : 0;
        if (ctsQuote(p) === q || (q === 2 && (p === 96 || p === 92))) { j--; continue; }
        break;
      }
      st.left -= i - j;
      if (j >= lo) { a = j; i = j - 1; last = 2; } else { a = i; i--; last = 1; }
      continue;
    }
    if (c === 41 || c === 125) {
      let depth = 0;
      let j = i;
      for (; j >= lo; j--) {
        const d = v.charCodeAt(j);
        if (d === 41 || d === 125) depth++;
        else if ((d === 40 || d === 123) && --depth === 0) break;
      }
      st.left -= i - j;
      if (j < lo) break;
      a = j; i = j - 1; last = 2;
      continue;
    }
    if (ctsBlank(c) || ctsEnd(c) || c === 40) break;
    a = i; i--; last = 1;
  }
  st.left -= i0 + 1 - a;
  return a;
}
// the < of the <# that opens the <# ... #> comment whose #> starts just after v[i], read back no further than lo, or -1
function ctsBlockStart(v, i, lo, st) {
  for (let j = i; j > lo && st.left > 0; j--) {
    st.left--;
    if (v.charCodeAt(j) === 35 && v.charCodeAt(j - 1) === 60) return j - 1;
  }
  return -1;
}
// the last char of the line that ends at v[k] (read back no further than lo) before the # comment that ends it: the
// first # outside quotes that starts a word (not the <# or #> of a <# ... #> comment) and has only blanks before it on
// the line, or a "|", + or "," as the last char before it ('<pw>' | # note), or with any, anything (the line before
// PowerShell 7's "|" that starts the next line: '<pw>' # note); a line that is only a comment ends before it starts.
// A line that ends inside a quote started inside one (JSON text around a command, bash -c "..."): then the first such
// # inside quotes counts too
function ctsLineEnd(v, k, lo, any, st) {
  let a = k;
  while (a >= lo && !ctsBreak(v.charCodeAt(a))) a--;   // the line is v[a + 1 .. k]
  st.left -= 2 * (k - a);
  let q = 0;      // the quote the scan is in
  let last = 0;   // the last char on the line before j that is no blank: 0 none yet
  let cut = -1;   // the end before the first such # inside quotes
  for (let j = a + 1; j <= k; j++) {
    const c = v.charCodeAt(j);
    if (ctsBlank(c) || ctsSpace(c)) continue;
    if (c === 35 && v.charCodeAt(j + 1) !== 62) {
      const p = j > a + 1 ? v.charCodeAt(j - 1) : 32;
      const starts = ctsBlank(p) || ctsSpace(p) || p === 124 || p === 59 || p === 43 || p === 44;
      if (starts && (any || !last || last === 124 || last === 43 || last === 44)) {
        if (!q) return j - 1;
        if (cut < 0) cut = j - 1;
      }
    }
    if (!q) q = ctsQuote(c);
    else if (ctsQuote(c) === q) q = 0;
    else if (q === 2 && c === 96) j++;   // ` escapes the next char in "..."
    last = c;
  }
  return q && cut >= 0 ? cut : k;
}
// i moved back over blanks, <# ... #> comments and line continuations (` or \ right before a line break, CRLF too), to
// the last char before them, read back no further than lo; with breaks also over bare line breaks and the # comment
// that ends the line before (ctsLineEnd; breaks 2 for any such comment). What it skips spends from the budget
function ctsGapBack(v, i, lo, breaks, st) {
  const i0 = i;
  while (i >= lo && st.left > 0) {
    const c = v.charCodeAt(i);
    if (ctsBlank(c) || ctsSpace(c)) { i--; continue; }
    if (c === 62 && i > lo && v.charCodeAt(i - 1) === 35) {   // the #> that ends a <# ... #> comment
      const b = ctsBlockStart(v, i - 2, lo, st);
      if (b < 0) break;
      i = b - 1;
      continue;
    }
    if (!ctsBreak(c)) break;
    let k = i - 1;
    if (c === 10 && k >= lo && v.charCodeAt(k) === 13) k--;
    if (breaks) {
      const e = ctsLineEnd(v, k, lo, breaks === 2, st);
      i = e === k && k >= lo && (v.charCodeAt(k) === 96 || v.charCodeAt(k) === 92) ? k - 1 : e;   // a line continuation too
      continue;
    }
    const p = k >= lo ? v.charCodeAt(k) : 0;
    if (p === 96 || p === 92) i = k - 1;   // a line continuation
    else break;
  }
  st.left -= i0 - i;
  return i;
}
// one word piped in, v[a, b): taken as the string (ctsTake), unless it is a switch (Get-Content f -Raw) or the name of
// a command (the first word of its statement, unless it is a number or a $name; a line continuation before it does not
// start a statement: echo `<line break><pw> | ...), whose $names' values are masked only
function ctsPipedWord(v, a, b, lo, out, st) {
  const c = v.charCodeAt(a);
  if (ctsDash(c) && ctsLetter(v.charCodeAt(a + 1))) return;
  let cmd = c !== 36 && (c < 48 || c > 57);   // a bare word that does not start with a digit or $ may be a command's name
  for (let k = a; k < b && cmd; k++) { const d = v.charCodeAt(k); if (ctsQuote(d) || d === 40 || d === 41 || d === 123 || d === 125) cmd = false; }
  if (cmd) {
    const k = ctsGapBack(v, a - 1, lo, 0, st);
    if (k < 0 || (k >= lo && (ctsEnd(v.charCodeAt(k)) || v.charCodeAt(k) === 40 || v.charCodeAt(k) === 61))) { ctsValuesOf(v, a, b, out, st); return; }
  }
  ctsTake(v, a, b, out, st);
}
// a string piped into the call whose name starts at s: the word right before the "|" and the words joined to it by +
// or ",". Blanks, line breaks, line continuations and comments may stand around the "|", the + and the "," (a "|" that
// ends a line, ` or \ and a line break before it, PowerShell 7's "|" that starts the next line, CRLF too, a # comment
// that ends a line, a line that is only one, and <# ... #>). The name may be quoted or module-qualified
// (Module\ConvertTo-SecureString, its \ doubled once per level of JSON text around it, which the view with escapes
// undone keeps as it is) and called with & or .
function ctsPiped(v, s, out, st) {
  const lo = Math.max(0, s - CTS_SPAN);
  let i = s - 1;
  if (i >= lo && v.charCodeAt(i) === 92) {   // the module's name, after its run of backslashes
    while (i >= lo && v.charCodeAt(i) === 92) i--;
    while (i >= lo && (ctsNameChar(v.charCodeAt(i)) || v.charCodeAt(i) === 46)) i--;
    st.left -= s - 1 - i;
  }
  if (i >= lo && ctsQuote(v.charCodeAt(i))) i--;   // the quote that opens a quoted name: & 'ConvertTo-SecureString'
  i = ctsGapBack(v, i, lo, 1, st);
  if (i > lo && (v.charCodeAt(i) === 38 || v.charCodeAt(i) === 46) && v.charCodeAt(i - 1) !== 38) i = ctsGapBack(v, i - 1, lo, 1, st);
  if (i < lo || v.charCodeAt(i) !== 124 || (i > lo && v.charCodeAt(i - 1) === 124)) return;
  for (i--; st.left > 0;) {
    i = ctsGapBack(v, i, lo, 2, st);   // a "|" that starts a line: any comment ends the line before it
    if (i < lo) return;
    const a = ctsWordStart(v, i, lo, st);
    if (a > i) return;
    ctsPipedWord(v, a, i + 1, lo, out, st);
    i = ctsGapBack(v, a - 1, lo, 1, st);
    if (i < lo || (v.charCodeAt(i) !== 43 && v.charCodeAt(i) !== 44)) return;
    i--;
  }
}
// the spans of ConvertTo-SecureString's string in v, pushed to out
function ctsFind(v, out) {
  let hits = null;
  for (const m of v.matchAll(CTS_RE)) (hits ??= []).push(m.index);
  if (!hits) return;
  const st = { assign: null, seen: new Set(), left: CTS_BUDGET };
  for (let k = 0; k < hits.length && st.left > 0; k++) {
    const s = hits[k];
    ctsPiped(v, s, out, st);
    let e = s + CTS_LEN;
    if (ctsQuote(v.charCodeAt(e))) e++;   // the quote that closes a quoted name ('ConvertTo-SecureString') or the text the call is in
    ctsWalk(v, e, k + 1 < hits.length ? hits[k + 1] : v.length, out, st);
  }
  if (st.left <= 0) out.push([0, v.length]);   // a crafted text that spent the budget is masked whole
}
// The password flags only some programs have, read in the words after that program's name (a path
// before it, .exe after it, quotes around it, any case): redis-cli -a (valkey-cli and keydb-cli, the -benchmark ones
// too), schtasks /rp and /p (or -rp, -p), openssl -k and -K, keytool -new, ssh-keygen -N and -P (other letters before
// them, -qN, and the value glued on, -N<pw>), net user's password (each word after the user name but * and the /
// options) and htpasswd's (each word after the file and the user name, after the user name with -n, and the last word
// with -b). A flag's value may be glued on after = or : (-a=<pw>, /rp:<pw>). Short flags are read only here: curl -k
// and ls -a take no value. The words may be a list's items written as text (["redis-cli","-a","<pw>"], or ['-a', pw]
// in code), and a masked word is the whole shell word, from right after the blanks before it. Bounded and linear, as
// ctsFind: a walk reads from one name up to the word that starts at the next (a value or a password may be that word),
// in the head credMask reads, and every read spends from one budget per text; a text that spends it all is masked whole
const CRED_PROG_RE = /(?<![\w.-])(?:(?:redis|valkey|keydb)-(?:cli|benchmark)|schtasks|openssl|ssh-keygen|keytool|htpasswd|net1?)(?:\.exe)?(?![\w.-])/gi;
const PROG_BUDGET = 16 * CRED_SCAN_MAX;
// a flag word of a program whose value is the next word (the match is the whole word) or glued on after it
const PROG_FLAG = new Map([['redis', /^-a(?:[=:]|$)/], ['schtasks', /^[-/]r?p(?:[=:]|$)/i], ['openssl', /^-k(?:[=:]|$)/i], ['keytool', /^-new(?:[=:]|$)/i], ['ssh-keygen', /^-[A-Za-z]*?[NP]/]]);
// what ends a call outside quotes: ; & | < > and a line break
const progStop = (c) => c === 59 || c === 38 || c === 124 || c === 60 || c === 62 || ctsBreak(c);
// i moved past blanks and line continuations (\ or ` before a line break), with list also past the "," and "[" between
// a list's items, read no further than n
function progSkip(v, i, n, list, st) {
  const i0 = i;
  while (i < n) {
    const c = v.charCodeAt(i);
    if (ctsBlank(c) || ctsSpace(c) || (list && (c === 44 || c === 91))) { i++; continue; }
    if ((c === 92 || c === 96) && ctsBreak(v.charCodeAt(i + 1))) { i += v.charCodeAt(i + 1) === 13 && v.charCodeAt(i + 2) === 10 ? 3 : 2; continue; }
    break;
  }
  st.left -= i - i0;
  return i;
}
// the end of the shell word that starts at i: bare chars, "..." and '...' parts (curly quotes too; \ and ` escape the
// next char in "..."; a quote with no closing one is a char of its own) and \ before a blank, up to a blank or a call's
// end outside quotes. With list, a quoted part with a "," after it (blanks between too) also ends it: a list's item
function progWordEnd(v, i, list, st) {
  const n = v.length;
  const i0 = i;
  while (i < n && st.left > 0) {
    const c = v.charCodeAt(i);
    const q = ctsQuote(c);
    if (q) {
      let j = i + 1;
      while (j < n && ctsQuote(v.charCodeAt(j)) !== q) j += q === 2 && (v.charCodeAt(j) === 92 || v.charCodeAt(j) === 96) ? 2 : 1;
      st.left -= j - i;
      if (j >= n) { i++; continue; }
      i = j + 1;
      if (list) { let k = i; while (k < n && ctsBlank(v.charCodeAt(k))) k++; if (k < n && v.charCodeAt(k) === 44) break; }
      continue;
    }
    if (c === 92 && ctsBlank(v.charCodeAt(i + 1))) { i += 2; continue; }
    if (ctsBlank(c) || ctsSpace(c) || progStop(c)) break;
    i++;
  }
  const e = Math.min(i, n);
  st.left -= e - i0;
  return e;
}
// the words after one program's name, from i up to the word that starts at the next name (next): its password words'
// spans pushed to out. A <redacted> a mask left is a word, not a redirection, so masking twice changes nothing
const MARK = '<redacted>';
function progWalk(v, prog, i, next, out, st) {
  const n = v.length;
  const flag = PROG_FLAG.get(prog);
  let want = false;     // the next word is a flag's value
  let pos = prog === 'net' ? -1 : 0;   // net, htpasswd: the positional words so far (-1: net's user word is not read yet)
  let noFile = false;   // htpasswd -n: no file word before the user name
  let batch = false;    // htpasswd -b: the password is on the line
  let last = null;      // htpasswd: where the last positional word's blanks and the word start
  const end = (a, list) => progWordEnd(v, v.startsWith(MARK, a) ? a + MARK.length : a, list, st);
  const mask = (g, a) => { const e = end(a, false); if (e > g) out.push([g, e]); };
  while (st.left > 0) {
    const g = progSkip(v, i, n, false, st);   // a masked word starts here, right after the blanks
    const a = progSkip(v, g, n, true, st);    // the word itself, after a list's "," and "["
    if (a >= n || (a > next && !want) || (progStop(v.charCodeAt(a)) && !v.startsWith(MARK, a))) break;
    const e = end(a, true);
    if (e <= a) break;
    if (want) { mask(g, a); want = false; i = e; continue; }
    const q = ctsQuote(v.charCodeAt(a));
    const quoted = q > 0 && e - a >= 2 && ctsQuote(v.charCodeAt(e - 1)) === q;
    const base = quoted ? a + 1 : a;
    const u = e - a <= 66 ? v.slice(base, quoted ? e - 1 : e) : '';   // only a short word is a flag or a keyword
    if (prog === 'net') {
      if (pos < 0) { if (!/^users?$/i.test(u)) return; pos = 0; }
      else if (v.charCodeAt(base) !== 47 && pos++ >= 1 && u !== '*') mask(g, a);   // not a / option, after the user name
    } else if (prog === 'htpasswd') {
      if (u.length >= 2 && u[0] === '-') { if (u.includes('b')) batch = true; if (u.includes('n')) noFile = true; }
      else { if (pos++ >= (noFile ? 1 : 2)) mask(g, a); last = [g, a]; }
    } else {
      const k = u ? flag.exec(u) : null;
      if (k && k[0].length >= u.length) want = true;
      else if (k) mask(base + k[0].length, a);
    }
    i = e;
  }
  if (batch && last) mask(last[0], last[1]);
}
// the spans of those programs' password words in v, pushed to out
function progFind(v, out) {
  let hits = null;
  for (const m of v.matchAll(CRED_PROG_RE)) (hits ??= []).push(m);
  if (!hits) return;
  const st = { left: PROG_BUDGET };
  for (let k = 0; k < hits.length && st.left > 0; k++) {
    const m = hits[k];
    const name = m[0].toLowerCase().replace(/\.exe$/, '');
    const prog = /^(?:redis|valkey|keydb)-/.test(name) ? 'redis' : name === 'net1' ? 'net' : name;
    let i = m.index + m[0].length;
    if (ctsQuote(v.charCodeAt(i))) i++;   // the quote that closes a quoted name ("redis-cli", a list's first item)
    progWalk(v, prog, i, k + 1 < hits.length ? hits[k + 1].index : v.length, out, st);
  }
  if (st.left <= 0) out.push([0, v.length]);   // a crafted text that spent the budget is masked whole
}
// the spans [start, end) of v to mask, pushed to out
function credFind(v, cut, out) {
  const span = (m, g) => { const r = m.indices[g]; if (r && r[1] > r[0]) out.push(r); };
  for (const m of v.matchAll(CRED_URL_RE)) span(m, 2);
  for (const m of v.matchAll(CRED_LIST_USER_RE)) span(m, 4);
  for (const m of v.matchAll(CRED_LIST_PASS_RE)) span(m, 3);
  for (const m of v.matchAll(CRED_LIST_SECRET_RE)) span(m, 3);
  for (const m of v.matchAll(CRED_USER_RE)) span(m, m[1] !== undefined ? 1 : m[2] !== undefined ? 2 : 3);
  for (const m of v.matchAll(NET_USE_RE)) {
    const at = m.indices[2][0];
    for (const w of m[2].matchAll(NET_USE_WORD_RE)) if (!/^\s/.test(w[0]) && !NET_USE_KEEP_RE.test(w[0])) out.push([at + w.index, at + w.index + w[0].length]);
  }
  for (const m of v.matchAll(CRED_PASS_RE)) if (!(/^-p\s+$/i.test(m[1]) && NO_VALUE_P.test(v.slice(Math.max(0, m.index - 200), m.index)))) span(m, 2);
  for (const m of v.matchAll(CRED_GLUED_P_RE)) if (!GLUED_P_KEEP.has(`p${m[2]}`.toLowerCase())) span(m, 2);
  for (const m of v.matchAll(CRED_SECRET_RE)) span(m, 1);
  progFind(v, out);
  ctsFind(v, out);
  if (cut) { const m = CRED_URL_CUT_RE.exec(v); if (m) span(m, 2); }
}
// s with every level of escaping undone at once: a run of backslashes (any length, so any depth of nesting) before a
// quote, t, n, r, f, / or uXXXX reads as that quote, tab, line break, form feed (a blank to PowerShell), / or char;
// other backslashes stay. { text, from, to } where text[i] came from s[from[i]..to[i]), or null when nothing changes
const UNESCAPED = new Map([['"', '"'], ["'", "'"], ['t', '\t'], ['n', '\n'], ['r', '\r'], ['f', '\f'], ['/', '/']]);
const HEX4_RE = /^[0-9a-f]{4}$/i;
function deepView(s) {
  if (!s.includes('\\')) return null;
  const parts = [];
  const from = [];
  const to = [];
  let changed = false;
  const n = s.length;
  for (let i = 0; i < n;) {
    if (s.charCodeAt(i) !== 92) {
      let j = i + 1;
      while (j < n && s.charCodeAt(j) !== 92) j++;
      parts.push(s.slice(i, j));
      for (let k = i; k < j; k++) { from.push(k); to.push(k + 1); }
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < n && s.charCodeAt(j) === 92) j++;   // the run of backslashes is [i, j)
    const one = j < n ? UNESCAPED.get(s[j]) : undefined;
    if (one !== undefined) { parts.push(one); from.push(i); to.push(j + 1); i = j + 1; changed = true; continue; }
    const hex = s[j] === 'u' ? s.slice(j + 1, j + 5) : '';
    if (HEX4_RE.test(hex)) { parts.push(String.fromCharCode(parseInt(hex, 16))); from.push(i); to.push(j + 5); i = j + 5; changed = true; continue; }
    parts.push(s.slice(i, j));
    for (let k = i; k < j; k++) { from.push(k); to.push(k + 1); }
    i = j;
  }
  return changed ? { text: parts.join(''), from, to } : null;
}
// t with every span replaced by one <redacted> (overlapping and touching spans merged)
function maskSpans(t, spans) {
  if (!spans.length) return t;
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (let k = 0; k < spans.length;) {
    const start = spans[k][0];
    let end = spans[k][1];
    for (k++; k < spans.length && spans[k][0] <= end; k++) end = Math.max(end, spans[k][1]);
    out += `${t.slice(pos, start)}<redacted>`;
    pos = end;
  }
  return out + t.slice(pos);
}
// the spans of t to mask: what credFind finds in t as it is and in the view with escapes undone (a span of the view maps
// back through from/to to the span of t its chars came from)
function credSpans(t, cut) {
  const spans = [];
  credFind(t, cut, spans);
  const d = deepView(t);
  if (d) {
    const found = [];
    credFind(d.text, cut, found);
    for (const [a, b] of found) spans.push([d.from[a], d.to[b - 1]]);
  }
  return spans;
}
export function credMask(s) {
  const all = String(s ?? '');
  const cut = all.length > CRED_SCAN_MAX;
  const t = cut ? all.slice(0, CRED_SCAN_MAX) : all;
  return maskSpans(t, credSpans(t, cut));
}
// s cut to what is left of room, which it uses up (one more for each string, so a list of empty ones ends too)
const taken = (s, room) => { const t = s.length > room.left ? s.slice(0, Math.max(0, room.left)) : s; room.left -= t.length + 1; return t; };
// A list's strings also read as one command, joined with blanks (["redis-cli","-a","<pw>"], whose
// items alone hold no password flag), at most left chars of them: what credSpans finds there, as a Map from an item's
// index to its spans in its own chars. A list with fewer than two strings gets none
function listSpans(v, left) {
  const at = [];   // [index, start, end] of each string in the joined text
  let text = '';
  for (let i = 0, cost = 0; i < v.length && cost < left; i++) {
    const x = v[i];
    cost += typeof x === 'string' ? x.length + 1 : 1;
    if (typeof x !== 'string') continue;
    if (at.length) text += ' ';
    const s = x.length > left ? x.slice(0, left) : x;
    at.push([i, text.length, text.length + s.length]);
    text += s;
  }
  const map = new Map();
  if (at.length < 2) return map;
  const merged = [];   // the spans sorted and merged, so each item is read against few of them
  for (const [a, b] of credSpans(text, false).sort((p, q) => p[0] - q[0])) {
    const top = merged.at(-1);
    if (top && a <= top[1]) top[1] = Math.max(top[1], b); else merged.push([a, b]);
  }
  let k = 0;
  for (const [a, b] of merged) {
    while (k < at.length && at[k][2] <= a) k++;
    for (let m = k; m < at.length && at[m][1] < b; m++) {
      const [i, s, e] = at[m];
      const lo = Math.max(a, s) - s;
      const hi = Math.min(b, e) - s;
      if (hi > lo) { if (!map.has(i)) map.set(i, []); map.get(i).push([lo, hi]); }
    }
  }
  return map;
}
// the call input as a log shows it when no one field does: every string masked (credMask), at most CRED_SCAN_MAX chars
// of strings and keys read in all (the rest withheld), values nested deeper than CRED_DEPTH withheld; in a list, the
// item after a password flag, and the part after the colon or % of the item after a user flag, masked, and the items a
// password found in the list read as one command overlaps (listSpans) masked there too
export function credLogged(v, depth = 0, room = { left: CRED_SCAN_MAX }) {
  if (typeof v === 'string') return room.left > 0 ? credMask(taken(v, room)) : CRED_REST;
  if (!v || typeof v !== 'object') { room.left -= 1; return v; }
  if (depth >= CRED_DEPTH) return '[nested value withheld]';
  if (Array.isArray(v)) {
    const extra = listSpans(v, room.left);
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (room.left <= 0) { out.push(CRED_REST); break; }
      const x = v[i];
      const prev = i > 0 && typeof v[i - 1] === 'string' ? v[i - 1] : null;
      const colon = typeof x === 'string' && prev && CRED_USER_FLAG_RE.test(prev) ? x.search(/[:%]/) : -1;
      if (typeof x === 'string' && prev && CRED_FLAG_RE.test(prev)) { room.left -= 11; out.push('<redacted>'); }
      else if (colon >= 0) out.push(`${credMask(taken(x.slice(0, colon), room))}${x[colon]}<redacted>`);
      else if (extra.has(i)) {
        const t = taken(x, room);
        out.push(maskSpans(t, [...credSpans(t, false), ...extra.get(i).filter(([a]) => a < t.length).map(([a, b]) => [a, Math.min(b, t.length)])]));
      } else out.push(credLogged(x, depth + 1, room));
    }
    return out;
  }
  const out = [];
  for (const k in v) {
    if (!Object.hasOwn(v, k)) continue;
    if (room.left <= 0) { out.push(['...', CRED_REST]); break; }
    const key = taken(k, room);
    out.push([key, credLogged(v[k], depth + 1, room)]);
  }
  return Object.fromEntries(out);
}
let secretHit = false;   // the worker's early note: the secrets rule hit this call (kept for the worker contract)

// ---- output and logs (main thread) ----
const env = process.env;
let done = false;      // a decision is out: nothing more is printed
let pending = null;    // { tool, input } once the input is read
let callCwd = null;
let deadline = DEADLINE_MS;
function writeAll(fd, text) {
  const buf = Buffer.from(text, 'utf8');
  let off = 0;
  while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
}
// the deny decision on stdout (true), or the reason on stderr when stdout fails (false: exit 2)
function printDeny(d) {
  const text = formatGuardReason({ ...d, reason: masked(d.reason ?? '') });
  try { writeAll(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } })); return true; }
  catch { try { writeAll(2, `${text}\n`); } catch {} return false; }
}
const stateDir = () => (env.HQ_ENV ? path.resolve(env.HQ_ENV) : null);
const partOf = () => (/^\d+$/.test(env.HQ_PART || '') ? Number(env.HQ_PART) : (env.HQ_PART || null));
const who = () => ({ seat: env.HQ_SEAT || null, task: env.HQ_TASK || null, part: partOf() });
function appendLine(file, row) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${JSON.stringify(row)}\n`); }
// one events.jsonl line: runtime-bounds appendEvent (rotation, a unique time first), else a plain append
function eventLine(file, fields) {
  if (bounds === undefined) bounds = loadSync(BOUNDS, (m) => typeof m?.appendEvent === 'function');
  if (bounds && bounds.appendEvent(file, fields)) return;
  appendLine(file, { time: new Date().toISOString(), ...fields });
}
function event(type, level, text) {
  const s = stateDir();
  if (!s) return;
  try { eventLine(path.join(s, 'runtime', 'events.jsonl'), { type, level, ...who(), text: masked(oneLine(text), 300) }); } catch {}
}
// the one text a log keeps of the call: a string input, else its command, url, path or pattern, else the input as JSON
// (credLogged); passwords typed as arguments masked first (credMask reads only the head a log can keep)
function loggedText(input, url) {
  if (typeof input === 'string') return credMask(input);
  const i = input && typeof input === 'object' ? input : {};
  const one = [i.command, i.url, url, i.file_path, i.notebook_path, i.path, i.pattern].find((v) => typeof v === 'string' && v);
  return one === undefined ? JSON.stringify(credLogged(input ?? null)) : credMask(one);
}
// one violations line: the head (120 chars, what the guard view shows), the command (cmd, CMD_MAX chars) and the call's
// context; passwords typed as arguments are masked first (loggedText), whatever rule decided
function violation(tool, input, d) {
  const s = stateDir();
  if (!s) return '';
  const text = loggedText(input, d.url == null ? d.url : credMask(d.url));
  const head = masked(oneLine(text), 120);
  try { appendLine(path.join(s, 'comms', 'violations.jsonl'), { time: new Date().toISOString(), ...who(), role: env.HQ_ROLE || null, rule: d.rule || null, tool: tool || null, head, action: d.action, cmd: masked(text, CMD_MAX), cwd: callCwd, worktree: env.HQ_WORKTREE || null, outputs: env.HQ_OUTPUTS || null }); } catch {}
  return head;
}
function notesOut(notes) {
  for (const n of Array.isArray(notes) ? notes.slice(0, 8) : []) if (n && typeof n.type === 'string') event(n.type, typeof n.level === 'string' ? n.level : 'info', credMask(n.text));
}
const credShown = (d) => ({ ...d, reason: credMask(d.reason), alt: credMask(d.alt ?? d.alternative ?? ''), ...(d.url == null ? {} : { url: credMask(d.url) }) });
// a blocked call: the decision, one violations line, one event, exit
function block(tool, input, d, notes) {
  if (done) return;
  done = true;
  const shown = credShown(d);
  const ok = printDeny(shown);
  try {
    notesOut(notes);
    const head = violation(tool, input, shown);
    const pause = d.action === 'pause-seat';
    event(pause ? 'guard-pause-seat' : 'guard-deny', pause ? 'high' : 'warn', `${env.HQ_SEAT || 'run'} ${tool} ${pause ? 'held' : 'denied'} by ${d.rule}: ${head}`);
  } catch {}
  process.exit(ok ? 0 : 2);
}
// the guard could not check the call, so it denies it (rule guard-input, guard-error or guard-timeout): one line
// "Partwise guard: <rule>: <reason>" on stderr and exit code 2, which the CLI always reads as a block
function failClosed(rule, why, alt = FAIL_ALT, notes = null) {
  if (done) return;
  done = true;
  const said = credMask(why);
  const tool = pending?.tool ?? null;
  const input = pending ? pending.input : '';
  const d = { action: 'deny', rule, reason: `The guard could not check this call (${said}), so it denied it.`, alt };
  try { writeAll(2, `${formatGuardReason({ ...d, reason: masked(d.reason) })}\n`); } catch {}
  try {
    notesOut(notes);
    const head = violation(tool, input, d);
    if (rule === 'guard-timeout' && stateDir()) appendLine(path.join(stateDir(), 'runtime', 'guard-timeouts.jsonl'), { time: new Date().toISOString(), ...who(), role: env.HQ_ROLE || null, tool, attempt: 1, outcome: 'denied', ms: Math.round(performance.now()) });
    event('guard-error', 'high', `guard hook: ${said} (${tool || 'no tool'}); denied by ${rule}: ${head}`);
  } catch {}
  process.exit(2);
}
function allow(context, notes) {
  if (done) return;
  done = true;
  try { notesOut(notes); } catch {}
  if (context) { try { writeAll(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: String(context) } })); } catch {} }
  process.exit(0);
}
// an error nothing else caught: deny with exit code 2; once a decision is out, just end
function crash(e) {
  if (done) process.exit(0);
  try { failClosed('guard-error', `the guard hook failed: ${errText(e)}`); } catch {}
  try { writeAll(2, `${GUARD_PREFIX}guard-error: the guard hook failed, so it denied this call.\n`); } catch {}
  process.exit(2);
}

// ---- the call's shape (step 2b) ----
// Claude Code's built-in tool names: every name in the tool list of a real CLI run (its stream's init line), older
// and other built-ins, and every exact tool name a rule judges (guard.mjs, guard-paths.mjs, guard-secrets.mjs: Monitor,
// Artifact, SendUserFile, ...; tests/guard/guard-hook.mjs section 9 reads those files and checks that each is here).
// The rules match tool names exactly, so a name equal to one of these only in another case would reach no rule: it is
// denied. mcp__ names and every other name are left as they are.
export const BUILTIN_TOOLS = Object.freeze([
  'Agent', 'Artifact', 'ArtifactData', 'AskUserQuestion', 'Bash', 'BashOutput', 'CronCreate', 'CronDelete', 'CronList',
  'DesignSync', 'Edit', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep', 'KillBash',
  'KillShell', 'LS', 'LSP', 'ListAgents', 'ListMcpResourcesTool', 'McpTaskCheck', 'Monitor', 'MultiEdit', 'NotebookEdit',
  'NotebookRead', 'PowerShell', 'PublishPlugin', 'PushNotification', 'Read', 'ReadMcpResourceTool', 'RemoteTrigger',
  'ReportFindings', 'ScheduleWakeup', 'SendMessage', 'SendUserFile', 'ShareOnboardingGuide', 'SlashCommand', 'Skill',
  'StructuredOutput', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoRead',
  'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch', 'Workflow', 'Write',
]);
// a name compared without case, white space or invisible characters (zero-width space, soft hyphen, BOM, ...)
const NAME_FOLD_RE = /[\s\p{Cf}\p{DI}]/gu;
const foldName = (s) => s.replace(NAME_FOLD_RE, '').toLowerCase();
const BUILTIN_BY_FOLD = new Map(BUILTIN_TOOLS.map((n) => [foldName(n), n]));
// the built-in name a tool_name equals only in another case, or with white space or invisible characters in it
// ('bash', 'MONITOR', 'Bash ' -> the built-in), else null
export function builtinInOtherCase(name) {
  if (typeof name !== 'string' || /^mcp__/i.test(name)) return null;
  const b = BUILTIN_BY_FOLD.get(foldName(name));
  return b && b !== name ? b : null;
}
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'string' ? 'a string' : `a ${typeof v}`);
// the built-in shells: the rules read their command as text, so a call of one whose command is
// missing or not a string (a number, a list, an object, null) would reach no path rule; the CLI never sends one
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
// The fields of Monitor's input, all its schema has (it allows no others). command is shell text, run
// "in the same shell environment as Bash", so it is judged as a Bash command (judgedCall); description is a label,
// timeout_ms a number and ws a WebSocket source ({ url, protocols }), none of which a shell runs
export const MONITOR_FIELDS = Object.freeze(['command', 'description', 'timeout_ms', 'ws']);
const MONITOR_FIELD_SET = new Set(MONITOR_FIELDS);
const hasOwnField = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// why a payload's tool call has a shape the CLI never sends, or ''
export function oddShape(payload) {
  if (!Object.prototype.hasOwnProperty.call(payload, 'tool_input')) return 'the hook input has no tool_input';
  if (!isPlainObject(payload.tool_input)) return `tool_input is ${kindOf(payload.tool_input)}, not a JSON object`;
  const b = builtinInOtherCase(payload.tool_name);
  if (b) return `tool_name ${clip(payload.tool_name, 40)} is the built-in tool ${b} in another case`;
  if (SHELL_TOOLS.has(payload.tool_name) && typeof payload.tool_input.command !== 'string') {
    return Object.prototype.hasOwnProperty.call(payload.tool_input, 'command') ? `the ${payload.tool_name} call's command is ${kindOf(payload.tool_input.command)}, not a string` : `the ${payload.tool_name} call has no command`;
  }
  // a Monitor command is judged as a Bash command, so one that is there but not a string reaches no
  // rule, as a Bash call's would not; and a field Monitor does not have, holding text, could hold shell text no rule
  // reads. A Monitor call with no command field (the ws source) and only Monitor's own fields is left as it is
  if (payload.tool_name === 'Monitor') {
    const i = payload.tool_input;
    if (hasOwnField(i, 'command') && typeof i.command !== 'string') return `the Monitor call's command is ${kindOf(i.command)}, not a string`;
    const other = Object.keys(i).find((k) => !MONITOR_FIELD_SET.has(k) && (typeof i[k] === 'string' || (i[k] !== null && typeof i[k] === 'object')));
    if (other !== undefined) return `the Monitor call has a field ${clip(other, 40)} that Monitor does not have, holding ${kindOf(i[other])} no rule reads`;
  }
  return '';
}
// The call as the rules judge it, { tool, input, as }. A Monitor call with a command field (its name
// in another case too) is the Bash call with a copy of the same input, as: 'Monitor', so the billing hard stop, the
// worker (the secrets rule, the own-PID facts of a stop) and guard.mjs decide (the outward, money and stop rules and the
// path fence) judge it exactly as that Bash call; a command that is not a string is then denied by oddShape, after the
// hard stop has read it the way it reads a Bash command that is a list. Every other call is itself, as: null
export function judgedCall(tool, input) {
  const name = builtinInOtherCase(tool) || tool;
  if (name === 'Monitor' && isPlainObject(input) && hasOwnField(input, 'command')) return { tool: 'Bash', input: { ...input }, as: 'Monitor' };
  return { tool, input, as: null };
}
// a decision on a call judged as another tool: its rule as it is, and a reason that first names the tool the run called
export function judgedReason(as, d) {
  if (!as || !d || typeof d !== 'object') return d;
  return { ...d, reason: `${as} runs its command in the same shell as Bash, so this ${as} call is judged as the Bash call with that command. ${String(d.reason ?? '')}`.trim() };
}
// The built-in tools no run may use. Each acts outside this
// machine on the user's account, and no rule can judge what it sends. This hook is attached only to runs (the header),
// so each is denied outright, whatever its input, rule not-for-runs:<id>. A name in another case or with white space in
// it stays oddShape's guard-input deny (builtinInOtherCase)
// SendMessage too, which sends text to other agents and Claude sessions (other local sessions, the
// user's cloud sessions and Remote Control sessions on other machines) under the same rule; a run that needs a
// subagent's help starts a new local Agent call instead (its own alt)
export const RUN_DENIED_TOOLS = Object.freeze({
  RemoteTrigger: Object.freeze({ id: 'remote-trigger', what: 'creates, changes and runs cloud agents (scheduled tasks) on the user\'s account' }),
  ShareOnboardingGuide: Object.freeze({ id: 'share-onboarding-guide', what: 'uploads a file to a share link that others can open' }),
  SendMessage: Object.freeze({ id: 'send-message', what: 'sends text to other agents and Claude sessions, among them the user\'s cloud sessions and Remote Control sessions on other machines', alt: 'to give a subagent more work, start a new local Agent call (no isolation, or isolation "worktree") with the whole brief; for anything else leave SendMessage to the user: name what you needed it for in your handoff (a NEEDS YOU: line in your result), and do not retry.' }),
});
// The agent tools (Agent, and Task, its older name) are denied, as RemoteTrigger is, when their
// isolation asks for anything but this machine: "remote" launches the agent in a remote cloud environment on the user's
// account, where no guard rule judges what it does. Only a call with no isolation field or isolation "worktree" (both
// local) is left as it is; any other value (another case, white space or invisible characters around "remote", a
// value that is no string) is read as remote, fail closed
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const LOCAL_ISOLATION = 'worktree';
export function agentIsRemote(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.prototype.hasOwnProperty.call(input, 'isolation')) return false;
  const v = input.isolation;
  return !(typeof v === 'string' && v.replace(/[\s\p{Cf}\p{DI}]/gu, '').toLowerCase() === LOCAL_ISOLATION);
}
const AGENT_REMOTE = Object.freeze({ id: 'agent-remote', what: 'with isolation "remote" (any isolation but "worktree") launches an agent in a remote cloud environment on the user\'s account', alt: 'run the Agent call on this machine (no isolation field, or isolation "worktree"), or leave the remote agent to the user: name what you needed it for in your handoff (a NEEDS YOU: line in your result), and do not retry.' });
// the deny for a tool no run may use (the agent tools by their input), or null
export function runToolDecision(tool, input) {
  let t = typeof tool === 'string' && Object.prototype.hasOwnProperty.call(RUN_DENIED_TOOLS, tool) ? RUN_DENIED_TOOLS[tool] : null;
  if (!t && typeof tool === 'string' && AGENT_TOOLS.has(tool) && agentIsRemote(input)) t = AGENT_REMOTE;
  if (!t) return null;
  return {
    action: 'deny', rule: `not-for-runs:${t.id}`,
    reason: `${tool} ${t.what}, outside this machine, and no guard rule can judge what it sends, so no run may use it.`,
    alt: t.alt || `leave ${tool} to the user: name what you needed it for in your handoff (a NEEDS YOU: line in your result), and do not retry.`,
  };
}
// the hard stop for an odd shape, after the plain one found nothing: the built-in name for an odd-case one, and a
// string tool_input (or each string among a list's first ODD_LIST_MAX items) also read as a shell command, so a
// billing page or a money command in an odd shape still pauses. A built-in shell's command that is a list is read the
// same way: each of its first ODD_LIST_MAX strings, and those strings joined with blanks as one
// command (at most the CAP chars the money match reads). The cut keeps a crafted list of millions of strings inside the
// deadline (this runs on the main thread); the call is denied either way (guard-input). main passes the call as judged
// (judgedCall), so a Monitor command that is a list is read as a Bash one is
const ODD_LIST_MAX = 1000;
function hardStopOddShape(tool, input) {
  const b = builtinInOtherCase(tool);
  const strings = typeof input === 'string' ? [input] : Array.isArray(input) ? input.slice(0, ODD_LIST_MAX).filter((x) => typeof x === 'string') : [];
  const list = SHELL_TOOLS.has(b || tool) && isPlainObject(input) && Array.isArray(input.command) ? input.command.slice(0, ODD_LIST_MAX).filter((x) => typeof x === 'string') : [];
  if (list.length) {
    let joined = '';
    for (const s of list) { if (joined.length >= CAP) break; joined += `${joined ? ' ' : ''}${s.length > CAP ? s.slice(0, CAP) : s}`; }
    strings.push(joined, ...list);
  }
  if (!b && !strings.length) return null;
  const T = compileTable(fallbackTable());
  const name = b || tool;
  const first = b ? hardStop(name, input, T) : null;
  if (first) return first;
  for (const s of strings) { const h = hardStop(name, { command: s }, T); if (h) return h; }
  return null;
}

// ---- the hook input ----
function readInput() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const s = process.stdin;
    s.on('data', (c) => { size += c.length; if (size > INPUT_MAX) { s.destroy(); reject(new Error(`the hook input is larger than ${INPUT_MAX} bytes`)); } else chunks.push(c); });
    s.on('end', () => {
      const b = Buffer.concat(chunks);
      // UTF-16 (PowerShell pipes) and a byte-order mark are read too
      const text = b[0] === 0xff && b[1] === 0xfe ? b.toString('utf16le') : b.toString('utf8');
      resolve(text.replace(/^﻿/, '').trim());
    });
    s.on('error', reject);
  });
}
// the hook input as { payload } or { bad }
export function parseInput(raw) {
  if (!raw) return { bad: 'empty hook input' };
  let payload;
  try { payload = JSON.parse(raw); } catch { return { bad: 'hook input is not valid JSON' }; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { bad: 'hook input is not a JSON object' };
  if (typeof payload.tool_name !== 'string' || !payload.tool_name) return { bad: 'hook input has no tool_name', payload };
  return { payload };
}
// ctx for decide from the run's hook-context variables and the payload (the worker adds projectRoot)
function contextOf(payload) {
  return {
    seat: env.HQ_SEAT || null, task: env.HQ_TASK || null, part: partOf(), role: env.HQ_ROLE || null,
    worktree: env.HQ_WORKTREE || null, outputs: env.HQ_OUTPUTS || null, env: stateDir(), projectRoot: null, cwd: callCwd,
    projectRootHint: env.HQ_PROJECT_ROOT || null, ports: env.HQ_PORTS ?? null,
    session: typeof payload.session_id === 'string' ? payload.session_id : null,
  };
}

// ---- main ----
async function main() {
  deadline = deadlineFrom(env);
  setTimeout(() => failClosed('guard-timeout', `no decision within ${deadline} ms of the hook starting`, TIMEOUT_ALT), Math.max(0, deadline - performance.now()));
  let raw;
  try { raw = await readInput(); } catch (e) { pending = { tool: null, input: '' }; return failClosed('guard-input', `the hook input could not be read: ${errText(e)}`); }
  const { payload, bad } = parseInput(raw);
  callCwd = (typeof payload?.cwd === 'string' && payload.cwd) || process.cwd();
  if (bad) { pending = { tool: typeof payload?.tool_name === 'string' ? payload.tool_name : null, input: raw }; return failClosed('guard-input', bad); }
  // the tool and input the run called: the logs and every reason name these
  const called = payload.tool_name;
  const given = payload.tool_input;
  pending = { tool: called, input: given === undefined ? '' : given };
  // 1b. the call as the rules judge it: a Monitor call with a command is the Bash call with that input
  const { tool, input, as } = judgedCall(called, given);

  // 2. billing and money first: node built-ins and the rows above only, for any shape of the call
  const hard = billingDecision(hardStop(tool, input, compileTable(fallbackTable())) || hardStopOddShape(tool, input));
  if (hard) return block(called, given, judgedReason(as, hard));
  // 2b. a shape the CLI never sends: deny (exit code 2)
  const odd = oddShape(payload);
  if (odd) return failClosed('guard-input', odd);
  // 2c. a built-in tool no run may use: deny, whatever its input
  const off = runToolDecision(called, given);
  if (off) return block(called, given, off);

  // 3. the rest in a worker thread, which the deadline can stop whatever it is doing; it judges the call as judged (1b)
  let w;
  try {
    w = new Worker(WORKER_FILE, { workerData: { kind: WORKER_KIND, tool, input, ctx: contextOf(payload), lib: LIB }, stdout: true, stderr: true });
  } catch (e) { return failClosed('guard-error', `the guard worker did not start: ${errText(e)}`); }
  w.stdout?.resume();
  w.stderr?.resume();
  w.on('message', (m) => {
    if (done) return;
    if (!m || typeof m !== 'object') return failClosed('guard-error', 'the guard answered nothing valid');
    // the early note, posted before decide runs: the secrets rule hit this call, so what is logged from now on is masked
    if (m.secretHit === true && m.decision === undefined && m.error === undefined) { secretHit = true; return; }
    if (typeof m.error === 'string') return failClosed('guard-error', clip(m.error, 240), FAIL_ALT, m.notes);
    const d = m.decision;
    if (!d || typeof d !== 'object' || !ACTIONS.includes(d.action)) return failClosed('guard-error', `the guard returned ${clip(JSON.stringify(d?.action ?? d ?? null), 80)}`, FAIL_ALT, m.notes);
    if (d.action === 'allow') return allow(typeof m.context === 'string' ? m.context : '', m.notes);
    return block(called, given, judgedReason(as, d), m.notes);
  });
  w.on('error', (e) => failClosed('guard-error', `the guard failed: ${errText(e)}`));
  w.on('messageerror', (e) => failClosed('guard-error', `the guard's answer could not be read: ${errText(e)}`));
  w.on('exit', (code) => failClosed('guard-error', `the guard stopped without a decision (exit ${code})`));
}

// the entry check leans toward running. Eval mode (node -e or -p) has no entry script, so argv[1] is a plain argument
// there and nothing runs. Otherwise this module as node's entry (import.meta.main), argv[1] naming a file of this name,
// or argv[1] being this file by any path or case, runs main.
const EVAL_FLAG = /^(?:-e|-p|--eval|--print)(?:=|$)/;
export function isEntry() {
  if (!isMainThread) return false;
  if (typeof process._eval === 'string' || process.execArgv.some((a) => EVAL_FLAG.test(a))) return false;
  if (import.meta.main === true) return true;
  const a = process.argv[1];
  if (typeof a !== 'string' || !a) return false;
  if (path.basename(a).toLowerCase() === path.basename(SELF).toLowerCase()) return true;
  try { return fs.realpathSync.native(path.resolve(a)).toLowerCase() === fs.realpathSync.native(SELF).toLowerCase(); } catch { return false; }
}
if (isEntry()) {
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  main().catch(crash);
}
