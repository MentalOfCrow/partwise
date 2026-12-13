// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// the one redactor for every text HQ logs, says or shows: the guard hook (comms/violations.jsonl,
// runtime/events.jsonl), the dispatcher's runner lines, say in hq.mjs, the reasons of guard.mjs, the guard API, the
// server log and the process tree. No imports, no I/O and nothing kept between calls: the PreToolUse hook requires it on
// a block, inside its deadline, so it must never import hq.mjs or dispatch.mjs.
//   redactText(s, { hide })   s with every secret span masked (a non-string or '' comes back as it is):
//     - key shapes: PEM blocks, Anthropic sk-ant-, OpenAI sk-, GitHub ghp_, gho_, ghu_, ghs_, ghr_ and github_pat_,
//       AWS AKIA, Slack xox?-, JWTs (eyJ...), Bearer and Basic credentials, Razorpay rzp_live_ and rzp_test_, Stripe
//       sk_ and rk_ live and test keys, whsec_ webhook secrets, Google AIza and Telegram bot tokens (<bot id>:<secret>);
//       a shape starts a word (not task-ant-, not xghp_), but the Razorpay, Stripe and Anthropic prefixes of the
//       guard's live-key rule are found anywhere, as that rule finds them;
//     - assignments: the value of a token, secret, password, pwd or api, access, private or client key name
//       (TOKEN=..., "password": "..."), and of a key name whose value is 8 or more letters, digits, + / _ = or -
//       with a digit in it (KEY=<64 hex>, --signing-key=...);
//     - the literal value of every environment variable of this process whose name holds KEY, TOKEN, SECRET or
//       PASSWORD, or a PAT word (GH_PAT, not PATH), when it is 8 or more chars (not git's GIT_CONFIG_KEY_<n>, a config
//       name): read at call time, never kept or written.
//     Spans are found on s as given and merged before anything is replaced, so overlapping hits leave no piece of
//     either. By default a shape keeps its type prefix and an assignment its name (and the prefix of a shape as its
//     value), and the rest becomes <redacted> ("ghp_<redacted>", "KEY=<redacted>", "x-api-key: sk-ant-<redacted>";
//     a bot token or an env value goes whole); with hide (a caller passes, say, '[hidden secret]') each whole shape
//     gives way to that text instead (an assignment still keeps its name).
//   redactCut(s, max, { hide, tail })   redactText, the first max chars (tail, e.g. '...', ends a cut text), then
//     redactText again: the mask is in place before the cut, so no piece of a key that crosses the cut survives it.
//     s is read up to 4 x max chars (at least 16 KB) and on to the next white space (a key has none), so a huge input
//     costs no more than that.
//   redactor({ hide })        r(s) = redactText and r.cut(s, max, { tail }) = redactCut for many strings with one read
//                             of the environment (one guard decision quoting thousands of paths)
//   TELEGRAM_TOKEN_SRC        the bot token pattern (<bot id>:<secret>)
//   ANTHROPIC_KEY_SRC         the sk-ant- shape, API keys and setup-token OAuth tokens (runner.mjs maskKeys)
// Linear time: every pattern starts at a literal or behind a lookbehind and has no nested quantifier, so no input makes
// it backtrack quadratically.

