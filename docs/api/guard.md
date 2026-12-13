# Guard

The guard is the PreToolUse hook every run Partwise starts carries: it checks each tool call before it happens and denies or pauses the risky ones, and it fails closed. How it works is in [ARCHITECTURE.md](../ARCHITECTURE.md) and [THREAT_MODEL.md](../THREAT_MODEL.md). This route shows what it blocked. Served by `tools/lib/api/guard.mjs`.

## GET /api/v2/guard

- **Request:** no body.
- **Answer:** 200, an object with four keys:

| Key | What it holds |
|---|---|
| `violations` | The newest 50 blocked calls from `comms/violations.jsonl` in the state folder, newest first (below). |
| `pausedSeats` | The run labels a guard pause holds, newest first, from `runtime/paused-seats.json` in the state folder: one `{ "seat", "since", "rule", "task", "part", "reason" }` per label. No run starts on a label in this list. `[]` when the file is missing. |
| `pausedParts` | The parts the dispatcher holds as paused. It comes from the dispatcher, so it stays `[]` on a server whose dispatcher did not load. |
| `apiSpend` | Today's API spend: `{ "since", "orgs" }`. `since` is the local midnight the day started at. `orgs` adds up the rows of `runtime/api-spend.jsonl` from `since` on by each row's own `org` value, one `{ "usd", "capUsd", "perPartUsd" }` per value: the spend so far, the daily cap and the cap for one part, in US dollars. The caps come from `apiCaps` in `runtime/hq-config.json` (`dailyUsdPerOrg` and `perPartUsd`), else 10 and 1. `orgs` is `{}` while no row counts. |

Each violation is the line the hook wrote:

| Field | What it is |
|---|---|
| `time` | When the call was blocked. |
| `seat`, `task`, `part`, `role` | The run's label, and the task, part and role it worked on. |
| `rule` | The rule that fired, with its detail after a colon where it has one, such as `rm-recursive:rm` or `browser-off`. |
| `action` | `deny` (the call is refused, the run goes on) or `pause-seat` (a hard stop, such as a billing page or a money command: the call is refused and the run is held). |
| `tool`, `head` | The tool, and the first 120 characters of the call. |
| `cmd` | The call, masked by the shared redactor, at most 4,000 characters. |
| `cwd`, `worktree`, `outputs` | Where the run was. |

- **Errors:** 404 `no route` for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

```json
{
  "violations": [
    {
      "time": "2026-01-15T10:18:00.000Z",
      "seat": "worker-1",
      "task": "20260115-0930-a1b2",
      "part": 2,
      "role": "work",
      "rule": "rm-recursive:rm",
      "tool": "Bash",
      "head": "rm -rf ../project-b",
      "action": "deny",
      "cmd": "rm -rf ../project-b",
      "cwd": "<the run's worktree>",
      "worktree": "<the run's worktree>",
      "outputs": null
    }
  ],
  "pausedSeats": [],
  "pausedParts": [],
  "apiSpend": { "since": "2026-01-15T00:00:00.000Z", "orgs": {} }
}
```

A guard hold that waits for you shows up in [needs-you.md](needs-you.md) as a `guard-hold` item; answer it there with `resume` or `stop`.
