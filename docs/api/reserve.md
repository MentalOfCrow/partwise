# Weekly reserve

Holds back part of your own weekly Claude Code allowance. Near the weekly reset, while too little of the week is left, Partwise starts nothing new; work already running finishes. It ships off: the reserve starts off, with no floors, and nothing holds until you turn it on.

Partwise keeps one reserve, for your own sign-in: id `main`, label `Your sign-in`. The setting lives in `runtime/hq-config.json` in the state folder, as that sign-in's `reserve`, beside its `lastResort` flag (below). Served by `tools/lib/api/reserve.mjs`, with the logic in `tools/lib/weekly-reserve.mjs` and the rule in `dashboard/lib/reserve-rule.js`, the one copy the server, the CLI and the dashboard all use.

## The rule

The setting is `{ "enabled", "floors", "startMarginPct", "staleMinutes" }`. A floor row is `{ "daysBeforeReset": 1 to 7, "keepLeftPct": 0 to 90 }`: how much of the week to keep left with that many days to go.

- Days left is the time to the reset in whole days, rounded up, so the last 24 hours are day 1. Today's floor is the row with the fewest days that still covers the days left; further out than every row, the largest row's floor.
- A new part starts only while the week left minus today's floor is at least the start margin (3 percent by default). A reading that is missing, cannot be used, is older than `staleMinutes` (60 by default) or is from before the reset holds the start until a fresh one comes in.

With floors 3:30, 2:10 and 1:2, Partwise keeps 30 percent of the week left while 3 or more days remain, 10 percent with 2 days to go, and 2 percent on the last day. These are example numbers: no floor is set until you set one.

Where the reading comes from: the weekly limit lines the runs print (`tools/lib/usage.mjs`), and, while a reserve is on with floors and its reading is stale, one short `claude -p /usage` read that makes no model call (`tools/lib/usage-read.mjs`). A sign-in that uses an API key sends no weekly reading, so a reserve that is on with floors holds there. The hold is a gate of the slot scheduler (`tools/lib/slots.mjs`), after memory and disk; the fresh read and the hold and release events come from the process that dispatches.

## GET /api/v2/reserve

- **Request:** no body.
- **Answer:** 200 `{ "now", "limits", "rows" }`. `limits` are the bounds and defaults a form checks before it sends. One row per id:

| Key | What it is |
|---|---|
| `id`, `label` | The sign-in, such as `main` and `Your sign-in`. |
| `on` | The setting is valid and switched on. |
| `settings` | The setting as stored (floors sorted by days, defaults filled), or `null`: none set, or one that is not valid, which counts as off. |
| `lastResort` | A stored flag: it is stored and returned, and it changes no pick. Every run slot runs under your one sign-in, so the slots keep their order either way. The dashboard does not show it. |
| `reading` | `ok`, `missing` or `bad`. |
| `usedPct`, `leftPct` | The week used and left, or `null` without a reading. |
| `resetAt`, `readingAt` | The weekly reset and the time of the reading, ISO times, or `null`. |
| `stale` | The reading is too old to go by. |
| `daysLeft`, `floorPct` | Days to the reset and today's floor; `floorPct` is `null` with no floors. |
| `next` | `{ "at", "floorPct", "words" }`: when today's floor changes and to what, or `null`. `words` is that time in your own time zone. |
| `held`, `until` | Nothing new starts, and until when (the next floor change, else the reset). |
| `line`, `chip` | Why it holds, in one line (`''` when open), and the status in a few words. |

- **Access:** a read, see [access.md](access.md). It asks for no fresh reading and writes nothing.

