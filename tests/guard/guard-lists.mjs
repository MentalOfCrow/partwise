#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/guard/guard-lists.mjs: the generic guard lists (config/guard-lists.json, tools/lib/guard-lists.mjs).
// It checks that the lists load on by default with no config; that billingTable passes the rules compileTable in
// tools/lib/guard.mjs applies (copied below: this test never imports guard.mjs); that probes joined from pieces
// match and plain safe strings do not; that the three files hold no address, no joined billing domain or path, no
// money or outward command line and no key shape; that the local overlay only adds rules, throws when malformed and
// cannot drop or turn off a default; and that git keeps the overlay untracked and ignored.
// Output names rule ids only, never a joined address, command or token. Scratch folders live under the OS temp
// folder and are removed at the end; nothing is written into the repo. Exit 0 only with no FAIL (WAIT is neither).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadGuardLists, buildGuardLists, billingTable, outwardRules, secretShapes, commandMatcher,
  OVERLAY_NAME, DEFAULTS_NAME, CONFIG_DIR,
} from '../../tools/lib/guard-lists.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OWNED = ['config/guard-lists.json', 'tools/lib/guard-lists.mjs', 'tests/guard/guard-lists.mjs'];
const OVERLAY_REL = `config/${OVERLAY_NAME}`;

