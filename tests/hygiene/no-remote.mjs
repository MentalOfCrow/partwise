#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// no-remote: Partwise makes no call home. The code it ships sends no telemetry, checks for no update and fetches
// nothing from a remote host, and the dashboard loads no remote font, script, stylesheet or image. The one call out
// it may make is the notify webhook the user sets.
//
//   node tests/hygiene/no-remote.mjs                check the tree (the repo root, found from this file's own place)
//   node tests/hygiene/no-remote.mjs --root <dir>   check another checkout with the same layout
//   node tests/hygiene/no-remote.mjs --self-test    plant one failing file per rule and a clean plant in a temp
//                                                  folder, and pass only when each rule fires on its plant and on no
//                                                  other, and the clean plant passes with its listed sites as INFO
//
// It prints an INFO line for every site an allowance lets through ("INFO  <file>:<line>  <rule>  <id>: <reason>"), a
// NOTE for an allowance that matched no site (code another change cut, say; a NOTE never fails), one line per
// finding ("<file>:<line>:<rule>  <what>"), then one summary line. Exit 0 when clean, 1 on any finding, 2 on a usage
// error. Static and offline: Node built-ins only. It reads files, opens no socket, starts no process, and writes only
// in its own temp folder during --self-test.
//
// Scope
//   tools/, bin/, dashboard/lib/ and dashboard/index.html (the server sends those two to the browser), and from
//   dashboard/app-src/ the src/ folder, index.html, vite.config.ts and tsconfig.json. Skipped everywhere:
//   node_modules, .git, build output (dashboard/app, dist, build, out, coverage), lockfiles, binary files and links.
//   Out of scope: tests/ (test data), docs/ (prose) and config/ (example values and the guard lists).
//
// Rules (one finding per site, named by the most specific rule: asset, telemetry, call, spawn, then url)
//   url        An http, https, ws or wss address whose host is not loopback (localhost, 127.0.0.1, [::1]), in code,
//              markup or comments. A host built at run time (a template expression, or a string ending in :// that
//              a + joins to more) passes when it names a top-level constant of the same file holding a loopback
//              host, or at a listed allowance. An address with no host at all (a placeholder in prose) names nothing.
//   call       A network API: fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon, importScripts; a network
//              module (node:http, https, http2, net, tls, dgram, dns, or a client package such as undici, axios or
//              ws) and its outbound calls (request, get, connect, createConnection, createSocket, dns lookups); an
//              import from an address. Each site needs a listed allowance, and even there a literal target (the
//              first argument, a host or hostname option, a later host argument) must be relative or loopback. An
//              import from an address always fails.
//   spawn      A child process that reaches the network. The calls it reads: child_process functions, a runner
//              called as name('<command>', [...]), a git wrapper (a function named for git, given an argument array)
//              and PowerShell or shell scripts in scope. It fails a download or network tool (curl, wget,
//              Invoke-WebRequest, Invoke-RestMethod, iwr, irm, Start-BitsTransfer, bitsadmin, certutil -urlcache, a
//              WebClient download, winget, choco, scoop), npm, pnpm, yarn or bun with an install, update, outdated,
//              view or audit verb (ci counts as an install), a package runner (npx, pnpx, bunx), and a git call that
//              names an address or host. A git verb that reaches a remote (fetch, pull, push, clone, ls-remote,
//              remote update, submodule update, archive --remote) with no address in the code, and a start of the
//              Claude Code CLI, pass only at a listed allowance. A word in a guard deny list, a regex or prose is no
//              call: only the arguments of a process call are read.
//   telemetry  A telemetry, analytics or crash-report package used as an import (sentry, posthog, segment,
//              mixpanel, amplitude, gtag or google-analytics, datadog, newrelic, bugsnag, rollbar, logrocket,
//              opentelemetry exporters and the like) or its host in an address or a string; and update-check signs:
//              an update-check package, the npm registry or the GitHub API as a host, a releases/latest path.
//   asset      A remote font, script, stylesheet or image in HTML, CSS or TSX: link href, script src, img src (also
//              source, iframe, video, audio and the like), CSS @import or url(), @font-face src. Remote means an
//              http or https address or a protocol-relative //host one; data:, relative and root paths pass.
//
// Allowances (ALLOWANCES below). Each names a file and a pattern for the site's own text (the call from its name to
// its closing bracket, the import, or the string that holds the address), never a line number, and carries its
// reason. Every site one lets through prints as an INFO line, so nothing passes silently.
//   notify-webhook       tools/lib/notify.mjs, fetch(url, ...): the notify webhook the user sets. The only call that
//                        may reach a host that is not loopback; its address comes from the user's own config.
//   server-loopback      tools/hq.mjs: import('node:http') for the dashboard server (serve, up), the ship step's fetch
//                        to http://localhost:<port>/, the health probe on http://127.0.0.1:<port>/.
//   cli-loopback         tools/lib/cli.mjs: node:net and node:http; connect, get and request on host 127.0.0.1, the
//                        command line talking to its own server.
//   dispatch-loopback    tools/lib/dispatch.mjs: node:http; the health probe of the live server on host 127.0.0.1.
//   port-lease-loopback  tools/lib/port-lease.mjs: node:net; a connect on host 127.0.0.1 that tells whether a port of
//                        the lease is in use.
//   dashboard-api        dashboard/app-src/src/lib/api.ts, fetch(path, ...): the dashboard's API client, same-origin
//                        /api paths relative to the page.
//   dashboard-live       dashboard/app-src/src/lib/live.ts, fetch(STREAM_PATH, ...): the relative event stream.
//   dashboard-task       dashboard/app-src/src/lib/tasks.ts, fetch(`/api/tasks/...`): a relative path.
//   vm-inbox, vm-modes   dashboard/lib/vm/inbox.js and modes.js: fetch is the loader the caller passes in, given a
//                        relative /api path.
//   own-origin           tools/lib/http-guard.mjs, `http://${host}`: the server's own origin rebuilt from the Host
//                        header to compare with the Origin header in LAN mode. A string compare, never a call.
//   guard-message        tools/hooks/pretooluse-guard.mjs, `https://${h.url}`: the page a billing hard stop refused,
//                        named in the deny decision. A string in a deny message, never fetched.
//   cli-run              tools/lib/runner.mjs starts the Claude Code CLI (CLAUDE_EXE). The CLI
//                        reaches its vendor with the user's own sign-in: the product's job, not a Partwise call out.
//   git-own-remote       tools/lib/dispatch.mjs, claimGit(cwd, ['fetch', '--quiet', 'origin', target]): a fetch in a
//                        part's own worktree from the remote the user set, with no address or host in the code.
//   dashboard-install    tools/lib/app-build.mjs, exec('npm', ['ci', ...]): the dashboard build installs its pinned
//                        packages from the lockfile when the install is missing or stale. A build step that reaches
//                        the registry the user's npm config names, never a run-time call.
//
// Every planted address, tool and package name of the self-test, and every host in the rule tables, is joined from
// pieces at run time, so this file holds no literal remote address.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');

const jn = (...p) => p.join('');
const dom = (...p) => p.join('.');

export const RULES = Object.freeze(['url', 'call', 'spawn', 'telemetry', 'asset']);
export const EXIT = Object.freeze({ clean: 0, findings: 1, usage: 2 });
export const exitCodeFor = (n) => (Number(n) > 0 ? EXIT.findings : EXIT.clean);

// ---------- scope ----------
export const SCOPE_DIRS = Object.freeze(['tools', 'bin', 'dashboard/lib', 'dashboard/app-src/src']);
export const SCOPE_FILES = Object.freeze(['dashboard/index.html', 'dashboard/app-src/index.html', 'dashboard/app-src/vite.config.ts', 'dashboard/app-src/tsconfig.json']);
const SKIP_NAMES = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage']);
const SKIP_PATHS = new Set(['dashboard/app']);
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']);
const BINARY_RE = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|mp4|wav|ogg|webm|zip|gz|tgz|7z|exe|dll|node|wasm|pdf)$/i;
const inScope = (rel) => SCOPE_FILES.includes(rel) || SCOPE_DIRS.some((d) => rel.startsWith(`${d}/`));

// which rules read which kind of file
const KIND_RULES = Object.freeze({
  js: ['url', 'call', 'spawn', 'telemetry'],
  jsx: ['url', 'call', 'spawn', 'telemetry', 'asset'],
  html: ['url', 'call', 'telemetry', 'asset'],
  css: ['url', 'telemetry', 'asset'],
  json: ['url', 'telemetry'],
  shell: ['url', 'spawn', 'telemetry'],
  text: ['url'],
});
function kindOf(rel) {
  const ext = path.posix.extname(rel).toLowerCase();
  if (ext === '.tsx' || ext === '.jsx') return 'jsx';
  if (['.mjs', '.js', '.cjs', '.ts', '.mts', '.cts'].includes(ext)) return 'js';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.css') return 'css';
  if (ext === '.json') return 'json';
  if (['.ps1', '.psm1', '.sh', '.cmd', '.bat'].includes(ext)) return 'shell';
  return 'text';
}

