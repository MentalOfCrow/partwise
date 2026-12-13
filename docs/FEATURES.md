# Partwise features

Every feature Partwise has today, one line each, grouped the way the README groups them. Each line names the
file that does it and, where the dashboard shows it, a screenshot. The screenshots are synthetic: they come from
the demo, with made-up tasks and projects ([DEMO.md](DEMO.md)), and [images/SHOTS.md](images/SHOTS.md) lists each
one with its route and alt text. The screenshots leave out the Overview page:
[tests/hygiene/image-metadata.mjs](../tests/hygiene/image-metadata.mjs) keeps it out of docs/images, so a row only the
Overview shows says Overview. A row the terminal shows better says terminal, and a row the demo cannot show says why.

## Tasks and parts

| Id | What it does | Where | Screen |
|---|---|---|---|
| T1 | File a task from the terminal: `partwise task "<brief>"` sends it to your local server and prints the new task id. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| T2 | List the tasks of your state folder from the terminal, read only. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| T3 | Run a task inside one of your configured projects with `--project <id>`. | [tools/lib/flow/projects.mjs](../tools/lib/flow/projects.mjs) | terminal |
| T4 | Type a task in the dashboard composer, with templates, a model pick and a project pick. | [dashboard/app-src/src/pages/tasks/composer/Composer.tsx](../dashboard/app-src/src/pages/tasks/composer/Composer.tsx) | [7-tasks-composer](images/7-tasks-composer.png) |
| T5 | Start from a task template in the composer; a few generic made-up templates ship, and your own templates file adds more. | [dashboard/lib/task-templates.js](../dashboard/lib/task-templates.js) | [8-tasks-templates](images/8-tasks-templates.png) |
| T6 | The composer will not send a one- or two-word brief, so a vague line never gets planned into parts nobody wanted. | [dashboard/lib/vm/short-line.js](../dashboard/lib/vm/short-line.js) | [9-tasks-short-brief](images/9-tasks-short-brief.png) |
| T7 | Each task runs as headless Claude Code sessions (`claude -p`, stream-json), streamed to disk. | [tools/lib/runner.mjs](../tools/lib/runner.mjs) | terminal |
| T8 | Every part that changes code gets its own git worktree and branch, so parts never share a working tree. | [tools/lib/start-retry.mjs](../tools/lib/start-retry.mjs) | [30-task-details](images/30-task-details.png) |
| T9 | A finished part's worktree is reused for the next part (reset to the default branch) instead of adding a new one each time. | [tools/lib/worktree-pool.mjs](../tools/lib/worktree-pool.mjs) | terminal |
| T10 | A slow `git worktree add` past the 60 s git limit is retried instead of failing the part. | [tools/lib/start-retry.mjs](../tools/lib/start-retry.mjs) | terminal |
| T11 | A part that changes no repo file (research, a check) gets no worktree and no branch, and any commit from it is refused. | [tools/lib/readonly-part.mjs](../tools/lib/readonly-part.mjs) | [11-task-research](images/11-task-research.png) |
| T12 | A part that owns files holds them from its first run until it ends; no other part touching them starts meanwhile. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | [10-task-parts-hold](images/10-task-parts-hold.png) |
| T13 | Release another task's hold on a waiting part's file from the dashboard or the API. | [tools/lib/api/holds.mjs](../tools/lib/api/holds.mjs) | [10-task-parts-hold](images/10-task-parts-hold.png) |
| T14 | Send a message to a running part: it arrives at the run's next tool call; end requests are enforced at a safe point. | [tools/lib/inbox.mjs](../tools/lib/inbox.mjs) | [13-task-thread](images/13-task-thread.png) |
| T15 | Add a note to a task at any time, also while it runs; notes go into its fresh and resumed prompts. | [tools/lib/api/notes.mjs](../tools/lib/api/notes.mjs) | [13-task-thread](images/13-task-thread.png) |
| T16 | Cancel a task from the dashboard or the API. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | [14-task-cancel](images/14-task-cancel.png) |
| T17 | A part that ends on a question for you waits as needs input; your reply resumes that same session. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | [3-needs-you](images/3-needs-you.png) |
| T18 | Everything lives in plain files under tasks/<id>/, so a restarted server picks up where it stopped. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | terminal |
| T19 | A part that has worked over 60 minutes gets checked and split. | [tools/lib/long-part.mjs](../tools/lib/long-part.mjs) | [15-task-split-parked](images/15-task-split-parked.png) |
| T20 | A part longer than the cap that cannot be sharded becomes a chain of links that run one after another, each writing handoff.md. | [tools/lib/handoff.mjs](../tools/lib/handoff.mjs) | [16-task-chain](images/16-task-chain.png) |
| T21 | A part's clock counts only the time its runs worked, so waiting for you or a critic never reads as an overrun. | [dashboard/lib/vm/part-clock.js](../dashboard/lib/vm/part-clock.js) | [16-task-chain](images/16-task-chain.png) |
| T22 | Titles carry no ids and at most 70 characters; ids, paths and logs stay in Details. | [dashboard/lib/vm/plain-title.js](../dashboard/lib/vm/plain-title.js) | [1-tasks](images/1-tasks.png) |
| T23 | One plain stand-up style line per task and per part: product, what and why. | [dashboard/lib/vm/plain-summary.js](../dashboard/lib/vm/plain-summary.js) | [1-tasks](images/1-tasks.png) |
| T24 | Each task ends with a report run that has no tools and writes the task report. | [tools/lib/report-run.mjs](../tools/lib/report-run.mjs) | [2-task-detail](images/2-task-detail.png) |
| T25 | Before a report is trusted, the merges, commits and restarts it claims are checked against what git and the server can show; a claim it cannot find is marked UNVERIFIED. | [tools/lib/flow/claim-check.mjs](../tools/lib/flow/claim-check.mjs) | [18-task-unverified](images/18-task-unverified.png) |
| T26 | A parked part (a question only you can answer) is never merged and blocks its dependants. | [tools/lib/parked.mjs](../tools/lib/parked.mjs) | [15-task-split-parked](images/15-task-split-parked.png) |
| T27 | Every wait is recorded with an owner, a deadline and a fallback; in this build the self-check only reads overdue waits and applies no fallback. | [tools/lib/sched/waits.mjs](../tools/lib/sched/waits.mjs) | terminal |
| T28 | A task with priority 1 goes first; after 5 minutes without a free slot it may preempt a run. | [tools/lib/priority.mjs](../tools/lib/priority.mjs) | [1-tasks](images/1-tasks.png) |
| T29 | The preemption clock is kept on disk, so a restart does not start the count over. | [tools/lib/preempt-clock.mjs](../tools/lib/preempt-clock.mjs) | terminal |
| T30 | A part that waited for its slot moves to any free one after moveAfterMinutes (default 2). | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | terminal |
| T31 | Task ids and the times the server writes follow your own time zone (the timeZone key, else the machine zone). | [tools/lib/local-time.mjs](../tools/lib/local-time.mjs) | terminal |

