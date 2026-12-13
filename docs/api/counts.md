# Counts

## GET /api/v2/counts

Every number the dashboard's chrome shows (badges, tiles, page totals) from one snapshot, stamped with a `rev` that rises whenever any field changes. Each open page asks for it every few seconds, so it is built to be cheap: the snapshot is rebuilt at most once a second, and the Needs you count comes from that list's own two-second cache. Served by `tools/lib/api/counts.mjs`.

- **Request:** no body, no query.
- **Answer:** 200, these thirteen keys in this order:

| Key | What it holds |
|---|---|
| `rev` | Rises on every change of any field: the larger of the last `rev` plus one and the wall clock in milliseconds, so it only goes up, across a restart too. Compare it, do not do maths on it. |
| `at` | When this snapshot was taken. |
| `needsYou` | The count of the Needs you list ([needs-you.md](needs-you.md)), never counted a second time, so the badge and the list cannot disagree. |
| `ops` | Always 0: only you answer items. |
| `running` | Open tasks, minus the ones in `waitingOnMain`: the Tasks badge. |
| `waitingOnMain` | Open tasks whose only open parts sit at a revise limit, or wait behind such a part. They run nothing until a person steps in. The two add up to the open tasks. |
| `working` | The runs in flight: the length of `runs`. |
| `freeSeats` | The free run slots: the same number as `slots.free`. The dashboard's tiles and live rules read it. |
| `queued` | Always 0 in this build: nothing queues outside the tasks. |
| `runs`, `slots`, `limit` | The same builder and shapes as [overview.md](overview.md). |
| `partial` | The sources that failed this time, from `needs-you`, `tasks` and `runs`. Their fields read 0, an empty list, an empty pool and a limit that cannot be read. A failed source is never an error. |

- **Errors:** 405 for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

A fresh state folder:

```json
{
  "rev": 1768469400000,
  "at": "2026-01-15T09:30:00.000Z",
  "needsYou": 0,
  "ops": 0,
  "running": 0,
  "waitingOnMain": 0,
  "working": 0,
  "freeSeats": 5,
  "queued": 0,
  "runs": [],
  "slots": { "total": 5, "busy": 0, "free": 5 },
  "limit": { "held": false, "until": null, "reason": "no limit reading yet", "unreadable": "", "reading": null },
  "partial": []
}
```

Poll this, not the overview. Your fans will thank you.