let passed = 0;
let failed = 0;
function check(name, ok, why = '') {
  if (ok) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}${why ? `: ${why}` : ''}`); }
}
function section(name, fn) {
  try { fn(); } catch (e) { failed++; console.log(`FAIL ${name}: unexpected ${(e && (e.code || e.name)) || 'error'}`); }
}
const threw = (fn) => { try { fn(); return null; } catch (e) { return e || new Error('thrown'); } };
const listed = (bad) => [...new Set(bad)].join(', ');
const j = (...parts) => parts.join('');
// a command line from words; a word given as a list is joined from its pieces first
const line = (...words) => words.map((w) => (Array.isArray(w) ? w.join('') : w)).join(' ');

// ---- made-up values, joined at run time ----
const LETTERS = j('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '2345678');
const fill = (n, seed = 1) => { let s = ''; for (let i = 0; i < n; i++) s += LETTERS[(i * 5 + seed * 11) % LETTERS.length]; return s; };
const UPPER = j('ABCDEFGHJKLMNPQRSTUVWXYZ', '234567');
const upper = (n) => { let s = ''; for (let i = 0; i < n; i++) s += UPPER[(i * 7 + 3) % UPPER.length]; return s; };
const HEX = j('0123', '4567', '89ab', 'cdef');
const hex = (n) => { let s = ''; for (let i = 0; i < n; i++) s += HEX[(i * 3 + 5) % HEX.length]; return s; };

const WEB = j('ht', 'tps', ':/', '/');
const H = {
  app: j('cla', 'ude', '.', 'ai'),
  console: j('con', 'sole.', 'anth', 'ropic', '.', 'com'),
  platform: j('plat', 'form.', 'cla', 'ude', '.', 'com'),
  docs: j('do', 'cs.', 'anth', 'ropic', '.', 'com'),
  cards: j('dash', 'board.', 'str', 'ipe', '.', 'com'),
  wallet: j('w', 'ww.', 'pay', 'pal', '.', 'com'),
  plain: j('exam', 'ple', '.', 'com'),
  shop: j('sh', 'op.', 'exam', 'ple', '.', 'org'),
};
const link = (host, ...parts) => WEB + host + '/' + parts.join('/');
const ZQ_HOOK = link(j('hooks.', 'zq', '.invalid'), 'zq');

const BILLING_PROBES = [
  ['billing-agent-app', link(H.app, j('sett', 'ings'), j('bil', 'ling'))],
  ['billing-agent-app', link(H.app.toUpperCase(), j('up', 'grade'))],
  ['billing-agent-console', link(H.console, j('sett', 'ings'), j('pl', 'ans'))],
  ['billing-agent-platform', link(H.platform, j('sett', 'ings'), j('lim', 'its'))],
  ['billing-stripe', link(H.cards, j('pay', 'ments'))],
  ['billing-paypal', link(H.wallet, j('my', 'account'))],
];
const SAFE_LINKS = [
  ['a docs page', link(H.docs, 'en', 'docs', 'intro')],
  ['the chat app home', link(H.app, 'new')],
  ['a docs page about the billing word', link(H.app, j('bil', 'ling-faq'))],
  ['a billing word on an unlisted site', link(H.plain, j('bil', 'ling'))],
];

const MONEY_PROBES = [
  ['money-aws-purchase', line(['a', 'ws'], 'ec2', ['pur', 'chase-reserved-instances-offering'], '--instance-count', '1')],
  ['money-gcloud-billing-link', line(['gc', 'loud'], 'beta', ['bil', 'ling'], 'projects', ['li', 'nk'], 'demo-project')],
  ['money-gcloud-domain-register', line(['gc', 'loud'], ['dom', 'ains'], 'registrations', ['reg', 'ister'], H.plain)],
  ['money-az-reservation-purchase', line(['a', 'z'], ['reserv', 'ations'], 'reservation-order', ['pur', 'chase'])],
  ['money-az-domain-create', line(['a', 'z'], 'appservice', ['dom', 'ain'], ['cre', 'ate'])],
  ['money-vercel-domain-buy', line(['np', 'x'], ['ver', 'cel'], ['dom', 'ains'], ['b', 'uy'], H.plain)],
  ['money-heroku-paid-plan', line(['her', 'oku'], ['addons:', 'create'], 'some-addon')],
  ['money-stripe-charge', line(['str', 'ipe'], ['char', 'ges'], ['cre', 'ate'], '--amount', '100')],
];
const OUTWARD_PROBES = [
  ['outward-git-push', line(['gi', 't'], ['pu', 'sh'], 'origin', 'main')],
  ['outward-git-push', line(['gi', 't'], '-C', 'repo', ['pu', 'sh'], '--tags')],
  ['outward-git-push', j('cd repo && ', 'GI', 'T.EXE ', 'PU', 'SH')],
  ['outward-git-push', j('cmd /c "', 'gi', 't ', 'pu', 'sh"')],
  // line continuations: backslash, a word split across lines, backtick and caret
  ['outward-git-push', j('gi', 't \\\n  ', 'pu', 'sh origin main')],
  ['outward-git-push', j('gi', 't pu\\\r\n', 'sh')],
  ['outward-git-push', j('gi', 't `\r\n  ', 'pu', 'sh')],
  ['outward-git-push', j('gi', 't ^\r\n  ', 'pu', 'sh')],
  // shell keywords before the command
  ['outward-git-push', j('for r in a b; do ', 'gi', 't -C $r ', 'pu', 'sh; done')],
  ['outward-docker-push', j('if true; then ', 'doc', 'ker ', 'pu', 'sh app:1; fi')],
  ['outward-npm-publish', line(['np', 'm'], ['pub', 'lish'], '--access', 'public')],
  ['outward-twine-upload', line(['pyth', 'on'], '-m', ['twi', 'ne'], ['up', 'load'], 'dist')],
  ['outward-docker-push', line(['doc', 'ker'], 'image', ['pu', 'sh'], 'app:1')],
  ['outward-vercel-deploy', line(['np', 'x'], ['ver', 'cel'])],
  ['outward-vercel-deploy', line(['ver', 'cel'], ['--pr', 'od'])],
  // a runner that names the package first: the bare command is the later word with the same name
  ['outward-vercel-deploy', line(['np', 'x'], '-p', ['ver', 'cel'], ['ver', 'cel'])],
  ['outward-gh-release', line(['g', 'h'], ['rel', 'ease'], ['cre', 'ate'], 'v1.0.0')],
  ['outward-gh-api-write', line(['g', 'h'], 'api', 'repos', '-X', ['PO', 'ST'])],
  ['outward-terraform-apply', line(['terra', 'form'], ['app', 'ly'], '-auto-approve')],
  ['outward-sendmail', j('send', 'mail')],
  // the webhook post: a write method, a body, a form or an upload, through curl, wget and the PowerShell web
  // commands and their aliases (ZQ_HOOK is a made-up address)
  ['outward-curl-post', line(['cu', 'rl'], '-s', '-X', ['PO', 'ST'], '-H', 'Content-Type:application/json', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-', 'd@', 'zq.json'), ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('--', 'data-raw'), 'zq', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('--', 'json'), 'zq', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-', 'F'), 'file=@zq.txt', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-', 'T'), 'zq.txt', ZQ_HOOK)],
  ['outward-curl-post', line(['CU', 'RL.EXE'], j('--request=', 'PUT'), ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], '-Method', ['Po', 'st'], '-Body', '$b', '-Uri', ZQ_HOOK)],
  ['outward-curl-post', j('echo zq && ', 'cu', 'rl -X ', 'DEL', 'ETE ', ZQ_HOOK)],
  ['outward-wget-post', line(['wg', 'et'], j('--post-', 'data=a=1'), ZQ_HOOK)],
  ['outward-wget-post', line(['wg', 'et'], j('--method=', 'POST'), j('--body-', 'file=zq.json'), ZQ_HOOK)],
  ['outward-invoke-webrequest-post', line(['Invoke-Web', 'Request'], '-Uri', ZQ_HOOK, '-Method', ['PO', 'ST'], '-Body', '$b')],
  ['outward-invoke-webrequest-post', line(['Invoke-Web', 'Request'], ZQ_HOOK, j('-Method:', 'Patch'))],
  ['outward-iwr-post', line(['iw', 'r'], ZQ_HOOK, '-Body', '$b')],
  ['outward-invoke-restmethod-post', line(['Invoke-Rest', 'Method'], '-Uri', ZQ_HOOK, '-Form', '$f')],
  ['outward-irm-post', line(['ir', 'm'], ZQ_HOOK, '-InFile', 'zq.txt')],
  // a cluster of short options read letter by letter, case kept, the value glued on or in the next word
  ['outward-curl-post', line(['cu', 'rl'], j('-s', 'd'), '@zq.json', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-s', 'd@', 'zq.json'), ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-sX', 'POST'), ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-s', 'F'), 'f=@zq.json', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-s', 'T'), 'zq.json', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-fsSL', 'd'), '@zq.json', ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-sSX', 'put'), ZQ_HOOK)],
  ['outward-curl-post', line(['cu', 'rl'], j('-sLX'), ['DEL', 'ETE'], ZQ_HOOK)],
  ['outward-curl-post', line(['CU', 'RL.EXE'], j('-v', 'T'), 'zq.txt', ZQ_HOOK)],
  // the PowerShell method by number (Post 3, Put 4, Delete 5, Patch 9) or by enum name, bare, cast or in a ( ) group
  ['outward-invoke-restmethod-post', line(['Invoke-Rest', 'Method'], '-Uri', ZQ_HOOK, '-Method', '3', '-Body', 'zq')],
  ['outward-invoke-restmethod-post', line(['Invoke-Rest', 'Method'], '-Uri', ZQ_HOOK, '-Method', j('([Microsoft.PowerShell.Commands.', 'WebRequest', 'Method]::', 'Post)'))],
  ['outward-invoke-webrequest-post', line(['Invoke-Web', 'Request'], ZQ_HOOK, '-Method', j('[WebRequest', 'Method]::', 'Put'))],
  ['outward-invoke-webrequest-post', line(['Invoke-Web', 'Request'], ZQ_HOOK, j('-Method:', '9'))],
  ['outward-iwr-post', line(['iw', 'r'], ZQ_HOOK, '-Method', '(5)')],
  ['outward-iwr-post', line(['iw', 'r'], ZQ_HOOK, '-Method', j('( [WebRequest', 'Method] 4 )'))],
  ['outward-irm-post', line(['ir', 'm'], ZQ_HOOK, '-Method', '0x3')],
  ['outward-irm-post', line(['ir', 'm'], ZQ_HOOK, j('-Method:', '([WebRequest', 'Method]', '4)'))],
  ['outward-irm-post', line(['ir', 'm'], ZQ_HOOK, '-Method:', j('[WebRequest', 'Method]::', 'Delete'))],
  ['outward-curl-post', line(['cu', 'rl'], '-Uri', ZQ_HOOK, '-Method', '3')],
  ['outward-wget-post', line(['wg', 'et'], '-Uri', ZQ_HOOK, '-Method', j('([WebRequest', 'Method]::', 'Patch)'))],
  // httpie and xh: a write method, or a data item (=, :=, @, =@, :=@), a raw body or a body read from a file
  ['outward-http-post', line(['ht', 'tp'], ['PO', 'ST'], ZQ_HOOK, 't=zq')],
  ['outward-http-post', line(['ht', 'tp'], ZQ_HOOK, 't=zq')],
  ['outward-http-post', line(['ht', 'tp'], '--form', ZQ_HOOK, 'f@zq.json')],
  ['outward-http-post', line(['ht', 'tp'], ZQ_HOOK, j('n:', '=1'))],
  ['outward-http-post', line(['ht', 'tp'], ZQ_HOOK, '<', 'zq.json')],
  ['outward-http-post', line(['ht', 'tp'], ZQ_HOOK, j('--r', 'aw=zq'))],
  ['outward-https-post', line(['ht', 'tps'], ['PU', 'T'], ZQ_HOOK)],
  ['outward-https-post', line(['ht', 'tps'], ZQ_HOOK, j('t=', '@zq.txt'))],
  ['outward-xh-post', line(['x', 'h'], ['po', 'st'], ZQ_HOOK, 't=zq')],
  ['outward-xh-post', line(['x', 'h'], ZQ_HOOK, '--raw', 'zq')],
  ['outward-xhs-post', line(['x', 'hs'], ZQ_HOOK, j('j:', '=@zq.json'))],
  ['outward-xhs-post', line(['x', 'hs'], ['pat', 'ch'], ZQ_HOOK)],
];
const SAFE_COMMANDS = [
  'git status', 'git log --oneline -5', 'git commit -m "docs: fix a typo"', 'npm test', 'npm run build',
  'docker build -t app .', 'terraform plan', 'gh pr view 12', 'vercel dev', 'kubectl get pods', 'aws s3 ls',
  'gcloud config list', 'stripe listen', 'az account show', 'heroku logs --tail',
  // a keyword keeps the next word as the command, so a printed push is no push; a continuation alone is no command
  j('for f in a; do echo ', 'gi', 't ', 'pu', 'sh; done'), 'if true; then echo ok; fi', 'echo a \\\n  b',
  // reads stay allowed, and so do the long forms the webhook row's about names
  line(['cu', 'rl'], '-s', '-o', 'zq.txt', ZQ_HOOK), line(['cu', 'rl'], '--fail', '--dump-header', 'zq.txt', ZQ_HOOK),
  line(['cu', 'rl'], '-fsSL', ZQ_HOOK, '-o', 'zq.sh'), line(['cu', 'rl'], '-I', ZQ_HOOK), line(['cu', 'rl'], '-X', 'GET', ZQ_HOOK),
  line(['wg', 'et'], '-q', ZQ_HOOK), line(['Invoke-Web', 'Request'], '-Uri', ZQ_HOOK, '-OutFile', 'zq.txt'),
  line(['ir', 'm'], ZQ_HOOK), line(['iw', 'r'], '-UseBasicParsing', ZQ_HOOK),
  // reads in the new shapes stay allowed: clusters with no send letter (case kept, so -D and -f are no
  // -d or -F), the method Get by name or number, a number for another parameter, and httpie or xh with no data item
  line(['cu', 'rl'], '-sS', ZQ_HOOK), line(['cu', 'rl'], '-sL', '-o', 'src/zq.txt', ZQ_HOOK), line(['cu', 'rl'], '-sSfLo', 'zq.txt', ZQ_HOOK),
  line(['cu', 'rl'], '-sSX', 'GET', ZQ_HOOK), line(['cu', 'rl'], '-sD', 'zq.txt', ZQ_HOOK), line(['cu', 'rl'], '-m5', '-sS', ZQ_HOOK),
  line(['Invoke-Rest', 'Method'], '-Uri', ZQ_HOOK, '-Method', 'Get'), line(['Invoke-Rest', 'Method'], ZQ_HOOK, '-Method', '1'),
  line(['ir', 'm'], ZQ_HOOK, '-Method', j('([WebRequest', 'Method]::', 'Get)')), line(['iw', 'r'], ZQ_HOOK, '-TimeoutSec', '3'),
  line(['ht', 'tp'], 'GET', ZQ_HOOK), line(['ht', 'tp'], ZQ_HOOK, 'Accept:application/json', 'q==zq'), line(['ht', 'tps'], '--download', ZQ_HOOK),
  line(['x', 'h'], ZQ_HOOK, '-d', '-o', 'zq.bin'), line(['x', 'hs'], j(ZQ_HOOK, '?a=1')),
];