## Planner

| Id | What it does | Where | Screen |
|---|---|---|---|
| P1 | A planner run splits a task into parts and sizes each one (minutes and kind). | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | [27-task-split](images/27-task-split.png) |
| P2 | A plan validator shards long research and QA, re-plans a lopsided plan once and serializes parts that own the same files. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | terminal |
| P3 | A brief that says "Plan exactly N parts" keeps exactly that many parts. | [tools/lib/strategy/plan-section.mjs](../tools/lib/strategy/plan-section.mjs) | terminal |
| P4 | Partwise picks how each task runs: Solo, Chain, Pair, Hybrid or Fleet, by the earliest expected finish that fits the budget. | [tools/lib/strategy/choose.mjs](../tools/lib/strategy/choose.mjs) | [30-task-details](images/30-task-details.png) |
| P5 | A coupling score measures how much planned work more than one builder part would touch. | [tools/lib/strategy/coupling.mjs](../tools/lib/strategy/coupling.mjs) | terminal |
| P6 | A cost model estimates finish time and tokens for each run mode before any part exists. | [tools/lib/strategy/estimate.mjs](../tools/lib/strategy/estimate.mjs) | terminal |
| P7 | Predicted against actual finish time and tokens per mode adjust the cost model, with plain code and no model calls. | [tools/lib/strategy/learn.mjs](../tools/lib/strategy/learn.mjs) | terminal |
| P8 | Every run prompt (planner, worker, resume, critic, report) is built from plain data by one module. | [tools/lib/strategy/run-prompt.mjs](../tools/lib/strategy/run-prompt.mjs) | terminal |
| P9 | Plan intake drops any planned part whose job is to merge other parts, since Partwise lands every part itself. | [tools/lib/flow/steward-drop.mjs](../tools/lib/flow/steward-drop.mjs) | terminal |
| P10 | Code in a second repo becomes a task of its own instead of a part that the guard would stop. | [tools/lib/repo-scope.mjs](../tools/lib/repo-scope.mjs) | terminal |
| P11 | A review part is kept off the runs that built the work it checks. | [tools/lib/flow/seat-place.mjs](../tools/lib/flow/seat-place.mjs) | terminal |
| P12 | A part may edit the tests and the API doc page that map to its own files without asking for a grant. | [tools/lib/own-files.mjs](../tools/lib/own-files.mjs) | terminal |
| P13 | A path table maps a changed file to the test suites that cover it. | [tools/lib/flow/suite-map.mjs](../tools/lib/flow/suite-map.mjs) | terminal |
| P14 | A project TODO.md convention, one human-editable item per line, plus the project registry. | [tools/lib/todo.mjs](../tools/lib/todo.mjs) | terminal |

## Critic

