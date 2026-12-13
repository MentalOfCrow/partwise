# Modes

Three modes, `day`, `night` and away, in `runtime/modes.json`. Away is stored and answered as `vacation`; a POST may call it `away`. Night and away can switch on by schedule: the server checks every 30 seconds, on this machine's own clock and time zone. Served by `tools/lib/api/modes.mjs`, with the file logic in `tools/lib/modes.mjs`.

## GET /api/v2/modes

- **Request:** no body.
- **Answer:** 200, the file with every missing key filled in, plus `scheduleProblems`: `{ "night": "<why>" }` when the night schedule can never switch (its start equals its end), else `{}`.
- **Access:** a read, see [access.md](access.md).

A fresh state folder:

```json
{
  "version": 1,
  "active": "day",
  "since": null,
  "by": null,
  "paused": { "on": false, "since": null, "by": null },
  "modes": {
    "day": { "flags": { "outsideProject": false, "browser": false } },
    "night": {
      "projects": [],
      "flags": { "outsideProject": false, "browser": false },
      "schedule": { "enabled": false, "start": null, "end": null },
      "fableNightlyCapPct": 30,
      "maxWorkers": 4,
      "maxBrowserParts": 1
    },
    "vacation": {
      "projects": [],
      "flags": { "outsideProject": false, "browser": false },
      "schedule": { "enabled": false, "from": null, "to": null },
      "fableNightlyCapPct": 30,
      "maxWorkers": 4,
      "maxBrowserParts": 1
    }
  },
  "scheduleProblems": {}
}
```

What reads what, so you know which knobs do something today:

| Key | Who reads it |
|---|---|
| `active`, `since`, `by` | Everything that asks for the mode. `since` and `by` change only when `active` does. |
| `paused` | The kill switch. Written by [pause.md](pause.md), never by this route. |
| `flags.browser` | The guard: while it is off in the active mode, browser tools are denied (rule `browser-off`). |
| `flags.outsideProject` | Stored and checked. The guard's path fence has no outside-writes mode, so it changes nothing. |
| `schedule` | The server's 30-second check. Night: `enabled`, `start` and `end` as `HH:MM` in 24-hour local time; both are `null` until you set them. Away: `enabled`, `from` and `to` as `YYYY-MM-DD`, an ISO date-time or `null`. |
| `projects` | Stored and checked: project ids, held against `context/projects.json` in the state folder when that file exists. |
| `maxWorkers`, `maxBrowserParts`, `fableNightlyCapPct` | Stored and range-checked (1 to 20, 0 to 5, 0 to 100). No mode changes the number of run slots: that is `runSlots` in your config. |

## POST /api/v2/modes

A partial edit: one write, one version bump and one event for the whole body, and no write at all when nothing changes.

- **Request:** any of these keys, and no others:
  - `active`: `day`, `night` or `away` (or `vacation`);
  - `mode` plus at least one of `schedule`, `projects`, `flags`, `fableNightlyCapPct`, `maxWorkers`, `maxBrowserParts`: the edit for that mode. Day takes `flags` only. Flags and schedules merge into what is there; other keys replace;
  - `by`: `user`, `main` or `seat`. Left out, it is `user` when the request carries an Origin header, else `unknown`. The server has already refused an Origin that is not its own, but any caller with the token can send its own, so the header is a label and proves no page.
- **Answer:** 200, the same shape as the GET, after the write.
- **Events:** one per write: `mode-changed` when `active` switched, `mode-updated` otherwise, naming who and each changed key with its old and new value.
- **Errors:** 400 with one message, and nothing written: an unknown key, a bad value, a per-mode key without `mode`, a day edit with more than flags, an enabled away schedule without both dates, a `to` that is not after `from`, or a night start equal to its end. A method other than GET or POST gets 404 `no route`.
- **Access:** a change, see [access.md](access.md).

Switch to night and turn its schedule on:

```json
{ "active": "night" }
```

```json
{ "mode": "night", "schedule": { "enabled": true, "start": "22:00", "end": "07:00" } }
```

Of the per-mode knobs, only the `browser` flag has teeth today. The rest wait for a reader.