const SECRET_PROBES = [
  ['secret-private-key-block', j('-----BEG', 'IN OPENSSH PRIV', 'ATE KEY-----')],
  ['secret-github-token', j('g', 'hp_', fill(36))],
  ['secret-github-fine-grained', j('git', 'hub_p', 'at_', fill(22, 2), '_', fill(59, 3))],
  ['secret-gitlab-token', j('glp', 'at-', fill(20))],
  ['secret-anthropic-key', j('s', 'k-a', 'nt-', 'api03-', fill(40))],
  ['secret-openai-key', j('s', 'k-pr', 'oj-', fill(48))],
  ['secret-aws-access-key-id', j('A', 'KIA', upper(16))],
  ['secret-google-api-key', j('AI', 'za', fill(35))],
  ['secret-google-oauth-client-secret', j('GOC', 'SPX-', fill(28))],
  ['secret-google-oauth-token', j('ya', '29.', fill(40))],
  ['secret-slack-token', j('xo', 'xb-', hex(12), '-', fill(24))],
  ['secret-stripe-key', j('s', 'k_', 'li', 've_', fill(24))],
  ['secret-webhook-signing-secret', j('wh', 'sec_', fill(32))],
  ['secret-npm-token', j('n', 'pm_', fill(36))],
  ['secret-pypi-token', j('py', 'pi-', fill(60))],
  ['secret-huggingface-token', j('h', 'f_', fill(34))],
  ['secret-sendgrid-key', j('S', 'G.', fill(22), '.', fill(43, 4))],
  ['secret-jwt', j('ey', 'J', fill(16), '.', 'ey', 'J', fill(20, 2), '.', fill(24, 3))],
  ['secret-url-credentials', j(WEB, 'deploy', ':', fill(12), '@', 'host', '.example', '/x')],
  ['secret-assignment-quoted', j('api', '_k', 'ey', ' = "', fill(24), '"')],
  ['secret-assignment-env', j('DB_PASS', 'WORD', '=', fill(20))],
];
const SAFE_TEXT = [
  ['a short hex id', hex(8)],
  ['a commit hash', hex(40)],
  ['a docs sentence', 'Put the token in your env file and read it at run time.'],
  ['an env read', 'const apiKey = process.env.API_KEY;'],
  ['an empty password field', 'password: ""'],
  ['a public key header', j('-----BEG', 'IN PUBLIC KEY-----')],
  ['a short dashed name', 'sk-learn'],
];