| Id | What it does | Where | Screen |
|---|---|---|---|
| C1 | A separate critic run that did not write the code judges every part: PASS, REVISE or FAIL. | [docs/CRITIC.md](../docs/CRITIC.md) | [12-task-verdicts](images/12-task-verdicts.png), [33-task-failed](images/33-task-failed.png) |
| C2 | A PASS counts only for the exact commit it judged; a new commit needs a new verdict. | [tools/lib/verdict-trust.mjs](../tools/lib/verdict-trust.mjs) | [28-task-verdict](images/28-task-verdict.png) |
| C3 | A docs-only, tests-only or small change gets a short diff-only critic with a 10-minute end; the full critic is its retry. | [tools/lib/critic-class.mjs](../tools/lib/critic-class.mjs) | terminal |
| C4 | An evidence gate holds a part back from its critic until it has a commit past its base, a test count line in its report (not for a docs-only change) and its head commit named; a missing item resumes the part once. | [tools/lib/critic-class.mjs](../tools/lib/critic-class.mjs) | terminal |
| C5 | A REVISE stands only on evidence a retry can act on; a security, guard or weakened-test concern is never demoted. | [tools/lib/critic-verdict.mjs](../tools/lib/critic-verdict.mjs) | terminal |
| C6 | A critic file with no usable verdict line never reads as PASS; a HOLES, REVISE or FAIL anywhere in a report beats a PASS. | [tests/core/critic-verdict.mjs](../tests/core/critic-verdict.mjs) | terminal |
| C7 | A part whose critic still says REVISE at its last round stops there, keeps its notes and the judged commit, and emits one event. | [tools/lib/revise-limit.mjs](../tools/lib/revise-limit.mjs) | [16-task-chain](images/16-task-chain.png) |
| C8 | Critic runs take at most half the run slots and always at least one. | [tools/lib/critic-slots.mjs](../tools/lib/critic-slots.mjs) | terminal |
| C9 | A small kept lane lets short runs start while the long ones fill the slots. | [tools/lib/critic-slots.mjs](../tools/lib/critic-slots.mjs) | terminal |
| C10 | The critic gets a run summary of the part's work runs made by code, so it never has to scan a run stream itself. | [tools/lib/run-summary.mjs](../tools/lib/run-summary.mjs) | terminal |
| C11 | A QA part tests one fixed commit, recorded when it first starts. | [tools/lib/qa-pin.mjs](../tools/lib/qa-pin.mjs) | terminal |
| C12 | A part whose only pending step is its critic review counts as done for the parts that depend on it, once its commits are on the base. | [tools/lib/review-gate.mjs](../tools/lib/review-gate.mjs) | terminal |

## Merge

| Id | What it does | Where | Screen |
|---|---|---|---|
| M1 | A part lands only after its critic said PASS on the exact commit about to land and you said yes to that same commit. | [tools/lib/land.mjs](../tools/lib/land.mjs) | [3-needs-you](images/3-needs-you.png) |
| M2 | Auto-land is opt-in and off by default. | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |
| M3 | Every landing is a trial first: a --no-ff merge in a lander worktree at the target's tip, then the repo's test command. | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |
| M4 | The trial's test command gets 20 minutes by default (land.testTimeoutMin). | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |
| M5 | After a good trial the target branch moves only if it is still where the trial started. | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |
| M6 | Landing stays on your machine: no network git command, no network call, no forced ref, and no checkout of yours is reset. | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |
| M7 | A held part never lands inside another part's branch. | [tests/land/held-part.mjs](../tests/land/held-part.mjs) | terminal |
| M8 | With land.authors set, every commit a branch brings must carry one of your listed emails as author and committer, or the part is held. | [tools/lib/commit-identity.mjs](../tools/lib/commit-identity.mjs) | terminal |
| M9 | Landing trials reuse one persistent lander worktree per repo and slot instead of adding a fresh one each time. | [tools/lib/lander-worktree.mjs](../tools/lib/lander-worktree.mjs) | terminal |
| M10 | The target branch is main by default; a project entry may set its own target and test command. | [tools/lib/land.mjs](../tools/lib/land.mjs) | terminal |

## Guard and pauses

