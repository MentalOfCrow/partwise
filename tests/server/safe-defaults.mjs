#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe server defaults: tools/lib/http-guard.mjs in process with fake requests, then tools/hq.mjs
// serve on a scratch state folder with the mock Claude CLI (started the way tests/sched/modes.mjs starts it).
//
//   node tests/server/safe-defaults.mjs [--port <p>] [--keep]
//
// Checks, each printed PASS or FAIL (INFO for a skipped one); the exit code is the failure count:
//   1. LAN rules in process: serveOptions (loopback by default; --lan needs PARTWISE_LAN_TOKEN of 32+ characters and
//      then binds every interface), and checkRequest on fake requests: a client that is not loopback needs the LAN token
//      (Basic or Bearer) for /, /health, /data.js and /api, else 401 with WWW-Authenticate; a loopback client needs none.
//      Nothing here listens on a non-loopback address (on an unattended machine that can raise a firewall prompt).
//   2. serve <port> --lan with no PARTWISE_LAN_TOKEN, and with a short one, exits non-zero within a few seconds, names
//      the variable, never echoes the value, never answers on the port and leaves no token file.
//   3. The running scratch server: it answers on 127.0.0.1 and refuses a connection on this machine's first
//      non-loopback IPv4 address (INFO and skipped when there is none); POST /api/v2/modes from a foreign Origin,
//      without the token or with a bad one gets 403 and writes nothing; with the token (own Origin, or none) it goes
//      through; GET answers 200 with the token and 401 without; a cross-site preflight gets no
//      Access-Control-Allow-Origin; a page and an /api answer carry the security headers.
// The scratch server's token comes from the page it serves (GET / with its Host header, window.HQ_TOKEN); no token
// file is opened here. No token and no machine address is ever printed. Never the default server port. Only the child this test
// started is stopped, through its own handle.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratchDir } from '../lib/scratch.mjs';
import { testPort, NEVER } from '../lib/ports.mjs';   // NEVER: the default server port
import { serveOptions, checkRequest, securityHeaders, LAN_TOKEN_VAR } from '../../tools/lib/http-guard.mjs';

