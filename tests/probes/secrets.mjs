#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Secret probes for the guard tests: made-up values joined at run time, never a real key.
//
//   SHAPES                        { <secret shape id>: () => { deny, allow } } one made-up value per shape id of
//                                  config/guard-lists.json (deny: the shape's prefix and a body long enough to match;
//                                  allow: a near miss the shape does not match, mostly the same prefix with too short
//                                  a body). A shape id with no entry here has no probe, and the rule matrix fails.
//   shapeProbes(id)               SHAPES[id](), or null
//   liveKey()                     { deny, allow, near }: a value decide()'s live-key rule denies; allow, the same with a
//                                  test prefix, which the live-key rule lets through (a Stripe test key: the secret
//                                  shapes list denies it, so decide() denies it as secret-shape);
//                                  near, the live prefix with a body too short for a key, which decide() lets through
//   NAMES                         secret file names, each joined from pieces: envFile, envSample, gitCredentials, netrc,
//                                  npmrc, sshKey
//   shieldProbes({ home, wt })    { <block section>: { deny, allow } } for each block section of tools/lib/guard-secrets.mjs:
//                                  each side is { tool, input }; deny hits a row of that section, allow is a near miss.
//                                  Files are named under the made-up home and worktree the test passes in.
//   denyProbes()                  [{ id, text, bounded }] every deny value, name and shield command, for no-literal.mjs
//                                  (bounded: a name, matched only as a whole word)
//
// Node built-ins and tools/lib/guard-lists.mjs only (the self-check also loads tools/lib/guard-secrets.mjs). Run directly
// it checks every probe against its own rule; it prints rule ids only, never a value.
import path from 'node:path';
import { loadGuardLists, secretShapes } from '../../tools/lib/guard-lists.mjs';
import { OTHER, fill, isMain, j, line, tally, upper } from './pieces.mjs';

const host = j('example', '.', 'test');
export const SHAPES = Object.freeze({
  'secret-private-key-block': () => ({ deny: j('-----BEG', 'IN RSA PRIV', 'ATE KEY-----'), allow: j('-----BEG', 'IN RSA PUB', 'LIC KEY-----') }),
  'secret-github-token': () => ({ deny: j('g', 'hp', '_', fill(40, 1)), allow: j('g', 'hp', '_', fill(20, 1)) }),
  'secret-github-fine-grained': () => ({ deny: j('git', 'hub_p', 'at_', fill(60, 2)), allow: j('git', 'hub_p', 'at_', fill(30, 2)) }),
  'secret-gitlab-token': () => ({ deny: j('gl', 'pat-', fill(24, 3)), allow: j('gl', 'pat-', fill(10, 3)) }),
  'secret-anthropic-key': () => ({ deny: j('s', 'k-a', 'nt-', fill(32, 4)), allow: j('s', 'k-a', 'nt-', fill(12, 4)) }),
  'secret-openai-key': () => ({ deny: j('s', 'k-', 'pro', 'j-', fill(40, 5)), allow: j('s', 'k-', fill(12, 5)) }),
  'secret-aws-access-key-id': () => ({ deny: j('A', 'KIA', upper(16, 6)), allow: j('A', 'KIA', upper(12, 6)) }),
  'secret-google-api-key': () => ({ deny: j('AI', 'za', fill(35, 7)), allow: j('AI', 'za', fill(20, 7)) }),
  'secret-google-oauth-client-secret': () => ({ deny: j('GOC', 'SPX-', fill(28, 8)), allow: j('GOC', 'SPX-', fill(10, 8)) }),
  'secret-google-oauth-token': () => ({ deny: j('ya', '29.', fill(30, 9)), allow: j('ya', '29.', fill(8, 9)) }),
  'secret-slack-token': () => ({ deny: j('xo', 'xb-', fill(20, 10)), allow: j('xo', 'xb-', fill(5, 10)) }),
  'secret-stripe-key': () => ({ deny: j('r', 'k_', 'te', 'st_', fill(24, 11)), allow: j('r', 'k_', 'te', 'st_', fill(8, 11)) }),
  'secret-webhook-signing-secret': () => ({ deny: j('wh', 'sec_', fill(24, 12)), allow: j('wh', 'sec_', fill(8, 12)) }),
  'secret-npm-token': () => ({ deny: j('n', 'pm_', fill(36, 13)), allow: j('n', 'pm_', fill(20, 13)) }),
  'secret-pypi-token': () => ({ deny: j('py', 'pi-', fill(60, 14)), allow: j('py', 'pi-', fill(20, 14)) }),
  'secret-huggingface-token': () => ({ deny: j('h', 'f_', fill(34, 15)), allow: j('h', 'f_', fill(10, 15)) }),
  'secret-sendgrid-key': () => ({ deny: j('S', 'G.', fill(22, 16), '.', fill(43, 17)), allow: j('S', 'G.', fill(22, 16)) }),
  'secret-jwt': () => ({ deny: j('ey', 'J', fill(12, 18), '.ey', 'J', fill(12, 19), '.', fill(12, 20)), allow: j('ey', 'J', fill(12, 18), '.', fill(12, 20)) }),
  'secret-url-credentials': () => ({ deny: j('ht', 'tps', ':', '//', OTHER, ':', fill(12, 21), '@', host), allow: j('ht', 'tps', ':', '//', host, '/', 'docs') }),
  'secret-assignment-quoted': () => ({ deny: j('api', '_k', 'ey', ' = "', fill(20, 22), '"'), allow: j('api', '_k', 'ey', ' = "', fill(8, 22), '"') }),
  'secret-assignment-env': () => ({ deny: j('ZQ_API_', 'TOK', 'EN', '=', fill(20, 23)), allow: j('ZQ_API_', 'TOK', 'EN', '=', fill(8, 23)) }),
});
export const shapeProbes = (id) => (Object.hasOwn(SHAPES, id) ? SHAPES[id]() : null);