| Id | What it does | Where | Screen |
|---|---|---|---|
| G1 | A Claude Code PreToolUse hook vets every tool call of the runs Partwise starts, attached through the CLI's --settings flag. | [tools/hooks/pretooluse-guard.mjs](../tools/hooks/pretooluse-guard.mjs) | [5-health-guard](images/5-health-guard.png) |
| G2 | The guard fails closed: bad input, a crash or 20 seconds without an answer mean deny. | [tools/hooks/pretooluse-guard.mjs](../tools/hooks/pretooluse-guard.mjs) | terminal |
| G3 | `start` refuses to boot when the guard hook is not attached or does not load. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| G4 | The billing and payment page check runs first, inline in the hook, before any other rule. | [tools/hooks/guard-worker.mjs](../tools/hooks/guard-worker.mjs) | terminal |
| G5 | Generic guard lists ship on by default: billing and payment pages, money commands, outward commands and secret shapes. | [tools/lib/guard-lists.mjs](../tools/lib/guard-lists.mjs) | terminal |
| G6 | A local overlay can add guard rules but cannot drop or turn off a default one; a bad overlay fails closed. | [tests/guard/guard-lists.mjs](../tests/guard/guard-lists.mjs) | terminal |
| G7 | Path fence 1: a run writes only inside its own worktree and outputs folder, never changes Partwise's controls and never deletes recursively. | [tools/lib/guard-paths.mjs](../tools/lib/guard-paths.mjs) | terminal |
| G8 | Path fence 2: a run never reads a CLI credential file, a keychain, an SSH key, a .env file or Partwise's server token. | [tools/lib/guard-paths.mjs](../tools/lib/guard-paths.mjs) | terminal |
| G9 | The secrets rule: no agent reads, lists, adds or deletes saved passwords or tokens. | [tools/lib/guard-secrets.mjs](../tools/lib/guard-secrets.mjs) | terminal |
| G10 | A run may stop only processes it can show are its own. | [tools/lib/guard-paths.mjs](../tools/lib/guard-paths.mjs) | terminal |
| G11 | Git and registry write rules keep a run from changing repo settings it does not own. | [tests/guard/guard-git-registry.mjs](../tests/guard/guard-git-registry.mjs) | terminal |
| G12 | Background Monitor commands get the same rules as the same Bash call; remote triggers and remote agent calls are denied for runs. | [tests/guard/hook-monitor.mjs](../tests/guard/hook-monitor.mjs) | terminal |
| G13 | A terminal tool exposed over MCP is judged as Bash or PowerShell. | [tests/guard/guard-worker-facts.mjs](../tests/guard/guard-worker-facts.mjs) | terminal |
| G14 | A run that ends on a guard deny is re-queued once with the rule in its prompt; a second one fails the part with a high flag. | [tools/lib/flow/guard-end.mjs](../tools/lib/flow/guard-end.mjs) | [16-task-chain](images/16-task-chain.png) |
| G15 | See paused runs and parts, recent violations and today's API-key spend against its caps, and lift a pause, from the Guard section. | [tools/lib/api/guard.mjs](../tools/lib/api/guard.mjs) | [24-guard-paused](images/24-guard-paused.png) |
| G16 | Health shows how often the guard timed out per hour. | [tools/lib/guard-timeouts.mjs](../tools/lib/guard-timeouts.mjs) | [29-health-checks](images/29-health-checks.png) |
| G17 | One redactor masks secrets in every text Partwise logs, says or shows. | [tools/lib/redact.mjs](../tools/lib/redact.mjs) | terminal |
| G18 | A pause switch stops new runs; it fails closed, staying on while either of its two records says on. | [tools/lib/pause.mjs](../tools/lib/pause.mjs) | [25-tasks-paused](images/25-tasks-paused.png) |
| G19 | Pause and resume from the terminal, with no server needed; a spend hold still holds after a resume. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| G20 | The pause route needs the word PAUSE to confirm. | [tools/lib/api/pause.mjs](../tools/lib/api/pause.mjs) | terminal |
| G21 | stop, pause and resume refuse when called from inside a run. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| G22 | A part waiting on a guard-paused part is parked with one Needs you line after 30 minutes, instead of waiting in silence. | [tools/lib/dispatch.mjs](../tools/lib/dispatch.mjs) | [15-task-split-parked](images/15-task-split-parked.png) |
| G23 | A run gets no third-party sign-in: other CLIs find empty config folders, and env names ending in KEY, _PAT, DSN or WEBHOOK are dropped. | [tools/lib/run-env.mjs](../tools/lib/run-env.mjs) | terminal |
| G24 | A run gets only the MCP servers Partwise lists (none by default), never the connectors that come with the sign-in. | [tools/lib/mcp-strict.mjs](../tools/lib/mcp-strict.mjs) | terminal |
| G25 | Every headless prompt carries a scratch rule naming the cleanup the guard allows, so runs do not try a recursive delete. | [tools/lib/scratch-rule.mjs](../tools/lib/scratch-rule.mjs) | terminal |
| G27 | Every run starts in the CLI's auto permission mode, never the bypass mode. | [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) | terminal |

## Seats and limits