const PORT = await testPort();   // --port, HQ_TEST_PORT, the HQ_PORTS lease, else a free pool port; never the default server port
if (PORT === NEVER) { console.log(`FAIL  never ${NEVER} (the default server port)`); process.exit(1); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HQ = path.join(ROOT, 'tools', 'hq.mjs');
const MOCK = path.join(ROOT, 'tools', 'lib', 'mock-claude.mjs');
const ENV = scratchDir('safe-defaults', { port: PORT });   // its own folder per run, removed at exit unless --keep
const RT = path.join(ENV, 'runtime');
const MODES = path.join(RT, 'modes.json');

let pass = 0, fail = 0;
const check = (name, ok, why = '') => { if (ok) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}${why ? `: ${why}` : ''}`); } };
const info = (text) => console.log(`INFO  ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a log tail is shown on a failure only, with anything token- or address-shaped masked
const clean = (s) => String(s || '').replace(/[0-9a-f]{16,}/gi, '<hex>').replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<addr>').replace(/[A-Za-z0-9_-]{24,}/g, '<long>').slice(-300);

// made-up secrets, built at run time and never printed
const TOKEN = crypto.randomBytes(32).toString('hex');
const LAN = crypto.randomBytes(24).toString('base64url');   // 32 characters
const SHORT = crypto.randomBytes(8).toString('hex');        // 16 characters
const OTHER = crypto.randomBytes(32).toString('hex');
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const REMOTE = [192, 0, 2, 10].join('.');                   // a documentation-range client address, made up
const FOREIGN = 'http://attacker.example';
const allowHeaders = (h) => Object.keys(h || {}).filter((k) => /^access-control-allow-/i.test(k));

// =====================================================================
console.log('# 1. LAN rules in process (fake requests, nothing listens)');
{
  const P = 7399;   // a made-up port for the fake requests; nothing binds it
  const own = `127.0.0.1:${P}`;
  const fake = ({ method = 'GET', url = '/', host = own, remote = '127.0.0.1', auth, origin, token } = {}) => {
    const headers = { host };
    if (auth !== undefined) headers.authorization = auth;
    if (origin !== undefined) headers.origin = origin;
    if (token !== undefined) headers['x-hq-token'] = token;
    return { method, url, headers, socket: { remoteAddress: remote } };
  };
  const LAN_CTX = { port: P, token: TOKEN, lan: true, lanToken: LAN };
  const LOCAL_CTX = { port: P, token: TOKEN, lan: false, lanToken: null };
  const lanHost = `${REMOTE}:${P}`;

  const d = serveOptions([], {});
  check('serveOptions: the default host is 127.0.0.1, no LAN mode', d.host === '127.0.0.1' && d.lan === false && !d.lanToken, JSON.stringify({ host: d.host, lan: d.lan }));
  const g = serveOptions(['--lan'], { [LAN_TOKEN_VAR]: LAN });
  check('serveOptions: --lan with a good token gives the all-interfaces host', g.host === '0.0.0.0' && g.lan === true && g.lanToken === LAN, JSON.stringify({ host: g.host, lan: g.lan }));
  for (const [label, env] of [['no token', {}], ['a short token', { [LAN_TOKEN_VAR]: SHORT }], ['a blank token', { [LAN_TOKEN_VAR]: ' '.repeat(40) }]]) {
    let msg = null;
    try { serveOptions(['--lan'], env); } catch (e) { msg = String(e.message || ''); }
    check(`serveOptions: --lan with ${label} throws, names ${LAN_TOKEN_VAR} and the fix, echoes no value`, msg !== null && msg.includes(LAN_TOKEN_VAR) && /32 characters/.test(msg) && !msg.includes(SHORT), msg === null ? 'no throw' : 'message');
  }

  for (const url of ['/', '/index.html', '/health', '/data.js', '/api/v2/modes']) {
    const r = checkRequest(fake({ url, host: lanHost, remote: REMOTE }), LAN_CTX);
    check(`LAN client without the LAN token: ${url} gets 401 with WWW-Authenticate`, r?.status === 401 && r.headers?.['WWW-Authenticate'] === 'Basic realm="Partwise"', JSON.stringify(r && { status: r.status }));
  }
  const wrong = checkRequest(fake({ host: lanHost, remote: REMOTE, auth: basic('anyone', OTHER) }), LAN_CTX);
  check('LAN client with a wrong Basic password: 401 with WWW-Authenticate', wrong?.status === 401 && !!wrong.headers?.['WWW-Authenticate']);
  const wrongBearer = checkRequest(fake({ host: lanHost, remote: REMOTE, auth: `Bearer ${OTHER}` }), LAN_CTX);
  check('LAN client with a wrong Bearer token: 401', wrongBearer?.status === 401);
  const noScheme = checkRequest(fake({ host: lanHost, remote: REMOTE, auth: LAN }), LAN_CTX);
  check('LAN client sending the bare token with no scheme: 401', noScheme?.status === 401);
  for (const [label, auth] of [['Basic (any user name)', basic('anyone', LAN)], ['Basic (empty user name)', basic('', LAN)], ['Bearer', `Bearer ${LAN}`]]) {
    const page = checkRequest(fake({ url: '/', host: lanHost, remote: REMOTE, auth }), LAN_CTX);
    const health = checkRequest(fake({ url: '/health', host: lanHost, remote: REMOTE, auth }), LAN_CTX);
    const apiNoTok = checkRequest(fake({ url: '/api/v2/modes', host: lanHost, remote: REMOTE, auth }), LAN_CTX);
    const apiTok = checkRequest(fake({ url: '/api/v2/modes', host: lanHost, remote: REMOTE, auth, token: TOKEN }), LAN_CTX);
    check(`LAN client with ${label}: the page and /health go on; /api reaches the next rule (401 without X-HQ-Token, no WWW-Authenticate; on with it)`,
      page === null && health === null && apiNoTok?.status === 401 && !apiNoTok.headers?.['WWW-Authenticate'] && apiTok === null,
      JSON.stringify({ page: page?.status ?? null, health: health?.status ?? null, apiNoTok: apiNoTok?.status ?? null, apiTok: apiTok?.status ?? null }));
  }
  const lanPost = (extra) => checkRequest(fake({ method: 'POST', url: '/api/v2/modes', host: lanHost, remote: REMOTE, auth: basic('anyone', LAN), token: TOKEN, ...extra }), LAN_CTX);
  check('LAN client POST with its own Origin (http:// plus its Host) and the token goes on', lanPost({ origin: `http://${lanHost}` }) === null);
  check('LAN client POST from a foreign Origin: 403 bad origin', lanPost({ origin: FOREIGN })?.status === 403 && /origin/.test(lanPost({ origin: FOREIGN }).error));
  check('LAN client POST without X-HQ-Token: 403', lanPost({ origin: `http://${lanHost}`, token: undefined })?.status === 403);
  const loopPage = checkRequest(fake({ url: '/' }), LAN_CTX);
  const loopApi = checkRequest(fake({ url: '/api/v2/modes', token: TOKEN }), LAN_CTX);
  const mapped = checkRequest(fake({ url: '/', remote: '::ffff:127.0.0.1' }), LAN_CTX);
  check('LAN mode, loopback client: no LAN token needed (page, /api with X-HQ-Token, IPv4-mapped loopback)', loopPage === null && loopApi === null && mapped === null);
  check('LAN mode, loopback client: a foreign Host still gets 403 (DNS rebinding)', checkRequest(fake({ url: '/', host: `attacker.example:${P}` }), LAN_CTX)?.status === 403);
  check('default mode: a client that is not loopback gets 403, even with the LAN token', checkRequest(fake({ url: '/', host: lanHost, remote: REMOTE, auth: basic('anyone', LAN) }), LOCAL_CTX)?.status === 403);
  check('default mode: an unknown client address gets 403', checkRequest(fake({ url: '/', remote: null }), LOCAL_CTX)?.status === 403 && checkRequest({ method: 'GET', url: '/', headers: { host: own } }, LOCAL_CTX)?.status === 403);
  const csrf = (extra) => checkRequest(fake({ method: 'POST', url: '/api/v2/modes', origin: `http://localhost:${P}`, ...extra }), LOCAL_CTX);
  check('state-changing methods (POST, PUT, PATCH, DELETE) without X-HQ-Token: 403', ['POST', 'PUT', 'PATCH', 'DELETE'].every((m) => csrf({ method: m })?.status === 403));
  check('a percent-encoded /api path gets the same checks', checkRequest(fake({ method: 'POST', url: '/%61pi/v2/modes', origin: FOREIGN, token: TOKEN }), LOCAL_CTX)?.status === 403);
  check('Origin "null" on a POST: 403', csrf({ origin: 'null', token: TOKEN })?.status === 403);
  check('GET /data.js without X-HQ-Token: 401; with it: on', checkRequest(fake({ url: '/data.js' }), LOCAL_CTX)?.status === 401 && checkRequest(fake({ url: '/data.js', token: TOKEN }), LOCAL_CTX) === null);
  const refusals = [csrf({}), csrf({ origin: FOREIGN, token: TOKEN }), checkRequest(fake({ url: '/', host: lanHost, remote: REMOTE }), LAN_CTX), checkRequest(fake({ method: 'OPTIONS', url: '/api/v2/modes', origin: FOREIGN }), LOCAL_CTX)];
  check('no refusal carries an Access-Control-Allow-* header', refusals.every((r) => r && allowHeaders(r.headers).length === 0));
  const sh = securityHeaders();
  check('securityHeaders: nosniff, DENY, frame-ancestors \'none\' only, no-referrer, no-store', sh['X-Content-Type-Options'] === 'nosniff' && sh['X-Frame-Options'] === 'DENY' && sh['Content-Security-Policy'] === "frame-ancestors 'none'" && sh['Referrer-Policy'] === 'no-referrer' && sh['Cache-Control'] === 'no-store' && allowHeaders(sh).length === 0);
}

// =====================================================================
const childEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ_KIND|HQ_TASK|HQ_DISPATCH|HQ_HEALTH|HQ_SCRATCH_ALLOW|MOCK_CLAUDE_LOG|PARTWISE_LAN_TOKEN)$/i.test(k)) delete env[k];
  return { ...env, HQ_ENV: ENV, HQ_CLAUDE_EXE: MOCK, MOCK_CLAUDE_LOG: path.join(ENV, 'mock.log'), ...extra };
};
const answers = (host = '127.0.0.1') => new Promise((r) => {
  const q = http.get({ host, port: PORT, path: '/health', timeout: 600, headers: { host: `127.0.0.1:${PORT}` } }, (res) => { res.resume(); r(true); });
  q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); });
});
const tokenFiles = () => { try { return fs.readdirSync(RT).filter((f) => /^token/i.test(f)); } catch { return []; } };
const stop = (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
};

