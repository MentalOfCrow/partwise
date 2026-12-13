# API

The local server's HTTP API: the routes the dashboard calls, written down so your own scripts can call them too. The server listens on 127.0.0.1, port 7310 unless you start it on another, and speaks JSON. It is a local API for you and your browser, not a service for the internet.

Read [access.md](access.md) before your first call. Every `/api` route wants the token the server makes at each start, and every route that changes something also checks where the request came from.

## Pages

| Page | Routes |
|---|---|
| [access.md](access.md) | Who gets in, for every route: the loopback bind, the LAN opt-in, the token, the Origin rule, the headers |
| [dashboard.md](dashboard.md) | `GET /` and `GET /app/`: the page and the app |
| [health.md](health.md) | `GET /health` and `GET /api/v2/health`: is the server up, and how is the machine doing |
| [overview.md](overview.md) | `GET /api/v2/overview`: one call for the Overview page |
| [counts.md](counts.md) | `GET /api/v2/counts`: every badge number, cheap enough to poll |
| [needs-you.md](needs-you.md) | `GET /api/v2/needs-you` and `POST /api/v2/needs-you/ack`: questions, guard holds, land approvals and your answers |
| [events.md](events.md) | `GET /api/v2/events` and `GET /api/v2/events/stream`: the event log, as a list or live |
| [pause.md](pause.md) | `POST /api/v2/pause`: the kill switch |
| [modes.md](modes.md) | `GET /api/v2/modes` and `POST /api/v2/modes`: day, night and away |
| [reserve.md](reserve.md) | `GET /api/v2/reserve`, `POST /api/v2/reserve/<id>` and `POST /api/v2/reserve/<id>/override`: the weekly reserve and the one-part override |
| [guard.md](guard.md) | `GET /api/v2/guard`: what the guard blocked lately |
| [notes.md](notes.md) | `GET /api/v2/tasks/<id>/notes` and `POST /api/v2/tasks/<id>/notes`: notes on a task |
| [streamer.md](streamer.md) | `GET /api/v2/streamer/words`: the words streamer mode hides |

How the pieces behind these routes fit together is in [ARCHITECTURE.md](../ARCHITECTURE.md).

## Conventions

- JSON in, JSON out. Every answer carries `Cache-Control: no-store`.
- Times are ISO 8601 strings in UTC, such as `2026-01-15T09:30:00.000Z`. The dashboard shows them in your own time zone.
- A task id is the time the task was made plus four characters, such as `20260115-0930-a1b2`. Parts are numbered from 1. Run slots are `slot-1` up to `slot-K`, where K is the `runSlots` key of your config (5 by default).
- An error is `{ "error": "<one line>" }` with a 4xx or 5xx status. A route nobody serves answers 404 `no route <METHOD> <path>`.
- Read routes write nothing. A missing or broken state file gives the empty shape, never an error, so every read works on a fresh state folder.

## Not on these pages yet

The task routes, `/api/tasks` and `/api/inbox`, belong to the dispatcher in `tools/lib/dispatch.mjs`, which loads and runs on the server `partwise start` runs (`partwise task` posts to `POST /api/tasks`); their page is not written yet, and neither is the page of the route that releases another task's hold on a file.

`partwise pause` and `partwise resume` skip the API altogether: they write the state folder directly, so they work while the server is down.