| Id | What it does | Where | Screen |
|---|---|---|---|
| S1 | Several parts run at once in K run slots: 5 by default, any whole number from 1 to 16 through runSlots. | [tools/lib/slots.mjs](../tools/lib/slots.mjs) | Overview, which the screenshots leave out |
| S2 | A run start asks, in order, the limit reader, the memory gate, the disk gate and the weekly reserve, then takes the lowest free slot. | [tools/lib/slots.mjs](../tools/lib/slots.mjs) | terminal |
| S3 | A memory brake stops the newest run after 60 s under 2 GB free, and a new start waits for memory to come back. | [tests/sched/resources.mjs](../tests/sched/resources.mjs) | [4-health-resources](images/4-health-resources.png) |
| S4 | A memory reading that cannot be taken refuses every start with a plain reason (fail closed). | [tests/sched/resources.mjs](../tests/sched/resources.mjs) | terminal |
| S5 | No run starts while the state folder's disk has under 15 GB free (diskFloorGB changes it); Health shows the trend. | [tools/lib/resources.mjs](../tools/lib/resources.mjs) | [4-health-resources](images/4-health-resources.png) |
| S6 | Usage-limit holds come only from what Claude Code itself prints and end at its reported reset; with no reset given, 15 minutes. | [tools/lib/usage.mjs](../tools/lib/usage.mjs) | Overview, which the screenshots leave out |
| S7 | A statusLine command turns the CLI's rate limit data into one line such as "5h 24% \| wk 41%" and keeps the reading. | [tools/statusline.mjs](../tools/statusline.mjs) | terminal |
| S8 | A weekly reserve keeps a share of your week for your own use: near the reset, nothing new starts while too little is left. | [tools/lib/weekly-reserve.mjs](../tools/lib/weekly-reserve.mjs) | terminal (the README shows partwise reserve on the demo); the table is on the Overview, which the screenshots leave out |
| S9 | Read or set the weekly reserve from the terminal with `partwise reserve`. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| S10 | A stale weekly reading is refreshed with `claude -p /usage`, which costs no tokens. | [tools/lib/usage-read.mjs](../tools/lib/usage-read.mjs) | terminal |
| S11 | A per-task token budget flags a task once when a run takes it over. | [tools/lib/budget.mjs](../tools/lib/budget.mjs) | [17-task-budget](images/17-task-budget.png) |
| S12 | A daily token cap holds new runs at or over the cap until a higher cap or the next local day. | [tests/sched/budget.mjs](../tests/sched/budget.mjs) | not in the demo: the daily caps are off unless your config sets them, and the demo reads no config file |
| S13 | A daily dollar cap uses a price table you fill in; a missing price holds while the cap is set, and no cap figure ships by default. | [tests/sched/budget.mjs](../tests/sched/budget.mjs) | terminal |
| S14 | The API-key spend shown on Guard is an estimate from a list-price table in the code. | [tools/hq.mjs](../tools/hq.mjs) | [5-health-guard](images/5-health-guard.png) |
| S15 | Model and effort for a new run come from one model state, and the fallback reads only the limit readings. | [tools/lib/sched/models.mjs](../tools/lib/sched/models.mjs) | terminal |
| S16 | One sign-in per person: every run signs in the way your own CLI does, and Partwise keeps no per-run config folder. | [tools/lib/runner.mjs](../tools/lib/runner.mjs) | terminal |
| S17 | Routing calls are answered by the run-slot pool: one sign-in, K equal slots, nothing to route between. | [tools/lib/routing.mjs](../tools/lib/routing.mjs) | terminal |
| S18 | A stopped part's session resumes on whichever slot is free. | [tools/lib/sched/resume-seat.mjs](../tools/lib/sched/resume-seat.mjs) | terminal |

## Modes

| Id | What it does | Where | Screen |
|---|---|---|---|
| MO1 | Three modes, labelled Day, Night and Away on screen (Away keeps the stored id vacation). | [dashboard/lib/vm/modes.js](../dashboard/lib/vm/modes.js) | [6-modes](images/6-modes.png) |
| MO2 | The mode file defaults every missing key and is written atomically with a version bump. | [tools/lib/modes.mjs](../tools/lib/modes.mjs) | terminal |
| MO3 | Night and away schedules switch the mode on your machine's own clock, daylight saving included. | [tools/lib/modes.mjs](../tools/lib/modes.mjs) | [6-modes](images/6-modes.png) |
| MO4 | The server checks the mode schedule every 30 s. | [tools/lib/api/modes.mjs](../tools/lib/api/modes.mjs) | terminal |
| MO5 | The Modes page shows each mode's schedule, projects and flags, plus any schedule problems. | [dashboard/lib/vm/modes.js](../dashboard/lib/vm/modes.js) | [6-modes](images/6-modes.png), [23-modes-phone](images/23-modes-phone.png) |

## Dashboard pages