// The reviewed default rule ids per list: a default that disappears, or one added without review, fails here.
const REVIEWED = {
  browserTools: ['tool-browser', 'tool-chrome', 'tool-playwright', 'tool-puppeteer', 'tool-selenium', 'tool-webdriver', 'tool-computer-use', 'tool-fetch'],
  words: ['word-billing', 'word-payment', 'word-checkout', 'word-subscription', 'word-plan', 'word-upgrade', 'word-usage', 'word-credits', 'word-invoice', 'word-purchase'],
  pages: ['billing-agent-app', 'billing-agent-console', 'billing-agent-platform', 'billing-stripe', 'billing-paypal'],
  money: ['money-aws-purchase', 'money-gcloud-billing-link', 'money-gcloud-domain-register', 'money-az-reservation-purchase', 'money-az-domain-create',
    'money-vercel-domain-buy', 'money-heroku-paid-plan', 'money-stripe-charge'],
  outward: ['outward-git-push', 'outward-git-send-email', 'outward-npm-publish', 'outward-pnpm-publish', 'outward-yarn-publish', 'outward-bun-publish',
    'outward-cargo-publish', 'outward-twine-upload', 'outward-uv-publish', 'outward-poetry-publish', 'outward-gem-push', 'outward-dotnet-nuget-push',
    'outward-nuget-push', 'outward-mvn-deploy', 'outward-gradle-publish', 'outward-gradlew-publish', 'outward-docker-push', 'outward-podman-push',
    'outward-helm-release', 'outward-kubectl-apply', 'outward-terraform-apply', 'outward-pulumi-up', 'outward-vercel-deploy', 'outward-netlify-deploy',
    'outward-firebase-deploy', 'outward-wrangler-deploy', 'outward-gcloud-deploy', 'outward-az-app-deploy', 'outward-az-arm-deploy', 'outward-aws-deploy',
    'outward-cdk-deploy', 'outward-serverless-deploy', 'outward-sls-deploy', 'outward-heroku-release', 'outward-gh-pages', 'outward-gh-release',
    'outward-gh-post', 'outward-gh-repo', 'outward-gh-gist', 'outward-gh-api-write', 'outward-gh-secret-set', 'outward-gh-workflow-run', 'outward-sendmail',
    'outward-curl-post', 'outward-wget-post', 'outward-invoke-webrequest-post', 'outward-iwr-post', 'outward-invoke-restmethod-post', 'outward-irm-post',
    'outward-http-post', 'outward-https-post', 'outward-xh-post', 'outward-xhs-post'],
  secrets: ['secret-private-key-block', 'secret-github-token', 'secret-github-fine-grained', 'secret-gitlab-token', 'secret-anthropic-key',
    'secret-openai-key', 'secret-aws-access-key-id', 'secret-google-api-key', 'secret-google-oauth-client-secret', 'secret-google-oauth-token',
    'secret-slack-token', 'secret-stripe-key', 'secret-webhook-signing-secret', 'secret-npm-token', 'secret-pypi-token', 'secret-huggingface-token',
    'secret-sendgrid-key', 'secret-jwt', 'secret-url-credentials', 'secret-assignment-quoted', 'secret-assignment-env'],
};

// ---- the rules compileTable in tools/lib/guard.mjs applies to a billing table, copied ----
const TABLE_DOMAIN_RE = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const TABLE_COMMAND_RE = /^[a-z0-9._-]+$/;
function compileTableRules(t) {
  const str = (v) => typeof v === 'string' && v.length > 0;
  if (!t || !Array.isArray(t.browserToolPatterns) || !t.browserToolPatterns.length || !t.browserToolPatterns.every(str)) throw new Error('billing table: browserToolPatterns');
  if (!Array.isArray(t.billing) || !t.billing.length || !Array.isArray(t.money) || !t.money.length) throw new Error('billing table: billing and money rows');
  const byDomain = new Map();
  for (const r of t.billing) {
    if (!r || !str(r.id) || !TABLE_DOMAIN_RE.test(r.domain || '') || !str(r.host) || !str(r.path) || (r.notPath !== undefined && !str(r.notPath))) throw new Error(`billing table: billing row ${r && r.id}`);
    if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
    byDomain.get(r.domain).push({ id: r.id, host: new RegExp(r.host, 'i'), path: new RegExp(r.path, 'i'), notPath: r.notPath ? new RegExp(r.notPath, 'i') : null });
  }
  for (const r of t.money) {
    if (!r || !str(r.id) || !TABLE_COMMAND_RE.test(r.command || '') || !Array.isArray(r.args) || !r.args.length || !r.args.every((g) => Array.isArray(g) && g.length > 0 && g.every(str))) throw new Error(`billing table: money row ${r && r.id}`);
  }
  return { byDomain };
}
// a plain link against the compiled table: the host's last two labels pick the rows, then host, path and notPath
function billingHit(compiled, address) {
  let u;
  try { u = new URL(address.toLowerCase()); } catch { return null; }
  const host = u.hostname.replace(/\.$/, '');
  const key = host.split('.').slice(-2).join('.');
  const rest = `${u.pathname || '/'}${u.search}${u.hash}`;
  for (const row of compiled.byDomain.get(key) || []) if (row.host.test(host) && row.path.test(rest) && !(row.notPath && row.notPath.test(rest))) return row.id;
  return null;
}

