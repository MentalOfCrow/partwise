# Try Partwise without agents: the demo

The demo fills a throwaway state folder with made-up work and opens the real dashboard on it. You can click through
every page, step through seven short flows and run the read-only CLI commands, and no agent, no Claude Code run and
no git command ever starts. The screenshots in [docs/images](images/SHOTS.md) were captured from this demo.

## Start it

From a clone (Node 20.19 or later, or 22.12 or later):

```sh
node tools/demo/demo.mjs
```

It prints four lines:

```text
seeded 11 made-up tasks on project-a, project-b and project-c
Partwise demo live at http://localhost:7320/  (Ctrl+C to stop)
home  <the demo folder>
flows: node tools/demo/demo.mjs --home "<the demo folder>" --scene <flow> --step <n>   (--flows lists them)
```

On a clone's first start the seeded line still comes first, and the dashboard build prints several lines after it,
before the other three: `first start: building the dashboard once (npm ci and a build, inside this checkout; a few
minutes)`, the build's own `app build:` lines (its `npm ci`, its `npm run build`, then `built dashboard/app`) and its
result as a block of JSON.

Open the URL. Options:

| Option | What it does |
|---|---|
| `--home <folder>` | Use this folder as the demo's state folder. It must be empty or an earlier demo folder (one that holds `partwise-demo.json`); starting again on it resets it. Without it, a new folder `partwise-demo-<6 hex>` is made under your OS temp folder. A folder inside the clone, or your home folder itself, is refused. |
| `--port <n>` | Serve on this port (1024 to 65535). Without it the first free port from 7320 to 7339, then 7340 to 7399, is used. Port 7310, the default server port, is always refused. |
| `--seed-only` | Seed (or reset) the folder given with `--home` and start nothing. |
| `--flows` | List the seven flows, and the overview scene, with their steps and the page to watch. |

The first start on a fresh clone builds the dashboard once: it runs `tools/lib/app-build.mjs`, which installs the
dashboard's pinned packages (`npm ci`) and builds `dashboard/app`. That takes a few minutes and needs the npm
registry; later starts reuse the build.

## What each page shows

| Page | Route | What the demo has there |
|---|---|---|
| Tasks | `#/tasks` | Eleven made-up tasks on project-a, project-b and project-c: five running (one waits on your answer), three queued, and in History two done and one failed. The composer has three templates. |
| A task | `#/tasks/<id>` | Parts with their run slots, timelines, critic verdicts and the final report. Each task shows something different: a file hold with Release hold, a research part with no branch, a 64-minute check that split a part, a chain of three links, a revise-limit stop, a guard re-queue, an over-budget line, a report with a claim marked UNVERIFIED, a done task with 9 of 9 parts, and a failed task whose part 2 got a FAIL from the critic. |
| Needs you | `#/inbox` | One question, one guard hold and one land approval. |
| Health | `#/health` | Charts of 24 hours of made-up free memory, server delay and free disk (the disk chart's axis spans 7 days; the server serves the last 24 hours of rows). The disk check above them reads a made-up free share from the same made-up file, not the drive the demo folder is on. |
| Guard | `#/health/guard` | One paused part with its Unpause button, today's made-up spend against its cap, and three blocked tool calls. |
| Modes | `#/modes` | Day on, Night 22:00 to 07:00 with project-a and project-b picked, Away on made-up dates with project-c picked. The page itself says nothing acts on a mode's project list yet. |
| Overview | `#/overview` | The System, Needs you and Runs tiles, the verdict line, the runs card with each live run on its slot, and the Weekly reserve table, all of the same made-up state. The screenshots leave this page out (`tests/hygiene/image-metadata.mjs` keeps it out of `docs/images`), so it is the one page to see here. |

Every name is made up: projects project-a, project-b and project-c, run slots slot-1 to slot-5, and you. Every time
is relative to the moment you start the demo, shown in your computer's local time.

## The seven flows

Each flow is a few steps. A step rewrites only its own task's files in the demo folder (and, for pause and modes,
the mode file; for the overview scene, the limits file and the mode file), and the open dashboard shows the change within a few seconds. Step 1 resets the flow, so you can run
the steps in any order and again. Use the folder the start printed:

```sh
node tools/demo/demo.mjs --home <folder> --scene <flow> --step <n>
```

The command prints what changed and the route to watch, with the task id filled in.

