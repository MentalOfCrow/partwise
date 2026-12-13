# Events

The event log: one JSON line per event in `runtime/events.jsonl` in the state folder, written by the server, the guard hook, the land step and the rest. The file rotates at 5 MB, and rotated files older than 14 days are deleted. Served by `tools/lib/api/events.mjs` from `tools/lib/events.mjs`.

An event is `{ time, type, level, seat, task, part, text }`, and a writer may add keys after `text`:

- `time` rises with every event a process writes, and the stream below uses it as the event id;
- `type` is lowercase words joined by hyphens, such as `pause-on`, `mode-changed` or `revise-limit`;
- `level` is `info`, `warn` or `high`;
- `seat` is the label of the run it is about (or `null`), and `task` and `part` say which part, when it is about one;
- `text` is one plain line of at most 1,000 characters.

## GET /api/v2/events

- **Request:** no body. Query, all optional:
  - `since`: an ISO date-time with a zone, such as `2026-01-15T09:30:00.000Z`. Only events after it.
  - `level`: `info`, `warn` or `high`. That level and above.
  - `limit`: a whole number from 1 up; 200 by default, 1,000 at most.
- **Answer:** 200 `{ "events": [...], "now": "<iso time>" }`, oldest first. With `since`, the first `limit` events after it; without, the newest `limit` events. It reads the newest rotated file too when the current one does not reach back far enough.
- **Errors:** 400 for a bad `since`, `level` or `limit`, with the fix in the message. 405 for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

```json
{
  "events": [
    { "time": "2026-01-15T10:30:00.000Z", "type": "pause-on", "level": "high", "seat": null, "task": null, "part": null, "text": "Kill switch on: no new runs, 0 runs stopped" }
  ],
  "now": "2026-01-15T10:31:00.000Z"
}
```

## GET /api/v2/events/stream

The same log, live, as server-sent events.

- **Request:** no body. Query: `since`, `level` and `limit`, checked as above. A `Last-Event-ID` header (an event's `time`) wins over `since`, so a client that reconnects picks up after the last event it saw.
- **Answer:** 200, `text/event-stream`. It opens with a comment line and `retry: 5000`, replays from `since` or `Last-Event-ID` when given (at most 20,000 events), then sends each new event as it lands. A comment line every 25 seconds keeps the connection open. A client that falls more than 1 MB behind is dropped, and reconnects with `Last-Event-ID`.
- **Errors:** as above.
- **Access:** a read, so the client has to send `X-HQ-Token`, which means one that can set a request header. See [access.md](access.md).

One event on the wire:

```text
id: 2026-01-15T10:30:00.000Z
event: pause-on
data: {"time":"2026-01-15T10:30:00.000Z","type":"pause-on","level":"high","seat":null,"task":null,"part":null,"text":"..."}
```

Point `curl -N` at it with the token and you have a live log viewer. Low bar, cleared.

## Weekly reserve events

The weekly reserve ([reserve.md](reserve.md)) writes four types. Each adds `signIn`, the id of the sign-in it is about, after `text`:

| Type | Level | When | Extra keys |
|---|---|---|---|
| `reserve-hold` | `info` | The reserve starts holding new parts. | `signIn`, `line`, `floorPct`, `leftPct` |
| `reserve-release` | `info` | It stops holding them. | `signIn`, `floorPct`, `leftPct` |
| `reserve-setting` | `info` | A write changed the reserve or the `lastResort` flag, from the API or `partwise reserve`. | `signIn`, `by`, `changed`, and the new value of each changed key |
| `reserve-override` | `warn` | One part may start while the reserve holds; `task` and `part` name it. | `signIn`, `by` |

Hold and release come on a change only, never once per tick.