// ---- helpers over loaded lists ----
const isLocal = (id) => id.startsWith('local-');
function defaultsOf(lists) {
  const keep = (rows) => rows.filter((r) => !isLocal(r.id));
  return {
    billing: { browserTools: keep(lists.billing.browserTools), words: keep(lists.billing.words), pages: keep(lists.billing.pages) },
    money: keep(lists.money), outward: keep(lists.outward), secrets: keep(lists.secrets),
  };
}
const snap = (l) => JSON.stringify({
  tools: l.billing.browserTools,
  words: l.billing.words,
  pages: l.billing.pages.map((p) => ({ id: p.id, domain: p.domain, host: p.host, path: p.path, notPath: p.notPath || null })),
  money: l.money,
  outward: l.outward,
  secrets: l.secrets.map((s) => ({ id: s.id, source: s.re.source, flags: s.re.flags })),
});
const allIds = (l) => [...l.billing.browserTools, ...l.billing.words, ...l.billing.pages, ...l.money, ...l.outward, ...l.secrets].map((r) => r.id);
function canonicalLine(rule) {
  const canon = (w) => (w === '*' ? 'x' : w.replace(/^\*/, 'x').replace(/\*$/, 'x'));
  return [rule.command, ...rule.args.map((g) => canon(g[0]))].join(' ');
}
// a link to a page row of the defaults file: its first host entry, and a path its paths rule takes
function canonicalLink(row, word) {
  const domain = row.domain.join('.');
  const first = row.sub[0];
  const host = first === '' ? domain : first === '*' ? `x.${domain}` : `${[].concat(first).join('.')}.${domain}`;
  const part = row.paths === 'any' ? 'x' : row.paths === 'words' ? word : row.paths[0].join('/');
  return link(host, part);
}
const readDefaults = () => JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, DEFAULTS_NAME), 'utf8'));

function git(args) {
  return spawnSync('git', ['--no-optional-locks', '-C', ROOT, ...args], { encoding: 'utf8', windowsHide: true });
}
const STATUS_ARGS = ['status', '--porcelain=v1', '--untracked-files=normal', '--ignored'];
const statusBefore = git(STATUS_ARGS);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-lists-'));
let folders = 0;
function scratch(overlay) {
  const d = path.join(TMP, `c${++folders}`);
  fs.mkdirSync(d);
  if (overlay !== undefined) fs.writeFileSync(path.join(d, OVERLAY_NAME), typeof overlay === 'string' ? overlay : JSON.stringify(overlay, null, 2));
  return d;
}