if (await answers()) { console.log(`FAIL  port ${PORT} is in use; pick another with --port`); process.exit(fail + 1); }

console.log('\n# 2. serve --lan without a good PARTWISE_LAN_TOKEN refuses to start');
for (const [label, extra] of [['no PARTWISE_LAN_TOKEN', {}], ['a short PARTWISE_LAN_TOKEN', { [LAN_TOKEN_VAR]: SHORT }]]) {
  const before = fs.readdirSync(ENV).sort();
  let out = '';
  const child = spawn(process.execPath, [HQ, 'serve', String(PORT), '--lan'], { cwd: ROOT, env: childEnv(extra), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  let answered = false, code = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const done = await Promise.race([exited.then((c) => ({ c })), sleep(250).then(() => null)]);
    if (done) { code = done.c; break; }
    if (await answers()) answered = true;
  }
  const timedOut = child.exitCode === null && child.signalCode === null;
  stop(child);
  await exited;
  if (await answers()) answered = true;
  check(`--lan with ${label}: exits non-zero within 10 s`, !timedOut && code !== 0 && code !== null, timedOut ? 'still running after 10 s (stopped)' : `exit ${code}`);
  check(`--lan with ${label}: its message names ${LAN_TOKEN_VAR} and never echoes the value`, out.includes(LAN_TOKEN_VAR) && !out.includes(SHORT), clean(out));
  check(`--lan with ${label}: the port never answers`, !answered);
  check(`--lan with ${label}: no token file and nothing new in the scratch state`, tokenFiles().length === 0 && JSON.stringify(fs.readdirSync(ENV).sort()) === JSON.stringify(before), JSON.stringify({ tokenFiles: tokenFiles().length, entries: fs.readdirSync(ENV).length - before.length }));
}

// =====================================================================
console.log('\n# 3. the running scratch server (default bind)');
const LOG = path.join(ENV, `serve-${PORT}.log`);
const srvLog = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch { return ''; } };
const srv = spawn(process.execPath, [HQ, 'serve', String(PORT)], { cwd: ROOT, env: childEnv(), stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')], windowsHide: true });
process.on('exit', () => stop(srv));
function req(method, p, { host = `127.0.0.1:${PORT}`, token, origin, body, extra = {} } = {}) {
  const headers = { host, ...extra };
  if (token !== undefined) headers['x-hq-token'] = token;
  if (origin !== undefined) headers.origin = origin;
  const data = body === undefined ? null : JSON.stringify(body);
  if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers, timeout: 30000 }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e) => resolve({ status: 0, headers: {}, text: e.code || 'error' }));
    if (data) r.write(data);
    r.end();
  });
}
const modesState = () => { try { const st = fs.statSync(MODES); return `${st.size}:${st.mtimeMs}:${fs.readFileSync(MODES, 'utf8')}`; } catch { return null; } };
const secHeadersOk = (h) => h['x-content-type-options'] === 'nosniff' && h['x-frame-options'] === 'DENY' && h['content-security-policy'] === "frame-ancestors 'none'" && h['referrer-policy'] === 'no-referrer' && /no-store/.test(h['cache-control'] || '');
const OWN = `http://127.0.0.1:${PORT}`;

