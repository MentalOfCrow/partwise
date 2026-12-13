# The page and the app

What the server hands a browser. These routes sit outside `/api`, so they need no `X-HQ-Token`; they do get the Host check, and the LAN token in LAN mode, from [access.md](access.md).

## GET /

Serves `dashboard/index.html`, a stub whose only job is to send the browser on to `/app/`. Opened from disk instead of over HTTP, it sends you to `http://localhost:7310/app/`.

- **Answer:** 200, `text/html`.
- **Errors:** 405 `method not allowed` for anything but GET and HEAD.

## GET /app/

The dashboard itself: a React app built from `dashboard/app-src/` into `dashboard/app/`, which git ignores. Before the server on the default port starts serving, `tools/lib/app-build.mjs` rebuilds the app when its sources changed (with `npm ci` first when the app's packages are missing or out of date). A server on another port keeps the build it has, or copies the main checkout's when it runs from a git worktree, and builds one only when there is neither, as on a fresh clone's first start. A test server on a scratch state folder never builds. A build that fails leaves the last good one in place.

- **Answer:** 200 with the file. Any `index.html` the server sends gets three values injected into its head: `window.HQ_TOKEN`, the per-start token; `window.HQ_SHA`, the commit the server runs; `window.HQ_BUILD`, the app build it serves. That is how the token reaches the browser, and the only way it does.
- **Other files:** anything else under `dashboard/` goes out as it is, typed by its extension.
- **Errors:** 404 `not found` (plain text) for a missing file, a folder, a name that starts with a dot, or a path that would leave `dashboard/`. 405 `method not allowed` for anything but GET and HEAD.

Serving the token inside the page is fine because of everything else on [access.md](access.md): only this machine (or a LAN client with the LAN token) can load the page, other sites cannot frame it, and nothing caches it.