let base = null;
try {
  // ---- 1. on by default ----
  section('lists load with no config', () => {
    const empty = scratch();
    base = loadGuardLists({ configDir: empty });
    const counts = {
      browserTools: base.billing.browserTools.length, words: base.billing.words.length, pages: base.billing.pages.length,
      money: base.money.length, outward: base.outward.length, secrets: base.secrets.length,
    };
    const off = Object.entries(counts).filter(([, n]) => n < 1).map(([k]) => k);
    check(`lists load with no config, every list on (billing pages ${counts.pages}, browser tools ${counts.browserTools}, words ${counts.words}; money ${counts.money}; outward ${counts.outward}; secrets ${counts.secrets})`, !off.length, `empty: ${off.join(', ')}`);
    check('no overlay is read from an empty config folder', base.overlay.loaded === false && base.overlay.added === 0);
    const missing = loadGuardLists({ configDir: path.join(empty, 'not-there') });
    check('a config folder that does not exist still loads the defaults', snap(missing) === snap(base) && !missing.overlay.loaded);
    const repo = loadGuardLists();
    check('the repo config folder loads with the default arguments', repo.money.length >= 1 && repo.outward.length >= 1 && repo.secrets.length >= 1 && repo.billing.pages.length >= 1);
    check('the overlay path ends with the overlay name', path.basename(base.overlay.path) === OVERLAY_NAME);
    check('a configDir that is not a path throws', threw(() => loadGuardLists({ configDir: 42 }))?.code === 'GUARD_LISTS_INVALID');
    check('the loaded lists are read-only', Object.isFrozen(base.outward) && Object.isFrozen(base.outward[0]) && !!threw(() => base.money.push({})));
    check('every default id is unique and none starts with local-', new Set(allIds(base)).size === allIds(base).length && !allIds(base).some(isLocal));
    const got = {
      browserTools: base.billing.browserTools, words: base.billing.words, pages: base.billing.pages,
      money: base.money, outward: base.outward, secrets: base.secrets,
    };
    for (const [list, ids] of Object.entries(REVIEWED)) {
      const have = got[list].map((r) => r.id);
      const gone = ids.filter((id) => !have.includes(id));
      const unknown = have.filter((id) => !ids.includes(id));
      check(`the default ${list} ids are the reviewed set (${ids.length})`, !gone.length && !unknown.length, [gone.length ? `missing ${listed(gone)}` : '', unknown.length ? `not reviewed ${listed(unknown)}` : ''].filter(Boolean).join('; '));
    }
  });

  // ---- 2. the billing table ----
  section('billing table', () => {
    const table = billingTable(base);
    const e = threw(() => compileTableRules(table));
    check('billingTable passes the compileTable rules', !e, e && e.message);
    check('billingTable has exactly the keys browserToolPatterns, billing and money', JSON.stringify(Object.keys(table)) === JSON.stringify(['browserToolPatterns', 'billing', 'money']));
    const rowKeys = table.billing.every((r) => Object.keys(r).every((k) => ['id', 'domain', 'host', 'path', 'notPath'].includes(k)))
      && table.money.every((r) => JSON.stringify(Object.keys(r)) === JSON.stringify(['id', 'command', 'args']));
    check('billing and money rows carry only the table fields', rowKeys);
    check('billingTable is plain data', JSON.stringify(JSON.parse(JSON.stringify(table))) === JSON.stringify(table));
    check('billingTable lists every page and money rule', table.billing.length === base.billing.pages.length && table.money.length === base.money.length);
  });

  // ---- 3. probes ----
  section('billing probes', () => {
    const compiled = compileTableRules(billingTable(base));
    for (const [id, address] of BILLING_PROBES) check(`billing probe hits ${id}`, billingHit(compiled, address) === id);
    for (const [label, address] of SAFE_LINKS) check(`billing table passes ${label}`, billingHit(compiled, address) === null);
    const word = base.billing.words[0].forms[0];
    const missed = readDefaults().billing.pages.filter((row) => billingHit(compiled, canonicalLink(row, word)) !== row.id).map((row) => row.id);
    check('every billing page matches its own canonical link', !missed.length, listed(missed));
    const re = base.billing.wordRe;
    check('the any-site word pattern finds a billing word part', re.test(j('/sett', 'ings/', 'bil', 'ling')) && re.test(j('/x?tab=', 'in', 'voices')));
    check('the any-site word pattern passes docs paths', !re.test('/en/docs/intro') && !re.test(j('/', 'bil', 'ling-faq')));
  });

  section('money and outward probes', () => {
    const money = commandMatcher(billingTable(base).money);
    const outward = commandMatcher(outwardRules(base));
    for (const [id, text] of MONEY_PROBES) check(`money probe hits ${id}`, money(text)?.id === id);
    for (const [id, text] of OUTWARD_PROBES) check(`outward probe hits ${id}`, outward(text)?.id === id);
    const coveredMoney = new Set(MONEY_PROBES.map(([id]) => id));
    const noProbe = base.money.filter((r) => !coveredMoney.has(r.id)).map((r) => r.id);
    check('every money rule has a pieced probe', !noProbe.length, listed(noProbe));
    const loud = SAFE_COMMANDS.filter((t) => money(t) || outward(t));
    check(`no rule hits ${SAFE_COMMANDS.length} safe commands`, !loud.length, `${loud.length} hit`);
    const deadMoney = base.money.filter((r) => money(canonicalLine(r))?.id !== r.id).map((r) => r.id);
    const deadOutward = base.outward.filter((r) => outward(canonicalLine(r))?.id !== r.id).map((r) => r.id);
    check('every money and outward rule matches its own canonical command', !deadMoney.length && !deadOutward.length, listed([...deadMoney, ...deadOutward]));
    const alone = base.outward.filter((r) => r.alone);
    check('alone rules match the bare command', alone.length > 0 && alone.every((r) => outward(r.command)?.id === r.id));
    // the row fields that read a word in another form reach the matcher's rules
    const rules = outwardRules(base);
    const curlRule = rules.find((r) => r.id === 'outward-curl-post');
    check('outwardRules copies short ({ values, sends }) and items', !!curlRule && typeof curlRule.short?.values === 'string' && typeof curlRule.short?.sends === 'string'
      && rules.filter((r) => r.items === true).length === 4 && rules.every((r) => (r.items === undefined || r.items === true) && (r.short === undefined || Object.keys(r.short).join() === 'values,sends')));
    check('outwardRules gives plain data', JSON.stringify(JSON.parse(JSON.stringify(rules))) === JSON.stringify(rules));
    check('commandMatcher refuses a malformed short field', !!threw(() => commandMatcher([{ id: 'x', command: 'zqget', args: [['-u']], short: 'U' }])));
  });

  section('secret probes', () => {
    const shapes = secretShapes(base);
    check('secretShapes gives an id and a stateless pattern per shape', shapes.length === base.secrets.length && shapes.every((s) => typeof s.id === 'string' && s.re instanceof RegExp && !/[gy]/.test(s.re.flags)));
    const byId = new Map(shapes.map((s) => [s.id, s]));
    for (const [id, text] of SECRET_PROBES) check(`secret probe hits ${id}`, !!byId.get(id) && byId.get(id).re.test(text));
    const covered = new Set(SECRET_PROBES.map(([id]) => id));
    const noProbe = shapes.filter((s) => !covered.has(s.id)).map((s) => s.id);
    check('every secret shape has a pieced probe', !noProbe.length, listed(noProbe));
    for (const [label, text] of SAFE_TEXT) {
      const hits = shapes.filter((s) => s.re.test(text)).map((s) => s.id);
      check(`no shape hits ${label}`, !hits.length, listed(hits));
    }
  });

  // ---- 4. self-scan of the three files ----
  section('self-scan', () => {
    const domains = base.billing.pages.map((p) => p.domain);
    const more = readDefaults().billing.pages.flatMap((p) => p.moreWords || []);
    const forms = [...base.billing.words.flatMap((w) => w.forms), ...more];
    const matchers = [commandMatcher(base.money), commandMatcher(base.outward)];
    const shapes = secretShapes(base);
    const ADDRESS_RE = /[a-z][a-z0-9+.-]{0,15}:\/\//i;
    const WWW = j('ww', 'w.');
    const DASH_RE = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
    for (const rel of OWNED) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const lower = text.toLowerCase();
      const bad = [];
      if (ADDRESS_RE.test(text) || lower.includes(WWW)) bad.push('an address');
      if (domains.some((d) => lower.includes(d))) bad.push('a listed billing domain');
      if (forms.some((f) => lower.includes(`/${f}`))) bad.push('a billing path');
      for (const m of matchers) { const hit = m(text, { loose: true }); if (hit) bad.push(`a command line (${hit.id})`); }
      for (const s of shapes) if (s.re.test(text)) bad.push(`a key shape (${s.id})`);
      if (DASH_RE.test(text)) bad.push('an em or en dash');
      check(`self-scan ${rel}: no address, billing domain or path, command line, key shape or long dash`, !bad.length, listed(bad));
    }
  });

  // ---- 5. the overlay ----
  section('overlay adds', () => {
    const one = scratch({ outward: [{ id: 'local-make-release', command: 'make', args: [[j('rel', 'ease')]] }] });
    const l1 = loadGuardLists({ configDir: one });
    check('an overlay adds one rule', l1.overlay.loaded && l1.overlay.added === 1 && l1.outward.length === base.outward.length + 1 && l1.outward[l1.outward.length - 1].id === 'local-make-release');
    check('the added rule matches its command', commandMatcher(outwardRules(l1))(line('make', ['rel', 'ease']))?.id === 'local-make-release');
    check('the defaults are unchanged beside the added rule', snap(defaultsOf(l1)) === snap(base));
    const skipped = loadGuardLists({ configDir: one, overlay: false });
    check('overlay: false skips the overlay', !skipped.overlay.loaded && snap(skipped) === snap(base));

    const every = scratch({
      billing: {
        browserTools: [{ id: 'local-tool', word: 'kiosk' }],
        words: [{ id: 'local-word', forms: ['donate'] }],
        pages: [{ id: 'local-page', domain: ['example', 'org'], sub: ['shop'], paths: [['cart']], notPaths: [['cart', 'help']] }],
      },
      money: [{ id: 'local-money', command: 'shopctl', args: [['buy']] }],
      outward: [{ id: 'local-outward', command: 'make', args: [['ship']] }],
      secrets: [{ id: 'local-secret', re: ['zq', 'tok_[a-z0-9]{12}'] }],
    });
    const l6 = loadGuardLists({ configDir: every });
    check('an overlay adds a rule to every list', l6.overlay.added === 6 && allIds(base).every((id) => allIds(l6).includes(id)));
    const table = billingTable(l6);
    const e = threw(() => compileTableRules(table));
    check('billingTable with overlay rows passes the compileTable rules', !e, e && e.message);
    const compiled = compileTableRules(table);
    check('an overlay page hits and its notPath holds', billingHit(compiled, link(H.shop, 'cart')) === 'local-page' && billingHit(compiled, link(H.shop, 'cart', 'help')) === null);
    check('an overlay word widens the word pages', billingHit(compiled, link(H.app, 'donate')) === 'billing-agent-app');
    check('the default billing probes still hit with the overlay', BILLING_PROBES.every(([id, address]) => billingHit(compiled, address) === id));
    check('an overlay browser tool joins the table', table.browserToolPatterns.includes('kiosk'));
    check('an overlay money rule matches', commandMatcher(table.money)(line('shopctl', 'buy', 'x'))?.id === 'local-money');
    check('an overlay secret shape matches', secretShapes(l6).some((s) => s.id === 'local-secret' && s.re.test(j('zq', 'tok_', hex(12)))));

    // an overlay outward row may read clusters (short) and request items (items) too
    const shortRow = loadGuardLists({ configDir: scratch({ outward: [{ id: 'local-zq-short', command: 'zqget', args: [['-u']], short: { values: 'o', sends: 'U' } }] }) });
    const ms = commandMatcher(outwardRules(shortRow));
    check('an overlay row with short reads a cluster, case kept', ms(line('zqget', '-sU', 'x'))?.id === 'local-zq-short' && ms(line('zqget', '-su', 'x')) === null && ms(line('zqget', '-oU', 'x')) === null);
    const itemRow = loadGuardLists({ configDir: scratch({ outward: [{ id: 'local-zq-items', command: 'zqget', args: [['=']], items: true }] }) });
    const mi = commandMatcher(outwardRules(itemRow));
    check('an overlay row with items reads a request item, never an address', mi(line('zqget', 'a=b'))?.id === 'local-zq-items' && mi(line('zqget', j('zq.invalid', '/a=b'))) === null && mi(line('zqget', '-a=b')) === null);
    check('the defaults are unchanged beside rows with short or items', snap(defaultsOf(shortRow)) === snap(base) && snap(defaultsOf(itemRow)) === snap(base));
  });

  section('overlay fails closed', () => {
    const MALFORMED = [
      ['not JSON', '{ "money": [ '],
      ['an empty file', ''],
      ['a JSON null', 'null'],
      ['a list at the top', '[]'],
      ['a section of the wrong type', { money: {} }],
      ['an unknown top-level key', { extras: [] }],
      ['an unknown rule key', { money: [{ id: 'local-m', command: 'shopctl', args: [['buy']], price: 5 }] }],
      ['a pattern that does not compile', { secrets: [{ id: 'local-s', re: '(zq' }] }],
      ['a pattern that matches an empty string', { secrets: [{ id: 'local-s', re: '(?:zq)*' }] }],
      ['a stateful flag', { secrets: [{ id: 'local-s', re: 'zqx', flags: 'g' }] }],
      ['an id without the local- prefix', { outward: [{ id: 'mine', command: 'make', args: [['ship']] }] }],
      ['an id used twice', { outward: [{ id: 'local-a', command: 'make', args: [['ship']] }, { id: 'local-a', command: 'make', args: [['go']] }] }],
      ['an upper-case argument word', { outward: [{ id: 'local-u', command: 'make', args: [['Ship']] }] }],
      ['an empty argument list', { money: [{ id: 'local-e', command: 'shopctl', args: [] }] }],
      ['a money command that is a runner', { money: [{ id: 'local-r', command: 'npx', args: [['x']] }] }],
      ['a three-label domain', { billing: { pages: [{ id: 'local-p', domain: ['a', 'b', 'c'], sub: [''], paths: 'any' }] } }],
      ['a page with no host label', { billing: { pages: [{ id: 'local-p', domain: ['example', 'org'], sub: [], paths: 'any' }] } }],
      ['a wrong version', { version: 2 }],
      // the row fields short and items
      ['a short field on a money row', { money: [{ id: 'local-m', command: 'shopctl', args: [['buy']], short: { values: 'X', sends: 'd' } }] }],
      ['an items flag on a money row', { money: [{ id: 'local-m', command: 'shopctl', args: [['buy']], items: true }] }],
      ['a short field that is not an object', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], short: 'Xd' }] }],
      ['a short field with an unknown key', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], short: { values: 'X', sends: 'd', more: 'y' } }] }],
      ['a short field with a space', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], short: { values: 'X Y', sends: 'd' } }] }],
      ['a short field with no letter', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], short: { values: '', sends: '' } }] }],
      ['a short field missing sends', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], short: { values: 'X' } }] }],
      ['an items flag that is not true', { outward: [{ id: 'local-o', command: 'zqget', args: [['up']], items: 'yes' }] }],
    ];
    for (const [label, value] of MALFORMED) {
      const e = threw(() => loadGuardLists({ configDir: scratch(value) }));
      check(`a malformed overlay throws: ${label}`, !!e && e.code === 'GUARD_LISTS_INVALID' && e.message.includes(OVERLAY_NAME));
    }
    const quiet = threw(() => loadGuardLists({ configDir: scratch('{ "secrets": [ { "re": "(zq-quoted') }));
    check('the error names the file but quotes none of it', !!quiet && quiet.message.includes(OVERLAY_NAME) && !quiet.message.includes('zq-quoted') && !quiet.message.includes('"secrets"'));
    const folder = scratch();
    fs.mkdirSync(path.join(folder, OVERLAY_NAME));
    check('an overlay that is a folder throws', threw(() => loadGuardLists({ configDir: folder }))?.code === 'GUARD_LISTS_INVALID');
  });

  section('overlay cannot drop or turn off a default', () => {
    const DROPS = [
      ['a disable list', { disable: ['outward-git-push'] }],
      ['an off flag on a default id', { outward: [{ id: 'outward-git-push', off: true }] }],
      ['a default id with weaker args', { outward: [{ id: 'outward-git-push', command: 'git', args: [['no-such-word']] }] }],
      ['a default page id reused', { billing: { pages: [{ id: 'billing-stripe', domain: ['example', 'org'], sub: [''], paths: 'any' }] } }],
      ['a rule with enabled false', { secrets: [{ id: 'local-x', re: 'zqx', enabled: false }] }],
      ['empty sections', { billing: { browserTools: [], words: [], pages: [] }, money: [], outward: [], secrets: [] }],
    ];
    for (const [label, value] of DROPS) {
      let lists = null;
      const e = threw(() => { lists = loadGuardLists({ configDir: scratch(value) }); });
      const outcome = e ? (e.code === 'GUARD_LISTS_INVALID' ? 'throws' : 'throws the wrong error') : (snap(lists) === snap(base) && lists.overlay.added === 0 ? 'changes nothing' : 'changed the lists');
      check(`an overlay that tries ${label} ${outcome}`, outcome === 'throws' || outcome === 'changes nothing');
    }
  });

  section('defaults fail closed', () => {
    const raw = readDefaults();
    check('the defaults file parses as JSON', !!raw && typeof raw === 'object');
    check('buildGuardLists on the defaults equals loadGuardLists with no overlay', snap(buildGuardLists(raw)) === snap(base));
    const BROKEN = [
      ['an empty money list', (c) => { c.money = []; }],
      ['no secrets list', (c) => { delete c.secrets; }],
      ['a local- id', (c) => { c.outward[0].id = 'local-x'; }],
      ['an id used twice', (c) => { c.secrets[1].id = c.secrets[0].id; }],
      ['an off flag', (c) => { c.outward[0].off = true; }],
    ];
    for (const [label, change] of BROKEN) {
      const copy = structuredClone(raw);
      change(copy);
      check(`a broken defaults file throws: ${label}`, threw(() => buildGuardLists(copy))?.code === 'GUARD_LISTS_INVALID');
    }
  });

  // ---- 6. git keeps the overlay out ----
  section('git', () => {
    const tracked = git(['ls-files', '--', OVERLAY_REL]);
    check('git: the overlay is not tracked', !tracked.error && tracked.status === 0 && tracked.stdout.trim() === '', tracked.error ? 'git not available' : '');
    const hasHead = git(['rev-parse', '--verify', '--quiet', 'HEAD']).status === 0;
    const inHead = hasHead ? git(['ls-tree', '-r', '--name-only', 'HEAD', '--', OVERLAY_REL]) : { status: 0, stdout: '' };
    check(`git: no commit at HEAD holds the overlay${hasHead ? '' : ' (no commits yet)'}`, !inHead.error && inHead.status === 0 && inHead.stdout.trim() === '');
    if (!fs.existsSync(path.join(ROOT, '.gitignore'))) {
      console.log('WAIT git check-ignore covers the overlay: no root .gitignore on this branch yet');
    } else {
      const quiet = git(['check-ignore', '-q', '--', OVERLAY_REL]);
      const verbose = git(['check-ignore', '-v', '--', OVERLAY_REL]);
      const source = verbose.status === 0 ? verbose.stdout.split(':')[0] : '';
      const why = quiet.status !== 0 ? 'not ignored' : source !== '.gitignore' ? 'ignored, but not by the root .gitignore' : '';
      check('git check-ignore -q covers the overlay, through the root .gitignore', !why, why);
    }
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

const statusAfter = git(STATUS_ARGS);
check('nothing was written into the repo', !statusBefore.error && statusBefore.status === 0 && statusAfter.stdout === statusBefore.stdout);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