```json
{
  "now": "2026-01-15T10:30:00.000Z",
  "limits": { "daysMin": 1, "daysMax": 7, "keepMin": 0, "keepMax": 90, "marginMin": 0, "marginMax": 20, "marginDefault": 3, "staleMin": 5, "staleMax": 1440, "staleDefault": 60, "maxRows": 7 },
  "rows": [
    {
      "id": "main", "label": "Your sign-in", "on": true,
      "settings": { "enabled": true, "floors": [{ "daysBeforeReset": 1, "keepLeftPct": 2 }, { "daysBeforeReset": 2, "keepLeftPct": 10 }, { "daysBeforeReset": 3, "keepLeftPct": 30 }], "startMarginPct": 3, "staleMinutes": 60 },
      "lastResort": false,
      "reading": "ok", "usedPct": 78, "leftPct": 22,
      "resetAt": "2026-01-18T07:30:00.000Z", "readingAt": "2026-01-15T10:12:00.000Z", "stale": false,
      "daysLeft": 3, "floorPct": 30,
      "next": { "at": "2026-01-16T07:30:00.000Z", "floorPct": 10, "words": "Fri 07:30" },
      "held": true, "until": "2026-01-16T07:30:00.000Z",
      "line": "holds its weekly reserve: 22% left, keeps 30% plus a 3% start margin until Fri 07:30",
      "chip": "held, keeps 30%"
    }
  ]
}
```

A fresh state folder gives the same row with `"on": false`, `"settings": null`, `"lastResort": false` and `"chip": "reserve off"`.

## POST /api/v2/reserve/<id>

Sets the reserve, the `lastResort` flag, or both, for your sign-in.

- **Request:** `{ "reserve": {...}, "lastResort": true or false }`, either key or both, and no other. `reserve` is the whole setting; `startMarginPct` and `staleMinutes` may be left out for their defaults.
- **Answer:** 200 `{ "id", "changed", "row" }`. `changed` names the keys written, `[]` when both were already so (then nothing is written). `row` is the row as the GET gives it, after the write.
- **Write:** only the sign-in's `reserve` and `lastResort` in `runtime/hq-config.json` change, in one atomic write; every other key stays as it was.
- **Events:** one `reserve-setting` per write that changed something.
- **Access:** a change, see [access.md](access.md).

Turn it on with three floors:

```json
{ "reserve": { "enabled": true, "floors": [{ "daysBeforeReset": 3, "keepLeftPct": 30 }, { "daysBeforeReset": 2, "keepLeftPct": 10 }, { "daysBeforeReset": 1, "keepLeftPct": 2 }] } }
```

```json
{ "id": "main", "changed": ["reserve"], "row": { "id": "main", "on": true, "chip": "held, keeps 30%" } }
```

(The `row` is cut short here; the answer carries the whole row.)

### Validation and plain errors

The rule checks the whole setting and refuses with the first problem it finds, in words that name the field. Nothing is written on a refusal. The dashboard's table shows each in plain words:

| Status | The API says | The table says |
|---|---|---|
| 400 | `the body must be one JSON object: ...` or `unknown key "<key>": send reserve, lastResort or both` | Partwise could not read the change |
| 400 | `send reserve, lastResort or both` | there was nothing to save |
| 400 | `reserve must be an object with enabled, floors, startMarginPct and staleMinutes` | the reserve setting was not complete |
| 400 | `reserve.enabled must be true or false` | the reserve switch must be on or off |
| 400 | `reserve.floors must be a list of rows, ...` or `reserve.floors row 2: must have daysBeforeReset and keepLeftPct` | the floors were not complete |
| 400 | `reserve.floors has 8 rows; at most 7` | at most 7 floor rows |
| 400 | `reserve.floors row 1: daysBeforeReset must be a whole number from 1 to 7` | the days before the reset must be 1 to 7 |
| 400 | `reserve.floors row 2: keepLeftPct must be a whole number from 0 to 90` | use whole numbers from 0 to 90 |
| 400 | `reserve.floors row 3: daysBeforeReset 2 is already in another row` | two floors are for the same day |
| 400 | `reserve.startMarginPct must be a number from 0 to 20` | the start margin must be 0 to 20 percent |
| 400 | `reserve.staleMinutes must be a whole number from 5 to 1440` | the reading age limit must be 5 to 1440 minutes |
| 400 | `lastResort must be true or false` | Partwise refused the change |
| 404 | `no sign-in "<id>" here: the reserve is kept for main` | Partwise keeps no weekly reserve for this sign-in |
| 503 | `runtime/hq-config.json could not be read; nothing was written`, or `could not be written (<code>); nothing changed` | Partwise could not read or write its settings file, so nothing changed |

Any other method on the three routes of this page gets 405, and any other path under `/api/v2/reserve/` gets 404.

