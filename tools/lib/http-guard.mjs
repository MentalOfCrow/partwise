// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The server's front door: where it listens, who may come in, and the headers every
// answer carries. A leaf module, Node built-ins only; tools/hq.mjs serve calls it and keeps no guard logic of its own.
//
//   serveOptions(args, env)  -> { host, lan, lanToken }
//       Default: host 127.0.0.1, nothing else on the network can reach the server.
//       --lan: host 0.0.0.0 (every interface), and env.PARTWISE_LAN_TOKEN must hold at least 32 characters. Without it,
//       or with a shorter one, it throws an Error whose message names the variable and the fix; the message never
//       holds the value. serve prints that message and exits 1 before it touches anything.
//   checkRequest(req, ctx)   -> null (go on) or { status, error, headers }, run before any routing.
//       ctx: { port, token, lan, lanToken, apiHeaders }. token is the per-start X-HQ-Token; apiHeaders() gives the
//       headers every /api answer carries (the build names), added to an /api refusal once the client got that far.
//       a. A loopback client keeps the DNS-rebinding rule: Host must be localhost:<port> or 127.0.0.1:<port>, else 403.
//          In the default mode a client that is not loopback never gets in (403); the loopback bind means none arrives.
//       b. LAN mode, a client that is not loopback: every request (pages, /health, /data.js and /api) needs the LAN
//          token, as HTTP Basic (any user name, the token as the password) or Authorization: Bearer <token>, else 401
//          with WWW-Authenticate: Basic realm="Partwise". So the page that carries the per-start token never reaches
//          a LAN client without the LAN token. A loopback client needs no LAN token, unless it is a proxy: in LAN mode
//          a loopback request that carries Forwarded, X-Forwarded-For, X-Real-IP or Via (PROXY_HEADERS) came from
//          somewhere else through a proxy on this machine, and needs the LAN token like any other machine. The CLI,
//          the guard hook and the runs call the server over loopback with none of those headers, so they need none.
//       c. A state-changing request (any method but GET, HEAD and OPTIONS) to /api: an Origin header, when present,
//          must be the server's own origin (http://localhost:<port>, http://127.0.0.1:<port>, and in LAN mode also
//          http:// plus the request's Host), else 403 bad origin; then X-HQ-Token must match, else 403. The per-start
//          X-HQ-Token is the CSRF token: secret, new at each start, only in the page, and sent as a custom header,
//          which a page on another site cannot set without a CORS preflight this server never approves (no answer
//          here or anywhere in the server carries an Access-Control-Allow-* header).
//       d. GET, HEAD and OPTIONS on /api, and GET or HEAD on /data.js: no or a bad X-HQ-Token gets 401, as before.
//       Every secret is compared in constant time: both sides are hashed first, so the lengths always match.
//   securityHeaders()        -> the headers every answer carries: X-Content-Type-Options nosniff, X-Frame-Options
//       DENY, Content-Security-Policy frame-ancestors 'none' (nothing else, so the page's inline token script runs),
//       Referrer-Policy no-referrer, and Cache-Control no-store (every answer was no-store already; the page that
//       carries the per-start token must be).
//
// LAN mode sends its token in clear text over plain HTTP: use it on a trusted network only, or put TLS in front. A TLS
// proxy on this machine reaches the server over loopback, so it must send one of the PROXY_HEADERS (Caddy and Apache
// send X-Forwarded-For by default; nginx sends none until you add proxy_set_header X-Forwarded-For): then every client
// behind it needs the LAN token, as one on another machine does. A proxy that sends none of them looks like a client on
// this machine and passes with no LAN token, so never run one like that in front of LAN mode.
import crypto from 'node:crypto';

export const LAN_TOKEN_VAR = 'PARTWISE_LAN_TOKEN';
export const LAN_TOKEN_MIN = 32;
export const LOOPBACK_HOST = '127.0.0.1';
export const ALL_INTERFACES = '0.0.0.0';
export const LAN_REALM = 'Partwise';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// the headers a proxy adds for the client behind it (Node gives header names in lower case)
export const PROXY_HEADERS = Object.freeze(['forwarded', 'x-forwarded-for', 'x-real-ip', 'via']);
export const proxied = (headers = {}) => PROXY_HEADERS.some((h) => headers?.[h] !== undefined);
const lanRefusal = () => refuse(401, 'LAN token needed: sign in with it as the password (any user name) or send it as a Bearer token', { 'WWW-Authenticate': `Basic realm="${LAN_REALM}"` });

