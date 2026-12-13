# Overview

## GET /api/v2/overview

Everything the Overview page shows, in one read: what needs you, what is running, how full the run slots are, whether a limit holds new starts, the mode, the open tasks and the server's health. Built from the files in the state folder by `tools/lib/api/overview.mjs`.

- **Request:** no body, no query.
- **Answer:** 200, an object with exactly these eight keys, in this order:

| Key | What it holds |
|---|---|
| `needsYou` | `{ count, top }`: how many items wait for you, and the first five as `{ kind, id, title, since, task, part }`. The same list [needs-you.md](needs-you.md) serves; `count` is `null` only while that list cannot be built. |
| `runs` | The live runs, oldest first: `{ task, part, kind, slot, title, since }`, where `kind` is `work` or `critic` and `slot` is the run slot it holds. |
| `slots` | `{ total, busy, free }` for the run-slot pool. `total` is K. |
| `limit` | The limit reading as the start gate reads it: `held` (true, false, or `null` while the reading cannot be read), `until` (the reset time while held), `reason` (one plain line), `unreadable` (why it cannot be read, else empty) and `reading` (`{ session, week }`, each `{ pct, resetsAt }` or `null`; `null` before any reading). |
| `mode` | `runtime/modes.json` in short: `{ active, since, by, paused: { on, since, by } }`. A missing file is the defaults: `day`, not paused. A file that is there but cannot be read (empty, not JSON, not a JSON object, or unreadable) is pause state unknown and treated as paused, as the pause switch treats it: `paused` is then `{ on: true, since: null, by: null, unknown: true, reason }`, where `reason` is one plain line telling you to fix or remove the file, and `active` reads `day`. See [modes.md](modes.md) and [pause.md](pause.md). |
| `tasks` | The open tasks among the newest ones, newest first: `{ id, title, status, parts: { total, done, running, queued, waiting, failed }, pct }`. A task whose only open parts sit at a revise limit, or wait behind one, says `waiting_on_main`: it waits on a person. |
| `health` | `{ heartbeatAgeSec, staleCode, commit, diskCommit, ok }`, the short form of [health.md](health.md). |
| `time` | When this answer was made. |

- **Errors:** 405 for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

The limit reading comes only from what the CLI itself prints about its limits (`tools/lib/usage.mjs`); there is no other source. With no reading yet, nothing is held.

A fresh state folder, with the default five slots:

```json
{
  "needsYou": { "count": 0, "top": [] },
  "runs": [],
  "slots": { "total": 5, "busy": 0, "free": 5 },
  "limit": { "held": false, "until": null, "reason": "no limit reading yet", "unreadable": "", "reading": null },
  "mode": { "active": "day", "since": null, "by": null, "paused": { "on": false, "since": null, "by": null } },
  "tasks": [],
  "health": { "heartbeatAgeSec": null, "staleCode": null, "commit": null, "diskCommit": null, "ok": false },
  "time": "2026-01-15T09:30:00.000Z"
}
```

A busy one, with made-up values:

```json
{
  "needsYou": { "count": 1, "top": [{ "kind": "land-approval", "id": "land:20260115-0930-a1b2/1@1234567890ab", "title": "Add the export button", "since": "2026-01-15T10:12:00.000Z", "task": "20260115-0930-a1b2", "part": 1 }] },
  "runs": [{ "task": "20260115-0930-a1b2", "part": 2, "kind": "work", "slot": "slot-1", "title": "Write the export tests", "since": "2026-01-15T10:05:00.000Z" }],
  "slots": { "total": 5, "busy": 1, "free": 4 },
  "limit": { "held": false, "until": null, "reason": "no limit is in force", "unreadable": "", "reading": { "session": { "pct": 24, "resetsAt": "2026-01-15T13:00:00.000Z" }, "week": { "pct": 41, "resetsAt": "2026-01-19T08:00:00.000Z" } } },
  "mode": { "active": "day", "since": null, "by": null, "paused": { "on": false, "since": null, "by": null } },
  "tasks": [{ "id": "20260115-0930-a1b2", "title": "Add an export button to project-a", "status": "running", "parts": { "total": 3, "done": 1, "running": 1, "queued": 1, "waiting": 0, "failed": 0 }, "pct": 33 }],
  "health": { "heartbeatAgeSec": 12, "staleCode": false, "commit": "1234567890abcdef1234567890abcdef12345678", "diskCommit": "1234567890abcdef1234567890abcdef12345678", "ok": true },
  "time": "2026-01-15T10:15:00.000Z"
}
```
