# Health

Two ways to ask how things are: a plain line that says the server is up, and the full picture the Health page draws.

## GET /health

The liveness check. `partwise start` waits for it before it calls a start good, and anything that only needs "is it up" can use it too.

- **Request:** nothing. Outside `/api`, so no `X-HQ-Token`; the Host check and the LAN rule from [access.md](access.md) still apply.
- **Answer:** 200, `text/plain`: `partwise ok <the first 7 characters of the commit the server started on>`, or `partwise ok unknown` outside a git checkout. When the code on disk has moved to another commit since the start, the line goes on to say so: restart the server to run the new code. The `X-HQ-SHA` header carries the full commit.
- **Errors:** 405 `method not allowed` for anything but GET and HEAD.

```text
partwise ok 1234567
```

## GET /api/v2/health

The server's heartbeat plus the checks behind the Health page. Read only.

- **Request:** no body. Query, all optional: `history=all` (every history row of the last 24 hours instead of the newest 120), `memory=1` (adds `memory` when this build has a memory reader; it has none yet, so nothing is added), `profile=1` (adds `loopProfile`, the server's busy time per route and timer).
- **Answer:** 200, one object:

| Key | What it holds |
|---|---|
| `time`, `pid`, `port`, `commit`, `diskCommit`, `workers`, `staleCode` | The last heartbeat, `runtime/health.json`: when it was written, by which process and port, the commit the server runs and the one on disk, how many runs were going, and whether the code on disk moved. Every one is `null` until a heartbeat is written. |
| `disk` | The heartbeat's free space on the state folder's volume, once it has one. |
| `heartbeatAgeSec` | Seconds since that heartbeat, or `null`. |
| `ok` | True when the heartbeat is under 180 seconds old and the server's event loop is not lagging. |
| `eventLoopLagMs`, `rssMB`, `phasesMs`, `spawnsPerMin`, `loopBlocks` | The server's own loop readings: event-loop lag, its memory in MB, busy time per phase, child processes started per minute, and the slow blocks that decide `ok`. Left out on a test state folder. |
| `caps` | From the heartbeat: the run slots in force as `maxWorkers` (K, your `runSlots`) and the active `mode`. Left out on a test state folder. |
| `history` | One row a minute from `runtime/health-history.jsonl`: memory, disk and process counts. |
| `checks` | `taskQueue` (`{ waiting }`: queued or waiting parts of open tasks, or `null` before there is a tasks folder), `disk` (`{ freePct, freeBytes }` or `null`) and `guardTimeouts` (guard hook timeouts: the last hour, the last 24 hours by hour, the peak). |
| `procSweep`, `gpu` | Added once the orphan-process sweep or the GPU reader has a reading. |

The heartbeat is written every 60 seconds by the server on the default port (or one on a test state folder). A server on any other port writes none: it reads the heartbeat of a default-port server on the same state folder, and without one its `ok` stays false.

- **Errors:** 405 for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

On a fresh state folder, before the first heartbeat (the loop readings left out for length):

```json
{
  "time": null,
  "pid": null,
  "port": null,
  "commit": null,
  "diskCommit": null,
  "workers": null,
  "staleCode": null,
  "heartbeatAgeSec": null,
  "ok": false,
  "history": [],
  "checks": {
    "taskQueue": null,
    "disk": null,
    "guardTimeouts": { "lastHour": 0, "deniedLastHour": 0, "perHour": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "peak": 0, "since": "2026-01-14T09:30:00.000Z" }
  }
}
```

A health page that admits which of its checks are still empty. Rarer than you would think.
