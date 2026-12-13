# Partwise: a local orchestrator for parallel coding agents

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE) [![Node ^20.19.0 or >=22.12.0](https://img.shields.io/badge/node-%5E20.19.0%20%7C%7C%20%3E%3D22.12.0-brightgreen)](package.json)

Your task, cut into parts and run as parallel Claude Code agents. Each part gets its own git worktree, a separate critic run reviews the work, and by default nothing merges until you say yes.

![Partwise dashboard, Tasks list: eight made-up tasks in parallel, five running with their parts done and three queued, each with its project](docs/images/1-tasks.png)

## What it is

You hand Partwise a task. It splits the task into parts and runs each part as a headless Claude Code session in its own git worktree, several in parallel, so multiple agents never share one working tree. That is how you run Claude Code in parallel on one repo without the runs tripping over each other. A separate critic run that did not write the code reviews every part, a fail-closed guard hook vets tool calls, and by default nothing merges without a PASS and your yes on the same commit. Coding agents are confident. Partwise checks their homework anyway.

It is a CLI, a local server, a dashboard and a folder of plain files, all on your machine and all on your own Claude Code sign-in. One sign-in per person. No telemetry, no update check: the only network call in Partwise's own code is an optional notify hook you set up yourself.

**Status: 0.1.0.** The hard parts below are in the tree and wired together: a task runs end to end, from `partwise start` through the planner, a guarded part in its own worktree and a critic PASS pinned to its commit, to your yes and the land on your repo's main. That was checked once, on one machine, with a one-part task ([the end-to-end check](docs/END_TO_END_CHECK.md)), and [Where this tree stands](docs/ARCHITECTURE.md#where-this-tree-stands) names the rough edges it showed. Better you read it here than find out the hard way.

## The hard parts, said plainly

- **Fail-closed guard: a seatbelt, not a sandbox.** Guardrails built on Claude Code hooks: a hook vets every tool call of the runs it guards. Bad input, a crash or 20 seconds of silence mean no, and `start` refuses to boot without it. ([The guard hook](docs/ARCHITECTURE.md#the-guard-hook)) Facing a hostile agent? Run Partwise in a VM or a container ([residual risks](docs/THREAT_MODEL.md#residual-risks)).
- **Critic gate, pinned to the commit.** AI code review by a separate run that did not write the work: it says PASS, REVISE or FAIL, and a PASS counts only for the exact commit it judged. ([docs/CRITIC.md](docs/CRITIC.md))
- **Land after approval: you stay the human in the loop.** Nothing lands without that PASS plus your yes on the same commit (auto-land is opt-in), and a held part never rides in inside another part's branch. ([Land after approval](docs/ARCHITECTURE.md#land-after-approval))
- **A worktree per part.** Every part that changes code gets its own git worktree and branch, so parts never fight over a checkout. ([The runner](docs/ARCHITECTURE.md#the-runner))
- **Slot scheduler with a memory and disk gate.** New runs wait for a free slot, enough free memory and room on disk, and a reading it cannot take means no start, not a guess. ([The slot scheduler](docs/ARCHITECTURE.md#the-slot-scheduler))
- **Holds from Claude Code's own limit signals.** Limit holds come only from what Claude Code itself prints and end at the reset it reported: no usage page, no network call, no credential file. ([The slot scheduler](docs/ARCHITECTURE.md#the-slot-scheduler))
- **Long parts get split, on an honest clock.** A part that has worked over 60 minutes is checked and split, a part too long to split becomes a chain of links, and the clock counts only the time a run worked. ([Tasks and parts](docs/FEATURES.md#tasks-and-parts))
- **Reports get a claim check.** Before a task report is trusted, the merges, commits and restarts it claims are checked against git and the server, and a claim neither can show is marked UNVERIFIED. ([Tasks and parts](docs/FEATURES.md#tasks-and-parts))
- **Needs you holds only your decisions.** Questions, guard holds and land approvals, one plain line each with the project first, and nothing else. ([Dashboard pages](docs/FEATURES.md#dashboard-pages))
- **The loop, at scale.** The tool's own records count **over 2,600 tasks**, **over 4,900 parts** and a **first-pass rate of about 85%** at the critic. ([The receipts](docs/HOW_WE_USED_IT.md))

Everything else is plumbing, and the plumbing has docs too: [every feature, one line each](docs/FEATURES.md).

## Use cases

Made-up repos, made-up chores. The shape is the point.

- **The chore pile.** `project-a` has flaky tests, stale docs and a lint config nobody loves. One task becomes a few parts, each fixed in its own worktree and judged by a critic that takes a weakened test personally.
- **The big rename.** A config key changes its name across `project-b`. Each part works on its own branch, and none of it lands until that part has a PASS at its exact commit and your yes.
- **Docs that stop lying.** The docs in `project-c` describe a version that no longer exists. Each part's critic checks the brief line by line, so "updated the docs" needs receipts.
- **The tiny scary fix.** A one-line change to the secrets module in `project-a` still gets the full critic, because anything that names secrets or security always does, and you approve the exact commit that lands.

## Screens

Every screenshot in this README is synthetic: the demo seeds made-up tasks in the made-up projects `project-a`, `project-b` and `project-c`, and serves the dashboard on them with dispatch off and the mock CLI, so nothing runs and no real name or path is on screen. Run it yourself with `node tools/demo/demo.mjs`: [docs/DEMO.md](docs/DEMO.md) has the seven flows and what the demo writes, and [docs/images/SHOTS.md](docs/images/SHOTS.md) lists every image with its route. The Overview page is the one page left out of the screenshots (the image check in `tests/hygiene/image-metadata.mjs` keeps it out), so its features are listed without one; the demo shows it.

## Quick start

You need:

- Node `^20.19.0 || >=22.12.0`, the engines range in `package.json`;
- git;
- Claude Code, installed, with you signed in to it on your own account. One sign-in per person, and that step is yours, not Partwise's;
- Windows for `start` and `stop`, for now: `stop` proves a process is still the one `start` started by reading the Windows process table. On macOS or Linux, `doctor` and `init` work and `start` says no in one line.

Clone the repo (`git clone <repo-url>`, the `repository` URL in `package.json` without its `git+` in front), open a terminal in it, and run these three. We counted.

```sh
node bin/partwise.mjs doctor
node bin/partwise.mjs init
node bin/partwise.mjs start
```

The CLI's own messages call it `partwise`; from the clone that is `node bin/partwise.mjs`.

Before `start`, open `config/partwise.local.json` and swap the made-up `projects` for your own repos (id, name, path); once it is up, hand it a first task with `node bin/partwise.mjs task "<brief>" --project <id>`.

`doctor` checks the Node, git and Claude Code versions and opens no sign-in file. `init` makes the state folder, `.partwise/` in the clone (git ignores it; the server's logs are in `.partwise/runtime/`), and copies `config/partwise.example.json` to `config/partwise.local.json`, never over an existing one. `start` checks the guard hook first and refuses without it, then starts the local server and prints the URL to open. `stop` stops that server and nothing else.

The first `start` also installs the dashboard's pinned packages with `npm ci` and builds it, on whatever port you give it, so it is not instant. It prints nothing until the server is up, so give the first one a few minutes. After that, the server on the default port rebuilds the dashboard when its sources change, and a server on another port keeps the build it has. On a slow connection, do that install first, the way [the guided setup](docs/SETUP_PROMPT.md) does.

Keep the default port if you can: a server started on another port with `--port` writes no heartbeat, so Health says "Partwise is not answering" and Overview counts a system problem for as long as it runs, while the server is in fact fine.

Rather have a guide? [docs/SETUP_PROMPT.md](docs/SETUP_PROMPT.md) is one prompt you paste into your own coding agent. It does the setup with you, one step at a time, and asks before it touches your config, your settings or a task. `node bin/partwise.mjs help` lists every verb.

Just want to look around first? `node tools/demo/demo.mjs` opens the dashboard on made-up data, with nothing running ([docs/DEMO.md](docs/DEMO.md)).

### What start writes outside the clone

`start` keeps Partwise's own files in the clone, its state folder and two default folders outside the clone, and the tools it runs write a few things of their own elsewhere:

- **Your OS temp folder.** Each run's own env folder goes there, and so do the lander worktrees a landing merges in.
- **`partwise-data` in your home folder.** The data folder: every part's worktree goes in its `worktrees` folder, unless you set `dataRoot` or `worktreeRoot` ([Folders, time zone and optional checks](#folders-time-zone-and-optional-checks)).
- **npm's cache.** The first start's `npm ci` reads the dashboard's packages from your npm cache and adds the ones it downloads. npm's debug log files are off for that install and the build (npm's `logs-max` setting is 0), and so is Node's compile cache, which would otherwise land in your temp folder.
- **PowerShell's module analysis cache**, which PowerShell keeps in your local AppData folder. `start` and `stop` read the process table through PowerShell.
- **An empty `AppData\Roaming` folder**, which PowerShell makes in a home folder that has none, even with `-NoProfile`. A normal Windows profile has it already. With no `AppData\Local` either, PowerShell puts its cache in the clone as `Microsoft/`; delete it.

## Features

Every feature, grouped: the agent orchestration from the task you type to the commit that lands, and the guard, limits and dashboard around it. Each group has a screen from the demo or a terminal block, then the full list. [docs/FEATURES.md](docs/FEATURES.md) has every line again with the file behind it.

### Tasks and parts

You type a task; Partwise cuts it into parts, gives each part that changes code its own worktree and branch, and shows every part's state on the task page.

![Made-up parts: one split at its 64 minute check, one paused by the guard, one parked behind it, and the part that took the rest](docs/images/15-task-split-parked.png)

![A made-up task with Details open: its id, project, the fleet mode and the branches of its two started parts](docs/images/30-task-details.png)

<details><summary>All 31 features</summary>

- File a task from the terminal: `partwise task "<brief>"` sends it to your local server and prints the new task id.
- List the tasks of your state folder from the terminal, read only.
- Run a task inside one of your configured projects with `--project <id>`.
- Type a task in the dashboard composer, with templates, a model pick and a project pick.
- Start from a task template in the composer; a few generic made-up templates ship, and your own templates file adds more.
- The composer will not send a one- or two-word brief, so a vague line never gets planned into parts nobody wanted.
- Each task runs as headless Claude Code sessions (`claude -p`, stream-json), streamed to disk.
- Every part that changes code gets its own git worktree and branch, so parts never share a working tree.
- A finished part's worktree is reused for the next part (reset to the default branch) instead of adding a new one each time.
- A slow `git worktree add` past the 60 s git limit is retried instead of failing the part.
- A part that changes no repo file (research, a check) gets no worktree and no branch, and any commit from it is refused.
- A part that owns files holds them from its first run until it ends; no other part touching them starts meanwhile.
- Release another task's hold on a waiting part's file from the dashboard or the API.
- Send a message to a running part: it arrives at the run's next tool call; end requests are enforced at a safe point.
- Add a note to a task at any time, also while it runs; notes go into its fresh and resumed prompts.
- Cancel a task from the dashboard or the API.
- A part that ends on a question for you waits as needs input; your reply resumes that same session.
- Everything lives in plain files under tasks/<id>/, so a restarted server picks up where it stopped.
- A part that has worked over 60 minutes gets checked and split.
- A part longer than the cap that cannot be sharded becomes a chain of links that run one after another, each writing handoff.md.
- A part's clock counts only the time its runs worked, so waiting for you or a critic never reads as an overrun.
- Titles carry no ids and at most 70 characters; ids, paths and logs stay in Details.
- One plain stand-up style line per task and per part: product, what and why.
- Each task ends with a report run that has no tools and writes the task report.
- Before a report is trusted, the merges, commits and restarts it claims are checked against what git and the server can show; a claim it cannot find is marked UNVERIFIED.
- A parked part (a question only you can answer) is never merged and blocks its dependants.
- Every wait is recorded with an owner, a deadline and a fallback; in this build the self-check only reads overdue waits and applies no fallback.
- A task with priority 1 goes first; after 5 minutes without a free slot it may preempt a run.
- The preemption clock is kept on disk, so a restart does not start the count over.
- A part that waited for its slot moves to any free one after moveAfterMinutes (default 2).
- Task ids and the times the server writes follow your own time zone (the timeZone key, else the machine zone).

</details>

The files behind each line: [Tasks and parts in docs/FEATURES.md](docs/FEATURES.md#tasks-and-parts).

### Planner

A planner run sizes the parts and picks how the task runs.

![A made-up plan of three parts with their minutes: two running at once on their own run slots, the third waiting for both](docs/images/27-task-split.png)

<details><summary>All 14 features</summary>

- A planner run splits a task into parts and sizes each one (minutes and kind).
- A plan validator shards long research and QA, re-plans a lopsided plan once and serializes parts that own the same files.
- A brief that says "Plan exactly N parts" keeps exactly that many parts.
- Partwise picks how each task runs: Solo, Chain, Pair, Hybrid or Fleet, by the earliest expected finish that fits the budget.
- A coupling score measures how much planned work more than one builder part would touch.
- A cost model estimates finish time and tokens for each run mode before any part exists.
- Predicted against actual finish time and tokens per mode adjust the cost model, with plain code and no model calls.
- Every run prompt (planner, worker, resume, critic, report) is built from plain data by one module.
- Plan intake drops any planned part whose job is to merge other parts, since Partwise lands every part itself.
- Code in a second repo becomes a task of its own instead of a part that the guard would stop.
- A review part is kept off the runs that built the work it checks.
- A part may edit the tests and the API doc page that map to its own files without asking for a grant.
- A path table maps a changed file to the test suites that cover it.
- A project TODO.md convention, one human-editable item per line, plus the project registry.

</details>

The files behind each line: [Planner in docs/FEATURES.md](docs/FEATURES.md#planner).

### Critic

A separate run judges every part and pins its verdict to the commit it judged.

![Made-up critic verdicts on three parts: PASS, PASS with the land waiting for your yes, and needs work with two notes](docs/images/12-task-verdicts.png)

![A made-up failed task: part 1 passed review, and the critic failed part 2 with one note, so the task ended as failed](docs/images/33-task-failed.png)

<details><summary>All 12 features</summary>

- A separate critic run that did not write the code judges every part: PASS, REVISE or FAIL.
- A PASS counts only for the exact commit it judged; a new commit needs a new verdict.
- A docs-only, tests-only or small change gets a short diff-only critic with a 10-minute end; the full critic is its retry.
- An evidence gate holds a part back from its critic until it has a commit past its base, a test count line in its report (not for a docs-only change) and its head commit named; a missing item resumes the part once.
- A REVISE stands only on evidence a retry can act on; a security, guard or weakened-test concern is never demoted.
- A critic file with no usable verdict line never reads as PASS; a HOLES, REVISE or FAIL anywhere in a report beats a PASS.
- A part whose critic still says REVISE at its last round stops there, keeps its notes and the judged commit, and emits one event.
- Critic runs take at most half the run slots and always at least one.
- A small kept lane lets short runs start while the long ones fill the slots.
- The critic gets a run summary of the part's work runs made by code, so it never has to scan a run stream itself.
- A QA part tests one fixed commit, recorded when it first starts.
- A part whose only pending step is its critic review counts as done for the parts that depend on it, once its commits are on the base.

</details>

The files behind each line: [Critic in docs/FEATURES.md](docs/FEATURES.md#critic).

### Merge

A part lands only after a PASS at its exact commit and your yes, through a trial merge and your own tests first.

![Needs you, where the human in the loop answers: a made-up question with answer buttons, a guard hold and a land approval](docs/images/3-needs-you.png)

<details><summary>All 10 features</summary>

- A part lands only after its critic said PASS on the exact commit about to land and you said yes to that same commit.
- Auto-land is opt-in and off by default.
- Every landing is a trial first: a --no-ff merge in a lander worktree at the target's tip, then the repo's test command.
- The trial's test command gets 20 minutes by default (land.testTimeoutMin).
- After a good trial the target branch moves only if it is still where the trial started.
- Landing stays on your machine: no network git command, no network call, no forced ref, and no checkout of yours is reset.
- A held part never lands inside another part's branch.
- With land.authors set, every commit a branch brings must carry one of your listed emails as author and committer, or the part is held.
- Landing trials reuse one persistent lander worktree per repo and slot instead of adding a fresh one each time.
- The target branch is main by default; a project entry may set its own target and test command.

</details>

The files behind each line: [Merge in docs/FEATURES.md](docs/FEATURES.md#merge).

### Guard and pauses

A fail-closed hook vets every tool call, paused work waits for you, and one press pauses everything.

![The Guard section of Health, the guardrails at work: nothing paused, API spend against its cap, and three made-up blocked tool calls](docs/images/5-health-guard.png)

<details><summary>All 26 features</summary>

- A Claude Code PreToolUse hook vets every tool call of the runs Partwise starts, attached through the CLI's --settings flag.
- The guard fails closed: bad input, a crash or 20 seconds without an answer mean deny.
- `start` refuses to boot when the guard hook is not attached or does not load.
- The billing and payment page check runs first, inline in the hook, before any other rule.
- Generic guard lists ship on by default: billing and payment pages, money commands, outward commands and secret shapes.
- A local overlay can add guard rules but cannot drop or turn off a default one; a bad overlay fails closed.
- Path fence 1: a run writes only inside its own worktree and outputs folder, never changes Partwise's controls and never deletes recursively.
- Path fence 2: a run never reads a CLI credential file, a keychain, an SSH key, a .env file or Partwise's server token.
- The secrets rule: no agent reads, lists, adds or deletes saved passwords or tokens.
- A run may stop only processes it can show are its own.
- Git and registry write rules keep a run from changing repo settings it does not own.
- Background Monitor commands get the same rules as the same Bash call; remote triggers and remote agent calls are denied for runs.
- A terminal tool exposed over MCP is judged as Bash or PowerShell.
- A run that ends on a guard deny is re-queued once with the rule in its prompt; a second one fails the part with a high flag.
- See paused runs and parts, recent violations and today's API-key spend against its caps, and lift a pause, from the Guard section.
- Health shows how often the guard timed out per hour.
- One redactor masks secrets in every text Partwise logs, says or shows.
- A pause switch stops new runs; it fails closed, staying on while either of its two records says on.
- Pause and resume from the terminal, with no server needed; a spend hold still holds after a resume.
- The pause route needs the word PAUSE to confirm.
- stop, pause and resume refuse when called from inside a run.
- A part waiting on a guard-paused part is parked with one Needs you line after 30 minutes, instead of waiting in silence.
- A run gets no third-party sign-in: other CLIs find empty config folders, and env names ending in KEY, _PAT, DSN or WEBHOOK are dropped.
- A run gets only the MCP servers Partwise lists (none by default), never the connectors that come with the sign-in.
- Every headless prompt carries a scratch rule naming the cleanup the guard allows, so runs do not try a recursive delete.
- Every run starts in the CLI's auto permission mode, never the bypass mode.

</details>

The files behind each line: [Guard and pauses in docs/FEATURES.md](docs/FEATURES.md#guard-and-pauses).

### Seats and limits

Runs share a few slots under your one sign-in, behind a memory gate, a disk floor, the limits Claude Code reports and a weekly reserve you set.

![Health charts of made-up data: free memory with one dip under 2 GB, server delay, and free disk above its 15 GB line](docs/images/4-health-resources.png)

The weekly reserve from the terminal, here in the demo:

```text
$ node bin/partwise.mjs reserve
main (Your sign-in): reserve on, floors 3:20, 2:5, 1:0, start margin 3%, fresh within 1440 min; pick last off
week: no reading (none yet)
now: held, waiting for a reading. holds its weekly reserve: waiting for a fresh usage reading
```

<details><summary>All 18 features</summary>

- Several parts run at once in K run slots: 5 by default, any whole number from 1 to 16 through runSlots.
- A run start asks, in order, the limit reader, the memory gate, the disk gate and the weekly reserve, then takes the lowest free slot.
- A memory brake stops the newest run after 60 s under 2 GB free, and a new start waits for memory to come back.
- A memory reading that cannot be taken refuses every start with a plain reason (fail closed).
- No run starts while the state folder's disk has under 15 GB free (diskFloorGB changes it); Health shows the trend.
- Usage-limit holds come only from what Claude Code itself prints and end at its reported reset; with no reset given, 15 minutes.
- A statusLine command turns the CLI's rate limit data into one line such as "5h 24% | wk 41%" and keeps the reading.
- A weekly reserve keeps a share of your week for your own use: near the reset, nothing new starts while too little is left.
- Read or set the weekly reserve from the terminal with `partwise reserve`.
- A stale weekly reading is refreshed with `claude -p /usage`, which costs no tokens.
- A per-task token budget flags a task once when a run takes it over.
- A daily token cap holds new runs at or over the cap until a higher cap or the next local day.
- A daily dollar cap uses a price table you fill in; a missing price holds while the cap is set, and no cap figure ships by default.
- The API-key spend shown on Guard is an estimate from a list-price table in the code.
- Model and effort for a new run come from one model state, and the fallback reads only the limit readings.
- One sign-in per person: every run signs in the way your own CLI does, and Partwise keeps no per-run config folder.
- Routing calls are answered by the run-slot pool: one sign-in, K equal slots, nothing to route between.
- A stopped part's session resumes on whichever slot is free.

</details>

The files behind each line: [Seats and limits in docs/FEATURES.md](docs/FEATURES.md#seats-and-limits).

### Modes

Day, Night and Away, each with its own schedule and flags, switched on your own clock.

![The Modes page: Day on, Night and Away off, each card with its schedule and flag switches, and made-up projects on Night and Away](docs/images/6-modes.png)

<details><summary>All 5 features</summary>

- Three modes, labelled Day, Night and Away on screen (Away keeps the stored id vacation).
- The mode file defaults every missing key and is written atomically with a version bump.
- Night and away schedules switch the mode on your machine's own clock, daylight saving included.
- The server checks the mode schedule every 30 s.
- The Modes page shows each mode's schedule, projects and flags, plus any schedule problems.

</details>

The files behind each line: [Modes in docs/FEATURES.md](docs/FEATURES.md#modes).

### Dashboard pages

Five pages: Overview, Tasks, Needs you, Health and Modes, with a phone layout of their own.

![One finished made-up task: nine of nine parts done, a timeline of when each part ran, the critic verdicts and the final report](docs/images/2-task-detail.png)

<img src="docs/images/22-needs-you-phone.png" alt="Needs you at phone width: three made-up items stacked as cards above the bottom tab bar" width="260">

<details><summary>All 20 features</summary>

- A local dashboard with five pages: Overview, Tasks, Needs you, Health and Modes.
- Overview: the Runs tile, the runs card, the Needs you rows and the pause state on one page.
- When the pause state cannot be read, every page shows Paused (fail closed), with Resume.
- Every badge and total in the dashboard comes from one counts snapshot with a rising rev.
- The Tasks page lists every task with its project and parts done; a task's detail adds its estimated finish.
- A task's page shows its parts, a timeline of when each ran, the critic verdicts and the final report.
- Needs you holds only what you can answer: questions, guard holds and land approvals, nothing else.
- Each Needs you item is one plain line, the project name first, with no ids, paths or logs.
- An answered item drops off Needs you.
- Health shows the heartbeat, the commit the server runs and stale code.
- Health graphs for free memory, server delay and free disk, with a disk warning.
- An optional "Before a long run" group on Health, off unless longRunChecks is true; in this build its checks are stand-ins, so it answers no lines even when on.
- Streamer mode swaps names, emails and paths for neutral labels, for streams and screenshots.
- Live updates over server-sent events, replayed from Last-Event-ID, with a ping every 25 s.
- Agent text renders as safe markdown: everything is escaped first.
- Every time on the dashboard is shown in the viewer's local time zone.
- Project labels come from your own projects or the folder name, never from a list in the code.
- A phone layout with a bottom tab bar and a More sheet; settings live on Modes, next to a theme toggle.
- A banner tells you when the server restarted and the page needs a reload.
- The Overview's Weekly reserve table edits the reserve inline, with validation and undo.

</details>

The files behind each line: [Dashboard pages in docs/FEATURES.md](docs/FEATURES.md#dashboard-pages).

### Notify

**Optional, off by default:** pipe events into OpenClaw for Telegram, or Slack, Discord, ntfy or whatever you use ([docs/NOTIFY.md](docs/NOTIFY.md)). The config block, and what a receiver gets by default:

```json
"notify": {
  "on": true,
  "webhook": "<your webhook address>",
  "command": [],
  "includeText": false,
  "events": ["needs-you", "part-landed", "task-done", "guard-hold"]
}
```

```json
{ "event": "needs-you", "taskId": "<task id>", "title": "<task title>" }
```

<details><summary>All 6 features</summary>

- An optional notify hook (a webhook, a local command or both) fires on four events; it is off by default.
- The default payload is minimal (event, task id, title); the fuller task text goes out only when you opt in.
- A notify command gets the payload as one JSON line on standard input, never in its arguments or environment.
- Each notify target gets 5 s; a slow or broken target never blocks a run.
- Each event is sent once from its emit site, to a receiver on the loopback address in the test.
- docs/NOTIFY.md covers piping the events into tools such as Slack, Discord or ntfy (the README Notify line).

</details>

The files behind each line: [Notify in docs/FEATURES.md](docs/FEATURES.md#notify).

### Setup

Three commands from a fresh clone, and a guide you can paste into your own coding agent.

```text
$ node bin/partwise.mjs help
partwise: your Claude Code tasks, cut into parts. a worktree each, a fail-closed guard, a critic before anything lands.

usage: partwise <verb> [options]
  init                              make the state folder and your config (never overwrites a thing)
  doctor                            check node, git and claude --version. never opens your sign-in
  start [--port N]                  start the local server in the background (port 7310 unless you say so)
  stop                              stop the server partwise start started. that one, nothing else
  pause                             pause runs: the ones going stop and re-queue, nothing new starts
  resume                            lift the pause
  task "<brief>" [--project <id>]   hand the running server a task
  task list                         list the tasks in the state folder (read only)
  reserve [<id>]                    show the weekly reserve of your sign-in (id main): held or open, and why
  reserve [<id>] [--floors <days>:<percent>,...|none] [--margin 3] [--stale 60] [--reserve on|off] [--last-resort on|off]
                                    set it: days before the reset:percent to keep, straight to the state folder
  reserve [<id>] --override <task>/<part>
                                    let that one part start while the reserve holds
  help                              this, again

state folder: <your state folder>
```

<details><summary>All 11 features</summary>

- `doctor` checks the Node, git and Claude Code versions and reads no credential, token, settings or env file.
- `init` makes the state folder and copies the example config to your config, never over an existing one.
- `start` runs one server per state folder: a server still running or a port already in use refuses.
- `start` waits for the server's health answer and stops what it started if none comes.
- `stop` stops only the server its record names, after the process table proves the pid is still that server.
- `start` and `stop` are Windows only for now; on macOS or Linux `doctor` and `init` work and `start` says no in one line.
- `help`, or any verb with --help, prints the usage; an unknown verb gets it on stderr with exit 1.
- The first `start` installs the dashboard's pinned packages with npm ci and builds it; later starts rebuild when sources change.
- Config keys for where work goes: projectsRoot, worktreeRoot, dataRoot, timeZone and longRunChecks.
- A setup guide you paste into your own coding agent, which walks the setup with you and asks before it touches config.
- Node ^20.19.0 or >=22.12.0, git and Claude Code are the only requirements.

</details>

The files behind each line: [Setup in docs/FEATURES.md](docs/FEATURES.md#setup).

### Tests and checks

One `npm test` runs every test folder, and the hygiene checks keep the docs, images and dependencies honest.

```text
$ npm test                               # every test folder, one file at a time, then the fixture check
$ node tests/hygiene/doc-claims.mjs      # the docs claim only what the tree backs
$ node tests/hygiene/image-metadata.mjs  # no image metadata, and every screenshot has a route and alt text
$ node tests/server/demo-data.mjs        # the demo seeds made-up data and points only at the mock CLI
```

<details><summary>All 23 features</summary>

- `npm test` runs every test folder under tests/, one file at a time, then the fixture check.
- Each test file gets 15 minutes before its process tree is stopped.
- Tests never see your state or sign-in folder: each file runs without HQ_ENV and CLAUDE_CONFIG_DIR.
- A mock of the Claude Code CLI answers in stream-json like a real run and spends nothing.
- Fixtures are generated from made-up values; npm test checks them with --check.
- Guard test probes are joined from pieces at run time, and a test proves no file holds a whole probe.
- Every guard rule has one allow case and one deny case.
- Every spend cap and stop rule has one allow case and one deny case.
- doc-claims: the docs claim only what the tree backs.
- deps-pinned: every npm project pins exact versions and keeps its lockfile in step.
- no-remote: the shipped code sends no telemetry and checks for no update.
- image-metadata: no image carries metadata, and every screenshot has a real route and alt text.
- imports-resolve: every relative import names a file that is in the repo.
- no-fixed-zone: every time shown or stored reads your own zone at run time.
- no-founder-layout: every default folder comes from Partwise's own config and data folder.
- no-old-name: the old two-word product name never comes back into the tree.
- funding: funding.json is a FLOSS/fund manifest that offers a contact route only.
- End-to-end tests: a server on your state folder cuts part worktrees in your repos, and each run's start line names its guard settings.
- Landing tests run on made-up temporary repos through one shared harness.
- A boot smoke test starts the server on a new, empty state folder with the mock CLI.
- A test that serves takes its port from the HQ_PORTS lease or lets the OS pick one.
- Streamer mode is render-tested: the dashboard is built with the repo's own vite and served to check the swap.
- A recorded end-to-end check: one one-part task from start through the planner, a guarded part, a critic PASS and your yes to the land on main.

</details>

The files behind each line: [Tests and checks in docs/FEATURES.md](docs/FEATURES.md#tests-and-checks).

### Other

The plumbing: the event log, the local server's defaults, cleanup tools, the API and the docs. One line of the event log, written by hand in the shape the demo writes:

```json
{"time":"2026-03-09T08:21:44.561Z","type":"critic-verdict","level":"info","seat":"slot-4","task":"20260309-0759-0b8f","part":1,"text":"Part 1 passed review"}
```

<details><summary>All 20 features</summary>

- An event log of one JSON line per event (time, type, level, task, part, text), readable through the API.
- Runtime logs are bounded: the event log rotates at 5 MB and old rotated files and leftovers are removed.
- The server keeps its own log, so a failed boot leaves its reason on disk; it rotates at 5 MB.
- The local server listens on 127.0.0.1 by default and checks Host on every request, a per-start token on every API path and Origin on every state-changing API call; every answer carries no-frame, no-sniff, no-referrer and no-store headers.
- An optional LAN mode needs PARTWISE_LAN_TOKEN of at least 32 characters.
- A stop by pid ends only the process that was started, never a stranger that reused its number.
- A scratch-folder cleanup tool: dry run by default, --apply to delete, and never deletes through a link.
- A worktree cleanup tool removes one linked worktree without deleting through a junction or symlink.
- Writes are atomic: a crash, a kill or a full disk never leaves a partial file.
- Each run's process tree is recorded and stopped when its attempt ends (Windows).
- Git called by the server fails at once instead of waiting on a hidden sign-in prompt.
- The dashboard data is built in a worker thread, so the server stays responsive.
- The server watches its own event loop and times each route and timer.
- An open-task index and a task archive keep reads fast as task folders grow.
- One shared system reading serves every server timer, at most once per 60 s.
- The default server port is a constant in ports.mjs: 7310.
- A documented HTTP API your own scripts can call, one page per area under docs/api/.
- Issue forms open with a note to scrub secrets first; blank issues are off; a PR template asks for the checks you ran.
- SECURITY.md for private reports, a threat model boundary by boundary, and terms notes with the file behind each line.
- A receipts page reports the author's own use: over 2,600 tasks split into over 4,900 parts, and a first-pass rate of about 85% at the critic.

</details>

The files behind each line: [Other in docs/FEATURES.md](docs/FEATURES.md#other).

### The demo

Try the dashboard with no agents: made-up tasks on made-up projects, with dispatch off and the mock CLI, so nothing runs. What the start prints:

```text
$ node tools/demo/demo.mjs
seeded 11 made-up tasks on project-a, project-b and project-c
Partwise demo live at http://localhost:7320/  (Ctrl+C to stop)
home  <the demo folder>
flows: node tools/demo/demo.mjs --home "<the demo folder>" --scene <flow> --step <n>   (--flows lists them)
```

- `node tools/demo/demo.mjs` seeds a throwaway folder with made-up tasks, starts the server on it with dispatch off and the mock CLI, and steps through seven flows with `--scene`.

The commands, the seven flows, how to stop it and what it writes: [docs/DEMO.md](docs/DEMO.md). The file behind the line: [The demo in docs/FEATURES.md](docs/FEATURES.md#the-demo).

## Folders, time zone and optional checks

Your config is `config/partwise.local.json`, the copy `init` made. Partwise reads it once, when it starts, so restart after an edit. These keys decide where your work goes and what you see. Leave one empty, or leave it out, and it keeps its default.

- **`projects`**: the git repos Partwise works in, each with an id, a name, a path (relative to `projectsRoot`, or absolute) and `deploysOnMain` (true when a push to the default branch goes live somewhere).
- **`spend`**: daily caps, off when left out: `{ "dailyTokens": <n>, "dailyDollars": <n>, "prices": { "<model id>": <dollars per million tokens>, "default": <dollars per million tokens> } }`. Partwise reads this key again whenever the file changes, so it needs no restart.
- **`projectsRoot`**, the root folder: where a relative project path starts, and where a task with no project runs. Relative to the repo folder, or absolute. Empty means the folder that holds this repo.
- **`worktreeRoot`**: the one folder every part's git worktree goes in. Relative to the repo folder, or absolute. Empty means a `worktrees` folder inside the data folder.
- **`dataRoot`**: the data folder for big files, such as worktrees and build caches. Relative to the repo folder, or absolute. Empty means a `partwise-data` folder in your home folder.
- **`timeZone`**: the time zone for task ids and the times the server writes in its messages and logs, as an IANA zone id. Empty means your machine's own zone, and so does an id your system does not know.
- **`longRunChecks`**: `true` turns on the Health page's optional "Before a long run" group, read-only checks of the machine that a long unattended run depends on, such as whether it may sleep. Off by default.

## How it fits together

The map, with the diagram and the file behind every box: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The API your own scripts can call is in [docs/api/README.md](docs/api/README.md).

## Limits and terms

The short version. The long one, with the file behind each line, is [docs/TERMS_NOTES.md](docs/TERMS_NOTES.md).

- **Runs Claude Code.** The CLI you install and sign in to yourself, unmodified.
- **Your sign-in stays inside Claude Code.** Partwise never opens Claude Code's sign-in or credential files, and never stores or sends your password or tokens.
- **Your usage, your bill.** Model usage stays on your own plan or API key and is billed to you by the provider. Partwise never resells it.
- **Holds follow Claude Code's clock.** New runs wait on the limit and reset times Claude Code itself reports, and start again after the reset.
- **Unattended work runs on your own API key.** Leaving a queue running while nobody watches? Plug in your own API key.
- **One sign-in per person.** Everyone who uses Partwise signs in to Claude Code as themselves.
- **Independent.** No tie to Anthropic. Your provider's terms still apply to every run, and none of this is legal advice.

## Security

Found a hole? Report it privately, the way [SECURITY.md](SECURITY.md) says, never in a public issue. What Partwise protects and how, boundary by boundary: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Contributing

PRs welcome, receipts required. [CONTRIBUTING.md](CONTRIBUTING.md) has the ground rules and the checks to run.

## Changelog

What changed, newest first: [CHANGELOG.md](CHANGELOG.md).

## Funding

If Partwise earns its keep for you or your company, you can fund it or sponsor a feature, with terms agreed per sponsor: open a GitHub issue and say what you have in mind.

## License

Partwise is open source under AGPL-3.0-only, see [LICENSE](LICENSE) and [COPYRIGHT](COPYRIGHT). You are free to use it, study it and change it. If you share a changed version, or let others use it over a network, you must publish your full source under AGPL-3.0-only and keep the copyright and credit notices. The original is at https://github.com/nimbarkparam/partwise. For other license terms, open a GitHub issue. The third-party packages in the dashboard bundle are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
