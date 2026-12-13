// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Port constants (the HQ_PORTS lease is tools/lib/port-lease.mjs, which re-exports these). Constants
// only: no logic, no I/O, nothing to configure (tests/lib/free-port.mjs reads them).
//   SCRATCH_RANGE    the ports scratch servers and suites use; being in it never allows a kill on its own
//   HQ_SERVER_PORT   the default server port: partwise start and tools/hq.mjs serve when no port is given
//   PROTECTED_PORTS  no seat ever stops a process listening on one of these, whatever its lease says
//                    (the default server port)
export const SCRATCH_RANGE = Object.freeze({ from: 7320, to: 7399 });
export const HQ_SERVER_PORT = 7310;
export const PROTECTED_PORTS = Object.freeze([HQ_SERVER_PORT]);
