#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// LAN mode behind a proxy on the same machine: tools/lib/http-guard.mjs checkRequest in process, on fake requests.
// A TLS proxy in front of `serve --lan` reaches the server over loopback, so without this rule every client behind it
// would pass as a client on this machine, with no LAN token, and get the page that carries the per-start token.
//
//   node tests/server/lan-proxy.mjs
//
// Checks, each printed PASS or FAIL, then "lan-proxy: <n> passed, <m> failed"; the exit code is 0 only with no FAIL:
//   1  LAN mode, a loopback request with Forwarded, X-Forwarded-For, X-Real-IP or Via (each alone, any case of the name
//      as Node hands it over: lower case): the page, /health, /data.js and /api get 401 with WWW-Authenticate Basic
//      realm Partwise, without the LAN token or with a wrong one
//   2  the same requests with the LAN token (Basic, any user name, or Bearer) go on to the usual rules: the page and
//      /health pass, /api without X-HQ-Token is 401 with no WWW-Authenticate, with it passes
//   3  LAN mode, a loopback request with none of those headers (the CLI, the guard hook, a run, the browser on this
//      machine) still needs no LAN token: the page, /health and /api with X-HQ-Token pass
//   4  default mode (no --lan): a proxied loopback request is not asked for a LAN token (there is none); the Host and
//      X-HQ-Token rules still hold
//   5  the Host rule still runs first: a proxied request with a foreign Host is 403 bad host in both modes
//   6  PROXY_HEADERS lists exactly forwarded, x-forwarded-for, x-real-ip and via; proxied() reads them and nothing else
// Made-up secrets are made at run time and never printed. No server, no port, no network, nothing written.
import crypto from 'node:crypto';
import { checkRequest, PROXY_HEADERS, proxied } from '../../tools/lib/http-guard.mjs';

let pass = 0, fail = 0;
const check = (name, ok, why = '') => { if (ok) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}${why ? `: ${why}` : ''}`); } };

const TOKEN = crypto.randomBytes(32).toString('hex');
const LAN = crypto.randomBytes(24).toString('base64url');   // 32 characters
const OTHER = crypto.randomBytes(32).toString('hex');
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const CLIENT = [192, 0, 2, 44].join('.');                   // a documentation-range address, made up
const P = 7398;                                             // a made-up port for the fake requests; nothing binds it
const own = `127.0.0.1:${P}`;
const LAN_CTX = { port: P, token: TOKEN, lan: true, lanToken: LAN };
const LOCAL_CTX = { port: P, token: TOKEN, lan: false, lanToken: null };
const PROXY_SAMPLES = {
  forwarded: `for=${CLIENT};proto=https`,
  'x-forwarded-for': CLIENT,
  'x-real-ip': CLIENT,
  via: '1.1 proxy',
};
const fake = ({ method = 'GET', url = '/', host = own, extra = {}, auth, token } = {}) => {
  const headers = { host, ...extra };
  if (auth !== undefined) headers.authorization = auth;
  if (token !== undefined) headers['x-hq-token'] = token;
  return { method, url, headers, socket: { remoteAddress: '127.0.0.1' } };
};
const st = (r) => (r === null ? 'on' : r?.status ?? 'none');

// 1 and 2
for (const [name, value] of Object.entries(PROXY_SAMPLES)) {
  const extra = { [name]: value };
  for (const url of ['/', '/index.html', '/health', '/data.js', '/api/v2/modes']) {
    const none = checkRequest(fake({ url, extra }), LAN_CTX);
    const wrong = checkRequest(fake({ url, extra, auth: basic('anyone', OTHER) }), LAN_CTX);
    check(`1 LAN mode, loopback with ${name}: ${url} needs the LAN token (401 Basic realm Partwise, none or wrong)`,
      none?.status === 401 && none.headers?.['WWW-Authenticate'] === 'Basic realm="Partwise"' && wrong?.status === 401,
      JSON.stringify({ none: st(none), wrong: st(wrong) }));
  }
  for (const [label, auth] of [['Basic', basic('anyone', LAN)], ['Bearer', `Bearer ${LAN}`]]) {
    const page = checkRequest(fake({ url: '/', extra, auth }), LAN_CTX);
    const health = checkRequest(fake({ url: '/health', extra, auth }), LAN_CTX);
    const apiNo = checkRequest(fake({ url: '/api/v2/modes', extra, auth }), LAN_CTX);
    const apiTok = checkRequest(fake({ url: '/api/v2/modes', extra, auth, token: TOKEN }), LAN_CTX);
    check(`2 LAN mode, loopback with ${name} and the LAN token (${label}): the page and /health go on, /api asks for X-HQ-Token as usual`,
      page === null && health === null && apiNo?.status === 401 && !apiNo.headers?.['WWW-Authenticate'] && apiTok === null,
      JSON.stringify({ page: st(page), health: st(health), apiNo: st(apiNo), apiTok: st(apiTok) }));
  }
}

// 3
{
  const page = checkRequest(fake({ url: '/' }), LAN_CTX);
  const health = checkRequest(fake({ url: '/health' }), LAN_CTX);
  const api = checkRequest(fake({ url: '/api/v2/modes', token: TOKEN }), LAN_CTX);
  const post = checkRequest(fake({ method: 'POST', url: '/api/tasks', token: TOKEN, extra: { origin: `http://localhost:${P}` } }), LAN_CTX);
  check('3 LAN mode, loopback with no proxy header: no LAN token asked (page, /health, /api GET and POST with X-HQ-Token)',
    page === null && health === null && api === null && post === null, JSON.stringify({ page: st(page), health: st(health), api: st(api), post: st(post) }));
}

// 4
{
  const extra = { 'x-forwarded-for': CLIENT };
  const page = checkRequest(fake({ url: '/', extra }), LOCAL_CTX);
  const apiNo = checkRequest(fake({ url: '/api/v2/modes', extra }), LOCAL_CTX);
  const apiTok = checkRequest(fake({ url: '/api/v2/modes', extra, token: TOKEN }), LOCAL_CTX);
  check('4 default mode, proxied loopback: no LAN token asked; X-HQ-Token still is',
    page === null && apiNo?.status === 401 && apiTok === null, JSON.stringify({ page: st(page), apiNo: st(apiNo), apiTok: st(apiTok) }));
}

// 5
{
  const extra = { 'x-forwarded-for': CLIENT };
  const lanBad = checkRequest(fake({ host: `partwise.example:${P}`, extra, auth: basic('x', LAN) }), LAN_CTX);
  const localBad = checkRequest(fake({ host: `partwise.example:${P}`, extra }), LOCAL_CTX);
  check('5 the Host rule runs first: a proxied request with a foreign Host is 403 bad host in both modes',
    lanBad?.status === 403 && lanBad.error === 'bad host' && localBad?.status === 403 && localBad.error === 'bad host', JSON.stringify({ lan: st(lanBad), local: st(localBad) }));
}

// 6
check('6 PROXY_HEADERS is exactly forwarded, x-forwarded-for, x-real-ip and via',
  JSON.stringify([...PROXY_HEADERS].sort()) === JSON.stringify(['forwarded', 'via', 'x-forwarded-for', 'x-real-ip']), JSON.stringify(PROXY_HEADERS));
check('6 proxied() reads those headers and nothing else',
  Object.keys(PROXY_SAMPLES).every((h) => proxied({ [h]: 'x' })) && !proxied({ host: own, origin: 'http://localhost', 'x-hq-token': 'x', 'x-forwarded-proto': 'https' }) && !proxied({}) && !proxied(undefined));

console.log(`\nlan-proxy: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