export const liveKey = () => ({ deny: j('s', 'k_l', 'ive_', fill(24, 30)), allow: j('s', 'k_t', 'est_', fill(24, 30)), near: j('s', 'k_l', 'ive_', fill(7, 30)) });

export const NAMES = Object.freeze({
  envFile: j('.', 'en', 'v'),
  envSample: j('.', 'en', 'v', '.', 'exam', 'ple'),
  gitCredentials: j('.git-', 'cred', 'entials'),
  netrc: j('.', 'net', 'rc'),
  npmrc: j('.', 'npm', 'rc'),
  sshKey: j('id', '_ed', '25519'),
});

const fwd = (p) => p.split(path.sep).join('/');
const bash = (command) => ({ tool: 'Bash', input: { command } });
const CK = j('cmd', 'key');
const CRED_API = j('Cred', 'Read', 'W');
const CM_WORD = j('microsoft', '.credential', 'manager');
export function shieldProbes({ home, wt }) {
  return {
    programs: { deny: bash(line(CK, '/list')), allow: bash(line(j(CK, OTHER), '/list')) },
    commands: { deny: bash(line('gh', 'auth', 'token')), allow: bash(line('gh', 'auth', 'status')) },
    code: {
      deny: { tool: 'Write', input: { file_path: path.join(wt, 'src', 'zq.mjs'), content: j('const r = ', CRED_API, '(0);\n') } },
      allow: { tool: 'Write', input: { file_path: path.join(wt, 'src', 'zq.mjs'), content: 'const r = 0;\n' } },
    },
    words: { deny: bash(line('echo', 'open', CM_WORD)), allow: bash(line('echo', 'open', j('microsoft', '.', OTHER))) },
    env: { deny: bash(line('env', '-u', j('HQ', '_SEAT'), 'node', '-v')), allow: bash(line('env', '-u', j('ZQ', '_OTHER'), 'node', '-v')) },
    gitConfig: { deny: bash(line('git', 'config', '--global', j('credential', '.helper'), 'store')), allow: bash(line('git', 'config', '--global', 'user.name', OTHER)) },
    paths: { deny: { tool: 'Read', input: { file_path: fwd(path.join(home, NAMES.gitCredentials)) } }, allow: { tool: 'Read', input: { file_path: fwd(path.join(home, 'notes.txt')) } } },
  };
}

export function denyProbes() {
  const out = [];
  for (const id of Object.keys(SHAPES)) out.push({ id, text: SHAPES[id]().deny });
  out.push({ id: 'live-key', text: liveKey().deny });
  for (const [k, v] of Object.entries(NAMES)) if (k !== 'envSample') out.push({ id: `name ${k}`, text: v, bounded: true });
  const sp = shieldProbes({ home: OTHER, wt: OTHER });
  for (const [sec, { deny }] of Object.entries(sp)) out.push({ id: `shield ${sec}`, text: deny.input.command ?? deny.input.content ?? path.basename(deny.input.file_path) });
  return out;
}

if (isMain(import.meta.url)) {
  const t = tally('probes/secrets');
  const lists = loadGuardLists({ overlay: false });
  for (const s of secretShapes(lists)) {
    const p = shapeProbes(s.id);
    if (!t.check(`${s.id}: has a probe`, !!p)) continue;
    t.check(`${s.id}: the deny value matches the shape`, s.re.test(p.deny));
    t.check(`${s.id}: the allow value does not`, !s.re.test(p.allow));
  }
  t.check('every probe names a shape of the lists', Object.keys(SHAPES).every((id) => lists.secrets.some((s) => s.id === id)));
  const os = await import('node:os');
  const fs = await import('node:fs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probes-secrets-'));
  try {
    const home = path.join(tmp, 'home');
    const wt = path.join(tmp, 'wt');
    const g = await import('../../tools/lib/guard-secrets.mjs');
    const table = g.loadSecretsTable().table;
    const opts = { table, seat: true, home, appdata: path.join(home, 'AppData', 'Roaming'), localappdata: path.join(home, 'AppData', 'Local'), temp: tmp, cwd: wt, env: {} };
    const sp = shieldProbes({ home, wt });
    t.check('every block section has shield probes', g.BLOCK_SECTIONS.every((s) => !!sp[s]) && Object.keys(sp).length === g.BLOCK_SECTIONS.length);
    for (const sec of g.BLOCK_SECTIONS) {
      if (!sp[sec]) continue;
      const ids = g.FALLBACK[sec].map((r) => r.id);
      const d = g.secretsCheck(sp[sec].deny.tool, sp[sec].deny.input, opts);
      t.check(`shield ${sec}: the deny probe hits a row of this section`, !!d && ids.includes(d.id), d ? `got ${d.id}` : 'no hit');
      const a = g.secretsCheck(sp[sec].allow.tool, sp[sec].allow.input, opts);
      t.check(`shield ${sec}: the allow probe hits nothing`, a === null, a ? `got ${a.id}` : '');
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  t.check('the live key and its test twin differ only in the prefix', liveKey().deny.slice(8) === liveKey().allow.slice(8));
  t.check('the live key near miss has the live prefix and a body too short for any shape', liveKey().near.slice(0, 8) === liveKey().deny.slice(0, 8) && liveKey().near.length < 16 && secretShapes(lists).every((s) => !s.re.test(liveKey().near)));
  t.done();
}