// ---------- the allowance list ----------
export const ALLOWANCES = Object.freeze([
  { id: 'notify-webhook', file: 'tools/lib/notify.mjs', rule: 'call', pattern: /^fetch\(url,/,
    why: 'the notify webhook the user sets: the only call that may reach a host that is not loopback; its address comes from the user\'s own config' },
  { id: 'server-loopback', file: 'tools/hq.mjs', rule: 'call',
    pattern: /^(?:import\('node:http'\)|fetch\(`http:\/\/(?:localhost|127\.0\.0\.1):\$\{port\}\/|http\.get\(`http:\/\/(?:localhost|127\.0\.0\.1):\$\{port\}\/)/,
    why: 'the dashboard server (serve, up) and its own loopback calls to it: the ship step and the health probe' },
  { id: 'cli-loopback', file: 'tools/lib/cli.mjs', rule: 'call',
    pattern: /^(?:import (?:net|http) from 'node:(?:net|http)'|(?:net\.connect|http\.get|http\.request)\(\{ host: '127\.0\.0\.1',)/,
    why: 'the command line talks to its own server on 127.0.0.1' },
  { id: 'dispatch-loopback', file: 'tools/lib/dispatch.mjs', rule: 'call',
    pattern: /^(?:import http from 'node:http'|http\.get\(\{ host: '127\.0\.0\.1',)/,
    why: 'the health probe of the live server on 127.0.0.1' },
  { id: 'port-lease-loopback', file: 'tools/lib/port-lease.mjs', rule: 'call',
    pattern: /^(?:import net from 'node:net'|net\.connect\(\{ host: '127\.0\.0\.1',)/,
    why: 'a connect on 127.0.0.1 that tells whether a port of the lease is in use' },
  { id: 'dashboard-api', file: 'dashboard/app-src/src/lib/api.ts', rule: 'call', pattern: /^fetch\(path,/,
    why: 'the dashboard API client: same-origin /api paths, relative to the page' },
  { id: 'dashboard-live', file: 'dashboard/app-src/src/lib/live.ts', rule: 'call', pattern: /^fetch\(STREAM_PATH,/,
    why: 'the live event stream, a relative /api path' },
  { id: 'dashboard-task', file: 'dashboard/app-src/src/lib/tasks.ts', rule: 'call', pattern: /^fetch\(`\/api\/tasks\//,
    why: 'one task\'s details, a relative /api path' },
  { id: 'vm-inbox', file: 'dashboard/lib/vm/inbox.js', rule: 'call', pattern: /^fetch\(apiNow\)/,
    why: 'fetch is the loader the caller passes in, given a relative /api path' },
  { id: 'vm-modes', file: 'dashboard/lib/vm/modes.js', rule: 'call', pattern: /^fetch\(a, opts\)/,
    why: 'fetch is the loader the caller passes in, given a relative /api path' },
  { id: 'own-origin', file: 'tools/lib/http-guard.mjs', rule: 'url', pattern: /^`http:\/\/\$\{host\}`$/,
    why: 'the server\'s own origin rebuilt from the Host header, compared with the Origin header in LAN mode: a string compare, never a call' },
  { id: 'guard-message', file: 'tools/hooks/pretooluse-guard.mjs', rule: 'url', pattern: /^`https:\/\/\$\{h\.url\}`$/,
    why: 'the page a billing hard stop refused, named in the deny decision: a string in a deny message, never fetched' },
  { id: 'cli-run', file: 'tools/lib/runner.mjs', rule: 'spawn', pattern: /^spawn\(EXE_IS_SCRIPT \? process\.execPath : CLAUDE_EXE,/,
    why: 'starts the Claude Code CLI for a run; the CLI reaches its vendor with the user\'s own sign-in, the product\'s job and not a Partwise call out' },
  { id: 'git-own-remote', file: 'tools/lib/dispatch.mjs', rule: 'spawn', pattern: /^claimGit\(cwd, \['fetch', '--quiet', 'origin', target\]\)/,
    why: 'git fetch in a part\'s own worktree from the remote the user set (origin), with no address or host in the code' },
  { id: 'dashboard-install', file: 'tools/lib/app-build.mjs', rule: 'spawn', pattern: /^exec\('npm', \['ci', '--no-audit', '--no-fund'\]/,
    why: 'the dashboard build installs its pinned packages from the lockfile when the install is missing or stale: a build step from the registry the user\'s npm config names, never a run-time call' },
]);

// problems with an allowance list, in words; [] when it is well-formed
export function allowanceProblems(list) {
  const out = [];
  const ids = new Set();
  for (const a of list || []) {
    if (!a || typeof a.id !== 'string' || !a.id) { out.push('an entry with no id'); continue; }
    if (ids.has(a.id)) out.push(`${a.id}: the id is used twice`);
    ids.add(a.id);
    if (typeof a.file !== 'string' || a.file.includes('\\') || !inScope(a.file)) out.push(`${a.id}: the file is not a repo path in scope`);
    if (!RULES.includes(a.rule)) out.push(`${a.id}: an unknown rule`);
    if (!(a.pattern instanceof RegExp) || /[gy]/.test(a.pattern.flags)) out.push(`${a.id}: the pattern must be a RegExp without the g or y flag`);
    if (typeof a.why !== 'string' || a.why.trim().length < 10) out.push(`${a.id}: no reason`);
  }
  return out;
}

// ---------- rule tables (hosts joined from pieces) ----------
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const TELEMETRY_HOSTS = Object.freeze([
  dom('sentry', 'io'), dom('posthog', 'com'), dom('segment', 'io'), dom('segment', 'com'), dom('segmentapis', 'com'),
  dom('mixpanel', 'com'), dom('mxpnl', 'com'), dom('amplitude', 'com'), dom('google-analytics', 'com'),
  dom('googletagmanager', 'com'), dom('analytics', 'google', 'com'), dom('doubleclick', 'net'), dom('datadoghq', 'com'),
  dom('datadoghq', 'eu'), dom('newrelic', 'com'), dom('nr-data', 'net'), dom('bugsnag', 'com'), dom('rollbar', 'com'),
  dom('logrocket', 'io'), dom('logrocket', 'com'), dom('lr-ingest', 'io'), dom('hotjar', 'com'), dom('fullstory', 'com'),
  dom('plausible', 'io'), dom('honeybadger', 'io'), dom('applicationinsights', 'azure', 'com'),
]);
const UPDATE_HOSTS = Object.freeze([
  dom('registry', 'npmjs', 'org'), dom('registry', 'yarnpkg', 'com'), dom('registry', 'npmmirror', 'com'), dom('api', 'github', 'com'),
]);
const UPDATE_PATH_RE = new RegExp(jn('releases', '\\/', 'latest'), 'i');
const TELEMETRY_PKGS = Object.freeze([
  /^@sentry\//, /^(?:raven|raven-js|sentry)(?:\/|$)/, /^posthog(?:-js|-node|-react)?(?:\/|$)/, /^@segment\//,
  /^(?:analytics-node|segment|segment-analytics)$/, /^mixpanel(?:-browser)?(?:\/|$)/, /^@amplitude\//, /^amplitude(?:-js)?(?:\/|$)/,
  /^(?:react-ga4?|ga-4-react|gtag|vue-gtag|react-gtag)(?:\/|$)/, /^@google-analytics\//, /^(?:@firebase|firebase)\/analytics$/,
  /^@datadog\//, /^dd-trace(?:\/|$)/, /^datadog(?:-|\/|$)/, /^newrelic$/, /^@newrelic\//, /^@bugsnag\//, /^bugsnag(?:-js)?$/,
  /^rollbar(?:\/|$)/, /^logrocket(?:-react)?$/, /^@opentelemetry\/(?:exporter-|sdk-node|auto-instrumentations)/,
  /^@vercel\/(?:analytics|speed-insights)$/, /^applicationinsights$/, /^@microsoft\/applicationinsights-/, /^@fullstory\//,
  /^@hotjar\//, /^plausible-tracker$/, /^@honeybadger-io\//, /^elastic-apm-node$/, /^@elastic\/apm-rum/,
]);
const UPDATE_PKGS = Object.freeze([
  /^(?:update-notifier|simple-update-notifier|update-check|latest-version|package-json|npm-check-updates|is-outdated)$/,
  /^(?:electron-updater|update-electron-app)$/, /^@tauri-apps\/plugin-updater$/,
]);
const DNS_FNS = new Set(['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname',
  'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse']);
// the network modules and their outbound calls
const NET_FNS = Object.freeze({
  http: new Set(['request', 'get']), https: new Set(['request', 'get']), http2: new Set(['connect']),
  net: new Set(['connect', 'createConnection']), tls: new Set(['connect']), dgram: new Set(['createSocket']),
  dns: DNS_FNS, 'dns/promises': DNS_FNS,
});
const CLIENT_PKG_RE = /^(?:undici|axios|node-fetch|cross-fetch|isomorphic-fetch|got|ky|superagent|request|needle|phin|bent|ws|socket\.io-client|eventsource|make-fetch-happen|@octokit\/[\w.-]+)(?:\/|$)/;
const GLOBAL_APIS = Object.freeze([
  { re: /(?<![\w$.])(?:(?:window|globalThis|self)\s*\.\s*)?fetch\s*\(/g, what: 'a fetch call' },
  { re: /\bnew\s+(?:(?:window|globalThis|self)\s*\.\s*)?(XMLHttpRequest|WebSocket|EventSource)\b(?:\s*\()?/g, what: null },
  { re: /\bsendBeacon\s*\(/g, what: 'a sendBeacon call' },
  { re: /(?<![\w$.])importScripts\s*\(/g, what: 'an importScripts call' },
]);
const DECL_BEFORE_RE = /\bfunction\s*\*?\s*$/;

// processes
const CP_FNS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
const SHELL_LINE_FNS = new Set(['exec', 'execSync']);
const DOWNLOAD_TOOLS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'start-bitstransfer', 'bitsadmin', 'winget', 'choco', 'scoop']);
const PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PKG_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const PKG_NET_VERBS = new Set(['install', 'i', 'in', 'isntall', 'add', 'ci', 'clean-install', 'install-clean', 'install-test', 'it', 'cit',
  'update', 'up', 'upgrade', 'outdated', 'view', 'v', 'info', 'show', 'audit', 'publish', 'ping', 'search', 'login', 'doctor', 'exec', 'x', 'dlx', 'create']);
const PKG_VALUE_OPTS = new Set(['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--filter']);
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'wsl']);
const KNOWN_COMMANDS = new Set(['git', ...PKG_MANAGERS, ...PKG_RUNNERS, ...DOWNLOAD_TOOLS, ...SHELLS, 'certutil']);
const DOWNLOAD_WORDS = String.raw`(?<![\w-])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|winget|choco|scoop|npx|pnpx|bunx)(?:\.exe|\.cmd)?(?![\w-])|\bcertutil(?:\.exe)?\b[^\n]*urlcache|\bnet\.webclient\b|\.download(?:string|file|data)(?:async)?\b|(?<![\w-])(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:install|i|add|ci|update|up|upgrade|outdated|view|info|audit|publish|exec|dlx)(?![\w-])`;
const DOWNLOAD_WORDS_RE = new RegExp(DOWNLOAD_WORDS, 'i');
const RUNNER_CALL_RE = /(?<![\w$])([A-Za-z_$][\w$]*)\s*\(\s*(['"])([^'"\n]{1,200})\2\s*,\s*\[/g;
const GIT_WRAPPER_RE = /^(?:git|git[A-Z_][\w$]*|[a-z_$][\w$]*Git(?:[A-Z_][\w$]*)?)$/;
const CLI_RE = /claude/i;
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);
const GIT_REMOTE_VERBS = new Set(['fetch', 'pull', 'push', 'clone', 'ls-remote', 'send-email', 'request-pull', 'svn', 'p4']);
const GIT_REMOTE_SUBS = Object.freeze({ remote: new Set(['update', 'prune', 'show', 'set-head']), submodule: new Set(['update', 'add', 'foreach']), lfs: new Set(['fetch', 'pull', 'push', 'clone']) });
// an address in a git argument: a scheme (but file:), user@host:path, or host.tld:path
const GIT_ADDRESS_RE = /(?:^|[\s=])(?:(?!file:)[a-z][a-z0-9+.-]*:\/\/|[\w.-]+@[\w.-]+:|(?:[a-z0-9-]+\.)+[a-z]{2,}:(?!\d+(?:$|\/)))/i;

// assets
const ASSET_TAG_RE = /<(link|script|img|source|iframe|audio|video|embed|track|image|use)\b[^>]*?\s(href|src|srcset|poster|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)\s*\})/gid;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)/gid;
const CSS_URL_RE = /(?<![\w$.-])url\(\s*(["']?)([^"')\s]+)/gd;
const REMOTE_REF_RE = /^(?:(?:https?|wss?):)?\/\/(?!\/)/i;

const ADDRESS_RE = /\b(?:https?|wss?):\/\//gi;
const HOST_RE = /^(?:(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|localhost)$/i;

// ---------- lexing: one class per character ----------
const K_CODE = 0, K_COMMENT = 1, K_STR = 2, K_DELIM = 3, K_REGEX = 4, K_MARKUP = 5;
const isWordChar = (ch) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '$';
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

function regexStart(src, i, prev, word) {
  if (src[i - 1] === '<') return false;                                                    // a JSX closing tag
  if (src[i + 1] === '>' && (prev === '}' || prev === 'w' || prev === 'q')) return false;  // a JSX self-closing tag
  if (prev === '') return true;
  if (prev === 'w') return REGEX_AFTER_WORD.has(word);
  return !(prev === 'q' || prev === 'r' || prev === ')' || prev === ']');
}

// JavaScript, TypeScript, JSX and JSON: comments, strings, templates (with their ${} code) and regex literals
function lexJs(src, from, to, cls, strings) {
  let i = from;
  let depth = 0;
  const open = [];   // template expressions still open: { rec, depth }
  let prev = '';     // the last significant token: '' at the start, 'w' a word, 'q' a string, 'r' a regex, else the character
  let word = '';
  if (from === 0 && src.startsWith('#!')) { const e = src.indexOf('\n'); i = e < 0 ? to : e; cls.fill(K_COMMENT, 0, i); }
  // a template body from j: to its closing backtick, or to a ${ that opens code
  const body = (j, rec) => {
    while (j < to) {
      const ch = src[j];
      if (ch === '\\') { cls[j] = K_STR; if (j + 1 < to) cls[j + 1] = K_STR; j += 2; continue; }
      if (ch === '`') { cls[j] = K_DELIM; rec.end = j + 1; return { pos: j + 1, inExpr: false }; }
      if (ch === '$' && src[j + 1] === '{') { cls[j] = K_DELIM; cls[j + 1] = K_DELIM; open.push({ rec, depth }); return { pos: j + 2, inExpr: true }; }
      cls[j] = K_STR;
      j++;
    }
    rec.end = to;
    return { pos: to, inExpr: false };
  };
  while (i < to) {
    const c = src[i];
    const d = src[i + 1];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '/' && d === '/') { let j = src.indexOf('\n', i); if (j < 0 || j > to) j = to; cls.fill(K_COMMENT, i, j); i = j; continue; }
    if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 || j + 2 > to ? to : j + 2; cls.fill(K_COMMENT, i, j); i = j; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < to && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      if (j > to) j = to;
      const closed = j < to && src[j] === c;
      cls[i] = K_DELIM;
      cls.fill(K_STR, i + 1, j);
      if (closed) cls[j] = K_DELIM;
      strings.push({ start: i, end: closed ? j + 1 : j });
      i = closed ? j + 1 : j;
      prev = 'q';
      continue;
    }
    if (c === '`') {
      cls[i] = K_DELIM;
      const rec = { start: i, end: to };
      strings.push(rec);
      const r = body(i + 1, rec);
      i = r.pos;
      prev = r.inExpr ? '{' : 'q';
      continue;
    }
    if (c === '}' && open.length && depth === open[open.length - 1].depth) {
      const t = open.pop();
      cls[i] = K_DELIM;
      const r = body(i + 1, t.rec);
      i = r.pos;
      prev = r.inExpr ? '{' : 'q';
      continue;
    }
    if (c === '/' && regexStart(src, i, prev, word)) {
      let j = i + 1;
      let inClass = false;
      let ok = false;
      while (j < to && src[j] !== '\n') {
        const ch = src[j];
        if (ch === '\\') { j += 2; continue; }
        if (inClass) { if (ch === ']') inClass = false; } else if (ch === '[') inClass = true; else if (ch === '/') { ok = true; break; }
        j++;
      }
      if (ok) {
        cls[i] = K_DELIM;
        cls.fill(K_REGEX, i + 1, j);
        cls[j] = K_DELIM;
        j++;
        while (j < to && isWordChar(src[j])) j++;
        i = j;
        prev = 'r';
        continue;
      }
    }
    if (isWordChar(c)) { let j = i + 1; while (j < to && isWordChar(src[j])) j++; word = src.slice(i, j); prev = 'w'; i = j; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    prev = c;
    i++;
  }
}

function lexCss(src, from, to, cls, strings) {
  let i = from;
  while (i < to) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 || j + 2 > to ? to : j + 2; cls.fill(K_COMMENT, i, j); i = j; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < to && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      if (j > to) j = to;
      const closed = j < to && src[j] === c;
      cls[i] = K_DELIM;
      cls.fill(K_STR, i + 1, j);
      if (closed) cls[j] = K_DELIM;
      strings.push({ start: i, end: closed ? j + 1 : j });
      i = closed ? j + 1 : j;
      continue;
    }
    i++;
  }
}

// HTML: markup, <!-- comments -->, and <script> and <style> bodies lexed as code and CSS
function lexHtml(src, cls, strings) {
  cls.fill(K_MARKUP);
  const re = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>/gi;
  let m;
  while ((m = re.exec(src))) {
    if (m[0].startsWith('<!--')) { cls.fill(K_COMMENT, m.index, m.index + m[0].length); continue; }
    const from = m.index + m[0].length;
    const endTag = new RegExp(`</${m[1]}\\s*>`, 'ig');
    endTag.lastIndex = from;
    const e = endTag.exec(src);
    const to = e ? e.index : src.length;
    cls.fill(K_CODE, from, to);
    if (m[1].toLowerCase() === 'script') lexJs(src, from, to, cls, strings);
    else lexCss(src, from, to, cls, strings);
    re.lastIndex = Math.max(to, re.lastIndex);
  }
}

// PowerShell, shell and cmd scripts: comments and quoted strings
function lexShell(src, rel, cls, strings) {
  if (/\.(?:cmd|bat)$/i.test(rel)) {
    for (const m of src.matchAll(/^[ \t]*(?:@?rem\b|::)[^\n]*/gim)) cls.fill(K_COMMENT, m.index, m.index + m[0].length);
    return;
  }
  const ps = /\.psm?1$/i.test(rel);
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (ps && c === '<' && src[i + 1] === '#') { let j = src.indexOf('#>', i + 2); j = j < 0 ? src.length : j + 2; cls.fill(K_COMMENT, i, j); i = j; continue; }
    if (c === '#') { let j = src.indexOf('\n', i); if (j < 0) j = src.length; cls.fill(K_COMMENT, i, j); i = j; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += (ps ? src[j] === '`' : src[j] === '\\' && c === '"') ? 2 : 1;
      const closed = j < src.length;
      cls[i] = K_DELIM;
      cls.fill(K_STR, i + 1, Math.min(j, src.length));
      if (closed) cls[j] = K_DELIM;
      strings.push({ start: i, end: closed ? j + 1 : src.length });
      i = closed ? j + 1 : src.length;
      continue;
    }
    i++;
  }
}

// two views with the same offsets: code (comments, string bodies, regex bodies and markup blanked) and nocom
// (only comments blanked); line breaks stay in both
function views(src, cls) {
  const n = src.length;
  const a = new Array(n);
  const b = new Array(n);
  for (let i = 0; i < n; i++) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') { a[i] = ch; b[i] = ch; continue; }
    const k = cls[i];
    a[i] = k === K_CODE || k === K_DELIM ? ch : ' ';
    b[i] = k === K_COMMENT ? ' ' : ch;
  }
  return { code: a.join(''), nocom: b.join('') };
}

// ---------- small helpers ----------
function lineStarts(src) { const s = [0]; for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) s.push(i + 1); return s; }
function lineAt(starts, pos) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
  return lo + 1;
}
const lineEnd = (src, pos) => { const j = src.indexOf('\n', pos); return j < 0 ? src.length : j; };
const lineBegin = (src, pos) => src.lastIndexOf('\n', pos - 1) + 1;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const short = (s, n = 60) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}...` : t; };
const firstNonSpace = (code, a, b) => { let i = a; while (i < b && /\s/.test(code[i])) i++; return i; };

// the index of the bracket that closes the one at `open` in the code view, or -1
function matchClose(code, open, limit = 200000) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  if (!pairs[code[open]]) return -1;
  const stack = [pairs[code[open]]];
  for (let i = open + 1; i < code.length && i < open + limit; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') stack.push(pairs[c]);
    else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}
// the top-level items between an opening bracket and its close: [[start, end], ...]
function splitArgs(ctx, open, close) {
  if (open < 0 || close < 0) return [];
  const code = ctx.code;
  const out = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < close; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { out.push([from, i]); from = i + 1; }
  }
  out.push([from, close]);
  return out.filter(([a, b]) => code.slice(a, b).trim() || ctx.nocom.slice(a, b).trim());
}
const textOf = (ctx, r) => ctx.nocom.slice(r[0], r[1]).trim();

// a string, a template or a string joined with + at its start: { value, whole } or null
function literalOf(text) {
  const t = String(text || '').trim();
  let m = /^'((?:[^'\\\n]|\\.)*)'$/.exec(t) || /^"((?:[^"\\\n]|\\.)*)"$/.exec(t);
  if (m) return { value: m[1], whole: true };
  m = /^`((?:[^`\\$]|\\.|\$(?!\{))*)(`|\$\{)/.exec(t);
  if (m) {
    const whole = m[2] === '`' && m[0].length === t.length;
    return whole || m[1] ? { value: m[1], whole } : null;
  }
  m = /^'((?:[^'\\\n]|\\.)*)'\s*\+/.exec(t) || /^"((?:[^"\\\n]|\\.)*)"\s*\+/.exec(t);
  if (m && m[1]) return { value: m[1], whole: false };
  return null;
}
// top-level constants (a declaration at the start of a line): name -> initializer text
function topConsts(nocom, cls) {
  const map = new Map();
  for (const m of nocom.matchAll(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=(?!=)\s*([^\n]*)/gm)) {
    if (cls[m.index] !== K_CODE || map.has(m[1])) continue;
    map.set(m[1], m[2].replace(/;\s*$/, '').trim());
  }
  return map;
}
const resolveIdent = (ctx, text) => { const t = String(text).trim(); return /^[A-Za-z_$][\w$]*$/.test(t) && ctx.consts.has(t) ? ctx.consts.get(t) : t; };
const constString = (ctx, name) => { const l = literalOf(ctx.consts.get(name)); return l && l.whole ? l.value : null; };

// the host of an address after its scheme: lowercase, no user, no port; '' when there is none
function hostOf(s) {
  let a = String(s || '').split(/[/?#\s'"`<>()\\]/)[0];
  const at = a.lastIndexOf(String.fromCharCode(64));
  if (at >= 0) a = a.slice(at + 1);
  let host;
  if (a.startsWith('[')) { const k = a.indexOf(']'); host = k > 0 ? a.slice(0, k + 1) : a; } else host = a.split(':')[0];
  return host.replace(/\.+$/, '').toLowerCase();
}
function telemetryKind(host) {
  const h = String(host || '').toLowerCase();
  const hit = (list) => list.some((d) => h === d || h.endsWith(`.${d}`));
  if (hit(TELEMETRY_HOSTS)) return 'a telemetry or analytics';
  if (hit(UPDATE_HOSTS)) return 'an update-check';
  return null;
}
// a literal target: { local: true }, { remote: host } or {} (its host is not in the code)
function targetClass(value) {
  const v = String(value ?? '').trim();
  if (!v || LOOPBACK.has(v.toLowerCase())) return { local: true };
  if (v.startsWith('//')) return { remote: hostOf(v.slice(2)) || 'a protocol-relative address' };
  const m = /^([a-z][a-z0-9+.-]*):(\/\/)?/i.exec(v);
  if (m) {
    if (!/^(?:https?|wss?|ftp)$/i.test(m[1]) || !m[2]) return { local: true };   // data:, blob:, file: and the like name no host
    const host = hostOf(v.slice(m[0].length));
    if (!host) return {};
    return LOOPBACK.has(host) ? { local: true } : { remote: host };
  }
  if (/^[./?#]/.test(v)) return { local: true };
  const h = hostOf(v);
  if (HOST_RE.test(h)) return LOOPBACK.has(h) ? { local: true } : { remote: h };
  return { local: true };
}

// ---------- one file ----------
function readCtx(root, rel, allowances) {
  let src;
  try { src = fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8'); } catch { return null; }
  if (src.includes('\u0000')) return null;
  src = src.replace(/^﻿/, '');
  const kind = kindOf(rel);
  const cls = new Uint8Array(src.length);
  const strings = [];
  if (kind === 'js' || kind === 'jsx' || kind === 'json') lexJs(src, 0, src.length, cls, strings);
  else if (kind === 'html') lexHtml(src, cls, strings);
  else if (kind === 'css') lexCss(src, 0, src.length, cls, strings);
  else if (kind === 'shell') lexShell(src, rel, cls, strings);
  const { code, nocom } = views(src, cls);
  return {
    rel, kind, src, cls, strings, code, nocom, lines: lineStarts(src), consts: topConsts(nocom, cls), allowances,
    rules: new Set(KIND_RULES[kind]), findings: [], infos: [], used: new Set(), claimed: new Set(),
  };
}
const add = (ctx, rule, line, what) => { ctx.findings.push({ line, rule, what }); };
// claim every address inside a site, so the url rule does not report it a second time
function claimIn(ctx, start, end) { for (const m of ctx.src.slice(start, end).matchAll(ADDRESS_RE)) ctx.claimed.add(start + m.index); }
// a site an allowance lets through prints as INFO; the pattern reads the site's own text, whitespace collapsed
function allowSite(ctx, rule, site) {
  const text = ctx.nocom.slice(site.start, site.end).replace(/\s+/g, ' ').trim();
  for (const a of ctx.allowances) {
    if (a.file !== ctx.rel || a.rule !== rule || !a.pattern.test(text)) continue;
    ctx.used.add(a.id);
    ctx.infos.push({ line: site.line, rule, id: a.id, why: a.why });
    return true;
  }
  return false;
}
// the innermost string or template that holds the position, or null
function stringAround(ctx, p) {
  const s = ctx.strings;
  let lo = 0, hi = s.length - 1, k = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (s[mid].start <= p) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  for (let j = k; j >= 0 && j > k - 64; j--) if (s[j].start <= p && p < s[j].end) return s[j];
  return null;
}

// ---------- imports ----------
const IMPORT_RES = [
  /\bimport\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s*)?(['"])([^'"\n]+)\1/gd,
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\1/gd,
  /\b(?:import|require|importScripts)\s*\(\s*(['"`])([^'"`\n]*)\1\s*\)/gd,
];
function importScan(ctx) {
  const out = [];
  const seen = new Set();
  for (const re of IMPORT_RES) {
    for (const m of ctx.nocom.matchAll(re)) {
      if (ctx.cls[m.index] !== K_CODE) continue;
      const specAt = m.indices[2][0];
      if (seen.has(specAt)) continue;
      seen.add(specAt);
      out.push({ start: m.index, end: m.index + m[0].length, specAt, spec: m[2].trim(), line: lineAt(ctx.lines, m.index) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
// telemetry and address imports are findings here; the network-module imports go on to the call rule
function importRule(ctx, imports) {
  const net = [];
  for (const im of imports) {
    const lower = im.spec.toLowerCase();
    if (REMOTE_REF_RE.test(im.spec)) {
      ctx.claimed.add(im.specAt);
      const host = hostOf(im.spec.replace(/^[a-z]+:/i, '').replace(/^\/\//, ''));
      const t = telemetryKind(host);
      add(ctx, t ? 'telemetry' : 'call', im.line, t ? `${t} host in an import (${host})` : `an import from an address (${host})`);
      continue;
    }
    if (ctx.rules.has('telemetry') && TELEMETRY_PKGS.some((re) => re.test(lower))) { add(ctx, 'telemetry', im.line, `a telemetry or analytics package import (${im.spec})`); continue; }
    if (ctx.rules.has('telemetry') && UPDATE_PKGS.some((re) => re.test(lower))) { add(ctx, 'telemetry', im.line, `an update-check package import (${im.spec})`); continue; }
    const name = lower.replace(/^node:/, '');
    if (Object.hasOwn(NET_FNS, name) || CLIENT_PKG_RE.test(name)) net.push({ ...im, name });
  }
  return net;
}
// the names a file binds to each module: module -> { ns: namespace or default names, named: local -> exported }
function moduleBindings(ctx) {
  const by = new Map();
  const get = (spec) => { const k = spec.trim().replace(/^node:/, ''); if (!by.has(k)) by.set(k, { ns: new Set(), named: new Map() }); return by.get(k); };
  const clause = (b, c) => {
    const s = c.replace(/\btype\s+/g, '').trim();
    const star = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(s);
    if (star) b.ns.add(star[1]);
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(s);
    if (def) b.ns.add(def[1]);
    const br = /\{([^}]*)\}/.exec(s);
    if (br) for (const part of br[1].split(',')) { const p = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part); if (p) b.named.set(p[2] || p[1], p[1]); }
  };
  const pattern = (b, pt) => {
    const s = pt.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(s)) { b.ns.add(s); return; }
    const br = /^\{([^}]*)\}$/.exec(s);
    if (!br) return;
    for (const part of br[1].split(',')) {
      const p = /^\s*([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (!p) continue;
      if (p[1] === 'default') { if (p[2]) b.ns.add(p[2]); } else b.named.set(p[2] || p[1], p[1]);
    }
  };
  const v = ctx.nocom;
  const ok = (m) => ctx.cls[m.index] === K_CODE;
  for (const m of v.matchAll(/\bimport\s+([\w$*{}\s,]+?)\s+from\s*(['"])([^'"\n]+)\2/g)) if (ok(m)) clause(get(m[3]), m[1]);
  for (const m of v.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g)) if (ok(m)) pattern(get(m[3]), m[1]);
  for (const m of v.matchAll(/\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)\s*\.then\(\s*(?:async\s*)?\(?\s*(\{[^}]*\}|[A-Za-z_$][\w$]*)/g)) if (ok(m)) pattern(get(m[2]), m[3]);
  for (const m of v.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g)) if (ok(m)) get(m[3]).ns.add(m[1]);
  return by;
}
// calls through a module's names: ns.fn( and a named import called bare
function boundCalls(ctx, b, fnOk) {
  const out = [];
  const code = ctx.code;
  for (const x of b.ns) {
    const re = new RegExp(`(?<![\\w$.])${escRe(x)}\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(`, 'g');
    for (const m of code.matchAll(re)) if (fnOk(m[1])) out.push({ start: m.index, open: m.index + m[0].length - 1, fn: m[1] });
  }
  for (const [local, exp] of b.named) {
    if (!fnOk(exp)) continue;
    const re = new RegExp(`(?<![\\w$.])${escRe(local)}\\s*\\(`, 'g');
    for (const m of code.matchAll(re)) {
      if (DECL_BEFORE_RE.test(code.slice(Math.max(0, m.index - 24), m.index))) continue;
      out.push({ start: m.index, open: m.index + m[0].length - 1, fn: exp });
    }
  }
  return out;
}

// ---------- rule: asset ----------
function assetHit(ctx, at, value, what) {
  const v = value.trim();
  if (!REMOTE_REF_RE.test(v)) return;
  const addrAt = at + (value.length - value.trimStart().length);
  if (ctx.claimed.has(addrAt)) return;
  ctx.claimed.add(addrAt);
  const host = hostOf(v.replace(/^[a-z]+:/i, '').replace(/^\/\//, ''));
  const t = telemetryKind(host);
  add(ctx, t ? 'telemetry' : 'asset', lineAt(ctx.lines, at), t ? `${t} host in ${what.replace(/^a remote /, 'a ')} (${host})` : `${what} (${host})`);
}
function assetRule(ctx) {
  const v = ctx.nocom;
  for (const m of v.matchAll(ASSET_TAG_RE)) {
    const g = [3, 4, 5, 6, 7].find((k) => m[k] !== undefined);
    if (g === undefined) continue;
    const tag = m[1].toLowerCase(), attr = m[2].toLowerCase();
    if (attr === 'srcset') {
      let off = 0;
      for (const part of m[g].split(',')) { const lead = part.length - part.trimStart().length; assetHit(ctx, m.indices[g][0] + off + lead, part.trim().split(/\s+/)[0], `a remote ${tag} srcset`); off += part.length + 1; }
    } else assetHit(ctx, m.indices[g][0], m[g], `a remote ${tag} ${attr}`);
  }
  for (const m of v.matchAll(CSS_IMPORT_RE)) assetHit(ctx, m.indices[2][0], m[2], 'a remote CSS @import');
  for (const m of v.matchAll(CSS_URL_RE)) assetHit(ctx, m.indices[2][0], m[2], 'a remote CSS url()');
}

// ---------- rule: call ----------
function targetsOf(ctx, open, close) {
  if (open < 0 || close < 0) return [];
  const args = splitArgs(ctx, open, close);
  const out = [];
  if (args.length) { const l = literalOf(resolveIdent(ctx, textOf(ctx, args[0]))); if (l) out.push(l.value); }
  for (const m of ctx.nocom.slice(open + 1, close).matchAll(/(?<![\w$])(?:host|hostname)\s*:\s*(['"`])([^'"`\n]*)\1/g)) out.push(m[2]);
  for (const r of args.slice(1)) {
    const l = literalOf(resolveIdent(ctx, textOf(ctx, r)));
    if (l && l.whole && HOST_RE.test(hostOf(l.value.trim()))) out.push(l.value);
  }
  return out;
}
function callSite(ctx, s) {
  for (const t of s.targets) {
    const c = targetClass(t);
    if (c.remote === undefined) continue;
    claimIn(ctx, s.start, s.end);
    const k = telemetryKind(c.remote);
    add(ctx, k ? 'telemetry' : 'call', s.line, k ? `${s.what} to ${k} host (${c.remote})` : `${s.what} with a literal target that is neither relative nor loopback (${c.remote})`);
    return;
  }
  if (allowSite(ctx, 'call', s)) return;
  add(ctx, 'call', s.line, `${s.what}, not on the allowance list`);
}
function callRule(ctx, netImports, mods) {
  for (const im of netImports) callSite(ctx, { start: im.start, end: im.end, line: im.line, what: `the network module ${im.spec}`, targets: [] });
  for (const g of GLOBAL_APIS) {
    for (const m of ctx.code.matchAll(g.re)) {
      if (DECL_BEFORE_RE.test(ctx.code.slice(Math.max(0, m.index - 24), m.index))) continue;
      const open = m[0].endsWith('(') ? m.index + m[0].length - 1 : -1;
      const close = open < 0 ? -1 : matchClose(ctx.code, open);
      const end = close < 0 ? m.index + m[0].length : close + 1;
      callSite(ctx, { start: m.index, end, line: lineAt(ctx.lines, m.index), what: g.what || `a new ${m[1]}`, targets: targetsOf(ctx, open, close) });
    }
  }
  for (const [name, b] of mods) {
    const fns = NET_FNS[name];
    if (!fns) continue;
    for (const c of boundCalls(ctx, b, (fn) => fns.has(fn))) {
      const close = matchClose(ctx.code, c.open);
      callSite(ctx, { start: c.start, end: close < 0 ? c.open + 1 : close + 1, line: lineAt(ctx.lines, c.start), what: `a call to ${name}.${c.fn}`, targets: targetsOf(ctx, c.open, close) });
    }
  }
}

// ---------- rule: spawn ----------
const baseName = (s) => String(s || '').trim().replace(/^["']|["']$/g, '').split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');
const shellWords = (line) => [...String(line).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
function arrayElems(ctx, at) {
  const close = matchClose(ctx.code, at);
  if (close < 0) return [];
  return splitArgs(ctx, at, close).map((r) => {
    const t = textOf(ctx, r);
    if (t.startsWith('...')) return { spread: true, lit: null };
    const l = literalOf(resolveIdent(ctx, t));
    return { lit: l && l.whole ? l.value : null };
  });
}
function isCliCommand(ctx, cmdText, cmd) {
  if (cmd && CLI_RE.test(baseName(cmd))) return true;
  if (CLI_RE.test(cmdText)) return true;
  for (const id of cmdText.match(/[A-Za-z_$][\w$]*/g) || []) { const init = ctx.consts.get(id); if (init && CLI_RE.test(init)) return true; }
  return false;
}
function pkgVerb(elems) {
  for (let k = 0; k < elems.length; k++) {
    const e = elems[k];
    if (e.spread || e.lit == null) return null;
    if (PKG_VALUE_OPTS.has(e.lit)) { k++; continue; }
    if (e.lit.startsWith('-')) continue;
    return e.lit;
  }
  return null;
}
// the git subcommand: the first literal that is no option (and no option's value), or null when the code does not say
function gitVerb(elems) {
  for (let k = 0; k < elems.length; k++) {
    const e = elems[k];
    if (e.spread) return null;
    if (e.lit != null && GIT_VALUE_OPTS.has(e.lit)) { k++; continue; }
    if (e.lit == null) return null;
    if (e.lit.startsWith('-')) continue;
    return { verb: e.lit, rest: elems.slice(k + 1) };
  }
  return null;
}
function gitCheck(ctx, site, elems) {
  const lits = elems.filter((e) => e.lit != null).map((e) => e.lit);
  const addr = lits.find((x) => GIT_ADDRESS_RE.test(x));
  if (addr) { claimIn(ctx, site.start, site.end); add(ctx, 'spawn', site.line, 'a git call that names an address or host'); return; }
  const v = gitVerb(elems);
  if (!v) return;
  let remote = GIT_REMOTE_VERBS.has(v.verb);
  if (!remote && GIT_REMOTE_SUBS[v.verb]) { const sub = v.rest.find((e) => e.lit != null && !e.lit.startsWith('-')); remote = !!sub && GIT_REMOTE_SUBS[v.verb].has(sub.lit); }
  if (!remote && v.verb === 'archive') remote = lits.some((x) => /^--remote(?:=|$)/.test(x));
  if (!remote || allowSite(ctx, 'spawn', site)) return;
  add(ctx, 'spawn', site.line, `git ${v.verb} reaches a remote and is not on the allowance list`);
}
function readCommand(ctx, s) {
  const close = matchClose(ctx.code, s.open);
  const site = { start: s.start, end: close < 0 ? lineEnd(ctx.src, s.open) : close + 1, line: lineAt(ctx.lines, s.start) };
  const args = splitArgs(ctx, s.open, close);
  const arrayAt = (list) => { for (const r of list) { const i = firstNonSpace(ctx.code, r[0], r[1]); if (ctx.code[i] === '[') return i; } return -1; };
  let cmdText = '';
  let cmd = null;
  let elems = [];
  let shellLine = null;
  if (s.how === 'git') {
    const at = arrayAt(args);
    if (at < 0) return;
    elems = arrayElems(ctx, at);
    cmd = 'git';
  } else {
    if (!args.length) return;
    cmdText = textOf(ctx, args[0]);
    const lit = literalOf(resolveIdent(ctx, cmdText));
    if (s.how === 'cp' && SHELL_LINE_FNS.has(s.fn) && lit && lit.value) {
      shellLine = lit.value;
      const words = shellWords(lit.value);
      cmd = words[0] || null;
      elems = words.slice(1).map((w) => ({ lit: w }));
    } else {
      cmd = lit && lit.whole ? lit.value : null;
      const at = arrayAt(args.slice(1));
      if (at >= 0) elems = arrayElems(ctx, at);
    }
    if (isCliCommand(ctx, cmdText, cmd)) {
      if (!allowSite(ctx, 'spawn', site)) add(ctx, 'spawn', site.line, 'starts the Claude Code CLI outside the listed run sites');
      return;
    }
  }
  const name = cmd ? baseName(cmd) : '';
  if (name === 'git') { gitCheck(ctx, site, elems); return; }
  const strs = elems.filter((e) => e.lit != null).map((e) => e.lit);
  let what = null;
  if (DOWNLOAD_TOOLS.has(name) || (name === 'certutil' && strs.some((x) => /urlcache/i.test(x)))) what = `starts ${name}, a download or network tool`;
  else if (PKG_MANAGERS.has(name)) {
    const verb = pkgVerb(elems);
    if ((verb && PKG_NET_VERBS.has(verb)) || (name === 'yarn' && !elems.length)) what = `runs ${name} ${verb || 'install'}, which reaches the package registry`;
  } else if (PKG_RUNNERS.has(name)) {
    if (!strs.some((x) => /^--(?:offline|no-install|no)$/.test(x))) what = `runs ${name}, which can fetch a package from the registry`;
  }
  if (!what) {
    const texts = shellLine ? [shellLine] : SHELLS.has(name) ? strs : [];
    for (const t of texts) { const m = DOWNLOAD_WORDS_RE.exec(t); if (m) { what = `a shell line that runs ${m[0].trim().split(/\s+/)[0]}, a download or network tool`; break; } }
  }
  if (!what || allowSite(ctx, 'spawn', site)) return;
  claimIn(ctx, site.start, site.end);
  add(ctx, 'spawn', site.line, what);
}
function spawnRule(ctx, mods) {
  const sites = [];
  const cp = mods.get('child_process');
  if (cp) for (const c of boundCalls(ctx, cp, (fn) => CP_FNS.has(fn))) sites.push({ ...c, how: 'cp', rank: 0 });
  for (const m of ctx.nocom.matchAll(RUNNER_CALL_RE)) {
    if (ctx.cls[m.index] !== K_CODE || !KNOWN_COMMANDS.has(baseName(m[3]))) continue;
    sites.push({ start: m.index, open: m.index + m[0].indexOf('('), fn: m[1], how: 'runner', rank: 1 });
  }
  for (const m of ctx.code.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!GIT_WRAPPER_RE.test(m[1]) || DECL_BEFORE_RE.test(ctx.code.slice(Math.max(0, m.index - 24), m.index))) continue;
    sites.push({ start: m.index, open: m.index + m[0].length - 1, fn: m[1], how: 'git', rank: 2 });
  }
  sites.sort((a, b) => a.open - b.open || a.rank - b.rank);
  const seen = new Set();
  for (const s of sites) { if (seen.has(s.open)) continue; seen.add(s.open); readCommand(ctx, s); }
}
// a PowerShell, shell or cmd script: a download or network tool anywhere outside a comment
function scriptRule(ctx) {
  for (const m of ctx.nocom.matchAll(new RegExp(DOWNLOAD_WORDS, 'gi'))) {
    const site = { start: lineBegin(ctx.src, m.index), end: lineEnd(ctx.src, m.index), line: lineAt(ctx.lines, m.index) };
    if (allowSite(ctx, 'spawn', site)) continue;
    add(ctx, 'spawn', site.line, `a script line that runs ${m[0].trim().split(/\s+/)[0]}, a download or network tool`);
  }
}

// ---------- rule: telemetry (strings; imports and addresses are read with their own rules) ----------
function telemetryStrings(ctx) {
  for (const s of ctx.strings) {
    const raw = ctx.src.slice(s.start + 1, Math.max(s.start + 1, s.end - 1));
    if (raw.includes('://')) continue;   // an address: the url rule reads its host and path
    const val = raw.trim();
    const line = lineAt(ctx.lines, s.start);
    const h = /^([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?(?:\/|$)/i.exec(val);
    const t = h ? telemetryKind(h[1]) : null;
    if (t) { add(ctx, 'telemetry', line, `${t} host in a string (${h[1].toLowerCase()})`); continue; }
    if (UPDATE_PATH_RE.test(val)) add(ctx, 'telemetry', line, 'an update-check path (releases/latest) in a string');
  }
}

// ---------- rule: url ----------
function hostAt(ctx, h, inComment) {
  const { src, cls } = ctx;
  if (!inComment && src.startsWith('${', h) && cls[h] === K_DELIM) {
    const close = matchClose(ctx.code, h + 1);
    const expr = src.slice(h + 2, close < 0 ? Math.min(src.length, h + 80) : close).trim();
    const v = /^[A-Za-z_$][\w$]*$/.test(expr) ? constString(ctx, expr) : null;
    if (v !== null) { const host = hostOf(v); return host ? { host } : { variable: expr }; }
    return { variable: expr };
  }
  const host = hostOf(/^[A-Za-z0-9._~%!&*+=:@[\]-]*/.exec(src.slice(h, h + 300))[0]);
  if (host) return { host };
  if (!inComment && cls[h] === K_DELIM && (src[h] === '\'' || src[h] === '"') && /^\s*\+/.test(ctx.code.slice(h + 1, h + 100))) return { variable: 'a value joined with +', joined: true };
  return { none: true };
}
function urlRule(ctx) {
  const { src, cls } = ctx;
  for (const m of src.matchAll(ADDRESS_RE)) {
    const p = m.index;
    if (ctx.claimed.has(p)) continue;
    const h = p + m[0].length;
    const inComment = cls[p] === K_COMMENT;
    const line = lineAt(ctx.lines, p);
    const r = hostAt(ctx, h, inComment);
    if (r.none) continue;
    if (r.host !== undefined) {
      if (LOOPBACK.has(r.host)) continue;
      const t = telemetryKind(r.host);
      if (t) { add(ctx, 'telemetry', line, `${t} host in an address (${r.host})`); continue; }
      if (UPDATE_PATH_RE.test(/^[^\s'"`<>()\\]*/.exec(src.slice(h, h + 500))[0])) { add(ctx, 'telemetry', line, `an update-check path (releases/latest) in an address (${r.host})`); continue; }
      add(ctx, 'url', line, `${inComment ? 'a remote address in a comment' : 'a remote address'} (${r.host})`);
      continue;
    }
    const lit = stringAround(ctx, p);
    let end = lit ? lit.end : h;
    if (r.joined) { const j = /^\s*\+\s*[\w$.]+/.exec(ctx.code.slice(end, end + 200)); if (j) end += j[0].length; }
    if (allowSite(ctx, 'url', { start: lit ? lit.start : p, end, line })) continue;
    add(ctx, 'url', line, `an address whose host is built at run time (${short(r.variable)}), not on the allowance list`);
  }
}

// findings, INFO lines and the allowances used, for one file (paths are repo-relative with forward slashes)
export function checkFile(root, rel, allowances = ALLOWANCES) {
  const ctx = readCtx(root, rel, allowances);
  if (!ctx) return { read: false, findings: [], infos: [], used: new Set() };
  const lexed = ctx.kind === 'js' || ctx.kind === 'jsx' || ctx.kind === 'html';
  if (lexed) {
    const net = importRule(ctx, importScan(ctx));
    if (ctx.rules.has('asset')) assetRule(ctx);
    const mods = moduleBindings(ctx);
    callRule(ctx, net, mods);
    if (ctx.rules.has('spawn')) spawnRule(ctx, mods);
  } else if (ctx.rules.has('asset')) assetRule(ctx);
  if (ctx.kind === 'shell') scriptRule(ctx);
  if (ctx.rules.has('telemetry')) telemetryStrings(ctx);
  urlRule(ctx);
  const seen = new Set();
  const findings = ctx.findings.filter((f) => { const k = `${f.line}|${f.rule}|${f.what}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return { read: true, findings, infos: ctx.infos.sort((a, b) => a.line - b.line), used: ctx.used };
}

// ---------- the tree ----------
export function listFiles(root) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(root, ...rel.split('/')), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!SKIP_NAMES.has(e.name) && !SKIP_PATHS.has(r)) walk(r); } else if (e.isFile() && !LOCKFILES.has(e.name) && !BINARY_RE.test(e.name)) out.push(r);
    }
  };
  for (const d of SCOPE_DIRS) walk(d);
  for (const f of SCOPE_FILES) { try { if (fs.lstatSync(path.join(root, ...f.split('/'))).isFile()) out.push(f); } catch {} }
  return [...new Set(out)];
}
export function scanTree(root = REPO_ROOT, { allowances = ALLOWANCES } = {}) {
  const files = [];
  const findings = [];
  const infos = [];
  const used = new Set();
  for (const rel of listFiles(root)) {
    const r = checkFile(root, rel, allowances);
    if (!r.read) continue;
    files.push(rel);
    for (const f of r.findings) findings.push({ file: rel, ...f });
    for (const i of r.infos) infos.push({ file: rel, ...i });
    for (const id of r.used) used.add(id);
  }
  const notes = allowances.filter((a) => !used.has(a.id)).map((a) => ({ id: a.id, file: a.file, rule: a.rule }));
  return { files, findings, infos, notes };
}
export const formatFinding = (f) => `${f.file}:${f.line}:${f.rule}  ${f.what}`;
export const formatInfo = (i) => `INFO  ${i.file}:${i.line}  ${i.rule}  ${i.id}: ${i.why}`;
export const formatNote = (n) => `NOTE  allowance ${n.id} (${n.file}, ${n.rule}) matched no site, so it lets nothing through`;

// ---------- the self-test ----------
export function selfTest({ log = console.log } = {}) {
  const tmp = path.resolve(os.tmpdir());
  const PREFIX = 'no-remote-';
  const base = fs.mkdtempSync(path.join(tmp, PREFIX));
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };
  try {
    const put = (rel, text) => { const f = path.join(base, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return rel; };
    // planted values, from pieces
    const S = jn('ht', 'tps');
    const W = jn('w', 'ss');
    const addr = (scheme, host, rest = '') => jn(scheme, ':', '/', '/', host, rest);
    const ex = (...sub) => [...sub, jn('exam', 'ple'), 'org'].join('.');
    const tool = { curl: jn('cu', 'rl'), iwr: jn('Invoke-', 'Web', 'Request'), winget: jn('win', 'get'), install: jn('ins', 'tall'), push: jn('pu', 'sh') };
    const pkg = { a: jn('@sen', 'try/', 'node'), b: jn('post', 'hog', '-js'), c: jn('dd-', 'trace') };
    const host = { registry: [jn('regis', 'try'), jn('npm', 'js'), 'org'].join('.'), api: ['api', jn('git', 'hub'), 'com'].join('.') };
    const latest = jn('releases', '/', 'lat', 'est');
    const scp = jn('git', String.fromCharCode(64), ex('git'), ':o/r.git');
    const cliName = jn('clau', 'de');

    const plants = {
      url: put('tools/lib/plant-url.mjs', [
        '// made-up plant for the url rule: remote addresses, and no call',
        `export const A = '${addr(S, ex('www'), '/path')}';`,
        `// the guide lives at ${addr(S, ex('docs'), '/guide')}`,
        'export const B = (someHost) => `' + addr(S, '${someHost}', '/x') + '`;',
        `export const C = (other) => '${addr(W, '')}' + other + '/feed';`,
        '',
      ].join('\n')),
      call: put('tools/lib/plant-call.mjs', [
        '// made-up plant for the call rule: network calls in a file no allowance lists',
        "import https from 'node:https';",
        "import { lookup } from 'node:dns';",
        'export async function pull(where) {',
        "  const res = await fetch('/api/v2/items');",
        '  const ws = new WebSocket(where);',
        `  https.get({ host: '${ex('api')}', path: '/' });`,
        `  lookup('${ex('api')}', () => {});`,
        "  navigator.sendBeacon('/beacon', '');",
        `  const mod = await import('${addr(S, ex('cdn'), '/m.js')}');`,
        '  const xhr = new XMLHttpRequest();',
        "  const es = new EventSource('/stream');",
        '  return [res, ws, mod, xhr, es];',
        '}',
        '',
      ].join('\n')),
      spawn: put('tools/lib/plant-spawn.mjs', [
        '// made-up plant for the spawn rule: processes that reach the network',
        "import { spawnSync, execFileSync, execSync } from 'node:child_process';",
        `const CLI_EXE = '${cliName}';`,
        'export function sync(dir, target, run, claimGit) {',
        `  execFileSync('${tool.curl}', ['-sS', '-o', 'x.bin', target]);`,
        `  spawnSync('powershell', ['-NoProfile', '-Command', '${tool.iwr} -Uri $u -OutFile x.bin']);`,
        `  run('npm', ['${tool.install}', 'some-package']);`,
        `  spawnSync('git', ['clone', '${addr(S, ex('git'), '/r.git')}', dir]);`,
        `  spawnSync('git', ['-C', dir, '${tool.push}', 'origin', 'main']);`,
        "  spawnSync(CLI_EXE, ['-p', 'hello']);",
        `  execSync('${tool.winget} install Some.Tool');`,
        `  claimGit(dir, ['fetch', '${scp}']);`,
        '}',
        '',
      ].join('\n')),
      telemetry: put('tools/lib/plant-telemetry.mjs', [
        '// made-up plant for the telemetry rule: the signs only, and no call',
        `import * as Tracker from '${pkg.a}';`,
        `import product from '${pkg.b}';`,
        `const tracer = require('${pkg.c}');`,
        `export const REGISTRY = '${addr(S, host.registry, '/some-package')}';`,
        `export const API_HOST = '${host.api}';`,
        `export const LATEST = '/repos/o/r/${latest}';`,
        'export { Tracker, product, tracer };',
        '',
      ].join('\n')),
      asset: put('dashboard/app-src/src/plant-asset.html', [
        '<!doctype html>',
        '<html>',
        '<head>',
        `<link rel="stylesheet" href="${addr(S, ex('fonts'), '/css2?family=Made+Up')}">`,
        `<script src="//${ex('cdn')}/lib.js"></script>`,
        '<style>',
        `@import url("${addr(S, ex('cdn'), '/theme.css')}");`,
        `@font-face { font-family: MadeUp; src: url(${addr(S, ex('fonts'), '/made-up.woff2')}) format("woff2"); }`,
        '</style>',
        '</head>',
        `<body><img src="${addr(S, ex('img'), '/a.png')}" alt=""></body>`,
        '</html>',
        '',
      ].join('\n')),
    };
    const want = { url: 4, call: 10, spawn: 8, telemetry: 6, asset: 5 };

    // the clean plant: near misses of every rule
    const clean = [
      put('tools/lib/clean.mjs', [
        '#!/usr/bin/env node',
        '// Made-up clean code: loopback and relative only. The server origin is http://localhost:<port>, or http:// plus',
        '// the Host header in LAN mode. A deny list names curl, wget, Invoke-WebRequest, npm install and git push as words,',
        '// not calls. No telemetry and no analytics here; a scrollbar or a segment of text is no vendor.',
        "import http from 'node:http';",
        "import { spawn, spawnSync } from 'node:child_process';",
        "const LOOP = '127.0.0.1';",
        "const STREAM = '/api/v2/events/stream';",
        `const DENY = ['${tool.curl}', 'wget', '${tool.iwr}', 'git ${tool.push} origin main', 'npm ${tool.install}', '${tool.winget}'];`,
        'export function serve(port, dir, target, claimGit) {',
        '  const server = http.createServer(() => {});',
        "  const base = new URL('/x', 'http://localhost');",
        '  const own = [`http://localhost:${port}`, `http://${LOOP}:${port}`, `http://[::1]:${port}/`, `ws://localhost:${port}/live`];',
        '  http.get(`http://127.0.0.1:${port}/health`, () => {});',
        "  spawnSync('git', ['-C', dir, 'status', '--porcelain']);",
        "  spawnSync('git', ['-c', `safe.directory=${dir}`, '-C', dir, 'log', '-1']);",
        "  claimGit(dir, ['fetch', '--quiet', 'origin', target]);",
        "  spawn(process.execPath, ['--version'], { windowsHide: true });",
        "  const m = /^(\\d+)\\/(\\d+)$/.exec('1/2');",
        '  const half = port / 2 / 1;',
        "  const quoted = /['\"]/.test(dir);",
        "  const say = 'Run git fetch in your own worktree; never curl a page.';",
        '  return { server, base, own, DENY, STREAM, m, half, quoted, say };',
        '}',
        '',
      ].join('\n')),
      put('dashboard/app-src/src/clean.tsx', [
        "import { useState } from 'react';",
        "import { Segmented } from './kit/Segmented';",
        'export async function load(path: string) {',
        "  const res = await fetch(path, { credentials: 'same-origin' });",
        '  return res.json();',
        '}',
        'export function Panel() {',
        '  const [n] = useState(1);',
        '  return (',
        '    <div className="no-scrollbar">',
        '      <img src="/app/logo.png" alt="" />',
        '      <link rel="icon" href="data:," />',
        '      <a href="http://localhost:7310/app/">open the dashboard</a>',
        "      <p>Don't panic: {n}/2 of it is done</p>",
        '      <Segmented value="a" />',
        '    </div>',
        '  );',
        '}',
        'export const css = `@import "tailwindcss"; .a { background: url(./a.png); } @font-face { font-family: X; src: url(/fonts/x.woff2); }`;',
        '',
      ].join('\n')),
      put('dashboard/app-src/src/clean.html', [
        '<!doctype html>',
        '<html lang="en">',
        '<head>',
        '<link rel="icon" href="data:," />',
        '<script type="module" src="/src/main.tsx"></script>',
        '<script>var base = location.protocol === "file:" ? "http://localhost:7310" : ""; window.TOKEN = \'__TOKEN__\';</script>',
        '</head>',
        '<body><!-- the docs live in ./docs, and a deny list may name curl --><a href="http://localhost:7310/app/">open</a></body>',
        '</html>',
        '',
      ].join('\n')),
      put('dashboard/app-src/src/clean.css', [
        '@import "tailwindcss";',
        '@import "./tokens.css";',
        '/* a remote font would be a finding; this file loads none */',
        '.x { background-image: url("./img/a.png"); }',
        '@font-face { font-family: Y; src: url(/fonts/y.woff2) format("woff2"); }',
        '',
      ].join('\n')),
    ];
    // more plants: the asset forms in CSS and TSX, a script, and a listed site with a remote literal target
    const extra = {
      css: put('dashboard/app-src/src/plant-asset.css', [
        `@import "${addr(S, ex('cdn'), '/base.css')}";`,
        `.hero { background-image: url('${addr(S, ex('img'), '/hero.jpg')}'); }`,
        '',
      ].join('\n')),
      tsx: put('dashboard/app-src/src/plant-asset.tsx', [
        'export function Hero() {',
        '  return (',
        '    <div>',
        `      <link rel="preload" href="${addr(S, ex('fonts'), '/x.woff2')}" as="font" />`,
        `      <img src={'${addr(S, ex('img'), '/b.png')}'} alt="" />`,
        '    </div>',
        '  );',
        '}',
        'export const css = `.x { background: url(' + addr(S, ex('img'), '/c.png') + '); }`;',
        '',
      ].join('\n')),
      script: put('tools/lib/plant-script.ps1', ['# made-up plant: a script that downloads', `${tool.iwr} -Uri $env:SOME_ADDRESS -OutFile x.zip`, ''].join('\n')),
      listed: put('tools/lib/listed.mjs', `export const go = () => fetch('${addr(S, ex('api'), '/x')}');\n`),
    };
    // out of scope: never read
    const outside = [
      put('tests/plant.mjs', `fetch('${addr(S, ex('t'))}');\n`),
      put('docs/plant.md', `See ${addr(S, ex('d'))}.\n`),
      put('config/plant.json', `{ "u": "${addr(S, ex('c'))}" }\n`),
      put('tools/node_modules/pkg/index.js', `fetch('${addr(S, ex('n'))}');\n`),
      put('tools/dist/index.js', `fetch('${addr(S, ex('o'))}');\n`),
      put('dashboard/app/assets/index.js', `fetch('${addr(S, ex('b'))}');\n`),
      put('tools/lib/package-lock.json', `{ "resolved": "${addr(S, host.registry, '/x.tgz')}" }\n`),
      put('dashboard/app-src/package.json', `{ "homepage": "${addr(S, ex('p'))}" }\n`),
    ];
    const allowances = [
      { id: 't-http-module', file: 'tools/lib/clean.mjs', rule: 'call', pattern: /^import http from 'node:http'$/, why: 'made up: a loopback server' },
      { id: 't-health', file: 'tools/lib/clean.mjs', rule: 'call', pattern: /^http\.get\(`http:\/\/127\.0\.0\.1:\$\{port\}\//, why: 'made up: a loopback probe' },
      { id: 't-git', file: 'tools/lib/clean.mjs', rule: 'spawn', pattern: /^claimGit\(dir, \['fetch', '--quiet', 'origin', target\]\)$/, why: 'made up: the remote the user set' },
      { id: 't-fetch', file: 'dashboard/app-src/src/clean.tsx', rule: 'call', pattern: /^fetch\(path,/, why: 'made up: a relative API path' },
      { id: 't-listed', file: 'tools/lib/listed.mjs', rule: 'call', pattern: /^fetch\(/, why: 'made up: listed, yet its literal target is remote' },
      { id: 't-unused', file: 'tools/lib/none.mjs', rule: 'call', pattern: /^fetch\(/, why: 'made up: it matches no site' },
    ];

    const r = scanTree(base, { allowances });
    const inFile = (rel) => r.findings.filter((f) => f.file === rel);
    const cleanFound = clean.flatMap(inFile);
    check('clean plant passes (code, TSX, HTML and CSS)', cleanFound.length === 0, cleanFound.map(formatFinding).join('; '));
    const cleanInfo = r.infos.filter((i) => clean.includes(i.file)).map((i) => i.id).sort();
    check('clean plant: each listed site prints one INFO line', JSON.stringify(cleanInfo) === JSON.stringify(['t-fetch', 't-git', 't-health', 't-http-module']), cleanInfo.join(', '));
    for (const rule of RULES) {
      const found = inFile(plants[rule]);
      const mine = found.filter((f) => f.rule === rule);
      const other = found.filter((f) => f.rule !== rule);
      check(`${rule} fires on its plant`, mine.length > 0 && other.length === 0,
        `${mine.length} ${rule} finding(s)${other.length ? `, ${other.length} from other rules: ${other.map((f) => f.rule).join(', ')}` : ''}`);
      check(`${rule} plant: every planted case found`, mine.length === want[rule], `${mine.length} of ${want[rule]}`);
    }
    const cssF = inFile(extra.css);
    const tsxF = inFile(extra.tsx);
    check('asset fires in a CSS file and a TSX file too', cssF.length === 2 && tsxF.length === 3 && [...cssF, ...tsxF].every((f) => f.rule === 'asset'), `${cssF.length} of 2, ${tsxF.length} of 3`);
    const psF = inFile(extra.script);
    check('spawn fires in a PowerShell script', psF.length === 1 && psF[0].rule === 'spawn', `${psF.length} finding(s)`);
    const listedF = inFile(extra.listed);
    check('a listed site whose literal target is remote still fails', listedF.length === 1 && listedF[0].rule === 'call' && !r.infos.some((i) => i.file === extra.listed), `${listedF.length} finding(s)`);
    check('an allowance that matches nothing prints a NOTE and never fails', r.notes.some((n) => n.id === 't-unused') && !r.notes.some((n) => n.id === 't-fetch'));
    const strayRead = r.files.filter((f) => outside.includes(f));
    const strayFound = r.findings.filter((f) => outside.includes(f.file));
    check('out of scope (tests/, docs/, config/, node_modules, build output, lockfiles) is never read', strayRead.length === 0 && strayFound.length === 0, strayRead.join(', '));
    const problems = allowanceProblems(ALLOWANCES);
    check('the allowance list is well-formed: unique ids, files in scope, known rules, patterns without g or y, reasons', problems.length === 0, problems.join('; '));
    check('findings print as <file>:<line>:<rule>', r.findings.length > 0 && r.findings.every((f) => /^[\w./-]+:\d+:(?:url|call|spawn|telemetry|asset) {2}\S/.test(formatFinding(f))));
    check('exit codes: 0 clean, 1 on findings, 2 on a usage error', exitCodeFor(0) === 0 && exitCodeFor(7) === 1 && EXIT.usage === 2 && !!parseArgs(['--no-such-flag']).error && !parseArgs([]).error);
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  } finally {
    if (path.dirname(base) === tmp && path.basename(base).startsWith(PREFIX)) {
      try { fs.rmSync(base, { recursive: true, force: true }); } catch (e) { log(`note  temp folder ${path.basename(base)} left behind: ${e.code || e.message}`); }
    }
  }
  log(`self-test: ${pass} passed, ${fail} failed`);
  return fail === 0;
}

// ---------- the command ----------
const USAGE = 'usage: node tests/hygiene/no-remote.mjs [--root <dir>] | --self-test';
export function parseArgs(args) {
  const o = { selfTest: false, root: REPO_ROOT, help: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--self-test') o.selfTest = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--root') { const v = args[++i]; if (!v) return { error: '--root needs a folder' }; o.root = path.resolve(v); } else if (a.startsWith('--root=')) o.root = path.resolve(a.slice(7));
    else return { error: `unknown argument ${a}` };
  }
  return o;
}
function main(argv) {
  const o = parseArgs(argv);
  if (o.error) { console.error(`no-remote: ${o.error}\n${USAGE}`); return EXIT.usage; }
  if (o.help) { console.log(USAGE); return EXIT.clean; }
  if (o.selfTest) return selfTest() ? EXIT.clean : EXIT.findings;
  const problems = allowanceProblems(ALLOWANCES);
  if (problems.length) { console.error(`no-remote: the allowance list is broken: ${problems.join('; ')}`); return EXIT.usage; }
  let isDir = false;
  try { isDir = fs.statSync(o.root).isDirectory(); } catch {}
  if (!isDir) { console.error('no-remote: the root is not a folder'); return EXIT.usage; }
  const r = scanTree(o.root);
  if (!r.files.length) { console.error('no-remote: no file in scope under the root; is the root right?'); return EXIT.usage; }
  for (const i of r.infos) console.log(formatInfo(i));
  for (const n of r.notes) console.log(formatNote(n));
  for (const f of r.findings) console.log(formatFinding(f));
  console.log(`no-remote: ${r.findings.length ? 'FAIL' : 'PASS'} - ${r.findings.length} finding(s) in ${r.files.length} file(s); ${r.infos.length} allowed site(s) printed as INFO`);
  return exitCodeFor(r.findings.length);
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
