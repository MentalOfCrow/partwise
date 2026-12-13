# Architecture

Partwise is a CLI, a local server, a dashboard and a folder of plain files. You hand it a task. It splits the task into parts, runs each part as a headless Claude Code run in its own git worktree, has a separate critic run judge the work, and lands what passed into your branch once you say yes. Everything runs on your machine, on your own Claude Code sign-in: one sign-in per person, used as it is. The runs, and the short usage read the weekly reserve may ask for, are Claude Code, which talks to its own service as it always does. Partwise's own code makes one outgoing network call, the notify webhook, and only when you set one. The only other thing it starts that reaches the network is the dashboard build's `npm ci`, and only when the app's packages are missing or out of date.

This page is the map. Each box below names the files that do the work, so you can check any line here against the code. Where this page and the code disagree, the code wins.

## What runs where

- **The CLI** runs in your terminal: `partwise init`, `doctor`, `start`, `stop`, `pause`, `resume`, `task` and `reserve`.
- **The dashboard** runs in your browser, served by the local server at `/app/`.
- **The local server** is one Node process listening on 127.0.0.1. It serves the API and the dashboard, and it hosts the dispatcher and its timers.
- **The runs** are child processes of the server: one headless Claude Code run per part, in that part's own worktree, and a critic run that reads the same worktree.
- **The state folder** is plain files on your disk, `.partwise/` by default, and git ignores it.
- **Your repos** are the projects your config names. The land step moves their branches, locally, and never pushes.

## The picture

```mermaid
flowchart TD
    CLI["partwise CLI"] -->|"start, task"| SERVER["Local server on 127.0.0.1"]
    UI["Dashboard in your browser"] -->|"per-start token"| SERVER
    CLI -->|"pause, resume"| STATE[("State folder")]
    SERVER <--> STATE
    SERVER --> DISPATCH["Dispatcher: a task becomes parts"]
    DISPATCH --> SLOTS["Slot scheduler: limit hold, memory and disk gate, weekly reserve, free slot"]
    SIGNALS["The CLI's own limit signals"] -->|"the only source of holds"| SLOTS
    SLOTS --> RUNNER["Runner: one headless run per part, in its own git worktree"]
    HOOK["PreToolUse guard hook, fails closed"] -->|"checks every tool call"| RUNNER
    RUNNER -.->|"limit lines it prints"| SIGNALS
    RUNNER --> CRITIC["Critic run: verdict pinned to the commit it judged"]
    CRITIC -->|"PASS at that exact commit"| LAND["Land after your yes: trial merge and tests, never inside another part"]
    LAND -->|"local merge, no push"| REPO[("Your repo")]
    SERVER -.->|"optional"| NOTIFY["Notify hook: the only outgoing call, a webhook you set"]
```

