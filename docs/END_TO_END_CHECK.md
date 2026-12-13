# The end-to-end check

One task, from a fresh clone to a commit on the target repo's main, run once on a pre-release commit. This page says what ran, what came back, how to run it again, and what it did not cover.

## What ran

- Partwise at a pre-release commit, a fresh `git clone`. `partwise start` built the dashboard itself on its first start.
- Windows 11 Pro, Node 24.16.0, git 2.49.0 for Windows and Claude Code 2.1.337, on the user's own Claude Code sign-in.
- A shell with none of the `HQ_*` variables Partwise reads, and `TEMP` and `TMP` pointed at a folder beside the clone, so every temporary folder the check made was easy to find and remove.
- A scratch target repo: `git init -b main`, a `README.md` with one line, one commit.
- `config/partwise.local.json` as `partwise init` wrote it, with these keys changed: `projectsRoot` set to the folder that holds the target; one project, `{ "id": "e2e-target", "path": "<target folder name>", "deploysOnMain": false, "testCommand": "node --version" }`; `dataRoot` and `worktreeRoot` in that same folder; `runSlots` 1. `stateDir` kept its default, `.partwise`.

The test command is a stand-in. `node --version` shows only that the land runs the configured command and reads its exit code; a real project puts its own test suite there.

## The steps

| Step | Command | Exit | What came back |
|---|---|---|---|
| 1. Check | `node bin/partwise.mjs doctor` | 0 | node, git and Claude Code found, `all green.` |
| 2. Set up | `node bin/partwise.mjs init` | 0 | `state folder made`, `config copied from config/partwise.example.json`; then the config keys above |
| 3. Start | `node bin/partwise.mjs start --port <port>` | 0 | `up: http://localhost:<port>/`, `run slots: 1.`; the server log says `dispatcher running` and `proc sweep: off (no roots for this state folder)` |
| 4. Task | `node bin/partwise.mjs task "In README.md, add a Usage section with two short lines." --project e2e-target` | 0 | `task <id> is in.` |
| 5. Yes | `POST /api/v2/needs-you/ack` with the card's `id`, `"decision": "yes"` and the full commit | 200 | `"decision": "yes"` and the approval record for that commit |
| 6. Stop | `node bin/partwise.mjs stop` | 0 | `stopped: pid <pid> on port <port>, plus 3 child process(es) of its own. nobody else got touched.`; nothing listens on the port after it |

Between the task and the yes, with nothing typed:

- The planner run planned one part, "Add Usage section to README.md", of kind write with `README.md` as its file, and the dispatcher put it on the one run slot.
- The part ran in its own git worktree under the configured worktree root, on its own branch, `agents/<slot>/pw-<task>-p1`, and made one commit that adds four lines to `README.md`.
- The first line Partwise keeps of each run names the guard settings the run got: `"permissionMode":"auto","guardCheck":"loaded","settings":"<clone>/.partwise/runtime/run-settings.json"`, for the planner, the part and the critic alike.
- A separate critic run said PASS. Its verdict holds the full 40-character sha of the commit it judged, and the part's status holds the same sha.
- `GET /api/v2/needs-you` then listed one land-approval card, `land:<task>/1@<first 12 characters of the sha>`, with verdict PASS, that full commit, the branch and target `main`.

From the task to the card took about 70 seconds. The yes went out with the server's token, the way the dashboard sends it, plus the server's own Origin ([needs-you.md](api/needs-you.md)). It came from a plain script outside every Partwise run, which the peer-process proof lets through; on Windows a yes from a process inside a run gets 403. The land followed 1.6 seconds later: a trial `--no-ff` merge in a lander worktree, the test command with exit 0, and then main moved to the merge commit. `git log --oneline -3` on the target's main:

```
<merge>  Land part 1 of task <task>
<commit> Add Usage section to README
<first>  Initial README
```

The target's working tree was clean after it, and the server log never showed a process sweep.

## Run it again

1. Clone this repo into an empty folder, and make a scratch target repo beside it with one commit on `main`.
2. In a shell with no `HQ_*` variables, run `node bin/partwise.mjs doctor`, then `node bin/partwise.mjs init`.
3. Set the keys above in `config/partwise.local.json`, with your own test command if you have one.
4. Run `node bin/partwise.mjs start --port <free port>`, then `node bin/partwise.mjs task "<brief>" --project e2e-target`.
5. When the land card shows (on the dashboard, or at `GET /api/v2/needs-you`), say yes on the dashboard or through `POST /api/v2/needs-you/ack` with the full commit.
6. Check `git log --oneline -3` on the target's main, then run `node bin/partwise.mjs stop`.

## What it did not cover

One machine and one task with one part. Not covered: macOS or Linux, a task with more than one part, a REVISE round, auto-land, pause and resume, a limit hold, the dashboard pages and the notify hook.

It showed two rough edges, and neither stopped the land; [Where this tree stands](ARCHITECTURE.md#where-this-tree-stands) says what they are. The critic's attempt to make its scratch folder drew two guard denials, and the task summary was flagged for claiming a merge that had not happened yet: in this run the summary was written before the yes, and Partwise's own check caught the claim.