The table checks its three boxes through the same rule before it sends, so most of these never reach the server: an empty box says "fill in all three floors", a box that is not a whole number from 0 to 90 says "use whole numbers from 0 to 90", and floors that grow toward the reset say "floors should shrink toward the reset". A row with a note does not save.

## POST /api/v2/reserve/<id>/override

The override: lets one part start while the reserve holds. It is kept on that part (`reserveOverride` in its status file) and covers that part only.

- **Request:** `{ "task": "<task id>", "part": <n> }`, and no other key.
- **Answer:** 200 `{ "id", "task", "part", "changed", "override": { "id", "by", "at" }, "row" }`. `changed` is `false` when the part had the override already.
- **Events:** one `reserve-override` (level `warn`) when it is set, none when it was set already.
- **Errors:** 400 for a bad task id (`YYYYMMDD-HHMM-xxxx`), a bad part number or an unknown key; 404 for an unknown id or no such part; 409 for a part that has ended (`done`, `failed` or `cancelled`); 503 when the part could not be written. Nothing changes on any of them.
- **Access:** a change, see [access.md](access.md).

```json
{ "task": "20260115-0930-a1b2", "part": 2 }
```

## Events

Four event types, in the event log ([events.md](events.md)). Each carries `signIn`, the id it is about:

| Type | Level | When | Extra keys |
|---|---|---|---|
| `reserve-hold` | `info` | The reserve starts holding new parts. | `signIn`, `line`, `floorPct`, `leftPct` |
| `reserve-release` | `info` | It stops holding: the week left is above the floor plus the margin, the floor changed, or the reserve went off. | `signIn`, `floorPct`, `leftPct` |
| `reserve-setting` | `info` | A write changed the setting or the `lastResort` flag. | `signIn`, `by`, `changed`, and the new value of each changed key (`reserve`, `lastResort`) |
| `reserve-override` | `warn` | A part got the override. `task` and `part` name it. | `signIn`, `by` |

Hold and release come on a change only, so a reserve that keeps holding writes one `reserve-hold`, not one per tick; the last state lives in `runtime/reserve-state.json`. `by` is `owner` for this API and `owner (CLI)` for `partwise reserve`.

```json
{ "time": "2026-01-15T10:31:00.000Z", "type": "reserve-setting", "level": "info", "seat": null, "task": null, "part": null, "text": "Your sign-in: weekly reserve changed by owner: reserve on, floors 3:30, 2:10, 1:2, start margin 3%, fresh within 60 min", "signIn": "main", "by": "owner", "changed": ["reserve"], "reserve": { "enabled": true, "floors": [{ "daysBeforeReset": 1, "keepLeftPct": 2 }, { "daysBeforeReset": 2, "keepLeftPct": 10 }, { "daysBeforeReset": 3, "keepLeftPct": 30 }], "startMarginPct": 3, "staleMinutes": 60 } }
```

## The CLI

`partwise reserve` does the same with no server, straight to the state folder:

```text
partwise reserve [<id>] [--floors <days>:<percent>,...|none] [--margin <0 to 20>] [--stale <5 to 1440>] [--reserve on|off] [--last-resort on|off] [--override <task>/<part>]
```

- With no flag it reads: the setting, the week, today's floor and whether it holds now, and why.
- `--floors` takes `<days before the reset>:<percent to keep>` rows, comma-separated, or `none`. A first setting is on unless you add `--reserve off`; after that the switch stays as it is until `--reserve` changes it.
- `--override <task>/<part>` goes alone and lets that one part start while the reserve holds.
- `--last-resort on|off` sets the stored `lastResort` flag, which changes no pick.
- Inside a Partwise run it refuses every write: a run never changes the weekly reserve.

```text
partwise reserve --floors 3:30,2:10,1:2
partwise reserve --reserve off
partwise reserve --override 20260115-0930-a1b2/2
```

## The dashboard

The Overview has a Weekly reserve section, right under the runs card (`dashboard/app-src/src/components/ReserveTable.tsx`). One row for your sign-in: the week used with a thin bar, the reset in your own time, the status chip, the Reserve switch and three floor boxes, for 3 or more days, 2 days and the last day. Floors that are not exactly those three rows show as text with the `partwise reserve` command that changes them. Save changes sends one POST per changed row and shows Saved, or the refusal in the plain words above, on that row.