The picture is the design, and this tree runs its main line: [END_TO_END_CHECK.md](END_TO_END_CHECK.md) takes one task from the CLI through the server, the dispatcher, the slot scheduler, the runner under the guard hook and the critic, to the land on your repo. The dashboard, pause and resume, the limit signals and the notify hook were not part of that check. [Where this tree stands](#where-this-tree-stands) names the rough edges it showed.

## The boxes

### The CLI

`bin/partwise.mjs` runs `tools/lib/cli.mjs`. `init` makes the state folder and copies `config/partwise.example.json` to your own config, never over an existing one. `doctor` checks the versions of Node, git and the Claude Code CLI and reads no credential file. `start` runs the guard's install check first and refuses when it fails, then starts the server (port 7310, or `--port`) and waits for `GET /health`. `stop` stops only the server it started, after the process table confirms it is still that process. `start` and `stop` lean on PowerShell and the Windows process table, so today they run on Windows only. `pause` and `resume` write the state folder directly, so they work with the server down. `task` posts your brief to the server. `reserve` reads the weekly reserve, and with a flag sets it straight in the state folder, server or not ([api/reserve.md](api/reserve.md)).

### The dashboard

A React app in `dashboard/app-src/`, built into `dashboard/app/` by `tools/lib/app-build.mjs` and served at `/app/`. The server on the default port rebuilds it when its sources change, with `npm ci` first when its packages are missing or out of date. A server on another port keeps the build it has and builds one only when there is none to keep or copy, as on a fresh clone's first start. A failed build leaves the last good one in place. It reads the same API your scripts can ([api/README.md](api/README.md)). The server puts a fresh token in the page at every start, and every API call the page makes carries it. Streamer mode (`dashboard/lib/streamer.js`) swaps your project, folder and display names for neutral labels when you share your screen.

### The local server

`tools/hq.mjs serve`. It binds to 127.0.0.1 unless you opt into LAN mode with a token of 32 characters or more. Before any route runs, `tools/lib/http-guard.mjs` checks the Host header, the per-start token on every `/api` call, and the Origin of every change ([api/access.md](api/access.md)). The API areas live in `tools/lib/api/`, one module per area. On the default port the server also writes a heartbeat every minute, and everything it does worth knowing goes into the event log ([api/events.md](api/events.md)).

### The dispatcher

`tools/lib/dispatch.mjs` turns a task into parts, keeps every task and part on disk under the state folder's `tasks/` so a restarted server picks up where it stopped, starts the runs, and hands finished work to the critic. The prompts it builds are plain strings with your task text joined in as data, never evaluated (`tools/lib/strategy/run-prompt.mjs`). File claims between tasks, and how a hold on a file gets released, live in `tools/lib/holds.mjs`.

### The slot scheduler

`tools/lib/slots.mjs` is the one place a run start asks for room. There are K run slots, 5 by default and 1 to 16 through `runSlots` in your config (`tools/lib/resources.mjs`). Before any start, five gates answer in order, and the first refusal wins:

1. **Limit.** A limit in force holds every new run until the reset the CLI reported, and not a second longer. When the CLI reported no reset, the hold lasts 15 minutes.
2. **Memory.** Too little free memory holds new runs, and a reading that cannot be taken refuses the start (`tools/lib/resources.mjs`).
3. **Disk.** The volume that holds the state folder needs 15 GB free by default (`tools/lib/disk-floor.mjs`); an unreadable reading refuses.
4. **Weekly reserve.** While the reserve you set holds, nothing new starts, except a part you gave the override (`tools/lib/weekly-reserve.mjs`, [below](#the-weekly-reserve)). Off unless you turn it on.
5. **Slot.** A free slot within the run's kind: critic runs take at most half the slots, and always at least one (`tools/lib/critic-slots.mjs`).

The limit gate and the weekly reserve go only by what the CLI itself prints: the rate-limit lines of a run's stream, the limit message a run ends with, and the rate limits in the status line's JSON (`tools/lib/usage.mjs`, `tools/statusline.mjs`), plus, while a weekly reserve is on and its reading is stale, one `claude -p /usage` read that makes no model call (`tools/lib/usage-read.mjs`). No web page, no network call of Partwise's own, no credential file. A refusal never stops a running run; it only keeps a new one waiting. The one thing that does stop a run is the memory brake in `tools/lib/resources.mjs`, under sustained memory pressure.

### The weekly reserve

Holds back part of your own weekly Claude Code allowance, so Partwise does not spend all of it before you need it. It ships off: the reserve starts off, with no floors. The rule, in two lines:

- A floor is how much of the week to keep left with so many days to go before the weekly reset; today's floor is the row for the fewest days that still covers the days left.
- A new part starts only while the week left minus today's floor is at least a small start margin; work already running always finishes.

For example, floors 3:30, 2:10 and 1:2 keep 30 percent of the week left while 3 or more days remain, 10 percent with 2 days to go, and 2 percent on the last day. You set it on the Overview's Weekly reserve table, with `partwise reserve`, or through [api/reserve.md](api/reserve.md); the rule itself is `dashboard/lib/reserve-rule.js`, the one copy the server, the CLI and the dashboard use.

### The runner

`tools/lib/runner.mjs` starts one headless Claude Code run per part (`claude -p` with stream-json output) and streams it to disk. Each part works in its own git worktree, made by the dispatcher and reused through `tools/lib/worktree-pool.mjs`, and the guard's path fence (`tools/lib/guard-paths.mjs`) allows writes only inside that worktree and the state folder. The run signs in the way your own CLI does: its sign-in passes through untouched, and `tools/lib/run-env.mjs` takes every other tool's sign-in out of the run's environment. The prompt goes in on standard input with no shell in between, and the CLI's own key shape is masked in every line the runner keeps.

### The guard hook

`tools/hooks/pretooluse-guard.mjs` is the guard for the runs Partwise starts: it runs before every tool call of a run it is attached to, and of nothing else. A run gets it through the CLI's `--settings` flag, rendered from `tools/settings.template.json` by `tools/lib/guard-installed.mjs`, and `partwise start` refuses to start while the hook fails that file's install check. The runner passes that flag to every run it starts, and the first line it keeps of each run names the settings file the run got. The billing and money stop runs first, on Node built-ins only, before any other module of this repo loads. Then `tools/hooks/guard-worker.mjs` applies the secrets rule and the rules in `tools/lib/guard.mjs` and `tools/lib/guard-paths.mjs`, from the lists in `config/guard-lists.json`. It fails closed: bad input, a rules module that throws, or no answer within 20 seconds all deny the call. Every block lands in the state folder, and [api/guard.md](api/guard.md) shows the latest.

### The critic

A separate run that did not write the work reads the part's brief and says PASS, REVISE or FAIL. `tools/lib/critic-class.mjs` sizes how big a look it gets, `tools/lib/critic-verdict.mjs` keeps a REVISE only on evidence a retry can act on (and never demotes a security, guard or weakened-test concern), and `tools/lib/revise-limit.mjs` stops a part that runs out of rounds. The verdict is pinned to the commit it judged: `passAt` in `tools/lib/verdict-trust.mjs` is true only for that exact full sha, so a PASS for yesterday's commit never lands today's. The details are in [CRITIC.md](CRITIC.md).

### Land after approval

`tools/lib/land.mjs` lands a part only when the critic's PASS names the exact commit about to land and you said yes to that same commit ([api/needs-you.md](api/needs-you.md)), or you turned auto-land on in your config. A held part never lands inside another: if a branch carries an unlanded commit of another part that is not itself cleared at its own head, nothing lands. Every landing is a trial first: a `--no-ff` merge in a lander worktree (`tools/lib/lander-worktree.mjs`), then the repo's test command there, 20 minutes at most by default. Only then does the target branch move, by compare-and-swap, while it still points where the trial started. No push, no network git command, no forced ref.

### Your repo

The projects in your config (`config/partwise.example.json` shows the keys). Partwise reads them, cuts worktrees from them, and moves a target branch only through the land step above. It never pushes, so where your code goes after it lands stays your call.

### The state folder

`.partwise/` next to the code by default, or the `stateDir` of your config (`tools/lib/config.mjs`). It holds the tasks and their parts, run logs, critic verdicts, land records, the event log, the guard's blocks, the limit readings and the modes. All of it is plain JSON and text that git ignores, so you can read it or back it up with nothing but a file manager.

### The notify hook

`tools/lib/notify.mjs`, off until you turn it on: a webhook, a local command, or both, on four events (a question or land approval waiting, a guard hold, a part landed, a task done). It is the only outgoing network call in Partwise's own code. The default payload is the event, the task id and the title; the task text goes out only when you opt in. A command gets the payload on its standard input, never in its arguments, and no shell runs it. Setup is in [NOTIFY.md](NOTIFY.md).

## Where this tree stands

The main line is live. The dispatcher loads and runs on the server `partwise start` starts, on whatever port you give it; the worktree pool loads with it; and the runner hands every run the guard through `--settings`. Every run starts in the CLI's `auto` permission mode, never the bypass mode, which needs a config opt-in that does not exist yet (`tools/lib/guard-installed.mjs`).

[END_TO_END_CHECK.md](END_TO_END_CHECK.md) is the one end-to-end check so far: one machine, one task with one part, and a stand-in test command. It showed two rough edges, and neither stopped the land:

- **Live-channel lines and flags from the dispatcher are lost** when the state folder sits inside the Partwise folder, as the default `.partwise/` does. The dispatcher sends them through a child `tools/hq.mjs` that gets the state folder in `HQ_ENV`, and that child reads a state folder inside the Partwise folder as an overlapping scratch folder and refuses to run. The task's own records on disk are complete; the critic's ready line and any flag are not sent.
- **The critic cannot write its scratch folder.** Its prompt names a folder under the task's `critic/` folder in the state folder, and the guard's path fence denies writes there, so a critic that wants scratch notes gets a guard denial and goes on without them.

The check did not cover macOS or Linux, a task with more than one part, a REVISE round, auto-land, pause and resume, a limit hold, the dashboard pages or the notify hook.

Every module named on this page loads, and the routes they serve are on the [API pages](api/README.md), except the task routes, whose page is not written yet.

The hard parts, in one breath: a guard that fails closed, a verdict that only counts for the commit it judged, a land step that will not smuggle one part's commits inside another's, and a scheduler that waits on memory, disk and the CLI's own limit signals instead of guessing. The rest is plumbing. Good plumbing, but plumbing. How it went on a real workload, in aggregate counts, is in [HOW_WE_USED_IT.md](HOW_WE_USED_IT.md). The threats and what stands in their way are in [THREAT_MODEL.md](THREAT_MODEL.md).