export const TELEGRAM_TOKEN_SRC = '(?<![0-9])[0-9]{5,}:[A-Za-z0-9_-]{30,}';
// the Anthropic key shape, an API key or a `claude setup-token` OAuth token (sk-ant-oat01-...); group 1 is the
// prefix. runner.mjs masks seat runs' stored output with it.
export const ANTHROPIC_KEY_SRC = '(sk-ant-)[A-Za-z0-9_-]{8,}';
const MASK = '<redacted>';
const WORD = '(?<![A-Za-z0-9])';   // a key shape starts a word
// group 1 of each shape is its type prefix, kept by the default mask
const SHAPES = [
  /(-----BEGIN[A-Z ]*-----)[\s\S]*?(?:-----END[A-Z ]*-----|$)/g,
  new RegExp(ANTHROPIC_KEY_SRC, 'g'),
  new RegExp(`${WORD}(sk-(?!ant-)(?:proj-)?)[A-Za-z0-9_-]{20,}`, 'g'),
  new RegExp(`${WORD}(gh[pousr]_)[A-Za-z0-9]{8,}`, 'g'),
  new RegExp(`${WORD}(github_pat_)[A-Za-z0-9_]{8,}`, 'g'),
  new RegExp(`${WORD}(AKIA)[0-9A-Z]{16}(?![A-Za-z0-9])`, 'g'),
  new RegExp(`${WORD}(xox[abprs]-)[A-Za-z0-9-]{8,}`, 'g'),
  new RegExp(`${WORD}(eyJ)[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]{4,}){0,2}`, 'g'),
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(Basic\s+)[A-Za-z0-9+/=]{12,}/g,
  /(rzp_(?:live|test)_)[A-Za-z0-9_-]{6,}/g,
  /((?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{8,}/g,
  new RegExp(`${WORD}(whsec_)[A-Za-z0-9]{8,}`, 'g'),
  new RegExp(`${WORD}(AIza)[A-Za-z0-9_-]{8,}`, 'g'),
  new RegExp(`()${TELEGRAM_TOKEN_SRC}`, 'g'),
];
// assignments: group 1 is the name and separator (kept), group 2 the value; [pattern, does this value count]
const SEP = `["']?\\s*[:=]\\s*["']?`;
const ASSIGNMENTS = [
  [new RegExp(`((?:token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_-]{0,64}${SEP})([^\\s"',;]{6,})`, 'gi'), () => true],
  // KEY in any name (MYKEY, OPS_KEY), Key in camel case (signingKey), key only after a non-letter (not monkey)
  [new RegExp(`((?:KEY|(?<![A-Za-z])[Kk]ey|(?<=[a-z])Key)[A-Za-z0-9_-]{0,64}${SEP})([A-Za-z0-9+/_=-]{8,})`, 'g'), (v) => /[0-9]/.test(v)],
];
// a value that already is a mask stays as it is (a second pass, or a line redacted before)
const masked = (v) => v.startsWith(MASK) || v.startsWith('[hidden');
const SECRET_ENV_RE = /KEY|TOKEN|SECRET|PASSWORD|(?:^|_)PAT(?:_|$)/i;
const GIT_CONFIG_KEY_RE = /^GIT_CONFIG_KEY_\d+$/i;   // git's own: a config name such as safe.directory, never a secret
const ENV_MIN = 8;
const WS_RUN_RE = /\s+/g;

// the values to mask of this process's secret environment variables, each also with its white space folded the way a
// one-line text folds it (names first: reading only the matching values costs a third of reading them all)
function envValues() {
  const out = new Set();
  for (const k of Object.keys(process.env)) {
    if (!SECRET_ENV_RE.test(k) || GIT_CONFIG_KEY_RE.test(k)) continue;
    const v = process.env[k];
    if (typeof v !== 'string' || v.length < ENV_MIN) continue;
    out.add(v);
    const flat = v.replace(WS_RUN_RE, ' ').trim();
    if (flat.length >= ENV_MIN) out.add(flat);
  }
  return [...out];
}

// The literal part every shape and assignment needs, in one pattern: a text with none of them holds no shape or
// assignment, so its full scan is skipped (a guard reason can quote thousands of short paths in one decision)
const HINT_RE = /-----BEGIN|sk-|[sr]k_|gh[pousr]_|github_pat_|akia|xox[abprs]-|eyj|bearer|basic|rzp_|whsec_|aiza|[0-9]{5}:|token|secret|passw|pwd|key/i;

// [start, end) of every secret span of s
function spansOf(s, hide, env) {
  const out = [];
  if (HINT_RE.test(s)) {
    const after = new Map();   // default mask: where a shape starts -> where its secret part starts
    for (const re of SHAPES) {
      re.lastIndex = 0;
      for (let m = re.exec(s); m; m = re.exec(s)) {
        const a = m.index + (hide === null ? m[1].length : 0);
        out.push([a, m.index + m[0].length]);
        if (hide === null && !after.has(m.index)) after.set(m.index, a);
      }
    }
    // a value that is itself a key shape keeps the shape's type prefix ("x-api-key: sk-ant-<redacted>")
    for (const [re, counts] of ASSIGNMENTS) {
      re.lastIndex = 0;
      for (let m = re.exec(s); m; m = re.exec(s)) {
        if (masked(m[2]) || !counts(m[2])) continue;
        const v = m.index + m[1].length;
        out.push([after.get(v) ?? v, m.index + m[0].length]);
      }
    }
  }
  for (const v of env) for (let i = s.indexOf(v); i >= 0; i = s.indexOf(v, i + v.length)) out.push([i, i + v.length]);
  return out;
}

// s with each run of overlapping or touching spans replaced by one mask
function apply(s, spans, mask) {
  if (!spans.length) return s;
  spans.sort((x, y) => x[0] - y[0]);
  let out = '', at = 0, [a, b] = spans[0];
  for (let i = 1; i < spans.length; i++) {
    const [x, y] = spans[i];
    if (x <= b) { if (y > b) b = y; continue; }
    out += s.slice(at, a) + mask;
    at = b; a = x; b = y;
  }
  return out + s.slice(at, a) + mask + s.slice(b);
}

// A cut keeps max chars, so a cut reads 4 x max of s (at least WINDOW_MIN) and on to the next white space (a key has
// none), never all of a huge input: when masks shrink that window below max, the text past it is left out, not cut into.
const WINDOW_MIN = 1 << 14;
const WS_RE = /\s/g;
function windowOf(s, max) {
  const w = Math.max(WINDOW_MIN, 4 * max);
  if (s.length <= w) return s;
  WS_RE.lastIndex = w;
  const m = WS_RE.exec(s);
  return s.slice(0, m && m.index < w + 65536 ? m.index : w + 65536);
}

// r(s) is redactText and r.cut(s, max, { tail }) is redactCut, both with the one read of the environment made here
export function redactor({ hide = null } = {}) {
  const env = envValues();
  const mask = hide ?? MASK;
  const r = (s) => (typeof s !== 'string' || !s ? s : apply(s, spansOf(s, hide, env), mask));
  r.cut = (s, max, { tail = '' } = {}) => {
    const t = r(windowOf(String(s ?? ''), max));
    if (t.length <= max) return t;
    const c = r(t.slice(0, Math.max(0, max - tail.length)) + tail);
    // the second pass can finish a mask the cut split ("TOKEN=<redac" becomes "TOKEN=<redacted>"): cut that mask again
    return c.length > max ? c.slice(0, max) : c;
  };
  return r;
}

export const redactText = (s, opts) => redactor(opts)(s);
export const redactCut = (s, max, { hide = null, tail = '' } = {}) => redactor({ hide }).cut(s, max, { tail });