| Id | What it does | Where | Screen |
|---|---|---|---|
| D1 | A local dashboard with five pages: Overview, Tasks, Needs you, Health and Modes. | [dashboard/lib/routes.js](../dashboard/lib/routes.js) | [1-tasks](images/1-tasks.png) |
| D2 | Overview: the Runs tile, the runs card, the Needs you rows and the pause state on one page. | [dashboard/lib/vm/overview.js](../dashboard/lib/vm/overview.js) | Overview, which the screenshots leave out |
| D3 | When the pause state cannot be read, every page shows Paused (fail closed), with Resume. | [tools/lib/api/overview.mjs](../tools/lib/api/overview.mjs) | [32-tasks-pause-unknown](images/32-tasks-pause-unknown.png) |
| D4 | Every badge and total in the dashboard comes from one counts snapshot with a rising rev. | [tools/lib/api/counts.mjs](../tools/lib/api/counts.mjs) | [1-tasks](images/1-tasks.png) |
| D5 | The Tasks page lists every task with its project and parts done; a task's detail adds its estimated finish. | [dashboard/lib/vm/tasks.js](../dashboard/lib/vm/tasks.js) | [1-tasks](images/1-tasks.png) |
| D6 | A task's page shows its parts, a timeline of when each ran, the critic verdicts and the final report. | [dashboard/lib/routes.js](../dashboard/lib/routes.js) | [2-task-detail](images/2-task-detail.png) |
| D7 | Needs you holds only what you can answer: questions, guard holds and land approvals, nothing else. | [tools/lib/api/needs-you.mjs](../tools/lib/api/needs-you.mjs) | [3-needs-you](images/3-needs-you.png), [22-needs-you-phone](images/22-needs-you-phone.png) |
| D8 | Each Needs you item is one plain line, the project name first, with no ids, paths or logs. | [tools/lib/needs-you-plain.mjs](../tools/lib/needs-you-plain.mjs) | [3-needs-you](images/3-needs-you.png) |
| D9 | An answered item drops off Needs you. | [tools/lib/needs-you.mjs](../tools/lib/needs-you.mjs) | [26-needs-you-empty](images/26-needs-you-empty.png) |
| D10 | Health shows the heartbeat, the commit the server runs and stale code. | [dashboard/lib/vm/health.js](../dashboard/lib/vm/health.js) | [19-health-server](images/19-health-server.png) |
| D11 | Health graphs for free memory, server delay and free disk, with a disk warning. | [tests/server/health-history.mjs](../tests/server/health-history.mjs) | [4-health-resources](images/4-health-resources.png) |
| D12 | An optional "Before a long run" group on Health, off unless longRunChecks is true; in this build its checks are stand-ins, so it answers no lines even when on. | [tools/lib/health.mjs](../tools/lib/health.mjs) | not in the demo: it is off unless your config turns it on, and the demo reads no config file |
| D13 | Streamer mode swaps names, emails and paths for neutral labels, for streams and screenshots. | [dashboard/lib/streamer.js](../dashboard/lib/streamer.js) | [20-tasks-streamer](images/20-tasks-streamer.png) |
| D14 | Live updates over server-sent events, replayed from Last-Event-ID, with a ping every 25 s. | [tools/lib/api/events.mjs](../tools/lib/api/events.mjs) | [1-tasks](images/1-tasks.png) |
| D15 | Agent text renders as safe markdown: everything is escaped first. | [dashboard/lib/md.js](../dashboard/lib/md.js) | [2-task-detail](images/2-task-detail.png) |
| D16 | Every time on the dashboard is shown in the viewer's local time zone. | [dashboard/lib/time.js](../dashboard/lib/time.js) | [2-task-detail](images/2-task-detail.png) |
| D17 | Project labels come from your own projects or the folder name, never from a list in the code. | [dashboard/lib/vm/project-labels.js](../dashboard/lib/vm/project-labels.js) | [1-tasks](images/1-tasks.png) |
| D18 | A phone layout with a bottom tab bar and a More sheet; settings live on Modes, next to a theme toggle. | [dashboard/lib/routes.js](../dashboard/lib/routes.js) | [21-tasks-phone](images/21-tasks-phone.png), [22-needs-you-phone](images/22-needs-you-phone.png), [23-modes-phone](images/23-modes-phone.png) |
| D19 | A banner tells you when the server restarted and the page needs a reload. | [dashboard/app-src/src/components/AppBanner.tsx](../dashboard/app-src/src/components/AppBanner.tsx) | [31-tasks-restarted](images/31-tasks-restarted.png) |
| D20 | The Overview's Weekly reserve table edits the reserve inline, with validation and undo. | [tests/ui/reserve-table.mjs](../tests/ui/reserve-table.mjs) | Overview, which the screenshots leave out |

## Notify

| Id | What it does | Where | Screen |
|---|---|---|---|
| N1 | An optional notify hook (a webhook, a local command or both) fires on four events; it is off by default. | [tools/lib/notify.mjs](../tools/lib/notify.mjs) | terminal |
| N2 | The default payload is minimal (event, task id, title); the fuller task text goes out only when you opt in. | [tools/lib/notify.mjs](../tools/lib/notify.mjs) | terminal |
| N3 | A notify command gets the payload as one JSON line on standard input, never in its arguments or environment. | [tools/lib/notify.mjs](../tools/lib/notify.mjs) | terminal |
| N4 | Each notify target gets 5 s; a slow or broken target never blocks a run. | [tools/lib/notify.mjs](../tools/lib/notify.mjs) | terminal |
| N5 | Each event is sent once from its emit site, to a receiver on the loopback address in the test. | [tests/notify/events.mjs](../tests/notify/events.mjs) | terminal |
| N6 | docs/NOTIFY.md covers piping the events into tools such as Slack, Discord or ntfy (the README Notify line). | [README.md](../README.md) | terminal |

## Setup