export function serveOptions(args = [], env = process.env) {
  const list = Array.isArray(args) ? args.map(String) : [];
  if (!list.includes('--lan')) return { host: LOOPBACK_HOST, lan: false, lanToken: null };
  const raw = env?.[LAN_TOKEN_VAR];
  const lanToken = typeof raw === 'string' ? raw.trim() : '';
  if (!lanToken) throw new Error(`serve --lan refused: ${LAN_TOKEN_VAR} is not set. Set ${LAN_TOKEN_VAR} to a random secret of at least ${LAN_TOKEN_MIN} characters (64 hex characters is a good one), then start again; or leave out --lan to serve on ${LOOPBACK_HOST} only.`);
  if (lanToken.length < LAN_TOKEN_MIN) throw new Error(`serve --lan refused: ${LAN_TOKEN_VAR} is shorter than ${LAN_TOKEN_MIN} characters. Set it to a random secret of at least ${LAN_TOKEN_MIN} characters (64 hex characters is a good one), then start again; or leave out --lan to serve on ${LOOPBACK_HOST} only.`);
  return { host: ALL_INTERFACES, lan: true, lanToken };
}

// a client on this machine: 127.0.0.0/8, ::1, or the IPv4-mapped form of 127.x
export function isLoopback(address) {
  const a = String(address || '').toLowerCase();
  return a === '::1' || /^127\./.test(a) || /^::ffff:127\./.test(a);
}

// constant time for any lengths: both sides hashed first; an empty or missing expected secret never matches
export function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  const h = (s) => crypto.createHash('sha256').update(s, 'utf8').digest();
  return crypto.timingSafeEqual(h(given), h(expected));
}

// the secret an Authorization header carries: Basic (the password, any user name) or Bearer; '' when none
export function authSecret(header) {
  const m = String(header || '').match(/^\s*(basic|bearer)\s+(\S+)\s*$/i);
  if (!m) return '';
  if (m[1].toLowerCase() === 'bearer') return m[2];
  let pair = '';
  try { pair = Buffer.from(m[2], 'base64').toString('utf8'); } catch { return ''; }
  const i = pair.indexOf(':');
  return i >= 0 ? pair.slice(i + 1) : '';
}

// the path the router sees (decoded, no query), or null when it cannot be decoded
function pathOf(rawUrl) {
  try { return decodeURIComponent(String(rawUrl || '/').split('?')[0]); } catch { return null; }
}

const refuse = (status, error, headers = {}) => ({ status, error, headers });

export function checkRequest(req, ctx = {}) {
  const { port, token, lan = false, lanToken = null, apiHeaders } = ctx;
  const headers = req?.headers || {};
  const host = String(headers.host || '').toLowerCase();
  const loopbackOrigins = [`http://localhost:${port}`, `http://${LOOPBACK_HOST}:${port}`];
  // a and b: who may come in at all
  if (isLoopback(req?.socket?.remoteAddress)) {
    if (!loopbackOrigins.some((o) => o === `http://${host}`)) return refuse(403, 'bad host');
    // b, through a proxy on this machine: in LAN mode the client behind it brings the LAN token too
    if (lan && proxied(headers) && !sameSecret(authSecret(headers.authorization), lanToken)) return lanRefusal();
  } else if (!lan) {
    return refuse(403, 'not a loopback client');
  } else if (!sameSecret(authSecret(headers.authorization), lanToken)) {
    return lanRefusal();
  }
  const p = pathOf(req?.url);
  if (p === null) return refuse(400, 'bad url');
  const method = String(req?.method || 'GET').toUpperCase();
  if (p.startsWith('/api/')) {
    const extra = typeof apiHeaders === 'function' ? apiHeaders() || {} : {};
    if (!SAFE_METHODS.has(method)) {
      // c: Origin first (a browser always sends it on a POST; a script may leave it out), then the CSRF token
      const own = new Set(lan && host ? [...loopbackOrigins, `http://${host}`] : loopbackOrigins);
      if (headers.origin !== undefined && !own.has(String(headers.origin).toLowerCase())) return refuse(403, 'bad origin', extra);
      if (!sameSecret(headers['x-hq-token'], token)) return refuse(403, 'missing or bad CSRF token (X-HQ-Token)', extra);
      return null;
    }
    if (!sameSecret(headers['x-hq-token'], token)) return refuse(401, 'missing or bad X-HQ-Token', extra);   // d
    return null;
  }
  if (p.toLowerCase() === '/data.js' && (method === 'GET' || method === 'HEAD') && !sameSecret(headers['x-hq-token'], token)) return refuse(401, 'missing or bad X-HQ-Token');
  return null;
}

export function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}