| Flow | Watch | Step 1 | Step 2 | Step 3 | Step 4 |
|---|---|---|---|---|---|
| `split` | `#/tasks/<id>` of "Add a dark theme to the settings page" | The task is queued, not split yet. | The planner run reads the task and sizes the parts. | The plan has three parts with their minutes; two start at once, each on its own branch. | |
| `verdict` | `#/tasks/<id>` of "Speed up the lint step" | The part runs in its own worktree. | A separate critic run reviews the part. | The critic says PASS, pinned to the commit it judged. | |
| `land` | `#/inbox` | Part 2 of "Rename the config key" passed review at its commit and waits for your yes to land. | You said yes for that commit: the item leaves Needs you. | Part 2 landed on main. | |
| `pause` | `#/health/guard` | Nothing is paused: part 2 of "Tidy the docs folder" runs and part 3 waits for it. | The guard paused part 2; part 3, which waits on it, is parked. | You held to pause: every page shows who paused and when, with Resume. | You resumed and re-queued part 2: nothing is paused. |
| `modes` | `#/modes` | Day mode is on. | Night mode is on, with project-a and project-b on its saved project list. | Away mode is on. | |
| `needs-you` | `#/inbox` | Part 2 of "Check the date library options" asks which date library to use. | You answered; the item leaves Needs you. | Part 2 resumes its own session with your answer. | |
| `cli` | `#/tasks` | No task yet: run `--cli task list`. | The task "Add a changelog entry for the date fix" is in, queued on project-a. | The planner picks it up. | |
| `overview` (not a flow) | `#/overview` | No limit holds, and the pause state reads (both as seeded). | The session limit reads 100 percent: new runs wait for the reset it reported, and the runs card says until when. | The mode file cannot be read: every page shows Paused (fail closed), with Resume. | |

Two more states need no scene. The restart banner: with a page open, stop the demo and start it again on the same
`--home`; the page's next request meets the new server's new token, and every page shows "Partwise restarted, reload". Streamer
mode: the switch in the top bar swaps the made-up names for neutral labels.

The steps write what the server would write; they do not run it. The land flow's merge, for one, is a record in the
demo folder: no git command runs and nothing merges.

For the `cli` flow, and to read the same state from the command line, the demo runs the read-only `partwise`
commands on its folder:

```sh
node tools/demo/demo.mjs --home <folder> --cli task list
node tools/demo/demo.mjs --home <folder> --cli reserve
```

`task list` prints every task with its state; `reserve` prints the weekly reserve (floors 3:20, 2:5 and 1:0 in the
demo). No other command is passed through. The demo server does not dispatch, so `partwise task "<brief>"`, which
needs a server that does, is left out: step 2 of the `cli` flow writes the task the way that server would store it.

## Stop it

Press Ctrl+C in the terminal that runs the demo, or close that terminal. The server stops and the demo with it; the
demo folder stays until you delete it.

## What it writes

- The demo folder, and only it: `partwise-demo.json` (the marker), `tasks/`, `comms/violations.jsonl`, `context/task-templates.json`,
  `projects/` (one README per made-up project) and `runtime/` (the mode file, health history, limits, the reserve
  setting, spend and events; while the overview scene's step 3 holds, a saved copy of the mode file). The server adds its own runtime files there: its log, its per-start token and its
  health readings.
- On the first start of a clone only: `dashboard/app-src/node_modules` and `dashboard/app` inside the clone, both
  ignored by git, and npm's own package cache.

It never writes the clone's tracked files, your own Partwise state folder or config, or Claude Code's settings. It
reads no user config and no state folder but the demo folder.

## Why nothing runs

- The server starts with `HQ_DISPATCH=0`, so no dispatcher runs: no planner, worker, critic or report run starts.
  A button that needs the dispatcher answers "dispatcher not running on this server".
- Its Claude Code setting (`HQ_CLAUDE_EXE`) names `tools/lib/mock-claude.mjs`, the stand-in the tests use, so even
  a start would reach no CLI.
- Like the test servers, the server and the CLI commands start with the `HQ_*`, `CLAUDE_*`, `CLAUDECODE` and
  `MOCK_*` variables cleared and `HQ_ENV` set to the demo folder, so they see no other state folder and no sign-in.
- Its free memory, process counts, disk history and disk check come from a made-up file in the demo folder
  (`HQ_RESOURCES_FAKE`), not from your machine.
- `tests/server/demo-data.mjs` checks all of this on every `npm test`: the seed, the server's own readers on it, the
  seven flows and the overview scene, the server settings and that no process starts.

## For scripts: the contract

`tools/demo/seed.mjs` has no Partwise imports and stays stable for tools built on the demo:

| Export | What it does |
|---|---|
| `seedHome(home, { now })` | Seeds or resets `home` (refuses a folder that is not empty and has no marker); returns `{ tasks, ids }`. |
| `scene(home, flow, step, { now })` | Moves one flow to a step; returns `{ flow, step, of, task, route, say }`. |
| `FLOWS` | The seven flow names, in order. |
| `SCENES` | The seven flows and the overview scene: `{ of, route, about }` each. |
| `ids(now)` | The seeded task ids by role (badges, theme, lint, dates, rename, docs, library, runner, bundler, guide, cache, cli). |
| `isDemoHome(home)`, `readSeedTime(home)`, `MARKER` | The marker checks. |

`tools/demo/demo.mjs` exports `serverPlan(home, port)` (the server's command and environment), `childEnv`,
`homeProblem`, `pickPort`, `parseArgs` and `main`.