| Id | What it does | Where | Screen |
|---|---|---|---|
| SU1 | `doctor` checks the Node, git and Claude Code versions and reads no credential, token, settings or env file. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU2 | `init` makes the state folder and copies the example config to your config, never over an existing one. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU3 | `start` runs one server per state folder: a server still running or a port already in use refuses. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU4 | `start` waits for the server's health answer and stops what it started if none comes. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU5 | `stop` stops only the server its record names, after the process table proves the pid is still that server. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU6 | `start` and `stop` are Windows only for now; on macOS or Linux `doctor` and `init` work and `start` says no in one line. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU7 | `help`, or any verb with --help, prints the usage; an unknown verb gets it on stderr with exit 1. | [tools/lib/cli.mjs](../tools/lib/cli.mjs) | terminal |
| SU8 | The first `start` installs the dashboard's pinned packages with npm ci and builds it; later starts rebuild when sources change. | [tools/lib/app-build.mjs](../tools/lib/app-build.mjs) | terminal |
| SU9 | Config keys for where work goes: projectsRoot, worktreeRoot, dataRoot, timeZone and longRunChecks. | [config/partwise.example.json](../config/partwise.example.json) | terminal |
| SU10 | A setup guide you paste into your own coding agent, which walks the setup with you and asks before it touches config. | [README.md](../README.md) | terminal |
| SU11 | Node ^20.19.0 or >=22.12.0, git and Claude Code are the only requirements. | [package.json](../package.json) | terminal |

## Tests and checks

| Id | What it does | Where | Screen |
|---|---|---|---|
| TC1 | `npm test` runs every test folder under tests/, one file at a time, then the fixture check. | [tests/lib/run-all.mjs](../tests/lib/run-all.mjs) | terminal |
| TC2 | Each test file gets 15 minutes before its process tree is stopped. | [tests/lib/run-all.mjs](../tests/lib/run-all.mjs) | terminal |
| TC3 | Tests never see your state or sign-in folder: each file runs without HQ_ENV and CLAUDE_CONFIG_DIR. | [tests/lib/run-all.mjs](../tests/lib/run-all.mjs) | terminal |
| TC4 | A mock of the Claude Code CLI answers in stream-json like a real run and spends nothing. | [tools/lib/mock-claude.mjs](../tools/lib/mock-claude.mjs) | terminal |
| TC5 | Fixtures are generated from made-up values; npm test checks them with --check. | [tests/fixtures/generate.mjs](../tests/fixtures/generate.mjs) | terminal |
| TC6 | Guard test probes are joined from pieces at run time, and a test proves no file holds a whole probe. | [tests/probes/no-literal.mjs](../tests/probes/no-literal.mjs) | terminal |
| TC7 | Every guard rule has one allow case and one deny case. | [tests/guard/guard-rule-matrix.mjs](../tests/guard/guard-rule-matrix.mjs) | terminal |
| TC8 | Every spend cap and stop rule has one allow case and one deny case. | [tests/guard/guard-spend.mjs](../tests/guard/guard-spend.mjs) | terminal |
| TC9 | doc-claims: the docs claim only what the tree backs. | [tests/hygiene/doc-claims.mjs](../tests/hygiene/doc-claims.mjs) | terminal |
| TC10 | deps-pinned: every npm project pins exact versions and keeps its lockfile in step. | [tests/hygiene/deps-pinned.mjs](../tests/hygiene/deps-pinned.mjs) | terminal |
| TC11 | no-remote: the shipped code sends no telemetry and checks for no update. | [tests/hygiene/no-remote.mjs](../tests/hygiene/no-remote.mjs) | terminal |
| TC12 | image-metadata: no image carries metadata, and every screenshot has a real route and alt text. | [tests/hygiene/image-metadata.mjs](../tests/hygiene/image-metadata.mjs) | terminal |
| TC13 | imports-resolve: every relative import names a file that is in the repo. | [tests/hygiene/imports-resolve.mjs](../tests/hygiene/imports-resolve.mjs) | terminal |
| TC14 | no-fixed-zone: every time shown or stored reads your own zone at run time. | [tests/hygiene/no-fixed-zone.mjs](../tests/hygiene/no-fixed-zone.mjs) | terminal |
| TC15 | no-founder-layout: every default folder comes from Partwise's own config and data folder. | [tests/hygiene/no-founder-layout.mjs](../tests/hygiene/no-founder-layout.mjs) | terminal |
| TC16 | no-old-name: the old two-word product name never comes back into the tree. | [tests/hygiene/no-old-name.mjs](../tests/hygiene/no-old-name.mjs) | terminal |
| TC17 | funding: funding.json is a FLOSS/fund manifest that offers a contact route only. | [tests/hygiene/funding.mjs](../tests/hygiene/funding.mjs) | terminal |
| TC18 | End-to-end tests: a server on your state folder cuts part worktrees in your repos, and each run's start line names its guard settings. | [tests/e2e/run-start-line.mjs](../tests/e2e/run-start-line.mjs) | terminal |
| TC19 | Landing tests run on made-up temporary repos through one shared harness. | [tests/land/harness.mjs](../tests/land/harness.mjs) | terminal |
| TC20 | A boot smoke test starts the server on a new, empty state folder with the mock CLI. | [tests/smoke/boot.mjs](../tests/smoke/boot.mjs) | terminal |
| TC21 | A test that serves takes its port from the HQ_PORTS lease or lets the OS pick one. | [tests/lib/run-all.mjs](../tests/lib/run-all.mjs) | terminal |
| TC22 | Streamer mode is render-tested: the dashboard is built with the repo's own vite and served to check the swap. | [tests/ui/streamer-mode.mjs](../tests/ui/streamer-mode.mjs) | terminal |
| TC23 | A recorded end-to-end check: one one-part task from start through the planner, a guarded part, a critic PASS and your yes to the land on main. | [README.md](../README.md) | terminal |

