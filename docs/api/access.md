# Access

Who may call the server, and what each call has to bring. All of it lives in `tools/lib/http-guard.mjs` and runs before any route sees the request; `tools/hq.mjs` keeps no guard logic of its own. The threat model behind it is in [THREAT_MODEL.md](../THREAT_MODEL.md).

## Where it listens

- **Default:** 127.0.0.1 only, so nothing else on the network can reach it. `partwise start` serves on port 7310, or on the port you give it with `--port`.
- **LAN opt-in:** `node tools/hq.mjs serve <port> --lan` listens on every interface, and only when the `PARTWISE_LAN_TOKEN` environment variable holds at least 32 characters. Without it, or with a shorter one, the server prints why and exits 1 before it listens, writes or starts anything.
- In LAN mode a client on another machine sends the LAN token with every request, pages included: as the password of HTTP Basic (any user name) or as `Authorization: Bearer <lan token>`. Without it the answer is 401 with `WWW-Authenticate: Basic realm="Partwise"`. Clients on this machine need no LAN token, unless the request came through a proxy: in LAN mode a request from this machine that carries `Forwarded`, `X-Forwarded-For`, `X-Real-IP` or `Via` needs the LAN token too, the same way. The CLI, the guard hook and the runs send none of those headers.
- LAN mode is plain HTTP, so that token crosses the network in clear text. Use it on a network you trust, or put TLS in front. A TLS proxy on this machine has to send `X-Forwarded-For` (or one of the other three), or every client behind it passes as one on this machine with no LAN token. Caddy and Apache send it by default; nginx needs `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.

## The checks, in order

1. **Host.** A request from this machine needs a `Host` header of exactly `localhost:<port>` or `127.0.0.1:<port>`, else 403 `bad host`. That stops a site that points its own domain at your machine. Outside LAN mode, a client that is not on this machine gets 403 `not a loopback client`.
2. **The token on reads.** Every `/api` request carries the `X-HQ-Token` header. A GET, HEAD or OPTIONS without it, or with a wrong one, gets 401 `missing or bad X-HQ-Token`.
3. **Origin, then the token, on changes.** Any other method to `/api` is a change.
   - An `Origin` header, when the request sends one, has to be the server's own origin: `http://localhost:<port>` or `http://127.0.0.1:<port>`, and in LAN mode also `http://` plus the request's Host. Anything else gets 403 `bad origin`.
   - Then the token, which doubles as the CSRF token: without it, or with a wrong one, 403 `missing or bad CSRF token (X-HQ-Token)`.

Secrets are compared in constant time. A page on another site cannot add `X-HQ-Token` to a request without a CORS preflight, and no answer anywhere in the server carries an `Access-Control-Allow-*` header, so that preflight never passes.

Two routes add a rule of their own: [streamer.md](streamer.md) answers only clients on this machine, LAN token or not, and a yes to a landing or a resume of a guard hold in [needs-you.md](needs-you.md) counts only with an Origin header.

## Where the token lives

The token is new at every start. The server writes it into its own page as `window.HQ_TOKEN` (see [dashboard.md](dashboard.md)), and the dashboard sends it from there. For tools on this machine it also writes the per-port server token file in the state folder, and `partwise task` reads it there. Treat it like a password: keep it out of task text, logs and commits.

## What every answer carries

| Header | Value |
|---|---|
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Content-Security-Policy` | `frame-ancestors 'none'` |
| `Referrer-Policy` | `no-referrer` |
| `Cache-Control` | `no-store` |

Every `/api` answer past the Host and LAN checks also says what is running: `X-HQ-SHA` is the commit the server started on, and `X-HQ-Build` is the dashboard build it serves (`unknown` when it cannot tell).

## Bodies and errors

- A change sends a JSON object. An empty body counts as `{}`. A body that is not JSON gets 400 `body is not JSON`, and one over 1 MB gets 413 `body too large`.
- A path that does not decode gets 400 `bad url`. A route nobody serves gets 404 `no route <METHOD> <path>`. When an area's module did not load, its routes answer 501 `<area> module not installed` for modes, counts, streamer and the guard, and 404 for the other areas.
- An error inside a route gets 500 with its message; the server log keeps the stack.

## Two calls

A read:

```sh
curl -s http://127.0.0.1:7310/api/v2/overview -H "X-HQ-Token: <token>"
```

A change, which pauses everything:

```sh
curl -s -X POST http://127.0.0.1:7310/api/v2/pause -H "X-HQ-Token: <token>" -H "Content-Type: application/json" -d '{"on": true, "confirm": "PAUSE"}'
```

That second one is the real kill switch, not a demo. Resume with `{"on": false}`.
