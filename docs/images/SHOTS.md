# Screenshots

Synthetic demo data: every image here comes from the demo (`node tools/demo/demo.mjs`, see [DEMO.md](../DEMO.md)), with
made-up tasks in the made-up projects project-a, project-b and project-c, served with dispatch off and the mock CLI, so
no real name or machine path is on screen. One reading is not demo data: the clock in the top bar shows the time of
the capture. The Health disk check reads a made-up free share the demo writes, not the drive the demo runs on.

Captured with Edge headless at 1440 pixels wide; the phone shots are 390 wide at twice the pixel density. Reduced
motion was on, so no fade is caught half way.

| Image | Route | Alt text |
|---|---|---|
| `1-tasks.png` | `#/tasks` | Partwise dashboard, Tasks list: eight made-up tasks in parallel, five running with their parts done and three queued, each with its project |
| `2-task-detail.png` | `#/tasks/<id>` | One finished made-up task: nine of nine parts done, a timeline of when each part ran, the critic verdicts and the final report |
| `3-needs-you.png` | `#/inbox` | Needs you, where the human in the loop answers: a made-up question with answer buttons, a guard hold and a land approval |
| `4-health-resources.png` | `#/health` | Health charts of made-up data: free memory with one dip under 2 GB, server delay, and free disk above its 15 GB line |
| `5-health-guard.png` | `#/health/guard` | The Guard section of Health, the guardrails at work: nothing paused, API spend against its cap, and three made-up blocked tool calls |
| `6-modes.png` | `#/modes` | The Modes page: Day on, Night and Away off, each card with its schedule and flag switches, and made-up projects on Night and Away |
| `7-tasks-composer.png` | `#/tasks` | The New task composer with a made-up brief typed, the project and model picks, Send and Templates |
| `8-tasks-templates.png` | `#/tasks` | The Templates picker open under the composer, with three made-up templates in the Fix, QA and Write groups |
| `9-tasks-short-brief.png` | `#/tasks` | The composer with only two words typed, fix it, and Send held until the brief says more |
| `10-task-parts-hold.png` | `#/tasks/<id>` | A made-up task with three parts: one done with a PASS, one running, and one waiting on a file another task holds, with Release hold |
| `11-task-research.png` | `#/tasks/<id>` | A made-up research task: part 1 compared two libraries and passed review, and part 2 asks you which one to use |
| `12-task-verdicts.png` | `#/tasks/<id>` | Made-up critic verdicts on three parts: PASS, PASS with the land waiting for your yes, and needs work with two notes |
| `13-task-thread.png` | `#/tasks/<id>` | A made-up task thread: a note you added and a message you sent to its running part 3 |
| `14-task-cancel.png` | `#/tasks/<id>` | The cancel sheet over a made-up task: the two open parts stop, and finished parts keep their work |
| `15-task-split-parked.png` | `#/tasks/<id>` | Made-up parts: one split at its 64 minute check, one paused by the guard, one parked behind it, and the part that took the rest |
| `16-task-chain.png` | `#/tasks/<id>` | Six made-up parts: a chain of three links with link 2 running, a long part on its honest clock, a revise limit and a guard re-queue |
| `17-task-budget.png` | `#/tasks/<id>` | A made-up task thread: a guard re-queue, a part stopped at its revise limit, and the stop for its token budget |
| `18-task-unverified.png` | `#/tasks/<id>` | A made-up final report whose merge claim git cannot show, marked UNVERIFIED at the top by the claim check |
| `19-health-server.png` | `#/health` | The server card on Health: a recent check-in, current code, and two readings not reported yet |
| `20-tasks-streamer.png` | `#/tasks` | Streamer mode on: the made-up task titles and project names swapped for neutral labels such as Project A |
| `21-tasks-phone.png` | `#/tasks` | The Tasks page at phone width with the More sheet open: Health, Modes, settings and the theme switch |
| `22-needs-you-phone.png` | `#/inbox` | Needs you at phone width: three made-up items stacked as cards above the bottom tab bar |
| `23-modes-phone.png` | `#/modes` | The Modes page at phone width: the Day card on, with its schedule and flags, above the bottom tab bar |
| `24-guard-paused.png` | `#/health/guard` | The Guard section with one made-up part paused for writing outside its worktree, a Re-queue part button and the recent blocks |
| `25-tasks-paused.png` | `#/tasks` | Everything paused by you: a banner on every page says who paused and when, with Resume |
| `26-needs-you-empty.png` | `#/inbox` | Needs you empty after the made-up answers: no questions, no approvals and no guard holds waiting |
| `27-task-split.png` | `#/tasks/<id>` | A made-up plan of three parts with their minutes: two running at once on their own run slots, the third waiting for both |
| `28-task-verdict.png` | `#/tasks/<id>` | A made-up one-part task after review: the critic PASS with two notes, and the final report on its way |
| `29-health-checks.png` | `#/health` | Two lines of the Health checks: guard timeouts, none in the last hour, and leftover processes, not checked |
| `30-task-details.png` | `#/tasks/<id>` | A made-up task with Details open: its id, project, the fleet mode and the branches of its two started parts |
| `31-tasks-restarted.png` | `#/tasks` | After a server restart the open page asks for a reload: the banner under the top bar, with its Reload button |
| `32-tasks-pause-unknown.png` | `#/tasks` | The pause state cannot be read, so the dashboard treats it as paused and never shows not paused |
| `33-task-failed.png` | `#/tasks/<id>` | A made-up failed task: part 1 passed review, and the critic failed part 2 with one note, so the task ended as failed |