## Other

| Id | What it does | Where | Screen |
|---|---|---|---|
| O1 | An event log of one JSON line per event (time, type, level, task, part, text), readable through the API. | [tools/lib/events.mjs](../tools/lib/events.mjs) | terminal (the README shows one line of the demo log); no page lists the log |
| O2 | Runtime logs are bounded: the event log rotates at 5 MB and old rotated files and leftovers are removed. | [tools/lib/runtime-bounds.mjs](../tools/lib/runtime-bounds.mjs) | terminal |
| O3 | The server keeps its own log, so a failed boot leaves its reason on disk; it rotates at 5 MB. | [tools/lib/server-log.mjs](../tools/lib/server-log.mjs) | terminal |
| O4 | The local server listens on 127.0.0.1 by default and checks Host on every request, a per-start token on every API path and Origin on every state-changing API call; every answer carries no-frame, no-sniff, no-referrer and no-store headers. | [tools/lib/http-guard.mjs](../tools/lib/http-guard.mjs) | terminal |
| O5 | An optional LAN mode needs PARTWISE_LAN_TOKEN of at least 32 characters. | [tools/lib/http-guard.mjs](../tools/lib/http-guard.mjs) | terminal |
| O6 | A stop by pid ends only the process that was started, never a stranger that reused its number. | [tools/lib/safe-kill.mjs](../tools/lib/safe-kill.mjs) | terminal |
| O7 | A scratch-folder cleanup tool: dry run by default, --apply to delete, and never deletes through a link. | [tools/scratch-clean.mjs](../tools/scratch-clean.mjs) | terminal |
| O8 | A worktree cleanup tool removes one linked worktree without deleting through a junction or symlink. | [tools/worktree-clean.mjs](../tools/worktree-clean.mjs) | terminal |
| O9 | Writes are atomic: a crash, a kill or a full disk never leaves a partial file. | [tools/lib/safe-write.mjs](../tools/lib/safe-write.mjs) | terminal |
| O10 | Each run's process tree is recorded and stopped when its attempt ends (Windows). | [tools/lib/proctree.mjs](../tools/lib/proctree.mjs) | terminal |
| O11 | Git called by the server fails at once instead of waiting on a hidden sign-in prompt. | [tools/lib/git-failfast.mjs](../tools/lib/git-failfast.mjs) | terminal |
| O12 | The dashboard data is built in a worker thread, so the server stays responsive. | [tools/lib/data-worker.mjs](../tools/lib/data-worker.mjs) | terminal |
| O13 | The server watches its own event loop and times each route and timer. | [tools/lib/req-profile.mjs](../tools/lib/req-profile.mjs) | [4-health-resources](images/4-health-resources.png) |
| O14 | An open-task index and a task archive keep reads fast as task folders grow. | [tools/lib/task-index.mjs](../tools/lib/task-index.mjs) | terminal |
| O15 | One shared system reading serves every server timer, at most once per 60 s. | [tools/lib/sysread.mjs](../tools/lib/sysread.mjs) | terminal |
| O16 | The default server port is a constant in ports.mjs: 7310. | [tools/lib/ports.mjs](../tools/lib/ports.mjs) | terminal |
| O17 | A documented HTTP API your own scripts can call, one page per area under docs/api/. | [README.md](../README.md) | terminal |
| O18 | Issue forms open with a note to scrub secrets first; blank issues are off; a PR template asks for the checks you ran. | [.github/ISSUE_TEMPLATE/config.yml](../.github/ISSUE_TEMPLATE/config.yml) | terminal |
| O19 | SECURITY.md for private reports, a threat model boundary by boundary, and terms notes with the file behind each line. | [README.md](../README.md) | terminal |
| O21 | A receipts page reports the author's own use: over 2,600 tasks split into over 4,900 parts, and a first-pass rate of about 85% at the critic. | [README.md](../README.md) | terminal |

## The demo

| Id | What it does | Where | Screen |
|---|---|---|---|
| DM1 | `node tools/demo/demo.mjs` seeds a throwaway folder with made-up tasks, starts the server on it with dispatch off and the mock CLI, and steps through seven flows with `--scene`. | [tools/demo/demo.mjs](../tools/demo/demo.mjs) | [DEMO.md](DEMO.md) |
