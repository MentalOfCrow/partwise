// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The peer-process proof for the user's own answers over HTTP: a yes to a landing or a resume of a guard hold
// (POST /api/v2/needs-you/ack, tools/lib/api/needs-you.mjs) and an approve or an answer on the reply route
// (POST /api/tasks/<id>/reply, tools/lib/dispatch.mjs) are refused when the process that sent them is in or below a
// recorded run tree (tools/lib/proctree.mjs, runtime/proctrees.json): a run, and anything it started, never answers for
// the user. The sender is the process that owns the client side of the request's loopback connection (proctree.mjs
// peerPid). The token and an Origin header prove nothing here: a script on this machine can read the token from the page
// and send any Origin. While a run is recorded, a sender that cannot be read, a process list that cannot be read and a
// sender that is gone before the check are refused too (the user's browser is none of these; a retry works).
// Limits: run trees are recorded on Windows only (proctree.mjs), so elsewhere this proof is absent and the user-only rule
// rests on the by and the Origin alone. A process a run starts outside its own tree (through a scheduler or a management
// service, so that its parent is not in the run) is not in the tree either.
//   runPeer(req, { trees, peer, list })  null when no recorded run sent it (or the request has no socket: an in-process
//                                        call); else { pid, why }, why in plain words for the refusal
//   answerKind(body)                     the reply route's decision as replyTask reads it ('approve', 'answer', ... or '')
//   answerRefusal(req, body, { check })  the 403 words for an approve or an answer runPeer refuses, else null
//   PEER_REFUSED                         the first words of every refusal
import { peerPid, listProcesses, readTreeRecords, runTreeOf } from './proctree.mjs';

export const PEER_REFUSED = 'only the user can give this answer, never a process inside a Partwise run';

export async function runPeer(req, { trees = readTreeRecords, peer = peerPid, list = listProcesses } = {}) {
  const remote = req?.socket?.remotePort, local = req?.socket?.localPort;
  if (!Number.isInteger(remote) || !Number.isInteger(local)) return null;
  const recs = trees();
  if (!recs.length) return null;   // no run is recorded: nothing to be inside
  const pid = await peer(remote, local);
  if (!pid) return { pid: null, why: 'the process that sent it could not be read' };
  let procs;
  try { procs = await list(); } catch { return { pid, why: 'the process list could not be read' }; }
  if (!procs.some((p) => p.pid === pid)) return { pid, why: 'the process that sent it was gone before it could be checked' };
  const rec = runTreeOf(pid, procs, recs);
  if (!rec) return null;
  const where = [rec.seat, rec.task && `task ${rec.task}`, rec.part && `part ${rec.part}`].filter(Boolean).join(', ');
  return { pid, why: `process ${pid} is inside a run${where ? ` (${where})` : ''}` };
}

export function answerKind(b) {
  const decision = typeof b?.decision === 'string' ? b.decision.trim().toLowerCase() : '';
  return decision || (typeof b?.text === 'string' && b.text.trim() ? 'answer' : '');
}

export async function answerRefusal(req, b, { check = runPeer } = {}) {
  if (!['approve', 'answer'].includes(answerKind(b))) return null;
  const hit = await check(req);
  return hit ? `${PEER_REFUSED}: ${hit.why}; nothing changed` : null;
}
