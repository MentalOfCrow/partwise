#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The peer-process proof: tools/lib/peer-proof.mjs and its two reads in tools/lib/proctree.mjs (peerPid, runTreeOf).
// A yes, a resume, an approve or an answer over HTTP is refused when the process that sent it is in or below a recorded
// run tree; a plain script or the user's browser outside every run still answers. Made-up processes and trees, a
// scratch state folder of its own (HQ and every other HQ_ variable dropped before any import), no server of the
// product started.
//   A. runTreeOf: a run's root, its child and grandchild are in its tree; a stranger and a process older than its
//      claimed parent are not
//   B. runPeer: no socket (an in-process call) and no recorded run pass without a lookup; while a run is recorded a
//      sender that cannot be read, a process list that cannot be read and a sender already gone are refused; a sender
//      inside a run is refused in words naming the run; one outside passes; the lookup gets the two ports in order
//   C. answerKind and answerRefusal: approve and answer (text alone is an answer) are checked, the other decisions never
//      ask; the refusal starts with PEER_REFUSED
//   D. peerRows, and on Windows one live loopback request: its sender is this very process
// Prints PASS or FAIL per check and "<n> passed, <m> failed"; exits 0 only with no FAIL.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-proof-'));
for (const k of Object.keys(process.env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete process.env[k];
process.env.HQ_ENV = path.join(SCRATCH, 'state');
process.env.HQ_REAL_ENV = ROOT;
fs.mkdirSync(process.env.HQ_ENV, { recursive: true });
const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const PT = await mod('tools/lib/proctree.mjs');
const PP = await mod('tools/lib/peer-proof.mjs');

let pass = 0, fail = 0;
function check(name, ok, detail = '') { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 600)})` : ''}`); return ok; }
const J = (v) => JSON.stringify(v);
const T0 = Date.now() - 60000;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const proc = (pid, ppid, s, name = 'node.exe') => ({ pid, ppid, name, commandLine: `${name} made-up`, created: at(s) });
const REC = { key: 'k/work/100', seat: 'slot-2', task: '20260101-0000-abcd', part: 3, role: 'work', rootPid: 100, recordedAt: at(0), members: [] };
const PROCS = [proc(100, 9, 0, 'claude.exe'), proc(200, 100, 2, 'bash.exe'), proc(300, 200, 3), proc(400, 9, 1), proc(500, 300, -30)];

// A. runTreeOf
check('A1 the root, its child and its grandchild are in the run tree', [100, 200, 300].every((p) => PT.runTreeOf(p, PROCS, [REC]) === REC));
check('A2 a stranger is in no run tree', PT.runTreeOf(400, PROCS, [REC]) === null);
check('A3 a process older than the parent it names is not counted below it (a pid taken again)', PT.runTreeOf(500, PROCS, [REC]) === null);
check('A4 with no recorded tree nothing is in one', PT.runTreeOf(300, PROCS, []) === null);

// B. runPeer
const req = (remotePort = 51000, localPort = 7310) => ({ socket: { remotePort, localPort } });
let asked = [];
const peerIs = (pid) => async (...a) => { asked.push(a); return pid; };
const listed = async () => PROCS;
const one = () => [REC];
asked = [];
check('B1 a request with no socket (an in-process call) passes without a lookup', (await PP.runPeer({}, { trees: one, peer: peerIs(300), list: listed })) === null && asked.length === 0);
check('B2 with no recorded run it passes without a lookup', (await PP.runPeer(req(), { trees: () => [], peer: peerIs(300), list: listed })) === null && asked.length === 0);
asked = [];
let hit = await PP.runPeer(req(51000, 7310), { trees: one, peer: peerIs(300), list: listed });
check('B3 a sender inside a run is refused in words naming the run', hit?.pid === 300 && hit.why === 'process 300 is inside a run (slot-2, task 20260101-0000-abcd, part 3)', J(hit));
check('B4 the lookup gets the request\'s remote port, then the server\'s own port', J(asked) === J([[51000, 7310]]), J(asked));
check('B5 a sender outside every run passes', (await PP.runPeer(req(), { trees: one, peer: peerIs(400), list: listed })) === null);
hit = await PP.runPeer(req(), { trees: one, peer: peerIs(null), list: listed });
check('B6 while a run is recorded, a sender that cannot be read is refused', hit?.pid === null && /could not be read/.test(hit.why), J(hit));
hit = await PP.runPeer(req(), { trees: one, peer: peerIs(400), list: async () => { throw new Error('made-up listing failure'); } });
check('B7 while a run is recorded, a process list that cannot be read is refused', hit?.pid === 400 && /process list could not be read/.test(hit.why), J(hit));
hit = await PP.runPeer(req(), { trees: one, peer: peerIs(777), list: listed });
check('B8 a sender gone before the check is refused', hit?.pid === 777 && /gone before it could be checked/.test(hit.why), J(hit));

// C. answerKind and answerRefusal
const kinds = [{ decision: 'Approve' }, { text: 'go on' }, { decision: 'deny', text: 'no' }, { decision: 'park' }, {}, null].map(PP.answerKind);
check('C1 answerKind reads the decision as replyTask does: text alone is an answer', J(kinds) === J(['approve', 'answer', 'deny', 'park', '', '']), J(kinds));
let checks = 0;
const refuse = async () => { checks++; return { pid: 300, why: 'process 300 is inside a run (slot-2)' }; };
const words = await PP.answerRefusal(req(), { decision: 'approve' }, { check: refuse });
check('C2 an approve from inside a run gets the refusal, which starts with PEER_REFUSED', words === `${PP.PEER_REFUSED}: process 300 is inside a run (slot-2); nothing changed` && checks === 1, words);
check('C3 an answer (text alone) from inside a run is refused too', typeof (await PP.answerRefusal(req(), { text: 'yes, merge it' }, { check: refuse })) === 'string' && checks === 2);
const others = [];
for (const d of ['deny', 'dismiss', 'park']) others.push(await PP.answerRefusal(req(), { decision: d }, { check: refuse }));
check('C4 deny, dismiss and park never ask the proof', J(others) === J([null, null, null]) && checks === 2, J({ others, checks }));
check('C5 an approve from outside every run passes', (await PP.answerRefusal(req(), { decision: 'approve' }, { check: async () => null })) === null);

// D. peerRows and one live loopback request
const rows = PT.peerRows(51000, 7310);
check('D1 peerRows asks for the client\'s own open row: its local port is the request\'s remote port', /-LocalPort 51000 -RemotePort 7310 -State Established/.test(rows) && /OwningProcess/.test(rows), rows);
if (process.platform === 'win32') {
  const srv = http.createServer(async (rq, rs) => { rs.end(String(await PT.peerPid(rq.socket.remotePort, rq.socket.localPort))); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const got = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: srv.address().port, path: '/', agent: false }, (rs) => { let s = ''; rs.on('data', (d) => { s += d; }); rs.on('end', () => resolve(s)); }).on('error', (e) => resolve(`error ${e.message}`));
  });
  srv.close();
  check('D2 live: the sender of a loopback request to a server in this process is this process', Number(got) === process.pid, `${got} vs ${process.pid}`);
} else check('D2 elsewhere than Windows peerPid reads nothing (no run tree is recorded there either)', (await PT.peerPid(51000, 7310)) === null);

try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch {}
console.log(`\npeer-proof: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