try {
  let up = false;
  for (let i = 0; i < 240 && !up && srv.exitCode === null; i++) { up = (await req('GET', '/health')).status === 200; if (!up) await sleep(250); }
  check('the scratch server answers on 127.0.0.1 (GET /health 200)', up, clean(srvLog()));
  if (!up) throw new Error('no server');

  const addr = Object.values(os.networkInterfaces()).flat().find((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal)?.address;
  if (!addr) info('no non-loopback IPv4 address on this machine: the outside-bind check is skipped');
  else {
    const outcome = await new Promise((r) => {
      const s = net.connect({ host: addr, port: PORT });
      const t = setTimeout(() => { s.destroy(); r('timeout'); }, 5000);
      s.once('connect', () => { clearTimeout(t); s.destroy(); r('connected'); });
      s.once('error', (e) => { clearTimeout(t); r(e.code || 'error'); });
    });
    check(`default bind is loopback: a connection to this machine's first non-loopback IPv4 address is refused (${outcome})`, outcome !== 'connected');
  }

  const page = await req('GET', '/');
  const token = (page.text.match(/window\.HQ_TOKEN\s*=\s*['"]([0-9a-f]{64})['"]/) || [])[1] || '';
  check('the page (GET / with its Host header) answers 200 and carries window.HQ_TOKEN', page.status === 200 && !!token, `status ${page.status}`);
  check('the page carries the security headers (nosniff, DENY, frame-ancestors, no-referrer, no-store)', secHeadersOk(page.headers), JSON.stringify(Object.keys(page.headers)));
  check('a foreign Host still gets 403 (DNS rebinding)', (await req('GET', '/', { host: `attacker.example:${PORT}` })).status === 403);

  const before = modesState();
  const night = { active: 'night' };
  const foreign = await req('POST', '/api/v2/modes', { token, origin: FOREIGN, body: night });
  const noTok = await req('POST', '/api/v2/modes', { origin: OWN, body: night });
  const badTok = await req('POST', '/api/v2/modes', { token: crypto.randomBytes(32).toString('hex'), origin: OWN, body: night });
  check('POST /api/v2/modes from a foreign Origin (with the token): 403', foreign.status === 403, `status ${foreign.status}`);
  check('POST /api/v2/modes without the token: 403', noTok.status === 403, `status ${noTok.status}`);
  check('POST /api/v2/modes with a bad token: 403', badTok.status === 403, `status ${badTok.status}`);
  await sleep(300);
  check('the three refused POSTs leave runtime/modes.json unwritten (it does not exist)', before === null && modesState() === null, before === null ? 'it appeared' : 'it existed before the POSTs');
  check('a refused /api answer still names the build (x-hq-sha, x-hq-build)', !!foreign.headers['x-hq-sha'] && !!foreign.headers['x-hq-build']);

  const good = await req('POST', '/api/v2/modes', { token, origin: OWN, body: night });
  check('POST with the token and its own Origin: neither 401 nor 403', good.status !== 401 && good.status !== 403 && good.status !== 0, `status ${good.status}`);
  const script = await req('POST', '/api/v2/modes', { token, body: { active: 'day' } });
  check('POST with the token and no Origin (a script): neither 401 nor 403', script.status !== 401 && script.status !== 403 && script.status !== 0, `status ${script.status}`);
  check('the accepted POSTs wrote runtime/modes.json', modesState() !== null);

  const getOk = await req('GET', '/api/v2/modes', { token });
  const getNo = await req('GET', '/api/v2/modes');
  check('GET /api/v2/modes with the token: 200', getOk.status === 200, `status ${getOk.status}`);
  check('GET /api/v2/modes without the token: 401', getNo.status === 401, `status ${getNo.status}`);
  check('an /api answer carries the security headers', secHeadersOk(getOk.headers), JSON.stringify(Object.keys(getOk.headers)));

  const pre = await req('OPTIONS', '/api/v2/modes', { origin: FOREIGN, extra: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-hq-token, content-type' } });
  check('a cross-site preflight gets no Access-Control-Allow-Origin (nor any Access-Control-Allow-* header)', pre.status !== 0 && !('access-control-allow-origin' in pre.headers) && allowHeaders(pre.headers).length === 0, `status ${pre.status}`);
  const preOwn = await req('OPTIONS', '/api/v2/modes', { origin: OWN, token, extra: { 'access-control-request-method': 'POST' } });
  check('an OPTIONS with the token answers without any Access-Control-Allow-* header', preOwn.status !== 0 && allowHeaders(preOwn.headers).length === 0, `status ${preOwn.status}`);
} catch (e) {
  if (e.message !== 'no server') check('section 3 ran to the end', false, clean(e.message));
} finally {
  stop(srv);
}

await sleep(800);   // the server's files close before the scratch folder goes
console.log(`\nsafe-defaults: ${pass} passed, ${fail} failed`);
process.exit(fail);