## Rows and demo state

Names: `1-tasks.png` to `6-modes.png` keep their names; every other image is `<n>-<page>-<what>.png`, numbered
from 7, and a phone shot ends in `-phone`. Rows are the ids in [FEATURES.md](../FEATURES.md). The demo state is
what `node tools/demo/demo.mjs` was showing: the seed as it is, or a flow step set with `--scene <flow> --step <n>`.
Every image is synthetic demo data.

- `1-tasks.png`: rows D5, T22, T23, T28, D17, D1, D4, D14; `--scene needs-you --step 2 (the question answered)`.
- `2-task-detail.png`: rows D6, T24, D15, D16; the seed as it is.
- `3-needs-you.png`: rows D7, D8, T17, M1; the seed as it is.
- `4-health-resources.png`: rows D11, S3, S5, O13; the seed as it is.
- `5-health-guard.png`: rows G1, S14; `--scene pause --step 1`.
- `6-modes.png`: rows MO1, MO3, MO5; the seed as it is.
- `7-tasks-composer.png`: rows T4; the seed as it is.
- `8-tasks-templates.png`: rows T5; the seed as it is.
- `9-tasks-short-brief.png`: rows T6; the seed as it is.
- `10-task-parts-hold.png`: rows T12, T13; the seed as it is.
- `11-task-research.png`: rows T11; the seed as it is.
- `12-task-verdicts.png`: rows C1; the seed as it is.
- `13-task-thread.png`: rows T14, T15; the seed as it is.
- `14-task-cancel.png`: rows T16; `--scene needs-you --step 2 (the question answered)`.
- `15-task-split-parked.png`: rows T19, G22, T26; the seed as it is.
- `16-task-chain.png`: rows T20, T21, C7, G14; the seed as it is.
- `17-task-budget.png`: rows S11; the seed as it is.
- `18-task-unverified.png`: rows T25; the seed as it is.
- `19-health-server.png`: rows D10; the seed as it is.
- `20-tasks-streamer.png`: rows D13; `--scene needs-you --step 2 (the question answered)`.
- `21-tasks-phone.png`: rows D18; the seed as it is.
- `22-needs-you-phone.png`: rows D18, D7; the seed as it is.
- `23-modes-phone.png`: rows D18, MO5; the seed as it is.
- `24-guard-paused.png`: rows G15; `--scene pause --step 2`.
- `25-tasks-paused.png`: rows G18; `--scene needs-you --step 2`, then pause step 3.
- `26-needs-you-empty.png`: rows D9; `--scene pause --step 4`, then land step 2, then needs-you step 2.
- `27-task-split.png`: rows P1; `--scene split --step 3`.
- `28-task-verdict.png`: rows C2; `--scene verdict --step 3`.
- `29-health-checks.png`: rows G16; the seed as it is.
- `30-task-details.png`: rows T8, P4; the seed as it is.
- `31-tasks-restarted.png`: rows D19; the seed as it is, the question answered, and the page holding its token from before a restart.
- `32-tasks-pause-unknown.png`: rows D3; `--scene needs-you --step 2`, then overview step 3.
- `33-task-failed.png`: rows C1; the seed as it is.
