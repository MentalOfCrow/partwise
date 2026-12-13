// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The port a test suite starts its servers on. Suites that start servers take their base port from here instead of a
// literal, so two copies on two HQ_PORTS leases never collide and no two suites share a default.
//
//   testPort({ count = 1, argv, env })  async -> the base port, in this order:
//       1. --port <p> among the arguments
//       2. HQ_TEST_PORT
//       3. the first port of the HQ_PORTS lease (<a>-<b>, dispatch.mjs sets it per part) when it holds count ports
//       4. a run of count consecutive free pool ports (tools/lib/port-lease.mjs poolPorts, a bind on 127.0.0.1), the
//          scan starting at a random pool port and wrapping (then the plain scan), leaving out every port leased to a
//          live part (runtime\port-leases.json of the live HQ folder, read only; tools/lib/port-lease.mjs liveEnv, never
//          config.mjs: this runs before a suite sets its scratch HQ_ENV, and an early config.mjs import would pin its
//          ENV to the folder the suite was started from). The bind is only a look, so suites started with no port at
//          the same time (the lander's trial, a critic run, a hand run) all took the first free port and met there;
//          the random start keeps them apart.
//     Throws when nothing gives a port. A suite that uses PORT + 1 .. PORT + n - 1 passes count: n.
//   freshPort(port, { count = 1, argv, env })  async -> the port to bind now. A step 4 pool port was only a look, so a
//                                        suite that binds it well after testPort (in-process sections first) calls
//                                        this right before it starts its server: port .. port + count - 1 all still
//                                        free -> port, else a new testPort pick. A port from steps 1 to 3 comes back
//                                        as it is (it was given; the suite's own port check decides), so pass the argv
//                                        and env testPort had (a suite that clears HQ_* in between keeps a copy). A
//                                        suite that found a pool port free, then ran its in-process sections first, can
//                                        find it taken by another run when its server starts: this looks again.
//   portAllowed(port, { count = 1, ranges = [], env })  true when port .. port + count - 1 all sit inside the
//                                        HQ_PORTS lease, or are all lease-pool ports, or all sit inside one of
//                                        ranges ([from, to] pairs: a suite's own older range); never a protected port
//                                        (PROTECTED_PORTS). A suite that range-checks its port uses this, so its own
//                                        lease (or testPort's pool fallback) always passes.
//   portNote(port)                       ' (HQ_PORTS a-b)' when the suite runs on a lease, else ' (port p)': for the
//                                        result line, so two copies on two leases can be told apart
//   NEVER                                the default server port (tools/lib/ports.mjs HQ_SERVER_PORT): testPort never
//                                        returns it, whatever asked for it
import { randomInt } from 'node:crypto';
import { leaseFromEnv, leaseText, freeRun, readLeases, liveEnv, poolPorts, portFree, HQ_SERVER_PORT, PROTECTED_PORTS } from '../../tools/lib/port-lease.mjs';

export const NEVER = HQ_SERVER_PORT;
const num = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== NEVER ? n : 0; };

// testPort steps 1 to 3: the port given by --port, HQ_TEST_PORT or the lease; 0 when none gives one (step 4)
function givenPort(count, argv, env) {
  const i = argv.indexOf('--port');
  if (i >= 0) { const p = num(argv[i + 1]); if (p) return p; throw new Error(`--port ${argv[i + 1]}: use a port from 1024 to 65535, never ${NEVER}`); }
  if (env.HQ_TEST_PORT) { const p = num(env.HQ_TEST_PORT); if (p) return p; }
  const lease = leaseFromEnv(env);
  if (lease && lease.to - lease.from + 1 >= count && num(lease.from)) return lease.from;
  return 0;
}
export async function testPort({ count = 1, argv = process.argv.slice(2), env = process.env } = {}) {
  const given = givenPort(count, argv, env);
  if (given) return given;
  const lease = leaseFromEnv(env);
  let skip = [];
  try { skip = (await readLeases({ env: liveEnv(env) })).flatMap((r) => Array.from({ length: r.to - r.from + 1 }, (_, k) => r.from + k)); } catch {}
  // the start is drawn from the unleased ports, so a leased block does not hand its share to the port after it
  const open = poolPorts().filter((p) => !skip.includes(p)), k = open.length ? randomInt(open.length) : 0;
  const run = await freeRun(count, { pool: [...open.slice(k), ...open.slice(0, k)] }) || await freeRun(count, { skip });   // the plain scan finds a run across the wrap
  if (!run) throw new Error(`no run of ${count} free pool ports${lease ? ` (the HQ_PORTS lease ${leaseText(lease)} is too small)` : ''}`);
  return run.from;
}
export async function freshPort(port, { count = 1, argv = process.argv.slice(2), env = process.env } = {}) {
  if (givenPort(count, argv, env)) return port;
  for (let k = 0; k < count; k++) if (!(await portFree(port + k))) return testPort({ count, argv, env });
  return port;
}
export function portAllowed(port, { count = 1, ranges = [], env = process.env } = {}) {
  if (!Number.isInteger(port)) return false;
  const ps = Array.from({ length: count }, (_, k) => port + k);
  if (ps.some((p) => PROTECTED_PORTS.includes(p))) return false;
  const lease = leaseFromEnv(env);
  if (lease && ps.every((p) => p >= lease.from && p <= lease.to)) return true;
  const pool = new Set(poolPorts());
  if (ps.every((p) => pool.has(p))) return true;
  return ranges.some(([a, b]) => ps.every((p) => p >= a && p <= b));
}
export function portNote(port, env = process.env) {
  const lease = leaseFromEnv(env);
  return lease && port >= lease.from && port <= lease.to ? ` (HQ_PORTS ${leaseText(lease)})` : ` (port ${port})`;
}
