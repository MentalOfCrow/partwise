# Pause

## POST /api/v2/pause

The kill switch. Pausing writes `paused` into `runtime/modes.json` and stops every run this server's dispatcher holds; while paused, the dispatcher stops runs and starts none on each tick, so a dispatcher in another server follows within one tick. Resuming lets dispatch start again. Served by `tools/lib/api/pause.mjs`, with the file logic in `tools/lib/pause.mjs`.

- **Request:**
  - pause: `{ "on": true, "confirm": "PAUSE" }`. The confirm is typed out on purpose.
  - resume: `{ "on": false }`.
- **Answer:** 200 `{ "paused": { "on", "since", "by" }, "stopped": <runs stopped> }`. `since` is when the pause began (pausing again keeps the first time), and `by` names who did it, which for this route is always the user. `stopped` is 0 on a resume, and 0 on a server whose dispatcher holds no runs.
- **Events:** one per call, `pause-on` (level `high`) or `pause-off` (level `info`), naming what changed.
- **Errors:** 400 `on must be true or false`; 400 when pausing without `"confirm": "PAUSE"`; 405 for any method but POST.
- **Access:** a change, see [access.md](access.md).

```json
{ "paused": { "on": true, "since": "2026-01-15T10:30:00.000Z", "by": "<you>" }, "stopped": 0 }
```

There is no GET here. The pause state is the `paused` block of [modes.md](modes.md), and the overview carries it as `mode.paused` ([overview.md](overview.md)).

Two things that are not this route:

- `partwise pause` and `partwise resume` do the same through `tools/lib/pause.mjs` with no server, and record `cli` as who did it.
- A spend hold from the budget (`tools/lib/budget.mjs`) is a separate pause. A resume, here or from the CLI, does not lift it.
